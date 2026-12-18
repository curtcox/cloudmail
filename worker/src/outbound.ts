// Delivery, bounce and complaint events from Cloudflare Email Service (delivered to a Queue), and
// the reputation guard that pauses an address whose mail keeps bouncing (PLAN §8).
import { audit } from "./audit.ts";
import type { Svc } from "./db.ts";
import { publishEvent } from "./events.ts";
import { addSuppression } from "./send.ts";

type EventType = "delivered" | "hard_bounce" | "soft_bounce" | "complaint" | "rejected";

/** Event payloads differ by version; accept the common spellings. */
export function normalizeSendEvent(e: Record<string, unknown>): { type: EventType | null; providerId: string; recipient: string } {
  const s = (...ks: string[]) => { for (const k of ks) { const v = e[k]; if (typeof v === "string" && v) return v; } return ""; };
  const raw = s("type", "event", "eventType", "status").toLowerCase();
  const bounceType = s("bounceType", "bounce_type").toLowerCase();
  let type: EventType | null = null;
  if (/deliver/.test(raw)) type = "delivered";
  else if (/complain|spam/.test(raw)) type = "complaint";
  else if (/soft|transient|deferred/.test(raw) || (/bounce/.test(raw) && /soft|transient/.test(bounceType))) type = "soft_bounce";
  else if (/bounce|hard|permanent/.test(raw)) type = "hard_bounce";
  else if (/reject|suppress/.test(raw)) type = "rejected";
  return { type, providerId: s("messageId", "message_id", "id"), recipient: s("recipient", "to", "email").toLowerCase() };
}

export const REPUTATION = { minSends: 20, bounceRate: 0.05, complaintRate: 0.003, windowMs: 86_400_000 };

export async function handleSendEvent(svc: Svc, event: Record<string, unknown>): Promise<void> {
  const e = normalizeSendEvent(event);
  if (!e.type) return;
  const ob = e.providerId ? await svc.db.first<{ id: string; from_addr: string }>("SELECT id, from_addr FROM outbox WHERE provider_id = ?", e.providerId) : null;
  await svc.db.run("INSERT INTO send_events (outbox_id, provider_id, recipient, from_addr, type, detail_json, at) VALUES (?, ?, ?, ?, ?, ?, ?)", ob?.id ?? null, e.providerId, e.recipient, ob?.from_addr ?? "", e.type, JSON.stringify(event).slice(0, 2000), svc.now);
  if (e.recipient && e.type === "hard_bounce") await addSuppression(svc, e.recipient, "hard_bounce", ob?.from_addr ?? "provider", svc.now + 7 * 86_400_000);
  if (e.recipient && e.type === "soft_bounce") await addSuppression(svc, e.recipient, "soft_bounce", ob?.from_addr ?? "provider", svc.now + 86_400_000);
  if (e.recipient && e.type === "complaint") await addSuppression(svc, e.recipient, "complaint", ob?.from_addr ?? "provider", null);
  if (ob && (e.type === "hard_bounce" || e.type === "complaint")) await checkReputation(svc, ob.from_addr);
}

/** Pause an address when its recent bounce or complaint rate is unhealthy. */
export async function checkReputation(svc: Svc, from: string) {
  const since = svc.now - REPUTATION.windowMs;
  const sent = await svc.db.first<{ n: number }>("SELECT COALESCE(SUM(json_array_length(recipients_json)), 0) AS n FROM outbox WHERE from_addr = ? AND status = 'sent' AND updated_at >= ?", from, since);
  const ev = await svc.db.all<{ type: string; n: number }>("SELECT type, COUNT(*) AS n FROM send_events WHERE from_addr = ? AND at >= ? GROUP BY type", from, since);
  const n = sent?.n ?? 0;
  const bounces = ev.find((x) => x.type === "hard_bounce")?.n ?? 0;
  const complaints = ev.find((x) => x.type === "complaint")?.n ?? 0;
  if (n < REPUTATION.minSends) return;
  const reason = bounces / n > REPUTATION.bounceRate ? `bounce rate ${(100 * bounces / n).toFixed(1)}% over the last day` : complaints / n > REPUTATION.complaintRate ? `complaint rate ${(100 * complaints / n).toFixed(2)}% over the last day` : null;
  if (!reason) return;
  const r = await svc.db.run("INSERT OR IGNORE INTO paused (key, reason, at) VALUES (?, ?, ?)", `address:${from}`, `paused automatically: ${reason}`, svc.now);
  if (r.meta.changes) {
    await audit(svc, null, "sender.paused", from, { reason });
    await publishEvent(svc, { kind: "event", event: { type: "sender.paused", address: from, reason } });
  }
}
