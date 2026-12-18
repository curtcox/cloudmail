// Gmail-style search queries (PLAN §6): `from:alice has:attachment -label:spam "quarterly report"`.
// The parser is shared by the Worker (which compiles the result to SQL) and the UI (which shows
// the parsed terms as chips); spec/vectors/search.json pins its behavior.

export const SEARCH_FIELDS = ["from", "to", "cc", "subject", "label", "has", "is", "in", "before", "after", "older_than", "newer_than", "larger", "smaller", "filename", "mailbox", "thread"] as const;
export type SearchField = (typeof SEARCH_FIELDS)[number];

export interface FieldTerm { kind: "field"; field: SearchField; value: string; neg: boolean }
export interface TextTerm { kind: "text"; value: string; phrase: boolean; neg: boolean }
export type SearchTerm = FieldTerm | TextTerm;

export interface ParsedQuery {
  terms: SearchTerm[];
  /** Problems that did not stop parsing, for example an unknown `is:` value. */
  warnings: string[];
}

const FIELD_SET: ReadonlySet<string> = new Set(SEARCH_FIELDS);
const ALIASES: Record<string, SearchField> = { label: "label", l: "label", tag: "label", has: "has", is: "is", in: "in" };

export const IS_VALUES = ["unread", "read", "starred", "unstarred", "important"] as const;
export const IN_VALUES = ["inbox", "archive", "trash", "sent", "drafts", "anywhere", "spam"] as const;
export const HAS_VALUES = ["attachment", "star", "label", "nolabel"] as const;

/** Split a query into tokens, keeping quoted strings together. */
function tokenize(q: string): string[] {
  const out: string[] = [];
  let i = 0;
  while (i < q.length) {
    while (i < q.length && /\s/.test(q[i]!)) i++;
    if (i >= q.length) break;
    let tok = "";
    while (i < q.length && !/\s/.test(q[i]!)) {
      if (q[i] === '"') {
        const end = q.indexOf('"', i + 1);
        const stop = end < 0 ? q.length : end;
        tok += q.slice(i, stop + 1);
        i = stop + 1;
      } else tok += q[i++];
    }
    out.push(tok);
  }
  return out;
}

const unquote = (s: string) => (s.startsWith('"') ? s.slice(1, s.endsWith('"') && s.length > 1 ? -1 : undefined) : s);

export function parseQuery(q: string): ParsedQuery {
  const terms: SearchTerm[] = [];
  const warnings: string[] = [];
  for (let tok of tokenize(q.slice(0, 2000))) {
    let neg = false;
    if (tok.startsWith("-") && tok.length > 1) { neg = true; tok = tok.slice(1); }
    const colon = tok.indexOf(":");
    if (colon > 0 && !tok.startsWith('"')) {
      const key = tok.slice(0, colon).toLowerCase();
      const field = (ALIASES[key] ?? (FIELD_SET.has(key) ? key : null)) as SearchField | null;
      const value = unquote(tok.slice(colon + 1));
      if (field && value) {
        const v = ["is", "in", "has"].includes(field) ? value.toLowerCase() : value;
        if (field === "is" && !(IS_VALUES as readonly string[]).includes(v)) warnings.push(`unknown is:${v}`);
        if (field === "in" && !(IN_VALUES as readonly string[]).includes(v)) warnings.push(`unknown in:${v}`);
        if (field === "has" && !(HAS_VALUES as readonly string[]).includes(v)) warnings.push(`unknown has:${v}`);
        if ((field === "before" || field === "after") && parseDate(v) === null) warnings.push(`can't read the date in ${field}:${v}`);
        if ((field === "older_than" || field === "newer_than") && parseAge(v) === null) warnings.push(`can't read the age in ${field}:${v}; use 3d, 2w, 6m or 1y`);
        if ((field === "larger" || field === "smaller") && parseSize(v) === null) warnings.push(`can't read the size in ${field}:${v}; use 500K or 2M`);
        terms.push({ kind: "field", field, value: v, neg });
        continue;
      }
    }
    const phrase = tok.startsWith('"');
    const value = unquote(tok);
    if (value) terms.push({ kind: "text", value, phrase, neg });
  }
  return { terms, warnings };
}

/** YYYY-MM-DD or YYYY/MM/DD → ms at 00:00 UTC, or null. */
export function parseDate(s: string): number | null {
  const m = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/.exec(s);
  if (!m) return null;
  const t = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return Number.isFinite(t) ? t : null;
}

/** 3d, 2w, 6m, 1y → milliseconds, or null. */
export function parseAge(s: string): number | null {
  const m = /^(\d+)([dwmy])$/i.exec(s);
  if (!m) return null;
  const day = 86_400_000;
  const unit = { d: day, w: 7 * day, m: 30 * day, y: 365 * day }[m[2]!.toLowerCase() as "d" | "w" | "m" | "y"];
  return Number(m[1]) * unit;
}

/** 500, 500K, 2M → bytes, or null. */
export function parseSize(s: string): number | null {
  const m = /^(\d+(?:\.\d+)?)([kmg]?)b?$/i.exec(s);
  if (!m) return null;
  const mult = { "": 1, k: 1024, m: 1024 ** 2, g: 1024 ** 3 }[m[2]!.toLowerCase() as "" | "k" | "m" | "g"];
  return Math.round(Number(m[1]) * mult);
}

/** Render parsed terms back to a canonical query string. */
export function formatQuery(p: ParsedQuery): string {
  const q = (s: string) => (/[\s"]/.test(s) ? `"${s.replace(/"/g, "")}"` : s);
  return p.terms.map((t) => `${t.neg ? "-" : ""}${t.kind === "field" ? `${t.field}:${q(t.value)}` : t.phrase ? `"${t.value}"` : q(t.value)}`).join(" ");
}
