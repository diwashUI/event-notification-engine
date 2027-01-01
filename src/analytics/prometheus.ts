/**
 * Prometheus text exposition for GET /metrics (brief Day 10).
 * Hand-rendered, no client library installed; format follows the
 * Prometheus exposition spec (HELP/TYPE lines, label escaping).
 * Health/readiness probes are Day 12; this is metrics only.
 */
import { deliveryRates } from './aggregations';
import { parsePeriod, type AnalyticsEngine } from './analytics-engine';

function escapeLabel(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');
}

export function renderPrometheusMetrics(engine: AnalyticsEngine, now: number = Date.now()): string {
  const lines: string[] = [];
  const snapshot = engine.realtimeSnapshot();

  lines.push('# HELP notification_events_total State transitions ingested by analytics, by channel and status.');
  lines.push('# TYPE notification_events_total counter');
  for (const [key, fields] of Object.entries(snapshot.counters)) {
    const channel = key.split(':').pop() ?? 'unknown';
    for (const [field, value] of Object.entries(fields)) {
      if (field.startsWith('urgency:') || field === 'cost_paisa') continue;
      lines.push(
        `notification_events_total{channel="${escapeLabel(channel)}",status="${escapeLabel(field)}"} ${value}`,
      );
    }
  }

  lines.push('# HELP notification_cost_paisa_total Charged delivery cost in paisa, by channel.');
  lines.push('# TYPE notification_cost_paisa_total counter');
  const costByChannel = new Map<string, number>();
  for (const [key, fields] of Object.entries(snapshot.counters)) {
    const channel = key.split(':').pop() ?? 'unknown';
    costByChannel.set(channel, (costByChannel.get(channel) ?? 0) + (fields['cost_paisa'] ?? 0));
  }
  for (const [channel, value] of [...costByChannel.entries()].sort()) {
    lines.push(`notification_cost_paisa_total{channel="${escapeLabel(channel)}"} ${value}`);
  }

  const period = parsePeriod('24h', now);
  const rates = period === null ? null : deliveryRates(engine, period);
  lines.push('# HELP notification_delivery_rate_24h Delivered / sent over the last 24h.');
  lines.push('# TYPE notification_delivery_rate_24h gauge');
  lines.push(`notification_delivery_rate_24h ${rates?.summary.overall_delivery_rate ?? 0}`);
  lines.push('# HELP notification_latency_p99_ms_24h P99 time-to-delivery over the last 24h.');
  lines.push('# TYPE notification_latency_p99_ms_24h gauge');
  lines.push(`notification_latency_p99_ms_24h ${rates?.summary.latency_ms.p99 ?? 0}`);
  lines.push('# HELP notification_analytics_lag_ms Milliseconds since the last ingested transition.');
  lines.push('# TYPE notification_analytics_lag_ms gauge');
  lines.push(`notification_analytics_lag_ms ${snapshot.lag_ms ?? 0}`);
  lines.push('# HELP notification_analytics_events_ingested Total transitions ingested by this process.');
  lines.push('# TYPE notification_analytics_events_ingested counter');
  lines.push(`notification_analytics_events_ingested ${snapshot.total_events}`);
  return `${lines.join('\n')}\n`;
}
