// The Cloudflare API adapter (PLAN §8, §9, PRINCIPLES §3.3.2): zones, Email Routing, billable usage
// and email analytics. Everything Cloudflare-specific outside the Worker runtime lives here.
import type { Env } from "../env.ts";
import { providerFetch } from "./http.ts";

export interface CloudflareApi {
  zoneIdFor(name: string): Promise<string | null>;
  enableRouting(zoneId: string): Promise<void>;
  routingStatus(zoneId: string): Promise<{ enabled: boolean; status: string }>;
  setCatchAllToWorker(zoneId: string, worker: string): Promise<void>;
  billableUsage(from: string, to: string): Promise<BillableLine[]>;
  emailSendingCounts(fromDay: string, toDay: string): Promise<{ day: string; status: string; count: number }[]>;
}

export interface BillableLine { product: string; metric: string; quantity: number; cost: number; currency: string; day?: string; raw: unknown }

class CfError extends Error {}

export function cloudflareApi(env: Env): CloudflareApi | null {
  if (!env.CF_API_TOKEN || !env.CF_ACCOUNT_ID) return null;
  const base = (env.CF_API_BASE ?? "https://api.cloudflare.com/client/v4").replace(/\/$/, "");
  const account = env.CF_ACCOUNT_ID;
  async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const r = await providerFetch(`${base}${path}`, { method, headers: { authorization: `Bearer ${env.CF_API_TOKEN}`, "content-type": "application/json" }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    const j = (await r.json().catch(() => ({}))) as { success?: boolean; result?: T; errors?: { code: number; message: string }[] };
    if (!r.ok || j.success === false) throw new CfError(j.errors?.map((e) => `${e.code} ${e.message}`).join("; ") || `HTTP ${r.status}`);
    return j.result as T;
  }
  return {
    async zoneIdFor(name) {
      // The zone may be a parent of the mail domain (mail.example.com on example.com).
      const labels = name.split(".");
      for (let i = 0; i < labels.length - 1; i++) {
        const z = await call<{ id: string }[]>("GET", `/zones?name=${encodeURIComponent(labels.slice(i).join("."))}&account.id=${account}`);
        if (z[0]) return z[0].id;
      }
      return null;
    },
    async enableRouting(zoneId) { await call("POST", `/zones/${zoneId}/email/routing/enable`, {}); },
    async routingStatus(zoneId) {
      const s = await call<{ enabled?: boolean; status?: string }>("GET", `/zones/${zoneId}/email/routing`);
      return { enabled: !!s.enabled, status: s.status ?? "unknown" };
    },
    async setCatchAllToWorker(zoneId, worker) {
      await call("PUT", `/zones/${zoneId}/email/routing/rules/catch_all`, { name: "cloudmail", enabled: true, matchers: [{ type: "all" }], actions: [{ type: "worker", value: [worker] }] });
    },
    async billableUsage(from, to) {
      const rows = await call<Record<string, unknown>[]>("GET", `/accounts/${account}/billable-usage?from=${from}&to=${to}`);
      return (Array.isArray(rows) ? rows : []).map((r) => normalizeBillable(r));
    },
    async emailSendingCounts(fromDay, toDay) {
      const query = `query($account: String!, $from: Date!, $to: Date!) { viewer { accounts(filter: { accountTag: $account }) { emailSendingAdaptiveGroups(limit: 10000, filter: { date_geq: $from, date_leq: $to }) { count dimensions { date status } } } } }`;
      const r = await providerFetch(`${base}/graphql`, { method: "POST", headers: { authorization: `Bearer ${env.CF_API_TOKEN}`, "content-type": "application/json" }, body: JSON.stringify({ query, variables: { account, from: fromDay, to: toDay } }) });
      const j = (await r.json().catch(() => ({}))) as { data?: { viewer?: { accounts?: { emailSendingAdaptiveGroups?: { count: number; dimensions: { date: string; status: string } }[] }[] } }; errors?: { message: string }[] };
      if (j.errors?.length) throw new CfError(j.errors.map((e) => e.message).join("; "));
      return (j.data?.viewer?.accounts?.[0]?.emailSendingAdaptiveGroups ?? []).map((g) => ({ day: g.dimensions.date, status: g.dimensions.status, count: g.count }));
    },
  };
}

/** Billable Usage rows vary by product; keep the fields we need and the rest as raw. */
export function normalizeBillable(r: Record<string, unknown>): BillableLine {
  const s = (k: string) => (typeof r[k] === "string" ? (r[k] as string) : "");
  const n = (...ks: string[]) => { for (const k of ks) { const v = r[k]; if (typeof v === "number") return v; if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) return Number(v); } return 0; };
  return {
    product: s("product") || s("product_name") || s("service") || "unknown",
    metric: s("metric") || s("metric_name") || s("unit") || s("usage_type") || "",
    quantity: n("quantity", "usage", "billable_quantity", "cumulated_quantity"),
    cost: n("cumulated_cost", "cost", "amount", "total_cost"),
    currency: s("currency") || s("billing_currency") || "USD",
    day: s("date") || s("day") || s("period_start") || undefined,
    raw: r,
  };
}
