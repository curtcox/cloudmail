// FRONT_KEY: what an instance behind a gateway tells its callers apart by (docs/security.md).
import type { Env } from "../env.ts";
import { ApiError } from "../errors.ts";
import { safeEqual } from "../util.ts";

/** Shorter cannot be 32 random bytes, in hex or base64. */
const MIN_FRONT_KEY = 43;

/** The key, or undefined when the instance has none. One that is required but missing, or too short to be random, throws. */
export function frontKey(env: Env): string | undefined {
  const key = env.FRONT_KEY;
  if (!key && env.FRONT_KEY_REQUIRED !== "true") return undefined;
  if (!key || key.length < MIN_FRONT_KEY) throw new ApiError("not_configured", "FRONT_KEY is missing or too short: set 32 random bytes with `wrangler secret put`", { reason: "front_key" });
  return key;
}

/**
 * Front's caller is the gateway: it sent FRONT_KEY. Without that secret, the binding is the only proof, unless
 * the instance file asks for a key; then, and with one too short to be random, every call is refused.
 */
export function checkFrontKey(env: Env, given: unknown): void {
  const key = frontKey(env);
  if (key !== undefined && (typeof given !== "string" || !safeEqual(given, key))) throw new ApiError("unauthorized", "this call does not carry the instance's front key", { reason: "front_key" });
}
