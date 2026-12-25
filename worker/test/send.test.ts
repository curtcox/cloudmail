import { describe, expect, it } from "vitest";
import { api, deliver, eml, seed, svc, testEnv } from "./helpers.ts";
import { processOutbound } from "../src/send.ts";
import { handleSendEvent } from "../src/outbound.ts";
import { sendEvent } from "./send-events.ts";

const captured = async (outboxId: string) => (await testEnv.MAIL.get(`capture/${outboxId}.eml`))?.text();

describe("sending", () => {
  it("sends a new message, files it under sent and remembers the contact", async () => {
    await seed();
    const r = await api("alice", "POST", "/v1/send", { to: ["Carol <carol@other.test>"], subject: "Hi Carol", text: "Hello!", undo_seconds: 0 });
    expect(r.status).toBe(200);
    expect(r.json.status).toBe("queued");
    const raw = await captured(r.json.id);
    expect(raw).toContain("To: Carol <carol@other.test>");
    expect(raw).toContain("From: alice@example.com");
    const out = (await api("alice", "GET", "/v1/outbox")).json.outbox[0];
    expect(out).toMatchObject({ status: "sent", to: ["carol@other.test"], subject: "Hi Carol" });
    expect((await api("alice", "GET", "/v1/messages?q=in:sent")).json.messages[0]).toMatchObject({ subject: "Hi Carol", direction: "out", status: "sent" });
    expect((await api("alice", "GET", "/v1/contacts")).json.contacts[0]).toMatchObject({ address: "carol@other.test", sent_count: 1 });
  });

  it("holds a send for the undo window and can cancel it back to a draft", async () => {
    await seed();
    const r = await api("alice", "POST", "/v1/send", { to: ["carol@other.test"], subject: "Oops", text: "Draft text", undo_seconds: 10 });
    expect(r.json.send_after).toBeGreaterThan(Date.now());
    const c = await api("alice", "POST", `/v1/outbox/${r.json.id}/cancel`, {});
    expect(c.json.ok).toBe(true);
    const draft = await api("alice", "GET", `/v1/drafts/${c.json.draft_id}`);
    expect(draft.json).toMatchObject({ subject: "Oops", to: ["carol@other.test"] });
    expect(draft.json.text).toContain("Draft text");
    expect((await api("alice", "GET", "/v1/messages?q=in:sent")).json.messages).toEqual([]);
    await processOutbound(svc(), { kind: "send", outboxId: r.json.id });
    expect(await captured(r.json.id)).toBeUndefined();
  });

  it("threads replies with In-Reply-To and References", async () => {
    await seed();
    const m = eml({ subject: "Question", messageId: "q1@sender.test" });
    await deliver(m.raw);
    const orig = (await api("alice", "GET", "/v1/messages")).json.messages[0];
    const r = await api("alice", "POST", "/v1/send", { in_reply_to: orig.id, to: ["bob@sender.test"], subject: "Re: Question", text: "Answer", undo_seconds: 0 });
    expect(r.json.thread_id).toBe(orig.thread_id);
    const raw = await captured(r.json.id);
    expect(raw).toContain("In-Reply-To: <q1@sender.test>");
    expect(raw).toContain("References: <q1@sender.test>");
    const thread = await api("alice", "GET", `/v1/threads/${orig.thread_id}`);
    expect(thread.json.messages.map((x: any) => x.direction)).toEqual(["in", "out"]);
  });

  it("holds an agent's first message to a new recipient until approved", async () => {
    await seed();
    const agent = { "x-localdev-agent": "1" };
    const r = await api("alice", "POST", "/v1/send", { to: ["stranger@other.test"], subject: "From the agent", text: "hi" }, agent);
    expect(r.status).toBe(202);
    expect(r.json).toMatchObject({ status: "held", hold_reason: "first message to stranger@other.test" });
    expect(await captured(r.json.id)).toBeUndefined();
    const ap = (await api("alice", "GET", "/v1/approvals")).json.approvals;
    expect(ap).toHaveLength(1);
    expect((await api("alice", "POST", `/v1/approvals/${ap[0].id}`, { approve: true }, agent)).status).toBe(403);
    expect((await api("alice", "POST", `/v1/approvals/${ap[0].id}`, { approve: true })).json.status).toBe("approved");
    expect(await captured(r.json.id)).toContain("From the agent");
    // Now a known contact: the next agent send goes straight out.
    const again = await api("alice", "POST", "/v1/send", { to: ["stranger@other.test"], subject: "Again", text: "hi" }, agent);
    expect(again.json.status).toBe("queued");
  });

  it("reports what a dry run would do without sending", async () => {
    await seed();
    const r = await api("alice", "POST", "/v1/send?dry_run=1", { to: ["x@other.test"], subject: "Test", text: "t" }, { "x-localdev-agent": "1" });
    expect(r.json).toMatchObject({ dry_run: true, would_hold: true, from: "alice@example.com", recipients: ["x@other.test"] });
    expect((await api("alice", "GET", "/v1/outbox")).json.outbox).toEqual([]);
  });

  it("refuses suppressed recipients, unknown from-addresses and too many recipients", async () => {
    await seed();
    await testEnv.DB.prepare("INSERT INTO suppressions (id, address, reason, created_at) VALUES ('sp_1', 'gone@other.test', 'hard_bounce', ?)").bind(Date.now()).run();
    const s = await api("alice", "POST", "/v1/send", { to: ["gone@other.test"], text: "x" });
    expect(s.status).toBe(409);
    expect(s.json.error).toMatchObject({ code: "suppressed", recipients: ["gone@other.test"] });
    expect((await api("alice", "POST", "/v1/send", { from: "ceo@example.com", to: ["a@other.test"], text: "x" })).status).toBe(422);
    const many = Array.from({ length: 51 }, (_, i) => `r${i}@other.test`);
    expect((await api("alice", "POST", "/v1/send", { to: many, text: "x" })).status).toBe(422);
  });

  it("enforces outbound throttles", async () => {
    // Limiter state lives in Durable Objects that outlast a test, so this test uses its own address.
    await seed("alice", "throttled@example.com");
    await testEnv.DB.prepare("INSERT INTO limits (id, level, key, direction, per_minute, per_day, updated_at) VALUES ('outbound:address:throttled@example.com', 'address', 'throttled@example.com', 'outbound', 1, 100, 0)").run();
    expect((await api("alice", "POST", "/v1/send", { to: ["a@other.test"], text: "1", undo_seconds: 0 })).status).toBe(200);
    const second = await api("alice", "POST", "/v1/send", { to: ["a@other.test"], text: "2", undo_seconds: 0 });
    expect(second.status).toBe(429);
    expect(second.json.error.level).toBe("address");
  });

  it("returns the same result for a repeated Idempotency-Key", async () => {
    await seed();
    const h = { "idempotency-key": "abc-123" };
    const a = await api("alice", "POST", "/v1/send", { to: ["a@other.test"], text: "once", undo_seconds: 0 }, h);
    const b = await api("alice", "POST", "/v1/send", { to: ["a@other.test"], text: "once", undo_seconds: 0 }, h);
    expect(b.json.id).toBe(a.json.id);
    expect((await api("alice", "GET", "/v1/outbox")).json.outbox).toHaveLength(1);
  });

  it("marks permanent provider failures as failed", async () => {
    await seed();
    const r = await api("alice", "POST", "/v1/send", { to: ["x@fail.test"], text: "x", undo_seconds: 0 });
    const out = (await api("alice", "GET", "/v1/outbox")).json.outbox.find((o: any) => o.id === r.json.id);
    expect(out.status).toBe("failed");
    expect(out.last_error).toContain("E_RECIPIENT_REJECTED");
  });

  it("suppresses bounced recipients and pauses an address with a bad bounce rate", async () => {
    await seed();
    const ids: string[] = [];
    for (let i = 0; i < 20; i++) {
      await testEnv.DB.prepare("INSERT INTO contacts (address, sent_count, last_sent_at) VALUES (?, 1, 0)").bind(`r${i}@other.test`).run();
      const r = await api("alice", "POST", "/v1/send", { to: [`r${i}@other.test`], text: "x", undo_seconds: 0 });
      ids.push(r.json.id);
    }
    for (let i = 0; i < 2; i++) await handleSendEvent(svc(), { type: "bounce", bounceType: "hard", messageId: `capture-${ids[i]}`, recipient: `r${i}@other.test` });
    expect((await api("alice", "GET", "/v1/admin/suppressions")).json.suppressions.map((s: any) => s.address).sort()).toEqual(["r0@other.test", "r1@other.test"]);
    const blocked = await api("alice", "POST", "/v1/send", { to: ["new@other.test"], text: "x" });
    expect(blocked.status).toBe(403);
    expect(blocked.json.error.reason).toBe("sender_paused");
  });

  describe("Cloudflare's published event envelope", () => {
    const sent = async (to: string) => (await api("alice", "POST", "/v1/send", { to: [to], subject: "Private subject", text: "x", undo_seconds: 0 })).json.id as string;
    const handle = (short: Parameters<typeof sendEvent>[0], id: string, recipient: string, payload = {}) => handleSendEvent(svc(), sendEvent(short, { messageId: `capture-${id}`, recipient, ...payload }));
    const events = async () => (await testEnv.DB.prepare("SELECT outbox_id, recipient, from_addr, type, detail_json FROM send_events ORDER BY id").all<any>()).results;
    const suppressions = async () => (await testEnv.DB.prepare("SELECT address, reason, source, expires_at - created_at AS ms FROM suppressions ORDER BY address").all<any>()).results;
    const DAY = 86_400_000;

    it.each([
      ["delivered", {}, "delivered", []],
      ["deferred", {}, "deferred", []],
      ["failed", {}, "failed", []],
      ["rejected", {}, "rejected", []],
      ["bounced", {}, "hard_bounce", [{ address: "carol@other.test", reason: "hard_bounce", source: "alice@example.com", ms: 7 * DAY }]],
      ["bounced", { bounce: { type: "soft", classification: "temporary_failure", reason: "mailbox full" } }, "soft_bounce", [{ address: "carol@other.test", reason: "soft_bounce", source: "alice@example.com", ms: DAY }]],
      ["complained", {}, "complaint", [{ address: "carol@other.test", reason: "complaint", source: "alice@example.com", ms: null }]],
    ] as const)("records message.%s %j as %s", async (short, payload, type, suppressed) => {
      await seed();
      const id = await sent("carol@other.test");
      await handle(short, id, "Carol@other.test", payload);
      const [event] = await events();
      expect(event).toMatchObject({ outbox_id: id, recipient: "carol@other.test", from_addr: "alice@example.com", type });
      expect(event.detail_json).not.toContain("subject");
      expect(await suppressions()).toEqual(suppressed);
    });

    it("ignores event types it does not know", async () => {
      await seed();
      for (const type of ["cf.email.sending.message.opened", "cf.email.sending.message.constructor"]) await handleSendEvent(svc(), { ...sendEvent("delivered"), type });
      expect(await events()).toEqual([]);
    });

    it("counts a repeated event once towards the bounce rate", async () => {
      await seed();
      const now = Date.now();
      await testEnv.DB.batch(Array.from({ length: 20 }, (_, i) => testEnv.DB.prepare("INSERT INTO contacts (address, sent_count, last_sent_at) VALUES (?, 1, ?)").bind(`r${i}@other.test`, now)));
      const ids: string[] = [];
      for (let i = 0; i < 20; i++) ids.push(await sent(`r${i}@other.test`));
      const paused = async () => (await testEnv.DB.prepare("SELECT key FROM paused").all()).results;
      for (let i = 0; i < 3; i++) await handle("bounced", ids[0]!, "r0@other.test");
      expect(await paused()).toEqual([]);
      await handle("bounced", ids[1]!, "r1@other.test");
      expect(await paused()).toEqual([{ key: "address:alice@example.com" }]);
    });
  });

  it("keeps drafts per person", async () => {
    await seed();
    const d = await api("alice", "POST", "/v1/drafts", { to: ["a@other.test"], subject: "Draft 1", text: "..." });
    const u = await api("alice", "POST", "/v1/drafts", { id: d.json.id, subject: "Draft 1b" });
    expect(u.json).toMatchObject({ subject: "Draft 1b", to: ["a@other.test"] });
    expect((await api("alice", "GET", "/v1/drafts")).json.drafts).toHaveLength(1);
    expect((await api("bob", "GET", `/v1/drafts/${d.json.id}`)).status).toBe(404);
    const sent = await api("alice", "POST", "/v1/send", { draft_id: d.json.id, undo_seconds: 0 });
    expect(sent.json.status).toBe("queued");
    expect((await api("alice", "GET", "/v1/drafts")).json.drafts).toHaveLength(0);
  });
});
