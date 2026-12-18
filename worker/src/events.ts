// Outgoing notifications: account events to webhooks and SubEtha, rule intents (webhook, publish).
// Delivered from the TASKS queue so a slow receiver never delays mail processing.
import type { Svc } from "./db.ts";
import type { TaskJob } from "./env.ts";
import { runTask } from "./tasks.ts";
import { getSettings } from "./settings.ts";
import { toSink } from "./sink.ts";
import { newId, parseJson } from "./util.ts";

export type PublishItem =
  | { kind: "webhook"; url: string; body: string; ruleId?: string; intentId?: string }
  | { kind: "subetha"; topic: string; title?: string; message: string; priority?: number; click?: string; intentId?: string }
  | { kind: "event"; event: { type: string; mailbox?: string; [k: string]: unknown } };

export async function enqueueTask(svc: Svc, job: TaskJob) {
  if (svc.env.SYNC_QUEUES === "1") { await runTask(svc, job); return; }
  svc.meter.add("queues.operations", 3);
  await svc.env.TASKS.send(job);
}

export async function publishEvent(svc: Svc, item: PublishItem) {
  if (item.kind === "webhook") return enqueueTask(svc, { kind: "webhook", url: item.url, body: item.body, ruleId: item.ruleId, intentId: item.intentId });
  if (item.kind === "subetha") return enqueueTask(svc, { kind: "subetha", topic: item.topic, title: item.title, message: item.message, priority: item.priority, click: item.click, intentId: item.intentId });
  const { type, mailbox: mb, ...data } = item.event;
  await toSink(svc, [{ id: newId("ev"), kind: "event", at: svc.now, type, mailbox: typeof mb === "string" ? mb : null, data }]);
  const hooks = await svc.db.all<{ id: string; url: string; events_json: string; mailbox_id: string | null; secret: string; created_by: string; role: string | null }>("SELECT w.id, w.url, w.events_json, w.mailbox_id, w.secret, w.created_by, u.role FROM webhooks w LEFT JOIN users u ON u.id = w.created_by WHERE w.failures < 50");
  const body = JSON.stringify({ ...item.event, at: svc.now });
  const mailbox = typeof item.event.mailbox === "string" ? item.event.mailbox : null;
  const members = mailbox && hooks.length ? new Set((await svc.db.all<{ user_id: string }>("SELECT user_id FROM mailbox_members WHERE mailbox_id = ?", mailbox)).map((r) => r.user_id)) : new Set<string>();
  for (const h of hooks) {
    if (!parseJson<string[]>(h.events_json, []).includes(item.event.type)) continue;
    // A webhook only hears about mail its creator can read; instance events go to admins' hooks.
    if (mailbox ? (!members.has(h.created_by) || (h.mailbox_id && h.mailbox_id !== mailbox)) : (h.mailbox_id || (h.role !== "owner" && h.role !== "admin"))) continue;
    await enqueueTask(svc, { kind: "webhook", url: h.url, body, secret: h.secret, webhookId: h.id });
  }
  const settings = await getSettings(svc);
  if (settings.subetha.events_topic) {
    const e = item.event;
    await enqueueTask(svc, { kind: "subetha", topic: settings.subetha.events_topic, title: e.type, message: JSON.stringify(e).slice(0, 3000), priority: e.type === "budget.warning" || e.type === "rule.paused" ? 4 : 2 });
  }
}
