# Changelog

Each version lists the D1 migrations it adds, and the gateway contract it serves when that changes. `pnpm run deploy` applies them before the new
Worker goes live; they only add tables and columns, so the previous version keeps working while
they run. To review an upgrade, read this file and `git log <old>..<new>`; to pin a version,
deploy from its tag (`v<version>`).

## 0.1.0 (unreleased)

The first version: receive and read, send, automation (REST, MCP, WebMCP, CLI), admin, rules and
functions, costs, SubEtha, hardening (PLAN §13, phases 0 to 8), and from phase 9 so far:
instance files and release builds, capture instances, operation scopes, tighten-only limits,
the event sink, card-number redaction, fronted mode (a `Front` entrypoint for gateways),
`@cloudmail/spec` as an installable package attached to each release, and the embeddable UI
(`mount(element, { transport, basePath })`). "Report a problem" is off until the instance file has
`problem_reports`, or a gateway's page passes `problemReports` to `mount`.

`demo/` is a public demo that runs the Worker and the UI in one browser tab, published to GitHub Pages.

`@cloudmail/spec`'s clients check each operation's input against its schema when they compile;
pass a `string` variable, not a literal, to call an operation whose name is only known at run time.

Gateway contract: 1.1. `/health` and `Front.health()` report it as `contract`. 1.1 adds an optional `key` to
every `Front` method but `health`: a fronted instance with the `FRONT_KEY` secret refuses calls without it, and one
whose instance file says `auth.front_key` refuses every call until it is set. The event sink can send a key too
(`events.key`, `EVENTS_KEY`), as `record(batch, key)`.

An instance with the `FRONT_KEY` secret also refuses calls to its Durable Objects that do not come from its own Worker.
While a new `FRONT_KEY`, or the first version that asks, spreads, a call may be refused for some seconds.

Migrations:

- `0001_init.sql`: the schema.
- `0002_rejections.sql`: inbound rejections by reason.
- `0003_rule_runtime.sql`: confirmed destinations, rule counters and undo markers.
- `0004_redaction.sql`: `messages.redacted` and `messages.original_key`.
