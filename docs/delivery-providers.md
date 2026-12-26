# Delivery providers (Day 7)

Multi-channel delivery providers behind the brief Section A3.3
`DeliveryProvider` interface: `send`, `getStatus`,
`validateRecipient`, `getQuota`, plus identity (`key`, `channel`,
`priority`, `mode`) and `healthCheck`. Code in
`src/delivery/providers/`, circuit breaker in
`src/delivery/circuit-breaker/`.

## Providers

| Channel | Provider key | Priority | Wire shape |
| --- | --- | --- | --- |
| sms | `msg91` | 1 | MSG91 v2 sendsms, transactional route 4, sender `ZTHETA` |
| sms | `twilio` | 2 | Twilio Messages API, form-encoded, basic auth |
| email | `email-smtp` | 1 | Nodemailer `sendMail`/`verify` shape (Ethereal in sandbox) |
| push | `fcm` | 1 | FCM HTTP v1 `messages:send` |
| whatsapp | `whatsapp-cloud` | 1 | WhatsApp Cloud API text/template messages |
| in_app | `in-app-socket` | 1 | Socket.io per-user room emit shape |

Keys and priorities mirror the Day 2 `delivery_providers` table
(`provider_key`, `priority` = failover order). The registry
(`registry.ts`) maps channel to providers in that order and is
failover-ready, but does not fail over: picking the next provider
on a retryable failure is the Day 8 routing engine. Known gap:
the brief push failover pair is FCM to APNS; no APNS provider
exists yet, so push has one registered provider.

## Shared pipeline

Every provider extends `BaseDeliveryProvider`, so cross-cutting
behaviour is identical per channel:

1. Idempotency: a repeated `idempotencyKey` returns the first
   completed result without a second provider call. Retryable
   outcomes are not cached, so Day 8 failover / Day 9 retry can
   reuse the key.
2. Recipient validation per channel (Indian mobile E.164 for
   MSG91/WhatsApp, generic E.164 for Twilio, email pattern, FCM
   token shape, user id for in-app). Invalid recipients never
   reach the transport.
3. Per-provider rate limiting, fixed one-minute window
   (`rate_limit_per_minute`). In-process here; production counts
   in Redis so workers share the budget.
4. Daily quota accounting behind `getQuota` (null = no modelled
   cap: FCM, in-app).
5. Circuit breaking around the wire call (below).
6. Classified results: every send returns a `DeliveryResult` with
   `retryable` set, never throws for provider failures. Permanent
   errors (invalid recipient, dead FCM token `UNREGISTERED`,
   WhatsApp outside-window `131047`, SMTP 5xx, DND block) are
   `rejected` and do not count toward the circuit; transient
   errors (5xx, 429, `UNAVAILABLE`, SMTP connection errors) are
   `failed` and retryable.

SMS providers accept the Day 6 compliance gate's
`guardSmsDispatch` as an injected hook and re-run it as the last
step before dispatch, per brief (DND checked at send time, not
route time). A guard block returns `rejected`/`dnd_blocked` with
no transport call.

## Circuit breaker

Brief example thresholds: 5 failures in 60s opens the circuit,
60s OPEN, then a single HALF_OPEN probe; probe success closes,
probe failure reopens for another period. Concurrent sends during
the probe fail fast as `circuit_open`. State names match the Day 2
`circuit_state` enum (`CLOSED`/`OPEN`/`HALF_OPEN`) and
`snapshot()` mirrors the `delivery_providers` columns
(`circuit_breaker_state`, `consecutive_failures`). State is
in-process; persisting it per provider so workers share one view
is production work, documented here rather than faked.

## Status and DLR parsing

- MSG91: `parseMsg91Dlr` parses delivery-report callbacks.
- Twilio: `TwilioSmsProvider.parseStatusCallback` parses status
  callbacks (`queued`/`sent`/`delivered`/`undelivered`/`failed`).
- WhatsApp: `parseWhatsAppStatus` parses status webhook entries
  (`sent`/`delivered`/`read`/`failed`).
- FCM and in-app have no per-message status API; `getStatus`
  answers from the last-known send record and says `unknown` for
  unrecognised ids. Webhook endpoints that feed `recordStatus`
  are later API work.

## Honest limits (no live provider ran)

- No MSG91, Twilio, FCM or WhatsApp credentials exist on the dev
  VM (plan open question 5), and none were invented. Without env
  credentials each HTTP provider runs against an in-process mock
  transport that answers in the real provider's response shape, so
  request building, auth headers and response/DLR parsing are the
  real code paths, exercised by mock-server integration tests
  offline. With credentials in env (`MSG91_AUTH_KEY`, `TWILIO_*`,
  `FCM_PROJECT_ID` + `FCM_ACCESS_TOKEN`, `WHATSAPP_*`) the same
  code calls the sandbox/test endpoints over `fetch`. That path
  has not been run against a live sandbox.
- FCM OAuth2 service-account token exchange is not implemented; a
  short-lived access token is injected via `FCM_ACCESS_TOKEN`.
- Nodemailer and Socket.io are not installed. Email and in-app
  providers talk to `MailTransport` / `InAppEmitter` interfaces
  mirroring the Nodemailer transporter and Socket.io server
  surfaces, with in-process fakes as defaults, instead of adding
  dependencies that could only run mocked here. A real Nodemailer
  transporter or Socket.io adapter drops in unchanged. If
  `SMTP_HOST` is set but no transporter is injected, email sends
  fail as `smtp_transporter_missing` configuration errors rather
  than pretending to send. No live mail was sent and no Socket.io
  server ran.
- Rate limits and daily quotas are labelled assumptions (the brief
  names the mechanism, not per-provider numbers): MSG91 600/min,
  Twilio 60/min, email 100/min, FCM 600/min, WhatsApp 600/min,
  in-app 6000/min; daily quotas MSG91 100k, Twilio 10k, email 50k,
  WhatsApp 10k, FCM/in-app unlimited.
- In-app offline users get `accepted` (inbox on reconnect) versus
  `delivered` for a live socket; persisting the in-app inbox is
  not Day 7 scope.
