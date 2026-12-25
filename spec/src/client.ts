// A small client for any cloudmail instance, generated from the operation list: the UI, the CLI and
// SDK users call operations by name and get typed errors. Works in browsers, Workers and Node 22+.
import { OPERATION_BY_NAME, type Operation } from "./operations.ts";
import type { CallOperation } from "./results.ts";

export class CloudmailError extends Error {
  readonly code: string;
  readonly status: number;
  readonly body: Record<string, unknown>;
  constructor(status: number, body: { error?: { code?: string; message?: string } & Record<string, unknown> }) {
    super(body.error?.message ?? `HTTP ${status}`);
    this.status = status;
    this.code = body.error?.code ?? "internal";
    this.body = body.error ?? {};
  }
}

export interface ClientOptions {
  baseUrl: string;
  /** Extra headers per request (auth). May depend on the method and URL (DPoP proofs do). */
  headers?: Record<string, string> | ((method: string, url: string) => Promise<Record<string, string>> | Record<string, string>);
  fetch?: typeof fetch;
  credentials?: "omit" | "same-origin" | "include";
}

export function requestFor(op: Operation, input: Record<string, unknown>, baseUrl: string, opts: { dryRun?: boolean } = {}): { method: string; url: string; body?: string } {
  const rest = { ...input };
  const path = op.path.replace(/\{(\w+)\}/g, (_m, k: string) => { const v = rest[k]; delete rest[k]; return encodeURIComponent(String(v)); });
  const url = new URL(path, baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`);
  const bodyless = op.method === "GET" || op.method === "DELETE";
  if (bodyless) {
    for (const [k, v] of Object.entries(rest)) if (v !== undefined && v !== null) url.searchParams.set(k, Array.isArray(v) ? v.join(",") : String(v));
  }
  if (opts.dryRun) url.searchParams.set("dry_run", "1");
  return { method: op.method, url: url.toString(), ...(bodyless ? {} : { body: JSON.stringify(rest) }) };
}

export function createClient(opts: ClientOptions) {
  const f = opts.fetch ?? fetch;
  const call = async (name: string, input: Record<string, unknown> = {}, extra: { dryRun?: boolean; idempotencyKey?: string } = {}): Promise<unknown> => {
    const op = OPERATION_BY_NAME.get(name);
    if (!op) throw new Error(`unknown operation ${name}`);
    const req = requestFor(op, input, opts.baseUrl, extra);
    const auth = typeof opts.headers === "function" ? await opts.headers(req.method, req.url) : opts.headers ?? {};
    const res = await f(req.url, {
      method: req.method,
      headers: { ...(req.body ? { "content-type": "application/json" } : {}), "x-requested-with": "cloudmail", ...(extra.idempotencyKey ? { "idempotency-key": extra.idempotencyKey } : {}), ...auth },
      ...(req.body ? { body: req.body } : {}),
      ...(opts.credentials ? { credentials: opts.credentials } as RequestInit : {}),
    });
    const type = res.headers.get("content-type") ?? "";
    if (!type.includes("application/json")) {
      if (!res.ok) throw new CloudmailError(res.status, { error: { code: "internal", message: await res.text() } });
      return res;
    }
    const body = await res.json() as { error?: { code: string; message: string } };
    if (!res.ok && res.status !== 202) throw new CloudmailError(res.status, body);
    return body;
  };
  return { call: call as CallOperation<{ dryRun?: boolean; idempotencyKey?: string }> };
}

export type CloudmailClient = ReturnType<typeof createClient>;
