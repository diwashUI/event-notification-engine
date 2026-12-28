/**
 * Email provider (brief Day 7): Nodemailer + Ethereal shape.
 *
 * Nodemailer is not installed on the dev VM and no SMTP/Ethereal
 * credentials exist, so instead of adding a dependency that could
 * only ever run mocked here, this provider talks to a
 * MailTransport interface that mirrors Nodemailer's sendMail /
 * verify surface exactly. A real Nodemailer transporter (Ethereal
 * test account in sandbox, SMTP in production) drops in unchanged:
 * `new EmailProvider({ mailTransport: nodemailer.createTransport(...) })`.
 * Default is an in-process Ethereal-shaped mock that records mail
 * and returns preview-style message ids. Recorded honestly in
 * docs/delivery-providers.md; no live mail has been sent.
 */
import {
  BaseDeliveryProvider,
  type CircuitBreakerOptions,
  type ProviderSendOutcome,
} from './base-provider';
import {
  ProviderError,
  type DeliveryRequest,
  type ProviderMode,
  type RecipientValidation,
} from './types';

export interface MailOptions {
  from: string;
  to: string;
  subject: string;
  text: string;
  html?: string | undefined;
  headers?: Readonly<Record<string, string>> | undefined;
}

export interface MailSendInfo {
  messageId: string;
  accepted: readonly string[];
  rejected: readonly string[];
  response: string;
}

/** The slice of Nodemailer's Transporter this provider needs. */
export interface MailTransport {
  sendMail(options: MailOptions): Promise<MailSendInfo>;
  verify?: (() => Promise<boolean>) | undefined;
}

/** Ethereal-shaped in-process fake: records mail, never sends. */
export class MockMailTransport implements MailTransport {
  readonly sent: MailOptions[] = [];
  private sequence = 0;
  private failure: Error | undefined;

  /** Make the next sendMail throw (SMTP-style error with a code). */
  failNextWith(error: Error): void {
    this.failure = error;
  }

  sendMail(options: MailOptions): Promise<MailSendInfo> {
    if (this.failure !== undefined) {
      const error = this.failure;
      this.failure = undefined;
      return Promise.reject(error);
    }
    this.sent.push(options);
    this.sequence += 1;
    return Promise.resolve({
      messageId: `<mock-${this.sequence}@ethereal.example>`,
      accepted: [options.to],
      rejected: [],
      response: '250 2.0.0 Ok: queued (mock)',
    });
  }

  verify(): Promise<boolean> {
    return Promise.resolve(true);
  }
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export interface EmailOptions {
  mailTransport?: MailTransport | undefined;
  fromAddress?: string | undefined;
  /** True when SMTP env is set but no transporter was injected. */
  smtpConfigured?: boolean | undefined;
  rateLimitPerMinute?: number | undefined;
  dailyQuota?: number | null | undefined;
  now?: (() => number) | undefined;
  /** Per-provider circuit thresholds (Day 8); defaults labelled in docs. */
  circuitBreaker?: CircuitBreakerOptions | undefined;
}

export class EmailProvider extends BaseDeliveryProvider {
  readonly key = 'email-smtp';
  readonly channel = 'email' as const;
  readonly displayName = 'Email (Nodemailer/Ethereal shape)';
  readonly mode: ProviderMode;

  private readonly mailTransport: MailTransport;
  private readonly fromAddress: string;
  private readonly smtpConfigured: boolean;

  constructor(options: EmailOptions = {}) {
    super(1, {
      rateLimitPerMinute: options.rateLimitPerMinute ?? 100,
      dailyQuota: options.dailyQuota === undefined ? 50_000 : options.dailyQuota,
      now: options.now,
      circuitBreaker: {
        failureThreshold: 10,
        windowMs: 60_000,
        openMs: 120_000,
        ...options.circuitBreaker,
      },
    });
    this.mailTransport = options.mailTransport ?? new MockMailTransport();
    this.fromAddress = options.fromAddress ?? 'alerts@wealthbridge.example';
    this.smtpConfigured = options.smtpConfigured ?? false;
    this.mode =
      options.mailTransport instanceof MockMailTransport || options.mailTransport === undefined
        ? 'mock'
        : 'sandbox';
  }

  static fromEnv(env: NodeJS.ProcessEnv = process.env): EmailProvider {
    return new EmailProvider({
      fromAddress: env.EMAIL_FROM || undefined,
      smtpConfigured: Boolean(env.SMTP_HOST),
    });
  }

  validateRecipient(recipient: string): RecipientValidation {
    const normalized = recipient.trim().toLowerCase();
    if (!EMAIL_PATTERN.test(normalized)) {
      return { valid: false, reason: 'not a valid email address' };
    }
    return { valid: true, normalized };
  }

  protected async doSend(
    request: DeliveryRequest,
    normalizedRecipient: string,
  ): Promise<ProviderSendOutcome> {
    if (this.smtpConfigured && this.mode === 'mock') {
      // SMTP env is set but no Nodemailer transporter was injected:
      // fail as configuration, never silently pretend to send.
      throw new ProviderError(
        'smtp_transporter_missing',
        'SMTP_HOST is set but no Nodemailer transporter was injected',
        { retryable: false, countsTowardCircuit: false },
      );
    }
    let info: MailSendInfo;
    try {
      info = await this.mailTransport.sendMail({
        from: this.fromAddress,
        to: normalizedRecipient,
        subject: request.subject ?? 'WealthBridge alert',
        text: request.body,
        headers: { 'X-Notification-Id': request.notificationId },
      });
    } catch (error) {
      throw classifySmtpError(error);
    }
    if (info.rejected.includes(normalizedRecipient)) {
      throw new ProviderError('smtp_recipient_rejected', info.response, {
        retryable: false,
        countsTowardCircuit: false,
      });
    }
    return { status: 'sent', providerMessageId: info.messageId };
  }

  protected override async ping(): Promise<string> {
    if (this.mailTransport.verify !== undefined) {
      const ok = await this.mailTransport.verify();
      if (!ok) throw new Error('mail transport verify failed');
      return this.mode === 'mock'
        ? 'mock mail transport verified, no live SMTP contacted'
        : 'mail transport verified';
    }
    return 'mail transport has no verify()';
  }
}

/** SMTP 4xx is transient, 5xx permanent; connection errors retry. */
export function classifySmtpError(error: unknown): ProviderError {
  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? String((error as { code: unknown }).code)
      : undefined;
  const responseCode =
    typeof error === 'object' && error !== null && 'responseCode' in error
      ? Number((error as { responseCode: unknown }).responseCode)
      : undefined;
  const message = error instanceof Error ? error.message : String(error);
  if (responseCode !== undefined && responseCode >= 500) {
    return new ProviderError(`smtp_${responseCode}`, message, {
      retryable: false,
      countsTowardCircuit: false,
    });
  }
  return new ProviderError(code !== undefined ? `smtp_${code}` : 'smtp_error', message);
}
