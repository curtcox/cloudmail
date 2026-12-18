// Who can see which mailbox: members only (admins add themselves, which is audited), further
// limited by a device credential's resource-scoped grants ("mailbox:<id>").
import type { Scope } from "@cloudmail/spec";
import { ApiError } from "./errors.ts";
import type { OpCtx } from "./ops/types.ts";

export interface MailboxRow { id: string; name: string; retention_days: number }

export async function mailboxesFor(ctx: OpCtx, scope: Scope): Promise<MailboxRow[]> {
  const rows = await ctx.db.all<MailboxRow>("SELECT m.id, m.name, m.retention_days FROM mailboxes m JOIN mailbox_members mm ON mm.mailbox_id = m.id WHERE mm.user_id = ? ORDER BY m.created_at", ctx.principal.userId);
  return rows.filter((m) => ctx.principal.allows(scope, `mailbox:${m.id}`));
}

export async function requireMailbox(ctx: OpCtx, id: string | undefined, scope: Scope): Promise<MailboxRow> {
  const all = await mailboxesFor(ctx, scope);
  if (id === undefined) {
    const first = all[0];
    if (!first) throw new ApiError("not_found", "you have no mailbox this credential can use");
    return first;
  }
  const m = all.find((x) => x.id === id);
  if (!m) throw new ApiError("not_found", `no mailbox ${id} that you can use`);
  return m;
}

export interface MessageRow {
  seq: number; id: string; mailbox_id: string; thread_id: string; direction: "in" | "out"; message_id_hdr: string | null;
  in_reply_to_hdr: string | null; references_hdr: string | null; raw_key: string | null; parsed_key: string | null;
  recipient: string; from_addr: string; from_name: string; to_json: string; cc_json: string; bcc_json: string; reply_to: string;
  subject: string; snippet: string; sent_at: number; received_at: number; size: number; has_attach: number; attachments_json: string;
  auth_json: string; status: string; unread: number; starred: number; archived: number; trashed: number; spam: number;
  user_id: string | null; credential_id: string | null; redacted: number; original_key: string | null;
}

export async function requireMessage(ctx: OpCtx, id: string, scope: Scope): Promise<MessageRow> {
  const row = await ctx.db.first<MessageRow>("SELECT * FROM messages WHERE id = ?", id);
  if (!row) throw new ApiError("not_found", `no message ${id}`);
  await requireMailbox(ctx, row.mailbox_id, scope).catch(() => { throw new ApiError("not_found", `no message ${id}`); });
  return row;
}

export async function requireThread(ctx: OpCtx, id: string, scope: Scope): Promise<{ id: string; mailbox_id: string; subject: string; last_at: number }> {
  const row = await ctx.db.first<{ id: string; mailbox_id: string; subject: string; last_at: number }>("SELECT id, mailbox_id, subject, last_at FROM threads WHERE id = ?", id);
  if (!row) throw new ApiError("not_found", `no thread ${id}`);
  await requireMailbox(ctx, row.mailbox_id, scope).catch(() => { throw new ApiError("not_found", `no thread ${id}`); });
  return row;
}

export function requireHuman(ctx: OpCtx, what: string) {
  if (ctx.principal.isAgent) throw new ApiError("forbidden", `${what} needs a person signed in to the web UI, not an agent credential`, { reason: "human_required" });
}
