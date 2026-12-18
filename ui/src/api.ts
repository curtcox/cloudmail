// The UI talks to the same operations as agents, through the spec's client.
import { CloudmailError, createClient } from "@cloudmail/spec";
import { toast } from "./state.ts";

export const client = createClient({ baseUrl: location.origin, credentials: "same-origin" });

/** Call an operation; show its error as a toast and rethrow. */
export async function call<T = any>(name: string, input: Record<string, unknown> = {}, opts: { dryRun?: boolean; quiet?: boolean } = {}): Promise<T> {
  try {
    return await client.call<T>(name, input, { ...(opts.dryRun ? { dryRun: true } : {}) });
  } catch (e) {
    if (!opts.quiet) toast(e instanceof CloudmailError ? e.message : String(e), "error");
    throw e;
  }
}

export async function fetchText(path: string): Promise<{ text: string; headers: Headers }> {
  const r = await fetch(path, { credentials: "same-origin" });
  return { text: await r.text(), headers: r.headers };
}

export { CloudmailError };
