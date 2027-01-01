// Mail as it reaches Email Routing: a MIME source with the checks the receiving server added.
import { buildMime, newMessageId } from "../../../worker/src/mail/mime.ts";
import { bareAddress, domainOf } from "../../../worker/src/util.ts";
import type { MailOutcome, OutsideMail } from "../contract.ts";

export interface Inbound { from: string; to: string; raw: string; messageId: string }

export function inboundMail(m: OutsideMail, date: number): Inbound {
  const from = bareAddress(m.from);
  const auth = m.auth ?? "pass";
  const messageId = newMessageId(from);
  const raw = buildMime({
    from: m.from, to: [m.to], cc: [], subject: m.subject, text: m.text, html: m.html ?? null, messageId, date,
    inReplyTo: m.inReplyTo ?? null, references: m.inReplyTo ? [m.inReplyTo] : [], ...(m.attachment ? { attachments: [m.attachment] } : {}),
    headers: { "Authentication-Results": `mx.cloudflare.net; dkim=${auth} header.d=${domainOf(from)}; spf=${auth} smtp.mailfrom=${from}; dmarc=${auth} header.from=${domainOf(from)}`, ...m.headers },
  });
  return { from, to: bareAddress(m.to), raw, messageId };
}

/** Hand mail to a Worker's email() handler, as Email Routing does, and report what it decided. */
export async function route(mail: Inbound, handler: (message: ForwardableEmailMessage) => Promise<void>, forwarded: (to: string) => void): Promise<MailOutcome> {
  let outcome: MailOutcome = { accepted: true };
  const bytes = new TextEncoder().encode(mail.raw);
  await handler({
    from: mail.from, to: mail.to, raw: new Response(bytes).body!, rawSize: bytes.byteLength, headers: new Headers(),
    setReject: (reason: string) => { outcome = { accepted: false, reason }; },
    forward: async (to: string) => { forwarded(to); return { messageId: "" }; },
    reply: async () => ({ messageId: "" }),
  } as unknown as ForwardableEmailMessage);
  return outcome;
}
