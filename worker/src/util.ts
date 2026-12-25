const B32 = "abcdefghijklmnopqrstuvwxyz234567";

/** A random id with a type prefix, e.g. newId("m") → "m_k3j…". */
export function newId(prefix: string, bytes = 10): string {
  const b = crypto.getRandomValues(new Uint8Array(bytes));
  return `${prefix}_${Array.from(b, (x) => B32[x % 32]).join("")}`;
}

export function randomSecret(bytes = 24): string {
  return b64u(crypto.getRandomValues(new Uint8Array(bytes)));
}

export function b64u(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export async function sha256Hex(data: string | ArrayBuffer | Uint8Array): Promise<string> {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data instanceof Uint8Array ? data : new Uint8Array(data);
  const h = await crypto.subtle.digest("SHA-256", bytes as BufferSource);
  return Array.from(new Uint8Array(h), (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function hmacSha256(key: string | Uint8Array, data: string): Promise<Uint8Array> {
  const k = await crypto.subtle.importKey("raw", (typeof key === "string" ? new TextEncoder().encode(key) : key) as BufferSource, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(data) as BufferSource));
}

/** Constant-time string comparison. */
export function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

export function parseJson<T>(s: string | null | undefined, fallback: T): T {
  if (s === null || s === undefined || s === "") return fallback;
  try { return JSON.parse(s) as T; } catch { return fallback; }
}

/** Milliseconds, for arithmetic on epoch times. */
export const HOUR = 3_600_000;
export const DAY = 24 * HOUR;

export const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);
export const monthOf = (ms: number) => new Date(ms).toISOString().slice(0, 7);

/** Lower-cased bare address from "Name <a@b>" or "a@b". */
export function bareAddress(s: string): string {
  const m = /<([^>]+)>/.exec(s);
  return (m ? m[1]! : s).trim().toLowerCase();
}

export function domainOf(addr: string): string {
  return addr.slice(addr.lastIndexOf("@") + 1).toLowerCase();
}

/** Strip Re:/Fwd: prefixes and normalize whitespace for thread matching. */
export function normalizeSubject(s: string): string {
  let t = s.trim();
  for (;;) {
    const n = t.replace(/^\s*(re|fw|fwd|aw|sv|antw|r)\s*(\[\d+\])?\s*:\s*/i, "");
    if (n === t) break;
    t = n;
  }
  return t.replace(/\s+/g, " ").toLowerCase().slice(0, 300);
}

export function chunk<T>(xs: T[], n: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n));
  return out;
}
