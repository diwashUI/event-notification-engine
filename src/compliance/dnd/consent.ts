/**
 * Consent management (brief Day 6): opt-in / opt-out with an
 * immutable audit log, mirroring the Day 2 `consent_records` table
 * (insert-only, enforced there by a trigger; here by an append-only
 * store that hands out frozen copies and exposes no update/delete).
 *
 * WhatsApp consent is separate: an SMS opt-in never implies WhatsApp
 * opt-in, and WhatsApp requires an explicit opt-in before any send
 * (brief Part A; routing contactability already checks the flag).
 *
 * Labelled assumptions where the brief is silent:
 *  - Promotional SMS requires an explicit opt-in (TRAI consent rule);
 *    no record means no promotional SMS.
 *  - Transactional SMS is allowed unless the user opted out of
 *    transactional (or all) SMS; regulatory-mandatory messages
 *    bypass even that opt-out, recorded as an audit bypass by the
 *    compliance gate, because a mandate cannot be opted out of.
 */
import type { Channel, Classification } from '../../events/models/event-types';

export type ConsentAction = 'OPT_IN' | 'OPT_OUT';

export interface ConsentRecord {
  /** Monotonic sequence, 1-based, in append order. */
  seq: number;
  userId: string;
  channel: Channel;
  action: ConsentAction;
  /** Null means the record applies to both classifications. */
  classification: Classification | null;
  /** e.g. 'signup', 'preference_api', 'sms_stop', 'whatsapp_flow'. */
  source: string;
  evidence: Readonly<Record<string, string>>;
  recordedAt: string;
}

export interface ConsentInput {
  userId: string;
  channel: Channel;
  action: ConsentAction;
  classification?: Classification | null;
  source: string;
  evidence?: Record<string, string>;
  at?: Date;
}

export class ConsentLog {
  private readonly records: ConsentRecord[] = [];

  /** Append one immutable record. There is no update or delete. */
  record(input: ConsentInput): ConsentRecord {
    const entry: ConsentRecord = Object.freeze({
      seq: this.records.length + 1,
      userId: input.userId,
      channel: input.channel,
      action: input.action,
      classification: input.classification ?? null,
      source: input.source,
      evidence: Object.freeze({ ...(input.evidence ?? {}) }),
      recordedAt: (input.at ?? new Date()).toISOString(),
    });
    this.records.push(entry);
    return entry;
  }

  /** Frozen copies, oldest first; mutating them cannot rewrite history. */
  entries(userId?: string): readonly ConsentRecord[] {
    return this.records
      .filter((r) => userId === undefined || r.userId === userId)
      .map((r) => Object.freeze({ ...r }));
  }

  get size(): number {
    return this.records.length;
  }

  /**
   * Latest applicable action for a user/channel, optionally scoped to
   * a classification. A classification-specific record and an
   * applies-to-both record compete purely on recency.
   */
  currentState(
    userId: string,
    channel: Channel,
    classification?: Classification,
  ): ConsentAction | undefined {
    for (let i = this.records.length - 1; i >= 0; i -= 1) {
      const r = this.records[i];
      if (r === undefined || r.userId !== userId || r.channel !== channel) continue;
      if (
        classification !== undefined &&
        r.classification !== null &&
        r.classification !== classification
      ) {
        continue;
      }
      return r.action;
    }
    return undefined;
  }

  /** WhatsApp: explicit opt-in required, SMS consent does not count. */
  canSendWhatsApp(userId: string): boolean {
    return this.currentState(userId, 'whatsapp') === 'OPT_IN';
  }

  /**
   * SMS consent decision (before the DND check, which runs last).
   * Regulatory-mandatory transactional SMS bypasses opt-out; the
   * caller audits that bypass.
   */
  smsConsent(
    userId: string,
    classification: Classification,
    regulatoryMandatory: boolean,
  ): { allowed: boolean; reason: string; bypassedOptOut: boolean } {
    const state = this.currentState(userId, 'sms', classification);
    if (classification === 'PROMOTIONAL') {
      return state === 'OPT_IN'
        ? { allowed: true, reason: 'promotional_opted_in', bypassedOptOut: false }
        : { allowed: false, reason: 'promotional_no_opt_in', bypassedOptOut: false };
    }
    if (state === 'OPT_OUT') {
      return regulatoryMandatory
        ? { allowed: true, reason: 'regulatory_bypasses_opt_out', bypassedOptOut: true }
        : { allowed: false, reason: 'transactional_opted_out', bypassedOptOut: false };
    }
    return { allowed: true, reason: 'transactional_no_opt_out', bypassedOptOut: false };
  }
}
