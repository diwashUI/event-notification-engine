import {
  createEvent,
  type EventCode,
  type EventPayloadMap,
  type FinancialEvent,
} from '../../src/events/models';
import {
  InMemoryUserContextProvider,
  enrichEvent,
  resolvePreferences,
  type UserContext,
} from '../../src/notifications/engine/enrichment';
import {
  isRegulatoryMandatory,
  routeEvent,
  type RoutingDecision,
} from '../../src/notifications/routing';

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

async function route<C extends EventCode>(
  code: C,
  payload: EventPayloadMap[C],
  userOverrides: Partial<UserContext> = {},
): Promise<RoutingDecision> {
  const event = createEvent(code, 'user_0001', payload);
  const provider = new InMemoryUserContextProvider([user(userOverrides)]);
  return routeEvent(await enrichEvent(event as FinancialEvent, provider));
}

const marginPayload = {
  shortfall_amount: 15000,
  deadline: '2026-12-16T15:30:00+05:30',
  liquidation_risk: 'high',
};

describe('routing Priority 1: regulatory mandate', () => {
  it('mandatory channels override user preferences', async () => {
    const decision = await route('RISK-001', marginPayload, {
      channelPreferences: { sms: false, push: false, call: false },
    });
    expect(decision.regulatoryMandatory).toBe(true);
    expect(new Set(decision.channels)).toEqual(new Set(['sms', 'push', 'call']));
    expect(decision.decisions.every((d) => d.layer === 'regulatory')).toBe(true);
  });

  it('keeps a mandated channel with a warning when contact is missing', async () => {
    const decision = await route('RISK-001', marginPayload, { phoneE164: undefined });
    const sms = decision.decisions.find((d) => d.channel === 'sms');
    expect(sms?.action).toBe('include');
    expect(sms?.warning).toMatch(/missing_contact/);
  });

  it('classifies advisory and engagement events as non-mandatory', async () => {
    const decision = await route('SIPX-005', { goal_name: 'Retirement', percent_complete: 50 });
    expect(decision.regulatoryMandatory).toBe(false);
    expect(isRegulatoryMandatory).toBeDefined();
  });
});

describe('routing Priority 2: user preferences and contactability', () => {
  it('excludes WhatsApp without opt-in', async () => {
    const decision = await route(
      'SIPX-001',
      { fund_name: 'Flexi Cap', amount: 5000, date: '2026-12-19' },
      { whatsappOptIn: false },
    );
    expect(decision.channels).toEqual(['push']);
    expect(decision.decisions.find((d) => d.channel === 'whatsapp')?.reason).toMatch(/opt-in/);
  });

  it('per-category preference beats global channel preference', async () => {
    const decision = await route(
      'MKTX-004',
      { stock: 'BEL', new_milestone: '52_week_high' },
      {
        channelPreferences: { push: true, email: true },
        categoryPreferences: { MKTX: { push: false } },
      },
    );
    expect(decision.channels).toEqual(['email']);
    expect(decision.decisions.find((d) => d.channel === 'push')?.reason).toMatch(/user-category/);
  });

  it('excludes channels with no reachable address', async () => {
    const decision = await route(
      'TXNX-004',
      { company: 'Infosys', amount: 450, record_date: '2026-12-10', bank_account: 'XXXX1234' },
      { email: undefined },
    );
    expect(decision.channels).toEqual(['push']);
  });

  it('falls back to in-app when every default channel is excluded', async () => {
    const decision = await route(
      'SIPX-001',
      { fund_name: 'Flexi Cap', amount: 5000, date: '2026-12-19' },
      { whatsappOptIn: false, channelPreferences: { push: false } },
    );
    expect(decision.channels).toEqual(['in_app']);
    expect(decision.decisions.at(-1)?.layer).toBe('fallback');
  });

  it('preference hierarchy: segment, then user, then user-category', () => {
    const resolved = resolvePreferences(
      user({
        segment: 'hni',
        channelPreferences: { email: false },
        categoryPreferences: { TXNX: { sms: false } },
      }),
      'TXNX',
      { hni: { sms: true, email: true, push: false } },
    );
    expect(resolved.channels.sms).toBe(false);
    expect(resolved.source.sms).toBe('user-category');
    expect(resolved.channels.email).toBe(false);
    expect(resolved.source.email).toBe('user');
    expect(resolved.channels.push).toBe(false);
    expect(resolved.source.push).toBe('segment');
    expect(resolved.channels.in_app).toBe(true);
    expect(resolved.source.in_app).toBe('system');
  });
});

describe('routing Priorities 3 and 4: delivery and cost', () => {
  it('orders channels by per-user engagement', async () => {
    const decision = await route(
      'TXNX-001',
      { stock_name: 'RELIANCE', qty: 10, price: 2450.5, total: 24505 },
      { engagement: { push: 0.99, sms: 0.1 } },
    );
    expect(decision.channels[0]).toBe('push');
    expect(decision.channels.at(-1)).toBe('sms');
  });

  it('drops expensive WhatsApp for a non-urgent event covered by push', async () => {
    const decision = await route('SIPX-001', {
      fund_name: 'Flexi Cap',
      amount: 5000,
      date: '2026-12-19',
    });
    expect(decision.channels).toEqual(['push']);
    const whatsapp = decision.decisions.find((d) => d.channel === 'whatsapp');
    expect(whatsapp?.action).toBe('exclude');
    expect(whatsapp?.layer).toBe('cost');
    expect(decision.estimatedCostPaisa).toBe(0);
  });

  it('enforces the daily cost budget, keeping free channels', async () => {
    const decision = await route(
      'TXNX-004',
      { company: 'Infosys', amount: 450, record_date: '2026-12-10', bank_account: 'XXXX1234' },
      { costSpentTodayPaisa: 500, dailyCostBudgetPaisa: 500 },
    );
    expect(decision.channels).toEqual(['push']);
    expect(decision.decisions.find((d) => d.channel === 'email')?.reason).toMatch(/budget/);
  });

  it('is deterministic for identical inputs', async () => {
    const payload = { stock_name: 'RELIANCE', qty: 10, price: 2450.5, total: 24505 };
    const first = await route('TXNX-001', payload);
    const second = await route('TXNX-001', payload);
    expect(second).toEqual(first);
  });
});
