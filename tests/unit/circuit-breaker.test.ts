import {
  CircuitBreaker,
  CircuitOpenError,
} from '../../src/delivery/circuit-breaker/circuit-breaker';

function breakerWithClock(): { breaker: CircuitBreaker; advance: (ms: number) => void } {
  let now = 1_000_000;
  const breaker = new CircuitBreaker({
    failureThreshold: 5,
    windowMs: 60_000,
    openMs: 60_000,
    now: (): number => now,
  });
  return {
    breaker,
    advance: (ms: number): void => {
      now += ms;
    },
  };
}

const fail = (): Promise<never> => Promise.reject(new Error('provider down'));
const succeed = (): Promise<string> => Promise.resolve('ok');

describe('circuit breaker', () => {
  it('starts CLOSED and passes successes through', async () => {
    const { breaker } = breakerWithClock();
    await expect(breaker.execute(succeed)).resolves.toBe('ok');
    expect(breaker.currentState()).toBe('CLOSED');
    expect(breaker.snapshot().consecutiveFailures).toBe(0);
  });

  it('opens after 5 failures inside 60s (brief example threshold)', async () => {
    const { breaker, advance } = breakerWithClock();
    for (let i = 0; i < 5; i += 1) {
      await expect(breaker.execute(fail)).rejects.toThrow('provider down');
      advance(1000);
    }
    expect(breaker.currentState()).toBe('OPEN');
    expect(breaker.snapshot().failuresInWindow).toBe(5);
    expect(breaker.snapshot().probeAt).toBeDefined();
  });

  it('rejects fast while OPEN without calling the operation', async () => {
    const { breaker } = breakerWithClock();
    for (let i = 0; i < 5; i += 1) await expect(breaker.execute(fail)).rejects.toThrow();
    let called = false;
    await expect(
      breaker.execute(() => {
        called = true;
        return succeed();
      }),
    ).rejects.toBeInstanceOf(CircuitOpenError);
    expect(called).toBe(false);
  });

  it('failures older than the window do not count toward opening', async () => {
    const { breaker, advance } = breakerWithClock();
    for (let i = 0; i < 4; i += 1) await expect(breaker.execute(fail)).rejects.toThrow();
    advance(61_000);
    await expect(breaker.execute(fail)).rejects.toThrow();
    expect(breaker.currentState()).toBe('CLOSED');
    expect(breaker.snapshot().failuresInWindow).toBe(1);
  });

  it('moves to HALF_OPEN after the open period and closes on probe success', async () => {
    const { breaker, advance } = breakerWithClock();
    for (let i = 0; i < 5; i += 1) await expect(breaker.execute(fail)).rejects.toThrow();
    advance(60_000);
    expect(breaker.currentState()).toBe('HALF_OPEN');
    await expect(breaker.execute(succeed)).resolves.toBe('ok');
    expect(breaker.currentState()).toBe('CLOSED');
    expect(breaker.snapshot().failuresInWindow).toBe(0);
  });

  it('reopens immediately when the HALF_OPEN probe fails', async () => {
    const { breaker, advance } = breakerWithClock();
    for (let i = 0; i < 5; i += 1) await expect(breaker.execute(fail)).rejects.toThrow();
    advance(60_000);
    await expect(breaker.execute(fail)).rejects.toThrow('provider down');
    expect(breaker.currentState()).toBe('OPEN');
    advance(59_000);
    expect(breaker.currentState()).toBe('OPEN');
    advance(1000);
    expect(breaker.currentState()).toBe('HALF_OPEN');
  });

  it('allows only a single probe in HALF_OPEN', async () => {
    const { breaker, advance } = breakerWithClock();
    for (let i = 0; i < 5; i += 1) await expect(breaker.execute(fail)).rejects.toThrow();
    advance(60_000);
    let release: (value: string) => void = () => undefined;
    const probe = breaker.execute(
      () =>
        new Promise<string>((resolve) => {
          release = resolve;
        }),
    );
    await expect(breaker.execute(succeed)).rejects.toBeInstanceOf(CircuitOpenError);
    release('ok');
    await expect(probe).resolves.toBe('ok');
    expect(breaker.currentState()).toBe('CLOSED');
  });

  it('permanent errors do not count toward the circuit', async () => {
    const { breaker } = breakerWithClock();
    const permanent = (): Promise<never> => Promise.reject(new Error('bad recipient'));
    for (let i = 0; i < 10; i += 1) {
      await expect(breaker.execute(permanent, () => false)).rejects.toThrow('bad recipient');
    }
    expect(breaker.currentState()).toBe('CLOSED');
    expect(breaker.snapshot().failuresInWindow).toBe(0);
  });

  it('success resets the consecutive failure count', async () => {
    const { breaker } = breakerWithClock();
    await expect(breaker.execute(fail)).rejects.toThrow();
    await expect(breaker.execute(fail)).rejects.toThrow();
    await expect(breaker.execute(succeed)).resolves.toBe('ok');
    expect(breaker.snapshot().consecutiveFailures).toBe(0);
  });
});
