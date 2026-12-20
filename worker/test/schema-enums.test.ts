// SQL CHECK constraints stay in sync with @cloudmail/spec closed sets (TASKS.md ^sql-enum-check).
// Reads the live migrated D1 schema from sqlite_master so every migration is covered.
import { describe, expect, it } from "vitest";
import {
  ACTION_KINDS,
  APPROVAL_STATUSES,
  AUTOMATION_STATES,
  FILTER_ACTIONS,
  FILTER_MATCHES,
  LIMIT_DIRECTIONS,
  LIMIT_LEVELS,
  MIRROR_SOURCES,
  OUTBOX_STATUSES,
  ROLES,
  ROUTE_TYPES,
  RULE_KINDS,
  RULE_SCOPES,
  WEBHOOK_EVENTS,
} from "@cloudmail/spec";
import { testEnv } from "./helpers.ts";

/** Every CHECK (col IN (...)) in the migrated schema, mapped to its canonical values. */
const CHECKED_COLUMNS: Record<string, readonly string[]> = {
  "users.role": ROLES,
  "users.agent_send_approval": ["always", "new_recipients", "never"], // internal user preference
  "messages.direction": ["in", "out"], // internal storage direction
  "rules.scope": RULE_SCOPES,
  "rules.kind": RULE_KINDS,
  "rules.state": AUTOMATION_STATES,
  "filters.action": FILTER_ACTIONS,
  "filters.match": FILTER_MATCHES,
};

/**
 * Columns without a SQL CHECK constraint that store values from a @cloudmail/spec closed set.
 * Listed explicitly so adding or constraining one is a deliberate decision.
 */
const UNCHECKED_SPEC_ENUM_COLUMNS: Record<string, { enum: readonly string[]; note: string }> = {
  "invites.role": { enum: ROLES, note: "admin or member (subset of ROLES)" },
  "addresses.routes": { enum: ROUTE_TYPES, note: "JSON array of Route objects with type in ROUTE_TYPES" },
  "outbox.status": { enum: OUTBOX_STATUSES, note: "values in OUTBOX_STATUSES" },
  "messages.status": { enum: OUTBOX_STATUSES, note: "received, bounced, or any value in OUTBOX_STATUSES" },
  "approvals.status": { enum: APPROVAL_STATUSES, note: "values in APPROVAL_STATUSES" },
  "intents.kind": { enum: ACTION_KINDS, note: "values in ACTION_KINDS" },
  "limits.level": { enum: LIMIT_LEVELS, note: "values in LIMIT_LEVELS (plus sender for inbound)" },
  "limits.direction": { enum: LIMIT_DIRECTIONS, note: "values in LIMIT_DIRECTIONS" },
  "mirrors.source": { enum: MIRROR_SOURCES, note: "values in MIRROR_SOURCES" },
  "webhooks.events_json": { enum: WEBHOOK_EVENTS, note: "JSON array of values in WEBHOOK_EVENTS" },
};

/** Parse every `CHECK (<col> IN ('a', 'b', ...))` clause out of a CREATE TABLE statement. */
function parseCheckInClauses(table: string, sql: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const re = /CHECK\s*\(\s*(\w+)\s+IN\s*\(([^)]+)\)\s*\)/gi;
  for (const m of sql.matchAll(re)) {
    const col = m[1]!;
    const vals = [...m[2]!.matchAll(/'((?:[^']|'')*)'/g)].map((v) => v[1]!.replace(/''/g, "'"));
    out.set(`${table}.${col}`, vals);
  }
  return out;
}

describe("SQL CHECK constraints match spec enums", () => {
  it("matches every CHECK (... IN (...)) in the migrated database against its canonical list", async () => {
    const tables = await testEnv.DB.prepare(
      "SELECT name, sql FROM sqlite_master WHERE type = 'table' AND sql IS NOT NULL AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'",
    ).all<{ name: string; sql: string }>();

    const found = new Map<string, string[]>();
    for (const t of tables.results) {
      for (const [key, vals] of parseCheckInClauses(t.name, t.sql)) found.set(key, vals);
    }

    // Fail if a migration adds a CHECK (... IN (...)) without registering it here, or drops one.
    expect([...found.keys()].sort(), "CHECK (... IN (...)) columns in schema vs CHECKED_COLUMNS").toEqual(
      Object.keys(CHECKED_COLUMNS).sort(),
    );

    // Compare each column's allowed values, naming the column if it drifted.
    for (const [col, expected] of Object.entries(CHECKED_COLUMNS)) {
      const actual = found.get(col);
      expect(actual, `${col} CHECK list drifted from spec`).toEqual([...expected]);
    }
  });

  it("tracks every column without a CHECK that holds a spec enum", async () => {
    const tables = await testEnv.DB.prepare(
      "SELECT name, sql FROM sqlite_master WHERE type = 'table' AND sql IS NOT NULL AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'",
    ).all<{ name: string; sql: string }>();

    const checked = new Set<string>();
    const tableColumns = new Map<string, Set<string>>();
    for (const t of tables.results) {
      for (const key of parseCheckInClauses(t.name, t.sql).keys()) checked.add(key);
      const info = await testEnv.DB.prepare(`PRAGMA table_info("${t.name}")`).all<{ name: string }>();
      tableColumns.set(t.name, new Set(info.results.map((c) => c.name)));
    }

    for (const [key, spec] of Object.entries(UNCHECKED_SPEC_ENUM_COLUMNS)) {
      const [table, col] = key.split(".") as [string, string];
      expect(tableColumns.get(table)?.has(col), `expected column ${key} to exist in migrated schema`).toBe(true);
      expect(checked.has(key), `${key} now has a CHECK constraint: move it to CHECKED_COLUMNS`).toBe(false);
      expect(spec.enum.length, `${key} spec enum must be non-empty`).toBeGreaterThan(0);
    }
  });
});
