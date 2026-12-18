// What /health (both modes) and Front.health() report: the release, the mode and the gateway
// contract (PLAN Q9), so a gateway can check what it is talking to.
import { GATEWAY_CONTRACT, SPEC_VERSION, type Health } from "@cloudmail/spec";
import { isFronted } from "./auth/fronted.ts";
import type { Env } from "./env.ts";

export function health(env: Pick<Env, "AUTH_MODE">): Health {
  return { ok: true, version: SPEC_VERSION, mode: isFronted(env as Env) ? "fronted" : "standalone", contract: GATEWAY_CONTRACT };
}
