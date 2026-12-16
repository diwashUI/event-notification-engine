# Event ingestion pipeline (Day 3)

Kafka-based ingestion with enrichment, A3.2 routing and Redis dedup.
Code: `src/config/kafka.ts`, `src/events/ingestion/`,
`src/events/serialisation/`, `src/notifications/engine/` (dedup,
enrichment), `src/notifications/routing/`.

## Honest verification status

Docker, Kafka and Redis are not available on the development VM, so no
broker or Redis server has run yet. The producer, consumer and dedup
store depend on narrow interfaces (`MessageBroker`, `DedupStore`,
`UserContextProvider`, `RoutedNotificationSink`) with in-memory fakes
that model the semantics the pipeline relies on: partitioned append-only
logs, consumer-group committed offsets with redelivery until commit, and
Redis `SET NX PX` claim semantics. Integration tests
(`tests/integration/ingestion-pipeline.test.ts`) verify produce ->
consume -> enrich -> route against those fakes. A real KafkaJS/ioredis
adapter is the remaining wiring step once the Compose stack can run;
the configuration objects it must use are already defined and tested.

## Topics

| Topic | Purpose | Partitions | Retention |
|---|---|---|---|
| `notification-events` | All non-critical events, keyed by `user_id` | 12 | 7 days |
| `notification-critical` | CRITICAL urgency or priority 1 (margin calls, circuit breaker) | 6 | 7 days |
| `notification-dlq` | Poison records and unknown-user events, with failure reason | 3 | 30 days |

Partition counts, replication (3, `min.insync.replicas=2`) and retention
are assumptions: the brief names the topics and the `user_id` partition
key but not these numbers. They are sized for millions of notifications
per day and overridable; a single-broker local stack must use replication
factor 1 (`.env.example`). Partitioning hashes `user_id` (FNV-1a in the
fake/config layer) so one user's events stay ordered on one partition.

## Producer: idempotent

`enable.idempotence=true`, `acks=all`, `max.in.flight.requests` 5,
retries 5, snappy compression. Broker idempotence removes duplicates
from producer retries inside one produce call. It does not dedupe two
separate submissions, so the producer also claims the Redis `ingest:`
dedup key before publishing and returns `duplicate` without publishing
when the key was already claimed. If publishing fails, the claim is
released so the caller can retry.

## Consumer: manual offsets, at-least-once

Consumer group `notification-ingestion`, `enable.auto.commit=false`,
critical topic drained before the main topic. Per record: deserialise
and validate -> claim Redis `process:` dedup key -> enrich -> route ->
hand off to the sink -> commit offset. Consequences:

- Crash before commit: redelivery; the dedup claim turns it into a
  no-op that just commits, so routing happens once.
- Transient failure: claim released, offset not committed, batch stops
  (per-partition order preserved), next poll retries.
- Poison record (bad JSON, unknown schema major version, invalid
  payload, unknown user): published to `notification-dlq` with the
  failure reason and original value, then committed, so one bad record
  cannot block a partition. DLQ triage and replay are Day 9.

## Serialisation and schema evolution

Wire format is JSON (the validated envelope) with headers: schema name
and version (`notification-event`, `1.0.0`), event type/id,
idempotency key, correlation id, source system. JSON was chosen over
binary Avro for this build because no schema registry runs locally and
JSON keeps DLQ records readable. Both contracts are exported from
`src/events/serialisation/event-serialiser.ts`: a JSON Schema
(draft 2020-12) and an Avro record definition for the envelope, so a
registry can adopt either without changing producers. Evolution rule:
additive optional fields within a major version; removal or retyping
needs a new major version, and consumers reject unknown major versions
instead of guessing. Payloads are always re-validated against the Day 2
Zod schemas on consume.

## Enrichment

The consumer resolves user context (name, email, phone, push-token
presence, locale, timezone, segment, WhatsApp opt-in, DND flag,
engagement, cost budget) through `UserContextProvider` (PostgreSQL
`users` + `user_preferences` in production) and resolves the preference
hierarchy: system defaults -> segment overrides -> user channel
preferences -> user per-category preferences. The regulatory override
is deliberately not resolved here; routing applies it last. An unknown
user dead-letters: a financial notification is never routed to a
guessed address.

## Routing (brief A3.1/A3.2)

Candidate channels are the taxonomy defaults for the event. Decisions
are evaluated in the brief's priority order and every channel gets an
explainable decision record (action, layer, reason, score, cost):

1. **Regulatory mandate.** Events whose taxonomy regulatory field says
   Mandatory/Required/Mandate/Regulation/Circular keep all default
   channels regardless of preferences. A mandated channel with no
   reachable address stays included with a `missing_contact` warning so
   the failure is visible in tracking.
2. **User preferences.** Hierarchy-resolved toggles remove channels;
   contactability (phone, email, push token, WhatsApp opt-in) removes
   unreachable ones.
3. **Delivery optimisation.** Surviving channels are ordered by
   per-user engagement, falling back to the A3.1 delivery rates
   (SMS 95-98%, email 85-95%, push 60-80%, WhatsApp 90-95%, in-app 100%
   on open, call 70-85%; midpoints in code).
4. **Cost optimisation.** A3.1 costs (SMS Rs 0.15-0.25, email
   Rs 0.01-0.05, push/in-app free, WhatsApp Rs 0.30-0.80, call
   Rs 1.50-3.00; midpoints in paisa in code). Non-urgent events drop
   SMS/WhatsApp/call when a cheaper channel already covers the user,
   and a per-user daily cost budget drops paid channels once reached.

If every default channel is excluded for a non-mandatory event, routing
falls back to in-app (unless the user disabled it) so the event is not
lost. Compliance gates (TRAI DND, frequency caps, quiet hours) are
Day 6 and run after routing; priority-weighted scoring refinement and
failover are Day 8.

## Dedup (Redis)

Two TTL claims in separate namespaces, `dedup:ingest:<key>` and
`dedup:process:<key>`, via atomic `SET key value PX <ttl> NX`. The
brief does not state a TTL; 24 hours is the documented assumption
(`DEDUP_TTL_SECONDS`), longer than producer retry and consumer
redelivery windows. `RedisDedupStore` targets a minimal Redis-like
client shape; `InMemoryDedupStore` is the test fake with the same
semantics.
