import {
  evaluateQuietHours,
  InMemoryFrequencyCapStore,
  isQuietAt,
  nextActiveStart,
  QuietHoursQueue,
  validateQuietHours,
  type FrequencyCapInput,
} from '../../src/compliance/index';
import { ComplianceGate } from '../../src/compliance/compliance-gate';
import { ConsentLog } from '../../src/compliance/dnd/consent';
import { DndService, SimulatedDndRegistry } from '../../src/compliance/dnd/dnd-registry';
import { DEFAULT_QUIET_HOURS } from '../../src/compliance/quiet-hours/quiet-hours';

const T0 = new Date('2026-12-23T10:00:00.000Z');

function input(overrides: Partial<FrequencyCapInput> = {}): FrequencyCapInput {
  return {
    userId: 'u1',
    channel: 'push',
    category: 'MKTX',
    eventType: 'MKTX-004',
    urgency: 'MEDIUM',
    regulatoryMandatory: false,
    now: T0,
    ...overrides,
  };
}

function seed(store: InMemoryFrequencyCapStore, n: number, over: Partial<FrequencyCapInput>): void {
  for (let i = 0; i < n; i += 1) store.record(input(over));
}

const CATS = [
  ['TXNX', 'TXNX-004'], ['RISK', 'RISK-005'], ['SIPX', 'SIPX-005'],
  ['MKTX', 'MKTX-003'], ['REGX', 'REGX-005'],
] as const;

/** Seed n sends spread across categories so only the global cap bites. */
function seedGlobal(store: InMemoryFrequencyCapStore, n: number): void {
  for (let i = 0; i < n; i += 1) {
    const [category, eventType] = CATS[i % CATS.length] ?? CATS[0];
    store.record(input({ channel: 'in_app', category, eventType }));
  }
}

describe('frequency caps', () => {
  it('global cap blocks the 13th notification in rolling 24h', () => {
    const store = new InMemoryFrequencyCapStore();
    seedGlobal(store, 12);
    const decision = store.peek(input());
    expect(decision.allowed).toBe(false);
    expect(decision.blockedBy).toContain('global_cap');
  });

  it('CRITICAL bypasses the global cap', () => {
    const store = new InMemoryFrequencyCapStore();
    seedGlobal(store, 12);
    const decision = store.peek(
      input({ eventType: 'RISK-001', category: 'RISK', urgency: 'CRITICAL', channel: 'sms', regulatoryMandatory: true }),
    );
    expect(decision.allowed).toBe(true);
    expect(decision.bypasses).toContain('global_cap_critical_bypass');
  });

  it('rolling window frees capacity after 24h', () => {
    const store = new InMemoryFrequencyCapStore();
    seedGlobal(store, 12);
    const later = new Date(T0.getTime() + 24 * 60 * 60 * 1000 + 1000);
    expect(store.peek(input({ now: later })).allowed).toBe(true);
  });

  it.each([
    ['sms', 5],
    ['push', 8],
    ['email', 3],
  ] as const)('per-channel cap %s = %i/day', (channel, cap) => {
    const store = new InMemoryFrequencyCapStore();
    seed(store, cap, { channel, category: 'TXNX', eventType: 'TXNX-004' });
    const decision = store.peek(input({ channel, category: 'REGX', eventType: 'REGX-005' }));
    expect(decision.allowed).toBe(false);
    expect(decision.blockedBy).toContain('channel_cap');
  });

  it('regulatory-mandatory bypasses the per-channel cap', () => {
    const store = new InMemoryFrequencyCapStore();
    seed(store, 5, { channel: 'sms', category: 'TXNX', eventType: 'TXNX-001' });
    const decision = store.peek(
      input({ channel: 'sms', category: 'REGX', eventType: 'REGX-001', regulatoryMandatory: true }),
    );
    expect(decision.allowed).toBe(true);
    expect(decision.bypasses).toContain('channel_cap_regulatory_bypass');
  });

  it('per-category cap blocks the 4th in an hour', () => {
    const store = new InMemoryFrequencyCapStore();
    seed(store, 3, { channel: 'in_app', category: 'MKTX', eventType: 'MKTX-003' });
    const decision = store.peek(input({ channel: 'in_app' }));
    expect(decision.blockedBy).toContain('category_cap');
  });

  it('margin calls always send past the category cap', () => {
    const store = new InMemoryFrequencyCapStore();
    seed(store, 3, { channel: 'in_app', category: 'RISK', eventType: 'RISK-005' });
    const decision = store.peek(
      input({ channel: 'sms', category: 'RISK', eventType: 'RISK-002', urgency: 'CRITICAL', regulatoryMandatory: true }),
    );
    expect(decision.allowed).toBe(true);
    expect(decision.bypasses).toContain('category_cap_margin_call_bypass');
  });

  it('category window is rolling 60 minutes', () => {
    const store = new InMemoryFrequencyCapStore();
    seed(store, 3, { channel: 'in_app', category: 'MKTX', eventType: 'MKTX-003' });
    const later = new Date(T0.getTime() + 61 * 60 * 1000);
    expect(store.peek(input({ channel: 'in_app', now: later })).allowed).toBe(true);
  });

  it('15min cooldown blocks repeat of same event type, then lifts', () => {
    const store = new InMemoryFrequencyCapStore();
    const first = input();
    expect(store.tryAcquire(first).allowed).toBe(true);
    const second = store.peek(
      input({ now: new Date(T0.getTime() + 10 * 60 * 1000) }),
    );
    expect(second.allowed).toBe(false);
    expect(second.blockedBy).toContain('cooldown');
    expect(second.cooldownUntil).toBe(new Date(T0.getTime() + 15 * 60 * 1000).toISOString());
    const third = store.peek(
      input({ now: new Date(T0.getTime() + 16 * 60 * 1000) }),
    );
    expect(third.allowed).toBe(true);
  });

  it('cooldown is configurable per event type (price alerts)', () => {
    const store = new InMemoryFrequencyCapStore({ 'MKTX-001': 60 });
    const price = input({
      eventType: 'MKTX-001', category: 'MKTX', urgency: 'HIGH',
    });
    expect(store.tryAcquire(price).allowed).toBe(true);
    const again = store.peek(
      input({
        eventType: 'MKTX-001', category: 'MKTX', urgency: 'HIGH',
        now: new Date(T0.getTime() + 30 * 60 * 1000),
      }),
    );
    expect(again.blockedBy).toContain('cooldown');
  });

  it('cooldown does not block a different event type', () => {
    const store = new InMemoryFrequencyCapStore();
    store.tryAcquire(input());
    const other = store.peek(
      input({ eventType: 'MKTX-005', channel: 'email' }),
    );
    expect(other.allowed).toBe(true);
  });

  it('tryAcquire records only when allowed (atomic check-and-record)', () => {
    const store = new InMemoryFrequencyCapStore();
    seedGlobal(store, 12);
    expect(store.tryAcquire(input()).allowed).toBe(false);
    expect(store.counts('u1', 'push', 'MKTX', T0).global24h).toBe(12);
    expect(
      store.tryAcquire(input({ urgency: 'CRITICAL', eventType: 'MKTX-002', regulatoryMandatory: true })).allowed,
    ).toBe(true);
    expect(store.counts('u1', 'push', 'MKTX', T0).global24h).toBe(13);
  });

  it('suggests digest past 8/day without blocking', () => {
    const store = new InMemoryFrequencyCapStore();
    seedGlobal(store, 8);
    expect(store.peek(input()).suggestDigest).toBe(false);
    seedGlobal(store, 1);
    const decision = store.peek(input());
    expect(decision.suggestDigest).toBe(true);
    expect(decision.allowed).toBe(true);
  });

  it('caps are per user', () => {
    const store = new InMemoryFrequencyCapStore();
    seedGlobal(store, 12);
    expect(store.peek(input({ userId: 'u2' })).allowed).toBe(true);
  });
});

describe('quiet hours', () => {
  it('default window is 21:00-08:00 Asia/Kolkata and valid', () => {
    expect(DEFAULT_QUIET_HOURS).toEqual({
      start: '21:00', end: '08:00', timezone: 'Asia/Kolkata',
    });
    expect(validateQuietHours(DEFAULT_QUIET_HOURS).valid).toBe(true);
  });

  it('rejects windows under the 6-hour minimum', () => {
    const v = validateQuietHours({ start: '23:00', end: '04:00', timezone: 'Asia/Kolkata' });
    expect(v.valid).toBe(false);
    expect(v.errors.join(' ')).toMatch(/minimum/);
  });

  it('rejects bad times and unknown timezones', () => {
    expect(validateQuietHours({ start: '9pm', end: '08:00', timezone: 'Asia/Kolkata' }).valid).toBe(false);
    expect(validateQuietHours({ start: '21:00', end: '08:00', timezone: 'Mars/Olympus' }).valid).toBe(false);
  });

  it('detects quiet time in the user timezone, not UTC', () => {
    // 17:00Z = 22:30 IST (quiet); 10:00Z = 15:30 IST (active).
    expect(isQuietAt(DEFAULT_QUIET_HOURS, new Date('2026-12-23T17:00:00Z'))).toBe(true);
    expect(isQuietAt(DEFAULT_QUIET_HOURS, new Date('2026-12-23T10:00:00Z'))).toBe(false);
    // Same instant is 12:00 in New York: active under a NY window.
    const ny = { start: '21:00', end: '08:00', timezone: 'America/New_York' };
    expect(isQuietAt(ny, new Date('2026-12-23T17:00:00Z'))).toBe(false);
  });

  it('queues evening notifications to 08:00 local next morning', () => {
    const decision = evaluateQuietHours(
      DEFAULT_QUIET_HOURS, 'MEDIUM', new Date('2026-12-23T17:00:00Z'),
    );
    expect(decision.action).toBe('queue');
    expect(decision.deliverAt).toBe('2026-12-24T02:30:00.000Z'); // 08:00 IST
  });

  it('queues after-midnight notifications to same-morning 08:00 local', () => {
    // 20:00Z Dec 23 = 01:30 IST Dec 24.
    const at = new Date('2026-12-23T20:00:00Z');
    expect(nextActiveStart(DEFAULT_QUIET_HOURS, at).toISOString()).toBe(
      '2026-12-24T02:30:00.000Z',
    );
  });

  it('supports non-wrapping custom windows', () => {
    const qh = { start: '01:00', end: '07:30', timezone: 'Asia/Kolkata' };
    expect(validateQuietHours(qh).valid).toBe(true);
    // 20:00Z = 01:30 IST, inside; delivers 07:30 IST = 02:00Z.
    const decision = evaluateQuietHours(qh, 'LOW', new Date('2026-12-23T20:00:00Z'));
    expect(decision.action).toBe('queue');
    expect(decision.deliverAt).toBe('2026-12-24T02:00:00.000Z');
  });

  it('CRITICAL bypasses quiet hours with an audit record', () => {
    const decision = evaluateQuietHours(
      DEFAULT_QUIET_HOURS, 'CRITICAL', new Date('2026-12-23T17:00:00Z'),
    );
    expect(decision.action).toBe('send_critical_bypass');
    expect(decision.audit).toMatch(/CRITICAL bypassed quiet hours/);
  });

  it('more than 5 queued collapse into a morning digest', () => {
    const queue = new QuietHoursQueue();
    for (let i = 0; i < 6; i += 1) {
      queue.enqueue({
        userId: 'u1', notificationId: `n${i}`, eventType: 'MKTX-004',
        queuedAt: '2026-12-23T17:00:00.000Z', deliverAt: '2026-12-24T02:30:00.000Z',
      });
    }
    const release = queue.releaseDue('u1', new Date('2026-12-24T02:30:00Z'));
    expect(release.kind).toBe('digest');
    expect(release.items).toHaveLength(6);
    expect(queue.size).toBe(0);
  });

  it('5 or fewer queued release individually; not-yet-due stay queued', () => {
    const queue = new QuietHoursQueue();
    for (let i = 0; i < 5; i += 1) {
      queue.enqueue({
        userId: 'u1', notificationId: `n${i}`, eventType: 'MKTX-004',
        queuedAt: '2026-12-23T17:00:00.000Z', deliverAt: '2026-12-24T02:30:00.000Z',
      });
    }
    expect(queue.releaseDue('u1', new Date('2026-12-24T00:00:00Z')).items).toHaveLength(0);
    const release = queue.releaseDue('u1', new Date('2026-12-24T03:00:00Z'));
    expect(release.kind).toBe('individual');
    expect(release.items).toHaveLength(5);
  });
});

describe('compliance gate: quiet hours and caps integration', () => {
  function gate(caps = new InMemoryFrequencyCapStore()): ComplianceGate {
    return new ComplianceGate(
      new DndService(new SimulatedDndRegistry()),
      new ConsentLog(),
      caps,
    );
  }

  it('queues non-critical sends during quiet hours without consuming caps', async () => {
    const caps = new InMemoryFrequencyCapStore();
    const g = gate(caps);
    const result = await g.evaluate({
      userId: 'u1', eventType: 'MKTX-004', channels: ['push'],
      quietHours: DEFAULT_QUIET_HOURS, now: new Date('2026-12-23T17:00:00Z'),
    });
    expect(result.decisions[0]?.action).toBe('queue_quiet_hours');
    expect(result.decisions[0]?.deliverAt).toBe('2026-12-24T02:30:00.000Z');
    expect(g.queue.queuedFor('u1')).toHaveLength(1);
    expect(caps.counts('u1', 'push', 'MKTX', T0).global24h).toBe(0);
  });

  it('margin call sends during quiet hours and is audited', async () => {
    const g = gate();
    const result = await g.evaluate({
      userId: 'u1', eventType: 'RISK-001', channels: ['sms', 'push'],
      phoneE164: '+919876543211', quietHours: DEFAULT_QUIET_HOURS,
      now: new Date('2026-12-23T17:00:00Z'),
    });
    expect(result.sendChannels).toEqual(['sms', 'push']);
    expect(result.audit.join(' ')).toMatch(/CRITICAL bypassed quiet hours/);
    expect(g.audit.length).toBeGreaterThan(0);
  });

  it('cap-blocked channel reports blocked_frequency_cap', async () => {
    const caps = new InMemoryFrequencyCapStore();
    seed(caps, 3, { channel: 'email', category: 'TXNX', eventType: 'TXNX-004' });
    const result = await gate(caps).evaluate({
      userId: 'u1', eventType: 'MKTX-004', channels: ['email'],
      quietHours: DEFAULT_QUIET_HOURS, now: T0,
    });
    expect(result.decisions[0]?.action).toBe('blocked_frequency_cap');
    expect(result.decisions[0]?.reasons).toContain('channel_cap');
  });
});
