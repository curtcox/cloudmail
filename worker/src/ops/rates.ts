// Rate monitoring and throttling (PLAN §8): rates by hour and dimension, limits in effect, paused
// senders, the audit log.
import { OUTBOX_STATUSES, type OutboxStatus } from "@cloudmail/spec";
import { audit } from "../audit.ts";
import { ApiError } from "../errors.ts";
import { DEFAULT_LIMITS, bucketName, limitFor, peekBucket, type Direction, type Level } from "../limits.ts";
import { REPUTATION } from "../outbound.ts";
import { domainOf, parseJson } from "../util.ts";
import { decodeCursor, encodeCursor } from "./mail.ts";
import type { Handlers } from "./types.ts";

const HOUR = 3_600_000;

export const rateHandlers: Handlers = {
  async get_rates(ctx, input: { hours?: number; by?: "domain" | "address" | "user" | "credential" | "rule" }) {
    const hours = input.hours ?? 24;
    const since = ctx.now - hours * HOUR;
    const bucket = (col: string) => `CAST(${col} / ${HOUR} AS INTEGER) * ${HOUR}`;
    const [inbound, outbound, rejected, events, outbox] = await Promise.all([
      ctx.db.all<{ hour: number; n: number }>(`SELECT ${bucket("received_at")} AS hour, COUNT(*) AS n FROM messages WHERE direction = 'in' AND received_at >= ? GROUP BY hour`, since),
      ctx.db.all<{ hour: number; n: number; status: string }>(`SELECT ${bucket("created_at")} AS hour, status, COALESCE(SUM(json_array_length(recipients_json)), 0) AS n FROM outbox WHERE created_at >= ? GROUP BY hour, status`, since),
      ctx.db.all<{ hour: number; n: number; reason: string }>(`SELECT ${bucket("at")} AS hour, reason, COUNT(*) AS n FROM rejections WHERE at >= ? GROUP BY hour, reason`, since),
      ctx.db.all<{ type: string; n: number }>("SELECT type, COUNT(*) AS n FROM send_events WHERE at >= ? GROUP BY type", since),
      ctx.db.all<{ status: string; n: number }>("SELECT status, COUNT(*) AS n FROM outbox WHERE status IN ('queued', 'sending', 'held') OR (status = 'failed' AND updated_at >= ?) GROUP BY status", since),
    ]);
    const series = new Map<number, { hour: number; inbound: number; outbound: number; rejected: number; failed: number }>();
    const first = Math.floor(since / HOUR) * HOUR;
    for (let h = first; h <= ctx.now; h += HOUR) series.set(h, { hour: h, inbound: 0, outbound: 0, rejected: 0, failed: 0 });
    const at = (h: number) => series.get(h) ?? series.set(h, { hour: h, inbound: 0, outbound: 0, rejected: 0, failed: 0 }).get(h)!;
    for (const r of inbound) at(r.hour).inbound += r.n;
    for (const r of outbound) { if (r.status === "sent" || r.status === "sending" || r.status === "queued") at(r.hour).outbound += r.n; if (r.status === "failed") at(r.hour).failed += r.n; }
    for (const r of rejected) at(r.hour).rejected += r.n;
    const sent = outbound.filter((r) => r.status === "sent").reduce((n, r) => n + r.n, 0);
    const ev = (t: string) => events.find((e) => e.type === t)?.n ?? 0;
    let top: { key: string; inbound: number; outbound: number }[] = [];
    if (input.by) {
      const m = new Map<string, { key: string; inbound: number; outbound: number }>();
      const add = (key: string, dir: "inbound" | "outbound", n: number) => { const e = m.get(key) ?? { key, inbound: 0, outbound: 0 }; e[dir] += n; m.set(key, e); };
      if (input.by === "domain" || input.by === "address") {
        for (const r of await ctx.db.all<{ recipient: string; n: number }>("SELECT recipient, COUNT(*) AS n FROM messages WHERE direction = 'in' AND received_at >= ? GROUP BY recipient", since)) add(input.by === "domain" ? domainOf(r.recipient) : r.recipient, "inbound", r.n);
        for (const r of await ctx.db.all<{ from_addr: string; n: number }>("SELECT from_addr, COALESCE(SUM(json_array_length(recipients_json)), 0) AS n FROM outbox WHERE created_at >= ? AND status NOT IN ('cancelled', 'held') GROUP BY from_addr", since)) add(input.by === "domain" ? domainOf(r.from_addr) : r.from_addr, "outbound", r.n);
      } else if (input.by === "user" || input.by === "credential") {
        const col = input.by === "user" ? "user_id" : "credential_id";
        for (const r of await ctx.db.all<{ k: string | null; n: number }>(`SELECT ${col} AS k, COALESCE(SUM(json_array_length(recipients_json)), 0) AS n FROM outbox WHERE created_at >= ? AND status NOT IN ('cancelled', 'held') GROUP BY ${col}`, since)) add(r.k ?? "(browser session)", "outbound", r.n);
      } else {
        for (const r of await ctx.db.all<{ rule_id: string; n: number }>("SELECT rule_id, COUNT(*) AS n FROM traces WHERE at >= ? AND rule_id IS NOT NULL AND matched = 1 GROUP BY rule_id", since)) add(r.rule_id, "inbound", r.n);
      }
      top = [...m.values()].sort((a, b) => b.inbound + b.outbound - (a.inbound + a.outbound)).slice(0, 50);
    }
    return {
      hours,
      series: [...series.values()].sort((a, b) => a.hour - b.hour),
      totals: { inbound: inbound.reduce((n, r) => n + r.n, 0), outbound: sent, rejected: rejected.reduce((n, r) => n + r.n, 0), rejected_by_reason: Object.fromEntries(["no_recipient", "too_large", "blocked", "throttled"].map((k) => [k, rejected.filter((r) => r.reason === k).reduce((n, r) => n + r.n, 0)])) },
      reputation: {
        delivered: ev("delivered"), hard_bounces: ev("hard_bounce"), soft_bounces: ev("soft_bounce"), complaints: ev("complaint"),
        bounce_rate: sent ? ev("hard_bounce") / sent : 0, complaint_rate: sent ? ev("complaint") / sent : 0,
        thresholds: { bounce_rate: REPUTATION.bounceRate, complaint_rate: REPUTATION.complaintRate, min_sends: REPUTATION.minSends },
      },
      outbox: Object.fromEntries(OUTBOX_STATUSES.filter((s): s is Exclude<OutboxStatus, "sent" | "cancelled"> => s !== "sent" && s !== "cancelled").map((s) => [s, outbox.find((o) => o.status === s)?.n ?? 0])),
      ...(input.by ? { by: input.by, top } : {}),
    };
  },

  async list_limits(ctx) {
    const rows = await ctx.db.all<{ id: string; level: Level; key: string; direction: Direction; per_minute: number; per_day: number; updated_at: number }>("SELECT * FROM limits ORDER BY direction, level, key");
    const effective = [];
    for (const direction of ["outbound", "inbound"] as const) {
      for (const [level, def] of Object.entries(DEFAULT_LIMITS[direction]) as [Level, { per_minute: number; per_day: number }][]) {
        const levelRow = rows.find((r) => r.direction === direction && r.level === level && r.key === "*");
        effective.push({ direction, level, key: "*", per_minute: levelRow?.per_minute ?? def.per_minute, per_day: levelRow?.per_day ?? def.per_day, source: levelRow ? "set" : "default" });
      }
    }
    const specific = [];
    for (const r of rows.filter((x) => x.key !== "*")) {
      const usage = await peekBucket(ctx, r.direction, r.level, r.key).catch(() => null);
      specific.push({ ...r, usage });
    }
    const global = await peekBucket(ctx, "outbound", "global", "*").catch(() => null);
    const paused = await ctx.db.all("SELECT key, reason, at FROM paused ORDER BY at DESC");
    return { defaults: effective, overrides: specific, global_outbound_usage: global, paused };
  },

  async set_limit(ctx, input: { level: Level; key?: string; direction: Direction; per_minute: number; per_day: number }) {
    if (input.level !== "global" && !input.key) throw new ApiError("validation_failed", `a ${input.level} limit needs a key`);
    if (input.per_minute > input.per_day) throw new ApiError("validation_failed", "per_minute can't be more than per_day");
    if (input.direction === "inbound" && (input.level === "user" || input.level === "credential")) throw new ApiError("validation_failed", "inbound limits apply to global, domain, address and sender");
    const key = input.level === "global" ? "*" : input.key!.toLowerCase();
    const before = await limitFor(ctx, input.direction, input.level, key);
    const id = `${input.direction}:${input.level}:${key}`;
    const after = { per_minute: input.per_minute, per_day: input.per_day };
    // admin:rates may set any limit; admin:rates:tighten alone only one no looser than before.
    const tightenOnly = !ctx.principal.holds("admin:rates");
    const looser = after.per_minute > before.per_minute || after.per_day > before.per_day;
    const refuse = () => new ApiError("not_tighter", `with admin:rates:tighten you can only lower this limit; it is ${before.per_minute}/minute and ${before.per_day}/day`, { reason: "not_tighter", before, after });
    if (tightenOnly && looser) throw refuse();
    if (ctx.dryRun) return { dry_run: true, id, before, after, tighten_only: tightenOnly };
    const fallback = DEFAULT_LIMITS[input.direction][input.level] ?? { per_minute: 1_000_000, per_day: 1_000_000_000 };
    const levelId = `${input.direction}:${input.level}:*`;
    // One statement, so the limit in effect is compared and replaced atomically: a concurrent
    // change can't slip a looser limit in between.
    const r = await ctx.db.run(`INSERT INTO limits (id, level, key, direction, per_minute, per_day, updated_at) SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7
      WHERE ?11 = 0 OR (?5 <= COALESCE((SELECT per_minute FROM limits WHERE id = ?1), (SELECT per_minute FROM limits WHERE id = ?8), ?9)
                    AND ?6 <= COALESCE((SELECT per_day FROM limits WHERE id = ?1), (SELECT per_day FROM limits WHERE id = ?8), ?10))
      ON CONFLICT (id) DO UPDATE SET per_minute = excluded.per_minute, per_day = excluded.per_day, updated_at = excluded.updated_at`,
      id, input.level, key, input.direction, input.per_minute, input.per_day, ctx.now, levelId, fallback.per_minute, fallback.per_day, tightenOnly ? 1 : 0);
    if (!r.meta.changes) throw refuse();
    await audit(ctx, ctx.principal, "limit.set", id, { before, after, ...(tightenOnly ? { tighten_only: true } : {}) });
    return { id, bucket: bucketName(input.direction, input.level, key), before, after };
  },

  async resume_sender(ctx, input: { key: string }) {
    const key = input.key.includes(":") ? input.key : `address:${input.key.toLowerCase()}`;
    const p = await ctx.db.first<{ reason: string }>("SELECT reason FROM paused WHERE key = ?", key);
    if (!p) throw new ApiError("not_found", `${key} is not paused`);
    await ctx.db.run("DELETE FROM paused WHERE key = ?", key);
    await audit(ctx, ctx.principal, "sender.resumed", key, { was: p.reason });
    return { ok: true, key, was: p.reason };
  },

  async list_audit(ctx, input: { actor?: string; action?: string; cursor?: string; limit?: number }) {
    const limit = input.limit ?? 100;
    const cur = decodeCursor(input.cursor);
    const where: string[] = [];
    const args: (string | number)[] = [];
    if (input.actor) { where.push("actor = ?"); args.push(input.actor); }
    if (input.action) { where.push(input.action.endsWith("*") ? "action LIKE ?" : "action = ?"); args.push(input.action.endsWith("*") ? `${input.action.slice(0, -1)}%` : input.action); }
    if (cur) { where.push("id < ?"); args.push(Number(cur[1])); }
    const rows = await ctx.db.all<{ id: number; at: number; actor: string; credential_id: string | null; action: string; target: string; detail_json: string }>(
      `SELECT * FROM audit ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY id DESC LIMIT ?`, ...args, limit + 1);
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return { entries: page.map((r) => ({ id: r.id, at: r.at, actor: r.actor, credential_id: r.credential_id, action: r.action, target: r.target, detail: parseJson(r.detail_json, {}) })), next_cursor: rows.length > limit && last ? encodeCursor(last.at, String(last.id)) : null };
  },
};
