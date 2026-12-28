/**
 * Shared provider pipeline (brief Day 7): recipient validation,
 * per-provider rate limiting, daily quota accounting, circuit
 * breaking, idempotency-key dedup and last-known status records.
 * Concrete providers only build the wire request and parse the
 * response/DLR; everything cross-cutting lives here so all five
 * channels behave identically under failure.
 *
 * Rate limiting is a fixed one-minute window in-process (the
 * delivery_providers.rate_limit_per_minute column). Production
 * would count in Redis so workers share the budget; no Redis runs
 * on the dev VM, so the in-process window is the honest simulation
 * and the limit values are labelled assumptions in
 * docs/delivery-providers.md.
 */
import {
  CircuitBreaker,
  CircuitOpenError,
  type CircuitBreakerOptions,
} from '../circuit-breaker/circuit-breaker';
import {
  ProviderError,
  type DeliveryProvider,
  type DeliveryRequest,
  type DeliveryResult,
  type DeliveryStatus,
  type DeliveryStatusValue,
  type ProviderChannel,
  type ProviderHealth,
  type ProviderMode,
  type ProviderQuota,
  type RecipientValidation,
} from './types';

export type { CircuitBreakerOptions };

export interface BaseProviderOptions {
  rateLimitPerMinute: number;
  /** Daily send quota; null models no provider-side cap. */
  dailyQuota: number | null;
  circuitBreaker?: CircuitBreakerOptions | undefined;
  now?: (() => number) | undefined;
}

/** What a concrete provider returns from a successful wire call. */
export interface ProviderSendOutcome {
  status: DeliveryStatusValue;
  providerMessageId?: string | undefined;
  costPaisa?: number | undefined;
}

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * 60 * 1000;

export abstract class BaseDeliveryProvider implements DeliveryProvider {
  abstract readonly key: string;
  abstract readonly channel: ProviderChannel;
  abstract readonly displayName: string;
  readonly priority: number;
  abstract readonly mode: ProviderMode;

  protected readonly circuit: CircuitBreaker;
  private readonly rateLimitPerMinute: number;
  private readonly dailyQuota: number | null;
  private readonly now: () => number;

  private windowStartMs = 0;
  private windowCount = 0;
  private quotaDayStartMs = 0;
  private quotaUsed = 0;
  private readonly statusRecords = new Map<string, DeliveryStatus>();
  private readonly idempotentResults = new Map<string, DeliveryResult>();

  protected constructor(priority: number, options: BaseProviderOptions) {
    this.priority = priority;
    this.rateLimitPerMinute = options.rateLimitPerMinute;
    this.dailyQuota = options.dailyQuota;
    this.now = options.now ?? ((): number => Date.now());
    this.circuit = new CircuitBreaker({ now: this.now, ...options.circuitBreaker });
  }

  abstract validateRecipient(recipient: string): RecipientValidation;

  /** Build and execute the provider wire call; throw ProviderError. */
  protected abstract doSend(
    request: DeliveryRequest,
    normalizedRecipient: string,
  ): Promise<ProviderSendOutcome>;

  /**
   * Optional provider-side status lookup (DLR poll). Providers with
   * no status API (FCM, in-app) leave this undefined and getStatus
   * answers from the last-known record, labelled as such.
   */
  protected fetchStatus(providerMessageId: string): Promise<DeliveryStatus | undefined> {
    void providerMessageId;
    return Promise.resolve(undefined);
  }

  /** Optional provider ping for healthCheck; default: config only. */
  protected ping(): Promise<string> {
    return Promise.resolve(
      this.mode === 'mock'
        ? 'mock transport, no live provider contacted'
        : 'credentials configured, no ping endpoint modelled',
    );
  }

  async send(request: DeliveryRequest): Promise<DeliveryResult> {
    const attemptedAt = new Date(this.now()).toISOString();

    if (request.idempotencyKey !== undefined) {
      const prior = this.idempotentResults.get(request.idempotencyKey);
      if (prior !== undefined) return prior;
    }

    const validation = this.validateRecipient(request.recipient);
    if (!validation.valid || validation.normalized === undefined) {
      return this.finish(request, {
        status: 'invalid_recipient',
        retryable: false,
        errorCode: 'invalid_recipient',
        errorMessage: validation.reason ?? 'recipient failed validation',
        attemptedAt,
      });
    }

    const rate = this.tryAcquireRateSlot();
    if (!rate.allowed) {
      return this.finish(request, {
        status: 'rate_limited',
        retryable: true,
        errorCode: 'provider_rate_limit',
        errorMessage: `rate limit ${this.rateLimitPerMinute}/min reached, retry after ${rate.retryAfterMs}ms`,
        attemptedAt,
      });
    }

    if (this.dailyQuota !== null && this.quotaUsedToday() >= this.dailyQuota) {
      return this.finish(request, {
        status: 'rejected',
        retryable: false,
        errorCode: 'quota_exceeded',
        errorMessage: `daily quota ${this.dailyQuota} exhausted`,
        attemptedAt,
      });
    }

    try {
      const outcome = await this.circuit.execute(
        () => this.doSend(request, validation.normalized as string),
        (error) => error instanceof ProviderError && error.countsTowardCircuit,
      );
      this.quotaUsed += 1;
      const result = this.finish(request, {
        status: outcome.status,
        retryable: false,
        providerMessageId: outcome.providerMessageId,
        costPaisa: outcome.costPaisa,
        attemptedAt,
      });
      if (outcome.providerMessageId !== undefined) {
        this.statusRecords.set(outcome.providerMessageId, {
          providerKey: this.key,
          providerMessageId: outcome.providerMessageId,
          status: outcome.status,
          updatedAt: attemptedAt,
        });
      }
      return result;
    } catch (error) {
      if (error instanceof CircuitOpenError) {
        return this.finish(request, {
          status: 'circuit_open',
          retryable: true,
          errorCode: 'circuit_open',
          errorMessage: error.message,
          attemptedAt,
        });
      }
      if (error instanceof ProviderError) {
        return this.finish(request, {
          status: error.retryable ? 'failed' : 'rejected',
          retryable: error.retryable,
          errorCode: error.code,
          errorMessage: error.message,
          attemptedAt,
        });
      }
      return this.finish(request, {
        status: 'failed',
        retryable: true,
        errorCode: 'provider_error',
        errorMessage: error instanceof Error ? error.message : String(error),
        attemptedAt,
      });
    }
  }

  async getStatus(providerMessageId: string): Promise<DeliveryStatus> {
    const fetched = await this.fetchStatus(providerMessageId);
    if (fetched !== undefined) {
      this.statusRecords.set(providerMessageId, fetched);
      return fetched;
    }
    const known = this.statusRecords.get(providerMessageId);
    if (known !== undefined) return known;
    return {
      providerKey: this.key,
      providerMessageId,
      status: 'unknown',
      detail: 'no record for this provider message id',
      updatedAt: new Date(this.now()).toISOString(),
    };
  }

  /** Record a DLR/webhook status update against a known message. */
  recordStatus(status: DeliveryStatus): void {
    this.statusRecords.set(status.providerMessageId, status);
  }

  getQuota(): Promise<ProviderQuota> {
    const used = this.quotaUsedToday();
    return Promise.resolve({
      providerKey: this.key,
      limit: this.dailyQuota,
      used,
      remaining: this.dailyQuota === null ? null : Math.max(0, this.dailyQuota - used),
      window: this.dailyQuota === null ? 'unlimited' : 'day',
      resetsAt:
        this.dailyQuota === null
          ? undefined
          : new Date(this.quotaDayStartMs + DAY_MS).toISOString(),
    });
  }

  async healthCheck(): Promise<ProviderHealth> {
    const circuitState = this.circuit.currentState();
    let detail: string;
    let pingOk = true;
    try {
      detail = await this.ping();
    } catch (error) {
      pingOk = false;
      detail = error instanceof Error ? error.message : String(error);
    }
    return {
      providerKey: this.key,
      channel: this.channel,
      healthy: pingOk && circuitState !== 'OPEN',
      mode: this.mode,
      circuitState,
      detail,
      checkedAt: new Date(this.now()).toISOString(),
    };
  }

  circuitSnapshot(): ReturnType<CircuitBreaker['snapshot']> {
    return this.circuit.snapshot();
  }

  private finish(
    request: DeliveryRequest,
    partial: Omit<DeliveryResult, 'providerKey' | 'channel'>,
  ): DeliveryResult {
    const result: DeliveryResult = {
      providerKey: this.key,
      channel: this.channel,
      ...partial,
    };
    if (request.idempotencyKey !== undefined && !result.retryable) {
      // Retryable outcomes (circuit open, rate limited, transient
      // failure) never completed at the provider, so the same key
      // must stay usable for the Day 8 failover / Day 9 retry.
      this.idempotentResults.set(request.idempotencyKey, result);
    }
    return result;
  }

  private tryAcquireRateSlot(): { allowed: boolean; retryAfterMs: number } {
    const now = this.now();
    if (now - this.windowStartMs >= MINUTE_MS) {
      this.windowStartMs = now;
      this.windowCount = 0;
    }
    if (this.windowCount >= this.rateLimitPerMinute) {
      return { allowed: false, retryAfterMs: this.windowStartMs + MINUTE_MS - now };
    }
    this.windowCount += 1;
    return { allowed: true, retryAfterMs: 0 };
  }

  private quotaUsedToday(): number {
    const now = this.now();
    if (now - this.quotaDayStartMs >= DAY_MS) {
      this.quotaDayStartMs = now;
      this.quotaUsed = 0;
    }
    return this.quotaUsed;
  }
}
