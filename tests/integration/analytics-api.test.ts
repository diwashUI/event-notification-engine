import type { AddressInfo } from 'node:net';
import { AnalyticsEngine } from '../../src/analytics/analytics-engine';
import { createAnalyticsHttpServer } from '../../src/api/routes/analytics';

describe('analytics API over HTTP', () => {
  const now = Date.now();
  const engine = new AnalyticsEngine();
  engine.recordMany([
    {
      notificationId: 'n1', userId: 'u1', eventCode: 'TXNX-001', channel: 'push',
      urgency: 'HIGH', status: 'CREATED', at: new Date(now - 5_000).toISOString(),
    },
    {
      notificationId: 'n1', userId: 'u1', eventCode: 'TXNX-001', channel: 'push',
      urgency: 'HIGH', status: 'SENT', at: new Date(now - 4_000).toISOString(), provider: 'fcm',
    },
    {
      notificationId: 'n1', userId: 'u1', eventCode: 'TXNX-001', channel: 'push',
      urgency: 'HIGH', status: 'DELIVERED', at: new Date(now - 3_000).toISOString(),
    },
  ]);
  const server = createAnalyticsHttpServer(engine);
  let base = '';

  beforeAll(async () => {
    await new Promise<void>((resolve) => server.listen(0, resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('GET delivery-rates returns the Appendix A shape', async () => {
    const res = await fetch(`${base}/api/v1/analytics/delivery-rates?period=7d&channel=all`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      summary: { total_sent: number; overall_delivery_rate: number };
      by_channel: Record<string, { rate: number }>;
      frequency_cap_hits: { total: number };
      dnd_blocks: { total: number };
      cost_summary: { total_inr: number };
    };
    expect(body.summary.total_sent).toBe(1);
    expect(body.summary.overall_delivery_rate).toBe(1);
    expect(body.by_channel['push']?.rate).toBe(1);
    expect(body.frequency_cap_hits.total).toBe(0);
    expect(body.dnd_blocks.total).toBe(0);
    expect(body.cost_summary.total_inr).toBe(0);
  });

  it('channel-performance, opt-out-trends and cost respond', async () => {
    for (const path of ['channel-performance', 'opt-out-trends?granularity=day', 'cost']) {
      const res = await fetch(`${base}/api/v1/analytics/${path}`);
      expect(res.status).toBe(200);
    }
  });

  it('mock dashboard is labelled', async () => {
    const res = await fetch(`${base}/api/v1/analytics/dashboard/mock`);
    const body = (await res.json()) as { mock: boolean };
    expect(body.mock).toBe(true);
  });

  it('GET /metrics is Prometheus text', async () => {
    const res = await fetch(`${base}/metrics`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/plain');
    expect(await res.text()).toContain('notification_events_total{channel="push",status="delivered"} 1');
  });

  it('invalid period, channel and granularity are 422', async () => {
    for (const path of [
      'delivery-rates?period=soon',
      'delivery-rates?channel=pigeon',
      'opt-out-trends?granularity=fortnight',
    ]) {
      const res = await fetch(`${base}/api/v1/analytics/${path}`);
      expect(res.status).toBe(422);
      const body = (await res.json()) as { error: string };
      expect(body.error).toBe('VALIDATION_FAILED');
    }
  });

  it('unknown route 404 and POST 405', async () => {
    expect((await fetch(`${base}/api/v1/analytics/nope`)).status).toBe(404);
    expect((await fetch(`${base}/metrics`, { method: 'POST' })).status).toBe(405);
  });
});
