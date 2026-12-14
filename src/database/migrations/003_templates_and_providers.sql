-- 003: templates and delivery_providers.
-- Created before notifications so notifications can reference them.

BEGIN;

CREATE TABLE templates (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Template ID convention from the brief: EVENTCODE-vN, e.g. TXNX-001-v2.
  template_key TEXT NOT NULL CHECK (template_key ~ '^(TXNX|RISK|SIPX|MKTX|REGX)-[0-9]{3}-v[0-9]+$'),
  event_code  TEXT NOT NULL CHECK (event_code ~ '^(TXNX|RISK|SIPX|MKTX|REGX)-[0-9]{3}$'),
  channel     channel NOT NULL,
  locale      TEXT NOT NULL DEFAULT 'en'
              CHECK (locale IN ('en', 'hi', 'mr', 'ta', 'te')),
  version     INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  ab_variant  TEXT,                            -- NULL = not in an A/B test
  subject     TEXT,                            -- email only
  body        TEXT NOT NULL,                   -- Handlebars source
  variables   JSONB NOT NULL DEFAULT '[]'::jsonb, -- required personalisation fields
  is_active   BOOLEAN NOT NULL DEFAULT TRUE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (event_code, channel, locale, version, ab_variant)
);

CREATE TABLE delivery_providers (
  id                     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  provider_key           TEXT NOT NULL UNIQUE,  -- e.g. 'msg91', 'twilio', 'fcm', 'apns'
  channel                channel NOT NULL,
  display_name           TEXT NOT NULL,
  priority               INTEGER NOT NULL DEFAULT 1, -- lower = tried first (failover order)
  is_active              BOOLEAN NOT NULL DEFAULT TRUE,
  -- Non-secret configuration only. API keys come from environment variables
  -- and are never stored here.
  config                 JSONB NOT NULL DEFAULT '{}'::jsonb,
  rate_limit_per_minute  INTEGER CHECK (rate_limit_per_minute > 0),
  circuit_breaker_state  circuit_state NOT NULL DEFAULT 'CLOSED',
  consecutive_failures   INTEGER NOT NULL DEFAULT 0,
  last_health_check_at   TIMESTAMPTZ,
  created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMIT;
