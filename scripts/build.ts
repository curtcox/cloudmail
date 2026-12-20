// pnpm run build --instance <file> --env <name> --out <dir>
// A release build for one environment of an instance (PLAN §2.1): the bundled Worker, the UI
// assets (or, fronted, the embeddable UI for the gateway's page), the D1 migrations and a
// Wrangler config that deploys exactly these files, plus BUILD.json with the version, commit and
// a hash of every file. The same commit and instance file give the same files, so an operator can
// pin a commit and check what they deploy.
// Without --instance it builds the workspace packages (the UI).
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { REPO_ROOT, options, parseJsonc, renderToDir } from "../cli/src/instance.ts";
import { archToolVersions } from "./arch-tool-versions.ts";

const run = (cmd: string, args: string[], quiet = false) => {
  if (!quiet) console.log(`$ ${cmd} ${args.join(" ")}`);
  return execFileSync(cmd, args, { cwd: REPO_ROOT, stdio: quiet ? ["ignore", "pipe", "inherit"] : "inherit", encoding: "utf8" });
};

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? files(p) : [p];
  });
}

export interface BuildResult { dir: string; config: string; fronted: boolean }
export interface BuildOpts { skipChecks?: boolean }

export function build(instance: string, env: string, out: string, buildOpts: BuildOpts = {}): BuildResult {
  if (!buildOpts.skipChecks) {
    try {
      run("pnpm", ["run", "check:arch"]);
    } catch {
      throw new Error("architecture checks failed; fix them before building, or pass --skip-checks to override (the override is recorded in BUILD.json)");
    }
  }
  const dir = resolve(out);
  rmSync(dir, { recursive: true, force: true });
  // Render once against the checkout to learn the mode and to bundle from source.
  const scratch = mkdtempSync(join(tmpdir(), "cloudmail-build-"));
  const sourceConfig = renderToDir(instance, env, scratch);
  const fronted = (parseJsonc(readFileSync(sourceConfig, "utf8")) as { vars: Record<string, string> }).vars.AUTH_MODE === "fronted";
  if (!fronted) {
    run("pnpm", ["--filter", "@cloudmail/ui", "build"]);
    cpSync(join(REPO_ROOT, "worker/public"), join(dir, "assets"), { recursive: true });
  } else {
    // Fronted instances serve no UI; the gateway's page hosts the embeddable one (embed/cloudmail-ui.js).
    run("pnpm", ["--filter", "@cloudmail/ui", "run", "build:embed"]);
    cpSync(join(REPO_ROOT, "ui/dist-embed"), join(dir, "embed"), { recursive: true });
  }
  run("pnpm", ["--filter", "@cloudmail/worker", "exec", "wrangler", "deploy", "--dry-run", "--config", sourceConfig, "--outdir", join(dir, "worker")]);
  rmSync(join(dir, "worker/README.md"), { force: true });
  // esbuild records the absolute output directory as the source map's root; keep builds portable.
  const map = join(dir, "worker/index.js.map");
  if (existsSync(map)) { const m = JSON.parse(readFileSync(map, "utf8")); m.sourceRoot = ""; writeFileSync(map, JSON.stringify(m)); }
  cpSync(join(REPO_ROOT, "worker/migrations"), join(dir, "migrations"), { recursive: true });
  const config = renderToDir(instance, env, dir, { main: "worker/index.js", migrations: "migrations", assets: "assets", bundled: true });
  rmSync(scratch, { recursive: true, force: true });

  const commit = run("git", ["rev-parse", "HEAD"], true).trim();
  const dirty = run("git", ["status", "--porcelain", "--untracked-files=no"], true).trim() !== "";
  const version = (JSON.parse(readFileSync(join(REPO_ROOT, "spec/package.json"), "utf8")) as { version: string }).version;
  const hashes = Object.fromEntries(files(dir).map((f) => [relative(dir, f), createHash("sha256").update(readFileSync(f)).digest("hex")]).sort(([a], [b]) => (a < b ? -1 : 1)));
  const arch_checks = buildOpts.skipChecks
    ? { status: "skipped" as const, override: "--skip-checks" }
    : { status: "passed" as const, tools: archToolVersions() };
  writeFileSync(join(dir, "BUILD.json"), `${JSON.stringify({ version, commit, dirty, environment: env, arch_checks, migrations: readdirSync(join(dir, "migrations")).sort(), files: hashes }, null, 2)}\n`);
  return { dir, config, fronted };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const argv = process.argv.slice(2).filter((a) => a !== "--");
  const { opts, rest } = options(argv, ["instance", "env", "out"]);
  const skipChecks = rest.includes("--skip-checks");
  const extra = rest.filter((a) => a !== "--skip-checks");
  if (!opts.instance && !opts.env && !opts.out && !extra.length) {
    run("pnpm", ["-r", "--if-present", "build"]);
  } else if (!opts.instance || !opts.env || !opts.out || extra.length) {
    console.error("usage: pnpm run build --instance <file> --env <name> --out <dir> [--skip-checks]");
    process.exit(2);
  } else {
    try {
      const r = build(opts.instance, opts.env, opts.out, { skipChecks });
      console.log(`built ${r.dir} (deploy with: pnpm --filter @cloudmail/worker exec wrangler deploy --config ${r.config})`);
    } catch (e) { console.error((e as Error).message); process.exit(1); }
  }
}
