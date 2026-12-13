# Architecture — Event-Driven Notification Engine

Day 1 design document. C4 model: system context, container, and component views,
plus the event processing pipeline and technology decisions with justification.

## System context (C4 level 1)

```mermaid
flowchart LR
    subgraph Producers
        TE[Trading Engine]
        ME[Margin Engine]
        MD[Market Data Feed]
        CS[Compliance System]
        SIP[SIP Scheduler]
    end
    NE[Notification Engine]
    subgraph Channels
        SMS[SMS: MSG91 / Twilio]
        EM[Email: Nodemailer]
        PU[Push: FCM]
        WA[WhatsApp Cloud API]
        IA[In-App: WebSocket]
    end
    U[End User]
    OPS[Operations / Compliance Team]
    TE -->|financial events| NE
    ME -->|RISK events| NE
    MD -->|MKTX events| NE
    CS -->|REGX events| NE
    SIP -->|SIPX events| NE
    NE --> SMS & EM & PU & WA & IA
    SMS & EM & PU & WA & IA --> U
    NE -->|delivery analytics, DLQ dashboard| OPS
```

## Container diagram (C4 level 2)

```mermaid
flowchart TB
    API[HTTP API<br/>Express/Fastify, OpenAPI 3.0]
    KAFKA[(Kafka<br/>notification-events<br/>notification-critical<br/>notification-dlq)]
    ING[Ingestion Consumers<br/>enrichment, dedup, routing]
    RMQ[(RabbitMQ<br/>priority delivery queues + DLQ)]
    WORK[Delivery Workers<br/>per channel, circuit breaker, retry]
    PG[(PostgreSQL 15<br/>notifications partitioned monthly<br/>state log, preferences, templates,<br/>consent, DLQ)]
    REDIS[(Redis 7<br/>preference cache, frequency caps,<br/>dedup keys, retry sorted sets,<br/>real-time counters)]
    AN[Analytics Pipeline<br/>Redis counters + state-log aggregation<br/>/metrics, analytics API]
    API -->|POST /api/v1/events| KAFKA
    KAFKA --> ING
    ING --> PG
    ING --> REDIS
    ING -->|routed, per-channel| RMQ
    RMQ --> WORK
    WORK --> PG
    WORK --> REDIS
    PG --> AN
    REDIS --> AN
    API -->|preferences, status, analytics reads| PG
    API --> REDIS
```

## Component diagram (C4 level 3, application internals)

```mermaid
flowchart LR
    subgraph src
        EV[events/<br/>models, validators, taxonomy]
        EN[notifications/engine<br/>lifecycle state machine]
        RO[notifications/routing<br/>channel scoring + failover]
        TE2[templates/<br/>Handlebars engine, definitions, locales]
        PR[preferences/<br/>hierarchy resolver]
        CO[compliance/<br/>dnd, frequency-cap, quiet-hours]
        DE[delivery/<br/>providers, circuit-breaker, retry]
        AN2[analytics/]
        AP[api/<br/>routes, middleware, validators]
        DB[database/<br/>migrations, seeds, models]
    end
    AP --> EV --> EN --> RO
    EN --> TE2
    RO --> PR
    RO --> CO
    RO --> DE
    EN --> AN2
    EN --> DB
```

## Event processing pipeline (ingestion to delivery)

1. **Ingest.** Producer posts to `POST /api/v1/events` (or publishes directly);
   payload validated against the event schema; idempotency key checked in Redis
   (TTL dedup). Accepted events return `202` with `notification_id`.
2. **Publish.** Event goes to Kafka: `notification-critical` for CRITICAL urgency,
   `notification-events` otherwise (partitioned by `user_id` hash so one user's
   events stay ordered). Idempotent producer; consumers use manual offset commits
   for at-least-once delivery.
3. **Enrich.** Consumer resolves user context (name, phone, language, timezone,
   segment) and the preference hierarchy: system defaults, segment overrides,
   user explicit preferences, regulatory override last and non-negotiable.
4. **Route.** Channel scoring in priority order: regulatory mandate, user
   preferences, per-user delivery optimisation, cost optimisation. Fan-out where
   an event needs simultaneous channels.
5. **Compliance gates.** Frequency caps (Redis atomics), quiet hours (per-user
   timezone, CRITICAL bypass with audit), and the TRAI DND check as the last step
   before SMS dispatch. Capped/quiet/DND outcomes are recorded as states, not
   silently dropped.
6. **Render.** Handlebars template per event type and channel, personalised and
   localised (en/hi/mr/ta/te, English fallback), SMS truncated to 160 chars.
7. **Deliver.** RabbitMQ priority queues feed per-channel workers. Providers sit
   behind one `DeliveryProvider` interface with rate limiting and circuit
   breaking; failover MSG91 to Twilio, FCM to APNS, channel failover to the
   next-best channel. Idempotency checks prevent duplicates during failover.
8. **Track.** Every state transition (CREATED, ENRICHED, ROUTED, QUEUED, SENT,
   DELIVERED, READ, plus CAPPED, QUIET, DND, FAILED, RETRYING, BOUNCED, DLQ) is
   persisted to `notification_state_log` with timestamp, actor, and metadata.
   Provider DLR callbacks update delivery status.
9. **Retry / DLQ.** Exponential backoff with jitter, priority-based retry budgets
   (CRITICAL 10, LOW 2), Redis sorted-set scheduling. Exhausted notifications go
   to the DLQ with automated classification (transient, permanent, configuration)
   and a management API.
10. **Analyse.** Redis real-time counters plus event-sourced aggregation from the
    state log: delivery/read rates, P50/P95/P99 latency, cap hits, DND blocks,
    cost per channel/event/user. Prometheus `/metrics` endpoint.

## Technology decisions (ADR summary)

| Decision | Choice | Justification |
|---|---|---|
| Runtime | Node.js 20 LTS + TypeScript 5 strict | Brief requirement; strict typing for 25 event payloads |
| HTTP framework | Fastify (preferred) or Express | Brief allows either, Fastify preferred for performance |
| Event bus | Kafka (Confluent) | High-volume ingestion, replay, audit; brief assigns Kafka to ingestion |
| Delivery queues | RabbitMQ 3.12 | Priority queues and DLQ routing; brief assigns RabbitMQ to delivery |
| Primary store | PostgreSQL 15 | Partitioning by month, JSONB payloads, BRIN indexes for time-series |
| Cache/state | Redis 7 | Atomic counters for caps, sorted sets for retry, dedup TTL keys |
| ORM/migrations | Prisma or Knex (decide Day 2) | Brief allows either; migrations must create partitioned tables |
| Templates | Handlebars | Brief requirement; helpers for currency/date/truncation |
| Validation | Zod or JSON Schema (decide Day 2) | Strict payload validation with field-level errors (Appendix A) |
| Testing | Jest + Supertest, k6/Artillery | Brief requirement; coverage target 80% by Day 13 |
| Containers/CI | Docker Compose, GitHub Actions | Brief requirement; multi-stage image under 200MB (Day 14) |

Patterns: event sourcing for the audit trail, CQRS split between ingestion writes
and analytics reads, saga-style compensating fallbacks for multi-channel delivery,
circuit breaker per provider, dead-letter queue with classification.

## Known constraints

- Provider integrations run in sandbox/test mode; no real credentials are committed.
- Local development infrastructure is Docker Compose (PostgreSQL, Redis, Kafka,
  RabbitMQ). The app container joins Compose on Day 14 with the Dockerfile.
