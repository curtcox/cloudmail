import { env, SELF } from "cloudflare:test";
import { afterEach, describe, expect, it } from "vitest";
import { proxyUrl } from "../src/mail/html.ts";
import { setProviderFetchForTests } from "../src/providers/http.ts";
import { instanceSecret } from "../src/secrets.ts";
import { makeSvc } from "../src/db.ts";
import { BASE } from "./helpers.ts";

const signed = async (u: string) => `${BASE}${await proxyUrl(await instanceSecret(makeSvc(env as never, () => {})), u)}`;
const png = (n: number) => new Response(new Uint8Array(n), { headers: { "content-type": "image/png" } });

describe("image proxy", () => {
  afterEach(() => setProviderFetchForTests(null));

  it("serves a signed public image and refuses unsigned ones", async () => {
    setProviderFetchForTests(async () => png(10));
    const r = await SELF.fetch(await signed("https://img.test/a.png"));
    expect(r.status).toBe(200);
    expect(r.headers.get("content-security-policy")).toBe("default-src 'none'");
    expect((await SELF.fetch(`${BASE}/v1/image-proxy?u=${encodeURIComponent("https://img.test/a.png")}&s=nope`)).status).toBe(403);
  });

  it("checks every redirect hop, so a public host can't point it inward", async () => {
    const seen: string[] = [];
    setProviderFetchForTests(async (u) => { seen.push(u); return new Response(null, { status: 302, headers: { location: "http://169.254.169.254/latest/meta-data" } }); });
    expect((await SELF.fetch(await signed("https://img.test/redirect.png"))).status).toBe(403);
    expect(seen).toEqual(["https://img.test/redirect.png"]);
  });

  it("refuses SVG and non-images", async () => {
    setProviderFetchForTests(async () => new Response("<svg/>", { headers: { "content-type": "image/svg+xml" } }));
    expect((await SELF.fetch(await signed("https://img.test/a.svg"))).status).toBe(502);
  });

  it("cuts off an image that streams past the limit without a Content-Length", async () => {
    setProviderFetchForTests(async () => {
      const body = new ReadableStream<Uint8Array>({ pull(c) { c.enqueue(new Uint8Array(1_000_000)); } });
      return new Response(body, { headers: { "content-type": "image/png" } });
    });
    const r = await SELF.fetch(await signed("https://img.test/huge.png"));
    expect((await r.arrayBuffer()).byteLength).toBe(5_000_000);
  });
});
