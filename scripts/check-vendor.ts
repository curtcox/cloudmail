// Enforces AGENTS.md (Vendored code): every .js file in each vendor directory must match its
// SHA-256 entry in that directory's SHA256SUMS, with no extra or missing .js files.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const VENDOR_DIRS = ["worker/src/vendor/devicebasedauth", "ui/vendor/subetha"];

function check(dir: string): { problems: string[]; files: number } {
  const problems: string[] = [];
  const expected = new Map<string, string>();
  for (const raw of readFileSync(join(ROOT, dir, "SHA256SUMS"), "utf8").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const m = /^([0-9a-f]{64})\s+\*?(.+)$/.exec(line);
    if (m) expected.set(m[2]!, m[1]!);
    else problems.push(`malformed line in ${dir}/SHA256SUMS: ${line}`);
  }
  const actualFiles = readdirSync(join(ROOT, dir)).filter((f) => f.endsWith(".js")).sort();
  for (const file of actualFiles) {
    const want = expected.get(file);
    if (!want) {
      problems.push(`unexpected vendored file not in ${dir}/SHA256SUMS: ${file}`);
      continue;
    }
    const got = createHash("sha256").update(readFileSync(join(ROOT, dir, file))).digest("hex");
    if (got !== want) problems.push(`modified vendored file ${dir}/${file} (expected ${want}, got ${got})`);
  }
  for (const file of expected.keys()) {
    if (!actualFiles.includes(file)) problems.push(`missing vendored file listed in ${dir}/SHA256SUMS: ${file}`);
  }
  return { problems, files: actualFiles.length };
}

const results = VENDOR_DIRS.map(check);
const problems = results.flatMap((r) => r.problems);
if (problems.length) {
  console.error("AGENTS.md (Vendored code): vendored files must stay unmodified (see each directory's README.md):");
  for (const p of problems) console.error(`  - ${p}`);
  process.exit(1);
}
console.log(`vendor checksums ok (${results.reduce((n, r) => n + r.files, 0)} files)`);
