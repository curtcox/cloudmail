import type { DryRunResult, OperationResults } from "@cloudmail/spec";
import type { Principal } from "../auth/principal.ts";
import type { Svc } from "../db.ts";

export interface OpCtx extends Svc {
  principal: Principal;
  req: Request | null;
  dryRun: boolean;
  idempotencyKey: string | null;
  via: "rest" | "mcp" | "front";
}

// Inputs are validated against the operation's schema before a handler sees them.
export type Handler = (ctx: OpCtx, input: any) => Promise<unknown>;
/** Handlers by operation; those in the spec's OperationResults must answer with what it says. */
export type Handlers = Record<string, Handler> & {
  [K in keyof OperationResults]?: (ctx: OpCtx, input: any) => Promise<OperationResults[K] | (DryRunResult<OperationResults[K]> & { dry_run: true })>;
};
