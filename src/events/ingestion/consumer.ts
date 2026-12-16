/**
 * Ingestion consumer group with manual offset management (brief Day 3).
 *
 * Per record, in order: deserialise and validate -> claim the Redis
 * `process:` dedup key -> enrich -> route -> hand the routed notification
 * to the sink -> only then commit the offset. That ordering is the
 * at-least-once contract:
 * - Crash before commit: the record is redelivered; the dedup claim (if
 *   routing already happened) makes the redelivery a no-op that just
 *   commits.
 * - Transient failure (sink/enrichment error): the dedup claim is
 *   released and the offset is NOT committed, so the next poll retries
 *   the same record. The batch stops there to preserve per-partition
 *   ordering.
 * - Poison record (bad JSON, schema-version mismatch, invalid payload,
 *   unknown user): published to `notification-dlq` with the failure
 *   reason, then committed, so one bad record cannot block a partition.
 *   DLQ triage/replay is Day 9.
 */
import { randomUUID } from 'node:crypto';
import {
  KAFKA_TOPICS,
  consumerConfig,
  partitionForUser,
  partitionsFor,
  type ConsumerConfig,
} from '../../config/kafka';
import type { DedupStore } from '../../notifications/engine/dedup';
import {
  UnknownUserError,
  enrichEvent,
  type EnrichedEvent,
  type UserContextProvider,
} from '../../notifications/engine/enrichment';
import { routeEvent, type RoutingDecision } from '../../notifications/routing/routing-engine';
import { deserialiseEvent } from '../serialisation/event-serialiser';
import type { BrokerRecord, MessageBroker } from './broker';

export interface RoutedNotification {
  notificationId: string;
  enriched: EnrichedEvent;
  routing: RoutingDecision;
  /** Lifecycle state after routing (state machine proper: later days). */
  status: 'ROUTED';
  routedAt: string;
  source: { topic: string; partition: number; offset: number };
}

/** Downstream handoff: RabbitMQ delivery queues from Day 7/8. */
export interface RoutedNotificationSink {
  accept(notification: RoutedNotification): Promise<void>;
}

export class InMemoryRoutedSink implements RoutedNotificationSink {
  readonly notifications: RoutedNotification[] = [];

  accept(notification: RoutedNotification): Promise<void> {
    this.notifications.push(notification);
    return Promise.resolve();
  }
}

export interface ConsumeSummary {
  fetched: number;
  routed: number;
  duplicatesSkipped: number;
  deadLettered: number;
  /** Records left uncommitted for redelivery after a transient failure. */
  deferred: number;
}

export interface IngestionConsumerOptions {
  dedup?: DedupStore | undefined;
  dedupTtlMs?: number | undefined;
  config?: ConsumerConfig | undefined;
  now?: (() => Date) | undefined;
  newNotificationId?: (() => string) | undefined;
}

export class IngestionConsumer {
  readonly config: ConsumerConfig;

  constructor(
    private readonly broker: MessageBroker,
    private readonly users: UserContextProvider,
    private readonly sink: RoutedNotificationSink,
    private readonly options: IngestionConsumerOptions = {},
  ) {
    this.config = options.config ?? consumerConfig();
    if (this.config.autoCommit !== false) {
      throw new Error('Consumer must use manual offset commits (autoCommit=false)');
    }
  }

  /** One poll cycle. Returns what happened; safe to call repeatedly. */
  async pollOnce(maxRecords = 100): Promise<ConsumeSummary> {
    const records = await this.broker.fetch(this.config.groupId, this.config.topics, maxRecords);
    const summary: ConsumeSummary = {
      fetched: records.length,
      routed: 0,
      duplicatesSkipped: 0,
      deadLettered: 0,
      deferred: 0,
    };
    for (const record of records) {
      const outcome = await this.processRecord(record);
      if (outcome === 'routed') summary.routed += 1;
      else if (outcome === 'duplicate') summary.duplicatesSkipped += 1;
      else if (outcome === 'dead-lettered') summary.deadLettered += 1;
      else {
        // Transient failure: stop the batch, leave this and later
        // records uncommitted for redelivery in order.
        summary.deferred = records.length - records.indexOf(record);
        break;
      }
    }
    return summary;
  }

  private async processRecord(
    record: BrokerRecord,
  ): Promise<'routed' | 'duplicate' | 'dead-lettered' | 'deferred'> {
    let event;
    try {
      event = deserialiseEvent(record);
    } catch (error) {
      await this.deadLetter(record, error);
      await this.commit(record);
      return 'dead-lettered';
    }

    const dedup = this.options.dedup;
    if (dedup !== undefined) {
      const claimed = await dedup.claim('process', event.idempotency_key, this.options.dedupTtlMs);
      if (!claimed) {
        // Already routed before a crash/redelivery: just commit.
        await this.commit(record);
        return 'duplicate';
      }
    }

    try {
      const enriched = await enrichEvent(event, this.users, {
        now: this.options.now,
      });
      const routing = routeEvent(enriched);
      await this.sink.accept({
        notificationId: this.options.newNotificationId?.() ?? randomUUID(),
        enriched,
        routing,
        status: 'ROUTED',
        routedAt: (this.options.now?.() ?? new Date()).toISOString(),
        source: { topic: record.topic, partition: record.partition, offset: record.offset },
      });
    } catch (error) {
      if (error instanceof UnknownUserError) {
        // Permanent: no such user. Dead-letter, keep the dedup claim so a
        // redelivery does not dead-letter twice, and commit.
        await this.deadLetter(record, error);
        await this.commit(record);
        return 'dead-lettered';
      }
      // Transient: release the claim and leave the offset uncommitted.
      if (dedup !== undefined) await dedup.release('process', event.idempotency_key);
      return 'deferred';
    }

    await this.commit(record);
    return 'routed';
  }

  private async commit(record: BrokerRecord): Promise<void> {
    await this.broker.commit(
      this.config.groupId,
      record.topic,
      record.partition,
      record.offset + 1,
    );
  }

  private async deadLetter(record: BrokerRecord, error: unknown): Promise<void> {
    const reason = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
    await this.broker.produce({
      topic: KAFKA_TOPICS.dlq,
      partition: partitionForUser(record.key, partitionsFor(KAFKA_TOPICS.dlq)),
      key: record.key,
      value: JSON.stringify({
        original_topic: record.topic,
        original_partition: record.partition,
        original_offset: record.offset,
        failure_reason: reason,
        failed_at: (this.options.now?.() ?? new Date()).toISOString(),
        original_value: record.value,
      }),
      headers: {
        ...record.headers,
        'dlq-reason': reason.slice(0, 200),
        'dlq-source-topic': record.topic,
      },
    });
  }
}
