/**
 * SMS providers (brief Day 7): MSG91 primary, Twilio fallback
 * (brief failover pair MSG91 -> Twilio, wired up on Day 8).
 *
 * No MSG91/Twilio credentials exist on the dev VM, so without env
 * credentials each provider runs against a mock transport that
 * answers in the real provider's response shape; request building,
 * auth headers and response/DLR parsing are the real code paths.
 * With credentials in env (MSG91_AUTH_KEY / TWILIO_*) the same code
 * calls the sandbox/test endpoints over fetch. Credentials are
 * never committed and never invented.
 *
 * The Day 6 compliance gate's guardSmsDispatch is accepted as an
 * injected hook and re-run as the LAST step before dispatch, per
 * brief: DND is checked at send time, not route time.
 */
import type { EventCode } from '../../events/models/event-types';
import {
  BaseDeliveryProvider,
  type CircuitBreakerOptions,
  type ProviderSendOutcome,
} from './base-provider';
import {
  ProviderError,
  asString,
  createFetchTransport,
  parseJsonBody,
  type DeliveryRequest,
  type DeliveryStatus,
  type DeliveryStatusValue,
  type HttpResponse,
  type HttpTransport,
  type ProviderMode,
  type RecipientValidation,
} from './types';

export type SmsDispatchGuard = (
  phoneE164: string,
  eventType: EventCode,
) => Promise<{ allowed: boolean; reason: string }>;

/** Indian mobile in E.164: +91 followed by 10 digits starting 6-9. */
const INDIAN_MOBILE = /^\+91[6-9]\d{9}$/;
/** Generic E.164 for the Twilio fallback. */
const E164 = /^\+[1-9]\d{7,14}$/;

export function validateIndianMobile(recipient: string): RecipientValidation {
  const compact = recipient.replace(/[\s-]/g, '');
  const normalized = compact.startsWith('+') ? compact : `+91${compact.replace(/^0/, '')}`;
  if (!INDIAN_MOBILE.test(normalized)) {
    return { valid: false, reason: 'not a valid Indian mobile number (E.164 +91...)' };
  }
  return { valid: true, normalized };
}

export interface Msg91Options {
  authKey?: string | undefined;
  senderId?: string | undefined;
  transport?: HttpTransport | undefined;
  smsGuard?: SmsDispatchGuard | undefined;
  rateLimitPerMinute?: number | undefined;
  dailyQuota?: number | null | undefined;
  now?: (() => number) | undefined;
  /** Per-provider circuit thresholds (Day 8); defaults labelled in docs. */
  circuitBreaker?: CircuitBreakerOptions | undefined;
}

let mockSequence = 0;

export class Msg91SmsProvider extends BaseDeliveryProvider {
  readonly key = 'msg91';
  readonly channel = 'sms' as const;
  readonly displayName = 'MSG91 SMS';
  readonly mode: ProviderMode;

  private readonly authKey: string | undefined;
  private readonly senderId: string;
  private readonly transport: HttpTransport;
  private readonly smsGuard: SmsDispatchGuard | undefined;

  constructor(options: Msg91Options = {}) {
    super(1, {
      rateLimitPerMinute: options.rateLimitPerMinute ?? 600,
      dailyQuota: options.dailyQuota === undefined ? 100_000 : options.dailyQuota,
      now: options.now,
      circuitBreaker: {
        failureThreshold: 5,
        windowMs: 60_000,
        openMs: 60_000,
        ...options.circuitBreaker,
      },
    });
    this.authKey = options.authKey;
    this.senderId = options.senderId ?? 'ZTHETA';
    this.smsGuard = options.smsGuard;
    this.mode =
      options.transport !== undefined || options.authKey === undefined ? 'mock' : 'sandbox';
    this.transport =
      options.transport ??
      (options.authKey === undefined
        ? async (): Promise<HttpResponse> => ({
            status: 200,
            body: JSON.stringify({ type: 'success', message: `mock-msg91-${++mockSequence}` }),
          })
        : createFetchTransport());
  }

  static fromEnv(
    env: NodeJS.ProcessEnv = process.env,
    smsGuard?: SmsDispatchGuard,
  ): Msg91SmsProvider {
    return new Msg91SmsProvider({
      authKey: env.MSG91_AUTH_KEY || undefined,
      senderId: env.MSG91_SENDER_ID || undefined,
      smsGuard,
    });
  }

  validateRecipient(recipient: string): RecipientValidation {
    return validateIndianMobile(recipient);
  }

  protected async doSend(
    request: DeliveryRequest,
    normalizedRecipient: string,
  ): Promise<ProviderSendOutcome> {
    await this.runGuard(normalizedRecipient, request.eventType);
    const response = await this.transport({
      method: 'POST',
      url: 'https://api.msg91.com/api/v2/sendsms',
      headers: {
        'content-type': 'application/json',
        ...(this.authKey === undefined ? {} : { authkey: this.authKey }),
      },
      body: JSON.stringify({
        sender: this.senderId,
        // Route 4 = transactional in MSG91's API; financial alerts
        // are transactional, never promotional (brief Day 6).
        route: '4',
        country: '91',
        sms: [{ message: request.body, to: [normalizedRecipient.replace('+91', '')] }],
      }),
    });
    const parsed = parseJsonBody(response.body);
    if (response.status >= 500 || response.status === 429) {
      throw new ProviderError(
        `msg91_http_${response.status}`,
        `MSG91 returned HTTP ${response.status}`,
      );
    }
    if (asString(parsed.type) !== 'success') {
      throw new ProviderError(
        'msg91_rejected',
        asString(parsed.message) ?? 'MSG91 rejected the message',
        { retryable: false },
      );
    }
    return { status: 'accepted', providerMessageId: asString(parsed.message) };
  }

  private async runGuard(phoneE164: string, eventType: EventCode | undefined): Promise<void> {
    if (this.smsGuard === undefined || eventType === undefined) return;
    const decision = await this.smsGuard(phoneE164, eventType);
    if (!decision.allowed) {
      throw new ProviderError('dnd_blocked', `SMS blocked at dispatch: ${decision.reason}`, {
        retryable: false,
        countsTowardCircuit: false,
      });
    }
  }
}

/**
 * Parse an MSG91 delivery-report (DLR) callback payload into the
 * shared status shape. MSG91 DLRs arrive by webhook; the engine
 * records them via recordStatus. Shape per MSG91 docs: requestId,
 * senderId, report entries with number/desc/status.
 */
export function parseMsg91Dlr(payload: Record<string, unknown>): DeliveryStatus | undefined {
  const requestId = asString(payload.requestId);
  if (requestId === undefined) return undefined;
  const desc = (asString(payload.desc) ?? asString(payload.status) ?? '').toLowerCase();
  const status: DeliveryStatusValue = desc.includes('deliver')
    ? 'delivered'
    : desc.includes('fail') || desc.includes('reject') || desc.includes('undeliver')
      ? 'failed'
      : 'sent';
  return {
    providerKey: 'msg91',
    providerMessageId: requestId,
    status,
    detail: asString(payload.desc) ?? asString(payload.status),
    updatedAt: new Date().toISOString(),
  };
}

export interface TwilioOptions {
  accountSid?: string | undefined;
  authToken?: string | undefined;
  fromNumber?: string | undefined;
  transport?: HttpTransport | undefined;
  smsGuard?: SmsDispatchGuard | undefined;
  rateLimitPerMinute?: number | undefined;
  dailyQuota?: number | null | undefined;
  now?: (() => number) | undefined;
  /** Per-provider circuit thresholds (Day 8); defaults labelled in docs. */
  circuitBreaker?: CircuitBreakerOptions | undefined;
}

const TWILIO_STATUS_MAP: Readonly<Record<string, DeliveryStatusValue>> = {
  queued: 'accepted',
  sending: 'sent',
  sent: 'sent',
  delivered: 'delivered',
  undelivered: 'failed',
  failed: 'failed',
};

export class TwilioSmsProvider extends BaseDeliveryProvider {
  readonly key = 'twilio';
  readonly channel = 'sms' as const;
  readonly displayName = 'Twilio SMS (fallback)';
  readonly mode: ProviderMode;

  private readonly accountSid: string | undefined;
  private readonly authToken: string | undefined;
  private readonly fromNumber: string;
  private readonly transport: HttpTransport;
  private readonly smsGuard: SmsDispatchGuard | undefined;

  constructor(options: TwilioOptions = {}) {
    super(2, {
      rateLimitPerMinute: options.rateLimitPerMinute ?? 60,
      dailyQuota: options.dailyQuota === undefined ? 10_000 : options.dailyQuota,
      now: options.now,
      circuitBreaker: {
        failureThreshold: 5,
        windowMs: 60_000,
        openMs: 60_000,
        ...options.circuitBreaker,
      },
    });
    this.accountSid = options.accountSid;
    this.authToken = options.authToken;
    this.fromNumber = options.fromNumber ?? '+15005550006'; // Twilio test magic number
    this.smsGuard = options.smsGuard;
    const hasCredentials = options.accountSid !== undefined && options.authToken !== undefined;
    this.mode = options.transport !== undefined || !hasCredentials ? 'mock' : 'sandbox';
    this.transport =
      options.transport ??
      (!hasCredentials
        ? async (): Promise<HttpResponse> => ({
            status: 201,
            body: JSON.stringify({ sid: `SMmock${++mockSequence}`, status: 'queued' }),
          })
        : createFetchTransport());
  }

  static fromEnv(
    env: NodeJS.ProcessEnv = process.env,
    smsGuard?: SmsDispatchGuard,
  ): TwilioSmsProvider {
    return new TwilioSmsProvider({
      accountSid: env.TWILIO_ACCOUNT_SID || undefined,
      authToken: env.TWILIO_AUTH_TOKEN || undefined,
      fromNumber: env.TWILIO_FROM_NUMBER || undefined,
      smsGuard,
    });
  }

  validateRecipient(recipient: string): RecipientValidation {
    const compact = recipient.replace(/[\s-]/g, '');
    if (!E164.test(compact)) {
      return { valid: false, reason: 'not a valid E.164 phone number' };
    }
    return { valid: true, normalized: compact };
  }

  protected async doSend(
    request: DeliveryRequest,
    normalizedRecipient: string,
  ): Promise<ProviderSendOutcome> {
    if (this.smsGuard !== undefined && request.eventType !== undefined) {
      const decision = await this.smsGuard(normalizedRecipient, request.eventType);
      if (!decision.allowed) {
        throw new ProviderError('dnd_blocked', `SMS blocked at dispatch: ${decision.reason}`, {
          retryable: false,
          countsTowardCircuit: false,
        });
      }
    }
    const form = new URLSearchParams({
      To: normalizedRecipient,
      From: this.fromNumber,
      Body: request.body,
    });
    const headers: Record<string, string> = {
      'content-type': 'application/x-www-form-urlencoded',
    };
    if (this.accountSid !== undefined && this.authToken !== undefined) {
      headers.authorization =
        'Basic ' + Buffer.from(`${this.accountSid}:${this.authToken}`).toString('base64');
    }
    const response = await this.transport({
      method: 'POST',
      url: `https://api.twilio.com/2010-04-01/Accounts/${this.accountSid ?? 'ACtest'}/Messages.json`,
      headers,
      body: form.toString(),
    });
    const parsed = parseJsonBody(response.body);
    if (response.status >= 500 || response.status === 429) {
      throw new ProviderError(
        `twilio_http_${response.status}`,
        `Twilio returned HTTP ${response.status}`,
      );
    }
    if (response.status >= 400) {
      throw new ProviderError(
        `twilio_${typeof parsed.code === 'number' ? parsed.code : response.status}`,
        asString(parsed.message) ?? 'Twilio rejected the message',
        { retryable: false },
      );
    }
    const twilioStatus = asString(parsed.status) ?? 'queued';
    return {
      status: TWILIO_STATUS_MAP[twilioStatus] ?? 'accepted',
      providerMessageId: asString(parsed.sid),
    };
  }

  /** Twilio status callbacks arrive by webhook; parse into shared shape. */
  static parseStatusCallback(payload: Record<string, unknown>): DeliveryStatus | undefined {
    const sid = asString(payload.MessageSid) ?? asString(payload.SmsSid);
    if (sid === undefined) return undefined;
    const raw = (asString(payload.MessageStatus) ?? '').toLowerCase();
    return {
      providerKey: 'twilio',
      providerMessageId: sid,
      status: TWILIO_STATUS_MAP[raw] ?? 'unknown',
      detail: asString(payload.MessageStatus),
      updatedAt: new Date().toISOString(),
    };
  }
}
