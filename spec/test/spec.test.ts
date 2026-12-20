import { describe, expect, it } from "vitest";
import rulesVectors from "../vectors/rules.json" with { type: "json" };
import searchVectors from "../vectors/search.json" with { type: "json" };
import { ACTION_DESCRIPTORS, ACTION_KINDS, actionDestination, ADMIN_ONLY, describeAction, evaluateRules, IRREVERSIBLE, matches, REVERSIBLE, RULE_SCHEMA, unpackAction, validateRule, type MailFacts, type Matcher } from "../src/rules.ts";
import { parseAge, parseDate, parseQuery, parseSize, formatQuery } from "../src/search.ts";
import { isCancellable, OPERATIONS, openApi, OUTBOX_STATUSES, pathMatcher, ROUTE_TYPES, scopesFor } from "../src/operations.ts";
import scopeVectors from "../vectors/scopes.json" with { type: "json" };
import redactionVectors from "../vectors/redaction.json" with { type: "json" };
import { luhn, redactCardNumbers } from "../src/redact.ts";
import frontVectors from "../vectors/front.json" with { type: "json" };
import { checkAssertion, frontHolds, frontResourceAllows } from "../src/front.ts";
import { roleScopes, type Role, type Scope } from "../src/actions.ts";
import { SCOPES } from "../src/actions.ts";
import { s, validate } from "../src/schema.ts";
import { normalizeFunctionResult } from "../src/functions.ts";

describe("rule vectors", () => {
  for (const c of rulesVectors.cases) {
    it(c.name, () => {
      const facts = { ...rulesVectors.base, ...(c.facts ?? {}) } as MailFacts;
      expect(validateRule({ name: "t", match: c.match, actions: [{ archive: true }] })).toEqual([]);
      expect(matches(c.match as Matcher, facts)).toBe(c.expect);
    });
  }
  for (const c of rulesVectors.invalid) {
    it(`rejects: ${c.name}`, () => expect(validateRule(c.rule).length).toBeGreaterThan(0));
  }
  it("allows drop in admin rules", () => {
    expect(validateRule({ name: "x", match: { always: true }, actions: [{ drop: true }] }, { admin: true })).toEqual([]);
  });
  it("later rules see earlier labels and stop ends evaluation", () => {
    const facts = rulesVectors.base as MailFacts;
    const out = evaluateRules([
      { id: "a", rule: { name: "a", match: { always: true }, actions: [{ label: "x" }] } },
      { id: "b", rule: { name: "b", match: { label: "x" }, actions: [{ archive: true }, { stop: true }] } },
      { id: "c", rule: { name: "c", match: { always: true }, actions: [{ star: true }] } },
    ], facts);
    expect(out.map((o) => [o.id, o.outcome.matched, o.outcome.stop])).toEqual([["a", true, false], ["b", true, true]]);
    expect(out[1]!.outcome.actions).toEqual([{ archive: true }]);
  });
  it("derives action sets, schema, destinations and descriptions from ACTION_DESCRIPTORS", () => {
    expect(Object.keys(ACTION_DESCRIPTORS).sort()).toEqual([...ACTION_KINDS].sort());
    expect(Object.keys(RULE_SCHEMA.$defs.action.properties).sort()).toEqual([...ACTION_KINDS].sort());
    expect([...REVERSIBLE].sort()).toEqual(["archive", "deliver", "label", "mark_read", "remove_label", "star", "stop", "trash"]);
    expect([...IRREVERSIBLE].sort()).toEqual(["drop", "forward", "reply", "subetha.publish", "webhook"]);
    expect([...ADMIN_ONLY]).toEqual(["drop"]);
    expect(actionDestination({ forward: "Alice@Example.com" })).toBe("alice@example.com");
    expect(actionDestination({ webhook: { url: "https://hook.example.com/x" } })).toBe("https://hook.example.com/x");
    expect(actionDestination({ "subetha.publish": { topic: "alerts" } })).toBe("alerts");
    expect(actionDestination({ reply: { text: "hi" } })).toBe("reply");
    expect(actionDestination({ drop: true })).toBe("drop");
    expect(actionDestination({ archive: true })).toBeNull();
    expect(describeAction({ label: "news" })).toBe('label it "news"');
    expect(describeAction({ archive: true })).toBe("archive it (skip the inbox)");
    expect(unpackAction({ forward: "a@b.test" })).toEqual({ kind: "forward", value: "a@b.test" });
  });
});

describe("search vectors", () => {
  for (const c of searchVectors.cases) {
    it(JSON.stringify(c.q), () => {
      const p = parseQuery(c.q);
      expect(p.terms).toEqual(c.terms);
      expect(p.warnings.length).toBe(c.warnings ?? 0);
      expect(parseQuery(formatQuery(p)).terms).toEqual(c.terms);
    });
  }
  it("parses dates, ages and sizes", () => {
    expect(parseDate("2026-01-02")).toBe(Date.UTC(2026, 0, 2));
    expect(parseDate("2026-13-99")).not.toBeNull();
    expect(parseDate("yesterday")).toBeNull();
    expect(parseAge("2w")).toBe(14 * 86_400_000);
    expect(parseSize("1.5k")).toBe(1536);
    expect(parseSize("big")).toBeNull();
  });
});

describe("operations", () => {
  it("have unique names and unique method+path", () => {
    expect(new Set(OPERATIONS.map((o) => o.name)).size).toBe(OPERATIONS.length);
    expect(new Set(OPERATIONS.map((o) => `${o.method} ${o.path}`)).size).toBe(OPERATIONS.length);
  });
  it("name every path parameter in their input", () => {
    for (const o of OPERATIONS) for (const [, p] of o.path.matchAll(/\{(\w+)\}/g)) expect(o.input.properties?.[p!], `${o.name}.${p}`).toBeDefined();
  });
  it("produce an OpenAPI document", () => {
    const doc = openApi({ serverUrl: "http://localhost", version: "0" }) as { paths: Record<string, unknown> };
    expect(Object.keys(doc.paths).length).toBeGreaterThan(40);
  });
  it("match paths", () => {
    expect(pathMatcher("/v1/messages/{id}/attachments/{index}")("/v1/messages/m_1/attachments/2")).toEqual({ id: "m_1", index: "2" });
    expect(pathMatcher("/v1/messages/{id}")("/v1/messages/a/b")).toBeNull();
  });
  it("exposes ROUTE_TYPES, OUTBOX_STATUSES and isCancellable", () => {
    expect(ROUTE_TYPES).toEqual(["mailbox", "forward", "subetha", "webhook", "function"]);
    expect(OUTBOX_STATUSES).toEqual(["queued", "held", "sending", "sent", "failed", "cancelled"]);
    expect(isCancellable({ status: "held", send_after: 0 }, 1000)).toBe(true);
    expect(isCancellable({ status: "queued", send_after: 2000 }, 1000)).toBe(true);
    expect(isCancellable({ status: "queued", send_after: 1000 }, 1000)).toBe(false);
    expect(isCancellable({ status: "sending", send_after: 2000 }, 1000)).toBe(false);
    expect(isCancellable({ status: "sent", send_after: 2000 }, 1000)).toBe(false);
  });
});

describe("schema validation", () => {
  const schema = s.obj({ n: s.int({ minimum: 1 }), "b?": s.bool(), "l?": s.arr(s.str()) });
  it("coerces query strings", () => {
    expect(validate(schema, { n: "3", b: "true", l: "a,b" }, { coerce: true })).toEqual({ value: { n: 3, b: true, l: ["a", "b"] }, problems: [] });
  });
  it("reports problems", () => {
    expect(validate(schema, { n: 0, x: 1 }).problems.map((p) => p.path)).toEqual(["n", "x"]);
    expect(validate(schema, {}).problems).toEqual([{ path: "n", message: "is required" }]);
  });
});

describe("function results", () => {
  it("accepts a list or an object", () => {
    expect(normalizeFunctionResult([{ label: "a" }], [])).toEqual({ intents: [{ label: "a" }], logs: [] });
    expect(normalizeFunctionResult({ intents: [], store: { n: 1 } }, ["x"])).toEqual({ intents: [], store: { n: 1 }, logs: ["x"] });
    expect(normalizeFunctionResult(undefined, [])).toEqual({ intents: [], logs: [] });
    expect(normalizeFunctionResult("nope", [])).toHaveProperty("error");
  });
});

describe("operation scopes", () => {
  for (const c of scopeVectors.cases) {
    it(c.name, () => {
      const got = scopesFor(c.operation, (c as { input?: Record<string, unknown> }).input, { optional: (c as { optional?: boolean }).optional ?? false });
      expect([...got].sort()).toEqual([...c.expect].sort());
    });
  }
  it("declares only known scopes, with input fields the operation has", () => {
    for (const o of OPERATIONS) for (const n of o.also ?? []) {
      expect(SCOPES).toContain(n.scope);
      for (const f of Object.keys(n.when ?? {})) expect(Object.keys(o.input.properties ?? {}), `${o.name}.${f}`).toContain(f);
    }
  });
  it("refuses an unknown operation", () => expect(() => scopesFor("nope")).toThrow());
});

describe("card-number redaction", () => {
  for (const c of redactionVectors.cases) {
    it(c.name, () => expect(redactCardNumbers(c.text)).toEqual({ text: c.expect, count: c.count }));
  }
  it("checks Luhn", () => {
    expect(luhn("79927398713")).toBe(true);
    expect(luhn("79927398710")).toBe(false);
  });
});

describe("fronted mode principal assertions", () => {
  for (const c of frontVectors.assertions) it(`assertion: ${c.name}`, () => expect(checkAssertion(c.assertion).length === 0).toBe(c.valid));
  for (const c of frontVectors.holds) it(`holds: ${c.name}`, () => expect(frontHolds({ scopes: c.scopes }, roleScopes(c.role as Role), c.scope as Scope)).toBe(c.expect));
  for (const c of frontVectors.resources) it(`resources: ${c.name}`, () => expect(frontResourceAllows((c as { resources?: string[] }).resources, (c as { resource?: string }).resource)).toBe(c.expect));
});
