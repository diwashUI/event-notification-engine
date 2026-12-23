/**
 * TRAI DND compliance (brief Day 6, Part A).
 *
 * Rules implemented:
 *  - A DND lookup happens before ANY SMS.
 *  - Messages classify as TRANSACTIONAL or PROMOTIONAL (taxonomy
 *    classification, Day 2). Transactional SMS is exempt from DND
 *    filtering; promotional SMS to a DND-registered number is blocked.
 *    Financial services are DND Category 1.
 *  - The registry is mirrored into a local cache refreshed daily.
 *  - The DND check is the LAST step before SMS dispatch (see
 *    compliance-gate.ts `guardSmsDispatch`), so a number registered
 *    after routing is still caught.
 *
 * Honest limits: no live TRAI registry, Redis or PostgreSQL runs on
 * the development VM. The registry and cache sit behind interfaces
 * with in-memory fakes; the daily refresh is simulated by an injected
 * loader function. Nothing here claims a real registry was queried.
 */
import {
  EVENT_DEFINITIONS,
  type Classification,
  type EventCode,
} from '../../events/models/event-types';

/** TRAI DND category for financial services (brief Part A). */
export const DND_FINANCIAL_CATEGORY = 1;

/** Local registry mirror is refreshed once a day (brief Part A). */
export const DND_REFRESH_INTERVAL_MS = 24 * 60 * 60 * 1000;

/**
 * Per-number lookup cache TTL. Labelled assumption: the brief fixes
 * the daily registry refresh, not the lookup-cache TTL; one hour
 * keeps dispatch-time checks fresh without hammering the mirror.
 */
export const DND_LOOKUP_CACHE_TTL_MS = 60 * 60 * 1000;

export function classifyEvent(eventType: EventCode): Classification {
  return EVENT_DEFINITIONS[eventType].classification;
}

export interface DndLookupResult {
  phoneE164: string;
  registered: boolean;
  /** TRAI categories the number is blocked for, when known. */
  categories: readonly number[];
  /** When the underlying registry data was last refreshed. */
  registryRefreshedAt: string;
}

export interface DndRegistry {
  lookup(phoneE164: string): Promise<DndLookupResult>;
}

/** Loader that would fetch the daily TRAI registry extract in prod. */
export type DndRegistryLoader = () => Promise<ReadonlyMap<string, readonly number[]>>;

/**
 * Simulated DND registry: an in-memory mirror of registered numbers,
 * refreshed at most once per DND_REFRESH_INTERVAL_MS from an injected
 * loader (a file/API extract in production, a fixture here).
 */
export class SimulatedDndRegistry implements DndRegistry {
  private entries: Map<string, readonly number[]>;
  private lastRefreshMs: number;
  private refreshes = 0;

  constructor(
    seed: ReadonlyMap<string, readonly number[]> = new Map(),
    private readonly loader?: DndRegistryLoader,
    private readonly now: () => number = Date.now,
  ) {
    this.entries = new Map(seed);
    this.lastRefreshMs = this.now();
  }

  get lastRefreshedAt(): string {
    return new Date(this.lastRefreshMs).toISOString();
  }

  get refreshCount(): number {
    return this.refreshes;
  }

  get size(): number {
    return this.entries.size;
  }

  isStale(atMs: number = this.now()): boolean {
    return atMs - this.lastRefreshMs >= DND_REFRESH_INTERVAL_MS;
  }

  /**
   * Daily refresh, simulated: reloads only when the mirror is at
   * least 24h old (or `force`), replacing the whole extract the way
   * a full registry file load would. Returns true when it reloaded.
   */
  async refreshIfStale(force = false): Promise<boolean> {
    if (this.loader === undefined) return false;
    if (!force && !this.isStale()) return false;
    this.entries = new Map(await this.loader());
    this.lastRefreshMs = this.now();
    this.refreshes += 1;
    return true;
  }

  lookup(phoneE164: string): Promise<DndLookupResult> {
    const categories = this.entries.get(phoneE164);
    return Promise.resolve({
      phoneE164,
      registered: categories !== undefined,
      categories: categories ?? [],
      registryRefreshedAt: this.lastRefreshedAt,
    });
  }
}

interface CacheEntry {
  result: DndLookupResult;
  expiresAtMs: number;
}

/** In-memory lookup cache in front of the registry (Redis in prod). */
export class InMemoryDndCache {
  private readonly entries = new Map<string, CacheEntry>();

  constructor(
    private readonly ttlMs: number = DND_LOOKUP_CACHE_TTL_MS,
    private readonly now: () => number = Date.now,
  ) {}

  get(phoneE164: string): DndLookupResult | undefined {
    const entry = this.entries.get(phoneE164);
    if (entry === undefined) return undefined;
    if (this.now() >= entry.expiresAtMs) {
      this.entries.delete(phoneE164);
      return undefined;
    }
    return entry.result;
  }

  set(result: DndLookupResult): void {
    this.entries.set(result.phoneE164, {
      result,
      expiresAtMs: this.now() + this.ttlMs,
    });
  }

  invalidate(phoneE164: string): void {
    this.entries.delete(phoneE164);
  }

  get size(): number {
    return this.entries.size;
  }
}

export type DndDecisionReason =
  | 'transactional_exempt'
  | 'not_registered'
  | 'registered_other_category'
  | 'dnd_blocked';

export interface DndDecision {
  allowed: boolean;
  classification: Classification;
  reason: DndDecisionReason;
  registered: boolean;
  source: 'cache' | 'registry';
  checkedAt: string;
  registryRefreshedAt: string;
}

export class DndService {
  constructor(
    private readonly registry: DndRegistry,
    private readonly cache: InMemoryDndCache = new InMemoryDndCache(),
    private readonly now: () => number = Date.now,
  ) {}

  /**
   * DND decision for one SMS. Transactional messages are exempt and
   * never blocked, but the lookup still runs (brief: lookup before
   * ANY SMS) so the audit trail shows the registry state at dispatch.
   * `bypassCache` forces a fresh registry read, used by the
   * last-step dispatch guard when the caller wants no stale answer.
   */
  async checkSms(
    phoneE164: string,
    classification: Classification,
    options: { bypassCache?: boolean } = {},
  ): Promise<DndDecision> {
    let result = options.bypassCache === true ? undefined : this.cache.get(phoneE164);
    const source: DndDecision['source'] = result === undefined ? 'registry' : 'cache';
    if (result === undefined) {
      result = await this.registry.lookup(phoneE164);
      this.cache.set(result);
    }
    const base = {
      classification,
      registered: result.registered,
      source,
      checkedAt: new Date(this.now()).toISOString(),
      registryRefreshedAt: result.registryRefreshedAt,
    };
    if (classification === 'TRANSACTIONAL') {
      return { ...base, allowed: true, reason: 'transactional_exempt' };
    }
    if (!result.registered) {
      return { ...base, allowed: true, reason: 'not_registered' };
    }
    if (
      result.categories.length > 0 &&
      !result.categories.includes(DND_FINANCIAL_CATEGORY)
    ) {
      return { ...base, allowed: true, reason: 'registered_other_category' };
    }
    return { ...base, allowed: false, reason: 'dnd_blocked' };
  }
}
