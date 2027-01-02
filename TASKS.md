# cloudmail: work

The work list for this repository, in [Tasklines](https://github.com/curtcox/todo/blob/v0.2.0/docs/formats/tasklines.md).
The design is in [PLAN.md](PLAN.md). Check this file with
`npx --yes github:curtcox/todo#v0.2.0 check --strict`.

- **Last audited:** 2026-12-26
- **Phase:** 0 to 8 are built (PLAN §13). Phase 9 is planned.

- @curt Owner can:decide,review,release,ops
- @claude Coding agent can:ts,tests,docs,ci
- @subetha subetha.us, in ../subetha

## Not yet built from phases 0 to 8

- [ ] Run against a real Cloudflare deployment and the live devicebasedauth.org issuer ^live-deploy who:curt needs:ops start:2027-07-01
  PLAN "Not built or not yet verified". So far the tests use Miniflare, a stubbed issuer and stubbed providers.
  Include a delivered event: its `send_events` row should have an `outbox_id`, which shows that Cloudflare's event `messageId` is the one its send binding returned.
  Owner 2026-12-31 (asked in session): not now; look again 2027-07-01.
- [x] Playwright end-to-end tests against wrangler dev (`e2e/`) ^e2e who:claude needs:ts done:2026-12-18
- [x] A demo on GitHub Pages with sample data, needing no domain or account (`demo/`) ^demo-site needs:ts,tests,ci,docs who:claude done:2027-01-01
  Owner decisions 2027-01-01: published from main, opens in the inbox as the owner, a collapsible demo panel plays everyone outside, and the sample data is a small business.
- [ ] The cloudmail endpoint type and contract vectors on the SubEtha side ^subetha-endpoint #external
  Changes in curtcox/subetha (PLAN §11).
- [x] Run `tl check --strict` on this file in CI ^tasks-ci who:claude needs:ci done:2026-12-18
- [x] Onboard a domain for sending through `add_domain`, or say why it stays in Cloudflare's dashboard ^send-onboarding needs:ts,docs,tests who:claude done:2026-12-21
  PLAN §8 says the operator's `CF_API_TOKEN` (Email Sending edit) onboards the sending domain, but docs/self-hosting.md sends the operator to the dashboard (*Email* → *Email Sending*) for SPF, DKIM, the bounce MX and DMARC, and for the sending events queue. So the only setup step after deploying that still needs a browser is this one. Either `add_domain` with `configure` onboards sending and sets the events destination to the `<prefix>-send-events` queue, then `check_domain` reports it, or, if Cloudflare's API cannot do it, the docs and PLAN say so and name the exact dashboard page.
  Documented terminal inbound configuration and DNS checks, and the exact Cloudflare dashboard steps for initial outbound onboarding and queue subscription. The published Email Sending API covers subdomains and the event subscription API does not document the Email Sending source. pnpm check passed.

## Phase 9. Instances and gateways

PLAN §2.1 and §5.1. Each is built as a general option that names no operator.

- [x] Instance files: one checkout deploys to any domain, any number of instances and environments ^instance-config who:claude needs:ts done:2026-12-18
  PLAN §2.1. Render a Wrangler config per instance and environment: Worker name, host or none, account, resource prefix, D1 id, providers, auth mode, owner. wrangler.jsonc keeps local mode only; examples/instance.example.json shows production and staging on example.com. Add a test that refuses other domains and account ids outside examples and tests. Update docs/self-hosting.md.
- [x] Release builds: version tags, a reproducible build for an instance file, upgrade notes with migrations ^release-builds who:claude needs:ts,ci after:instance-config done:2026-12-18
  pnpm build --instance <file> --env <name> --out <dir>; CHANGELOG.md lists migrations per version, so an operator can pin a commit and review an upgrade as a range.
- [x] Capture instances: deployed non-production instances that capture outbound mail and take injected inbound mail ^capture-instances who:claude needs:ts after:instance-config done:2026-12-18
  Through admin operations, not /dev routes. Production refuses EMAIL_PROVIDER=capture. Then a staging instance needs no mail DNS.
- [x] Operation scopes: declare every scope an operation can need, including those that depend on its input ^operation-scopes who:claude needs:ts done:2026-12-18
  scopesFor(op, input) in @cloudmail/spec; for example set_rule_state to live needs rules:enable. A test fails when a handler checks an undeclared scope.
- [x] Tighten-only limits: a scope that may lower a limit but never raise or remove one ^tighten-only who:claude needs:ts after:operation-scopes done:2026-12-18
  PLAN §5.1. With admin:rates:tighten and not admin:rates, set_limit succeeds only if the new limit is no looser than the one in effect at that level, compared in the same transaction; anything else is refused with its own error code. resume_sender and delete_suppression stay admin:rates. scopesFor declares it. Lets a gateway, or a role, allow tightening more freely than loosening.
- [x] Spec package: @cloudmail/spec installable at a pinned version, with a typed Front client ^spec-package who:claude needs:ts,ci after:release-builds,fronted-mode done:2026-12-18
  PLAN §5.1. Built JavaScript and type declarations instead of src/*.ts exports; installable from a version tag without the rest of the repository (a package tarball attached to the release, or a registry). Exports the operation list, input schemas, scopesFor, the principal assertion type and a client that wraps a Front binding. Document it in docs/self-hosting.md under running behind a gateway.
- [x] Fronted mode: a Front entrypoint for service bindings and a principal assertion contract ^fronted-mode who:claude needs:ts after:instance-config,operation-scopes done:2026-12-18
  PLAN §5.1. AUTH_MODE=fronted. call(operation, input, principal) plus streaming calls. fetch() serves /health only; OIDC, sessions, invites, /v1, /mcp and /auth are off; FRONTED_OWNER becomes the owner on its first call. spec/src/front.ts gets vectors. Add a docs/security.md section on what binding Front trusts, and a self-hosting section on running behind a gateway.
- [x] Gateway contract versions: should /health and Front report one, and refuse a mismatched gateway? ^gateway-contract who:curt needs:decide after:fronted-mode done:2026-12-18
  PLAN Q9. Decided: report it, don't refuse. /health and Front.health() report `contract` (GATEWAY_CONTRACT, MAJOR.MINOR); gateways check it with contractSatisfies; spec/vectors/contract.json records what it covers.
- [x] Keys between a gateway and a fronted instance: one Front asks for, one sent with each event batch ^caller-keys needs:ts,tests,docs who:claude done:2027-01-02
  `FRONT_KEY` with `auth.front_key`, `EVENTS_KEY` with `events.key`; both are options. Gateway contract 1.1. docs/self-hosting.md, docs/security.md.
- [x] Durable Objects answer only the instance's own Worker where there is a front key ^own-callers needs:ts,tests,docs who:claude done:2027-01-02
  HubDO and LimiterDO ask for a key made from `FRONT_KEY` (worker/src/durable/own-callers.ts). Nothing new to set. docs/security.md.
- [x] Event sink: audit entries and mailbox events to an operator-bound service binding or queue ^event-sink who:claude needs:ts done:2026-12-18
  PLAN §5.1. Delivered at least once, with ids for deduplication and no message bodies. Works in standalone mode too.
- [x] Embeddable UI: base path, injected transport, everything loaded through it ^ui-embed who:claude needs:ts after:fronted-mode done:2026-12-18
  PLAN §5.1. mount(element, { transport, basePath }); no sign-in screen in fronted mode; images, attachments and live events go through the transport as blobs and fetch-read streams. Document the host page's CSP. Check it in a browser.
- [x] Redaction: optional card-number redaction before storage, indexing, AI and export ^redaction who:claude needs:ts done:2026-12-18
  PLAN §8. Replace digit runs that pass the Luhn check in parsed text, the FTS index, snippets, AI input, exports and agent reads. The raw original is kept only if the admin chooses. Spec vectors for what is and isn't redacted.

## Architecture: one source for each closed set

From an architecture review on 2026-12-20. The operation list is declared once and guarded by tests, but several smaller vocabularies are repeated as inline string lists and switches with no guard against drift. Each fix makes spec the one source and derives the types, schemas and predicates from it.

- [x] Rule actions: one descriptor table per action kind in spec/src/rules.ts ^action-descriptors who:claude needs:ts done:2026-12-20
  ACTION_DESCRIPTORS in spec/src/rules.ts owns reversibility, adminOnly, needsMessage, hidesFromInbox, validation, destination, description and JSON Schema per ActionKind; REVERSIBLE, IRREVERSIBLE, ADMIN_ONLY and RULE_SCHEMA derive from it; Action is mutually exclusive and unpackAction() provides cast-free exhaustive switches.
- [x] Route types: one ROUTE_TYPES table in spec ^route-types who:claude needs:ts done:2026-12-20
  Exported ROUTE_TYPES, RouteType, Route, ROUTE_SCHEMA and ROUTES_SCHEMA from spec/src/operations.ts; create_address and update_address share ROUTES_SCHEMA, worker/src/pipeline/addresses.ts and ui/src/views/admin.tsx import Route from spec, and route switches in worker/src/ops/admin.ts and worker/src/inbound.ts are exhaustive.
- [x] Outbox statuses and the cancellable rule in spec ^outbox-statuses who:claude needs:ts done:2026-12-20
  Exported OUTBOX_STATUSES, OutboxStatus and isCancellable(outbox, now) from spec/src/operations.ts; list_outbox, worker/src/send.ts, worker/src/ops/send.ts, worker/src/ops/rates.ts and ui/src/views/mail.tsx all use them.
- [x] Task and event kinds declared once ^task-kinds who:claude needs:ts done:2026-12-20
  WebhookTask and SubethaTask are declared once in worker/src/env.ts and reused by both TaskJob and PublishItem in worker/src/events.ts, with an exhaustive switch in worker/src/tasks.ts.
- [x] One isLocal check for the environment ^is-local who:claude needs:ts done:2026-12-20
  Moved isLocal alongside isTest and isProduction into worker/src/env.ts and replaced every direct env.ENVIRONMENT comparison in worker/src/ with them.
- [x] One entry wrapper for request metering and flushing ^entry-wrapper who:claude needs:ts done:2026-12-20
  Added withSvc() and meterWorkerInvocation() in worker/src/db.ts; every entry point (app.ts, mcp.ts, routes.ts, auth/routes.ts, front.ts, index.ts) now runs through withSvc() so Svc creation, workers.requests metering and meter flushing happen in one place, and inbound.ts/tasks.ts no longer double-count.
- [x] Test that SQL CHECK lists match the spec enums ^sql-enum-check who:claude needs:ts,tests after:route-types,outbox-statuses done:2026-12-20
  Exported remaining closed-set tables (AUTOMATION_STATES, RULE_SCOPES, RULE_KINDS, FILTER_ACTIONS, FILTER_MATCHES, APPROVAL_STATUSES, LIMIT_LEVELS, LIMIT_DIRECTIONS, MIRROR_SOURCES, WEBHOOK_EVENTS) from spec/src/operations.ts and added worker/test/schema-enums.test.ts to compare every migrated sqlite_master CHECK (... IN (...)) list against spec and track unchecked spec-enum columns explicitly.

## Architecture: tools that would have flagged these

The issues above got in because the conventions in AGENTS.md are prose. Find tools that check them mechanically and run them in `pnpm check`, CI and the release workflow, so a local patch that bypasses a module or repeats a closed set fails before review.

- [x] Survey and choose static-analysis tools for duplication, boundaries and exhaustiveness ^arch-tools-survey who:claude needs:ts,docs done:2026-12-20
  Tried typescript-eslint, dependency-cruiser, jscpd, knip, semgrep and a zero-dep TypeScript AST script against bb173ed. Comparison, timings, findings and recommendation written in docs/arch-tools-proposal.md.
- [x] Decide which tools to adopt and how strict they are ^arch-tools-decide who:curt needs:decide after:arch-tools-survey done:2026-12-20
  Decided: adopt typescript-eslint, dependency-cruiser, the repo TypeScript AST script, and jscpd; fail pnpm check, CI and releases on all four (skip/ignore circular-dependency cycles in dependency-cruiser); fix all existing findings with no baseline file.
- [x] Module boundary checks in `pnpm check` and CI ^boundary-check who:claude needs:ts,ci after:arch-tools-decide done:2026-12-20
  Added .dependency-cruiser.cjs (package import directions and vendor isolation) and scripts/check-vendor.ts (SHA256SUMS verification) under `pnpm run check:boundaries`, wired into `pnpm check` and .github/workflows/ci.yml, and documented in AGENTS.md.
- [x] Exhaustiveness and restricted-syntax lint in `pnpm check` and CI ^lint-check who:claude needs:ts,ci after:arch-tools-decide done:2026-12-20
  Added eslint.config.mjs (typescript-eslint switch-exhaustiveness-check plus no-restricted-syntax for bare fetch, env.ENVIRONMENT comparisons, direct workers.requests metering, and UI transport bypasses), fixed all existing lint findings (spec/src/schema.ts, ui/src/router.ts, worker/src/auth/dba.ts, worker/src/ops/types.ts), wired `pnpm run lint` into `pnpm check` and CI, and documented in AGENTS.md.
- [x] Duplication and closed-set literal checks in `pnpm check` and CI ^dup-check who:claude needs:ts,ci after:arch-tools-decide done:2026-12-20
  Added scripts/check-closed-sets.ts (AST check driven directly by 16 @cloudmail/spec closed sets) and jscpd (--min-tokens 45 --min-lines 1 --threshold 0) under `pnpm run check:dup` and `pnpm run check:arch`, wired into `pnpm check` and CI.
- [x] Run the architecture checks in the release workflow and record them in the release notes ^release-arch-checks who:claude needs:ci after:boundary-check,lint-check,dup-check done:2026-12-20
  .github/workflows/release.yml now runs `tl check --strict` and full `pnpm check` before building and appends resolved tool versions from scripts/arch-tool-versions.ts to the release notes; scripts/build.ts runs `pnpm run check:arch` before building and records tool versions (or an explicit `--skip-checks` override) in BUILD.json.
- [x] Fix or baseline every finding the new tools report ^arch-findings who:claude needs:ts after:boundary-check,lint-check,dup-check done:2026-12-20
  Fixed all findings with no baseline file: 2 switch-exhaustiveness gaps (spec/src/schema.ts, ui/src/router.ts), bare fetch in worker/src/auth/dba.ts, 20 inline closed-set repeats across worker/src and ui/src, and all 9 jscpd clones (0.00% duplication).
- [x] Handle documented Cloudflare Email Sending event envelopes ^sending-event-envelope needs:ts,tests who:claude done:2026-12-24
  Cloudflare Queue events put messageId, recipient and bounce details in payload. normalizeSendEvent only reads flat event fields, so documented events do not correlate with the outbox or update suppressions. Support the published envelope and test delivery, bounce and complaint fixtures while retaining the legacy flat shape.
  normalizeSendEvent reads the six published cf.email.sending.message.* types from payload, and still reads flat events. A deferral is recorded but suppresses nothing, because Cloudflare is still retrying; a repeated event counts once towards the bounce rate; the subject is not stored. Cloudflare does not say whether payload.messageId is the id send() returned, so ^live-deploy has to confirm it: without a match, recipients are still suppressed but an address is never paused.

## Tech debt

From an audit on 2026-12-24.

- [x] Update the packages with open security alerts ^dep-alerts who:claude needs:ts done:2026-12-24
  hono 4.13.28 (the one alert in code the Worker ships, in an adapter cloudmail does not use) and, for the UI build, node-html-parser 9 under vite-prerender-plugin, which brings patched css-what and domutils. `pnpm audit` still names "cli": it mistakes the workspace folder cli/ for an unrelated npm package.
- [x] Break the 15 import cycles in worker/src and ui/src ^import-cycles who:claude needs:ts done:2026-12-24
  docs/arch-tools-proposal.md lists them; ^arch-tools-decide left them unchecked because they existed. All jobs now go through enqueue() in worker/src/queue.ts, which meters them. The test-only SYNC_QUEUES variable and its branches are gone: the tests install their own inline runner (worker/test/inline-queues.ts). runOperation is in worker/src/ops/run.ts, and refreshSidebar and the date and size formats have their own files in ui/src. The `await import()` calls that hid cycles are plain imports. pnpm check and pnpm e2e pass.
- [x] Should `pnpm check` fail on a new import cycle? ^cycle-check who:curt needs:decide after:import-cycles done:2026-12-25
  Decided: yes. This replaces the choice in ^arch-tools-decide to skip cycles. no-circular in .dependency-cruiser.cjs is an error, so `pnpm run check:boundaries` fails in pnpm check, CI and releases. Type-only and dynamic imports count too.
- [x] One constant for a day and an hour in worker/src ^time-constants who:claude needs:ts done:2026-12-24
  DAY and HOUR in worker/src/util.ts replace 25 literals and two local copies.
- [x] Type operation results in the UI instead of `any` ^ui-result-types who:claude needs:ts done:2026-12-24
  OperationResults in spec/src/results.ts says what 41 operations answer. The Worker's handlers and the client (createClient, createFrontClient, the UI's call()) are both checked against it, so renaming a field in one fails to typecheck in the other. An operation not listed still answers `any`.
  It found three defects, now fixed: a domain ready to send never showed as good in *Admin → Domains* (the UI looked for statuses check_domain never sets); mirrored rooms had no name in *Admin → Settings* (get_subetha left out `topic`); and get_settings said "capture" when EMAIL_PROVIDER is unset but the send binding exists.

From an audit on 2026-12-26.

- [x] Derive each operation's input type from its schema, for the handlers and the clients ^op-input-types who:claude needs:ts done:2026-12-26
  The `s.*` helpers in spec/src/schema.ts carry the type they describe, and OperationInputs is derived from the operation list. Handlers, createClient, createFrontClient and the UI's call() are checked against it; the 60 hand-written input annotations are gone. A missing handler, an unknown operation or a misspelled field fails to typecheck (spec/test/types.test.ts). tsc also refuses unused locals now.
  It found a spec test calling set_limit with fields it doesn't have, and the UI's Undo putting a null draft id in the compose window.
- [x] A function's manifest can't allow `reply` when it is created ^manifest-reply who:claude needs:ts,tests done:2026-12-26
  The engine and the UI's placeholder had `reply`, but create_function refused it, and update_rule took any manifest and dropped what it didn't know. MANIFEST_SCHEMA in spec/src/functions.ts now checks both, and FunctionManifest is derived from it.
- [x] Declare the closed sets that are still repeated ^closed-sets-rest who:claude needs:ts after:op-input-types done:2026-12-26
  AI_FEATURES and USAGE_DIMENSIONS are in spec, and "owner or admin", written out nine times, is isAdminRole(). check-closed-sets.ts now checks every string list the spec exports, without a list of them to maintain, and `<option>` menus too; it found AUTH_MODES repeated in worker/src/env.ts.
  Events were declared twice and had drifted: sinks got `sender.paused`, but create_webhook refused it. There is one list now, publishEvent() accepts only its types, and admins can subscribe a webhook to `sender.paused`.
- [x] Remove code nothing uses, and exports nothing imports ^dead-code who:claude needs:ts done:2026-12-26
  Dropped `export` from the 87 names used only in their own file, so tsc's noUnusedLocals now sees them; it then named what was dead: dbaEvent, labelNames, auditSend, chunk, currentReport and the Routes component. To look again: `pnpm dlx knip`, with the workaround in docs/arch-tools-proposal.md.
- [x] Bring PLAN's "Not built or not yet verified" up to date ^plan-current who:claude needs:docs done:2026-12-26
  Also said plainly, there and in docs/security.md, that a revoked credential works for up to five more minutes.
- [x] Should sends and admin changes check a credential online, as PLAN §5 says? ^online-verify who:curt needs:decide done:2026-12-29
  As built, every request verifies offline against a status list cached for DBA_STATUS_TTL (300 s by default), so revoking an agent at devicebasedauth.org takes up to five minutes. Options: keep that; check online for those operations, which costs a request each and needs a devicebasedauth.org API key as a new secret; or fetch the status list afresh for those operations, which needs no key. The issuer's event webhook alone is not enough: the verifier remembers pushed revocations per isolate.
  Curt chose “Fetch a fresh signed status list for sends and admin changes.” Refuse those operations if a fresh verified list is unavailable.
- [x] Update packages within their major versions ^dep-minor who:claude needs:ts done:2026-12-26
  wrangler 4.177.0, @cloudflare/vitest-plugin 1.13.2, workers-types, postal-mime 4.3.0 and typescript-eslint 8.77.0; the rest were already the latest of their major. Tests, e2e and a dry-run deploy pass on them.
- [x] Typecheck and lint the build, deploy and check scripts ^scripts-typecheck who:claude needs:ts done:2026-12-26
  No tsconfig covered scripts/ or spec/scripts, so nothing checked them. ESLint now also refuses a promise nobody waits for, everywhere.
- [x] A view that fails to load should say so ^load-failures who:claude needs:ts,tests done:2026-12-26
  Found by the promise rule. Most views said "Loading…" for ever, the conversation list said "Nothing in your inbox.", and a message body that couldn't be fetched showed the error's JSON as the message. Every view now loads through useLoad or useOp (ui/src/load.tsx), which also drops an answer that arrives after a newer request; `Loading` shows the failure with "Try again".
- [x] Which major package updates to take, and when? ^dep-majors who:curt needs:decide done:2026-12-29
  Behind by a major version on 2026-12-26: hono 4 → 5 and preact 10 → 11 (both shipped), vite 7 → 8, vitest 4 → 5, TypeScript 5.9 → 7. @types/node stays at 22 to match the Node the repository supports. No open security alert needs any of them.
  Curt chose “Approve staged, independently verified upgrades in both repos.”
- [x] Extract the operation-list generator into a shared package? ^op-list-package who:curt needs:decide done:2026-12-29
  Asked in curtcox/cloudmail issue 1 for todospace, which copies the pattern until then. ^op-input-types changes the part it would copy.
  Curt chose “Extract the common generator code and verify both apps’ output before adoption.”
- [x] Require a fresh DBA status list for mail sends and admin changes ^fresh-write-status who:claude needs:ts,tests,docs after:online-verify done:2026-12-30
  Apply this to DBA credential checks for sends and admin changes. Preserve the existing read path. Cover a credential revoked after the cache was populated and a failed refresh, and update PLAN.md and docs/security.md when the behavior ships.
  REST and MCP fetch and verify a fresh signed DBA list before sends, admin writes, and changes requiring rules:enable. Worker tests cover cached reads, a new revocation, and unavailable or invalid status lists. pnpm check passed.
- [x] Extract a shared operation-list generator for cloudmail and todospace ^op-list-extract who:claude needs:ts,tests,docs after:op-list-package done:2026-12-30
  Start with generation code that both services can use. Verify the generated outputs against both applications before either adopts the shared package.
  Added the standalone OpenAPI request generator in packages/operation-list. Its parameters and request bodies matched all 83 cloudmail operations and all 84 todospace operations at 7a58279. The tarball imported and typechecked outside the workspace. pnpm check and all 15 browser tests passed.
- [ ] Upgrade cloudmail dependencies in independently verified groups ^dep-majors-staged who:claude needs:ts,tests after:dep-majors
  Stage the upgrades listed in ^dep-majors in small compatible groups. Verify the current vendor requirements, separate runtime changes from tooling changes, and run the existing checks for every group.

## Diagnostics

- [x] SubEtha releases its diagnostics client (its ^diag-client) ^diag-ready who:subetha #external done:2026-12-27
  SubEtha's client is on its main and live, 2026-12-23
  Finished in subetha as ^diag-client on 2026-12-23 (tasklines audit --fix)
- [x] "Report a problem": send a diagnostic log through SubEtha ^diagnostics needs:tests who:claude after:diag-ready done:2026-12-23
  Owner decisions 2026-12-22. An app sends a log only when the person agrees: they press "Report a problem", or accept the offer made after an error. They see exactly what will be sent first. Tokens, keys and message contents are always removed. Reports are encrypted on the sender's device; only the topic's owner, and agents the owner gives a read-only key, can read them. Everyone can report, signed in or not. An unpaid user can send 5 reports an hour and 20 a day from one device; a report sent in parts counts once.
  Use SubEtha's diagnostics client, with this app's topic in its configuration (none in a fork until its owner sets one), and record this app's own steps and errors. The topic belongs to whoever runs the instance, and reporting is off until they set one. Leave out addresses, subjects, bodies and attachments. Test that reporting works signed out, that planted secrets are removed, and that nothing is sent without agreement. Disclose it where the app says what it sends.
  Claimed with --force while ^diag-ready is unticked: SubEtha's client is on its main and live, and ^diag-ready is not ours to tick.
  The UI has "Report a problem" (signed in or out), an offer after an uncaught error or a failed operation, and SubEtha's client vendored in ui/vendor/subetha, pinned by hash. Off by default: the topic, public key and days come from an instance file's problem_reports, or problemReports passed to mount() by a gateway's page, which then needs connect-src https://subetha.us. Tests open the sealed report and find no planted address, subject, body, attachment, search, id or cookie, no request before Send, and no button without a topic (e2e/tests/problems.spec.ts, embedded.spec.ts, ui/test/problems.test.ts, spec/test/reports.test.ts). Disclosed in docs/security.md. Left for whoever runs an instance: make the topic with subetha reports init @you/mail-reports and set it.
