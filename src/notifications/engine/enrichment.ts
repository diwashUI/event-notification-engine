/**
 * Event enrichment (brief Day 3): resolve user context, apply the
 * preference hierarchy, and hand the routing engine everything it needs
 * to decide channels.
 *
 * Preference hierarchy (brief Part A): system defaults -> segment
 * overrides -> user explicit preferences -> regulatory override. The
 * first three layers are resolved here; the regulatory override is
 * applied by the routing engine, last and non-negotiable, so it can
 * never be stored away or cached stale.
 *
 * User context comes through a provider interface: PostgreSQL
 * (users + user_preferences tables, Day 2) in production, an in-memory
 * map in tests. No database runs on the development VM.
 */
import {
  EVENT_DEFINITIONS,
  type Channel,
  type EventCategory,
  type EventDefinition,
  type FinancialEvent,
} from '../../events/models/event-types';

export type Locale = 'en' | 'hi' | 'mr' | 'ta' | 'te';
export type DigestMode = 'immediate' | 'hourly' | 'daily';

export type ChannelPreferences = Partial<Record<Channel, boolean>>;
export type CategoryPreferences = Partial<Record<EventCategory, ChannelPreferences>>;

export interface UserContext {
  userId: string;
  displayName: string;
  email?: string | undefined;
  phoneE164?: string | undefined;
  /** Push device token present (FCM/APNs); the token itself stays out. */
  hasPushToken: boolean;
  locale: Locale;
  /** IANA timezone name, e.g. Asia/Kolkata. */
  timezone: string;
  segment: string;
  whatsappOptIn: boolean;
  dndRegistered: boolean;
  channelPreferences: ChannelPreferences;
  categoryPreferences: CategoryPreferences;
  digestMode: DigestMode;
  /**
   * Per-channel engagement score 0..1 from historical delivery/open data
   * (routing Priority 3). Absent channels use the channel delivery rate.
   */
  engagement?: Partial<Record<Channel, number>> | undefined;
  /** Spend so far today in paisa, for the cost-budget check (Priority 4). */
  costSpentTodayPaisa?: number | undefined;
  dailyCostBudgetPaisa?: number | undefined;
}

export interface UserContextProvider {
  getUserContext(userId: string): Promise<UserContext | undefined>;
}

export class InMemoryUserContextProvider implements UserContextProvider {
  private readonly users = new Map<string, UserContext>();

  constructor(users: readonly UserContext[] = []) {
    for (const user of users) this.users.set(user.userId, user);
  }

  add(user: UserContext): void {
    this.users.set(user.userId, user);
  }

  getUserContext(userId: string): Promise<UserContext | undefined> {
    return Promise.resolve(this.users.get(userId));
  }
}

export class UnknownUserError extends Error {
  readonly userId: string;
  constructor(userId: string) {
    super(`No user context for user_id ${userId}`);
    this.name = 'UnknownUserError';
    this.userId = userId;
  }
}

/** System defaults: every channel on; taxonomy decides candidacy. */
export const SYSTEM_DEFAULT_PREFERENCES: Readonly<Record<Channel, boolean>> = {
  sms: true,
  email: true,
  push: true,
  whatsapp: true,
  in_app: true,
  call: true,
};

export interface ResolvedPreferences {
  /** Effective on/off per channel after defaults -> segment -> user. */
  channels: Record<Channel, boolean>;
  /** Which layer last set each channel, for explainable routing. */
  source: Record<Channel, 'system' | 'segment' | 'user' | 'user-category'>;
}

/**
 * Resolve the preference hierarchy for one event category. A per-category
 * user preference beats the same user's global channel preference, which
 * beats the segment override, which beats the system default.
 */
export function resolvePreferences(
  user: UserContext,
  category: EventCategory,
  segmentOverrides: Readonly<Record<string, ChannelPreferences>> = {},
): ResolvedPreferences {
  const channels = { ...SYSTEM_DEFAULT_PREFERENCES };
  const source: ResolvedPreferences['source'] = {
    sms: 'system',
    email: 'system',
    push: 'system',
    whatsapp: 'system',
    in_app: 'system',
    call: 'system',
  };
  const apply = (
    prefs: ChannelPreferences,
    layer: ResolvedPreferences['source'][Channel],
  ): void => {
    for (const [channel, enabled] of Object.entries(prefs)) {
      if (enabled !== undefined) {
        channels[channel as Channel] = enabled;
        source[channel as Channel] = layer;
      }
    }
  };
  apply(segmentOverrides[user.segment] ?? {}, 'segment');
  apply(user.channelPreferences, 'user');
  apply(user.categoryPreferences[category] ?? {}, 'user-category');
  return { channels, source };
}

export interface EnrichedEvent {
  event: FinancialEvent;
  definition: EventDefinition;
  user: UserContext;
  preferences: ResolvedPreferences;
  /** Correlation id propagated from ingestion (the event id, Day 12). */
  correlationId: string;
  enrichedAt: string;
}

export interface EnrichmentOptions {
  segmentOverrides?: Readonly<Record<string, ChannelPreferences>> | undefined;
  now?: (() => Date) | undefined;
}

/**
 * Enrich one event. Throws UnknownUserError when the user does not exist:
 * a financial notification for an unknown user must dead-letter for
 * triage, never route to a guessed address.
 */
export async function enrichEvent(
  event: FinancialEvent,
  provider: UserContextProvider,
  options: EnrichmentOptions = {},
): Promise<EnrichedEvent> {
  const user = await provider.getUserContext(event.user_id);
  if (user === undefined) throw new UnknownUserError(event.user_id);
  const definition = EVENT_DEFINITIONS[event.event_type];
  return {
    event,
    definition,
    user,
    preferences: resolvePreferences(user, definition.category, options.segmentOverrides),
    correlationId: event.event_id,
    enrichedAt: (options.now?.() ?? new Date()).toISOString(),
  };
}
