/**
 * Retry worker + DLQ consumer (brief Day 9). A failed delivery is
 * classified first: permanent and configuration failures go
 * straight to the DLQ (retrying cannot fix a dead token or a bad
 * API key), transient failures are scheduled on the sorted set at
 * now + backoff while the priority policy and the retry budget
 * allow, and anything that exhausts retries lands in the DLQ.
 * pollDue() is the worker tick: claim due members, re-attempt via
 * the injected deliver callback, reschedule or dead-letter.
 * Manual DLQ retry re-schedules an entry with a fresh attempt
 * budget for an operator who fixed the root cause.
 */
import type { Channel, EventCode, Urgency } from '../../events/models/event-types';
import { classifyFailure, type DlqEntry, type DlqStore, type FailureInfo } from './dlq';
import { backoffDelayMs, canRetry, retryPolicyFor } from './retry-policy';
import type { RetryBudget } from './retry-budget';
import type { RetryScheduler } from './sorted-set';

export interface FailedDelivery {
  notificationId: string;
  userId: string;
  eventCode: EventCode;
  channel: Channel;
  urgency: Urgency;
  /** Budget key, typically the provider key. */
  providerKey: string;
  failureReason: string;
  failure: FailureInfo;
  payload?: Readonly<Record<string, unknown>> | undefined;
  /** Retries already attempted before this failure. Default 0. */
  attemptsMade?: number | undefined;
  firstFailedAtMs?: number | undefined;
  /** Set when this failure is a manual DLQ retry coming back. */
  dlqEntryId?: string | undefined;
}

export type ScheduleOutcome =
  | { action: 'scheduled'; member: string; retryAtMs: number; attempt: number; delayMs: number }
  | { action: 'dlq'; entry: DlqEntry; reason: 'permanent' | 'configuration' | 'max_retries' | 'retry_budget' };

export interface RetryJob extends FailedDelivery {
  attempt: number;
}

/** Re-attempt delivery; resolve on success, throw/return failure info. */
export type DeliverFn = (job: RetryJob) => Promise<FailureInfo | undefined>;

export interface RetryWorkerOptions {
  scheduler: RetryScheduler;
  dlq: DlqStore;
  budget: RetryBudget;
  now?: () => number;
  random?: () => number;
}

export class RetryWorker {
  private readonly scheduler: RetryScheduler;
  private readonly dlq: DlqStore;
  private readonly budget: RetryBudget;
  private readonly now: () => number;
  private readonly random: () => number;
  private readonly jobs = new Map<string, RetryJob>();

  constructor(options: RetryWorkerOptions) {
    this.scheduler = options.scheduler;
    this.dlq = options.dlq;
    this.budget = options.budget;
    this.now = options.now ?? ((): number => Date.now());
    this.random = options.random ?? Math.random;
  }

  /** Sorted-set member for a notification+channel retry. */
  static memberFor(notificationId: string, channel: Channel): string {
    return `${notificationId}:${channel}`;
  }

  handleFailure(failed: FailedDelivery): ScheduleOutcome {
    const classification = classifyFailure(failed.failure);
    if (classification !== 'transient') {
      return { action: 'dlq', entry: this.toDlq(failed), reason: classification };
    }
    const policy = retryPolicyFor(failed.urgency);
    const attemptsMade = failed.attemptsMade ?? 0;
    if (!canRetry(policy, attemptsMade)) {
      return { action: 'dlq', entry: this.toDlq(failed), reason: 'max_retries' };
    }
    if (!this.budget.tryConsume(failed.providerKey, failed.urgency)) {
      const shed: FailedDelivery = {
        ...failed,
        failureReason: `retry_budget_exhausted: ${failed.failureReason}`,
        failure: { ...failed.failure, errorCode: 'RETRY_BUDGET_EXHAUSTED' },
      };
      return { action: 'dlq', entry: this.toDlq(shed), reason: 'retry_budget' };
    }
    const attempt = attemptsMade + 1;
    const delayMs = backoffDelayMs(policy, attempt, this.random);
    const retryAtMs = this.now() + delayMs;
    const member = RetryWorker.memberFor(failed.notificationId, failed.channel);
    this.jobs.set(member, { ...failed, attemptsMade, attempt });
    this.scheduler.zadd(member, retryAtMs);
    return { action: 'scheduled', member, retryAtMs, attempt, delayMs };
  }

  /**
   * One worker tick: claim due retries and re-attempt them.
   * Returns per-job outcomes for logging/tests.
   */
  async pollDue(deliver: DeliverFn, limit = 100): Promise<{ member: string; outcome: string }[]> {
    const due = this.scheduler.claimDue(this.now(), limit);
    const results: { member: string; outcome: string }[] = [];
    for (const { member } of due) {
      const job = this.jobs.get(member);
      if (job === undefined) {
        results.push({ member, outcome: 'orphaned' });
        continue;
      }
      this.jobs.delete(member);
      const failure = await deliver(job);
      if (failure === undefined) {
        if (job.dlqEntryId !== undefined) this.dlq.markResolved(job.dlqEntryId, 'retry-worker');
        results.push({ member, outcome: 'delivered' });
        continue;
      }
      const next = this.handleFailure({
        ...job,
        failure,
        failureReason: failure.errorMessage ?? failure.errorCode ?? 'retry failed',
        attemptsMade: job.attempt,
      });
      results.push({ member, outcome: next.action === 'scheduled' ? 'rescheduled' : `dlq:${next.reason}` });
    }
    return results;
  }

  /**
   * Operator manual retry from the DLQ dashboard: re-schedule the
   * entry for immediate attempt with a fresh retry budget. The
   * entry stays 'retrying' until the attempt resolves it or fails
   * back to pending.
   */
  manualRetry(entryId: string, operator: string): ScheduleOutcome | undefined {
    const entry = this.dlq.get(entryId);
    if (entry === undefined || entry.status === 'resolved' || entry.status === 'discarded') {
      return undefined;
    }
    const member = RetryWorker.memberFor(entry.notificationId, entry.channel);
    this.jobs.set(member, {
      notificationId: entry.notificationId,
      userId: entry.userId,
      eventCode: entry.eventCode,
      channel: entry.channel,
      urgency: entry.urgency,
      providerKey: 'manual-retry',
      failureReason: entry.failureReason,
      failure: { errorCode: entry.errorCode, retryable: true },
      payload: entry.payload,
      attemptsMade: 0,
      dlqEntryId: entry.id,
      attempt: 1,
    });
    const retryAtMs = this.now();
    this.scheduler.zadd(member, retryAtMs);
    this.dlq.markRetrying(entry.id, retryAtMs, operator);
    return { action: 'scheduled', member, retryAtMs, attempt: 1, delayMs: 0 };
  }

  pendingRetries(): number {
    return this.scheduler.zcard();
  }

  private toDlq(failed: FailedDelivery): DlqEntry {
    if (failed.dlqEntryId !== undefined) {
      const existing = this.dlq.markFailedAgain(failed.dlqEntryId, failed.failureReason);
      if (existing !== undefined) return existing;
    }
    return this.dlq.add({
      notificationId: failed.notificationId,
      userId: failed.userId,
      eventCode: failed.eventCode,
      channel: failed.channel,
      urgency: failed.urgency,
      failureReason: failed.failureReason,
      failure: failed.failure,
      payload: failed.payload,
      attemptCount: failed.attemptsMade ?? 0,
      firstFailedAtMs: failed.firstFailedAtMs,
    });
  }
}
