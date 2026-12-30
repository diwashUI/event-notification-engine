/**
 * Retry budget (brief Day 9): cap how many retries may be scheduled
 * in a rolling window so a provider outage cannot turn into a retry
 * storm / thundering herd when the provider recovers (brief Part C
 * failure mode). The brief gives no numbers, so the defaults below
 * are labelled assumptions, overridable per deployment: at most
 * 600 retries scheduled per rolling minute per key (provider or
 * channel). CRITICAL bypasses the budget, matching the frequency
 * cap rule that critical alerts are never throttled; every other
 * priority is shed to the DLQ (classification transient) when the
 * budget is exhausted, where an operator can replay it manually
 * instead of it hammering a recovering provider.
 */
import type { Urgency } from '../../events/models/event-types';

export interface RetryBudgetOptions {
  windowMs?: number;
  maxRetriesPerWindow?: number;
  criticalBypasses?: boolean;
  now?: () => number;
}

export interface RetryBudgetSnapshot {
  key: string;
  usedInWindow: number;
  maxRetriesPerWindow: number;
  windowMs: number;
  remaining: number;
}

export class RetryBudget {
  private readonly windowMs: number;
  private readonly maxRetriesPerWindow: number;
  private readonly criticalBypasses: boolean;
  private readonly now: () => number;
  private readonly scheduledAt = new Map<string, number[]>();

  constructor(options: RetryBudgetOptions = {}) {
    this.windowMs = options.windowMs ?? 60_000;
    this.maxRetriesPerWindow = options.maxRetriesPerWindow ?? 600;
    this.criticalBypasses = options.criticalBypasses ?? true;
    this.now = options.now ?? ((): number => Date.now());
  }

  /** Consume one retry slot for `key`; false when the budget is spent. */
  tryConsume(key: string, urgency: Urgency): boolean {
    if (urgency === 'CRITICAL' && this.criticalBypasses) return true;
    const times = this.prune(key);
    if (times.length >= this.maxRetriesPerWindow) return false;
    times.push(this.now());
    this.scheduledAt.set(key, times);
    return true;
  }

  snapshot(key: string): RetryBudgetSnapshot {
    const used = this.prune(key).length;
    return {
      key,
      usedInWindow: used,
      maxRetriesPerWindow: this.maxRetriesPerWindow,
      windowMs: this.windowMs,
      remaining: Math.max(0, this.maxRetriesPerWindow - used),
    };
  }

  private prune(key: string): number[] {
    const cutoff = this.now() - this.windowMs;
    const kept = (this.scheduledAt.get(key) ?? []).filter((t) => t > cutoff);
    this.scheduledAt.set(key, kept);
    return kept;
  }
}
