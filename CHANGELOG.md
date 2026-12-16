# Changelog

Daily log for the 15-day build. Per brief Part E4, entries note where AI
significantly accelerated a task.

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
