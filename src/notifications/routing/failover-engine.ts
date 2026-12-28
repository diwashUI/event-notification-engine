/**
 * Delivery routing and failover engine (brief Day 8).
 *
 * Takes the Day 3 routing decision's ordered channels and actually
 * delivers, with the saga-style compensating fallbacks the brief
 * asks for:
 *   - Provider failover inside a channel: MSG91 -> Twilio,
 *     FCM -> APNS, in registry priority order, on retryable
 *     failures (transient 5xx/429, circuit open, rate limited) and
 *     on quota exhaustion. Permanent failures stop the channel.
 *     A DND block NEVER fails over: switching SMS provider to get
 *     around a TRAI DND/consent block would defeat compliance.
 *   - Channel failover across channels for non-urgent events:
 *     channels are tried in priority-weighted score order until
 *     one accepts; the rest are recorded as skipped, not sent.
 *   - Multi-channel fan-out for CRITICAL/HIGH (and regulatory
 *     mandatory) events: every routed channel is attempted in
 *     parallel, because a margin call must not wait on one channel.
 *   - Idempotency in failover: one derived key per channel
 *     (`<key>:<channel>`) is reused across that channel's providers,
 *     and a completed fan-out replayed with the same key returns
 *     the first result without sending again. A fan-out where
 *     every channel failed retryably is NOT cached, so Day 9
 *     retry can reuse the key.
 *   - Ack tracking: every attempt is registered with the
 *     AckTracker so provider callbacks can advance state.
 *
 * Retry with backoff and the DLQ are Day 9; this engine makes one
 * pass across providers/channels and reports honestly.
 */
import type { ProviderRegistry } from '../../delivery/providers/registry';
import type {
  DeliveryRequest,
  DeliveryResult,
  ProviderChannel,
} from '../../delivery/providers/types';
import type { Channel, EventCode, Urgency } from '../../events/models/event-types';
import { AckTracker } from './ack-tracker';
import { rankChannels, type ChannelScore } from './channel-scoring';

export interface ChannelTarget {
  channel: Channel;
  /** Channel address: E.164 phone, email, device token, or user id. */
  recipient: string;
  /**
   * Per-provider address override. Push needs this: an FCM
   * registration token is not an APNS device token, so FCM -> APNS
   * failover must send to the APNS token stored for the device.
   */
  recipientsByProvider?: Readonly<Record<string, string>> | undefined;
  subject?: string | undefined;
  title?: string | undefined;
  body: string;
}

export interface FanOutRequest {
  notificationId: string;
  eventType?: EventCode | undefined;
  urgency: Urgency;
  /** Regulatory mandatory events always fan out (Day 3 decision). */
  regulatoryMandatory?: boolean | undefined;
  /** Routed channels with rendered content, any order; engine ranks. */
  targets: readonly ChannelTarget[];
  engagement?: Partial<Record<Channel, number>> | undefined;
  idempotencyKey: string;
  /** Override the urgency default: fanout = all channels in parallel. */
  mode?: 'fanout' | 'first_success' | undefined;
}

export type ChannelOutcomeStatus =
  | 'accepted'
  | 'delivered'
  | 'failed'
  | 'rejected'
  | 'skipped'
  | 'no_provider';

export interface ChannelOutcome {
  channel: Channel;
  status: ChannelOutcomeStatus;
  score: ChannelScore;
  /** Every provider attempt on this channel, in order. */
  attempts: DeliveryResult[];
  providerUsed: string | undefined;
  /** Attempts beyond the first provider on this channel. */
  failoverCount: number;
  reason: string;
}

export interface FanOutResult {
  notificationId: string;
  mode: 'fanout' | 'first_success';
  /** delivered/accepted = at least one channel took it; partial =
   * some channels failed while another succeeded (fan-out). */
  overallStatus: 'delivered' | 'accepted' | 'partial' | 'failed' | 'rejected';
  channels: ChannelOutcome[];
  totalCostPaisa: number;
  /** True when returned from the idempotency cache, nothing sent. */
  replayed: boolean;
}

const SUCCESS_STATUSES = new Set(['accepted', 'sent', 'delivered', 'read']);

/** Fail over to the next provider on this result? */
export function shouldFailOver(result: DeliveryResult): boolean {
  if (SUCCESS_STATUSES.has(result.status)) return false;
  if (result.errorCode === 'dnd_blocked') return false; // compliance, never bypass
  if (result.errorCode === 'quota_exceeded') return true; // other provider may have quota
  return result.retryable;
}

export class FailoverEngine {
  private readonly registry: ProviderRegistry;
  readonly ackTracker: AckTracker;
  private readonly completed = new Map<string, FanOutResult>();
  private readonly inFlight = new Map<string, Promise<FanOutResult>>();

  constructor(registry: ProviderRegistry, ackTracker: AckTracker = new AckTracker()) {
    this.registry = registry;
    this.ackTracker = ackTracker;
  }

  async deliver(request: FanOutRequest): Promise<FanOutResult> {
    const cacheKey = `${request.notificationId}:${request.idempotencyKey}`;
    const done = this.completed.get(cacheKey);
    if (done !== undefined) return { ...done, replayed: true };
    const pending = this.inFlight.get(cacheKey);
    if (pending !== undefined) return pending;

    const run = this.execute(request).then((result) => {
      this.inFlight.delete(cacheKey);
      // Cache only outcomes where something was accepted/delivered
      // or permanently rejected. All-retryable failure stays
      // uncached so Day 9 retry with the same key really retries.
      if (result.overallStatus !== 'failed') {
        this.completed.set(cacheKey, result);
      }
      return result;
    });
    this.inFlight.set(cacheKey, run);
    return run;
  }

  private async execute(request: FanOutRequest): Promise<FanOutResult> {
    const mode =
      request.mode ??
      (request.regulatoryMandatory || request.urgency === 'CRITICAL' || request.urgency === 'HIGH'
        ? 'fanout'
        : 'first_success');
    const ranked = rankChannels(
      request.targets.map((t) => t.channel),
      request.urgency,
      request.engagement,
    );
    const targetByChannel = new Map(request.targets.map((t) => [t.channel, t]));

    let outcomes: ChannelOutcome[];
    if (mode === 'fanout') {
      outcomes = await Promise.all(
        ranked.map((score) =>
          this.deliverChannel(request, targetByChannel.get(score.channel) as ChannelTarget, score),
        ),
      );
    } else {
      outcomes = [];
      let succeeded = false;
      for (const score of ranked) {
        const target = targetByChannel.get(score.channel) as ChannelTarget;
        if (succeeded) {
          outcomes.push({
            channel: score.channel,
            status: 'skipped',
            score,
            attempts: [],
            providerUsed: undefined,
            failoverCount: 0,
            reason: 'earlier channel accepted; channel failover not needed',
          });
          continue;
        }
        const outcome = await this.deliverChannel(request, target, score);
        outcomes.push(outcome);
        succeeded = outcome.status === 'accepted' || outcome.status === 'delivered';
      }
    }

    const succeeded = outcomes.filter(
      (o) => o.status === 'accepted' || o.status === 'delivered',
    );
    const failed = outcomes.filter((o) => o.status === 'failed' || o.status === 'no_provider');
    const overallStatus: FanOutResult['overallStatus'] =
      succeeded.length === 0
        ? failed.length > 0
          ? 'failed'
          : 'rejected'
        : outcomes.some((o) => o.status === 'delivered')
          ? failed.length > 0 && mode === 'fanout'
            ? 'partial'
            : 'delivered'
          : failed.length > 0 && mode === 'fanout'
            ? 'partial'
            : 'accepted';

    return {
      notificationId: request.notificationId,
      mode,
      overallStatus,
      channels: outcomes,
      totalCostPaisa: outcomes.reduce(
        (sum, o) => sum + o.attempts.reduce((s, a) => s + (a.costPaisa ?? 0), 0),
        0,
      ),
      replayed: false,
    };
  }

  private async deliverChannel(
    request: FanOutRequest,
    target: ChannelTarget,
    score: ChannelScore,
  ): Promise<ChannelOutcome> {
    if (target.channel === 'call') {
      // Brief taxonomy includes call for margin events but defines
      // no voice provider; record it, never fake a call.
      return {
        channel: target.channel,
        status: 'no_provider',
        score,
        attempts: [],
        providerUsed: undefined,
        failoverCount: 0,
        reason: 'no voice-call provider in the brief; channel recorded, not attempted',
      };
    }
    const providers = this.registry.forChannel(target.channel as ProviderChannel);
    if (providers.length === 0) {
      return {
        channel: target.channel,
        status: 'no_provider',
        score,
        attempts: [],
        providerUsed: undefined,
        failoverCount: 0,
        reason: `no provider registered for channel ${target.channel}`,
      };
    }

    const attempts: DeliveryResult[] = [];
    for (const provider of providers) {
      const deliveryRequest: DeliveryRequest = {
        notificationId: request.notificationId,
        recipient: target.recipientsByProvider?.[provider.key] ?? target.recipient,
        subject: target.subject,
        title: target.title,
        body: target.body,
        eventType: request.eventType,
        // Same derived key across this channel's providers:
        // idempotency holds through the failover switch.
        idempotencyKey: `${request.idempotencyKey}:${target.channel}`,
      };
      const result = await provider.send(deliveryRequest);
      attempts.push(result);
      this.ackTracker.recordAttempt(request.notificationId, result);
      if (SUCCESS_STATUSES.has(result.status)) {
        return {
          channel: target.channel,
          status: result.status === 'delivered' || result.status === 'read' ? 'delivered' : 'accepted',
          score,
          attempts,
          providerUsed: provider.key,
          failoverCount: attempts.length - 1,
          reason:
            attempts.length > 1
              ? `failed over to ${provider.key} after ${attempts.length - 1} attempt(s)`
              : `accepted by ${provider.key}`,
        };
      }
      if (!shouldFailOver(result)) {
        return {
          channel: target.channel,
          status: 'rejected',
          score,
          attempts,
          providerUsed: undefined,
          failoverCount: attempts.length - 1,
          reason: `permanent failure at ${provider.key}: ${result.errorCode ?? result.status}; no failover`,
        };
      }
      // Retryable: fall through to the next provider on this channel.
    }

    const last = attempts.at(-1);
    return {
      channel: target.channel,
      status: 'failed',
      score,
      attempts,
      providerUsed: undefined,
      failoverCount: Math.max(0, attempts.length - 1),
      reason: `all ${providers.length} provider(s) failed retryably; last: ${last?.errorCode ?? last?.status}`,
    };
  }
}
