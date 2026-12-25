// Delivery, bounce and complaint events from Cloudflare Email Service (delivered to a Queue), and
// the reputation guard that pauses an address whose mail keeps bouncing (PLAN §8).
import { audit } from "./audit.ts";
import type { Svc } from "./db.ts";
import { publishEvent } from "./events.ts";
import { addSuppression } from "./send.ts";
import { DAY } from "./util.ts";

type EventType = "delivered" | "deferred" | "hard_bounce" | "soft_bounce" | "complaint" | "rejected" | "failed";
type Json = Record<string, unknown>;

interface SendEvent { type: EventType | null; providerId: string; recipient: string }

const object = (v: unknown): Json => (v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : {});
const text = (o: Json, ...keys: string[]): string => { for (const k of keys) { const v = o[k]; if (typeof v === "string" && v) return v; } return ""; };

const ENVELOPE_PREFIX = "cf.email.sending.message.";

/** A `message.bounced` event is a hard bounce unless it says otherwise (retries ran out). */
const ENVELOPE_TYPES: Record<string, (payload: Json) => EventType> = {
  delivered: () => "delivered",
  deferred: () => "deferred",
  bounced: (p) => (text(object(p.bounce), "type").toLowerCase() === "soft" ? "soft_bounce" : "hard_bounce"),
  failed: () => "failed",
  rejected: () => "rejected",
  complained: () => "complaint",
};

/** The older flat shape, whose spellings vary. */
function flatType(e: Json): EventType | null {
  const raw = text(e, "type", "event", "eventType", "status").toLowerCase();
  const bounceType = text(e, "bounceType", "bounce_type").toLowerCase();
  if (/deliver/.test(raw)) return "delivered";
  if (/complain|spam/.test(raw)) return "complaint";
  if (/soft|transient|deferred/.test(raw) || (/bounce/.test(raw) && /soft|transient/.test(bounceType))) return "soft_bounce";
  if (/bounce|hard|permanent/.test(raw)) return "hard_bounce";
  if (/reject|suppress/.test(raw)) return "rejected";
  return null;
}

/**
 * Reads Cloudflare's published envelope, `{ type: "cf.email.sending.message.bounced", payload }`
 * (https://developers.cloudflare.com/queues/event-subscriptions/events-schemas/), or a flat event.
 */
export function normalizeSendEvent(e: Json): SendEvent {
  const type = text(e, "type");
  const enveloped = type.startsWith(ENVELOPE_PREFIX);
  const fields = enveloped ? object(e.payload) : e;
  const name = type.slice(ENVELOPE_PREFIX.length);
  return {
    type: enveloped ? (Object.hasOwn(ENVELOPE_TYPES, name) ? ENVELOPE_TYPES[name]!(fields) : null) : flatType(e),
    providerId: text(fields, "messageId", "message_id", "id"),
    recipient: text(fields, "recipient", "to", "email").toLowerCase(),
  };
}

/** What is kept of an event: everything but the subject, which is message content. */
function eventDetail(e: Json): string {
  return JSON.stringify(e, (key, value: unknown) => (key === "subject" ? undefined : value)).slice(0, 2000);
}

export const REPUTATION = { minSends: 20, bounceRate: 0.05, complaintRate: 0.003, windowMs: DAY };

export async function handleSendEvent(svc: Svc, event: Json): Promise<void> {
  const e = normalizeSendEvent(event);
  if (!e.type) return;
  const ob = e.providerId ? await svc.db.first<{ id: string; from_addr: string }>("SELECT id, from_addr FROM outbox WHERE provider_id = ?", e.providerId) : null;
  await svc.db.run("INSERT INTO send_events (outbox_id, provider_id, recipient, from_addr, type, detail_json, at) VALUES (?, ?, ?, ?, ?, ?, ?)", ob?.id ?? null, e.providerId, e.recipient, ob?.from_addr ?? "", e.type, eventDetail(event), svc.now);
  // A deferral is still being retried, so it suppresses nothing; the final event decides.
  if (e.recipient && e.type === "hard_bounce") await addSuppression(svc, e.recipient, "hard_bounce", ob?.from_addr ?? "provider", svc.now + 7 * DAY);
  if (e.recipient && e.type === "soft_bounce") await addSuppression(svc, e.recipient, "soft_bounce", ob?.from_addr ?? "provider", svc.now + DAY);
  if (e.recipient && e.type === "complaint") await addSuppression(svc, e.recipient, "complaint", ob?.from_addr ?? "provider", null);
  if (ob && (e.type === "hard_bounce" || e.type === "complaint")) await checkReputation(svc, ob.from_addr);
}

/** Pause an address when its recent bounce or complaint rate is unhealthy. */
export async function checkReputation(svc: Svc, from: string) {
  const since = svc.now - REPUTATION.windowMs;
  const sent = await svc.db.first<{ n: number }>("SELECT COALESCE(SUM(json_array_length(recipients_json)), 0) AS n FROM outbox WHERE from_addr = ? AND status = 'sent' AND updated_at >= ?", from, since);
  // Queues deliver at least once: a repeated event counts once.
  const ev = await svc.db.all<{ type: string; n: number }>("SELECT type, COUNT(DISTINCT provider_id || ' ' || recipient) AS n FROM send_events WHERE from_addr = ? AND at >= ? GROUP BY type", from, since);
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
