/**
 * Personalisation pipeline (brief Day 4): resolve context, derive fields,
 * prepare locale formatting, apply missing-data defaults.
 *
 * Input is the validated event plus the enriched user context from Day 3.
 * Output is the flat Handlebars context: payload fields untouched (the
 * helpers format money/dates for the locale at render time), plus
 * derived fields templates may reference. Derived fields are listed in
 * DERIVED_FIELDS so the placeholder audit test can prove every template
 * placeholder is a required field, an optional field, or derived here.
 *
 * Missing-data defaults: a user with no display name is greeted as
 * "Investor" (localised); absent optional payload fields stay absent so
 * {{#if}} sections omit cleanly instead of printing placeholder text.
 */
import type { FinancialEvent } from '../../events/models/event-types';
import type { UserContext } from '../../notifications/engine/enrichment';
import { stringsFor } from '../locales';
import type { Locale } from '../types';

export const BRAND = 'WealthBridge';

export const DERIVED_FIELDS: readonly string[] = [
  'user_name',
  'first_name',
  'brand',
  'greeting',
  'signoff',
  'call_intro',
  'locale',
  'timezone',
  'event_code',
  'pnl_direction',
  'remaining_percent',
  'direction_label',
  'distance_percent',
  'index_summary',
  'milestone_label',
  'hours_remaining',
];

export interface PersonalisationResult {
  context: Record<string, unknown>;
  locale: Locale;
  derivedFields: readonly string[];
}

function greetingFor(locale: Locale, timezone: string, now: Date): string {
  const strings = stringsFor(locale);
  let hour: number;
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      hour: 'numeric',
      hourCycle: 'h23',
      timeZone: timezone,
    }).formatToParts(now);
    hour = Number(parts.find((part) => part.type === 'hour')?.value ?? '12');
  } catch {
    hour = 12; // unknown timezone on the user record: midday greeting
  }
  if (hour < 12) return strings.greetingMorning;
  if (hour < 17) return strings.greetingAfternoon;
  return strings.greetingEvening;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

export function buildPersonalisationContext(
  event: FinancialEvent,
  user: Pick<UserContext, 'userId' | 'displayName' | 'locale' | 'timezone'>,
  now: Date = new Date(),
): PersonalisationResult {
  const locale = user.locale;
  const strings = stringsFor(locale);
  const displayName = user.displayName.trim();
  const userName = displayName.length > 0 ? displayName : strings.investor;
  const firstName = userName.split(/\s+/)[0] ?? strings.investor;

  const context: Record<string, unknown> = {
    ...(event.payload as unknown as Record<string, unknown>),
    user_name: userName,
    first_name: firstName,
    brand: BRAND,
    greeting: greetingFor(locale, user.timezone, now),
    signoff: strings.signoff,
    call_intro: strings.callIntro,
    locale,
    timezone: user.timezone,
    event_code: event.event_type,
  };

  // Event-specific derived fields: computed from payload facts only,
  // never invented numbers.
  switch (event.event_type) {
    case 'TXNX-002':
      context['pnl_direction'] = event.payload.pnl >= 0 ? strings.profit : strings.loss;
      break;
    case 'RISK-003':
      context['pnl_direction'] = event.payload.pnl_impact >= 0 ? strings.profit : strings.loss;
      break;
    case 'SIPX-005':
      context['remaining_percent'] = round2(100 - event.payload.percent_complete);
      break;
    case 'MKTX-001': {
      const { target_price: target, current_price: current, direction } = event.payload;
      context['direction_label'] =
        direction === 'above' ? strings.directionAbove : strings.directionBelow;
      context['distance_percent'] =
        target > 0 ? round2((Math.abs(current - target) / target) * 100) : 0;
      break;
    }
    case 'MKTX-003':
      context['index_summary'] = Object.entries(event.payload.index_levels)
        .map(([name, level]) => `${name} ${level.toLocaleString('en-IN')}`)
        .join(', ');
      break;
    case 'MKTX-004':
      context['milestone_label'] =
        event.payload.new_milestone === '52_week_high'
          ? strings.milestoneHigh
          : strings.milestoneLow;
      break;
    case 'RISK-001': {
      const deadline = new Date(event.payload.deadline).getTime();
      context['hours_remaining'] = Number.isNaN(deadline)
        ? 0
        : Math.max(0, Math.round(((deadline - now.getTime()) / 3_600_000) * 10) / 10);
      break;
    }
    default:
      break;
  }

  return { context, locale, derivedFields: DERIVED_FIELDS };
}
