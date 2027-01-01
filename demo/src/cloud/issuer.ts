// A stand-in for devicebasedauth.org: it signs real tokens with a key of its own, so the Worker's
// sign-in, credential and revocation checks all run as they would against the real issuer.
import { sha256Hex } from "../../../worker/src/util.ts";
import { b64u, generateKeyPair, signJws } from "../../../worker/src/vendor/devicebasedauth/jose.js";
import { issuerSigner, jwksFor, signConnectorToken, signStatusList, type IssuerSigner } from "../../../worker/src/vendor/devicebasedauth/issuer.js";

export const ISSUER = "https://devicebasedauth.org";
const KID = "demo";
const STATUS_URI = `${ISSUER}/status/1`;
export const AGENT = { credential: "crd_frontdesk01", device: "dev_frontdesk01", name: "Front desk agent" };
const AGENT_SCOPES = ["mail:read", "mail:organize", "mail:draft", "mail:send", "rules:write", "rules:enable"];

const json = (body: unknown, status = 200) => Response.json(body, { status });

export class LocalIssuer {
  readonly jwk: JsonWebKey;
  agentRevoked: boolean;
  readonly #signer: IssuerSigner;
  readonly #codes = new Map<string, { account: string; client: string; nonce: string; challenge: string }>();

  private constructor(jwk: JsonWebKey, signer: IssuerSigner, agentRevoked: boolean) { this.jwk = jwk; this.#signer = signer; this.agentRevoked = agentRevoked; }

  static async open(saved: { jwk: JsonWebKey; agentRevoked: boolean } | null): Promise<LocalIssuer> {
    const jwk = saved?.jwk ?? await crypto.subtle.exportKey("jwk", (await generateKeyPair(true)).privateKey) as JsonWebKey;
    return new LocalIssuer(jwk, await issuerSigner({ kid: KID, jwk }), saved?.agentRevoked ?? false);
  }

  /** The person approves a sign-in on their device; returns where their browser is sent back to. */
  approve(authorizeUrl: string, account: string): URL {
    const q = new URL(authorizeUrl).searchParams;
    const code = crypto.randomUUID();
    this.#codes.set(code, { account, client: q.get("client_id")!, nonce: q.get("nonce")!, challenge: q.get("code_challenge")! });
    const back = new URL(q.get("redirect_uri")!);
    back.searchParams.set("code", code);
    back.searchParams.set("state", q.get("state")!);
    return back;
  }

  /** The bearer token an MCP client gets when its owner connects it to one site. */
  async agentToken(audience: string, account: string): Promise<string> {
    const now = Math.floor(Date.now() / 1000);
    return signConnectorToken({
      iss: ISSUER, sub: AGENT.device, acct: account, aud: [audience], cid: AGENT.credential, jti: crypto.randomUUID(), iat: now, nbf: now, exp: now + 3600, ver: 2,
      status: { status_list: { uri: STATUS_URI, idx: 0 } }, device: { name: AGENT.name }, svc: "connector", client_id: "front-desk-agent",
      grants: [{ actions: AGENT_SCOPES.map((s) => `cloudmail:${s}`) }],
    }, this.#signer);
  }

  async fetch(url: URL, init?: RequestInit): Promise<Response> {
    switch (url.pathname) {
      case "/.well-known/openid-configuration":
        return json({ issuer: ISSUER, authorization_endpoint: `${ISSUER}/authorize`, token_endpoint: `${ISSUER}/token`, jwks_uri: `${ISSUER}/.well-known/jwks.json` });
      case "/.well-known/jwks.json":
        return json(jwksFor([{ kid: KID, jwk: this.jwk }]));
      case "/status/1":
        return new Response(await signStatusList({ uri: STATUS_URI, issuer: ISSUER, bytes: Uint8Array.of(this.agentRevoked ? 1 : 0), ttl: 30 }, this.#signer));
      case "/token":
        return this.#token(new URLSearchParams(String(init?.body)));
      default:
        return json({ error: "not_found" }, 404);
    }
  }

  async #token(form: URLSearchParams): Promise<Response> {
    const code = form.get("code") ?? "";
    const grant = this.#codes.get(code);
    this.#codes.delete(code);
    const proof = b64u(Uint8Array.from((await sha256Hex(form.get("code_verifier") ?? "")).match(/../g)!, (h) => parseInt(h, 16)));
    if (!grant || grant.challenge !== proof || grant.client !== form.get("client_id")) return json({ error: "invalid_grant", error_description: "the code is not valid" }, 400);
    const now = Math.floor(Date.now() / 1000);
    const id_token = await signJws({ typ: "JWT", kid: KID }, { iss: ISSUER, sub: grant.account, acct: grant.account, aud: grant.client, nonce: grant.nonce, iat: now, exp: now + 300 }, this.#signer.key);
    return json({ id_token, token_type: "Bearer" });
  }
}
