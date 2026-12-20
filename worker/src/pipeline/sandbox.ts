// The function runner (PLAN §7.2): each function runs in a fresh Worker Loader isolate with no
// network (globalOutbound: null), no bindings and CPU/wall-clock limits. It gets data, returns data.
import { FUNCTION_LIMITS, normalizeFunctionResult, type FunctionContext, type FunctionMessage, type FunctionResult } from "@cloudmail/spec";
import { meterWorkerInvocation, type Svc } from "../db.ts";

const HARNESS = `
import * as user from "./user.js";
export default {
  async fetch(request) {
    const logs = [];
    const say = (...a) => { if (logs.length < ${FUNCTION_LIMITS.logs}) logs.push(a.map((x) => typeof x === "string" ? x : JSON.stringify(x)).join(" ").slice(0, 500)); };
    console.log = say; console.info = say; console.warn = say; console.error = say;
    try {
      const fn = user.process ?? user.default?.process ?? (typeof user.default === "function" ? user.default : null);
      if (typeof fn !== "function") return Response.json({ error: "the module must export async function process(msg, ctx)", logs });
      const { msg, ctx } = await request.json();
      Object.freeze(msg); Object.freeze(ctx.thread);
      const value = await fn(msg, ctx);
      return Response.json({ value: value === undefined ? null : value, logs });
    } catch (e) {
      return Response.json({ error: String(e && e.stack || e).slice(0, 2000), logs });
    }
  }
};`;

export type RunResult = (FunctionResult & { ok: true; ms: number }) | { ok: false; error: string; logs: string[]; ms: number };

export async function runFunction(svc: Svc, codeHash: string, code: string, msg: FunctionMessage, ctx: FunctionContext): Promise<RunResult> {
  const started = Date.now();
  if (!svc.env.LOADER) return { ok: false, error: "functions need the Worker Loader binding (LOADER), which is not configured", logs: [], ms: 0 };
  meterWorkerInvocation(svc);
  svc.meter.add("functions.runs", 1);
  try {
    const worker = svc.env.LOADER.get(`fn:${codeHash}`, () => ({
      compatibilityDate: "2025-06-01",
      mainModule: "harness.js",
      modules: { "harness.js": HARNESS, "user.js": code },
      globalOutbound: null,
      env: {},
      limits: { cpuMs: FUNCTION_LIMITS.cpuMs, subRequests: 0 },
    }));
    const call = worker.getEntrypoint().fetch("https://function.invalid/", { method: "POST", body: JSON.stringify({ msg, ctx }) });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_r, reject) => { timer = setTimeout(() => reject(new Error(`timed out after ${FUNCTION_LIMITS.wallMs} ms`)), FUNCTION_LIMITS.wallMs); });
    const res = await Promise.race([call, timeout]).finally(() => { if (timer !== undefined) clearTimeout(timer); });
    const body = await res.json() as { value?: unknown; error?: string; logs?: string[] };
    const logs = body.logs ?? [];
    if (body.error) return { ok: false, error: body.error, logs, ms: Date.now() - started };
    const n = normalizeFunctionResult(body.value, logs);
    if ("error" in n) return { ok: false, error: n.error, logs, ms: Date.now() - started };
    return { ok: true, ...n, ms: Date.now() - started };
  } catch (e) {
    return { ok: false, error: (e as Error).message.slice(0, 2000), logs: [], ms: Date.now() - started };
  }
}
