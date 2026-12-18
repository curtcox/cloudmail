import { describe, expect, it } from "vitest";
import vector from "../vectors/contract.json" with { type: "json" };
import { contractSatisfies, contractSurface, GATEWAY_CONTRACT } from "../src/front.ts";

const BUMP = "The gateway contract changed: raise GATEWAY_CONTRACT in spec/src/front.ts (the minor for additions, the major for anything a gateway built for the old one could trip on), add a CHANGELOG line, then run `pnpm --filter @cloudmail/spec run contract`.";

describe("gateway contract", () => {
  it("is recorded for the current version", () => {
    expect(vector.contract, "spec/vectors/contract.json is for another contract: run `pnpm --filter @cloudmail/spec run contract`").toBe(GATEWAY_CONTRACT);
  });

  it("covers what it covered when it was recorded", () => {
    const now = contractSurface();
    expect(now.front, BUMP).toEqual(vector.front);
    expect(now.assertion, BUMP).toEqual(vector.assertion);
    expect(now.operations, BUMP).toEqual(vector.operations);
  });

  it("is MAJOR.MINOR, and a gateway accepts the same major at its minor or later", () => {
    expect(GATEWAY_CONTRACT).toMatch(/^\d+\.\d+$/);
    expect(contractSatisfies("1.0", "1.0")).toBe(true);
    expect(contractSatisfies("1.3", "1.2")).toBe(true);
    expect(contractSatisfies("1.10", "1.9")).toBe(true);
    expect(contractSatisfies("1.1", "1.2")).toBe(false);
    expect(contractSatisfies("2.0", "1.0")).toBe(false);
    expect(contractSatisfies("1.0", "2.0")).toBe(false);
    expect(contractSatisfies("1", "1.0")).toBe(false);
    expect(contractSatisfies("1.0", "")).toBe(false);
  });
});
