// The sandboxed function contract (PLAN §7.2). A function is an ES module exporting
//   export async function process(msg, ctx) { return [ { label: "x" }, ... ] }
// It returns intents (the same vocabulary as rule actions) and never causes effects itself. It runs
// in a fresh isolate with no network and no bindings; the host checks every intent against the
// manifest and policy before applying it.
import type { Action, MailFacts } from "./rules.ts";
import { s, type Infer } from "./schema.ts";

/** What a function may do beyond organizing mail. An intent outside it is refused. */
export const MANIFEST_SCHEMA = s.obj({
  "forward_to?": s.arr(s.email(), { maxItems: 20, description: "Addresses `forward` intents may use" }),
  "webhooks?": s.arr(s.str({ maxLength: 500 }), { maxItems: 10, description: "URLs `webhook` intents may use" }),
  "subetha_topics?": s.arr(s.str({ maxLength: 200 }), { maxItems: 10, description: "SubEtha topics `subetha.publish` intents may use" }),
  "reply?": s.bool({ description: "Whether `reply` intents are allowed (an auto-reply to the sender)" }),
  "ai?": s.bool({ description: "Whether the message given to the function includes ai.category" }),
});
export type FunctionManifest = Infer<typeof MANIFEST_SCHEMA>;

/** What the function receives as `msg`: the rule facts plus ids. */
export interface FunctionMessage extends MailFacts {
  id: string;
  threadId: string;
  mailbox: string;
}

/** What the function receives as `ctx`. Everything is data: there are no callbacks into the host. */
export interface FunctionContext {
  /** Up to 20 earlier messages in the same thread (newest last), as facts without bodies. */
  thread: Omit<MailFacts, "text" | "headers">[];
  /** The function's own small store, as it was when the message arrived. Return { store: {...} } to change it. */
  store: Record<string, unknown>;
  now: number;
}

export interface FunctionResult {
  intents: Action[];
  /** Replaces the function's store (at most 64 KB as JSON). */
  store?: Record<string, unknown>;
  /** Up to 20 log lines kept with the trace. */
  logs: string[];
}

export const FUNCTION_LIMITS = { cpuMs: 50, wallMs: 1000, code: 100_000, store: 65_536, intents: 20, logs: 20 };

/** Check a function's returned value: a list of intents, or { intents, store }. */
export function normalizeFunctionResult(value: unknown, logs: string[]): FunctionResult | { error: string } {
  let intents: unknown = value;
  let store: unknown;
  if (value && typeof value === "object" && !Array.isArray(value)) {
    intents = (value as { intents?: unknown }).intents ?? [];
    store = (value as { store?: unknown }).store;
  }
  if (value === undefined || value === null) intents = [];
  if (!Array.isArray(intents)) return { error: "process() must return a list of intents or { intents, store }" };
  if (intents.length > FUNCTION_LIMITS.intents) return { error: `at most ${FUNCTION_LIMITS.intents} intents` };
  if (store !== undefined) {
    if (!store || typeof store !== "object" || Array.isArray(store)) return { error: "store must be an object" };
    if (JSON.stringify(store).length > FUNCTION_LIMITS.store) return { error: `store must be at most ${FUNCTION_LIMITS.store} bytes as JSON` };
  }
  return { intents: intents as Action[], ...(store ? { store: store as Record<string, unknown> } : {}), logs: logs.slice(0, FUNCTION_LIMITS.logs).map((l) => String(l).slice(0, 500)) };
}
