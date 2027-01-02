// The Durable Objects answer this Worker only (docs/security.md). A binding proves nothing: whoever may
// deploy any Worker in the account can bind it to them. So an instance with the FRONT_KEY secret sends
// its objects a key made from it with every call, and they refuse a call without that key.
import type { Env } from "../env.ts";
import { frontKey } from "../auth/front-key.ts";
import { ApiError } from "../errors.ts";
import { b64u, hmacSha256, safeEqual } from "../util.ts";

let made: { from: string; key: Promise<string> } | null = null;

/** What this Worker sends its objects. Not FRONT_KEY itself, which only Front should be sent. Undefined without one. */
export async function ownCallerKey(env: Env): Promise<string | undefined> {
  const from = frontKey(env);
  if (from === undefined) return undefined;
  if (made?.from !== from) made = { from, key: hmacSha256(from, "cloudmail durable objects v1").then(b64u) };
  return await made.key;
}

/** Refuses a call that did not come from this Worker; refuses every call while a required FRONT_KEY is missing. */
export async function checkOwnCaller(env: Env, given: unknown): Promise<void> {
  const key = await ownCallerKey(env);
  if (key === undefined) return;
  if (typeof given === "string" && safeEqual(given, key)) return;
  console.error("a Durable Object refused a call without the instance's own key");
  throw new ApiError("unauthorized", "this call does not come from the instance's own Worker", { reason: "own_caller" });
}
