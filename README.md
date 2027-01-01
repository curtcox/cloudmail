# cloudmail

Simple web based agent friendly email for Cloudflare domains.

**[Try the demo](https://curtcox.github.io/cloudmail/)**: a made-up business's mail, running entirely
in your browser. No account, and no mail is sent ([how it works](demo/README.md)).

Self-hosted on your own Cloudflare account:

- a Gmail-like web UI;
- user-defined rules and sandboxed functions, with AI-assisted review, dry runs, shadow mode and
  undo;
- automation over REST, MCP and WebMCP, plus a CLI, all generated from one operation list;
- admin views for domains, addresses, routing, filters, rates, throttles and an audit log, and for
  Cloudflare costs with a budget;
- SubEtha interoperation;
- an optional "Report a problem" button, off until you give it a topic of your own
  ([what a report holds](docs/security.md#problem-reports-optional));
- sign-in with devicebasedauth.org, so there are no passwords.

```bash
pnpm install
pnpm dev      # local mode on http://localhost:8787: no accounts needed, sign in by name
```

- [docs/self-hosting.md](docs/self-hosting.md): deploy to your Cloudflare account.
- [docs/api.md](docs/api.md): REST, MCP, WebMCP, CLI.
- [docs/security.md](docs/security.md): the security model.
- [PLAN.md](PLAN.md): the design, and where the build differs from it.
- [TASKS.md](TASKS.md): planned work.
- [AGENTS.md](AGENTS.md): working in this repository.

MIT licensed.
