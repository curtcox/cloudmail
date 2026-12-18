// The cloudmail command line (PLAN §7.4): every operation is a subcommand, generated from the spec.
//   cloudmail search_messages --q "from:alice is:unread"
//   cloudmail send_message --to bob@example.com --subject Hi --text "Hello" --dry-run
//   cloudmail mcp            (a stdio MCP server that forwards to the instance)
//   cloudmail instance render my-instance.json --env production   (PLAN §2.1)
// Configuration: CLOUDMAIL_URL, and CLOUDMAIL_TOKEN (a DBA connector token) or, against a local
// instance, CLOUDMAIL_LOCAL_USER.
import { CloudmailError, createClient, OPERATIONS, OPERATION_BY_NAME, type Operation } from "@cloudmail/spec";
import { createInterface } from "node:readline";
import { instanceCommand } from "./instance.ts";

export interface Io {
  env: Record<string, string | undefined>;
  stdout: (s: string) => void;
  stderr: (s: string) => void;
  stdin?: NodeJS.ReadableStream;
  fetch?: typeof fetch;
}

function authHeaders(env: Io["env"]): Record<string, string> {
  if (env.CLOUDMAIL_TOKEN) return { authorization: `Bearer ${env.CLOUDMAIL_TOKEN}` };
  if (env.CLOUDMAIL_LOCAL_USER) return { authorization: `LocalDev ${env.CLOUDMAIL_LOCAL_USER}`, ...(env.CLOUDMAIL_LOCAL_AGENT ? { "x-localdev-agent": "1" } : {}) };
  return {};
}

type Prop = { type?: string; items?: { type?: string }; description?: string; enum?: unknown[] };

/** Turn --flags into operation input, using the schema to pick types. */
export function parseArgs(op: Operation, argv: string[]): { input: Record<string, unknown>; dryRun: boolean; idempotencyKey?: string } {
  const props = (op.input.properties ?? {}) as Record<string, Prop>;
  const input: Record<string, unknown> = {};
  let dryRun = false;
  let idempotencyKey: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--dry-run") { dryRun = true; continue; }
    if (a === "--json") { Object.assign(input, JSON.parse(argv[++i] ?? "{}")); continue; }
    if (a === "--idempotency-key") { idempotencyKey = argv[++i]; continue; }
    if (!a.startsWith("--")) {
      const firstPath = /\{(\w+)\}/.exec(op.path)?.[1];
      if (firstPath && input[firstPath] === undefined) { input[firstPath] = a; continue; }
      throw new Error(`unexpected argument ${a}`);
    }
    const [rawKey, inline] = a.slice(2).split(/=(.*)/s, 2) as [string, string | undefined];
    const key = rawKey.replace(/-/g, "_");
    const p = props[key];
    if (!p) throw new Error(`${op.name} has no option --${rawKey}; options: ${Object.keys(props).map((k) => `--${k}`).join(" ") || "(none)"}`);
    const value = p.type === "boolean" && (inline === undefined && (argv[i + 1] === undefined || argv[i + 1]!.startsWith("--"))) ? "true" : inline ?? argv[++i];
    if (value === undefined) throw new Error(`--${rawKey} needs a value`);
    const conv = (t: string | undefined, v: string): unknown => t === "integer" || t === "number" ? Number(v) : t === "boolean" ? v === "true" || v === "1" : t === "object" ? JSON.parse(v) : v;
    if (p.type === "array") input[key] = [...((input[key] as unknown[]) ?? []), ...value.split(",").map((v) => conv(p.items?.type, v.trim()))];
    else input[key] = conv(p.type, value);
  }
  return { input, dryRun, ...(idempotencyKey ? { idempotencyKey } : {}) };
}

function usage(): string {
  const byTag = new Map<string, Operation[]>();
  for (const op of OPERATIONS) { const t = op.tags[0] ?? "other"; byTag.set(t, [...(byTag.get(t) ?? []), op]); }
  let s = "usage: cloudmail <operation> [--option value ...] [--json '{...}'] [--dry-run]\n       cloudmail help <operation>\n       cloudmail mcp\n       cloudmail instance check|render <file> [--env <name>] [--out <dir>]\n";
  for (const [tag, ops] of byTag) s += `\n${tag}\n${ops.map((o) => `  ${o.name.padEnd(22)} ${o.summary}`).join("\n")}\n`;
  return s;
}

function help(op: Operation): string {
  const props = (op.input.properties ?? {}) as Record<string, Prop>;
  const required = new Set((op.input.required ?? []) as string[]);
  const lines = Object.entries(props).map(([k, p]) => `  --${k.replace(/_/g, "-")}${required.has(k) ? " (required)" : ""}  ${p.type ?? ""}${p.type === "array" ? " (comma-separated)" : ""}${p.enum ? ` one of ${p.enum.join("|")}` : ""}${p.description ? `  ${p.description}` : ""}`);
  return `${op.name}: ${op.summary}\n${op.method} ${op.path}${op.scope ? `  needs cloudmail:${op.scope}` : ""}\n${lines.join("\n")}${op.dryRun ? "\n  --dry-run  show what would happen" : ""}\n`;
}

export async function main(argv: string[], io: Io): Promise<number> {
  const [cmd, ...rest] = argv;
  if (!cmd || cmd === "--help" || cmd === "-h") { io.stdout(usage()); return cmd ? 0 : 2; }
  if (cmd === "help") { const op = OPERATION_BY_NAME.get((rest[0] ?? "").replace(/-/g, "_")); io.stdout(op ? help(op) : usage()); return op ? 0 : 2; }
  if (cmd === "instance") {
    try { return instanceCommand(rest, io.stdout); } catch (e) { io.stderr(`${(e as Error).message}\n`); return 1; }
  }
  const baseUrl = io.env.CLOUDMAIL_URL ?? "http://localhost:8787";
  if (cmd === "mcp") return mcpBridge(baseUrl, io);
  const op = OPERATION_BY_NAME.get(cmd.replace(/-/g, "_"));
  if (!op) { io.stderr(`unknown operation ${cmd}\n`); io.stdout(usage()); return 2; }
  const client = createClient({ baseUrl, headers: authHeaders(io.env), ...(io.fetch ? { fetch: io.fetch } : {}) });
  try {
    const { input, dryRun, idempotencyKey } = parseArgs(op, rest);
    const result = await client.call(op.name, input, { dryRun, ...(idempotencyKey ? { idempotencyKey } : {}) });
    if (result instanceof Response) {
      const buf = Buffer.from(await result.arrayBuffer());
      io.stdout(buf.toString(/text|json|rfc822|html/.test(result.headers.get("content-type") ?? "") ? "utf8" : "binary"));
    } else io.stdout(`${JSON.stringify(result, null, 2)}\n`);
    return 0;
  } catch (e) {
    if (e instanceof CloudmailError) { io.stderr(`${e.code}: ${e.message}\n`); return e.status === 401 || e.status === 403 ? 3 : 1; }
    io.stderr(`${(e as Error).message}\n`);
    return 2;
  }
}

/** Forward newline-delimited JSON-RPC from stdin to the instance's /mcp endpoint. */
async function mcpBridge(baseUrl: string, io: Io): Promise<number> {
  if (!io.stdin) return 2;
  const url = new URL("/mcp", baseUrl).toString();
  const f = io.fetch ?? fetch;
  const rl = createInterface({ input: io.stdin });
  for await (const line of rl) {
    if (!line.trim()) continue;
    let id: unknown = null;
    try { id = (JSON.parse(line) as { id?: unknown }).id ?? null; } catch { /* the server reports parse errors */ }
    try {
      const r = await f(url, { method: "POST", headers: { "content-type": "application/json", accept: "application/json", ...authHeaders(io.env) }, body: line });
      if (r.status === 202) continue;
      const text = await r.text();
      io.stdout(`${text.trim() || JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32603, message: `HTTP ${r.status}` } })}\n`);
    } catch (e) {
      io.stdout(`${JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32603, message: (e as Error).message } })}\n`);
    }
  }
  return 0;
}
