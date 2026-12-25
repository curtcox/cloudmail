// Handlers may check only the scopes their operation declares (scopesFor, PLAN §5.1). Local mode
// and tests turn an undeclared check into an internal error, so every test here would also fail.
import { describe, expect, it } from "vitest";
import { OPERATION_BY_NAME } from "@cloudmail/spec";
import { runOperation } from "../src/ops/run.ts";
import { rolePrincipal } from "../src/auth/principal.ts";
import { api, deliver, eml, seed, svc } from "./helpers.ts";

describe("declared scopes", () => {
  it("covers the input-dependent checks of drafts, sends, webhooks and functions", async () => {
    const { mailbox } = await seed();
    await deliver(eml({ subject: "Original", attachment: { filename: "a.txt", type: "text/plain", content: "hi" } }).raw);
    const msg = (await api("alice", "GET", "/v1/messages")).json.messages[0].id as string;
    const draft = await api("alice", "POST", "/v1/drafts", { in_reply_to: msg, to: ["bob@sender.test"], text: "reply" });
    expect(draft.status).toBe(200);
    expect((await api("alice", "POST", "/v1/send?dry_run=1", { draft_id: draft.json.id })).status).toBe(200);
    expect((await api("alice", "POST", "/v1/send?dry_run=1", { forward_of: msg, to: ["c@other.test"] })).status).toBe(200);
    expect((await api("alice", "POST", "/v1/send?dry_run=1", { in_reply_to: msg, to: ["bob@sender.test"] })).status).toBe(200);
    expect((await api("alice", "POST", "/v1/webhooks?dry_run=1", { url: "https://hooks.example.com/x", events: ["message.received"], mailbox })).status).toBe(200);
    expect((await api("alice", "POST", "/v1/functions/test", { code: "export default { onMessage() { return [] } }", message_id: msg })).status).not.toBe(500);
    const me = await api("alice", "GET", "/v1/me");
    expect(me.json.scopes).toContain("admin:rates");
  });

  it("reports a handler that checks a scope its operation does not declare", async () => {
    await seed();
    const me = (await api("alice", "GET", "/v1/me")).json;
    const principal = rolePrincipal({ userId: me.user_id, role: "owner", name: "alice", kind: "local", credentialId: null, deviceName: null, sessionId: null, isAgent: false });
    // list_labels reads mailboxes with mail:read; declare it as mail:organize instead.
    const op = { ...OPERATION_BY_NAME.get("list_labels")!, scope: "mail:organize" as const };
    await expect(runOperation(svc(), principal, op, {}, { req: null, via: "rest", coerce: true })).rejects.toMatchObject({ code: "internal", detail: { reason: "undeclared_scope", scopes: ["mail:read"] } });
  });
});
