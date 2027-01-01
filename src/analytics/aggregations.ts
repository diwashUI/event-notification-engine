/**
 * Period aggregations for the analytics APIs (brief Day 10,
 * Appendix A delivery-rates shape). Sent/delivered/read count unique
 * notification+channel pairs, so a retry that sends twice is one
 * sent notification but both attempts still count toward cost.
 * Latency is first DELIVERED minus first CREATED (falling back to
 * first SENT) for that pair.
 */
import type { Channel, Urgency } from '../events/models/event-types';
import {
  percentile, rate, type AnalyticsEngine, type Period, type StateTransition,
} from './analytics-engine';

interface PairFacts {
  channel: Channel;
  urgency: Urgency;
  eventCode: string;
  userId: string;
  createdAt?: number;
  sentAt?: number;
  deliveredAt?: number;
  read: boolean;
  clicked: boolean;
  failed: boolean;
  bounced: boolean;
}

function pairFacts(events: readonly StateTransition[]): PairFacts[] {
  const pairs = new Map<string, PairFacts>();
  for (const e of events) {
    const key = `${e.notificationId}:${e.channel}`;
    const facts = pairs.get(key) ?? {
      channel: e.channel, urgency: e.urgency, eventCode: e.eventCode,
      userId: e.userId, read: false, clicked: false, failed: false, bounced: false,
    };
    const at = Date.parse(e.at);
    if (e.status === 'CREATED') facts.createdAt = Math.min(facts.createdAt ?? at, at);
    if (e.status === 'SENT') facts.sentAt = Math.min(facts.sentAt ?? at, at);
    if (e.status === 'DELIVERED') facts.deliveredAt = Math.min(facts.deliveredAt ?? at, at);
    if (e.status === 'READ') facts.read = true;
    if (e.status === 'CLICKED') facts.clicked = true;
    if (e.status === 'FAILED' || e.status === 'DLQ') facts.failed = true;
    if (e.status === 'BOUNCED') facts.bounced = true;
    pairs.set(key, facts);
  }
  return [...pairs.values()];
}

function latencies(pairs: readonly PairFacts[]): number[] {
  const out: number[] = [];
  for (const p of pairs) {
    const start = p.createdAt ?? p.sentAt;
    if (p.deliveredAt !== undefined && start !== undefined && p.deliveredAt >= start) {
      out.push(p.deliveredAt - start);
    }
  }
  return out;
}

export interface DeliveryRates {
  period: { start: string; end: string };
  summary: {
    total_sent: number; total_delivered: number; total_read: number;
    total_clicked: number; total_failed: number;
    overall_delivery_rate: number; overall_read_rate: number;
    click_through_rate: number; failure_rate: number;
    latency_ms: { p50: number; p95: number; p99: number };
  };
  by_channel: Record<string, { sent: number; delivered: number; read: number; rate: number; p99_latency_ms: number }>;
  by_priority: Record<string, { sent: number; delivered: number; rate: number; p50_latency_ms: number; p95_latency_ms: number; p99_latency_ms: number }>;
  frequency_cap_hits: { total: number; percentage_of_users_hitting_cap: number };
  dnd_blocks: { total: number; promotional_blocked: number; transactional_blocked: number };
  cost_summary: { total_inr: number; total_paisa: number; per_notification_avg_paisa: number };
}

export function deliveryRates(
  engine: AnalyticsEngine, period: Period, channel?: Channel | undefined,
): DeliveryRates {
  const events = engine.inPeriod(period, channel);
  const pairs = pairFacts(events);
  const sent = pairs.filter((p) => p.sentAt !== undefined);
  const delivered = pairs.filter((p) => p.deliveredAt !== undefined);
  const read = pairs.filter((p) => p.read);
  const clicked = pairs.filter((p) => p.clicked);
  const failed = pairs.filter((p) => p.failed || p.bounced);
  const allLat = latencies(pairs);

  const byChannel: DeliveryRates['by_channel'] = {};
  for (const ch of [...new Set(pairs.map((p) => p.channel))].sort()) {
    const inCh = pairs.filter((p) => p.channel === ch);
    const s = inCh.filter((p) => p.sentAt !== undefined).length;
    const d = inCh.filter((p) => p.deliveredAt !== undefined).length;
    byChannel[ch] = {
      sent: s, delivered: d, read: inCh.filter((p) => p.read).length,
      rate: rate(d, s), p99_latency_ms: percentile(latencies(inCh), 99),
    };
  }

  const byPriority: DeliveryRates['by_priority'] = {};
  for (const urgency of ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'] as Urgency[]) {
    const inU = pairs.filter((p) => p.urgency === urgency);
    if (inU.length === 0) continue;
    const s = inU.filter((p) => p.sentAt !== undefined).length;
    const d = inU.filter((p) => p.deliveredAt !== undefined).length;
    const lat = latencies(inU);
    byPriority[urgency] = {
      sent: s, delivered: d, rate: rate(d, s),
      p50_latency_ms: percentile(lat, 50),
      p95_latency_ms: percentile(lat, 95),
      p99_latency_ms: percentile(lat, 99),
    };
  }

  const capped = events.filter((e) => e.status === 'CAPPED');
  const distinctUsers = new Set(events.map((e) => e.userId)).size;
  const cappedUsers = new Set(capped.map((e) => e.userId)).size;
  const dnd = events.filter((e) => e.status === 'DND');
  const totalPaisa = events.reduce((sum, e) => sum + (e.costPaisa ?? 0), 0);

  return {
    period: { start: period.start, end: period.end },
    summary: {
      total_sent: sent.length,
      total_delivered: delivered.length,
      total_read: read.length,
      total_clicked: clicked.length,
      total_failed: failed.length,
      overall_delivery_rate: rate(delivered.length, sent.length),
      overall_read_rate: rate(read.length, delivered.length),
      click_through_rate: rate(clicked.length, delivered.length),
      failure_rate: rate(failed.length, sent.length),
      latency_ms: {
        p50: percentile(allLat, 50), p95: percentile(allLat, 95), p99: percentile(allLat, 99),
      },
    },
    by_channel: byChannel,
    by_priority: byPriority,
    frequency_cap_hits: {
      total: capped.length,
      percentage_of_users_hitting_cap: rate(cappedUsers, distinctUsers),
    },
    dnd_blocks: {
      total: dnd.length,
      promotional_blocked: dnd.filter((e) => e.classification === 'PROMOTIONAL').length,
      transactional_blocked: dnd.filter((e) => e.classification === 'TRANSACTIONAL').length,
    },
    cost_summary: {
      total_inr: totalPaisa / 100,
      total_paisa: totalPaisa,
      per_notification_avg_paisa: sent.length === 0 ? 0 : Math.round((totalPaisa / sent.length) * 100) / 100,
    },
  };
}

export interface ChannelPerformance {
  period: { start: string; end: string };
  channels: Record<string, {
    sent: number; delivered: number; read: number; clicked: number; failed: number;
    delivery_rate: number; read_rate: number; click_through_rate: number; failure_rate: number;
    latency_ms: { p50: number; p95: number; p99: number };
    cost_paisa: number; cost_per_delivered_paisa: number;
    providers: Record<string, { sent: number; delivered: number }>;
  }>;
}

export function channelPerformance(engine: AnalyticsEngine, period: Period): ChannelPerformance {
  const events = engine.inPeriod(period);
  const pairs = pairFacts(events);
  const channels: ChannelPerformance['channels'] = {};
  for (const ch of [...new Set(pairs.map((p) => p.channel))].sort()) {
    const inCh = pairs.filter((p) => p.channel === ch);
    const s = inCh.filter((p) => p.sentAt !== undefined).length;
    const d = inCh.filter((p) => p.deliveredAt !== undefined).length;
    const r = inCh.filter((p) => p.read).length;
    const c = inCh.filter((p) => p.clicked).length;
    const f = inCh.filter((p) => p.failed || p.bounced).length;
    const lat = latencies(inCh);
    const cost = events.filter((e) => e.channel === ch).reduce((sum, e) => sum + (e.costPaisa ?? 0), 0);
    const providers: Record<string, { sent: number; delivered: number }> = {};
    for (const e of events.filter((ev) => ev.channel === ch && ev.provider !== undefined)) {
      const entry = providers[e.provider as string] ?? { sent: 0, delivered: 0 };
      if (e.status === 'SENT') entry.sent += 1;
      if (e.status === 'DELIVERED') entry.delivered += 1;
      providers[e.provider as string] = entry;
    }
    channels[ch] = {
      sent: s, delivered: d, read: r, clicked: c, failed: f,
      delivery_rate: rate(d, s), read_rate: rate(r, d),
      click_through_rate: rate(c, d), failure_rate: rate(f, s),
      latency_ms: { p50: percentile(lat, 50), p95: percentile(lat, 95), p99: percentile(lat, 99) },
      cost_paisa: cost,
      cost_per_delivered_paisa: d === 0 ? 0 : Math.round((cost / d) * 100) / 100,
      providers,
    };
  }
  return { period: { start: period.start, end: period.end }, channels };
}

export type Granularity = 'hour' | 'day' | 'week';
const BUCKET_MS: Record<Granularity, number> = { hour: 3_600_000, day: 86_400_000, week: 604_800_000 };

/** Sliding-window buckets aligned to UTC epoch boundaries. */
export function slidingWindow(
  engine: AnalyticsEngine, period: Period, granularity: Granularity,
): { bucket_start: string; sent: number; delivered: number; read: number; failed: number; capped: number; dnd: number; opt_outs: number; cost_paisa: number }[] {
  const size = BUCKET_MS[granularity];
  const buckets = new Map<number, ReturnType<typeof emptyBucket>>();
  function emptyBucket(startMs: number): { bucket_start: string; sent: number; delivered: number; read: number; failed: number; capped: number; dnd: number; opt_outs: number; cost_paisa: number } {
    return {
      bucket_start: new Date(startMs).toISOString(), sent: 0, delivered: 0, read: 0,
      failed: 0, capped: 0, dnd: 0, opt_outs: 0, cost_paisa: 0,
    };
  }
  for (const e of engine.inPeriod(period)) {
    const startMs = Math.floor(Date.parse(e.at) / size) * size;
    const bucket = buckets.get(startMs) ?? emptyBucket(startMs);
    if (e.status === 'SENT') bucket.sent += 1;
    if (e.status === 'DELIVERED') bucket.delivered += 1;
    if (e.status === 'READ') bucket.read += 1;
    if (e.status === 'FAILED' || e.status === 'BOUNCED' || e.status === 'DLQ') bucket.failed += 1;
    if (e.status === 'CAPPED') bucket.capped += 1;
    if (e.status === 'DND') bucket.dnd += 1;
    if (e.status === 'OPT_OUT') bucket.opt_outs += 1;
    bucket.cost_paisa += e.costPaisa ?? 0;
    buckets.set(startMs, bucket);
  }
  return [...buckets.entries()].sort((a, b) => a[0] - b[0]).map(([, b]) => b);
}

export function optOutTrends(
  engine: AnalyticsEngine, period: Period, granularity: Granularity = 'day',
): {
  period: { start: string; end: string }; granularity: Granularity; total_opt_outs: number;
  by_channel: Record<string, number>; by_category: Record<string, number>;
  series: { bucket_start: string; opt_outs: number }[];
} {
  const optOuts = engine.inPeriod(period).filter((e) => e.status === 'OPT_OUT');
  const byChannel: Record<string, number> = {};
  const byCategory: Record<string, number> = {};
  for (const e of optOuts) {
    byChannel[e.channel] = (byChannel[e.channel] ?? 0) + 1;
    const category = e.eventCode.slice(0, 4);
    byCategory[category] = (byCategory[category] ?? 0) + 1;
  }
  return {
    period: { start: period.start, end: period.end },
    granularity,
    total_opt_outs: optOuts.length,
    by_channel: byChannel,
    by_category: byCategory,
    series: slidingWindow(engine, period, granularity).map((b) => ({
      bucket_start: b.bucket_start, opt_outs: b.opt_outs,
    })),
  };
}

/** Cost analytics per channel, event type and user (brief A7). */
export function costAnalytics(engine: AnalyticsEngine, period: Period): {
  total_paisa: number; total_inr: number;
  by_channel: Record<string, number>; by_event: Record<string, number>;
  top_users: { user_id: string; cost_paisa: number }[];
} {
  const events = engine.inPeriod(period).filter((e) => (e.costPaisa ?? 0) > 0);
  const byChannel: Record<string, number> = {};
  const byEvent: Record<string, number> = {};
  const byUser = new Map<string, number>();
  let total = 0;
  for (const e of events) {
    const cost = e.costPaisa ?? 0;
    total += cost;
    byChannel[e.channel] = (byChannel[e.channel] ?? 0) + cost;
    byEvent[e.eventCode] = (byEvent[e.eventCode] ?? 0) + cost;
    byUser.set(e.userId, (byUser.get(e.userId) ?? 0) + cost);
  }
  return {
    total_paisa: total,
    total_inr: total / 100,
    by_channel: byChannel,
    by_event: byEvent,
    top_users: [...byUser.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 10)
      .map(([user_id, cost_paisa]) => ({ user_id, cost_paisa })),
  };
}
