// Modelled cost from meters and costs.yaml (PLAN §9).
import model from "./costs.generated.json" with { type: "json" };
import type { Svc } from "./db.ts";
import { monthOf } from "./util.ts";

export interface ProductCost { meter: string; product: string; description: string; qty: number; included: number; unit_usd: number; modelled_usd: number; projected_qty: number; projected_usd: number; source: string }

export const COST_MODEL = model as {
  version: number; currency: string; checked: string;
  fixed: Record<string, { description: string; monthly_usd: number; source: string }>;
  products: Record<string, { product: string; description: string; included_per_month: number; unit_usd: number; source: string }>;
  free: string[];
  storage: Record<string, { included_gb: number; price_usd_per_gb_month: number; source: string; note?: string }>;
  reconcile: { flag_gap_usd: number; flag_gap_fraction: number };
};

export const fixedMonthly = () => Object.values(COST_MODEL.fixed).reduce((n, f) => n + f.monthly_usd, 0);
const billable = (qty: number, included: number, unit: number) => Math.max(0, qty - included) * unit;

export function monthBounds(month: string) {
  const [y, m] = month.split("-").map(Number) as [number, number];
  const start = Date.UTC(y, m - 1, 1);
  const end = Date.UTC(y, m, 1);
  return { start, end, first: `${month}-01`, last: new Date(end - 86_400_000).toISOString().slice(0, 10), days: Math.round((end - start) / 86_400_000) };
}

/** Month-to-date and projected modelled cost per metered product. */
export async function modelMonth(svc: Svc, month = monthOf(svc.now)) {
  const b = monthBounds(month);
  const rows = await svc.db.all<{ product: string; qty: number }>("SELECT product, SUM(qty) AS qty FROM meters WHERE dim_kind = 'none' AND day >= ? AND day <= ? GROUP BY product", b.first, b.last);
  const elapsed = Math.min(b.days, Math.max(1 / 24, (Math.min(svc.now, b.end) - b.start) / 86_400_000));
  const products: ProductCost[] = Object.entries(COST_MODEL.products).map(([meter, p]) => {
    const qty = rows.find((r) => r.product === meter)?.qty ?? 0;
    const projected = svc.now >= b.end ? qty : (qty / elapsed) * b.days;
    return { meter, product: p.product, description: p.description, qty, included: p.included_per_month, unit_usd: p.unit_usd, modelled_usd: billable(qty, p.included_per_month, p.unit_usd), projected_qty: projected, projected_usd: billable(projected, p.included_per_month, p.unit_usd), source: p.source };
  });
  const fixed = fixedMonthly();
  return {
    month, days_elapsed: Math.round(elapsed * 10) / 10, days_in_month: b.days, products, fixed_usd: fixed,
    total_usd: fixed + products.reduce((n, p) => n + p.modelled_usd, 0),
    projected_usd: fixed + products.reduce((n, p) => n + p.projected_usd, 0),
    counters: Object.fromEntries(rows.filter((r) => !COST_MODEL.products[r.product]).map((r) => [r.product, r.qty])),
  };
}

/** Marginal list-price cost of meter quantities, ignoring included allowances (for attribution). */
export function marginalUsd(qtyByMeter: Record<string, number>): number {
  return Object.entries(qtyByMeter).reduce((n, [k, q]) => n + (COST_MODEL.products[k]?.unit_usd ?? 0) * q, 0);
}
