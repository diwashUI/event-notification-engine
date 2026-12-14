# Migrations

Plain SQL migrations, applied in filename order. Chosen over Knex/Prisma for
Day 2 because the schema uses PostgreSQL-specific features (monthly range
partitioning, enum types, partial and BRIN/GIN indexes, an immutability
trigger) that are clearest expressed directly in SQL, and because there is no
database running on the development VM to drive an ORM migration tool
against. The brief allows Knex/Prisma/TypeORM; plain SQL is recorded here as
a deliberate, documented deviation with the same deliverable shape.

## Apply (requires the Compose PostgreSQL service)

```bash
docker compose up -d postgres
for f in src/database/migrations/0*.sql; do
  psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f "$f"
done
```

Each file runs in its own transaction. There are no down migrations yet;
before production use, add reversible counterparts per file.

## Verification status

Honest status as of Day 2: Docker is not installed on the development VM, so
these migrations have **not** been executed against a live PostgreSQL yet.
They are written to PostgreSQL 15 syntax and reviewed by hand; first real
execution happens when the Compose stack is available. Do not claim
otherwise.

| File | Contents |
| --- | --- |
| `001_extensions_and_enums.sql` | pgcrypto, channel/urgency/status and other enums |
| `002_users_preferences_consent.sql` | users, user_preferences, consent_records (+ immutability trigger) |
| `003_templates_and_providers.sql` | templates, delivery_providers |
| `004_notifications_partitioned.sql` | notifications (monthly partitions Dec 2026-Jun 2027 + default), notification_state_log, dead_letter_queue |
| `005_indexes.sql` | Indexes (see assumption note in the file and docs/database-schema.md) |
