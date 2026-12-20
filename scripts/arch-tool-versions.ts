// Reports the resolved versions of the architecture-check tools from node_modules
// for BUILD.json and GitHub release notes (TASKS.md ^release-arch-checks).
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");

const TOOLS = ["eslint", "typescript-eslint", "dependency-cruiser", "jscpd", "typescript"] as const;

function packageVersion(name: string): string {
  const pkgPath = join(ROOT, "node_modules", name, "package.json");
  if (!existsSync(pkgPath)) return "unknown";
  return (JSON.parse(readFileSync(pkgPath, "utf8")) as { version?: string }).version ?? "unknown";
}

export function archToolVersions(): Record<string, string> {
  return Object.fromEntries(TOOLS.map((t) => [t, packageVersion(t)]));
}

export function archToolNotes(): string {
  const versions = archToolVersions();
  const lines = [
    "### Architecture checks",
    "",
    "Verified before release with `pnpm check` (`check:boundaries`, `lint`, `check:dup`, `typecheck`, `test`):",
    "",
    ...Object.entries(versions).map(([k, v]) => `- \`${k}\`: ${v}`),
  ];
  return lines.join("\n");
}

if (import.meta.url === `file://${process.argv[1]}`) {
  console.log(process.argv.includes("--markdown") ? archToolNotes() : JSON.stringify(archToolVersions(), null, 2));
}
