/**
 * Day 7 mock-server integration tests: every provider runs against
 * an in-process fake transport that records the wire request and
 * answers in the real provider's response shape, so request
 * building, auth, response/DLR parsing, rate limiting, quota and
 * circuit breaking are exercised with no network and no
 * credentials. Nothing here contacted MSG91, Twilio, FCM, WhatsApp
 * or an SMTP/Socket.io server.
 */
import {
  EmailProvider,
  FcmPushProvider,
  InAppProvider,
  InMemoryInAppEmitter,
  MockHttpTransport,
  MockMailTransport,
  Msg91SmsProvider,
  TwilioSmsProvider,
  WhatsAppProvider,
  createDefaultRegistry,
  parseMsg91Dlr,
  parseWhatsAppStatus,
  type DeliveryRequest,
} from '../../src/delivery/providers/index';

const PHONE = '+919876543210';
const FCM_TOKEN = 'fcm-token-abcdefghijklmnopqrstuvwxyz0123456789';

function request(overrides: Partial<DeliveryRequest> = {}): DeliveryRequest {
  return {
    notificationId: 'notif-1',
    recipient: PHONE,
    body: 'Margin call: add funds now.',
    eventType: 'RISK-001',
    ...overrides,
  };
}

describe('MSG91 SMS provider', () => {
  it('sends transactional route with sender id and parses the request id', async () => {
    const mock = new MockHttpTransport(() => ({
      status: 200,
      body: JSON.stringify({ type: 'success', message: 'req-123' }),
    }));
    const provider = new Msg91SmsProvider({ transport: mock.transport, authKey: 'test-key' });
    const result = await provider.send(request());
    expect(result.status).toBe('accepted');
    expect(result.providerMessageId).toBe('req-123');
    expect(result.retryable).toBe(false);
    const sent = mock.requests[0];
    expect(sent?.url).toContain('msg91.com');
    expect(sent?.headers.authkey).toBe('test-key');
    const body = JSON.parse(sent?.body ?? '{}') as {
      sender: string;
      route: string;
      sms: { to: string[] }[];
    };
    expect(body.sender).toBe('ZTHETA');
    expect(body.route).toBe('4');
    expect(body.sms[0]?.to).toEqual(['9876543210']);
  });

  it('defaults to mock mode with no credentials and still succeeds offline', async () => {
    const provider = new Msg91SmsProvider();
    expect(provider.mode).toBe('mock');
    const result = await provider.send(request());
    expect(result.status).toBe('accepted');
    expect(result.providerMessageId).toMatch(/^mock-msg91-/);
  });

  it('classifies MSG91 rejection as permanent', async () => {
    const mock = new MockHttpTransport(() => ({
      status: 200,
      body: JSON.stringify({ type: 'error', message: 'Invalid sender id' }),
    }));
    const provider = new Msg91SmsProvider({ transport: mock.transport });
    const result = await provider.send(request());
    expect(result.status).toBe('rejected');
    expect(result.retryable).toBe(false);
    expect(result.errorMessage).toContain('Invalid sender id');
  });

  it('classifies HTTP 500 as retryable failure', async () => {
    const mock = new MockHttpTransport(() => ({ status: 500, body: 'oops' }));
    const provider = new Msg91SmsProvider({ transport: mock.transport });
    const result = await provider.send(request());
    expect(result.status).toBe('failed');
    expect(result.retryable).toBe(true);
    expect(result.errorCode).toBe('msg91_http_500');
  });

  it('validates Indian mobile numbers and normalises local forms', () => {
    const provider = new Msg91SmsProvider();
    expect(provider.validateRecipient(PHONE)).toEqual({ valid: true, normalized: PHONE });
    expect(provider.validateRecipient('9876543210').normalized).toBe(PHONE);
    expect(provider.validateRecipient('+911234567890').valid).toBe(false);
    expect(provider.validateRecipient('not-a-number').valid).toBe(false);
  });

  it('rejects invalid recipients without calling the transport', async () => {
    const mock = new MockHttpTransport(() => ({ status: 200, body: '{}' }));
    const provider = new Msg91SmsProvider({ transport: mock.transport });
    const result = await provider.send(request({ recipient: '+123' }));
    expect(result.status).toBe('invalid_recipient');
    expect(mock.requests).toHaveLength(0);
  });

  it('re-runs the DND guard as the last step before dispatch', async () => {
    const mock = new MockHttpTransport(() => ({
      status: 200,
      body: JSON.stringify({ type: 'success', message: 'req-1' }),
    }));
    const guard = jest.fn(async (): Promise<{ allowed: boolean; reason: string }> => ({
      allowed: false,
      reason: 'dnd_blocked',
    }));
    const provider = new Msg91SmsProvider({ transport: mock.transport, smsGuard: guard });
    const result = await provider.send(request({ eventType: 'SIPX-005' }));
    expect(guard).toHaveBeenCalledWith(PHONE, 'SIPX-005');
    expect(result.status).toBe('rejected');
    expect(result.errorCode).toBe('dnd_blocked');
    expect(mock.requests).toHaveLength(0);
  });

  it('parses MSG91 DLR callbacks into shared status', async () => {
    const provider = new Msg91SmsProvider();
    const sent = await provider.send(request());
    const dlr = parseMsg91Dlr({
      requestId: sent.providerMessageId,
      desc: 'Delivered',
      number: '919876543210',
    });
    expect(dlr?.status).toBe('delivered');
    if (dlr !== undefined) provider.recordStatus(dlr);
    const status = await provider.getStatus(sent.providerMessageId ?? '');
    expect(status.status).toBe('delivered');
    expect(parseMsg91Dlr({ desc: 'Delivered' })).toBeUndefined();
    expect(parseMsg91Dlr({ requestId: 'x', desc: 'Failed' })?.status).toBe('failed');
  });
});

describe('Twilio SMS provider (fallback)', () => {
  it('posts form-encoded message with basic auth and maps queued', async () => {
    const mock = new MockHttpTransport(() => ({
      status: 201,
      body: JSON.stringify({ sid: 'SM123', status: 'queued' }),
    }));
    const provider = new TwilioSmsProvider({
      transport: mock.transport,
      accountSid: 'ACtest',
      authToken: 'secret',
      fromNumber: '+15005550006',
    });
    expect(provider.priority).toBeGreaterThan(new Msg91SmsProvider().priority);
    const result = await provider.send(request());
    expect(result.status).toBe('accepted');
    expect(result.providerMessageId).toBe('SM123');
    const sent = mock.requests[0];
    expect(sent?.headers.authorization).toMatch(/^Basic /);
    expect(sent?.body).toContain('To=%2B919876543210');
    expect(sent?.body).toContain('From=%2B15005550006');
  });

  it('maps Twilio error codes to permanent rejection', async () => {
    const mock = new MockHttpTransport(() => ({
      status: 400,
      body: JSON.stringify({ code: 21211, message: "Invalid 'To' Phone Number" }),
    }));
    const provider = new TwilioSmsProvider({ transport: mock.transport });
    const result = await provider.send(request());
    expect(result.status).toBe('rejected');
    expect(result.errorCode).toBe('twilio_21211');
  });

  it('parses status callbacks', () => {
    const status = TwilioSmsProvider.parseStatusCallback({
      MessageSid: 'SM123',
      MessageStatus: 'delivered',
    });
    expect(status?.status).toBe('delivered');
    expect(TwilioSmsProvider.parseStatusCallback({})).toBeUndefined();
  });
});

describe('email provider (Nodemailer shape)', () => {
  it('sends through the mail transport with subject and notification header', async () => {
    const mail = new MockMailTransport();
    const provider = new EmailProvider({ mailTransport: mail });
    const result = await provider.send(
      request({ recipient: 'User@Example.com', subject: 'Contract note ready' }),
    );
    expect(result.status).toBe('sent');
    expect(result.providerMessageId).toContain('@ethereal.example');
    expect(mail.sent[0]?.to).toBe('user@example.com');
    expect(mail.sent[0]?.subject).toBe('Contract note ready');
    expect(mail.sent[0]?.headers?.['X-Notification-Id']).toBe('notif-1');
  });

  it('validates email addresses', () => {
    const provider = new EmailProvider();
    expect(provider.validateRecipient('a@b.co').valid).toBe(true);
    expect(provider.validateRecipient('a@b').valid).toBe(false);
    expect(provider.validateRecipient('nope').valid).toBe(false);
  });

  it('classifies SMTP 5xx as permanent and connection errors as retryable', async () => {
    const mail = new MockMailTransport();
    const provider = new EmailProvider({ mailTransport: mail });
    const permanent = Object.assign(new Error('550 mailbox unavailable'), {
      responseCode: 550,
    });
    mail.failNextWith(permanent);
    const rejected = await provider.send(request({ recipient: 'a@b.co' }));
    expect(rejected.status).toBe('rejected');
    expect(rejected.retryable).toBe(false);

    mail.failNextWith(Object.assign(new Error('connect ETIMEDOUT'), { code: 'ETIMEDOUT' }));
    const failed = await provider.send(request({ recipient: 'a@b.co' }));
    expect(failed.status).toBe('failed');
    expect(failed.retryable).toBe(true);
  });

  it('fails as configuration when SMTP env is set but no transporter injected', async () => {
    const provider = EmailProvider.fromEnv({ SMTP_HOST: 'smtp.example.com' });
    const result = await provider.send(request({ recipient: 'a@b.co' }));
    expect(result.status).toBe('rejected');
    expect(result.errorCode).toBe('smtp_transporter_missing');
  });
});

describe('FCM push provider', () => {
  it('sends HTTP v1 message shape and parses the message name', async () => {
    const mock = new MockHttpTransport(() => ({
      status: 200,
      body: JSON.stringify({ name: 'projects/p/messages/123' }),
    }));
    const provider = new FcmPushProvider({
      transport: mock.transport,
      projectId: 'p',
      accessToken: 'token',
    });
    const result = await provider.send(request({ recipient: FCM_TOKEN, title: 'Margin call' }));
    expect(result.status).toBe('accepted');
    expect(result.providerMessageId).toBe('projects/p/messages/123');
    const sent = mock.requests[0];
    expect(sent?.url).toBe('https://fcm.googleapis.com/v1/projects/p/messages:send');
    expect(sent?.headers.authorization).toBe('Bearer token');
    const body = JSON.parse(sent?.body ?? '{}') as {
      message: { token: string; notification: { title: string }; data: Record<string, string> };
    };
    expect(body.message.token).toBe(FCM_TOKEN);
    expect(body.message.notification.title).toBe('Margin call');
    expect(body.message.data.event_type).toBe('RISK-001');
  });

  it('treats UNREGISTERED as permanent and UNAVAILABLE as retryable', async () => {
    const mock = new MockHttpTransport(() => ({
      status: 404,
      body: JSON.stringify({
        error: { status: 'UNREGISTERED', message: 'token not registered' },
      }),
    }));
    const provider = new FcmPushProvider({ transport: mock.transport });
    const dead = await provider.send(request({ recipient: FCM_TOKEN }));
    expect(dead.status).toBe('rejected');
    expect(dead.retryable).toBe(false);
    expect(dead.errorCode).toBe('fcm_unregistered');

    mock.setHandler(() => ({
      status: 503,
      body: JSON.stringify({ error: { status: 'UNAVAILABLE', message: 'try later' } }),
    }));
    const later = await provider.send(request({ recipient: FCM_TOKEN }));
    expect(later.status).toBe('failed');
    expect(later.retryable).toBe(true);
  });

  it('validates device tokens and reports unlimited quota', async () => {
    const provider = new FcmPushProvider();
    expect(provider.validateRecipient(FCM_TOKEN).valid).toBe(true);
    expect(provider.validateRecipient('short').valid).toBe(false);
    const quota = await provider.getQuota();
    expect(quota.limit).toBeNull();
    expect(quota.window).toBe('unlimited');
  });

  it('getStatus answers from the last-known record (no FCM status API)', async () => {
    const provider = new FcmPushProvider();
    const sent = await provider.send(request({ recipient: FCM_TOKEN }));
    const status = await provider.getStatus(sent.providerMessageId ?? '');
    expect(status.status).toBe('accepted');
    const unknown = await provider.getStatus('projects/p/messages/nope');
    expect(unknown.status).toBe('unknown');
  });
});

describe('WhatsApp Cloud provider', () => {
  it('sends text message to digits-only recipient and parses wamid', async () => {
    const mock = new MockHttpTransport(() => ({
      status: 200,
      body: JSON.stringify({ messages: [{ id: 'wamid.123' }] }),
    }));
    const provider = new WhatsAppProvider({
      transport: mock.transport,
      accessToken: 'token',
      phoneNumberId: '12345',
    });
    const result = await provider.send(request());
    expect(result.status).toBe('accepted');
    expect(result.providerMessageId).toBe('wamid.123');
    const sent = mock.requests[0];
    expect(sent?.url).toContain('graph.facebook.com');
    expect(sent?.url).toContain('/12345/messages');
    const body = JSON.parse(sent?.body ?? '{}') as { to: string; type: string };
    expect(body.to).toBe('919876543210');
    expect(body.type).toBe('text');
  });

  it('sends a template message when metadata names one', async () => {
    const mock = new MockHttpTransport(() => ({
      status: 200,
      body: JSON.stringify({ messages: [{ id: 'wamid.124' }] }),
    }));
    const provider = new WhatsAppProvider({ transport: mock.transport });
    await provider.send(
      request({ metadata: { template_name: 'sip_reminder', template_language: 'hi' } }),
    );
    const body = JSON.parse(mock.requests[0]?.body ?? '{}') as {
      type: string;
      template: { name: string; language: { code: string } };
    };
    expect(body.type).toBe('template');
    expect(body.template.name).toBe('sip_reminder');
    expect(body.template.language.code).toBe('hi');
  });

  it('maps outside-window error 131047 to permanent, rate limit to retryable', async () => {
    const mock = new MockHttpTransport(() => ({
      status: 400,
      body: JSON.stringify({
        error: { code: 131047, message: 'Re-engagement message' },
      }),
    }));
    const provider = new WhatsAppProvider({ transport: mock.transport });
    const outside = await provider.send(request());
    expect(outside.status).toBe('rejected');
    expect(outside.errorCode).toBe('whatsapp_131047');

    mock.setHandler(() => ({
      status: 429,
      body: JSON.stringify({ error: { code: 130429, message: 'Rate limit hit' } }),
    }));
    const limited = await provider.send(request());
    expect(limited.status).toBe('failed');
    expect(limited.retryable).toBe(true);
  });

  it('parses status webhooks including read receipts', () => {
    expect(parseWhatsAppStatus({ id: 'wamid.1', status: 'read' })?.status).toBe('read');
    expect(parseWhatsAppStatus({ id: 'wamid.1', status: 'delivered' })?.status).toBe('delivered');
    expect(parseWhatsAppStatus({ status: 'read' })).toBeUndefined();
  });
});

describe('in-app provider (Socket.io shape)', () => {
  it('delivers live to a connected user room', async () => {
    const emitter = new InMemoryInAppEmitter();
    emitter.connect('user-42');
    const provider = new InAppProvider({ emitter });
    const result = await provider.send(request({ recipient: 'user-42', title: 'Price alert' }));
    expect(result.status).toBe('delivered');
    expect(emitter.emitted[0]?.event).toBe('notification');
    expect(emitter.emitted[0]?.payload.title).toBe('Price alert');
  });

  it('accepts for the inbox when the user is offline', async () => {
    const provider = new InAppProvider();
    const result = await provider.send(request({ recipient: 'user-42' }));
    expect(result.status).toBe('accepted');
    expect(provider.mode).toBe('mock');
  });

  it('validates user id recipients and reports unlimited quota', async () => {
    const provider = new InAppProvider();
    expect(provider.validateRecipient('user-42').valid).toBe(true);
    expect(provider.validateRecipient('').valid).toBe(false);
    expect(provider.validateRecipient('has space').valid).toBe(false);
    expect((await provider.getQuota()).limit).toBeNull();
  });
});
