/**
 * Dead letter queue (brief Day 9): automated classification
 * (transient / permanent / configuration, matching the Day 2
 * `dlq_classification` enum), an in-memory store mirroring the
 * `dead_letter_queue` table (statuses pending / retrying /
 * resolved / discarded per `dlq_status`), and depth alerting.
 * Brief alert rule (Section A10 alerting table): DLQ depth > 100
 * for > 5 minutes pages the on-call engineer (CRITICAL).
 *
 * No PostgreSQL/RabbitMQ runs on the dev VM, so the store is an
 * in-memory fake behind this class; the field names mirror the
 * migration so the SQL adapter is a mechanical swap.
 */
import { randomUUID } from 'node:crypto';
import type { Channel, EventCode, Urgency } from '../../events/models/event-types';

export type DlqClassification = 'transient' | 'permanent' | 'configuration';
export type DlqStatus = 'pending' | 'retrying' | 'resolved' | 'discarded';

export interface FailureInfo {
  errorCode?: string | undefined;
  errorMessage?: string | undefined;
  /** Provider HTTP status when the failure came from an API call. */
  httpStatus?: number | undefined;
  /** Day 7 provider classification, when available. */
  retryable?: boolean | undefined;
}

const CONFIGURATION_PATTERNS = [
  /unauthori[sz]ed/i, /invalid[_ ]?(api[_ ]?key|credentials?|auth)/i,
  /authentication/i, /sender[_ ]?id.*(not|un)[_ ]?approved/i,
  /template.*not[_ ]?found/i, /not[_ ]?configured/i, /forbidden/i,
];
const PERMANENT_PATTERNS = [
  /invalid[_ ]?(recipient|number|email|token|address)/i,
  /unregistered/i, /not[_ ]?registered/i, /bounced/i, /mailbox.*not[_ ]?exist/i,
  /opted[_ ]?out/i, /unsubscribed/i, /dnd/i, /permanent/i,
];
const TRANSIENT_PATTERNS = [
  /timeout/i, /timed[_ ]?out/i, /rate[_ ]?limit/i, /too[_ ]?many[_ ]?requests/i,
  /quota/i, /circuit[_ ]?open/i, /network/i, /econn/i, /temporar/i,
  /unavailable/i, /overloaded/i, /retry[_ ]?budget/i,
];

/**
 * Classify a delivery failure. Configuration is checked first: a
 * 401 with an "invalid recipient" body is still a credentials
 * problem an operator must fix, and retrying will never help.
 * Unknown failures default to transient when the provider marked
 * them retryable, permanent otherwise (never retry blindly).
 */
export function classifyFailure(failure: FailureInfo): DlqClassification {
  const text = `${failure.errorCode ?? ''} ${failure.errorMessage ?? ''}`;
  if (
    failure.httpStatus === 401 || failure.httpStatus === 403 ||
    CONFIGURATION_PATTERNS.some((p) => p.test(text))
  ) return 'configuration';
  if (PERMANENT_PATTERNS.some((p) => p.test(text))) return 'permanent';
  if (
    failure.httpStatus === 429 ||
    (failure.httpStatus !== undefined && failure.httpStatus >= 500) ||
    TRANSIENT_PATTERNS.some((p) => p.test(text))
  ) return 'transient';
  if (failure.httpStatus !== undefined && failure.httpStatus >= 400) return 'permanent';
  return failure.retryable === true ? 'transient' : 'permanent';
}

export interface DlqEntryInput {
  notificationId: string;
  userId: string;
  eventCode: EventCode;
  channel: Channel;
  urgency: Urgency;
  failureReason: string;
  failure: FailureInfo;
  payload?: Readonly<Record<string, unknown>> | undefined;
  attemptCount: number;
  firstFailedAtMs?: number | undefined;
}

export interface DlqEntry {
  id: string;
  notificationId: string;
  userId: string;
  eventCode: EventCode;
  channel: Channel;
  urgency: Urgency;
  classification: DlqClassification;
  failureReason: string;
  errorCode: string | undefined;
  payload: Readonly<Record<string, unknown>>;
  attemptCount: number;
  status: DlqStatus;
  firstFailedAt: string;
  lastFailedAt: string;
  nextRetryAt: string | undefined;
  resolvedAt: string | undefined;
  resolvedBy: string | undefined;
  createdAt: string;
  updatedAt: string;
}

export interface DlqFilter {
  classification?: DlqClassification | undefined;
  status?: DlqStatus | undefined;
  channel?: Channel | undefined;
  eventCode?: EventCode | undefined;
  /** Case-insensitive substring of failure_reason. */
  reason?: string | undefined;
  limit?: number | undefined;
  offset?: number | undefined;
}

export class DlqStore {
  private readonly entries = new Map<string, DlqEntry>();
  private readonly now: () => number;

  constructor(now: () => number = (): number => Date.now()) {
    this.now = now;
  }

  add(input: DlqEntryInput): DlqEntry {
    const nowMs = this.now();
    const iso = (ms: number): string => new Date(ms).toISOString();
    const entry: DlqEntry = {
      id: randomUUID(),
      notificationId: input.notificationId,
      userId: input.userId,
      eventCode: input.eventCode,
      channel: input.channel,
      urgency: input.urgency,
      classification: classifyFailure(input.failure),
      failureReason: input.failureReason,
      errorCode: input.failure.errorCode,
      payload: input.payload ?? {},
      attemptCount: input.attemptCount,
      status: 'pending',
      firstFailedAt: iso(input.firstFailedAtMs ?? nowMs),
      lastFailedAt: iso(nowMs),
      nextRetryAt: undefined,
      resolvedAt: undefined,
      resolvedBy: undefined,
      createdAt: iso(nowMs),
      updatedAt: iso(nowMs),
    };
    this.entries.set(entry.id, entry);
    return entry;
  }

  get(id: string): DlqEntry | undefined {
    return this.entries.get(id);
  }

  list(filter: DlqFilter = {}): { entries: DlqEntry[]; total: number } {
    let all = [...this.entries.values()];
    if (filter.classification !== undefined) all = all.filter((e) => e.classification === filter.classification);
    if (filter.status !== undefined) all = all.filter((e) => e.status === filter.status);
    if (filter.channel !== undefined) all = all.filter((e) => e.channel === filter.channel);
    if (filter.eventCode !== undefined) all = all.filter((e) => e.eventCode === filter.eventCode);
    if (filter.reason !== undefined) {
      const needle = filter.reason.toLowerCase();
      all = all.filter((e) => e.failureReason.toLowerCase().includes(needle));
    }
    all.sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0));
    const total = all.length;
    const offset = filter.offset ?? 0;
    const limit = filter.limit ?? 50;
    return { entries: all.slice(offset, offset + limit), total };
  }

  /** Open entries (pending + retrying): the alerting depth. */
  depth(): number {
    let count = 0;
    for (const entry of this.entries.values()) {
      if (entry.status === 'pending' || entry.status === 'retrying') count += 1;
    }
    return count;
  }

  countsByClassification(): Record<DlqClassification, number> {
    const counts: Record<DlqClassification, number> = { transient: 0, permanent: 0, configuration: 0 };
    for (const entry of this.entries.values()) {
      if (entry.status === 'pending' || entry.status === 'retrying') counts[entry.classification] += 1;
    }
    return counts;
  }

  markRetrying(id: string, nextRetryAtMs: number, resolvedBy: string): DlqEntry | undefined {
    return this.update(id, (e) => {
      e.status = 'retrying';
      e.nextRetryAt = new Date(nextRetryAtMs).toISOString();
      e.resolvedBy = resolvedBy;
    });
  }

  markResolved(id: string, resolvedBy: string): DlqEntry | undefined {
    return this.update(id, (e) => {
      e.status = 'resolved';
      e.resolvedAt = new Date(this.now()).toISOString();
      e.resolvedBy = resolvedBy;
      e.nextRetryAt = undefined;
    });
  }

  markDiscarded(id: string, resolvedBy: string): DlqEntry | undefined {
    return this.update(id, (e) => {
      e.status = 'discarded';
      e.resolvedAt = new Date(this.now()).toISOString();
      e.resolvedBy = resolvedBy;
      e.nextRetryAt = undefined;
    });
  }

  /** A manual retry failed again: back to pending, attempt counted. */
  markFailedAgain(id: string, failureReason: string): DlqEntry | undefined {
    return this.update(id, (e) => {
      e.status = 'pending';
      e.attemptCount += 1;
      e.failureReason = failureReason;
      e.lastFailedAt = new Date(this.now()).toISOString();
      e.nextRetryAt = undefined;
    });
  }

  private update(id: string, mutate: (entry: DlqEntry) => void): DlqEntry | undefined {
    const entry = this.entries.get(id);
    if (entry === undefined) return undefined;
    mutate(entry);
    entry.updatedAt = new Date(this.now()).toISOString();
    return entry;
  }
}

export interface DlqDepthAlert {
  depth: number;
  threshold: number;
  /** How long depth has been continuously above threshold. */
  aboveThresholdMs: number;
  severity: 'CRITICAL';
  message: string;
}

export interface DlqDepthMonitorOptions {
  /** Brief: depth > 100. */
  threshold?: number;
  /** Brief: sustained > 5 minutes. */
  sustainMs?: number;
  now?: () => number;
  onAlert?: ((alert: DlqDepthAlert) => void) | undefined;
}

/**
 * Fires onAlert once per episode when DLQ depth stays above the
 * threshold for the sustain window; resets when depth recovers.
 * evaluate() is called by the worker loop / metrics scrape; the
 * notification_dlq_depth gauge itself lands Day 10.
 */
export class DlqDepthMonitor {
  private readonly threshold: number;
  private readonly sustainMs: number;
  private readonly now: () => number;
  private readonly onAlert: ((alert: DlqDepthAlert) => void) | undefined;
  private aboveSinceMs: number | undefined;
  private alerted = false;

  constructor(options: DlqDepthMonitorOptions = {}) {
    this.threshold = options.threshold ?? 100;
    this.sustainMs = options.sustainMs ?? 300_000;
    this.now = options.now ?? ((): number => Date.now());
    this.onAlert = options.onAlert;
  }

  evaluate(depth: number): DlqDepthAlert | undefined {
    if (depth <= this.threshold) {
      this.aboveSinceMs = undefined;
      this.alerted = false;
      return undefined;
    }
    this.aboveSinceMs ??= this.now();
    const aboveMs = this.now() - this.aboveSinceMs;
    if (aboveMs < this.sustainMs || this.alerted) return undefined;
    this.alerted = true;
    const alert: DlqDepthAlert = {
      depth,
      threshold: this.threshold,
      aboveThresholdMs: aboveMs,
      severity: 'CRITICAL',
      message: `DLQ depth ${depth} above threshold ${this.threshold} for ${Math.round(aboveMs / 1000)}s, page on-call`,
    };
    this.onAlert?.(alert);
    return alert;
  }
}
