/**
 * WhatsApp provider (brief Day 7): WhatsApp Cloud API test shape.
 *
 * No Meta app, phone-number id or access token exists on the dev
 * VM. Without WHATSAPP_ACCESS_TOKEN + WHATSAPP_PHONE_NUMBER_ID in
 * env the provider runs against a mock transport answering in the
 * Cloud API response shape (wamid ids, Graph error objects).
 * Separate WhatsApp opt-in is enforced upstream by the Day 6
 * consent log; this provider only sends.
 *
 * Message shape: free-form text inside the 24h customer-service
 * window, or a pre-approved template when metadata.template_name
 * is set (required outside the window; template approval itself
 * happens in Meta Business Manager, out of scope here).
 */
import {
  BaseDeliveryProvider,
  type CircuitBreakerOptions,
  type ProviderSendOutcome,
} from './base-provider';
import { validateIndianMobile } from './sms-provider';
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

export interface WhatsAppOptions {
  accessToken?: string | undefined;
  phoneNumberId?: string | undefined;
  apiVersion?: string | undefined;
  transport?: HttpTransport | undefined;
  rateLimitPerMinute?: number | undefined;
  dailyQuota?: number | null | undefined;
  now?: (() => number) | undefined;
  /** Per-provider circuit thresholds (Day 8); defaults labelled in docs. */
  circuitBreaker?: CircuitBreakerOptions | undefined;
}

let mockSequence = 0;

export class WhatsAppProvider extends BaseDeliveryProvider {
  readonly key = 'whatsapp-cloud';
  readonly channel = 'whatsapp' as const;
  readonly displayName = 'WhatsApp Cloud API';
  readonly mode: ProviderMode;

  private readonly accessToken: string | undefined;
  private readonly phoneNumberId: string;
  private readonly apiVersion: string;
  private readonly transport: HttpTransport;

  constructor(options: WhatsAppOptions = {}) {
    super(1, {
      // Cloud API default throughput is 80 msg/s per number; the
      // per-minute model here is deliberately far below that.
      rateLimitPerMinute: options.rateLimitPerMinute ?? 600,
      dailyQuota: options.dailyQuota === undefined ? 10_000 : options.dailyQuota,
      now: options.now,
      circuitBreaker: {
        failureThreshold: 5,
        windowMs: 60_000,
        openMs: 60_000,
        ...options.circuitBreaker,
      },
    });
    this.accessToken = options.accessToken;
    this.phoneNumberId = options.phoneNumberId ?? 'test-phone-number-id';
    this.apiVersion = options.apiVersion ?? 'v21.0';
    const hasCredentials = options.accessToken !== undefined && options.phoneNumberId !== undefined;
    this.mode = options.transport !== undefined || !hasCredentials ? 'mock' : 'sandbox';
    this.transport =
      options.transport ??
      (!hasCredentials
        ? async (): Promise<HttpResponse> => ({
            status: 200,
            body: JSON.stringify({
              messaging_product: 'whatsapp',
              contacts: [{ input: '919876543210', wa_id: '919876543210' }],
              messages: [{ id: `wamid.mock-${++mockSequence}` }],
            }),
          })
        : createFetchTransport());
  }

  static fromEnv(env: NodeJS.ProcessEnv = process.env): WhatsAppProvider {
    return new WhatsAppProvider({
      accessToken: env.WHATSAPP_ACCESS_TOKEN || undefined,
      phoneNumberId: env.WHATSAPP_PHONE_NUMBER_ID || undefined,
    });
  }

  validateRecipient(recipient: string): RecipientValidation {
    // Cloud API wants digits only (country code + number, no +).
    const validation = validateIndianMobile(recipient);
    if (!validation.valid || validation.normalized === undefined) return validation;
    return { valid: true, normalized: validation.normalized.replace('+', '') };
  }

  protected async doSend(
    request: DeliveryRequest,
    normalizedRecipient: string,
  ): Promise<ProviderSendOutcome> {
    const templateName = request.metadata?.template_name;
    const payload =
      templateName === undefined
        ? {
            messaging_product: 'whatsapp',
            recipient_type: 'individual',
            to: normalizedRecipient,
            type: 'text',
            text: { body: request.body },
          }
        : {
            messaging_product: 'whatsapp',
            recipient_type: 'individual',
            to: normalizedRecipient,
            type: 'template',
            template: {
              name: templateName,
              language: { code: request.metadata?.template_language ?? 'en' },
            },
          };
    const response = await this.transport({
      method: 'POST',
      url: `https://graph.facebook.com/${this.apiVersion}/${this.phoneNumberId}/messages`,
      headers: {
        'content-type': 'application/json',
        ...(this.accessToken === undefined ? {} : { authorization: `Bearer ${this.accessToken}` }),
      },
      body: JSON.stringify(payload),
    });
    const parsed = parseJsonBody(response.body);
    if (response.status >= 200 && response.status < 300) {
      const messages = Array.isArray(parsed.messages) ? parsed.messages : [];
      const first =
        typeof messages[0] === 'object' && messages[0] !== null
          ? (messages[0] as Record<string, unknown>)
          : {};
      return { status: 'accepted', providerMessageId: asString(first.id) };
    }
    throw classifyWhatsAppError(response.status, parsed);
  }
}

/**
 * Graph error mapping: 131047 (outside 24h window, template
 * required) and 131030 (recipient not in allowed list) are
 * permanent for this attempt; 130429 / 131056 are rate limits and
 * 5xx is transient.
 */
export function classifyWhatsAppError(
  httpStatus: number,
  parsed: Record<string, unknown>,
): ProviderError {
  const errorObject =
    typeof parsed.error === 'object' && parsed.error !== null
      ? (parsed.error as Record<string, unknown>)
      : {};
  const code = typeof errorObject.code === 'number' ? errorObject.code : undefined;
  const message = asString(errorObject.message) ?? `WhatsApp Cloud API returned HTTP ${httpStatus}`;
  const permanent = code === 131047 || code === 131030 || code === 100;
  return new ProviderError(
    code === undefined ? `whatsapp_http_${httpStatus}` : `whatsapp_${code}`,
    message,
    { retryable: !permanent, countsTowardCircuit: !permanent },
  );
}

const WHATSAPP_STATUS_MAP: Readonly<Record<string, DeliveryStatusValue>> = {
  sent: 'sent',
  delivered: 'delivered',
  read: 'read',
  failed: 'failed',
};

/**
 * Parse one entry of a WhatsApp status webhook
 * (entry[].changes[].value.statuses[]) into the shared shape.
 */
export function parseWhatsAppStatus(status: Record<string, unknown>): DeliveryStatus | undefined {
  const id = asString(status.id);
  if (id === undefined) return undefined;
  const raw = (asString(status.status) ?? '').toLowerCase();
  return {
    providerKey: 'whatsapp-cloud',
    providerMessageId: id,
    status: WHATSAPP_STATUS_MAP[raw] ?? 'unknown',
    detail: asString(status.status),
    updatedAt: new Date().toISOString(),
  };
}
