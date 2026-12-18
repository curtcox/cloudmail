// Parse raw MIME (postal-mime) into what cloudmail stores and what rules see.
import PostalMime from "postal-mime";
import type { MailFacts } from "@cloudmail/spec";
import { bareAddress } from "../util.ts";

export interface ParsedAttachment {
  filename: string;
  contentType: string;
  size: number;
  contentId: string | null;
  inline: boolean;
  content: Uint8Array;
}

export interface ParsedMail {
  headers: Record<string, string>;
  from: string;
  fromName: string;
  to: string[];
  cc: string[];
  bcc: string[];
  replyTo: string;
  subject: string;
  messageId: string | null;
  inReplyTo: string | null;
  references: string[];
  date: number | null;
  text: string;
  html: string | null;
  attachments: ParsedAttachment[];
  auth: { spf?: string; dkim?: string; dmarc?: string };
}

type Addr = { name: string; address?: string; group?: { name: string; address: string }[] };

function flatten(list: Addr[] | undefined): { name: string; address: string }[] {
  const out: { name: string; address: string }[] = [];
  for (const a of list ?? []) {
    if (a.group) out.push(...a.group.map((m) => ({ name: m.name, address: m.address })));
    else if (a.address) out.push({ name: a.name, address: a.address });
  }
  return out;
}

export const formatAddress = (a: { name: string; address: string }) => (a.name ? `${/[",<>@]/.test(a.name) ? JSON.stringify(a.name) : a.name} <${a.address}>` : a.address);

const ids = (s: string | undefined) => (s ? [...s.matchAll(/<([^>\s]+)>/g)].map((m) => m[1]!) : []);

export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style|head)[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n").replace(/<\/(p|div|li|tr|h\d)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, " ").replace(/\n\s*\n\s*\n+/g, "\n\n").trim();
}

/** spf/dkim/dmarc results from the receiving MTA's Authentication-Results header (the topmost one). */
export function parseAuthResults(header: string | undefined): ParsedMail["auth"] {
  if (!header) return {};
  const first = header.split("\n")[0]!;
  const out: ParsedMail["auth"] = {};
  for (const k of ["spf", "dkim", "dmarc"] as const) {
    const m = new RegExp(`\\b${k}=([a-z]+)`, "i").exec(first);
    if (m) out[k] = m[1]!.toLowerCase();
  }
  return out;
}

export async function parseMessage(raw: ArrayBuffer | Uint8Array | string): Promise<ParsedMail> {
  const e = await PostalMime.parse(raw, { attachmentEncoding: "arraybuffer", maxPartCount: 500 });
  const headers: Record<string, string> = {};
  for (const h of e.headers) headers[h.key] = headers[h.key] === undefined ? h.value : `${headers[h.key]}\n${h.value}`;
  const from = flatten(e.from ? [e.from] : [])[0] ?? { name: "", address: "" };
  const html = e.html ?? null;
  const text = (e.text ?? (html ? htmlToText(html) : "")).replace(/\r\n/g, "\n");
  const date = e.date ? Date.parse(e.date) : NaN;
  return {
    headers,
    from: from.address.toLowerCase(),
    fromName: from.name,
    to: flatten(e.to).map(formatAddress),
    cc: flatten(e.cc).map(formatAddress),
    bcc: flatten(e.bcc).map(formatAddress),
    replyTo: flatten(e.replyTo).map(formatAddress)[0] ?? "",
    subject: e.subject ?? "",
    messageId: ids(e.messageId)[0] ?? (e.messageId?.trim() || null),
    inReplyTo: ids(e.inReplyTo)[0] ?? null,
    references: ids(e.references),
    date: Number.isFinite(date) ? date : null,
    text,
    html,
    attachments: e.attachments.map((a) => {
      const content = typeof a.content === "string" ? new TextEncoder().encode(a.content) : a.content instanceof Uint8Array ? a.content : new Uint8Array(a.content);
      return { filename: a.filename ?? "attachment", contentType: a.mimeType || "application/octet-stream", size: content.byteLength, contentId: a.contentId ?? null, inline: a.disposition === "inline" || !!a.related, content };
    }),
    auth: parseAuthResults(headers["authentication-results"]),
  };
}

/** A short preview: the first lines that are not quoted replies. */
export function snippetOf(text: string): string {
  const lines = text.split("\n").filter((l) => !l.startsWith(">") && !/^On .+ wrote:$/.test(l.trim()));
  return lines.join(" ").replace(/\s+/g, " ").trim().slice(0, 200);
}

/** The facts rules see for a parsed message delivered to `recipient`. */
export function factsOf(p: ParsedMail, recipient: string, size: number, receivedAt: number, extra: { labels?: string[]; knownContact?: boolean } = {}): MailFacts {
  return {
    from: p.from, fromName: p.fromName,
    to: p.to.map(bareAddress), cc: p.cc.map(bareAddress),
    recipient: recipient.toLowerCase(),
    subject: p.subject, text: p.text.slice(0, 20_000),
    headers: Object.fromEntries(Object.entries(p.headers).map(([k, v]) => [k, v.slice(0, 2000)])),
    size, attachments: p.attachments.filter((a) => !a.inline).map((a) => ({ filename: a.filename, contentType: a.contentType, size: a.size })),
    auth: p.auth, labels: extra.labels ?? [], date: p.date ?? receivedAt, knownContact: extra.knownContact ?? false,
  };
}
