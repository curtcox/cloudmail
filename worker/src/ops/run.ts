// The one way an operation runs, whether it came by REST, MCP or a gateway.
import { scopesFor, validate, type Operation } from "@cloudmail/spec";
import { guardScopes, type Principal } from "../auth/principal.ts";
import type { Svc } from "../db.ts";
import { isLocal } from "../env.ts";
import { ApiError } from "../errors.ts";
import { handlerFor } from "./index.ts";
import type { OpCtx } from "./types.ts";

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
  if (!op.readOnly && (op.name === "send_message" || [...declared].some((scope) => scope.startsWith("admin:") || scope === "rules:enable"))) {
    await principal.requireFreshStatus?.();
  }
  const strict = isLocal(svc.env);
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
