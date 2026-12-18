// Builds the installable package into dist/: JavaScript and type declarations from src/.
// The workspace imports src/*.ts directly; publishConfig points an installed copy at dist/.
import { execFileSync } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
rmSync(`${root}dist`, { recursive: true, force: true });
execFileSync("tsc", ["-p", "tsconfig.build.json"], { cwd: root, stdio: "inherit" });

// tsc drops the import attribute from declarations, and Node-style resolution then refuses the JSON
// import. Put it back, so consumers using module: NodeNext typecheck too.
const dts = `${root}dist/src/errors.d.ts`;
const text = readFileSync(dts, "utf8");
const fixed = text.replace('from "../errors.json";', 'from "../errors.json" with { type: "json" };');
if (fixed === text) throw new Error("errors.d.ts no longer imports ../errors.json: update scripts/build.ts");
writeFileSync(dts, fixed);
