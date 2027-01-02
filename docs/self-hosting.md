# Self-hosting cloudmail

cloudmail runs in your own Cloudflare account, for domains in that account. You pay Cloudflare
directly. cloudmail has no service of its own to sign up for. A household or small team usually
fits in the $5/month Workers Paid plan. The Costs page shows what your instance is actually using.

Try it locally first (`pnpm install && pnpm dev`, then open http://localhost:8787): local mode
needs no accounts at all.

## What you need

- A Cloudflare account on **Workers Paid**. Sending to arbitrary recipients needs it, and so do
  Durable Objects with SQLite and Worker Loader.
- A domain on Cloudflare DNS with **no MX records pointing elsewhere**. Email Routing won't take
  over a domain that still sends mail to another provider. Move the old provider's mail first.
- A host name for the web UI, such as `mail.example.com`, on a zone in the same account.
- Node 22 and pnpm 10.
- A devicebasedauth.org account on your phone or computer. That's how you sign in, with no
  password.

## 1. Write an instance file

A deployment is described by an **instance file**, which you keep in a repository of your own,
never in cloudmail's. Copy [`examples/instance.example.json`](../examples/instance.example.json)
and replace every value. Each environment (such as `production` and `staging`) names:

| Field | Value |
|---|---|
| `worker` | the Worker's name, e.g. `cloudmail` |
| `production` | `true` for the environment that sends real mail |
| `host` | your UI host, e.g. `mail.example.com`, on a zone in the same account |
| `account_id` | your account id (dashboard → Workers & Pages → right-hand column) |
| `prefix` | names the D1 database, R2 bucket and queues, e.g. `cloudmail` or `cloudmail-staging` |
| `d1_id` | the id `wrangler d1 create` prints (step 2) |
| `email_provider` | `cloudflare` (real sending), or `capture` outside production |
| `ai_provider` | `workers` (Workers AI), `stub` or `none` |
| `auth` | `{ "mode": "standalone", "owner": "" }`; the owner is filled in at step 5. A fronted instance can add [`front_key`](#running-behind-a-gateway-fronted-mode) |
| `problem_reports` | optional: where "Report a problem" sends reports ([below](#problem-reports-optional)); off when missing |
| `vars` | optional: other non-secret variables, such as `DBA_ISSUER` or `SUBETHA_URL` |

Prefixes keep several instances or environments apart in one account, and one instance serves
any number of domains. AI features stay off until an admin turns them on in Settings. Secrets
never go in the instance file (step 3). [`spec/instance.schema.json`](../spec/instance.schema.json)
is its JSON Schema, and `pnpm run cloudmail instance check <file>` checks it.

## 2. Create the resources

With `<prefix>` from your instance file:

```bash
pnpm install
cd worker
npx wrangler login
npx wrangler d1 create <prefix>                  # put the printed id in d1_id
npx wrangler r2 bucket create <prefix>-mail
for q in inbound outbound tasks send-events dlq; do npx wrangler queues create <prefix>-$q; done
cd ..
```

`pnpm run cloudmail instance render <file> --env production` writes the Wrangler config it deploys
with to `build/instances/production/wrangler.jsonc`, so you can read it first. The checked-in
`worker/wrangler.jsonc` is local mode only.

## 3. Secrets

Secrets go in Worker secrets, never in `wrangler.jsonc`, the code or a URL.

```bash
pnpm run cloudmail instance render <file> --env production
npx wrangler secret put CF_API_TOKEN --config build/instances/production/wrangler.jsonc
```

`CF_API_TOKEN` is optional, but without it you set up Email Routing by hand and the Costs page
shows only the model, not your bill. Create it under *My Profile → API Tokens → Create Custom
Token* with:

| Permission | Why |
|---|---|
| Zone → Email Routing Rules → Edit | point each domain's catch-all at the Worker |
| Zone → Zone Settings → Edit | turn Email Routing on |
| Zone → Zone → Read | find a domain's zone |
| Zone → DNS → Read | domain health checks |
| Account → Billing → Read | billed costs (Billable Usage API) |
| Account → Account Analytics → Read | sending counts (GraphQL) |

Limit it to your account and the zones you'll use.

For SubEtha (optional):

```bash
npx wrangler secret put SUBETHA_TOKEN --config build/instances/production/wrangler.jsonc           # lets cloudmail publish to your topics
npx wrangler secret put SUBETHA_WEBHOOK_SECRET --config build/instances/production/wrangler.jsonc  # verifies what SubEtha sends back
```

## 4. Deploy

```bash
pnpm run deploy --instance <file> --env production
```

This makes a release build (below) in `build/instances/production`, applies its D1 migrations
and deploys it. Add `--dry-run` to build without touching your account. (Use `pnpm run deploy`:
plain `pnpm deploy` is a different, built-in pnpm command.)

## 5. Claim your instance

Open `https://mail.example.com` and choose **Sign in with your device**. On a new production
instance this is refused on purpose. The message shows your devicebasedauth.org account id,
for example `acct_…`. Put it in your instance file's `auth.owner`, deploy again, and sign in.
You're now the owner. Without this step, anyone who found the URL before you could claim it.

cloudmail uses its host name (from `PUBLIC_URL`) as its devicebasedauth.org audience and OIDC
client id, and `https://<host>/auth/callback` as the redirect. If devicebasedauth.org asks you
to register the app, use those values.

To add people, use *Admin → People → Invite*. That makes a single-use link, valid for 7 days.

## 6. Add a domain

Use an authorized cloudmail credential to register the domain and check its DNS from the terminal:

```bash
cloudmail add-domain --name example.com --configure
cloudmail check-domain dm_…     # Use the ID returned by add-domain.
```

`add_domain` and `check_domain` are also available over MCP and REST. In the UI they are under
*Admin → Domains & addresses*. With `CF_API_TOKEN`, `configure` enables inbound **Email Routing**
and points the catch-all at this Worker. Without the token, enable Email Routing for the zone in
the Cloudflare dashboard and set *Routing rules → Catch-all → Send to a Worker* to the instance
Worker.

Outbound **Email Sending** has two Cloudflare dashboard steps:

1. Go to *Compute → Email Service → Email Sending → Onboard Domain*. Select the account's domain
   and review the SPF, DKIM, bounce MX and DMARC records Cloudflare will set. The published
   [Email Sending API](https://developers.cloudflare.com/api/email-sending/) supports managing
   sending subdomains. Cloudflare documents initial domain onboarding through the
   [dashboard](https://developers.cloudflare.com/email-service/configuration/domains/).
2. Go to *Queues → <prefix>-send-events → Subscriptions → Subscribe to events*. Select
   *Email Sending*, your sending domain, and the six delivery event types. The published
   [Create Event Subscription API](https://developers.cloudflare.com/api/queues/subscriptions/methods/create/)
   does not list Email Sending among its source configurations, so cloudmail does not call
   a dashboard-only endpoint. [Email Sending event types](https://developers.cloudflare.com/email-service/reference/event-subscriptions/).

Run `check-domain` after DNS propagates. It reports MX, SPF, DKIM and DMARC and checks inbound
routing when Cloudflare API access is configured. Its outbound result is a DNS check. Confirm the
subscription in Cloudflare, then send a test message to a verified destination and confirm
Cloudflare delivered its event to the queue. Sending starts with a low daily quota that Cloudflare
raises over time.

Add addresses: each one routes to a mailbox, forwards elsewhere, or (through the API) to a
SubEtha topic, webhook or function. `*@example.com` is the catch-all.

## 7. Budget and billing alerts

In *Admin → Costs*, set a monthly budget. At the budget, AI features and functions stop and
sending drops to a small daily reserve. Mail keeps arriving. The budget follows cloudmail's own
cost model, so also set a **Cloudflare billing notification** (*Manage Account → Notifications
→ Usage Based Billing*). It is the backstop if the model is wrong.

## Staging: capture instances

An environment with `"production": false` and `"email_provider": "capture"` sends nothing: it
keeps outbound mail, and takes inbound mail injected by an admin. It needs no mail DNS, only
its host. Through the API, the CLI or MCP:

| Operation | What it does |
|---|---|
| `inject_message` (`POST /v1/admin/capture/inbound`) | delivers `{ to, from, raw }` as if Email Routing had received it |
| `list_captured` (`GET /v1/admin/capture/outbox`) | what would have been sent |
| `get_captured` (`GET /v1/admin/capture/outbox/{id}`) | one captured message's MIME source |

```bash
CLOUDMAIL_URL=https://mail-staging.example.com CLOUDMAIL_TOKEN=… \
  pnpm run cloudmail inject_message --to you@example.com --from a@example.net --raw "$(cat msg.eml)"
```

These need `admin:routing`, and every instance that sends mail refuses them. Production never
captures: the instance file refuses it, and a production Worker deployed with
`EMAIL_PROVIDER=capture` fails its sends instead of keeping them.

## Running behind a gateway (fronted mode)

If you already run a gateway with its own sign-in, authorization and audit, put cloudmail
behind it. In the instance file:

```json
"production": {
  "worker": "cloudmail", "production": true,
  "public_url": "https://gateway.example.com/mail",
  "account_id": "…", "prefix": "cloudmail", "d1_id": "…",
  "email_provider": "cloudflare", "ai_provider": "workers",
  "auth": { "mode": "fronted", "owner": "<the gateway's subject for you>" }
}
```

There is no `host`: the instance gets no route and no `workers.dev` address, and its `fetch()`
serves only `/health`. `public_url` is where people reach it through the gateway, for links in
notifications. Mail still arrives through Email Routing, and queues and cron work as before.

Bind it from the gateway's Wrangler config:

```jsonc
"services": [{ "binding": "CLOUDMAIL", "service": "cloudmail", "entrypoint": "Front" }]
```

and install the contract at the version you deploy. Each release has the `@cloudmail/spec`
tarball attached; it has no dependencies and doesn't need the rest of this repository:

```sh
npm install https://github.com/<owner>/cloudmail/releases/download/v0.1.0/cloudmail-spec-0.1.0.tgz
```

(From a checkout, `pnpm --filter @cloudmail/spec run package` writes the same tarball to `build/`.)
It exports the operation list with each operation's input schema (`OPERATIONS`,
`OPERATION_BY_NAME`), `scopesFor`, the `PrincipalAssertion` and `FrontBinding` types, the error
codes, and `createFrontClient`, which calls the binding for one principal and throws
`CloudmailError` the way the HTTP client does:

```ts
import { createFrontClient, type PrincipalAssertion } from "@cloudmail/spec";

const who: PrincipalAssertion = {
  subject: user.id, display_name: user.name, agent: false,
  scopes: ["cloudmail:mail:read", "cloudmail:mail:organize"], request_id: requestId,
};
const mail = createFrontClient(env.CLOUDMAIL, who);
const { threads } = await mail.call("list_threads", { q: "is:unread" });
```

`scopesFor(operation, input)` lists every scope a call can need, so the gateway can require its
own, stronger check first; `createFrontClient(binding, who, { precheck: true })` does that check
locally. The binding's methods, if you call it directly:

| Method | For |
|---|---|
| `call(operation, input, principal)` | every JSON operation; errors come back as `{ ok: false, status, error }` |
| `stream(operation, input, principal)` | raw MIME, attachments, sanitized HTML, mbox export |
| `events(mailbox, principal)` | a mailbox's live events as Server-Sent Events |
| `image(url, signature)` | the signed image-proxy URLs in `get_message_html` |
| `request(request, principal)` | the REST surface (`/v1/…`), e.g. for an embedded UI |
| `health()` | `{ ok, version, mode, contract }`, as `/health` reports |

**Contract versions.** `/health` and `health()` report `contract`, the gateway contract this
instance serves (`GATEWAY_CONTRACT` in the package), as `MAJOR.MINOR`. The minor goes up when
operations or optional fields are only added. The major goes up when something a gateway relies
on is removed, renamed, newly required or changed in meaning. cloudmail doesn't refuse a gateway
built for another contract. The gateway can check this itself, for example when it starts or
in its own health check:

```ts
import { contractSatisfies, GATEWAY_CONTRACT } from "@cloudmail/spec";

const h = await env.CLOUDMAIL.health();
if (!contractSatisfies(h.contract, GATEWAY_CONTRACT)) throw new Error(`cloudmail serves contract ${h.contract}; this gateway was built for ${GATEWAY_CONTRACT}`);
```

`spec/vectors/contract.json` lists what each contract covers: the `Front` methods, the assertion's
fields, and each operation's method, path, scope and input fields.

**Front key.** A binding can be made by anyone who may deploy a Worker in the account. To accept only
your gateway, add `"front_key": true` to `auth`, make 32 random bytes, and set them on both Workers
as a secret (`FRONT_KEY` here, any name in the gateway) without writing them down:

```bash
k="$(openssl rand -base64 32)"
printf %s "$k" | npx wrangler secret put FRONT_KEY --config build/instances/production/wrangler.jsonc
printf %s "$k" | npx wrangler secret put CLOUDMAIL_KEY --config <the gateway's config>
```

Then pass it: `createFrontClient(env.CLOUDMAIL, who, { key: env.CLOUDMAIL_KEY })`, or `{ key }` as the last
argument of each method. A call without it gets `unauthorized`, every call gets `not_configured` while the
secret is missing, and Wrangler refuses to deploy without it. `health()` needs no key. Gateways
that send one should check for contract 1.1, since an older instance ignores it.

The first call with the `FRONTED_OWNER` subject makes that person
the owner; add others with `add_user`. Read *Fronted mode: what Front trusts* in
[security.md](security.md) before you deploy.

### Embedding the UI

A fronted instance serves no pages. The gateway's own page can host the mail UI instead. A
release build of a fronted environment writes it to `embed/cloudmail-ui.js` (one ES module with
its styles; `pnpm --filter @cloudmail/ui run build:embed` writes it to `ui/dist-embed/`). Serve it
from the gateway and mount it into an element:

```html
<div id="mail" style="height: 100vh"></div>
<script type="module">
  import { mount } from "/static/cloudmail-ui.js";
  mount(document.getElementById("mail"), {
    // A fetch your page authorizes. It gets cloudmail paths (`/v1/…`) and returns cloudmail's
    // response; your gateway passes them to Front.request with the person's assertion.
    transport: (path, init) => fetch(`/mail-api${path}`, { ...init, headers: { ...init?.headers, authorization: `Bearer ${token}` } }),
    basePath: "/mail",
  });
</script>
```

- **Everything goes through the transport.** That covers operations, message HTML, remote
  images (fetched through it and inlined as `data:` URLs), attachments, raw messages and exports
  (saved as blobs), and live events (Server-Sent Events read with `fetch`). The UI makes no
  request of its own (except a problem report, if you turn those on), so a gateway that authorizes by header works, and there is no sign-in or
  sign-out screen.
- **Routes are paths under `basePath`.** For example, `/mail/m/all/t/<thread>`. Serve your page
  for every path under it, and load the script by an absolute URL so deep links work.
- **Styles stay apart.** The UI renders in a shadow root inside the element, so your page's CSS
  and the UI's don't affect each other. Give the element a height. Keyboard shortcuts work while
  focus is in the UI.
- **One UI per page.** `mount` returns `{ unmount() }`. Pass `webmcp: true` to offer the
  operations to an in-page agent.

The host page's Content-Security-Policy must allow the following:

```
script-src 'self';            # wherever you serve cloudmail-ui.js
style-src 'self' 'unsafe-inline';
img-src 'self' data:;
font-src 'self' data:;
connect-src 'self';           # wherever the transport sends
frame-src 'self';
```

With `problemReports`, add `https://subetha.us` to `connect-src`, and nothing else:

```
connect-src 'self' https://subetha.us;
```

The UI's stylesheet is a `<style>` element in its shadow root. A message is shown in a sandboxed
`srcdoc` frame (scripts, forms and same-origin are off), and that frame inherits your page's
policy. So the inline styles of mail need `'unsafe-inline'` in `style-src`, and inlined images
and fonts need `data:`. The frame adds a stricter policy of its own, which loads nothing else.
Nothing needs `'unsafe-eval'`, inline scripts or WebSockets. `ui/embed-demo/` is a working host
page. Run `pnpm dev` and `pnpm --filter @cloudmail/ui dev`, sign in at
http://localhost:8787, then open http://localhost:5173/embed-demo/.

## Problem reports (optional)

People using your instance can send you a report when something goes wrong, signed in or not. It is
off until you name a [SubEtha](https://subetha.us) topic of your own, and the topic is yours: there
is no default, so a copy of cloudmail never reports to anyone else. What a report holds is in
[security.md](security.md#problem-reports-optional).

1. Make the topic and its key. The private key stays on your device; keep a copy somewhere safe,
   because nobody can read the reports without it:

   ```bash
   subetha reports init @you/mail-reports
   ```

2. Put the topic, the **public** key it prints and the topic's `retention_days` in the instance file,
   and deploy:

   ```json
   "problem_reports": {
     "topic": "@you/mail-reports",
     "key": { "kty": "EC", "crv": "P-256", "x": "…", "y": "…" },
     "days": 30
   }
   ```

   All of it is required. `cloudmail instance check` names what is wrong, and refuses a private key
   (one with `d`). The Worker gets it as the `PROBLEM_REPORTS` variable; if that is missing or wrong,
   there is no button.

3. Read reports in SubEtha's console, or with `subetha reports list`. SubEtha charges the topic's
   owner for each report ([its guide](https://github.com/curtcox/subetha/blob/main/docs/problem-reports.md)).

**Behind a gateway**, the instance serves no page, so your page passes the same object to `mount`:

```js
mount(element, { transport, basePath: "/mail", problemReports: { topic, key, days } });
```

- Leave `problemReports` out, or give one that isn't valid, and there is no button, no offer and no
  request: your page's policy needs nothing more.
- With it, your page's `connect-src` must also allow `https://subetha.us`. The report goes there
  from the page, encrypted, not through your transport. Without that, sending fails and the person
  can copy or save the report instead.
- The dialog and the offer after an error are added to your page's `<body>`, in shadow roots of
  their own, so they show above the UI. They need no `style-src` or `script-src` beyond the UI's.
- Only the mail UI's own errors are recorded, not your page's. When a report is sent, your page's
  `localStorage` keeps a random name for the device (`subetha-reports:<topic>`), for SubEtha's
  rate limit.

## Event sink (optional)

To keep audit entries and mailbox events in your own systems, add an `events` entry to an
environment in the instance file:

- `{ "queue": "<name>" }`: each record is a message on that queue, or
- `{ "service": "<worker>", "entrypoint": "<Name>" }`: a Worker whose entrypoint implements
  `record(batch)`. Add `"key": true` and set the `EVENTS_KEY` secret (as the
  [front key](#running-behind-a-gateway-fronted-mode) is set), and it is called as `record(batch, key)`, so
  that the service can refuse other callers. It should throw when it refuses: cloudmail tries again.

Records are `SinkRecord`s from `@cloudmail/spec`: audit entries (`kind: "audit"`) and the events
webhooks hear about (`kind: "event"`: `message.received`, `message.sent`, `message.failed`,
`rule.paused`, `budget.warning`, `approval.pending`, `sender.paused`). They name messages,
senders and subjects but never carry message bodies. Delivery goes through cloudmail's task queue
and is retried, so it is at least once: deduplicate by `id`. It works in standalone and fronted
mode alike.

## Backup, export and restore

- **Export** (any user): *Settings → Export*, or `GET /v1/export` for JSON of everything except
  message bodies. `GET /v1/export/mailboxes/{id}` gives each mailbox as an mboxrd file, with
  labels and flags in `X-Cloudmail-*` headers.
- **Full backup** (operator): `npx wrangler d1 export <prefix> --remote --output backup.sql`,
  plus a copy of the R2 bucket (for example with `rclone` and an R2 API token).
- **Restore**: create a fresh D1 database, load it with
  `npx wrangler d1 execute <prefix> --remote --file backup.sql`, copy the bucket back, and
  deploy.

## Upgrading

Releases are tagged `v<version>`, and [`CHANGELOG.md`](../CHANGELOG.md) lists each version's
D1 migrations. To upgrade, review the range and deploy the new tag:

```bash
git fetch --tags
git log v0.1.0..v0.2.0                 # what changed; CHANGELOG.md lists the migrations
git checkout v0.2.0 && pnpm install
pnpm run deploy --instance <file> --env production
```

`pnpm run deploy` builds first, then applies migrations and deploys exactly what it built.
Migrations only add tables and columns.

### Release builds

`pnpm run build --instance <file> --env <name> --out <dir>` makes a release build without
deploying: the bundled Worker, the UI assets, the migrations, a Wrangler config that deploys
those files as they are, and `BUILD.json` with the version, commit and a SHA-256 of every file.
The same commit and instance file give the same files, so you can build twice, or on two
machines, and compare `BUILD.json`. Deploy a build with
`npx wrangler d1 migrations apply DB --remote --config <dir>/wrangler.jsonc`, then
`npx wrangler deploy --config <dir>/wrangler.jsonc`.

## Troubleshooting

| Symptom | Look at |
|---|---|
| Mail doesn't arrive | Domain **Check**. Is the catch-all set to the Worker? *Rates* → rejected by reason. `npx wrangler tail --config build/instances/production/wrangler.jsonc` |
| Sends stay queued | *Outbox* for the error. Is the domain onboarded for sending? Is the daily quota used up? Is the sender paused (*Rates & limits*)? |
| A rule stopped | *Rules*: a paused rule shows why (error rate, volume spike or a limit) |
| Costs look wrong | *Costs* → *Fetch billed usage*. Flagged rows show where the model and the bill disagree. The bill is right. |
