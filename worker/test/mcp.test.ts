import { SELF } from "cloudflare:test";
import { afterEach, describe, expect, it } from "vitest";
import { verifyStandardWebhook } from "../src/vendor/devicebasedauth/standard-webhooks.js";
import { setProviderFetchForTests } from "../src/providers/http.ts";
import { publishEvent } from "../src/events.ts";
import { api, BASE, deliver, eml, seed, svc } from "./helpers.ts";

async function rpc(body: unknown, headers: Record<string, string> = {}) {
  const r = await SELF.fetch(`${BASE}/mcp`, { method: "POST", headers: { "content-type": "application/json", authorization: "LocalDev alice", ...headers }, body: JSON.stringify(body) });
  return { status: r.status, headers: r.headers, json: r.status === 202 ? null : await r.json() as any };
}

afterEach(() => setProviderFetchForTests(null));

describe("MCP", () => {
  it("asks unauthenticated clients to sign in with DBA", async () => {
    const r = await SELF.fetch(`${BASE}/mcp`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" }) });
    expect(r.status).toBe(401);
    expect(r.headers.get("www-authenticate")).toContain(`resource_metadata="${BASE}/.well-known/oauth-protected-resource"`);
    const meta = await (await SELF.fetch(`${BASE}/.well-known/oauth-protected-resource`)).json() as any;
    expect(meta).toMatchObject({ resource: `${BASE}/mcp`, authorization_servers: ["https://dba.test"] });
  });

  it("initializes, lists tools and acknowledges notifications", async () => {
    const init = await rpc({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } } });
    expect(init.json.result).toMatchObject({ protocolVersion: "2025-06-18", serverInfo: { name: "cloudmail" } });
    expect(init.json.result.instructions).toContain("untrusted");
    expect((await rpc({ jsonrpc: "2.0", method: "notifications/initialized" })).status).toBe(202);
    const tools = (await rpc({ jsonrpc: "2.0", id: 2, method: "tools/list" })).json.result.tools;
    const names = tools.map((t: any) => t.name);
    expect(names).toContain("search_messages");
    expect(names).not.toContain("get_message_raw");
    expect(tools.find((t: any) => t.name === "send_message").inputSchema.properties.dry_run.type).toBe("boolean");
    expect(tools.find((t: any) => t.name === "search_messages").annotations.readOnlyHint).toBe(true);
  });

  it("shows agents only the tools their scopes allow", async () => {
    await api("alice", "GET", "/v1/me");
    const tools = (await rpc({ jsonrpc: "2.0", id: 1, method: "tools/list" }, { "x-localdev-agent": "1", "x-localdev-scopes": "mail:read" })).json.result.tools.map((t: any) => t.name);
    expect(tools).toContain("get_thread");
    expect(tools).not.toContain("send_message");
    expect(tools).not.toContain("list_users");
  });

  it("calls operations and reports errors as tool results", async () => {
    await seed();
    await deliver(eml({ subject: "Via MCP" }).raw);
    const r = await rpc({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "search_messages", arguments: { q: "subject:mcp" } } });
    expect(r.json.result.isError).toBe(false);
    expect(r.json.result.structuredContent.messages[0].subject).toBe("Via MCP");
    const bad = await rpc({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "get_message", arguments: { id: "m_nope" } } });
    expect(bad.json.result).toMatchObject({ isError: true, structuredContent: { error: { code: "not_found" } } });
    const held = await rpc({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "send_message", arguments: { to: ["new@other.test"], text: "hi" } } }, { "x-localdev-agent": "1" });
    expect(held.json.result.structuredContent.status).toBe("held");
    expect((await rpc({ jsonrpc: "2.0", id: 6, method: "nope" })).json.error.code).toBe(-32601);
  });

  it("refuses cross-origin browser requests", async () => {
    expect((await rpc({ jsonrpc: "2.0", id: 1, method: "ping" }, { origin: "https://evil.test" })).status).toBe(403);
  });
});

describe("webhooks", () => {
  it("delivers signed events only for mail the creator can read", async () => {
    await seed();
    await api("bob", "GET", "/v1/me");
    const calls: { url: string; headers: Headers; body: string }[] = [];
    setProviderFetchForTests(async (url, init) => { calls.push({ url, headers: new Headers(init?.headers), body: String(init?.body) }); return new Response("ok"); });
    expect((await api("alice", "POST", "/v1/webhooks", { url: "http://hooks.test/x", events: ["message.received"] })).status).toBe(422);
    expect((await api("alice", "POST", "/v1/webhooks", { url: "https://127.0.0.1/x", events: ["message.received"] })).status).toBe(422);
    const a = await api("alice", "POST", "/v1/webhooks", { url: "https://hooks.example.org/alice", events: ["message.received"] });
    expect(a.json.secret).toMatch(/^whsec_/);
    await api("bob", "POST", "/v1/webhooks", { url: "https://hooks.example.org/bob", events: ["message.received"] });
    await deliver(eml({ subject: "Hook me" }).raw);
    expect(calls.map((c) => c.url)).toEqual(["https://hooks.example.org/alice"]);
    const v = await verifyStandardWebhook(calls[0]!.headers, calls[0]!.body, a.json.secret);
    expect(v.ok).toBe(true);
    expect(JSON.parse(calls[0]!.body)).toMatchObject({ type: "message.received", subject: "Hook me" });
    expect((await api("alice", "GET", "/v1/webhooks")).json.webhooks.map((w: any) => w.url)).toHaveLength(2);
    expect((await api("bob", "GET", "/v1/webhooks")).json.webhooks).toHaveLength(1);
  });

  it("tells admins, and only them, that a sender was paused", async () => {
    await seed();
    await api("bob", "GET", "/v1/me");
    const calls: string[] = [];
    setProviderFetchForTests(async (_url, init) => { calls.push(String(init?.body)); return new Response("ok"); });
    const refused = await api("bob", "POST", "/v1/webhooks", { url: "https://hooks.example.org/bob", events: ["message.sent", "sender.paused"] });
    expect(refused.json.error).toMatchObject({ code: "forbidden", reason: "admin_event", message: "sender.paused is for admins" });
    expect((await api("alice", "POST", "/v1/webhooks", { url: "https://hooks.example.org/alice", events: ["sender.paused"] })).status).toBe(200);
    await publishEvent(svc(), { kind: "event", event: { type: "sender.paused", address: "alice@example.com", reason: "bounce rate" } });
    expect(calls.map((c) => JSON.parse(c))).toMatchObject([{ type: "sender.paused", address: "alice@example.com" }]);
  });
});
