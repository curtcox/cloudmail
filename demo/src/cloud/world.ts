// Everything outside the instance: other people's mail servers and inboxes, webhook receivers,
// SubEtha, DNS, Cloudflare's own API, and the web servers that remote images come from. No request
// leaves the browser.
import { modelMonth } from "../../../worker/src/costs.ts";
import { makeSvc } from "../../../worker/src/db.ts";
import type { Env, SendEmailBinding } from "../../../worker/src/env.ts";
import { bareAddress, domainOf } from "../../../worker/src/util.ts";
import type { Delivery, OutsideMail } from "../contract.ts";
import type { LocalIssuer } from "./issuer.ts";
import { ISSUER } from "./issuer.ts";

export const SEND_EVENTS_QUEUE = "cloudmail-send-events";
export const OUTSIDE_QUEUE = "outside";

const KEPT = 100;
const REPLY_AFTER_S = 5;
/** Set up for sending, as the operator would do in Cloudflare's dashboard. */
const SENDING_DOMAINS = ["example.com"];

export interface WorldState { deliveries: Delivery[]; answered: string[]; routed: string[] }

interface Sent {
  from: string | { email: string; name: string };
  to: string[]; cc?: string[]; bcc?: string[];
  subject: string; text: string; html?: string;
  headers: Record<string, string>;
  attachments?: { filename: string; type: string; content: Uint8Array }[];
}

export type Later = (queue: string, body: unknown, delaySeconds: number) => void;

const under = (name: string, domains: string[]) => domains.some((d) => name === d || name.endsWith(`.${d}`));

export class World implements SendEmailBinding {
  readonly state: WorldState;
  onDelivery: () => void = () => undefined;
  /** Seeding replaces these two, to live through a month in a moment. */
  later: Later;
  now: () => number = Date.now;
  readonly #issuer: LocalIssuer;
  readonly #env: () => Env;

  constructor(state: WorldState | null, deps: { later: Later; issuer: LocalIssuer; env: () => Env }) {
    this.state = state ?? { deliveries: [], answered: [], routed: ["example.com"] };
    this.later = deps.later; this.#issuer = deps.issuer; this.#env = deps.env;
  }

  // ---- Outbound mail (the send_email binding)

  async send(message: unknown): Promise<{ messageId: string }> {
    const m = message as Sent;
    const from = typeof m.from === "string" ? m.from : m.from.email;
    if (!under(domainOf(from), SENDING_DOMAINS)) throw new Error(`E_DOMAIN_NOT_ONBOARDED: ${domainOf(from)} is not set up for Email Sending`);
    const messageId = `cf-${crypto.randomUUID()}`;
    for (const to of [...m.to, ...m.cc ?? [], ...m.bcc ?? []].map(bareAddress)) await this.#hand(m, messageId, from, to);
    return { messageId };
  }

  async #hand(m: Sent, messageId: string, from: string, to: string) {
    const event = (kind: string, extra: object = {}) => this.later(SEND_EVENTS_QUEUE, { type: `cf.email.sending.message.${kind}`, payload: { messageId, recipient: to, ...extra } }, 1);
    const own = await this.#env().DB.prepare("SELECT 1 FROM domains WHERE name = ?").bind(domainOf(to)).first();
    const text = m.text || "(no text)";
    const mail = { to, from, subject: m.subject, text, messageId: (m.headers["Message-ID"] ?? "").replace(/^<|>$/g, "") || null, attachments: (m.attachments ?? []).map((a) => a.filename) };
    if (/^bounce|@closed/i.test(to)) {
      this.record({ ...mail, kind: "bounce" });
      return event("bounced", { bounce: { type: "hard", reason: "550 5.1.1 The mailbox does not exist" } });
    }
    event("delivered");
    const name = typeof m.from === "string" ? "" : m.from.name;
    if (own) {
      const back: OutsideMail = { from: name ? `${name} <${from}>` : from, to, subject: m.subject, text: m.text, ...(m.html ? { html: m.html } : {}), ...(m.headers["In-Reply-To"] ? { inReplyTo: m.headers["In-Reply-To"].replace(/^<|>$/g, "") } : {}), headers: Object.fromEntries(Object.entries(m.headers).filter(([k]) => /^(x-loop|auto-submitted)$/i.test(k))) };
      return this.later(OUTSIDE_QUEUE, back, 1);
    }
    this.record({ ...mail, kind: "mail" });
    // People on .test answer once per conversation, so a thread can be followed without the panel.
    const conversation = `${to} ${m.subject.replace(/^(re:\s*)+/i, "").toLowerCase()}`;
    if (!to.endsWith(".test") || /^(no-?reply|alerts|pr)@/.test(to) || m.headers["Auto-Submitted"] || this.state.answered.includes(conversation)) return;
    this.state.answered.push(conversation);
    this.later(OUTSIDE_QUEUE, {
      from: to, to: from, subject: /^re:/i.test(m.subject) ? m.subject : `Re: ${m.subject}`, ...(mail.messageId ? { inReplyTo: mail.messageId } : {}),
      text: `Thanks, got it!\n\n(This is the demo answering: nobody is really at ${to}. To write something else as them, open the demo panel's Outside tab.)`,
    } satisfies OutsideMail, REPLY_AFTER_S);
  }

  record(d: Omit<Delivery, "id" | "at">) {
    this.state.deliveries = [{ ...d, id: crypto.randomUUID(), at: this.now() }, ...this.state.deliveries].slice(0, KEPT);
    this.onDelivery();
  }

  // ---- Everything the Worker fetches (worker/src/providers/http.ts)

  fetch = async (input: string, init?: RequestInit): Promise<Response> => {
    const url = new URL(input);
    if (url.origin === ISSUER) return this.#issuer.fetch(url, init);
    if (url.hostname === "api.cloudflare.com") return this.#cloudflare(url.pathname.replace("/client/v4", ""), url, init);
    if (url.hostname === "cloudflare-dns.com") return Response.json({ Answer: this.#dns(url.searchParams.get("name")!, url.searchParams.get("type")!).map((data) => ({ data })) });
    if (init?.method === "POST") return this.#post(url, String(init.body));
    return new Response(banner(input) as BodyInit, { headers: { "content-type": "image/bmp" } });
  };

  #post(url: URL, body: string): Response {
    const json = JSON.parse(body) as { type?: string; topic?: string; title?: string; message?: string };
    if (url.hostname === "subetha.us") {
      this.record({ kind: "subetha", to: json.topic ?? "", from: "cloudmail", subject: json.title ?? "", text: json.message ?? "", messageId: null, attachments: [] });
      return Response.json({ id: crypto.randomUUID() });
    }
    this.record({ kind: "webhook", to: url.toString(), from: "cloudmail", subject: json.type ?? "webhook", text: JSON.stringify(json, null, 2), messageId: null, attachments: [] });
    return Response.json({ ok: true });
  }

  #dns(name: string, type: string): string[] {
    const sending = under(name, SENDING_DOMAINS);
    if (type === "MX") return under(name, this.state.routed) ? ["route1", "route2", "route3"].map((h, i) => `${10 * (i + 1)} ${h}.mx.cloudflare.net.`) : [];
    if (name.startsWith("_dmarc.")) return sending ? ['"v=DMARC1; p=quarantine;"'] : [];
    if (name.startsWith("cf-bounce._domainkey.")) return sending ? ['"v=DKIM1; k=rsa; p=ZGVtbw"'] : [];
    if (name.startsWith("cf-bounce.")) return sending ? ['"v=spf1 include:_spf.mx.cloudflare.net ~all"'] : [];
    return under(name, this.state.routed) ? ['"v=spf1 include:_spf.mx.cloudflare.net ~all"'] : [];
  }

  /** Every domain is a zone of the demo's account, so a visitor can add any name. */
  async #cloudflare(path: string, url: URL, init?: RequestInit): Promise<Response> {
    const ok = (result: unknown) => Response.json({ success: true, result });
    const db = this.#env().DB;
    if (path === "/zones") {
      const name = url.searchParams.get("name")!;
      return ok(name.split(".").length === 2 ? [{ id: `zone-${name}` }] : []);
    }
    const zone = /^\/zones\/zone-([^/]+)\/email\/routing(\/.*)?$/.exec(path);
    if (zone) {
      const enabled = this.state.routed.includes(zone[1]!);
      if (init?.method === "POST" && !enabled) this.state.routed.push(zone[1]!);
      return ok({ enabled, status: enabled ? "ready" : "unconfigured" });
    }
    if (path.endsWith("/billable-usage")) {
      const m = await modelMonth(makeSvc(this.#env(), () => undefined));
      return ok([{ product: "Workers Paid", metric: "plan", quantity: 1, cost: m.fixed_usd }, ...m.products.map((p) => ({ product: p.product.replace("_", " "), metric: p.description, quantity: p.qty, cost: p.modelled_usd }))]);
    }
    if (path === "/graphql") {
      const { results } = await db.prepare("SELECT date(at / 1000, 'unixepoch') AS date, type AS status, COUNT(*) AS count FROM send_events GROUP BY date, type").all<{ date: string; status: string; count: number }>();
      return Response.json({ data: { viewer: { accounts: [{ emailSendingAdaptiveGroups: results.map(({ count, ...dimensions }) => ({ count, dimensions })) }] } } });
    }
    return Response.json({ success: false, errors: [{ code: 7003, message: "the demo does not simulate this endpoint" }] }, { status: 404 });
  }
}

/** A picture for a remote image: a gradient in a color of its own, as an uncompressed bitmap. */
function banner(seed: string): Uint8Array {
  const [w, h] = [320, 96];
  const size = 54 + w * h * 3;
  const bytes = new Uint8Array(size);
  const view = new DataView(bytes.buffer);
  bytes.set([0x42, 0x4d]);
  for (const [at, value] of [[2, size], [10, 54], [14, 40], [18, w], [22, h], [34, w * h * 3]] as const) view.setUint32(at, value, true);
  view.setUint16(26, 1, true); view.setUint16(28, 24, true);
  const hue = [...seed].reduce((n, c) => (n * 31 + c.charCodeAt(0)) % 360, 7);
  const channel = (offset: number, x: number) => 150 + 70 * Math.cos(((hue + offset + (x / w) * 60) * Math.PI) / 180);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) bytes.set([channel(240, x), channel(120, x), channel(0, x)], 54 + (y * w + x) * 3);
  return bytes;
}
