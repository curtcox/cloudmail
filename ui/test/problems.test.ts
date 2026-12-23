import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { REPORTS_ORIGIN } from "@cloudmail/spec";
import { configureReports, pathTemplate, reporting, safeError, viewName } from "../src/problems.ts";

describe("what a report keeps", () => {
  it("names requests by their operation's path, without ids, addresses or queries", () => {
    expect(pathTemplate("GET", "/v1/messages/m_123/raw?original=1")).toBe("/v1/messages/:id/raw");
    expect(pathTemplate("GET", "/v1/events?mailbox=mb_secret")).toBe("/v1/events");
    expect(pathTemplate("GET", "/v1/image-proxy?u=https%3A%2F%2Ftracker.test&s=x")).toBe("/v1/image-proxy");
    expect(pathTemplate("GET", "/v1/unknown/pat@sender.test")).toBe("/other");
    expect(pathTemplate("POST", "/auth/local")).toBe("/auth/local");
  });

  it("names views without their search, conversation or a made-up tab", () => {
    expect(viewName({ view: "mail", mailbox: "mb_1", q: "from:pat@sender.test", thread: "t_9" })).toBe("mail");
    expect(viewName({ view: "rules", id: "r_1" })).toBe("rules");
    expect(viewName({ view: "admin", tab: "costs" })).toBe("admin/costs");
    expect(viewName({ view: "admin", tab: "divorce papers" })).toBe("admin/other");
  });

  it("keeps where an error was and a known wording, never text it may quote", () => {
    const quoting = (() => { try { return JSON.parse("Dear Pat, the diagnosis"); } catch (e) { return e as Error; } })() as Error;
    const safe = safeError(quoting);
    expect(safe.name).toBe("SyntaxError");
    expect(JSON.stringify(safe)).not.toMatch(/Dear|Pat|diagnosis/);
    expect(safe.stack).toMatch(/^at .*\(problems\.test\.ts:\d+:\d+\)/);

    const known = "Cannot read properties of undefined (reading 'length')";
    expect(safeError(Object.assign(new TypeError(known), { stack: `TypeError: ${known}\n    at open (https://mail.example.com/assets/index-a1.js:3:14)\n    at https://mail.example.com/assets/index-a1.js:9:1` })))
      .toEqual({ name: "TypeError", message: known, stack: "at open (index-a1.js:3:14)\nat (anonymous) (index-a1.js:9:1)" });
    // Firefox and Safari write frames differently.
    expect(safeError({ name: "TypeError", message: "x", stack: "open@https://mail.example.com/assets/index-a1.js:3:14\n@https://mail.example.com/assets/index-a1.js:9:1" }).stack)
      .toBe("at open (index-a1.js:3:14)\nat (anonymous) (index-a1.js:9:1)");
    // A message with lines shaped like frames is still a message.
    const sly = "first\n    at Pat (https://sender.test/secret.js:1:1)";
    expect(safeError({ name: "Error", message: sly, stack: `Error: ${sly}\n    at open (https://mail.example.com/a.js:1:2)` }).stack).toBe("at open (a.js:1:2)");
    expect(safeError("pat@sender.test")).toEqual({ name: "Error", message: "(message left out: it may quote mail)", stack: "" });
    expect(safeError({ name: "Pat Sender", message: "Cannot create property 'a' on string 'Dear Pat'" })).toMatchObject({ name: "Error", message: "(message left out: it may quote mail)" });
  });
});

describe("turning reports on", () => {
  const setting = { topic: "@example/mail-reports", key: { kty: "EC", crv: "P-256", x: "f83OJ3D2xF1Bg8vub9tLe1gHMzV76e8Tus9uPHvRVEU", y: "x_FEzRu9m36HLN_tue659LNpXW6pCyStikYjKIWI5a0" }, days: 30 };
  it("is off until a complete setting is given, and off again without one", () => {
    expect(reporting.value).toBe(false);
    configureReports(setting);
    expect(reporting.value).toBe(true);
    configureReports({ ...setting, days: 1000 });
    expect(reporting.value).toBe(false);
    configureReports(undefined);
    expect(reporting.value).toBe(false);
  });

  it("allows only the reports' origin in the CSP besides this one", () => {
    const headers = readFileSync(new URL("../public/_headers", import.meta.url), "utf8");
    expect(headers).toContain(`connect-src 'self' ${REPORTS_ORIGIN};`);
  });
});
