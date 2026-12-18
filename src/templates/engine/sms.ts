/**
 * SMS length handling (brief Day 4: 160-char intelligent truncation).
 *
 * A single SMS segment holds 160 GSM-7 characters or 70 UCS-2 characters.
 * English copy is written to stay GSM-7 (see the currency helper's "Rs."
 * form); Hindi/Marathi/Tamil/Telugu copy is UCS-2 by nature, so its
 * single-segment budget is 70. Truncation is intelligent, in order:
 *   1. collapse whitespace,
 *   2. drop trailing sentences/clauses while over budget, keeping at
 *      least the first part of the message,
 *   3. truncate at a word boundary with an ellipsis, never mid-word or
 *      mid-number.
 * The result always fits one segment. Critical detail lost to truncation
 * still reaches the user on the parallel push/email/call channels the
 * taxonomy mandates for those events.
 */
import type { SmsMeta } from '../types';

/** GSM 03.38 basic alphabet (each char costs one septet). */
const GSM7_BASIC = new Set(
  '@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?¡' +
    'ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà',
);
/** GSM 03.38 extension alphabet (escape + char, costs two septets). */
const GSM7_EXTENSION = new Set('^{}\\[~]|€\f');

export type SmsEncoding = SmsMeta['encoding'];

export function smsEncoding(text: string): SmsEncoding {
  for (const char of text) {
    if (!GSM7_BASIC.has(char) && !GSM7_EXTENSION.has(char)) return 'UCS-2';
  }
  return 'GSM-7';
}

/** Length in the units the carrier counts: septets for GSM-7, UTF-16 code units for UCS-2. */
export function smsLength(text: string): number {
  if (smsEncoding(text) === 'UCS-2') return text.length;
  let length = 0;
  for (const char of text) length += GSM7_EXTENSION.has(char) ? 2 : 1;
  return length;
}

export function smsLimit(text: string): number {
  return smsEncoding(text) === 'GSM-7' ? 160 : 70;
}

/** Segments the untruncated text would need (153/67 per concatenated segment). */
export function smsSegments(text: string): number {
  const length = smsLength(text);
  const single = smsLimit(text);
  if (length <= single) return 1;
  return Math.ceil(length / (single === 160 ? 153 : 67));
}

export interface TruncatedSms {
  text: string;
  meta: SmsMeta;
}

export function truncateSms(rawText: string): TruncatedSms {
  const text = rawText.replace(/\s+/g, ' ').trim();
  const encoding = smsEncoding(text);
  const limit = encoding === 'GSM-7' ? 160 : 70;
  const originalLength = smsLength(text);
  if (originalLength <= limit) {
    return {
      text,
      meta: { encoding, limit, originalLength, truncated: false, segments: 1 },
    };
  }

  // Step 2: drop trailing sentences/clauses, keeping a meaningful head.
  let candidate = text;
  while (smsLength(candidate) > limit) {
    const cut = Math.max(
      candidate.lastIndexOf('. '),
      candidate.lastIndexOf('; '),
      candidate.lastIndexOf('। '),
    );
    if (cut < limit * 0.4) break;
    candidate = candidate.slice(0, cut + 1).trimEnd();
  }

  // Step 3: word-boundary truncation with an ellipsis that fits the encoding.
  if (smsLength(candidate) > limit) {
    const ellipsis = encoding === 'GSM-7' ? '...' : '…';
    let kept = candidate;
    while (smsLength(kept + ellipsis) > limit && kept.length > 0) {
      const lastSpace = kept.lastIndexOf(' ');
      kept = lastSpace > 0 ? kept.slice(0, lastSpace) : kept.slice(0, -1);
    }
    candidate = kept.replace(/[\s.,;:]+$/, '') + ellipsis;
  }

  return {
    text: candidate,
    meta: { encoding, limit, originalLength, truncated: true, segments: 1 },
  };
}
