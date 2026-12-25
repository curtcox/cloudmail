import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { OPERATION_BY_NAME } from "@cloudmail/spec";
import { runOperation } from "../src/ops/run.ts";
import { rolePrincipal } from "../src/auth/principal.ts";
import { makeSvc } from "../src/db.ts";
import { emailProvider } from "../src/providers/email.ts";
import { api, eml, seed } from "./helpers.ts";

const svcWith = (vars: Record<string, string | undefined>) => makeSvc({ ...env, ...vars } as never, () => {});

describe("capture instances", () => {
  it("take injected inbound mail and show what would have been sent", async () => {
    await seed();
    const m = eml({ subject: "Injected", from: "dana@sender.test" });
    const r = await api("alice", "POST", "/v1/admin/capture/inbound", { to: "alice@example.com", from: "dana@sender.test", raw: m.raw });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ action: "accepted", rejected: null });
    expect((await api("alice", "GET", "/v1/messages?q=subject:Injected")).json.messages).toHaveLength(1);
    const unknown = await api("alice", "POST", "/v1/admin/capture/inbound", { to: "nobody@example.com", from: "dana@sender.test", raw: m.raw });
    expect(unknown.json).toMatchObject({ action: "rejected" });

    const sent = await api("alice", "POST", "/v1/send", { to: ["carol@other.test"], subject: "Captured", text: "Hi", undo_seconds: 0 });
    const list = await api("alice", "GET", "/v1/admin/capture/outbox");
    expect(list.status).toBe(200);
    expect(list.json.captured.find((c: { id: string }) => c.id === sent.json.id)).toMatchObject({ subject: "Captured", to: "carol@other.test", from: "alice@example.com" });
    const raw = await api("alice", "GET", `/v1/admin/capture/outbox/${sent.json.id}`);
    expect(raw.headers.get("content-type")).toBe("message/rfc822");
    expect(raw.json).toContain("Subject: Captured");
    expect((await api("alice", "GET", "/v1/admin/capture/outbox/nope")).status).toBe(404);
  });

  it("are admin-only", async () => {
    await seed();
    await api("bob", "GET", "/v1/me");
    expect((await api("bob", "GET", "/v1/admin/capture/outbox")).status).toBe(403);
  });

  it("are refused in production and on instances that send", async () => {
    await seed();
    const me = (await api("alice", "GET", "/v1/me")).json;
    const owner = rolePrincipal({ userId: me.user_id, role: "owner", name: "alice", kind: "local", credentialId: null, deviceName: null, sessionId: null, isAgent: false });
    const list = OPERATION_BY_NAME.get("list_captured")!;
    for (const vars of [{ ENVIRONMENT: "production", EMAIL_PROVIDER: "capture" }, { ENVIRONMENT: "staging", EMAIL_PROVIDER: "cloudflare" }]) {
      await expect(runOperation(svcWith(vars), owner, list, {}, { req: null, via: "rest", coerce: true })).rejects.toMatchObject({ code: "not_configured", detail: { reason: "not_capture_instance" } });
    }
    expect(await runOperation(svcWith({ ENVIRONMENT: "staging", EMAIL_PROVIDER: "capture" }), owner, list, {}, { req: null, via: "rest", coerce: true })).toMatchObject({ captured: expect.any(Array) });
  });

  it("production never captures outbound mail", async () => {
    const p = emailProvider({ ...env, ENVIRONMENT: "production", EMAIL_PROVIDER: "capture" } as never);
    const r = await p.send({ from: { address: "a@example.com", name: "" }, to: ["b@other.test"], cc: [], bcc: [], subject: "x", text: "x", headers: {}, attachments: [], raw: "x", outboxId: "ob_x" });
    expect(r).toMatchObject({ ok: false, permanent: true, code: "E_NOT_CONFIGURED" });
    expect(emailProvider({ ...env, ENVIRONMENT: "staging", EMAIL_PROVIDER: "capture" } as never).name).toBe("capture");
  });
});
