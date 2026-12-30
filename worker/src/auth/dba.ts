// devicebasedauth.org (PLAN §5): device credentials (Authorization: DBA + DPoP), access tokens and
// MCP connector tokens, verified with the vendored @devicebasedauth/verify, plus the OpenID Connect
// client for "Sign in with devicebasedauth.org".
import { NAMESPACE, SCOPES, roleScopes, satisfiedBy, type Role, type Scope } from "@cloudmail/spec";
import type { Svc } from "../db.ts";
import { isLocal, type Env } from "../env.ts";
import { ApiError } from "../errors.ts";
import { providerFetch } from "../providers/http.ts";
import { createOidcClient, createSiteAuth, type DbaPayload, type SiteAuth, type SiteAuthResult } from "../vendor/devicebasedauth/site.js";
import { createVerifier, type CredentialVerifier } from "../vendor/devicebasedauth/verifier.js";
import type { Principal } from "./principal.ts";
import { HOUR } from "../util.ts";

const dbaIssuer = (env: Env) => (env.DBA_ISSUER || "https://devicebasedauth.org").replace(/\/$/, "");
const audience = (env: Env) => new URL(env.PUBLIC_URL).host;

/** In local mode and tests DBA_JWKS stands in for the issuer's keys, and R2 "dba-fixture/<url>" for its other documents. */
function dbaFetch(env: Env): (input: string, init?: RequestInit) => Promise<Response> {
  if (!isLocal(env) || !env.DBA_JWKS) return (input, init) => providerFetch(input, init);
  return async (input) => {
    if (input === `${dbaIssuer(env)}/.well-known/jwks.json`) return new Response(env.DBA_JWKS, { headers: { "content-type": "application/json" } });
    const obj = await env.MAIL.get(`dba-fixture/${encodeURIComponent(input)}`);
    return obj ? new Response(await obj.text()) : new Response("not found", { status: 404 });
  };
}

let site: { key: string; auth: SiteAuth; freshStatus: CredentialVerifier } | null = null;
function siteAuth(env: Env) {
  const issuer = dbaIssuer(env);
  const host = audience(env);
  const key = `${issuer}|${host}|${env.DBA_STATUS_TTL ?? ""}`;
  if (site?.key !== key) {
    const statusTtl = env.DBA_STATUS_TTL !== undefined ? Number(env.DBA_STATUS_TTL) : undefined;
    const fetcher = dbaFetch(env);
    site = {
      key,
      auth: createSiteAuth({
        audience: host, namespace: NAMESPACE, scopes: SCOPES.filter((s) => s !== "session"),
        // The user is looked up after verification, where the database is at hand.
        linkedUser: async (dbaAccount) => dbaAccount,
        issuer, fetch: fetcher, acceptConnectorTokens: true,
        ...(statusTtl !== undefined && Number.isFinite(statusTtl) ? { statusTtl } : {}),
      }),
      freshStatus: createVerifier({
        issuer, audience: host, statusTtl: 0,
        fetch: (input, init) => fetcher(input, { ...init, cache: "no-store", redirect: "error" }),
      }),
    };
  }
  return site;
}

async function requireFreshStatus(verifier: CredentialVerifier, payload: DbaPayload): Promise<void> {
  let revoked: boolean;
  try { revoked = await verifier.isRevoked(payload); }
  catch { throw new ApiError("provider_unavailable", "devicebasedauth.org is unavailable (status_unavailable)"); }
  if (revoked) throw new ApiError("unauthorized", "devicebasedauth.org credential refused: revoked", { dba_code: "revoked" });
}

function hasDbaCredential(req: Request): boolean {
  const h = req.headers.get("authorization");
  if (!h) return false;
  const [scheme, value] = h.split(/\s+/, 2);
  if (scheme?.toLowerCase() === "dba") return true;
  if (scheme?.toLowerCase() !== "bearer" || !value?.startsWith("eyJ")) return false;
  try {
    const header = JSON.parse(atob(value.split(".")[0]!.replace(/-/g, "+").replace(/_/g, "/"))) as { typ?: string };
    return typeof header.typ === "string" && header.typ.includes("+jwt");
  } catch { return false; }
}

export async function authenticateDba(svc: Svc, req: Request): Promise<Principal | null> {
  if (!hasDbaCredential(req)) return null;
  const { auth, freshStatus } = siteAuth(svc.env);
  const r = await auth.authenticate(req);
  if (!r) return null;
  if (!r.ok) {
    if (r.status === 503) throw new ApiError("provider_unavailable", `devicebasedauth.org is unavailable (${r.code})`);
    throw new ApiError("unauthorized", `devicebasedauth.org credential refused: ${r.code}${r.message ? ` (${r.message})` : ""}`, { dba_code: r.code });
  }
  const user = await svc.db.first<{ id: string; role: Role; name: string }>("SELECT id, role, name FROM users WHERE dba_account = ? AND removed_at IS NULL", r.dbaAccount);
  if (!user) throw new ApiError("forbidden", `devicebasedauth.org account ${r.dbaAccount} is not a member of this cloudmail instance; ask an admin for an invite`, { reason: "account_not_linked", dba_account: r.dbaAccount });
  const name = typeof r.payload.device?.name === "string" ? r.payload.device.name.slice(0, 100) : "";
  await noteCredential(svc, r, user.id, name);
  const paused = await svc.db.first<{ reason: string }>("SELECT reason FROM paused WHERE key = ?", `credential:${r.credentialId}`);
  if (paused) throw new ApiError("forbidden", `this credential is paused: ${paused.reason}`, { reason: "credential_paused" });
  const role = new Set(roleScopes(user.role));
  const candidates = resourceCandidates(r);
  return {
    userId: user.id, role: user.role, name: user.name, kind: r.kind, credentialId: r.credentialId, deviceName: name || null, sessionId: null,
    isAgent: true,
    requireFreshStatus: () => requireFreshStatus(freshStatus, r.payload),
    holds: (s: Scope) => satisfiedBy(s).some((x) => role.has(x) && candidates.some((res) => auth.allows(r, x, res))),
    allows: (s: Scope, resource?: string) => satisfiedBy(s).some((x) => role.has(x) && (auth.allows(r, x, resource) || (resource !== undefined && auth.allows(r, x, undefined)))),
  };
}

/** Resources named in the credential's grants, so "holds this scope on something" can be decided. */
function resourceCandidates(r: Extract<SiteAuthResult, { ok: true }>): (string | undefined)[] {
  const out: (string | undefined)[] = [undefined];
  for (const g of r.payload.grants ?? []) for (const res of Array.isArray(g.resources) ? g.resources : []) if (typeof res === "string") out.push(res.endsWith("*") ? res.slice(0, -1) : res);
  return out;
}

async function noteCredential(svc: Svc, r: Extract<SiteAuthResult, { ok: true }>, userId: string, name: string) {
  const row = await svc.db.first<{ last_seen_at: number; user_id: string }>("SELECT last_seen_at, user_id FROM credentials WHERE id = ?", r.credentialId);
  if (row && row.user_id === userId && svc.now - row.last_seen_at < HOUR) return;
  await svc.db.run("INSERT INTO credentials (id, user_id, device_id, name, kind, first_seen_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET user_id = excluded.user_id, name = excluded.name, last_seen_at = excluded.last_seen_at",
    r.credentialId, userId, r.deviceId, name, r.kind, svc.now, svc.now);
}

export function oidcClient(env: Env) {
  return createOidcClient({ clientId: audience(env), redirectUri: `${env.PUBLIC_URL.replace(/\/$/, "")}/auth/callback`, issuer: dbaIssuer(env), fetch: dbaFetch(env) });
}
