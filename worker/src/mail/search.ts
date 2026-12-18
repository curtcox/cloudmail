// Compile a parsed Gmail-style query (spec/src/search.ts) into SQL over messages (alias m).
import { parseAge, parseDate, parseQuery, parseSize, type ParsedQuery, type SearchTerm } from "@cloudmail/spec";
import type { Param } from "../db.ts";

export interface Compiled { where: string; params: Param[]; warnings: string[] }

const like = (v: string) => `%${v.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
const ftsPhrase = (v: string, prefix: boolean) => `"${v.replace(/"/g, '""')}"${prefix ? "*" : ""}`;

function fieldSql(t: Extract<SearchTerm, { kind: "field" }>, now: number, params: Param[], warnings: string[]): string | null {
  const v = t.value;
  switch (t.field) {
    case "from": params.push(like(v), like(v)); return "(m.from_addr LIKE ? ESCAPE '\\' OR m.from_name LIKE ? ESCAPE '\\')";
    case "to": params.push(like(v)); return "m.to_json LIKE ? ESCAPE '\\'";
    case "cc": params.push(like(v)); return "m.cc_json LIKE ? ESCAPE '\\'";
    case "subject": params.push(like(v)); return "m.subject LIKE ? ESCAPE '\\'";
    case "filename": params.push(like(v)); return "m.attachments_json LIKE ? ESCAPE '\\'";
    case "label": params.push(v); return "EXISTS (SELECT 1 FROM message_labels ml JOIN labels l ON l.id = ml.label_id WHERE ml.message_id = m.id AND l.name = ? COLLATE NOCASE)";
    case "mailbox": params.push(v); return "m.mailbox_id = ?";
    case "thread": params.push(v); return "m.thread_id = ?";
    case "has":
      if (v === "attachment") return "m.has_attach = 1";
      if (v === "star") return "m.starred = 1";
      if (v === "label") return "EXISTS (SELECT 1 FROM message_labels ml WHERE ml.message_id = m.id)";
      if (v === "nolabel") return "NOT EXISTS (SELECT 1 FROM message_labels ml WHERE ml.message_id = m.id)";
      return null;
    case "is":
      if (v === "unread") return "m.unread = 1";
      if (v === "read") return "m.unread = 0";
      if (v === "starred" || v === "important") return "m.starred = 1";
      if (v === "unstarred") return "m.starred = 0";
      return null;
    case "in":
      if (v === "inbox") return "(m.direction = 'in' AND m.archived = 0 AND m.trashed = 0 AND m.spam = 0)";
      if (v === "archive") return "(m.archived = 1 AND m.trashed = 0)";
      if (v === "trash") return "m.trashed = 1";
      if (v === "sent") return "(m.direction = 'out' AND m.trashed = 0)";
      if (v === "spam") return "(m.spam = 1 AND m.trashed = 0)";
      if (v === "anywhere") return "1 = 1";
      if (v === "drafts") { warnings.push("drafts are listed with list_drafts, not search"); return "1 = 0"; }
      return null;
    case "before": case "after": {
      const d = parseDate(v);
      if (d === null) return null;
      params.push(d);
      return t.field === "before" ? "m.received_at < ?" : "m.received_at >= ?";
    }
    case "older_than": case "newer_than": {
      const a = parseAge(v);
      if (a === null) return null;
      params.push(now - a);
      return t.field === "older_than" ? "m.received_at < ?" : "m.received_at >= ?";
    }
    case "larger": case "smaller": {
      const n = parseSize(v);
      if (n === null) return null;
      params.push(n);
      return t.field === "larger" ? "m.size > ?" : "m.size < ?";
    }
  }
}

/** WHERE clause (without the word) restricted to the given mailboxes. */
export function compileQuery(q: string | ParsedQuery, mailboxIds: string[], now = Date.now()): Compiled {
  const parsed = typeof q === "string" ? parseQuery(q) : q;
  const params: Param[] = [];
  const warnings = [...parsed.warnings];
  const parts: string[] = [];
  if (mailboxIds.length === 0) return { where: "1 = 0", params: [], warnings };
  parts.push(`m.mailbox_id IN (${mailboxIds.map(() => "?").join(",")})`);
  params.push(...mailboxIds);
  const hasIn = parsed.terms.some((t) => t.kind === "field" && t.field === "in" && !t.neg);
  if (!hasIn) {
    // An empty query is the inbox; any other query searches everything but trash and spam.
    parts.push(parsed.terms.length === 0 ? "(m.direction = 'in' AND m.archived = 0 AND m.trashed = 0 AND m.spam = 0)" : "(m.trashed = 0 AND m.spam = 0)");
  }
  const positives: string[] = [];
  for (const t of parsed.terms) {
    if (t.kind === "text") {
      const expr = ftsPhrase(t.value, !t.phrase && t.value.length >= 2);
      if (t.neg) { parts.push("m.seq NOT IN (SELECT rowid FROM message_fts WHERE message_fts MATCH ?)"); params.push(expr); }
      else positives.push(expr);
      continue;
    }
    const local: Param[] = [];
    const sql = fieldSql(t, now, local, warnings);
    if (sql === null) continue;
    parts.push(t.neg ? `NOT ${sql}` : sql);
    params.push(...local);
  }
  if (positives.length) { parts.push("m.seq IN (SELECT rowid FROM message_fts WHERE message_fts MATCH ?)"); params.push(positives.join(" ")); }
  return { where: parts.join(" AND "), params, warnings };
}
