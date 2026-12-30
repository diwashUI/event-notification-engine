/**
 * Retry scheduling store (brief Day 9): Redis sorted set semantics,
 * ZADD with the retry timestamp as score, ZRANGEBYSCORE -inf now to
 * find due retries. No Redis runs on the dev VM (plan open question
 * 6), so this is an in-memory fake implementing the same contract:
 * members are unique, re-adding a member updates its score, range
 * results order by score then lexicographically (as Redis does).
 * A production adapter issues the literal ZADD/ZRANGEBYSCORE/ZREM
 * commands behind this interface; nothing here claims Redis ran.
 */

export interface SortedSetEntry {
  member: string;
  score: number;
}

export interface RetryScheduler {
  /** ZADD key score member. Returns true if the member is new. */
  zadd(member: string, score: number): boolean;
  /** ZRANGEBYSCORE key min max [LIMIT offset count]. Inclusive. */
  zrangeByScore(min: number, max: number, limit?: number): SortedSetEntry[];
  /** ZREM key member. Returns true if the member existed. */
  zrem(member: string): boolean;
  /** ZCARD key. */
  zcard(): number;
  /** ZSCORE key member. */
  zscore(member: string): number | undefined;
  /**
   * Atomically claim up to `limit` due entries (score <= now),
   * removing them so two workers never retry the same member.
   * In Redis this is a Lua script (ZRANGEBYSCORE + ZREM); here the
   * single-threaded map gives the same guarantee in-process.
   */
  claimDue(nowMs: number, limit: number): SortedSetEntry[];
}

export class InMemorySortedSet implements RetryScheduler {
  private readonly scores = new Map<string, number>();

  zadd(member: string, score: number): boolean {
    const isNew = !this.scores.has(member);
    this.scores.set(member, score);
    return isNew;
  }

  zrangeByScore(min: number, max: number, limit?: number): SortedSetEntry[] {
    const entries: SortedSetEntry[] = [];
    for (const [member, score] of this.scores) {
      if (score >= min && score <= max) entries.push({ member, score });
    }
    entries.sort((a, b) =>
      a.score !== b.score ? a.score - b.score : a.member < b.member ? -1 : 1,
    );
    return limit === undefined ? entries : entries.slice(0, Math.max(0, limit));
  }

  zrem(member: string): boolean {
    return this.scores.delete(member);
  }

  zcard(): number {
    return this.scores.size;
  }

  zscore(member: string): number | undefined {
    return this.scores.get(member);
  }

  claimDue(nowMs: number, limit: number): SortedSetEntry[] {
    const due = this.zrangeByScore(Number.NEGATIVE_INFINITY, nowMs, limit);
    for (const entry of due) this.scores.delete(entry.member);
    return due;
  }
}
