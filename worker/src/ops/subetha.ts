// SubEtha settings and mirrors (PLAN §11).
import type { Mirror, MirrorSource, Settings } from "@cloudmail/spec";
import { requireMailbox, requireThread } from "../access.ts";
import { audit } from "../audit.ts";
import { ApiError } from "../errors.ts";
import { sendableAddresses } from "../send.ts";
import { getSettings, putSettings } from "../settings.ts";
import { CHANNEL_RE, chatTopic, WORKSPACE_RE } from "../subetha.ts";
import { newId } from "../util.ts";
import type { Handlers } from "./types.ts";

const withTopic = (m: Omit<Mirror, "topic">): Mirror => ({ ...m, topic: chatTopic(m.workspace, m.channel) });
const isAdmin = (role: string) => role === "owner" || role === "admin";

export const subethaHandlers: Handlers = {
  async get_subetha(ctx) {
    const s = await getSettings(ctx);
    const mirrors = (await ctx.db.all<Omit<Mirror, "topic">>("SELECT * FROM mirrors ORDER BY created_at DESC")).map(withTopic);
    return {
      ...s.subetha,
      base_url: ctx.env.SUBETHA_URL || s.subetha.base_url,
      publishing: ctx.env.SUBETHA_TOKEN ? "configured" : "not configured: set the SUBETHA_TOKEN secret (a SubEtha token or DBA connector token that may publish to your topics)",
      inbound_webhook: { url: `${ctx.env.PUBLIC_URL.replace(/\/$/, "")}/v1/integrations/subetha/inbound`, secret: ctx.env.SUBETHA_WEBHOOK_SECRET ? "configured" : "not configured: create a webhook endpoint in SubEtha for this URL and store its signing secret as SUBETHA_WEBHOOK_SECRET" },
      mirrors,
    };
  },

  async set_subetha(ctx, input: Partial<Settings["subetha"]>) {
    const s = await getSettings(ctx);
    if (input.base_url !== undefined && input.base_url !== "") { const u = new URL(input.base_url); if (u.protocol !== "https:") throw new ApiError("validation_failed", "base_url must be https"); }
    for (const r of input.inbound ?? []) {
      const mailbox = await ctx.db.first<{ routes: string; send_allowed: number }>("SELECT routes, send_allowed FROM addresses WHERE address = ?", r.from.toLowerCase());
      if (!mailbox?.send_allowed) throw new ApiError("validation_failed", `${r.from} is not an address here that may send`);
    }
    const subetha = { ...s.subetha, ...Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined)) } as Settings["subetha"];
    await putSettings(ctx, { subetha });
    await audit(ctx, ctx.principal, "subetha.configure", "", { events_topic: subetha.events_topic, inbound: subetha.inbound.map((r) => ({ topic: r.topic, from: r.from, to: r.to.length })) });
    return subetha;
  },

  async list_mirrors(ctx) {
    const rows = isAdmin(ctx.principal.role)
      ? await ctx.db.all<Omit<Mirror, "topic">>("SELECT * FROM mirrors ORDER BY created_at DESC")
      : await ctx.db.all<Omit<Mirror, "topic">>("SELECT m.* FROM mirrors m JOIN mailbox_members mm ON mm.mailbox_id = m.mailbox_id WHERE mm.user_id = ? ORDER BY m.created_at DESC", ctx.principal.userId);
    return { mirrors: rows.map(withTopic) };
  },

  async create_mirror(ctx, input: { source: MirrorSource; source_id: string; workspace: string; channel: string; reply_from?: string }) {
    if (!WORKSPACE_RE.test(input.workspace)) throw new ApiError("validation_failed", "workspace is a SubEtha workspace handle like @acme");
    if (!CHANNEL_RE.test(input.channel)) throw new ApiError("validation_failed", "channel is a SubEtha channel name: lower case letters, digits, - and _");
    let mailboxId: string;
    if (input.source === "mailbox") mailboxId = (await requireMailbox(ctx, input.source_id, "rules:enable")).id;
    else if (input.source === "thread") mailboxId = (await requireThread(ctx, input.source_id, "rules:enable")).mailbox_id;
    else {
      const l = await ctx.db.first<{ mailbox_id: string }>("SELECT mailbox_id FROM labels WHERE id = ?", input.source_id);
      if (!l) throw new ApiError("not_found", `no label ${input.source_id}`);
      mailboxId = (await requireMailbox(ctx, l.mailbox_id, "rules:enable")).id;
    }
    if (input.reply_from && !(await sendableAddresses(ctx, mailboxId)).some((a) => a.address === input.reply_from!.toLowerCase())) throw new ApiError("validation_failed", `${input.reply_from} can't send from this mailbox`);
    const id = newId("mi");
    const workspace = input.workspace.replace(/^@/, "");
    await ctx.db.run("INSERT INTO mirrors (id, source, source_id, mailbox_id, workspace, channel, reply_from, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)", id, input.source, input.source_id, mailboxId, workspace, input.channel, input.reply_from?.toLowerCase() ?? null, ctx.principal.userId, ctx.now);
    await audit(ctx, ctx.principal, "mirror.create", id, { source: input.source, topic: chatTopic(workspace, input.channel) });
    return { id, source: input.source, source_id: input.source_id, mailbox_id: mailboxId, topic: chatTopic(workspace, input.channel), reply_from: input.reply_from ?? null, note: "New mail posts into the room as it arrives (message text leaves the account for SubEtha). Replies in the room's threads go out as email, so subscribe this instance's inbound webhook to the room's topic." };
  },

  async delete_mirror(ctx, input: { id: string }) {
    const m = await ctx.db.first<{ mailbox_id: string; created_by: string }>("SELECT mailbox_id, created_by FROM mirrors WHERE id = ?", input.id);
    if (!m) throw new ApiError("not_found", "no such mirror");
    if (m.created_by !== ctx.principal.userId && !isAdmin(ctx.principal.role)) await requireMailbox(ctx, m.mailbox_id, "rules:enable");
    await ctx.db.batch([["DELETE FROM mirrors WHERE id = ?", [input.id]], ["DELETE FROM mirror_threads WHERE mirror_id = ?", [input.id]]]);
    await audit(ctx, ctx.principal, "mirror.delete", input.id);
    return { ok: true };
  },
};
