-- 002: users, user_preferences, consent_records.

BEGIN;

CREATE TABLE users (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  external_id     TEXT NOT NULL UNIQUE,          -- user_id from the ingestion API
  display_name    TEXT NOT NULL,
  email           TEXT,
  phone_e164      TEXT,                          -- e.g. +919876543210
  locale          TEXT NOT NULL DEFAULT 'en'
                  CHECK (locale IN ('en', 'hi', 'mr', 'ta', 'te')),
  timezone        TEXT NOT NULL DEFAULT 'Asia/Kolkata',  -- IANA name
  segment         TEXT NOT NULL DEFAULT 'retail',
  dnd_registered  BOOLEAN NOT NULL DEFAULT FALSE, -- TRAI DND registry flag (simulated, Day 6)
  whatsapp_opt_in BOOLEAN NOT NULL DEFAULT FALSE, -- separate WhatsApp consent
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at      TIMESTAMPTZ
);

CREATE TABLE user_preferences (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id              UUID NOT NULL UNIQUE REFERENCES users (id) ON DELETE CASCADE,
  -- Per-channel and per-category toggles, e.g. {"sms": true, "email": false}
  -- and {"TXNX": {"sms": true}}. Regulatory overrides are applied at routing
  -- time, never stored here (preference hierarchy, brief Part A).
  channel_preferences  JSONB NOT NULL DEFAULT '{}'::jsonb,
  category_preferences JSONB NOT NULL DEFAULT '{}'::jsonb,
  digest_mode          digest_mode NOT NULL DEFAULT 'immediate',
  quiet_hours_enabled  BOOLEAN NOT NULL DEFAULT TRUE,
  quiet_hours_start    TIME NOT NULL DEFAULT '21:00',  -- brief default 21:00-08:00
  quiet_hours_end      TIME NOT NULL DEFAULT '08:00',
  version              INTEGER NOT NULL DEFAULT 1,     -- optimistic locking / cache invalidation
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Immutable consent audit log: rows are only ever inserted. The trigger
-- below enforces that at the database level, not just in application code.
CREATE TABLE consent_records (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id        UUID NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  channel        channel NOT NULL,
  action         consent_action NOT NULL,
  classification classification,               -- NULL = applies to both
  source         TEXT NOT NULL,                -- e.g. 'signup', 'preference_api', 'sms_stop'
  evidence       JSONB NOT NULL DEFAULT '{}'::jsonb,
  recorded_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE OR REPLACE FUNCTION forbid_consent_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'consent_records is an immutable audit log';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER consent_records_immutable
  BEFORE UPDATE OR DELETE ON consent_records
  FOR EACH ROW EXECUTE FUNCTION forbid_consent_mutation();

COMMIT;
