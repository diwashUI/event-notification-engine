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

Day 2 of 15: database schema and event models. Plain SQL migrations for all
eight tables (users, notifications monthly-partitioned by `created_at`,
notification_state_log, dead_letter_queue, user_preferences, templates,
delivery_providers, consent_records), a deterministic 1,000-user seed
generator, TypeScript interfaces and Zod validators for all 25 events, an
event factory, and validator unit tests. See
[docs/database-schema.md](docs/database-schema.md). Migrations have not been
executed yet: Docker is not available on the development VM, so first real
execution waits for the Compose stack. Feature modules land day by day; see
`CHANGELOG.md`.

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
