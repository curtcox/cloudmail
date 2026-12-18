#!/usr/bin/env node
// costs.yaml → worker/src/costs.generated.json. With --check, exit 1 if the JSON is out of date.
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = parse(readFileSync(join(root, "costs.yaml"), "utf8"));
const problems = [];
const products = {};
for (const [meter, p] of Object.entries(src.products ?? {})) {
  for (const k of ["product", "description", "included_per_month", "price_usd", "per", "source"]) if (p[k] === undefined) problems.push(`${meter}: missing ${k}`);
  if (!String(p.source ?? "").startsWith("https://")) problems.push(`${meter}: source must be an https URL`);
  products[meter] = { product: p.product, description: p.description, included_per_month: p.included_per_month, unit_usd: p.price_usd / p.per, source: p.source };
}
const out = { version: src.version, currency: src.currency, checked: String(src.checked), fixed: src.fixed, products, free: Object.keys(src.free ?? {}), storage: src.storage, reconcile: src.reconcile };
if (problems.length) { console.error(problems.join("\n")); process.exit(1); }
const json = `${JSON.stringify(out, null, 2)}\n`;
const target = join(root, "worker/src/costs.generated.json");
if (process.argv.includes("--check")) {
  if (!existsSync(target) || readFileSync(target, "utf8") !== json) { console.error("worker/src/costs.generated.json is out of date: run pnpm costs"); process.exit(1); }
  console.log("costs.generated.json is up to date");
} else {
  writeFileSync(target, json);
  console.log(`wrote ${Object.keys(products).length} products to worker/src/costs.generated.json`);
}
