import {
  DlqDepthMonitor,
  DlqStore,
  classifyFailure,
  type DlqEntryInput,
} from '../../src/delivery/retry/dlq';

describe('automated DLQ classification', () => {
  it.each([
    [{ httpStatus: 503 }, 'transient'],
    [{ httpStatus: 429 }, 'transient'],
    [{ errorCode: 'ETIMEDOUT', errorMessage: 'request timeout' }, 'transient'],
    [{ errorCode: 'CIRCUIT_OPEN' }, 'transient'],
    [{ errorMessage: 'provider quota exhausted' }, 'transient'],
    [{ errorCode: 'RETRY_BUDGET_EXHAUSTED' }, 'transient'],
    [{ errorMessage: 'invalid recipient number' }, 'permanent'],
    [{ errorMessage: 'push token unregistered' }, 'permanent'],
    [{ errorMessage: 'email bounced: mailbox does not exist' }, 'permanent'],
    [{ errorMessage: 'user opted out' }, 'permanent'],
    [{ httpStatus: 422 }, 'permanent'],
    [{ httpStatus: 401 }, 'configuration'],
    [{ httpStatus: 403, errorMessage: 'invalid recipient' }, 'configuration'],
    [{ errorMessage: 'invalid api key' }, 'configuration'],
    [{ errorMessage: 'sender id not approved' }, 'configuration'],
    [{ errorMessage: 'template not found: RISK-001-v3' }, 'configuration'],
  ] as const)('classifies %o as %s', (failure, expected) => {
    expect(classifyFailure(failure)).toBe(expected);
  });

  it('unknown failures follow the provider retryable flag, defaulting permanent', () => {
    expect(classifyFailure({ errorCode: 'WEIRD', retryable: true })).toBe('transient');
    expect(classifyFailure({ errorCode: 'WEIRD', retryable: false })).toBe('permanent');
    expect(classifyFailure({})).toBe('permanent');
  });
});

function input(overrides: Partial<DlqEntryInput> = {}): DlqEntryInput {
  return {
    notificationId: 'n-1',
    userId: 'u-1',
    eventCode: 'RISK-001',
    channel: 'sms',
    urgency: 'CRITICAL',
    failureReason: 'provider timeout after max retries',
    failure: { httpStatus: 503 },
    attemptCount: 10,
    ...overrides,
  };
}

describe('DLQ store', () => {
  it('adds entries pending with classification derived from the failure', () => {
    const store = new DlqStore(() => 1_700_000_000_000);
    const entry = store.add(input());
    expect(entry.status).toBe('pending');
    expect(entry.classification).toBe('transient');
    expect(entry.attemptCount).toBe(10);
    expect(store.depth()).toBe(1);
  });

  it('filters by classification, status, channel, event and reason', () => {
    const store = new DlqStore(() => 1_000);
    store.add(input());
    store.add(input({
      notificationId: 'n-2', channel: 'push', eventCode: 'MKTX-001',
      failureReason: 'invalid token', failure: { errorMessage: 'invalid token' },
    }));
    store.add(input({
      notificationId: 'n-3', channel: 'email',
      failureReason: 'invalid api key', failure: { httpStatus: 401 },
    }));
    expect(store.list().total).toBe(3);
    expect(store.list({ classification: 'permanent' }).entries[0]?.notificationId).toBe('n-2');
    expect(store.list({ channel: 'email' }).total).toBe(1);
    expect(store.list({ eventCode: 'MKTX-001' }).total).toBe(1);
    expect(store.list({ reason: 'TIMEOUT' }).total).toBe(1);
    expect(store.list({ status: 'pending' }).total).toBe(3);
    expect(store.countsByClassification()).toEqual({ transient: 1, permanent: 1, configuration: 1 });
  });

  it('paginates with limit and offset', () => {
    const store = new DlqStore(() => 1_000);
    for (let i = 0; i < 5; i += 1) store.add(input({ notificationId: `n-${i}` }));
    const page = store.list({ limit: 2, offset: 2 });
    expect(page.total).toBe(5);
    expect(page.entries).toHaveLength(2);
  });

  it('resolved and discarded entries leave the depth count', () => {
    const store = new DlqStore(() => 1_000);
    const a = store.add(input());
    const b = store.add(input({ notificationId: 'n-2' }));
    store.markResolved(a.id, 'ops');
    store.markDiscarded(b.id, 'ops');
    expect(store.depth()).toBe(0);
    expect(store.get(a.id)?.resolvedBy).toBe('ops');
    expect(store.get(b.id)?.status).toBe('discarded');
  });

  it('markFailedAgain returns a retrying entry to pending with attempt counted', () => {
    const store = new DlqStore(() => 1_000);
    const entry = store.add(input());
    store.markRetrying(entry.id, 2_000, 'ops');
    expect(store.get(entry.id)?.status).toBe('retrying');
    const again = store.markFailedAgain(entry.id, 'still timing out');
    expect(again?.status).toBe('pending');
    expect(again?.attemptCount).toBe(11);
    expect(again?.failureReason).toBe('still timing out');
  });

  it('unknown ids return undefined', () => {
    const store = new DlqStore();
    expect(store.get('nope')).toBeUndefined();
    expect(store.markDiscarded('nope', 'ops')).toBeUndefined();
  });
});

describe('DLQ depth alerting (brief: >100 for >5 minutes pages on-call)', () => {
  it('does not alert at or below threshold', () => {
    let now = 0;
    const monitor = new DlqDepthMonitor({ now: (): number => now });
    expect(monitor.evaluate(100)).toBeUndefined();
    now += 600_000;
    expect(monitor.evaluate(100)).toBeUndefined();
  });

  it('alerts once after the sustain window, then resets on recovery', () => {
    let now = 0;
    const alerts: string[] = [];
    const monitor = new DlqDepthMonitor({
      now: (): number => now,
      onAlert: (alert): void => { alerts.push(alert.message); },
    });
    expect(monitor.evaluate(150)).toBeUndefined();
    now += 299_000;
    expect(monitor.evaluate(150)).toBeUndefined();
    now += 2_000;
    const alert = monitor.evaluate(150);
    expect(alert?.severity).toBe('CRITICAL');
    expect(alert?.depth).toBe(150);
    expect(monitor.evaluate(150)).toBeUndefined(); // once per episode
    expect(alerts).toHaveLength(1);
    monitor.evaluate(10); // recovered
    now += 400_000;
    expect(monitor.evaluate(150)).toBeUndefined(); // new episode starts timing
  });

  it('a dip below threshold restarts the sustain clock', () => {
    let now = 0;
    const monitor = new DlqDepthMonitor({ threshold: 5, sustainMs: 60_000, now: (): number => now });
    monitor.evaluate(9);
    now += 50_000;
    monitor.evaluate(2);
    monitor.evaluate(9);
    now += 50_000;
    expect(monitor.evaluate(9)).toBeUndefined();
    now += 11_000;
    expect(monitor.evaluate(9)?.depth).toBe(9);
  });
});
