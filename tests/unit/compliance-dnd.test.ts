import {
  classifyEvent,
  ConsentLog,
  DndService,
  InMemoryDndCache,
  SimulatedDndRegistry,
} from '../../src/compliance/index';
import { ComplianceGate } from '../../src/compliance/compliance-gate';
import { InMemoryFrequencyCapStore } from '../../src/compliance/frequency-cap/frequency-cap';
import { DEFAULT_QUIET_HOURS } from '../../src/compliance/quiet-hours/quiet-hours';

const DND_PHONE = '+919876543210';
const CLEAR_PHONE = '+919876543211';
// 15:30 IST, outside default quiet hours.
const ACTIVE = new Date('2026-12-23T10:00:00.000Z');

function registryWithDnd(): SimulatedDndRegistry {
  return new SimulatedDndRegistry(new Map([[DND_PHONE, [1]]]));
}

describe('classification', () => {
  it('classifies margin calls and contract notes transactional', () => {
    expect(classifyEvent('RISK-001')).toBe('TRANSACTIONAL');
    expect(classifyEvent('REGX-003')).toBe('TRANSACTIONAL');
  });

  it('classifies engagement and advisory events promotional', () => {
    expect(classifyEvent('SIPX-005')).toBe('PROMOTIONAL');
    expect(classifyEvent('MKTX-003')).toBe('PROMOTIONAL');
  });
});

describe('DND registry and cache', () => {
  it('blocks promotional SMS to a DND-registered number', async () => {
    const dnd = new DndService(registryWithDnd());
    const decision = await dnd.checkSms(DND_PHONE, 'PROMOTIONAL');
    expect(decision.allowed).toBe(false);
    expect(decision.reason).toBe('dnd_blocked');
  });

  it('exempts transactional SMS even for DND numbers', async () => {
    const dnd = new DndService(registryWithDnd());
    const decision = await dnd.checkSms(DND_PHONE, 'TRANSACTIONAL');
    expect(decision.allowed).toBe(true);
    expect(decision.reason).toBe('transactional_exempt');
    expect(decision.registered).toBe(true);
  });

  it('allows promotional SMS to unregistered numbers', async () => {
    const dnd = new DndService(registryWithDnd());
    const decision = await dnd.checkSms(CLEAR_PHONE, 'PROMOTIONAL');
    expect(decision.allowed).toBe(true);
    expect(decision.reason).toBe('not_registered');
  });

  it('allows numbers registered only for other TRAI categories', async () => {
    const registry = new SimulatedDndRegistry(new Map([[DND_PHONE, [3, 7]]]));
    const decision = await new DndService(registry).checkSms(DND_PHONE, 'PROMOTIONAL');
    expect(decision.allowed).toBe(true);
    expect(decision.reason).toBe('registered_other_category');
  });

  it('serves repeat lookups from cache until the TTL expires', async () => {
    let nowMs = ACTIVE.getTime();
    const cache = new InMemoryDndCache(60_000, () => nowMs);
    const dnd = new DndService(registryWithDnd(), cache, () => nowMs);
    expect((await dnd.checkSms(DND_PHONE, 'PROMOTIONAL')).source).toBe('registry');
    expect((await dnd.checkSms(DND_PHONE, 'PROMOTIONAL')).source).toBe('cache');
    nowMs += 61_000;
    expect((await dnd.checkSms(DND_PHONE, 'PROMOTIONAL')).source).toBe('registry');
  });

  it('bypassCache forces a fresh registry read', async () => {
    const dnd = new DndService(registryWithDnd());
    await dnd.checkSms(DND_PHONE, 'PROMOTIONAL');
    const fresh = await dnd.checkSms(DND_PHONE, 'PROMOTIONAL', { bypassCache: true });
    expect(fresh.source).toBe('registry');
  });

  it('simulated daily refresh reloads only once stale', async () => {
    let nowMs = ACTIVE.getTime();
    let extract = new Map<string, readonly number[]>();
    const registry = new SimulatedDndRegistry(
      new Map(),
      () => Promise.resolve(extract),
      () => nowMs,
    );
    extract = new Map([[DND_PHONE, [1]]]);
    expect(await registry.refreshIfStale()).toBe(false);
    expect((await registry.lookup(DND_PHONE)).registered).toBe(false);
    nowMs += 24 * 60 * 60 * 1000;
    expect(registry.isStale()).toBe(true);
    expect(await registry.refreshIfStale()).toBe(true);
    expect(registry.refreshCount).toBe(1);
    expect((await registry.lookup(DND_PHONE)).registered).toBe(true);
  });
});

describe('consent audit log', () => {
  it('appends immutable, sequenced records', () => {
    const log = new ConsentLog();
    const first = log.record({
      userId: 'u1', channel: 'sms', action: 'OPT_IN', source: 'signup', at: ACTIVE,
    });
    log.record({
      userId: 'u1', channel: 'sms', action: 'OPT_OUT', source: 'sms_stop', at: ACTIVE,
    });
    expect(first.seq).toBe(1);
    expect(Object.isFrozen(first)).toBe(true);
    expect(log.size).toBe(2);
    expect(log.currentState('u1', 'sms')).toBe('OPT_OUT');
    // Returned copies cannot rewrite history.
    const copy = log.entries('u1')[0];
    expect(copy).toBeDefined();
    expect(Object.isFrozen(copy)).toBe(true);
    expect(log.entries('u1')).toHaveLength(2);
  });

  it('latest record wins per classification scope', () => {
    const log = new ConsentLog();
    log.record({ userId: 'u1', channel: 'sms', action: 'OPT_IN', source: 'signup' });
    log.record({
      userId: 'u1', channel: 'sms', action: 'OPT_OUT',
      classification: 'PROMOTIONAL', source: 'preference_api',
    });
    expect(log.currentState('u1', 'sms', 'PROMOTIONAL')).toBe('OPT_OUT');
    expect(log.currentState('u1', 'sms', 'TRANSACTIONAL')).toBe('OPT_IN');
  });

  it('WhatsApp needs its own opt-in; SMS opt-in does not imply it', () => {
    const log = new ConsentLog();
    log.record({ userId: 'u1', channel: 'sms', action: 'OPT_IN', source: 'signup' });
    expect(log.canSendWhatsApp('u1')).toBe(false);
    log.record({
      userId: 'u1', channel: 'whatsapp', action: 'OPT_IN', source: 'whatsapp_flow',
    });
    expect(log.canSendWhatsApp('u1')).toBe(true);
    log.record({
      userId: 'u1', channel: 'whatsapp', action: 'OPT_OUT', source: 'whatsapp_flow',
    });
    expect(log.canSendWhatsApp('u1')).toBe(false);
  });

  it('promotional SMS requires explicit opt-in', () => {
    const log = new ConsentLog();
    expect(log.smsConsent('u1', 'PROMOTIONAL', false).allowed).toBe(false);
    log.record({ userId: 'u1', channel: 'sms', action: 'OPT_IN', source: 'signup' });
    expect(log.smsConsent('u1', 'PROMOTIONAL', false).allowed).toBe(true);
  });

  it('transactional opt-out blocks unless regulatory-mandatory', () => {
    const log = new ConsentLog();
    log.record({ userId: 'u1', channel: 'sms', action: 'OPT_OUT', source: 'sms_stop' });
    expect(log.smsConsent('u1', 'TRANSACTIONAL', false).allowed).toBe(false);
    const bypass = log.smsConsent('u1', 'TRANSACTIONAL', true);
    expect(bypass.allowed).toBe(true);
    expect(bypass.bypassedOptOut).toBe(true);
  });
});

describe('compliance gate: DND last before SMS dispatch', () => {
  function gate(consent: ConsentLog): ComplianceGate {
    return new ComplianceGate(
      new DndService(registryWithDnd()),
      consent,
      new InMemoryFrequencyCapStore(),
    );
  }

  it('blocks promotional SMS at the DND step, push still sends', async () => {
    const consent = new ConsentLog();
    consent.record({ userId: 'u1', channel: 'sms', action: 'OPT_IN', source: 'signup' });
    const result = await gate(consent).evaluate({
      userId: 'u1', eventType: 'SIPX-005', channels: ['sms', 'push'],
      phoneE164: DND_PHONE, quietHours: DEFAULT_QUIET_HOURS, now: ACTIVE,
    });
    expect(result.sendChannels).toEqual(['push']);
    expect(result.decisions[0]?.action).toBe('blocked_dnd');
  });

  it('mandatory margin call SMS sends to a DND number', async () => {
    const result = await gate(new ConsentLog()).evaluate({
      userId: 'u1', eventType: 'RISK-001', channels: ['sms'],
      phoneE164: DND_PHONE, quietHours: DEFAULT_QUIET_HOURS, now: ACTIVE,
    });
    expect(result.sendChannels).toEqual(['sms']);
    expect(result.decisions[0]?.dnd?.reason).toBe('transactional_exempt');
  });

  it('promotional SMS without opt-in stops at consent, before DND', async () => {
    const result = await gate(new ConsentLog()).evaluate({
      userId: 'u1', eventType: 'SIPX-005', channels: ['sms'],
      phoneE164: CLEAR_PHONE, quietHours: DEFAULT_QUIET_HOURS, now: ACTIVE,
    });
    expect(result.decisions[0]?.action).toBe('blocked_consent');
    expect(result.decisions[0]?.dnd).toBeUndefined();
  });

  it('WhatsApp without separate opt-in is blocked by the gate', async () => {
    const consent = new ConsentLog();
    consent.record({ userId: 'u1', channel: 'sms', action: 'OPT_IN', source: 'signup' });
    const result = await gate(consent).evaluate({
      userId: 'u1', eventType: 'SIPX-001', channels: ['whatsapp'],
      phoneE164: CLEAR_PHONE, quietHours: DEFAULT_QUIET_HOURS, now: ACTIVE,
    });
    expect(result.decisions[0]?.action).toBe('blocked_consent');
    expect(result.decisions[0]?.reasons).toContain('whatsapp_no_opt_in');
  });

  it('guardSmsDispatch re-checks DND at dispatch time', async () => {
    const g = gate(new ConsentLog());
    const decision = await g.guardSmsDispatch(DND_PHONE, 'MKTX-003');
    expect(decision.allowed).toBe(false);
    const margin = await g.guardSmsDispatch(DND_PHONE, 'RISK-002');
    expect(margin.allowed).toBe(true);
  });

  it('DND-blocked SMS does not consume frequency caps', async () => {
    const consent = new ConsentLog();
    consent.record({ userId: 'u1', channel: 'sms', action: 'OPT_IN', source: 'signup' });
    const caps = new InMemoryFrequencyCapStore();
    const g = new ComplianceGate(new DndService(registryWithDnd()), consent, caps);
    await g.evaluate({
      userId: 'u1', eventType: 'SIPX-005', channels: ['sms'],
      phoneE164: DND_PHONE, quietHours: DEFAULT_QUIET_HOURS, now: ACTIVE,
    });
    expect(caps.counts('u1', 'sms', 'SIPX', ACTIVE).global24h).toBe(0);
  });
});
