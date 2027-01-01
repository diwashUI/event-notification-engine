/**
 * Analytics pipeline (brief Day 10): event-sourced aggregation over
 * notification_state_log transitions. Every lifecycle transition is
 * ingested once here (production: a Kafka consumer / DB trigger feeds
 * this from notification_state_log; real-time lag target <30s per
 * brief A7), counters are maintained in a Redis-shaped counter store,
 * and read APIs aggregate over a period.
 *
 * Honest limits: no Redis/PostgreSQL on the dev VM, so the counter
 * store is an in-memory fake with Redis hash semantics (HINCRBY on
 * analytics:counters:{yyyy-mm-dd}:{channel}) and events live in
 * process. Interfaces match production; nothing claims a live Redis
 * or database ran. BRIN-indexed SQL for the historical path is in
 * queries.ts and docs/analytics-pipeline.md.
 */
import type { Channel, Classification, EventCode, Urgency } from '../events/models/event-types';

export type AnalyticsStatus =
  | 'CREATED' | 'ENRICHED' | 'ROUTED' | 'QUEUED' | 'SENT' | 'DELIVERED'
  | 'READ' | 'CLICKED' | 'FAILED' | 'BOUNCED' | 'CAPPED' | 'QUIET'
  | 'DND' | 'RETRYING' | 'DLQ' | 'OPT_OUT';

export interface StateTransition {
  notificationId: string;
  userId: string;
  eventCode: EventCode;
  channel: Channel;
  urgency: Urgency;
  status: AnalyticsStatus;
  /** ISO timestamp of the transition (notification_state_log.created_at). */
  at: string;
  /** Charged cost for this attempt in paisa (SENT transitions). */
  costPaisa?: number | undefined;
  /** SMS classification, needed to split DND blocks (brief Appendix A). */
  classification?: Classification | undefined;
  provider?: string | undefined;
}

/** Redis hash counter semantics: HINCRBY key field delta. */
export interface CounterStore {
  incrBy(key: string, field: string, delta: number): number;
  getAll(key: string): Record<string, number>;
  keys(): string[];
}

export class InMemoryCounterStore implements CounterStore {
  private readonly hashes = new Map<string, Map<string, number>>();

  incrBy(key: string, field: string, delta: number): number {
    const hash = this.hashes.get(key) ?? new Map<string, number>();
    this.hashes.set(key, hash);
    const next = (hash.get(field) ?? 0) + delta;
    hash.set(field, next);
    return next;
  }

  getAll(key: string): Record<string, number> {
    return Object.fromEntries(this.hashes.get(key) ?? []);
  }

  keys(): string[] {
    return [...this.hashes.keys()].sort();
  }
}

export function counterKey(at: string, channel: Channel): string {
  return `analytics:counters:${at.slice(0, 10)}:${channel}`;
}

export interface Period { start: string; end: string; ms: number }

const PERIOD_RE = /^(\d+)(h|d|w)$/;

/** Parse brief period strings like 24h, 7d, 4w. Null when invalid. */
export function parsePeriod(raw: string, now: number): Period | null {
  const match = PERIOD_RE.exec(raw);
  if (match === null) return null;
  const amount = Number(match[1]);
  if (!Number.isInteger(amount) || amount < 1 || amount > 366) return null;
  const unitMs = match[2] === 'h' ? 3_600_000 : match[2] === 'd' ? 86_400_000 : 604_800_000;
  const ms = amount * unitMs;
  return { start: new Date(now - ms).toISOString(), end: new Date(now).toISOString(), ms };
}

export class AnalyticsEngine {
  private readonly events: StateTransition[] = [];
  private lastEventAtMs: number | undefined;
  readonly counters: CounterStore;
  private readonly now: () => number;

  constructor(counters: CounterStore = new InMemoryCounterStore(), now: () => number = () => Date.now()) {
    this.counters = counters;
    this.now = now;
  }

  /** Ingest one state transition; updates real-time counters at once. */
  record(transition: StateTransition): void {
    const atMs = Date.parse(transition.at);
    if (Number.isNaN(atMs)) throw new Error(`invalid transition timestamp: ${transition.at}`);
    this.events.push(transition);
    this.lastEventAtMs = Math.max(this.lastEventAtMs ?? atMs, atMs);
    const key = counterKey(transition.at, transition.channel);
    this.counters.incrBy(key, transition.status.toLowerCase(), 1);
    this.counters.incrBy(key, `urgency:${transition.urgency.toLowerCase()}`, 1);
    if (transition.costPaisa !== undefined && transition.costPaisa > 0) {
      this.counters.incrBy(key, 'cost_paisa', transition.costPaisa);
    }
  }

  recordMany(transitions: readonly StateTransition[]): void {
    for (const t of transitions) this.record(t);
  }

  /** Transitions inside [period.start, period.end], optional channel. */
  inPeriod(period: Period, channel?: Channel | undefined): StateTransition[] {
    const start = Date.parse(period.start);
    const end = Date.parse(period.end);
    return this.events.filter((e) => {
      const at = Date.parse(e.at);
      return at >= start && at <= end && (channel === undefined || e.channel === channel);
    });
  }

  /** Real-time snapshot: counter hashes plus ingestion lag. */
  realtimeSnapshot(): {
    counters: Record<string, Record<string, number>>;
    total_events: number;
    last_event_at: string | null;
    lag_ms: number | null;
  } {
    const counters: Record<string, Record<string, number>> = {};
    for (const key of this.counters.keys()) counters[key] = this.counters.getAll(key);
    return {
      counters,
      total_events: this.events.length,
      last_event_at: this.lastEventAtMs === undefined ? null : new Date(this.lastEventAtMs).toISOString(),
      lag_ms: this.lastEventAtMs === undefined ? null : Math.max(0, this.now() - this.lastEventAtMs),
    };
  }
}

/** Nearest-rank percentile; empty input yields 0. */
export function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.min(sorted.length, Math.max(1, Math.ceil((p / 100) * sorted.length)));
  return sorted[rank - 1] ?? 0;
}

export function rate(numerator: number, denominator: number): number {
  return denominator === 0 ? 0 : Math.round((numerator / denominator) * 10_000) / 10_000;
}
