# Changelog

Daily log for the 15-day build. Per brief Part E4, entries note where AI
significantly accelerated a task.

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
