import { describe, expect, it } from "vitest";
import { api, deliver, eml, seed, testEnv } from "./helpers.ts";

const label = (name: string, extra: object = {}) => ({ name: `Label ${name}`, match: { from: { domain: "shop.test" } }, actions: [{ label: name }, { archive: true }], ...extra });

async function newRule(rule: object, user = "alice") {
  const mb = (await api(user, "GET", "/v1/me")).json.mailboxes[0].id;
  const r = await api(user, "POST", "/v1/rules", { rule, mailbox: mb });
  expect(r.status).toBe(200);
  return r.json.id as string;
}
const messages = async (q = "in:anywhere") => (await api("alice", "GET", `/v1/messages?q=${encodeURIComponent(q)}`)).json.messages;

describe("rule lifecycle", () => {
  it("does nothing as a draft, only traces in shadow, and acts when live", async () => {
    await seed();
    const id = await newRule(label("Shopping"));
    await deliver(eml({ subject: "Order 1", from: "orders@shop.test" }).raw, "alice@example.com", "orders@shop.test");
    expect((await messages())[0].labels).toEqual([]);

    await api("alice", "POST", `/v1/rules/${id}/state`, { state: "shadow" });
    await deliver(eml({ subject: "Order 2", from: "orders@shop.test" }).raw, "alice@example.com", "orders@shop.test");
    expect((await messages("subject:\"Order 2\""))[0]).toMatchObject({ labels: [], archived: false });
    const shadow = (await api("alice", "GET", `/v1/rules/${id}/trace`)).json.traces[0];
    expect(shadow).toMatchObject({ shadow: true, matched: true, subject: "Order 2" });

    const early = await api("alice", "POST", `/v1/rules/${id}/state`, { state: "live" });
    expect(early.status).toBe(409);
    const review = await api("alice", "POST", `/v1/rules/${id}/review`, {});
    expect(review.json.summary).toBe('When the sender is at shop.test: label it "Shopping", archive it (skip the inbox).');
    expect(review.json.risks.some((r: any) => r.category === "loss")).toBe(true);
    expect((await api("alice", "POST", `/v1/rules/${id}/state`, { state: "live" })).json.state).toBe("live");

    await deliver(eml({ subject: "Order 3", from: "orders@shop.test" }).raw, "alice@example.com", "orders@shop.test");
    await deliver(eml({ subject: "Hi", from: "friend@other.test" }).raw, "alice@example.com", "friend@other.test");
    expect((await messages("label:shopping")).map((m: any) => [m.subject, m.archived])).toEqual([["Order 3", true]]);
    expect((await api("alice", "GET", "/v1/threads")).json.threads.map((t: any) => t.subject)).toEqual(["Hi", "Order 2", "Order 1"]);
    expect((await api("alice", "GET", `/v1/rules/${id}`)).json.matches).toBe(2);

    const preview = await api("alice", "POST", `/v1/rules/${id}/undo?dry_run=1`, {});
    expect(preview.json).toMatchObject({ dry_run: true, reverted: { label: 1, archive: 1 } });
    await api("alice", "POST", `/v1/rules/${id}/undo`, {});
    expect((await messages("subject:\"Order 3\""))[0]).toMatchObject({ labels: [], archived: false });
  });

  it("returns a changed live rule to shadow", async () => {
    await seed();
    const id = await newRule(label("A"));
    await api("alice", "POST", `/v1/rules/${id}/review`, {});
    await api("alice", "POST", `/v1/rules/${id}/state`, { state: "live" });
    const u = await api("alice", "PATCH", `/v1/rules/${id}`, { rule: label("B") });
    expect(u.json).toMatchObject({ state: "shadow", version: 2, review: null });
    expect((await api("alice", "GET", `/v1/rules/${id}`)).json.versions.map((v: any) => v.version)).toEqual([2, 1]);
  });

  it("rejects invalid rules and keeps admin scope for admins", async () => {
    await seed();
    const mb = (await api("alice", "GET", "/v1/me")).json.mailboxes[0].id;
    const bad = await api("alice", "POST", "/v1/rules", { rule: { name: "x", match: { nope: 1 }, actions: [{ label: "a" }] }, mailbox: mb });
    expect(bad.status).toBe(422);
    expect((await api("alice", "POST", "/v1/rules", { rule: { name: "x", match: { always: true }, actions: [{ drop: true }] }, mailbox: mb })).status).toBe(422);
    expect((await api("bob", "POST", "/v1/rules", { rule: label("x"), scope: "admin" })).status).toBe(403);
    expect((await api("alice", "POST", "/v1/rules", { rule: { name: "x", match: { always: true }, actions: [{ drop: true }] }, scope: "admin" })).status).toBe(200);
    expect((await api("bob", "GET", "/v1/rules")).json.rules).toEqual([]);
  });
});

describe("irreversible actions", () => {
  it("needs every destination confirmed, then forwards", async () => {
    await seed();
    const id = await newRule({ name: "Fwd receipts", match: { subject: "receipt" }, actions: [{ forward: "Books@Accounting.test" }] });
    await api("alice", "POST", `/v1/rules/${id}/review`, {});
    const missing = await api("alice", "POST", `/v1/rules/${id}/state`, { state: "live" });
    expect(missing.status).toBe(422);
    expect(missing.json.error.missing).toEqual(["books@accounting.test"]);
    expect((await api("alice", "POST", `/v1/rules/${id}/state`, { state: "live", confirm_destinations: ["books@accounting.test"] })).json.state).toBe("live");
    await deliver(eml({ subject: "Your receipt", attachment: { filename: "r.pdf", type: "application/pdf", content: "PDF" } }).raw);
    const out = (await api("alice", "GET", "/v1/outbox")).json.outbox;
    expect(out).toMatchObject([{ to: ["books@accounting.test"], subject: "Fwd: Your receipt", status: "sent", origin: "rule" }]);
    const raw = await (await testEnv.MAIL.get(`capture/${out[0].id}.eml`))!.text();
    expect(raw).toContain("X-Loop: alice@example.com");
    expect(raw).toContain("Auto-Submitted: auto-generated");
    expect(raw).toContain('filename="r.pdf"');
  });

  it("auto-replies once per sender and never to list or automated mail", async () => {
    await seed();
    const id = await newRule({ name: "Away", match: { always: true }, actions: [{ reply: { text: "Away until Monday. Re: {{subject}}" } }] });
    await api("alice", "POST", `/v1/rules/${id}/review`, {});
    await api("alice", "POST", `/v1/rules/${id}/state`, { state: "live", confirm_destinations: ["reply"] });
    await deliver(eml({ subject: "Question" }).raw);
    await deliver(eml({ subject: "Question 2" }).raw);
    await deliver(eml({ subject: "Digest", headers: { "List-Id": "<news.list.test>" } }).raw);
    await deliver(eml({ subject: "Auto", headers: { "Auto-Submitted": "auto-generated" } }).raw);
    await deliver(eml({ subject: "Bounce", from: "mailer-daemon@sender.test" }).raw, "alice@example.com", "mailer-daemon@sender.test");
    const out = (await api("alice", "GET", "/v1/outbox")).json.outbox;
    expect(out.map((o: any) => [o.to[0], o.subject])).toEqual([["bob@sender.test", "Re: Question"]]);
    const reasons = (await api("alice", "GET", `/v1/rules/${id}/trace`)).json.traces.map((t: any) => t.actions[0].reason);
    expect(reasons).toEqual(["not replying to an automated sender", "not replying to automated mail (Auto-Submitted)", "not replying to mailing-list mail", "already replied to this sender in the last 4 days", undefined]);
  });

  it("holds an agent's request to enable a rule for the owner", async () => {
    await seed();
    const agent = { "x-localdev-agent": "1", "x-localdev-scopes": "mail:read,rules:write,rules:enable" };
    const mb = (await api("alice", "GET", "/v1/me")).json.mailboxes[0].id;
    const id = (await api("alice", "POST", "/v1/rules", { rule: label("Agent"), mailbox: mb }, agent)).json.id;
    await api("alice", "POST", `/v1/rules/${id}/review`, {}, agent);
    const held = await api("alice", "POST", `/v1/rules/${id}/state`, { state: "live" }, agent);
    expect(held.status).toBe(202);
    expect(held.json).toMatchObject({ status: "held", state: "draft" });
    expect((await api("alice", "POST", `/v1/approvals/${held.json.approval_id}`, { approve: true })).json.status).toBe("approved");
    expect((await api("alice", "GET", `/v1/rules/${id}`)).json.state).toBe("live");
  });
});

describe("dry run", () => {
  it("replays recent mail and flags hidden mail from contacts and starred mail", async () => {
    await seed();
    await testEnv.DB.prepare("INSERT INTO contacts (address, sent_count, last_sent_at) VALUES ('friend@shop.test', 3, 0)").run();
    for (let i = 0; i < 3; i++) await deliver(eml({ subject: `Deal ${i}`, from: "deals@shop.test" }).raw, "alice@example.com", "deals@shop.test");
    await deliver(eml({ subject: "From a friend", from: "friend@shop.test" }).raw, "alice@example.com", "friend@shop.test");
    await deliver(eml({ subject: "Unrelated" }).raw);
    const starred = (await messages("subject:\"Deal 0\""))[0].id;
    await api("alice", "POST", "/v1/messages/modify", { ids: [starred], star: true });
    const id = await newRule(label("Shop"));
    const d = await api("alice", "POST", `/v1/rules/${id}/dry-run`, { days: 7 });
    expect(d.json).toMatchObject({ scanned: 5, matched: 4, counts: { label: 4, archive: 4 }, flags: { starred: 1, known_contacts: 1 } });
    expect(d.json.risks.map((r: any) => r.severity)).toContain("high");
    expect(d.json.samples).toHaveLength(4);
    expect((await api("alice", "GET", `/v1/rules/${id}`)).json.dry_run.matched).toBe(4);
  });
});

describe("functions", () => {
  const code = `export async function process(msg, ctx) {
    console.log("seen", msg.subject);
    if (/invoice/i.test(msg.subject)) return { intents: [{ label: "Invoices" }, { star: true }], store: { count: (ctx.store.count ?? 0) + 1 } };
    if (/ship/i.test(msg.subject)) return [{ forward: "ops@other.test" }];
    return [];
  }`;

  it("runs in the sandbox, returns intents and keeps its store", async () => {
    await seed();
    const mb = (await api("alice", "GET", "/v1/me")).json.mailboxes[0].id;
    const fn = await api("alice", "POST", "/v1/functions", { name: "Invoices", code, mailbox: mb });
    expect(fn.json).toMatchObject({ kind: "function", state: "draft", destinations: [] });
    await api("alice", "POST", `/v1/rules/${fn.json.id}/review`, {});
    await api("alice", "POST", `/v1/rules/${fn.json.id}/state`, { state: "live" });
    await deliver(eml({ subject: "Invoice 7" }).raw);
    await deliver(eml({ subject: "Shipping notice" }).raw);
    expect((await messages("label:invoices"))[0]).toMatchObject({ subject: "Invoice 7", starred: true });
    const traces = (await api("alice", "GET", `/v1/rules/${fn.json.id}/trace`)).json.traces;
    expect(traces[0].actions[0]).toMatchObject({ applied: false, reason: "destination ops@other.test was not confirmed when the rule went live" });
    expect(traces[1].logs).toEqual(["seen Invoice 7"]);
    expect((await api("alice", "GET", `/v1/rules/${fn.json.id}`)).json.store).toEqual({ count: 1 });
    expect((await api("alice", "GET", "/v1/outbox")).json.outbox).toEqual([]);
  });

  it("has no network access", async () => {
    await seed();
    await deliver(eml({ subject: "x" }).raw);
    const m = (await messages())[0].id;
    const r = await api("alice", "POST", "/v1/functions/test", { message_id: m, code: `export async function process() { await fetch("https://example.com"); return [{ label: "net" }]; }` });
    expect(r.json.ok).toBe(false);
    expect(r.json.error).toMatch(/not permitted to access the internet/);
    const ok = await api("alice", "POST", "/v1/functions/test", { message_id: m, code });
    expect(ok.json).toMatchObject({ ok: true, intents: [] });
  });

  it("replies only when its manifest says so and the person confirmed it", async () => {
    await seed();
    const mb = (await api("alice", "GET", "/v1/me")).json.mailboxes[0].id;
    const reply = `export async function process(msg) { return [{ reply: { text: "Got it" } }]; }`;
    const fn = await api("alice", "POST", "/v1/functions", { name: "Ack", code: reply, manifest: { reply: true }, mailbox: mb });
    expect(fn.json).toMatchObject({ manifest: { reply: true }, destinations: ["reply"] });
    await api("alice", "POST", `/v1/rules/${fn.json.id}/review`, {});
    expect((await api("alice", "POST", `/v1/rules/${fn.json.id}/state`, { state: "live" })).status).toBe(422);
    expect((await api("alice", "POST", `/v1/rules/${fn.json.id}/state`, { state: "live", confirm_destinations: ["reply"] })).json.state).toBe("live");
    await deliver(eml({ subject: "Order" }).raw);
    expect((await api("alice", "GET", "/v1/outbox")).json.outbox).toMatchObject([{ subject: "Re: Order", to: ["bob@sender.test"], origin: "rule" }]);
  });

  it("checks a manifest the same way when it is created and changed", async () => {
    await seed();
    const mb = (await api("alice", "GET", "/v1/me")).json.mailboxes[0].id;
    const fn = await api("alice", "POST", "/v1/functions", { name: "Ship", code, mailbox: mb });
    for (const manifest of [{ forwards: ["ops@other.test"] }, { forward_to: "ops@other.test" }, { reply: "yes" }]) {
      expect((await api("alice", "POST", "/v1/functions", { name: "Bad", code, manifest, mailbox: mb })).json.error.code).toBe("validation_failed");
      expect((await api("alice", "PATCH", `/v1/rules/${fn.json.id}`, { manifest })).json.error.code).toBe("validation_failed");
    }
    expect((await api("alice", "PATCH", `/v1/rules/${fn.json.id}`, { manifest: { forward_to: ["Ops@Other.test"] } })).json.destinations).toEqual(["ops@other.test"]);
  });

  it("pauses a function that keeps failing", async () => {
    await seed();
    const mb = (await api("alice", "GET", "/v1/me")).json.mailboxes[0].id;
    const fn = await api("alice", "POST", "/v1/functions", { name: "Broken", code: `export async function process(msg) { throw new Error("boom"); }`, mailbox: mb });
    await api("alice", "POST", `/v1/rules/${fn.json.id}/review`, {});
    await api("alice", "POST", `/v1/rules/${fn.json.id}/state`, { state: "live" });
    for (let i = 0; i < 5; i++) await deliver(eml({ subject: `m${i}` }).raw);
    const r = (await api("alice", "GET", `/v1/rules/${fn.json.id}`)).json;
    expect(r.state).toBe("paused");
    expect(r.paused_reason).toMatch(/5 of the last 5 runs failed: .*boom/);
    expect((await messages()).length).toBe(5);
  });
});

describe("AI", () => {
  it("is off until an admin turns it on, and never saves what it drafts", async () => {
    await seed();
    const mb = (await api("alice", "GET", "/v1/me")).json.mailboxes[0].id;
    const off = await api("alice", "POST", "/v1/assist/rule", { request: "label mail from github.com as Code", mailbox: mb });
    expect(off.status).toBe(403);
    await api("alice", "PATCH", "/v1/admin/settings", { ai_features: ["assistant", "classify"] });
    const r = await api("alice", "POST", "/v1/assist/rule", { request: "label mail from github.com as Code", mailbox: mb });
    expect(r.json).toMatchObject({ valid: true, rule: { match: { from: { contains: "github.com" } }, actions: [{ label: "Code" }] } });
    expect((await api("alice", "GET", "/v1/rules")).json.rules).toEqual([]);
  });

  it("classifies mail for ai matchers", async () => {
    await seed();
    await api("alice", "PATCH", "/v1/admin/settings", { ai_features: ["classify"] });
    const id = await newRule({ name: "Newsletters", match: { ai: { category: "newsletter" } }, actions: [{ label: "News" }] });
    await api("alice", "POST", `/v1/rules/${id}/review`, {});
    await api("alice", "POST", `/v1/rules/${id}/state`, { state: "live" });
    await deliver(eml({ subject: "Weekly digest", text: "Click to unsubscribe" }).raw);
    await deliver(eml({ subject: "Dinner?" }).raw);
    expect((await messages("label:news")).map((m: any) => m.subject)).toEqual(["Weekly digest"]);
  });
});
