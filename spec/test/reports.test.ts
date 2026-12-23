import { describe, expect, it } from "vitest";
import { parseProblemReports } from "../src/reports.ts";

const X = "f83OJ3D2xF1Bg8vub9tLe1gHMzV76e8Tus9uPHvRVEU", Y = "x_FEzRu9m36HLN_tue659LNpXW6pCyStikYjKIWI5a0";
const good = { topic: "@example/mail-reports", key: { kty: "EC", crv: "P-256", x: X, y: Y }, days: 30 };

describe("the problem report setting", () => {
  it("takes a topic, a public key and days, as an object or JSON", () => {
    expect(parseProblemReports(good)).toEqual(good);
    expect(parseProblemReports(JSON.stringify(good))).toEqual(good);
  });

  it("is off when missing", () => {
    for (const v of [undefined, null, "", "{}", {}]) expect(parseProblemReports(v)).toBeNull();
  });

  it("is off when any part is wrong, a private key above all", () => {
    const { days: _days, ...noDays } = good;
    const bad: unknown[] = [
      { ...good, key: { ...good.key, d: X } }, noDays, { ...good, days: 0 }, { ...good, days: 91 }, { ...good, days: "30" },
      { ...good, topic: "mail-reports" }, { ...good, topic: "@example/a/b" }, { ...good, topic: "@Example/x" }, { ...good, topic: "@example/" },
      { ...good, key: { ...good.key, x: "short" } }, { ...good, key: { ...good.key, y: `${Y}A` } }, { ...good, key: { ...good.key, crv: "P-384" } },
      { ...good, key: undefined }, { ...good, relay: "https://relay.example.com" }, [good], "not json", JSON.stringify([good]),
    ];
    for (const v of bad) expect(parseProblemReports(v), JSON.stringify(v)).toBeNull();
  });
});
