/**
 * Delivery provider contract (brief Day 7, Section A3.3): every
 * channel provider implements send / getStatus / validateRecipient /
 * getQuota and internally handles auth, rate limiting, response and
 * DLR parsing, and circuit breaking. Failover between providers of
 * one channel is the Day 8 routing engine's job; providers only
 * report an honest, classified result so Day 8 can decide.
 *
 * No provider credentials exist on the dev VM (plan open question
 * 5). Providers therefore default to an in-process mock transport
 * that speaks the real provider's wire shape, so request building
 * and response parsing are genuinely exercised offline. Real HTTP
 * calls happen only when credentials are present in the
 * environment; nothing is invented and no secret is committed.
 */
import type { Channel, EventCode } from '../../events/models/event-types';
import type { CircuitState } from '../circuit-breaker/circuit-breaker';

/** Channels with a Day 7 provider. 'call' has none in the brief. */
export type ProviderChannel = Exclude<Channel, 'call'>;

/** mock = in-process fake transport; sandbox = real API, test creds. */
export type ProviderMode = 'mock' | 'sandbox' | 'live';

export type DeliveryStatusValue =
  | 'accepted'
  | 'sent'
  | 'delivered'
  | 'read'
  | 'failed'
  | 'rejected'
  | 'rate_limited'
  | 'circuit_open'
  | 'invalid_recipient'
  | 'unknown';

export interface DeliveryRequest {
  notificationId: string;
  /** Channel address: E.164 phone, email, device token, or user id. */
  recipient: string;
  /** Email only. */
  subject?: string | undefined;
  /** Push / in-app only. */
  title?: string | undefined;
  body: string;
  eventType?: EventCode | undefined;
  /**
   * Same key re-sent to the same provider returns the first result
   * without a second provider call (brief: idempotency in failover).
   */
  idempotencyKey?: string | undefined;
  metadata?: Readonly<Record<string, string>> | undefined;
}

export interface DeliveryResult {
  providerKey: string;
  channel: ProviderChannel;
  status: DeliveryStatusValue;
  providerMessageId?: string | undefined;
  /** True when Day 8/Day 9 may retry or fail over on this result. */
  retryable: boolean;
  errorCode?: string | undefined;
  errorMessage?: string | undefined;
  /** Cost in paisa when the provider reports one (Appendix A field). */
  costPaisa?: number | undefined;
  attemptedAt: string;
}

export interface DeliveryStatus {
  providerKey: string;
  providerMessageId: string;
  status: DeliveryStatusValue;
  detail?: string | undefined;
  updatedAt: string;
}

export interface RecipientValidation {
  valid: boolean;
  /** Canonical form the provider will send to, when valid. */
  normalized?: string | undefined;
  reason?: string | undefined;
}

export interface ProviderQuota {
  providerKey: string;
  /** Null means no provider-side cap is modelled (in-app). */
  limit: number | null;
  used: number;
  remaining: number | null;
  window: 'day' | 'unlimited';
  resetsAt?: string | undefined;
}

export interface ProviderHealth {
  providerKey: string;
  channel: ProviderChannel;
  healthy: boolean;
  mode: ProviderMode;
  circuitState: CircuitState;
  detail: string;
  checkedAt: string;
}

/** Brief A3.3 interface, plus identity and a health check (Day 7). */
export interface DeliveryProvider {
  /** Matches delivery_providers.provider_key, e.g. 'msg91'. */
  readonly key: string;
  readonly channel: ProviderChannel;
  readonly displayName: string;
  /** Failover order within the channel; lower is tried first. */
  readonly priority: number;
  readonly mode: ProviderMode;
  send(request: DeliveryRequest): Promise<DeliveryResult>;
  getStatus(providerMessageId: string): Promise<DeliveryStatus>;
  validateRecipient(recipient: string): RecipientValidation;
  getQuota(): Promise<ProviderQuota>;
  healthCheck(): Promise<ProviderHealth>;
}

/**
 * Classified provider failure. `retryable` drives Day 8 failover /
 * Day 9 retry; `countsTowardCircuit` is false for permanent errors
 * (bad recipient, unregistered token) that say nothing about
 * provider health.
 */
export class ProviderError extends Error {
  readonly code: string;
  readonly retryable: boolean;
  readonly countsTowardCircuit: boolean;
  constructor(
    code: string,
    message: string,
    options: { retryable?: boolean; countsTowardCircuit?: boolean } = {},
  ) {
    super(message);
    this.name = 'ProviderError';
    this.code = code;
    this.retryable = options.retryable ?? true;
    this.countsTowardCircuit = options.countsTowardCircuit ?? this.retryable;
  }
}

/** Minimal HTTP shape so tests inject a fake instead of a network. */
export interface HttpRequest {
  method: 'GET' | 'POST';
  url: string;
  headers: Readonly<Record<string, string>>;
  /** JSON string or form-encoded string, per content-type header. */
  body?: string | undefined;
}

export interface HttpResponse {
  status: number;
  body: string;
}

export type HttpTransport = (request: HttpRequest) => Promise<HttpResponse>;

/**
 * In-process mock server: records every request and answers through
 * a handler, so integration tests assert on the exact wire shape a
 * provider would send and feed back provider-shaped responses,
 * including failures. This is the Day 7 "mock-server" test double.
 */
export class MockHttpTransport {
  readonly requests: HttpRequest[] = [];
  private handler: (request: HttpRequest) => HttpResponse | Promise<HttpResponse>;

  constructor(handler: (request: HttpRequest) => HttpResponse | Promise<HttpResponse>) {
    this.handler = handler;
  }

  setHandler(handler: (request: HttpRequest) => HttpResponse | Promise<HttpResponse>): void {
    this.handler = handler;
  }

  readonly transport: HttpTransport = async (request) => {
    this.requests.push(request);
    return this.handler(request);
  };
}

/**
 * Real transport over global fetch (Node 20+). Only constructed
 * when provider credentials are present in the environment.
 */
export function createFetchTransport(timeoutMs = 10_000): HttpTransport {
  return async (request) => {
    const response = await fetch(request.url, {
      method: request.method,
      headers: { ...request.headers },
      ...(request.body === undefined ? {} : { body: request.body }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    return { status: response.status, body: await response.text() };
  };
}

/** Parse a JSON response body, tolerating empty/non-JSON bodies. */
export function parseJsonBody(body: string): Record<string, unknown> {
  if (body.trim() === '') return {};
  try {
    const parsed: unknown = JSON.parse(body);
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return { value: parsed };
  } catch {
    return { raw: body };
  }
}

export function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined;
}
