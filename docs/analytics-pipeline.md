# Analytics pipeline (Day 10)

Brief Day 10 and Section A7. Code: `src/analytics/`, APIs in
`src/api/routes/analytics.ts`.

## Design: event-sourced, two read paths

Every lifecycle transition already lands in `notification_state_log`
(Day 2, append-only). Analytics consumes that stream, it does not
invent a second source of truth:

- **Real-time path (<30s lag target, brief A7).** Each transition is
  ingested by `AnalyticsEngine.record()` and immediately increments
  Redis hash counters: `HINCRBY analytics:counters:{yyyy-mm-dd}:{channel}
  {status} 1`, plus `urgency:{level}` and `cost_paisa` fields.
  `realtimeSnapshot()` exposes the hashes and the ingestion lag
  (now minus last transition), which is also a Prometheus gauge.
- **Historical path.** Period aggregations over the transition
  stream in process today; in production the same shapes come from
  PostgreSQL (`src/analytics/queries.ts`), where time-range scans
  ride `idx_notifications_created_brin` (BRIN on `created_at`,
  migration 005) and the state-log indexes. BRIN fits because
  `created_at` correlates with physical row order on append-mostly
  monthly partitions, so the index stays tiny.

Honest limits: no Redis or PostgreSQL runs on the dev VM. The
counter store is an in-memory fake with Redis hash semantics behind
the `CounterStore` interface, transitions live in process, and the
SQL is written against the Day 2 schema but not executed.
`EXPLAIN ANALYZE` evidence waits for the Compose stack (Day 11/14).
Nothing here claims live infrastructure ran.

## Metrics and definitions

Definitions are fixed in code so the numbers mean one thing:

- Sent / delivered / read count **unique notification+channel
  pairs**. A retry that sends twice is one sent notification, but
  both attempts count toward cost.
- Delivery rate = delivered / sent. Read rate = read / delivered.
  Click-through = clicked / delivered. Failure rate =
  (failed + bounced + DLQ) / sent.
- Time-to-delivery = first DELIVERED minus first CREATED (falling
  back to first SENT), reported as P50/P95/P99 (nearest-rank) overall,
  per channel (P99) and per priority (all three; Appendix A asks
  for `p99_latency_ms` by priority).
- Frequency-cap hits: CAPPED transitions, plus the share of distinct
  users in the period who hit a cap.
- DND blocks: DND transitions split by TRANSACTIONAL /
  PROMOTIONAL classification. Transactional blocks should stay at
  zero; a non-zero value is a compliance bug, not a statistic.
- Cost: paisa charged on SENT attempts, total INR, average per sent
  notification, and breakdowns by channel, event type and top users
  (`costAnalytics`). Channel unit costs come from the Day 8 scoring
  table, labelled assumptions there.

## APIs

Framework-agnostic handlers plus a `node:http` adapter, same pattern
as Days 5 and 9. Auth and rate limiting land Day 12.

- `GET /api/v1/analytics/delivery-rates?period=7d&channel=all`
  Appendix A shape: period, summary, by_channel, by_priority,
  frequency_cap_hits, dnd_blocks, cost_summary. Periods look like
  `24h`, `7d`, `4w`; channel is `all` or one channel.
- `GET /api/v1/analytics/channel-performance?period=7d`
  Per channel: rates, latency percentiles, cost per delivered,
  per-provider sent/delivered.
- `GET /api/v1/analytics/opt-out-trends?period=30d&granularity=day`
  Opt-outs by channel and category with an hourly/daily/weekly
  series. Production source is the immutable `consent_records` log
  (`action = 'opt_out'`).
- `GET /api/v1/analytics/cost?period=7d`
  Cost by channel, event type and top 10 users.
- `GET /api/v1/analytics/dashboard/mock`
  Deterministic synthetic dashboard (seeded generator, 500 mock
  notifications over 7 days), labelled `mock: true` in the payload.
  For demos before live traffic exists; never mixed with real data.
- `GET /metrics`
  Prometheus text exposition, hand-rendered (no client library):
  `notification_events_total{channel,status}`,
  `notification_cost_paisa_total{channel}`,
  `notification_delivery_rate_24h`,
  `notification_latency_p99_ms_24h`,
  `notification_analytics_lag_ms`,
  `notification_analytics_events_ingested`.
  Health/readiness probes are Day 12, not today.

Invalid period, channel or granularity returns 422
`VALIDATION_FAILED` with field details and a request id, matching
Appendix A error shape.

## Sliding windows

`slidingWindow()` buckets transitions into UTC-aligned hourly,
daily or weekly buckets (sent, delivered, read, failed, capped,
DND, opt-outs, cost). In production the hourly buckets are the
Redis counter hashes rolled up; daily and weekly are sums of
hourly, and anything older than the counter retention falls back
to the SQL path. Retention numbers are not stated in the brief, so
none are invented here; that is an operations decision for
deployment (Day 14).

## Tests

20 new tests: period parsing, percentile, counter semantics, lag,
Appendix A delivery-rates shape with hand-checked numbers (retry
cost vs unique-pair counting, cap percentage, DND split), channel
performance, window alignment, opt-out trends, cost breakdowns,
Prometheus rendering, SQL parameter/schema checks, deterministic
mock data, and the HTTP API end to end including 422/404/405.
