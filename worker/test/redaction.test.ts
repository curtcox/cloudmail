// Card-number redaction (PLAN §8): before storage, indexing, snippets, AI, export and agent reads.
import { describe, expect, it } from "vitest";
import { api, deliver, eml, seed, testEnv } from "./helpers.ts";

const CARD = "4111 1111 1111 1111";

describe("card-number redaction", () => {
  it("is off by default", async () => {
    await seed();
    await deliver(eml({ subject: "Plain", text: `my card is ${CARD}` }).raw);
    const m = (await api("alice", "GET", "/v1/messages?q=subject:Plain")).json.messages[0];
    expect((await api("alice", "GET", `/v1/messages/${m.id}`)).json.text).toContain(CARD);
  });

  it("replaces card numbers everywhere mail can be read, and drops the original", async () => {
    await seed();
    expect((await api("alice", "PATCH", "/v1/admin/settings", { redact_cards: true })).json.redact_cards).toBe(true);
    await deliver(eml({ subject: `Card ${CARD}`, text: `my card is ${CARD}, exp 12/29`, html: `<p>card <b>${CARD}</b></p>` }).raw);
    const list = (await api("alice", "GET", "/v1/messages")).json.messages;
    expect(list).toHaveLength(1);
    const m = list[0];
    expect(m.subject).toBe("Card [card ••••1111]");
    expect(m.snippet).not.toContain("4111");
    const full = (await api("alice", "GET", `/v1/messages/${m.id}`)).json;
    expect(full.text).toContain("my card is [card ••••1111], exp 12/29");
    expect(full.redacted_card_numbers).toBe(3);
    // Search finds the marker's last four, not the number.
    expect((await api("alice", "GET", "/v1/messages?q=4111111111111111")).json.messages).toHaveLength(0);
    const raw = (await api("alice", "GET", `/v1/messages/${m.id}/raw`)).json as string;
    expect(raw).toContain("X-Cloudmail-Redacted: 3 card numbers");
    expect(raw).not.toContain(CARD);
    const html = (await api("alice", "GET", `/v1/messages/${m.id}/html`)).json as string;
    expect(html).not.toContain(CARD);
    const mbox = (await api("alice", "GET", `/v1/export/mailboxes/${m.mailbox_id}`)).json as string;
    expect(mbox).not.toContain(CARD);
    expect((await testEnv.MAIL.list({ prefix: "incoming/" })).objects).toHaveLength(0);
    expect((await api("alice", "GET", `/v1/messages/${m.id}/raw?original=true`)).json.error.message).toContain("not kept");
  });

  it("keeps the original for admins signed in as people, if chosen", async () => {
    await seed();
    await api("alice", "PATCH", "/v1/admin/settings", { redact_cards: true, redact_keep_original: true });
    await deliver(eml({ subject: "Kept", text: `card ${CARD}` }).raw);
    const m = (await api("alice", "GET", "/v1/messages")).json.messages[0];
    const orig = await api("alice", "GET", `/v1/messages/${m.id}/raw?original=true`);
    expect(orig.status).toBe(200);
    expect(orig.json).toContain(CARD);
    const agent = await api("alice", "GET", `/v1/messages/${m.id}/raw?original=true`, undefined, { "x-localdev-agent": "1" });
    expect(agent.json.error.reason).toBe("human_required");
    expect((await api("alice", "GET", `/v1/messages/${m.id}`, undefined, { "x-localdev-agent": "1" })).json.text).not.toContain(CARD);
  });
});
