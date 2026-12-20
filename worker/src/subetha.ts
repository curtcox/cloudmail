// SubEtha interoperation (PLAN §11). Contracts follow SubEtha's docs: JSON envelopes published with
// POST / (docs/publishing.md), webhook deliveries signed with X-SubEtha-Signature: t=<unix>,v1=<hex
// HMAC-SHA256(secret, "<t>.<body>")> (docs/transports.md), and chat rooms as topics @ws/c_<channel>
// carrying a `chat` header with kind post | reply and the thread's root id (spec/chat.md §2, §3).
import type { Svc } from "./db.ts";
import { ApiError } from "./errors.ts";
import { loadBody } from "./mail/store.ts";
import type { MirrorSource } from "@cloudmail/spec";
import { providerFetch } from "./providers/http.ts";
import { checkSend, queueSend, sendableAddresses, type Compose } from "./send.ts";
import { getSettings } from "./settings.ts";
import { bareAddress, hmacSha256, parseJson, safeEqual } from "./util.ts";

export interface Envelope {
  id?: string;
  time?: number;
  event?: string;
  topic: string;
  message?: string;
  title?: string;
  priority?: number;
  from?: { handle?: string; kind?: string };
  chat?: { v?: number; kind?: string; thread?: string; target?: string };
  cloudmail?: { mirror?: string; message?: string };
}

export const CHANNEL_RE = /^[a-z]([a-z0-9_-]{0,60}[a-z0-9])?$/;
export const WORKSPACE_RE = /^@?[a-z0-9][a-z0-9_-]{0,62}$/i;
export const chatTopic = (workspace: string, channel: string) => `@${workspace.replace(/^@/, "")}/c_${channel}`;
const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");

export async function signSubetha(secret: string, body: string, t = Math.floor(Date.now() / 1000)): Promise<string> {
  return `t=${t},v1=${hex(await hmacSha256(new TextEncoder().encode(secret), `${t}.${body}`))}`;
}

export async function verifySubetha(secret: string, header: string | null, body: string, now = Date.now(), toleranceS = 300): Promise<boolean> {
  const parts = Object.fromEntries((header ?? "").split(",").map((kv) => kv.trim().split("=", 2) as [string, string]));
  const t = Number(parts.t);
  if (!parts.v1 || !Number.isFinite(t) || Math.abs(now / 1000 - t) > toleranceS) return false;
  return safeEqual(hex(await hmacSha256(new TextEncoder().encode(secret), `${t}.${body}`)), parts.v1);
}

function relayBase(svc: Svc, configured: string) {
  return (svc.env.SUBETHA_URL || configured || "https://subetha.us").replace(/\/$/, "");
}

/** Publish one envelope. Returns the relay's message id when it gives one. */
export async function publishEnvelope(svc: Svc, env: Envelope & Record<string, unknown>): Promise<{ ok: boolean; status: number; id: string | null }> {
  if (!svc.env.SUBETHA_TOKEN) return { ok: false, status: 0, id: null };
  const base = relayBase(svc, (await getSettings(svc)).subetha.base_url);
  try {
    const r = await providerFetch(`${base}/`, { method: "POST", headers: { authorization: `Bearer ${svc.env.SUBETHA_TOKEN}`, "content-type": "application/json", "user-agent": "cloudmail/1" }, body: JSON.stringify(env), signal: AbortSignal.timeout(10_000) });
    const j = (await r.json().catch(() => ({}))) as { id?: unknown };
    return { ok: r.ok, status: r.status, id: typeof j.id === "string" ? j.id : null };
  } catch (e) {
    console.warn("subetha publish failed", (e as Error).message);
    return { ok: false, status: 0, id: null };
  }
}

interface MirrorRow { id: string; source: MirrorSource; source_id: string; mailbox_id: string; workspace: string; channel: string; reply_from: string | null; created_by: string; created_at: number }

/** Mirrors that a newly delivered message belongs to. */
export async function mirrorsFor(svc: Svc, mailboxId: string, messageId: string, threadId: string): Promise<string[]> {
  const rows = await svc.db.all<MirrorRow>("SELECT * FROM mirrors WHERE mailbox_id = ?", mailboxId);
  if (!rows.length) return [];
  const labels = new Set((await svc.db.all<{ label_id: string }>("SELECT label_id FROM message_labels WHERE message_id = ?", messageId)).map((l) => l.label_id));
  const threadMapped = new Set((await svc.db.all<{ mirror_id: string }>("SELECT mirror_id FROM mirror_threads WHERE thread_id = ?", threadId)).map((r) => r.mirror_id));
  return rows.filter((m) => m.source === "mailbox" || (m.source === "label" && labels.has(m.source_id)) || (m.source === "thread" && m.source_id === threadId) || threadMapped.has(m.id)).map((m) => m.id);
}

/** Post a message into its mirror's room: a new post per email thread, replies in the chat thread. */
export async function mirrorMessage(svc: Svc, mirrorId: string, messageId: string): Promise<void> {
  const mirror = await svc.db.first<MirrorRow>("SELECT * FROM mirrors WHERE id = ?", mirrorId);
  const m = await svc.db.first<{ id: string; thread_id: string; from_addr: string; from_name: string; subject: string; parsed_key: string | null; direction: string }>("SELECT id, thread_id, from_addr, from_name, subject, parsed_key, direction FROM messages WHERE id = ?", messageId);
  if (!mirror || !m || m.direction !== "in") return;
  const mapped = await svc.db.first<{ chat_ref: string }>("SELECT chat_ref FROM mirror_threads WHERE mirror_id = ? AND thread_id = ?", mirror.id, m.thread_id);
  const body = (await loadBody(svc, m.parsed_key)).text.replace(/\r/g, "").replace(/\n{3,}/g, "\n\n").slice(0, 3500);
  const who = m.from_name ? `${m.from_name} <${m.from_addr}>` : m.from_addr;
  const env: Envelope & Record<string, unknown> = {
    topic: chatTopic(mirror.workspace, mirror.channel),
    title: mapped ? undefined : m.subject || "(no subject)",
    message: `${mapped ? "" : `**${m.subject || "(no subject)"}**\n`}From ${who}:\n\n${body}`,
    chat: mapped ? { v: 1, kind: "reply", thread: mapped.chat_ref } : { v: 1, kind: "post" },
    cloudmail: { mirror: mirror.id, message: m.id },
  };
  const r = await publishEnvelope(svc, env);
  if (r.ok && !mapped && r.id) await svc.db.run("INSERT OR IGNORE INTO mirror_threads (mirror_id, thread_id, chat_ref) VALUES (?, ?, ?)", mirror.id, m.thread_id, r.id);
  if (!r.ok && svc.env.SUBETHA_TOKEN) console.warn("mirror post failed", mirror.id, r.status);
}

async function ownerId(svc: Svc): Promise<string | null> {
  return (await svc.db.first<{ id: string }>("SELECT id FROM users WHERE role = 'owner' ORDER BY created_at LIMIT 1"))?.id ?? null;
}

async function mailboxForAddress(svc: Svc, address: string): Promise<string | null> {
  const row = await svc.db.first<{ routes: string; send_allowed: number }>("SELECT routes, send_allowed FROM addresses WHERE address = ? AND enabled = 1", address.toLowerCase());
  if (!row?.send_allowed) return null;
  return parseJson<{ type: string; target: string }[]>(row.routes, []).find((r) => r.type === "mailbox")?.target ?? null;
}

export type InboundResult = { status: "sent" | "ignored" | "duplicate"; detail: string; outbox?: string[] };

/** A signed delivery from SubEtha: a mirrored room's reply goes out as email; mapped topics become mail. */
export async function handleSubethaInbound(svc: Svc, rawBody: string, signature: string | null): Promise<InboundResult> {
  const secret = svc.env.SUBETHA_WEBHOOK_SECRET;
  if (!secret) throw new ApiError("not_configured", "set the SUBETHA_WEBHOOK_SECRET secret to the SubEtha webhook endpoint's signing secret");
  if (!(await verifySubetha(secret, signature, rawBody, svc.now))) throw new ApiError("unauthorized", "bad or stale X-SubEtha-Signature");
  const env = parseJson<Envelope | null>(rawBody, null);
  if (!env || typeof env.topic !== "string") throw new ApiError("bad_request", "expected a SubEtha message envelope");
  if (env.event && env.event !== "message") return { status: "ignored", detail: `event ${env.event}` };
  if (env.cloudmail?.mirror) return { status: "ignored", detail: "our own mirrored post" };
  if (env.id) {
    const seen = await svc.db.run("INSERT OR IGNORE INTO idempotency (user_id, key, op, response_json, created_at) VALUES ('subetha', ?, 'subetha_inbound', '{}', ?)", env.id, svc.now);
    if (!seen.meta.changes) return { status: "duplicate", detail: env.id };
  }
  const text = String(env.message ?? "").slice(0, 100_000);
  const author = env.from?.handle ? `@${env.from.handle}` : "SubEtha";

  // 1. A reply in a mirrored room's thread → an email reply in the mapped thread.
  if (env.chat?.thread) {
    const map = await svc.db.first<{ mirror_id: string; thread_id: string }>("SELECT mirror_id, thread_id FROM mirror_threads WHERE chat_ref = ?", env.chat.thread);
    const mirror = map ? await svc.db.first<MirrorRow>("SELECT * FROM mirrors WHERE id = ?", map.mirror_id) : null;
    if (map && mirror && chatTopic(mirror.workspace, mirror.channel) === env.topic) {
      if (env.chat.kind && env.chat.kind !== "reply") return { status: "ignored", detail: `chat ${env.chat.kind}` };
      const last = await svc.db.first<{ id: string; from_addr: string; reply_to: string; subject: string; message_id_hdr: string | null; references_hdr: string | null; recipient: string }>("SELECT id, from_addr, reply_to, subject, message_id_hdr, references_hdr, recipient FROM messages WHERE thread_id = ? AND direction = 'in' ORDER BY received_at DESC LIMIT 1", map.thread_id);
      if (!last) return { status: "ignored", detail: "the mirrored thread has no inbound message to answer" };
      const sendable = await sendableAddresses(svc, mirror.mailbox_id);
      const from = sendable.find((a) => a.address === mirror.reply_from) ?? sendable.find((a) => a.address === last.recipient) ?? sendable[0];
      if (!from) return { status: "ignored", detail: "no address can send from the mirrored mailbox" };
      const compose: Compose = { mailboxId: mirror.mailbox_id, from: from.address, fromName: from.display_name, to: [last.reply_to ? bareAddress(last.reply_to) : last.from_addr], cc: [], bcc: [], subject: /^re:/i.test(last.subject) ? last.subject : `Re: ${last.subject}`, text, inReplyTo: { messageIdHdr: last.message_id_hdr, references: last.references_hdr ? last.references_hdr.split(" ") : [], threadId: map.thread_id } };
      await checkSend(svc, compose, { userId: mirror.created_by, credentialId: null, dryRun: false });
      const q = await queueSend(svc, compose, { userId: mirror.created_by, credentialId: null, origin: "mirror", undoSeconds: 0, hold: false });
      return { status: "sent", detail: `reply from ${author} sent to ${compose.to[0]}`, outbox: [q.outboxId] };
    }
  }

  // 2. A topic mapped in settings → a new email.
  const s = await getSettings(svc);
  const route = s.subetha.inbound.find((r) => r.topic === env.topic || (r.topic.endsWith("*") && env.topic.startsWith(r.topic.slice(0, -1))));
  if (!route) return { status: "ignored", detail: `no route for topic ${env.topic}` };
  const mailbox = await mailboxForAddress(svc, route.from);
  const user = await ownerId(svc);
  if (!mailbox || !user) return { status: "ignored", detail: `${route.from} can't send (no mailbox route or sending not allowed)` };
  const compose: Compose = { mailboxId: mailbox, from: route.from.toLowerCase(), fromName: "", to: route.to, cc: [], bcc: [], subject: env.title || `[${env.topic}] ${text.split("\n")[0]!.slice(0, 80)}`, text: `${text}\n\n-- \nFrom ${author} on SubEtha topic ${env.topic}` };
  await checkSend(svc, compose, { userId: user, credentialId: null, dryRun: false });
  const q = await queueSend(svc, compose, { userId: user, credentialId: null, origin: "subetha", undoSeconds: 0, hold: false });
  return { status: "sent", detail: `topic ${env.topic} sent to ${route.to.join(", ")}`, outbox: [q.outboxId] };
}

