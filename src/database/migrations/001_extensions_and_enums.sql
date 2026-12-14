-- 001: extensions and enum types.
-- Plain SQL migrations (no ORM): applied in filename order with psql.
-- PostgreSQL 15+ (docker-compose.yml). gen_random_uuid() is core since PG13.

BEGIN;

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TYPE channel AS ENUM ('sms', 'email', 'push', 'whatsapp', 'in_app', 'call');
CREATE TYPE urgency AS ENUM ('CRITICAL', 'HIGH', 'MEDIUM', 'LOW');
CREATE TYPE classification AS ENUM ('TRANSACTIONAL', 'PROMOTIONAL');
CREATE TYPE event_category AS ENUM ('TXNX', 'RISK', 'SIPX', 'MKTX', 'REGX');

-- Lifecycle state machine (brief Part A): main path plus side states.
CREATE TYPE notification_status AS ENUM (
  'CREATED', 'ENRICHED', 'ROUTED', 'QUEUED', 'SENT', 'DELIVERED', 'READ',
  'CAPPED', 'QUIET', 'DND', 'FAILED', 'RETRYING', 'DLQ', 'BOUNCED'
);

CREATE TYPE digest_mode AS ENUM ('immediate', 'hourly', 'daily');
CREATE TYPE consent_action AS ENUM ('opt_in', 'opt_out');
CREATE TYPE dlq_classification AS ENUM ('transient', 'permanent', 'configuration');
CREATE TYPE dlq_status AS ENUM ('pending', 'retrying', 'resolved', 'discarded');
CREATE TYPE circuit_state AS ENUM ('CLOSED', 'OPEN', 'HALF_OPEN');

COMMIT;
