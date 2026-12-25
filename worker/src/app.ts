// The HTTP surface: every operation in spec/src/operations.ts as a REST route, plus sign-in, MCP,
// live events, the image proxy, discovery documents and local-mode helpers.
import { Hono } from "hono";
import { OPERATIONS, RULE_SCHEMA, SPEC_VERSION, openApi } from "@cloudmail/spec";
import { registerAuthRoutes } from "./auth/routes.ts";
import { authenticate } from "./auth/session.ts";
import { withSvc } from "./db.ts";
import type { AppEnv } from "./env.ts";
import { ApiError, toApiError } from "./errors.ts";
import { health } from "./health.ts";
import { runOperation } from "./ops/run.ts";
import { registerMcp } from "./mcp.ts";
import { registerExtraRoutes } from "./routes.ts";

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

  app.get("/health", (c) => c.json(health(c.env)));
  app.get("/v1/openapi.json", (c) => c.json(openApi({ serverUrl: c.env.PUBLIC_URL, version: SPEC_VERSION })));
  app.get("/v1/schemas/rule.json", (c) => c.json(RULE_SCHEMA));

  registerAuthRoutes(app);
  registerExtraRoutes(app);
  registerMcp(app);

  for (const op of OPERATIONS) {
    const path = op.path.replace(/\{(\w+)\}/g, ":$1");
    app.on(op.method, path, (c) =>
      withSvc(c.env, c.executionCtx, async (svc) => {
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
        }
      }),
    );
  }

  app.all("/v1/*", () => errorResponse(new ApiError("not_found", "no such endpoint; see /v1/openapi.json")));
  app.get("*", async (c) => (c.env.ASSETS ? c.env.ASSETS.fetch(c.req.raw) : c.text("cloudmail API is running. Build the UI with `pnpm --filter @cloudmail/ui build`.", 200)));
  return app;
}
