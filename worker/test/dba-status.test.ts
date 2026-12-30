import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.ts";
import { setProviderFetchForTests } from "../src/providers/http.ts";
import { issuerSigner, signAccessToken, signConnectorToken, signStatusList } from "../src/vendor/devicebasedauth/issuer.js";
import { BASE, seed, testEnv } from "./helpers.ts";

let fixtureId = 0;

async function dbaClient(kind: "access" | "connector") {
  await seed();
  const account = "acct_owner";
  await testEnv.DB.prepare("UPDATE users SET dba_account = ? WHERE local_name = ?").bind(account, "alice").run();
  const issuer = `https://dba-${++fixtureId}.test`;
  const uri = `${issuer}/status/1`;
  const now = Math.floor(Date.now() / 1000);
  const signer = await issuerSigner({ kid: "dba-test", jwk: JSON.parse(testEnv.TEST_DBA_PRIVATE_JWK) as JsonWebKey });
  const payload = {
    iss: issuer, sub: "dev_test0001", acct: account, aud: [new URL(BASE).host], cid: "crd_test0001", jti: "test-credential",
    iat: now, nbf: now, exp: now + 3600, ver: 2, status: { status_list: { uri, idx: 0 } },
    grants: [{ actions: ["cloudmail:mail:read", "cloudmail:mail:send", "cloudmail:admin:filters"] }],
  };
  const token = kind === "connector"
    ? await signConnectorToken({ ...payload, svc: "connector", client_id: "test-client" }, signer)
    : await signAccessToken(payload, signer);
  const signedList = (revoked: boolean) => signStatusList({ uri, issuer, bytes: Uint8Array.of(revoked ? 1 : 0), ttl: 300 }, signer);
  const statusRequests: (RequestInit["cache"])[] = [];
  let statusList: string | null = await signedList(false);
  setProviderFetchForTests(async (url, init) => {
    if (url === `${issuer}/.well-known/jwks.json`) return new Response(testEnv.DBA_JWKS);
    if (url !== uri) throw new Error(`unexpected provider URL: ${url}`);
    statusRequests.push(init?.cache);
    return statusList === null ? new Response(null, { status: 503 }) : new Response(statusList);
  });

  const app = createApp();
  async function request(method: string, path: string, body?: unknown): Promise<Response> {
    const ctx = createExecutionContext();
    const response = await app.fetch(new Request(`${BASE}${path}`, {
      method, headers: { authorization: `Bearer ${token}` }, body: body === undefined ? undefined : JSON.stringify(body),
    }), { ...testEnv, DBA_ISSUER: issuer, DBA_JWKS: undefined, DBA_STATUS_TTL: "300" }, ctx);
    await waitOnExecutionContext(ctx);
    return response;
  }

  return {
    request,
    statusRequests,
    async revoke() { statusList = await signedList(true); },
    setStatusList(value: string | null) { statusList = value; },
  };
}

afterEach(() => setProviderFetchForTests(null));

describe("fresh DBA status checks", () => {
  it("checks each REST send against a newly fetched list while reads use their cache", async () => {
    const client = await dbaClient("access");
    expect((await client.request("GET", "/v1/me")).status).toBe(200);
    const message = { to: ["reader@other.test"], text: "Test message" };
    const first = await client.request("POST", "/v1/send", message);
    expect(first.status).toBe(202);
    expect(client.statusRequests).toEqual([undefined, "no-store"]);

    await client.revoke();
    expect((await client.request("GET", "/v1/me")).status).toBe(200);
    const rejected = await client.request("POST", "/v1/send", message);
    expect(rejected.status).toBe(401);
    expect(await rejected.json()).toMatchObject({ error: { code: "unauthorized", dba_code: "revoked" } });
    expect(client.statusRequests).toEqual([undefined, "no-store", "no-store"]);
    expect(await testEnv.DB.prepare("SELECT COUNT(*) AS n FROM outbox").first<number>("n")).toBe(1);
  });

  it.each([null, "invalid status list"])("refuses MCP admin writes when the refreshed list is %s", async (unavailable) => {
    const client = await dbaClient("connector");
    const call = async (name: string, args = {}) => (await client.request("POST", "/mcp", {
      jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args },
    })).json();
    expect(await call("update_settings", { undo_send_seconds: 12 })).toMatchObject({ result: { isError: false } });
    expect(client.statusRequests).toEqual([undefined, "no-store"]);

    client.setStatusList(unavailable);
    expect(await call("update_settings", { undo_send_seconds: 18 })).toMatchObject({
      result: { isError: true, structuredContent: { error: { code: "provider_unavailable" } } },
    });
    expect(await call("get_settings")).toMatchObject({
      result: { isError: false, structuredContent: { undo_send_seconds: 12 } },
    });
    expect(client.statusRequests).toEqual([undefined, "no-store", "no-store"]);
  });
});
