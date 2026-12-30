# Retry strategy and dead letter queue (Day 9)

Brief Day 9 and Section A9. Code: `src/delivery/retry/`, dashboard
API in `src/api/routes/dlq.ts`.

## Backoff and priority policies (A9.1, verbatim)

`retryDelay = min(baseDelay * 2^(attempt-1) + jitter(0, 1000ms),
maxDelay)` for 1-based retry attempts, matching A9.1's worked
example (base 1000ms: attempt 1 ~1-2s, 2 ~2-3s, 3 ~4-5s).

| Priority | Max retries | Base delay | Max delay |
| --- | --- | --- | --- |
| CRITICAL | 10 | 500ms | 60s |
| HIGH | 5 | 1s | 5min |
| MEDIUM | 3 | 5s | 30min |
| LOW | 2 | 30s | 2h |

A9.1 labels LOW as "(5)"; the ingestion API priority enum is 1..4
(LOW = 4). Retry numbers are unaffected; recorded here so the
discrepancy is visible, not silently resolved.

## Scheduling

Retries sit in a Redis sorted set, `ZADD` with the retry timestamp
as score, `ZRANGEBYSCORE -inf now` to find due work, claimed
atomically so two workers never retry the same notification
(Lua script in production). No Redis runs on the dev VM, so
`InMemorySortedSet` implements the same semantics in-process
(unique members, score update on re-add, score-then-lexicographic
ordering, inclusive ranges) behind the `RetryScheduler` interface.
Nothing here was verified against a real Redis.

## Retry budget

A rolling-window cap on scheduled retries per provider key prevents
retry storms and the thundering herd when a provider recovers
(brief Part C failure mode). The brief gives no numbers: defaults
(600 retries/minute/provider, CRITICAL bypasses like the frequency
caps) are labelled assumptions in `retry-budget.ts`, overridable.
Budget-shed failures go to the DLQ as transient with reason
`retry_budget_exhausted`, replayable by an operator, instead of
hammering a recovering provider.

## Classification and DLQ flow

Every failure is classified before any retry decision:

- **configuration** (401/403, invalid API key, sender ID not
  approved, template not found): straight to DLQ, retrying cannot
  fix credentials or config.
- **permanent** (invalid recipient/token, bounced, opted out,
  other 4xx): straight to DLQ.
- **transient** (429, 5xx, timeout, quota, circuit open): retry
  while the priority policy and budget allow, then DLQ.

Unknown failures follow the provider's Day 7 `retryable` flag and
default to permanent, never retry blindly. DLQ entries mirror the
Day 2 `dead_letter_queue` table and `dlq_status` enum
(pending/retrying/resolved/discarded) in an in-memory store; no
PostgreSQL/RabbitMQ runs on this VM.

## Dashboard API and alerting

- `GET /api/v1/dlq` list with `classification`, `status`,
  `channel`, `event_code`, `reason` filters plus limit/offset.
- `GET /api/v1/dlq/stats` depth and counts by classification.
- `POST /api/v1/dlq/:id/retry` manual retry with a fresh attempt
  budget; entry is `retrying` until it resolves or fails back to
  `pending`. `POST /api/v1/dlq/:id/discard` discards. Resolved or
  discarded entries return 409, unknown ids 404, bad filters 422.
- Brief A10.1 makes DLQ management ADMIN-only; JWT/RBAC middleware
  lands Day 12, so these handlers are unauthenticated today and
  must not be exposed as-is. Recorded, not faked.
- Depth alerting per the brief alerting table: depth > 100
  sustained > 5 minutes is CRITICAL, page on-call.
  `DlqDepthMonitor` fires once per episode and resets on recovery;
  the `notification_dlq_depth` Prometheus gauge lands Day 10.
