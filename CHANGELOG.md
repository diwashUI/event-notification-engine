# Changelog

Daily log for the 15-day build. Per brief Part E4, entries note where AI
significantly accelerated a task.

## Day 10 - 2027-01-01 - Analytics pipeline

- Analytics engine (`src/analytics/analytics-engine.ts`):
  event-sourced ingestion of notification_state_log transitions,
  Redis hash counter semantics (`analytics:counters:{date}:{channel}`,
  HINCRBY status/urgency/cost fields) in an in-memory fake, period
  parsing (24h/7d/4w), nearest-rank percentiles, ingestion lag.
  No Redis on the dev VM, not claimed as run.
- Aggregations (`aggregations.ts`): delivery rates in the Appendix A
  shape (unique notification+channel pairs, retry attempts count
  cost only), P50/P95/P99 time-to-delivery, frequency-cap hits with
  share of users capped, DND blocks split transactional/promotional,
  channel performance with per-provider counts, UTC-aligned
  hourly/daily/weekly sliding windows, opt-out trends by channel and
  category, cost analytics by channel/event/top users.
- Prometheus `/metrics` (`prometheus.ts`, hand-rendered exposition
  format), historical SQL (`queries.ts`: BRIN time-range scans,
  percentile_cont latency, cost, consent-log opt-outs; bound
  parameters, written against Day 2 schema, not executed, no
  PostgreSQL on the VM), deterministic labelled mock dashboard
  (`mock-dashboard.ts`, seeded, channel costs from the Day 8 table).
- Analytics APIs (`src/api/routes/analytics.ts`): delivery-rates,
  channel-performance, opt-out-trends, cost, dashboard/mock,
  /metrics; framework-agnostic handlers plus node:http adapter.
  20 new tests. AI acceleration: modules, tests and docs drafted
  with AI assistance and reviewed against brief Day 10 and
  Appendix A.

## Day 9 - 2026-12-30 - Retry strategy and DLQ

- Backoff and priority policies (`retry-policy.ts`) verbatim from
  brief Section A9.1, extracted from the brief PDF this run (plan
  open question 4 closed for A9): CRITICAL 10 retries/500ms base/
  60s cap, HIGH 5/1s/5min, MEDIUM 3/5s/30min, LOW 2/30s/2h,
  jitter 0-1000ms. A9.1 labels LOW "(5)" against the API enum
  LOW=4; discrepancy recorded in docs/retry-dlq.md.
- Sorted-set retry scheduling (`sorted-set.ts`): in-memory fake
  with Redis ZADD/ZRANGEBYSCORE/ZREM semantics and atomic claim of
  due retries; no Redis on the dev VM, not claimed as run.
- Retry budget (`retry-budget.ts`): rolling-window cap per
  provider against retry storms, CRITICAL bypasses, shed failures
  dead-letter as transient for manual replay. Brief gives no
  numbers; defaults are labelled assumptions.
- DLQ (`dlq.ts`, `retry-worker.ts`): automated classification
  transient/permanent/configuration (configuration checked first),
  permanent/configuration failures skip retry, transient retries
  until policy or budget exhausts, manual retry with fresh budget,
  discard, depth monitor at the brief alert rule (depth > 100 for
  > 5 minutes, CRITICAL page on-call, once per episode).
- DLQ dashboard API (`src/api/routes/dlq.ts`): list/filter by
  classification, status, channel, event code and reason, stats,
  manual retry, discard; framework-agnostic handlers plus
  node:http adapter like Day 5. ADMIN auth per brief A10.1 lands
  Day 12; unauthenticated today, recorded honestly.
- 53 new tests (policy/backoff/sorted-set/budget unit,
  classification/store/alerting unit, worker + dashboard API
  integration over HTTP). AI acceleration: modules, tests and
  docs drafted with AI assistance and reviewed against brief
  Section A9 and Day 9 scope.

## Day 8 - 2026-12-28 - Delivery routing and failover

- Priority-weighted channel scoring (`channel-scoring.ts`):
  delivery rate, latency, engagement and cost weighted by urgency
  (CRITICAL ignores cost; LOW weights it 0.45). Brief gives no
  numbers, weights are labelled assumptions in one table. Day 3
  routing now orders by this score.
- Failover engine (`failover-engine.ts`): provider failover
  MSG91 -> Twilio and FCM -> APNS on retryable failure, circuit
  open and quota exhaustion; permanent failures stop the channel;
  a DND block never fails over. CRITICAL/HIGH and mandatory
  events fan out to all channels in parallel (call recorded
  no_provider, no voice provider in the brief); MEDIUM/LOW try
  channels in score order until one accepts. Idempotency key
  derived per channel and reused across providers; completed
  fan-outs replay from cache, all-failed fan-outs stay retryable
  for Day 9.
- APNS provider (`apns-provider.ts`, priority 2 behind FCM) with
  per-provider recipient override, since an FCM token is not an
  APNS token. JWT minting from a .p8 key not modelled; token
  injected via env, mock transport by default.
- Per-provider circuit thresholds: brief example 5/60s/60s for
  MSG91, Twilio, FCM, APNS, WhatsApp; email 10/60s/120s and
  in-app 20/60s/30s as labelled assumptions; all overridable.
- Ack tracker (`ack-tracker.ts`): attempts registered by provider
  message id, callbacks fold monotonically
  accepted -> sent -> delivered -> read, out-of-order and
  post-delivery failures recorded as conflicts, orphan callbacks
  unmatched. Provider-failover sequence diagram added
  (Appendix B).
- 17 new tests (6 scoring unit, 11 failover simulation). AI
  acceleration: engine, tracker, APNS provider, tests and docs
  drafted with AI assistance and reviewed against brief Day 8
  scope.

## Day 7 - 2026-12-26 - Multi-channel delivery providers

- DeliveryProvider interface (brief A3.3) in
  `src/delivery/providers/`: send / getStatus / validateRecipient /
  getQuota plus healthCheck, shared base pipeline with recipient
  validation, per-provider rate limiting, daily quota accounting,
  idempotency-key dedup and classified retryable/permanent results.
- Providers: MSG91 SMS (transactional route, sender ZTHETA) and
  Twilio SMS fallback, email over a Nodemailer-shaped
  MailTransport (Ethereal-style mock), FCM HTTP v1 push, WhatsApp
  Cloud API (text + template), in-app over a Socket.io-shaped
  emitter. SMS providers re-run the Day 6 DND guard at dispatch.
  DLR/status parsing for MSG91, Twilio and WhatsApp webhooks.
- Circuit breaker (`src/delivery/circuit-breaker/`): brief
  thresholds, 5 failures in 60s opens, 60s OPEN, single HALF_OPEN
  probe; permanent errors never trip it. Registry maps channel to
  providers in failover order, failover itself is Day 8; APNS gap
  recorded, not faked.
- No provider credentials on the dev VM and none invented: mock
  transports speaking the real wire shapes by default, sandbox
  calls only when env credentials are present (not run live).
  Nodemailer/Socket.io not installed; interface-shaped fakes
  instead of deps that could only run mocked. Honest limits in
  `docs/delivery-providers.md`.
- 44 new tests (9 circuit breaker unit, 35 mock-server provider
  integration). AI acceleration: provider modules, tests and docs
  drafted with AI assistance and reviewed against brief Day 7
  scope and Section A3.3.

## Day 6 - 2026-12-23 - DND compliance and frequency capping

- DND (`src/compliance/dnd/`): simulated TRAI registry mirror with
  daily refresh (injected loader, reload only when 24h stale),
  per-number lookup cache, TRANSACTIONAL exempt / PROMOTIONAL
  blocked for Category 1 (financial) registrations, other-category
  registrations still reachable. Classification from the Day 2
  taxonomy.
- Consent: append-only immutable audit log mirroring the Day 2
  `consent_records` table, classification-scoped records, separate
  WhatsApp opt-in (SMS consent never implies it), promotional SMS
  requires opt-in, regulatory-mandatory bypasses transactional
  opt-out with audit (labelled assumptions in `docs/compliance.md`).
- Frequency caps (`src/compliance/frequency-cap/`): global 12/day
  rolling 24h (CRITICAL bypass), per-channel SMS 5 / Push 8 /
  Email 3 (regulatory bypass), per-category 3/hour (margin calls
  always sent), 15min same-event cooldown configurable per type,
  digest suggestion past 8/day. Atomic check-and-record simulated
  synchronously in-process; Redis Lua production sketch exported
  and documented, not run (no Redis/Docker on the dev VM).
- Quiet hours (`src/compliance/quiet-hours/`): default 21:00-08:00
  user IANA timezone via Intl, minimum 6-hour enforced window,
  queue to active-window start, CRITICAL bypass with audit, morning
  digest when more than 5 queued.
- Compliance gate (`src/compliance/compliance-gate.ts`): quiet
  hours, consent, cap peek, then DND last before SMS dispatch;
  caps recorded only on a full clear. `guardSmsDispatch` is the
  send-time hook Day 7 providers must call.
- 49 new tests (brief minimum 25). AI acceleration: compliance
  modules, tests and docs drafted with AI assistance and reviewed
  against brief Day 6 scope and Part A rules.

## Day 5 - 2026-12-21 - User preference system

- Preference service (`src/preferences/`): hierarchy resolver (system
  defaults -> segment overrides -> user global -> user per-category ->
  regulatory override applied last at resolve/route time, never
  stored), default-on-first-access row creation mirroring the Day 2
  `user_preferences` table, version bump per update.
- Cache-first reads under `prefs:<userId>` (5-minute TTL, labelled
  assumption), invalidation on every PUT; Redis implementation over a
  minimal GET/SET PX/DEL client shape plus in-memory fake with
  injectable clock. No Redis, PostgreSQL or Docker on the dev VM;
  recorded honestly in `docs/preference-system.md`.
- REST API (`src/api/routes/preferences.ts`, Zod validators in
  `src/api/validators/preferences.ts`): Appendix A
  `GET`/`PUT /api/v1/users/:userId/preferences`; PUT returns
  `warnings` (mandated-channel opt-outs, e.g. SMS for RISK-001) and
  `cache_invalidated`; 422 `VALIDATION_FAILED` with details and
  request_id. No web framework installed yet, so handlers are
  framework-agnostic with a node:http adapter exercised over real
  HTTP in integration tests.
- Digest modes immediate/hourly/daily per category with global
  fallback; CRITICAL bypasses digest. Preference analytics counters
  (reads, cache hit rate, defaults created, updates, opt-outs by
  channel/category, digest choices) with a query function for Day 10.
- Routing integration via `toResolvedPreferences`: stored preferences
  steer non-mandatory routing, mandates override them (tested end to
  end through enrichment and the Day 3 routing engine).
- AI acceleration: preference modules, API, tests and docs drafted
  with AI assistance and reviewed against brief Day 5 scope and
  Appendix A contracts.

## Day 4 - 2026-12-18 - Template engine and personalisation

- Handlebars engine (`src/templates/engine/`): isolated instance with
  currency (Indian grouping; `Rs.` form on English SMS to stay GSM-7),
  number, percent, date/datetime, truncation, join and case helpers,
  reading locale/channel from render data.
- Registry with versioning and A/B selection: locale first with English
  fallback, then highest active version, then deterministic FNV-1a user
  bucketing. `TXNX-001-v2` and `RISK-001-v2` English refreshes plus 50%
  A/B challengers for SIPX-001 (push/WhatsApp) and MKTX-001 (push).
- Personalisation pipeline: payload context, derived fields (first
  name, localised time-of-day greeting, profit/loss direction, remaining
  percent, direction/milestone labels, index summary, hours remaining),
  missing-data defaults. Required-field validation raises a typed error
  listing every gap; a placeholder audit test proves templates only
  reference declared or derived fields. Email output is HTML-escaped,
  plain-text channels render literally.
- Localisation (`src/templates/locales/`): en/hi/mr/ta/te strings and
  fallback chain. Catalogue (`src/templates/definitions/`): authored
  copy for all 25 events in all five locales, expanded per taxonomy
  channel into 284 definitions mirroring the Day 2 `templates` table.
  Non-English copy is example translation needing native review,
  recorded in `docs/template-engine.md`.
- SMS truncation: GSM-7/UCS-2 detection, 160/70 single-segment budgets,
  trailing-sentence dropping then word-boundary ellipsis, render
  metadata reported per message.
- Exported `.hbs` examples in `templates/`, asserted against the
  registry in tests so they cannot drift.
- AI acceleration: engine modules, five-locale copy, tests and docs
  drafted with AI assistance and reviewed against the brief Day 4 scope
  and taxonomy channels.

## Day 3 - 2026-12-16 - Event ingestion pipeline

- Kafka configuration (`src/config/kafka.ts`): `notification-events`
  (12 partitions, keyed by `user_id` hash), `notification-critical`
  (6 partitions, CRITICAL/priority-1 events), `notification-dlq`
  (3 partitions, 30-day retention). Partition/replication/retention
  numbers are labelled assumptions; the brief names only the topics and
  partition key. Idempotent producer config (`enable.idempotence=true`,
  `acks=all`) and manual-commit consumer-group config.
- Serialisation (`src/events/serialisation/`): JSON wire format with
  schema-version headers, exported JSON Schema and Avro envelope
  definitions, unknown-major-version rejection, payload re-validation
  on consume.
- Dedup (`src/notifications/engine/dedup.ts`): Redis `SET NX PX` TTL
  claims in `ingest:`/`process:` namespaces (24h TTL assumed, brief is
  silent), Redis-shaped store plus in-memory fake.
- Enrichment (`src/notifications/engine/enrichment.ts`): user context
  provider interface, preference hierarchy system -> segment -> user ->
  user-category; unknown users dead-letter.
- Routing engine (`src/notifications/routing/`): brief A3.2 priorities
  (regulatory override, preferences, delivery ordering, cost rules)
  with A3.1 channel characteristics and an explainable decision record
  per channel.
- Producer/consumer (`src/events/ingestion/`): at-least-once manual
  offsets, redelivery absorbed by dedup, transient failures deferred
  uncommitted, poison records to `notification-dlq`. Integration tests
  produce -> consume -> route, plus unit tests for config, serialisation,
  dedup and routing.
- No Kafka, Redis or Docker on the development VM: everything runs
  against in-memory fakes behind interfaces. Recorded honestly in
  `docs/ingestion-pipeline.md`, not claimed as broker-verified.
- AI acceleration: pipeline modules, tests and docs drafted with AI
  assistance and reviewed against brief Sections A3.1/A3.2 and Day 3.

## Day 2 - 2026-12-14 - Database schema and event models

- Plain SQL migrations (`src/database/migrations/001`-`005`): enums, users,
  user_preferences, consent_records with an immutability trigger, templates,
  delivery_providers, notifications monthly range-partitioned by
  `created_at` (Dec 2026-Jun 2027 plus default partition and a
  partition-creation helper), notification_state_log, dead_letter_queue, and
  indexes. Plain SQL chosen over Knex/Prisma because the schema is
  PostgreSQL-specific and no database runs on the dev VM; deviation recorded
  in the migrations README. Index design is an assumption: brief Section
  A8.2's index list was not fully extracted, so indexes follow the brief's
  stated access patterns (labelled in `005_indexes.sql` and
  `docs/database-schema.md`).
- Deterministic seed generator for 1,000 fictional test users
  (`src/database/seeds/generate-test-users.ts`, seeded PRNG, idempotent
  INSERT output; no generated rows committed).
- TypeScript interfaces for all 25 events plus taxonomy metadata
  (`src/events/models/`), Zod validators with strict payload schemas and a
  discriminated union on `event_type` (`src/events/validators/`), and an
  event factory that fills id/timestamp/priority/idempotency key and
  round-trips through the validator.
- Unit tests for validators, factory and seed generator (brief minimum: 20
  validator cases).
- `docs/database-schema.md` with ER diagram, partitioning and index rationale.
- Migrations not yet executed against PostgreSQL: Docker is unavailable on
  the development VM. Recorded honestly, not claimed as verified.
- AI acceleration: schema, validators, tests and docs were drafted with AI
  assistance and reviewed against the brief taxonomy and API contracts.

## Day 1 - 2026-12-13 - Project setup and architecture design

- Node.js/TypeScript strict project scaffold, ESLint and Prettier, brief
  repository structure, Docker Compose for PostgreSQL 15, Redis 7, Kafka and
  RabbitMQ, `.env.example`, architecture doc with C4 diagrams, event
  taxonomy for 25 events, OpenAPI 3.0 contracts, README with ADRs.
- AI acceleration: scaffold, taxonomy and architecture docs drafted with AI
  assistance from the brief.
