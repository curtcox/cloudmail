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
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Handler = (ctx: OpCtx, input: any) => Promise<unknown>;
export type Handlers = Record<string, Handler>;
