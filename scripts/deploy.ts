// pnpm run deploy --instance <file> --env <name> [--out <dir>] [--dry-run]
// Builds the instance's environment (scripts/build.ts, PLAN §2.1), applies its D1 migrations and
// deploys exactly the built files. With --dry-run it builds and stops.
import { execFileSync } from "node:child_process";
import { REPO_ROOT, defaultOut, options } from "../cli/src/instance.ts";
import { build } from "./build.ts";

const { opts, rest } = options(process.argv.slice(2).filter((a) => a !== "--"), ["instance", "env", "out"]);
const dryRun = rest.includes("--dry-run");
const skipChecks = rest.includes("--skip-checks");
if (!opts.instance || !opts.env || rest.some((a) => a !== "--dry-run" && a !== "--skip-checks")) {
  console.error("usage: pnpm run deploy --instance <file> --env <name> [--out <dir>] [--dry-run] [--skip-checks]\n\nDeployments are described by instance files (docs/self-hosting.md); worker/wrangler.jsonc is local mode only.");
  process.exit(2);
}

const run = (args: string[]) => {
  console.log(`$ wrangler ${args.join(" ")}`);
  execFileSync("pnpm", ["--filter", "@cloudmail/worker", "exec", "wrangler", ...args], { cwd: REPO_ROOT, stdio: "inherit" });
};

let built;
try { built = build(opts.instance, opts.env, opts.out ?? defaultOut(opts.env), { skipChecks }); } catch (e) { console.error((e as Error).message); process.exit(1); }
console.log(`built ${built.dir}`);
if (dryRun) {
  run(["deploy", "--dry-run", "--config", built.config]);
} else {
  run(["d1", "migrations", "apply", "DB", "--remote", "--config", built.config]);
  run(["deploy", "--config", built.config]);
}
