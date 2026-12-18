// An instance secret for signing image-proxy URLs and webhook payloads, made on first use and kept
// in the database (never in URLs or logs).
import type { Svc } from "./db.ts";
import { randomSecret } from "./util.ts";

let cached: string | null = null;

export async function instanceSecret(svc: Svc): Promise<string> {
  if (cached) return cached;
  const row = await svc.db.first<{ value: string }>("SELECT value FROM settings WHERE key = 'instance_secret'");
  if (row) return (cached = JSON.parse(row.value) as string);
  await svc.db.run("INSERT OR IGNORE INTO settings (key, value) VALUES ('instance_secret', ?)", JSON.stringify(randomSecret(32)));
  const again = await svc.db.first<{ value: string }>("SELECT value FROM settings WHERE key = 'instance_secret'");
  return (cached = JSON.parse(again!.value) as string);
}
