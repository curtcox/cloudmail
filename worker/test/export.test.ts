import { SELF } from "cloudflare:test";
import { OPERATIONS } from "@cloudmail/spec";
import { describe, expect, it } from "vitest";
import { HANDLERS } from "../src/ops/index.ts";
import { mboxEntry } from "../src/ops/export.ts";
import { api, BASE, deliver, eml, seed } from "./helpers.ts";

describe("export", () => {
  it("every operation in the spec has a handler", () => {
    expect(Object.keys(HANDLERS).sort()).toEqual(OPERATIONS.map((o) => o.name).sort());
  });

  it("quotes From lines the mboxrd way", () => {
    const e = mboxEntry("a@b.test", Date.UTC(2026, 11, 18, 9, 5, 7), "Subject: x\r\n\r\nFrom here\r\n>From there\r\nok", { "X-Cloudmail-Labels": "A,B" });
    expect(e).toBe("From a@b.test Fri Dec 18 09:05:07 2026\nX-Cloudmail-Labels: A,B\nSubject: x\n\n>From here\n>>From there\nok\n\n");
  });

  it("exports the account as JSON and each mailbox as mboxrd", async () => {
    const { mailbox } = await seed();
    await deliver(eml({ subject: "Keep me", text: "line one\nFrom the start\n>From quoted" }).raw);
    const id = (await api("alice", "GET", "/v1/messages")).json.messages[0].id;
    await api("alice", "POST", "/v1/messages/modify", { ids: [id], add_labels: ["Saved"], star: true });
    await api("alice", "POST", "/v1/send", { to: ["a@other.test"], subject: "Out", text: "x", undo_seconds: 0 });
    const j = (await api("alice", "GET", "/v1/export")).json;
    expect(j.format).toBe("cloudmail-export/1");
    expect(j.mailboxes[0]).toMatchObject({ id: mailbox, messages: 2, mbox_url: `${BASE}/v1/export/mailboxes/${mailbox}` });
    expect(j.settings).toBeDefined();
    expect(JSON.stringify(j)).not.toContain("instance_secret");
    const r = await SELF.fetch(`${BASE}/v1/export/mailboxes/${mailbox}`, { headers: { authorization: "LocalDev alice" } });
    expect(r.headers.get("content-type")).toBe("application/mbox");
    const mbox = await r.text();
    expect(mbox.match(/^From \S+ \w{3} \w{3} [ \d]\d \d\d:\d\d:\d\d \d{4}$/gm)).toHaveLength(2);
    expect(mbox).toContain("X-Cloudmail-Labels: Saved");
    expect(mbox).toContain("X-Cloudmail-Flags: unread,starred");
    expect(mbox).toContain("X-Cloudmail-Flags: sent");
    expect((await api("bob", "GET", `/v1/export/mailboxes/${mailbox}`)).status).toBe(404);
  });
});
