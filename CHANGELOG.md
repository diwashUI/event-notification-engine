# Changelog

Daily log for the 15-day build. Per brief Part E4, entries note where AI
significantly accelerated a task.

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
