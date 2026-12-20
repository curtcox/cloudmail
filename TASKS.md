# cloudmail: work

The work list for this repository, in [Tasklines](https://github.com/curtcox/todo/blob/v0.1.0/docs/formats/tasklines.md).
The design is in [PLAN.md](PLAN.md). Check this file with
`npx --yes github:curtcox/todo#v0.1.0 check --strict`.

- **Last audited:** 2026-12-20
- **Phase:** 0 to 8 are built (PLAN §13). Phase 9 is planned.

- @curt Owner can:decide,review,release,ops
- @claude Coding agent can:ts,tests,docs,ci

## Not yet built from phases 0 to 8

- [ ] Run against a real Cloudflare deployment and the live devicebasedauth.org issuer ^live-deploy who:curt needs:ops
  PLAN "Not built or not yet verified". So far the tests use Miniflare, a stubbed issuer and stubbed providers.
- [x] Playwright end-to-end tests against wrangler dev (`e2e/`) ^e2e who:claude needs:ts done:2026-12-18
- [ ] The cloudmail endpoint type and contract vectors on the SubEtha side ^subetha-endpoint #external
  Changes in curtcox/subetha (PLAN §11).
- [x] Run `tl check --strict` on this file in CI ^tasks-ci who:claude needs:ci done:2026-12-18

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
- [x] Event sink: audit entries and mailbox events to an operator-bound service binding or queue ^event-sink who:claude needs:ts done:2026-12-18
  PLAN §5.1. Delivered at least once, with ids for deduplication and no message bodies. Works in standalone mode too.
- [x] Embeddable UI: base path, injected transport, everything loaded through it ^ui-embed who:claude needs:ts after:fronted-mode done:2026-12-18
  PLAN §5.1. mount(element, { transport, basePath }); no sign-in screen in fronted mode; images, attachments and live events go through the transport as blobs and fetch-read streams. Document the host page's CSP. Check it in a browser.
- [x] Redaction: optional card-number redaction before storage, indexing, AI and export ^redaction who:claude needs:ts done:2026-12-18
  PLAN §8. Replace digit runs that pass the Luhn check in parsed text, the FTS index, snippets, AI input, exports and agent reads. The raw original is kept only if the admin chooses. Spec vectors for what is and isn't redacted.

## Architecture: one source for each closed set

From an architecture review on 2026-12-20. The operation list is declared once and guarded by tests, but several smaller vocabularies are repeated as inline string lists and switches with no guard against drift. Each fix makes spec the one source and derives the types, schemas and predicates from it.

- [ ] Rule actions: one descriptor table per action kind in spec/src/rules.ts ^action-descriptors who:claude needs:ts
  Today what an action kind is (reversible, needs a delivered message, hides mail from the inbox, its destination, its plain-language description) is worked out separately in worker/src/pipeline/engine.ts (actionDestination, applyOne's needsMessage), worker/src/pipeline/review.ts (describeAction, the "hides" list), spec/src/rules.ts (validation switch) and worker/src/ops/rules.ts (test_function re-lists IRREVERSIBLE inline). Make one table keyed by ACTION_KINDS, derive REVERSIBLE and IRREVERSIBLE from it, and make Action a union TypeScript can narrow so the `(a as { … })` casts go away. Switches over kinds that remain end in an exhaustiveness check.
- [ ] Route types: one ROUTE_TYPES table in spec ^route-types who:claude needs:ts
  The list mailbox, forward, subetha, webhook, function is in worker/src/pipeline/addresses.ts and in two copy-pasted route schemas in spec/src/operations.ts (create_address, update_address). Export ROUTE_TYPES and one route schema from spec; derive the Route type from them.
- [ ] Outbox statuses and the cancellable rule in spec ^outbox-statuses who:claude needs:ts
  Statuses are listed in the list_outbox enum, the queueSend return type in worker/src/send.ts and worker/src/ops/rates.ts. Whether a send can still be cancelled is written twice: worker/src/ops/send.ts (cancel_send) and ui/src/views/mail.tsx. Export OUTBOX_STATUSES and an isCancellable(outbox, now) predicate from spec and use them in the worker and the UI.
- [ ] Task and event kinds declared once ^task-kinds who:claude needs:ts
  The same union is in worker/src/events.ts and worker/src/env.ts. Keep one definition and import it.
- [ ] One isLocal check for the environment ^is-local who:claude needs:ts
  auth/session.ts defines isLocal, but app.ts (strict scope check) and auth/dba.ts re-derive "local or test". Move it next to Env and use it everywhere; do the same for any other ENVIRONMENT comparison that means the same thing.
- [ ] One entry wrapper for request metering and flushing ^entry-wrapper who:claude needs:ts
  Eight entry points (app.ts, mcp.ts, routes.ts, front.ts, index.ts, inbound.ts, tasks.ts, pipeline/sandbox.ts) each call svc.meter.add("workers.requests", 1) and flush by hand. One wrapper builds the Svc, meters the request and flushes, so a new entry point can't forget.
- [ ] Test that SQL CHECK lists match the spec enums ^sql-enum-check who:claude needs:ts,tests after:route-types,outbox-statuses
  Migrations repeat roles, automation states, rule scope and kind, and other closed sets as CHECK (… IN (…)). A test reads the CHECK lists from a migrated database (or the migration files) and compares them with the spec tables, naming the column that drifted. Columns without a CHECK that hold a spec enum are listed in the test so adding one is deliberate.

## Architecture: tools that would have flagged these

The issues above got in because the conventions in AGENTS.md are prose. Find tools that check them mechanically and run them in `pnpm check`, CI and the release workflow, so a local patch that bypasses a module or repeats a closed set fails before review.

- [ ] Survey and choose static-analysis tools for duplication, boundaries and exhaustiveness ^arch-tools-survey who:claude needs:ts,docs
  Try each against the current tree and record what it finds among the issues above, its false positives, run time and whether it works with the workspace's TypeScript sources (no build step). Candidates: typescript-eslint (switch-exhaustiveness-check, no-restricted-imports, no-restricted-syntax for bare fetch and literal ENVIRONMENT comparisons), dependency-cruiser (module boundaries: spec imports nothing from worker or ui; the UI reaches /v1 only through transport.ts; outbound HTTP only through providers/http.ts), jscpd (copy-paste detection, e.g. the route schemas), knip (unused exports and files), semgrep (custom patterns), and a small repository script that flags string literals from spec's closed sets appearing outside spec. Write up the comparison and a recommendation as a proposal for the owner.
- [ ] Decide which tools to adopt and how strict they are ^arch-tools-decide who:curt needs:decide after:arch-tools-survey
  New dev dependencies and CI time. Decide per tool: adopt, fail the build or only report, and whether an existing finding blocks adoption or goes in a baseline file.
- [ ] Module boundary checks in `pnpm check` and CI ^boundary-check who:claude needs:ts,ci after:arch-tools-decide
  Encode the AGENTS.md rules that are now prose: package import directions, the UI's transport rule, providerFetch for outbound HTTP, the vendored code left unmodified. Each failure message names the AGENTS.md convention it enforces. Update AGENTS.md to say the rule is checked and by what.
- [ ] Exhaustiveness and restricted-syntax lint in `pnpm check` and CI ^lint-check who:claude needs:ts,ci after:arch-tools-decide
  switch-exhaustiveness-check over unions from spec, and restricted-syntax rules for the patterns found above (bare fetch, inline lists of a spec enum's values, literal ENVIRONMENT comparisons, svc.meter.add("workers.requests") outside the entry wrapper).
- [ ] Duplication and closed-set literal checks in `pnpm check` and CI ^dup-check who:claude needs:ts,ci after:arch-tools-decide
  Copy-paste detection with a threshold the owner chose, and the check that values from spec's closed sets (scopes, action kinds, route types, statuses, task kinds) appear as literal lists only in spec. Single literals in typed comparisons are allowed; arrays and sets of them outside spec are not.
- [ ] Run the architecture checks in the release workflow and record them in the release notes ^release-arch-checks who:claude needs:ci after:boundary-check,lint-check,dup-check
  .github/workflows/release.yml runs the same checks as CI before building, so a tag can't ship code CI would refuse, and the release notes list the tool versions used. scripts/build.ts refuses to build when they fail, unless the owner passes an explicit override that the build records.
- [ ] Fix or baseline every finding the new tools report ^arch-findings who:claude needs:ts after:boundary-check,lint-check,dup-check
  Findings beyond the tasks above are fixed in the same style (one source in spec, derived elsewhere). Anything left in a baseline gets a reason and a task here, so the baseline only shrinks.
