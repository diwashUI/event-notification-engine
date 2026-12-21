/**
 * User preference system (brief Day 5).
 *
 * Hierarchy (brief Part A): system defaults -> segment overrides ->
 * user explicit (global, then per-category) -> regulatory override.
 * The regulatory layer is applied at resolve/route time only and is
 * never stored, so a stored "sms: false" can never suppress a mandated
 * channel (routing Priority 1, Day 3).
 *
 * Storage mirrors the Day 2 `user_preferences` table (JSONB channel and
 * category toggles, digest_mode, quiet hours, version for optimistic
 * locking / cache invalidation). No PostgreSQL or Redis runs on the
 * development VM, so both sit behind interfaces with in-memory fakes,
 * the same pattern as Day 3 dedup. The Redis cache class talks to a
 * minimal Redis-like client shape (ioredis/node-redis satisfy it);
 * it is not a claim that Redis itself was exercised.
 */
import {
  EVENT_DEFINITIONS,
  type Channel,
  type EventCategory,
  type EventCode,
} from '../events/models/event-types';
import {
  SYSTEM_DEFAULT_PREFERENCES,
  type CategoryPreferences,
  type ChannelPreferences,
  type DigestMode,
  type Locale,
  type ResolvedPreferences,
} from '../notifications/engine/enrichment';
import { isRegulatoryMandatory } from '../notifications/routing/routing-engine';
import { PreferenceAnalytics } from './analytics';

export const EVENT_CATEGORIES: readonly EventCategory[] = ['TXNX', 'RISK', 'SIPX', 'MKTX', 'REGX'];

/** Channels exposed by Appendix A ChannelToggles (call is mandate-only). */
export const API_CHANNELS = ['sms', 'email', 'push', 'whatsapp', 'in_app'] as const;
export type ApiChannel = (typeof API_CHANNELS)[number];

export interface QuietHours {
  start: string;
  end: string;
  timezone: string;
}

export interface StoredPreferences {
  userId: string;
  segment: string;
  language: Locale;
  channelPreferences: ChannelPreferences;
  categoryPreferences: CategoryPreferences;
  /** Per-category digest mode; absent means the global mode applies. */
  categoryDigestModes: Partial<Record<EventCategory, DigestMode>>;
  digestMode: DigestMode;
  quietHours: QuietHours;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface PreferenceStore {
  get(userId: string): Promise<StoredPreferences | undefined>;
  save(prefs: StoredPreferences): Promise<void>;
}

/** In-memory PreferenceStore fake (PostgreSQL user_preferences in prod). */
export class InMemoryPreferenceStore implements PreferenceStore {
  private readonly rows = new Map<string, StoredPreferences>();

  constructor(seed: readonly StoredPreferences[] = []) {
    for (const row of seed) this.rows.set(row.userId, structuredClone(row));
  }

  get(userId: string): Promise<StoredPreferences | undefined> {
    const row = this.rows.get(userId);
    return Promise.resolve(row === undefined ? undefined : structuredClone(row));
  }

  save(prefs: StoredPreferences): Promise<void> {
    this.rows.set(prefs.userId, structuredClone(prefs));
    return Promise.resolve();
  }

  size(): number {
    return this.rows.size;
  }
}

export interface PreferenceCache {
  get(userId: string): Promise<StoredPreferences | undefined>;
  set(userId: string, prefs: StoredPreferences, ttlMs?: number): Promise<void>;
  /** Resolves true when a cached entry was actually removed. */
  invalidate(userId: string): Promise<boolean>;
}

export const DEFAULT_PREFERENCE_CACHE_TTL_MS = 5 * 60 * 1000;
export function preferenceCacheKey(userId: string): string {
  return `prefs:${userId}`;
}

/** Minimal Redis client shape used by the cache (GET / SET PX / DEL). */
export interface RedisCacheLike {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, expiryMode: 'PX', ttlMs: number): Promise<string | null>;
  del(key: string): Promise<number>;
}

export class RedisPreferenceCache implements PreferenceCache {
  constructor(
    private readonly redis: RedisCacheLike,
    private readonly defaultTtlMs: number = DEFAULT_PREFERENCE_CACHE_TTL_MS,
  ) {}

  async get(userId: string): Promise<StoredPreferences | undefined> {
    const raw = await this.redis.get(preferenceCacheKey(userId));
    return raw === null ? undefined : (JSON.parse(raw) as StoredPreferences);
  }

  async set(userId: string, prefs: StoredPreferences, ttlMs?: number): Promise<void> {
    await this.redis.set(
      preferenceCacheKey(userId),
      JSON.stringify(prefs),
      'PX',
      ttlMs ?? this.defaultTtlMs,
    );
  }

  async invalidate(userId: string): Promise<boolean> {
    return (await this.redis.del(preferenceCacheKey(userId))) > 0;
  }
}

/** In-memory cache fake with TTL semantics and an injectable clock. */
export class InMemoryPreferenceCache implements PreferenceCache {
  private readonly entries = new Map<string, { prefs: StoredPreferences; expiresAt: number }>();

  constructor(
    private readonly now: () => number = () => Date.now(),
    private readonly defaultTtlMs: number = DEFAULT_PREFERENCE_CACHE_TTL_MS,
  ) {}

  get(userId: string): Promise<StoredPreferences | undefined> {
    const entry = this.entries.get(preferenceCacheKey(userId));
    if (entry === undefined || entry.expiresAt <= this.now()) {
      this.entries.delete(preferenceCacheKey(userId));
      return Promise.resolve(undefined);
    }
    return Promise.resolve(structuredClone(entry.prefs));
  }

  set(userId: string, prefs: StoredPreferences, ttlMs?: number): Promise<void> {
    this.entries.set(preferenceCacheKey(userId), {
      prefs: structuredClone(prefs),
      expiresAt: this.now() + (ttlMs ?? this.defaultTtlMs),
    });
    return Promise.resolve();
  }

  invalidate(userId: string): Promise<boolean> {
    return Promise.resolve(this.entries.delete(preferenceCacheKey(userId)));
  }

  size(): number {
    return this.entries.size;
  }
}

export type PreferenceSource = 'system' | 'segment' | 'user' | 'user-category' | 'regulatory';

export interface HierarchyResolution {
  channels: Record<Channel, boolean>;
  source: Record<Channel, PreferenceSource>;
  digestMode: DigestMode;
}

/**
 * Resolve the full hierarchy for one category. When an event code is
 * given and the event is regulatory-mandatory, its default channels are
 * forced on last (source 'regulatory'), whatever earlier layers said.
 */
export function resolveHierarchy(
  prefs: StoredPreferences,
  category: EventCategory,
  segmentOverrides: Readonly<Record<string, ChannelPreferences>> = {},
  eventCode?: EventCode,
): HierarchyResolution {
  const channels: Record<Channel, boolean> = { ...SYSTEM_DEFAULT_PREFERENCES };
  const source = Object.fromEntries(Object.keys(channels).map((c) => [c, 'system'])) as Record<
    Channel,
    PreferenceSource
  >;
  const apply = (toggles: ChannelPreferences, layer: PreferenceSource): void => {
    for (const [channel, enabled] of Object.entries(toggles)) {
      if (enabled !== undefined) {
        channels[channel as Channel] = enabled;
        source[channel as Channel] = layer;
      }
    }
  };
  apply(segmentOverrides[prefs.segment] ?? {}, 'segment');
  apply(prefs.channelPreferences, 'user');
  apply(prefs.categoryPreferences[category] ?? {}, 'user-category');
  if (eventCode !== undefined) {
    const definition = EVENT_DEFINITIONS[eventCode];
    if (isRegulatoryMandatory(definition)) {
      for (const channel of definition.defaultChannels) {
        channels[channel] = true;
        source[channel] = 'regulatory';
      }
    }
  }
  return {
    channels,
    source,
    digestMode: prefs.categoryDigestModes[category] ?? prefs.digestMode,
  };
}

/** Adapter to the Day 3 routing input shape (regulatory stays in routing). */
export function toResolvedPreferences(
  prefs: StoredPreferences,
  category: EventCategory,
  segmentOverrides: Readonly<Record<string, ChannelPreferences>> = {},
): ResolvedPreferences {
  const resolved = resolveHierarchy(prefs, category, segmentOverrides);
  return {
    channels: resolved.channels,
    source: resolved.source as ResolvedPreferences['source'],
  };
}

export interface DigestDecision {
  mode: DigestMode;
  deliver: 'now' | 'digest';
  /** Digest window the notification joins; null when delivering now. */
  window: 'hourly' | 'daily' | null;
  reason: string;
}

/**
 * Digest modes (immediate/hourly/daily). CRITICAL events always deliver
 * now: their latency budgets (<10s) cannot wait for a digest window.
 * Scheduling the actual digest send is delivery work (Day 7+); Day 5
 * decides and records the mode.
 */
export function digestDecision(
  prefs: StoredPreferences,
  category: EventCategory,
  urgency: 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW',
): DigestDecision {
  const mode = prefs.categoryDigestModes[category] ?? prefs.digestMode;
  if (urgency === 'CRITICAL') {
    return { mode, deliver: 'now', window: null, reason: 'CRITICAL bypasses digest' };
  }
  if (mode === 'immediate') {
    return { mode, deliver: 'now', window: null, reason: 'immediate digest mode' };
  }
  return { mode, deliver: 'digest', window: mode, reason: `${mode} digest mode` };
}

export interface RegulatoryOverride {
  event_type: EventCode;
  channels: Channel[];
  cannot_disable: true;
}

/** Appendix A regulatory_overrides block: every mandatory event. */
export function regulatoryOverrides(): RegulatoryOverride[] {
  return Object.values(EVENT_DEFINITIONS)
    .filter((definition) => isRegulatoryMandatory(definition))
    .map((definition) => ({
      event_type: definition.code,
      channels: [...definition.defaultChannels],
      cannot_disable: true as const,
    }));
}

/**
 * Warnings for a category update: disabling a channel that a mandatory
 * event in that category must use. The preference is still stored (it
 * governs non-mandatory events); routing overrides it for mandates.
 */
export function updateWarnings(
  category: EventCategory,
  channels: Partial<Record<ApiChannel, boolean | undefined>>,
): string[] {
  const warnings: string[] = [];
  for (const definition of Object.values(EVENT_DEFINITIONS)) {
    if (definition.category !== category || !isRegulatoryMandatory(definition)) continue;
    for (const channel of definition.defaultChannels) {
      if (channels[channel as ApiChannel] === false) {
        warnings.push(
          `${channel} cannot be disabled for ${definition.code} (${definition.regulatory}); ` +
            'the preference applies to non-mandatory events only',
        );
      }
    }
  }
  return warnings;
}

export interface PreferenceServiceOptions {
  segmentOverrides?: Readonly<Record<string, ChannelPreferences>>;
  now?: () => Date;
  analytics?: PreferenceAnalytics;
}

export interface PreferenceUpdate {
  category: EventCategory;
  channels: Partial<Record<ApiChannel, boolean | undefined>>;
  digestMode?: DigestMode | undefined;
}

export interface PreferenceUpdateResult {
  prefs: StoredPreferences;
  warnings: string[];
  cacheInvalidated: boolean;
}

export class PreferenceService {
  readonly analytics: PreferenceAnalytics;
  private readonly segmentOverrides: Readonly<Record<string, ChannelPreferences>>;
  private readonly now: () => Date;

  constructor(
    private readonly store: PreferenceStore,
    private readonly cache: PreferenceCache,
    options: PreferenceServiceOptions = {},
  ) {
    this.segmentOverrides = options.segmentOverrides ?? {};
    this.now = options.now ?? ((): Date => new Date());
    this.analytics = options.analytics ?? new PreferenceAnalytics();
  }

  /** Default row created on first access (brief Day 5 migration). */
  private defaultPreferences(userId: string): StoredPreferences {
    const at = this.now().toISOString();
    return {
      userId,
      segment: 'retail',
      language: 'en',
      channelPreferences: {},
      categoryPreferences: {},
      categoryDigestModes: {},
      digestMode: 'immediate',
      // Brief A6.3 default quiet hours; enforcement is Day 6.
      quietHours: { start: '21:00', end: '08:00', timezone: 'Asia/Kolkata' },
      version: 1,
      createdAt: at,
      updatedAt: at,
    };
  }

  async getPreferences(userId: string): Promise<StoredPreferences> {
    const cached = await this.cache.get(userId);
    if (cached !== undefined) {
      this.analytics.recordRead(true);
      return cached;
    }
    this.analytics.recordRead(false);
    let prefs = await this.store.get(userId);
    if (prefs === undefined) {
      prefs = this.defaultPreferences(userId);
      await this.store.save(prefs);
      this.analytics.recordDefaultCreated();
    }
    await this.cache.set(userId, prefs);
    return prefs;
  }

  async updatePreferences(
    userId: string,
    update: PreferenceUpdate,
  ): Promise<PreferenceUpdateResult> {
    const prefs = await this.getPreferences(userId);
    const toggles = Object.fromEntries(
      Object.entries(update.channels).filter(([, enabled]) => enabled !== undefined),
    );
    prefs.categoryPreferences[update.category] = {
      ...prefs.categoryPreferences[update.category],
      ...toggles,
    };
    if (update.digestMode !== undefined) {
      prefs.categoryDigestModes[update.category] = update.digestMode;
    }
    prefs.version += 1;
    prefs.updatedAt = this.now().toISOString();
    await this.store.save(prefs);
    const cacheInvalidated = await this.cache.invalidate(userId);
    const warnings = updateWarnings(update.category, update.channels);
    this.analytics.recordUpdate(update.category, update.channels, update.digestMode);
    return { prefs, warnings, cacheInvalidated };
  }

  resolve(
    prefs: StoredPreferences,
    category: EventCategory,
    eventCode?: EventCode,
  ): HierarchyResolution {
    return resolveHierarchy(prefs, category, this.segmentOverrides, eventCode);
  }
}
