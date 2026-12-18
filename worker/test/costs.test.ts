import { afterEach, describe, expect, it } from "vitest";
import { snapshotCosts } from "../src/ops/costs.ts";
import { setProviderFetchForTests } from "../src/providers/http.ts";
import { dayOf } from "../src/util.ts";
import { api, deliver, eml, seed, svc, testEnv } from "./helpers.ts";

afterEach(() => setProviderFetchForTests(null));

const meter = (product: string, qty: number, dim = "none", id = "") => testEnv.DB.prepare("INSERT INTO meters (day, product, dim_kind, dim_id, qty) VALUES (?, ?, ?, ?, ?) ON CONFLICT (day, product, dim_kind, dim_id) DO UPDATE SET qty = qty + excluded.qty").bind(dayOf(Date.now()), product, dim, id, qty).run();

describe("costs", () => {
  it("meters real work and models cost above the included amounts", async () => {
    await seed();
    await deliver(eml().raw);
    await api("alice", "POST", "/v1/send", { to: ["a@other.test", "b@other.test"], text: "x", undo_seconds: 0 });
    const c = (await api("alice", "GET", "/v1/admin/costs")).json;
    const p = (k: string) => c.modelled.products.find((x: any) => x.meter === k);
    expect(p("email.sends").qty).toBe(2);
    expect(p("d1.rows_written").qty).toBeGreaterThan(0);
    expect(p("r2.class_a").qty).toBeGreaterThan(0);
    expect(c.modelled.total_usd).toBe(5);
    expect(c.per_1000.messages).toEqual({ received: 1, sent: 2 });
    expect(c.billed).toBeNull();

    await meter("email.sends", 13_000);
    await meter("email.sends", 13_000, "address", "alice@example.com");
    const c2 = (await api("alice", "GET", "/v1/admin/costs")).json;
    expect(c2.modelled.total_usd).toBeCloseTo(5 + (13_002 - 3000) * 0.00035, 6);
    expect(c2.top_drivers_week[0]).toMatchObject({ kind: "address", id: "alice@example.com" });
    const usage = (await api("alice", "GET", "/v1/admin/usage?by=address")).json;
    expect(usage.rows[0].key).toBe("alice@example.com");
    expect((await api("bob", "GET", "/v1/admin/costs")).status).toBe(403);
  });

  it("caps optional spend at the budget and keeps a send reserve", async () => {
    await seed();
    await api("alice", "PATCH", "/v1/admin/settings", { ai_features: ["assistant"] });
    const calls: string[] = [];
    setProviderFetchForTests(async (url) => { calls.push(url); return new Response("ok"); });
    await api("alice", "POST", "/v1/webhooks", { url: "https://hooks.example.org/b", events: ["budget.warning"] });
    const b = await api("alice", "PUT", "/v1/admin/budget", { monthly_usd: 6, warn_at: 0.9, reserve_sends_per_day: 1 });
    expect(b.json.status).toMatchObject({ state: "ok", used_usd: 5 });
    await meter("email.sends", 3000 + 2900); // about $1.02 over the allowance
    const st = (await api("alice", "GET", "/v1/admin/costs")).json.budget;
    expect(st.state).toBe("capped");
    const mb = (await api("alice", "GET", "/v1/me")).json.mailboxes[0].id;
    const ai = await api("alice", "POST", "/v1/assist/rule", { request: "label mail from x.test as X", mailbox: mb });
    expect(ai.status).toBe(402);
    expect(ai.json.error.code).toBe("budget_exceeded");
    expect(calls).toEqual(["https://hooks.example.org/b"]);
    // The reserve is checked against today's sends, which the meter above already exceeds.
    const send = await api("alice", "POST", "/v1/send", { to: ["a@other.test"], text: "x", undo_seconds: 0 });
    expect(send.json.error.reason).toBe("budget_reserve");
    // Receiving never stops.
    expect((await deliver(eml().raw)).rejected).toBeNull();
  });

  it("snapshots billed usage and flags gaps against the model", async () => {
    await seed();
    setProviderFetchForTests(async (url) => {
      if (url.includes("/billable-usage")) return Response.json({ success: true, result: [
        { product: "Workers Paid", metric: "subscription", quantity: 1, cumulated_cost: 5 },
        { product: "Email Sending", metric: "emails", quantity: 9000, cumulated_cost: 2.1 },
      ] });
      if (url.endsWith("/graphql")) return Response.json({ data: { viewer: { accounts: [{ emailSendingAdaptiveGroups: [{ count: 7, dimensions: { date: dayOf(Date.now()), status: "delivered" } }] }] } } });
      return new Response("not found", { status: 404 });
    });
    const s = { ...svc(), env: { ...testEnv, CF_API_TOKEN: "t", CF_ACCOUNT_ID: "acct" } };
    expect(await snapshotCosts(s)).toEqual({ billable: 2, analytics: 1 });
    const c = (await api("alice", "GET", "/v1/admin/costs")).json;
    expect(c.billed.total_usd).toBeCloseTo(7.1);
    expect(c.reconciliation.find((r: any) => r.product === "email_sending")).toMatchObject({ billed_usd: 2.1, modelled_usd: 0, flagged: true });
    expect(c.reconciliation.find((r: any) => r.product === "workers")).toMatchObject({ billed_usd: 5, flagged: false });
    expect((await api("alice", "POST", "/v1/admin/costs/refresh", {})).json.error.code).toBe("not_configured");
  });
});
