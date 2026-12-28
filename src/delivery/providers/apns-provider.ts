/**
 * APNS push provider (brief Day 8): the FCM -> APNS failover pair.
 * Day 7 recorded APNS as a gap; Day 8 builds it so push failover
 * is real instead of single-provider.
 *
 * APNS is HTTP/2 with a signed JWT (ES256, .p8 key). No Apple
 * developer account, key or device token exists on the dev VM, so
 * without APNS_TOPIC + APNS_AUTH_TOKEN in env the provider runs
 * against a mock transport answering in the APNS response shape
 * (200 empty body, or JSON { reason }). JWT minting from a .p8 key
 * is deliberately not implemented; a short-lived provider token is
 * injected via env in sandbox, mirroring the FCM access-token
 * approach. The shared HttpTransport carries no response headers,
 * so the real `apns-id` header cannot be read here; the mock
 * returns it in the body and sandbox mode falls back to a locally
 * generated id. Recorded honestly in docs/routing-failover.md.
 */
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
  type HttpResponse,
  type HttpTransport,
  type ProviderMode,
  type RecipientValidation,
} from './types';

export interface ApnsOptions {
  /** App bundle id sent as the apns-topic header. */
  topic?: string | undefined;
  /** Provider JWT, injected; minting from a .p8 key is not modelled. */
  authToken?: string | undefined;
  /** Sandbox host by default; production host only when true. */
  production?: boolean | undefined;
  transport?: HttpTransport | undefined;
  rateLimitPerMinute?: number | undefined;
  dailyQuota?: number | null | undefined;
  now?: (() => number) | undefined;
  circuitBreaker?: CircuitBreakerOptions | undefined;
}

let mockSequence = 0;

/** APNS device tokens are hex strings (64 chars, longer on newer OS). */
const APNS_TOKEN_PATTERN = /^[0-9a-fA-F]{64,200}$/;

export class ApnsPushProvider extends BaseDeliveryProvider {
  readonly key = 'apns';
  readonly channel = 'push' as const;
  /** Failover target after FCM (priority 1). */
  readonly displayName = 'Apple Push Notification service';
  readonly mode: ProviderMode;

  private readonly topic: string;
  private readonly authToken: string | undefined;
  private readonly host: string;
  private readonly transport: HttpTransport;

  constructor(options: ApnsOptions = {}) {
    super(2, {
      rateLimitPerMinute: options.rateLimitPerMinute ?? 600,
      dailyQuota: options.dailyQuota === undefined ? null : options.dailyQuota,
      now: options.now,
      circuitBreaker: {
        failureThreshold: 5,
        windowMs: 60_000,
        openMs: 60_000,
        ...options.circuitBreaker,
      },
    });
    this.topic = options.topic ?? 'com.wealthbridge.app';
    this.authToken = options.authToken;
    this.host = options.production
      ? 'https://api.push.apple.com'
      : 'https://api.sandbox.push.apple.com';
    const hasCredentials = options.topic !== undefined && options.authToken !== undefined;
    this.mode = options.transport !== undefined || !hasCredentials ? 'mock' : 'sandbox';
    this.transport =
      options.transport ??
      (!hasCredentials
        ? async (): Promise<HttpResponse> => ({
            status: 200,
            body: JSON.stringify({ apnsId: `mock-apns-${++mockSequence}` }),
          })
        : createFetchTransport());
  }

  static fromEnv(env: NodeJS.ProcessEnv = process.env): ApnsPushProvider {
    return new ApnsPushProvider({
      topic: env.APNS_TOPIC || undefined,
      authToken: env.APNS_AUTH_TOKEN || undefined,
      production: env.APNS_PRODUCTION === 'true',
    });
  }

  validateRecipient(recipient: string): RecipientValidation {
    const normalized = recipient.trim();
    if (!APNS_TOKEN_PATTERN.test(normalized)) {
      return { valid: false, reason: 'not a plausible APNS device token (hex)' };
    }
    return { valid: true, normalized: normalized.toLowerCase() };
  }

  protected async doSend(
    request: DeliveryRequest,
    normalizedRecipient: string,
  ): Promise<ProviderSendOutcome> {
    const response = await this.transport({
      method: 'POST',
      url: `${this.host}/3/device/${normalizedRecipient}`,
      headers: {
        'content-type': 'application/json',
        'apns-topic': this.topic,
        'apns-push-type': 'alert',
        'apns-priority': '10',
        ...(this.authToken === undefined
          ? {}
          : { authorization: `bearer ${this.authToken}` }),
        ...(request.idempotencyKey === undefined
          ? {}
          : { 'apns-collapse-id': request.idempotencyKey.slice(0, 64) }),
      },
      body: JSON.stringify({
        aps: {
          alert: {
            title: request.title ?? 'WealthBridge alert',
            body: request.body,
          },
          sound: 'default',
        },
        notification_id: request.notificationId,
        ...(request.eventType === undefined ? {} : { event_type: request.eventType }),
      }),
    });
    if (response.status === 200) {
      const parsed = parseJsonBody(response.body);
      return {
        status: 'accepted',
        providerMessageId: asString(parsed.apnsId) ?? `apns-${request.notificationId}`,
      };
    }
    throw classifyApnsError(response.status, parseJsonBody(response.body));
  }
}

/**
 * APNS error mapping: BadDeviceToken / Unregistered / DeviceTokenNotForTopic
 * are permanent (dead or wrong-app token) and must not trip the
 * circuit; TooManyRequests / InternalServerError / ServiceUnavailable
 * / Shutdown are transient and fail over or retry.
 */
export function classifyApnsError(
  httpStatus: number,
  parsed: Record<string, unknown>,
): ProviderError {
  const reason = asString(parsed.reason) ?? `HTTP_${httpStatus}`;
  const permanent =
    httpStatus === 410 ||
    reason === 'BadDeviceToken' ||
    reason === 'Unregistered' ||
    reason === 'DeviceTokenNotForTopic' ||
    reason === 'BadTopic' ||
    reason === 'PayloadTooLarge';
  return new ProviderError(`apns_${reason.toLowerCase()}`, `APNS ${reason}`, {
    retryable: !permanent,
    countsTowardCircuit: !permanent,
  });
}
