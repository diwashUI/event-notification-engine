/**
 * Quiet hours (brief Day 6, Part A):
 *  - Default 21:00-08:00 in the user's IANA timezone, customisable,
 *    with a minimum enforced window of 6 hours.
 *  - Notifications raised inside the window queue and deliver at the
 *    start of the active window.
 *  - CRITICAL bypasses quiet hours, with an audit record.
 *  - More than 5 queued notifications aggregate into one morning
 *    digest instead of a burst of individual sends.
 *
 * Timezone handling uses Intl (full-icu in Node 20+) so the user's
 * IANA zone, including DST where it applies, is honoured without a
 * date library. The queue is in-memory behind the same shape a
 * Redis sorted set / DB table would expose; nothing is persisted.
 */
import type { Urgency } from '../../events/models/event-types';
import type { QuietHours } from '../../preferences/preference-service';

export const DEFAULT_QUIET_HOURS: QuietHours = {
  start: '21:00',
  end: '08:00',
  timezone: 'Asia/Kolkata',
};
export const MIN_QUIET_WINDOW_MINUTES = 6 * 60;
export const MORNING_DIGEST_THRESHOLD = 5;

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

export function parseTimeToMinutes(value: string): number {
  if (!TIME_RE.test(value)) {
    throw new Error(`quiet hours time must be HH:MM, got "${value}"`);
  }
  const [h, m] = value.split(':').map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
}

/** Window length in minutes; a wrapping window (21:00-08:00) is 660. */
export function quietWindowMinutes(qh: QuietHours): number {
  const start = parseTimeToMinutes(qh.start);
  const end = parseTimeToMinutes(qh.end);
  return (end - start + 24 * 60) % (24 * 60);
}

export interface QuietHoursValidation {
  valid: boolean;
  errors: readonly string[];
}

export function validateQuietHours(qh: QuietHours): QuietHoursValidation {
  const errors: string[] = [];
  if (!TIME_RE.test(qh.start)) errors.push(`start must be HH:MM, got "${qh.start}"`);
  if (!TIME_RE.test(qh.end)) errors.push(`end must be HH:MM, got "${qh.end}"`);
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: qh.timezone });
  } catch {
    errors.push(`unknown IANA timezone "${qh.timezone}"`);
  }
  if (errors.length === 0) {
    const minutes = quietWindowMinutes(qh);
    if (minutes === 0) {
      errors.push('quiet window cannot be empty or a full 24 hours');
    } else if (minutes < MIN_QUIET_WINDOW_MINUTES) {
      errors.push(
        `quiet window ${minutes}min is below the enforced minimum ${MIN_QUIET_WINDOW_MINUTES}min`,
      );
    }
  }
  return { valid: errors.length === 0, errors };
}

interface LocalParts {
  year: number;
  month: number;
  day: number;
  minutes: number;
}

function localParts(at: Date, timezone: string): LocalParts {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(at);
  const get = (type: string): number =>
    Number(parts.find((p) => p.type === type)?.value ?? '0');
  return {
    year: get('year'),
    month: get('month'),
    day: get('day'),
    minutes: (get('hour') % 24) * 60 + get('minute'),
  };
}

/** UTC instant for a wall-clock time in an IANA zone (offset iteration). */
function zonedTimeToUtc(
  year: number,
  month: number,
  day: number,
  minutes: number,
  timezone: string,
): Date {
  const guess = Date.UTC(year, month - 1, day, Math.floor(minutes / 60), minutes % 60);
  let utc = guess;
  for (let i = 0; i < 2; i += 1) {
    const local = localParts(new Date(utc), timezone);
    const localAsUtc = Date.UTC(
      local.year,
      local.month - 1,
      local.day,
      Math.floor(local.minutes / 60),
      local.minutes % 60,
    );
    utc += guess - localAsUtc;
  }
  return new Date(utc);
}

export function isQuietAt(qh: QuietHours, at: Date): boolean {
  const start = parseTimeToMinutes(qh.start);
  const end = parseTimeToMinutes(qh.end);
  const { minutes } = localParts(at, qh.timezone);
  if (start < end) return minutes >= start && minutes < end;
  return minutes >= start || minutes < end;
}

/** Start of the next active window: the quiet end, today or tomorrow local. */
export function nextActiveStart(qh: QuietHours, at: Date): Date {
  const start = parseTimeToMinutes(qh.start);
  const end = parseTimeToMinutes(qh.end);
  const local = localParts(at, qh.timezone);
  const wraps = start > end;
  // Evening side of a wrapping window ends tomorrow; morning side and
  // same-day windows end today.
  const addDay = wraps && local.minutes >= start ? 1 : 0;
  const base = new Date(Date.UTC(local.year, local.month - 1, local.day + addDay));
  return zonedTimeToUtc(
    base.getUTCFullYear(),
    base.getUTCMonth() + 1,
    base.getUTCDate(),
    end,
    qh.timezone,
  );
}

export interface QuietHoursDecision {
  action: 'send' | 'queue' | 'send_critical_bypass';
  quiet: boolean;
  /** When a queued notification should deliver (active window start). */
  deliverAt?: string;
  audit?: string;
}

export function evaluateQuietHours(
  qh: QuietHours,
  urgency: Urgency,
  at: Date,
): QuietHoursDecision {
  const validation = validateQuietHours(qh);
  if (!validation.valid) {
    throw new Error(`invalid quiet hours: ${validation.errors.join('; ')}`);
  }
  if (!isQuietAt(qh, at)) return { action: 'send', quiet: false };
  if (urgency === 'CRITICAL') {
    return {
      action: 'send_critical_bypass',
      quiet: true,
      audit: `CRITICAL bypassed quiet hours ${qh.start}-${qh.end} ${qh.timezone} at ${at.toISOString()}`,
    };
  }
  return {
    action: 'queue',
    quiet: true,
    deliverAt: nextActiveStart(qh, at).toISOString(),
  };
}

export interface QueuedNotification {
  userId: string;
  notificationId: string;
  eventType: string;
  queuedAt: string;
  deliverAt: string;
}

export type MorningRelease =
  | { kind: 'individual'; items: readonly QueuedNotification[] }
  | { kind: 'digest'; items: readonly QueuedNotification[]; summary: string };

/** In-memory quiet-hours queue (Redis sorted set by deliverAt in prod). */
export class QuietHoursQueue {
  private readonly items: QueuedNotification[] = [];

  enqueue(item: QueuedNotification): void {
    this.items.push(item);
  }

  queuedFor(userId: string): readonly QueuedNotification[] {
    return this.items.filter((i) => i.userId === userId);
  }

  get size(): number {
    return this.items.length;
  }

  /**
   * Release everything due for a user at `now`: more than 5 queued
   * items collapse into one morning digest, otherwise they release
   * individually. Released items leave the queue.
   */
  releaseDue(userId: string, now: Date): MorningRelease {
    const due = this.items.filter(
      (i) => i.userId === userId && Date.parse(i.deliverAt) <= now.getTime(),
    );
    const dueSet = new Set(due);
    for (let i = this.items.length - 1; i >= 0; i -= 1) {
      const item = this.items[i];
      if (item !== undefined && dueSet.has(item)) this.items.splice(i, 1);
    }
    if (due.length > MORNING_DIGEST_THRESHOLD) {
      return {
        kind: 'digest',
        items: due,
        summary: `${due.length} notifications held during quiet hours, delivered as one morning digest`,
      };
    }
    return { kind: 'individual', items: due };
  }
}
