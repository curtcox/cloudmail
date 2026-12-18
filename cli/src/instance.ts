// `cloudmail instance check|render`: instance files (PLAN §2.1) to Wrangler configs on disk.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { renderWrangler, validateInstance, type Instance, type RenderPaths, type WranglerBase } from "@cloudmail/spec";

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const WORKER = join(REPO_ROOT, "worker");

/** Parse JSON with // and /* comments (wrangler.jsonc), leaving strings alone. */
export function parseJsonc(text: string): unknown {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (c === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j;
    } else if (c === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      out += "\n";
    } else if (c === "/" && text[i + 1] === "*") {
      i = text.indexOf("*/", i + 2) + 1;
      if (i === 0) break;
    } else out += c;
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, "$1"));
}

export function readInstance(file: string): Instance {
  let value: unknown;
  try { value = parseJsonc(readFileSync(file, "utf8")); } catch (e) { throw new Error(`can't read ${file}: ${(e as Error).message}`); }
  const problems = validateInstance(value);
  if (problems.length) throw new Error(`${file} is not a valid instance file:\n${problems.map((p) => `  ${p.path} ${p.message}`).join("\n")}`);
  return value as Instance;
}

export function readBase(): WranglerBase {
  return parseJsonc(readFileSync(join(WORKER, "wrangler.jsonc"), "utf8")) as WranglerBase;
}

/** The default build directory for an environment's rendered config. */
export const defaultOut = (env: string) => join(REPO_ROOT, "build", "instances", env);

/**
 * Render one environment to <out>/wrangler.jsonc and return that path. By default the config
 * points into this checkout; `paths` points it at a release build's own files instead.
 */
export function renderToDir(file: string, env: string, out = defaultOut(env), paths?: RenderPaths): string {
  const instance = readInstance(file);
  const dir = resolve(out);
  const rel = (p: string) => relative(dir, p) || ".";
  const config = renderWrangler(instance, env, readBase(), paths ?? { main: rel(join(WORKER, "src/index.ts")), migrations: rel(join(WORKER, "migrations")), assets: rel(join(WORKER, "public")) });
  mkdirSync(dir, { recursive: true });
  const path = join(dir, "wrangler.jsonc");
  writeFileSync(path, `// Rendered from ${basename(file)} (environment ${env}) by \`cloudmail instance render\`.\n// Don't edit it: change the instance file and render again.\n${JSON.stringify(config, null, 2)}\n`);
  return path;
}

/** Pull `--name value` options out of argv; the rest are positional. */
export function options(argv: string[], names: string[]): { opts: Record<string, string>; rest: string[] } {
  const opts: Record<string, string> = {};
  const rest: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    const m = /^--([\w-]+)(?:=(.*))?$/s.exec(a);
    if (m && names.includes(m[1]!)) {
      const v = m[2] ?? argv[++i];
      if (v === undefined) throw new Error(`--${m[1]} needs a value`);
      opts[m[1]!] = v;
    } else rest.push(a);
  }
  return { opts, rest };
}

export function instanceCommand(argv: string[], out: (s: string) => void): number {
  const [sub, ...rest] = argv;
  const { opts, rest: files } = options(rest, ["env", "out"]);
  const file = files[0];
  if ((sub !== "check" && sub !== "render") || !file || files.length > 1) {
    out("usage: cloudmail instance check <file>\n       cloudmail instance render <file> --env <name> [--out <dir>]\n");
    return 2;
  }
  const instance = readInstance(file);
  if (sub === "check") { out(`${file}: ${Object.keys(instance.environments).join(", ")}\n`); return 0; }
  if (!opts.env) throw new Error("--env is required");
  out(`${renderToDir(file, opts.env, opts.out)}\n`);
  return 0;
}
