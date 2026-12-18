import type { Svc } from "./db.ts";
import type { Principal } from "./auth/principal.ts";

export function actorOf(p: Principal | null): string {
  if (!p) return "system";
  return p.credentialId ? `credential:${p.credentialId}` : `user:${p.userId}`;
}

export async function audit(svc: Svc, p: Principal | null, action: string, target = "", detail: Record<string, unknown> = {}) {
  await svc.db.run("INSERT INTO audit (at, actor, credential_id, action, target, detail_json) VALUES (?, ?, ?, ?, ?, ?)",
    Date.now(), actorOf(p), p?.credentialId ?? null, action, target, JSON.stringify(detail));
}
