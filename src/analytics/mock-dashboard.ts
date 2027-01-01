/**
 * Mock dashboard data (brief Day 10): deterministic synthetic
 * transitions so the analytics APIs and a dashboard can be demoed
 * before live traffic exists. Labelled mock everywhere it surfaces;
 * the generator is seeded, so demos and tests are reproducible.
 * Channel costs reuse the Day 8 scoring table, not invented prices.
 */
import { EVENT_DEFINITIONS, type Channel } from '../events/models/event-types';
import { CHANNEL_CHARACTERISTICS } from '../notifications/routing/channel-scoring';
import { channelPerformance, deliveryRates, optOutTrends, slidingWindow } from './aggregations';
import { AnalyticsEngine, parsePeriod, type StateTransition } from './analytics-engine';

/** Small deterministic PRNG (mulberry32); seed fixed for demos. */
function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const MOCK_EVENTS = ['TXNX-001', 'RISK-001', 'SIPX-002', 'MKTX-001', 'REGX-003'] as const;

/** Generate `count` mock notifications spread over the last `days`. */
export function generateMockTransitions(
  count = 500, days = 7, now: number = Date.now(), seed = 42,
): StateTransition[] {
  const random = mulberry32(seed);
  const out: StateTransition[] = [];
  for (let i = 0; i < count; i += 1) {
    const eventCode = MOCK_EVENTS[Math.floor(random() * MOCK_EVENTS.length)] ?? 'TXNX-001';
    const definition = EVENT_DEFINITIONS[eventCode];
    const channel: Channel =
      definition.defaultChannels[Math.floor(random() * definition.defaultChannels.length)] ?? 'push';
    const createdMs = now - Math.floor(random() * days * 86_400_000);
    const base = {
      notificationId: `mock-${i}`,
      userId: `mock-user-${Math.floor(random() * 100)}`,
      eventCode,
      channel,
      urgency: definition.urgency,
      classification: definition.classification,
    };
    out.push({ ...base, status: 'CREATED', at: new Date(createdMs).toISOString() });
    const roll = random();
    if (roll < 0.03) {
      out.push({ ...base, status: 'CAPPED', at: new Date(createdMs + 100).toISOString() });
      continue;
    }
    if (channel === 'sms' && definition.classification === 'PROMOTIONAL' && roll < 0.06) {
      out.push({ ...base, status: 'DND', at: new Date(createdMs + 100).toISOString() });
      continue;
    }
    out.push({
      ...base, status: 'SENT', at: new Date(createdMs + 500).toISOString(),
      costPaisa: CHANNEL_CHARACTERISTICS[channel].costPaisa,
      provider: channel === 'sms' ? 'msg91' : channel === 'email' ? 'nodemailer' : 'fcm',
    });
    if (roll < 0.08) {
      out.push({ ...base, status: 'FAILED', at: new Date(createdMs + 2_000).toISOString() });
      continue;
    }
    const deliveredMs = createdMs + 500 + Math.floor(random() * 20_000);
    out.push({ ...base, status: 'DELIVERED', at: new Date(deliveredMs).toISOString() });
    if (random() < 0.55) {
      out.push({ ...base, status: 'READ', at: new Date(deliveredMs + 60_000).toISOString() });
      if (random() < 0.25) {
        out.push({ ...base, status: 'CLICKED', at: new Date(deliveredMs + 90_000).toISOString() });
      }
    }
    if (random() < 0.01) {
      out.push({ ...base, status: 'OPT_OUT', at: new Date(deliveredMs + 120_000).toISOString() });
    }
  }
  return out.sort((a, b) => a.at.localeCompare(b.at));
}

/** One-call mock dashboard payload, clearly labelled as mock data. */
export function mockDashboard(now: number = Date.now()): Record<string, unknown> {
  const engine = new AnalyticsEngine();
  engine.recordMany(generateMockTransitions(500, 7, now));
  const period = parsePeriod('7d', now);
  if (period === null) throw new Error('unreachable: 7d period');
  return {
    mock: true,
    note: 'Synthetic demo data generated locally; no live traffic.',
    delivery_rates: deliveryRates(engine, period),
    channel_performance: channelPerformance(engine, period),
    opt_out_trends: optOutTrends(engine, period, 'day'),
    daily_series: slidingWindow(engine, period, 'day'),
  };
}
