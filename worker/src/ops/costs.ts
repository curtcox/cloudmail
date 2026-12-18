// Cloudflare cost views (PLAN §9): modelled vs billed, projections, attribution, budget.
import { audit } from "../audit.ts";
import { budgetStatus } from "../budget.ts";
import { COST_MODEL, marginalUsd, modelMonth, monthBounds } from "../costs.ts";
import type { Svc } from "../db.ts";
import { ApiError } from "../errors.ts";
import { cloudflareApi } from "../providers/cloudflare.ts";
import { getSettings, putSettings } from "../settings.ts";
import { dayOf, monthOf } from "../util.ts";
import type { Handlers } from "./types.ts";

/** Map Billable Usage product names onto costs.yaml products. */
export function productKey(name: string): string {
  const n = name.toLowerCase();
  if (n.includes("durable")) return "durable_objects";
  if (n.includes("d1")) return "d1";
  if (n.includes("r2")) return "r2";
  if (n.includes("queue")) return "queues";
  if (n.includes("workers ai") || n.includes("neuron")) return "workers_ai";
  if (n.includes("email")) return "email_sending";
  if (n.includes("worker")) return "workers";
  return n.replace(/[^a-z0-9]+/g, "_");
}

/** Fetch Cloudflare's billed usage and email analytics into cost_snapshots. */
export async function snapshotCosts(svc: Svc): Promise<{ billable: number; analytics: number }> {
  const cf = cloudflareApi(svc.env);
  if (!cf) throw new ApiError("not_configured", "set the CF_ACCOUNT_ID variable and the CF_API_TOKEN secret (Billing Read, Account Analytics Read) to fetch Cloudflare's figures");
  const month = monthOf(svc.now);
  const b = monthBounds(month);
  const today = dayOf(svc.now);
  const lines = await cf.billableUsage(b.first, today);
  const byProduct = new Map<string, { qty: number; cost: number; lines: unknown[] }>();
  for (const l of lines) {
    const k = productKey(l.product);
    const e = byProduct.get(k) ?? { qty: 0, cost: 0, lines: [] };
    e.qty += l.quantity; e.cost += l.cost; if (e.lines.length < 20) e.lines.push({ product: l.product, metric: l.metric, quantity: l.quantity, cost: l.cost });
    byProduct.set(k, e);
  }
  const stmts: [string, (string | number)[]][] = [["DELETE FROM cost_snapshots WHERE day = ? AND source = 'billable_usage'", [month]]];
  for (const [k, e] of byProduct) stmts.push(["INSERT INTO cost_snapshots (day, product, source, qty, cost_usd, detail_json, fetched_at) VALUES (?, ?, 'billable_usage', ?, ?, ?, ?)", [month, k, e.qty, e.cost, JSON.stringify({ lines: e.lines }), svc.now]]);
  let analytics = 0;
  try {
    const counts = await cf.emailSendingCounts(dayOf(svc.now - 30 * 86_400_000), today);
    for (const c of counts) {
      stmts.push(["INSERT INTO cost_snapshots (day, product, source, qty, cost_usd, detail_json, fetched_at) VALUES (?, ?, 'graphql', ?, 0, '{}', ?) ON CONFLICT (day, product, source) DO UPDATE SET qty = excluded.qty, fetched_at = excluded.fetched_at", [c.day, `email_sending.${c.status}`, c.count, svc.now]]);
      analytics++;
    }
  } catch (e) {
    console.warn("email analytics unavailable", (e as Error).message);
  }
  await svc.db.batch(stmts);
  return { billable: byProduct.size, analytics };
}

export const costHandlers: Handlers = {
  async get_costs(ctx, input: { month?: string }) {
    const month = input.month ?? monthOf(ctx.now);
    const m = await modelMonth(ctx, month);
    const billed = await ctx.db.all<{ product: string; cost_usd: number; qty: number; fetched_at: number }>("SELECT product, cost_usd, qty, fetched_at FROM cost_snapshots WHERE day = ? AND source = 'billable_usage'", month);
    const byProduct = new Map<string, number>();
    for (const p of m.products) byProduct.set(p.product, (byProduct.get(p.product) ?? 0) + p.modelled_usd);
    byProduct.set("workers", (byProduct.get("workers") ?? 0) + m.fixed_usd);
    const products = [...new Set([...byProduct.keys(), ...billed.map((b) => b.product)])].sort();
    const { flag_gap_usd, flag_gap_fraction } = COST_MODEL.reconcile;
    const reconciliation = billed.length ? products.map((p) => {
      const modelled = byProduct.get(p) ?? 0;
      const b = billed.find((x) => x.product === p)?.cost_usd ?? 0;
      const gap = b - modelled;
      return { product: p, modelled_usd: modelled, billed_usd: b, gap_usd: gap, flagged: Math.abs(gap) > flag_gap_usd && Math.abs(gap) > flag_gap_fraction * Math.max(b, modelled) };
    }) : [];
    const b = monthBounds(month);
    const counts = await ctx.db.all<{ product: string; qty: number }>("SELECT product, SUM(qty) AS qty FROM meters WHERE dim_kind = 'none' AND product IN ('email.inbound', 'email.sends') AND day >= ? AND day <= ? GROUP BY product", b.first, b.last);
    const received = counts.find((c) => c.product === "email.inbound")?.qty ?? 0;
    const sent = counts.find((c) => c.product === "email.sends")?.qty ?? 0;
    const weekAgo = dayOf(ctx.now - 7 * 86_400_000);
    const drivers = await ctx.db.all<{ dim_kind: string; dim_id: string; product: string; qty: number }>("SELECT dim_kind, dim_id, product, SUM(qty) AS qty FROM meters WHERE dim_kind != 'none' AND day >= ? GROUP BY dim_kind, dim_id, product", weekAgo);
    const top = new Map<string, { kind: string; id: string; usd: number; qty: Record<string, number> }>();
    for (const d of drivers) {
      const k = `${d.dim_kind}:${d.dim_id}`;
      const e = top.get(k) ?? { kind: d.dim_kind, id: d.dim_id, usd: 0, qty: {} };
      e.qty[d.product] = d.qty;
      e.usd = marginalUsd(e.qty);
      top.set(k, e);
    }
    return {
      month, days_elapsed: m.days_elapsed, days_in_month: m.days_in_month,
      modelled: { total_usd: m.total_usd, projected_usd: m.projected_usd, fixed_usd: m.fixed_usd, products: m.products, counters: m.counters },
      billed: billed.length ? { total_usd: billed.reduce((n, x) => n + x.cost_usd, 0), products: billed, fetched_at: Math.max(...billed.map((x) => x.fetched_at)) } : null,
      reconciliation,
      per_1000: { received: received ? (m.total_usd / received) * 1000 : null, sent: sent ? (m.total_usd / sent) * 1000 : null, messages: { received, sent } },
      top_drivers_week: [...top.values()].filter((t) => t.usd > 0).sort((a, z) => z.usd - a.usd).slice(0, 15).map((t) => ({ kind: t.kind, id: t.id, marginal_usd: t.usd, qty: t.qty })),
      budget: await budgetStatus(ctx, true),
      model: { checked: COST_MODEL.checked, notes: ["Included allowances are per Cloudflare account; the model assumes cloudmail is alone on it.", "Storage and CPU time appear only in billed figures.", ...Object.values(COST_MODEL.storage).flatMap((s) => (s.note ? [s.note] : []))] },
    };
  },

  async get_usage(ctx, input: { days?: number; by: string }) {
    const since = dayOf(ctx.now - (input.days ?? 30) * 86_400_000);
    if (input.by === "product") {
      const rows = await ctx.db.all<{ product: string; qty: number }>("SELECT product, SUM(qty) AS qty FROM meters WHERE dim_kind = 'none' AND day >= ? GROUP BY product ORDER BY product", since);
      return { by: "product", since, rows: rows.map((r) => ({ key: r.product, qty: { [r.product]: r.qty }, marginal_usd: marginalUsd({ [r.product]: r.qty }) })) };
    }
    const rows = await ctx.db.all<{ dim_id: string; product: string; qty: number }>("SELECT dim_id, product, SUM(qty) AS qty FROM meters WHERE dim_kind = ? AND day >= ? GROUP BY dim_id, product", input.by, since);
    const m = new Map<string, Record<string, number>>();
    for (const r of rows) m.set(r.dim_id, { ...(m.get(r.dim_id) ?? {}), [r.product]: r.qty });
    return { by: input.by, since, rows: [...m.entries()].map(([key, qty]) => ({ key, qty, marginal_usd: marginalUsd(qty) })).sort((a, z) => z.marginal_usd - a.marginal_usd) };
  },

  async set_budget(ctx, input: { monthly_usd: number; warn_at?: number; reserve_sends_per_day?: number }) {
    const s = await getSettings(ctx);
    const budget = { monthly_usd: input.monthly_usd, warn_at: input.warn_at ?? s.budget.warn_at, reserve_sends_per_day: input.reserve_sends_per_day ?? s.budget.reserve_sends_per_day };
    await putSettings(ctx, { budget, budget_notified: "" });
    await audit(ctx, ctx.principal, "budget.set", "", { before: s.budget, after: budget });
    return { budget, status: await budgetStatus(ctx, true) };
  },

  async refresh_costs(ctx) {
    return { ok: true, ...(await snapshotCosts(ctx)) };
  },
};
