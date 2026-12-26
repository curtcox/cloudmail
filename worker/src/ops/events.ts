// Event webhooks (PLAN §7.5): signed with Standard Webhooks; the secret is shown once.
import { isAdminRole, type WebhookEvent } from "@cloudmail/spec";
import { requireMailbox } from "../access.ts";
import { audit } from "../audit.ts";
import { ApiError } from "../errors.ts";
import { isPrivateHost } from "../mail/html.ts";
import { newId, parseJson } from "../util.ts";
import type { Handlers } from "./types.ts";

/** About the instance rather than anyone's mail, so only admins hear them. */
const INSTANCE_EVENTS: ReadonlySet<WebhookEvent> = new Set(["budget.warning", "sender.paused"]);

export const eventHandlers = {
  async list_webhooks(ctx) {
    const rows = await ctx.db.all<{ id: string; url: string; events_json: string; mailbox_id: string | null; failures: number; created_by: string; created_at: number }>(
      `SELECT id, url, events_json, mailbox_id, failures, created_by, created_at FROM webhooks ${isAdminRole(ctx.principal.role) ? "" : "WHERE created_by = ?"} ORDER BY created_at DESC`, ...(isAdminRole(ctx.principal.role) ? [] : [ctx.principal.userId]));
    return { webhooks: rows.map((w) => ({ id: w.id, url: w.url, events: parseJson(w.events_json, []), mailbox_id: w.mailbox_id, failures: w.failures, disabled: w.failures >= 50, created_by: w.created_by, created_at: w.created_at })) };
  },

  async create_webhook(ctx, input) {
    const u = new URL(input.url);
    if (u.protocol !== "https:" || isPrivateHost(u.hostname)) throw new ApiError("validation_failed", "webhooks must use https to a public host");
    if (input.mailbox) await requireMailbox(ctx, input.mailbox, "mail:read");
    const instanceEvents = input.events.filter((e) => INSTANCE_EVENTS.has(e));
    if (instanceEvents.length && !isAdminRole(ctx.principal.role)) throw new ApiError("forbidden", `${instanceEvents.join(" and ")} ${instanceEvents.length > 1 ? "are" : "is"} for admins`, { reason: "admin_event" });
    if (ctx.dryRun) return { dry_run: true, url: u.toString(), events: input.events };
    const id = newId("wh");
    const secret = `whsec_${btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(24))))}`;
    await ctx.db.run("INSERT INTO webhooks (id, url, events_json, mailbox_id, secret, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)", id, u.toString(), JSON.stringify(input.events), input.mailbox ?? null, secret, ctx.principal.userId, ctx.now);
    await audit(ctx, ctx.principal, "webhook.create", id, { host: u.host, events: input.events });
    return { id, url: u.toString(), events: input.events, mailbox_id: input.mailbox ?? null, secret, note: "Save the secret now: it is not shown again. Verify deliveries with the Standard Webhooks headers (webhook-id, webhook-timestamp, webhook-signature)." };
  },

  async delete_webhook(ctx, input) {
    const w = await ctx.db.first<{ created_by: string; url: string }>("SELECT created_by, url FROM webhooks WHERE id = ?", input.id);
    if (!w || (w.created_by !== ctx.principal.userId && !isAdminRole(ctx.principal.role))) throw new ApiError("not_found", "no such webhook");
    await ctx.db.run("DELETE FROM webhooks WHERE id = ?", input.id);
    await audit(ctx, ctx.principal, "webhook.delete", input.id, { host: new URL(w.url).host });
    return { ok: true };
  },
} satisfies Handlers;
