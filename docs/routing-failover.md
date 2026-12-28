# Delivery routing and failover (Day 8)

Code in `src/notifications/routing/`: `channel-scoring.ts`,
`failover-engine.ts`, `ack-tracker.ts`. Sequence diagram:
[sequence-diagrams/provider-failover.md](sequence-diagrams/provider-failover.md).

## Priority-weighted channel scoring

Day 3 ordered routed channels by engagement alone. Day 8 scores
each channel on four components from the brief A3.1 matrix
(delivery rate, average latency, cost) plus per-user engagement,
weighted by urgency:

| Urgency | Delivery | Latency | Engagement | Cost |
| --- | --- | --- | --- | --- |
| CRITICAL | 0.45 | 0.40 | 0.15 | 0 |
| HIGH | 0.40 | 0.30 | 0.20 | 0.10 |
| MEDIUM | 0.30 | 0.15 | 0.30 | 0.25 |
| LOW | 0.20 | 0.05 | 0.30 | 0.45 |

The brief names priority-weighted scoring but gives no numbers;
these weights are labelled assumptions in one table
(`URGENCY_WEIGHTS`) so Day 10 analytics can tune them. Latency
score is `10 / (10 + avgDeliverySeconds)`, cost score is
`1 - costPaisa / 225` (call, the most expensive A3.1 channel,
anchors 0). Every score returns its components, so a routing
decision explains itself. At CRITICAL weights SMS (0.965 delivery)
outranks push (faster but 0.70 delivery), which is the right order
for a margin call; cost never demotes a critical channel.

## Failover rules

- **Provider failover** inside a channel, registry priority order:
  MSG91 -> Twilio, FCM -> APNS (APNS provider built Day 8,
  `src/delivery/providers/apns-provider.ts`). Fail over on
  retryable results (transient 5xx/429, circuit open, rate
  limited) and on quota exhaustion. Permanent failures (invalid
  recipient, dead token) stop the channel.
- **DND never fails over.** A `dnd_blocked` result stops the SMS
  channel even though another provider exists; switching provider
  to get around a TRAI DND/consent block would defeat the Day 6
  compliance gate. This is tested.
- **Per-provider addresses.** Push failover sends to the APNS
  device token (`recipientsByProvider`), not the FCM registration
  token; they are different credentials for the same device.
- **Channel failover** for MEDIUM/LOW: channels are tried in score
  order until one accepts; remaining channels are recorded
  `skipped`, not sent, so non-urgent events do not spam every
  channel.
- **Fan-out** for CRITICAL/HIGH and regulatory-mandatory events:
  every routed channel is attempted in parallel. Overall status is
  `partial` when some channels fail and another succeeds. The
  `call` channel in margin-call taxonomy has no voice provider in
  the brief; it is recorded `no_provider`, never faked, which is
  why a RISK-001 fan-out reports `partial` until a voice provider
  exists.
- **Idempotency in failover.** One derived key per channel
  (`<key>:<channel>`) is reused across that channel's providers,
  and the engine caches a completed fan-out by
  notification + key: a replay sends nothing and returns
  `replayed: true`. A fan-out where every channel failed
  retryably is not cached, so Day 9 retry with the same key
  really retries. Concurrent duplicate calls share one in-flight
  execution.

## Circuit breaker thresholds per provider

Brief example (5 failures in 60s, 60s OPEN, single HALF_OPEN
probe) is the default for MSG91, Twilio, FCM, APNS and WhatsApp.
Email tolerates more before opening (10 in 60s, 120s OPEN; SMTP
is flakier and email latency budget is minutes), in-app much more
(20 in 60s, 30s OPEN; own infrastructure, failures are local).
These two are labelled assumptions; every provider accepts a
`circuitBreaker` option override. An OPEN circuit fails fast as
`circuit_open` (retryable), so the engine fails over without a
wire call, tested in the simulation suite.

## Ack tracking

Every attempt is registered with `AckTracker` keyed by provider
message id. Provider callbacks (Day 7 parsers: MSG91 DLR, Twilio
status callback, WhatsApp status webhook) fold in monotonically:
`accepted -> sent -> delivered -> read`. Out-of-order or duplicate
callbacks, and a failure arriving after delivery, are recorded as
conflicts on the channel ack instead of regressing state. Unknown
message ids return `matched: false` (orphan callback), never
guessed onto a notification. The rollup reports acked, pending and
failed channels plus overall status. In-memory here; production
persists transitions to `notification_state_log` (Day 2 schema).
Webhook HTTP endpoints feeding the tracker are later API work.

## Honest limits

- No live provider ran. Failover is proven by simulation tests
  scripting mock transports to fail in real provider shapes
  (MSG91 HTTP 500, FCM `UNAVAILABLE`, APNS reasons). APNS JWT
  minting from a `.p8` key is not implemented; a provider token
  is injected via `APNS_AUTH_TOKEN` in sandbox, and the shared
  transport cannot read the real `apns-id` response header, so
  sandbox mode falls back to a locally generated message id.
- One pass only: retry with exponential backoff, retry budgets
  and the DLQ are Day 9. A channel that exhausts its providers
  reports `failed` with every attempt recorded.
- Scoring weights, email/in-app circuit thresholds and the
  fan-out/first-success urgency split are labelled assumptions
  where the brief names the mechanism without numbers.
