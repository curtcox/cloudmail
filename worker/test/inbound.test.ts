import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { api, BASE, deliver, eml, seed } from "./helpers.ts";

describe("auth", () => {
  it("refuses requests without a credential", async () => {
    const r = await SELF.fetch(`${BASE}/v1/me`);
    expect(r.status).toBe(401);
    expect((await r.json() as any).error.code).toBe("unauthorized");
  });
  it("makes the first local user the owner with a mailbox", async () => {
    const r = await api("alice", "GET", "/v1/me");
    expect(r.status).toBe(200);
    expect(r.json.role).toBe("owner");
    expect(r.json.mailboxes).toHaveLength(1);
    const b = await api("bob", "GET", "/v1/me");
    expect(b.json.role).toBe("member");
    expect(b.json.mailboxes).toHaveLength(0);
  });
  it("keeps members out of admin operations", async () => {
    await api("alice", "GET", "/v1/me");
    const r = await api("bob", "GET", "/v1/admin/domains");
    expect(r.status).toBe(403);
    expect(r.json.error.code).toBe("forbidden");
  });
  it("limits agents to their scopes", async () => {
    await api("alice", "GET", "/v1/me");
    const r = await api("alice", "POST", "/v1/messages/modify", { ids: ["m_x"], archive: true }, { "x-localdev-agent": "1", "x-localdev-scopes": "mail:read" });
    expect(r.status).toBe(403);
    expect(r.json.error.scope).toBe("cloudmail:mail:organize");
  });
  it("validates input against the operation schema", async () => {
    const r = await api("alice", "POST", "/v1/labels", { name: "" });
    expect(r.status).toBe(422);
    expect(r.json.error.code).toBe("validation_failed");
  });
});

describe("inbound mail", () => {
  it("delivers to the routed mailbox and lists it in the inbox", async () => {
    const { mailbox } = await seed();
    const m = eml({ subject: "Lunch?", text: "Want to get lunch tomorrow?" });
    const d = await deliver(m.raw);
    expect(d.rejected).toBeNull();
    expect(d.outcome).toMatchObject({ action: "accepted", queued: true });
    const t = await api("alice", "GET", "/v1/threads");
    expect(t.json.threads).toHaveLength(1);
    expect(t.json.threads[0]).toMatchObject({ subject: "Lunch?", unread: 1, mailbox_id: mailbox, participants: ["bob@sender.test"] });
    const thread = await api("alice", "GET", `/v1/threads/${t.json.threads[0].id}`);
    expect(thread.json.messages[0].text).toContain("lunch tomorrow");
    expect(thread.json.untrusted_content).toBe(true);
  });

  it("rejects unknown recipients and blocked senders at SMTP time", async () => {
    await seed();
    expect((await deliver(eml().raw, "nobody@example.com")).rejected).toMatch(/^550/);
    await api("alice", "POST", "/v1/admin/filters", { action: "block", match: "domain", value: "sender.test" });
    expect((await deliver(eml().raw)).rejected).toMatch(/policy/);
    const f = await api("alice", "GET", "/v1/admin/filters");
    expect(f.json.filters[0].hits).toBe(1);
  });

  it("accepts plus-addresses and catch-alls", async () => {
    const { mailbox } = await seed();
    expect((await deliver(eml().raw, "alice+news@example.com")).rejected).toBeNull();
    expect((await deliver(eml().raw, "random@example.com")).rejected).not.toBeNull();
    await api("alice", "POST", "/v1/admin/addresses", { address: "*@example.com", routes: [{ type: "mailbox", target: mailbox }] });
    expect((await deliver(eml().raw, "random@example.com")).rejected).toBeNull();
  });

  it("threads replies and ignores duplicate deliveries", async () => {
    await seed();
    const first = eml({ subject: "Plans" });
    await deliver(first.raw);
    await deliver(first.raw);
    await deliver(eml({ subject: "Re: Plans", inReplyTo: first.id, references: `<${first.id}>` }).raw);
    await deliver(eml({ subject: "Something else" }).raw);
    const t = await api("alice", "GET", "/v1/threads");
    expect(t.json.threads.map((x: any) => [x.subject, x.messages])).toEqual([["Something else", 1], ["Plans", 2]]);
  });

  it("searches with Gmail-style operators", async () => {
    await seed();
    await deliver(eml({ subject: "Invoice 42", text: "Please pay the quarterly invoice", from: "billing@acme.test" }).raw, "alice@example.com", "billing@acme.test");
    await deliver(eml({ subject: "Hello", text: "Just saying hi" }).raw);
    const q = async (s: string) => (await api("alice", "GET", `/v1/messages?q=${encodeURIComponent(s)}`)).json.messages.map((m: any) => m.subject);
    expect(await q("quarterly")).toEqual(["Invoice 42"]);
    expect(await q("from:acme")).toEqual(["Invoice 42"]);
    expect(await q("-from:acme")).toEqual(["Hello"]);
    expect(await q('"saying hi"')).toEqual(["Hello"]);
    expect(await q("subject:invoice is:unread")).toEqual(["Invoice 42"]);
    expect(await q("in:archive")).toEqual([]);
  });

  it("labels, archives and stars", async () => {
    await seed();
    await deliver(eml({ subject: "Keep" }).raw);
    const msgs = (await api("alice", "GET", "/v1/messages")).json.messages;
    const id = msgs[0].id;
    const r = await api("alice", "POST", "/v1/messages/modify", { ids: [id], add_labels: ["Work"], archive: true, star: true, read: true });
    expect(r.json.modified).toBe(1);
    expect((await api("alice", "GET", "/v1/threads")).json.threads).toHaveLength(0);
    const archived = (await api("alice", "GET", "/v1/messages?q=label:work")).json.messages[0];
    expect(archived).toMatchObject({ archived: true, starred: true, unread: false, labels: ["Work"] });
    const labels = (await api("alice", "GET", "/v1/labels")).json.labels;
    expect(labels).toMatchObject([{ name: "Work", total: 1, unread: 0 }]);
  });

  it("hides other people's mailboxes", async () => {
    await seed();
    await deliver(eml().raw);
    const id = (await api("alice", "GET", "/v1/messages")).json.messages[0].id;
    expect((await api("bob", "GET", `/v1/messages/${id}`)).status).toBe(404);
    expect((await api("bob", "GET", "/v1/messages")).json.messages).toEqual([]);
  });

  it("stores attachments and serves them for download", async () => {
    await seed();
    await deliver(eml({ attachment: { filename: "notes.txt", type: "text/plain", content: "secret notes" } }).raw);
    const m = (await api("alice", "GET", "/v1/messages?q=has:attachment")).json.messages[0];
    const full = await api("alice", "GET", `/v1/messages/${m.id}`);
    expect(full.json.attachments).toMatchObject([{ index: 1, filename: "notes.txt", size: 12 }].map((a) => ({ ...a, index: expect.any(Number) })));
    const r = await SELF.fetch(`${BASE}${full.json.attachments[0].url}`, { headers: { authorization: "LocalDev alice" } });
    expect(r.headers.get("content-disposition")).toContain("notes.txt");
    expect(await r.text()).toBe("secret notes");
  });

  it("sanitizes HTML and blocks remote images", async () => {
    await seed();
    await deliver(eml({ html: `<p onclick="x()">Hi</p><script>alert(1)</script><img src="https://tracker.test/p.gif"><a href="javascript:alert(1)">x</a><form><input></form>` }).raw);
    const m = (await api("alice", "GET", "/v1/messages")).json.messages[0];
    const r = await SELF.fetch(`${BASE}/v1/messages/${m.id}/html`, { headers: { authorization: "LocalDev alice" } });
    const html = await r.text();
    expect(r.headers.get("content-security-policy")).toContain("default-src 'none'");
    expect(r.headers.get("x-blocked-images")).toBe("1");
    expect(html).not.toMatch(/<script|onclick|javascript:|<form|<input/);
    expect(html).toContain('data-blocked-src="https://tracker.test/p.gif"');
    const withImages = await (await SELF.fetch(`${BASE}/v1/messages/${m.id}/html?images=true`, { headers: { authorization: "LocalDev alice" } })).text();
    expect(withImages).toMatch(/src="\/v1\/image-proxy\?u=https%3A%2F%2Ftracker\.test%2Fp\.gif&amp;s=|src="\/v1\/image-proxy\?u=https%3A%2F%2Ftracker\.test%2Fp\.gif&s=/);
  });

  it("enforces DMARC and quarantines blocked attachment types", async () => {
    await seed();
    await api("alice", "PATCH", "/v1/admin/settings", { dmarc_reject: true });
    await deliver(eml({ subject: "spoof", headers: { "Authentication-Results": "mx.cloudflare.net; spf=fail; dkim=none; dmarc=fail" } }).raw);
    expect((await api("alice", "GET", "/v1/messages?q=in:anywhere")).json.messages).toEqual([]);
    const audit = await api("alice", "GET", "/v1/admin/audit");
    await deliver(eml({ subject: "malware", attachment: { filename: "invoice.exe", type: "application/octet-stream", content: "MZ" } }).raw);
    const spam = (await api("alice", "GET", "/v1/messages?q=in:spam")).json.messages;
    expect(spam.map((m: any) => [m.subject, m.labels])).toEqual([["malware", ["Quarantine"]]]);
    expect(audit.status).toBe(503);
  });
});

describe("discovery", () => {
  it("serves OpenAPI, the rule schema and llms.txt", async () => {
    const o = await (await SELF.fetch(`${BASE}/v1/openapi.json`)).json() as any;
    expect(o.openapi).toBe("3.1.0");
    expect(o.paths["/v1/threads"].get.operationId).toBe("list_threads");
    expect((await SELF.fetch(`${BASE}/v1/schemas/rule.json`)).status).toBe(200);
    expect(await (await SELF.fetch(`${BASE}/llms.txt`)).text()).toContain("untrusted content");
  });
});
