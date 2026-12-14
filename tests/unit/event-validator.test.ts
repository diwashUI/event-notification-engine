import {
  EVENT_CODES,
  EVENT_DEFINITIONS,
  createEvent,
  isEventCode,
  type EventCode,
  type EventPayloadMap,
} from '../../src/events/models';
import {
  EventValidationError,
  parseEvent,
  validateEvent,
  validatePayload,
} from '../../src/events/validators';

/** One valid payload per event code, matching the taxonomy fields. */
const VALID_PAYLOADS: { [C in EventCode]: EventPayloadMap[C] } = {
  'TXNX-001': { stock_name: 'RELIANCE', qty: 10, price: 2450.5, total: 24505 },
  'TXNX-002': { stock_name: 'TCS', qty: 5, price: 3900, pnl: -1200 },
  'TXNX-003': { reason_code: 'INSUFFICIENT_FUNDS', support_link: 'https://example.com/help' },
  'TXNX-004': { company: 'Infosys', amount: 450, record_date: '2026-12-10', bank_account: 'XXXX1234' },
  'TXNX-005': { amount: 50000, source: 'UPI', available_balance: 62500 },
  'RISK-001': { shortfall_amount: 15000, deadline: '2026-12-14T15:30:00+05:30', liquidation_risk: 'high' },
  'RISK-002': { shortfall_amount: 40000, action_required: 'Add funds now', auto_square_off_time: '2026-12-14T15:15:00+05:30' },
  'RISK-003': { positions_closed: ['NIFTY25DEC24000CE'], pnl_impact: -8300, remaining_positions: 2 },
  'RISK-004': { risk_metric_breached: 'VaR 95%', affected_holdings: ['ADANIENT'] },
  'RISK-005': { over_concentrated_sector_or_stock: 'IT sector', allocation_percent: 62 },
  'SIPX-001': { fund_name: 'Example Flexi Cap Fund', amount: 5000, date: '2026-12-17' },
  'SIPX-002': { fund_name: 'Example Flexi Cap Fund', units_allotted: 42.318, nav: 118.15, total_investment: 60000 },
  'SIPX-003': { reason: 'Bank mandate failed', retry_date: '2026-12-18', action_required: 'Check bank balance' },
  'SIPX-004': { current_amount: 5000, suggested_increase: 1000 },
  'SIPX-005': { goal_name: 'Retirement', percent_complete: 50 },
  'MKTX-001': { stock: 'HDFCBANK', target_price: 1800, current_price: 1802.4, direction: 'above' },
  'MKTX-002': { stock: 'YESBANK', circuit_level: 'upper 10%' },
  'MKTX-003': { index_levels: { NIFTY: 26100.5, SENSEX: 85400.25 }, portfolio_overnight_change: 0.8 },
  'MKTX-004': { stock: 'BEL', new_milestone: '52_week_high' },
  'MKTX-005': { company: 'Wipro', date: '2026-12-15', expected_eps: 6.2 },
  'REGX-001': { expiry_date: '2027-01-13', documents_needed: ['PAN', 'Aadhaar'], submission_link: 'https://example.com/kyc' },
  'REGX-002': { current_nominee_status: 'not_registered', deadline: '2026-12-31', link: 'https://example.com/nominee' },
  'REGX-003': { trade_date: '2026-12-14', pdf_attachment: 'contract-note-2026-12-14.pdf' },
  'REGX-004': { period: 'Q3 FY2026-27', download_link: 'https://example.com/tax' },
  'REGX-005': { change_summary: 'New margin reporting rule', effective_date: '2027-01-01' },
};

function envelope(code: EventCode): Record<string, unknown> {
  return {
    event_type: code,
    event_id: '550e8400-e29b-41d4-a716-446655440000',
    source_system: 'trading-engine',
    timestamp: '2026-12-14T10:00:00.000Z',
    priority: 2,
    user_id: 'user_0001',
    payload: VALID_PAYLOADS[code],
    idempotency_key: `key-${code}`,
  };
}

describe('taxonomy coverage', () => {
  it('defines exactly 25 event codes', () => {
    expect(EVENT_CODES).toHaveLength(25);
    expect(new Set(EVENT_CODES).size).toBe(25);
  });

  it('has a definition for every code', () => {
    for (const code of EVENT_CODES) {
      expect(EVENT_DEFINITIONS[code].code).toBe(code);
      expect(EVENT_DEFINITIONS[code].defaultChannels.length).toBeGreaterThan(0);
    }
  });

  it('isEventCode accepts known codes and rejects others', () => {
    expect(isEventCode('RISK-001')).toBe(true);
    expect(isEventCode('RISK-999')).toBe(false);
    expect(isEventCode(42)).toBe(false);
    expect(isEventCode(undefined)).toBe(false);
  });
});

describe('validateEvent: valid events', () => {
  it.each(EVENT_CODES)('accepts a valid %s event', (code) => {
    const result = validateEvent(envelope(code));
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.event_type).toBe(code);
  });

  it('accepts optional payload fields when present', () => {
    const input = envelope('TXNX-001');
    input.payload = { ...VALID_PAYLOADS['TXNX-001'], portfolio_impact: '+2.1%' };
    expect(validateEvent(input).success).toBe(true);
  });

  it('accepts negative pnl on a sell order', () => {
    expect(validateEvent(envelope('TXNX-002')).success).toBe(true);
  });
});

describe('validateEvent: invalid events', () => {
  it('rejects an unknown event_type', () => {
    const input = { ...envelope('TXNX-001'), event_type: 'XXXX-001' };
    const result = validateEvent(input);
    expect(result.success).toBe(false);
  });

  it('rejects a missing payload field and names it', () => {
    const input = envelope('RISK-001');
    input.payload = { deadline: '2026-12-14T15:30:00+05:30', liquidation_risk: 'high' };
    const result = validateEvent(input);
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.errors.some((e) => e.field === 'payload.shortfall_amount')).toBe(true);
    }
  });

  it('rejects unknown payload fields (strict schemas)', () => {
    const input = envelope('TXNX-005');
    input.payload = { ...VALID_PAYLOADS['TXNX-005'], typo_field: 1 };
    expect(validateEvent(input).success).toBe(false);
  });

  it('rejects unknown envelope fields', () => {
    expect(validateEvent({ ...envelope('TXNX-001'), extra: true }).success).toBe(false);
  });

  it('rejects a non-UUID event_id', () => {
    expect(validateEvent({ ...envelope('TXNX-001'), event_id: 'not-a-uuid' }).success).toBe(false);
  });

  it('rejects priority outside 1-4', () => {
    expect(validateEvent({ ...envelope('TXNX-001'), priority: 0 }).success).toBe(false);
    expect(validateEvent({ ...envelope('TXNX-001'), priority: 5 }).success).toBe(false);
    expect(validateEvent({ ...envelope('TXNX-001'), priority: 1.5 }).success).toBe(false);
  });

  it('rejects a non-ISO timestamp', () => {
    expect(validateEvent({ ...envelope('TXNX-001'), timestamp: '14 Dec 2026' }).success).toBe(false);
  });

  it('rejects empty user_id and idempotency_key', () => {
    expect(validateEvent({ ...envelope('TXNX-001'), user_id: '' }).success).toBe(false);
    expect(validateEvent({ ...envelope('TXNX-001'), idempotency_key: '' }).success).toBe(false);
  });

  it('rejects negative money amounts', () => {
    const input = envelope('TXNX-005');
    input.payload = { amount: -100, source: 'UPI', available_balance: 0 };
    expect(validateEvent(input).success).toBe(false);
  });

  it('rejects fractional share quantity', () => {
    const input = envelope('TXNX-001');
    input.payload = { stock_name: 'RELIANCE', qty: 1.5, price: 100, total: 150 };
    expect(validateEvent(input).success).toBe(false);
  });

  it('rejects percent values above 100', () => {
    const input = envelope('RISK-005');
    input.payload = { over_concentrated_sector_or_stock: 'IT', allocation_percent: 140 };
    expect(validateEvent(input).success).toBe(false);
  });

  it('rejects an invalid direction enum', () => {
    const input = envelope('MKTX-001');
    input.payload = { stock: 'TCS', target_price: 1, current_price: 1, direction: 'sideways' };
    expect(validateEvent(input).success).toBe(false);
  });

  it('rejects a non-URL submission link', () => {
    const input = envelope('REGX-001');
    input.payload = { expiry_date: '2027-01-13', documents_needed: ['PAN'], submission_link: 'not a url' };
    expect(validateEvent(input).success).toBe(false);
  });

  it('rejects an empty documents_needed list', () => {
    const input = envelope('REGX-001');
    input.payload = { expiry_date: '2027-01-13', documents_needed: [], submission_link: 'https://example.com/kyc' };
    expect(validateEvent(input).success).toBe(false);
  });

  it('rejects a malformed date', () => {
    const input = envelope('SIPX-001');
    input.payload = { fund_name: 'Fund', amount: 100, date: '17-12-2026' };
    expect(validateEvent(input).success).toBe(false);
  });

  it('rejects non-object input without throwing', () => {
    expect(validateEvent(null).success).toBe(false);
    expect(validateEvent('TXNX-001').success).toBe(false);
    expect(validateEvent(undefined).success).toBe(false);
  });

  it('rejects a payload belonging to a different event code', () => {
    const input = { ...envelope('TXNX-001'), payload: VALID_PAYLOADS['SIPX-002'] };
    expect(validateEvent(input).success).toBe(false);
  });
});

describe('parseEvent and validatePayload', () => {
  it('parseEvent returns the typed event', () => {
    const event = parseEvent(envelope('RISK-002'));
    expect(event.event_type).toBe('RISK-002');
  });

  it('parseEvent throws EventValidationError with field errors', () => {
    expect(() => parseEvent({ event_type: 'RISK-002' })).toThrow(EventValidationError);
    try {
      parseEvent({ event_type: 'RISK-002' });
    } catch (error) {
      expect(error).toBeInstanceOf(EventValidationError);
      expect((error as EventValidationError).errors.length).toBeGreaterThan(0);
    }
  });

  it('validatePayload checks one payload in isolation', () => {
    expect(validatePayload('MKTX-002', VALID_PAYLOADS['MKTX-002']).success).toBe(true);
    const bad = validatePayload('MKTX-002', { stock: 'YESBANK' });
    expect(bad.success).toBe(false);
    if (!bad.success) expect(bad.errors[0]?.field).toBe('circuit_level');
  });
});

describe('createEvent factory', () => {
  it('fills id, timestamp, priority and idempotency key', () => {
    const event = createEvent('RISK-001', 'user_0001', VALID_PAYLOADS['RISK-001'], {
      eventId: '550e8400-e29b-41d4-a716-446655440000',
      timestamp: '2026-12-14T10:00:00.000Z',
    });
    expect(event.priority).toBe(1); // CRITICAL maps to priority 1
    expect(event.idempotency_key).toBe('RISK-001:550e8400-e29b-41d4-a716-446655440000');
    expect(event.source_system).toBe('notification-engine');
  });

  it('maps urgency to priority for LOW events', () => {
    const event = createEvent('SIPX-004', 'user_0001', VALID_PAYLOADS['SIPX-004']);
    expect(event.priority).toBe(4);
    expect(event.event_id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('honours explicit options', () => {
    const event = createEvent('TXNX-001', 'user_0001', VALID_PAYLOADS['TXNX-001'], {
      sourceSystem: 'trading-engine',
      priority: 1,
      idempotencyKey: 'custom-key',
    });
    expect(event.source_system).toBe('trading-engine');
    expect(event.priority).toBe(1);
    expect(event.idempotency_key).toBe('custom-key');
  });

  it('rejects an invalid payload instead of building a bad event', () => {
    expect(() =>
      createEvent('TXNX-005', 'user_0001', {
        amount: -5,
        source: 'UPI',
        available_balance: 0,
      }),
    ).toThrow(EventValidationError);
  });

  it('rejects an empty user id', () => {
    expect(() => createEvent('TXNX-001', '', VALID_PAYLOADS['TXNX-001'])).toThrow(
      EventValidationError,
    );
  });
});
