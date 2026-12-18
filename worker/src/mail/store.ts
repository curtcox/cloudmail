// Store a message in a mailbox: thread it, keep the parsed body and attachments in R2, index it.
import { r2Get, r2Put, type Svc } from "../db.ts";
import { bareAddress, newId, normalizeSubject, parseJson, sha256Hex } from "../util.ts";
import { snippetOf, type ParsedMail } from "./parse.ts";

export interface StoredAttachment { filename: string; contentType: string; size: number; key: string; contentId: string | null; inline: boolean }
export interface StoredBody { text: string; html: string | null; attachments: StoredAttachment[] }

export interface StoreInput {
  mailboxId: string;
  direction: "in" | "out";
  parsed: ParsedMail;
  rawKey: string | null;
  recipient: string;
  size: number;
  receivedAt: number;
  status?: string;
  unread?: boolean;
  archived?: boolean;
  userId?: string | null;
  credentialId?: string | null;
  bcc?: string[];
  /** Force a thread (replies composed here). */
  threadId?: string | null;
  /** Card numbers replaced before storage, and the kept original's key (PLAN §8). */
  redacted?: number;
  originalKey?: string | null;
}

export interface Stored { id: string; threadId: string; seq: number; duplicate: boolean }

const THREAD_WINDOW_MS = 14 * 86_400_000;

async function findThread(svc: Svc, inp: StoreInput): Promise<string | null> {
  if (inp.threadId) return inp.threadId;
  const refs = [...new Set([inp.parsed.inReplyTo, ...inp.parsed.references].filter((x): x is string => !!x))].slice(-20);
  if (refs.length) {
    const row = await svc.db.first<{ thread_id: string }>(`SELECT thread_id FROM messages WHERE mailbox_id = ? AND message_id_hdr IN (${refs.map(() => "?").join(",")}) ORDER BY received_at DESC LIMIT 1`, inp.mailboxId, ...refs);
    if (row) return row.thread_id;
  }
  const norm = normalizeSubject(inp.parsed.subject);
  // Same subject and a shared correspondent within two weeks: the way Gmail groups replies whose
  // clients dropped the References header.
  const replyLike = refs.length > 0 || /^\s*(re|fw|fwd|aw|sv)\s*(\[\d+\])?\s*:/i.test(inp.parsed.subject);
  if (norm && replyLike) {
    const people = [inp.parsed.from, ...inp.parsed.to.map(bareAddress), ...inp.parsed.cc.map(bareAddress)].filter(Boolean).slice(0, 50);
    if (people.length) {
      const row = await svc.db.first<{ id: string }>(
        `SELECT t.id FROM threads t WHERE t.mailbox_id = ? AND t.subject_norm = ? AND t.last_at > ? AND EXISTS (SELECT 1 FROM messages m WHERE m.thread_id = t.id AND (m.from_addr IN (${people.map(() => "?").join(",")}) OR m.recipient IN (${people.map(() => "?").join(",")}))) ORDER BY t.last_at DESC LIMIT 1`,
        inp.mailboxId, norm, inp.receivedAt - THREAD_WINDOW_MS, ...people, ...people);
      if (row) return row.id;
    }
  }
  return null;
}

export async function storeMessage(svc: Svc, inp: StoreInput): Promise<Stored> {
  const p = inp.parsed;
  if (inp.direction === "in" && p.messageId) {
    const dup = await svc.db.first<{ id: string; thread_id: string; seq: number }>("SELECT id, thread_id, seq FROM messages WHERE mailbox_id = ? AND message_id_hdr = ? AND direction = 'in'", inp.mailboxId, p.messageId);
    if (dup) return { id: dup.id, threadId: dup.thread_id, seq: dup.seq, duplicate: true };
  }
  const id = newId("m");
  let threadId = await findThread(svc, inp);
  const stmts: [string, (string | number | null)[]][] = [];
  if (!threadId) {
    threadId = newId("t");
    stmts.push(["INSERT INTO threads (id, mailbox_id, subject, subject_norm, last_at, created_at) VALUES (?, ?, ?, ?, ?, ?)", [threadId, inp.mailboxId, p.subject.slice(0, 998), normalizeSubject(p.subject), inp.receivedAt, inp.receivedAt]]);
  } else {
    stmts.push(["UPDATE threads SET last_at = MAX(last_at, ?) WHERE id = ?", [inp.receivedAt, threadId]]);
  }
  const attachments: StoredAttachment[] = [];
  for (const a of p.attachments) {
    const key = `att/${await sha256Hex(a.content)}`;
    await r2Put(svc, key, a.content, { httpMetadata: { contentType: a.contentType } });
    attachments.push({ filename: a.filename, contentType: a.contentType, size: a.size, key, contentId: a.contentId, inline: a.inline });
  }
  const body: StoredBody = { text: p.text, html: p.html, attachments };
  const parsedKey = `parsed/${id}.json`;
  await r2Put(svc, parsedKey, JSON.stringify(body), { httpMetadata: { contentType: "application/json" } });
  const visible = attachments.filter((a) => !a.inline);
  stmts.push(["INSERT INTO messages (id, mailbox_id, thread_id, direction, message_id_hdr, in_reply_to_hdr, references_hdr, raw_key, parsed_key, recipient, from_addr, from_name, to_json, cc_json, bcc_json, reply_to, subject, snippet, sent_at, received_at, size, has_attach, attachments_json, auth_json, status, unread, archived, user_id, credential_id, redacted, original_key) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", [
    id, inp.mailboxId, threadId, inp.direction, p.messageId, p.inReplyTo, p.references.join(" ") || null, inp.rawKey, parsedKey, inp.recipient.toLowerCase(),
    p.from, p.fromName.slice(0, 200), JSON.stringify(p.to), JSON.stringify(p.cc), JSON.stringify(inp.bcc ?? p.bcc), p.replyTo, p.subject.slice(0, 998), snippetOf(p.text),
    p.date ?? inp.receivedAt, inp.receivedAt, inp.size, visible.length ? 1 : 0, JSON.stringify(visible.map(({ filename, contentType, size }) => ({ filename, contentType, size }))),
    JSON.stringify(p.auth), inp.status ?? (inp.direction === "in" ? "received" : "sent"), (inp.unread ?? inp.direction === "in") ? 1 : 0, inp.archived ? 1 : 0, inp.userId ?? null, inp.credentialId ?? null, inp.redacted ?? 0, inp.originalKey ?? null,
  ]]);
  const rs = await svc.db.batch(stmts);
  const seq = Number(rs[rs.length - 1]!.meta.last_row_id);
  const addrs = [p.fromName, p.from, ...p.to, ...p.cc].join(" ");
  await svc.db.run("INSERT INTO message_fts (rowid, subject, addrs, body) VALUES (?, ?, ?, ?)", seq, p.subject, addrs, `${p.text.slice(0, 100_000)} ${visible.map((a) => a.filename).join(" ")}`);
  return { id, threadId, seq, duplicate: false };
}

export async function loadBody(svc: Svc, parsedKey: string | null): Promise<StoredBody> {
  if (!parsedKey) return { text: "", html: null, attachments: [] };
  const obj = await r2Get(svc, parsedKey);
  return obj ? parseJson<StoredBody>(await obj.text(), { text: "", html: null, attachments: [] }) : { text: "", html: null, attachments: [] };
}

export async function ensureLabel(svc: Svc, mailboxId: string, name: string): Promise<string> {
  const clean = name.trim().slice(0, 100);
  const row = await svc.db.first<{ id: string }>("SELECT id FROM labels WHERE mailbox_id = ? AND name = ? COLLATE NOCASE", mailboxId, clean);
  if (row) return row.id;
  const id = newId("lb");
  await svc.db.run("INSERT OR IGNORE INTO labels (id, mailbox_id, name, created_at) VALUES (?, ?, ?, ?)", id, mailboxId, clean, svc.now);
  const again = await svc.db.first<{ id: string }>("SELECT id FROM labels WHERE mailbox_id = ? AND name = ? COLLATE NOCASE", mailboxId, clean);
  return again!.id;
}

export async function labelNames(svc: Svc, messageId: string): Promise<string[]> {
  return (await svc.db.all<{ name: string }>("SELECT l.name FROM message_labels ml JOIN labels l ON l.id = ml.label_id WHERE ml.message_id = ?", messageId)).map((r) => r.name);
}

export async function deleteMessageRows(svc: Svc, ids: string[]) {
  for (const id of ids) {
    const m = await svc.db.first<{ seq: number }>("SELECT seq FROM messages WHERE id = ?", id);
    if (!m) continue;
    await svc.db.batch([
      ["DELETE FROM message_fts WHERE rowid = ?", [m.seq]],
      ["DELETE FROM message_labels WHERE message_id = ?", [id]],
      ["DELETE FROM messages WHERE id = ?", [id]],
    ]);
  }
}
