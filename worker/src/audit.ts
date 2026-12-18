import type { Svc } from "./db.ts";
import type { Principal } from "./auth/principal.ts";
import { toSink } from "./sink.ts";

export function actorOf(p: Principal | null): string {
  if (!p) return "system";
  return p.credentialId ? `credential:${p.credentialId}` : `user:${p.userId}`;
}

export async function audit(svc: Svc, p: Principal | null, action: string, target = "", detail: Record<string, unknown> = {}) {
  const at = Date.now();
  if (p?.requestId) detail = { ...detail, request_id: p.requestId };
  const actor = actorOf(p);
  const r = await svc.db.run("INSERT INTO audit (at, actor, credential_id, action, target, detail_json) VALUES (?, ?, ?, ?, ?, ?)",
    at, actor, p?.credentialId ?? null, action, target, JSON.stringify(detail));
  await toSink(svc, [{ id: `aud_${r.meta.last_row_id}`, kind: "audit", at, actor, credential_id: p?.credentialId ?? null, action, target, detail }]);
}
