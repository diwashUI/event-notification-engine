# Event-Driven Notification Engine

Multi-channel notification back-end for financial events. Zetheta Full Stack
Engineer Project 1D (project code BE-6B), built over 15 days.

Processes 25+ financial event types (transaction alerts, margin calls, SIP
reminders, price alerts, regulatory notices) and delivers them across SMS,
email, push, WhatsApp, and in-app channels, with user preference management,
TRAI DND compliance, frequency capping, quiet hours, template personalisation
and localisation, delivery tracking, dead-letter queue with retry, and a
real-time analytics pipeline.

## Status

Day 10 of 15: analytics pipeline. Event-sourced aggregation over
notification_state_log transitions, Redis-shaped real-time counters
(hash per day and channel, ingestion lag gauge), sliding-window
hourly/daily/weekly buckets, delivery-rates API in the Appendix A
shape (summary, by channel, by priority with P50/P95/P99 latency,
frequency-cap hits, DND blocks split by classification, cost
summary), channel-performance, opt-out-trends and cost APIs,
Prometheus /metrics, BRIN-indexed historical SQL written against
the Day 2 schema, and a labelled deterministic mock dashboard. No
Redis or PostgreSQL ran; counters are an in-memory fake behind the
production interface and the SQL is unexecuted, stated honestly.
See [docs/analytics-pipeline.md](docs/analytics-pipeline.md).
Day 9 delivered retry strategy and DLQ. Exponential backoff with
jitter and the brief A9.1 priority policies (CRITICAL 10 retries
at 500ms base, LOW 2 at 30s base), Redis sorted-set scheduling
semantics (ZADD score = retry timestamp, atomic claim of due
retries) in an in-memory fake, a per-provider retry budget against
retry storms (CRITICAL bypasses; numbers labelled assumptions,
the brief gives none), automated DLQ classification
(transient/permanent/configuration; permanent and configuration
failures skip retry entirely), a DLQ dashboard API
(list/filter/manual retry/discard/stats), and depth alerting at
the brief threshold (depth over 100 for over 5 minutes pages
on-call). No Redis, RabbitMQ or PostgreSQL ran; fakes sit behind
the production interfaces. See [docs/retry-dlq.md](docs/retry-dlq.md).
Day 8 delivered delivery routing and failover. Priority-weighted
channel scoring by urgency (delivery, latency, engagement, cost;
weights labelled assumptions), provider failover MSG91 -> Twilio
and FCM -> APNS (APNS provider built today, per-provider device
token), per-provider circuit thresholds, CRITICAL/HIGH parallel
fan-out versus MEDIUM/LOW first-success channel failover, DND
blocks that never fail over, idempotency keys reused through the
provider switch with replay protection, and ack tracking that
folds provider callbacks monotonically. Proven by failover
simulation tests against scripted mock transports; no live
provider ran. See [docs/routing-failover.md](docs/routing-failover.md).
Day 7 delivered multi-channel delivery providers. MSG91 and Twilio
SMS (failover order, DND guard re-run at dispatch), email
(Nodemailer/Ethereal shape), FCM HTTP v1 push, WhatsApp Cloud API
and in-app (Socket.io shape) behind the brief A3.3
send/status/validate/quota interface, with per-provider rate
limiting, daily quota accounting, idempotency-key dedup, DLR and
status-webhook parsing, health checks, and circuit breaking (5
failures in 60s opens, 60s open, single half-open probe). No
provider credentials exist on the dev VM, so providers default to
mock transports speaking the real wire shapes and only call
sandbox endpoints when env credentials are present; Nodemailer
and Socket.io are interface-shaped fakes, not installed deps. See
[docs/delivery-providers.md](docs/delivery-providers.md). Day 6
delivered DND compliance and frequency capping. TRAI DND
registry mirror with simulated daily refresh and lookup cache,
TRANSACTIONAL/PROMOTIONAL classification (transactional exempt,
promotional blocked for Category 1 registrations), immutable
consent audit log with separate WhatsApp opt-in, DND check as the
last step before SMS dispatch (`guardSmsDispatch` hook for Day 7
providers), frequency caps (global 12/day rolling 24h with CRITICAL
bypass, SMS 5 / Push 8 / Email 3 with regulatory bypass,
per-category 3/hour with margin calls always sent, 15-minute
same-event cooldown, digest suggestion past 8/day), and quiet hours
(default 21:00-08:00 user IANA timezone, minimum 6-hour window,
queue to active window, CRITICAL bypass with audit, morning digest
past 5 queued). See [docs/compliance.md](docs/compliance.md).
Registry, cache, cap store and queue are in-memory fakes behind
interfaces on this VM; atomic cap semantics are simulated in-process
(Redis Lua sketch documented, not run). Day 5 delivered the user
preference system. Preference REST API
(`GET`/`PUT /api/v1/users/:userId/preferences`, Appendix A shape, PUT
returns warnings and `cache_invalidated`), hierarchy resolver (system
defaults, segment overrides, user explicit, regulatory override last
and never stored), cache-first reads with invalidation on update,
default preferences created on first access, per-category digest
modes (immediate/hourly/daily, CRITICAL bypasses), preference
analytics counters, and routing integration so stored preferences
steer non-mandatory events but never mandates. See
[docs/preference-system.md](docs/preference-system.md). No web
framework is installed yet, so handlers are framework-agnostic with a
node:http adapter; PostgreSQL and Redis are in-memory fakes behind
interfaces on this VM. Day 4 delivered the template engine and
personalisation. Handlebars with
currency/date/truncation helpers, a template registry with versioning
(`EVENTCODE-vN`) and deterministic A/B selection, required-field
validation, a personalisation pipeline (derived fields, localised
greetings, missing-data defaults), localisation in English, Hindi,
Marathi, Tamil and Telugu with English fallback, and intelligent
single-segment SMS truncation (160 GSM-7 / 70 UCS-2). Templates exist
for all 25 events on every taxonomy channel in all five locales (284
definitions including v2 refreshes and A/B challengers). See
[docs/template-engine.md](docs/template-engine.md). Non-English copy is
example translation needing native review. Day 3 delivered the event
ingestion pipeline (Kafka topics, idempotent producer, manual-commit
consumer, serialisation, enrichment, A3.2 routing, Redis-style dedup;
see [docs/ingestion-pipeline.md](docs/ingestion-pipeline.md)); Docker,
Kafka and Redis are not available on the development VM, so it runs
against in-memory fakes behind interfaces and no live broker has run
yet. Day 2 delivered the database schema, seed generator, event models
and validators (see [docs/database-schema.md](docs/database-schema.md);
migrations also wait for the Compose stack). Feature modules land day
by day; see `CHANGELOG.md`.

## Architecture

See [docs/architecture.md](docs/architecture.md) for C4 diagrams, the event
processing pipeline, and technology decisions. Event definitions:
[docs/event-taxonomy.yaml](docs/event-taxonomy.yaml). API contracts:
[docs/api-specification.yaml](docs/api-specification.yaml).

Pipeline in one line: ingest (Kafka) → enrich with user context and preferences
→ route by regulatory mandate, preferences, delivery history, cost → compliance
gates (frequency cap, quiet hours, DND) → render localised template → deliver
via RabbitMQ priority queues and per-channel providers with circuit breaking and
failover → track every state transition → retry with backoff or DLQ → analytics.

## Architecture decision records

- **Kafka for ingestion, RabbitMQ for delivery.** Kafka gives replayable,
  high-volume event streaming with per-user ordering by partition key; RabbitMQ
  gives priority queues and dead-letter routing for delivery. Each broker does
  the job the brief assigns it.
- **PostgreSQL as system of record, Redis as fast state.** Notifications and the
  state log need durability, partitioning, and audit; caps, dedup keys, retry
  scheduling, and counters need atomic in-memory operations.
- **Regulatory override sits above preferences.** SEBI-mandated channels cannot
  be disabled by users; the routing engine enforces this before any preference
  is read.
- **DND check last before SMS dispatch.** Classification and consent are resolved
  during routing, but the registry lookup runs immediately before sending, so a
  same-day opt-out is honoured.
- **Providers behind one interface.** SMS, email, push, WhatsApp, and in-app
  implementations share send/status/validate/quota, so failover and circuit
  breaking are uniform.
- **Sandbox providers only.** No real credentials in the repo; provider keys come
  from environment variables, mocks are the default.

## Setup (infrastructure)

Requires Docker and Docker Compose.

```bash
cp .env.example .env   # fill in passwords; never commit .env
docker compose up -d   # PostgreSQL 15, Redis 7, Kafka, RabbitMQ
```

The application container joins Compose on Day 14 with the multi-stage
Dockerfile. Local Node development: Node.js 20 LTS, `npm install`,
`npm run build`, `npm test`, `npm run lint`.

## Repository layout

Follows the brief structure: `src/` (events, notifications, delivery, templates,
preferences, compliance, analytics, api, database, config, utils), `tests/`
(unit, integration, e2e, load), `docs/`, `templates/`, `scripts/`.

## License

Built as a Zetheta internship project. The example platform name in templates
and docs is fictional.
