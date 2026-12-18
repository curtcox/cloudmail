// "Stay generic" (AGENTS.md, PLAN §2.1): the repository describes cloudmail, never a deployment.
// Outside examples and tests it names no operator's host, account id or database id.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { REPO_ROOT } from "../src/instance.ts";

/** Hosts anyone may name: reserved example names, and the services cloudmail uses or cites. */
const ALLOWED_HOST = /(^|\.)(example\.(com|net|org)|example|test|invalid|localhost|cloudflare\.com|cloudflare-dns\.com|devicebasedauth\.org|github\.com|github\.io|subetha\.us|json-schema\.org|w3\.org|groups\.google\.com)$/;
/** Where other hosts and ids may appear: examples, tests and conformance vectors. */
const EXEMPT = /^(examples\/|spec\/vectors\/|[^/]+\/test\/|e2e\/)|(\.test\.ts$)/;
const SKIP = /^(worker\/src\/vendor\/|pnpm-lock\.yaml$)|\.(png|ico|svg|woff2?)$/;

function trackedFiles(): string[] {
  const out = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], { cwd: REPO_ROOT, encoding: "utf8" });
  return out.split("\n").filter((f) => f && !SKIP.test(f));
}

export function findings(path: string, text: string): string[] {
  const found: string[] = [];
  if (EXEMPT.test(path)) return found;
  for (const m of text.matchAll(/(?:https?:\/\/|[\w.+-]@|"pattern":\s*"|\bhost["']?\s*[:=]\s*["'])([a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,})\b/gi)) {
    const host = m[1]!.toLowerCase();
    if (!ALLOWED_HOST.test(host)) found.push(`host ${host}`);
  }
  for (const m of text.matchAll(/\b(?:[0-9a-f]{32}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b/gi)) {
    if (/[1-9a-f]/i.test(m[0].replace(/-/g, ""))) found.push(`id ${m[0]}`);
  }
  return found;
}

describe("the repository stays generic", () => {
  it("names no operator's hosts or account and database ids outside examples and tests", () => {
    const bad: string[] = [];
    for (const f of trackedFiles()) {
      let text: string;
      try { text = readFileSync(join(REPO_ROOT, f), "utf8"); } catch { continue; }
      for (const x of findings(f, text)) bad.push(`${f}: ${x}`);
    }
    expect(bad).toEqual([]);
  });

  it("catches a deployment's details", () => {
    expect(findings("worker/wrangler.jsonc", '"routes": [{ "pattern": "mail.acme-corp.io" }]')).toEqual(["host mail.acme-corp.io"]);
    expect(findings("docs/x.md", "deploy to https://mail.acme-corp.io or write ops@acme-corp.io")).toEqual(["host mail.acme-corp.io", "host acme-corp.io"]);
    expect(findings("worker/wrangler.jsonc", '"account_id": "0123456789abcdef0123456789abcdef"')).toEqual(["id 0123456789abcdef0123456789abcdef"]);
    expect(findings("worker/wrangler.jsonc", '"database_id": "3f2b8c1e-1111-4a4a-9b9b-0123456789ab"')).toHaveLength(1);
    expect(findings("worker/wrangler.jsonc", '"database_id": "00000000-0000-0000-0000-000000000000", "host": "mail.example.com"')).toEqual([]);
    expect(findings("examples/instance.example.json", '"account_id": "0123456789abcdef0123456789abcdef"')).toEqual([]);
  });
});
