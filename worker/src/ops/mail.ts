// Reading and organizing mail (PLAN §6, §10).
import { SCOPES, roleScopes, type Scope, type ThreadSummary } from "@cloudmail/spec";
import { unguarded } from "../auth/principal.ts";
import { mailboxesFor, requireHuman, requireMailbox, requireMessage, requireThread, type MessageRow } from "../access.ts";
import { audit } from "../audit.ts";
import { r2Get } from "../db.ts";
import { ApiError } from "../errors.ts";
import { HTML_CSP, proxyUrl, sanitizeHtml } from "../mail/html.ts";
import { routesToMailbox } from "../pipeline/addresses.ts";
import { compileQuery } from "../mail/search.ts";
import { ensureLabel, loadBody } from "../mail/store.ts";
import { notify } from "../durable/hub.ts";
import { instanceSecret } from "../secrets.ts";
import { b64u, newId, parseJson } from "../util.ts";
import type { Handlers, OpCtx } from "./types.ts";

const PAGE = 50;

export function encodeCursor(t: number, id: string) { return b64u(new TextEncoder().encode(JSON.stringify([t, id]))); }
export function decodeCursor(c: string | undefined): [number, string] | null {
  if (!c) return null;
  try {
    const v = JSON.parse(atob(c.replace(/-/g, "+").replace(/_/g, "/"))) as unknown;
    if (Array.isArray(v) && typeof v[0] === "number" && typeof v[1] === "string") return [v[0], v[1]];
  } catch { /* fall through */ }
  throw new ApiError("bad_request", "invalid cursor");
}

export async function labelsByMessage(ctx: OpCtx, ids: string[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (!ids.length) return out;
  const rows = await ctx.db.all<{ message_id: string; name: string }>(`SELECT ml.message_id, l.name FROM message_labels ml JOIN labels l ON l.id = ml.label_id WHERE ml.message_id IN (${ids.map(() => "?").join(",")})`, ...ids);
  for (const r of rows) out.set(r.message_id, [...(out.get(r.message_id) ?? []), r.name]);
  return out;
}

export function messageSummary(m: MessageRow, labels: string[]) {
  return {
    id: m.id, thread_id: m.thread_id, mailbox_id: m.mailbox_id, direction: m.direction,
    from: { address: m.from_addr, name: m.from_name }, to: parseJson<string[]>(m.to_json, []), cc: parseJson<string[]>(m.cc_json, []),
    subject: m.subject, snippet: m.snippet, date: m.sent_at, received_at: m.received_at,
    unread: !!m.unread, starred: !!m.starred, archived: !!m.archived, trashed: !!m.trashed, spam: !!m.spam,
    has_attachments: !!m.has_attach, labels, status: m.status, size: m.size,
  };
}

async function fullMessage(ctx: OpCtx, m: MessageRow, labels: string[]) {
  const body = await loadBody(ctx, m.parsed_key);
  const visible = body.attachments.map((a, index) => ({ ...a, index })).filter((a) => !a.inline);
  return {
    ...messageSummary(m, labels),
    bcc: parseJson<string[]>(m.bcc_json, []),
    reply_to: m.reply_to || null,
    message_id: m.message_id_hdr, in_reply_to: m.in_reply_to_hdr, references: m.references_hdr ? m.references_hdr.split(" ") : [],
    auth: parseJson<Record<string, string>>(m.auth_json, {}),
    ...(m.redacted ? { redacted_card_numbers: m.redacted } : {}),
    text: body.text,
    has_html: !!body.html,
    attachments: visible.map((a) => ({ index: a.index, filename: a.filename, content_type: a.contentType, size: a.size, url: `/v1/messages/${m.id}/attachments/${a.index}` })),
    untrusted_content: true,
  };
}

export interface ModifyInput { add_labels?: string[]; remove_labels?: string[]; archive?: boolean; star?: boolean; read?: boolean; trash?: boolean }

function modifySql(input: ModifyInput) {
  const sets: string[] = [];
  const params: number[] = [];
  if (input.archive !== undefined) { sets.push("archived = ?"); params.push(input.archive ? 1 : 0); }
  if (input.star !== undefined) { sets.push("starred = ?"); params.push(input.star ? 1 : 0); }
  if (input.read !== undefined) { sets.push("unread = ?"); params.push(input.read ? 0 : 1); }
  if (input.trash !== undefined) { sets.push("trashed = ?"); params.push(input.trash ? 1 : 0); }
  return { sets, params };
}

export async function applyModify(ctx: OpCtx, rows: Pick<MessageRow, "id" | "mailbox_id">[], input: ModifyInput) {
  const { sets, params } = modifySql(input);
  const stmts: [string, (string | number)[]][] = [];
  if (sets.length) for (const r of rows) stmts.push([`UPDATE messages SET ${sets.join(", ")} WHERE id = ?`, [...params, r.id]]);
  const byMailbox = new Map<string, string[]>();
  for (const r of rows) byMailbox.set(r.mailbox_id, [...(byMailbox.get(r.mailbox_id) ?? []), r.id]);
  for (const [mb, ids] of byMailbox) {
    for (const name of input.add_labels ?? []) {
      const lid = await ensureLabel(ctx, mb, name);
      for (const id of ids) stmts.push(["INSERT OR IGNORE INTO message_labels (message_id, label_id) VALUES (?, ?)", [id, lid]]);
    }
    for (const name of input.remove_labels ?? []) {
      const l = await ctx.db.first<{ id: string }>("SELECT id FROM labels WHERE mailbox_id = ? AND name = ? COLLATE NOCASE", mb, name);
      if (l) for (const id of ids) stmts.push(["DELETE FROM message_labels WHERE message_id = ? AND label_id = ?", [id, l.id]]);
    }
  }
  await ctx.db.batch(stmts);
  for (const [mb, ids] of byMailbox) notify(ctx, { type: "messages.modified", mailbox: mb, ids: ids.slice(0, 500) });
  return { modified: rows.length };
}

export function cursorWhere(timeCol: string, idCol: string, cursor: string | undefined, kw: "AND" | "HAVING" = "AND"): { sql: string; params: (string | number)[] } {
  const cur = decodeCursor(cursor);
  return cur ? { sql: `${kw} (${timeCol} < ? OR (${timeCol} = ? AND ${idCol} < ?))`, params: [cur[0], cur[0], cur[1]] } : { sql: "", params: [] };
}

export function paginate<T>(rows: T[], limit: number, cursorOf: (last: T) => [number, string]): { page: T[]; next_cursor: string | null } {
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  return { page, next_cursor: rows.length > limit && last ? encodeCursor(...cursorOf(last)) : null };
}

type SearchInput = { q?: string; mailbox?: string; cursor?: string; limit?: number };

async function prepareSearch(ctx: OpCtx, input: SearchInput) {
  const mbs = input.mailbox ? [await requireMailbox(ctx, input.mailbox, "mail:read")] : await mailboxesFor(ctx, "mail:read");
  const c = compileQuery(input.q ?? "", mbs.map((m) => m.id), ctx.now);
  const limit = input.limit ?? PAGE;
  return { c, limit };
}

async function requireLabel(ctx: OpCtx, id: string) {
  const l = await ctx.db.first<{ mailbox_id: string }>("SELECT mailbox_id FROM labels WHERE id = ?", id);
  if (!l) throw new ApiError("not_found", "no such label");
  await requireMailbox(ctx, l.mailbox_id, "mail:organize");
  return l;
}

export const mailHandlers: Handlers = {
  async whoami(ctx) {
    const p = ctx.principal;
    const user = await ctx.db.first<{ name: string; dba_account: string | null; agent_send_approval: string }>("SELECT name, dba_account, agent_send_approval FROM users WHERE id = ?", p.userId);
    return {
      user_id: p.userId, name: p.name, role: p.role, kind: p.kind, agent: p.isAgent, credential_id: p.credentialId, device: p.deviceName,
      dba_account: user?.dba_account ?? null, agent_send_approval: user?.agent_send_approval ?? "new_recipients",
      scopes: SCOPES.filter((s) => unguarded(p).holds(s as Scope)), role_scopes: roleScopes(p.role),
      mailboxes: (await mailboxesFor(ctx, "mail:read")).map((m) => ({ id: m.id, name: m.name })),
    };
  },

  async list_mailboxes(ctx) {
    const mbs = await mailboxesFor(ctx, "mail:read");
    if (!mbs.length) return { mailboxes: [] };
    const counts = await ctx.db.all<{ mailbox_id: string; unread: number; inbox: number }>(
      `SELECT mailbox_id, SUM(CASE WHEN unread = 1 AND direction = 'in' AND archived = 0 AND trashed = 0 AND spam = 0 THEN 1 ELSE 0 END) AS unread, SUM(CASE WHEN direction = 'in' AND archived = 0 AND trashed = 0 AND spam = 0 THEN 1 ELSE 0 END) AS inbox FROM messages WHERE mailbox_id IN (${mbs.map(() => "?").join(",")}) GROUP BY mailbox_id`, ...mbs.map((m) => m.id));
    const addrs = await ctx.db.all<{ address: string; routes: string; display_name: string; send_allowed: number }>("SELECT address, routes, display_name, send_allowed FROM addresses WHERE enabled = 1");
    return {
      mailboxes: mbs.map((m) => {
        const c = counts.find((x) => x.mailbox_id === m.id);
        const addresses = addrs.filter((a) => routesToMailbox(a.routes, m.id)).map((a) => ({ address: a.address, display_name: a.display_name, send_allowed: !!a.send_allowed }));
        return { id: m.id, name: m.name, unread: c?.unread ?? 0, inbox: c?.inbox ?? 0, addresses };
      }),
    };
  },

  async list_threads(ctx, input: SearchInput) {
    const { c, limit } = await prepareSearch(ctx, input);
    const cw = cursorWhere("MAX(m.received_at)", "m.thread_id", input.cursor, "HAVING");
    const rows = await ctx.db.all<{ thread_id: string; last: number }>(
      `SELECT m.thread_id, MAX(m.received_at) AS last FROM messages m WHERE ${c.where} GROUP BY m.thread_id ${cw.sql} ORDER BY last DESC, m.thread_id DESC LIMIT ?`,
      ...c.params, ...cw.params, limit + 1);
    const { page, next_cursor } = paginate(rows, limit, (r) => [r.last, r.thread_id]);
    const ids = page.map((r) => r.thread_id);
    let threads: ThreadSummary[] = [];
    if (ids.length) {
      const ph = ids.map(() => "?").join(",");
      const agg = await ctx.db.all<{ thread_id: string; n: number; unread: number; starred: number; attach: number }>(`SELECT thread_id, COUNT(*) AS n, SUM(unread) AS unread, MAX(starred) AS starred, MAX(has_attach) AS attach FROM messages WHERE thread_id IN (${ph}) AND trashed = 0 GROUP BY thread_id`, ...ids);
      const latest = await ctx.db.all<MessageRow>(`SELECT m.* FROM messages m WHERE m.thread_id IN (${ph}) AND m.received_at = (SELECT MAX(received_at) FROM messages x WHERE x.thread_id = m.thread_id)`, ...ids);
      const people = await ctx.db.all<{ thread_id: string; from_addr: string; from_name: string; direction: string }>(`SELECT DISTINCT thread_id, from_addr, from_name, direction FROM messages WHERE thread_id IN (${ph}) ORDER BY received_at`, ...ids);
      const tl = await ctx.db.all<{ thread_id: string; name: string }>(`SELECT DISTINCT m.thread_id, l.name FROM messages m JOIN message_labels ml ON ml.message_id = m.id JOIN labels l ON l.id = ml.label_id WHERE m.thread_id IN (${ph})`, ...ids);
      const subj = await ctx.db.all<{ id: string; subject: string; mailbox_id: string }>(`SELECT id, subject, mailbox_id FROM threads WHERE id IN (${ph})`, ...ids);
      threads = page.map((r) => {
        const a = agg.find((x) => x.thread_id === r.thread_id);
        const l = latest.find((x) => x.thread_id === r.thread_id);
        const t = subj.find((x) => x.id === r.thread_id);
        return {
          id: r.thread_id, mailbox_id: t?.mailbox_id, subject: t?.subject ?? l?.subject ?? "", snippet: l?.snippet ?? "", last_at: r.last,
          messages: a?.n ?? 0, unread: a?.unread ?? 0, starred: !!a?.starred, has_attachments: !!a?.attach,
          archived: !!l?.archived, trashed: !!l?.trashed, spam: !!l?.spam,
          participants: people.filter((p) => p.thread_id === r.thread_id).map((p) => (p.direction === "out" ? "me" : p.from_name || p.from_addr)).filter((v, i, xs) => xs.indexOf(v) === i).slice(0, 5),
          labels: tl.filter((x) => x.thread_id === r.thread_id).map((x) => x.name),
          latest_message_id: l?.id,
        };
      });
    }
    return { threads, next_cursor, warnings: c.warnings };
  },

  async search_messages(ctx, input: SearchInput) {
    const { c, limit } = await prepareSearch(ctx, input);
    const cw = cursorWhere("m.received_at", "m.id", input.cursor);
    const rows = await ctx.db.all<MessageRow>(`SELECT m.* FROM messages m WHERE ${c.where} ${cw.sql} ORDER BY m.received_at DESC, m.id DESC LIMIT ?`, ...c.params, ...cw.params, limit + 1);
    const { page, next_cursor } = paginate(rows, limit, (m) => [m.received_at, m.id]);
    const labels = await labelsByMessage(ctx, page.map((m) => m.id));
    return { messages: page.map((m) => messageSummary(m, labels.get(m.id) ?? [])), next_cursor, warnings: c.warnings };
  },

  async get_thread(ctx, input: { id: string }) {
    const t = await requireThread(ctx, input.id, "mail:read");
    const rows = await ctx.db.all<MessageRow>("SELECT * FROM messages WHERE thread_id = ? ORDER BY received_at, seq", t.id);
    const labels = await labelsByMessage(ctx, rows.map((m) => m.id));
    return { id: t.id, mailbox_id: t.mailbox_id, subject: t.subject, last_at: t.last_at, messages: await Promise.all(rows.map((m) => fullMessage(ctx, m, labels.get(m.id) ?? []))), untrusted_content: true };
  },

  async get_message(ctx, input: { id: string }) {
    const m = await requireMessage(ctx, input.id, "mail:read");
    const labels = await labelsByMessage(ctx, [m.id]);
    return fullMessage(ctx, m, labels.get(m.id) ?? []);
  },

  async get_message_raw(ctx, input: { id: string; original?: boolean }) {
    const m = await requireMessage(ctx, input.id, "mail:read");
    let key = m.raw_key;
    if (input.original) {
      // The unredacted original (PLAN §8): only for admins signed in as people.
      requireHuman(ctx, "Reading the unredacted original");
      if (ctx.principal.role !== "owner" && ctx.principal.role !== "admin") throw new ApiError("forbidden", "only admins can read unredacted originals", { reason: "admin_only" });
      if (!m.original_key) throw new ApiError("not_found", m.redacted ? "the original was not kept" : "this message was not redacted; its source is the original");
      key = m.original_key;
      await audit(ctx, ctx.principal, "message.original_read", m.id);
    }
    if (!key) throw new ApiError("not_found", "this message has no stored source");
    const obj = await r2Get(ctx, key);
    if (!obj) throw new ApiError("not_found", "the message source is missing from storage");
    return new Response(obj.body, { headers: { "content-type": "message/rfc822", "content-disposition": `attachment; filename="${m.id}.eml"`, "cache-control": "private, max-age=3600" } });
  },

  async get_message_html(ctx, input: { id: string; images?: boolean }) {
    const m = await requireMessage(ctx, input.id, "mail:read");
    const body = await loadBody(ctx, m.parsed_key);
    const cid: Record<string, string> = {};
    for (const a of body.attachments) {
      if (!a.contentId || a.size > 1_000_000 || !a.contentType.startsWith("image/")) continue;
      const obj = await r2Get(ctx, a.key);
      if (obj) { const bytes = new Uint8Array(await obj.arrayBuffer()); let s = ""; for (const b of bytes) s += String.fromCharCode(b); cid[a.contentId.replace(/^<|>$/g, "")] = `data:${a.contentType};base64,${btoa(s)}`; }
    }
    const html = body.html ?? `<pre style="white-space:pre-wrap;font:14px/1.5 system-ui">${body.text.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]!)}</pre>`;
    const secret = await instanceSecret(ctx);
    const r = await sanitizeHtml(html, { images: !!input.images, cid, proxy: (u) => proxyUrl(secret, u) });
    const doc = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${HTML_CSP}"><base target="_blank"><style>body{margin:0;font:14px/1.5 system-ui,sans-serif;word-wrap:break-word}img{max-width:100%;height:auto}</style></head><body>${r.html}</body></html>`;
    return new Response(doc, { headers: { "content-type": "text/html; charset=utf-8", "content-security-policy": `${HTML_CSP}; sandbox allow-popups allow-popups-to-escape-sandbox`, "x-blocked-images": String(r.blockedImages), "cache-control": "private, no-store", "x-content-type-options": "nosniff" } });
  },

  async get_attachment(ctx, input: { id: string; index: number }) {
    const m = await requireMessage(ctx, input.id, "mail:read");
    const body = await loadBody(ctx, m.parsed_key);
    const a = body.attachments[input.index];
    if (!a) throw new ApiError("not_found", "no such attachment");
    const obj = await r2Get(ctx, a.key);
    if (!obj) throw new ApiError("not_found", "the attachment is missing from storage");
    const safeName = a.filename.replace(/["\r\n\\]/g, "_");
    return new Response(obj.body, { headers: { "content-type": a.contentType.startsWith("text/html") ? "text/plain; charset=utf-8" : a.contentType, "content-disposition": `attachment; filename="${safeName}"; filename*=UTF-8''${encodeURIComponent(a.filename)}`, "x-content-type-options": "nosniff", "content-security-policy": "sandbox", "cache-control": "private, max-age=3600" } });
  },

  async modify_messages(ctx, input: { ids: string[] } & ModifyInput) {
    const rows = await Promise.all([...new Set(input.ids)].map((id) => requireMessage(ctx, id, "mail:organize")));
    return applyModify(ctx, rows, input);
  },

  async modify_thread(ctx, input: { id: string } & ModifyInput) {
    const t = await requireThread(ctx, input.id, "mail:organize");
    const rows = await ctx.db.all<{ id: string; mailbox_id: string }>("SELECT id, mailbox_id FROM messages WHERE thread_id = ?", t.id);
    return applyModify(ctx, rows, input);
  },

  async list_labels(ctx, input: { mailbox?: string }) {
    const mbs = input.mailbox ? [await requireMailbox(ctx, input.mailbox, "mail:read")] : await mailboxesFor(ctx, "mail:read");
    if (!mbs.length) return { labels: [] };
    const ph = mbs.map(() => "?").join(",");
    const rows = await ctx.db.all<{ id: string; mailbox_id: string; name: string; color: string; total: number; unread: number }>(
      `SELECT l.id, l.mailbox_id, l.name, l.color, COUNT(m.id) AS total, COALESCE(SUM(CASE WHEN m.unread = 1 AND m.trashed = 0 THEN 1 ELSE 0 END), 0) AS unread FROM labels l LEFT JOIN message_labels ml ON ml.label_id = l.id LEFT JOIN messages m ON m.id = ml.message_id WHERE l.mailbox_id IN (${ph}) GROUP BY l.id ORDER BY l.name COLLATE NOCASE`, ...mbs.map((m) => m.id));
    return { labels: rows };
  },

  async create_label(ctx, input: { name: string; color?: string; mailbox?: string }) {
    const mb = await requireMailbox(ctx, input.mailbox, "mail:organize");
    const exists = await ctx.db.first("SELECT 1 FROM labels WHERE mailbox_id = ? AND name = ? COLLATE NOCASE", mb.id, input.name.trim());
    if (exists) throw new ApiError("conflict", `label ${input.name} already exists`);
    const id = newId("lb");
    await ctx.db.run("INSERT INTO labels (id, mailbox_id, name, color, created_at) VALUES (?, ?, ?, ?, ?)", id, mb.id, input.name.trim(), input.color ?? "#888888", ctx.now);
    return { id, mailbox_id: mb.id, name: input.name.trim(), color: input.color ?? "#888888" };
  },

  async update_label(ctx, input: { id: string; name?: string; color?: string }) {
    await requireLabel(ctx, input.id);
    if (input.name !== undefined) await ctx.db.run("UPDATE labels SET name = ? WHERE id = ?", input.name.trim(), input.id);
    if (input.color !== undefined) await ctx.db.run("UPDATE labels SET color = ? WHERE id = ?", input.color, input.id);
    return { ok: true };
  },

  async delete_label(ctx, input: { id: string }) {
    await requireLabel(ctx, input.id);
    await ctx.db.batch([["DELETE FROM message_labels WHERE label_id = ?", [input.id]], ["DELETE FROM labels WHERE id = ?", [input.id]]]);
    return { ok: true };
  },

  async list_contacts(ctx, input: { q?: string; limit?: number }) {
    const q = (input.q ?? "").toLowerCase();
    const rows = await ctx.db.all<{ address: string; name: string; sent_count: number; last_sent_at: number }>(
      `SELECT address, name, sent_count, last_sent_at FROM contacts ${q ? "WHERE address LIKE ? OR name LIKE ?" : ""} ORDER BY sent_count DESC, last_sent_at DESC LIMIT ?`, ...(q ? [`%${q}%`, `%${q}%`] : []), input.limit ?? 20);
    return { contacts: rows };
  },
};
