import {
  AnalyticsEngine, counterKey, parsePeriod, percentile,
  type StateTransition,
} from '../../src/analytics/analytics-engine';
import {
  channelPerformance, costAnalytics, deliveryRates, optOutTrends, slidingWindow,
} from '../../src/analytics/aggregations';
import { generateMockTransitions, mockDashboard } from '../../src/analytics/mock-dashboard';
import { renderPrometheusMetrics } from '../../src/analytics/prometheus';
import { ANALYTICS_QUERIES } from '../../src/analytics/queries';

const NOW = Date.parse('2027-01-01T12:00:00.000Z');
const iso = (ms: number): string => new Date(ms).toISOString();

function transition(overrides: Partial<StateTransition>): StateTransition {
  return {
    notificationId: 'n1', userId: 'u1', eventCode: 'TXNX-001', channel: 'sms',
    urgency: 'HIGH', status: 'CREATED', at: iso(NOW - 60_000),
    classification: 'TRANSACTIONAL', ...overrides,
  };
}

function seededEngine(): AnalyticsEngine {
  const engine = new AnalyticsEngine(undefined, () => NOW);
  engine.recordMany([
    transition({ status: 'CREATED', at: iso(NOW - 60_000) }),
    transition({ status: 'SENT', at: iso(NOW - 59_000), costPaisa: 20, provider: 'msg91' }),
    // Retry attempt: second SENT counts cost, not a second sent pair.
    transition({ status: 'SENT', at: iso(NOW - 58_000), costPaisa: 20, provider: 'twilio' }),
    transition({ status: 'DELIVERED', at: iso(NOW - 50_000) }),
    transition({ status: 'READ', at: iso(NOW - 40_000) }),
    transition({ status: 'CLICKED', at: iso(NOW - 30_000) }),
    transition({
      notificationId: 'n2', userId: 'u2', eventCode: 'RISK-001', urgency: 'CRITICAL',
      status: 'CREATED', at: iso(NOW - 60_000),
    }),
    transition({
      notificationId: 'n2', userId: 'u2', eventCode: 'RISK-001', urgency: 'CRITICAL',
      status: 'SENT', at: iso(NOW - 59_500), costPaisa: 20, provider: 'msg91',
    }),
    transition({
      notificationId: 'n2', userId: 'u2', eventCode: 'RISK-001', urgency: 'CRITICAL',
      status: 'FAILED', at: iso(NOW - 55_000),
    }),
    transition({ notificationId: 'n3', userId: 'u1', status: 'CAPPED', at: iso(NOW - 50_000) }),
    transition({
      notificationId: 'n4', userId: 'u3', eventCode: 'RISK-005', urgency: 'MEDIUM',
      status: 'DND', classification: 'PROMOTIONAL', at: iso(NOW - 50_000),
    }),
    transition({ notificationId: 'n5', userId: 'u3', status: 'OPT_OUT', at: iso(NOW - 10_000) }),
    // Outside a 24h period ending at NOW.
    transition({ notificationId: 'old', status: 'SENT', at: iso(NOW - 2 * 86_400_000), costPaisa: 20 }),
  ]);
  return engine;
}

describe('period parsing and percentile', () => {
  it('parses h/d/w periods and rejects junk', () => {
    expect(parsePeriod('24h', NOW)?.ms).toBe(86_400_000);
    expect(parsePeriod('7d', NOW)?.ms).toBe(7 * 86_400_000);
    expect(parsePeriod('4w', NOW)?.ms).toBe(28 * 86_400_000);
    expect(parsePeriod('7', NOW)).toBeNull();
    expect(parsePeriod('0d', NOW)).toBeNull();
    expect(parsePeriod('soon', NOW)).toBeNull();
  });

  it('nearest-rank percentile', () => {
    expect(percentile([], 99)).toBe(0);
    expect(percentile([10, 20, 30, 40], 50)).toBe(20);
    expect(percentile([10, 20, 30, 40], 99)).toBe(40);
  });
});

describe('real-time counters', () => {
  it('updates Redis-shaped hash counters on ingest', () => {
    const engine = seededEngine();
    const key = counterKey(iso(NOW - 60_000), 'sms');
    const fields = engine.counters.getAll(key);
    expect(fields['sent']).toBe(3);
    expect(fields['delivered']).toBe(1);
    expect(fields['cost_paisa']).toBe(60);
    expect(fields['urgency:critical']).toBe(3);
  });

  it('reports ingestion lag', () => {
    const snapshot = seededEngine().realtimeSnapshot();
    expect(snapshot.total_events).toBe(13);
    expect(snapshot.lag_ms).toBe(10_000);
  });

  it('rejects invalid timestamps', () => {
    expect(() => new AnalyticsEngine().record(transition({ at: 'not-a-date' }))).toThrow();
  });
});

describe('delivery rates (Appendix A shape)', () => {
  it('aggregates summary, channel, priority, caps, DND and cost', () => {
    const period = parsePeriod('24h', NOW);
    if (period === null) throw new Error('period');
    const rates = deliveryRates(seededEngine(), period);
    expect(rates.summary.total_sent).toBe(2);
    expect(rates.summary.total_delivered).toBe(1);
    expect(rates.summary.total_read).toBe(1);
    expect(rates.summary.overall_delivery_rate).toBe(0.5);
    expect(rates.summary.overall_read_rate).toBe(1);
    expect(rates.summary.click_through_rate).toBe(1);
    expect(rates.summary.failure_rate).toBe(0.5);
    expect(rates.summary.latency_ms.p99).toBe(10_000);
    expect(rates.by_channel['sms']?.sent).toBe(2);
    expect(rates.by_priority['CRITICAL']?.rate).toBe(0);
    expect(rates.by_priority['HIGH']?.p99_latency_ms).toBe(10_000);
    expect(rates.frequency_cap_hits.total).toBe(1);
    expect(rates.frequency_cap_hits.percentage_of_users_hitting_cap).toBe(0.3333);
    expect(rates.dnd_blocks).toEqual({ total: 1, promotional_blocked: 1, transactional_blocked: 0 });
    expect(rates.cost_summary.total_paisa).toBe(60);
    expect(rates.cost_summary.total_inr).toBe(0.6);
    expect(rates.cost_summary.per_notification_avg_paisa).toBe(30);
  });

  it('channel filter excludes other channels and empty periods are zeroed', () => {
    const period = parsePeriod('24h', NOW);
    if (period === null) throw new Error('period');
    expect(deliveryRates(seededEngine(), period, 'email').summary.total_sent).toBe(0);
    const empty = deliveryRates(new AnalyticsEngine(), period);
    expect(empty.summary.overall_delivery_rate).toBe(0);
    expect(empty.cost_summary.per_notification_avg_paisa).toBe(0);
  });
});

describe('channel performance, windows, opt-outs, cost', () => {
  it('per-channel and per-provider performance', () => {
    const period = parsePeriod('24h', NOW);
    if (period === null) throw new Error('period');
    const perf = channelPerformance(seededEngine(), period);
    expect(perf.channels['sms']?.delivery_rate).toBe(0.5);
    expect(perf.channels['sms']?.cost_per_delivered_paisa).toBe(60);
    expect(perf.channels['sms']?.providers['msg91']?.sent).toBe(2);
    expect(perf.channels['sms']?.providers['twilio']?.sent).toBe(1);
  });

  it('sliding-window buckets align to UTC boundaries', () => {
    const period = parsePeriod('24h', NOW);
    if (period === null) throw new Error('period');
    const hourly = slidingWindow(seededEngine(), period, 'hour');
    expect(hourly).toHaveLength(1);
    expect(hourly[0]?.bucket_start).toBe('2027-01-01T11:00:00.000Z');
    expect(hourly[0]?.sent).toBe(3);
    expect(hourly[0]?.opt_outs).toBe(1);
  });

  it('opt-out trends split by channel and category', () => {
    const period = parsePeriod('24h', NOW);
    if (period === null) throw new Error('period');
    const trends = optOutTrends(seededEngine(), period, 'day');
    expect(trends.total_opt_outs).toBe(1);
    expect(trends.by_channel['sms']).toBe(1);
    expect(trends.by_category['TXNX']).toBe(1);
    expect(trends.series[0]?.opt_outs).toBe(1);
  });

  it('cost analytics by channel, event and top user', () => {
    const period = parsePeriod('24h', NOW);
    if (period === null) throw new Error('period');
    const cost = costAnalytics(seededEngine(), period);
    expect(cost.total_paisa).toBe(60);
    expect(cost.by_channel['sms']).toBe(60);
    expect(cost.by_event['TXNX-001']).toBe(40);
    expect(cost.top_users[0]).toEqual({ user_id: 'u1', cost_paisa: 40 });
  });
});

describe('prometheus, SQL and mock dashboard', () => {
  it('renders HELP/TYPE and labelled counters', () => {
    const text = renderPrometheusMetrics(seededEngine(), NOW);
    expect(text).toContain('# TYPE notification_events_total counter');
    expect(text).toContain('notification_events_total{channel="sms",status="sent"} 3');
    expect(text).toContain('notification_cost_paisa_total{channel="sms"} 80');
    expect(text).toContain('notification_delivery_rate_24h 0.5');
    expect(text.endsWith('\n')).toBe(true);
  });

  it('SQL uses bound parameters and the real schema names', () => {
    for (const sql of Object.values(ANALYTICS_QUERIES)) {
      expect(sql).toContain('$1');
      expect(sql).toContain('$2');
    }
    expect(ANALYTICS_QUERIES.opt_out_trends).toContain("action = 'opt_out'");
    expect(ANALYTICS_QUERIES.latency_percentiles).toContain('percentile_cont(0.99)');
    expect(ANALYTICS_QUERIES.delivery_rates).toContain('notification_state_log');
  });

  it('mock dashboard is deterministic and labelled mock', () => {
    const a = generateMockTransitions(50, 7, NOW);
    const b = generateMockTransitions(50, 7, NOW);
    expect(a).toEqual(b);
    const dashboard = mockDashboard(NOW);
    expect(dashboard['mock']).toBe(true);
    const rates = dashboard['delivery_rates'] as { summary: { total_sent: number } };
    expect(rates.summary.total_sent).toBeGreaterThan(400);
  });
});
