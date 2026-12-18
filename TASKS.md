# cloudmail: work

The work list for this repository, in [Tasklines](https://github.com/curtcox/todo/blob/v0.1.0/docs/formats/tasklines.md).
The design is in [PLAN.md](PLAN.md). Check this file with
`npx --yes github:curtcox/todo#v0.1.0 check --strict`.

- **Last audited:** 2026-12-18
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
