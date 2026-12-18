/**
 * Localisation strings and fallback rules (brief Day 4): en, hi, mr, ta,
 * te, with English fallback whenever a locale has no template or string.
 * The example platform name is WealthBridge, per the brief examples.
 */
import type { Locale } from '../types';
import { en } from './en';
import { hi } from './hi';
import { mr } from './mr';
import { ta } from './ta';
import { te } from './te';

export interface LocaleStrings {
  greetingMorning: string;
  greetingAfternoon: string;
  greetingEvening: string;
  signoff: string;
  /** Fallback display name when the user record has none. */
  investor: string;
  callIntro: string;
  directionAbove: string;
  directionBelow: string;
  milestoneHigh: string;
  milestoneLow: string;
  profit: string;
  loss: string;
}

export const LOCALE_STRINGS: Readonly<Record<Locale, LocaleStrings>> = {
  en, hi, mr, ta, te,
};

/** BCP-47 tags for Intl number/date formatting. */
export const LOCALE_TAGS: Readonly<Record<Locale, string>> = {
  en: 'en-IN',
  hi: 'hi-IN',
  mr: 'mr-IN',
  ta: 'ta-IN',
  te: 'te-IN',
};

export const FALLBACK_LOCALE: Locale = 'en';

/**
 * Locale resolution chain for a request: the requested locale first, then
 * English. An unsupported value (bad user record) resolves to English
 * only, never to a crash.
 */
export function localeChain(requested: string): Locale[] {
  if (requested === FALLBACK_LOCALE) return [FALLBACK_LOCALE];
  if (requested in LOCALE_STRINGS) return [requested as Locale, FALLBACK_LOCALE];
  return [FALLBACK_LOCALE];
}

export function stringsFor(locale: Locale): LocaleStrings {
  return LOCALE_STRINGS[locale] ?? LOCALE_STRINGS[FALLBACK_LOCALE];
}
