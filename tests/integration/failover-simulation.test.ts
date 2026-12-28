/**
 * Day 8 failover simulation tests: real Day 7 providers against
 * mock transports scripted to fail, so provider failover
 * (MSG91 -> Twilio, FCM -> APNS), channel failover, fan-out,
 * circuit-open skipping, DND non-bypass, idempotency through
 * failover and ack callback folding are exercised offline.
 * No live provider was contacted.
 */
import {
  ApnsPushProvider,
  EmailProvider,
  FcmPushProvider,
  MockHttpTransport,
  Msg91SmsProvider,
  ProviderRegistry,
  TwilioSmsProvider,
  classifyApnsError,
} from '../../src/delivery/providers/index';
import { FailoverEngine, shouldFailOver } from '../../src/notifications/routing/failover-engine';
import type { DeliveryResult } from '../../src/delivery/providers/types';

const PHONE = '+919876543210';
const FCM_TOKEN = 'fcm-token-abcdefghijklmnopqrstuvwxyz0123456789';
const APNS_TOKEN = 'a'.repeat(64);

function smsRegistry(
  msg91Transport: MockHttpTransport,
  twilioTransport: MockHttpTransport,
  msg91Options: ConstructorParameters<typeof Msg91SmsProvider>[0] = {},
): ProviderRegistry {
  return new ProviderRegistry()
    .register(new Msg91SmsProvider({ transport: msg91Transport.transport, ...msg91Options }))
    .register(new TwilioSmsProvider({ transport: twilioTransport.transport }));
}

const twilioOk = (): MockHttpTransport =>
  new MockHttpTransport(() => ({
    status: 201,
    body: JSON.stringify({ sid: 'SM123', status: 'queued' }),
  }));

describe('provider failover simulation (Day 8)', () => {
  it('MSG91 transient failure fails over to Twilio with the same channel key', async () => {
    const msg91 = new MockHttpTransport(() => ({ status: 500, body: 'down' }));
    const twilio = twilioOk();
    const engine = new FailoverEngine(smsRegistry(msg91, twilio));
    const result = await engine.deliver({
      notificationId: 'n1',
      eventType: 'RISK-001',
      urgency: 'CRITICAL',
      targets: [{ channel: 'sms', recipient: PHONE, body: 'Margin call' }],
      idempotencyKey: 'key-1',
    });
    expect(result.overallStatus).toBe('accepted');
    const sms = result.channels[0];
    expect(sms?.providerUsed).toBe('twilio');
    expect(sms?.failoverCount).toBe(1);
    expect(sms?.attempts.map((a) => a.providerKey)).toEqual(['msg91', 'twilio']);
    expect(msg91.requests).toHaveLength(1);
    expect(twilio.requests).toHaveLength(1);
  });

  it('FCM unavailable fails over to APNS using the APNS device token', async () => {
    const fcm = new MockHttpTransport(() => ({
      status: 503,
      body: JSON.stringify({ error: { status: 'UNAVAILABLE', message: 'try later' } }),
    }));
    const apns = new MockHttpTransport(() => ({
      status: 200,
      body: JSON.stringify({ apnsId: 'apns-1' }),
    }));
    const registry = new ProviderRegistry()
      .register(new FcmPushProvider({ transport: fcm.transport }))
      .register(new ApnsPushProvider({ transport: apns.transport }));
    const engine = new FailoverEngine(registry);
    const result = await engine.deliver({
      notificationId: 'n2',
      urgency: 'HIGH',
      targets: [
        {
          channel: 'push',
          recipient: FCM_TOKEN,
          recipientsByProvider: { apns: APNS_TOKEN },
          title: 'Alert',
          body: 'Price alert',
        },
      ],
      idempotencyKey: 'key-2',
    });
    expect(result.channels[0]?.providerUsed).toBe('apns');
    expect(apns.requests[0]?.url).toContain(`/3/device/${APNS_TOKEN}`);
    expect(apns.requests[0]?.headers['apns-topic']).toBe('com.wealthbridge.app');
  });

  it('permanent FCM UNREGISTERED does not fail over', async () => {
    const fcm = new MockHttpTransport(() => ({
      status: 404,
      body: JSON.stringify({ error: { status: 'UNREGISTERED', message: 'dead token' } }),
    }));
    const apns = new MockHttpTransport(() => ({ status: 200, body: '{}' }));
    const registry = new ProviderRegistry()
      .register(new FcmPushProvider({ transport: fcm.transport }))
      .register(new ApnsPushProvider({ transport: apns.transport }));
    const engine = new FailoverEngine(registry);
    const result = await engine.deliver({
      notificationId: 'n3',
      urgency: 'HIGH',
      targets: [
        {
          channel: 'push',
          recipient: FCM_TOKEN,
          recipientsByProvider: { apns: APNS_TOKEN },
          body: 'x',
        },
      ],
      idempotencyKey: 'key-3',
    });
    expect(result.channels[0]?.status).toBe('rejected');
    expect(result.channels[0]?.attempts).toHaveLength(1);
    expect(apns.requests).toHaveLength(0);
  });

  it('DND block never fails over to another SMS provider', async () => {
    const msg91 = new MockHttpTransport(() => ({ status: 200, body: '{}' }));
    const twilio = twilioOk();
    const registry = smsRegistry(msg91, twilio, {
      smsGuard: async () => ({ allowed: false, reason: 'dnd_blocked' }),
    });
    const engine = new FailoverEngine(registry);
    const result = await engine.deliver({
      notificationId: 'n4',
      eventType: 'SIPX-005',
      urgency: 'LOW',
      targets: [{ channel: 'sms', recipient: PHONE, body: 'promo' }],
      idempotencyKey: 'key-4',
    });
    expect(result.channels[0]?.status).toBe('rejected');
    expect(result.channels[0]?.attempts[0]?.errorCode).toBe('dnd_blocked');
    expect(twilio.requests).toHaveLength(0);
  });

  it('quota exhaustion fails over even though the result is not retryable', async () => {
    const msg91 = new MockHttpTransport(() => ({ status: 200, body: '{}' }));
    const twilio = twilioOk();
    const engine = new FailoverEngine(
      smsRegistry(msg91, twilio, { dailyQuota: 0 }),
    );
    const result = await engine.deliver({
      notificationId: 'n5',
      urgency: 'HIGH',
      targets: [{ channel: 'sms', recipient: PHONE, body: 'x' }],
      idempotencyKey: 'key-5',
    });
    expect(result.channels[0]?.attempts[0]?.errorCode).toBe('quota_exceeded');
    expect(result.channels[0]?.providerUsed).toBe('twilio');
  });

  it('open circuit skips MSG91 wire call and fails over immediately', async () => {
    const msg91 = new MockHttpTransport(() => ({ status: 500, body: 'down' }));
    const twilio = twilioOk();
    const engine = new FailoverEngine(
      smsRegistry(msg91, twilio, {
        circuitBreaker: { failureThreshold: 2, windowMs: 60_000, openMs: 60_000 },
      }),
    );
    for (const id of ['n6a', 'n6b', 'n6c']) {
      const result = await engine.deliver({
        notificationId: id,
        urgency: 'HIGH',
        targets: [{ channel: 'sms', recipient: PHONE, body: 'x' }],
        idempotencyKey: `key-${id}`,
      });
      expect(result.channels[0]?.providerUsed).toBe('twilio');
    }
    // Third send never reached MSG91: circuit was OPEN after two failures.
    expect(msg91.requests).toHaveLength(2);
    expect(twilio.requests).toHaveLength(3);
  });
});

describe('channel fan-out and failover (Day 8)', () => {
  it('CRITICAL fans out to every channel; call recorded as no_provider', async () => {
    const registry = smsRegistry(
      new MockHttpTransport(() => ({
        status: 200,
        body: JSON.stringify({ type: 'success', message: 'req-9' }),
      })),
      twilioOk(),
    ).register(new FcmPushProvider());
    const engine = new FailoverEngine(registry);
    const result = await engine.deliver({
      notificationId: 'n7',
      eventType: 'RISK-001',
      urgency: 'CRITICAL',
      regulatoryMandatory: true,
      targets: [
        { channel: 'sms', recipient: PHONE, body: 'Margin call' },
        { channel: 'push', recipient: FCM_TOKEN, body: 'Margin call' },
        { channel: 'call', recipient: PHONE, body: 'Margin call' },
      ],
      idempotencyKey: 'key-7',
    });
    expect(result.mode).toBe('fanout');
    expect(result.channels).toHaveLength(3);
    expect(result.channels.find((c) => c.channel === 'call')?.status).toBe('no_provider');
    expect(result.channels.find((c) => c.channel === 'sms')?.status).toBe('accepted');
    expect(result.overallStatus).toBe('partial');
  });

  it('non-urgent channel failover: push fails, email accepts, rest skipped', async () => {
    const fcm = new MockHttpTransport(() => ({
      status: 503,
      body: JSON.stringify({ error: { status: 'UNAVAILABLE', message: 'down' } }),
    }));
    const registry = new ProviderRegistry()
      .register(new FcmPushProvider({ transport: fcm.transport }))
      .register(new EmailProvider());
    const engine = new FailoverEngine(registry);
    const result = await engine.deliver({
      notificationId: 'n8',
      urgency: 'MEDIUM',
      engagement: { push: 0.99, email: 0.1 },
      targets: [
        { channel: 'push', recipient: FCM_TOKEN, body: 'Digest' },
        { channel: 'email', recipient: 'user@example.com', subject: 'Digest', body: 'Digest' },
      ],
      idempotencyKey: 'key-8',
    });
    expect(result.mode).toBe('first_success');
    expect(result.channels[0]?.channel).toBe('push');
    expect(result.channels[0]?.status).toBe('failed');
    expect(result.channels[1]?.channel).toBe('email');
    expect(result.channels[1]?.status).toBe('accepted');
    expect(result.overallStatus).toBe('accepted');
  });

  it('idempotent replay sends nothing twice; all-failed stays retryable', async () => {
    const msg91 = new MockHttpTransport(() => ({ status: 500, body: 'down' }));
    let twilioDown = true;
    const twilio = new MockHttpTransport(() =>
      twilioDown
        ? { status: 500, body: 'down' }
        : { status: 201, body: JSON.stringify({ sid: 'SM9', status: 'queued' }) },
    );
    const engine = new FailoverEngine(smsRegistry(msg91, twilio));
    const request = {
      notificationId: 'n9',
      urgency: 'HIGH' as const,
      targets: [{ channel: 'sms' as const, recipient: PHONE, body: 'x' }],
      idempotencyKey: 'key-9',
    };
    const first = await engine.deliver(request);
    expect(first.overallStatus).toBe('failed');

    twilioDown = false;
    const retried = await engine.deliver(request);
    expect(retried.overallStatus).toBe('accepted');
    expect(retried.replayed).toBe(false);

    const replay = await engine.deliver(request);
    expect(replay.replayed).toBe(true);
    expect(replay.overallStatus).toBe('accepted');
    // MSG91: first pass + retry pass; replay added no wire calls.
    expect(msg91.requests).toHaveLength(2);
    expect(twilio.requests).toHaveLength(2);
  });
});

describe('ack tracking through callbacks (Day 8)', () => {
  it('delivered callback acks the channel; late callbacks conflict, not regress', async () => {
    const engine = new FailoverEngine(
      smsRegistry(
        new MockHttpTransport(() => ({
          status: 200,
          body: JSON.stringify({ type: 'success', message: 'req-ack' }),
        })),
        twilioOk(),
      ),
    );
    await engine.deliver({
      notificationId: 'n10',
      urgency: 'HIGH',
      targets: [{ channel: 'sms', recipient: PHONE, body: 'x' }],
      idempotencyKey: 'key-10',
    });
    const delivered = engine.ackTracker.applyCallback({
      providerKey: 'msg91',
      providerMessageId: 'req-ack',
      status: 'delivered',
      updatedAt: '2026-12-28T10:00:05.000Z',
    });
    expect(delivered).toEqual({ matched: true, applied: true, reason: 'advanced to delivered' });

    const lateSent = engine.ackTracker.applyCallback({
      providerKey: 'msg91',
      providerMessageId: 'req-ack',
      status: 'sent',
      updatedAt: '2026-12-28T10:00:06.000Z',
    });
    expect(lateSent.applied).toBe(false);

    const lateFailed = engine.ackTracker.applyCallback({
      providerKey: 'msg91',
      providerMessageId: 'req-ack',
      status: 'failed',
      updatedAt: '2026-12-28T10:00:07.000Z',
    });
    expect(lateFailed.applied).toBe(false);

    const ack = engine.ackTracker.getNotification('n10');
    expect(ack?.overallStatus).toBe('delivered');
    expect(ack?.ackedChannels).toEqual(['sms']);
    expect(ack?.channels[0]?.conflicts).toHaveLength(2);
    expect(ack?.channels[0]?.deliveredAt).toBe('2026-12-28T10:00:05.000Z');

    const orphan = engine.ackTracker.applyCallback({
      providerKey: 'msg91',
      providerMessageId: 'unknown-id',
      status: 'delivered',
      updatedAt: '2026-12-28T10:00:08.000Z',
    });
    expect(orphan.matched).toBe(false);
  });

  it('APNS error classification and failover predicate', () => {
    expect(classifyApnsError(410, { reason: 'Unregistered' }).retryable).toBe(false);
    expect(classifyApnsError(400, { reason: 'BadDeviceToken' }).countsTowardCircuit).toBe(false);
    expect(classifyApnsError(503, { reason: 'ServiceUnavailable' }).retryable).toBe(true);
    expect(classifyApnsError(429, { reason: 'TooManyRequests' }).retryable).toBe(true);

    const base: DeliveryResult = {
      providerKey: 'msg91',
      channel: 'sms',
      status: 'rejected',
      retryable: false,
      attemptedAt: '2026-12-28T10:00:00.000Z',
    };
    expect(shouldFailOver({ ...base, errorCode: 'dnd_blocked', retryable: true })).toBe(false);
    expect(shouldFailOver({ ...base, errorCode: 'quota_exceeded' })).toBe(true);
    expect(shouldFailOver({ ...base, status: 'accepted' })).toBe(false);
  });
});
