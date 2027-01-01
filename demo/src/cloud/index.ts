// A whole cloudmail deployment in one browser tab: the Worker's own entry point (worker/src/index.ts),
// unmodified and in production mode, on local stand-ins for each Cloudflare binding.
import worker, { HubDO, LimiterDO } from "../../../worker/src/index.ts";
import { audit } from "../../../worker/src/audit.ts";
import { oidcClient } from "../../../worker/src/auth/dba.ts";
import { userForSignin } from "../../../worker/src/auth/routes.ts";
import { createSession } from "../../../worker/src/auth/session.ts";
import { withSvc } from "../../../worker/src/db.ts";
import type { Env } from "../../../worker/src/env.ts";
import { setProviderFetchForTests } from "../../../worker/src/providers/http.ts";
import { DAY } from "../../../worker/src/util.ts";
import type { AgentStep, AgentTask, Host, Instance, OutsideMail, Person, StartInstance, StoredObject } from "../contract.ts";
import { Agent, AgentStopped } from "./agent.ts";
import { localAi } from "./ai.ts";
import { localLoader, LocalDurableObjects, LocalQueues, LocalR2, type Waiting } from "./bindings.ts";
import { openD1 } from "./d1.ts";
import { LocalIssuer } from "./issuer.ts";
import { inboundMail, route, type Inbound } from "./mail.ts";
import { HOST, OWNER } from "./sample.ts";
import { seed } from "./seed.ts";
import { OUTSIDE_QUEUE, World, type WorldState } from "./world.ts";

const MIGRATIONS = Object.entries(import.meta.glob<string>("../../../worker/migrations/*.sql", { query: "?raw", import: "default", eager: true })).sort(([a], [z]) => (a < z ? -1 : 1)).map(([, sql]) => sql);
/** Saved state from other code is not reused: the schema or the sample data may have changed. */
const VERSION = __DEMO_VERSION__;
/** The sample mail is dated relative to the day it was made, so an old copy is replaced. */
const KEEP_MS = 7 * DAY;
const SAVE_AFTER_MS = 400;

interface State {
  madeAt: number;
  token: string | null;
  issuer: { jwk: JsonWebKey; agentRevoked: boolean };
  waiting: Waiting[];
  limits: [string, unknown][];
  world: WorldState;
}

async function load(host: Host): Promise<{ db: Uint8Array; state: State; objects: Map<string, StoredObject> } | null> {
  const saved = await host.storage?.load(VERSION);
  if (!saved) return null;
  const state = JSON.parse(saved.snapshot.state) as State;
  return Date.now() - state.madeAt < KEEP_MS ? { db: saved.snapshot.db, state, objects: saved.objects } : null;
}

export const startInstance: StartInstance = async (host, onProgress) => {
  const saved = await load(host);
  if (!saved) await host.storage?.clear();
  const db = await openD1(saved?.db ?? null, MIGRATIONS);
  const issuer = await LocalIssuer.open(saved?.state.issuer ?? null);
  const limits = new Map(saved?.state.limits);
  const queues = new LocalQueues(async (batch) => {
    if (batch.queue === OUTSIDE_QUEUE) for (const m of batch.messages) await deliver(m.body as OutsideMail);
    else await worker.queue(batch, env, ctx);
    touch();
  });
  const world = new World(saved?.state.world ?? null, { later: (queue, body, delaySeconds) => void queues.producer(queue).send(body, { delaySeconds }), issuer, env: () => env });
  let token = saved?.state.token ?? null;
  let madeAt = saved?.state.madeAt ?? Date.now();

  const ctx = { waitUntil: (p: Promise<unknown>) => void p.catch((e) => console.error(e)).then(touch), passThroughOnException() {}, props: {} } as unknown as ExecutionContext;
  const env: Env = {
    DB: db as unknown as D1Database,
    MAIL: new LocalR2(saved?.objects ?? new Map(), host.storage) as unknown as R2Bucket,
    INBOUND: queues.producer("cloudmail-inbound") as unknown as Env["INBOUND"],
    OUTBOUND: queues.producer("cloudmail-outbound") as unknown as Env["OUTBOUND"],
    TASKS: queues.producer("cloudmail-tasks") as unknown as Env["TASKS"],
    HUB: new LocalDurableObjects(HubDO, () => env) as unknown as DurableObjectNamespace,
    LIMITER: new LocalDurableObjects(LimiterDO, () => env, limits) as unknown as DurableObjectNamespace,
    LOADER: localLoader(host),
    EMAIL: world,
    AI: localAi as unknown as Ai,
    ENVIRONMENT: "production", PUBLIC_URL: `https://${HOST}`, EMAIL_PROVIDER: "cloudflare", AI_PROVIDER: "workers",
    OWNER_DBA_ACCOUNT: OWNER.account, CF_ACCOUNT_ID: "demo", CF_API_TOKEN: "demo", SUBETHA_TOKEN: "demo", SUBETHA_WEBHOOK_SECRET: "demo",
  };
  setProviderFetchForTests(world.fetch);

  // ---- Saving: everything is written a moment after the last change.
  let timer: ReturnType<typeof setTimeout> | null = null;
  let gone = false;
  async function save() {
    if (timer) clearTimeout(timer);
    timer = null;
    if (!host.storage || gone) return;
    const state: State = { madeAt, token, issuer: { jwk: issuer.jwk, agentRevoked: issuer.agentRevoked }, waiting: [...queues.waiting], limits: [...limits], world: world.state };
    await host.storage.save({ version: VERSION, db: db.export(), state: JSON.stringify(state) });
  }
  function touch() {
    if (!host.storage || gone) return;
    timer ??= setTimeout(() => void save().catch((e) => console.warn("the demo could not be saved", e)), SAVE_AFTER_MS);
  }

  // ---- The outside's ways in
  const request = (path: string, init: RequestInit, bearer: string | null) => {
    const headers = new Headers(init.headers);
    // A browser won't let script set a Cookie header, so the session token travels as a bearer.
    if (bearer && !headers.has("authorization")) headers.set("authorization", `Bearer ${bearer}`);
    return worker.fetch(new Request(new URL(path, env.PUBLIC_URL), { ...init, headers }), env, ctx) as Promise<Response>;
  };
  const receive = (mail: Inbound) => route(mail, (message) => worker.email(message, env, ctx),
    (to) => world.record({ kind: "mail", to, from: mail.from, subject: `Forwarded from ${mail.to}`, text: "Email Routing passed the original message on, unchanged.", messageId: null, attachments: [] }));
  async function deliver(mail: OutsideMail) {
    const outcome = await receive(inboundMail(mail, Date.now()));
    touch();
    return outcome;
  }

  /** What /auth/signin and /auth/callback do, without the page navigations and the cookie. */
  async function signIn(account: string, invite?: string) {
    const client = oidcClient(env);
    const { url, state } = await client.begin({ scope: "openid" });
    const claims = await client.finish(issuer.approve(url, account).searchParams, state);
    await withSvc(env, ctx, async (svc) => {
      const user = await userForSignin(svc, String(claims.acct), invite ?? null);
      token = (await createSession(svc, user.id, "Browser (devicebasedauth.org)")).token;
      await audit(svc, { userId: user.id, credentialId: null } as never, "session.signin", user.id, { via: "devicebasedauth.org" });
    }, { awaitFlush: true });
    await save();
  }

  async function runAgent(task: AgentTask, onStep: (step: AgentStep) => void) {
    const bearer = await issuer.agentToken(HOST, OWNER.account);
    const agent = new Agent(async (method, params) => {
      const r = await request("/mcp", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) }, bearer);
      const reply = await r.json() as { result?: Record<string, unknown>; error?: { message: string } };
      if (!reply.result) throw new Error(reply.error?.message ?? `HTTP ${r.status}`);
      return reply.result;
    }, onStep);
    try { await agent.run(task); } catch (e) {
      if (!(e instanceof AgentStopped)) onStep({ tool: "connect", input: "", ok: false, result: (e as Error).message });
    }
    touch();
  }

  if (saved) for (const w of saved.state.waiting) queues.add(w);
  else {
    await seed({ env, world, limits, onProgress });
    await runAgent("triage", () => undefined);
    await runAgent("answer", () => undefined);
    await runAgent("rule", () => undefined);
    madeAt = Date.now();
    await signIn(OWNER.account);
  }

  const cron = () => void worker.scheduled({ scheduledTime: Date.now(), cron: "17 * * * *", noRetry() {} } as ScheduledController, env, ctx);
  cron();
  setInterval(cron, 60 * 60_000);

  return {
    async transport(path, init = {}) {
      const r = await request(path, init, token);
      if (path === "/auth/signout") { token = null; await save(); }
      else if ((init.method ?? "GET") !== "GET") touch();
      return r;
    },
    async people() {
      const users = await env.DB.prepare("SELECT dba_account AS account, name, role, id FROM users WHERE removed_at IS NULL AND dba_account IS NOT NULL ORDER BY created_at").all<Omit<Person, "current"> & { id: string }>();
      const session = token ? /^cms_(ses_\w+)\./.exec(token)?.[1] : null;
      const me = session ? await env.DB.prepare("SELECT user_id FROM sessions WHERE id = ? AND revoked_at IS NULL").bind(session).first<string>("user_id") : null;
      return users.results.map(({ id, ...p }) => ({ ...p, name: p.name || p.account, current: id === me }));
    },
    signIn,
    async signOut() { await request("/auth/signout", { method: "POST" }, token); token = null; await save(); },
    async addresses() { return (await env.DB.prepare("SELECT address FROM addresses WHERE enabled = 1 AND address NOT LIKE '*@%' ORDER BY created_at, rowid").all<{ address: string }>()).results.map((r) => r.address); },
    deliver,
    deliveries: () => world.state.deliveries,
    onDelivery(listener) { world.onDelivery = () => { listener(); touch(); }; },
    runAgent,
    agentRevoked: () => issuer.agentRevoked,
    setAgentRevoked(revoked) { issuer.agentRevoked = revoked; touch(); },
    save,
    async reset() { gone = true; await host.storage?.clear(); },
  } satisfies Instance;
};
