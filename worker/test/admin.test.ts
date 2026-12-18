import { describe, expect, it } from "vitest";
import { api, deliver, eml, seed, testEnv } from "./helpers.ts";

describe("rates and limits", () => {
  it("reports inbound, outbound and rejected mail by hour and dimension", async () => {
    await seed();
    await deliver(eml().raw);
    await deliver(eml().raw, "nobody@example.com");
    await api("alice", "POST", "/v1/send", { to: ["a@other.test", "b@other.test"], text: "x", undo_seconds: 0 });
    const r = await api("alice", "GET", "/v1/admin/rates?hours=2&by=address");
    expect(r.json.totals).toMatchObject({ inbound: 1, outbound: 2, rejected: 1, rejected_by_reason: { no_recipient: 1 } });
    expect(r.json.series.length).toBeGreaterThanOrEqual(2);
    expect(r.json.series.reduce((n: number, s: any) => n + s.inbound, 0)).toBe(1);
    expect(r.json.top).toEqual([{ key: "alice@example.com", inbound: 1, outbound: 2 }]);
    expect(r.json.reputation.thresholds.bounce_rate).toBe(0.05);
  });

  it("sets limits with audit, and validates them", async () => {
    await seed();
    expect((await api("alice", "PUT", "/v1/admin/limits", { level: "address", direction: "outbound", per_minute: 5, per_day: 50 })).status).toBe(422);
    expect((await api("alice", "PUT", "/v1/admin/limits", { level: "user", key: "u", direction: "inbound", per_minute: 5, per_day: 50 })).status).toBe(422);
    const dry = await api("alice", "PUT", "/v1/admin/limits?dry_run=1", { level: "address", key: "Alice@Example.com", direction: "outbound", per_minute: 5, per_day: 50 });
    expect(dry.json).toMatchObject({ dry_run: true, before: { per_minute: 100000 }, after: { per_minute: 5 } }); // test setup raises address defaults
    const set = await api("alice", "PUT", "/v1/admin/limits", { level: "address", key: "Alice@Example.com", direction: "outbound", per_minute: 5, per_day: 50 });
    expect(set.json.id).toBe("outbound:address:alice@example.com");
    const list = await api("alice", "GET", "/v1/admin/limits");
    expect(list.json.overrides.map((o: any) => o.id)).toContain("outbound:address:alice@example.com");
    expect(list.json.defaults.find((d: any) => d.direction === "outbound" && d.level === "credential")).toMatchObject({ per_minute: 10, source: "default" });
    const audit = await api("alice", "GET", "/v1/admin/audit?action=limit.*");
    expect(audit.json.entries[0]).toMatchObject({ action: "limit.set", target: "outbound:address:alice@example.com", detail: { after: { per_minute: 5 } } });
  });

  it("resumes a paused sender", async () => {
    await seed();
    await testEnv.DB.prepare("INSERT INTO paused (key, reason, at) VALUES ('address:alice@example.com', 'bounce rate', 0)").run();
    expect((await api("alice", "POST", "/v1/send", { to: ["a@other.test"], text: "x" })).status).toBe(403);
    expect((await api("alice", "GET", "/v1/admin/limits")).json.paused).toHaveLength(1);
    expect((await api("alice", "POST", "/v1/admin/limits/resume", { key: "alice@example.com" })).json.was).toBe("bounce rate");
    expect((await api("alice", "POST", "/v1/send", { to: ["a@other.test"], text: "x", undo_seconds: 0 })).status).toBe(200);
  });

  it("pages through the audit log", async () => {
    await seed();
    for (let i = 0; i < 5; i++) await api("alice", "POST", "/v1/admin/filters", { action: "block", match: "address", value: `spam${i}@x.test` });
    const p1 = await api("alice", "GET", "/v1/admin/audit?limit=3");
    expect(p1.json.entries).toHaveLength(3);
    const p2 = await api("alice", "GET", `/v1/admin/audit?limit=3&cursor=${p1.json.next_cursor}`);
    expect(p2.json.entries[0].id).toBeLessThan(p1.json.entries[2].id);
    expect((await api("bob", "GET", "/v1/admin/audit")).status).toBe(403);
  });
});
