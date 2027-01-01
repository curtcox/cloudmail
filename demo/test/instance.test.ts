import { beforeAll, describe, expect, it } from "vitest";
import type { AgentStep, Host, Instance, Snapshot, StoredObject } from "../src/contract.ts";
import { startInstance } from "../src/cloud/index.ts";

const dataUrl = (js: string) => `data:text/javascript;base64,${Buffer.from(js).toString("base64")}`;

/** Storage in memory, and functions run by Node instead of a sandboxed frame. */
function testHost() {
  const objects = new Map<string, StoredObject>();
  let snapshot: Snapshot | null = null;
  const host: Host = {
    async runSandboxed({ harness, user }, body) {
      const log = { ...console };
      try {
        const m = await import(/* @vite-ignore */ dataUrl(harness.replace("./user.js", dataUrl(user)))) as { default: { fetch(r: Request): Promise<Response> } };
        return await (await m.default.fetch(new Request("https://function.invalid/", { method: "POST", body }))).text();
      } finally { Object.assign(console, log); }
    },
    storage: {
      load: async (version) => (snapshot?.version === version ? { snapshot, objects: new Map(objects) } : null),
      save: async (s) => { snapshot = structuredClone(s); },
      putObject: (k, o) => void objects.set(k, o),
      deleteObject: (k) => void objects.delete(k),
      clear: async () => { snapshot = null; objects.clear(); },
    },
  };
  return host;
}

const host = testHost();
let demo: Instance;
beforeAll(async () => { demo = await startInstance(host, () => undefined); });

async function api<T = any>(method: string, path: string, body?: unknown): Promise<T> {
  const r = await demo.transport(path, { method, headers: { "x-requested-with": "cloudmail", ...(body ? { "content-type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return await r.json() as T;
}
const until = async <T>(f: () => Promise<T | undefined | false> | T | undefined | false): Promise<T> => {
  for (let i = 0; i < 100; i++) { const v = await f(); if (v) return v; await new Promise((r) => setTimeout(r, 100)); }
  throw new Error("timed out");
};

describe("the demo instance", () => {
  it("opens signed in as the owner, with the sample mail in place", async () => {
    const me = await api("GET", "/v1/me");
    expect(me).toMatchObject({ name: "Avery Quinn", role: "owner" });
    expect(me.mailboxes.map((m: { name: string }) => m.name)).toEqual(["Avery", "Support", "Billing"]);
    const inbox = await api("GET", "/v1/threads?limit=100");
    expect(inbox.threads.length).toBeGreaterThan(15);
    expect(inbox.threads.filter((t: { unread: number }) => t.unread).length).toBeGreaterThan(4);
    for (const t of inbox.threads) expect(t.last_at).toBeLessThanOrEqual(Date.now());
  });

  it("has run its rules, function, filters and limits", async () => {
    const { rules } = await api("GET", "/v1/rules");
    expect(rules.map((r: { name: string; state: string }) => [r.name, r.state]).sort()).toMatchSnapshot();
    const order = rules.find((r: { name: string }) => r.name === "Order lookup");
    const { traces } = await api("GET", `/v1/rules/${order.id}/trace`);
    expect(traces.some((t: { matched: boolean; error: string | null }) => t.matched && !t.error)).toBe(true);
    expect((await api("GET", "/v1/messages?q=label:Newsletters")).messages.length).toBeGreaterThan(0);
    expect((await api("GET", "/v1/messages?q=label:Quarantine%20in:anywhere")).messages.length).toBe(1);
    expect((await api("GET", "/v1/messages?q=label:Suspicious")).messages.length).toBe(0); // in Jordan's mailbox
    const card = await api("GET", "/v1/messages?q=deposit");
    expect(JSON.stringify(card)).not.toContain("4111 1111");
    expect((await api("GET", "/v1/admin/suppressions")).suppressions).toHaveLength(1);
  });

  it("answers every admin view", async () => {
    for (const p of ["users", "domains", "mailboxes", "addresses", "settings", "filters", "rates?hours=720", "limits", "suppressions", "audit", "costs", "usage?by=product", "integrations/subetha"]) {
      expect(await api("GET", `/v1/admin/${p}`), p).not.toHaveProperty("error");
    }
    const { domains } = await api("GET", "/v1/admin/domains");
    expect(domains.map((d: { name: string; sending_status: string }) => [d.name, d.sending_status])).toEqual([["example.com", "ready"], ["example.net", "not_onboarded"]]);
  });

  it("holds what the agent may not do alone, and sends it once approved", async () => {
    const { approvals } = await api("GET", "/v1/approvals");
    expect(approvals.map((a: { kind: string }) => a.kind).sort()).toEqual(["rule_enable", "send"]);
    const send = approvals.find((a: { kind: string }) => a.kind === "send");
    await api("POST", `/v1/approvals/${send.id}`, { approve: true });
    const delivery = await until(() => demo.deliveries().find((d) => d.kind === "mail" && d.text.includes("Front desk")));
    expect(delivery.messageId).toBeTruthy();
  });

  it("stops the agent once its credential is revoked", async () => {
    demo.setAgentRevoked(true);
    const steps: AgentStep[] = [];
    await demo.runAgent("rule", (s) => steps.push(s));
    demo.setAgentRevoked(false);
    expect(steps.at(-1)).toMatchObject({ ok: false });
    expect(steps.at(-1)!.result).toMatch(/revoked/);
  });

  it("delivers mail from outside, or refuses it as the receiving server would", async () => {
    const mail = { from: "New Person <new@person.test>", subject: "Hello from outside", text: "Hi" };
    expect(await demo.deliver({ ...mail, to: "support@example.com" })).toEqual({ accepted: true });
    await until(async () => (await api("GET", "/v1/messages?q=subject:outside")).messages.length);
    expect(await demo.deliver({ ...mail, to: "nobody-here@example.com" })).toMatchObject({ accepted: false, reason: expect.stringContaining("No such recipient") });
    expect(await demo.deliver({ ...mail, from: "x@mega-prizes.test", to: "support@example.com" })).toMatchObject({ accepted: false, reason: expect.stringContaining("policy") });
  });

  it("sends, and hears back from the other side", async () => {
    await api("POST", "/v1/send", { to: ["friend@faraway.test"], subject: "Round trip", text: "Are you there?", undo_seconds: 0 });
    await until(() => demo.deliveries().some((d) => d.to === "friend@faraway.test"));
    const reply = await until(async () => (await api("GET", "/v1/messages?q=from:friend@faraway.test")).messages[0]);
    expect((await api("GET", `/v1/threads/${reply.thread_id}`)).messages).toHaveLength(2);
  });

  it("suppresses an address that bounced", async () => {
    await api("POST", "/v1/send", { to: ["bounce@faraway.test"], subject: "Anyone?", text: "Hello", undo_seconds: 0 });
    await until(async () => (await api("GET", "/v1/admin/suppressions")).suppressions.some((s: { address: string }) => s.address === "bounce@faraway.test"));
    expect(await api("POST", "/v1/send", { to: ["bounce@faraway.test"], subject: "Again", text: "Hello", undo_seconds: 0 })).toMatchObject({ error: { code: "suppressed" } });
  });

  it("drafts a rule from plain words", async () => {
    const r = await api("POST", "/v1/assist/rule", { request: "label mail from northgate.test as Suppliers and star it" });
    expect(r).toMatchObject({ valid: true, rule: { actions: [{ label: "Suppliers" }, { star: true }] } });
  });

  it("signs in as someone else, and only lets in strangers with an invite", async () => {
    await demo.signIn("acct_sam");
    expect(await api("GET", "/v1/me")).toMatchObject({ name: "Sam Rivera", role: "member" });
    expect(await api("GET", "/v1/admin/costs")).toMatchObject({ error: { code: "forbidden" } });
    await expect(demo.signIn("acct_stranger")).rejects.toThrow(/not a member/);
    await demo.signIn("acct_avery");
    const { url } = await api("POST", "/v1/admin/invites", { role: "member", name: "Robin" });
    await demo.signIn("acct_stranger", url.split("/").pop());
    expect(await api("GET", "/v1/me")).toMatchObject({ name: "Robin", role: "member" });
    await demo.signOut();
    expect((await demo.transport("/v1/me")).status).toBe(401);
    await demo.signIn("acct_avery");
  });

  it("comes back as it was left, and starts over when reset", async () => {
    await api("POST", "/v1/labels", { name: "Kept" });
    await demo.save();
    const again = await startInstance(host, () => { throw new Error("seeded again"); });
    const labels = async (d: Instance) => (await (await d.transport("/v1/labels")).json() as { labels: { name: string }[] }).labels.map((l) => l.name);
    expect(await labels(again)).toContain("Kept");
    await again.reset();
    expect(await labels(await startInstance(host, () => undefined))).not.toContain("Kept");
  });
});
