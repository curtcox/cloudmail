// Throttles at five levels (PLAN §8) with defaults an admin can override (set_limit).
import type { LimitDirection, LimitLevel } from "@cloudmail/spec";
import type { Svc } from "./db.ts";
import type { LimiterDO, TakeResult } from "./durable/limiter.ts";

export type Direction = LimitDirection;
export type Level = LimitLevel | "sender";

export const DEFAULT_LIMITS: Record<Direction, Partial<Record<Level, { per_minute: number; per_day: number }>>> = {
  outbound: { global: { per_minute: 60, per_day: 2000 }, domain: { per_minute: 60, per_day: 2000 }, address: { per_minute: 30, per_day: 500 }, user: { per_minute: 30, per_day: 500 }, credential: { per_minute: 10, per_day: 200 } },
  inbound: { global: { per_minute: 600, per_day: 100_000 }, domain: { per_minute: 600, per_day: 100_000 }, address: { per_minute: 120, per_day: 10_000 }, sender: { per_minute: 30, per_day: 2000 } },
};

export async function limitFor(svc: Svc, direction: Direction, level: Level, key: string): Promise<{ per_minute: number; per_day: number }> {
  const specific = await svc.db.first<{ per_minute: number; per_day: number }>("SELECT per_minute, per_day FROM limits WHERE id = ?", `${direction}:${level}:${key}`);
  if (specific) return specific;
  const levelDefault = await svc.db.first<{ per_minute: number; per_day: number }>("SELECT per_minute, per_day FROM limits WHERE id = ?", `${direction}:${level}:*`);
  return levelDefault ?? DEFAULT_LIMITS[direction][level] ?? { per_minute: 1_000_000, per_day: 1_000_000_000 };
}

export const bucketName = (direction: Direction, level: Level, key: string) => `${direction === "outbound" ? "out" : "in"}:${level}:${key}`;

function stub(svc: Svc, name: string) {
  svc.meter.add("do.requests", 1);
  return svc.env.LIMITER.get(svc.env.LIMITER.idFromName(name)) as unknown as DurableObjectStub<LimiterDO>;
}

export interface LimitCheck { ok: boolean; level?: Level; key?: string; retryAfterS?: number; limit?: { per_minute: number; per_day: number } }

/** Take one unit from every bucket, or none of them (earlier takes are refunded on failure). */
export async function takeAll(svc: Svc, direction: Direction, buckets: { level: Level; key: string }[], n = 1): Promise<LimitCheck> {
  const taken: string[] = [];
  for (const b of buckets) {
    const limit = await limitFor(svc, direction, b.level, b.key);
    const name = bucketName(direction, b.level, b.key);
    const r = (await stub(svc, name).take(limit.per_minute, limit.per_day, n)) as TakeResult;
    if (!r.ok) {
      await Promise.all(taken.map((t) => stub(svc, t).refund(n)));
      return { ok: false, level: b.level, key: b.key, retryAfterS: r.retryAfterS, limit };
    }
    taken.push(name);
  }
  return { ok: true };
}

export async function peekBucket(svc: Svc, direction: Direction, level: Level, key: string) {
  return (await stub(svc, bucketName(direction, level, key)).peek()) as { minute: number; day: number };
}

export async function isPaused(svc: Svc, keys: string[]): Promise<{ key: string; reason: string } | null> {
  if (!keys.length) return null;
  return svc.db.first<{ key: string; reason: string }>(`SELECT key, reason FROM paused WHERE key IN (${keys.map(() => "?").join(",")}) LIMIT 1`, ...keys);
}
