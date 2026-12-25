import type { Settings } from "@cloudmail/spec";
import type { Svc } from "./db.ts";
import { isTest } from "./env.ts";
import { parseJson } from "./util.ts";

export const DEFAULT_SETTINGS: Settings = {
  dmarc_reject: false,
  spf_fail_label: "",
  max_inbound_bytes: 26_214_400,
  blocked_extensions: ["exe", "scr", "bat", "cmd", "com", "pif", "vbs", "js", "jse", "wsf", "msi", "jar", "ps1"],
  ai_features: [],
  spam_label: "Spam",
  undo_send_seconds: 5,
  budget: { monthly_usd: 0, warn_at: 0.8, reserve_sends_per_day: 50 },
  subetha: { base_url: "https://subetha.us", events_topic: "", inbound: [] },
  setup_complete: false,
  redact_cards: false,
  redact_keep_original: false,
  budget_notified: "",
};

// Cached per isolate for a few seconds: settings are read on every message.
let cache: { at: number; value: Settings } | null = null;
const TTL_MS = 5_000;

export async function getSettings(svc: Svc): Promise<Settings> {
  if (cache && svc.now - cache.at < TTL_MS && !isTest(svc.env)) return cache.value;
  const rows = await svc.db.all<{ key: string; value: string }>("SELECT key, value FROM settings");
  const value: Settings = structuredClone(DEFAULT_SETTINGS);
  for (const r of rows) if (r.key in value) (value as unknown as Record<string, unknown>)[r.key] = parseJson(r.value, (value as unknown as Record<string, unknown>)[r.key]);
  cache = { at: svc.now, value };
  return value;
}

export async function putSettings(svc: Svc, patch: Partial<Settings>) {
  const stmts: [string, (string | number)[]][] = Object.entries(patch).filter(([k]) => k in DEFAULT_SETTINGS).map(([k, v]) => ["INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value", [k, JSON.stringify(v)]]);
  await svc.db.batch(stmts);
  cache = null;
}

export function clearSettingsCache() { cache = null; }
