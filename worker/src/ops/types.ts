import type { DryRunResult, OperationInputs, OperationName, OperationResults } from "@cloudmail/spec";
import type { Principal } from "../auth/principal.ts";
import type { Svc } from "../db.ts";

export interface OpCtx extends Svc {
  principal: Principal;
  req: Request | null;
  dryRun: boolean;
  idempotencyKey: string | null;
  via: "rest" | "mcp" | "front";
}

type Answer<K extends OperationName> = K extends keyof OperationResults ? OperationResults[K] | (DryRunResult<OperationResults[K]> & { dry_run: true }) : unknown;

/**
 * An operation's handler. Its input is typed by the operation's schema, which runOperation() has
 * already checked it against, and its answer by the spec's OperationResults where that lists it.
 */
export type Handler<K extends OperationName> = (ctx: OpCtx, input: OperationInputs[K]) => Promise<Answer<K>>;
export type AllHandlers = { [K in OperationName]: Handler<K> };
/** One area's handlers: `export const mailHandlers = { ... } satisfies Handlers`. */
export type Handlers = Partial<AllHandlers>;
