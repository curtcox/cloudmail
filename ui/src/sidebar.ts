// What the rail shows on every page: mailboxes, labels and how many approvals wait.
import type { Approval } from "@cloudmail/spec";
import { call } from "./api.ts";
import { labels, mailboxes, pendingApprovals } from "./state.ts";

export async function refreshSidebar() {
  const [mb, lb, ap] = await Promise.all([call("list_mailboxes", {}, { quiet: true }), call("list_labels", {}, { quiet: true }), call("list_approvals", {}, { quiet: true }).catch(() => ({ approvals: [] as Approval[] }))]);
  mailboxes.value = mb.mailboxes;
  labels.value = lb.labels;
  pendingApprovals.value = ap.approvals.length;
}
