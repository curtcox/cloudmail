# Working in this repository

cloudmail is self-hosted, agent-friendly email for domains on Cloudflare: one Worker (Hono,
TypeScript) with D1, R2, Queues and Durable Objects, a Preact UI, REST/MCP/WebMCP generated from one
operation list, and auth by devicebasedauth.org (DBA). The design is in [PLAN.md](PLAN.md).
`CLAUDE.md` points here, so keep this file current instead of copying it.

## Map

```
spec/      @cloudmail/spec: operations (one list → REST, MCP, WebMCP, CLI, OpenAPI), their results, rule language,
           search parser, function contract, errors.json, vectors/ (conformance), front.ts (fronted
           mode's principal assertion and createFrontClient). Workspace packages import src/;
           `pnpm run package` builds dist/ and the tarball a release attaches
worker/    the Worker: src/app.ts (dispatch), src/auth (DBA, sessions, local mode), src/inbound.ts,
           src/send.ts, src/pipeline (filters, routing, rules, functions), src/ops (handlers by area),
           src/providers (Cloudflare API, DNS, email, AI: every vendor behind an adapter),
           src/durable (HubDO live events, LimiterDO throttles), migrations/ (D1), test/ (Miniflare)
ui/        Preact + signals SPA (src/views per area, src/webmcp.ts), built by Vite into worker/public;
           public/_headers sets the app's CSP. src/embed.tsx is mount() for a gateway's page
           (build:embed → dist-embed/); every request goes through src/transport.ts. src/problems.ts is
           "Report a problem", sent by SubEtha's client in vendor/subetha
cli/       cloudmail CLI (generated from the operation list), `cloudmail instance render`
docs/      self-hosting.md, api.md (REST/MCP/WebMCP/CLI), security.md
e2e/       Playwright against wrangler dev (local mode, fresh database on port 8799), including the
           embedded UI on a stand-in host page; e2e/demo tests the built demo
demo/      the public demo (demo/README.md): the unmodified Worker and UI in one browser tab.
           src/cloud simulates Cloudflare and everyone outside; src/page boots the UI and the demo
           panel. .github/workflows/pages.yml publishes it from main
examples/  instance.example.json: an instance file for example.com (PLAN §2.1)
costs.yaml Cloudflare rates with sources; scripts/generate-costs.mjs → costs.generated.json
scripts/   build.ts (release builds), deploy.ts, generate-costs.mjs
CHANGELOG.md  versions and the migrations each adds
TASKS.md   planned work (Tasklines); check with `npx --yes github:curtcox/todo#v0.2.0 check --strict`
```

## Commands

```bash
pnpm install
pnpm typecheck
pnpm test          # spec vectors, CLI, UI and worker tests (Miniflare, no Cloudflare account needed)
pnpm dev           # build the UI, then wrangler dev on http://localhost:8787 (local mode)
pnpm check         # cost-model drift + architecture checks + typecheck + tests, as CI runs them
pnpm run check:arch # boundaries + vendor SHA-256 + eslint + closed-set literals + jscpd
pnpm run build --instance <file> --env <name> --out <dir>   # reproducible release build
pnpm run deploy --instance <file> --env <name>   # build, migrate, deploy (docs/self-hosting.md)
spec/scripts/check-package.sh   # pack @cloudmail/spec, install it in an empty project, typecheck
pnpm e2e           # Playwright end-to-end tests (E2E_CHANNEL=chrome to use an installed Chrome)
pnpm demo          # the demo on Vite's dev server
pnpm e2e:demo      # build the demo and test it in a browser, as pages.yml does before publishing
```

Local mode needs no accounts: sign in by name, inject mail with
`curl -X POST 'localhost:8787/dev/inbound?to=you@example.com&from=a@b.test' --data-binary @msg.eml`,
and read what would have been sent at `/dev/outbox`.

## Conventions

- **Stay generic.** Operators deploy cloudmail to their own Cloudflare domains. Code, config,
  docs and tests name no operator's host, account, ids, owner or resource names; use
  `example.com` and `.test`. A deployment's specifics belong in the operator's instance file
  (PLAN §2.1), kept in their own repository; `worker/wrangler.jsonc` is local mode only, and
  `cli/test/generic.test.ts` fails on other hosts or ids outside examples and tests. What one operator needs goes in as a general
  option that any operator could use.
- **One source for closed sets.** Shared vocabularies (scopes, roles, action kinds, route types,
  outbox/approval statuses, rule scopes/kinds/states, filter actions/matches, limit levels/directions,
  rate and usage dimensions, mirror sources, webhook events, AI features) live in `@cloudmail/spec`. Checked by
  `pnpm run check:dup` (`scripts/check-closed-sets.ts` forbids repeating any string list the spec exports as an inline array,
  union or `<option>` menu outside `spec/`, and `jscpd` forbids copy-paste clones at 45+ tokens), `pnpm run lint`
  (`@typescript-eslint/switch-exhaustiveness-check`), and `worker/test/schema-enums.test.ts`
  (compares migrated SQL `CHECK (... IN (...))` constraints against `spec`).
- **One operation list.** A new capability is an entry in `spec/src/operations.ts` plus a handler
  in `worker/src/ops/`; an operation without a handler fails to typecheck. Never add a REST-only route
  for something an agent could use.
- **Inputs are typed once**, by the operation's schema: the `s.*` helpers carry the type they describe, and
  `OperationInputs["name"]` is what handlers and clients are both checked against. Don't annotate a
  handler's `input`. In the UI, a menu over a closed set is a `Choice` (`ui/src/choice.tsx`).
- **Results are typed once**, in `OperationResults` (`spec/src/results.ts`). Handlers and the UI's
  `call()` are both checked against it. Add an operation there when something reads its result;
  don't annotate the result where it is read.
- **Errors are typed** (`spec/errors.json`); handlers throw `ApiError`. Extra detail goes in
  `reason`, never in `code`.
- **Message content is untrusted.** Model prompts fence it as data, AI output is normalized to
  closed sets, and nothing a model says is applied without an explicit user action (PRINCIPLES §11.4).
- **Effects go through intents.** Rules and functions return intents; the host checks policy,
  manifests and throttles before applying them. Irreversible kinds need confirmed destinations.
- **Meter what costs money.** D1 rows are metered automatically by `Db`; add `svc.meter.add(...)`
  for R2, queues, Durable Objects, AI and sends, with product keys from `costs.yaml`. Worker
  entry points go through `withSvc()` in `worker/src/db.ts` (checked by `pnpm run lint`, which
  forbids metering `workers.requests` directly outside `worker/src/db.ts`). Environment checks
  use `isLocal`/`isTest`/`isProduction` from `worker/src/env.ts` (also checked by `pnpm run lint`).
- **No import cycles**, type-only and dynamic imports included: move what both modules need into a
  third one. Checked by `pnpm run check:boundaries`.
- **Queue work** goes through `enqueue()` in `worker/src/queue.ts`, which meters it. Tests run jobs
  inline through `worker/test/inline-queues.ts`; `worker/src` has no test-only branches for queues.
- **Vendored code** in `worker/src/vendor/devicebasedauth` and `ui/vendor/subetha` is unmodified; see each README.
  Checked by `pnpm run check:boundaries` (`.dependency-cruiser.cjs` enforces vendor isolation and
  package import directions; `scripts/check-vendor.ts` verifies `SHA256SUMS`).
- **Problem reports hold no mail** (docs/security.md). Record fixed names and small facts through
  `ui/src/problems.ts`, never an address, subject, body, label, search, id or raw error message. The
  topic is the operator's: never add one here, not even as an example that works.
- **Outbound HTTP** goes through `providerFetch` (tests stub it) and never follows redirects
  unchecked; private hosts are refused (`isPrivateHost`). Checked by `pnpm run lint`
  (`eslint.config.mjs` forbids bare `fetch` outside `worker/src/providers/http.ts`).
- **A view loads through `useOp` or `useLoad`** (`ui/src/load.tsx`) and shows `<Loading of={…} />`
  until it has everything, so a failed load says so and can be tried again.
- **The UI calls operations only** through `@cloudmail/spec`'s client, as agents do; no private
  endpoints for the UI. Every request goes through `send()` in `ui/src/transport.ts` (never a
  bare `fetch`, `<img>` or link to `/v1/`), so the embedded UI works behind a gateway. Checked by
  `pnpm run lint` (`eslint.config.mjs` forbids bare `fetch`, `EventSource`, and JSX `<a href>` /
  `<img src>` targeting `/v1/`) and `pnpm run check:boundaries`. After
  changing it, run `pnpm dev` and check the page in a browser (and `ui/embed-demo/` for the
  embedded UI).
- **The demo runs the real code.** A new binding, outbound host or module in `worker/src` needs a
  stand-in in `demo/src/cloud`. Never branch on the demo in `worker/src` or `ui/src`.
- Tests sit in `worker/test`, `spec/test`, `cli/test`, `ui/test` and `demo/test`; run `pnpm check` before every push.
- **The gateway contract** (`GATEWAY_CONTRACT` in `spec/src/front.ts`) covers the Front methods,
  the principal assertion and every operation's method, path, scope and input fields. When
  `spec/test/contract.test.ts` fails, raise the minor for additions and the major for anything
  else, add a CHANGELOG line, and run `pnpm --filter @cloudmail/spec run contract`.
- **Migrations** are new files in `worker/migrations/` that only add tables and columns; list
  each under the unreleased version in `CHANGELOG.md` (a test checks).
- **Releases** are the owner's call: bump the version in every `package.json` and
  `SPEC_VERSION`, date the version in `CHANGELOG.md`, and tag `v<version>`.

## Ecosystem principles

This repository is part of the 256t ecosystem and follows
[PRINCIPLES.md](https://github.com/curtcox/Tools-for-pages-with-state-in-URL-fragments/blob/main/PRINCIPLES.md).
Where these instructions and the principles disagree, the principles win unless a deviation below
says otherwise. Do not add an undeclared deviation: ask the owner, and record it here once approved.

### Deviations

Declared in PLAN.md §2 at design time; approved by the owner on 2026-12-18.

- **§4.1, §4.2 (prepaid, metered, priced).** A self-hosted instance has one paying party, the
  operator, who pays Cloudflare directly; there is no price table and no tally integration.
  Everything that costs money is still metered and attributed (`meters`, `costs.yaml`), budgets
  and hard caps exist (§4.3.1, §4.3.2), and meters are reconciled with Cloudflare's billable usage
  (§4.1.7). Plan: add tally billing only if a hosted mode is built.
- **§8.2 (new shared service).** cloudmail is an app-plus-service for an operator's own domains,
  not a generic shared service. Revisit if a hosted mode is built.
