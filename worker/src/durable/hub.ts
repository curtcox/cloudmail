// One HubDO per mailbox pushes live events to open UIs (WebSocket, hibernating) and to agents
// following /v1/events (Server-Sent Events).
import { DurableObject } from "cloudflare:workers";
import type { Env } from "../env.ts";
import type { Svc } from "../db.ts";
import { toApiError } from "../errors.ts";
import { checkOwnCaller, ownCallerKey } from "./own-callers.ts";

/** Carries ownCallerKey(). Cloudflare redacts a header whose name contains "key" from its logs. */
const CALLER = "x-caller-key";

interface HubEvent { type: string; mailbox: string; [k: string]: unknown }

export class HubDO extends DurableObject<Env> {
  private sse = new Set<WritableStreamDefaultWriter<Uint8Array>>();

  override async fetch(req: Request): Promise<Response> {
    try {
      await checkOwnCaller(this.env, req.headers.get(CALLER));
    } catch (e) {
      const err = toApiError(e);
      return Response.json(err.toJSON(), { status: err.status });
    }
    const url = new URL(req.url);
    if (url.pathname === "/broadcast") {
      const event = await req.text();
      for (const ws of this.ctx.getWebSockets()) { try { ws.send(event); } catch { /* closed */ } }
      const line = new TextEncoder().encode(`data: ${event}\n\n`);
      for (const w of [...this.sse]) w.write(line).catch(() => this.sse.delete(w));
      return new Response("ok");
    }
    if (url.pathname === "/ws") {
      if (req.headers.get("upgrade") !== "websocket") return new Response("expected websocket", { status: 426 });
      const pair = new WebSocketPair();
      this.ctx.acceptWebSocket(pair[1]);
      pair[1].send(JSON.stringify({ type: "hello" }));
      return new Response(null, { status: 101, webSocket: pair[0] });
    }
    if (url.pathname === "/sse") {
      const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
      const w = writable.getWriter();
      this.sse.add(w);
      w.write(new TextEncoder().encode(`: connected\n\n`)).catch(() => this.sse.delete(w));
      return new Response(readable, { headers: { "content-type": "text/event-stream", "cache-control": "no-store" } });
    }
    return new Response("not found", { status: 404 });
  }

  override async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer) {
    if (message === "ping") ws.send("pong");
  }

  override async webSocketClose(ws: WebSocket, code: number) {
    try { ws.close(code, "closing"); } catch { /* already closed */ }
  }
}

/** Call a mailbox's hub as this Worker. */
export async function hubFetch(env: Env, mailboxId: string, path: "/broadcast" | "/ws" | "/sse", init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set(CALLER, (await ownCallerKey(env)) ?? "");
  return await env.HUB.get(env.HUB.idFromName(mailboxId)).fetch(`https://hub${path}`, { ...init, headers });
}

/** Tell open UIs and event followers about a change. Never fails the caller. */
export function notify(svc: Svc, event: HubEvent) {
  svc.meter.add("do.requests", 1);
  svc.waitUntil(hubFetch(svc.env, event.mailbox, "/broadcast", { method: "POST", body: JSON.stringify({ ...event, at: Date.now() }) }).catch(() => undefined));
}
