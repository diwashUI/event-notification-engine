/**
 * In-app provider (brief Day 7): Socket.io shape.
 *
 * Socket.io is not installed on the dev VM, so instead of adding a
 * dependency that could only run mocked here, this provider talks
 * to an InAppEmitter interface mirroring the Socket.io server
 * surface it needs: emit to a per-user room (`user:<id>`) and
 * check whether that room has a live socket. The real wiring is
 * one adapter: `io.to('user:' + id).emit('notification', payload)`
 * with connectedness from the adapter's room map. Default is an
 * in-process fake tracking connected users and emitted events.
 * Recorded honestly in docs/delivery-providers.md; no Socket.io
 * server has run.
 *
 * Offline users: the notification is still accepted (it belongs in
 * the persisted in-app inbox the client fetches on reconnect);
 * status distinguishes delivered-now from accepted-for-inbox.
 * Persisting that inbox is not Day 7 scope.
 */
import {
  BaseDeliveryProvider,
  type CircuitBreakerOptions,
  type ProviderSendOutcome,
} from './base-provider';
import type { DeliveryRequest, ProviderMode, RecipientValidation } from './types';

export interface InAppPayload {
  notificationId: string;
  title: string;
  body: string;
  eventType?: string | undefined;
}

/** The slice of a Socket.io server this provider needs. */
export interface InAppEmitter {
  /** Emit to the user's room; resolves true if a socket received it. */
  emitToUser(userId: string, event: string, payload: InAppPayload): Promise<boolean>;
  isConnected(userId: string): boolean;
}

/** In-process fake Socket.io server for tests and local runs. */
export class InMemoryInAppEmitter implements InAppEmitter {
  readonly emitted: { userId: string; event: string; payload: InAppPayload }[] = [];
  private readonly connected = new Set<string>();

  connect(userId: string): void {
    this.connected.add(userId);
  }

  disconnect(userId: string): void {
    this.connected.delete(userId);
  }

  isConnected(userId: string): boolean {
    return this.connected.has(userId);
  }

  emitToUser(userId: string, event: string, payload: InAppPayload): Promise<boolean> {
    if (!this.connected.has(userId)) return Promise.resolve(false);
    this.emitted.push({ userId, event, payload });
    return Promise.resolve(true);
  }
}

export interface InAppOptions {
  emitter?: InAppEmitter | undefined;
  rateLimitPerMinute?: number | undefined;
  now?: (() => number) | undefined;
  /** Per-provider circuit thresholds (Day 8); defaults labelled in docs. */
  circuitBreaker?: CircuitBreakerOptions | undefined;
}

let mockSequence = 0;

export class InAppProvider extends BaseDeliveryProvider {
  readonly key = 'in-app-socket';
  readonly channel = 'in_app' as const;
  readonly displayName = 'In-app (Socket.io shape)';
  readonly mode: ProviderMode;

  private readonly emitter: InAppEmitter;

  constructor(options: InAppOptions = {}) {
    super(1, {
      rateLimitPerMinute: options.rateLimitPerMinute ?? 6000,
      dailyQuota: null, // own infrastructure, no provider quota
      now: options.now,
      circuitBreaker: {
        failureThreshold: 20,
        windowMs: 60_000,
        openMs: 30_000,
        ...options.circuitBreaker,
      },
    });
    this.emitter = options.emitter ?? new InMemoryInAppEmitter();
    this.mode = this.emitter instanceof InMemoryInAppEmitter ? 'mock' : 'live';
  }

  validateRecipient(recipient: string): RecipientValidation {
    const normalized = recipient.trim();
    if (normalized === '' || normalized.length > 128 || /\s/.test(normalized)) {
      return { valid: false, reason: 'in-app recipient must be a user id without spaces' };
    }
    return { valid: true, normalized };
  }

  protected async doSend(
    request: DeliveryRequest,
    normalizedRecipient: string,
  ): Promise<ProviderSendOutcome> {
    const deliveredNow = await this.emitter.emitToUser(normalizedRecipient, 'notification', {
      notificationId: request.notificationId,
      title: request.title ?? 'WealthBridge alert',
      body: request.body,
      eventType: request.eventType,
    });
    mockSequence += 1;
    return {
      status: deliveredNow ? 'delivered' : 'accepted',
      providerMessageId: `inapp-${request.notificationId}-${mockSequence}`,
    };
  }

  protected override ping(): Promise<string> {
    return Promise.resolve(
      this.mode === 'mock' ? 'in-memory emitter, no Socket.io server running' : 'emitter wired',
    );
  }
}
