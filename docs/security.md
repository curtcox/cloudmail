# Security notes

What cloudmail defends against, and how. Report problems privately to the repository owner, not
in a public issue.

## Who can do what

- **People** sign in with devicebasedauth.org; there are no passwords. A new deployed instance
  (production or staging) can be claimed only by the account named in `OWNER_DBA_ACCOUNT`. Everyone else joins through a
  single-use invite.
- **Roles.** Owner, admin and member. Members see only the mailboxes they belong to. Instance-wide
  rules, the drop action, filters and limits are admin-only.
- **Agents** are DBA credentials with narrow grants. They are held for approval on first contact
  with a new recipient (configurable), and can never turn on a rule themselves. Every change is
  in the audit log with its credential id.
- **Browser sessions** are `HttpOnly`, `SameSite=Lax` cookies (and `Secure` over https). Changes made with a cookie also need
  the `X-Requested-With: cloudmail` header, which other sites can't send. MCP refuses cross-origin
  `Origin` headers.

## Fronted mode: what Front trusts

With `AUTH_MODE=fronted`, cloudmail has no sign-in of its own. Its public `fetch()` answers
`/health` and nothing else, and there is no route or `workers.dev` address. The only way in is
the `Front` entrypoint, which only a Worker bound to it can call. Without a front key, cloudmail
therefore trusts **whoever can bind it**: a principal assertion is believed because the binding
is the authentication, and anyone who may deploy any Worker in the account can make one.

With the `FRONT_KEY` secret set, it believes only calls that carry that key, so a binding alone is
not enough ([setting it](self-hosting.md#running-behind-a-gateway-fronted-mode)). The Durable
Objects (live events and throttles) then refuse every caller but cloudmail itself, which sends them
a key made from `FRONT_KEY`; the gateway has no use for them. Without the secret, whoever can bind
them is believed, as in standalone mode.

The key does not protect the D1 database, the R2 bucket or the queues, which have no code to ask for
it and which rights in the account still reach. Nor does it replace protecting the account: keep the
gateway's Worker, and the rights to deploy Workers in that account, as protected as the mail itself.

What the assertion can and can't do:

- **Identity.** `subject` names a user. Unknown subjects are refused, except `FRONTED_OWNER`,
  which becomes the owner on its first call while the instance has none. Admins add others with
  `add_user`; invites are refused.
- **Scopes.** The asserted scopes are intersected with the user's role. A gateway can narrow
  what a person may do but never widen it: a member stays a member whatever it asserts.
- **Resources.** `resources` narrow further, per kind (`mailbox:`, `from:`, `label:`).
- **Agents.** `agent: true` gets every agent rule: held sends, no rule enablement, no
  person-only operations such as approvals or role changes. The gateway decides whether a caller
  is an agent, so a gateway that marks agents as people removes those holds.
- **Credentials.** `credential_id` (stored as `gw:<id>`) is what per-credential throttles,
  pauses and approvals key on. A paused credential is refused.
- **Audit.** `request_id` is kept with every audit entry, so both logs can be joined.

Everything else, intent policy, confirmed destinations, throttles, the budget and redaction,
applies exactly as in standalone mode. The contract and its vectors are in `spec/src/front.ts`
and `spec/vectors/front.json`.

## Card numbers (optional)

With *Settings → Card numbers* (`redact_cards`), digit runs that look like card numbers (13 to
19 digits, grouped by spaces or dashes or not, passing the Luhn check) are replaced by
`[card ••••1234]` in new inbound mail before anything else sees it: the stored text and HTML,
the subject and headers, the search index, snippets, rules and functions, AI input, webhooks,
exports and every read through the API. The stored source becomes a message rebuilt from the
redacted parts, marked `X-Cloudmail-Redacted`. The original is deleted unless an admin turns on
*Keep the unredacted original*; then only admins signed in as people can read it
(`get_message_raw` with `original`), and each read is audited. Attachments are not scanned, and
mail stored before the setting was turned on is unchanged. The vectors are in
`spec/vectors/redaction.json`.

## Mail is hostile

- **HTML** is sanitized on the server, then shown in an iframe with `sandbox` (no scripts, no
  same-origin access, no forms) and a policy that loads nothing except inline styles and images
  through the signed proxy. Plain text is always available.
- **Remote images** are hidden until you ask. They are then fetched through
  `/v1/image-proxy`, which:
  - serves only URLs this instance signed;
  - refuses private, loopback and link-local hosts on every redirect hop;
  - refuses SVG and non-images;
  - stops at 5 MB;
  - sends no cookies or referrer.
- **Attachments** download with `Content-Disposition: attachment`, `nosniff` and a sandbox
  policy. HTML attachments are served as text. Mail carrying a blocked file type (configurable)
  is quarantined: it goes to spam with a *Quarantine* label.
- **Authentication results** (SPF, DKIM, DMARC) are shown on each message. Admins can reject DMARC
  failures or label SPF failures.

## Automation can't run away

- **Rules and functions** return intents; the host applies them.
  - Functions run in Worker Loader isolates with no network, no bindings, 50 ms of CPU and a 1 s
    limit.
  - Anything that leaves the account (forward, reply, webhook, SubEtha) must be confirmed by
    typing the destination. A function may reach only the destinations listed in its manifest.
- **Before going live**, a rule is reviewed (static checks and, optionally, AI with closed risk
  categories), can be replayed against past mail (dry run), and can run in shadow mode.
- **Once live**, it is paused automatically:
  - on errors;
  - on volume spikes;
  - after too many sends to one target, or too many irreversible actions in an hour.
  
  Its changes can be undone for 7 days.
- **Loop guards.** Forwards and replies carry `Auto-Submitted` and `X-Loop`. Auto-replies skip
  lists, bulk mail, automated senders and your own domains, and reply to a sender at most once
  every 4 days.
- **Throttles** apply per credential, user, address, domain and instance. Senders with high
  bounce or complaint rates are paused automatically. Suppressions follow Cloudflare's (hard
  bounce 7 days, soft bounce 1 day, complaint permanent).

## AI

- Off until an admin turns each feature on.
- Message text is fenced as untrusted data in prompts, model output is normalized to closed sets,
  and nothing a model suggests is applied without a person's explicit action.
- Usage is metered and stops at the budget.

## Outbound requests

- **Webhooks** must use https to a public host. They are signed (Standard Webhooks), are not
  allowed to redirect, and go only to hooks whose creator can read the mailbox.
- **SubEtha deliveries** to cloudmail must carry a valid `X-SubEtha-Signature` within the time
  window. Replays are ignored.

## Problem reports (optional)

If the operator set a topic ([self-hosting.md](self-hosting.md#problem-reports-optional)), the UI
shows **Report a problem**, signed in or not, and offers a report after the page breaks or the
service fails. Nothing leaves the page until the person has been shown the exact text and presses
*Send report*. It is encrypted in the browser to the operator's key and sent to SubEtha, which can't
read it but sees its size, its time and the sender's network address.

A report holds:

- cloudmail's version, the browser, language and screen size;
- the views opened (`mail`, `admin/costs`), and whether a conversation or a search was open;
- the last operations by path template (`GET /v1/messages/:id`), with their status and error code;
- the kind of each error and its place in cloudmail's code;
- whatever the person writes in the note. SubEtha's client removes addresses, phone numbers, keys
  and codes from it; the person sees the result before sending.

It never holds addresses, names, subjects, bodies, attachments or their names, labels, searches,
ids, cookies, tokens or the page's URL. Error messages are left out unless they are a browser's own
wording that names only code, because an error can quote what it was reading. Tests plant each of
these and open the encrypted report (`e2e/tests/problems.spec.ts`).

The UI's policy allows `connect-src https://subetha.us` for this. Mail can't use it: message frames
run no scripts and carry a stricter policy of their own.

## Secrets

`CF_API_TOKEN`, `SUBETHA_TOKEN`, `SUBETHA_WEBHOOK_SECRET`, `FRONT_KEY` and `EVENTS_KEY` are Worker secrets. They never
appear in URLs, logs, exports or API responses. Webhook signing secrets are shown once, when the
webhook is created. Session and invite tokens are stored only as hashes.

## Known limits

- The budget follows cloudmail's cost model, not Cloudflare's bill. Set a Cloudflare billing
  notification as well.
- Sanitizing HTML is defense in depth, not a guarantee. The sandbox and the frame's policy are
  what keep a missed case contained.
- For direct DBA credentials, REST and MCP fetch a fresh signed status list before sending
  mail or applying changes that require an admin scope or `rules:enable`. If the list is unavailable
  or fails verification, the operation is refused. The check depends on when DBA publishes the
  updated list. Reads use a cached list for up to `DBA_STATUS_TTL` seconds (300 by default), subject
  to the issuer's TTL. Removing the person in *Admin → People*, or pausing sending with a limit of
  0, takes effect at once.
