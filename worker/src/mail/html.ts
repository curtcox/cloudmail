// Make an HTML body safe to show (PLAN §6): no scripts, handlers, forms, frames or remote loads;
// remote images are blocked unless asked for, and then go through a signing proxy; cid: images
// become data: URLs. The UI renders the result in a sandboxed iframe with a strict CSP as well.
import { hmacSha256, b64u } from "../util.ts";

export const HTML_CSP = "default-src 'none'; img-src data: 'self'; style-src 'unsafe-inline'; font-src data:; base-uri 'none'; form-action 'none'";

const DROP = ["script", "noscript", "iframe", "frame", "frameset", "object", "embed", "applet", "form", "input", "button", "select", "textarea", "link", "meta", "base", "audio", "video", "source", "track", "template", "portal"];
const URL_ATTRS = ["href", "src", "action", "formaction", "background", "poster", "xlink:href", "srcset", "lowsrc", "dynsrc", "ping", "data"];

export interface SanitizeOptions {
  images: boolean;
  /** contentId (without <>) → data: URL */
  cid: Record<string, string>;
  proxy?: (url: string) => Promise<string>;
}

export interface SanitizeResult { html: string; blockedImages: number }

export async function sanitizeHtml(html: string, opts: SanitizeOptions): Promise<SanitizeResult> {
  // Proxy URLs are signed up front so the rewriter itself can stay synchronous.
  const proxied = new Map<string, string>();
  if (opts.images && opts.proxy) {
    for (const m of html.matchAll(/<img\b[^>]*?\ssrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi)) {
      const url = (m[1] ?? m[2] ?? m[3] ?? "").replace(/&amp;/g, "&");
      if (/^https?:\/\//i.test(url) && !proxied.has(url) && proxied.size < 200) proxied.set(url, await opts.proxy(url));
    }
  }
  let blocked = 0;
  const rewriter = new HTMLRewriter()
    .on(DROP.join(","), { element(e) { e.remove(); } })
    .on("*", {
      element(e) {
        for (const attr of [...e.attributes]) {
          const [name, value] = attr as unknown as [string, string];
          const n = name.toLowerCase();
          if (n.startsWith("on") || (n === "style" && /expression\s*\(|url\s*\(/i.test(value))) { e.removeAttribute(name); continue; }
          if (URL_ATTRS.includes(n) && e.tagName !== "img" && e.tagName !== "a") { e.removeAttribute(name); continue; }
          if (n === "href" && /^\s*(javascript|vbscript|data):/i.test(value)) e.removeAttribute(name);
        }
      },
    })
    .on("a", { element(e) { e.setAttribute("target", "_blank"); e.setAttribute("rel", "noopener noreferrer nofollow"); } })
    .on("img", {
      element(e) {
        const src = e.getAttribute("src") ?? "";
        e.removeAttribute("srcset");
        if (/^cid:/i.test(src)) {
          const url = opts.cid[src.slice(4).replace(/^<|>$/g, "")];
          if (url) e.setAttribute("src", url); else e.removeAttribute("src");
          return;
        }
        if (/^data:image\//i.test(src)) return;
        const p = proxied.get(src);
        if (p) { e.setAttribute("src", p); return; }
        if (src) { blocked++; e.setAttribute("data-blocked-src", src.slice(0, 2000)); e.removeAttribute("src"); if (!e.getAttribute("alt")) e.setAttribute("alt", "[image blocked]"); }
      },
    });
  const out = await rewriter.transform(new Response(html, { headers: { "content-type": "text/html; charset=utf-8" } })).text();
  return { html: out, blockedImages: blocked };
}

/** A signed image-proxy URL: the proxy fetches only URLs this instance signed. */
export async function proxyUrl(secret: string, url: string): Promise<string> {
  const sig = b64u(await hmacSha256(secret, `img:${url}`)).slice(0, 22);
  return `/v1/image-proxy?u=${encodeURIComponent(url)}&s=${sig}`;
}

export async function verifyProxy(secret: string, url: string, sig: string): Promise<boolean> {
  return b64u(await hmacSha256(secret, `img:${url}`)).slice(0, 22) === sig;
}

/** Hosts the image proxy refuses (private and link-local ranges, localhost names). */
export function isPrivateHost(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, "");
  if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal") || h === "0.0.0.0") return true;
  if (/^(127|10)\./.test(h) || /^192\.168\./.test(h) || /^169\.254\./.test(h) || /^172\.(1[6-9]|2\d|3[01])\./.test(h)) return true;
  if (h === "::1" || h.startsWith("fc") || h.startsWith("fd") || h.startsWith("fe80")) return true;
  return false;
}
