// /auth/*: Sign in with devicebasedauth.org (OIDC, PKCE), invites, sign-out, and local sign-in.
import type { Hono } from "hono";
import { parseProblemReports, type Role } from "@cloudmail/spec";
import { audit } from "../audit.ts";
import { withSvc, type Svc } from "../db.ts";
import { isLocal, type Env } from "../env.ts";
import { ApiError } from "../errors.ts";
import { newId, parseJson, sha256Hex } from "../util.ts";
import { oidcClient } from "./dba.ts";
import { createSession, ensureLocalUser, onFirstUser, SESSION_TTL_MS, sessionCookie, SESSION_COOKIE, authenticateOptional } from "./session.ts";

const STATE_TTL_MS = 10 * 60_000;

const safeReturn = (s: string | null | undefined) => (s && s.startsWith("/") && !s.startsWith("//") ? s : "/");

function page(title: string, body: string, status = 200) {
  const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
  return new Response(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${esc(title)}</title><body style="font:16px system-ui;max-width:36em;margin:4em auto;padding:0 1em"><h1>${esc(title)}</h1><p>${esc(body)}</p><p><a href="/">Back to cloudmail</a></p>`,
    { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
}

export function registerAuthRoutes(app: Hono<{ Bindings: Env }>) {
  app.get("/auth/config", (c) => c.json({ environment: c.env.ENVIRONMENT, signin: isLocal(c.env) ? ["local", "dba"] : ["dba"], issuer: c.env.DBA_ISSUER ?? "https://devicebasedauth.org", problem_reports: parseProblemReports(c.env.PROBLEM_REPORTS) }));

  app.get("/auth/signin", (c) =>
    withSvc(c.env, c.executionCtx, async (svc) => {
      await svc.db.run("DELETE FROM signin_states WHERE expires_at < ?", svc.now);
      let begun;
      try { begun = await oidcClient(c.env).begin({ scope: "openid" }); } catch (e) { return page("devicebasedauth.org is unavailable", `Try again in a moment. (${(e as Error).message})`, 503); }
      await svc.db.run("INSERT INTO signin_states (state, nonce, verifier, invite, return_to, expires_at) VALUES (?, ?, ?, ?, ?, ?)",
        begun.state.state, begun.state.nonce, begun.state.verifier, c.req.query("invite") ?? null, safeReturn(c.req.query("return")), svc.now + STATE_TTL_MS);
      return c.redirect(begun.url, 302);
    }),
  );

  app.get("/auth/callback", (c) =>
    withSvc(c.env, c.executionCtx, async (svc) => {
      const state = c.req.query("state");
      if (!state) return page("Sign-in failed", "The sign-in response was missing its state. Start again.", 400);
      const saved = await svc.db.first<{ nonce: string; verifier: string; invite: string | null; return_to: string | null; expires_at: number }>("DELETE FROM signin_states WHERE state = ? RETURNING nonce, verifier, invite, return_to, expires_at", state);
      if (!saved || saved.expires_at < svc.now) return page("Sign-in expired", "That sign-in took too long or was already used. Start again.", 400);
      let claims;
      try {
        claims = await oidcClient(c.env).finish(new URL(c.req.url).searchParams, { state, nonce: saved.nonce, verifier: saved.verifier });
      } catch (e) {
        return page("Sign-in failed", `devicebasedauth.org did not confirm the sign-in: ${(e as Error).message}`, 401);
      }
      const dbaAccount = typeof claims.acct === "string" ? claims.acct : claims.sub;
      try {
        const user = await userForSignin(svc, dbaAccount, saved.invite);
        const s = await createSession(svc, user.id, "Browser (devicebasedauth.org)");
        await audit(svc, { userId: user.id, credentialId: null } as never, "session.signin", user.id, { via: "devicebasedauth.org" });
        return new Response(null, { status: 302, headers: { location: safeReturn(saved.return_to), "set-cookie": sessionCookie(svc, s.token, SESSION_TTL_MS / 1000) } });
      } catch (e) {
        if (e instanceof ApiError) return page("Not a member yet", e.message, e.status);
        throw e;
      }
    }, { awaitFlush: true }),
  );

  // An invite link: sign in with devicebasedauth.org and claim it.
  app.get("/auth/invite/:code", (c) => c.redirect(`/auth/signin?invite=${encodeURIComponent(c.req.param("code"))}`, 302));

  app.post("/auth/signout", (c) =>
    withSvc(c.env, c.executionCtx, async (svc) => {
      const p = await authenticateOptional(svc, c.req.raw).catch(() => null);
      if (p?.sessionId) await svc.db.run("UPDATE sessions SET revoked_at = ? WHERE id = ?", svc.now, p.sessionId);
      return c.json({ ok: true }, 200, { "set-cookie": `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0` });
    }),
  );

  // Local mode only: sign in by name, no devicebasedauth.org needed.
  app.post("/auth/local", (c) =>
    withSvc(c.env, c.executionCtx, async (svc) => {
      if (!isLocal(svc.env)) throw new ApiError("not_found", "local sign-in is only available in local mode");
      const body = await c.req.json<{ name?: string }>().catch(() => ({} as { name?: string }));
      const name = (body.name ?? "").trim().slice(0, 64);
      if (!name) throw new ApiError("bad_request", "name is required");
      const user = await ensureLocalUser(svc, name);
      const s = await createSession(svc, user.id, "Browser (local)");
      return c.json({ ok: true, user_id: user.id, role: user.role }, 200, { "set-cookie": sessionCookie(svc, s.token, SESSION_TTL_MS / 1000) });
    }),
  );
}

/** The user a devicebasedauth.org account signs in as: existing, first (owner), or by invite. */
export async function userForSignin(svc: Svc, dbaAccount: string, invite: string | null): Promise<{ id: string; role: Role }> {
  const existing = await svc.db.first<{ id: string; role: Role }>("SELECT id, role FROM users WHERE dba_account = ? AND removed_at IS NULL", dbaAccount);
  if (existing) return existing;
  const count = await svc.db.first<{ n: number }>("SELECT COUNT(*) AS n FROM users WHERE removed_at IS NULL AND dba_account IS NOT NULL");
  if ((count?.n ?? 0) === 0 && !invite) {
    // The first devicebasedauth.org account to sign in owns the instance, but once deployed
    // (production or staging) only the one the operator named: otherwise anyone who found a fresh
    // deployment could claim it.
    const named = svc.env.OWNER_DBA_ACCOUNT?.trim();
    if (named ? named !== dbaAccount : !isLocal(svc.env)) {
      throw new ApiError("forbidden", named
        ? "This instance is waiting for its owner to sign in."
        : `This instance has no owner yet. To claim it, set the OWNER_DBA_ACCOUNT variable to ${dbaAccount} (your devicebasedauth.org account), redeploy, and sign in again.`,
        { reason: "owner_not_claimed" });
    }
    const id = newId("u");
    await svc.db.run("INSERT INTO users (id, dba_account, name, role, created_at) VALUES (?, ?, '', 'owner', ?)", id, dbaAccount, svc.now);
    await onFirstUser(svc, id, "owner");
    await audit(svc, null, "user.create", id, { role: "owner", via: "first sign-in", dba_account: dbaAccount });
    return { id, role: "owner" };
  }
  if (!invite) throw new ApiError("forbidden", "This devicebasedauth.org account is not a member of this cloudmail instance. Ask an admin for an invite link.");
  const hash = await sha256Hex(invite);
  const inv = await svc.db.first<{ role: Role; name: string; mailboxes: string; expires_at: number; used_at: number | null }>("SELECT role, name, mailboxes, expires_at, used_at FROM invites WHERE code_hash = ?", hash);
  if (!inv || inv.used_at || inv.expires_at < svc.now) throw new ApiError("forbidden", "That invite link has expired or was already used. Ask an admin for a new one.");
  const id = newId("u");
  const claimed = await svc.db.run("UPDATE invites SET used_by = ?, used_at = ? WHERE code_hash = ? AND used_at IS NULL", id, svc.now, hash);
  if (!claimed.meta.changes) throw new ApiError("conflict", "That invite was just used.");
  const mailboxes = parseJson<string[]>(inv.mailboxes, []);
  await svc.db.batch([
    ["INSERT INTO users (id, dba_account, name, role, created_at) VALUES (?, ?, ?, ?, ?)", [id, dbaAccount, inv.name, inv.role, svc.now]],
    ...mailboxes.map((m): [string, string[]] => ["INSERT OR IGNORE INTO mailbox_members (mailbox_id, user_id) VALUES (?, ?)", [m, id]]),
  ]);
  if (mailboxes.length === 0) {
    // Everyone gets a mailbox of their own when the invite named none.
    const mb = newId("mb");
    await svc.db.batch([
      ["INSERT INTO mailboxes (id, name, retention_days, created_at) VALUES (?, ?, 0, ?)", [mb, inv.name || "Mailbox", svc.now]],
      ["INSERT INTO mailbox_members (mailbox_id, user_id) VALUES (?, ?)", [mb, id]],
    ]);
  }
  await audit(svc, null, "user.create", id, { role: inv.role, via: "invite", dba_account: dbaAccount });
  return { id, role: inv.role };
}
