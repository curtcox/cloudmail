// Release notes stay complete (PLAN §2.1): every migration is listed under a version in
// CHANGELOG.md, and the newest version there is the one the packages carry.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { SPEC_VERSION } from "@cloudmail/spec";
import { REPO_ROOT } from "../src/instance.ts";

const changelog = readFileSync(join(REPO_ROOT, "CHANGELOG.md"), "utf8");

describe("CHANGELOG.md", () => {
  it("lists every migration", () => {
    for (const m of readdirSync(join(REPO_ROOT, "worker/migrations")).filter((f) => f.endsWith(".sql"))) expect(changelog, m).toContain(`\`${m}\``);
  });

  it("starts with the version the packages carry", () => {
    const top = /^## (\d+\.\d+\.\d+)/m.exec(changelog)?.[1];
    expect(top).toBe(SPEC_VERSION);
    for (const p of ["package.json", "spec/package.json", "worker/package.json", "ui/package.json", "cli/package.json"]) {
      const v = (JSON.parse(readFileSync(join(REPO_ROOT, p), "utf8")) as { version?: string }).version;
      if (v !== undefined) expect(v, p).toBe(top);
    }
  });
});
