// The UI talks to the same operations as agents, through the spec's client and the transport.
import { CloudmailError, createClient, type CallOperation } from "@cloudmail/spec";
import { toast } from "./state.ts";
import { send } from "./transport.ts";

const ORIGIN = "https://cloudmail.invalid";

// The client builds absolute URLs; the transport takes cloudmail paths.
export const client = createClient({ baseUrl: ORIGIN, fetch: ((url: string, init?: RequestInit) => send(url.slice(ORIGIN.length), init)) as typeof fetch });

/** Call an operation; show its error as a toast and rethrow. */
export const call = (async (name: string, input: Record<string, unknown> = {}, opts: { dryRun?: boolean; quiet?: boolean } = {}): Promise<unknown> => {
  try {
    return await client.call(name, input, { ...(opts.dryRun ? { dryRun: true } : {}) });
  } catch (e) {
    if (!opts.quiet) toast(e instanceof CloudmailError ? e.message : String(e), "error");
    throw e;
  }
}) as CallOperation<{ dryRun?: boolean; quiet?: boolean }>;

export async function fetchText(path: string): Promise<{ text: string; headers: Headers }> {
  const r = await send(path);
  if (!r.ok) throw new Error(`${path.split("?")[0]} answered ${r.status}`);
  return { text: await r.text(), headers: r.headers };
}

export { CloudmailError };
