import { describe, expect, it } from "vitest";
import { href, parsePath } from "../src/router.ts";
import { dataUrl, followEvents, inlineProxiedImages, readEvents, type Transport } from "../src/transport.ts";
import { shadowCss } from "../src/embed.tsx";

const stream = (chunks: string[]) => new ReadableStream<Uint8Array>({
  start(c) { for (const x of chunks) c.enqueue(new TextEncoder().encode(x)); c.close(); },
});

describe("embedded routing", () => {
  it("parses paths under the base path, and nothing outside it", () => {
    expect(parsePath("/mail/m/mb_1/t/t_9", "/mail")).toEqual({ view: "mail", mailbox: "mb_1", q: "", thread: "t_9" });
    expect(parsePath("/mail", "/mail")).toEqual({ view: "mail", mailbox: "all", q: "", thread: null });
    expect(parsePath("/mail/admin/costs", "/mail")).toEqual({ view: "admin", tab: "costs" });
    expect(parsePath("/mailbox/x", "/mail")).toBeNull();
    expect(parsePath("/other", "/mail")).toBeNull();
    expect(parsePath("/m/all/q/is%3Aunread", "")).toEqual({ view: "mail", mailbox: "all", q: "is:unread", thread: null });
  });
  it("writes hash links standalone", () => {
    expect(href({ view: "rules", id: "r_1" })).toBe("#/rules/r_1");
  });
});

describe("transport helpers", () => {
  it("inlines proxied images through the transport and drops the ones that fail", async () => {
    const asked: string[] = [];
    const transport: Transport = async (path) => {
      asked.push(path);
      return path.includes("good") ? new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": "image/png" } }) : new Response("no", { status: 502 });
    };
    const html = '<p><img src="/v1/image-proxy?u=https%3A%2F%2Fa.test%2Fgood.png&amp;s=abc" alt="a"><img src="/v1/image-proxy?u=https%3A%2F%2Fa.test%2Fbad.png&amp;s=def"><img src="data:image/gif;base64,R0lG"></p>';
    const out = await inlineProxiedImages(html, transport);
    expect(asked.sort()).toEqual(["/v1/image-proxy?u=https%3A%2F%2Fa.test%2Fbad.png&s=def", "/v1/image-proxy?u=https%3A%2F%2Fa.test%2Fgood.png&s=abc"]);
    expect(out).toContain('src="data:image/png;base64,AQID" alt="a"');
    expect(out).not.toContain("bad.png");
    expect(out).toContain('src="data:image/gif;base64,R0lG"');
  });

  it("makes data: URLs from responses", async () => {
    expect(await dataUrl(new Response("hi", { headers: { "content-type": "text/plain; charset=utf-8" } }))).toBe("data:text/plain;base64,aGk=");
  });

  it("reads Server-Sent Events split across chunks", async () => {
    const seen: string[] = [];
    await readEvents(stream([": connected\n\n", 'data: {"type":"a"}\n', "\ndata: line1\r\ndata: line2\r\n\r\n", "data: tail"]), (d) => seen.push(d));
    expect(seen).toEqual(['{"type":"a"}', "line1\nline2"]);
  });

  it("follows events through the transport until aborted", async () => {
    const ctl = new AbortController();
    const seen: string[] = [];
    const paths: string[] = [];
    const transport: Transport = async (path, init) => {
      paths.push(path);
      expect(new Headers(init?.headers).get("accept")).toBe("text/event-stream");
      return new Response(stream(['data: {"type":"message.received"}\n\n']));
    };
    const done = followEvents("/v1/events?mailbox=mb_1", (d) => { seen.push(d); ctl.abort(); }, ctl.signal, transport);
    await done;
    expect(paths).toEqual(["/v1/events?mailbox=mb_1"]);
    expect(seen).toEqual(['{"type":"message.received"}']);
  });
});

describe("shadow styles", () => {
  it("points document selectors at the shadow host", () => {
    const css = shadowCss(":root { --a: 1; }\n@media (x) {\n  :root { --a: 2; }\n}\nbody { margin: 0; }\n.body { x: y; }\nhtml, body { a: b; }");
    expect(css).toContain(":host { --a: 1; }");
    expect(css).toContain("  :host { --a: 2; }");
    expect(css).toContain(":host { margin: 0; }");
    expect(css).toContain(".body { x: y; }");
    expect(css).toContain(":host, :host { a: b; }");
  });
});


describe("every request goes through the transport", () => {
  it("has no bare fetch, and the only WebSocket is the standalone one", async () => {
    const { readdirSync, readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const dir = join(import.meta.dirname, "../src");
    const files = readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((f) => /\.tsx?$/.test(f) && f !== "transport.ts");
    for (const f of files) {
      const code = readFileSync(join(dir, f), "utf8").split("\n").filter((l) => !l.trim().startsWith("//")).join("\n");
      expect(code, f).not.toMatch(/(?<![.\w])fetch\(/);
      expect(code, f).not.toMatch(/(?:href|src)="\/v1\//);
      if (f !== "app.tsx") expect(code, f).not.toMatch(/new WebSocket/);
    }
  });
});
