/**
 * Broker interface for the ingestion pipeline, plus an in-memory fake.
 *
 * Production is Apache Kafka (Confluent) via a client adapter; no broker
 * or Docker runs on the development VM, so Day 3 code depends on this
 * narrow interface and tests run against InMemoryBroker. The fake models
 * the Kafka semantics the pipeline relies on, and only those:
 * - topics with a fixed partition count, records keyed and partitioned;
 * - per-partition offsets, appended in order;
 * - consumer groups with committed offsets: a record is redelivered
 *   until its offset is committed (manual commit, at-least-once).
 * It does not model replication, rebalancing, transactions or retention,
 * and passing tests against it must not be read as "Kafka verified".
 */
import type { KafkaTopicName } from '../../config/kafka';

export interface BrokerRecord {
  topic: KafkaTopicName;
  partition: number;
  offset: number;
  key: string;
  value: string;
  headers: Readonly<Record<string, string>>;
  timestamp: string;
}

export interface ProduceRequest {
  topic: KafkaTopicName;
  partition: number;
  key: string;
  value: string;
  headers: Readonly<Record<string, string>>;
}

export interface MessageBroker {
  produce(request: ProduceRequest): Promise<BrokerRecord>;
  /**
   * Fetch up to `maxRecords` uncommitted records for a consumer group,
   * starting at each partition's committed offset. Fetching does not
   * advance anything; only commit() does.
   */
  fetch(
    groupId: string,
    topics: readonly KafkaTopicName[],
    maxRecords: number,
  ): Promise<BrokerRecord[]>;
  /** Manually commit the next offset to read for one partition. */
  commit(
    groupId: string,
    topic: KafkaTopicName,
    partition: number,
    nextOffset: number,
  ): Promise<void>;
  committedOffset(groupId: string, topic: KafkaTopicName, partition: number): Promise<number>;
}

export class InMemoryBroker implements MessageBroker {
  private readonly partitions = new Map<string, BrokerRecord[]>();
  private readonly committed = new Map<string, number>();

  constructor(private readonly now: () => Date = () => new Date()) {}

  private partitionKey(topic: KafkaTopicName, partition: number): string {
    return `${topic}:${partition}`;
  }

  private groupKey(groupId: string, topic: KafkaTopicName, partition: number): string {
    return `${groupId}:${topic}:${partition}`;
  }

  produce(request: ProduceRequest): Promise<BrokerRecord> {
    const key = this.partitionKey(request.topic, request.partition);
    const log = this.partitions.get(key) ?? [];
    const record: BrokerRecord = {
      topic: request.topic,
      partition: request.partition,
      offset: log.length,
      key: request.key,
      value: request.value,
      headers: request.headers,
      timestamp: this.now().toISOString(),
    };
    log.push(record);
    this.partitions.set(key, log);
    return Promise.resolve(record);
  }

  fetch(
    groupId: string,
    topics: readonly KafkaTopicName[],
    maxRecords: number,
  ): Promise<BrokerRecord[]> {
    const out: BrokerRecord[] = [];
    // Topic order matters: callers pass critical first, and it drains first.
    for (const topic of topics) {
      const partitionIds = [...this.partitions.keys()]
        .filter((k) => k.startsWith(`${topic}:`))
        .map((k) => Number(k.slice(topic.length + 1)))
        .sort((a, b) => a - b);
      for (const partition of partitionIds) {
        const log = this.partitions.get(this.partitionKey(topic, partition)) ?? [];
        const start = this.committed.get(this.groupKey(groupId, topic, partition)) ?? 0;
        for (let offset = start; offset < log.length && out.length < maxRecords; offset += 1) {
          const record = log[offset];
          if (record !== undefined) out.push(record);
        }
        if (out.length >= maxRecords) return Promise.resolve(out);
      }
    }
    return Promise.resolve(out);
  }

  commit(
    groupId: string,
    topic: KafkaTopicName,
    partition: number,
    nextOffset: number,
  ): Promise<void> {
    const key = this.groupKey(groupId, topic, partition);
    const current = this.committed.get(key) ?? 0;
    // Commits only move forward, like Kafka offset commits.
    if (nextOffset > current) this.committed.set(key, nextOffset);
    return Promise.resolve();
  }

  committedOffset(groupId: string, topic: KafkaTopicName, partition: number): Promise<number> {
    return Promise.resolve(this.committed.get(this.groupKey(groupId, topic, partition)) ?? 0);
  }

  /** Test/inspection helper: every record on a topic, partition order. */
  records(topic: KafkaTopicName): BrokerRecord[] {
    const out: BrokerRecord[] = [];
    for (const [key, log] of this.partitions.entries()) {
      if (key.startsWith(`${topic}:`)) out.push(...log);
    }
    return out.sort((a, b) => a.partition - b.partition || a.offset - b.offset);
  }
}
