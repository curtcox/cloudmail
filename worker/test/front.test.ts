// Fronted mode (PLAN §5.1): a gateway calls Front with principal assertions; fetch() serves
// /health only. cloudmail still applies roles, mailbox membership, agent holds, person-only
// operations and throttles.
import { createExecutionContext, env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { contractSurface, GATEWAY_CONTRACT, SPEC_VERSION, type PrincipalAssertion } from "@cloudmail/spec";
import { Front } from "../src/front.ts";
import worker from "../src/index.ts";
import { eml, svc } from "./helpers.ts";
import { handleEmail } from "../src/inbound.ts";

const OWNER = "acct_owner";
const frontedEnv = { ...env, AUTH_MODE: "fronted", FRONTED_OWNER: OWNER } as never;
const front = (e = frontedEnv) => new Front(createExecutionContext(), e);
const ALL = ["session", "mail:read", "mail:organize", "mail:draft", "mail:send", "rules:write", "rules:enable", "admin:addresses", "admin:routing", "admin:filters", "admin:rates", "admin:costs", "admin:audit"];
const person = (subject = OWNER, o: Partial<PrincipalAssertion> = {}): PrincipalAssertion => ({ subject, display_name: "Owner", agent: false, scopes: ALL, request_id: "req-1", ...o });

async function setup() {
  const f = front();
  const me = await f.call<{ user_id: string; mailboxes: { id: string }[] }>("whoami", {}, person());
  if (!me.ok) throw new Error(JSON.stringify(me));
  const mailbox = me.result.mailboxes[0]!.id;
  await f.call("add_domain", { name: "example.com" }, person());
  await f.call("create_address", { address: "owner@example.com", routes: [{ type: "mailbox", target: mailbox }] }, person());
  return { f, mailbox };
}

describe("fronted mode", () => {
  it("makes FRONTED_OWNER the owner on its first call, and refuses strangers", async () => {
    const f = front();
    const me = await f.call("whoami", {}, person());
    expect(me).toMatchObject({ ok: true, result: { role: "owner", kind: "gateway", agent: false, name: "Owner" } });
    const stranger = await f.call("whoami", {}, person("acct_stranger"));
    expect(stranger).toMatchObject({ ok: false, status: 403, error: { code: "forbidden", reason: "account_not_linked" } });
    expect(await f.call("whoami", {}, { subject: "", agent: false, scopes: [] })).toMatchObject({ ok: false, error: { code: "unauthorized", reason: "bad_assertion" } });
  });

  it("lets admins add subjects, and refuses invites", async () => {
    const { f, mailbox } = await setup();
    const added = await f.call("add_user", { subject: "acct_bob", role: "member", name: "Bob", mailboxes: [mailbox] }, person());
    expect(added).toMatchObject({ ok: true, result: { subject: "acct_bob", role: "member" } });
    const bob = await f.call<{ mailboxes: unknown[] }>("list_mailboxes", {}, person("acct_bob", { scopes: ["mail:read"] }));
    expect(bob.ok && bob.result.mailboxes).toHaveLength(1);
    expect(await f.call("create_invite", { role: "member" }, person())).toMatchObject({ ok: false, error: { code: "not_configured", reason: "fronted" } });
    // Members can't, whatever scopes the gateway asserts: role and assertion must both allow it.
    expect(await f.call("add_user", { subject: "acct_eve", role: "member" }, person("acct_bob"))).toMatchObject({ ok: false, error: { code: "forbidden" } });
  });

  it("intersects asserted scopes with the role and limits resources", async () => {
    const { f, mailbox } = await setup();
    expect(await f.call("create_label", { name: "x" }, person(OWNER, { scopes: ["mail:read"] }))).toMatchObject({ ok: false, error: { code: "forbidden", reason: "missing_scope" } });
    expect(await f.call("create_label", { name: "x" }, person(OWNER, { scopes: ["cloudmail:mail:organize"] }))).toMatchObject({ ok: true });
    const limited = await f.call<{ mailboxes: unknown[] }>("list_mailboxes", {}, person(OWNER, { resources: ["mailbox:mb_other"] }));
    expect(limited.ok && limited.result.mailboxes).toEqual([]);
    const allowed = await f.call<{ mailboxes: unknown[] }>("list_mailboxes", {}, person(OWNER, { resources: [`mailbox:${mailbox}`] }));
    expect(allowed.ok && allowed.result.mailboxes).toHaveLength(1);
  });

  it("holds an agent's first send and keeps approvals for people", async () => {
    const { f } = await setup();
    const agent = person(OWNER, { agent: true, credential_id: "cred_7", device_name: "Bot" });
    const sent = await f.call<{ status: string; approval_id: string }>("send_message", { to: ["carol@other.test"], subject: "Hi", text: "Hello" }, agent);
    expect(sent).toMatchObject({ ok: true, result: { status: "held" } });
    const id = sent.ok ? sent.result.approval_id : "";
    expect(await f.call("decide_approval", { id, approve: true }, agent)).toMatchObject({ ok: false, error: { reason: "human_required" } });
    expect(await f.call("decide_approval", { id, approve: true }, person())).toMatchObject({ ok: true, result: { status: "approved" } });
  });

  it("keeps the gateway's request id in the audit log", async () => {
    const { f } = await setup();
    expect(await f.call("add_user", { subject: "acct_audited", role: "member" }, person(OWNER, { request_id: "gw-123" }))).toMatchObject({ ok: true });
    const log = await f.call<{ entries: { action: string; detail: Record<string, unknown> }[] }>("list_audit", { action: "user.add" }, person());
    expect(log.ok && log.result.entries[0]!.detail).toMatchObject({ subject: "acct_audited", request_id: "gw-123" });
  });

  it("streams raw MIME, serves the REST surface and live events", async () => {
    const { f, mailbox } = await setup();
    const m = eml({ to: "owner@example.com", subject: "Streamed" });
    const s = svc();
    await handleEmail(s, { from: "bob@sender.test", to: "owner@example.com", raw: m.raw, rawSize: m.raw.length, headers: new Headers(), setReject: () => {}, forward: async () => {} });
    const list = await f.call<{ messages: { id: string }[] }>("search_messages", { q: "subject:Streamed" }, person());
    const id = list.ok ? list.result.messages[0]!.id : "";
    const raw = await f.stream("get_message_raw", { id }, person());
    expect(raw.headers.get("content-type")).toBe("message/rfc822");
    expect(await raw.text()).toContain("Subject: Streamed");
    expect(await (await f.stream("get_message_raw", { id: "m_nope" }, person())).json()).toMatchObject({ error: { code: "not_found" } });
    expect(await f.call("get_message_raw", { id }, person())).toMatchObject({ ok: false, error: { code: "bad_request" } });

    const me = await f.request(new Request("https://gateway.example.com/v1/me"), person());
    expect(await me.json()).toMatchObject({ role: "owner", kind: "gateway" });
    expect((await f.request(new Request("https://gateway.example.com/auth/config"), person())).status).toBe(404);
    expect((await f.request(new Request("https://gateway.example.com/v1/me"), person("acct_stranger"))).status).toBe(403);

    const ev = await f.events(mailbox, person());
    expect(ev.headers.get("content-type")).toBe("text/event-stream");
    const reader = ev.body!.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toContain(": connected");
    await reader.cancel().catch(() => undefined);
    expect((await f.events("mb_nope", person())).status).toBe(404);

    // What the embedded UI's transport sends: everything under /v1, through Front.request.
    const sse = await f.request(new Request(`https://gateway.example.com/v1/events?mailbox=${mailbox}`, { headers: { accept: "text/event-stream" } }), person());
    expect(sse.headers.get("content-type")).toBe("text/event-stream");
    const r2 = sse.body!.getReader();
    expect(new TextDecoder().decode((await r2.read()).value)).toContain(": connected");
    await r2.cancel().catch(() => undefined);
    const viaRest = await f.request(new Request(`https://gateway.example.com/v1/messages/${id}/raw`), person());
    expect(await viaRest.text()).toContain("Subject: Streamed");
    const html = await f.request(new Request(`https://gateway.example.com/v1/messages/${id}/html`), person());
    expect(html.headers.get("content-type")).toContain("text/html");
  });

  it("with a front key, refuses every call that does not carry it, and every call while it is missing", async () => {
    const key = "k".repeat(43);
    const answers = async (e: object, opts?: { key?: string }) => {
      const f = front({ ...(frontedEnv as object), ...e } as never);
      const call = await f.call("whoami", {}, person(), opts);
      const rest = [f.stream("get_message_raw", { id: "m_nope" }, person(), opts), f.events("mb_nope", person(), opts), f.image("https://x.test/i.png", "bad", opts), f.request(new Request("https://g.example.com/v1/me"), person(), opts)];
      return [call.ok ? 200 : call.status, ...(await Promise.all(rest)).map((r) => r.status)];
    };
    const open = await answers({});
    expect(open).toEqual([200, 404, 404, expect.any(Number), 200]);
    expect(open[3]).not.toBe(401);
    expect(await answers({ FRONT_KEY: key }, { key })).toEqual(open);
    for (const opts of [undefined, {}, { key: "" }, { key: `${key.slice(1)}x` }, { key: 7 as never }]) expect(await answers({ FRONT_KEY: key }, opts)).toEqual([401, 401, 401, 401, 401]);
    expect(await front({ ...(frontedEnv as object), FRONT_KEY: key } as never).call("whoami", {}, person())).toMatchObject({ ok: false, error: { code: "unauthorized", reason: "front_key" } });
    expect(await answers({ FRONT_KEY_REQUIRED: "true" }, { key })).toEqual([503, 503, 503, 503, 503]);
    expect(await answers({ FRONT_KEY: "short" }, { key: "short" })).toEqual([503, 503, 503, 503, 503]);
    expect(await front({ ...(frontedEnv as object), FRONT_KEY: key } as never).health()).toMatchObject({ ok: true });
  });

  it("serves only /health over fetch, and Front only when fronted", async () => {
    const ctx = createExecutionContext();
    const health = await worker.fetch(new Request("https://x.example.com/health"), frontedEnv, ctx);
    expect(await health.json()).toEqual({ ok: true, version: SPEC_VERSION, mode: "fronted", contract: GATEWAY_CONTRACT });
    for (const path of ["/v1/me", "/mcp", "/auth/config", "/"]) expect((await worker.fetch(new Request(`https://x.example.com${path}`, { headers: { authorization: "LocalDev alice" } }), frontedEnv, ctx)).status).toBe(404);
    expect(await front(env as never).call("whoami", {}, person())).toMatchObject({ ok: false, error: { code: "not_configured" } });
    expect(await front().health()).toEqual({ ok: true, version: SPEC_VERSION, mode: "fronted", contract: GATEWAY_CONTRACT });
  });

  it("reports the gateway contract in standalone mode too, and Front has the contract's methods", async () => {
    const health = await worker.fetch(new Request("https://x.example.com/health"), env as never, createExecutionContext());
    expect(await health.json()).toEqual({ ok: true, version: SPEC_VERSION, mode: "standalone", contract: GATEWAY_CONTRACT });
    expect(await front(env as never).health()).toMatchObject({ mode: "standalone", contract: GATEWAY_CONTRACT });
    const methods = Object.getOwnPropertyNames(Front.prototype).filter((m) => m !== "constructor").sort();
    expect(methods).toEqual(contractSurface().front);
  });
});
