# @cloudmail/spec

The cloudmail contract, as code: every operation with its input schema and scopes, the error
codes, the search and rule languages, the instance file schema, the event sink records, and the
principal assertion a gateway sends in fronted mode. It has no dependencies and runs in Workers,
browsers and Node 22+.

```ts
import { OPERATIONS, scopesFor, createClient, createFrontClient } from "@cloudmail/spec";

// Over HTTP, against a standalone instance:
const http = createClient({ baseUrl: "https://mail.example.com", headers: { authorization: `Bearer ${token}` } });

// Through a service binding, from a gateway in front of a fronted instance:
const mail = createFrontClient(env.CLOUDMAIL, { subject: "user-123", agent: false, scopes: ["cloudmail:mail:read"] });
const { threads } = await mail.call("list_threads", { q: "is:unread" });
```

Install the tarball attached to the release you deploy, so the contract matches the instance:
see "Running behind a gateway" in
[docs/self-hosting.md](https://github.com/<owner>/cloudmail/blob/main/docs/self-hosting.md).
The test vectors in `vectors/` are included for other implementations.

Inside the repository, workspace packages import `src/` directly; `pnpm run package` builds
`dist/` and writes the tarball to `build/`.
