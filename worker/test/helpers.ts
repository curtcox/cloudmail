import { env, SELF } from "cloudflare:test";
import { makeSvc, type Svc } from "../src/db.ts";
import type { Env } from "../src/env.ts";
import { handleEmail } from "../src/inbound.ts";

export const testEnv = env as unknown as Env & { TEST_DBA_PRIVATE_JWK: string };
export const BASE = "https://mail.test";

export function svc(): Svc {
  const pending: Promise<unknown>[] = [];
  return makeSvc(testEnv, (p) => { pending.push(p); });
}

/** Call the API as a local-mode user (first one becomes owner). */
export async function api(user: string, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const res = await SELF.fetch(`${BASE}${path}`, {
    method,
    headers: { authorization: `LocalDev ${user}`, ...(body !== undefined ? { "content-type": "application/json" } : {}), ...headers },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch { json = text; }
  return { status: res.status, json, headers: res.headers };
}

/** Set up an owner with a domain and an address routed to their mailbox. */
export async function seed(user = "alice", address = "alice@example.com") {
  const me = await api(user, "GET", "/v1/me");
  const mailbox = me.json.mailboxes[0].id as string;
  const d = await api(user, "POST", "/v1/admin/domains", { name: address.split("@")[1] });
  const a = await api(user, "POST", "/v1/admin/addresses", { address, routes: [{ type: "mailbox", target: mailbox }] });
  return { mailbox, domainId: d.json.id as string, addressId: a.json.id as string };
}

let counter = 0;
export function eml(o: { from?: string; fromName?: string; to?: string; subject?: string; text?: string; html?: string; messageId?: string; inReplyTo?: string; references?: string; headers?: Record<string, string>; attachment?: { filename: string; type: string; content: string } } = {}) {
  const id = o.messageId ?? `msg${++counter}.${Date.now()}@sender.test`;
  const head = [
    `From: ${o.fromName ? `${o.fromName} <${o.from ?? "bob@sender.test"}>` : (o.from ?? "bob@sender.test")}`,
    `To: ${o.to ?? "alice@example.com"}`,
    `Subject: ${o.subject ?? "Hello"}`,
    `Message-ID: <${id}>`,
    `Date: ${new Date().toUTCString()}`,
    ...(o.inReplyTo ? [`In-Reply-To: <${o.inReplyTo}>`] : []),
    ...(o.references ? [`References: ${o.references}`] : []),
    ...Object.entries(o.headers ?? {}).map(([k, v]) => `${k}: ${v}`),
    "MIME-Version: 1.0",
  ];
  if (o.attachment || o.html) {
    const b = "BOUNDARY123";
    const parts = [
      `--${b}`, "Content-Type: text/plain; charset=utf-8", "", o.text ?? "Hi there",
      ...(o.html ? [`--${b}`, "Content-Type: text/html; charset=utf-8", "", o.html] : []),
      ...(o.attachment ? [`--${b}`, `Content-Type: ${o.attachment.type}; name="${o.attachment.filename}"`, `Content-Disposition: attachment; filename="${o.attachment.filename}"`, "Content-Transfer-Encoding: base64", "", btoa(o.attachment.content)] : []),
      `--${b}--`, "",
    ];
    return { id, raw: [...head, `Content-Type: multipart/${o.attachment ? "mixed" : "alternative"}; boundary="${b}"`, "", ...parts].join("\r\n") };
  }
  return { id, raw: [...head, "Content-Type: text/plain; charset=utf-8", "", o.text ?? "Hi there"].join("\r\n") };
}

/** Deliver a message through email() as Email Routing would. */
export async function deliver(raw: string, to = "alice@example.com", from = "bob@sender.test") {
  let rejected: string | null = null;
  const forwards: string[] = [];
  const s = svc();
  const outcome = await handleEmail(s, { from, to, raw, rawSize: raw.length, headers: new Headers(), setReject: (r) => { rejected = r; }, forward: async (r) => { forwards.push(r); } });
  await s.meter.flush(testEnv.DB);
  return { outcome, rejected, forwards };
}
