import {
  RETRY_POLICIES,
  backoffDelayMs,
  canRetry,
  retryPolicyFor,
} from '../../src/delivery/retry/retry-policy';
import { InMemorySortedSet } from '../../src/delivery/retry/sorted-set';
import { RetryBudget } from '../../src/delivery/retry/retry-budget';

describe('priority retry policies (brief A9.1)', () => {
  it('matches the brief table for all four priorities', () => {
    expect(RETRY_POLICIES.CRITICAL).toMatchObject({ maxRetries: 10, baseDelayMs: 500, maxDelayMs: 60_000 });
    expect(RETRY_POLICIES.HIGH).toMatchObject({ maxRetries: 5, baseDelayMs: 1_000, maxDelayMs: 300_000 });
    expect(RETRY_POLICIES.MEDIUM).toMatchObject({ maxRetries: 3, baseDelayMs: 5_000, maxDelayMs: 1_800_000 });
    expect(RETRY_POLICIES.LOW).toMatchObject({ maxRetries: 2, baseDelayMs: 30_000, maxDelayMs: 7_200_000 });
  });

  it('retryPolicyFor returns the policy for the urgency', () => {
    expect(retryPolicyFor('HIGH').maxRetries).toBe(5);
  });
});

describe('exponential backoff with jitter', () => {
  const noJitter = (): number => 0;

  it('doubles each attempt from the base delay (A9.1 worked example)', () => {
    const policy = retryPolicyFor('HIGH'); // base 1000ms
    expect(backoffDelayMs(policy, 1, noJitter)).toBe(1_000);
    expect(backoffDelayMs(policy, 2, noJitter)).toBe(2_000);
    expect(backoffDelayMs(policy, 3, noJitter)).toBe(4_000);
    expect(backoffDelayMs(policy, 4, noJitter)).toBe(8_000);
    expect(backoffDelayMs(policy, 5, noJitter)).toBe(16_000);
  });

  it('adds jitter in [0, 1000]ms', () => {
    const policy = retryPolicyFor('HIGH');
    expect(backoffDelayMs(policy, 1, () => 0.5)).toBe(1_500);
    const nearMax = backoffDelayMs(policy, 1, () => 0.9999);
    expect(nearMax).toBeGreaterThanOrEqual(1_000);
    expect(nearMax).toBeLessThanOrEqual(2_000);
  });

  it('caps at maxDelay even with jitter', () => {
    const policy = retryPolicyFor('CRITICAL'); // max 60s
    expect(backoffDelayMs(policy, 10, () => 0.9999)).toBe(60_000);
    expect(backoffDelayMs(retryPolicyFor('LOW'), 2, noJitter)).toBe(60_000);
  });

  it('rejects non-positive or fractional attempts', () => {
    const policy = retryPolicyFor('HIGH');
    expect(() => backoffDelayMs(policy, 0)).toThrow(RangeError);
    expect(() => backoffDelayMs(policy, 1.5)).toThrow(RangeError);
  });

  it('canRetry stops exactly at maxRetries', () => {
    expect(canRetry(retryPolicyFor('LOW'), 1)).toBe(true);
    expect(canRetry(retryPolicyFor('LOW'), 2)).toBe(false);
    expect(canRetry(retryPolicyFor('CRITICAL'), 9)).toBe(true);
    expect(canRetry(retryPolicyFor('CRITICAL'), 10)).toBe(false);
  });
});

describe('in-memory sorted set (Redis ZADD/ZRANGEBYSCORE semantics)', () => {
  it('orders by score, then lexicographically for ties', () => {
    const set = new InMemorySortedSet();
    set.zadd('b:sms', 100);
    set.zadd('a:sms', 100);
    set.zadd('c:sms', 50);
    expect(set.zrangeByScore(Number.NEGATIVE_INFINITY, Number.POSITIVE_INFINITY).map((e) => e.member))
      .toEqual(['c:sms', 'a:sms', 'b:sms']);
  });

  it('re-adding a member updates its score without duplicating', () => {
    const set = new InMemorySortedSet();
    expect(set.zadd('n1:sms', 100)).toBe(true);
    expect(set.zadd('n1:sms', 500)).toBe(false);
    expect(set.zcard()).toBe(1);
    expect(set.zscore('n1:sms')).toBe(500);
  });

  it('range bounds are inclusive and limit applies', () => {
    const set = new InMemorySortedSet();
    set.zadd('a', 10);
    set.zadd('b', 20);
    set.zadd('c', 30);
    expect(set.zrangeByScore(10, 20).map((e) => e.member)).toEqual(['a', 'b']);
    expect(set.zrangeByScore(0, 100, 2)).toHaveLength(2);
    expect(set.zrangeByScore(31, 100)).toEqual([]);
  });

  it('zrem removes and reports existence', () => {
    const set = new InMemorySortedSet();
    set.zadd('a', 1);
    expect(set.zrem('a')).toBe(true);
    expect(set.zrem('a')).toBe(false);
    expect(set.zscore('a')).toBeUndefined();
  });

  it('claimDue removes due entries so they are claimed once', () => {
    const set = new InMemorySortedSet();
    set.zadd('due1', 100);
    set.zadd('due2', 200);
    set.zadd('later', 1_000);
    expect(set.claimDue(200, 10).map((e) => e.member)).toEqual(['due1', 'due2']);
    expect(set.claimDue(200, 10)).toEqual([]);
    expect(set.zcard()).toBe(1);
  });
});

describe('retry budget', () => {
  it('sheds retries past the per-window cap, per key', () => {
    let now = 1_000_000;
    const budget = new RetryBudget({ windowMs: 60_000, maxRetriesPerWindow: 2, now: (): number => now });
    expect(budget.tryConsume('msg91', 'HIGH')).toBe(true);
    expect(budget.tryConsume('msg91', 'HIGH')).toBe(true);
    expect(budget.tryConsume('msg91', 'HIGH')).toBe(false);
    expect(budget.tryConsume('twilio', 'HIGH')).toBe(true);
    now += 61_000;
    expect(budget.tryConsume('msg91', 'HIGH')).toBe(true);
  });

  it('CRITICAL bypasses the budget by default, not when disabled', () => {
    const budget = new RetryBudget({ maxRetriesPerWindow: 0, now: (): number => 0 });
    expect(budget.tryConsume('msg91', 'CRITICAL')).toBe(true);
    expect(budget.tryConsume('msg91', 'LOW')).toBe(false);
    const strict = new RetryBudget({ maxRetriesPerWindow: 0, criticalBypasses: false, now: (): number => 0 });
    expect(strict.tryConsume('msg91', 'CRITICAL')).toBe(false);
  });

  it('snapshot reports usage and remaining', () => {
    const budget = new RetryBudget({ maxRetriesPerWindow: 3, now: (): number => 5_000 });
    budget.tryConsume('fcm', 'MEDIUM');
    expect(budget.snapshot('fcm')).toMatchObject({ usedInWindow: 1, remaining: 2 });
    expect(budget.snapshot('apns')).toMatchObject({ usedInWindow: 0, remaining: 3 });
  });
});
