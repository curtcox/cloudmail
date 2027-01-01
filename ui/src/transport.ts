// Where the UI's requests go. Standalone, that's this origin with the session cookie. Embedded in a
// gateway's page (PLAN §5.1), it's the host's transport: a fetch the host authorizes, usually by
// a header a plain <img>, link or WebSocket couldn't carry. So everything goes through it:
// operations, message HTML and its images, attachments, raw messages, exports and live events.

/** Takes a cloudmail path (`/v1/…`, with any query) and fetch options; returns cloudmail's response. */
export type Transport = (path: string, init?: RequestInit) => Promise<Response>;

interface UiConfig {
  transport: Transport;
  /** Embedded: no sign-in or sign-out, path routing. */
  embedded: boolean;
  /**
   * Whether the browser can reach cloudmail without the transport, as it can standalone: by a link,
   * an <img> or a WebSocket to this origin. If not, all of those go through the transport.
   */
  direct: boolean;
  /** Embedded: the host page's path the UI's routes live under, such as `/mail`. */
  basePath: string;
}

const sameOrigin: Transport = (path, init) => fetch(path, { credentials: "same-origin", ...init });

export const config: UiConfig = { transport: sameOrigin, embedded: false, direct: true, basePath: "" };

export function configure(c: Partial<UiConfig>) {
  Object.assign(config, c);
  config.basePath = config.basePath.replace(/\/+$/, "");
}

type Answered = (method: string, path: string, response: Response | null, error: unknown) => void;
let answered: Answered | null = null;
/** Hear how each request ended: a copy of the response, or null and what was thrown. */
export function onAnswer(f: Answered | null) { answered = f; }

/** Every request the UI makes to cloudmail. */
export const send: Transport = async (path, init) => {
  const method = init?.method ?? "GET";
  try {
    const r = await config.transport(path, init);
    // Only a failure's body is read, for its error code; a copy of a stream would be kept in memory.
    answered?.(method, path, r.ok ? new Response(null, { status: r.status }) : r.clone(), null);
    return r;
  } catch (e) {
    answered?.(method, path, null, e);
    throw e;
  }
};

/** A response body as a data: URL, which a sandboxed srcdoc frame can show without any request. */
export async function dataUrl(res: Response): Promise<string> {
  const type = (res.headers.get("content-type") ?? "application/octet-stream").split(";")[0]!.trim();
  const bytes = new Uint8Array(await res.arrayBuffer());
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:${type};base64,${btoa(s)}`;
}

const PROXIED = /(\ssrc=")(\/v1\/image-proxy\?[^"]*)"/g;

/**
 * Replace the signed image-proxy URLs in sanitized message HTML with data: URLs fetched through
 * the transport. Images that fail to load are dropped, as the proxy would show nothing anyway.
 */
export async function inlineProxiedImages(html: string, transport: Transport, limit = 50): Promise<string> {
  const urls = [...new Set([...html.matchAll(PROXIED)].map((m) => m[2]!))].slice(0, limit);
  const loaded = new Map<string, string>();
  await Promise.all(urls.map(async (u) => {
    try {
      const r = await transport(u.replace(/&amp;/g, "&"));
      if (r.ok && (r.headers.get("content-type") ?? "").startsWith("image/")) loaded.set(u, await dataUrl(r));
    } catch { /* leave it out */ }
  }));
  return html.replace(PROXIED, (_m, pre: string, u: string) => (loaded.has(u) ? `${pre}${loaded.get(u)}"` : ' data-unloaded=""'));
}

/** Fetch through the transport and save the body as a file, the way a download link would. */
export async function download(path: string, filename: string): Promise<void> {
  const r = await send(path);
  if (!r.ok) throw new Error(await errorText(r));
  const url = URL.createObjectURL(await r.blob());
  const a = Object.assign(document.createElement("a"), { href: url, download: filename, rel: "noopener" });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

async function errorText(r: Response): Promise<string> {
  try { return ((await r.json()) as { error?: { message?: string } }).error?.message ?? `HTTP ${r.status}`; } catch { return `HTTP ${r.status}`; }
}

/**
 * Server-Sent Events read with fetch, so they go through the transport. Calls onEvent with each
 * `data:` payload and reconnects with backoff until the signal aborts.
 */
export async function followEvents(path: string, onEvent: (data: string) => void, signal: AbortSignal, transport: Transport = send): Promise<void> {
  let delay = 1000;
  while (!signal.aborted) {
    try {
      const r = await transport(path, { headers: { accept: "text/event-stream" }, signal });
      if (!r.ok || !r.body) throw new Error(`HTTP ${r.status}`);
      delay = 1000;
      await readEvents(r.body, onEvent, signal);
    } catch { /* reconnect */ }
    if (signal.aborted) return;
    await new Promise((res) => setTimeout(res, delay));
    delay = Math.min(delay * 2, 30_000);
  }
}

/** Parse an SSE stream, calling onEvent with each event's data (multi-line data joined by \n). */
export async function readEvents(body: ReadableStream<Uint8Array>, onEvent: (data: string) => void, signal?: AbortSignal): Promise<void> {
  const reader = body.getReader();
  const abort = () => { reader.cancel().catch(() => undefined); };
  signal?.addEventListener("abort", abort, { once: true });
  const decoder = new TextDecoder();
  let buf = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      buf += decoder.decode(value, { stream: true }).replace(/\r\n?/g, "\n");
      let end: number;
      while ((end = buf.indexOf("\n\n")) >= 0) {
        const block = buf.slice(0, end);
        buf = buf.slice(end + 2);
        const data = block.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).replace(/^ /, ""));
        if (data.length) onEvent(data.join("\n"));
      }
    }
  } finally {
    signal?.removeEventListener("abort", abort);
  }
}
