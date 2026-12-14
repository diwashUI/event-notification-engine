-- 004: notifications (monthly range-partitioned by created_at),
-- notification_state_log and dead_letter_queue.
--
-- Partitioning notes: the primary key and unique constraints of a partitioned
-- table must include the partition key, so the PK is (id, created_at) and the
-- idempotency uniqueness is (idempotency_key, created_at). Cross-month dedup
-- is additionally guarded by the Redis dedup key at ingestion (Day 3).
-- Child tables reference the composite (id, created_at) key.

BEGIN;

CREATE TABLE notifications (
  id               UUID NOT NULL DEFAULT gen_random_uuid(),
  event_id         UUID NOT NULL,
  user_id          UUID NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  event_code       TEXT NOT NULL CHECK (event_code ~ '^(TXNX|RISK|SIPX|MKTX|REGX)-[0-9]{3}$'),
  category         event_category NOT NULL,
  urgency          urgency NOT NULL,
  priority         SMALLINT NOT NULL CHECK (priority BETWEEN 1 AND 4), -- 1 = highest
  classification   classification NOT NULL,
  source_system    TEXT NOT NULL,
  status           notification_status NOT NULL DEFAULT 'CREATED',
  channels_targeted channel[] NOT NULL DEFAULT '{}',
  payload          JSONB NOT NULL DEFAULT '{}'::jsonb,
  template_id      UUID REFERENCES templates (id) ON DELETE SET NULL,
  provider_id      UUID REFERENCES delivery_providers (id) ON DELETE SET NULL,
  idempotency_key  TEXT NOT NULL,
  correlation_id   UUID NOT NULL DEFAULT gen_random_uuid(),
  attempt_count    INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  cost_paisa       INTEGER CHECK (cost_paisa >= 0),
  latency_ms       INTEGER CHECK (latency_ms >= 0),
  scheduled_for    TIMESTAMPTZ,               -- quiet-hours / digest release time
  sent_at          TIMESTAMPTZ,
  delivered_at     TIMESTAMPTZ,
  read_at          TIMESTAMPTZ,
  failure_reason   TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (id, created_at),
  UNIQUE (idempotency_key, created_at)
) PARTITION BY RANGE (created_at);

-- Helper: create the monthly partition covering the given month start.
CREATE OR REPLACE FUNCTION create_notifications_partition(month_start DATE)
RETURNS void AS $$
DECLARE
  partition_name TEXT := 'notifications_' || to_char(month_start, 'YYYY_MM');
BEGIN
  EXECUTE format(
    'CREATE TABLE IF NOT EXISTS %I PARTITION OF notifications '
    'FOR VALUES FROM (%L) TO (%L)',
    partition_name,
    month_start,
    (month_start + INTERVAL '1 month')::date
  );
END;
$$ LANGUAGE plpgsql;

-- Initial window: Dec 2026 to Jun 2027, plus a default partition so an
-- out-of-window insert can never fail. A monthly job calls the helper above
-- ahead of time in production (documented in docs/database-schema.md).
SELECT create_notifications_partition(d::date)
FROM generate_series(DATE '2026-12-01', DATE '2027-06-01', INTERVAL '1 month') AS d;

CREATE TABLE notifications_default PARTITION OF notifications DEFAULT;

-- Every lifecycle transition, persisted with actor and metadata (event
-- sourcing / audit). Append-only by convention; analytics read from here.
CREATE TABLE notification_state_log (
  id                      BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  notification_id         UUID NOT NULL,
  notification_created_at TIMESTAMPTZ NOT NULL,
  from_status             notification_status,  -- NULL for the CREATED entry
  to_status               notification_status NOT NULL,
  actor                   TEXT NOT NULL,        -- e.g. 'ingestion', 'router', 'provider:msg91'
  metadata                JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (notification_id, notification_created_at)
    REFERENCES notifications (id, created_at) ON DELETE CASCADE
);

CREATE TABLE dead_letter_queue (
  id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  notification_id         UUID NOT NULL,
  notification_created_at TIMESTAMPTZ NOT NULL,
  user_id                 UUID NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  event_code              TEXT NOT NULL,
  channel                 channel NOT NULL,
  classification          dlq_classification NOT NULL,
  failure_reason          TEXT NOT NULL,
  payload                 JSONB NOT NULL DEFAULT '{}'::jsonb,
  attempt_count           INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  status                  dlq_status NOT NULL DEFAULT 'pending',
  first_failed_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_failed_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  next_retry_at           TIMESTAMPTZ,
  resolved_at             TIMESTAMPTZ,
  resolved_by             TEXT,
  created_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (notification_id, notification_created_at)
    REFERENCES notifications (id, created_at) ON DELETE CASCADE
);

COMMIT;
