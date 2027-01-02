// Fronted mode (PLAN §5.1): the gateway's principal assertion becomes a cloudmail principal. The
// gateway decides who is calling and which scopes it allows; cloudmail intersects those with the
// person's role and applies everything else itself.
import { checkAssertion, frontHolds, frontResourceAllows, roleScopes, type PrincipalAssertion, type Role, type Scope } from "@cloudmail/spec";
import { audit } from "../audit.ts";
import type { Svc } from "../db.ts";
import type { Env } from "../env.ts";
import { ApiError } from "../errors.ts";
import { newId, safeEqual } from "../util.ts";
import type { Principal } from "./principal.ts";
import { onFirstUser } from "./session.ts";

export const isFronted = (env: Env) => env.AUTH_MODE === "fronted";

/** Shorter cannot be 32 random bytes, in hex or base64. */
const MIN_FRONT_KEY = 43;

/**
 * Front's caller is the gateway: it sent FRONT_KEY. Without that secret, the binding is the only proof, unless
 * the instance file asks for a key; then, and with one too short to be random, every call is refused.
 */
export function checkFrontKey(env: Env, given: unknown): void {
  const key = env.FRONT_KEY;
  if (!key && env.FRONT_KEY_REQUIRED !== "true") return;
  if (!key || key.length < MIN_FRONT_KEY) throw new ApiError("not_configured", "FRONT_KEY is missing or too short: set 32 random bytes with `wrangler secret put`", { reason: "front_key" });
  if (typeof given !== "string" || !safeEqual(given, key)) throw new ApiError("unauthorized", "this call does not carry the instance's front key", { reason: "front_key" });
}

/** The user for a subject. FRONTED_OWNER becomes the owner on its first call; admins add others. */
async function userForSubject(svc: Svc, a: PrincipalAssertion): Promise<{ id: string; role: Role; name: string }> {
  const existing = await svc.db.first<{ id: string; role: Role; name: string }>("SELECT id, role, name FROM users WHERE dba_account = ? AND removed_at IS NULL", a.subject);
  if (existing) return existing;
  const owner = svc.env.FRONTED_OWNER?.trim();
  if (owner && owner === a.subject) {
    const owned = await svc.db.first<{ n: number }>("SELECT COUNT(*) AS n FROM users WHERE role = 'owner' AND removed_at IS NULL AND dba_account IS NOT NULL");
    if ((owned?.n ?? 0) === 0) {
      const id = newId("u");
      const name = (a.display_name ?? "").slice(0, 100);
      await svc.db.run("INSERT INTO users (id, dba_account, name, role, created_at) VALUES (?, ?, ?, 'owner', ?)", id, a.subject, name, svc.now);
      await onFirstUser(svc, id, "owner");
      await audit(svc, null, "user.owner_claimed", id, { subject: a.subject, via: "fronted" });
      return { id, role: "owner", name };
    }
  }
  throw new ApiError("forbidden", `${a.subject} is not a member of this cloudmail instance; an admin adds people with add_user`, { reason: "account_not_linked", subject: a.subject });
}

export async function principalFromAssertion(svc: Svc, value: unknown): Promise<Principal> {
  if (!isFronted(svc.env)) throw new ApiError("not_configured", "this instance is not in fronted mode (AUTH_MODE=fronted)");
  const problems = checkAssertion(value);
  if (problems.length) throw new ApiError("unauthorized", `invalid principal assertion: ${problems.map((p) => `${p.path} ${p.message}`).join("; ")}`, { reason: "bad_assertion", problems });
  const a = value as PrincipalAssertion;
  const user = await userForSubject(svc, a);
  const credentialId = a.credential_id ? `gw:${a.credential_id}` : null;
  if (credentialId) {
    const paused = await svc.db.first<{ reason: string }>("SELECT reason FROM paused WHERE key = ?", `credential:${credentialId}`);
    if (paused) throw new ApiError("forbidden", `this credential is paused: ${paused.reason}`, { reason: "credential_paused" });
    await svc.db.run("INSERT INTO credentials (id, user_id, device_id, name, kind, first_seen_at, last_seen_at) VALUES (?, ?, ?, ?, 'gateway', ?, ?) ON CONFLICT (id) DO UPDATE SET name = excluded.name, last_seen_at = excluded.last_seen_at",
      credentialId, user.id, credentialId, (a.device_name ?? "").slice(0, 100), svc.now, svc.now);
  }
  const role = roleScopes(user.role);
  const holds = (s: Scope) => frontHolds(a, role, s);
  return {
    userId: user.id, role: user.role, name: user.name || a.display_name || "", kind: "gateway",
    credentialId, deviceName: a.device_name ?? null, sessionId: null, isAgent: a.agent,
    ...(a.request_id ? { requestId: a.request_id } : {}),
    holds,
    allows: (s, resource) => holds(s) && frontResourceAllows(a.resources, resource),
  };
}
