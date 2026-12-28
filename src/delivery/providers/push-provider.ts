/**
 * Push provider (brief Day 7): Firebase Cloud Messaging HTTP v1
 * test shape. APNS, the brief's failover target for FCM, lands on
 * Day 8 in apns-provider.ts (priority 2 behind this provider).
 *
 * No Firebase project or service account exists on the dev VM.
 * Without FCM_PROJECT_ID + FCM_ACCESS_TOKEN in env the provider
 * runs against a mock transport answering in FCM's response shape.
 * The OAuth2 service-account token exchange is deliberately not
 * implemented: a short-lived access token is injected via env in
 * sandbox, and production would mint it from the service account.
 * Recorded honestly in docs/delivery-providers.md.
 *
 * FCM has no per-message status API, so getStatus answers from the
 * last-known send record; delivery confirmation would come from
 * client-side receipts, out of scope for Day 7.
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

export interface FcmOptions {
  projectId?: string | undefined;
  accessToken?: string | undefined;
  transport?: HttpTransport | undefined;
  rateLimitPerMinute?: number | undefined;
  dailyQuota?: number | null | undefined;
  now?: (() => number) | undefined;
  /** Per-provider circuit thresholds (Day 8); defaults labelled in docs. */
  circuitBreaker?: CircuitBreakerOptions | undefined;
}

let mockSequence = 0;

/** FCM registration tokens are long opaque strings. */
const FCM_TOKEN_PATTERN = /^[A-Za-z0-9_\-:]{20,}$/;

export class FcmPushProvider extends BaseDeliveryProvider {
  readonly key = 'fcm';
  readonly channel = 'push' as const;
  readonly displayName = 'Firebase Cloud Messaging (HTTP v1)';
  readonly mode: ProviderMode;

  private readonly projectId: string;
  private readonly accessToken: string | undefined;
  private readonly transport: HttpTransport;

  constructor(options: FcmOptions = {}) {
    super(1, {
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
    this.projectId = options.projectId ?? 'wealthbridge-test';
    this.accessToken = options.accessToken;
    const hasCredentials = options.projectId !== undefined && options.accessToken !== undefined;
    this.mode = options.transport !== undefined || !hasCredentials ? 'mock' : 'sandbox';
    this.transport =
      options.transport ??
      (!hasCredentials
        ? async (): Promise<HttpResponse> => ({
            status: 200,
            body: JSON.stringify({
              name: `projects/${this.projectId}/messages/mock-${++mockSequence}`,
            }),
          })
        : createFetchTransport());
  }

  static fromEnv(env: NodeJS.ProcessEnv = process.env): FcmPushProvider {
    return new FcmPushProvider({
      projectId: env.FCM_PROJECT_ID || undefined,
      accessToken: env.FCM_ACCESS_TOKEN || undefined,
    });
  }

  validateRecipient(recipient: string): RecipientValidation {
    const normalized = recipient.trim();
    if (!FCM_TOKEN_PATTERN.test(normalized)) {
      return { valid: false, reason: 'not a plausible FCM registration token' };
    }
    return { valid: true, normalized };
  }

  protected async doSend(
    request: DeliveryRequest,
    normalizedRecipient: string,
  ): Promise<ProviderSendOutcome> {
    const response = await this.transport({
      method: 'POST',
      url: `https://fcm.googleapis.com/v1/projects/${this.projectId}/messages:send`,
      headers: {
        'content-type': 'application/json',
        ...(this.accessToken === undefined ? {} : { authorization: `Bearer ${this.accessToken}` }),
      },
      body: JSON.stringify({
        message: {
          token: normalizedRecipient,
          notification: {
            title: request.title ?? 'WealthBridge alert',
            body: request.body,
          },
          data: {
            notification_id: request.notificationId,
            ...(request.eventType === undefined ? {} : { event_type: request.eventType }),
          },
          android: { priority: 'HIGH' },
        },
      }),
    });
    const parsed = parseJsonBody(response.body);
    if (response.status === 200 && asString(parsed.name) !== undefined) {
      return { status: 'accepted', providerMessageId: asString(parsed.name) };
    }
    throw classifyFcmError(response.status, parsed);
  }
}

/**
 * FCM HTTP v1 error mapping: UNREGISTERED / INVALID_ARGUMENT are
 * permanent (dead token, bad payload) and must not trip the
 * circuit; QUOTA_EXCEEDED / UNAVAILABLE / INTERNAL are transient.
 */
export function classifyFcmError(
  httpStatus: number,
  parsed: Record<string, unknown>,
): ProviderError {
  const errorObject =
    typeof parsed.error === 'object' && parsed.error !== null
      ? (parsed.error as Record<string, unknown>)
      : {};
  const status = asString(errorObject.status) ?? `HTTP_${httpStatus}`;
  const message = asString(errorObject.message) ?? `FCM returned HTTP ${httpStatus}`;
  const permanent =
    status === 'UNREGISTERED' || status === 'INVALID_ARGUMENT' || httpStatus === 404;
  return new ProviderError(`fcm_${status.toLowerCase()}`, message, {
    retryable: !permanent,
    countsTowardCircuit: !permanent,
  });
}
