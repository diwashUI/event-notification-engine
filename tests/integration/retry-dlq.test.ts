/**
 * Day 9 integration: retry worker scheduling on the sorted set,
 * DLQ consumer paths, and the DLQ dashboard API over real HTTP
 * (node:http adapter, same pattern as preference-api tests).
 * Redis/RabbitMQ do not run on this VM; fakes sit behind the same
 * interfaces and nothing here claims otherwise.
 */
import type { AddressInfo } from 'node:net';
import { createDlqHttpServer } from '../../src/api/routes/dlq';
import { DlqStore } from '../../src/delivery/retry/dlq';
import { RetryBudget } from '../../src/delivery/retry/retry-budget';
import { RetryWorker, type FailedDelivery } from '../../src/delivery/retry/retry-worker';
import { InMemorySortedSet } from '../../src/delivery/retry/sorted-set';

function harness(budgetMax = 600): {
  scheduler: InMemorySortedSet; dlq: DlqStore; budget: RetryBudget; worker: RetryWorker;
  advance: (ms: number) => void; now: () => number;
} {
  let now = 1_700_000_000_000;
  const scheduler = new InMemorySortedSet();
  const dlq = new DlqStore(() => now);
  const budget = new RetryBudget({ maxRetriesPerWindow: budgetMax, now: (): number => now });
  const worker = new RetryWorker({ scheduler, dlq, budget, now: (): number => now, random: (): number => 0 });
  return {
    scheduler, dlq, budget, worker,
    advance: (ms: number): void => { now += ms; },
    now: (): number => now,
  };
}

function failed(overrides: Partial<FailedDelivery> = {}): FailedDelivery {
  return {
    notificationId: 'n-1',
    userId: 'u-1',
    eventCode: 'TXNX-001',
    channel: 'sms',
    urgency: 'HIGH',
    providerKey: 'msg91',
    failureReason: 'provider 503',
    failure: { httpStatus: 503, retryable: true },
    ...overrides,
  };
}

describe('retry worker scheduling', () => {
  it('schedules a transient failure at now + backoff on the sorted set', () => {
    const h = harness();
    const outcome = h.worker.handleFailure(failed());
    expect(outcome).toMatchObject({ action: 'scheduled', attempt: 1, delayMs: 1_000 });
    if (outcome.action === 'scheduled') {
      expect(h.scheduler.zscore(outcome.member)).toBe(h.now() + 1_000);
    }
    expect(h.worker.pendingRetries()).toBe(1);
  });

  it('permanent and configuration failures go straight to the DLQ', () => {
    const h = harness();
    const permanent = h.worker.handleFailure(failed({
      failureReason: 'invalid recipient', failure: { errorMessage: 'invalid recipient' },
    }));
    expect(permanent).toMatchObject({ action: 'dlq', reason: 'permanent' });
    const config = h.worker.handleFailure(failed({
      notificationId: 'n-2', failureReason: 'unauthorized', failure: { httpStatus: 401 },
    }));
    expect(config).toMatchObject({ action: 'dlq', reason: 'configuration' });
    expect(h.worker.pendingRetries()).toBe(0);
    expect(h.dlq.depth()).toBe(2);
  });

  it('exhausting the priority policy lands in the DLQ (LOW: 2 retries)', () => {
    const h = harness();
    const outcome = h.worker.handleFailure(failed({ urgency: 'LOW', attemptsMade: 2 }));
    expect(outcome).toMatchObject({ action: 'dlq', reason: 'max_retries' });
    expect(h.dlq.list().entries[0]?.attemptCount).toBe(2);
  });

  it('retry budget exhaustion sheds to the DLQ as transient', () => {
    const h = harness(1);
    expect(h.worker.handleFailure(failed()).action).toBe('scheduled');
    const shed = h.worker.handleFailure(failed({ notificationId: 'n-2' }));
    expect(shed).toMatchObject({ action: 'dlq', reason: 'retry_budget' });
    if (shed.action === 'dlq') {
      expect(shed.entry.classification).toBe('transient');
      expect(shed.entry.failureReason).toContain('retry_budget_exhausted');
    }
  });

  it('pollDue delivers due retries and clears them', async () => {
    const h = harness();
    h.worker.handleFailure(failed());
    expect(await h.worker.pollDue(async () => undefined)).toEqual([]); // not due yet
    h.advance(1_000);
    const results = await h.worker.pollDue(async () => undefined);
    expect(results).toEqual([{ member: 'n-1:sms', outcome: 'delivered' }]);
    expect(h.worker.pendingRetries()).toBe(0);
  });

  it('pollDue reschedules with growing backoff, then dead-letters', async () => {
    const h = harness();
    h.worker.handleFailure(failed({ urgency: 'LOW' })); // base 30s, max 2 retries
    h.advance(30_000);
    const first = await h.worker.pollDue(async () => ({ httpStatus: 503, retryable: true }));
    expect(first[0]?.outcome).toBe('rescheduled');
    expect(h.scheduler.zscore('n-1:sms')).toBe(h.now() + 60_000);
    h.advance(60_000);
    const second = await h.worker.pollDue(async () => ({ httpStatus: 503, retryable: true }));
    expect(second[0]?.outcome).toBe('dlq:max_retries');
    expect(h.dlq.depth()).toBe(1);
  });

  it('manual DLQ retry resolves the entry on success', async () => {
    const h = harness();
    const dead = h.worker.handleFailure(failed({
      failureReason: 'invalid api key', failure: { httpStatus: 401 },
    }));
    if (dead.action !== 'dlq') throw new Error('expected dlq');
    const outcome = h.worker.manualRetry(dead.entry.id, 'ops-diwash');
    expect(outcome?.action).toBe('scheduled');
    expect(h.dlq.get(dead.entry.id)?.status).toBe('retrying');
    const results = await h.worker.pollDue(async () => undefined);
    expect(results[0]?.outcome).toBe('delivered');
    expect(h.dlq.get(dead.entry.id)?.status).toBe('resolved');
    expect(h.dlq.depth()).toBe(0);
  });

  it('manual retry that fails again returns the entry to pending', async () => {
    const h = harness();
    const dead = h.worker.handleFailure(failed({ urgency: 'LOW', attemptsMade: 2 }));
    if (dead.action !== 'dlq') throw new Error('expected dlq');
    h.worker.manualRetry(dead.entry.id, 'ops');
    // Fresh budget: LOW gets retries again before returning to DLQ.
    await h.worker.pollDue(async () => ({ httpStatus: 503, retryable: true }));
    h.advance(60_000);
    await h.worker.pollDue(async () => ({ httpStatus: 503, retryable: true }));
    h.advance(120_000);
    await h.worker.pollDue(async () => ({ httpStatus: 503, retryable: true }));
    expect(h.dlq.get(dead.entry.id)?.status).toBe('pending');
    expect(h.dlq.depth()).toBe(1);
  });

  it('manualRetry refuses resolved/discarded/unknown entries', () => {
    const h = harness();
    const dead = h.worker.handleFailure(failed({ failure: { errorMessage: 'invalid token' }, failureReason: 'invalid token' }));
    if (dead.action !== 'dlq') throw new Error('expected dlq');
    h.dlq.markDiscarded(dead.entry.id, 'ops');
    expect(h.worker.manualRetry(dead.entry.id, 'ops')).toBeUndefined();
    expect(h.worker.manualRetry('missing', 'ops')).toBeUndefined();
  });
});

describe('DLQ dashboard API over HTTP', () => {
  async function withServer(run: (base: string, h: ReturnType<typeof harness>) => Promise<void>): Promise<void> {
    const h = harness();
    const server = createDlqHttpServer(h.dlq, h.worker);
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const { port } = server.address() as AddressInfo;
    try {
      await run(`http://127.0.0.1:${port}`, h);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }

  it('lists and filters entries, reports stats', async () => {
    await withServer(async (base, h) => {
      h.worker.handleFailure(failed({ failureReason: 'invalid token', failure: { errorMessage: 'invalid token' } }));
      h.worker.handleFailure(failed({ notificationId: 'n-2', urgency: 'LOW', attemptsMade: 2 }));
      const list = await (await fetch(`${base}/api/v1/dlq`)).json() as { total: number; depth: number };
      expect(list).toMatchObject({ total: 2, depth: 2 });
      const filtered = await (await fetch(`${base}/api/v1/dlq?classification=permanent`)).json() as { total: number };
      expect(filtered.total).toBe(1);
      const byReason = await (await fetch(`${base}/api/v1/dlq?reason=503`)).json() as { total: number };
      expect(byReason.total).toBe(1);
      const stats = await (await fetch(`${base}/api/v1/dlq/stats`)).json() as {
        depth: number; by_classification: Record<string, number>;
      };
      expect(stats.depth).toBe(2);
      expect(stats.by_classification).toEqual({ transient: 1, permanent: 1, configuration: 0 });
    });
  });

  it('manual retry and discard endpoints, with conflict and 404 handling', async () => {
    await withServer(async (base, h) => {
      const dead = h.worker.handleFailure(failed({ urgency: 'LOW', attemptsMade: 2 }));
      if (dead.action !== 'dlq') throw new Error('expected dlq');
      const retry = await fetch(`${base}/api/v1/dlq/${dead.entry.id}/retry`, { method: 'POST' });
      expect(retry.status).toBe(202);
      expect(h.dlq.get(dead.entry.id)?.status).toBe('retrying');

      const other = h.worker.handleFailure(failed({ notificationId: 'n-9', urgency: 'LOW', attemptsMade: 2 }));
      if (other.action !== 'dlq') throw new Error('expected dlq');
      const discard = await fetch(`${base}/api/v1/dlq/${other.entry.id}/discard`, { method: 'POST' });
      expect(discard.status).toBe(200);
      const again = await fetch(`${base}/api/v1/dlq/${other.entry.id}/discard`, { method: 'POST' });
      expect(again.status).toBe(409);
      const missing = await fetch(`${base}/api/v1/dlq/nope/retry`, { method: 'POST' });
      expect(missing.status).toBe(404);
    });
  });

  it('rejects invalid filter values with 422', async () => {
    await withServer(async (base) => {
      expect((await fetch(`${base}/api/v1/dlq?classification=bogus`)).status).toBe(422);
      expect((await fetch(`${base}/api/v1/dlq?limit=0`)).status).toBe(422);
      expect((await fetch(`${base}/api/v1/dlq?event_code=NOPE-999`)).status).toBe(422);
    });
  });
});
