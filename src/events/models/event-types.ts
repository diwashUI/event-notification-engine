/**
 * Event models for the 25 financial event types in docs/event-taxonomy.yaml
 * (brief Section A2). Payload field names mirror each event's
 * personalisation_fields in that taxonomy; types are the sensible reading of
 * each field (money as number in rupees, dates/times as ISO strings).
 */

export const EVENT_CODES = [
  'TXNX-001', 'TXNX-002', 'TXNX-003', 'TXNX-004', 'TXNX-005',
  'RISK-001', 'RISK-002', 'RISK-003', 'RISK-004', 'RISK-005',
  'SIPX-001', 'SIPX-002', 'SIPX-003', 'SIPX-004', 'SIPX-005',
  'MKTX-001', 'MKTX-002', 'MKTX-003', 'MKTX-004', 'MKTX-005',
  'REGX-001', 'REGX-002', 'REGX-003', 'REGX-004', 'REGX-005',
] as const;

export type EventCode = (typeof EVENT_CODES)[number];
export type EventCategory = 'TXNX' | 'RISK' | 'SIPX' | 'MKTX' | 'REGX';
export type Urgency = 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW';
export type Classification = 'TRANSACTIONAL' | 'PROMOTIONAL';
export type Channel = 'sms' | 'email' | 'push' | 'whatsapp' | 'in_app' | 'call';
/** Ingestion API priority: 1 is highest (Appendix A). */
export type Priority = 1 | 2 | 3 | 4;

export interface EventDefinition {
  code: EventCode;
  name: string;
  category: EventCategory;
  urgency: Urgency;
  regulatory: string;
  classification: Classification;
  defaultChannels: readonly Channel[];
  maxLatency: string;
}

const def = (
  code: EventCode, name: string, urgency: Urgency, regulatory: string,
  classification: Classification, defaultChannels: readonly Channel[],
  maxLatency: string,
): EventDefinition => ({
  code, name, category: code.slice(0, 4) as EventCategory, urgency,
  regulatory, classification, defaultChannels, maxLatency,
});

/** Taxonomy metadata, kept in step with docs/event-taxonomy.yaml. */
export const EVENT_DEFINITIONS: Readonly<Record<EventCode, EventDefinition>> = {
  'TXNX-001': def('TXNX-001', 'Buy Order Executed', 'HIGH', 'SEBI Mandatory', 'TRANSACTIONAL', ['sms', 'push', 'email'], '<30s'),
  'TXNX-002': def('TXNX-002', 'Sell Order Executed', 'HIGH', 'SEBI Mandatory', 'TRANSACTIONAL', ['sms', 'push', 'email'], '<30s'),
  'TXNX-003': def('TXNX-003', 'Order Rejected', 'HIGH', 'Required', 'TRANSACTIONAL', ['push', 'sms'], '<15s'),
  'TXNX-004': def('TXNX-004', 'Dividend Credited', 'MEDIUM', 'Informational', 'TRANSACTIONAL', ['email', 'push'], '<1h'),
  'TXNX-005': def('TXNX-005', 'Funds Deposited', 'HIGH', 'Banking Regulation', 'TRANSACTIONAL', ['sms', 'push'], '<60s'),
  'RISK-001': def('RISK-001', 'Margin Call Warning', 'CRITICAL', 'SEBI Mandatory', 'TRANSACTIONAL', ['sms', 'push', 'call'], '<10s'),
  'RISK-002': def('RISK-002', 'Margin Shortfall', 'CRITICAL', 'SEBI Mandatory', 'TRANSACTIONAL', ['sms', 'push', 'email', 'call'], '<5s'),
  'RISK-003': def('RISK-003', 'Position Squared Off', 'CRITICAL', 'SEBI Mandatory', 'TRANSACTIONAL', ['sms', 'push', 'email'], '<15s'),
  'RISK-004': def('RISK-004', 'Portfolio Risk Alert', 'HIGH', 'Advisory', 'PROMOTIONAL', ['push', 'email'], '<5min'),
  'RISK-005': def('RISK-005', 'Concentration Alert', 'MEDIUM', 'Advisory', 'PROMOTIONAL', ['email', 'in_app'], '<1h'),
  'SIPX-001': def('SIPX-001', 'SIP Due Reminder', 'MEDIUM', 'Best Practice', 'TRANSACTIONAL', ['push', 'whatsapp'], 'T-3 days'),
  'SIPX-002': def('SIPX-002', 'SIP Executed', 'HIGH', 'AMFI Required', 'TRANSACTIONAL', ['sms', 'email'], '<2h'),
  'SIPX-003': def('SIPX-003', 'SIP Failed', 'HIGH', 'Required', 'TRANSACTIONAL', ['sms', 'push', 'email'], '<30min'),
  'SIPX-004': def('SIPX-004', 'SIP Step-Up Reminder', 'LOW', 'Advisory', 'PROMOTIONAL', ['email', 'in_app'], 'annual'),
  'SIPX-005': def('SIPX-005', 'Goal Milestone Reached', 'LOW', 'Engagement', 'PROMOTIONAL', ['push', 'in_app'], '<4h'),
  'MKTX-001': def('MKTX-001', 'Price Alert Triggered', 'HIGH', 'User-Set', 'TRANSACTIONAL', ['push', 'sms'], '<15s'),
  'MKTX-002': def('MKTX-002', 'Circuit Breaker Hit', 'CRITICAL', 'Exchange Mandate', 'TRANSACTIONAL', ['push', 'sms'], '<10s'),
  'MKTX-003': def('MKTX-003', 'Market Open/Close', 'LOW', 'Engagement', 'PROMOTIONAL', ['push'], 'at event time'),
  'MKTX-004': def('MKTX-004', '52-Week High/Low', 'MEDIUM', 'Advisory', 'PROMOTIONAL', ['push', 'email'], '<30min'),
  'MKTX-005': def('MKTX-005', 'Earnings Announcement', 'MEDIUM', 'Advisory', 'PROMOTIONAL', ['email', 'in_app'], 'T-1 day'),
  'REGX-001': def('REGX-001', 'KYC Expiry Warning', 'HIGH', 'SEBI Mandatory', 'TRANSACTIONAL', ['sms', 'email', 'push'], 'T-30/T-15/T-7 days'),
  'REGX-002': def('REGX-002', 'Nominee Update Reminder', 'MEDIUM', 'SEBI Circular', 'TRANSACTIONAL', ['email', 'push'], 'quarterly'),
  'REGX-003': def('REGX-003', 'Contract Note Generated', 'HIGH', 'SEBI Mandatory', 'TRANSACTIONAL', ['email'], 'T+1 EOD'),
  'REGX-004': def('REGX-004', 'Tax Statement Available', 'MEDIUM', 'IT Act Required', 'TRANSACTIONAL', ['email', 'in_app'], 'quarterly'),
  'REGX-005': def('REGX-005', 'Regulatory Policy Change', 'LOW', 'Informational', 'TRANSACTIONAL', ['email'], '<24h'),
};

export const URGENCY_PRIORITY: Readonly<Record<Urgency, Priority>> = {
  CRITICAL: 1, HIGH: 2, MEDIUM: 3, LOW: 4,
};

export function isEventCode(value: unknown): value is EventCode {
  return typeof value === 'string' && (EVENT_CODES as readonly string[]).includes(value);
}

/* Payloads: one interface per event, fields from the taxonomy. */

export interface Txnx001Payload { stock_name: string; qty: number; price: number; total: number; portfolio_impact?: string | undefined }
export interface Txnx002Payload { stock_name: string; qty: number; price: number; pnl: number; tax_implication?: string | undefined }
export interface Txnx003Payload { reason_code: string; alternative_action?: string | undefined; support_link?: string | undefined }
export interface Txnx004Payload { company: string; amount: number; record_date: string; bank_account: string }
export interface Txnx005Payload { amount: number; source: string; available_balance: number }
export interface Risk001Payload { shortfall_amount: number; deadline: string; liquidation_risk: string }
export interface Risk002Payload { shortfall_amount: number; action_required: string; auto_square_off_time: string }
export interface Risk003Payload { positions_closed: string[]; pnl_impact: number; remaining_positions: number }
export interface Risk004Payload { risk_metric_breached: string; affected_holdings: string[]; suggestion?: string | undefined }
export interface Risk005Payload { over_concentrated_sector_or_stock: string; allocation_percent: number }
export interface Sipx001Payload { fund_name: string; amount: number; date: string; bank_balance_check?: string | undefined }
export interface Sipx002Payload { fund_name: string; units_allotted: number; nav: number; total_investment: number }
export interface Sipx003Payload { reason: string; retry_date?: string | undefined; action_required: string }
export interface Sipx004Payload { current_amount: number; suggested_increase: number; goal_impact?: string | undefined }
export interface Sipx005Payload { goal_name: string; percent_complete: number; projected_completion?: string | undefined }
export interface Mktx001Payload { stock: string; target_price: number; current_price: number; direction: 'above' | 'below' }
export interface Mktx002Payload { stock: string; circuit_level: string; trading_halt_duration?: string | undefined }
export interface Mktx003Payload { index_levels: Record<string, number>; portfolio_overnight_change?: number | undefined }
export interface Mktx004Payload { stock: string; new_milestone: '52_week_high' | '52_week_low'; holding_status?: string | undefined }
export interface Mktx005Payload { company: string; date: string; expected_eps?: number | undefined; historical_eps?: number | undefined }
export interface Regx001Payload { expiry_date: string; documents_needed: string[]; submission_link: string }
export interface Regx002Payload { current_nominee_status: string; deadline: string; link: string }
export interface Regx003Payload { trade_date: string; pdf_attachment: string; summary?: string | undefined }
export interface Regx004Payload { period: string; download_link: string; key_figures?: Record<string, number> | undefined }
export interface Regx005Payload { change_summary: string; impact_on_user?: string | undefined; effective_date: string }

export interface EventPayloadMap {
  'TXNX-001': Txnx001Payload; 'TXNX-002': Txnx002Payload; 'TXNX-003': Txnx003Payload;
  'TXNX-004': Txnx004Payload; 'TXNX-005': Txnx005Payload;
  'RISK-001': Risk001Payload; 'RISK-002': Risk002Payload; 'RISK-003': Risk003Payload;
  'RISK-004': Risk004Payload; 'RISK-005': Risk005Payload;
  'SIPX-001': Sipx001Payload; 'SIPX-002': Sipx002Payload; 'SIPX-003': Sipx003Payload;
  'SIPX-004': Sipx004Payload; 'SIPX-005': Sipx005Payload;
  'MKTX-001': Mktx001Payload; 'MKTX-002': Mktx002Payload; 'MKTX-003': Mktx003Payload;
  'MKTX-004': Mktx004Payload; 'MKTX-005': Mktx005Payload;
  'REGX-001': Regx001Payload; 'REGX-002': Regx002Payload; 'REGX-003': Regx003Payload;
  'REGX-004': Regx004Payload; 'REGX-005': Regx005Payload;
}

/** Ingestion envelope (Appendix A: POST /api/v1/events request shape). */
export interface BaseEvent<C extends EventCode = EventCode> {
  event_type: C;
  event_id: string;
  source_system: string;
  timestamp: string;
  priority: Priority;
  user_id: string;
  payload: EventPayloadMap[C];
  idempotency_key: string;
}

export type FinancialEvent = { [C in EventCode]: BaseEvent<C> }[EventCode];
