# Proposal: Static-Analysis Tools for Architecture Checks

This proposal compares candidate tools for mechanically enforcing the conventions in [AGENTS.md](../AGENTS.md) and catching the closed-set drift found in the 2026-12-20 architecture review (`TASKS.md`).

Each tool was run against commit `bb173ed` (before fixing the seven "one source for each closed set" tasks) from an isolated install, using the workspace's TypeScript sources directly with no build step.

## Summary table

| Candidate | Version | New deps / disk | Run time | No-build TS? | Catches review issues? | False positives | Recommendation |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **typescript-eslint** | eslint 10.17, tseslint 8 | ~92 pkgs (~47 MB) | ~8.6s | Yes (`projectService`) | Exhaustiveness, `ENVIRONMENT`, `workers.requests`, bare `fetch` | Low once UI `/v1/` rule targets JSX/globals | **Adopt (fail build)** |
| **dependency-cruiser** | 18.9.1 | 43 pkgs (7.5 MB) | ~2.0s | Yes (`tsPreCompilationDeps`) | Package import boundaries, vendor isolation; also found 15 cycles | 0 on boundary rules | **Adopt (fail boundaries; warn/skip cycles)** |
| **Repo AST script** (`typescript` API) | existing `typescript` 5.9.3 | **0 deps** (0 MB) | **0.36s** | Yes (direct `.ts` import of `spec`) | **5 of 5** closed-set repeats + 3 bonus repeats | **0** | **Adopt (fail build)** |
| **jscpd** | 5.4.4 | 2 pkgs (~45 MB, Rust bin) | **0.1–0.2s** | Yes (lexer-based) | Route schema copy-paste (at `--min-lines 1 --min-tokens 45`), label loop, mail/send/route dupes | Low at `min-tokens 45` (12 clones total); noisy below 35 | **Adopt (fail above threshold or baseline)** |
| **knip** | 6.57.0 | 29 pkgs (25 MB) | ~2.8s | Partial (`worker/vitest.config.ts` path workaround) | Dead code only (0 of the 7 issues); found 57 unused exports, 1 unused root devDep | High (exports used by tests/introspection) | **Skip for now** (or report-only) |
| **semgrep** | — | Non-Node binary (~150+ MB) | — | Yes, but **no type info** | Overlaps `typescript-eslint` without exhaustiveness | — | **Reject** (non-Node toolchain, redundant) |

## Empirical findings against `bb173ed`

### 1. `typescript-eslint` (typed linting via `projectService: true`)

- **Works without a build step:** Yes. `parserOptions: { projectService: true }` resolves `@cloudmail/spec` directly from `spec/src/index.ts` and supports `allowImportingTsExtensions` across all four packages (`spec`, `worker`, `ui`, `cli`) in ~8.6s.
- **What it caught:**
  - `@typescript-eslint/switch-exhaustiveness-check`:
    - `worker/src/pipeline/engine.ts:233` — missing `"call" | "stop"` (part of `^action-descriptors`).
    - Bonus real findings: `ui/src/router.ts:26` (missing `"approvals" | "drafts" | "outbox"`), `spec/src/schema.ts:67` (missing `undefined`).
  - `no-restricted-syntax` on `env.ENVIRONMENT`:
    - Caught comparisons in `worker/src/app.ts:30`, `worker/src/auth/session.ts:12`, `worker/src/budget.ts:22`, `worker/src/ops/capture.ts:13`, `worker/src/providers/email.ts:73,83`, `worker/src/settings.ts:44`.
    - Using `MemberExpression[property.name='ENVIRONMENT']` (rather than only `BinaryExpression`) also catches `worker/src/auth/dba.ts:16` (`!["local", "test"].includes(env.ENVIRONMENT)`).
  - `no-restricted-syntax` on `svc.meter.add("workers.requests", ...)`:
    - Caught all 8 entry points (`app.ts`, `front.ts`, `inbound.ts`, `index.ts`, `mcp.ts`, `pipeline/sandbox.ts`, `routes.ts`, `tasks.ts`) — directly enforces `^entry-wrapper`.
  - `no-restricted-syntax` on bare `fetch(...)`:
    - Caught `worker/src/auth/dba.ts:16` (real violation of AGENTS.md's `providerFetch` convention), plus the two sanctioned wrappers (`worker/src/providers/http.ts:7`, `ui/src/transport.ts:17`) which get file-level exemptions.
- **False positives & rule design notes:**
  - A naive `Literal[value=/^\/v1\//]` rule in `ui/src/` produced 8 false positives on legitimate calls to `FileLink`, `JsonLink`, `fetchText`, and `followEvents` (which all route through `ui/src/transport.ts`). Scoping the UI rule to ban bare `fetch`, JSX `<a href>` / `<img src>` referencing `/v1/`, and `EventSource` avoids all 8 false positives while still enforcing the transport boundary.
  - `worker/src/ops/types.ts:13` has a stale `eslint-disable-next-line` comment.

### 2. `dependency-cruiser`

- **Works without a build step:** Yes, with `tsPreCompilationDeps: true` and `tsConfig: { fileName: "tsconfig.base.json" }`. Cruised 144 modules and 516 edges in ~2.0s.
- **What it caught:**
  - Package boundary rules (`spec` → nothing in `worker`/`ui`/`cli`; `ui` → no `worker`; `cli` → no `worker`/`ui`; `worker` → no `ui`/`cli`) and `worker/src/vendor` isolation: 0 violations today, immediate failure on any new cross-boundary import.
  - Circular dependency check (informational): surfaced 15 existing import cycles (`worker/src/events.ts` ↔ `tasks.ts` ↔ `sink.ts` ↔ `audit.ts` ↔ `send.ts`; `app.ts` ↔ `routes.ts`/`mcp.ts`; `ui/src/app.tsx` ↔ `views/*.tsx`).
- **Limits:** Only inspects module imports, so it cannot catch global `fetch()`, JSX `<img src="/v1/...">`, closed-set string lists, or switch exhaustiveness. Pairs cleanly with `typescript-eslint` and the closed-set script.

### 3. Small repository AST script (closed-set literal check + vendor check)

- **Works without a build step:** Yes. Runs directly with `node --experimental-strip-types` using the `typescript` 5.9.3 compiler API already in `devDependencies` (0 new dependencies, 0.36s across 77 source files).
- **Design:** Imports closed-set value arrays straight from `spec/src/*.ts` (so the checker itself cannot drift from `spec`), parses each `.ts`/`.tsx` file outside `spec/`, and flags array literals, `new Set([...])` literals, or string-literal union types containing 3+ values from a spec closed set (or 2+ when all members belong to that set). Single literals in typed comparisons (`status === "queued"`) are allowed.
- **What it caught (0 false positives):**
  - `worker/src/ops/rules.ts:269` — `ACTION_KINDS` array (`forward, reply, webhook, subetha.publish, drop`)
  - `worker/src/pipeline/engine.ts:231` — `ACTION_KINDS` array (`label, remove_label, archive, star, mark_read, trash, drop`)
  - `worker/src/pipeline/review.ts:252` — `ACTION_KINDS` array (`archive, trash, drop, mark_read`)
  - `worker/src/pipeline/addresses.ts:4` — `ROUTE_TYPES` union (`mailbox, forward, subetha, webhook, function`)
  - `worker/src/ops/rates.ts:58` — `OUTBOX_STATUSES` array (`queued, sending, failed`)
  - **Three bonus real findings** not listed in `TASKS.md`:
    - `worker/src/ops/admin.ts:63` — `ROLES` union (`owner, admin, member`)
    - `ui/src/views/admin.tsx:120` — `ROLES` array (`owner, admin, member`)
    - `worker/src/pipeline/engine.ts:18` — `AUTOMATION_STATES` union (`draft, live, paused`)
- **Bonus:** The same script can verify `worker/src/vendor/devicebasedauth` against a recorded SHA-256 manifest so vendored files cannot be edited silently.

### 4. `jscpd`

- **Works without a build step:** Yes (Rust-backed tokenizer; 92 files / 9,159 lines in 42–200ms).
- **Threshold sensitivity:**
  - `--min-tokens 40 --min-lines 4`: Found 9 clones (including `spec/src/rules.ts:284-288` vs `worker/src/pipeline/engine.ts:138-142` label tracking and `worker/src/app.ts` vs `routes.ts` request metering), **but missed** the copy-pasted route schemas in `spec/src/operations.ts` because each `op(...)` definition is on a single line.
  - `--min-tokens 45 --min-lines 1`: Found **12 clones total (0.56% tokens)**, including the exact `create_address` / `update_address` route schema clone (`spec/src/operations.ts:136` vs `137`, 1 line, 86 tokens), plus real small clones in `worker/src/ops/mail.ts`, `worker/src/ops/send.ts`, and `worker/src/routes.ts`.
  - `--min-tokens 25 --min-lines 2`: Noisy (dozens of `op({ ... })` boilerplate matches in `spec/src/operations.ts`).
- **Gotcha:** Prints promotional banners to stdout unless silenced or invoked via a JSON/silent reporter wrapper.

### 5. `knip`

- **Works without a build step:** Mostly, in ~2.8s, but its built-in Vitest plugin threw `ENOENT: scandir './migrations'` when loading `worker/vitest.config.ts` from the workspace root (that config reads `./migrations` relative to `worker/`). Disabling knip's `vitest` plugin for `worker` and listing `test/*.test.ts` as entries works around it.
- **What it caught:** None of the seven architecture-review issues (knip checks dead code, not boundaries/enums/exhaustiveness). It flagged 1 unused root devDependency (`vitest` in root `package.json`), 57 unused exports, and 18 unused exported types — many of which are intentionally exported for tests or introspection.
- **Assessment:** Useful as an occasional cleanup audit (`pnpm dlx knip`), not worth adding as a blocking CI gate today.

### 6. `semgrep`

- Not installed in this environment and not an npm package (requires Python/OCaml binary distribution).
- Has no TypeScript type checker, so it cannot replace `@typescript-eslint/switch-exhaustiveness-check`.
- Every syntactic rule it would add is already expressible in `typescript-eslint` + the 0-dependency TypeScript AST script. Not recommended.

## Recommendation

Adopt **four complementary checks**, adding **~11s total** to `pnpm check` (from ~14s to ~25s):

1. **`typescript-eslint` (fail build):** `switch-exhaustiveness-check` + `no-restricted-syntax` for bare `fetch`, `env.ENVIRONMENT` access outside `env.ts`, `workers.requests` outside the entry wrapper, and UI `/v1/` bypasses (JSX `<a href>`/`<img src>`, `EventSource`).
2. **`dependency-cruiser` (fail build on boundaries):** Package import directions (`spec` / `worker` / `ui` / `cli`) and `vendor/` isolation. Leave circular-dependency checks as report-only or off for now (15 existing cycles).
3. **Repo AST script `scripts/check-arch.ts` (fail build, 0 deps):** Closed-set literal check driven directly by `spec/src/*.ts` exports, plus vendored-code checksum verification.
4. **`jscpd` (fail on new clones / threshold):** Run at `--min-tokens 45 --min-lines 1` with either a small baseline or after cleaning up the ~12 existing clones (total duplicated tokens is only 0.56%).

Skip `knip` (or run only manually / report-only) and reject `semgrep`.

## Decisions needed from `@curt` (`^arch-tools-decide`)

1. **Tool set:** Adopt all four recommended tools (`typescript-eslint`, `dependency-cruiser`, repo AST script, `jscpd`), or drop `jscpd` / add `knip`?
2. **Strictness:** Fail `pnpm check` and CI on all adopted tools, or make any (e.g. `jscpd` or `dependency-cruiser` cycles) report-only?
3. **Existing findings:** Fix all existing findings right away (via `^arch-findings`: 2 switch exhaustiveness bugs, 3 bonus closed-set repeats, `dbaFetch` bare `fetch`, ~10 remaining `jscpd` clones), or allow a baseline file for `jscpd` / circular deps?
