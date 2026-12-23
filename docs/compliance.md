# Compliance: DND, Consent, Frequency Caps, Quiet Hours (Day 6)

Implements brief Day 6 and the Part A rules. Code lives in
`src/compliance/` (`dnd/`, `frequency-cap/`, `quiet-hours/`, plus
`compliance-gate.ts`). The gate runs after routing (Day 3) and
preferences (Day 5) choose channels and before provider dispatch
(Day 7); it only filters channels, never adds them.

## Gate order (per channel)

1. **Quiet hours** — queue to the active-window start; CRITICAL
   bypasses with an audit record. Queued sends consume no caps.
2. **Consent** — WhatsApp requires its separate opt-in; promotional
   SMS requires opt-in; transactional SMS respects opt-out unless
   the event is regulatory-mandatory (bypass audited).
3. **Frequency caps** — peeked, recorded only after every later
   step clears, so a blocked send never burns the user's allowance.
4. **DND (SMS only, last)** — deliberately the final step before
   dispatch, so a registration landing after routing is honoured.
   `ComplianceGate.guardSmsDispatch` re-runs the check at send time;
   Day 7 providers must call it and honour `allowed`.

## TRAI DND

- Lookup before any SMS; TRANSACTIONAL exempt, PROMOTIONAL blocked
  for numbers registered in DND Category 1 (financial services).
  Numbers registered only for other categories still receive
  promotional financial SMS.
- Classification comes from the Day 2 taxonomy (`classifyEvent`).
- The registry mirror refreshes daily (`SimulatedDndRegistry`,
  injected loader, reload only when at least 24h stale) behind a
  per-number lookup cache (1h TTL, labelled assumption; the brief
  fixes the daily refresh, not the cache TTL).

## Consent

Append-only audit log mirroring the Day 2 `consent_records` table:
sequenced, frozen records, no update/delete, latest applicable
record wins, classification-scoped records compete with
applies-to-both records on recency. WhatsApp consent is fully
separate from SMS consent.

Labelled assumptions where the brief is silent: promotional SMS
needs an explicit opt-in (no record, no send); transactional SMS is
allowed absent an opt-out; regulatory-mandatory messages bypass
opt-out because a mandate cannot be opted out of.

## Frequency caps

| Cap | Limit | Bypass |
| --- | --- | --- |
| Global, rolling 24h | 12/user/day | CRITICAL |
| SMS / Push / Email, rolling 24h | 5 / 8 / 3 | regulatory-mandatory |
| Per-category, rolling 60min | 3/hour | margin calls (RISK-001/002) always sent |
| Same event type cooldown | 15min, configurable per type (price alerts) | margin calls, CRITICAL |
| Digest suggestion | >8/day | suggestion only, user can override |

Counts are per channel delivery: a notification fanned out to SMS
and push records against both channel caps and twice globally
(labelled assumption; the brief does not define fan-out counting).

Atomicity: production runs check-and-record as one Redis Lua script
over sorted-set windows (sketch exported as `FREQUENCY_CAP_LUA`).
No Redis runs on the dev VM, so the in-memory store does
check-and-record in one synchronous method, atomic within the
process only, not a distributed guarantee. The store interface is
the seam for the Redis implementation.

## Quiet hours

Default 21:00-08:00 in the user's IANA timezone, customisable,
minimum enforced window 6 hours (shorter or invalid windows are
rejected). Timezone math uses `Intl`, so DST zones behave.
Notifications raised inside the window queue for the active-window
start; CRITICAL bypasses with audit; more than 5 queued items
release as one morning digest, 5 or fewer individually.

## Honest limits

No live TRAI registry, Redis, PostgreSQL or Docker on the
development VM: registry, cache, cap store and quiet queue are
in-memory fakes behind interfaces, and the daily registry refresh
is simulated by an injected loader. No real provider calls. These
are the same fakes-behind-interfaces pattern as Days 3 and 5; the
production implementations (registry extract load, Redis Lua caps,
sorted-set queue) drop in behind the same interfaces.

## Tests

49 new cases in `tests/unit/compliance-dnd.test.ts` and
`tests/unit/compliance-caps-quiet.test.ts` (brief minimum 25):
classification, DND block/exempt/other-category, cache TTL,
simulated daily refresh, consent immutability and scoping, WhatsApp
separation, every cap and bypass, rolling windows, cooldown and
its per-type override, digest suggestion, quiet-hours validation,
timezone detection, queue/digest release, and gate integration
including DND-last ordering and cap non-consumption on blocks.
