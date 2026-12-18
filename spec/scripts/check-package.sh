#!/usr/bin/env bash
# Packs @cloudmail/spec, installs the tarball into an empty project outside the workspace and checks
# that it imports in Node and typechecks under both NodeNext and Bundler resolution.
set -euo pipefail
here="$(cd "$(dirname "$0")/.." && pwd)"
out="${1:-$(mktemp -d)}"
(cd "$here" && pnpm run --silent package >/dev/null)
tarball="$(ls -t "$here/../build"/cloudmail-spec-*.tgz | head -1)"
mkdir -p "$out" && cd "$out"
echo '{"name":"consumer","private":true,"type":"module"}' > package.json
npm install --silent --no-audit --no-fund "$tarball" typescript@5.9.3
cat > use.ts <<'TS'
import { OPERATIONS, scopesFor, createFrontClient, SPEC_VERSION, type FrontBinding, type PrincipalAssertion } from "@cloudmail/spec";
import instanceSchema from "@cloudmail/spec/instance.schema.json" with { type: "json" };
declare const binding: FrontBinding;
const who: PrincipalAssertion = { subject: "u1", agent: false, scopes: ["cloudmail:mail:read"] };
export const threads: Promise<{ threads: unknown[] }> = createFrontClient(binding, who).call("list_threads", {});
export const n: number = OPERATIONS.length + scopesFor("send_message").length + Object.keys(instanceSchema).length + SPEC_VERSION.length;
TS
for mode in NodeNext:NodeNext ESNext:Bundler; do
  echo "{\"compilerOptions\":{\"target\":\"ES2022\",\"module\":\"${mode%%:*}\",\"moduleResolution\":\"${mode##*:}\",\"strict\":true,\"noEmit\":true,\"resolveJsonModule\":true,\"lib\":[\"ES2022\",\"DOM\"]},\"files\":[\"use.ts\"]}" > tsconfig.json
  npx tsc -p .
done
node --input-type=module -e '
import { OPERATIONS, scopesFor, SPEC_VERSION, createFrontClient } from "@cloudmail/spec";
if (!OPERATIONS.length || !scopesFor("send_message").includes("mail:send") || typeof createFrontClient !== "function") throw new Error("exports missing");
console.log(`@cloudmail/spec ${SPEC_VERSION}: ${OPERATIONS.length} operations, imports and typechecks`);
'
