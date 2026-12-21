# User Preference System (Day 5)

## API (Appendix A paths)

- `GET /api/v1/users/:userId/preferences` returns `user_id`,
  `global_preferences` (quiet hours, language, digest mode),
  `category_preferences` for all five categories (TXNX, RISK, SIPX,
  MKTX, REGX) with hierarchy-resolved channel toggles and digest mode,
  `regulatory_overrides` (every mandatory event, `cannot_disable: true`),
  and `updated_at`.
- `PUT /api/v1/users/:userId/preferences` takes
  `{ category, channels, digest_mode? }` (Zod, strict: unknown
  categories, channels or fields are rejected) and returns
  `{ status: "updated", category, warnings, cache_invalidated,
  updated_at }`. Validation failures return 422 `VALIDATION_FAILED`
  with field details and a `request_id`, matching Appendix A.
- Appendix A writes the global digest enum as `none/hourly/daily` and
  the category enum as `immediate/hourly/daily`; `none` is returned
  for the internal `immediate` mode so both shapes hold.
- No web framework is installed in the repo yet (Fastify is the
  brief's preference). Handlers in `src/api/routes/preferences.ts` are
  framework-agnostic `{ status, body }` functions with a `node:http`
  adapter, so the contract runs over real HTTP in tests today and
  mounts under Fastify unchanged when the app server lands.

## Hierarchy

System defaults (all channels on) -> segment overrides -> user global
channel toggles -> user per-category toggles -> regulatory override.
The first four layers resolve in `resolveHierarchy`
(`src/preferences/preference-service.ts`) with the winning layer
recorded per channel for explainable routing. The regulatory layer is
applied last at resolve/route time for mandatory events and is never
stored: disabling SMS for RISK is stored and honoured for advisory
risk events, but RISK-001/002/003 still send SMS, and the PUT response
warns about exactly that. Routing integration reuses the Day 3
engine via `toResolvedPreferences`.

## Storage, cache, defaults

- Storage mirrors the Day 2 `user_preferences` table (JSONB toggles,
  digest mode, quiet hours, `version` bumped on every update). First
  access for a user creates and persists the default row
  (default-on-first-access): segment `retail`, language `en`, digest
  `immediate`, quiet hours 21:00-08:00 Asia/Kolkata (brief A6.3;
  enforcement is Day 6, only storage/return happens here).
- Reads are cache-first under `prefs:<userId>` with a 5-minute TTL
  (assumption, brief is silent); every PUT invalidates the entry and
  reports `cache_invalidated`. The Redis implementation uses
  GET / SET PX / DEL against a minimal client shape.
- No PostgreSQL, Redis or Docker runs on the development VM: store and
  cache are interfaces with in-memory fakes (TTL clock injectable),
  the Day 3 pattern. Nothing here claims a live Redis or database
  was exercised.

## Digest modes and analytics

Digest mode is per category with a global fallback:
`immediate` delivers now, `hourly`/`daily` join that digest window,
CRITICAL always delivers now (sub-10s latency budgets cannot wait).
`digestDecision` returns the decision; sending the digest itself is
delivery work from Day 7. Preference analytics
(`src/preferences/analytics.ts`) count reads, cache hits/misses and
hit rate, defaults created, updates, opt-outs by channel and
category, and digest-mode choices, exposed via
`getPreferenceAnalytics`. The Day 10 pipeline publishes these names
to Redis counters and the opt-out-trends API.
