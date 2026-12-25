import { SELF } from "cloudflare:test";
import { afterEach, describe, expect, it } from "vitest";
import { setProviderFetchForTests } from "../src/providers/http.ts";
import { signSubetha } from "../src/subetha.ts";
import { api, BASE, deliver, eml, seed, testEnv } from "./helpers.ts";

afterEach(() => setProviderFetchForTests(null));

function relay() {
  const posts: any[] = [];
  let n = 0;
  setProviderFetchForTests(async (url, init) => {
    if (url === "https://subetha.us/") { const env = JSON.parse(String(init?.body)); posts.push({ auth: new Headers(init?.headers).get("authorization"), env }); return Response.json({ id: `01CHAT${++n}` }); }
    return new Response("unexpected", { status: 500 });
  });
  return posts;
}

async function inbound(env: object, secret = "test-subetha-secret") {
  const body = JSON.stringify(env);
  const r = await SELF.fetch(`${BASE}/v1/integrations/subetha/inbound`, { method: "POST", headers: { "content-type": "application/json", "x-subetha-signature": await signSubetha(secret, body) }, body });
  return { status: r.status, json: await r.json() as any };
}

describe("SubEtha", () => {
  it("publishes account events to the events topic as JSON envelopes", async () => {
    await seed();
    const posts = relay();
    await api("alice", "PUT", "/v1/admin/integrations/subetha", { events_topic: "@me/mail-events" });
    await deliver(eml({ subject: "Ping" }).raw);
    expect(posts).toHaveLength(1);
    expect(posts[0].auth).toBe("Bearer test-subetha-token");
    expect(posts[0].env).toMatchObject({ topic: "@me/mail-events", title: "message.received", priority: 2 });
    expect(JSON.parse(posts[0].env.message)).toMatchObject({ type: "message.received", subject: "Ping" });
  });

  it("turns signed topic messages into email through normal sending", async () => {
    await seed();
    await api("alice", "PUT", "/v1/admin/integrations/subetha", { inbound: [{ topic: "@me/alerts", from: "alice@example.com", to: ["ops@other.test"] }] });
    expect((await inbound({ id: "01A", topic: "@me/alerts", message: "x" }, "wrong")).status).toBe(401);
    const r = await inbound({ id: "01A", time: Math.floor(Date.now() / 1000), topic: "@me/alerts", title: "Disk full", message: "db1 is at 95%" });
    expect(r.json).toMatchObject({ status: "sent" });
    expect((await inbound({ id: "01A", topic: "@me/alerts", message: "again" })).json.status).toBe("duplicate");
    expect((await inbound({ id: "01B", topic: "@me/other", message: "x" })).json).toMatchObject({ status: "ignored", detail: "no route for topic @me/other" });
    expect((await inbound({ id: "01C", event: "keepalive", topic: "@me/alerts" })).json.status).toBe("ignored");
    const out = (await api("alice", "GET", "/v1/outbox")).json.outbox;
    expect(out).toMatchObject([{ to: ["ops@other.test"], subject: "Disk full", origin: "subetha", status: "sent" }]);
  });

  it("mirrors a mailbox into a chat room and sends room replies as email", async () => {
    const { mailbox } = await seed();
    const posts = relay();
    const mirror = await api("alice", "POST", "/v1/integrations/subetha/mirrors", { source: "mailbox", source_id: mailbox, workspace: "@acme", channel: "support" });
    const { mirrors } = (await api("alice", "GET", "/v1/admin/integrations/subetha")).json;
    expect(mirrors).toEqual([expect.objectContaining({ id: mirror.json.id, topic: "@acme/c_support" })]);
    expect(mirror.json.topic).toBe("@acme/c_support");
    const first = eml({ subject: "Help please", text: "My order is late", messageId: "q1@sender.test" });
    await deliver(first.raw);
    await deliver(eml({ subject: "Re: Help please", text: "Any update?", inReplyTo: first.id, references: `<${first.id}>` }).raw);
    expect(posts.map((p) => p.env.chat)).toEqual([{ v: 1, kind: "post" }, { v: 1, kind: "reply", thread: "01CHAT1" }]);
    expect(posts[0].env).toMatchObject({ topic: "@acme/c_support", title: "Help please" });
    expect(posts[0].env.message).toContain("My order is late");

    expect((await inbound({ id: "01M", topic: "@acme/c_support", message: "echo", cloudmail: { mirror: mirror.json.id } })).json.status).toBe("ignored");
    const reply = await inbound({ id: "01R", topic: "@acme/c_support", from: { handle: "dana" }, message: "Shipped today, sorry!", chat: { v: 1, kind: "reply", thread: "01CHAT1" } });
    expect(reply.json).toMatchObject({ status: "sent", detail: "reply from @dana sent to bob@sender.test" });
    const out = (await api("alice", "GET", "/v1/outbox")).json.outbox[0];
    expect(out).toMatchObject({ to: ["bob@sender.test"], subject: "Re: Help please", origin: "mirror" });
    const raw = await (await testEnv.MAIL.get(`capture/${out.id}.eml`))!.text();
    expect(raw).toMatch(/In-Reply-To: <[^>]+>/);
    expect((await api("bob", "POST", "/v1/integrations/subetha/mirrors", { source: "mailbox", source_id: mailbox, workspace: "@acme", channel: "x" })).status).toBe(404);
  });
});
