# Database schema

PostgreSQL 15+ is the system of record. Migrations are plain SQL files in
`src/database/migrations/`, applied in filename order (see that folder's
README for why plain SQL was chosen over Knex/Prisma, and for the honest
verification status: not yet executed, no Docker/database on the dev VM).

## Entity relationship diagram

```mermaid
erDiagram
  users ||--o| user_preferences : "has"
  users ||--o{ consent_records : "grants/revokes"
  users ||--o{ notifications : "receives"
  users ||--o{ dead_letter_queue : "owns failed"
  templates ||--o{ notifications : "renders"
  delivery_providers ||--o{ notifications : "delivers via"
  notifications ||--o{ notification_state_log : "transitions"
  notifications ||--o{ dead_letter_queue : "fails into"
```

## Tables

| Table | Purpose | Key points |
| --- | --- | --- |
| `users` | Recipients | `external_id` is the ingestion API `user_id`; locale in en/hi/mr/ta/te; IANA timezone; `dnd_registered` and `whatsapp_opt_in` flags; soft delete via `deleted_at` |
| `user_preferences` | Per-user channel/category toggles | One row per user; JSONB preference maps; digest mode; quiet hours default 21:00-08:00; `version` for cache invalidation. Regulatory overrides are applied at routing time, never stored |
| `consent_records` | Immutable opt-in/opt-out audit log | Insert-only, enforced by a trigger that raises on UPDATE/DELETE; latest row per user/channel is current consent |
| `templates` | Handlebars templates | Key convention `EVENTCODE-vN`; unique per event/channel/locale/version/A-B variant; `variables` lists required personalisation fields |
| `delivery_providers` | SMS/email/push/WhatsApp/in-app providers | Failover `priority` per channel; circuit-breaker state and failure count; `config` holds non-secret settings only, keys come from env vars |
| `notifications` | One row per notification | Monthly range-partitioned by `created_at`; payload JSONB; status from the lifecycle state machine; `cost_paisa`, `latency_ms`, delivery timestamps for analytics |
| `notification_state_log` | Every lifecycle transition | Append-only; `from_status` NULL for CREATED; actor + metadata JSONB; source for event-sourced analytics |
| `dead_letter_queue` | Failed deliveries awaiting triage | Classification transient/permanent/configuration; attempt count; retry scheduling; manual resolve/discard fields |

Enum types (`channel`, `urgency`, `classification`, `event_category`,
`notification_status`, `digest_mode`, `consent_action`, `dlq_classification`,
`dlq_status`, `circuit_state`) keep invalid states out of the database, not
just out of the application.

## Partitioning

`notifications` is range-partitioned monthly on `created_at`, the natural
retention and analytics boundary at millions of rows per day: old months can
be detached/archived, and time-window queries prune to a few partitions.

- Initial partitions: Dec 2026 to Jun 2027, plus a `notifications_default`
  partition so an out-of-window insert can never fail.
- `create_notifications_partition(month_start)` creates a month on demand; a
  monthly job should call it ahead of time in production.
- PostgreSQL requires the partition key in every unique constraint, so the
  primary key is `(id, created_at)` and idempotency uniqueness is
  `(idempotency_key, created_at)`. `notification_state_log` and
  `dead_letter_queue` therefore reference the composite key, and cross-month
  dedup is additionally guarded by the Redis dedup key at ingestion (Day 3).

## Indexes

**Assumption, recorded honestly:** brief Section A8.2's index list was not
fully extracted into the project plan (open question 4 in the plan), so these
indexes are designed from the access patterns the brief does state, not
copied from A8.2. Reconcile if the full A8.2 text is checked later.

| Index | Serves |
| --- | --- |
| `idx_users_email_lower` (unique, partial) | Contact lookup, one live account per email |
| `idx_users_phone`, `idx_users_segment` | SMS/DND lookup, segment preference overrides |
| `idx_notifications_user_created` | Per-user history, frequency-cap windows |
| `idx_notifications_status_created` | Delivery scans, status analytics |
| `idx_notifications_pending` (partial QUEUED/RETRYING) | Hot delivery queue by priority/schedule |
| `idx_notifications_event_created` | Delivery-rate and cost analytics per event |
| `idx_notifications_correlation` | End-to-end tracing of one request |
| `idx_notifications_created_brin` | Cheap time-range scans on large partitions |
| `idx_notifications_payload_gin` | Payload lookups (stock/fund) without schema change |
| `idx_state_log_notification` | Full state history for one notification |
| `idx_state_log_to_status_created` | Transition analytics (e.g. DND blocks per day) |
| `idx_dlq_status_retry` (partial pending) | DLQ retry scheduler |
| `idx_dlq_user_created`, `idx_dlq_classification` | DLQ triage filters |
| `idx_consent_user_channel_recorded` | Latest consent per user/channel |
| `idx_templates_lookup` (partial active) | Render-time template selection |
| `idx_providers_channel_priority` (partial active) | Provider failover order |

Indexes declared on the partitioned parent propagate to every partition.

## Seed data

`src/database/seeds/generate-test-users.ts` deterministically generates
1,000 fictional test users (seeded PRNG, example.com emails) and renders an
idempotent `INSERT ... ON CONFLICT (external_id) DO NOTHING`. No 1,000-row
file is committed; generate it when a database is available:

```bash
npm run build
node dist/src/database/seeds/generate-test-users.js > /tmp/seed-users.sql
psql "$DATABASE_URL" -f /tmp/seed-users.sql
```

## Event models

TypeScript interfaces for all 25 events live in `src/events/models/`
(payload fields mirror `docs/event-taxonomy.yaml` personalisation fields),
Zod validators in `src/events/validators/` (strict payloads, discriminated
union on `event_type`, Appendix A field-error shape), and the event factory
fills `event_id`, `timestamp`, taxonomy-derived `priority` and a default
`idempotency_key`, then round-trips through the validator.
