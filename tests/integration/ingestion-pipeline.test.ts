/**
 * Day 3 integration tests: produce -> consume -> enrich -> route.
 *
 * These run against the in-memory broker and dedup fakes. No Kafka,
 * Redis or Docker is available on the development VM, so these tests
 * verify pipeline semantics (topic selection, manual offsets,
 * at-least-once redelivery, dedup, DLQ), not a live broker.
 */
import { KAFKA_TOPICS, partitionForUser, partitionsFor } from '../../src/config/kafka';
import {
  EventProducer,
  InMemoryBroker,
  InMemoryRoutedSink,
  IngestionConsumer,
  type RoutedNotification,
  type RoutedNotificationSink,
} from '../../src/events/ingestion';
import { createEvent } from '../../src/events/models';
import { InMemoryDedupStore } from '../../src/notifications/engine/dedup';
import {
  InMemoryUserContextProvider,
  type UserContext,
} from '../../src/notifications/engine/enrichment';

const GROUP = 'notification-ingestion';

function user(overrides: Partial<UserContext> = {}): UserContext {
  return {
    userId: 'user_0001',
    displayName: 'Test User',
    email: 'test@example.com',
    phoneE164: '+919876543210',
    hasPushToken: true,
    locale: 'en',
    timezone: 'Asia/Kolkata',
    segment: 'retail',
    whatsappOptIn: true,
    dndRegistered: false,
    channelPreferences: {},
    categoryPreferences: {},
    digestMode: 'immediate',
    ...overrides,
  };
}

function setup(
  userOverrides: Partial<UserContext> = {},
  sink?: RoutedNotificationSink,
): {
  broker: InMemoryBroker;
  dedup: InMemoryDedupStore;
  sink: RoutedNotificationSink;
  producer: EventProducer;
  consumer: IngestionConsumer;
} {
  const broker = new InMemoryBroker();
  const dedup = new InMemoryDedupStore();
  const routedSink = sink ?? new InMemoryRoutedSink();
  const producer = new EventProducer(broker, { dedup });
  const consumer = new IngestionConsumer(
    broker,
    new InMemoryUserContextProvider([user(userOverrides)]),
    routedSink,
    { dedup },
  );
  return { broker, dedup, sink: routedSink, producer, consumer };
}

const txnEvent = (idempotencyKey = 'txn-1'): ReturnType<typeof createEvent<'TXNX-001'>> =>
  createEvent(
    'TXNX-001',
    'user_0001',
    { stock_name: 'RELIANCE', qty: 10, price: 2450.5, total: 24505 },
    { idempotencyKey },
  );

const marginEvent = (idempotencyKey = 'margin-1'): ReturnType<typeof createEvent<'RISK-001'>> =>
  createEvent(
    'RISK-001',
    'user_0001',
    {
      shortfall_amount: 15000,
      deadline: '2026-12-16T15:30:00+05:30',
      liquidation_risk: 'high',
    },
    { idempotencyKey },
  );

describe('produce -> consume -> route', () => {
  it('publishes to notification-events and routes with channels', async () => {
    const { broker, sink, producer, consumer } = setup();
    const published = await producer.publish(txnEvent());
    expect(published.status).toBe('published');
    if (published.status === 'published') {
      expect(published.topic).toBe(KAFKA_TOPICS.events);
      expect(published.partition).toBe(
        partitionForUser('user_0001', partitionsFor(KAFKA_TOPICS.events)),
      );
    }

    const summary = await consumer.pollOnce();
    expect(summary).toMatchObject({ fetched: 1, routed: 1, deadLettered: 0 });
    const routed = (sink as InMemoryRoutedSink).notifications;
    expect(routed).toHaveLength(1);
    expect(routed[0]?.status).toBe('ROUTED');
    expect(routed[0]?.routing.channels).toContain('sms');
    expect(routed[0]?.enriched.user.displayName).toBe('Test User');

    // Offset committed manually after routing: nothing redelivers.
    const partition = partitionForUser('user_0001', partitionsFor(KAFKA_TOPICS.events));
    await expect(broker.committedOffset(GROUP, KAFKA_TOPICS.events, partition)).resolves.toBe(1);
    await expect(consumer.pollOnce()).resolves.toMatchObject({ fetched: 0, routed: 0 });
  });

  it('sends margin calls to the critical topic and drains it first', async () => {
    const { sink, producer, consumer } = setup();
    await producer.publish(txnEvent());
    const critical = await producer.publish(marginEvent());
    expect(critical.status).toBe('published');
    if (critical.status === 'published') {
      expect(critical.topic).toBe(KAFKA_TOPICS.critical);
    }
    await consumer.pollOnce();
    const routed = (sink as InMemoryRoutedSink).notifications;
    expect(routed.map((n) => n.enriched.event.event_type)).toEqual(['RISK-001', 'TXNX-001']);
    expect(new Set(routed[0]?.routing.channels)).toEqual(new Set(['sms', 'push', 'call']));
  });

  it('applies preferences during enrichment and routing', async () => {
    const { sink, producer, consumer } = setup({ whatsappOptIn: false });
    await producer.publish(
      createEvent(
        'SIPX-001',
        'user_0001',
        { fund_name: 'Flexi Cap', amount: 5000, date: '2026-12-19' },
        { idempotencyKey: 'sip-1' },
      ),
    );
    await consumer.pollOnce();
    expect((sink as InMemoryRoutedSink).notifications[0]?.routing.channels).toEqual(['push']);
  });

  it('keeps one user on one partition with increasing offsets', async () => {
    const { producer } = setup();
    const first = await producer.publish(txnEvent('txn-a'));
    const second = await producer.publish(txnEvent('txn-b'));
    if (first.status === 'published' && second.status === 'published') {
      expect(second.partition).toBe(first.partition);
      expect(second.offset).toBe(first.offset + 1);
    } else {
      throw new Error('expected both events to publish');
    }
  });
});

describe('idempotency and at-least-once delivery', () => {
  it('a duplicate submission with the same idempotency key publishes once', async () => {
    const { broker, sink, producer, consumer } = setup();
    await producer.publish(txnEvent('dup-1'));
    const duplicate = await producer.publish(txnEvent('dup-1'));
    expect(duplicate.status).toBe('duplicate');
    expect(broker.records(KAFKA_TOPICS.events)).toHaveLength(1);

    await consumer.pollOnce();
    expect((sink as InMemoryRoutedSink).notifications).toHaveLength(1);
  });

  it('redelivery after routing is absorbed by the process dedup claim', async () => {
    const { sink, producer, consumer, dedup } = setup();
    await producer.publish(txnEvent('crash-1'));
    // Simulate: consumer routed, then crashed before committing, so the
    // process claim exists but the offset was never committed.
    await dedup.claim('process', 'crash-1');
    const summary = await consumer.pollOnce();
    expect(summary).toMatchObject({ duplicatesSkipped: 1, routed: 0 });
    expect((sink as InMemoryRoutedSink).notifications).toHaveLength(0);
    // The redelivery commits, so it does not loop forever.
    await expect(consumer.pollOnce()).resolves.toMatchObject({ fetched: 0 });
  });

  it('transient sink failure leaves the offset uncommitted and retries', async () => {
    let attempts = 0;
    const received: RoutedNotification[] = [];
    const flakySink: RoutedNotificationSink = {
      accept: (notification) => {
        attempts += 1;
        if (attempts === 1) return Promise.reject(new Error('sink unavailable'));
        received.push(notification);
        return Promise.resolve();
      },
    };
    const { broker, producer, consumer } = setup({}, flakySink);
    await producer.publish(txnEvent('retry-1'));

    const first = await consumer.pollOnce();
    expect(first).toMatchObject({ routed: 0, deferred: 1 });
    const partition = partitionForUser('user_0001', partitionsFor(KAFKA_TOPICS.events));
    await expect(broker.committedOffset(GROUP, KAFKA_TOPICS.events, partition)).resolves.toBe(0);

    const second = await consumer.pollOnce();
    expect(second).toMatchObject({ routed: 1, deferred: 0 });
    expect(received).toHaveLength(1);
    expect(attempts).toBe(2);
  });
});

describe('dead-letter handling', () => {
  it('poison records go to notification-dlq and do not block the partition', async () => {
    const { broker, sink, producer, consumer } = setup();
    const partition = partitionForUser('user_0001', partitionsFor(KAFKA_TOPICS.events));
    await broker.produce({
      topic: KAFKA_TOPICS.events,
      partition,
      key: 'user_0001',
      value: '{broken json',
      headers: {},
    });
    await producer.publish(txnEvent('after-poison'));

    const summary = await consumer.pollOnce();
    expect(summary).toMatchObject({ deadLettered: 1, routed: 1 });
    const dlq = broker.records(KAFKA_TOPICS.dlq);
    expect(dlq).toHaveLength(1);
    expect(dlq[0]?.headers['dlq-source-topic']).toBe(KAFKA_TOPICS.events);
    expect(JSON.parse(dlq[0]?.value ?? '{}')).toMatchObject({
      original_topic: KAFKA_TOPICS.events,
    });
    expect((sink as InMemoryRoutedSink).notifications).toHaveLength(1);
  });

  it('events for unknown users dead-letter instead of routing', async () => {
    const { broker, sink, producer, consumer } = setup();
    await producer.publish(
      createEvent(
        'TXNX-005',
        'user_unknown',
        { amount: 50000, source: 'UPI', available_balance: 62500 },
        { idempotencyKey: 'unknown-1' },
      ),
    );
    const summary = await consumer.pollOnce();
    expect(summary).toMatchObject({ deadLettered: 1, routed: 0 });
    expect((sink as InMemoryRoutedSink).notifications).toHaveLength(0);
    const dlq = broker.records(KAFKA_TOPICS.dlq);
    expect(dlq[0]?.headers['dlq-reason']).toMatch(/UnknownUserError/);
    await expect(consumer.pollOnce()).resolves.toMatchObject({ fetched: 0 });
  });
});
