// Outbound mail (PLAN §4): compose → checks → stored copy + outbox row → OUTBOUND queue → provider.
// Used by people and agents (send_message), rule intents (reply, forward), SubEtha and mirrors.
import { EMAIL_RE, type OutboxStatus } from "@cloudmail/spec";
import { audit } from "./audit.ts";
import { assertSpendAllowed } from "./budget.ts";
import { r2Get, r2Put, type Svc } from "./db.ts";
import type { OutboundJob } from "./env.ts";
import { notify } from "./durable/hub.ts";
import { ApiError } from "./errors.ts";
import { isPaused, takeAll, type LimitCheck } from "./limits.ts";
import { buildMime, newMessageId } from "./mail/mime.ts";
import { formatAddress, type ParsedMail } from "./mail/parse.ts";
import { loadBody, storeMessage } from "./mail/store.ts";
import { publishEvent } from "./events.ts";
import { emailProvider } from "./providers/email.ts";
import { bareAddress, domainOf, newId, parseJson } from "./util.ts";

export interface Compose {
  mailboxId: string;
  from: string;              // bare address, already checked as sendable
  fromName: string;
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  text: string;
  html?: string | null;
  replyTo?: string;
  inReplyTo?: { messageIdHdr: string | null; references: string[]; threadId: string } | null;
  attachments?: { filename: string; contentType: string; content: Uint8Array }[];
  headers?: Record<string, string>;
}

export interface QueueOpts {
  userId: string;
  credentialId: string | null;
  origin: "user" | "rule" | "subetha" | "mirror";
  undoSeconds: number;
  hold: boolean;
  idempotencyKey?: string | null;
  holdReason?: string;
}

const MAX_RECIPIENTS = 50;
const MAX_BYTES = 25 * 1024 * 1024;

/** Parse "Name <a@b>" strings, validate them and return them normalized. */
export function normalizeRecipients(list: string[]): { display: string[]; bare: string[] } {
  const display: string[] = [];
  const bare: string[] = [];
  for (const raw of list) {
    for (const part of raw.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/).map((s) => s.trim()).filter(Boolean)) {
      const addr = bareAddress(part);
      if (!EMAIL_RE.test(addr)) throw new ApiError("validation_failed", `${part} is not a valid email address`);
      if (bare.includes(addr)) continue;
      bare.push(addr);
      display.push(part.includes("<") ? part : addr);
    }
  }
  return { display, bare };
}

/** Addresses routed to a mailbox that may send. */
export async function sendableAddresses(svc: Svc, mailboxId: string): Promise<{ address: string; display_name: string; signature: string }[]> {
  const rows = await svc.db.all<{ address: string; routes: string; display_name: string; signature: string }>("SELECT address, routes, display_name, signature FROM addresses WHERE enabled = 1 AND send_allowed = 1 AND address NOT LIKE '*@%'");
  return rows.filter((a) => parseJson<{ type: string; target: string }[]>(a.routes, []).some((r) => r.type === "mailbox" && r.target === mailboxId));
}

export async function suppressedAmong(svc: Svc, addrs: string[]): Promise<string[]> {
  if (!addrs.length) return [];
  const rows = await svc.db.all<{ address: string }>(`SELECT address FROM suppressions WHERE address IN (${addrs.map(() => "?").join(",")}) AND (expires_at IS NULL OR expires_at > ?)`, ...addrs, svc.now);
  return rows.map((r) => r.address);
}

export interface Checked { recipients: string[]; limits: LimitCheck }

/** Every check a send must pass. With dryRun, rate limits are reported but nothing is taken. */
export async function checkSend(svc: Svc, c: Compose, opts: { userId: string; credentialId: string | null; dryRun: boolean }): Promise<Checked> {
  const all = [...c.to, ...c.cc, ...c.bcc].map(bareAddress);
  if (all.length === 0) throw new ApiError("validation_failed", "add at least one recipient");
  if (all.length > MAX_RECIPIENTS) throw new ApiError("validation_failed", `at most ${MAX_RECIPIENTS} recipients in one message (to, cc and bcc together)`);
  const size = c.text.length + (c.html?.length ?? 0) + (c.attachments ?? []).reduce((n, a) => n + a.content.byteLength * 1.37, 0);
  if (size > MAX_BYTES) throw new ApiError("too_large", "the message is over 25 MB with attachments");
  if ((c.attachments?.length ?? 0) > 32) throw new ApiError("validation_failed", "at most 32 attachments");
  const suppressed = await suppressedAmong(svc, all);
  if (suppressed.length) throw new ApiError("suppressed", `not sent: ${suppressed.join(", ")} bounced or complained before. An admin can remove the suppression.`, { recipients: suppressed });
  const paused = await isPaused(svc, [`address:${c.from}`, ...(opts.credentialId ? [`credential:${opts.credentialId}`] : [])]);
  if (paused) throw new ApiError("forbidden", `sending is paused for ${paused.key.split(":")[1]}: ${paused.reason}`, { reason: "sender_paused" });
  await assertSpendAllowed(svc, "send", all.length);
  const buckets = [
    { level: "global" as const, key: "*" },
    { level: "domain" as const, key: domainOf(c.from) },
    { level: "address" as const, key: c.from },
    { level: "user" as const, key: opts.userId },
    ...(opts.credentialId ? [{ level: "credential" as const, key: opts.credentialId }] : []),
  ];
  if (opts.dryRun) return { recipients: all, limits: { ok: true } };
  const limits = await takeAll(svc, "outbound", buckets, 1);
  if (!limits.ok) throw new ApiError("rate_limited", `the ${limits.level} send limit (${limits.limit?.per_minute}/minute, ${limits.limit?.per_day}/day) is reached; retry in ${limits.retryAfterS}s`, { level: limits.level, retry_after_s: limits.retryAfterS });
  return { recipients: all, limits };
}

/** Store the sent copy and queue it (or hold it for approval). */
export async function queueSend(svc: Svc, c: Compose, opts: QueueOpts): Promise<{ outboxId: string; messageId: string; threadId: string; status: Extract<OutboxStatus, "queued" | "held">; sendAfter: number; approvalId: string | null }> {
  const msgId = newMessageId(c.from);
  const references = c.inReplyTo ? [...c.inReplyTo.references, ...(c.inReplyTo.messageIdHdr ? [c.inReplyTo.messageIdHdr] : [])].slice(-20) : [];
  const fromDisplay = c.fromName ? formatAddress({ name: c.fromName, address: c.from }) : c.from;
  const raw = buildMime({ from: fromDisplay, to: c.to, cc: c.cc, replyTo: c.replyTo, subject: c.subject, text: c.text, html: c.html, messageId: msgId, inReplyTo: c.inReplyTo?.messageIdHdr ?? null, references, date: svc.now, attachments: c.attachments, headers: c.headers });
  const outboxId = newId("ob");
  const rawKey = `raw/sent/${outboxId}.eml`;
  await r2Put(svc, rawKey, raw, { httpMetadata: { contentType: "message/rfc822" } });
  const parsed: ParsedMail = {
    headers: c.headers ?? {}, from: c.from, fromName: c.fromName, to: c.to, cc: c.cc, bcc: c.bcc, replyTo: c.replyTo ?? "", subject: c.subject,
    messageId: msgId, inReplyTo: c.inReplyTo?.messageIdHdr ?? null, references, date: svc.now, text: c.text, html: c.html ?? null,
    attachments: (c.attachments ?? []).map((a) => ({ filename: a.filename, contentType: a.contentType, size: a.content.byteLength, contentId: null, inline: false, content: a.content })), auth: {},
  };
  const status: Extract<OutboxStatus, "queued" | "held"> = opts.hold ? "held" : "queued";
  const stored = await storeMessage(svc, { mailboxId: c.mailboxId, direction: "out", parsed, rawKey, recipient: c.from, size: raw.length, receivedAt: svc.now, status, unread: false, userId: opts.userId, credentialId: opts.credentialId, bcc: c.bcc, threadId: c.inReplyTo?.threadId || null });
  const sendAfter = svc.now + opts.undoSeconds * 1000;
  const recipients = [...c.to, ...c.cc, ...c.bcc].map(bareAddress);
  await svc.db.run("INSERT INTO outbox (id, message_id, mailbox_id, user_id, credential_id, from_addr, recipients_json, status, origin, send_after, idempotency_key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    outboxId, stored.id, c.mailboxId, opts.userId, opts.credentialId, c.from, JSON.stringify(recipients), status, opts.origin, sendAfter, opts.idempotencyKey ?? null, svc.now, svc.now);
  let approvalId: string | null = null;
  if (opts.hold) {
    approvalId = newId("ap");
    await svc.db.run("INSERT INTO approvals (id, user_id, kind, target_id, summary_json, requested_by, created_at, expires_at) VALUES (?, ?, 'send', ?, ?, ?, ?, ?)",
      approvalId, opts.userId, outboxId, JSON.stringify({ from: c.from, to: recipients, subject: c.subject, preview: c.text.slice(0, 500), reason: opts.holdReason ?? "agent send" }), opts.credentialId ?? opts.userId, svc.now, svc.now + 3 * 86_400_000);
    await publishEvent(svc, { kind: "event", event: { type: "approval.pending", mailbox: c.mailboxId, approval_id: approvalId, subject: c.subject } });
  } else {
    await enqueueOutbound(svc, outboxId, opts.undoSeconds);
  }
  notify(svc, { type: "outbox.changed", mailbox: c.mailboxId, id: outboxId, status });
  return { outboxId, messageId: stored.id, threadId: stored.threadId, status, sendAfter, approvalId };
}

export async function enqueueOutbound(svc: Svc, outboxId: string, delaySeconds: number) {
  const job: OutboundJob = { kind: "send", outboxId };
  if (svc.env.SYNC_QUEUES === "1") { if (delaySeconds === 0) await processOutbound(svc, job); return; }
  svc.meter.add("queues.operations", 3);
  await svc.env.OUTBOUND.send(job, { delaySeconds });
}

interface OutboxRow { id: string; message_id: string; mailbox_id: string; user_id: string; credential_id: string | null; from_addr: string; recipients_json: string; status: OutboxStatus; origin: string; send_after: number; attempts: number }

/** The OUTBOUND consumer: send one queued message. */
export async function processOutbound(svc: Svc, job: OutboundJob, msg?: { retry(o?: { delaySeconds?: number }): void }): Promise<void> {
  const ob = await svc.db.first<OutboxRow>("SELECT * FROM outbox WHERE id = ?", job.outboxId);
  if (!ob || ob.status !== "queued") return;
  if (ob.send_after > svc.now + 1000) { msg?.retry({ delaySeconds: Math.ceil((ob.send_after - svc.now) / 1000) }); return; }
  const claimed = await svc.db.run("UPDATE outbox SET status = 'sending', attempts = attempts + 1, updated_at = ? WHERE id = ? AND status = 'queued'", svc.now, ob.id);
  if (!claimed.meta.changes) return;
  const m = await svc.db.first<{ from_name: string; to_json: string; cc_json: string; bcc_json: string; reply_to: string; subject: string; message_id_hdr: string; in_reply_to_hdr: string | null; references_hdr: string | null; parsed_key: string; raw_key: string; thread_id: string }>("SELECT from_name, to_json, cc_json, bcc_json, reply_to, subject, message_id_hdr, in_reply_to_hdr, references_hdr, parsed_key, raw_key, thread_id FROM messages WHERE id = ?", ob.message_id);
  if (!m) { await svc.db.run("UPDATE outbox SET status = 'failed', last_error = 'stored message missing' WHERE id = ?", ob.id); return; }
  const body = await loadBody(svc, m.parsed_key);
  const attachments = [];
  for (const a of body.attachments) { const o = await r2Get(svc, a.key); if (o) attachments.push({ filename: a.filename, contentType: a.contentType, content: new Uint8Array(await o.arrayBuffer()) }); }
  const raw = await (await r2Get(svc, m.raw_key))?.text() ?? "";
  const headers: Record<string, string> = { "Message-ID": `<${m.message_id_hdr}>` };
  if (m.in_reply_to_hdr) headers["In-Reply-To"] = `<${m.in_reply_to_hdr}>`;
  if (m.references_hdr) headers["References"] = m.references_hdr.split(" ").map((r) => `<${r}>`).join(" ");
  // Loop-guard headers written at compose time travel with the structured send too.
  for (const line of raw.slice(0, raw.search(/\r?\n\r?\n/)).split(/\r?\n/)) {
    const mm = /^(X-Loop|Auto-Submitted):\s*(.+)$/i.exec(line);
    if (mm) headers[mm[1]!] = mm[2]!.trim();
  }
  const provider = emailProvider(svc.env);
  const to = parseJson<string[]>(m.to_json, []), cc = parseJson<string[]>(m.cc_json, []), bcc = parseJson<string[]>(m.bcc_json, []);
  const result = await provider.send({ from: { address: ob.from_addr, name: m.from_name }, to, cc, bcc, replyTo: m.reply_to || undefined, subject: m.subject, text: body.text, html: body.html, headers, attachments, raw, outboxId: ob.id });
  const recipients = parseJson<string[]>(ob.recipients_json, []);
  svc.meter.attribute("address", ob.from_addr);
  svc.meter.attribute("user", ob.user_id);
  svc.meter.attribute("credential", ob.credential_id);
  if (result.ok) {
    svc.meter.add("email.sends", recipients.length);
    await svc.db.batch([
      ["UPDATE outbox SET status = 'sent', provider_id = ?, last_error = NULL, updated_at = ? WHERE id = ?", [result.providerId, svc.now, ob.id]],
      ["UPDATE messages SET status = 'sent', sent_at = ? WHERE id = ?", [svc.now, ob.message_id]],
      ...recipients.map((r): [string, (string | number)[]] => ["INSERT INTO contacts (address, sent_count, last_sent_at) VALUES (?, 1, ?) ON CONFLICT (address) DO UPDATE SET sent_count = sent_count + 1, last_sent_at = excluded.last_sent_at", [r, svc.now]]),
    ]);
    notify(svc, { type: "outbox.changed", mailbox: ob.mailbox_id, id: ob.id, status: "sent" });
    await publishEvent(svc, { kind: "event", event: { type: "message.sent", mailbox: ob.mailbox_id, message_id: ob.message_id, thread_id: m.thread_id, to: recipients, subject: m.subject.slice(0, 200) } });
    return;
  }
  const giveUp = result.permanent || ob.attempts + 1 >= 6;
  if (!giveUp) {
    await svc.db.run("UPDATE outbox SET status = 'queued', last_error = ?, send_after = ?, updated_at = ? WHERE id = ?", `${result.code}: ${result.message}`.slice(0, 500), svc.now + (result.retryAfterS ?? 60) * 1000, svc.now, ob.id);
    if (msg) msg.retry({ delaySeconds: result.retryAfterS ?? 60 });
    else if (svc.env.SYNC_QUEUES !== "1") await svc.env.OUTBOUND.send({ kind: "send", outboxId: ob.id }, { delaySeconds: result.retryAfterS ?? 60 });
    return;
  }
  await svc.db.batch([
    ["UPDATE outbox SET status = 'failed', last_error = ?, updated_at = ? WHERE id = ?", [`${result.code}: ${result.message}`.slice(0, 500), svc.now, ob.id]],
    ["UPDATE messages SET status = 'failed' WHERE id = ?", [ob.message_id]],
  ]);
  if (result.code === "E_RECIPIENT_SUPPRESSED") for (const r of recipients) await addSuppression(svc, r, "manual", "provider suppression list", null);
  notify(svc, { type: "outbox.changed", mailbox: ob.mailbox_id, id: ob.id, status: "failed", error: result.code });
  await publishEvent(svc, { kind: "event", event: { type: "message.failed", mailbox: ob.mailbox_id, message_id: ob.message_id, error: result.code, detail: result.message.slice(0, 300) } });
}

export async function addSuppression(svc: Svc, address: string, reason: "hard_bounce" | "soft_bounce" | "complaint" | "manual", source: string, expiresAt: number | null) {
  await svc.db.run("INSERT INTO suppressions (id, address, reason, source, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (address) DO UPDATE SET reason = excluded.reason, source = excluded.source, created_at = excluded.created_at, expires_at = excluded.expires_at",
    newId("sp"), address.toLowerCase(), reason, source.slice(0, 200), svc.now, expiresAt);
}

export async function auditSend(svc: Svc, actor: Parameters<typeof audit>[1], outboxId: string, detail: Record<string, unknown>) {
  await audit(svc, actor, "message.send", outboxId, detail);
}
