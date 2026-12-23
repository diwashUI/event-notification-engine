/**
 * Frequency capping (brief Day 6, Part A):
 *  - Global: max 12 notifications/user/day, rolling 24h.
 *    CRITICAL bypasses.
 *  - Per-channel daily: SMS 5, Push 8, Email 3. Regulatory-mandatory
 *    bypasses. (WhatsApp / in-app / call have no brief cap.)
 *  - Per-category: max 3/hour, rolling 60min. Margin calls
 *    (RISK-001/RISK-002) are always sent.
 *  - Cooldown: min 15min between sends of the same event type
 *    (price alerts configurable per event type). Margin calls and
 *    CRITICAL events bypass, so a worsening margin position is never
 *    silenced by an earlier warning.
 *  - More than 8 notifications in a day: suggest digest mode. It is
 *    a suggestion only; the user can override and nothing blocks.
 *
 * Atomicity, honestly: production runs this as one Redis Lua script
 * (sorted-set windows + check-and-record in a single atomic step,
 * sketch in FREQUENCY_CAP_LUA below). No Redis runs on the dev VM,
 * so the in-memory store performs check-and-record inside one
 * synchronous method, which is atomic with respect to other JS on
 * the same process but is NOT a distributed guarantee. The store
 * interface is the seam where the Redis implementation drops in.
 */
import type {
  Channel,
  EventCategory,
  EventCode,
  Urgency,
} from '../../events/models/event-types';

export const GLOBAL_DAILY_CAP = 12;
export const CHANNEL_DAILY_CAPS: Readonly<Partial<Record<Channel, number>>> = {
  sms: 5,
  push: 8,
  email: 3,
};
export const CATEGORY_HOURLY_CAP = 3;
export const DEFAULT_COOLDOWN_MINUTES = 15;
export const DIGEST_SUGGESTION_THRESHOLD = 8;

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

/** Margin-call event types that are always sent (brief Part A). */
export const MARGIN_CALL_EVENTS: readonly EventCode[] = ['RISK-001', 'RISK-002'];

/**
 * Production sketch, not executed here: one Lua script so the
 * window prune, cap checks and record are a single atomic step.
 */
export const FREQUENCY_CAP_LUA = `
-- KEYS: global, channel, category sorted sets; ARGV: now, windows, caps, member
for i = 1, 3 do redis.call('ZREMRANGEBYSCORE', KEYS[i], '-inf', ARGV[i]) end
if redis.call('ZCARD', KEYS[1]) >= tonumber(ARGV[4]) then return 'global_cap' end
if redis.call('ZCARD', KEYS[2]) >= tonumber(ARGV[5]) then return 'channel_cap' end
if redis.call('ZCARD', KEYS[3]) >= tonumber(ARGV[6]) then return 'category_cap' end
for i = 1, 3 do redis.call('ZADD', KEYS[i], ARGV[7], ARGV[8]) end
return 'allowed'`.trim();

export interface FrequencyCapInput {
  userId: string;
  channel: Channel;
  category: EventCategory;
  eventType: EventCode;
  urgency: Urgency;
  regulatoryMandatory: boolean;
  /** Per-event-type cooldown override in minutes (price alerts). */
  cooldownMinutes?: number;
  now?: Date;
}

export type CapBlockReason =
  | 'global_cap'
  | 'channel_cap'
  | 'category_cap'
  | 'cooldown';

export interface FrequencyCapDecision {
  allowed: boolean;
  blockedBy: readonly CapBlockReason[];
  /** Caps that would have blocked but were bypassed, for audit. */
  bypasses: readonly string[];
  counts: { global24h: number; channel24h: number; category1h: number };
  /** True once the user is past 8/day; suggestion, never a block. */
  suggestDigest: boolean;
  /** When a cooldown block lifts, ISO string. */
  cooldownUntil?: string;
}

interface SendRecord {
  atMs: number;
  channel: Channel;
  category: EventCategory;
  eventType: EventCode;
}

export interface FrequencyCapStore {
  /** Check caps and, when allowed, record the send atomically. */
  tryAcquire(input: FrequencyCapInput): FrequencyCapDecision;
  /** Check caps without recording (gate peeks before the DND step). */
  peek(input: FrequencyCapInput): FrequencyCapDecision;
  /** Record a send already cleared by peek in the same tick. */
  record(input: FrequencyCapInput): void;
  counts(userId: string, channel: Channel, category: EventCategory, now: Date): {
    global24h: number;
    channel24h: number;
    category1h: number;
  };
}

export class InMemoryFrequencyCapStore implements FrequencyCapStore {
  private readonly sends = new Map<string, SendRecord[]>();

  constructor(
    private readonly cooldownOverrides: Readonly<
      Partial<Record<EventCode, number>>
    > = {},
  ) {}

  private window(userId: string, nowMs: number): SendRecord[] {
    const all = this.sends.get(userId) ?? [];
    const kept = all.filter((s) => nowMs - s.atMs < DAY_MS);
    this.sends.set(userId, kept);
    return kept;
  }

  counts(
    userId: string,
    channel: Channel,
    category: EventCategory,
    now: Date,
  ): { global24h: number; channel24h: number; category1h: number } {
    const nowMs = now.getTime();
    const kept = this.window(userId, nowMs);
    return {
      global24h: kept.length,
      channel24h: kept.filter((s) => s.channel === channel).length,
      category1h: kept.filter(
        (s) => s.category === category && nowMs - s.atMs < HOUR_MS,
      ).length,
    };
  }

  peek(input: FrequencyCapInput): FrequencyCapDecision {
    const now = input.now ?? new Date();
    const nowMs = now.getTime();
    const counts = this.counts(input.userId, input.channel, input.category, now);
    const blockedBy: CapBlockReason[] = [];
    const bypasses: string[] = [];
    const isMarginCall = MARGIN_CALL_EVENTS.includes(input.eventType);
    const isCritical = input.urgency === 'CRITICAL';

    if (counts.global24h >= GLOBAL_DAILY_CAP) {
      if (isCritical) bypasses.push('global_cap_critical_bypass');
      else blockedBy.push('global_cap');
    }
    const channelCap = CHANNEL_DAILY_CAPS[input.channel];
    if (channelCap !== undefined && counts.channel24h >= channelCap) {
      if (input.regulatoryMandatory) bypasses.push('channel_cap_regulatory_bypass');
      else blockedBy.push('channel_cap');
    }
    if (counts.category1h >= CATEGORY_HOURLY_CAP) {
      if (isMarginCall) bypasses.push('category_cap_margin_call_bypass');
      else blockedBy.push('category_cap');
    }
    const cooldownMinutes =
      input.cooldownMinutes ??
      this.cooldownOverrides[input.eventType] ??
      DEFAULT_COOLDOWN_MINUTES;
    let cooldownUntil: string | undefined;
    if (cooldownMinutes > 0 && !isMarginCall && !isCritical) {
      const kept = this.window(input.userId, nowMs);
      const last = [...kept].reverse().find((s) => s.eventType === input.eventType);
      if (last !== undefined && nowMs - last.atMs < cooldownMinutes * 60 * 1000) {
        blockedBy.push('cooldown');
        cooldownUntil = new Date(last.atMs + cooldownMinutes * 60 * 1000).toISOString();
      }
    }
    return {
      allowed: blockedBy.length === 0,
      blockedBy,
      bypasses,
      counts,
      suggestDigest: counts.global24h > DIGEST_SUGGESTION_THRESHOLD,
      ...(cooldownUntil === undefined ? {} : { cooldownUntil }),
    };
  }

  record(input: FrequencyCapInput): void {
    const nowMs = (input.now ?? new Date()).getTime();
    const kept = this.window(input.userId, nowMs);
    kept.push({
      atMs: nowMs,
      channel: input.channel,
      category: input.category,
      eventType: input.eventType,
    });
  }

  /**
   * Synchronous check-and-record: no await between peek and record,
   * so no other send in this process can interleave (the in-memory
   * stand-in for the Redis Lua atomic step).
   */
  tryAcquire(input: FrequencyCapInput): FrequencyCapDecision {
    const decision = this.peek(input);
    if (decision.allowed) this.record(input);
    return decision;
  }
}
