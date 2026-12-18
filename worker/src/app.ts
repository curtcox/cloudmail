// The HTTP surface: every operation in spec/src/operations.ts as a REST route, plus sign-in, MCP,
// live events, the image proxy, discovery documents and local-mode helpers.
import { Hono } from "hono";
import { OPERATIONS, RULE_SCHEMA, SPEC_VERSION, openApi, scopesFor, validate, type Operation } from "@cloudmail/spec";
import { guardScopes, type Principal } from "./auth/principal.ts";
import { registerAuthRoutes } from "./auth/routes.ts";
import { authenticate } from "./auth/session.ts";
import { makeSvc, type Svc } from "./db.ts";
import type { Env } from "./env.ts";
import { ApiError, toApiError } from "./errors.ts";
import { handlerFor } from "./ops/index.ts";
import type { OpCtx } from "./ops/types.ts";
import { registerMcp } from "./mcp.ts";
import { registerExtraRoutes } from "./routes.ts";

export type AppEnv = { Bindings: Env };

/** Run one operation for a principal: scope check, validation, idempotency, handler, metering. */
export async function runOperation(svc: Svc, principal: Principal, op: Operation, raw: Record<string, unknown>, opts: { req: Request | null; via: "rest" | "mcp" | "front"; coerce: boolean; dryRun?: boolean; idempotencyKey?: string | null }): Promise<unknown> {
  if (op.scope && !principal.holds(op.scope)) {
    throw new ApiError("forbidden", `${op.name} needs the cloudmail:${op.scope} scope, which this ${principal.isAgent ? "credential" : "role"} does not have`, { reason: "missing_scope", scope: `cloudmail:${op.scope}` });
  }
  let dryRun = opts.dryRun ?? false;
  if ("dry_run" in raw) { dryRun = raw.dry_run === true || raw.dry_run === "1" || raw.dry_run === "true"; delete raw.dry_run; }
  if (dryRun && !op.dryRun && !op.readOnly) throw new ApiError("bad_request", `${op.name} does not support dry_run`);
  const v = validate(op.input, raw, { coerce: opts.coerce });
  if (v.problems.length) throw new ApiError("validation_failed", v.problems.map((p) => `${p.path} ${p.message}`).join("; "), { problems: v.problems });
  const declared = new Set(scopesFor(op, v.value as Record<string, unknown>, { optional: true }));
  const strict = svc.env.ENVIRONMENT === "local" || svc.env.ENVIRONMENT === "test";
  // Collected rather than thrown at once: helpers turn their own failures into not_found.
  const undeclared = new Set<string>();
  const guarded = guardScopes(principal, declared, (scope) => { undeclared.add(scope); });
  const reportUndeclared = () => {
    if (!undeclared.size) return;
    const msg = `${op.name} checked ${[...undeclared].map((x) => `cloudmail:${x}`).join(", ")}, which its declaration (scopesFor) does not name`;
    if (strict) throw new ApiError("internal", msg, { reason: "undeclared_scope", scopes: [...undeclared] });
    console.error(msg);
  };
  const ctx: OpCtx = { ...svc, principal: guarded, req: opts.req, dryRun, idempotencyKey: opts.idempotencyKey ?? null, via: opts.via };
  svc.meter.attribute("user", principal.userId);
  svc.meter.attribute("credential", principal.credentialId);
  if (ctx.idempotencyKey && !op.readOnly && !dryRun) {
    const prior = await svc.db.first<{ op: string; response_json: string }>("SELECT op, response_json FROM idempotency WHERE user_id = ? AND key = ?", principal.userId, ctx.idempotencyKey);
    if (prior) {
      if (prior.op !== op.name) throw new ApiError("conflict", "that Idempotency-Key was already used for a different operation");
      return JSON.parse(prior.response_json) as unknown;
    }
  }
  let result: unknown;
  try {
    result = await handlerFor(op.name)(ctx, v.value);
  } catch (e) {
    reportUndeclared();
    throw e;
  }
  reportUndeclared();
  if (ctx.idempotencyKey && !op.readOnly && !dryRun && !(result instanceof Response)) {
    await svc.db.run("INSERT OR IGNORE INTO idempotency (user_id, key, op, response_json, created_at) VALUES (?, ?, ?, ?, ?)", principal.userId, ctx.idempotencyKey, op.name, JSON.stringify(result), svc.now);
  }
  return result;
}

function errorResponse(e: unknown): Response {
  const err = toApiError(e);
  return new Response(JSON.stringify(err.toJSON()), { status: err.status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
}

export function createApp() {
  const app = new Hono<AppEnv>();

  app.onError((e) => errorResponse(e));
  app.use("*", async (c, next) => {
    c.env.ENVIRONMENT ??= "production";
    await next();
    // A WebSocket upgrade (101) passed through from a Durable Object has immutable headers.
    if (c.res.status === 101) return;
    c.res.headers.set("x-content-type-options", "nosniff");
    c.res.headers.set("referrer-policy", "no-referrer");
  });

  app.get("/health", (c) => c.json({ ok: true, version: SPEC_VERSION, mode: c.env.AUTH_MODE === "fronted" ? "fronted" : "standalone" }));
  app.get("/v1/openapi.json", (c) => c.json(openApi({ serverUrl: c.env.PUBLIC_URL, version: SPEC_VERSION })));
  app.get("/v1/schemas/rule.json", (c) => c.json(RULE_SCHEMA));

  registerAuthRoutes(app);
  registerExtraRoutes(app);
  registerMcp(app);

  for (const op of OPERATIONS) {
    const path = op.path.replace(/\{(\w+)\}/g, ":$1");
    app.on(op.method, path, async (c) => {
      const svc = makeSvc(c.env, (p) => c.executionCtx.waitUntil(p));
      svc.meter.add("workers.requests", 1);
      try {
        const principal = await authenticate(svc, c.req.raw);
        const raw: Record<string, unknown> = { ...c.req.param() };
        const query = c.req.queries();
        const isBodyless = op.method === "GET" || op.method === "DELETE";
        for (const [k, vs] of Object.entries(query)) {
          if (k === "dry_run" || isBodyless) raw[k] = op.input.properties?.[k]?.type === "array" ? vs.flatMap((x) => x.split(",")) : vs[vs.length - 1];
        }
        if (!isBodyless) {
          const text = await c.req.text();
          if (text) {
            let body: unknown;
            try { body = JSON.parse(text); } catch { throw new ApiError("bad_request", "the request body must be JSON"); }
            if (!body || typeof body !== "object" || Array.isArray(body)) throw new ApiError("bad_request", "the request body must be a JSON object");
            Object.assign(raw, body, c.req.param());
          }
        }
        const result = await runOperation(svc, principal, op, raw, { req: c.req.raw, via: "rest", coerce: isBodyless || "dry_run" in raw, idempotencyKey: c.req.header("idempotency-key") ?? null });
        if (result instanceof Response) return result;
        const status = (result as { status?: string } | null)?.status === "held" ? 202 : 200;
        return c.json(result as object, status, { "cache-control": "no-store" });
      } catch (e) {
        return errorResponse(e);
      } finally {
        c.executionCtx.waitUntil(svc.meter.flush(c.env.DB));
      }
    });
  }

  app.all("/v1/*", () => errorResponse(new ApiError("not_found", "no such endpoint; see /v1/openapi.json")));
  app.get("*", async (c) => (c.env.ASSETS ? c.env.ASSETS.fetch(c.req.raw) : c.text("cloudmail API is running. Build the UI with `pnpm --filter @cloudmail/ui build`.", 200)));
  return app;
}
