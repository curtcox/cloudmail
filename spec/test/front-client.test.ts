import { describe, expect, it } from "vitest";
import { createFrontClient, type FrontBinding, type PrincipalAssertion } from "../src/front.ts";
import { CloudmailError } from "../src/client.ts";

function fakeBinding(calls: unknown[][]): FrontBinding {
  return {
    async call(operation, input, principal) {
      calls.push([operation, input, principal]);
      if (operation === "get_thread") return { ok: false, status: 404, error: { code: "not_found", message: "no such thread" } };
      return { ok: true, result: { operation } as never };
    },
    async stream(operation) { return operation === "get_message_raw" ? new Response("raw") : Response.json({ error: { code: "forbidden", message: "no" } }, { status: 403 }); },
    async events() { return new Response("data: {}\n\n", { headers: { "content-type": "text/event-stream" } }); },
    async image() { return new Response("img"); },
    async request(r) { return new Response(new URL(r.url).pathname); },
    async health() { return { ok: true, version: "0.1.0", mode: "fronted", contract: "1.0" }; },
  };
}

const reader: PrincipalAssertion = { subject: "u1", agent: false, scopes: ["cloudmail:mail:read"], request_id: "r1" };

describe("createFrontClient", () => {
  it("passes the principal and returns results", async () => {
    const calls: unknown[][] = [];
    const mail = createFrontClient(fakeBinding(calls), reader);
    expect(await mail.call("list_threads", { q: "is:unread" })).toEqual({ operation: "list_threads" });
    expect(calls[0]).toEqual(["list_threads", { q: "is:unread" }, reader]);
    expect(await (await mail.stream("get_message_raw", { id: "m" })).text()).toBe("raw");
    expect(await (await mail.request(new Request("https://x.test/v1/threads"))).text()).toBe("/v1/threads");
  });

  it("sends the front key last with every call but health", async () => {
    const seen: Record<string, unknown> = {};
    const binding = new Proxy({} as FrontBinding, { get: (_, name: string) => async (...args: unknown[]) => { seen[name] = args.at(-1); return name === "call" ? { ok: true, result: {} } : new Response(""); } });
    const mail = createFrontClient(binding, reader, { key: "k1" }).as(reader);
    await mail.call("list_threads", {}, { idempotencyKey: "i1" });
    await mail.stream("get_message_raw", { id: "m" });
    await mail.events();
    await mail.image("u", "s");
    await mail.request(new Request("https://x.test/v1/threads"));
    await mail.health();
    expect(seen).toEqual({ call: { idempotencyKey: "i1", key: "k1" }, stream: { key: "k1" }, events: { key: "k1" }, image: { key: "k1" }, request: { key: "k1" }, health: undefined });
  });

  it("throws typed errors", async () => {
    const mail = createFrontClient(fakeBinding([]), reader);
    const e = await mail.call("get_thread", { id: "t" }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(CloudmailError);
    expect(e).toMatchObject({ code: "not_found", status: 404 });
    await expect(mail.stream("export_mbox")).rejects.toMatchObject({ code: "forbidden", status: 403 });
  });

  it("prechecks scopes locally when asked", async () => {
    const calls: unknown[][] = [];
    const mail = createFrontClient(fakeBinding(calls), reader, { precheck: true });
    await expect(mail.call("send_message", { to: ["a@example.com"] })).rejects.toMatchObject({ code: "forbidden", body: { reason: "missing_scope", scopes: ["mail:send"] } });
    const unknown: string = "no_such_operation";
    await expect(mail.call(unknown)).rejects.toMatchObject({ code: "not_found" });
    expect(calls).toEqual([]);
    // admin:rates implies admin:rates:tighten
    const admin = mail.as({ ...reader, scopes: ["cloudmail:admin:rates"] });
    await expect(admin.call("set_limit", { level: "global", direction: "outbound", per_minute: 1, per_day: 1 })).resolves.toEqual({ operation: "set_limit" });
  });
});
