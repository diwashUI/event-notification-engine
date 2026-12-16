import {
  KAFKA_TOPICS,
  consumerConfig,
  partitionForUser,
  partitionsFor,
  producerConfig,
  topicConfigs,
  topicForEvent,
} from '../../src/config/kafka';
import { createEvent } from '../../src/events/models';
import {
  EVENT_AVRO_SCHEMA,
  EVENT_JSON_SCHEMA,
  SerialisationError,
  deserialiseEvent,
  serialiseEvent,
} from '../../src/events/serialisation';
import {
  InMemoryDedupStore,
  RedisDedupStore,
  dedupKey,
  type RedisLike,
} from '../../src/notifications/engine/dedup';

const txnEvent = (): ReturnType<typeof createEvent<'TXNX-001'>> =>
  createEvent(
    'TXNX-001',
    'user_0001',
    { stock_name: 'RELIANCE', qty: 10, price: 2450.5, total: 24505 },
    { eventId: '550e8400-e29b-41d4-a716-446655440000', idempotencyKey: 'key-1' },
  );

describe('Kafka topic configuration', () => {
  it('defines the three brief topics partitioned by user_id', () => {
    const topics = topicConfigs();
    expect(topics.map((t) => t.topic)).toEqual([
      'notification-events',
      'notification-critical',
      'notification-dlq',
    ]);
    for (const topic of topics) {
      expect(topic.partitionKey).toBe('user_id');
      expect(topic.numPartitions).toBeGreaterThan(0);
    }
  });

  it('caps min.insync.replicas at the replication factor for local stacks', () => {
    for (const topic of topicConfigs({ replicationFactor: 1 })) {
      expect(topic.config['min.insync.replicas']).toBe(1);
    }
    for (const topic of topicConfigs()) {
      expect(topic.replicationFactor).toBe(3);
      expect(topic.config['min.insync.replicas']).toBe(2);
    }
  });

  it('partitions a user deterministically within range', () => {
    const partitions = partitionsFor(KAFKA_TOPICS.events);
    const first = partitionForUser('user_0042', partitions);
    expect(partitionForUser('user_0042', partitions)).toBe(first);
    expect(first).toBeGreaterThanOrEqual(0);
    expect(first).toBeLessThan(partitions);
    expect(() => partitionForUser('user_0042', 0)).toThrow(/positive integer/);
  });

  it('routes CRITICAL and priority-1 events to the critical topic', () => {
    const margin = createEvent('RISK-001', 'user_0001', {
      shortfall_amount: 15000,
      deadline: '2026-12-16T15:30:00+05:30',
      liquidation_risk: 'high',
    });
    expect(topicForEvent(margin)).toBe(KAFKA_TOPICS.critical);
    expect(topicForEvent(txnEvent())).toBe(KAFKA_TOPICS.events);
    const urgent = createEvent(
      'TXNX-004',
      'user_0001',
      { company: 'Infosys', amount: 450, record_date: '2026-12-10', bank_account: 'XXXX1234' },
      { priority: 1 },
    );
    expect(topicForEvent(urgent)).toBe(KAFKA_TOPICS.critical);
  });

  it('producer is idempotent with acks=all; consumer commits manually', () => {
    const producer = producerConfig({ KAFKA_BROKERS: 'a:9092,b:9092' });
    expect(producer.idempotent).toBe(true);
    expect(producer.acks).toBe(-1);
    expect(producer.maxInFlightRequests).toBeLessThanOrEqual(5);
    expect(producer.brokers).toEqual(['a:9092', 'b:9092']);

    const consumer = consumerConfig({});
    expect(consumer.autoCommit).toBe(false);
    expect(consumer.topics[0]).toBe(KAFKA_TOPICS.critical);
  });
});

describe('event serialisation', () => {
  it('round-trips an event with schema and idempotency headers', () => {
    const event = txnEvent();
    const serialised = serialiseEvent(event);
    expect(serialised.key).toBe('user_0001');
    expect(serialised.headers['schema-version']).toBe('1.0.0');
    expect(serialised.headers['idempotency-key']).toBe('key-1');
    expect(deserialiseEvent(serialised)).toEqual(event);
  });

  it('rejects an unknown schema major version', () => {
    const serialised = serialiseEvent(txnEvent());
    expect(() =>
      deserialiseEvent({ ...serialised, headers: { 'schema-version': '2.0.0' } }),
    ).toThrow(SerialisationError);
  });

  it('rejects invalid JSON and invalid payloads', () => {
    expect(() => deserialiseEvent({ value: '{not json' })).toThrow(SerialisationError);
    expect(() => deserialiseEvent({ value: JSON.stringify({ event_type: 'TXNX-001' }) })).toThrow(
      /validation failed/i,
    );
  });

  it('exports JSON Schema and Avro definitions for the envelope', () => {
    expect(EVENT_JSON_SCHEMA.required).toContain('idempotency_key');
    expect(EVENT_AVRO_SCHEMA.type).toBe('record');
    expect(EVENT_AVRO_SCHEMA.fields.map((f) => f.name)).toContain('payload_json');
  });
});

describe('Redis dedup store', () => {
  it('claims once, then reports duplicates until TTL expiry', async () => {
    let now = 1_000_000;
    const store = new InMemoryDedupStore(() => now, 60_000);
    await expect(store.claim('ingest', 'key-1')).resolves.toBe(true);
    await expect(store.claim('ingest', 'key-1')).resolves.toBe(false);
    now += 60_001;
    await expect(store.claim('ingest', 'key-1')).resolves.toBe(true);
  });

  it('keeps ingest and process namespaces independent', async () => {
    const store = new InMemoryDedupStore();
    await expect(store.claim('ingest', 'key-1')).resolves.toBe(true);
    await expect(store.claim('process', 'key-1')).resolves.toBe(true);
    expect(dedupKey('process', 'key-1')).toBe('dedup:process:key-1');
  });

  it('release frees a claim for retry', async () => {
    const store = new InMemoryDedupStore();
    await store.claim('process', 'key-1');
    await store.release('process', 'key-1');
    await expect(store.claim('process', 'key-1')).resolves.toBe(true);
  });

  it('Redis store issues SET NX with PX TTL', async () => {
    const calls: unknown[][] = [];
    const fakeRedis: RedisLike = {
      set: (...args: unknown[]) => {
        calls.push(args);
        return Promise.resolve(calls.length === 1 ? 'OK' : null);
      },
      del: () => Promise.resolve(1),
    };
    const store = new RedisDedupStore(fakeRedis, 86_400_000);
    await expect(store.claim('ingest', 'key-9')).resolves.toBe(true);
    await expect(store.claim('ingest', 'key-9')).resolves.toBe(false);
    expect(calls[0]?.[0]).toBe('dedup:ingest:key-9');
    expect(calls[0]?.slice(2)).toEqual(['PX', 86_400_000, 'NX']);
  });
});
