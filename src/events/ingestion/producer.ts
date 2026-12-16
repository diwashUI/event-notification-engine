/**
 * Idempotent event producer (brief Day 3).
 *
 * Two layers stop duplicates, and they cover different failures:
 * - Broker idempotence (enable.idempotence=true, acks=all, see
 *   src/config/kafka.ts) stops duplicates from producer retries inside
 *   one produce call.
 * - The Redis `ingest:` dedup claim stops a second, separate submission
 *   with the same idempotency_key (double-click, client retry after a
 *   timeout) from publishing again.
 * If publishing fails after the claim, the claim is released so the
 * caller's retry is not mistaken for a duplicate.
 */
import {
  KAFKA_TOPICS,
  partitionForUser,
  partitionsFor,
  producerConfig,
  topicForEvent,
  type KafkaTopicName,
  type ProducerConfig,
} from '../../config/kafka';
import type { DedupStore } from '../../notifications/engine/dedup';
import type { FinancialEvent } from '../models/event-types';
import { serialiseEvent } from '../serialisation/event-serialiser';
import { parseEvent } from '../validators/event-validator';
import type { BrokerRecord, MessageBroker } from './broker';

export type PublishResult =
  | {
      status: 'published';
      topic: KafkaTopicName;
      partition: number;
      offset: number;
      eventId: string;
    }
  | { status: 'duplicate'; eventId: string; idempotencyKey: string };

export interface EventProducerOptions {
  dedup?: DedupStore | undefined;
  dedupTtlMs?: number | undefined;
  config?: ProducerConfig | undefined;
}

export class EventProducer {
  readonly config: ProducerConfig;

  constructor(
    private readonly broker: MessageBroker,
    private readonly options: EventProducerOptions = {},
  ) {
    this.config = options.config ?? producerConfig();
    if (!this.config.idempotent || this.config.acks !== -1) {
      // Guard the brief's requirement in code, not just in docs.
      throw new Error('Producer must be idempotent with acks=all');
    }
  }

  async publish(event: FinancialEvent): Promise<PublishResult> {
    const validated = parseEvent(event);
    const dedup = this.options.dedup;
    if (dedup !== undefined) {
      const claimed = await dedup.claim(
        'ingest',
        validated.idempotency_key,
        this.options.dedupTtlMs,
      );
      if (!claimed) {
        return {
          status: 'duplicate',
          eventId: validated.event_id,
          idempotencyKey: validated.idempotency_key,
        };
      }
    }
    try {
      const topic = topicForEvent(validated);
      const serialised = serialiseEvent(validated);
      const record: BrokerRecord = await this.broker.produce({
        topic,
        partition: partitionForUser(validated.user_id, partitionsFor(topic)),
        key: serialised.key,
        value: serialised.value,
        headers: serialised.headers,
      });
      return {
        status: 'published',
        topic: record.topic,
        partition: record.partition,
        offset: record.offset,
        eventId: validated.event_id,
      };
    } catch (error) {
      if (dedup !== undefined) {
        await dedup.release('ingest', validated.idempotency_key);
      }
      throw error;
    }
  }
}

export { KAFKA_TOPICS };
