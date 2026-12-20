// Monthly budget and hard caps (PLAN §9, PRINCIPLES §4.3.1/§4.3.2). At warn_at the owner is told; at
// 100% optional spend (AI, functions) stops and sends drop to a daily reserve. Receiving and reading
// mail never stop.
import { audit } from "./audit.ts";
import { modelMonth } from "./costs.ts";
import type { Svc } from "./db.ts";
import { isTest } from "./env.ts";
import { ApiError } from "./errors.ts";
import { publishEvent } from "./events.ts";
import { getSettings, putSettings } from "./settings.ts";
import { dayOf, monthOf } from "./util.ts";

export type SpendKind = "send" | "ai" | "function";
export type BudgetState = "off" | "ok" | "warn" | "capped";
export interface BudgetStatus { state: BudgetState; monthly_usd: number; used_usd: number; fraction: number; warn_at: number; reserve_sends_per_day: number }

let cache: { at: number; month: string; used: number } | null = null;

export async function budgetStatus(svc: Svc, fresh = false): Promise<BudgetStatus> {
  const b = (await getSettings(svc)).budget;
  if (!b.monthly_usd) return { state: "off", monthly_usd: 0, used_usd: 0, fraction: 0, warn_at: b.warn_at, reserve_sends_per_day: b.reserve_sends_per_day };
  const month = monthOf(svc.now);
  if (fresh || !cache || cache.month !== month || svc.now - cache.at > 60_000 || isTest(svc.env)) cache = { at: svc.now, month, used: (await modelMonth(svc, month)).total_usd };
  const fraction = cache.used / b.monthly_usd;
  return { state: fraction >= 1 ? "capped" : fraction >= b.warn_at ? "warn" : "ok", monthly_usd: b.monthly_usd, used_usd: cache.used, fraction, warn_at: b.warn_at, reserve_sends_per_day: b.reserve_sends_per_day };
}

/** Throw budget_exceeded when this spend is not allowed. Sends keep a daily reserve when capped. */
export async function assertSpendAllowed(svc: Svc, kind: SpendKind, units = 1): Promise<void> {
  const st = await budgetStatus(svc);
  if (st.state === "warn" || st.state === "capped") await notifyBudget(svc, st);
  if (st.state !== "capped") return;
  const limit = `USD ${st.monthly_usd}`;
  if (kind !== "send") throw new ApiError("budget_exceeded", `the monthly budget (${limit}) is used up, so ${kind === "ai" ? "AI features are" : "functions are"} off until next month or until an admin raises it`, { reason: "budget", kind });
  const today = await svc.db.first<{ n: number }>("SELECT COALESCE(SUM(qty), 0) AS n FROM meters WHERE day = ? AND product = 'email.sends' AND dim_kind = 'none'", dayOf(svc.now));
  if ((today?.n ?? 0) + svc.meter.get("email.sends") + units > st.reserve_sends_per_day) {
    throw new ApiError("budget_exceeded", `the monthly budget (${limit}) is used up and today's reserve of ${st.reserve_sends_per_day} sends is spent; an admin can raise the budget`, { reason: "budget_reserve", kind });
  }
}

/** Tell the owner once per month per state (warn, then capped): audit, webhooks, SubEtha. */
export async function notifyBudget(svc: Svc, st: BudgetStatus) {
  const key = `${monthOf(svc.now)}:${st.state}`;
  if ((await getSettings(svc)).budget_notified === key) return;
  await putSettings(svc, { budget_notified: key });
  const used = Math.round(st.used_usd * 100) / 100;
  await audit(svc, null, `budget.${st.state}`, monthOf(svc.now), { used_usd: used, monthly_usd: st.monthly_usd });
  await publishEvent(svc, { kind: "event", event: { type: "budget.warning", state: st.state, used_usd: used, monthly_usd: st.monthly_usd, fraction: Math.round(st.fraction * 100) / 100 } });
}
