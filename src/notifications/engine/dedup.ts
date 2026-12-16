/**
 * Redis-backed deduplication with TTL idempotency keys (brief Day 3).
 *
 * Two claims guard the pipeline, in separate namespaces so they never
 * block each other:
 * - `ingest:` claimed by the producer before publishing, so a retried
 *   POST /api/v1/events with the same idempotency_key does not publish
 *   twice.
 * - `process:` claimed by the consumer before routing, so at-least-once
 *   redelivery after a crash does not route the same event twice.
 *
 * The Redis operation is SET key value PX <ttl> NX: atomic claim-or-fail
 * with expiry in one round trip. The brief does not state a TTL; 24 hours
 * is the documented assumption here (longer than any producer retry window
 * and the consumer redelivery window, short enough to bound key count),
 * overridable via DEDUP_TTL_SECONDS.
 *
 * No Redis server runs on the development VM, so the store is an
 * interface with two implementations: RedisDedupStore against a minimal
 * Redis-like client shape (ioredis/node-redis both satisfy it), and an
 * in-memory fake with an injectable clock for tests. The fake mirrors SET
 * NX PX semantics; it is not a claim that Redis itself was exercised.
 */

export const DEFAULT_DEDUP_TTL_MS = 24 * 60 * 60 * 1000;

export type DedupStage = 'ingest' | 'process';

export interface DedupStore {
  /**
   * Atomically claim `stage:idempotencyKey` for ttlMs. Resolves true when
   * this caller won the claim (first sight), false when the key was
   * already claimed and has not expired (duplicate).
   */
  claim(stage: DedupStage, idempotencyKey: string, ttlMs?: number | undefined): Promise<boolean>;
  /**
   * Release a claim. Used when the work the claim guarded failed before
   * taking effect (publish error, transient routing failure), so a retry
   * is not mistaken for a duplicate.
   */
  release(stage: DedupStage, idempotencyKey: string): Promise<void>;
}

export function dedupKey(stage: DedupStage, idempotencyKey: string): string {
  return `dedup:${stage}:${idempotencyKey}`;
}

export function dedupTtlMs(env: NodeJS.ProcessEnv = process.env): number {
  const seconds = Number(env.DEDUP_TTL_SECONDS);
  return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : DEFAULT_DEDUP_TTL_MS;
}

/** Minimal shape of an ioredis/node-redis client used by the Redis store. */
export interface RedisLike {
  set(
    key: string,
    value: string,
    expiryMode: 'PX',
    ttlMs: number,
    condition: 'NX',
  ): Promise<string | null>;
  del(key: string): Promise<number>;
}

export class RedisDedupStore implements DedupStore {
  constructor(
    private readonly redis: RedisLike,
    private readonly defaultTtlMs: number = DEFAULT_DEDUP_TTL_MS,
  ) {}

  async claim(
    stage: DedupStage,
    idempotencyKey: string,
    ttlMs?: number | undefined,
  ): Promise<boolean> {
    const result = await this.redis.set(
      dedupKey(stage, idempotencyKey),
      new Date().toISOString(),
      'PX',
      ttlMs ?? this.defaultTtlMs,
      'NX',
    );
    return result === 'OK';
  }

  async release(stage: DedupStage, idempotencyKey: string): Promise<void> {
    await this.redis.del(dedupKey(stage, idempotencyKey));
  }
}

/** In-memory DedupStore fake with SET NX PX semantics and a fake clock. */
export class InMemoryDedupStore implements DedupStore {
  private readonly claims = new Map<string, number>();

  constructor(
    private readonly now: () => number = () => Date.now(),
    private readonly defaultTtlMs: number = DEFAULT_DEDUP_TTL_MS,
  ) {}

  claim(stage: DedupStage, idempotencyKey: string, ttlMs?: number | undefined): Promise<boolean> {
    const key = dedupKey(stage, idempotencyKey);
    const expiresAt = this.claims.get(key);
    if (expiresAt !== undefined && expiresAt > this.now()) {
      return Promise.resolve(false);
    }
    this.claims.set(key, this.now() + (ttlMs ?? this.defaultTtlMs));
    return Promise.resolve(true);
  }

  release(stage: DedupStage, idempotencyKey: string): Promise<void> {
    this.claims.delete(dedupKey(stage, idempotencyKey));
    return Promise.resolve();
  }

  /** Test/inspection helper: live (unexpired) claim count. */
  size(): number {
    let live = 0;
    for (const expiresAt of this.claims.values()) {
      if (expiresAt > this.now()) live += 1;
    }
    return live;
  }
}
