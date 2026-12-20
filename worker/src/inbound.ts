// Inbound mail (PLAN §4): Email Routing → email() → R2 + queue → processInbound() → pipeline.
import { redactCardNumbers, type MailFacts } from "@cloudmail/spec";
import { audit } from "./audit.ts";
import { r2Get, r2Put, type Svc } from "./db.ts";
import type { Env, InboundJob } from "./env.ts";
import { notify } from "./durable/hub.ts";
import { takeAll } from "./limits.ts";
import { buildMime } from "./mail/mime.ts";
import { factsOf, formatAddress, parseMessage, type ParsedMail } from "./mail/parse.ts";
import { ensureLabel, storeMessage, type Stored } from "./mail/store.ts";
import { resolveAddress, type Route } from "./pipeline/addresses.ts";
import { runAutomations, runRouteFunction } from "./pipeline/automations.ts";
import { mirrorsFor } from "./subetha.ts";
import { matchFilters, senderIp } from "./pipeline/filters.ts";
import { enqueueTask, publishEvent } from "./events.ts";
import { getSettings } from "./settings.ts";
import { domainOf, newId, sha256Hex } from "./util.ts";

/** What email() decided, for tests and logs. */
export type EmailOutcome = { action: "rejected"; reason: string } | { action: "accepted"; queued: boolean; forwarded: string[] };

export interface IncomingEmail {
  from: string;
  to: string;
  raw: ReadableStream<Uint8Array> | ArrayBuffer | string;
  rawSize: number;
  headers: Headers;
  setReject(reason: string): void;
  forward(rcpt: string, headers?: Headers): Promise<unknown>;
}

export async function handleEmail(svc: Svc, message: IncomingEmail): Promise<EmailOutcome> {
  const reject = async (reason: string, kind: "no_recipient" | "too_large" | "blocked" | "throttled", detail = ""): Promise<EmailOutcome> => {
    message.setReject(reason);
    svc.meter.add("email.inbound_rejected", 1);
    await svc.db.run("INSERT INTO rejections (at, recipient, sender, reason, detail) VALUES (?, ?, ?, ?, ?)", svc.now, message.to.toLowerCase().slice(0, 320), message.from.toLowerCase().slice(0, 320), kind, detail.slice(0, 200));
    return { action: "rejected", reason };
  };
  svc.meter.add("workers.requests", 1);
  svc.meter.add("email.inbound", 1);
  const addr = await resolveAddress(svc, message.to);
  if (!addr) return reject("550 5.1.1 No such recipient here", "no_recipient");
  svc.meter.attribute("address", addr.address);
  svc.meter.attribute("domain", domainOf(message.to));
  const settings = await getSettings(svc);
  if (message.rawSize > settings.max_inbound_bytes) return reject("552 5.3.4 Message too large", "too_large", String(message.rawSize));
  const sender = message.from.toLowerCase();
  const hit = await matchFilters(svc, sender, senderIp(message.headers));
  if (hit?.action === "block") return reject("550 5.7.1 Rejected by recipient policy", "blocked", hit.id);
  if (hit?.action !== "allow") {
    const rl = await takeAll(svc, "inbound", [{ level: "global", key: "*" }, { level: "address", key: addr.address }, { level: "sender", key: sender || "unknown" }]);
    if (!rl.ok) return reject("450 4.7.1 Too many messages; try again later", "throttled", `${rl.level}:${rl.key}`);
  }
  // Admin forward routes use Email Routing's own forwarding (verified destinations, original message intact).
  const forwarded: string[] = [];
  for (const r of addr.routeList.filter((x) => x.type === "forward")) {
    try { await message.forward(r.target); forwarded.push(r.target); } catch (e) { console.error("forward failed", r.target, e); }
  }
  const rest = addr.routeList.filter((x) => x.type !== "forward");
  if (!rest.length) return { action: "accepted", queued: false, forwarded };
  const bytes = message.raw instanceof ArrayBuffer ? message.raw : typeof message.raw === "string" ? new TextEncoder().encode(message.raw).buffer as ArrayBuffer : await new Response(message.raw).arrayBuffer();
  // With redaction on, each delivery gets its own key: the original is replaced (and usually
  // deleted) once processed, and Email Routing hands the same bytes to every recipient.
  const rawKey = settings.redact_cards ? `incoming/${newId("in")}` : `raw/${await sha256Hex(bytes)}`;
  await r2Put(svc, rawKey, bytes, { httpMetadata: { contentType: "message/rfc822" } });
  const job: InboundJob = { kind: "inbound", rawKey, envelopeFrom: sender, recipient: message.to.toLowerCase(), addressId: addr.id, size: bytes.byteLength, receivedAt: svc.now };
  if (svc.env.SYNC_QUEUES === "1") await processInbound(svc, job);
  else { await svc.env.INBOUND.send(job); svc.meter.add("queues.operations", 3); }
  return { action: "accepted", queued: true, forwarded };
}

export interface Delivery { mailboxId: string; stored: Stored; dropped?: string }

/** Parse, filter and route one accepted message. Idempotent: redelivery stores no duplicates. */
export async function processInbound(svc: Svc, job: InboundJob): Promise<Delivery[]> {
  const obj = await r2Get(svc, job.rawKey);
  if (!obj) { console.error("inbound raw missing", job.rawKey); return []; }
  const original = await parseMessage(await obj.arrayBuffer());
  const addr = await svc.db.first<{ id: string; address: string; routes: string }>("SELECT id, address, routes FROM addresses WHERE id = ?", job.addressId);
  if (!addr) return [];
  svc.meter.attribute("address", addr.address);
  svc.meter.attribute("domain", domainOf(job.recipient));
  const settings = await getSettings(svc);
  // Card numbers go before anything is stored, indexed, routed or shown to a model (PLAN §8).
  const red = settings.redact_cards ? await redactInbound(svc, original, job, settings.redact_keep_original) : null;
  const parsed = red?.parsed ?? original;
  const originalRawKey = job.rawKey;
  if (red) job = { ...job, rawKey: red.rawKey };
  const routes = (JSON.parse(addr.routes) as Route[]).filter((r) => r.type !== "forward");
  const flags = { spam: false, quarantine: false, labels: [] as string[], drop: null as string | null };
  // Header From can differ from the envelope sender; filters see both.
  if (parsed.from && parsed.from !== job.envelopeFrom) {
    const hit = await matchFilters(svc, parsed.from, null);
    if (hit?.action === "block") flags.drop = `blocked sender ${parsed.from}`;
  }
  if (parsed.auth.dmarc === "fail" && settings.dmarc_reject) flags.drop = "DMARC failed and the instance rejects DMARC failures";
  if (parsed.auth.spf === "fail" && settings.spf_fail_label) flags.labels.push(settings.spf_fail_label);
  const blocked = parsed.attachments.find((a) => settings.blocked_extensions.includes(a.filename.split(".").pop()?.toLowerCase() ?? ""));
  if (blocked) { flags.quarantine = true; flags.spam = true; flags.labels.push("Quarantine"); }

  const deliveries: Delivery[] = [];
  for (const route of routes) {
    switch (route.type) {
      case "mailbox": {
        const d = await deliverToMailbox(svc, route.target, parsed, job, flags, red);
        if (d) deliveries.push(d);
        break;
      }
      case "function":
        await runRouteFunction(svc, route.target, parsed, job);
        break;
      case "subetha":
        await publishEvent(svc, { kind: "subetha", topic: route.target, title: parsed.subject || "(no subject)", message: `From ${parsed.fromName || parsed.from}: ${parsed.text.slice(0, 500)}` });
        break;
      case "webhook":
        await publishEvent(svc, { kind: "webhook", url: route.target, body: JSON.stringify({ type: "message.received", recipient: job.recipient, from: parsed.from, subject: parsed.subject, date: parsed.date, text: parsed.text.slice(0, 10_000), untrusted_content: true }) });
        break;
      case "forward":
        // Forward routes were handled synchronously during email() before queuing.
        break;
      default: {
        const _exhaustive: never = route.type;
        throw new Error(`unknown route type ${String(_exhaustive)}`);
      }
    }
  }
  await dropOriginal(svc, red, originalRawKey);
  return deliveries;
}

async function deliverToMailbox(svc: Svc, mailboxId: string, parsed: ParsedMail, job: InboundJob, flags: { spam: boolean; labels: string[]; drop: string | null }, red: Redacted | null): Promise<Delivery | null> {
  const mb = await svc.db.first<{ id: string }>("SELECT id FROM mailboxes WHERE id = ?", mailboxId);
  if (!mb) { console.error("route to missing mailbox", mailboxId); return null; }
  svc.meter.attribute("mailbox", mailboxId);
  if (flags.drop) {
    await audit(svc, null, "message.dropped", job.recipient, { reason: flags.drop, from: parsed.from, subject: parsed.subject.slice(0, 200) });
    return { mailboxId, stored: { id: "", threadId: "", seq: 0, duplicate: false }, dropped: flags.drop };
  }
  const stored = await storeMessage(svc, { mailboxId, direction: "in", parsed, rawKey: job.rawKey, recipient: job.recipient, size: job.size, receivedAt: job.receivedAt, redacted: red?.count ?? 0, originalKey: red?.originalKey ?? null });
  if (stored.duplicate) return { mailboxId, stored };
  if (flags.spam) await svc.db.run("UPDATE messages SET spam = 1 WHERE id = ?", stored.id);
  for (const l of flags.labels) {
    const lid = await ensureLabel(svc, mailboxId, l);
    await svc.db.run("INSERT OR IGNORE INTO message_labels (message_id, label_id) VALUES (?, ?)", stored.id, lid);
  }
  const known = await svc.db.first("SELECT 1 FROM contacts WHERE address = ?", parsed.from);
  const facts: MailFacts = factsOf(parsed, job.recipient, job.size, job.receivedAt, { labels: flags.labels, knownContact: !!known });
  const result = await runAutomations(svc, { id: stored.id, threadId: stored.threadId, mailboxId, facts, parsed, recipient: job.recipient, rawKey: job.rawKey, size: job.size, receivedAt: job.receivedAt });
  notify(svc, { type: "message.received", mailbox: mailboxId, id: stored.id, thread_id: stored.threadId, archived: result.archived });
  for (const mirrorId of await mirrorsFor(svc, mailboxId, stored.id, stored.threadId)) await enqueueTask(svc, { kind: "mirror", mirrorId, messageId: stored.id });
  await publishEvent(svc, { kind: "event", event: { type: "message.received", mailbox: mailboxId, message_id: stored.id, thread_id: stored.threadId, from: parsed.from, subject: parsed.subject.slice(0, 200) } });
  return { mailboxId, stored };
}

interface Redacted { parsed: ParsedMail; count: number; rawKey: string; originalKey: string | null }

/** Once every route has the redacted copy, drop the original unless the admin keeps it. */
async function dropOriginal(svc: Svc, red: Redacted | null, key: string) {
  if (!red || red.originalKey) return;
  svc.meter.add("r2.class_a", 1);
  await svc.env.MAIL.delete(key);
}

/**
 * Replace card numbers in the subject and bodies. When any were found, the stored source becomes a
 * message rebuilt from the redacted parts, and the original is kept only if the admin chose that.
 */
async function redactInbound(svc: Svc, p: ParsedMail, job: InboundJob, keepOriginal: boolean): Promise<Redacted | null> {
  const subject = redactCardNumbers(p.subject);
  const text = redactCardNumbers(p.text);
  const html = p.html ? redactCardNumbers(p.html) : null;
  // Headers too: rules and functions can read them.
  let headerCount = 0;
  const headers = Object.fromEntries(Object.entries(p.headers).map(([k, v]) => { const r = redactCardNumbers(v); headerCount += r.count; return [k, r.text]; }));
  const count = subject.count + text.count + (html?.count ?? 0);
  if (!count && !headerCount) return null;
  const parsed: ParsedMail = { ...p, headers, subject: subject.text, text: text.text, html: html?.text ?? null };
  const rebuilt = buildMime({
    from: formatAddress({ name: p.fromName, address: p.from }), to: p.to, cc: p.cc, ...(p.replyTo ? { replyTo: p.replyTo } : {}),
    subject: parsed.subject, text: parsed.text, html: parsed.html, messageId: p.messageId ?? `${job.rawKey.slice(4, 36)}@redacted.invalid`,
    inReplyTo: p.inReplyTo, references: p.references, date: p.date ?? job.receivedAt,
    attachments: p.attachments.map((a) => ({ filename: a.filename, contentType: a.contentType, content: a.content })),
    headers: { "X-Cloudmail-Redacted": `${count} card number${count === 1 ? "" : "s"}`, ...(p.headers["authentication-results"] ? { "Authentication-Results": p.headers["authentication-results"] } : {}) },
  });
  const bytes = new TextEncoder().encode(rebuilt);
  const rawKey = `raw/${await sha256Hex(bytes)}`;
  await r2Put(svc, rawKey, bytes, { httpMetadata: { contentType: "message/rfc822" } });
  return { parsed, count: Math.max(count, 1), rawKey, originalKey: keepOriginal ? job.rawKey : null };
}

export function emailFromCloudflare(message: ForwardableEmailMessage): IncomingEmail {
  return { from: message.from, to: message.to, raw: message.raw, rawSize: message.rawSize, headers: message.headers, setReject: (r) => message.setReject(r), forward: (rcpt, h) => message.forward(rcpt, h) };
}

export type { Env };
