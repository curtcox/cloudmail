// Drafts, sending, the outbox, undo send and approvals (PLAN §5, §6).
import { isCancellable, type OutboxStatus } from "@cloudmail/spec";
import { requireHuman, requireMailbox, requireMessage } from "../access.ts";
import { audit } from "../audit.ts";
import { r2Get } from "../db.ts";
import { notify } from "../durable/hub.ts";
import { ApiError } from "../errors.ts";
import { deleteMessageRows, loadBody } from "../mail/store.ts";
import { checkSend, enqueueOutbound, normalizeRecipients, queueSend, sendableAddresses, type Compose } from "../send.ts";
import { getSettings } from "../settings.ts";
import { bareAddress, newId, parseJson } from "../util.ts";
import { decodeCursor, encodeCursor } from "./mail.ts";
import type { Handlers, OpCtx } from "./types.ts";

interface DraftFields { from?: string; to?: string[]; cc?: string[]; bcc?: string[]; subject?: string; text?: string; html?: string; in_reply_to?: string; forward_of?: string; mailbox?: string }
interface DraftRow { id: string; mailbox_id: string; user_id: string; thread_id: string | null; json: string; created_at: number; updated_at: number }

const draftOut = (d: DraftRow) => ({ id: d.id, mailbox_id: d.mailbox_id, thread_id: d.thread_id, ...parseJson<DraftFields>(d.json, {}), created_at: d.created_at, updated_at: d.updated_at });

async function requireDraft(ctx: OpCtx, id: string): Promise<DraftRow> {
  const d = await ctx.db.first<DraftRow>("SELECT * FROM drafts WHERE id = ?", id);
  if (!d || d.user_id !== ctx.principal.userId) throw new ApiError("not_found", `no draft ${id}`);
  await requireMailbox(ctx, d.mailbox_id, "mail:draft");
  return d;
}

/** Turn draft fields into a checked Compose for the caller. */
async function buildCompose(ctx: OpCtx, f: DraftFields): Promise<Compose> {
  let mailboxId = f.mailbox;
  const orig = f.in_reply_to ? await requireMessage(ctx, f.in_reply_to, "mail:read") : null;
  if (orig) mailboxId ??= orig.mailbox_id;
  const mb = await requireMailbox(ctx, mailboxId, "mail:send");
  const reply: Compose["inReplyTo"] = orig ? { messageIdHdr: orig.message_id_hdr, references: orig.references_hdr ? orig.references_hdr.split(" ") : [], threadId: orig.mailbox_id === mb.id ? orig.thread_id : "" } : null;
  const sendable = await sendableAddresses(ctx, mb.id);
  if (!sendable.length) throw new ApiError("validation_failed", `no address can send from mailbox ${mb.name}; an admin can route one to it with sending allowed`);
  const wanted = f.from ? bareAddress(f.from) : null;
  const from = wanted ? sendable.find((a) => a.address === wanted) : sendable[0];
  if (!from) throw new ApiError("validation_failed", `you can't send as ${wanted} from this mailbox; use one of ${sendable.map((a) => a.address).join(", ")}`);
  if (!ctx.principal.allows("mail:send", `from:${from.address}`)) throw new ApiError("forbidden", `this credential may not send as ${from.address}`, { reason: "from_not_granted" });
  const to = normalizeRecipients(f.to ?? []), cc = normalizeRecipients(f.cc ?? []), bcc = normalizeRecipients(f.bcc ?? []);
  const attachments: NonNullable<Compose["attachments"]> = [];
  if (f.forward_of) {
    const orig = await requireMessage(ctx, f.forward_of, "mail:read");
    const body = await loadBody(ctx, orig.parsed_key);
    for (const a of body.attachments.filter((x) => !x.inline)) {
      const o = await r2Get(ctx, a.key);
      if (o) attachments.push({ filename: a.filename, contentType: a.contentType, content: new Uint8Array(await o.arrayBuffer()) });
    }
  }
  const signature = from.signature ? `\n\n-- \n${from.signature}` : "";
  const text = (f.text ?? "") + (signature && !(f.text ?? "").includes(from.signature) ? signature : "");
  return {
    mailboxId: mb.id, from: from.address, fromName: from.display_name, to: to.display, cc: cc.display, bcc: bcc.display,
    subject: f.subject ?? "", text, html: f.html ?? null, inReplyTo: reply, attachments,
  };
}

async function shouldHold(ctx: OpCtx, recipients: string[]): Promise<{ hold: boolean; reason?: string }> {
  if (!ctx.principal.isAgent) return { hold: false };
  const u = await ctx.db.first<{ agent_send_approval: string }>("SELECT agent_send_approval FROM users WHERE id = ?", ctx.principal.userId);
  const policy = u?.agent_send_approval ?? "new_recipients";
  if (policy === "never") return { hold: false };
  if (policy === "always") return { hold: true, reason: "you asked to approve every agent send" };
  const known = await ctx.db.all<{ address: string }>(`SELECT address FROM contacts WHERE address IN (${recipients.map(() => "?").join(",")})`, ...recipients);
  const fresh = recipients.filter((r) => !known.some((k) => k.address === r));
  return fresh.length ? { hold: true, reason: `first message to ${fresh.join(", ")}` } : { hold: false };
}

export const sendHandlers: Handlers = {
  async list_drafts(ctx, input: { mailbox?: string; cursor?: string; limit?: number }) {
    const limit = input.limit ?? 50;
    const cur = decodeCursor(input.cursor);
    const mb = input.mailbox ? await requireMailbox(ctx, input.mailbox, "mail:draft") : null;
    const rows = await ctx.db.all<DraftRow>(`SELECT * FROM drafts WHERE user_id = ? ${mb ? "AND mailbox_id = ?" : ""} ${cur ? "AND (updated_at < ? OR (updated_at = ? AND id < ?))" : ""} ORDER BY updated_at DESC, id DESC LIMIT ?`,
      ctx.principal.userId, ...(mb ? [mb.id] : []), ...(cur ? [cur[0], cur[0], cur[1]] : []), limit + 1);
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return { drafts: page.map(draftOut), next_cursor: rows.length > limit && last ? encodeCursor(last.updated_at, last.id) : null };
  },

  async get_draft(ctx, input: { id: string }) {
    return draftOut(await requireDraft(ctx, input.id));
  },

  async save_draft(ctx, input: { id?: string } & DraftFields) {
    const { id: existingId, ...fields } = input;
    if (existingId) {
      const d = await requireDraft(ctx, existingId);
      const merged = { ...parseJson<DraftFields>(d.json, {}), ...fields };
      await ctx.db.run("UPDATE drafts SET json = ?, updated_at = ? WHERE id = ?", JSON.stringify(merged), ctx.now, d.id);
      return { ...draftOut({ ...d, json: JSON.stringify(merged), updated_at: ctx.now }) };
    }
    let mailbox = fields.mailbox;
    let threadId: string | null = null;
    if (fields.in_reply_to) { const orig = await requireMessage(ctx, fields.in_reply_to, "mail:read"); mailbox ??= orig.mailbox_id; threadId = orig.thread_id; }
    const mb = await requireMailbox(ctx, mailbox, "mail:draft");
    const id = newId("dr");
    await ctx.db.run("INSERT INTO drafts (id, mailbox_id, user_id, thread_id, json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)", id, mb.id, ctx.principal.userId, threadId, JSON.stringify({ ...fields, mailbox: mb.id }), ctx.now, ctx.now);
    return draftOut({ id, mailbox_id: mb.id, user_id: ctx.principal.userId, thread_id: threadId, json: JSON.stringify({ ...fields, mailbox: mb.id }), created_at: ctx.now, updated_at: ctx.now });
  },

  async delete_draft(ctx, input: { id: string }) {
    const d = await requireDraft(ctx, input.id);
    await ctx.db.run("DELETE FROM drafts WHERE id = ?", d.id);
    return { ok: true };
  },

  async send_message(ctx, input: { draft_id?: string; undo_seconds?: number } & DraftFields) {
    const { draft_id, undo_seconds, ...explicit } = input;
    let fields: DraftFields = explicit;
    let draft: DraftRow | null = null;
    if (draft_id) {
      draft = await requireDraft(ctx, draft_id);
      fields = { ...parseJson<DraftFields>(draft.json, {}), ...explicit, mailbox: explicit.mailbox ?? draft.mailbox_id };
    }
    const compose = await buildCompose(ctx, fields);
    const checked = await checkSend(ctx, compose, { userId: ctx.principal.userId, credentialId: ctx.principal.credentialId, dryRun: ctx.dryRun });
    const hold = await shouldHold(ctx, checked.recipients);
    if (ctx.dryRun) return { dry_run: true, would_send: !hold.hold, would_hold: hold.hold, hold_reason: hold.reason ?? null, from: compose.from, recipients: checked.recipients, subject: compose.subject, attachments: compose.attachments?.length ?? 0 };
    const settings = await getSettings(ctx);
    const undo = undo_seconds ?? (ctx.principal.isAgent ? 0 : settings.undo_send_seconds);
    const r = await queueSend(ctx, compose, { userId: ctx.principal.userId, credentialId: ctx.principal.credentialId, origin: "user", undoSeconds: undo, hold: hold.hold, holdReason: hold.reason, idempotencyKey: ctx.idempotencyKey });
    if (draft) await ctx.db.run("DELETE FROM drafts WHERE id = ?", draft.id);
    await audit(ctx, ctx.principal, r.status === "held" ? "message.held" : "message.send", r.outboxId, { from: compose.from, to: checked.recipients, subject: compose.subject.slice(0, 200), hold_reason: hold.reason });
    return { id: r.outboxId, message_id: r.messageId, thread_id: r.threadId, status: r.status, send_after: r.sendAfter, approval_id: r.approvalId, ...(hold.reason ? { hold_reason: hold.reason } : {}) };
  },

  async list_outbox(ctx, input: { status?: OutboxStatus; cursor?: string; limit?: number }) {
    const limit = input.limit ?? 50;
    const cur = decodeCursor(input.cursor);
    const rows = await ctx.db.all<{ id: string; message_id: string; mailbox_id: string; from_addr: string; recipients_json: string; status: OutboxStatus; origin: string; send_after: number; attempts: number; last_error: string | null; created_at: number; updated_at: number; subject: string }>(
      `SELECT o.*, m.subject FROM outbox o LEFT JOIN messages m ON m.id = o.message_id WHERE o.user_id = ? ${input.status ? "AND o.status = ?" : ""} ${cur ? "AND (o.created_at < ? OR (o.created_at = ? AND o.id < ?))" : ""} ORDER BY o.created_at DESC, o.id DESC LIMIT ?`,
      ctx.principal.userId, ...(input.status ? [input.status] : []), ...(cur ? [cur[0], cur[0], cur[1]] : []), limit + 1);
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return { outbox: page.map((o) => ({ id: o.id, message_id: o.message_id, mailbox_id: o.mailbox_id, from: o.from_addr, to: parseJson<string[]>(o.recipients_json, []), subject: o.subject, status: o.status, origin: o.origin, send_after: o.send_after, attempts: o.attempts, last_error: o.last_error, created_at: o.created_at })), next_cursor: rows.length > limit && last ? encodeCursor(last.created_at, last.id) : null };
  },

  async cancel_send(ctx, input: { id: string }) {
    const ob = await ctx.db.first<{ id: string; user_id: string; status: OutboxStatus; send_after: number; message_id: string; mailbox_id: string }>("SELECT id, user_id, status, send_after, message_id, mailbox_id FROM outbox WHERE id = ?", input.id);
    if (!ob || ob.user_id !== ctx.principal.userId) throw new ApiError("not_found", "no such outbox entry");
    if (!isCancellable(ob, ctx.now)) throw new ApiError("conflict", ob.status === "sent" || ob.status === "sending" ? "too late: it has already left" : `it is ${ob.status}`);
    const done = await ctx.db.run("UPDATE outbox SET status = 'cancelled', updated_at = ? WHERE id = ? AND status IN ('queued', 'held')", ctx.now, ob.id);
    if (!done.meta.changes) throw new ApiError("conflict", "too late: it has already left");
    const m = await ctx.db.first<{ to_json: string; cc_json: string; bcc_json: string; subject: string; from_addr: string; parsed_key: string; thread_id: string; in_reply_to_hdr: string | null }>("SELECT to_json, cc_json, bcc_json, subject, from_addr, parsed_key, thread_id, in_reply_to_hdr FROM messages WHERE id = ?", ob.message_id);
    let draftId: string | null = null;
    if (m) {
      const body = await loadBody(ctx, m.parsed_key);
      const replied = m.in_reply_to_hdr ? await ctx.db.first<{ id: string }>("SELECT id FROM messages WHERE mailbox_id = ? AND message_id_hdr = ?", ob.mailbox_id, m.in_reply_to_hdr) : null;
      draftId = newId("dr");
      await ctx.db.run("INSERT INTO drafts (id, mailbox_id, user_id, thread_id, json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)", draftId, ob.mailbox_id, ctx.principal.userId, replied ? m.thread_id : null,
        JSON.stringify({ from: m.from_addr, to: parseJson(m.to_json, []), cc: parseJson(m.cc_json, []), bcc: parseJson(m.bcc_json, []), subject: m.subject, text: body.text, html: body.html ?? undefined, mailbox: ob.mailbox_id, ...(replied ? { in_reply_to: replied.id } : {}) }), ctx.now, ctx.now);
      await deleteMessageRows(ctx, [ob.message_id]);
    }
    await ctx.db.run("UPDATE approvals SET status = 'denied', decided_at = ?, decided_by = ?, note = 'cancelled by sender' WHERE target_id = ? AND status = 'pending'", ctx.now, ctx.principal.userId, ob.id);
    notify(ctx, { type: "outbox.changed", mailbox: ob.mailbox_id, id: ob.id, status: "cancelled" });
    return { ok: true, draft_id: draftId };
  },

  async list_approvals(ctx, input: { status?: string }) {
    await ctx.db.run("UPDATE approvals SET status = 'expired' WHERE status = 'pending' AND expires_at < ?", ctx.now);
    const rows = await ctx.db.all<{ id: string; kind: string; target_id: string; summary_json: string; requested_by: string; status: string; note: string; created_at: number; expires_at: number; decided_at: number | null }>(
      "SELECT a.*, c.name AS credential_name FROM approvals a LEFT JOIN credentials c ON c.id = a.requested_by WHERE a.user_id = ? AND a.status = ? ORDER BY a.created_at DESC LIMIT 200", ctx.principal.userId, input.status ?? "pending");
    return { approvals: rows.map((a) => ({ ...a, summary: parseJson(a.summary_json, {}), summary_json: undefined })) };
  },

  async decide_approval(ctx, input: { id: string; approve: boolean; note?: string }) {
    requireHuman(ctx, "Approving held actions");
    const a = await ctx.db.first<{ id: string; user_id: string; kind: string; target_id: string; status: string; expires_at: number; summary_json: string }>("SELECT id, user_id, kind, target_id, status, expires_at, summary_json FROM approvals WHERE id = ?", input.id);
    if (!a || a.user_id !== ctx.principal.userId) throw new ApiError("not_found", "no such approval");
    if (a.status !== "pending") throw new ApiError("conflict", `already ${a.status}`);
    if (a.expires_at < ctx.now) { await ctx.db.run("UPDATE approvals SET status = 'expired' WHERE id = ?", a.id); throw new ApiError("conflict", "it expired"); }
    await ctx.db.run("UPDATE approvals SET status = ?, decided_at = ?, decided_by = ?, note = ? WHERE id = ?", input.approve ? "approved" : "denied", ctx.now, ctx.principal.userId, input.note ?? "", a.id);
    if (a.kind === "send") {
      const ob = await ctx.db.first<{ mailbox_id: string; message_id: string }>("SELECT mailbox_id, message_id FROM outbox WHERE id = ? AND status = 'held'", a.target_id);
      if (ob) {
        if (input.approve) {
          await ctx.db.batch([["UPDATE outbox SET status = 'queued', send_after = ?, updated_at = ? WHERE id = ?", [ctx.now, ctx.now, a.target_id]], ["UPDATE messages SET status = 'queued' WHERE id = ?", [ob.message_id]]]);
          await enqueueOutbound(ctx, a.target_id, 0);
        } else {
          await ctx.db.batch([["UPDATE outbox SET status = 'cancelled', updated_at = ? WHERE id = ?", [ctx.now, a.target_id]], ["UPDATE messages SET status = 'cancelled' WHERE id = ?", [ob.message_id]]]);
        }
        notify(ctx, { type: "outbox.changed", mailbox: ob.mailbox_id, id: a.target_id });
      }
    } else if (a.kind === "rule_enable" && input.approve) {
      const { applyRuleState } = await import("./rules.ts");
      await applyRuleState(ctx, a.target_id, "live", parseJson<{ version?: number }>(a.summary_json, {}).version);
    }
    await audit(ctx, ctx.principal, input.approve ? "approval.approve" : "approval.deny", a.id, { kind: a.kind, target: a.target_id });
    return { ok: true, status: input.approve ? "approved" : "denied" };
  },

  async list_suppressions(ctx) {
    return { suppressions: await ctx.db.all("SELECT id, address, reason, source, created_at, expires_at FROM suppressions WHERE expires_at IS NULL OR expires_at > ? ORDER BY created_at DESC LIMIT 1000", ctx.now) };
  },

  async delete_suppression(ctx, input: { id: string }) {
    const s = await ctx.db.first<{ address: string }>("SELECT address FROM suppressions WHERE id = ?", input.id);
    if (!s) throw new ApiError("not_found", "no such suppression");
    await ctx.db.run("DELETE FROM suppressions WHERE id = ?", input.id);
    await audit(ctx, ctx.principal, "suppression.delete", s.address);
    return { ok: true, note: "Cloudflare keeps its own suppression list too; remove the address there if sends still fail." };
  },
};
