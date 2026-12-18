import { OPERATIONS } from "@cloudmail/spec";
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
import type { Handlers } from "./types.ts";

export const HANDLERS: Handlers = {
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

/** Operations without a handler yet answer 503 not_configured (a test lists them). */
export function handlerFor(name: string) {
  return HANDLERS[name] ?? (async () => { throw new ApiError("not_configured", `${name} is not implemented on this instance yet`); });
}

export const MISSING_HANDLERS = OPERATIONS.map((o) => o.name).filter((n) => !HANDLERS[n]);
