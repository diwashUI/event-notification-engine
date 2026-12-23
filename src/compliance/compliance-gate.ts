/**
 * Compliance gate (brief Day 6): the checks that run after routing
 * (Day 3) and preferences (Day 5) have chosen channels, before any
 * provider dispatch (Day 7). Per channel, in order:
 *   1. Quiet hours: queue to the active window (CRITICAL bypasses,
 *      audited). Queued sends do not consume frequency caps.
 *   2. Consent: WhatsApp needs its separate opt-in; SMS promotional
 *      needs opt-in, transactional respects opt-out unless the event
 *      is regulatory-mandatory.
 *   3. Frequency caps: peeked, not yet recorded.
 *   4. DND: SMS only, and deliberately LAST, immediately before
 *      dispatch, so a registration that landed after routing is
 *      still honoured. Only a channel that clears every step
 *      records against the caps, so a DND-blocked SMS never burns
 *      the user's daily allowance.
 * `guardSmsDispatch` is the final hook the SMS provider path calls
 * at send time; it re-runs the DND check then, not at route time.
 */
import {
  EVENT_DEFINITIONS,
  type Channel,
  type EventCode,
} from '../events/models/event-types';
import { isRegulatoryMandatory } from '../notifications/routing/routing-engine';
import type { QuietHours } from '../preferences/preference-service';
import { ConsentLog } from './dnd/consent';
import { classifyEvent, DndService, type DndDecision } from './dnd/dnd-registry';
import {
  InMemoryFrequencyCapStore,
  type FrequencyCapDecision,
} from './frequency-cap/frequency-cap';
import {
  evaluateQuietHours,
  QuietHoursQueue,
} from './quiet-hours/quiet-hours';

export type GateAction =
  | 'send'
  | 'queue_quiet_hours'
  | 'blocked_consent'
  | 'blocked_frequency_cap'
  | 'blocked_dnd';

export interface ChannelGateDecision {
  channel: Channel;
  action: GateAction;
  reasons: readonly string[];
  bypasses: readonly string[];
  deliverAt?: string;
  suggestDigest: boolean;
  cap?: FrequencyCapDecision;
  dnd?: DndDecision;
}

export interface ComplianceGateInput {
  userId: string;
  eventType: EventCode;
  /** Channels routing selected; compliance only filters, never adds. */
  channels: readonly Channel[];
  phoneE164?: string;
  quietHours: QuietHours;
  notificationId?: string;
  now?: Date;
}

export interface ComplianceGateResult {
  eventType: EventCode;
  classification: ReturnType<typeof classifyEvent>;
  regulatoryMandatory: boolean;
  decisions: readonly ChannelGateDecision[];
  /** Channels cleared to dispatch now. */
  sendChannels: readonly Channel[];
  audit: readonly string[];
}

export class ComplianceGate {
  private readonly auditLog: string[] = [];

  constructor(
    private readonly dnd: DndService,
    private readonly consent: ConsentLog,
    private readonly caps: InMemoryFrequencyCapStore = new InMemoryFrequencyCapStore(),
    private readonly quietQueue: QuietHoursQueue = new QuietHoursQueue(),
  ) {}

  get audit(): readonly string[] {
    return [...this.auditLog];
  }

  get queue(): QuietHoursQueue {
    return this.quietQueue;
  }

  /**
   * Last step before SMS dispatch: a fresh DND check at send time.
   * Day 7 providers must call this and honour `allowed`.
   */
  async guardSmsDispatch(
    phoneE164: string,
    eventType: EventCode,
    options: { bypassCache?: boolean } = {},
  ): Promise<DndDecision> {
    return this.dnd.checkSms(phoneE164, classifyEvent(eventType), options);
  }

  async evaluate(input: ComplianceGateInput): Promise<ComplianceGateResult> {
    const definition = EVENT_DEFINITIONS[input.eventType];
    const classification = classifyEvent(input.eventType);
    const regulatoryMandatory = isRegulatoryMandatory(definition);
    const now = input.now ?? new Date();
    const audit: string[] = [];
    const decisions: ChannelGateDecision[] = [];

    for (const channel of input.channels) {
      const bypasses: string[] = [];

      // 1. Quiet hours.
      const quiet = evaluateQuietHours(input.quietHours, definition.urgency, now);
      if (quiet.audit !== undefined) audit.push(quiet.audit);
      if (quiet.action === 'queue') {
        this.quietQueue.enqueue({
          userId: input.userId,
          notificationId: input.notificationId ?? `${input.eventType}-${now.getTime()}`,
          eventType: input.eventType,
          queuedAt: now.toISOString(),
          deliverAt: quiet.deliverAt ?? now.toISOString(),
        });
        decisions.push({
          channel,
          action: 'queue_quiet_hours',
          reasons: ['quiet_hours'],
          bypasses,
          ...(quiet.deliverAt === undefined ? {} : { deliverAt: quiet.deliverAt }),
          suggestDigest: false,
        });
        continue;
      }
      if (quiet.action === 'send_critical_bypass') {
        bypasses.push('quiet_hours_critical_bypass');
      }

      // 2. Consent.
      if (channel === 'whatsapp' && !this.consent.canSendWhatsApp(input.userId)) {
        decisions.push({
          channel,
          action: 'blocked_consent',
          reasons: ['whatsapp_no_opt_in'],
          bypasses,
          suggestDigest: false,
        });
        continue;
      }
      if (channel === 'sms') {
        const consent = this.consent.smsConsent(
          input.userId,
          classification,
          regulatoryMandatory,
        );
        if (consent.bypassedOptOut) {
          bypasses.push('consent_opt_out_regulatory_bypass');
          audit.push(
            `Regulatory-mandatory ${input.eventType} SMS bypassed opt-out for user ${input.userId} at ${now.toISOString()}`,
          );
        }
        if (!consent.allowed) {
          decisions.push({
            channel,
            action: 'blocked_consent',
            reasons: [consent.reason],
            bypasses,
            suggestDigest: false,
          });
          continue;
        }
      }

      // 3. Frequency caps (peek; recorded only after DND clears).
      const capInput = {
        userId: input.userId,
        channel,
        category: definition.category,
        eventType: input.eventType,
        urgency: definition.urgency,
        regulatoryMandatory,
        now,
      };
      const cap = this.caps.peek(capInput);
      if (!cap.allowed) {
        decisions.push({
          channel,
          action: 'blocked_frequency_cap',
          reasons: cap.blockedBy,
          bypasses: [...bypasses, ...cap.bypasses],
          suggestDigest: cap.suggestDigest,
          cap,
        });
        continue;
      }

      // 4. DND, last before SMS dispatch.
      let dnd: DndDecision | undefined;
      if (channel === 'sms') {
        if (input.phoneE164 === undefined || input.phoneE164.length === 0) {
          decisions.push({
            channel,
            action: 'blocked_dnd',
            reasons: ['no_phone_for_dnd_check'],
            bypasses,
            suggestDigest: cap.suggestDigest,
            cap,
          });
          continue;
        }
        dnd = await this.guardSmsDispatch(input.phoneE164, input.eventType);
        if (!dnd.allowed) {
          decisions.push({
            channel,
            action: 'blocked_dnd',
            reasons: [dnd.reason],
            bypasses,
            suggestDigest: cap.suggestDigest,
            cap,
            dnd,
          });
          continue;
        }
      }

      this.caps.record(capInput);
      decisions.push({
        channel,
        action: 'send',
        reasons: ['cleared'],
        bypasses: [...bypasses, ...cap.bypasses],
        suggestDigest: cap.suggestDigest,
        cap,
        ...(dnd === undefined ? {} : { dnd }),
      });
    }

    this.auditLog.push(...audit);
    return {
      eventType: input.eventType,
      classification,
      regulatoryMandatory,
      decisions,
      sendChannels: decisions.filter((d) => d.action === 'send').map((d) => d.channel),
      audit,
    };
  }
}
