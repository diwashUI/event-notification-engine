/**
 * Circuit breaker for delivery providers (brief Day 7, Part A):
 * CLOSED / OPEN / HALF_OPEN states (matching the Day 2
 * `circuit_state` enum). Brief example thresholds: 5 failures in
 * 60s opens the circuit, 60s OPEN period, then a single test
 * request in HALF_OPEN decides whether to close again.
 *
 * Only failures the caller marks as counting toward the circuit are
 * recorded (provider 5xx / 429 / network errors). Permanent
 * recipient errors (invalid number, unregistered push token) must
 * not trip the breaker: they say nothing about provider health.
 *
 * State is in-process. Production would persist state per provider
 * in the `delivery_providers` table (circuit_breaker_state,
 * consecutive_failures) so every worker shares one view; the
 * snapshot() shape mirrors those columns. No database runs on the
 * dev VM, so that persistence is documented, not faked.
 */

export type CircuitState = 'CLOSED' | 'OPEN' | 'HALF_OPEN';

export interface CircuitBreakerOptions {
  /** Failures inside the window that open the circuit. Default 5. */
  failureThreshold?: number;
  /** Sliding failure-count window in ms. Default 60_000. */
  windowMs?: number;
  /** How long the circuit stays OPEN before a probe. Default 60_000. */
  openMs?: number;
  /** Injectable clock for tests. */
  now?: () => number;
}

export interface CircuitSnapshot {
  state: CircuitState;
  failuresInWindow: number;
  consecutiveFailures: number;
  openedAt: string | undefined;
  /** Earliest time a HALF_OPEN probe may run, when OPEN. */
  probeAt: string | undefined;
}

export class CircuitOpenError extends Error {
  readonly retryAfterMs: number;
  constructor(retryAfterMs: number) {
    super(`Circuit is OPEN, retry after ${retryAfterMs}ms`);
    this.name = 'CircuitOpenError';
    this.retryAfterMs = retryAfterMs;
  }
}

export class CircuitBreaker {
  private readonly failureThreshold: number;
  private readonly windowMs: number;
  private readonly openMs: number;
  private readonly now: () => number;

  private state: CircuitState = 'CLOSED';
  private failureTimes: number[] = [];
  private consecutiveFailures = 0;
  private openedAtMs: number | undefined;
  private probeInFlight = false;

  constructor(options: CircuitBreakerOptions = {}) {
    this.failureThreshold = options.failureThreshold ?? 5;
    this.windowMs = options.windowMs ?? 60_000;
    this.openMs = options.openMs ?? 60_000;
    this.now = options.now ?? ((): number => Date.now());
  }

  /**
   * Run `operation` if the circuit allows it. `countsTowardCircuit`
   * classifies a thrown error: return false for permanent errors
   * that must not affect breaker state.
   */
  async execute<T>(
    operation: () => Promise<T>,
    countsTowardCircuit: (error: unknown) => boolean = () => true,
  ): Promise<T> {
    this.refreshState();
    if (this.state === 'OPEN') {
      throw new CircuitOpenError(this.retryAfterMs());
    }
    if (this.state === 'HALF_OPEN') {
      if (this.probeInFlight) {
        // Brief: a single test request in HALF_OPEN; the rest wait.
        throw new CircuitOpenError(this.openMs);
      }
      this.probeInFlight = true;
    }
    try {
      const result = await operation();
      this.recordSuccess();
      return result;
    } catch (error) {
      if (countsTowardCircuit(error)) {
        this.recordFailure();
      } else if (this.state === 'HALF_OPEN') {
        // A permanent error still proves the provider responded.
        this.recordSuccess();
      }
      throw error;
    } finally {
      this.probeInFlight = false;
    }
  }

  /** Current state, applying the OPEN -> HALF_OPEN time transition. */
  currentState(): CircuitState {
    this.refreshState();
    return this.state;
  }

  snapshot(): CircuitSnapshot {
    this.refreshState();
    this.pruneWindow();
    return {
      state: this.state,
      failuresInWindow: this.failureTimes.length,
      consecutiveFailures: this.consecutiveFailures,
      openedAt: this.openedAtMs === undefined ? undefined : new Date(this.openedAtMs).toISOString(),
      probeAt:
        this.state === 'OPEN' && this.openedAtMs !== undefined
          ? new Date(this.openedAtMs + this.openMs).toISOString()
          : undefined,
    };
  }

  reset(): void {
    this.state = 'CLOSED';
    this.failureTimes = [];
    this.consecutiveFailures = 0;
    this.openedAtMs = undefined;
    this.probeInFlight = false;
  }

  private refreshState(): void {
    if (
      this.state === 'OPEN' &&
      this.openedAtMs !== undefined &&
      this.now() - this.openedAtMs >= this.openMs
    ) {
      this.state = 'HALF_OPEN';
    }
  }

  private retryAfterMs(): number {
    if (this.openedAtMs === undefined) return this.openMs;
    return Math.max(0, this.openMs - (this.now() - this.openedAtMs));
  }

  private pruneWindow(): void {
    const cutoff = this.now() - this.windowMs;
    this.failureTimes = this.failureTimes.filter((t) => t > cutoff);
  }

  private recordSuccess(): void {
    this.consecutiveFailures = 0;
    if (this.state === 'HALF_OPEN') {
      this.state = 'CLOSED';
      this.failureTimes = [];
      this.openedAtMs = undefined;
    }
  }

  private recordFailure(): void {
    const now = this.now();
    this.consecutiveFailures += 1;
    if (this.state === 'HALF_OPEN') {
      // Probe failed: straight back to OPEN for another period.
      this.state = 'OPEN';
      this.openedAtMs = now;
      this.failureTimes = [now];
      return;
    }
    this.failureTimes.push(now);
    this.pruneWindow();
    if (this.failureTimes.length >= this.failureThreshold) {
      this.state = 'OPEN';
      this.openedAtMs = now;
    }
  }
}
