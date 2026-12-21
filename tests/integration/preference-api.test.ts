import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { createPreferenceHttpServer } from '../../src/api/routes/preferences';
import {
  InMemoryPreferenceCache,
  InMemoryPreferenceStore,
  PreferenceService,
} from '../../src/preferences';

describe('preference REST API (Appendix A)', () => {
  let server: Server;
  let base: string;

  beforeAll(async () => {
    const service = new PreferenceService(
      new InMemoryPreferenceStore(),
      new InMemoryPreferenceCache(),
    );
    server = createPreferenceHttpServer(service);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('GET creates defaults on first access in Appendix A shape', async () => {
    const res = await fetch(`${base}/api/v1/users/user_42/preferences`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.user_id).toBe('user_42');
    const global = body.global_preferences as Record<string, unknown>;
    expect(global.digest_mode).toBe('none');
    expect(global.language).toBe('en');
    const categories = body.category_preferences as { category: string }[];
    expect(categories.map((c) => c.category)).toEqual(['TXNX', 'RISK', 'SIPX', 'MKTX', 'REGX']);
    const overrides = body.regulatory_overrides as { event_type: string }[];
    expect(overrides.map((o) => o.event_type)).toContain('REGX-003');
    expect(typeof body.updated_at).toBe('string');
  });

  it('PUT updates a category, returns warnings and cache_invalidated', async () => {
    await fetch(`${base}/api/v1/users/user_42/preferences`);
    const res = await fetch(`${base}/api/v1/users/user_42/preferences`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        category: 'RISK',
        channels: { sms: false },
        digest_mode: 'hourly',
      }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.status).toBe('updated');
    expect(body.category).toBe('RISK');
    expect(body.cache_invalidated).toBe(true);
    expect((body.warnings as string[]).some((w) => w.includes('RISK-001'))).toBe(true);
    expect(typeof body.updated_at).toBe('string');

    const after = (await (
      await fetch(`${base}/api/v1/users/user_42/preferences`)
    ).json()) as Record<string, unknown>;
    const categories = after.category_preferences as {
      category: string;
      channels: Record<string, boolean>;
      digest_mode: string;
    }[];
    const risk = categories.find((c) => c.category === 'RISK');
    expect(risk?.channels.sms).toBe(false);
    expect(risk?.digest_mode).toBe('hourly');
  });

  it('PUT with no mandated opt-out returns empty warnings', async () => {
    const res = await fetch(`${base}/api/v1/users/user_43/preferences`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ category: 'MKTX', channels: { whatsapp: false, push: true } }),
    });
    const body = (await res.json()) as Record<string, unknown>;
    expect(res.status).toBe(200);
    expect(body.warnings).toEqual([]);
  });

  it('rejects invalid category, channel and digest values with 422', async () => {
    for (const payload of [
      { category: 'NOPE', channels: { sms: true } },
      { category: 'MKTX', channels: { fax: true } },
      { category: 'MKTX', channels: {} },
      { category: 'MKTX', channels: { sms: 'yes' } },
      { category: 'MKTX', channels: { sms: true }, digest_mode: 'weekly' },
      { channels: { sms: true } },
    ]) {
      const res = await fetch(`${base}/api/v1/users/user_44/preferences`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      });
      expect(res.status).toBe(422);
      const body = (await res.json()) as Record<string, unknown>;
      expect(body.error).toBe('VALIDATION_FAILED');
      expect(Array.isArray(body.details)).toBe(true);
      expect(typeof body.request_id).toBe('string');
    }
  });

  it('404s unknown paths and 405s wrong methods', async () => {
    expect((await fetch(`${base}/api/v1/users/user_42`)).status).toBe(404);
    const res = await fetch(`${base}/api/v1/users/user_42/preferences`, { method: 'DELETE' });
    expect(res.status).toBe(405);
  });
});
