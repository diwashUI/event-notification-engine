/**
 * Day 7 provider pipeline tests: rate limiting, quota, circuit
 * breaker behaviour at provider level, idempotency and the
 * channel registry, all against in-process mock transports.
 */
import {
  Msg91SmsProvider,
  createDefaultRegistry,
  MockHttpTransport,
  type DeliveryRequest,
} from '../../src/delivery/providers/index';

const PHONE = '+919876543210';

function request(overrides: Partial<DeliveryRequest> = {}): DeliveryRequest {
  return {
    notificationId: 'notif-1',
    recipient: PHONE,
    body: 'Margin call: add funds now.',
    eventType: 'RISK-001',
    ...overrides,
  };
}

describe('provider pipeline: rate limit, quota, circuit, idempotency', () => {
  it('rate limits per provider per minute and recovers next window', async () => {
    let now = 1_000_000;
    const provider = new Msg91SmsProvider({
      rateLimitPerMinute: 2,
      now: (): number => now,
    });
    expect((await provider.send(request())).status).toBe('accepted');
    expect((await provider.send(request())).status).toBe('accepted');
    const limited = await provider.send(request());
    expect(limited.status).toBe('rate_limited');
    expect(limited.retryable).toBe(true);
    now += 60_000;
    expect((await provider.send(request())).status).toBe('accepted');
  });

  it('tracks daily quota and rejects once exhausted', async () => {
    const provider = new Msg91SmsProvider({ dailyQuota: 2 });
    await provider.send(request());
    await provider.send(request());
    const quota = await provider.getQuota();
    expect(quota).toMatchObject({ limit: 2, used: 2, remaining: 0, window: 'day' });
    const over = await provider.send(request());
    expect(over.status).toBe('rejected');
    expect(over.errorCode).toBe('quota_exceeded');
  });

  it('opens the circuit after repeated provider failures and fails fast', async () => {
    const mock = new MockHttpTransport(() => ({ status: 500, body: 'down' }));
    const provider = new Msg91SmsProvider({ transport: mock.transport });
    for (let i = 0; i < 5; i += 1) {
      expect((await provider.send(request())).status).toBe('failed');
    }
    const fast = await provider.send(request());
    expect(fast.status).toBe('circuit_open');
    expect(fast.retryable).toBe(true);
    expect(mock.requests).toHaveLength(5); // sixth never reached provider
    const health = await provider.healthCheck();
    expect(health.healthy).toBe(false);
    expect(health.circuitState).toBe('OPEN');
  });

  it('half-open probe success closes the circuit at provider level', async () => {
    let now = 1_000_000;
    const mock = new MockHttpTransport(() => ({ status: 500, body: 'down' }));
    const provider = new Msg91SmsProvider({ transport: mock.transport, now: (): number => now });
    for (let i = 0; i < 5; i += 1) await provider.send(request());
    expect((await provider.send(request())).status).toBe('circuit_open');
    now += 60_000;
    mock.setHandler(() => ({
      status: 200,
      body: JSON.stringify({ type: 'success', message: 'req-back' }),
    }));
    const probe = await provider.send(request());
    expect(probe.status).toBe('accepted');
    const health = await provider.healthCheck();
    expect(health.circuitState).toBe('CLOSED');
    expect(health.healthy).toBe(true);
  });

  it('permanent rejections never open the circuit', async () => {
    const mock = new MockHttpTransport(() => ({
      status: 200,
      body: JSON.stringify({ type: 'error', message: 'bad sender' }),
    }));
    const provider = new Msg91SmsProvider({ transport: mock.transport });
    for (let i = 0; i < 8; i += 1) {
      expect((await provider.send(request())).status).toBe('rejected');
    }
    expect((await provider.healthCheck()).circuitState).toBe('CLOSED');
  });

  it('same idempotency key returns the first result without a second call', async () => {
    const mock = new MockHttpTransport(() => ({
      status: 200,
      body: JSON.stringify({ type: 'success', message: 'req-once' }),
    }));
    const provider = new Msg91SmsProvider({ transport: mock.transport });
    const first = await provider.send(request({ idempotencyKey: 'key-1' }));
    const second = await provider.send(request({ idempotencyKey: 'key-1' }));
    expect(second.providerMessageId).toBe(first.providerMessageId);
    expect(mock.requests).toHaveLength(1);
  });
});

describe('provider registry', () => {
  it('maps every channel, SMS in MSG91 -> Twilio failover order', () => {
    const registry = createDefaultRegistry({});
    expect(registry.channels().sort()).toEqual(
      ['email', 'in_app', 'push', 'sms', 'whatsapp'].sort(),
    );
    expect(registry.forChannel('sms').map((p) => p.key)).toEqual(['msg91', 'twilio']);
    expect(registry.primary('sms')?.key).toBe('msg91');
    expect(registry.primary('push')?.key).toBe('fcm');
    expect(registry.forChannel('push').map((p) => p.key)).toEqual(['fcm', 'apns']);
    expect(registry.primary('email')?.key).toBe('email-smtp');
    expect(registry.primary('whatsapp')?.key).toBe('whatsapp-cloud');
    expect(registry.primary('in_app')?.key).toBe('in-app-socket');
  });

  it('defaults every provider to mock mode with empty env', async () => {
    const registry = createDefaultRegistry({});
    expect(registry.all().every((p) => p.mode === 'mock')).toBe(true);
    const health = await registry.healthCheckAll();
    expect(health).toHaveLength(7); // APNS added Day 8
    expect(health.every((h) => h.healthy)).toBe(true);
    expect(health.every((h) => h.detail.includes('mock') || h.detail.includes('in-memory'))).toBe(
      true,
    );
  });

  it('env credentials switch HTTP providers to sandbox mode', () => {
    const registry = createDefaultRegistry({
      MSG91_AUTH_KEY: 'k',
      TWILIO_ACCOUNT_SID: 'AC',
      TWILIO_AUTH_TOKEN: 't',
      FCM_PROJECT_ID: 'p',
      FCM_ACCESS_TOKEN: 'tok',
      WHATSAPP_ACCESS_TOKEN: 'tok',
      WHATSAPP_PHONE_NUMBER_ID: '123',
    });
    const modes = Object.fromEntries(registry.all().map((p) => [p.key, p.mode]));
    expect(modes.msg91).toBe('sandbox');
    expect(modes.twilio).toBe('sandbox');
    expect(modes.fcm).toBe('sandbox');
    expect(modes['whatsapp-cloud']).toBe('sandbox');
    // Email stays mock until a Nodemailer transporter is injected.
    expect(modes['email-smtp']).toBe('mock');
  });
});
