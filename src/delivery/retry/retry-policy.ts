/**
 * Retry policies and exponential backoff (brief Day 9, Section A9.1).
 *
 * Brief formula: retryDelay = min(baseDelay * 2^attempt +
 * randomJitter(0, 1000), maxDelay), with attempt 1 landing at
 * roughly baseDelay..baseDelay+1s (A9.1 worked example: base 1000ms
 * gives attempt 1 ~1-2s, attempt 2 ~2-3s, attempt 3 ~4-5s), so the
 * exponent is attempt-1 for 1-based retry attempts.
 *
 * Priority table is A9.1 verbatim. Note A9.1 labels LOW as "(5)"
 * while the ingestion API priority enum is 1..4 (LOW = 4, see
 * URGENCY_PRIORITY); the retry numbers are unaffected.
 */
import type { Urgency } from '../../events/models/event-types';

export interface RetryPolicy {
  urgency: Urgency;
  maxRetries: number;
  baseDelayMs: number;
  maxDelayMs: number;
  /** Jitter is uniform in [0, jitterMs]. Brief: 1000ms. */
  jitterMs: number;
}

export const RETRY_POLICIES: Readonly<Record<Urgency, RetryPolicy>> = {
  CRITICAL: { urgency: 'CRITICAL', maxRetries: 10, baseDelayMs: 500, maxDelayMs: 60_000, jitterMs: 1_000 },
  HIGH: { urgency: 'HIGH', maxRetries: 5, baseDelayMs: 1_000, maxDelayMs: 300_000, jitterMs: 1_000 },
  MEDIUM: { urgency: 'MEDIUM', maxRetries: 3, baseDelayMs: 5_000, maxDelayMs: 1_800_000, jitterMs: 1_000 },
  LOW: { urgency: 'LOW', maxRetries: 2, baseDelayMs: 30_000, maxDelayMs: 7_200_000, jitterMs: 1_000 },
};

export function retryPolicyFor(urgency: Urgency): RetryPolicy {
  return RETRY_POLICIES[urgency];
}

/**
 * Delay before retry number `attempt` (1-based: 1 = first retry
 * after the initial send failed). `random` is injectable for tests
 * and must return [0, 1).
 */
export function backoffDelayMs(
  policy: RetryPolicy,
  attempt: number,
  random: () => number = Math.random,
): number {
  if (!Number.isInteger(attempt) || attempt < 1) {
    throw new RangeError(`retry attempt must be a positive integer, got ${attempt}`);
  }
  const exponential = policy.baseDelayMs * 2 ** (attempt - 1);
  const jitter = Math.floor(random() * (policy.jitterMs + 1));
  return Math.min(exponential + jitter, policy.maxDelayMs);
}

/** True while another retry is allowed after `attemptsMade` retries. */
export function canRetry(policy: RetryPolicy, attemptsMade: number): boolean {
  return attemptsMade < policy.maxRetries;
}
