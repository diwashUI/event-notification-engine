/**
 * Template engine types (brief Day 4). Templates are config objects, not
 * hardcoded strings scattered through delivery code: one definition per
 * event, channel, locale and version, mirroring the `templates` table
 * created on Day 2 (template_key, channel, locale, version, ab_variant,
 * subject, body, variables).
 *
 * Template IDs follow the brief convention EVENTCODE-vN, e.g. TXNX-001-v2.
 * The ID identifies event + version; channel, locale and A/B variant are
 * separate dimensions of the same template, exactly as in the table's
 * UNIQUE (event_code, channel, locale, version, ab_variant) constraint.
 */
import type { Channel, EventCode } from '../events/models/event-types';
import type { Locale } from '../notifications/engine/enrichment';

export type { Locale };

export const SUPPORTED_LOCALES: readonly Locale[] = ['en', 'hi', 'mr', 'ta', 'te'];

/** A/B variant label. Undefined on a definition means the control (A). */
export type AbVariant = 'A' | 'B';

export interface TemplateDefinition {
  /** EVENTCODE-vN, e.g. RISK-001-v3. */
  id: string;
  eventCode: EventCode;
  channel: Channel;
  locale: Locale;
  version: number;
  /** Set only on the challenger definition of an A/B test. */
  variant?: AbVariant | undefined;
  /** Email only. Handlebars source. */
  subject?: string | undefined;
  /** Push / in-app only. Handlebars source. */
  title?: string | undefined;
  /** Handlebars source for the message body. */
  body: string;
  /** Payload fields that must be present and non-empty to render. */
  requiredFields: readonly string[];
  /** Payload fields used when present, omitted cleanly when absent. */
  optionalFields: readonly string[];
  active: boolean;
}

/** Copy for one event in one locale, before channel layouts are applied. */
export interface LocalisedCopy {
  title: string;
  /** Core message, required fields only, short enough for SMS/push. */
  message: string;
  /** Optional-field clause appended on email/WhatsApp/in-app. */
  detail?: string | undefined;
}

/** Authored copy for one event across all locales (definitions/). */
export interface EventTemplateCopy {
  code: EventCode;
  requiredFields: readonly string[];
  optionalFields: readonly string[];
  copy: Readonly<Record<Locale, LocalisedCopy>>;
}

export interface AbTestConfig {
  eventCode: EventCode;
  channel: Channel;
  locale: Locale;
  /** Percentage of users bucketed into variant B, 0..100. */
  allocationPercent: number;
}

export interface TemplateSelection {
  definition: TemplateDefinition;
  localeRequested: Locale;
  localeUsed: Locale;
  /** True when localeUsed fell back to English. */
  fallback: boolean;
  /** 'A'/'B' when an A/B test covers this selection, else undefined. */
  variant?: AbVariant | undefined;
}

export interface SmsMeta {
  encoding: 'GSM-7' | 'UCS-2';
  /** Single-segment limit for the encoding (160 GSM-7, 70 UCS-2). */
  limit: number;
  originalLength: number;
  truncated: boolean;
  segments: number;
}

export interface RenderedTemplate {
  templateId: string;
  eventCode: EventCode;
  channel: Channel;
  version: number;
  variant?: AbVariant | undefined;
  localeRequested: Locale;
  localeUsed: Locale;
  fallback: boolean;
  subject?: string | undefined;
  title?: string | undefined;
  body: string;
  /** Present on the SMS channel only. */
  sms?: SmsMeta | undefined;
}

export class TemplateNotFoundError extends Error {
  constructor(eventCode: string, channel: string, locale: string) {
    super(`No active template for ${eventCode} on ${channel} (locale ${locale}, English fallback included)`);
    this.name = 'TemplateNotFoundError';
  }
}

export class TemplateValidationError extends Error {
  readonly templateId: string;
  readonly missingFields: readonly string[];
  constructor(templateId: string, missingFields: readonly string[]) {
    super(`Template ${templateId} cannot render, missing required field(s): ${missingFields.join(', ')}`);
    this.name = 'TemplateValidationError';
    this.templateId = templateId;
    this.missingFields = missingFields;
  }
}

const TEMPLATE_ID_PATTERN = /^(TXNX|RISK|SIPX|MKTX|REGX)-\d{3}-v\d+$/;

export function isValidTemplateId(id: string): boolean {
  return TEMPLATE_ID_PATTERN.test(id);
}

export function templateId(eventCode: EventCode, version: number): string {
  return `${eventCode}-v${version}`;
}
