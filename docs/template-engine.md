# Template engine and personalisation (Day 4)

Handlebars template engine for the 25 financial events: registry,
versioning, A/B testing, required-field validation, a personalisation
pipeline, localisation in English, Hindi, Marathi, Tamil and Telugu with
English fallback, and intelligent single-segment SMS truncation.
The example platform name is WealthBridge, per the brief examples.

## Layout

```
src/templates/
  types.ts                  TemplateDefinition, selection/render results, errors
  engine/
    helpers.ts              currency, number, percent, date, datetime,
                            truncate, join, upper, lower (isolated instance)
    registry.ts             registration, version + A/B selection
    personalisation.ts      context resolution, derived fields, defaults
    engine.ts               select -> validate -> personalise -> render
    sms.ts                  GSM-7/UCS-2 detection, intelligent truncation
  definitions/
    txnx.ts risk.ts sipx.ts mktx.ts regx.ts   authored copy per category
    index.ts                channel layouts, catalogue expansion, A/B tests
  locales/
    en.ts hi.ts mr.ts ta.ts te.ts   greeting/sign-off/derived-word strings
    index.ts                BCP-47 tags, fallback chain
templates/                  exported .hbs examples, test-checked against
                            the registry so they cannot drift
```

## Catalogue

Templates are config objects, not hardcoded strings in delivery code.
Authored copy (title, core message, optional detail clause) per event and
locale is expanded into one definition per event, taxonomy channel and
locale: 25 events, 55 event-channel pairs, 5 locales = 275 base
definitions. Template IDs follow the brief convention `EVENTCODE-vN`
(e.g. `TXNX-001-v2`); channel, locale and A/B variant are separate
dimensions, mirroring the Day 2 `templates` table and its
`UNIQUE (event_code, channel, locale, version, ab_variant)` constraint.
In production these definitions seed that table and are edited there;
the registry API is the same either way. No database runs on the
development VM, so the catalogue is code-resident for now, recorded
honestly rather than claimed as DB-backed.

Channel layouts applied to the same copy:

| Channel | Rendered shape |
|---|---|
| SMS | core message only, truncated to one segment |
| Push | title + core message |
| Email | subject = title, greeting + message + detail + sign-off |
| WhatsApp | greeting + message + detail |
| In-app | title + message + detail |
| Call | spoken intro + core message (voice-provider script) |

Core messages use required payload fields only, so SMS and push never
depend on optional data. Optional fields (support link, suggestion,
retry date, and so on) appear in the detail clause on
email/WhatsApp/in-app and omit cleanly when absent.

## Versioning and A/B testing

Selection order in `TemplateRegistry.select`:

1. Locale: requested locale, then English fallback. A Hindi user gets
   the Hindi v1 over an English v2, because language beats copy
   freshness. The result records `localeUsed` and `fallback`.
2. Version: highest active version in that locale. Inactive versions
   stay registered for audit and rollback but are never selected.
3. A/B: if a test covers event + channel + locale and a variant B
   definition exists at the selected version, the user is bucketed
   deterministically with an FNV-1a hash of user ID + template ID, so
   the same user always sees the same variant.

Shipped examples: `TXNX-001-v2` and `RISK-001-v2` English copy refreshes
(selected automatically for English, other locales stay on v1 until
translated), and 50% A/B challengers for the SIP due reminder
(push/WhatsApp) and the price alert (push).

## Personalisation pipeline

`buildPersonalisationContext` takes the validated event and the enriched
user context from Day 3 and produces the Handlebars context:

- payload fields untouched; helpers format money and dates for the
  locale at render time (Indian digit grouping, `en-IN`/`hi-IN`/…),
- derived fields computed from payload facts only: `first_name`,
  time-of-day `greeting` in the user's timezone, `signoff`,
  `call_intro`, `pnl_direction` (profit/loss, localised),
  `remaining_percent`, `direction_label` and `distance_percent`,
  `milestone_label`, `index_summary`, `hours_remaining`,
- missing-data defaults: no display name greets the user as "Investor"
  (localised); absent optional fields stay absent so `{{#if}}` sections
  omit instead of printing placeholder text.

Required fields are validated against the context before rendering.
A missing, empty or empty-array required field raises
`TemplateValidationError` listing every gap, so a margin call can never
go out with a blank amount. A placeholder audit test parses every
template with the Handlebars AST and proves each placeholder is a
declared required field, a declared optional field, or a derived field.

Email output is HTML-escaped, so payload text cannot inject markup.
SMS, push, WhatsApp, in-app and call scripts are plain text and render
literally.

## SMS truncation

One SMS segment holds 160 GSM-7 characters or 70 UCS-2 characters.
English copy stays GSM-7: the currency helper renders `Rs.1,50,000` on
English SMS because the rupee sign is not in the GSM-7 alphabet and
would force UCS-2, cutting the budget to 70. Non-English copy is UCS-2
by nature and keeps the rupee sign.

Truncation is intelligent, in order: collapse whitespace, drop trailing
sentences or clauses while over budget, then truncate at a word
boundary with an ellipsis, never mid-word or mid-number. The render
result carries SMS metadata (encoding, limit, original length,
truncated flag, segment count). Critical copy leads with the amount and
deadline, and the taxonomy sends those events on push/email/call in
parallel, so detail lost to truncation still reaches the user.

## Localisation status

All 25 events have copy in all five locales on every taxonomy channel.
The Hindi, Marathi, Tamil and Telugu copy is example translation
drafted for this project and needs native-speaker review before any
production use; that is recorded here rather than presented as
production-ready translation. English fallback covers any locale or
template added later without full translation, and the render result
flags when fallback happened so coverage gaps are visible in tracking.

## Verification

Unit tests (brief minimum 30 cases): helpers, SMS encoding and
truncation, locale chains, catalogue coverage (every event, channel and
locale), placeholder audit, registry rules, version/A/B selection,
rendering per channel, personalisation derivations, validation and
escaping. Providers that consume `RenderedTemplate` arrive on Day 7;
preference-aware channel choice is Day 5 and compliance gates Day 6,
so rendering today is deliberately channel-explicit.
