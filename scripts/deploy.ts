// pnpm run deploy --instance <file> --env <name> [--dry-run]
// Renders the instance file's environment (PLAN §2.1), builds the UI, applies D1 migrations and
// deploys the Worker. With --dry-run it renders and bundles without touching the account.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { REPO_ROOT, options, parseJsonc, renderToDir } from "../cli/src/instance.ts";

const { opts, rest } = options(process.argv.slice(2).filter((a) => a !== "--"), ["instance", "env", "out"]);
const dryRun = rest.includes("--dry-run");
const unknown = rest.filter((a) => a !== "--dry-run");
if (!opts.instance || !opts.env || unknown.length) {
  console.error("usage: pnpm run deploy --instance <file> --env <name> [--dry-run]\n\nDeployments are described by instance files (docs/self-hosting.md); worker/wrangler.jsonc is local mode only.");
  process.exit(2);
}

const run = (cmd: string, args: string[]) => {
  console.log(`$ ${cmd} ${args.join(" ")}`);
  execFileSync(cmd, args, { cwd: REPO_ROOT, stdio: "inherit" });
};

let config: string;
try { config = renderToDir(opts.instance, opts.env, opts.out); } catch (e) { console.error((e as Error).message); process.exit(1); }
console.log(`rendered ${config}`);
const fronted = (parseJsonc(readFileSync(config, "utf8")) as { vars: Record<string, string> }).vars.AUTH_MODE === "fronted";
if (!fronted) run("pnpm", ["--filter", "@cloudmail/ui", "build"]);
const wrangler = ["--filter", "@cloudmail/worker", "exec", "wrangler"];
if (dryRun) {
  run("pnpm", [...wrangler, "deploy", "--dry-run", "--config", config, "--outdir", join(config, "..", "dist")]);
} else {
  run("pnpm", [...wrangler, "d1", "migrations", "apply", "DB", "--remote", "--config", config]);
  run("pnpm", [...wrangler, "deploy", "--config", config]);
}
