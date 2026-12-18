/**
 * Handlebars helpers for financial templates (brief Day 4: currency,
 * date, truncation). Helpers are registered on an isolated Handlebars
 * instance so nothing leaks into global state, and they read the render
 * locale/channel from Handlebars data (`data: { locale, channel }`),
 * which the engine passes on every render.
 *
 * Currency uses Indian digit grouping (lakh/crore) via Intl. On the SMS
 * channel in English it renders "Rs.1,500" instead of "₹1,500": the rupee
 * sign is not in the GSM-7 alphabet and would force the whole SMS into
 * UCS-2 encoding, cutting the single-segment limit from 160 to 70 chars.
 * Non-English SMS is already UCS-2, so it keeps the ₹ sign.
 */
import Handlebars from 'handlebars';
import type { Channel } from '../../events/models/event-types';
import { LOCALE_TAGS } from '../locales';
import type { Locale } from '../types';

interface RenderData {
  locale?: Locale | undefined;
  channel?: Channel | undefined;
}

function renderData(options: Handlebars.HelperOptions): RenderData {
  return (options.data ?? {}) as RenderData;
}

function localeTag(options: Handlebars.HelperOptions): string {
  const locale = renderData(options).locale ?? 'en';
  return LOCALE_TAGS[locale] ?? LOCALE_TAGS.en;
}

function asFiniteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function groupIndian(value: number, tag: string): string {
  return new Intl.NumberFormat(tag, {
    minimumFractionDigits: Number.isInteger(value) ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(value);
}

export function formatCurrency(
  value: number,
  locale: Locale = 'en',
  channel?: Channel,
): string {
  if (channel === 'sms' && locale === 'en') {
    const sign = value < 0 ? '-' : '';
    return `${sign}Rs.${groupIndian(Math.abs(value), LOCALE_TAGS.en)}`;
  }
  return new Intl.NumberFormat(LOCALE_TAGS[locale] ?? LOCALE_TAGS.en, {
    style: 'currency',
    currency: 'INR',
    minimumFractionDigits: Number.isInteger(value) ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(value);
}

/** Word-boundary truncation with an ellipsis; never cuts a word in half. */
export function truncateText(text: string, maxLength: number): string {
  if (maxLength <= 0) return '';
  if (text.length <= maxLength) return text;
  if (maxLength <= 1) return '…';
  const budget = maxLength - 1; // room for the ellipsis
  const cut = text.slice(0, budget);
  const lastSpace = cut.lastIndexOf(' ');
  const kept = (lastSpace > budget * 0.5 ? cut.slice(0, lastSpace) : cut).trimEnd();
  return `${kept}…`;
}

function formatDateValue(
  value: unknown,
  options: Handlebars.HelperOptions,
  withTime: boolean,
): string {
  if (typeof value !== 'string' || value.length === 0) return '';
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return value;
  const timeZone =
    typeof options.hash?.['tz'] === 'string' ? options.hash['tz'] : 'Asia/Kolkata';
  const format: Intl.DateTimeFormatOptions = {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone,
    ...(withTime ? { hour: 'numeric', minute: '2-digit', hour12: true } : {}),
  };
  return new Intl.DateTimeFormat(localeTag(options), format).format(parsed);
}

export function createHandlebars(): typeof Handlebars {
  const hb = Handlebars.create();

  hb.registerHelper('currency', (value: unknown, options: Handlebars.HelperOptions): string => {
    const amount = asFiniteNumber(value);
    if (amount === undefined) return '';
    const data = renderData(options);
    return formatCurrency(amount, data.locale ?? 'en', data.channel);
  });

  hb.registerHelper('number', (value: unknown, options: Handlebars.HelperOptions): string => {
    const amount = asFiniteNumber(value);
    return amount === undefined ? '' : groupIndian(amount, localeTag(options));
  });

  hb.registerHelper('percent', (value: unknown): string => {
    const amount = asFiniteNumber(value);
    if (amount === undefined) return '';
    const rounded = Math.round(amount * 100) / 100;
    return `${rounded}%`;
  });

  hb.registerHelper('date', (value: unknown, options: Handlebars.HelperOptions): string =>
    formatDateValue(value, options, false),
  );

  hb.registerHelper('datetime', (value: unknown, options: Handlebars.HelperOptions): string =>
    formatDateValue(value, options, true),
  );

  hb.registerHelper('truncate', (value: unknown, length: unknown): string => {
    if (typeof value !== 'string') return '';
    const max = asFiniteNumber(length);
    return max === undefined ? value : truncateText(value, Math.floor(max));
  });

  hb.registerHelper('join', (value: unknown, separator: unknown): string => {
    if (!Array.isArray(value)) return '';
    return value.map((item) => String(item)).join(typeof separator === 'string' ? separator : ', ');
  });

  hb.registerHelper('upper', (value: unknown): string =>
    typeof value === 'string' ? value.toUpperCase() : '',
  );

  hb.registerHelper('lower', (value: unknown): string =>
    typeof value === 'string' ? value.toLowerCase() : '',
  );

  return hb;
}
