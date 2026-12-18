# Handlebars templates

Templates are config objects, not loose files: the source of truth is
`src/templates/definitions/` (authored copy per event and locale, expanded
per taxonomy channel), mirroring the `templates` database table. Template
IDs follow the brief convention `EVENTCODE-vN`.

The `.hbs` files here are exported examples of individual definitions for
review. A unit test asserts each example still matches the registry
definition it names, so they cannot drift silently:

- `TXNX-001-v2.en.sms.hbs` - SMS body, English, version 2
- `RISK-001-v2.en.call.hbs` - voice call script, English, version 2
- `REGX-003-v1.en.email.hbs` - email body, English, version 1
  (subject is the template title, "Contract note generated")

See `docs/template-engine.md` for the full design.
