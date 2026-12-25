import { applyD1Migrations, env, type D1Migration } from "cloudflare:test";
import { beforeEach } from "vitest";
import { interceptJobs } from "../src/queue.ts";
import { clearSettingsCache } from "../src/settings.ts";
import { runInline } from "./inline-queues.ts";

interceptJobs(runInline);

const e = env as unknown as { DB: D1Database; TEST_MIGRATIONS: D1Migration[] };
await applyD1Migrations(e.DB, e.TEST_MIGRATIONS);

const TABLES = ["settings", "users", "invites", "sessions", "signin_states", "credentials", "domains", "mailboxes", "mailbox_members", "addresses", "threads", "messages", "message_fts", "labels", "message_labels", "contacts", "drafts", "outbox", "approvals", "suppressions", "rules", "rule_versions", "function_store", "traces", "intents", "filters", "limits", "paused", "meters", "cost_snapshots", "send_events", "audit", "idempotency", "webhooks", "mirrors", "mirror_threads"];

beforeEach(async () => {
  await e.DB.batch(TABLES.filter((t) => t !== "settings").map((t) => e.DB.prepare(`DELETE FROM ${t}`)).concat([e.DB.prepare("DELETE FROM settings WHERE key != 'instance_secret'")]));
  // Limiter Durable Objects keep their counts between tests, so tests get generous instance-wide
  // limits and per-test addresses where they test throttling itself.
  await e.DB.batch(["outbound:global:*", "outbound:domain:*", "outbound:user:*", "outbound:address:*", "inbound:global:*", "inbound:address:*", "inbound:sender:*"].map((id) => {
    const [direction, level] = id.split(":");
    return e.DB.prepare("INSERT INTO limits (id, level, key, direction, per_minute, per_day, updated_at) VALUES (?, ?, '*', ?, 100000, 1000000, 0)").bind(id, level, direction);
  }));
  clearSettingsCache();
});
