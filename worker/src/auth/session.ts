// Browser sessions after "Sign in with devicebasedauth.org", and local-mode stand-ins.
import { SCOPES, type Role, type Scope } from "@cloudmail/spec";
import type { Svc } from "../db.ts";
import { ApiError } from "../errors.ts";
import { newId, randomSecret, safeEqual, sha256Hex } from "../util.ts";
import { authenticateDba } from "./dba.ts";
import { rolePrincipal, type Principal } from "./principal.ts";

export const SESSION_COOKIE = "cm_session";
export const SESSION_TTL_MS = 30 * 86_400_000;

export const isLocal = (svc: Svc) => svc.env.ENVIRONMENT === "local" || svc.env.ENVIRONMENT === "test";

export async function createSession(svc: Svc, userId: string, label: string): Promise<{ token: string; id: string; expiresAt: number }> {
  const id = newId("ses");
  const secret = randomSecret();
  const expiresAt = svc.now + SESSION_TTL_MS;
  await svc.db.run("INSERT INTO sessions (id, secret_hash, user_id, label, created_at, expires_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?, ?)", id, await sha256Hex(secret), userId, label, svc.now, expiresAt, svc.now);
  return { token: `cms_${id}.${secret}`, id, expiresAt };
}

export function sessionCookie(svc: Svc, token: string, maxAgeS: number): string {
  const secure = svc.env.PUBLIC_URL.startsWith("https:") ? "; Secure" : "";
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeS}${secure}`;
}

function readCookie(req: Request, name: string): string | null {
  const h = req.headers.get("cookie");
  if (!h) return null;
  for (const part of h.split(/;\s*/)) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i) === name) return part.slice(i + 1);
  }
  return null;
}

async function authenticateSession(svc: Svc, req: Request): Promise<Principal | null> {
  const h = req.headers.get("authorization");
  let token: string | null = null;
  let viaCookie = false;
  if (h?.startsWith("Bearer cms_")) token = h.slice(7);
  else if (!h) { token = readCookie(req, SESSION_COOKIE); viaCookie = token !== null; }
  if (!token) return null;
  const m = /^cms_(ses_[a-z2-7]+)\.([A-Za-z0-9_-]+)$/.exec(token);
  if (!m) throw new ApiError("unauthorized", "malformed session token");
  // Cookie-authenticated writes must come from our own page (SameSite=Lax plus a custom header).
  if (viaCookie && !["GET", "HEAD", "OPTIONS"].includes(req.method) && req.headers.get("x-requested-with") !== "cloudmail") {
    throw new ApiError("forbidden", "cookie-authenticated requests that change things need the X-Requested-With: cloudmail header");
  }
  const row = await svc.db.first<{ secret_hash: string; user_id: string; expires_at: number; revoked_at: number | null; last_seen_at: number | null; role: Role; name: string; removed_at: number | null }>(
    "SELECT s.secret_hash, s.user_id, s.expires_at, s.revoked_at, s.last_seen_at, u.role, u.name, u.removed_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = ?", m[1]!);
  if (!row || row.revoked_at || row.expires_at < svc.now || row.removed_at || !safeEqual(row.secret_hash, await sha256Hex(m[2]!))) throw new ApiError("unauthorized", "session expired or signed out; sign in again");
  if (!row.last_seen_at || svc.now - row.last_seen_at > 3_600_000) await svc.db.run("UPDATE sessions SET last_seen_at = ? WHERE id = ?", svc.now, m[1]!);
  return rolePrincipal({ userId: row.user_id, role: row.role, name: row.name, kind: "session", credentialId: null, deviceName: null, sessionId: m[1]!, isAgent: false });
}

/** Local mode only: `Authorization: LocalDev <name>`; X-LocalDev-Agent: 1 acts as an agent; X-LocalDev-Scopes limits scopes. */
async function authenticateLocal(svc: Svc, req: Request): Promise<Principal | null> {
  const h = req.headers.get("authorization");
  if (!h?.startsWith("LocalDev ")) return null;
  if (!isLocal(svc)) throw new ApiError("unauthorized", "LocalDev credentials only work in local mode");
  const name = h.slice(9).trim().slice(0, 64);
  if (!name) throw new ApiError("unauthorized", "LocalDev needs a name");
  const user = await ensureLocalUser(svc, name);
  const agent = req.headers.get("x-localdev-agent") === "1";
  const scopeHeader = req.headers.get("x-localdev-scopes");
  const limit = scopeHeader ? new Set(scopeHeader.split(",").map((s) => s.trim()).filter((s): s is Scope => (SCOPES as readonly string[]).includes(s))) : undefined;
  return rolePrincipal({ userId: user.id, role: user.role, name: user.name, kind: "local", credentialId: agent ? `local_${name}` : null, deviceName: agent ? `${name} (local agent)` : null, sessionId: null, isAgent: agent }, limit);
}

export async function ensureLocalUser(svc: Svc, name: string): Promise<{ id: string; role: Role; name: string }> {
  const existing = await svc.db.first<{ id: string; role: Role; name: string }>("SELECT id, role, name FROM users WHERE local_name = ? AND removed_at IS NULL", name);
  if (existing) return existing;
  const any = await svc.db.first<{ n: number }>("SELECT COUNT(*) AS n FROM users WHERE removed_at IS NULL");
  const role: Role = (any?.n ?? 0) === 0 ? "owner" : "member";
  const id = newId("u");
  await svc.db.run("INSERT INTO users (id, local_name, name, role, created_at) VALUES (?, ?, ?, ?, ?)", id, name, name, role, svc.now);
  await onFirstUser(svc, id, role);
  return { id, role, name };
}

/** The first person gets a mailbox so the instance is usable at once. */
export async function onFirstUser(svc: Svc, userId: string, role: Role) {
  if (role !== "owner") return;
  const mb = await svc.db.first<{ id: string }>("SELECT id FROM mailboxes LIMIT 1");
  if (mb) {
    await svc.db.run("INSERT OR IGNORE INTO mailbox_members (mailbox_id, user_id) VALUES (?, ?)", mb.id, userId);
    return;
  }
  const id = newId("mb");
  await svc.db.batch([
    ["INSERT INTO mailboxes (id, name, retention_days, created_at) VALUES (?, ?, 0, ?)", [id, "Main", svc.now]],
    ["INSERT INTO mailbox_members (mailbox_id, user_id) VALUES (?, ?)", [id, userId]],
  ]);
}

/** The request's principal, or null when it carries no credential. */
export async function authenticateOptional(svc: Svc, req: Request): Promise<Principal | null> {
  return (await authenticateLocal(svc, req)) ?? (await authenticateDba(svc, req)) ?? (await authenticateSession(svc, req));
}

export async function authenticate(svc: Svc, req: Request): Promise<Principal> {
  // Fronted mode: only the gateway's assertion, passed in by Front.request, identifies anyone.
  if (svc.env.FRONT_PRINCIPAL) return svc.env.FRONT_PRINCIPAL;
  if (svc.env.AUTH_MODE === "fronted") throw new ApiError("unauthorized", "this instance is fronted by a gateway; call it through its Front entrypoint");
  const p = await authenticateOptional(svc, req);
  if (!p) throw new ApiError("unauthorized", "sign in with devicebasedauth.org, or send a DBA credential (Authorization: DBA … with a DPoP header)");
  return p;
}
