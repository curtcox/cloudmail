// Instance files (PLAN §2.1). The repository describes cloudmail, never a deployment: each
// operator keeps an instance file, in a repository of their own, naming for each environment the
// Worker, its host, account, resources, providers, auth mode and owner. `renderWrangler` turns one
// environment into a complete Wrangler config; `cloudmail instance render` writes it to disk.
import { PROBLEM_REPORTS_SCHEMA, type ProblemReports } from "./reports.ts";
import { s, validate, type JsonSchema, type SchemaProblem } from "./schema.ts";

export const AUTH_MODES = ["standalone", "fronted"] as const;
export type AuthMode = (typeof AUTH_MODES)[number];

/** Variables that hold secrets: set them with `wrangler secret put`, never in an instance file. */
export const SECRET_VARS = ["CF_API_TOKEN", "SUBETHA_TOKEN", "SUBETHA_WEBHOOK_SECRET", "FRONT_KEY", "EVENTS_KEY"] as const;

/** Variables the renderer sets from the instance file's own fields. */
const RENDERED_VARS = ["EVENTS_KIND", "ENVIRONMENT", "PUBLIC_URL", "EMAIL_PROVIDER", "AI_PROVIDER", "AUTH_MODE", "OWNER_DBA_ACCOUNT", "FRONTED_OWNER", "FRONT_KEY_REQUIRED", "CF_ACCOUNT_ID", "WORKER_NAME", "PROBLEM_REPORTS"];

const name = (description: string) => s.str({ minLength: 1, maxLength: 63, pattern: "^[a-z0-9]([a-z0-9-]*[a-z0-9])?$", description });

export const INSTANCE_ENV_SCHEMA: JsonSchema = s.obj({
  worker: name("The Worker's name"),
  production: s.bool({ description: "A production environment: sends real mail and never captures it" }),
  "host?": s.str({ maxLength: 253, pattern: "^[a-z0-9.-]+\\.[a-z]{2,}$", description: "Host name for the UI and API, served as a custom domain. Omit for a fronted instance, which has no route" }),
  "public_url?": s.str({ maxLength: 300, pattern: "^https://", description: "Where people reach this instance, for links in mail and notifications. Defaults to https://<host>; a fronted instance names its gateway" }),
  account_id: s.str({ pattern: "^[0-9a-f]{32}$", description: "Cloudflare account id" }),
  prefix: name("Prefix for the D1 database, R2 bucket and queues, so several instances share an account"),
  d1_id: s.str({ pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$", description: "The D1 database id `wrangler d1 create` printed" }),
  email_provider: s.enum(["cloudflare", "capture"], { description: "capture keeps outbound mail instead of sending it; not in production" }),
  ai_provider: s.enum(["workers", "stub", "none"]),
  auth: s.obj({
    mode: s.enum(AUTH_MODES),
    "owner?": s.str({ maxLength: 200, description: "Standalone: the devicebasedauth.org account that may claim the instance (empty until you know it). Fronted: the gateway subject that becomes the owner" }),
    "front_key?": s.bool({ description: "Fronted: refuse every call that does not carry the FRONT_KEY secret (docs/security.md)" }),
  }),
  "events?": s.obj({
    "queue?": name("A queue that receives one message per record"),
    "service?": name("A Worker whose entrypoint implements record(batch)"),
    "entrypoint?": s.str({ maxLength: 100, pattern: "^[A-Za-z_$][\\w$]*$", description: "The service's named entrypoint (default: its default export)" }),
    "key?": s.bool({ description: "The service checks a key: record(batch, key) gets the EVENTS_KEY secret, which deploying then requires" }),
  }, { description: "Optional event sink for audit entries and mailbox events (PLAN §5.1)" }),
  "problem_reports?": PROBLEM_REPORTS_SCHEMA,
  "vars?": s.obj({}, { additionalProperties: s.str({ maxLength: 2000 }), description: "Other non-secret variables, such as DBA_ISSUER or SUBETHA_URL" }),
});

export const INSTANCE_SCHEMA: JsonSchema = s.obj({
  "$schema?": s.str(),
  "description?": s.str({ maxLength: 500 }),
  environments: s.obj({}, { additionalProperties: INSTANCE_ENV_SCHEMA, description: "Environments by name, such as production and staging" }),
});

export interface InstanceEnv {
  worker: string;
  production: boolean;
  host?: string;
  public_url?: string;
  account_id: string;
  prefix: string;
  d1_id: string;
  email_provider: "cloudflare" | "capture";
  ai_provider: "workers" | "stub" | "none";
  auth: { mode: AuthMode; owner?: string; front_key?: boolean };
  events?: { queue?: string; service?: string; entrypoint?: string; key?: boolean };
  problem_reports?: ProblemReports;
  vars?: Record<string, string>;
}

export interface Instance { description?: string; environments: Record<string, InstanceEnv> }

/** Every problem with an instance file, by path; empty when it can be rendered. */
export function validateInstance(value: unknown): SchemaProblem[] {
  const r = validate(INSTANCE_SCHEMA, value);
  if (r.problems.length) return r.problems;
  const problems: SchemaProblem[] = [];
  const envs = (value as Instance).environments;
  if (!Object.keys(envs).length) problems.push({ path: "environments", message: "must name at least one environment" });
  const seen = new Map<string, string>();
  for (const [envName, e] of Object.entries(envs)) {
    const at = (f: string) => `environments.${envName}.${f}`;
    if (!/^[a-z0-9][a-z0-9-]{0,30}$/.test(envName)) problems.push({ path: `environments.${envName}`, message: "environment names are lowercase letters, digits and dashes" });
    if (e.production && e.email_provider === "capture") problems.push({ path: at("email_provider"), message: "production sends real mail; capture is for staging and test instances" });
    if (e.auth.mode === "standalone" && !e.host) problems.push({ path: at("host"), message: "a standalone instance needs a host" });
    if (e.auth.mode === "fronted" && e.host) problems.push({ path: at("host"), message: "a fronted instance has no route; its gateway reaches it through a service binding" });
    if (e.auth.mode === "fronted" && !e.auth.owner) problems.push({ path: at("auth.owner"), message: "a fronted instance needs the gateway subject that becomes its owner" });
    if (e.auth.front_key && e.auth.mode !== "fronted") problems.push({ path: at("auth.front_key"), message: "is only for a fronted instance" });
    if (!e.host && !e.public_url) problems.push({ path: at("public_url"), message: "without a host, give the URL people reach it at (the gateway's)" });
    if (e.events && !!e.events.queue === !!e.events.service) problems.push({ path: at("events"), message: "names either a queue or a service" });
    if (e.events?.entrypoint && !e.events.service) problems.push({ path: at("events.entrypoint"), message: "is only for a service" });
    if (e.events?.key && !e.events.service) problems.push({ path: at("events.key"), message: "is only for a service" });
    if (e.problem_reports && e.auth.mode === "fronted") problems.push({ path: at("problem_reports"), message: "a fronted instance serves no page; the gateway's page passes problemReports to mount()" });
    for (const k of Object.keys(e.vars ?? {})) {
      if (!/^[A-Z][A-Z0-9_]*$/.test(k)) problems.push({ path: at(`vars.${k}`), message: "variable names are upper case" });
      if ((SECRET_VARS as readonly string[]).includes(k)) problems.push({ path: at(`vars.${k}`), message: "is a secret: set it with `wrangler secret put`, not in the instance file" });
      if (RENDERED_VARS.includes(k)) problems.push({ path: at(`vars.${k}`), message: "is set from the instance file's own fields" });
    }
    // Two environments in one account must not share a Worker or resources.
    for (const [key, what] of [[`${e.account_id}/worker/${e.worker}`, "worker"], [`${e.account_id}/prefix/${e.prefix}`, "prefix"]] as const) {
      const other = seen.get(key);
      if (other) problems.push({ path: at(what), message: `is the same as ${other}'s in the same account` });
      else seen.set(key, envName);
    }
  }
  return problems;
}

/** What the renderer takes from the checked-in local config (worker/wrangler.jsonc). */
export interface WranglerBase {
  compatibility_date: string;
  compatibility_flags?: string[];
  durable_objects: { bindings: { name: string; class_name: string }[] };
  migrations: unknown[];
  assets?: { directory: string; binding: string; not_found_handling?: string; run_worker_first?: string[] };
  triggers?: { crons: string[] };
  observability?: unknown;
  vars?: Record<string, string>;
}

/** Paths in the rendered config, relative to where it is written. */
export interface RenderPaths {
  main: string;
  migrations: string;
  assets: string;
  /** `main` is an already bundled Worker (a release build), uploaded as is. */
  bundled?: boolean;
}

/** The resource names an environment uses, all derived from its prefix. */
export function instanceResources(e: InstanceEnv) {
  return {
    d1: e.prefix,
    bucket: `${e.prefix}-mail`,
    queues: { inbound: `${e.prefix}-inbound`, outbound: `${e.prefix}-outbound`, tasks: `${e.prefix}-tasks`, sendEvents: `${e.prefix}-send-events`, dlq: `${e.prefix}-dlq` },
  };
}

/** A complete Wrangler config for one environment of an instance. Throws on an invalid instance. */
export function renderWrangler(instance: Instance, envName: string, base: WranglerBase, paths: RenderPaths): Record<string, unknown> {
  const problems = validateInstance(instance);
  if (problems.length) throw new Error(`invalid instance file: ${problems.map((p) => `${p.path} ${p.message}`).join("; ")}`);
  const e = instance.environments[envName];
  if (!e) throw new Error(`no environment ${envName}; the file has ${Object.keys(instance.environments).join(", ")}`);
  const r = instanceResources(e);
  const fronted = e.auth.mode === "fronted";
  const secrets = [...(e.auth.front_key ? ["FRONT_KEY"] : []), ...(e.events?.key ? ["EVENTS_KEY"] : [])];
  const vars: Record<string, string> = {
    // DBA_ISSUER and other defaults from the local config, without its local-only values.
    ...Object.fromEntries(Object.entries(base.vars ?? {}).filter(([k]) => !RENDERED_VARS.includes(k))),
    ...(e.vars ?? {}),
    ENVIRONMENT: e.production ? "production" : "staging",
    PUBLIC_URL: e.public_url ?? `https://${e.host}`,
    EMAIL_PROVIDER: e.email_provider,
    AI_PROVIDER: e.ai_provider,
    AUTH_MODE: e.auth.mode,
    CF_ACCOUNT_ID: e.account_id,
    WORKER_NAME: e.worker,
    ...(fronted ? { FRONTED_OWNER: e.auth.owner! } : { OWNER_DBA_ACCOUNT: e.auth.owner ?? "" }),
    ...(e.auth.front_key ? { FRONT_KEY_REQUIRED: "true" } : {}),
    ...(e.events ? { EVENTS_KIND: e.events.queue ? "queue" : "service" } : {}),
    ...(e.problem_reports ? { PROBLEM_REPORTS: JSON.stringify(e.problem_reports) } : {}),
  };
  const consumers = [
    { queue: r.queues.inbound, max_batch_size: 10, max_retries: 5, dead_letter_queue: r.queues.dlq },
    { queue: r.queues.outbound, max_batch_size: 10, max_retries: 8, dead_letter_queue: r.queues.dlq },
    { queue: r.queues.tasks, max_batch_size: 10, max_retries: 5, dead_letter_queue: r.queues.dlq },
    ...(e.email_provider === "cloudflare" ? [{ queue: r.queues.sendEvents, max_batch_size: 50, max_retries: 5 }] : []),
  ];
  return {
    name: e.worker,
    account_id: e.account_id,
    main: paths.main,
    ...(paths.bundled ? { no_bundle: true, upload_source_maps: true } : {}),
    compatibility_date: base.compatibility_date,
    ...(base.compatibility_flags ? { compatibility_flags: base.compatibility_flags } : {}),
    workers_dev: false,
    preview_urls: false,
    ...(e.host ? { routes: [{ pattern: e.host, custom_domain: true }] } : {}),
    vars,
    // Wrangler refuses to deploy while one of these is not set.
    ...(secrets.length ? { secrets: { required: secrets } } : {}),
    // A fronted instance serves /health only, so it has no UI assets.
    ...(base.assets && !fronted ? { assets: { ...base.assets, directory: paths.assets } } : {}),
    durable_objects: base.durable_objects,
    migrations: base.migrations,
    d1_databases: [{ binding: "DB", database_name: r.d1, database_id: e.d1_id, migrations_dir: paths.migrations }],
    r2_buckets: [{ binding: "MAIL", bucket_name: r.bucket }],
    queues: {
      producers: [
        { binding: "INBOUND", queue: r.queues.inbound },
        { binding: "OUTBOUND", queue: r.queues.outbound },
        { binding: "TASKS", queue: r.queues.tasks },
        ...(e.events?.queue ? [{ binding: "EVENTS", queue: e.events.queue }] : []),
      ],
      consumers,
    },
    ...(e.events?.service ? { services: [{ binding: "EVENTS", service: e.events.service, ...(e.events.entrypoint ? { entrypoint: e.events.entrypoint } : {}) }] } : {}),
    ...(e.email_provider === "cloudflare" ? { send_email: [{ name: "EMAIL" }] } : {}),
    ...(e.ai_provider === "workers" ? { ai: { binding: "AI" } } : {}),
    worker_loaders: [{ binding: "LOADER" }],
    ...(base.triggers ? { triggers: base.triggers } : {}),
    ...(base.observability ? { observability: base.observability } : {}),
  };
}

/** The instance file schema as a standalone JSON Schema document (spec/instance.schema.json). */
export function instanceJsonSchema(): Record<string, unknown> {
  return { $schema: "https://json-schema.org/draft/2020-12/schema", $id: "urn:cloudmail:schemas:instance", title: "cloudmail instance file", ...INSTANCE_SCHEMA };
}
