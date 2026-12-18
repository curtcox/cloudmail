import { expect, type APIRequestContext, type Page } from "@playwright/test";

export const DOMAIN = "example.test";
export const OWNER = `owner@${DOMAIN}`;
const HEADERS = { "x-requested-with": "cloudmail" };

/** Sign in through local mode's API; the request context then carries the session cookie. */
export async function apiSignIn(request: APIRequestContext, name = "owner") {
  const r = await request.post("/auth/local", { data: { name }, headers: HEADERS });
  expect(r.ok(), await r.text()).toBe(true);
}

/** Call an operation over REST as whoever the request context is signed in as. */
export async function api<T = any>(request: APIRequestContext, method: "GET" | "POST" | "PATCH" | "DELETE", path: string, data?: unknown): Promise<{ status: number; body: T }> {
  const r = await request.fetch(path, { method, headers: HEADERS, ...(data === undefined ? {} : { data }) });
  return { status: r.status(), body: (await r.json().catch(() => null)) as T };
}

/**
 * The instance every test starts from: the first local user ("owner") owns it, with a domain and
 * owner@example.test delivering to the owner's mailbox. Safe to run more than once.
 */
export async function ensureInstance(request: APIRequestContext) {
  await apiSignIn(request, "owner");
  const domain = await api(request, "POST", "/v1/admin/domains", { name: DOMAIN });
  expect([200, 201, 409]).toContain(domain.status);
  const { body } = await api<{ mailboxes: { id: string }[] }>(request, "GET", "/v1/mailboxes");
  const mailbox = body.mailboxes[0]!.id;
  const address = await api(request, "POST", "/v1/admin/addresses", { address: OWNER, routes: [{ type: "mailbox", target: mailbox }], send_allowed: true, display_name: "Owner" });
  expect([200, 201, 409]).toContain(address.status);
  return { mailbox };
}

let seq = 0;
/** A unique subject, so tests sharing one database don't see each other's mail. */
export const subject = (what: string) => `${what} ${Date.now().toString(36)}${++seq}`;

export interface Mail { subject: string; from?: string; to?: string; text?: string; html?: string; attachment?: { filename: string; text: string } }

export function eml(m: Mail): string {
  const from = m.from ?? "Pat Sender <pat@sender.test>";
  const head = `From: ${from}\r\nTo: ${m.to ?? OWNER}\r\nSubject: ${m.subject}\r\nMessage-ID: <${Date.now()}.${++seq}@sender.test>\r\nDate: ${new Date().toUTCString()}\r\nMIME-Version: 1.0\r\n`;
  const body = m.html ? `Content-Type: text/html; charset=utf-8\r\n\r\n${m.html}` : `Content-Type: text/plain; charset=utf-8\r\n\r\n${m.text ?? "Hello from the end-to-end tests."}`;
  if (!m.attachment) return `${head}${body}\r\n`;
  return `${head}Content-Type: multipart/mixed; boundary="b"\r\n\r\n--b\r\n${body}\r\n--b\r\nContent-Type: text/plain; name="${m.attachment.filename}"\r\nContent-Disposition: attachment; filename="${m.attachment.filename}"\r\n\r\n${m.attachment.text}\r\n--b--\r\n`;
}

/** Deliver a message as Email Routing would (local mode's /dev/inbound). */
export async function inject(request: APIRequestContext, m: Mail) {
  const to = (m.to ?? OWNER).replace(/.*</, "").replace(/>.*/, "");
  const from = (m.from ?? "pat@sender.test").replace(/.*</, "").replace(/>.*/, "");
  const r = await request.post(`/dev/inbound?to=${encodeURIComponent(to)}&from=${encodeURIComponent(from)}`, { data: eml(m), headers: { "content-type": "message/rfc822" } });
  expect(await r.json()).toMatchObject({ action: "accepted" });
}

/** What local mode captured instead of sending. */
export async function captured(request: APIRequestContext): Promise<{ key: string; meta: { to: string; subject: string; from: string } }[]> {
  return (await (await request.get("/dev/outbox")).json()).captured;
}

/** Sign in through the page, as a person would. */
export async function signIn(page: Page, name = "owner") {
  await page.goto("/");
  await page.getByPlaceholder("alice").fill(name);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("button", { name: /Compose/ })).toBeVisible();
}
