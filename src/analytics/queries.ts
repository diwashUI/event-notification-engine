/**
 * Historical analytics SQL (brief Day 10): the PostgreSQL path behind
 * the same APIs when the period outgrows the real-time counters.
 * Time-range scans ride idx_notifications_created_brin (BRIN on
 * created_at, migration 005) plus the status/event indexes; BRIN is
 * cheap on append-mostly partitioned tables because created_at
 * correlates with physical row order.
 *
 * Honest limit: no PostgreSQL on the dev VM, so these queries are
 * written and reviewed against the Day 2 schema, not executed.
 * EXPLAIN ANALYZE evidence lands with the Compose stack (Day 11/14).
 * All values are bound parameters ($1 start, $2 end), never string
 * interpolation.
 */

export const DELIVERY_RATES_SQL = `
-- Delivery rates by channel for a period (BRIN time-range scan).
-- notifications stores channels_targeted[]; per-channel attempt detail
-- lives in notification_state_log.metadata->>'channel'.
SELECT l.metadata->>'channel' AS channel,
       count(DISTINCT l.notification_id) FILTER (WHERE l.to_status = 'SENT')      AS sent,
       count(DISTINCT l.notification_id) FILTER (WHERE l.to_status = 'DELIVERED') AS delivered,
       count(DISTINCT l.notification_id) FILTER (WHERE l.to_status = 'READ')      AS read
FROM notification_state_log l
WHERE l.created_at >= $1 AND l.created_at < $2
  AND l.metadata ? 'channel'
GROUP BY channel
ORDER BY channel;`;

export const LATENCY_PERCENTILES_SQL = `
-- Time-to-delivery P50/P95/P99 from the event-sourced state log.
SELECT n.priority,
       percentile_cont(0.50) WITHIN GROUP (ORDER BY lat.latency_ms) AS p50_ms,
       percentile_cont(0.95) WITHIN GROUP (ORDER BY lat.latency_ms) AS p95_ms,
       percentile_cont(0.99) WITHIN GROUP (ORDER BY lat.latency_ms) AS p99_ms
FROM notifications n
JOIN LATERAL (
  SELECT extract(epoch FROM (d.created_at - c.created_at)) * 1000 AS latency_ms
  FROM notification_state_log c
  JOIN notification_state_log d
    ON d.notification_id = c.notification_id AND d.to_status = 'DELIVERED'
  WHERE c.notification_id = n.id AND c.to_status = 'CREATED'
  ORDER BY d.created_at
  LIMIT 1
) lat ON true
WHERE n.created_at >= $1 AND n.created_at < $2
GROUP BY n.priority
ORDER BY n.priority;`;

export const COST_ANALYTICS_SQL = `
-- Cost per channel and event type, paisa (cost_paisa on notifications).
SELECT unnest(n.channels_targeted) AS channel, n.event_code,
       sum(n.cost_paisa) AS total_paisa,
       count(*)          AS notifications,
       avg(n.cost_paisa) AS avg_paisa
FROM notifications n
WHERE n.created_at >= $1 AND n.created_at < $2 AND n.cost_paisa > 0
GROUP BY channel, n.event_code
ORDER BY total_paisa DESC;`;

export const OPT_OUT_TRENDS_SQL = `
-- Daily opt-outs from the immutable consent audit log.
SELECT date_trunc('day', recorded_at) AS day, channel, count(*) AS opt_outs
FROM consent_records
WHERE recorded_at >= $1 AND recorded_at < $2 AND action = 'opt_out'
GROUP BY day, channel
ORDER BY day, channel;`;

export const ANALYTICS_QUERIES = {
  delivery_rates: DELIVERY_RATES_SQL,
  latency_percentiles: LATENCY_PERCENTILES_SQL,
  cost_analytics: COST_ANALYTICS_SQL,
  opt_out_trends: OPT_OUT_TRENDS_SQL,
} as const;
