/**
 * Day 4 unit tests: Handlebars helpers, SMS encoding/truncation and
 * locale fallback chains.
 */
import { createHandlebars, truncateText } from '../../src/templates/engine/helpers';
import {
  smsEncoding,
  smsLength,
  smsSegments,
  truncateSms,
} from '../../src/templates/engine/sms';
import { localeChain } from '../../src/templates/locales';
import type { Channel } from '../../src/events/models/event-types';
import type { Locale } from '../../src/templates/types';

const hb = createHandlebars();

function render(
  source: string,
  context: Record<string, unknown>,
  locale: Locale = 'en',
  channel: Channel = 'email',
): string {
  return hb.compile(source, { noEscape: true })(context, { data: { locale, channel } });
}

describe('currency helper', () => {
  it('formats with Indian digit grouping', () => {
    expect(render('{{currency amount}}', { amount: 150000 })).toBe('₹1,50,000');
  });

  it('keeps paise when the amount is not whole', () => {
    expect(render('{{currency amount}}', { amount: 2500.5 })).toBe('₹2,500.50');
  });

  it('uses Rs. on English SMS to stay in GSM-7 encoding', () => {
    expect(render('{{currency amount}}', { amount: 150000 }, 'en', 'sms')).toBe('Rs.1,50,000');
  });

  it('keeps the rupee sign on non-English SMS (already UCS-2)', () => {
    expect(render('{{currency amount}}', { amount: 1500 }, 'hi', 'sms')).toBe('₹1,500');
  });

  it('formats negative amounts with a leading minus', () => {
    expect(render('{{currency amount}}', { amount: -500 })).toBe('-₹500');
    expect(render('{{currency amount}}', { amount: -500 }, 'en', 'sms')).toBe('-Rs.500');
  });

  it('renders empty for a missing amount instead of NaN', () => {
    expect(render('[{{currency amount}}]', {})).toBe('[]');
  });
});

describe('number, percent, join, case helpers', () => {
  it('groups numbers the Indian way', () => {
    expect(render('{{number value}}', { value: 1234567 })).toBe('12,34,567');
  });

  it('formats percents, rounding to two decimals', () => {
    expect(render('{{percent value}}', { value: 42.5 })).toBe('42.5%');
    expect(render('{{percent value}}', { value: 33.333 })).toBe('33.33%');
  });

  it('joins arrays with the given separator', () => {
    expect(render('{{join items ", "}}', { items: ['RELIANCE', 'TCS'] })).toBe('RELIANCE, TCS');
    expect(render('[{{join items ", "}}]', { items: 'not-an-array' })).toBe('[]');
  });

  it('upper and lower case strings', () => {
    expect(render('{{upper value}}', { value: 'nifty' })).toBe('NIFTY');
    expect(render('{{lower value}}', { value: 'NIFTY' })).toBe('nifty');
  });
});

describe('date and datetime helpers', () => {
  it('formats an ISO date for en-IN', () => {
    expect(render('{{date value}}', { value: '2026-12-18' })).toBe('18 Dec 2026');
  });

  it('formats the same date in Hindi', () => {
    const hindi = render('{{date value}}', { value: '2026-12-18' }, 'hi');
    expect(hindi).toContain('2026');
    expect(hindi).not.toContain('Dec');
  });

  it('formats datetimes in Asia/Kolkata by default', () => {
    const out = render('{{datetime value}}', { value: '2026-12-18T15:30:00+05:30' });
    expect(out).toContain('18 Dec 2026');
    expect(out).toContain('3:30');
  });

  it('honours an explicit timezone hash', () => {
    const out = render('{{datetime value tz="UTC"}}', { value: '2026-12-18T15:30:00+05:30' });
    expect(out).toContain('10:00');
  });

  it('passes through an unparseable date unchanged', () => {
    expect(render('{{date value}}', { value: 'next week' })).toBe('next week');
  });
});

describe('truncate helper', () => {
  it('truncates at a word boundary with an ellipsis', () => {
    expect(truncateText('the quick brown fox jumps', 12)).toBe('the quick…');
  });

  it('leaves short text untouched', () => {
    expect(truncateText('short', 12)).toBe('short');
    expect(render('{{truncate value 5}}', { value: 'abcdefghij' })).toBe('abcd…');
  });
});

describe('SMS encoding and length', () => {
  it('detects GSM-7 for plain English and UCS-2 for the rupee sign', () => {
    expect(smsEncoding('Bought 10 RELIANCE at Rs.2,500.')).toBe('GSM-7');
    expect(smsEncoding('कुल ₹25,005।')).toBe('UCS-2');
    expect(smsEncoding('Total ₹25,005')).toBe('UCS-2');
  });

  it('counts GSM-7 extension characters as two septets', () => {
    expect(smsLength('a{b}')).toBe(6);
    expect(smsLength('plain')).toBe(5);
  });

  it('counts concatenated segments past the single-segment limit', () => {
    expect(smsSegments('a'.repeat(160))).toBe(1);
    expect(smsSegments('a'.repeat(161))).toBe(2);
    expect(smsSegments('अ'.repeat(70))).toBe(1);
    expect(smsSegments('अ'.repeat(71))).toBe(2);
  });
});

describe('intelligent SMS truncation', () => {
  it('leaves a fitting message untouched', () => {
    const result = truncateSms('Bought 10 RELIANCE at Rs.2,500. Total Rs.25,000.');
    expect(result.meta).toMatchObject({ encoding: 'GSM-7', limit: 160, truncated: false, segments: 1 });
    expect(result.text).toContain('RELIANCE');
  });

  it('drops trailing sentences before cutting words', () => {
    const head = 'Margin shortfall Rs.1,50,000. Add funds before the deadline today to avoid liquidation of your positions.';
    const tail = ' This is a long explanatory sentence that pushes the message well past one SMS segment for sure.';
    const result = truncateSms(head + tail);
    expect(result.meta.truncated).toBe(true);
    expect(result.text).toBe(head);
    expect(smsLength(result.text)).toBeLessThanOrEqual(160);
  });

  it('word-truncates one long sentence with an ellipsis, never mid-word', () => {
    const long = Array.from({ length: 40 }, () => 'positions').join(' ');
    const result = truncateSms(long);
    expect(result.text.endsWith('...')).toBe(true);
    expect(smsLength(result.text)).toBeLessThanOrEqual(160);
    expect(result.text.replace('...', '').trimEnd().endsWith('positions')).toBe(true);
  });

  it('truncates UCS-2 text to the 70-char single segment', () => {
    const long = Array.from({ length: 30 }, () => 'कृपया').join(' ');
    const result = truncateSms(long);
    expect(result.meta.encoding).toBe('UCS-2');
    expect(result.meta.limit).toBe(70);
    expect(result.text.length).toBeLessThanOrEqual(70);
    expect(result.text.endsWith('…')).toBe(true);
  });

  it('collapses whitespace before measuring', () => {
    const result = truncateSms('  Bought   10\nRELIANCE  ');
    expect(result.text).toBe('Bought 10 RELIANCE');
  });
});

describe('locale fallback chain', () => {
  it('requested locale first, then English', () => {
    expect(localeChain('hi')).toEqual(['hi', 'en']);
    expect(localeChain('te')).toEqual(['te', 'en']);
  });

  it('English and unsupported locales resolve to English only', () => {
    expect(localeChain('en')).toEqual(['en']);
    expect(localeChain('fr')).toEqual(['en']);
  });
});
