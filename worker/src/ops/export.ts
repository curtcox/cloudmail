// Export (PRINCIPLES: your data leaves with you): everything but bodies as JSON, and each mailbox as
// an mboxrd file with labels and flags in X-Cloudmail-* headers.
import { isAdminRole } from "@cloudmail/spec";
import { mailboxesFor, requireMailbox } from "../access.ts";
import { audit } from "../audit.ts";
import { r2Get } from "../db.ts";
import { getSettings } from "../settings.ts";
import { parseJson } from "../util.ts";
import type { Handlers } from "./types.ts";

const asctime = (ms: number) => {
  const d = new Date(ms);
  const day = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][d.getUTCDay()];
  const mon = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][d.getUTCMonth()];
  return `${day} ${mon} ${String(d.getUTCDate()).padStart(2, " ")} ${d.toISOString().slice(11, 19)} ${d.getUTCFullYear()}`;
};

/** mboxrd: quote any line that starts with optional ">" then "From ". */
export function mboxEntry(sender: string, at: number, raw: string, extraHeaders: Record<string, string>): string {
  const extra = Object.entries(extraHeaders).filter(([, v]) => v).map(([k, v]) => `${k}: ${v.replace(/[\r\n]+/g, " ")}\n`).join("");
  const body = raw.replace(/\r\n/g, "\n").replace(/^(>*From )/gm, ">$1");
  return `From ${sender || "MAILER-DAEMON"} ${asctime(at)}\n${extra}${body}${body.endsWith("\n") ? "" : "\n"}\n`;
}

export const exportHandlers = {
  async export_account(ctx) {
    const boxes = await mailboxesFor(ctx, "mail:read");
    const ids = boxes.map((b) => b.id);
    const inList = ids.map(() => "?").join(",") || "''";
    const base = ctx.env.PUBLIC_URL.replace(/\/$/, "");
    const isAdmin = isAdminRole(ctx.principal.role);
    const [user, labels, counts, contacts, drafts, rules, webhooks, mirrors] = await Promise.all([
      ctx.db.first("SELECT id, local_name, dba_account, role, agent_send_approval, created_at FROM users WHERE id = ?", ctx.principal.userId),
      ctx.db.all(`SELECT id, mailbox_id, name, color FROM labels WHERE mailbox_id IN (${inList})`, ...ids),
      ctx.db.all<{ mailbox_id: string; n: number }>(`SELECT mailbox_id, COUNT(*) AS n FROM messages WHERE mailbox_id IN (${inList}) GROUP BY mailbox_id`, ...ids),
      ctx.db.all("SELECT * FROM contacts ORDER BY address"),
      ctx.db.all<{ json: string }>("SELECT id, mailbox_id, thread_id, json, created_at, updated_at FROM drafts WHERE user_id = ?", ctx.principal.userId),
      ctx.db.all<{ id: string; scope: string; rule_json: string | null; manifest_json: string; code_hash: string | null }>(`SELECT * FROM rules WHERE mailbox_id IN (${inList})${isAdmin ? " OR scope = 'admin'" : ""}`, ...ids),
      ctx.db.all("SELECT id, url, events_json, mailbox_id, created_at FROM webhooks WHERE created_by = ?", ctx.principal.userId),
      ctx.db.all(`SELECT * FROM mirrors WHERE mailbox_id IN (${inList})`, ...ids),
    ]);
    const withCode = [];
    for (const r of rules) {
      const code = r.code_hash ? await (await r2Get(ctx, `fn/${r.code_hash}.js`))?.text() : undefined;
      withCode.push({ ...r, rule_json: undefined, manifest_json: undefined, rule: parseJson(r.rule_json, null), manifest: parseJson(r.manifest_json, {}), ...(code !== undefined ? { code } : {}) });
    }
    await audit(ctx, ctx.principal, "account.export", "", { mailboxes: ids.length });
    return {
      format: "cloudmail-export/1", exported_at: ctx.now, user,
      mailboxes: boxes.map((b) => ({ ...b, messages: counts.find((c) => c.mailbox_id === b.id)?.n ?? 0, mbox_url: `${base}/v1/export/mailboxes/${b.id}` })),
      labels, contacts, drafts: drafts.map((d) => ({ ...d, json: undefined, ...parseJson(d.json, {}) })), rules: withCode, webhooks, mirrors,
      ...(isAdmin ? { settings: { ...(await getSettings(ctx)), budget_notified: undefined }, addresses: await ctx.db.all("SELECT id, address, routes, send_allowed, display_name, enabled FROM addresses"), domains: await ctx.db.all("SELECT id, name, created_at FROM domains"), filters: await ctx.db.all("SELECT * FROM filters"), limits: await ctx.db.all("SELECT * FROM limits") } : {}),
      note: "Message bodies and attachments are in each mailbox's mbox file. Secrets (webhook signing secrets, API tokens) are not exported.",
    };
  },

  async export_mbox(ctx, input) {
    const mb = await requireMailbox(ctx, input.id, "mail:read");
    await audit(ctx, ctx.principal, "mailbox.export", mb.id);
    const svc = ctx;
    const encoder = new TextEncoder();
    let after = 0;
    const stream = new ReadableStream<Uint8Array>({
      async pull(controller) {
        const rows = await svc.db.all<{ seq: number; id: string; from_addr: string; received_at: number; raw_key: string | null; unread: number; starred: number; archived: number; trashed: number; spam: number; direction: string }>(
          "SELECT seq, id, from_addr, received_at, raw_key, unread, starred, archived, trashed, spam, direction FROM messages WHERE mailbox_id = ? AND seq > ? ORDER BY seq LIMIT 100", mb.id, after);
        if (!rows.length) { controller.close(); return; }
        const labels = await svc.db.all<{ message_id: string; name: string }>(`SELECT ml.message_id, l.name FROM message_labels ml JOIN labels l ON l.id = ml.label_id WHERE ml.message_id IN (${rows.map(() => "?").join(",")})`, ...rows.map((r) => r.id));
        for (const r of rows) {
          after = r.seq;
          const raw = r.raw_key ? await (await r2Get(svc, r.raw_key))?.text() : null;
          if (!raw) continue;
          const flags = [r.unread ? "unread" : "", r.starred ? "starred" : "", r.archived ? "archived" : "", r.trashed ? "trash" : "", r.spam ? "spam" : "", r.direction === "out" ? "sent" : ""].filter(Boolean).join(",");
          controller.enqueue(encoder.encode(mboxEntry(r.from_addr, r.received_at, raw, { "X-Cloudmail-Labels": labels.filter((l) => l.message_id === r.id).map((l) => l.name).join(","), "X-Cloudmail-Flags": flags })));
        }
      },
    });
    const name = mb.name.replace(/[^\w.-]+/g, "_") || "mailbox";
    return new Response(stream, { headers: { "content-type": "application/mbox", "content-disposition": `attachment; filename="${name}.mbox"`, "cache-control": "no-store" } });
  },
} satisfies Handlers;
