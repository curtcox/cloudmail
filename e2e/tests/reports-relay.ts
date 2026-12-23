// A stand-in for subetha.us that takes reports for one topic and opens each as its owner would.
import { webcrypto } from "node:crypto";
import type { BrowserContext } from "@playwright/test";

const { subtle } = webcrypto;
const CURVE = { name: "ECDH", namedCurve: "P-256" };
const bytes = (text: string) => Buffer.from(text, "base64url");

/** Open a compact JWE: ECDH-ES with A256GCM (RFC 7518 §4.6). */
async function open(privateKey: webcrypto.CryptoKey, sealed: string): Promise<string> {
  const [header = "", , iv = "", body = "", tag = ""] = sealed.split(".");
  const { epk } = JSON.parse(bytes(header).toString()) as { epk: webcrypto.JsonWebKey };
  const shared = await subtle.deriveBits({ name: "ECDH", public: await subtle.importKey("jwk", epk, CURVE, false, []) }, privateKey, 256);
  const number = (n: number) => { const out = Buffer.alloc(4); out.writeUInt32BE(n); return out; };
  const alg = Buffer.from("A256GCM");
  const secret = await subtle.digest("SHA-256", Buffer.concat([number(1), Buffer.from(shared), number(alg.length), alg, number(0), number(0), number(256)]));
  const key = await subtle.importKey("raw", secret, "AES-GCM", false, ["decrypt"]);
  return Buffer.from(await subtle.decrypt({ name: "AES-GCM", iv: bytes(iv), additionalData: Buffer.from(header) }, key, Buffer.concat([bytes(body), bytes(tag)]))).toString();
}

export async function reportsRelay(context: BrowserContext) {
  const pair = await subtle.generateKey(CURVE, true, ["deriveBits"]);
  const { x, y } = await subtle.exportKey("jwk", pair.publicKey);
  const setting = { topic: "@example/mail-reports", key: { kty: "EC", crv: "P-256", x, y }, days: 14 };
  const requests: string[] = [], reports: string[] = [];
  const headers = { "access-control-allow-origin": "*", "access-control-allow-headers": "content-type" };
  await context.route("https://subetha.us/**", async (route) => {
    const request = route.request();
    requests.push(`${request.method()} ${request.url()}`);
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers });
    const { id, sealed, topic } = request.postDataJSON() as { id: string; sealed: string; topic: string };
    if (topic !== setting.topic) return route.fulfill({ status: 404, headers, json: { error: "not_found" } });
    reports.push(await open(pair.privateKey, sealed));
    return route.fulfill({ status: 201, headers, json: { id, expires: Math.floor(Date.now() / 1000) + 14 * 86400 } });
  });
  return { setting, requests, reports };
}
