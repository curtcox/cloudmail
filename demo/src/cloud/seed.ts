// Lives through the sample month in a moment: each event runs through the Worker's own code with the
// clock set to when it happened, so threads, traces, limits, costs and audit entries are all real.
import { OPERATION_BY_NAME, type OperationInputs, type OperationName, type OperationResults } from "@cloudmail/spec";
import { rolePrincipal, type Principal } from "../../../worker/src/auth/principal.ts";
import { userForSignin } from "../../../worker/src/auth/routes.ts";
import { makeSvc, type Svc } from "../../../worker/src/db.ts";
import type { Env } from "../../../worker/src/env.ts";
import { emailFromCloudflare, handleEmail, processInbound } from "../../../worker/src/inbound.ts";
import { runOperation } from "../../../worker/src/ops/run.ts";
import { interceptJobs } from "../../../worker/src/queue.ts";
import { processOutbound } from "../../../worker/src/send.ts";
import { clearSettingsCache } from "../../../worker/src/settings.ts";
import { runTask } from "../../../worker/src/tasks.ts";
import { DAY, dayOf } from "../../../worker/src/util.ts";
import type { OutsideMail } from "../contract.ts";
import { inboundMail, route } from "./mail.ts";
import { pdf } from "../pdf.ts";
import { AUTOMATIONS, LABELS, MAILBOXES, OWNER, RECEIVED, REJECTED, STAFF, WRITTEN, type When, type Worker } from "./sample.ts";
import { SEND_EVENTS_QUEUE, type World } from "./world.ts";

interface SeedOptions { env: Env; world: World; limits: Map<string, unknown>; onProgress: (done: number, total: number) => void }
type Answer<K extends OperationName> = K extends keyof OperationResults ? OperationResults[K] : { id: string };

function timeOf(when: When): number {
  const past = /^(\d+)d (\d+):(\d+)$/.exec(when);
  if (!past) return Date.now() - Number.parseInt(when, 10) * 60_000;
  const d = new Date();
  d.setDate(d.getDate() - Number(past[1]));
  return d.setHours(Number(past[2]), Number(past[3]), 0, 0);
}

export async function seed({ env, world, limits, onProgress }: SeedOptions): Promise<void> {
  const live = { later: world.later, now: world.now };
  const people = new Map<Worker, Principal>();
  const mailboxes = new Map<string, string>();
  const messages = new Map<string, { id: string; header: string; from: string; subject: string }>();
  let svc: Svc;
  let events: Record<string, unknown>[] = [];

  world.now = () => svc.now;
  world.later = (queue, body) => { if (queue === SEND_EVENTS_QUEUE) events.push(body as Record<string, unknown>); };
  interceptJobs(async (at, job) => {
    if (job.kind === "inbound") await processInbound(at, job);
    else if (job.kind === "send") await processOutbound(at, job);
    else await runTask(at, job);
  });

  const call = async <K extends OperationName>(by: Worker, name: K, input: OperationInputs[K]) =>
    await runOperation(svc, people.get(by)!, OPERATION_BY_NAME.get(name)!, { ...input }, { req: null, via: "rest", coerce: false }) as Answer<K>;

  const member = (key: Worker, userId: string, role: Principal["role"], name: string) =>
    people.set(key, rolePrincipal({ userId, role, name, kind: "session", credentialId: null, deviceName: null, sessionId: null, isAgent: false }));

  /** Deliver one message; returns the stored copies' ids. */
  async function receive(mail: OutsideMail) {
    const inbound = inboundMail(mail, svc.now);
    await route(inbound, async (m) => void await handleEmail(svc, emailFromCloudflare(m)),
      (to) => world.record({ kind: "mail", to, from: inbound.from, subject: mail.subject, text: mail.text, messageId: inbound.messageId, attachments: [] }));
    const stored = await svc.db.all<{ id: string; mailbox_id: string }>("SELECT id, mailbox_id FROM messages WHERE message_id_hdr = ?", inbound.messageId);
    return { header: inbound.messageId, stored };
  }

  const timeline: { at: number; run: () => Promise<unknown> }[] = [
    { at: timeOf("31d 09:00"), run: setUp },
    ...RECEIVED.map((m) => ({ at: timeOf(m.at), run: async () => {
      const re = m.re ? messages.get(m.re) : undefined;
      const { header, stored } = await receive({ ...m, ...(re ? { inReplyTo: re.header } : {}), ...(m.pdf ? { attachment: { filename: m.pdf.filename, contentType: "application/pdf", content: pdf(m.pdf.lines) } } : {}) });
      const copy = stored[0];
      if (!copy) return;
      const key = m.id ?? m.re;
      if (key) messages.set(key, { id: copy.id, header, from: m.from, subject: m.subject });
      const reader = MAILBOXES.find((b) => mailboxes.get(b.key) === copy.mailbox_id)!.members[0]!;
      if (!m.unread || m.star || m.archive) await call(reader, "modify_messages", { ids: [copy.id], ...(m.unread ? {} : { read: true }), ...(m.star ? { star: true } : {}), ...(m.archive ? { archive: true } : {}) });
    } })),
    ...WRITTEN.map((w) => ({ at: timeOf(w.at), run: async () => {
      const re = w.re ? messages.get(w.re) : undefined;
      const sent = await call(w.by, "send_message", {
        from: w.from, text: w.text, undo_seconds: 0, mailbox: mailboxes.get(w.from.split("@")[0]!)!,
        ...(re ? { in_reply_to: re.id, to: [re.from], subject: re.subject.startsWith("Re:") ? re.subject : `Re: ${re.subject}` } : { to: [w.to!], subject: w.subject! }),
      });
      const header = await svc.db.first<{ message_id_hdr: string }>("SELECT message_id_hdr FROM messages WHERE id = ?", sent.message_id);
      // The next mail from outside answers this one.
      if (re && header) messages.set(w.re!, { ...re, header: header.message_id_hdr });
    } })),
    ...REJECTED.map((m) => ({ at: timeOf(m.at), run: () => receive(m) })),
    ...AUTOMATIONS.map((a) => ({ at: timeOf(a.at), run: async () => {
      const where = a.admin ? { scope: "admin" as const } : { mailbox: mailboxes.get(a.mailbox)! };
      const { id } = "rule" in a ? await call(a.by, "create_rule", { ...where, rule: { ...a.rule } }) : await call(a.by, "create_function", { ...where, name: a.name, description: a.description, code: a.code, manifest: {} });
      await call(a.by, "review_rule", { id });
      await call(a.by, "dry_run_rule", { id, days: 30 });
      await call(a.by, "set_rule_state", { id, state: "shadow" });
      if (a.state === "live") await call(a.by, "set_rule_state", { id, state: "live" });
    } })),
    { at: timeOf("10d 09:00"), run: () => call("jordan", "create_mirror", { source: "mailbox", source_id: mailboxes.get("support")!, workspace: "harborlane", channel: "support", reply_from: "support@example.com" }) },
    { at: timeOf("20m"), run: () => call("avery", "save_draft", { mailbox: mailboxes.get("avery")!, to: ["priya@nairdesign.test"], subject: "Jerseys for the spring ride", text: "Hi Priya,\n\nCould the light logo work on a dark green jersey? We'd need about 20 by" }) },
    { at: timeOf("5m"), run: finish },
  ];

  async function setUp() {
    const owner = await userForSignin(svc, OWNER.account, null);
    member(OWNER.key, owner.id, "owner", OWNER.name);
    await call("avery", "update_user", { id: owner.id, name: OWNER.name });
    for (const s of STAFF) member(s.key, (await call("avery", "add_user", { subject: s.account, role: s.role, name: s.name })).id, s.role, s.name);
    for (const name of ["example.com", "example.net"]) {
      const { id } = await call("avery", "add_domain", { name, configure: true });
      await call("avery", "check_domain", { id });
    }
    const first = await svc.db.first<{ id: string }>("SELECT id FROM mailboxes");
    for (const [i, b] of MAILBOXES.entries()) {
      const members = b.members.map((m) => people.get(m)!.userId);
      const id = i === 0 ? first!.id : (await call("avery", "create_mailbox", { name: b.name, members })).id;
      if (i === 0) await call("avery", "update_mailbox", { id, name: b.name });
      mailboxes.set(b.key, id);
      await call("avery", "create_address", { address: b.address, display_name: b.display, signature: b.signature, routes: [{ type: "mailbox", target: id }] });
    }
    await call("avery", "create_address", { address: "returns@example.com", display_name: "Harbor Lane Bikes returns", routes: [{ type: "mailbox", target: mailboxes.get("support")! }, { type: "webhook", target: "https://hooks.example.com/returns" }] });
    await call("avery", "create_address", { address: "press@example.com", send_allowed: false, routes: [{ type: "forward", target: "pr@agency.test" }] });
    await call("avery", "create_address", { address: "*@example.net", routes: [{ type: "mailbox", target: mailboxes.get("avery")! }] });
    for (const [mailbox, name, color] of LABELS) await call("avery", "create_label", { mailbox: mailboxes.get(mailbox)!, name, color });
    await call("avery", "update_settings", { redact_cards: true, ai_features: ["assistant", "classify"], undo_send_seconds: 10, spf_fail_label: "" });
    await call("avery", "create_filter", { action: "block", match: "domain", value: "mega-prizes.test", note: "Nothing but prize scams" });
    await call("avery", "create_filter", { action: "allow", match: "domain", value: "northgate.test", note: "Our main supplier" });
    await call("avery", "set_budget", { monthly_usd: 10 });
    await call("jordan", "set_limit", { level: "address", key: "support@example.com", direction: "outbound", per_minute: 10, per_day: 200 });
    await call("avery", "create_webhook", { url: "https://hooks.example.com/cloudmail", events: ["approval.pending", "rule.paused", "sender.paused", "budget.warning"] });
  }

  async function finish() {
    // People using the site also cost something: a month of page views and searches.
    const use = { "workers.requests": 2600, "workers.cpu_ms": 21_000, "d1.rows_read": 410_000, "d1.rows_written": 1900, "r2.class_b": 320, "do.requests": 900, "workers_ai.input_tokens": 5200, "workers_ai.output_tokens": 240 };
    const rows: [string, (string | number)[]][] = [];
    for (let day = 30; day >= 0; day--) for (const [product, usual] of Object.entries(use)) {
      const qty = Math.round(usual * (0.7 + 0.3 * Math.sin(day * 1.7)));
      const dims = product.startsWith("workers_ai") ? [["feature", "ai.classify", 1]] as const : [["user", people.get("avery")!.userId, 0.45], ["user", people.get("jordan")!.userId, 0.35], ["user", people.get("sam")!.userId, 0.2]] as const;
      for (const [kind, id, share] of [["none", "", 1], ...dims] as const) rows.push(["INSERT INTO meters (day, product, dim_kind, dim_id, qty) VALUES (?, ?, ?, ?, ?) ON CONFLICT (day, product, dim_kind, dim_id) DO UPDATE SET qty = qty + excluded.qty", [dayOf(svc.now - day * DAY), product, kind, id, Math.round(qty * share)]]);
    }
    await svc.db.batch(rows);
    await call("avery", "refresh_costs", {});
  }

  timeline.sort((a, z) => a.at - z.at);
  const audited = Date.now();
  try {
    for (const [i, { at, run }] of timeline.entries()) {
      const pending: Promise<unknown>[] = [];
      svc = { ...makeSvc(env, (p) => { pending.push(p); }), now: at };
      // Limits count by the real clock, and settings are cached by it.
      limits.clear();
      clearSettingsCache();
      await run();
      for (const event of events) { svc.now = at + 2000; await runTask(svc, { kind: "send_event", event }); }
      events = [];
      await Promise.all(pending);
      await svc.meter.flush(env.DB, at);
      await svc.db.run("UPDATE audit SET at = ? WHERE at >= ?", at, audited);
      onProgress(i + 1, timeline.length);
      // Let the page paint its progress.
      await new Promise((r) => setTimeout(r, 0));
    }
  } finally {
    limits.clear();
    clearSettingsCache();
    interceptJobs(null);
    Object.assign(world, live);
    // Those conversations may still get their one automatic answer.
    world.state.answered = [];
  }
}
