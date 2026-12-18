/**
 * Day 4 unit tests: rendering, personalisation pipeline, required-field
 * validation, localisation with English fallback, channel layouts.
 */
import { createEvent } from '../../src/events/models/event-factory';
import type { FinancialEvent } from '../../src/events/models/event-types';
import type { UserContext } from '../../src/notifications/engine/enrichment';
import { createDefaultRegistry } from '../../src/templates/definitions';
import { TemplateEngine } from '../../src/templates/engine/engine';
import { buildPersonalisationContext } from '../../src/templates/engine/personalisation';
import { TemplateRegistry } from '../../src/templates/engine/registry';
import {
  TemplateNotFoundError,
  TemplateValidationError,
  type Locale,
} from '../../src/templates/types';

const engine = new TemplateEngine(createDefaultRegistry());
const MORNING_IST = new Date('2026-12-18T04:00:00Z'); // 09:30 IST

function user(overrides: Partial<UserContext> = {}): UserContext {
  return {
    userId: 'user_0001',
    displayName: 'Asha Rao',
    email: 'asha@example.com',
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

const buyEvent = createEvent('TXNX-001', 'user_0001', {
  stock_name: 'RELIANCE',
  qty: 10,
  price: 2500.5,
  total: 25005,
});

describe('channel layouts', () => {
  it('renders English SMS from the v2 template in GSM-7 with Rs. amounts', () => {
    const rendered = engine.render(buyEvent, user(), 'sms', MORNING_IST);
    expect(rendered.templateId).toBe('TXNX-001-v2');
    expect(rendered.body).toBe('Buy executed: 10 RELIANCE at Rs.2,500.50, total Rs.25,005.');
    expect(rendered.sms).toMatchObject({ encoding: 'GSM-7', truncated: false, segments: 1 });
    expect(rendered.title).toBeUndefined();
  });

  it('renders email with subject, greeting, rupee amounts and sign-off', () => {
    const rendered = engine.render(buyEvent, user(), 'email', MORNING_IST);
    expect(rendered.subject).toBe('Buy executed');
    expect(rendered.body).toContain('Good morning Asha,');
    expect(rendered.body).toContain('₹2,500.50');
    expect(rendered.body).toContain('Team WealthBridge');
    expect(rendered.body).not.toContain('Portfolio impact');
    expect(rendered.body).not.toMatch(/ \n/); // no trailing space from empty detail
  });

  it('includes the optional detail clause when the field is present', () => {
    const withImpact = createEvent('TXNX-001', 'user_0001', {
      stock_name: 'RELIANCE',
      qty: 10,
      price: 2500.5,
      total: 25005,
      portfolio_impact: 'RELIANCE is now 12% of your portfolio',
    });
    const rendered = engine.render(withImpact, user(), 'email', MORNING_IST);
    expect(rendered.body).toContain('Portfolio impact: RELIANCE is now 12% of your portfolio.');
  });

  it('renders push with title and body', () => {
    const rendered = engine.render(buyEvent, user(), 'push', MORNING_IST);
    expect(rendered.title).toBe('Buy executed');
    expect(rendered.body).toContain('RELIANCE');
  });

  it('renders the margin-call voice script with the spoken intro', () => {
    const margin = createEvent('RISK-001', 'user_0001', {
      shortfall_amount: 150000,
      deadline: '2026-12-18T15:30:00+05:30',
      liquidation_risk: 'positions may be squared off',
    });
    const rendered = engine.render(margin, user(), 'call', MORNING_IST);
    expect(rendered.body).toContain('Hello, this is WealthBridge');
    expect(rendered.body).toContain('₹1,50,000');
    expect(rendered.body).toContain('3:30');
  });

  it('renders WhatsApp with a greeting and first name', () => {
    const sip = createEvent('SIPX-001', 'user_0001', {
      fund_name: 'Index Fund',
      amount: 5000,
      date: '2026-12-21',
    });
    const rendered = engine.render(sip, user(), 'whatsapp', MORNING_IST);
    expect(rendered.body).toContain('Good morning Asha,');
    expect(rendered.body).toContain('Index Fund');
    expect(rendered.body).toContain('21 Dec 2026');
  });

  it('renders the contract-note email with subject and attachment link', () => {
    const note = createEvent('REGX-003', 'user_0001', {
      trade_date: '2026-12-17',
      pdf_attachment: 'https://example.com/notes/123.pdf',
    });
    const rendered = engine.render(note, user(), 'email', MORNING_IST);
    expect(rendered.subject).toBe('Contract note generated');
    expect(rendered.body).toContain('17 Dec 2026');
    expect(rendered.body).toContain('https://example.com/notes/123.pdf');
  });

  it('throws when no template exists for the channel', () => {
    const note = createEvent('REGX-003', 'user_0001', {
      trade_date: '2026-12-17',
      pdf_attachment: 'https://example.com/notes/123.pdf',
    });
    expect(() => engine.render(note, user(), 'sms', MORNING_IST)).toThrow(TemplateNotFoundError);
  });
});

describe('localisation and fallback', () => {
  it('renders Hindi SMS in UCS-2 with the rupee sign', () => {
    const rendered = engine.render(buyEvent, user({ locale: 'hi' }), 'sms', MORNING_IST);
    expect(rendered.templateId).toBe('TXNX-001-v1');
    expect(rendered.localeUsed).toBe('hi');
    expect(rendered.fallback).toBe(false);
    expect(rendered.sms?.encoding).toBe('UCS-2');
    expect(rendered.body).toContain('₹25,005');
  });

  it.each(['mr', 'ta', 'te'] as Locale[])('renders SIP reminder in %s', (locale) => {
    const sip = createEvent('SIPX-001', 'user_0001', {
      fund_name: 'Index Fund',
      amount: 5000,
      date: '2026-12-21',
    });
    const rendered = engine.render(sip, user({ locale }), 'whatsapp', MORNING_IST);
    expect(rendered.localeUsed).toBe(locale);
    expect(rendered.fallback).toBe(false);
    expect(rendered.body).toContain('Index Fund');
    expect(rendered.body).toContain('Asha');
  });

  it('falls back to English when the locale template is missing', () => {
    const registry = new TemplateRegistry();
    registry.register({
      id: 'TXNX-001-v1',
      eventCode: 'TXNX-001',
      channel: 'sms',
      locale: 'en',
      version: 1,
      body: 'Bought {{qty}} {{stock_name}}.',
      requiredFields: ['qty', 'stock_name'],
      optionalFields: [],
      active: true,
    });
    const fallbackEngine = new TemplateEngine(registry);
    const rendered = fallbackEngine.render(buyEvent, user({ locale: 'ta' }), 'sms', MORNING_IST);
    expect(rendered.localeRequested).toBe('ta');
    expect(rendered.localeUsed).toBe('en');
    expect(rendered.fallback).toBe(true);
    expect(rendered.body).toBe('Bought 10 RELIANCE.');
  });
});

describe('personalisation pipeline', () => {
  it.each([
    ['2026-12-18T04:00:00Z', 'Good morning'],
    ['2026-12-18T08:00:00Z', 'Good afternoon'],
    ['2026-12-18T14:00:00Z', 'Good evening'],
  ])('greets by time of day in the user timezone (%s)', (iso, greeting) => {
    const rendered = engine.render(buyEvent, user(), 'email', new Date(iso));
    expect(rendered.body).toContain(`${greeting} Asha,`);
  });

  it('defaults a missing display name to Investor', () => {
    const rendered = engine.render(buyEvent, user({ displayName: '  ' }), 'email', MORNING_IST);
    expect(rendered.body).toContain('Good morning Investor,');
  });

  it('derives remaining percent for goal milestones', () => {
    const goal = createEvent('SIPX-005', 'user_0001', {
      goal_name: 'Home Fund',
      percent_complete: 75,
    });
    const rendered = engine.render(goal, user(), 'in_app', MORNING_IST);
    expect(rendered.body).toContain('75% complete, 25% to go');
  });

  it('derives direction label for price alerts', () => {
    const alert = createEvent('MKTX-001', 'user_0001', {
      stock: 'TCS',
      target_price: 4000,
      current_price: 4100,
      direction: 'above',
    });
    const rendered = engine.render(alert, user(), 'sms', MORNING_IST);
    expect(rendered.body).toContain('above your target of Rs.4,000');
  });

  it('derives the milestone label and index summary', () => {
    const milestone = createEvent('MKTX-004', 'user_0001', {
      stock: 'INFY',
      new_milestone: '52_week_high',
    });
    expect(engine.render(milestone, user(), 'push', MORNING_IST).body).toContain(
      'new 52-week high',
    );
    const market = createEvent('MKTX-003', 'user_0001', {
      index_levels: { NIFTY: 24500, SENSEX: 81000 },
    });
    expect(engine.render(market, user(), 'push', MORNING_IST).body).toContain(
      'NIFTY 24,500, SENSEX 81,000',
    );
  });

  it('derives profit/loss direction for sell orders', () => {
    const sell = createEvent('TXNX-002', 'user_0001', {
      stock_name: 'TCS',
      qty: 5,
      price: 3900,
      pnl: -500,
    });
    expect(engine.render(sell, user(), 'sms', MORNING_IST).body).toContain('(loss)');
  });

  it('derives hours remaining before a margin deadline', () => {
    const margin = createEvent('RISK-001', 'user_0001', {
      shortfall_amount: 150000,
      deadline: '2026-12-18T15:30:00+05:30',
      liquidation_risk: 'high',
    });
    const { context } = buildPersonalisationContext(margin, user(), MORNING_IST);
    expect(context['hours_remaining']).toBe(6);
    expect(context['first_name']).toBe('Asha');
    expect(context['brand']).toBe('WealthBridge');
  });
});

describe('required-field validation', () => {
  it('lists every missing required field instead of rendering blanks', () => {
    const broken = {
      ...buyEvent,
      payload: { stock_name: 'RELIANCE', qty: 10 },
    } as unknown as FinancialEvent;
    try {
      engine.render(broken, user(), 'sms', MORNING_IST);
      throw new Error('expected render to throw');
    } catch (error) {
      expect(error).toBeInstanceOf(TemplateValidationError);
      expect((error as TemplateValidationError).missingFields).toEqual(
        expect.arrayContaining(['price', 'total']),
      );
    }
  });

  it('treats empty strings and empty arrays as missing', () => {
    const emptyName = {
      ...buyEvent,
      payload: { stock_name: ' ', qty: 10, price: 100, total: 1000 },
    } as unknown as FinancialEvent;
    expect(() => engine.render(emptyName, user(), 'sms', MORNING_IST)).toThrow(
      /stock_name/,
    );
    const squaredOff = createEvent('RISK-003', 'user_0001', {
      positions_closed: ['RELIANCE'],
      pnl_impact: -1000,
      remaining_positions: 2,
    });
    const emptyPositions = {
      ...squaredOff,
      payload: { positions_closed: [], pnl_impact: -1000, remaining_positions: 2 },
    } as unknown as FinancialEvent;
    expect(() => engine.render(emptyPositions, user(), 'sms', MORNING_IST)).toThrow(
      /positions_closed/,
    );
  });

  it('omits optional sections cleanly when fields are absent', () => {
    const rejected = createEvent('TXNX-003', 'user_0001', { reason_code: 'INSUFFICIENT_FUNDS' });
    const rendered = engine.render(rejected, user(), 'sms', MORNING_IST);
    expect(rendered.body).toBe('Your order was rejected. Reason: INSUFFICIENT_FUNDS.');
  });
});

describe('escaping and SMS truncation in render', () => {
  it('escapes payload markup in email but not in plain-text SMS', () => {
    const hostile = createEvent('TXNX-001', 'user_0001', {
      stock_name: '<script>alert(1)</script>',
      qty: 1,
      price: 100,
      total: 100,
    });
    const email = engine.render(hostile, user(), 'email', MORNING_IST);
    expect(email.body).toContain('&lt;script&gt;');
    expect(email.body).not.toContain('<script>');
    const sms = engine.render(hostile, user(), 'sms', MORNING_IST);
    expect(sms.body).toContain('<script>alert(1)</script>');
  });

  it('truncates an over-long SMS to one segment and reports it', () => {
    const squaredOff = createEvent('RISK-003', 'user_0001', {
      positions_closed: Array.from({ length: 12 }, (_, i) => `STOCKNAME${i}LIMITED`),
      pnl_impact: -25000,
      remaining_positions: 3,
    });
    const rendered = engine.render(squaredOff, user(), 'sms', MORNING_IST);
    expect(rendered.sms?.truncated).toBe(true);
    expect(rendered.sms?.segments).toBe(1);
    expect(rendered.body.length).toBeLessThanOrEqual(160);
  });

  it('serves a stable A/B variant for the SIP reminder push', () => {
    const sip = createEvent('SIPX-001', 'user_0001', {
      fund_name: 'Index Fund',
      amount: 5000,
      date: '2026-12-21',
    });
    const first = engine.render(sip, user(), 'push', MORNING_IST);
    const second = engine.render(sip, user(), 'push', MORNING_IST);
    expect(['A', 'B']).toContain(first.variant);
    expect(first.variant).toBe(second.variant);
    expect(first.body).toBe(second.body);
  });
});
