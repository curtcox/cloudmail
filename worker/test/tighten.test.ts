// admin:rates:tighten (PLAN §5.1): lower a limit, never raise it.
import { describe, expect, it } from "vitest";
import { api, seed, svc } from "./helpers.ts";

const tightener = { "x-localdev-scopes": "session,admin:rates:tighten" };
const limit = (o: Record<string, unknown>) => ({ level: "address", key: "alice@example.com", direction: "outbound", ...o });

describe("tighten-only limits", () => {
  it("lowers a limit but refuses to raise it, with its own error code", async () => {
    await seed();
    // Test setup sets every level to 100000/minute and 1000000/day.
    const down = await api("alice", "PUT", "/v1/admin/limits", limit({ per_minute: 10, per_day: 100 }), tightener);
    expect(down.status).toBe(200);
    expect(down.json.before).toEqual({ per_minute: 100000, per_day: 1000000 });
    expect((await api("alice", "PUT", "/v1/admin/limits", limit({ per_minute: 10, per_day: 100 }), tightener)).status).toBe(200);
    const up = await api("alice", "PUT", "/v1/admin/limits", limit({ per_minute: 11, per_day: 50 }), tightener);
    expect(up.status).toBe(403);
    expect(up.json.error).toMatchObject({ code: "not_tighter", before: { per_minute: 10, per_day: 100 } });
    const dry = await api("alice", "PUT", "/v1/admin/limits?dry_run=1", limit({ per_minute: 5, per_day: 50 }), tightener);
    expect(dry.json).toMatchObject({ dry_run: true, tighten_only: true });
    // With admin:rates it can go back up.
    expect((await api("alice", "PUT", "/v1/admin/limits", limit({ per_minute: 40, per_day: 600 }))).status).toBe(200);
    const audit = await svc().db.all<{ detail_json: string }>("SELECT detail_json FROM audit WHERE action = 'limit.set' ORDER BY id");
    expect(JSON.parse(audit[0]!.detail_json)).toMatchObject({ tighten_only: true });
  });

  it("compares against the level's limit when the key has none of its own", async () => {
    await seed();
    expect((await api("alice", "PUT", "/v1/admin/limits", { level: "global", direction: "inbound", per_minute: 100, per_day: 1000 })).status).toBe(200);
    const r = await api("alice", "PUT", "/v1/admin/limits", { level: "global", direction: "inbound", per_minute: 101, per_day: 1000 }, tightener);
    expect(r.json.error?.code).toBe("not_tighter");
    expect((await api("alice", "PUT", "/v1/admin/limits", { level: "global", direction: "inbound", per_minute: 99, per_day: 1000 }, tightener)).status).toBe(200);
  });

  it("does not resume senders or delete suppressions", async () => {
    await seed();
    expect((await api("alice", "POST", "/v1/admin/limits/resume", { key: "alice@example.com" }, tightener)).json.error.code).toBe("forbidden");
    expect((await api("alice", "DELETE", "/v1/admin/suppressions/x", undefined, tightener)).json.error.code).toBe("forbidden");
    expect((await api("alice", "GET", "/v1/me", undefined, tightener)).json.scopes).toEqual(["session", "admin:rates:tighten"]);
  });
});
