/**
 * Kafka topic and client configuration for the Day 3 ingestion pipeline
 * (brief Day 3, Section A3).
 *
 * The brief names three topics: `notification-events` (partitioned by
 * user_id hash so one user's events stay ordered), `notification-critical`
 * (dedicated high-priority topic) and `notification-dlq`. It does not state
 * partition counts, replication or retention, so those numbers below are
 * labelled assumptions, sized for the brief's "millions of notifications
 * per day" scale and overridable from the environment.
 *
 * No Kafka broker runs on the development VM (Docker is unavailable), so
 * this module is configuration plus pure helpers only. The producer and
 * consumer in `src/events/ingestion/` talk to a broker interface; a real
 * KafkaJS adapter would consume exactly these config objects. The field
 * names mirror the Kafka producer/consumer properties the brief asks for
 * (`enable.idempotence=true`, manual offset commits), with the KafkaJS
 * spelling noted where it differs.
 */
import { EVENT_DEFINITIONS, type FinancialEvent } from '../events/models/event-types';

export const KAFKA_TOPICS = {
  events: 'notification-events',
  critical: 'notification-critical',
  dlq: 'notification-dlq',
} as const;

export type KafkaTopicName = (typeof KAFKA_TOPICS)[keyof typeof KAFKA_TOPICS];

export interface TopicConfig {
  topic: KafkaTopicName;
  /** Partition key: the user_id, hashed. Same user, same partition, ordered. */
  partitionKey: 'user_id';
  numPartitions: number;
  replicationFactor: number;
  config: {
    /** min.insync.replicas: with acks=all, a write survives one broker loss. */
    'min.insync.replicas': number;
    /** retention.ms: replay window for audit/reprocessing (event sourcing). */
    'retention.ms': number;
    'cleanup.policy': 'delete';
  };
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Topic definitions. Assumptions (brief is silent): 12 partitions on the
 * main topic (consumer parallelism headroom), 6 on critical (lower volume,
 * latency first), 3 on the DLQ; replication factor 3 with
 * min.insync.replicas 2 for a production cluster. A single-broker local
 * Compose stack must override replication to 1 (see .env.example).
 */
export function topicConfigs(
  overrides: { replicationFactor?: number } = {},
): readonly TopicConfig[] {
  const replicationFactor = overrides.replicationFactor ?? 3;
  const minInsync = Math.min(2, replicationFactor);
  const base = {
    partitionKey: 'user_id' as const,
    replicationFactor,
  };
  return [
    {
      ...base,
      topic: KAFKA_TOPICS.events,
      numPartitions: 12,
      config: {
        'min.insync.replicas': minInsync,
        'retention.ms': 7 * DAY_MS,
        'cleanup.policy': 'delete',
      },
    },
    {
      ...base,
      topic: KAFKA_TOPICS.critical,
      numPartitions: 6,
      config: {
        'min.insync.replicas': minInsync,
        'retention.ms': 7 * DAY_MS,
        'cleanup.policy': 'delete',
      },
    },
    {
      ...base,
      topic: KAFKA_TOPICS.dlq,
      numPartitions: 3,
      config: {
        'min.insync.replicas': minInsync,
        // DLQ records are kept longer: they need human triage (Day 9).
        'retention.ms': 30 * DAY_MS,
        'cleanup.policy': 'delete',
      },
    },
  ];
}

export function partitionsFor(topic: KafkaTopicName): number {
  const found = topicConfigs().find((t) => t.topic === topic);
  if (found === undefined) throw new Error(`Unknown topic: ${topic}`);
  return found.numPartitions;
}

/**
 * Deterministic partition for a user_id: FNV-1a 32-bit hash modulo the
 * partition count. Kafka's own default partitioner uses murmur2; the exact
 * hash does not matter as long as it is stable, because the guarantee we
 * need is "same user_id, same partition" for per-user ordering. A real
 * adapter may either send this partition explicitly or let the client hash
 * the key, but must not mix the two for one topic.
 */
export function partitionForUser(userId: string, numPartitions: number): number {
  if (!Number.isInteger(numPartitions) || numPartitions <= 0) {
    throw new Error(`numPartitions must be a positive integer, got ${numPartitions}`);
  }
  let hash = 0x811c9dc5;
  for (let i = 0; i < userId.length; i += 1) {
    hash ^= userId.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash % numPartitions;
}

/**
 * Topic selection: CRITICAL-urgency events (margin calls, circuit breaker)
 * and anything a producer explicitly marked priority 1 go to the dedicated
 * critical topic so a burst of low-priority traffic can never queue ahead
 * of them. Everything else goes to the main topic.
 */
export function topicForEvent(event: FinancialEvent): KafkaTopicName {
  const definition = EVENT_DEFINITIONS[event.event_type];
  if (definition.urgency === 'CRITICAL' || event.priority === 1) {
    return KAFKA_TOPICS.critical;
  }
  return KAFKA_TOPICS.events;
}

export interface ProducerConfig {
  clientId: string;
  brokers: readonly string[];
  /** enable.idempotence=true (brief Day 3). KafkaJS spelling: idempotent. */
  idempotent: true;
  /** acks=all: required with idempotence, no acknowledged write is lost. */
  acks: -1;
  /** max.in.flight.requests.per.connection <= 5 keeps ordering on retries. */
  maxInFlightRequests: number;
  /** retries: idempotence makes producer retries safe against duplicates. */
  retries: number;
  /** compression.type: snappy is the usual Kafka default for JSON events. */
  compression: 'snappy';
  transactionalId?: string;
}

/**
 * Idempotent producer configuration. Idempotence (producer id + per-partition
 * sequence numbers) stops broker-side duplicates when a produce request is
 * retried after a network blip; it does not dedupe two separate API calls,
 * which is what the Redis idempotency-key check is for.
 */
export function producerConfig(env: NodeJS.ProcessEnv = process.env): ProducerConfig {
  return {
    clientId: env.KAFKA_CLIENT_ID ?? 'notification-engine',
    brokers: (env.KAFKA_BROKERS ?? 'localhost:9092').split(',').map((b) => b.trim()),
    idempotent: true,
    acks: -1,
    maxInFlightRequests: 5,
    retries: 5,
    compression: 'snappy',
  };
}

export interface ConsumerConfig {
  groupId: string;
  topics: readonly KafkaTopicName[];
  /** enable.auto.commit=false: offsets are committed manually, after work. */
  autoCommit: false;
  /** auto.offset.reset: a new group replays from the start of retention. */
  fromBeginning: true;
  sessionTimeoutMs: number;
  heartbeatIntervalMs: number;
  maxBytesPerPartition: number;
}

/**
 * Consumer-group configuration: manual offset management for at-least-once
 * delivery (brief Day 3). The consumer commits an offset only after the
 * event has been enriched, routed and handed off, so a crash mid-event
 * redelivers instead of losing the notification. Redelivery duplicates are
 * absorbed by the Redis dedup check in the consumer.
 */
export function consumerConfig(env: NodeJS.ProcessEnv = process.env): ConsumerConfig {
  return {
    groupId: env.KAFKA_CONSUMER_GROUP ?? 'notification-ingestion',
    // Critical first: the consumer drains it before the main topic.
    topics: [KAFKA_TOPICS.critical, KAFKA_TOPICS.events],
    autoCommit: false,
    fromBeginning: true,
    sessionTimeoutMs: 30_000,
    heartbeatIntervalMs: 3_000,
    maxBytesPerPartition: 1_048_576,
  };
}
