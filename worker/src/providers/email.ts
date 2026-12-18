// Email sending adapters (PRINCIPLES §3.3.2): Cloudflare Email Service (the send_email binding's
// structured form) in production, "capture" (stored in R2, never sent) in local mode, tests and
// capture instances. Production refuses capture.
import type { Env } from "../env.ts";

export interface SendRequest {
  from: { address: string; name: string };
  to: string[];
  cc: string[];
  bcc: string[];
  replyTo?: string;
  subject: string;
  text: string;
  html?: string | null;
  headers: Record<string, string>;
  attachments: { filename: string; contentType: string; content: Uint8Array }[];
  /** The full MIME source, for providers that take raw messages and for the capture copy. */
  raw: string;
  outboxId: string;
}

export type SendResult = { ok: true; providerId: string } | { ok: false; permanent: boolean; retryAfterS?: number; code: string; message: string };

export interface EmailProvider { name: string; send(req: SendRequest): Promise<SendResult> }

function classify(e: unknown): SendResult {
  const msg = e instanceof Error ? e.message : String(e);
  const code = /\b(E_[A-Z_]+)\b/.exec(msg)?.[1] ?? (/429|rate/i.test(msg) ? "E_RATE_LIMITED" : "E_UNKNOWN");
  if (code === "E_DAILY_LIMIT_EXCEEDED" || code === "E_RATE_LIMITED") return { ok: false, permanent: false, retryAfterS: code === "E_DAILY_LIMIT_EXCEEDED" ? 3600 : 120, code, message: msg };
  const permanent = ["E_RECIPIENT_SUPPRESSED", "E_RECIPIENT_PLAN_RESTRICTED", "E_TOO_MANY_ATTACHMENTS", "E_INVALID", "E_SENDER_NOT_VERIFIED", "E_VALIDATION_ERROR", "E_DOMAIN_NOT_ONBOARDED"].some((c) => code.startsWith(c));
  return { ok: false, permanent, code, message: msg };
}

export function cloudflareProvider(env: Env): EmailProvider {
  return {
    name: "cloudflare",
    async send(req) {
      if (!env.EMAIL) return { ok: false, permanent: true, code: "E_NOT_CONFIGURED", message: "the send_email binding EMAIL is not configured" };
      try {
        const r = await env.EMAIL.send({
          from: req.from.name ? { email: req.from.address, name: req.from.name } : req.from.address,
          to: req.to, ...(req.cc.length ? { cc: req.cc } : {}), ...(req.bcc.length ? { bcc: req.bcc } : {}),
          ...(req.replyTo ? { replyTo: req.replyTo } : {}),
          subject: req.subject, text: req.text, ...(req.html ? { html: req.html } : {}),
          headers: req.headers,
          ...(req.attachments.length ? { attachments: req.attachments.map((a) => ({ filename: a.filename, type: a.contentType, content: a.content })) } : {}),
        });
        return { ok: true, providerId: (r && typeof r === "object" && "messageId" in r && r.messageId) || `cf-${req.outboxId}` };
      } catch (e) { return classify(e); }
    },
  };
}

export function captureProvider(env: Env): EmailProvider {
  return {
    name: "capture",
    async send(req) {
      const blocked = [...req.to, ...req.cc, ...req.bcc].find((a) => /@(fail|bounce)\.test$/i.test(a));
      if (blocked) return { ok: false, permanent: true, code: "E_RECIPIENT_REJECTED", message: `capture provider rejects ${blocked} (test domain)` };
      await env.MAIL.put(`capture/${req.outboxId}.eml`, req.raw, { customMetadata: { to: [...req.to, ...req.cc].join(", ").slice(0, 500), bcc: req.bcc.join(", ").slice(0, 500), subject: req.subject.slice(0, 200), from: req.from.address } });
      return { ok: true, providerId: `capture-${req.outboxId}` };
    },
  };
}

/** The provider an instance uses: EMAIL_PROVIDER, else cloudflare when the binding exists. */
export function emailProviderName(env: Env): "cloudflare" | "capture" {
  return (env.EMAIL_PROVIDER ?? (env.EMAIL ? "cloudflare" : "capture")) === "cloudflare" ? "cloudflare" : "capture";
}

/** A capture instance: outside production, outbound mail is kept rather than sent (PLAN §2.1). */
export function isCaptureInstance(env: Env): boolean {
  return emailProviderName(env) === "capture" && env.ENVIRONMENT !== "production";
}

/** Production never captures: a misconfigured instance fails its sends loudly instead. */
function refusedProvider(): EmailProvider {
  return { name: "refused", async send() { return { ok: false, permanent: true, code: "E_NOT_CONFIGURED", message: "production refuses EMAIL_PROVIDER=capture; set it to cloudflare and add the send_email binding" }; } };
}

export function emailProvider(env: Env): EmailProvider {
  if (emailProviderName(env) === "cloudflare") return cloudflareProvider(env);
  return env.ENVIRONMENT === "production" ? refusedProvider() : captureProvider(env);
}

export { classify as classifySendError };
