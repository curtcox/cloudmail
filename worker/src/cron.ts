// Hourly maintenance: cost snapshots (Cloudflare keeps email analytics only 31 days), budget
// notices, expiry and retention.
import { budgetStatus, notifyBudget } from "./budget.ts";
import type { Svc } from "./db.ts";
import { snapshotCosts } from "./ops/costs.ts";
import { cloudflareApi } from "./providers/cloudflare.ts";

const DAY = 86_400_000;
export const RETENTION = { tracesDays: 90, rejectionsDays: 30, sendEventsDays: 180, intentsDays: 90, auditDays: 400, approvalsDays: 30 };

export async function runCron(svc: Svc, _at: number): Promise<void> {
  const n = svc.now;
  await svc.db.batch([
    ["DELETE FROM signin_states WHERE expires_at < ?", [n]],
    ["DELETE FROM idempotency WHERE created_at < ?", [n - 7 * DAY]],
    ["DELETE FROM sessions WHERE expires_at < ?", [n]],
    ["UPDATE approvals SET status = 'expired' WHERE status = 'pending' AND expires_at < ?", [n]],
    ["DELETE FROM approvals WHERE status != 'pending' AND created_at < ?", [n - RETENTION.approvalsDays * DAY]],
    ["DELETE FROM traces WHERE at < ?", [n - RETENTION.tracesDays * DAY]],
    ["DELETE FROM rejections WHERE at < ?", [n - RETENTION.rejectionsDays * DAY]],
    ["DELETE FROM send_events WHERE at < ?", [n - RETENTION.sendEventsDays * DAY]],
    ["DELETE FROM intents WHERE created_at < ?", [n - RETENTION.intentsDays * DAY]],
    ["DELETE FROM audit WHERE at < ?", [n - RETENTION.auditDays * DAY]],
    ["DELETE FROM suppressions WHERE expires_at IS NOT NULL AND expires_at < ?", [n]],
  ]);
  await applyMailboxRetention(svc);
  const st = await budgetStatus(svc, true);
  if (st.state === "warn" || st.state === "capped") await notifyBudget(svc, st);
  if (cloudflareApi(svc.env)) {
    try { await snapshotCosts(svc); } catch (e) { console.warn("cost snapshot failed", (e as Error).message); }
  }
}

/** Mailboxes with retention_days > 0 lose trashed and spam mail older than that. */
async function applyMailboxRetention(svc: Svc) {
  const { deleteMessageRows } = await import("./mail/store.ts");
  const boxes = await svc.db.all<{ id: string; retention_days: number }>("SELECT id, retention_days FROM mailboxes WHERE retention_days > 0");
  for (const b of boxes) {
    const old = await svc.db.all<{ id: string }>("SELECT id FROM messages WHERE mailbox_id = ? AND (trashed = 1 OR spam = 1) AND received_at < ? LIMIT 500", b.id, svc.now - b.retention_days * DAY);
    await deleteMessageRows(svc, old.map((m) => m.id));
  }
}
