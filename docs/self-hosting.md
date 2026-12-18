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

## 1. Create the resources

```bash
pnpm install
cd worker
npx wrangler login
npx wrangler d1 create cloudmail
npx wrangler r2 bucket create cloudmail-mail
for q in cloudmail-inbound cloudmail-outbound cloudmail-tasks cloudmail-send-events cloudmail-dlq; do npx wrangler queues create $q; done
```

## 2. Fill in `worker/wrangler.jsonc` → `env.production`

| Setting | Value |
|---|---|
| `routes[0].pattern` | your UI host, e.g. `mail.example.com` |
| `vars.PUBLIC_URL` | `https://mail.example.com` (it must match the route) |
| `vars.CF_ACCOUNT_ID` | your account id (dashboard → Workers & Pages → right-hand column) |
| `vars.OWNER_DBA_ACCOUNT` | leave empty for now (step 5) |
| `d1_databases[0].database_id` | the id `wrangler d1 create` printed |

These edits describe your deployment, not cloudmail, so keep them out of anything you send back
to the cloudmail repository. Instance files kept outside the repository will replace this step
(PLAN §2.1).

`EMAIL_PROVIDER` is `cloudflare` (real sending) and `AI_PROVIDER` is `workers` (Workers AI). AI
features stay off until an admin turns them on in Settings. To run without AI, set `AI_PROVIDER`
to `none`.

## 3. Secrets

Secrets go in Worker secrets, never in `wrangler.jsonc`, the code or a URL.

```bash
npx wrangler secret put CF_API_TOKEN --env production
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
npx wrangler secret put SUBETHA_TOKEN --env production           # lets cloudmail publish to your topics
npx wrangler secret put SUBETHA_WEBHOOK_SECRET --env production  # verifies what SubEtha sends back
```

## 4. Deploy

```bash
cd ..   # repository root
npx wrangler d1 migrations apply DB --remote --env production --config worker/wrangler.jsonc
pnpm deploy   # builds the UI, then deploys the Worker
```

## 5. Claim your instance

Open `https://mail.example.com` and choose **Sign in with your device**. On a new production
instance this is refused on purpose. The message shows your devicebasedauth.org account id,
for example `acct_…`. Put it in `vars.OWNER_DBA_ACCOUNT`, run `pnpm deploy` again, and sign in.
You're now the owner. Without this step, anyone who found the URL before you could claim it.

cloudmail uses its host name (from `PUBLIC_URL`) as its devicebasedauth.org audience and OIDC
client id, and `https://<host>/auth/callback` as the redirect. If devicebasedauth.org asks you
to register the app, use those values.

To add people, use *Admin → People → Invite*. That makes a single-use link, valid for 7 days.

## 6. Add a domain

In *Admin → Domains & addresses*, add your domain.

- **With `CF_API_TOKEN`,** tick *Turn on Email Routing and point the catch-all here*.
- **Without it,** in the dashboard open the domain → *Email* → *Email Routing*, enable it, then
  set *Routing rules → Catch-all* to *Send to a Worker* → `cloudmail`.

Then onboard the domain for **sending** in the dashboard (*Email* → *Email Sending*). That
creates SPF, DKIM, a bounce MX on `cf-bounce.<domain>`, and DMARC `p=reject` if you had none.
Set the sending events destination to the `cloudmail-send-events` queue, so bounces and
complaints update suppressions and sender reputation.

Press **Check** on the domain. It reports MX, SPF, DKIM, DMARC and routing problems. Sending
starts with a low daily quota that Cloudflare raises over time.

Add addresses: each one routes to a mailbox, forwards elsewhere, or (through the API) to a
SubEtha topic, webhook or function. `*@example.com` is the catch-all.

## 7. Budget and billing alerts

In *Admin → Costs*, set a monthly budget. At the budget, AI features and functions stop and
sending drops to a small daily reserve. Mail keeps arriving. The budget follows cloudmail's own
cost model, so also set a **Cloudflare billing notification** (*Manage Account → Notifications
→ Usage Based Billing*). It is the backstop if the model is wrong.

## Backup, export and restore

- **Export** (any user): *Settings → Export*, or `GET /v1/export` for JSON of everything except
  message bodies. `GET /v1/export/mailboxes/{id}` gives each mailbox as an mboxrd file, with
  labels and flags in `X-Cloudmail-*` headers.
- **Full backup** (operator): `npx wrangler d1 export cloudmail --remote --output backup.sql`,
  plus a copy of the R2 bucket (for example with `rclone` and an R2 API token).
- **Restore**: create a fresh D1 database, load it with
  `npx wrangler d1 execute cloudmail --remote --file backup.sql`, copy the bucket back, and
  deploy.

## Upgrading

```bash
git pull && pnpm install
npx wrangler d1 migrations apply DB --remote --env production --config worker/wrangler.jsonc
pnpm deploy
```

Migrations only add tables and columns. Read the commit log before upgrading across many
versions.

## Troubleshooting

| Symptom | Look at |
|---|---|
| Mail doesn't arrive | Domain **Check**. Is the catch-all set to the Worker? *Rates* → rejected by reason. `npx wrangler tail --env production` |
| Sends stay queued | *Outbox* for the error. Is the domain onboarded for sending? Is the daily quota used up? Is the sender paused (*Rates & limits*)? |
| A rule stopped | *Rules*: a paused rule shows why (error rate, volume spike or a limit) |
| Costs look wrong | *Costs* → *Fetch billed usage*. Flagged rows show where the model and the bill disagree. The bill is right. |
