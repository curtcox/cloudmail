// Enforces AGENTS.md (Vendored code): every .js file in worker/src/vendor/devicebasedauth
// must match its SHA-256 entry in SHA256SUMS, with no extra or missing .js files.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const VENDOR_DIR = join(ROOT, "worker/src/vendor/devicebasedauth");
const SUMS_PATH = join(VENDOR_DIR, "SHA256SUMS");

const expected = new Map<string, string>();
for (const raw of readFileSync(SUMS_PATH, "utf8").split(/\r?\n/)) {
  const line = raw.trim();
  if (!line) continue;
  const m = /^([0-9a-f]{64})\s+\*?(.+)$/.exec(line);
  if (!m) {
    console.error(`AGENTS.md (Vendored code): malformed line in ${SUMS_PATH}: ${line}`);
    process.exit(1);
  }
  expected.set(m[2]!, m[1]!);
}

const actualFiles = readdirSync(VENDOR_DIR).filter((f) => f.endsWith(".js")).sort();
const problems: string[] = [];

for (const file of actualFiles) {
  const want = expected.get(file);
  if (!want) {
    problems.push(`unexpected vendored file not in SHA256SUMS: ${file}`);
    continue;
  }
  const got = createHash("sha256").update(readFileSync(join(VENDOR_DIR, file))).digest("hex");
  if (got !== want) problems.push(`modified vendored file ${file} (expected ${want}, got ${got})`);
}
for (const file of expected.keys()) {
  if (!actualFiles.includes(file)) problems.push(`missing vendored file listed in SHA256SUMS: ${file}`);
}

if (problems.length) {
  console.error("AGENTS.md (Vendored code): worker/src/vendor/devicebasedauth must stay unmodified (see its README.md):");
  for (const p of problems) console.error(`  - ${p}`);
  process.exit(1);
}
console.log(`vendor checksums ok (${actualFiles.length} files)`);
