-- 005: indexes.
--
-- ASSUMPTION (recorded, not a brief fact): brief Section A8.2's index list was
-- not fully extracted into the project plan (open question 4), so these
-- indexes are designed from the access patterns the brief does state:
-- per-user notification history, status-driven delivery/retry scans, event
-- analytics by code and time, DLQ triage, consent lookups, template and
-- provider selection. Reconcile against A8.2 if the full text is checked.
--
-- Indexes on the partitioned parent propagate to all partitions.

BEGIN;

-- Users: contact lookup for delivery and DND checks.
CREATE UNIQUE INDEX idx_users_email_lower
  ON users (lower(email)) WHERE email IS NOT NULL AND deleted_at IS NULL;
CREATE INDEX idx_users_phone ON users (phone_e164) WHERE phone_e164 IS NOT NULL;
CREATE INDEX idx_users_segment ON users (segment);

-- Notifications: history per user (frequency caps, user timeline).
CREATE INDEX idx_notifications_user_created
  ON notifications (user_id, created_at DESC);
-- Delivery workers and analytics scan by status within a time window.
CREATE INDEX idx_notifications_status_created
  ON notifications (status, created_at DESC);
-- Partial index for the hot queue: only rows still awaiting delivery.
CREATE INDEX idx_notifications_pending
  ON notifications (priority, scheduled_for)
  WHERE status IN ('QUEUED', 'RETRYING');
-- Analytics by event type over time (delivery rates, cost per event).
CREATE INDEX idx_notifications_event_created
  ON notifications (event_code, created_at DESC);
-- Correlation lookup for tracing one request end to end.
CREATE INDEX idx_notifications_correlation
  ON notifications (correlation_id, created_at);
-- BRIN for cheap time-range scans on very large partitions (Day 10 analytics).
CREATE INDEX idx_notifications_created_brin
  ON notifications USING BRIN (created_at);
-- Payload lookups (e.g. by stock/fund) without a schema change.
CREATE INDEX idx_notifications_payload_gin
  ON notifications USING GIN (payload jsonb_path_ops);

-- State log: full history for one notification, and transition analytics.
CREATE INDEX idx_state_log_notification
  ON notification_state_log (notification_id, created_at);
CREATE INDEX idx_state_log_to_status_created
  ON notification_state_log (to_status, created_at DESC);

-- DLQ: triage list and retry scheduler.
CREATE INDEX idx_dlq_status_retry
  ON dead_letter_queue (status, next_retry_at)
  WHERE status = 'pending';
CREATE INDEX idx_dlq_user_created
  ON dead_letter_queue (user_id, created_at DESC);
CREATE INDEX idx_dlq_classification
  ON dead_letter_queue (classification, created_at DESC);

-- Consent: latest record per user/channel decides current consent.
CREATE INDEX idx_consent_user_channel_recorded
  ON consent_records (user_id, channel, recorded_at DESC);

-- Templates: render-time lookup of the active version for a locale.
CREATE INDEX idx_templates_lookup
  ON templates (event_code, channel, locale, version DESC)
  WHERE is_active;

-- Providers: failover order per channel among active providers.
CREATE INDEX idx_providers_channel_priority
  ON delivery_providers (channel, priority)
  WHERE is_active;

COMMIT;
