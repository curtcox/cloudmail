# The demo

<https://curtcox.github.io/cloudmail/> lets anyone try cloudmail without a domain, a Cloudflare
account or a sign-in. It is a static page: the Worker in `worker/src` and the UI in `ui/src` run
unmodified in one browser tab, for a made-up bike shop on `example.com`.

```bash
pnpm demo        # Vite's dev server
pnpm e2e:demo    # build it and test it in a browser
```

| Real instance | In the demo |
| --- | --- |
| D1 | SQLite compiled to WebAssembly, with the real migrations |
| R2, Queues, Durable Objects, cron | in memory (`src/cloud/bindings.ts`) |
| Worker Loader (user functions) | a Web Worker in a sandboxed frame with no network |
| Email Sending, other mail servers, webhooks, SubEtha, DNS, Cloudflare's API | `src/cloud/world.ts`; the panel's Outside tab shows what left |
| Inbound mail | the panel's Send in tab, through the Worker's `email()` |
| devicebasedauth.org | a local issuer whose tokens the Worker verifies as usual |
| Workers AI | fixed patterns (`src/cloud/ai.ts`), not a model |
| An AI agent | scripted calls to the real MCP endpoint (`src/cloud/agent.ts`) |

So the demo can't show delivery to real inboxes, a model's judgment, real costs or real speed.

Visitors' changes stay in their browser's IndexedDB until they press Start over, or until their
sample data is a week old and is made afresh. The page's content security policy allows no request to any other host.

`.github/workflows/pages.yml` tests and publishes it on each push to `main`. The repository's Pages
source must be "GitHub Actions" (Settings, Pages). A fork's demo is published at the fork's own
address.
