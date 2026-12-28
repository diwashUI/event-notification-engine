/**
 * Delivery acknowledgement tracking (brief Day 8): provider
 * callbacks (MSG91 DLR, Twilio status callback, WhatsApp status
 * webhook, client read receipts) arrive out of order and sometimes
 * twice. The tracker folds them into one monotonic state per
 * channel attempt and one rollup per notification, so a late
 * "sent" can never overwrite a "delivered", and a "failed" after
 * "delivered" is recorded as a conflict, not applied.
 *
 * In-memory here. Production persists every transition to the
 * Day 2 notification_state_log table (state, timestamp, actor,
 * metadata); the shapes below mirror that. Webhook endpoints that
 * feed applyCallback are API work (Day 12/13); Day 8 owns the
 * folding rules and the parsers already built on Day 7.
 */
import type {
  DeliveryResult,
  DeliveryStatus,
  DeliveryStatusValue,
  ProviderChannel,
} from '../../delivery/providers/types';

/** Forward progress rank; failed/rejected handled separately. */
const PROGRESS_RANK: Partial<Record<DeliveryStatusValue, number>> = {
  accepted: 1,
  sent: 2,
  delivered: 3,
  read: 4,
};

export interface ChannelAck {
  channel: ProviderChannel;
  providerKey: string;
  providerMessageId: string | undefined;
  status: DeliveryStatusValue;
  firstAttemptAt: string;
  updatedAt: string;
  deliveredAt: string | undefined;
  /** Callbacks that arrived but could not move state forward. */
  conflicts: { status: DeliveryStatusValue; at: string; reason: string }[];
}

export interface NotificationAck {
  notificationId: string;
  channels: ChannelAck[];
  /** Best channel state: read > delivered > sent > accepted > failed. */
  overallStatus: DeliveryStatusValue | 'pending';
  ackedChannels: ProviderChannel[];
  pendingChannels: ProviderChannel[];
  failedChannels: ProviderChannel[];
}

export interface CallbackOutcome {
  matched: boolean;
  applied: boolean;
  reason: string;
}

export class AckTracker {
  private readonly byNotification = new Map<string, Map<ProviderChannel, ChannelAck>>();
  /** providerKey + providerMessageId -> notification + channel. */
  private readonly byProviderMessage = new Map<
    string,
    { notificationId: string; channel: ProviderChannel }
  >();
  private readonly now: () => number;

  constructor(now: () => number = () => Date.now()) {
    this.now = now;
  }

  /** Register a send attempt so its callbacks can be matched. */
  recordAttempt(notificationId: string, result: DeliveryResult): ChannelAck {
    const channels = this.byNotification.get(notificationId) ?? new Map();
    this.byNotification.set(notificationId, channels);
    const existing = channels.get(result.channel);
    const ack: ChannelAck = {
      channel: result.channel,
      providerKey: result.providerKey,
      providerMessageId: result.providerMessageId,
      status: result.status,
      firstAttemptAt: existing?.firstAttemptAt ?? result.attemptedAt,
      updatedAt: result.attemptedAt,
      deliveredAt:
        result.status === 'delivered' || result.status === 'read'
          ? result.attemptedAt
          : existing?.deliveredAt,
      conflicts: existing?.conflicts ?? [],
    };
    channels.set(result.channel, ack);
    if (result.providerMessageId !== undefined) {
      this.byProviderMessage.set(`${result.providerKey}:${result.providerMessageId}`, {
        notificationId,
        channel: result.channel,
      });
    }
    return ack;
  }

  /**
   * Fold one provider callback in. Unknown message ids are
   * reported unmatched (orphan callback), never guessed onto a
   * notification.
   */
  applyCallback(status: DeliveryStatus): CallbackOutcome {
    const target = this.byProviderMessage.get(
      `${status.providerKey}:${status.providerMessageId}`,
    );
    if (target === undefined) {
      return { matched: false, applied: false, reason: 'unknown provider message id' };
    }
    const ack = this.byNotification.get(target.notificationId)?.get(target.channel);
    if (ack === undefined) {
      return { matched: false, applied: false, reason: 'attempt record missing' };
    }
    const at = status.updatedAt || new Date(this.now()).toISOString();
    const currentRank = PROGRESS_RANK[ack.status] ?? 0;
    const nextRank = PROGRESS_RANK[status.status];

    if (nextRank !== undefined) {
      if (nextRank > currentRank) {
        ack.status = status.status;
        ack.updatedAt = at;
        if (status.status === 'delivered' || status.status === 'read') {
          ack.deliveredAt = ack.deliveredAt ?? at;
        }
        return { matched: true, applied: true, reason: `advanced to ${status.status}` };
      }
      ack.conflicts.push({
        status: status.status,
        at,
        reason: `out-of-order or duplicate: already ${ack.status}`,
      });
      return { matched: true, applied: false, reason: `already ${ack.status}` };
    }

    if (status.status === 'failed' || status.status === 'rejected') {
      if (currentRank >= (PROGRESS_RANK.delivered as number)) {
        ack.conflicts.push({
          status: status.status,
          at,
          reason: `failure after ${ack.status}; delivery evidence wins`,
        });
        return { matched: true, applied: false, reason: `already ${ack.status}` };
      }
      ack.status = status.status;
      ack.updatedAt = at;
      return { matched: true, applied: true, reason: `marked ${status.status}` };
    }

    ack.conflicts.push({ status: status.status, at, reason: 'non-progress status ignored' });
    return { matched: true, applied: false, reason: `status ${status.status} does not advance` };
  }

  getNotification(notificationId: string): NotificationAck | undefined {
    const channels = this.byNotification.get(notificationId);
    if (channels === undefined) return undefined;
    const list = [...channels.values()];
    const acked = list
      .filter((c) => c.status === 'delivered' || c.status === 'read')
      .map((c) => c.channel);
    const failed = list
      .filter((c) => c.status === 'failed' || c.status === 'rejected')
      .map((c) => c.channel);
    const pending = list
      .filter((c) => !acked.includes(c.channel) && !failed.includes(c.channel))
      .map((c) => c.channel);
    const best = list.reduce<DeliveryStatusValue | 'pending'>((acc, c) => {
      const rank = PROGRESS_RANK[c.status] ?? 0;
      const accRank = acc === 'pending' ? 0 : (PROGRESS_RANK[acc] ?? 0);
      return rank > accRank ? c.status : acc;
    }, 'pending');
    return {
      notificationId,
      channels: list,
      overallStatus:
        best !== 'pending' ? best : failed.length === list.length ? 'failed' : 'pending',
      ackedChannels: acked,
      pendingChannels: pending,
      failedChannels: failed,
    };
  }
}
