import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { INSTANCE_SCHEMA, instanceJsonSchema, renderWrangler, validateInstance, type Instance, type WranglerBase } from "../src/instance.ts";

const example = JSON.parse(readFileSync(new URL("../../examples/instance.example.json", import.meta.url), "utf8")) as Instance;
const base: WranglerBase = {
  compatibility_date: "2025-11-01", compatibility_flags: ["nodejs_compat"],
  durable_objects: { bindings: [{ name: "HUB", class_name: "HubDO" }] }, migrations: [{ tag: "v1", new_sqlite_classes: ["HubDO"] }],
  assets: { directory: "./public", binding: "ASSETS" }, triggers: { crons: ["17 * * * *"] },
  vars: { ENVIRONMENT: "local", PUBLIC_URL: "http://localhost:8787", DBA_ISSUER: "https://devicebasedauth.org" },
};
const paths = { main: "../worker/src/index.ts", migrations: "../worker/migrations", assets: "../worker/public" };
const prod = example.environments.production!;
const withEnv = (e: Partial<Instance["environments"][string]>, name = "production"): Instance => ({ environments: { [name]: { ...prod, ...e } as Instance["environments"][string] } });

describe("instance files", () => {
  it("accepts the example", () => expect(validateInstance(example)).toEqual([]));

  it("renders production with a route, real sending and Workers AI", () => {
    const c = renderWrangler(example, "production", base, paths) as Record<string, any>;
    expect(c).toMatchObject({ name: "cloudmail", account_id: prod.account_id, main: paths.main, workers_dev: false, routes: [{ pattern: "mail.example.com", custom_domain: true }], send_email: [{ name: "EMAIL" }], ai: { binding: "AI" } });
    expect(c.vars).toMatchObject({ ENVIRONMENT: "production", PUBLIC_URL: "https://mail.example.com", EMAIL_PROVIDER: "cloudflare", AUTH_MODE: "standalone", WORKER_NAME: "cloudmail", DBA_ISSUER: "https://devicebasedauth.org" });
    expect(c.d1_databases).toEqual([{ binding: "DB", database_name: "cloudmail", database_id: prod.d1_id, migrations_dir: paths.migrations }]);
    expect(c.queues.consumers.map((q: { queue: string }) => q.queue)).toEqual(["cloudmail-inbound", "cloudmail-outbound", "cloudmail-tasks", "cloudmail-send-events"]);
    expect(c.assets.directory).toBe(paths.assets);
  });

  it("renders staging apart from production, capturing mail", () => {
    const c = renderWrangler(example, "staging", base, paths) as Record<string, any>;
    expect(c.vars).toMatchObject({ ENVIRONMENT: "staging", EMAIL_PROVIDER: "capture" });
    expect(c.r2_buckets).toEqual([{ binding: "MAIL", bucket_name: "cloudmail-staging-mail" }]);
    expect(c.send_email).toBeUndefined();
    expect(c.queues.consumers).toHaveLength(3);
  });

  it("renders a fronted instance with no route and no UI", () => {
    const c = renderWrangler(withEnv({ host: undefined, public_url: "https://gateway.example.com/mail", auth: { mode: "fronted", owner: "acct_owner" } }), "production", base, paths) as Record<string, any>;
    expect(c.routes).toBeUndefined();
    expect(c.assets).toBeUndefined();
    expect(c.workers_dev).toBe(false);
    expect(c.vars).toMatchObject({ AUTH_MODE: "fronted", FRONTED_OWNER: "acct_owner", PUBLIC_URL: "https://gateway.example.com/mail" });
    expect(c.vars.OWNER_DBA_ACCOUNT).toBeUndefined();
  });

  it("requires the front and event keys where the file asks for them, and never holds them", () => {
    const gateway = { host: undefined, public_url: "https://gateway.example.com/mail", auth: { mode: "fronted", owner: "acct_owner", front_key: true } } as const;
    const c = renderWrangler(withEnv({ ...gateway, events: { service: "ops-gateway", key: true } }), "production", base, paths) as Record<string, any>;
    expect(c.secrets).toEqual({ required: ["FRONT_KEY", "EVENTS_KEY"] });
    expect(c.vars.FRONT_KEY_REQUIRED).toBe("true");
    const plain = renderWrangler(example, "production", base, paths) as Record<string, any>;
    expect(plain.secrets).toBeUndefined();
    expect(plain.vars.FRONT_KEY_REQUIRED).toBeUndefined();
    const at = (e: Parameters<typeof withEnv>[0]) => validateInstance(withEnv(e)).map((p) => p.path);
    expect(at({ auth: { mode: "standalone", owner: "", front_key: true } })).toEqual(["environments.production.auth.front_key"]);
    expect(at({ events: { queue: "q", key: true } })).toEqual(["environments.production.events.key"]);
    expect(at({ vars: { FRONT_KEY: "x", EVENTS_KEY: "x", FRONT_KEY_REQUIRED: "false" } })).toHaveLength(3);
  });

  it("binds an event sink, a queue or a service", () => {
    const q = renderWrangler(withEnv({ events: { queue: "ops-events" } }), "production", base, paths) as Record<string, any>;
    expect(q.queues.producers).toContainEqual({ binding: "EVENTS", queue: "ops-events" });
    expect(q.vars.EVENTS_KIND).toBe("queue");
    const svc = renderWrangler(withEnv({ events: { service: "ops-gateway", entrypoint: "Sink" } }), "production", base, paths) as Record<string, any>;
    expect(svc.services).toEqual([{ binding: "EVENTS", service: "ops-gateway", entrypoint: "Sink" }]);
    expect(svc.vars.EVENTS_KIND).toBe("service");
    expect(validateInstance(withEnv({ events: {} })).map((p) => p.path)).toEqual(["environments.production.events"]);
    expect(validateInstance(withEnv({ events: { queue: "q", entrypoint: "X" } })).map((p) => p.path)).toEqual(["environments.production.events.entrypoint"]);
  });

  it("passes the operator's problem report topic to a standalone Worker, and none by default", () => {
    const problem_reports = { topic: "@example/mail-reports", key: { kty: "EC" as const, crv: "P-256" as const, x: "f83OJ3D2xF1Bg8vub9tLe1gHMzV76e8Tus9uPHvRVEU", y: "x_FEzRu9m36HLN_tue659LNpXW6pCyStikYjKIWI5a0" }, days: 30 };
    const on = renderWrangler(withEnv({ problem_reports }), "production", base, paths) as Record<string, any>;
    expect(JSON.parse(on.vars.PROBLEM_REPORTS)).toEqual(problem_reports);
    // Not from the example or the checked-in local config either: a copy of cloudmail reports to nobody.
    const off = renderWrangler(example, "production", { ...base, vars: { ...base.vars, PROBLEM_REPORTS: JSON.stringify(problem_reports) } }, paths) as Record<string, any>;
    expect(off.vars.PROBLEM_REPORTS).toBeUndefined();
    const paths_ = (i: unknown) => validateInstance(i).map((p) => p.path);
    const withPrivate = { ...problem_reports, key: { ...problem_reports.key, d: problem_reports.key.x } };
    expect(paths_(withEnv({ problem_reports: withPrivate }))).toEqual(["environments.production.problem_reports.key.d"]);
    expect(paths_(withEnv({ vars: { PROBLEM_REPORTS: "{}" } }))).toEqual(["environments.production.vars.PROBLEM_REPORTS"]);
    expect(paths_(withEnv({ problem_reports, host: undefined, public_url: "https://gateway.example.com/mail", auth: { mode: "fronted", owner: "acct_owner" } }))).toEqual(["environments.production.problem_reports"]);
  });

  it("refuses what would be unsafe or ambiguous", () => {
    const paths_ = (i: unknown) => validateInstance(i).map((p) => p.path);
    expect(paths_(withEnv({ email_provider: "capture" }))).toEqual(["environments.production.email_provider"]);
    expect(paths_(withEnv({ vars: { CF_API_TOKEN: "x" } }))).toEqual(["environments.production.vars.CF_API_TOKEN"]);
    expect(paths_(withEnv({ vars: { PUBLIC_URL: "https://x.example.com" } }))).toEqual(["environments.production.vars.PUBLIC_URL"]);
    expect(paths_(withEnv({ host: undefined }))).toContain("environments.production.host");
    expect(paths_(withEnv({ auth: { mode: "fronted" } }))).toContain("environments.production.auth.owner");
    expect(paths_(withEnv({ account_id: "not-an-id" }))).toEqual(["environments.production.account_id"]);
    expect(paths_({ environments: { a: prod, b: { ...prod, worker: "other" } } })).toEqual(["environments.b.prefix"]);
    expect(paths_({ environments: { a: prod, b: { ...prod, account_id: "1".repeat(32) } } })).toEqual([]);
    expect(paths_({ environments: {} })).toEqual(["environments"]);
    expect(paths_({ environments: { production: { ...prod, extra: 1 } } })).toEqual(["environments.production.extra"]);
    expect(() => renderWrangler(example, "nope", base, paths)).toThrow(/no environment nope/);
  });

  it("publishes its JSON Schema as spec/instance.schema.json", () => {
    const file = JSON.parse(readFileSync(new URL("../instance.schema.json", import.meta.url), "utf8"));
    expect(file, "run: pnpm --filter @cloudmail/spec schemas").toEqual(instanceJsonSchema());
    expect(instanceJsonSchema().properties).toEqual(INSTANCE_SCHEMA.properties);
  });
});
