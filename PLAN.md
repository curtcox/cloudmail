# cloudmail plan

Simple, web-based, agent-friendly email for domains on Cloudflare.

Status: **phases 0 to 8 are built** (§13), except for the items listed below. Phase 9, instances
and gateways (§2.1, §5.1), is planned; the work is in [TASKS.md](TASKS.md). This document holds
the design. Where the build differs from it, the list below wins. How to run it is in
[docs/self-hosting.md](docs/self-hosting.md), automation is in [docs/api.md](docs/api.md), and
the security model is in [docs/security.md](docs/security.md).

### Where the implementation differs

- **Single tenant.** Tables have no `account_id`. A hosted mode would add it (§2). The data model
  sketch in §4 is the original design. The schema itself is in `worker/migrations/`.
- **Durable Objects.** `HubDO` (live events per mailbox) and `LimiterDO` (token buckets) replace
  `MailboxDO` and `RateDO`. D1 updates serialize flag changes. There is no `BudgetDO`: the budget
  is a setting, checked against the modelled month (`worker/src/budget.ts`), and the cap is
  enforced where AI, functions and sends start. No KV is used.
- **Rule stages.** draft → shadow → live, plus paused. There is no separate canary stage. Shadow
  covers it, and the monitors pause a live rule on spikes.
- **Auth.** Sign-in uses DBA's OIDC flow with the instance host as the client id. People are
  invited with single-use links, not by email address. A production instance can be claimed only
  by `OWNER_DBA_ACCOUNT`. Direct DBA credentials are checked against a signed status list.
  Reads use the verifier's cache. Sends and privileged changes fetch a fresh list (§5).
- **SubEtha.** Webhooks into cloudmail are verified with SubEtha's
  `X-SubEtha-Signature: t=…,v1=HMAC-SHA256` scheme. Mailbox events can publish to a topic
  (`settings.subetha.events_topic`).
- **Providers.** Email has `cloudflare` and `capture` (local). AI has `workers`, `stub` and
  `none`. SES and the DBA AI broker are not built.
- **Search** is FTS5 plus operators. Search by meaning (Vectorize) is not built.

### Not built or not yet verified

- Not yet run against a real Cloudflare deployment or the live devicebasedauth.org issuer. The
  tests use Miniflare, a stubbed issuer and stubbed providers, and the UI was checked in local
  mode.
- The *cloudmail endpoint* type and contract vectors on the SubEtha side (changes in the SubEtha
  repository).
- JMAP and hosted mode (open questions Q6 and Q8).

## 1. Goals

1. **Mail for your own Cloudflare domains, in a browser.** Read, compose, send, search, label and
   archive, with a three-pane UI and keyboard shortcuts that feel like Gmail.
2. **Your own processing and routing.** Users define rules and functions that act on their mail.
   AI helps write them, and also explains and tests them, so that a rule can't quietly drop,
   leak or flood mail.
3. **Automation as a first-class client.** Everything in the UI can also be done over REST, MCP
   (for remote agents) and WebMCP (for agents in the browser). All three are generated from one
   schema.
4. **Operator control.** Admins manage domains, addresses, filtering and routing, and can see and
   throttle message rates.
5. **Cost visibility.** Admin views show what running mail costs on Cloudflare: month to date,
   projected, by product, and broken down by domain, address, user and function.
6. **Interoperation with [SubEtha](https://github.com/curtcox/subetha).** Mail can notify SubEtha
   topics. SubEtha topics and Chat can send mail. Threads can be mirrored into SubEtha Chat, and
   SubEtha agents can work mail through cloudmail's tools.
7. **Auth by [DBA](https://github.com/curtcox/device-based-auth)** (devicebasedauth.org).
   Browsers, CLIs and agents each get their own revocable credential that states exactly what it
   may do.

### Non-goals (for now)

- IMAP, POP3 or JMAP access for desktop mail clients. JMAP is a possible later addition (§14).
- Mail for domains that are not on Cloudflare. Routing needs Cloudflare MX records.
- Hosting other people's domains for money. Phase 1 is **self-hosted** (§2). The design must not
  rule out a hosted, tally-billed service later.
- A spam filter competitive with large providers. We rely on SPF/DKIM/DMARC results, block and
  allow lists, and optional AI classification.

## 2. Deployment model

**Self-host first.** An operator deploys cloudmail to their **own** Cloudflare account, for
domains in that account, and pays Cloudflare directly. One deployment serves the operator and
the people they add: a household, a small team, and their agents.

Multi-tenant readiness is designed in, though not built:

- A self-hosted instance has exactly one account. As built, tables carry no `account_id`; a
  hosted mode would add it.
- Provider code sits behind adapters (§12), so a hosted instance can swap or add backends.
- Every operation that costs money already goes through internal meters (§9). A hosted mode
  would add tally reservations at the same points (PRINCIPLES §4.1.3). Self-hosted mode records
  the cost without charging anyone.

cloudmail joins the **256t ecosystem** and follows
[PRINCIPLES.md](https://github.com/curtcox/Tools-for-pages-with-state-in-URL-fragments/blob/main/PRINCIPLES.md):
an MIT license, a written spec with conformance vectors, provider adapters, a local mode that
needs no third-party accounts, self-serve export, and an `AGENTS.md` with a **Deviations** list.
Deviations, approved by the owner on 2026-12-18 and recorded in `AGENTS.md`:

- **§4.1 / §4.2 (prepaid, metered, priced).** A self-hosted instance has one paying party, the
  operator, so no price table or tally integration exists in phase 1. Meters and the cost model
  exist from day one (§9). Plan: add tally billing only if a hosted mode is built.
- **§8.2 (new shared service).** cloudmail is an app-plus-service for an operator's own domains,
  not a generic shared service. Revisit if a hosted mode is built.

### 2.1 Instances: one checkout, any domain

The repository describes cloudmail, never a deployment. It holds no operator's host, account id,
database id, owner or resource names. The only domains in it are `example.com` and `.test`, in
examples and tests. A test enforces this.

- **Instance files.** Each deployment is described by an instance file. The operator keeps it
  wherever they keep their own configuration, usually in a repository of their own. For each
  environment it gives:
  - the Worker name;
  - the host, or none (§5.1);
  - the account id;
  - resource names or a prefix;
  - the D1 id;
  - the email and AI providers;
  - the auth mode;
  - the owner.

  `cloudmail instance render <file> --env <name>` writes a Wrangler config into a build directory,
  and `pnpm run deploy --instance <file> --env <name>` uses it. Prefixes keep several instances apart
  in one account. One instance already serves many domains.
- The checked-in `worker/wrangler.jsonc` keeps **local mode only**.
  `examples/instance.example.json` shows a production and a staging environment on
  `example.com`.
- **Release builds.** Versions are tagged.
  `pnpm build --instance <file> --env <name> --out <dir>` builds the Worker and UI reproducibly
  from a tag. An operator can therefore:
  - pin a commit;
  - review an upgrade as a range of commits;
  - read upgrade notes per version, listing migrations (`CHANGELOG.md`).
- **Capture instances.** A deployed instance outside production can use `EMAIL_PROVIDER=capture`.
  It then takes injected inbound mail and shows its outbox through admin operations, not the
  local-only `/dev` routes. A staging instance therefore needs no mail DNS. Production refuses
  `capture`.

## 3. Platform facts this plan relies on

All checked against Cloudflare docs on 2026-12-18. Recheck before building, because Email Sending
is still labeled **beta**.

| Topic | Fact |
|---|---|
| Inbound | Email Routing sends each message to an Email Worker (`email()` handler) with the raw MIME. Inbound is unlimited and free. The Worker's own usage is billed as Workers usage. 25 MiB max message. 200 routing rules per domain. 30 domains per zone. Existing non-Cloudflare MX records block onboarding. |
| Outbound | Email Service: a `send_email` binding (`env.EMAIL.send({to, from, subject, html, text, attachments, headers, replyTo})` → `{messageId}`), a REST API and SMTP. Sending to arbitrary recipients needs Workers Paid and an onboarded sending domain. |
| Send limits | 25 MiB per message, 50 recipients (to+cc+bcc), 32 attachments, 16 KB of custom headers. A daily quota that starts low and grows (`E_DAILY_LIMIT_EXCEEDED` / 429). Per-zone rate and burst limits with no published number. |
| Send pricing | Workers Paid ($5/month minimum): 3,000 sends included per account per month, then $0.35 per 1,000. Sends to verified destination addresses are free and outside the quota. Hard bounces count toward the quota; API rejections don't. |
| Deliverability | Onboarding auto-creates SPF, DKIM and bounce MX on `cf-bounce.<domain>`, and adds `DMARC p=reject` if none exists. There is automatic suppression: complaints never expire, hard bounces last 7 days (permanent if the mailbox doesn't exist), soft bounces last 24 hours. A suppressed recipient fails the whole send unless "drop suppressed recipients" is on. |
| Events | Sending events can be delivered to a **Queue**. GraphQL datasets `emailSendingAdaptive(Groups)`, `emailRoutingAdaptive(Groups)` and `emailComplaintsAdaptiveGroups` are kept for 31 days. |
| Costs | The **Billable Usage API** (`GET /accounts/{id}/billable-usage`, needs a Billing Read token) gives per-product cost for the billing period. GraphQL analytics are explicitly not billing data. |
| Functions | **Dynamic Workers (Worker Loader)** run user-supplied code in fresh isolates, with outbound network controlled by the host. |
| WebMCP | `navigator.modelContext`. In Chrome it is an origin trial from M149 to M156, with shipping planned around M157. The spec is incubating at webmachinelearning.github.io/webmcp. It must stay progressive enhancement. |

Cloudmail's `add_domain --configure` manages inbound Email Routing. Initial Email Sending
onboarding and the sending-domain queue subscription use Cloudflare's documented dashboard
steps in [self-hosting §6](docs/self-hosting.md#6-add-a-domain). Cloudflare publishes APIs for
sending subdomains and for some queue subscription sources. Its public API reference does not
provide both operations needed for this setup.

## 4. Architecture

One Cloudflare Worker (TypeScript, Hono), with static assets for the UI. It matches SubEtha's
stack so that code and conventions can be shared.

```
                ┌────────────── Cloudflare account (operator's) ───────────────┐
 Internet MX ──►│ Email Routing ──► Worker email() ──► Queue: inbound          │
                │                                      │                       │
                │   Browser UI ──┐                     ▼                       │
                │   REST /v1 ────┼─► Worker fetch() ─► Pipeline:               │
                │   MCP /mcp ────┘     │  DBA verify    admin filters → routing│
                │                      │                → user rules → funcs   │
                │                      │                → deliver / act        │
                │                      ▼                       │               │
                │   D1 (metadata, FTS5)   R2 (raw MIME,        ▼               │
                │   KV (config cache)        attachments)   Queue: outbound ──►│ Email Service
                │   DO: MailboxDO, RateDO, BudgetDO         Queue: events  ◄───│ (send events)
                │   Worker Loader (user functions)          Cron: costs, GC    │
                │   Workers AI / Vectorize (optional)                          │
                └──────────────┬───────────────────────────────┬───────────────┘
                               │ DBA signed status lists      │ publish / subscribe
                         devicebasedauth.org                SubEtha relay
```

### Components

- **Inbound.** `email()` checks the size, writes the raw MIME to R2 (key = sha256), and enqueues
  `{account, envelope, r2key}`. It rejects at SMTP time (`setReject`) only for unknown addresses
  and admin block rules, so that senders get a bounce rather than silence. Everything else happens
  in the queue consumer: parse (with `postal-mime`), dedupe by Message-ID and hash, thread, run
  the pipeline, and index.
- **Pipeline.** Steps run in a fixed order, each logged to the message's trace:
  1. *Admin filters*: SPF/DKIM/DMARC policy, block and allow lists, size and attachment-type
     rules, optional spam classification.
  2. *Address routing*: which mailbox or mailboxes, aliases, plus-addressing, groups, catch-all,
     external forwards.
  3. *User rules*: declarative (§7).
  4. *User functions*: sandboxed JS (§7).
  5. *Delivery*: inbox, label, archive, or drop with a trace entry.

  Side effects such as forwarding, replying, SubEtha publishing and webhooks are collected as
  **intents** and applied after the pipeline finishes, through policy checks and rate limits.
  A loop guard uses `Auto-Submitted`, `X-Loop`, `List-*` headers and a per-thread hop counter.
- **Outbound.** Compose, reply, forward, rule intents and API sends all go to `Queue: outbound`.
  The consumer checks suppression and rate buckets (§8), builds threading headers
  (`In-Reply-To`, `References`, a `Message-ID` on the sending domain), calls `env.EMAIL.send`, and
  stores the sent copy. Retries use backoff on quota errors (`E_DAILY_LIMIT_EXCEEDED`), and
  permanent errors are surfaced in the UI. Delivery, bounce and complaint events arrive on
  `Queue: events` and update message status and suppression state.
- **Storage.**
  - *D1*: accounts, users, addresses, mailboxes, messages (headers, snippet, flags), threads,
    labels, drafts, rules, functions and versions, traces, audit log, meters and cost snapshots.
    An FTS5 table covers from/to/subject/body text.
  - *R2*: raw MIME and decoded attachments, content-addressed so duplicates are stored once.
    Retention policy is set per mailbox.
  - *Durable Objects*: `MailboxDO` (serializes flag and label changes, pushes live updates to open
    UIs over WebSocket), `RateDO` (token buckets, §8), `BudgetDO` (cost caps, §9).
  - *Vectorize + Workers AI embeddings* (optional): search by meaning.
- **Cron.** Hourly: snapshot cost and usage data (§9), evaluate anomaly checks on functions and
  rates. Daily: retention and garbage collection, suppression sync, DNS health checks for each
  domain.

### Data model sketch (D1)

```
accounts(id, name, created)
users(id, account_id, dba_subject, display_name, role)          -- role: owner|admin|member
domains(id, account_id, name, zone_id, routing_ok, sending_ok, dns_checked)
addresses(id, domain_id, local_part, kind, mailbox_id, owner_user_id, send_allowed)
                                                                 -- kind: mailbox|alias|group|catchall
mailboxes(id, account_id, name, retention_days)
threads(id, mailbox_id, subject_norm, last_at, message_count)
messages(id, mailbox_id, thread_id, message_id_hdr, r2_key, from_addr, to_json, cc_json,
         subject, snippet, sent_at, received_at, size, has_attach, auth_json,
         direction, status, flags)                              -- flags: unread, starred, archived, trashed
labels(id, mailbox_id, name, color, system); message_labels(message_id, label_id)
drafts(id, mailbox_id, thread_id, json, updated)
rules(id, mailbox_id|null, scope, version, json, state)         -- state: draft|shadow|canary|live|paused
functions(id, mailbox_id|null, version, code_hash, r2_key, manifest_json, state)
traces(message_id, step, rule_or_fn, decision_json, at)
intents(id, message_id, kind, payload_json, state, applied_at)  -- kind: forward|reply|publish|webhook…
audit(id, account_id, actor, credential_id, action, target, detail_json, at)
meters(day, account_id, dim_kind, dim_id, product, unit, qty)
cost_snapshots(day, product, qty, cost_usd, source)             -- source: billable-usage|graphql|model
```

## 5. Auth with DBA

- **Sign-in.** The UI uses DBA's browser SDK or frame. It enrolls the browser as a device, and the
  device's credential lists cloudmail actions for this instance's audience (the configured host,
  never hard-coded, per PRINCIPLES §3.2). An account's first user becomes `owner`. Others are
  invited with single-use links and claim them with a DBA credential. As built, a production
  instance's first owner must be named in `OWNER_DBA_ACCOUNT`.
- **Verification.** The Worker verifies direct DBA credentials with the vendored
  `@devicebasedauth/verify`. The signed status list is normally cached for up to `DBA_STATUS_TTL`
  seconds (300 by default), subject to the issuer's TTL. REST and MCP fetch and verify a fresh
  signed list before sending mail or running a write that requires an admin scope or `rules:enable`.
  The operation is refused if the fresh check cannot verify the credential's status. Revocation
  timing depends on when the issuer publishes the updated list. The fetch uses the issuer's public
  status list and needs no DBA API key.
- **Action catalog** (in `spec/actions.md`), with namespaces scoped to mailboxes, addresses or
  labels:

  | Action | Meaning |
  |---|---|
  | `cloudmail:mail:read` | Read messages, optionally limited to mailboxes or labels |
  | `cloudmail:mail:organize` | Label, archive, star, mark read, trash |
  | `cloudmail:mail:draft` | Create and edit drafts |
  | `cloudmail:mail:send` | Send, optionally limited to from-addresses, recipient patterns and a daily budget |
  | `cloudmail:rules:write` | Create and edit rules and functions (drafts and shadow mode only) |
  | `cloudmail:rules:enable` | Put a rule or function live |
  | `cloudmail:admin:addresses` / `:routing` / `:filters` / `:rates` | Admin areas |
  | `cloudmail:admin:costs` | Cost views |

- **Agents.** An agent is just another enrolled device (via the `dba` CLI or plugin) with a
  narrow grant. One example is "read `label:receipts`, draft only". Another is "send only from
  `bot@example.com` to `*@example.com`, 20 a day". When a grant asks for **owner approval** on
  sending, an agent's send is held until the owner approves it on DBA's approval page, or in the
  cloudmail UI's *Approvals* view.
- **Audit.** Every mutating request records the DBA credential id. The next fresh check
  refuses a credential once the issuer lists it as revoked. The audit log shows what it did.

### 5.1 Fronted mode: behind an operator's gateway

Some operators already run a gateway with its own sign-in, authorization and audit. Such an
operator can put cloudmail behind it with `AUTH_MODE=fronted`. Standalone mode, described above,
stays the default.

- **Entry points.** The Worker exports a `Front` entrypoint for
  [service bindings](https://developers.cloudflare.com/workers/runtime-apis/bindings/service-bindings/).
  `call(operation, input, principal)` covers every operation. Streaming calls cover raw MIME,
  attachments, sanitized HTML, image-proxy fetches and the event stream. Only a Worker bound to it
  can reach it, and with the `FRONT_KEY` secret only one that sends the key.
- **What is off.** The default `fetch()` serves `/health` only. These are off:
  - OIDC sign-in, cookie sessions and invites;
  - `/v1`, `/mcp` and `/auth/*`;
  - the UI's own sign-in screen.

  The renderer gives a fronted instance no route and no `workers.dev` address. `email()`, the
  queues and cron work as before.
- **Principal assertion.** The contract is in `spec/src/front.ts`, with conformance vectors:

  | Field | Meaning |
  |---|---|
  | `subject` | The gateway's stable id for the person, such as a DBA account |
  | `display_name` | The person's name |
  | `credential_id` | The gateway's credential id |
  | `device_name` | The device's name |
  | `agent` | Whether the caller is an agent |
  | `scopes` | The cloudmail scopes the gateway allows for this call |
  | `resources` | Optional resource limits, such as `mailbox:<id>` |
  | `request_id` | The gateway's reference, kept in cloudmail's audit log |

  cloudmail intersects the scopes with the user's role, then applies everything it applies to
  its own principals:
  - mailbox membership;
  - agent holds;
  - operations only a person may do;
  - intent policy and confirmed destinations;
  - throttles and the budget.
- **Users.** The subject in `FRONTED_OWNER` becomes the owner on its first call. An admin adds
  other subjects. Invites are refused.
- **Operation scopes.** Each operation declares every scope it can need, including scopes that
  depend on its input. For example, `set_rule_state` to `live` needs `rules:enable`. `scopesFor(op,
  input)` in `@cloudmail/spec` exports this, so a gateway can require its own, stronger check
  before calling. A test fails if a handler checks a scope that the declaration doesn't name.
- **Tighten-only limits.** The scope `admin:rates:tighten` allows `set_limit` only when the new
  limit is no looser than the one in effect, which cloudmail checks itself. A gateway or a role
  can then allow lowering limits more freely than raising them.
- **Spec package.** `@cloudmail/spec` is built and installable at a pinned version without the
  rest of the repository. It exports the operation list, the input schemas, `scopesFor`, the
  principal assertion and a typed client for a `Front` binding.
- **Event sink.** An optional `EVENTS` binding receives audit entries and mailbox events. It is a
  service binding with `record(batch)`, which can get a key to check, or a queue. Delivery is at least once, with ids for
  deduplication, and no message bodies. The sink works in standalone mode too.
- **Embeddable UI.** The UI builds under a base path. `mount(element, { transport, basePath })`
  takes a transport, which is a fetch that the host page authorizes. It has no sign-in screen.
  Images, attachments and live events also go through the transport, as blobs and fetch-read
  streams, because a gateway that authorizes by header can't authorize a plain `<img>` or
  WebSocket. The docs list the CSP that the host page needs for the sandboxed HTML frame.

## 6. Web UI

A static single-page app (Preact and signals, built with Vite, as in SubEtha Chat), served from
the Worker's assets.

- **Layout.** A left rail with mailboxes, labels, *Approvals*, *Rules* and *Admin*. A message list
  grouped by conversation. A reading pane or full-thread view. On a phone, a menu button slides the rail over the page.
- **Mail actions.** Compose in a modal or full window, with drafts autosaved. Reply, reply-all and
  forward, with the quote collapsed. Archive, trash, labels, star, read/unread, and undo send
  (a short hold in the outbound queue). Snooze is a stretch goal.
- **Keyboard.** `c` compose, `/` search, `j`/`k` move, `o` open, `e` archive, `#` trash,
  `r`/`a`/`f` reply/all/forward, `l` label, `x` select, `g i` inbox. `?` shows all shortcuts.
- **Search.** Gmail-style operators (`from:`, `to:`, `subject:`, `label:`, `has:attachment`,
  `is:unread`, `in:anywhere`, `before:`, `after:`, `larger:`, quoted phrases, `-negation`) are
  compiled into SQL plus FTS5. There is an optional *meaning* toggle that uses Vectorize.
- **Safe rendering.** HTML mail is rendered in a sandboxed `iframe` (no scripts, no same-origin)
  after sanitization. Remote images are blocked by default and fetched through an image proxy
  when the user allows them. Attachments download with `Content-Disposition: attachment`. A
  strict CSP applies throughout.
- **Live updates.** A WebSocket to `MailboxDO` pushes new mail and flag changes.
- **Agent-readable.** Every view has a stable URL (`#/m/<mailbox>/t/<thread>`). Messages have
  a plain-text or Markdown rendering. The UI registers WebMCP tools (§10).

## 7. Rules and functions, with AI safety

### 7.1 Rules (declarative)

Rules are JSON, defined by a JSON Schema in `spec/rules.schema.json`, so they can be shown,
diffed, analyzed and tested without running code.

```json
{
  "name": "Receipts",
  "match": { "all": [
    { "from": { "domain_in": ["stripe.com", "paddle.com"] } },
    { "subject": { "regex": "(?i)receipt|invoice" } },
    { "auth": { "dmarc": "pass" } }
  ]},
  "actions": [
    { "label": "receipts" },
    { "archive": true },
    { "subetha.publish": { "topic": "@me/receipts", "priority": 2 } }
  ]
}
```

Matchers cover from, to, cc, subject, body, headers, size, attachments, auth results, existing
labels, the recipient address, time, and an optional `ai.classify` (§7.4).

Actions cover label, archive, star, mark read, trash, deliver to another mailbox, forward,
auto-reply from a template, reject (admin scope only), webhook, `subetha.publish`, and
`call` a function.

### 7.2 Functions (sandboxed JS)

Functions handle cases that rules can't express. A function is a module that exports
`async function process(msg, ctx)` and **returns intents**. It never causes side effects itself.

- **Sandbox.** It runs in a Dynamic Worker isolate created by Worker Loader. It has **no network**
  (`globalOutbound: null`), no bindings, a CPU limit and a wall-clock limit. `ctx` gives
  read-only capabilities that the function's manifest declares, for example `ctx.thread()`,
  `ctx.contacts.has(addr)` or `ctx.kv` (a small per-function store), and nothing else.
- **Intents** use the same vocabulary as rule actions. The host checks them against policy before
  applying them (§7.3). For example, a function can return `forward` only to destinations its
  manifest declares and an admin has verified.
- **Versions.** Code is stored in R2 by hash, so every message trace names the exact version that
  handled it. Rollback means re-pointing to an earlier hash.
- **Local.** The same runner works in `wrangler dev`, and `cloudmail fn test` runs a function
  against `.eml` fixtures.

### 7.3 Lifecycle: avoiding unintended consequences

A rule or function goes through stages, and the UI shows which stage it is in:

1. **Draft.** Written by hand or by the AI assistant from a plain-language request ("file
   anything from my kids' school under *School* and ping me on SubEtha if it mentions a
   closure").
2. **Review.** The assistant explains, in plain language, what it does. It then lists
   risks, checked against a fixed list:
   - Mail could be lost or hidden (drop, trash, auto-archive of mail from known contacts).
   - Data could leave the account (forwards, webhooks, publishes, and to whom).
   - Loops or storms (auto-replies, forwards to lists, self-addressed mail).
   - Volume and cost (expected sends a day based on recent mail, AI calls a message).
   - Overlap or conflict with existing rules.

   Static checks run on top of the AI review: schema validation, forward destinations that
   aren't on the allowlist, regexes that match everything, and missing loop guards for
   auto-replies.
3. **Dry run.** Replays the last N days of mail (default 30) through the pipeline with the
   candidate added. It shows a diff: *would label 212, archive 198, forward 0, publish 14*,
   with samples, and calls out anything that hits starred, important or known-contact mail.
4. **Shadow.** Live, but log-only for a set period. Traces show what would have happened.
5. **Canary → Live.** Becoming live requires an explicit user action and
   `cloudmail:rules:enable` (PRINCIPLES §11.4: model output is applied only by explicit user
   action). Irreversible actions (forward, auto-reply, webhook, reject) need a second
   confirmation that names the destinations.
6. **Monitor.** Per-rule counters run against expected volume from the dry run. A rule is
   **auto-paused**, and the owner notified (in the UI and optionally via SubEtha), on a volume
   spike, loop detection, a function error rate above a threshold, or a budget breach. Every
   reversible action (labels, archive, trash) can be **bulk-undone** from the rule's trace.

Admin-scope rules (filters for all addresses) follow the same lifecycle, and only `admin` users
may enable them.

### 7.4 AI provider

- It is **pluggable**, behind `providers/ai/`. **Workers AI** through a binding is the default,
  so no keys are stored. Anthropic and others are available through DBA-brokered credentials, as
  in SubEtha, which stores zero provider keys.
- Every call sets `maxTokens`, caps input size, and passes through `BudgetDO`, so it is metered
  and capped (§9).
- AI is opt-in per feature (assistant, classify, summarize, search by meaning) (PRINCIPLES §11.1).
- **Email content is untrusted input.** Prompts fence message text as data. Classifier output is
  normalized to a closed set of labels. An assistant suggestion is never applied without a user
  action, which limits the reach of prompt injection carried in mail.

## 8. Admin

- **Domains.** Add a zone already in the operator's Cloudflare account. cloudmail uses an
  operator-provided API token (a Worker secret with the narrowest scopes: Email Routing edit,
  Email Sending edit, DNS read, Billing read) to enable Email Routing, point the catch-all at the
  Worker, onboard the sending domain, and then check MX, SPF, DKIM and DMARC. Each domain gets a
  health card that explains anything missing or conflicting (for example existing MX records,
  error 2008).
- **Addresses.** Mailboxes, aliases, groups (fan-out to several mailboxes), plus-addressing and
  catch-all. Each address has an owner, send permission and a default signature. External
  forward destinations must be verified (Email Routing destination addresses, max 200 per
  account).
- **Filtering.** Domain-wide or address-wide block and allow lists (address, domain, IP),
  SPF/DKIM/DMARC enforcement levels, size and attachment-type limits, and an optional AI spam
  classifier.
- **Redaction** (optional). Card numbers, meaning digit runs that pass the Luhn check, are
  replaced before the parsed text is stored, indexed, put in a snippet, sent to AI, exported or
  read by an agent. The raw original is kept only if the admin chooses.
- **Routing.** A visual table from address to destinations (mailbox, external forward, SubEtha
  topic, webhook, function), with the same dry run used for rules.
- **Rate monitoring.** Charts of inbound and outbound mail per domain, address, user, credential
  and function. Bounce and complaint rates, compared with healthy thresholds. Send-quota
  usage against Cloudflare's daily limit. Queue depth and retry counts.
- **Rate throttling.** Token buckets in `RateDO` at five levels: global, domain, address, user and
  DBA credential, for both outbound sends and inbound processing (AI and function invocations).
  Defaults are conservative and adjustable in the UI. Some limits act automatically:
  - Outbound is paused for an address whose bounce or complaint rate passes a threshold.
  - A sender is held when sends start failing with Cloudflare quota errors, and resumes when
    the quota resets.
  - Senders that flood inbound mail are slowed, then rejected.
- **Approvals.** Held agent sends and rule enablements waiting for a human.
- **Audit log.** Searchable and exportable.

## 9. Cost tracking

The goal is to answer "what is mail costing me, and why?", and to keep it from running away.

- **Cost model.** `costs.yaml` holds the Cloudflare rates cloudmail uses, each with a source URL
  and date: Workers requests and CPU, D1 rows read and written plus storage, R2 storage and
  class A/B operations, Queues, Durable Objects, Workers AI neurons, Vectorize, Email sending
  (3k included, then $0.35/1k), and the Workers Paid minimum.
- **Internal meters.** Every operation records units in `meters` with its attribution: domain,
  address, user, credential, rule or function. This yields *modelled* cost, attributed to the
  things that caused it.
- **Provider data**, snapshotted hourly by cron because GraphQL data is kept for only 31 days:
  - The Billable Usage API gives authoritative per-product cost for the billing period.
  - The GraphQL email datasets give send, route and complaint counts.
- **Views.**
  - Month to date and projected month end, by Cloudflare product.
  - Cost per 1,000 messages received and sent.
  - Breakdowns by domain, address, user, rule, function and AI feature.
  - Top cost drivers this week.
- **Reconciliation.** Modelled cost is compared with Billable Usage per product, and any gap
  above a threshold is flagged as a cost-model bug (PRINCIPLES §4.1.7).
- **Budgets and hard caps.** The operator sets a monthly budget, and `BudgetDO` enforces it
  (PRINCIPLES §4.3.1/§4.3.2). At 80% it warns in the UI and via SubEtha. At 100% it first stops
  optional spend (AI, search by meaning, function invocations), and then throttles outbound sends
  to a reserve allowance. Receiving and reading mail never stop. Cloudflare-side billing alerts
  are documented in the self-hosting guide as the backstop.

## 10. Automation: REST, MCP and WebMCP

**One schema source.** Operations are defined once (in TypeScript with JSON Schema output) in
`spec/operations/`, and the following are generated from it:

- the REST routes and **OpenAPI 3.1** (`/v1/openapi.json`)
- **MCP** tool definitions
- **WebMCP** tool registrations
- the `cloudmail` CLI and a TypeScript SDK
- `llms.txt`

### Common rules for all three

- Errors are typed (`spec/errors.json`).
- `Idempotency-Key` on sends and other mutations.
- `?dry_run=1` on anything with effects.
- Cursor pagination.
- Stable ids.
- A plain-text or Markdown body alongside HTML.
- Explicit "untrusted content" markers on message bodies.

### REST (`/v1`)

| Area | Endpoints |
|---|---|
| Mail | `messages`, `threads`, `search?q=`, `drafts`, `send`, `labels`, `messages/{id}/raw`, `attachments/{id}` |
| Rules | `rules`, `functions`, plus `/{id}/review`, `/{id}/dry-run`, `/{id}/state`, `/{id}/trace`, `/{id}/undo` |
| Events | `events` (SSE stream of mailbox events), `webhooks` (per-mailbox subscriptions) |
| Admin | `admin/domains`, `admin/addresses`, `admin/filters`, `admin/routing`, `admin/rates`, `admin/approvals`, `admin/audit` |
| Costs | `admin/costs`, `admin/usage`, `admin/budget` |
| Export | `export` (mbox per mailbox, plus JSON for labels, rules, functions and audit) |

### MCP (`/mcp`, streamable HTTP)

- Tools mirror the operations, for example `search_mail`, `read_thread`, `list_labels`,
  `label_messages`, `archive`, `create_draft`, `send_email`, `propose_rule`, `dry_run_rule` and
  `get_costs`. Each carries read-only and destructive hints.
- Auth uses a DBA credential. MCP clients that expect OAuth use an OAuth front that DBA
  credentials back, following SubEtha's `oauth.ts` pattern. Which is used is open question Q3.
- `send_email` from an agent honors the grant's recipient patterns, budget and owner-approval
  hold. `propose_rule` can create drafts only. An agent can't enable a rule unless its grant
  includes `rules:enable`.

### WebMCP

- Feature-detect `navigator.modelContext`, and register the generated tools from the UI, acting
  with the signed-in browser's credential.
- Context-aware extras are available while viewing a thread (`summarize_current_thread`,
  `reply_to_current`).
- Progressive enhancement only (PRINCIPLES §12.2). Nothing exists only through WebMCP.

## 11. SubEtha interoperation

Both services accept DBA credentials, so one device can hold grants for both audiences.

1. **Notify on mail.** The `subetha.publish` rule and function intent publishes to a topic, with
   title, message, priority and a click URL to the thread. It authenticates with a DBA grant for
   SubEtha (or a SubEtha token stored as a secret). Uses include new-mail alerts, daily digests,
   rule auto-pause alerts and budget warnings. SubEtha's escalation can then reach push, SMS or
   voice.
2. **Topics and Chat → email.** cloudmail subscribes to chosen SubEtha topics (webhook delivery
   into `POST /v1/integrations/subetha/inbound`, signed) and maps each message to an outbound
   email, from a configured address and to configured recipients, through the normal outbound
   policy and throttles. It also offers SubEtha a *cloudmail endpoint* type: SubEtha's email
   delivery (today the Cloudflare binding or SES, from `notify@subetha.us`) can send through an
   operator's cloudmail, so that mail comes from the operator's own domain.
3. **Mail ↔ SubEtha Chat.** A mailbox, label or thread can be mirrored into a Chat room or thread.
   Inbound messages post into the room, and replies in the room go out as email with correct
   `In-Reply-To` and `References`. A mapping table links email threads and Chat threads.
   End-to-end encrypted rooms can't be bridged server-side unless cloudmail is a room member
   holding keys (open question Q4).
4. **Agent bridge.** SubEtha agents (for example the `@duet` bridge) call cloudmail's MCP tools
   under their own DBA grants. cloudmail can publish a mailbox event stream to a SubEtha topic, so
   that agents subscribe without polling.

Contracts between the two are written as specs with vectors on both sides (PRINCIPLES §3.3.1):
the inbound webhook payload, the endpoint type, and the Chat mapping. Changes needed in the
SubEtha repository are tracked there.

## 12. Repository layout, local mode, self-hosting

```
spec/            operations, rules.schema.json, function API, actions.md, errors.json,
                 openapi (generated), conformance vectors (rule evaluation, search parsing,
                 MIME parsing and threading, SubEtha contracts)
worker/          Hono app, email() handler, queue consumers, Durable Objects, pipeline,
                 providers/ (email-cloudflare, email-ses, ai-workers, ai-dba-broker,
                 costs-cloudflare, dns-cloudflare), migrations/ (D1), tests (Miniflare)
ui/              Preact SPA (Vite → worker assets), WebMCP registration
cli/             cloudmail CLI (generated from spec + hand-written fixtures/tooling)
costs.yaml       Cloudflare rates with sources (§9)
docs/            self-hosting guide, admin guide, API/MCP docs, security notes
e2e/             Playwright against wrangler dev
examples/        instance files for example.com (§2.1)
```

- **Local mode.** It needs no Cloudflare account. `wrangler dev` with Miniflare D1, R2, Queues
  and DOs. `POST /dev/inbound` accepts an `.eml`, and outbound mail is captured into a local
  *Outbox* viewer instead of being sent. `Authorization: LocalDev <name>` stands in for DBA,
  as in DBA's own local mode, and a stub AI provider gives deterministic answers.
- **Self-hosting guide.** Prerequisites (Workers Paid, a zone with no foreign MX records), the
  API token scopes, instance files (§2.1), `wrangler deploy`, first-owner bootstrap, adding a domain, Cloudflare billing
  alerts, backup and restore.
- **Export.** Self-serve and documented (PRINCIPLES §3.1.1): mbox per mailbox, plus JSON for
  everything else, with 256t bundle support once that schema is settled.
- **CI.** Typecheck, unit and Miniflare tests, spec vectors, OpenAPI drift, the cost-model check,
  e2e, the file-size check, and `tl check --strict` on `TASKS.md`.

## 13. Phases

Each phase ends with something usable, and later phases build on it. Meters (§9) are built from
phase 1 onward, so cost history starts on day one.

| # | Phase | Done when |
|---|---|---|
| 0 | **Scaffold** | MIT license, `AGENTS.md` (PRINCIPLES link and deviations), `TASKS.md`, pnpm workspace, CI, local mode boots, DBA sign-in works locally and against devicebasedauth.org |
| 1 | **Receive and read** | Inbound via Email Routing → R2/D1. Threads, labels, archive, trash, read state. Basic search (FTS5 and operators). Safe HTML rendering. Live updates. Meters recording. |
| 2 | **Send** | Compose, reply and forward, drafts, undo send, the outbound queue, the send-events queue, suppression handling, basic per-address throttles |
| 3 | **Automation** | The operation spec generates REST, OpenAPI, MCP, WebMCP, CLI and SDK. Idempotency and dry run. SSE events and webhooks. Scoped agent grants and the owner-approval hold for sends. |
| 4 | **Admin** | Domain onboarding and health, addresses, aliases, groups, routing table, filters, rate dashboards, full throttling with auto-pause, audit log, approvals view |
| 5 | **Rules and functions** | Declarative rules, then sandboxed functions. AI assistant (draft, explain, review). Static checks. Dry-run replay. Shadow, canary and live stages. Monitors, auto-pause and bulk undo. |
| 6 | **Costs** | `costs.yaml`, Billable Usage and GraphQL snapshots, cost views, reconciliation, budgets and hard caps |
| 7 | **SubEtha** | Notify intent, topics → email, the cloudmail endpoint type in SubEtha, Chat mirroring, agent event stream, contracts with vectors in both repositories |
| 8 | **Harden** | Self-serve export, self-hosting guide, security review (MIME parsing, HTML sanitization, SSRF in the image proxy and webhooks, prompt injection), conformance suite, search by meaning (optional) |
| 9 | **Instances and gateways** | Instance files, release builds and capture instances (§2.1). Operation scopes, tighten-only limits, the spec package, fronted mode, the event sink and the embeddable UI (§5.1). Redaction (§8). |

Phases 4 and 6 can run alongside 3 and 5 once phase 2 is done.

## 14. Open questions

- **Q1. Address ownership across users.** Can two users share one mailbox (for example
  `support@`) with per-user read state, or does each mailbox have exactly one owner? This plan
  assumes shared mailboxes with shared state at first.
- **Q2. Storage retention defaults.** Keep mail forever (R2 cost grows), or default to a
  retention period per mailbox? This affects the cost model and export.
- **Q3. MCP auth.** Do current MCP clients work directly with DBA credential headers (through the
  `dba` CLI or plugin), or is an OAuth front required? SubEtha already runs one. Can it be shared,
  or should it be copied?
- **Q4. Encrypted SubEtha rooms.** Should cloudmail join E2EE rooms as a member device holding
  keys, or mirror only into plain rooms?
- **Q5. Spam.** Is header authentication plus block lists plus optional AI classification
  enough, or should a third-party scoring service sit behind an adapter?
- **Q6. JMAP.** Is standard client access (JMAP over the same store) worth a later phase?
- **Q7. Existing SubEtha inbound.** SubEtha already accepts mail at `in.subetha.us`. Should that
  stay separate, or should operators route topic mail through cloudmail?
- **Q8. Hosted mode.** If a hosted, tally-billed instance is ever wanted, cloudmail becomes a
  shared service under PRINCIPLES §8. That needs a price table and a decision on who supplies
  the Cloudflare account for each customer domain.
- **Q9. Gateway contract versions.** A fronted instance and its gateway share the principal
  assertion and the operation list. The gateway pins a cloudmail version. Should `/health` and
  `Front` also report a contract version, and refuse a gateway built for another one?
  *Decided (2026-12-18):* report it (`contract`, MAJOR.MINOR, from `GATEWAY_CONTRACT` in the
  spec), and leave refusing to the gateway (`contractSatisfies`). cloudmail refuses nothing.

## 15. References

- Cloudflare Email Service:
  [overview](https://developers.cloudflare.com/email-service/),
  [pricing](https://developers.cloudflare.com/email-service/platform/pricing/),
  [limits](https://developers.cloudflare.com/email-service/platform/limits/),
  [Workers API](https://developers.cloudflare.com/email-service/api/send-emails/workers-api/),
  [suppressions](https://developers.cloudflare.com/email-service/concepts/suppressions/),
  [metrics](https://developers.cloudflare.com/email-service/observability/metrics-analytics/)
- [Email Routing](https://developers.cloudflare.com/email-routing/)
- [Billable Usage API](https://developers.cloudflare.com/api/resources/billing/subresources/usage/methods/get/) ·
  [announcement](https://blog.cloudflare.com/billable-usage-api/)
- WebMCP: [spec](https://webmachinelearning.github.io/webmcp) ·
  [Chrome intent to experiment](https://groups.google.com/a/chromium.org/g/blink-dev/c/gmYffo5WOE8)
- [SubEtha](https://github.com/curtcox/subetha): `workers/api/src/email-inbound.ts`,
  `workers/api/src/delivery/email.ts`, `docs/chat-bridge.md`, `MCP_PLAN.md`
- [device-based-auth](https://github.com/curtcox/device-based-auth): `packages/verify`,
  `packages/browser-sdk`, `packages/cli`
- [256t PRINCIPLES.md](https://github.com/curtcox/Tools-for-pages-with-state-in-URL-fragments/blob/main/PRINCIPLES.md)
