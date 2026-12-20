// Admin filters (PLAN §8): block and allow lists by sender address, domain or IP.
import type { FilterAction, FilterMatch } from "@cloudmail/spec";
import type { Svc } from "../db.ts";
import { domainOf } from "../util.ts";

export interface FilterHit { id: string; action: FilterAction; match: FilterMatch; value: string }

/** The first matching filter for a sender; allow entries win over block entries. */
export async function matchFilters(svc: Svc, sender: string, ip: string | null): Promise<FilterHit | null> {
  const addr = sender.toLowerCase();
  const domain = domainOf(addr);
  const parts = domain.split(".");
  const domains = parts.map((_, i) => parts.slice(i).join(".")).filter((d) => d.includes("."));
  const rows = await svc.db.all<FilterHit>(
    `SELECT id, action, match, value FROM filters WHERE (match = 'address' AND value = ?) OR (match = 'domain' AND value IN (${domains.map(() => "?").join(",") || "''"}))${ip ? " OR (match = 'ip' AND value = ?)" : ""}`,
    addr, ...domains, ...(ip ? [ip] : []));
  const hit = rows.find((r) => r.action === "allow") ?? rows.find((r) => r.action === "block") ?? null;
  if (hit) await svc.db.run("UPDATE filters SET hits = hits + 1 WHERE id = ?", hit.id);
  return hit;
}

/** The connecting IP, from the topmost Received header the receiving MTA added, when present. */
export function senderIp(headers: Headers | Record<string, string>): string | null {
  const received = headers instanceof Headers ? headers.get("received") : headers["received"];
  const m = received ? /\[(\d{1,3}(?:\.\d{1,3}){3}|[0-9a-f:]+)\]/i.exec(received.split("\n")[0]!) : null;
  return m ? m[1]! : null;
}
