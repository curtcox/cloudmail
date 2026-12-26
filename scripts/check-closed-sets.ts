// Enforces TASKS.md (^dup-check): closed-set value lists from @cloudmail/spec must not be
// repeated as inline arrays, Sets, string-literal union types or <option> lists outside spec/.
// Single literals in typed comparisons (e.g. status === "queued") are allowed.
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import ts from "typescript";
import * as spec from "../spec/src/index.ts";

const ROOT = resolve(import.meta.dirname, "..");

// Every list of strings the spec exports, so a new one is checked without being named here.
const CLOSED_SETS: Record<string, readonly string[]> = Object.fromEntries(
  Object.entries(spec as Record<string, unknown>).filter((e): e is [string, readonly string[]] => Array.isArray(e[1]) && e[1].length > 1 && e[1].every((v) => typeof v === "string")),
);

const SKIP_DIRS = new Set(["node_modules", "dist", "dist-embed", "public", "vendor", ".wrangler", "build"]);

function walk(dir: string, out: string[] = []): string[] {
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(ent.name)) continue;
    const p = join(dir, ent.name);
    if (ent.isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(ent.name) && !ent.name.endsWith(".d.ts")) out.push(p);
  }
  return out;
}

const files = ["worker/src", "ui/src", "cli/src"].flatMap((d) => walk(join(ROOT, d)));
const findings: { file: string; line: number; set: string; matched: string[]; kind: string }[] = [];

for (const file of files) {
  const rel = relative(ROOT, file);
  const src = readFileSync(file, "utf8");
  const sf = ts.createSourceFile(file, src, ts.ScriptTarget.ESNext, true, file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);

  const checkLiterals = (node: ts.Node, literals: string[], kind: string) => {
    const uniq = [...new Set(literals)];
    if (uniq.length < 2) return;
    for (const [setName, values] of Object.entries(CLOSED_SETS)) {
      const hits = uniq.filter((s) => values.includes(s));
      // Flag when >= 3 values come from one closed set (majority of the list), OR when a
      // full 2-element closed set is repeated verbatim (exact match).
      const isSubsetOfLarge = hits.length >= 3 && hits.length / uniq.length >= 0.6;
      const isFullSmallSet = values.length === 2 && hits.length === 2 && uniq.length === 2;
      if (isSubsetOfLarge || isFullSmallSet) {
        const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
        findings.push({ file: rel, line: line + 1, set: setName, matched: hits, kind });
      }
    }
  };

  const visit = (node: ts.Node) => {
    if (ts.isArrayLiteralExpression(node)) {
      const lits = node.elements.filter(ts.isStringLiteral).map((e) => e.text);
      checkLiterals(node, lits, "array");
    } else if (ts.isUnionTypeNode(node)) {
      const lits = node.types
        .filter((t): t is ts.LiteralTypeNode => ts.isLiteralTypeNode(t) && ts.isStringLiteral(t.literal))
        .map((t) => (t.literal as ts.StringLiteral).text);
      checkLiterals(node, lits, "union-type");
    } else if (ts.isJsxElement(node) || ts.isJsxFragment(node)) {
      const lits = node.children.flatMap((c) => (ts.isJsxElement(c) && c.openingElement.tagName.getText(sf) === "option" && c.children.length === 1 && ts.isJsxText(c.children[0]!) ? [c.children[0].text.trim()] : []));
      checkLiterals(node, lits, "menu options");
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
}

if (findings.length) {
  console.error(`Found ${findings.length} inline closed-set literal list(s) outside spec/:`);
  for (const f of findings) {
    console.error(`  ${f.file}:${f.line} [${f.kind}] repeats ${f.set} (${f.matched.join(", ")}) — import from @cloudmail/spec instead`);
  }
  process.exit(1);
}
console.log(`closed-set literal check ok (${files.length} files, ${Object.keys(CLOSED_SETS).length} spec sets)`);
