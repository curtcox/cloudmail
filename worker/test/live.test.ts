import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { BASE, deliver, eml, seed } from "./helpers.ts";

describe("live updates", () => {
  it("upgrades /v1/live to a WebSocket and pushes new mail", async () => {
    const { mailbox } = await seed();
    const r = await SELF.fetch(`${BASE}/v1/live?mailbox=${mailbox}`, { headers: { authorization: "LocalDev alice", upgrade: "websocket" } });
    expect(r.status).toBe(101);
    const ws = r.webSocket!;
    ws.accept();
    const got = new Promise<any>((resolve) => ws.addEventListener("message", (e) => { const m = JSON.parse(e.data as string); if (m.type !== "hello") resolve(m); }));
    await deliver(eml({ subject: "Live one" }).raw);
    const event = await Promise.race([got, new Promise((_, no) => setTimeout(() => no(new Error("no event")), 3000))]);
    expect(event).toMatchObject({ type: "message.received" });
    ws.close();
  });

  it("refuses a mailbox the caller can't read", async () => {
    const { mailbox } = await seed();
    const r = await SELF.fetch(`${BASE}/v1/live?mailbox=${mailbox}`, { headers: { authorization: "LocalDev bob", upgrade: "websocket" } });
    expect(r.status).toBe(404);
  });
});
