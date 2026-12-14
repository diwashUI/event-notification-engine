/**
 * Zod validators for the ingestion envelope and all 25 event payloads.
 * Payload schemas are strict: unknown fields are rejected so producer typos
 * surface at ingestion (422 VALIDATION_FAILED) instead of silently dropping
 * personalisation data. Result shape mirrors Appendix A field details.
 */
import { z } from 'zod';
import {
  EVENT_CODES,
  type EventCode,
  type EventPayloadMap,
  type FinancialEvent,
} from '../models/event-types';

const str = z.string().min(1);
const url = z.url();
const money = z.number().finite().nonnegative();
const signedMoney = z.number().finite();
const percent = z.number().finite().min(0).max(100);
const isoDate = z.iso.date();
const isoDateTime = z.iso.datetime({ offset: true });
const strList = z.array(str).min(1);

export const payloadSchemas: { [C in EventCode]: z.ZodType<EventPayloadMap[C]> } = {
  'TXNX-001': z.strictObject({ stock_name: str, qty: z.number().int().positive(), price: money, total: money, portfolio_impact: str.optional() }),
  'TXNX-002': z.strictObject({ stock_name: str, qty: z.number().int().positive(), price: money, pnl: signedMoney, tax_implication: str.optional() }),
  'TXNX-003': z.strictObject({ reason_code: str, alternative_action: str.optional(), support_link: url.optional() }),
  'TXNX-004': z.strictObject({ company: str, amount: money, record_date: isoDate, bank_account: str }),
  'TXNX-005': z.strictObject({ amount: money, source: str, available_balance: money }),
  'RISK-001': z.strictObject({ shortfall_amount: money, deadline: isoDateTime, liquidation_risk: str }),
  'RISK-002': z.strictObject({ shortfall_amount: money, action_required: str, auto_square_off_time: isoDateTime }),
  'RISK-003': z.strictObject({ positions_closed: strList, pnl_impact: signedMoney, remaining_positions: z.number().int().nonnegative() }),
  'RISK-004': z.strictObject({ risk_metric_breached: str, affected_holdings: strList, suggestion: str.optional() }),
  'RISK-005': z.strictObject({ over_concentrated_sector_or_stock: str, allocation_percent: percent }),
  'SIPX-001': z.strictObject({ fund_name: str, amount: money, date: isoDate, bank_balance_check: str.optional() }),
  'SIPX-002': z.strictObject({ fund_name: str, units_allotted: z.number().finite().positive(), nav: money, total_investment: money }),
  'SIPX-003': z.strictObject({ reason: str, retry_date: isoDate.optional(), action_required: str }),
  'SIPX-004': z.strictObject({ current_amount: money, suggested_increase: money, goal_impact: str.optional() }),
  'SIPX-005': z.strictObject({ goal_name: str, percent_complete: percent, projected_completion: isoDate.optional() }),
  'MKTX-001': z.strictObject({ stock: str, target_price: money, current_price: money, direction: z.enum(['above', 'below']) }),
  'MKTX-002': z.strictObject({ stock: str, circuit_level: str, trading_halt_duration: str.optional() }),
  'MKTX-003': z.strictObject({ index_levels: z.record(str, z.number().finite()), portfolio_overnight_change: signedMoney.optional() }),
  'MKTX-004': z.strictObject({ stock: str, new_milestone: z.enum(['52_week_high', '52_week_low']), holding_status: str.optional() }),
  'MKTX-005': z.strictObject({ company: str, date: isoDate, expected_eps: signedMoney.optional(), historical_eps: signedMoney.optional() }),
  'REGX-001': z.strictObject({ expiry_date: isoDate, documents_needed: strList, submission_link: url }),
  'REGX-002': z.strictObject({ current_nominee_status: str, deadline: isoDate, link: url }),
  'REGX-003': z.strictObject({ trade_date: isoDate, pdf_attachment: str, summary: str.optional() }),
  'REGX-004': z.strictObject({ period: str, download_link: url, key_figures: z.record(str, z.number().finite()).optional() }),
  'REGX-005': z.strictObject({ change_summary: str, impact_on_user: str.optional(), effective_date: isoDate }),
};

const envelopeFields = {
  event_id: z.uuid(),
  source_system: str.max(100),
  timestamp: isoDateTime,
  priority: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]),
  user_id: str.max(128),
  idempotency_key: str.max(255),
};

const eventSchemas = EVENT_CODES.map((code) =>
  z.strictObject({
    event_type: z.literal(code),
    ...envelopeFields,
    payload: payloadSchemas[code],
  }),
);

/** Discriminated union over event_type; payload checked per event code. */
export const financialEventSchema = z.discriminatedUnion(
  'event_type',
  eventSchemas as [(typeof eventSchemas)[number], ...(typeof eventSchemas)[number][]],
);

export interface FieldError {
  field: string;
  message: string;
}

export type ValidationResult =
  | { success: true; data: FinancialEvent }
  | { success: false; errors: FieldError[] };

function toFieldErrors(error: z.ZodError): FieldError[] {
  return error.issues.map((issue) => ({
    field: issue.path.length > 0 ? issue.path.join('.') : '(root)',
    message: issue.message,
  }));
}

/** Validate an untrusted ingestion payload. Never throws. */
export function validateEvent(input: unknown): ValidationResult {
  const result = financialEventSchema.safeParse(input);
  if (result.success) {
    return { success: true, data: result.data as FinancialEvent };
  }
  return { success: false, errors: toFieldErrors(result.error) };
}

export class EventValidationError extends Error {
  readonly errors: FieldError[];
  constructor(errors: FieldError[]) {
    super(`Event validation failed: ${errors.map((e) => `${e.field}: ${e.message}`).join('; ')}`);
    this.name = 'EventValidationError';
    this.errors = errors;
  }
}

/** Validate and return the typed event, or throw EventValidationError. */
export function parseEvent(input: unknown): FinancialEvent {
  const result = validateEvent(input);
  if (!result.success) throw new EventValidationError(result.errors);
  return result.data;
}

/** Validate only a payload against its event code's schema. */
export function validatePayload<C extends EventCode>(
  code: C,
  payload: unknown,
): { success: true; data: EventPayloadMap[C] } | { success: false; errors: FieldError[] } {
  const result = payloadSchemas[code].safeParse(payload);
  if (result.success) return { success: true, data: result.data };
  return { success: false, errors: toFieldErrors(result.error) };
}
