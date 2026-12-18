/**
 * Template definitions for all 25 events (brief Day 4): authored copy per
 * category is expanded into one config object per event, channel (the
 * taxonomy channels for that event) and locale, applying the channel
 * layout. This mirrors the Day 2 `templates` table; in production these
 * rows are seeded into PostgreSQL and edited there, the registry API is
 * the same either way.
 *
 * Channel layouts:
 *   sms      core message only, single-segment truncation at render
 *   push     title + core message
 *   email    subject = title, greeting + message + detail + sign-off
 *   whatsapp greeting + message + detail
 *   in_app   title + message + detail
 *   call     spoken intro + core message (script for the voice provider)
 *
 * Versioning/A/B examples shipped with the catalogue: TXNX-001-v2 and
 * RISK-001-v2 (English copy refresh, selected automatically), plus A/B
 * challengers for SIPX-001 push/WhatsApp and MKTX-001 push at 50%.
 */
import {
  EVENT_DEFINITIONS,
  type Channel,
  type EventCode,
} from '../../events/models/event-types';
import { TemplateRegistry } from '../engine/registry';
import {
  SUPPORTED_LOCALES,
  templateId,
  type AbTestConfig,
  type AbVariant,
  type EventTemplateCopy,
  type Locale,
  type LocalisedCopy,
  type TemplateDefinition,
} from '../types';
import { MKTX_TEMPLATES } from './mktx';
import { REGX_TEMPLATES } from './regx';
import { RISK_TEMPLATES } from './risk';
import { SIPX_TEMPLATES } from './sipx';
import { TXNX_TEMPLATES } from './txnx';

export const EVENT_TEMPLATE_COPY: readonly EventTemplateCopy[] = [
  ...TXNX_TEMPLATES,
  ...RISK_TEMPLATES,
  ...SIPX_TEMPLATES,
  ...MKTX_TEMPLATES,
  ...REGX_TEMPLATES,
];

function detailBlock(copy: LocalisedCopy, optionalFields: readonly string[]): string {
  // The separating space goes inside the {{#if}} so an absent optional
  // field leaves no trailing space behind.
  if (copy.detail !== undefined) {
    return copy.detail.replace(/\{\{#if ([^}]+)\}\}(?! )/g, '{{#if $1}} ');
  }
  // Locales without an authored detail clause still surface optional
  // facts (links, dates, reasons) as plain appended values.
  return optionalFields
    .map((field) => {
      const rendered = /date|completion/.test(field) ? `{{date ${field}}}` : `{{${field}}}`;
      return `{{#if ${field}}} ${rendered}{{/if}}`;
    })
    .join('');
}

function applyLayout(
  channel: Channel,
  copy: LocalisedCopy,
  optionalFields: readonly string[],
): Pick<TemplateDefinition, 'subject' | 'title' | 'body'> {
  const detail = detailBlock(copy, optionalFields);
  switch (channel) {
    case 'sms':
      return { body: copy.message };
    case 'push':
      return { title: copy.title, body: copy.message };
    case 'email':
      return {
        subject: copy.title,
        body: `{{greeting}} {{first_name}},\n\n${copy.message}${detail}\n\n{{signoff}}`,
      };
    case 'whatsapp':
      return { body: `{{greeting}} {{first_name}}, ${copy.message}${detail}` };
    case 'in_app':
      return { title: copy.title, body: `${copy.message}${detail}` };
    case 'call':
      return { body: `{{call_intro}} ${copy.message}` };
  }
}

export interface BuildOptions {
  version?: number | undefined;
  variant?: AbVariant | undefined;
  locales?: readonly Locale[] | undefined;
  channels?: readonly Channel[] | undefined;
  /** Replacement copy for specific events/locales (v2, A/B challengers). */
  overrides?: Partial<Record<EventCode, Partial<Record<Locale, LocalisedCopy>>>> | undefined;
}

export function buildDefinitions(
  copies: readonly EventTemplateCopy[],
  options: BuildOptions = {},
): TemplateDefinition[] {
  const version = options.version ?? 1;
  const locales = options.locales ?? SUPPORTED_LOCALES;
  const definitions: TemplateDefinition[] = [];
  for (const eventCopy of copies) {
    const taxonomyChannels = EVENT_DEFINITIONS[eventCopy.code].defaultChannels;
    const channels = options.channels ?? taxonomyChannels;
    for (const locale of locales) {
      const copy = options.overrides?.[eventCopy.code]?.[locale] ?? eventCopy.copy[locale];
      for (const channel of channels) {
        if (!taxonomyChannels.includes(channel)) continue;
        definitions.push({
          id: templateId(eventCopy.code, version),
          eventCode: eventCopy.code,
          channel,
          locale,
          version,
          variant: options.variant,
          ...applyLayout(channel, copy, eventCopy.optionalFields),
          requiredFields: eventCopy.requiredFields,
          optionalFields: eventCopy.optionalFields,
          active: true,
        });
      }
    }
  }
  return definitions;
}

const copyFor = (code: EventCode): EventTemplateCopy[] =>
  EVENT_TEMPLATE_COPY.filter((copy) => copy.code === code);

/** English v2 copy refreshes; other locales stay on v1 until translated. */
const V2_DEFINITIONS: TemplateDefinition[] = [
  ...buildDefinitions(copyFor('TXNX-001'), {
    version: 2,
    locales: ['en'],
    overrides: {
      'TXNX-001': {
        en: {
          title: 'Buy executed',
          message:
            'Buy executed: {{qty}} {{stock_name}} at {{currency price}}, total {{currency total}}.',
          detail: '{{#if portfolio_impact}}Portfolio impact: {{portfolio_impact}}.{{/if}}',
        },
      },
    },
  }),
  ...buildDefinitions(copyFor('RISK-001'), {
    version: 2,
    locales: ['en'],
    overrides: {
      'RISK-001': {
        en: {
          title: 'Margin call: funds needed',
          message:
            'Action needed: margin shortfall {{currency shortfall_amount}} by {{datetime deadline}}. Liquidation risk: {{liquidation_risk}}.',
        },
      },
    },
  }),
];

/** A/B challengers (variant B) at the current version. */
const AB_DEFINITIONS: TemplateDefinition[] = [
  ...buildDefinitions(copyFor('SIPX-001'), {
    variant: 'B',
    locales: ['en'],
    channels: ['push', 'whatsapp'],
    overrides: {
      'SIPX-001': {
        en: {
          title: 'Your SIP is coming up',
          message:
            'Reminder: {{fund_name}} SIP {{currency amount}} due {{date date}}. A quick balance check today saves a failed SIP tomorrow.',
          detail: '{{#if bank_balance_check}}Balance check: {{bank_balance_check}}.{{/if}}',
        },
      },
    },
  }),
  ...buildDefinitions(copyFor('MKTX-001'), {
    variant: 'B',
    locales: ['en'],
    channels: ['push'],
    overrides: {
      'MKTX-001': {
        en: {
          title: 'Your price alert hit',
          message:
            '{{stock}} crossed {{direction_label}} {{currency target_price}} and is at {{currency current_price}} now.',
        },
      },
    },
  }),
];

export const AB_TESTS: readonly AbTestConfig[] = [
  { eventCode: 'SIPX-001', channel: 'push', locale: 'en', allocationPercent: 50 },
  { eventCode: 'SIPX-001', channel: 'whatsapp', locale: 'en', allocationPercent: 50 },
  { eventCode: 'MKTX-001', channel: 'push', locale: 'en', allocationPercent: 50 },
];

export const ALL_TEMPLATE_DEFINITIONS: readonly TemplateDefinition[] = [
  ...buildDefinitions(EVENT_TEMPLATE_COPY),
  ...V2_DEFINITIONS,
  ...AB_DEFINITIONS,
];

/** Registry preloaded with the full Day 4 catalogue and A/B tests. */
export function createDefaultRegistry(): TemplateRegistry {
  const registry = new TemplateRegistry();
  registry.registerAll(ALL_TEMPLATE_DEFINITIONS);
  for (const test of AB_TESTS) registry.registerAbTest(test);
  return registry;
}
