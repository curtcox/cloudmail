import { ApiError } from "../errors.ts";
import { adminHandlers } from "./admin.ts";
import { captureHandlers } from "./capture.ts";
import { eventHandlers } from "./events.ts";
import { costHandlers } from "./costs.ts";
import { exportHandlers } from "./export.ts";
import { mailHandlers } from "./mail.ts";
import { subethaHandlers } from "./subetha.ts";
import { ruleHandlers } from "./rules.ts";
import { rateHandlers } from "./rates.ts";
import { sendHandlers } from "./send.ts";
import type { AllHandlers, OpCtx } from "./types.ts";

/** One handler per operation: a missing or extra one fails to typecheck. */
export const HANDLERS: AllHandlers = {
  ...mailHandlers,
  ...adminHandlers,
  ...sendHandlers,
  ...eventHandlers,
  ...rateHandlers,
  ...ruleHandlers,
  ...costHandlers,
  ...subethaHandlers,
  ...exportHandlers,
  ...captureHandlers,
};

/**
 * The handler for an operation from the list. runOperation() validates the input against the
 * operation's schema first, which is what each handler's input type is derived from.
 */
export function handlerFor(name: string): (ctx: OpCtx, input: unknown) => Promise<unknown> {
  const handler = (HANDLERS as Record<string, unknown>)[name];
  if (!handler) throw new ApiError("internal", `no handler for ${name}`);
  return handler as (ctx: OpCtx, input: unknown) => Promise<unknown>;
}
