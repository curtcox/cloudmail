// The other bindings the Worker uses: R2, Queues, Durable Objects and the Worker Loader, each with
// the part of its API that worker/src calls.
import type { WorkerLoader } from "../../../worker/src/env.ts";
import type { Host, StoredObject } from "../contract.ts";

const bytesOf = (body: string | ArrayBuffer | Uint8Array): Uint8Array =>
  typeof body === "string" ? new TextEncoder().encode(body) : body instanceof Uint8Array ? body.slice() : new Uint8Array(body.slice(0));

export class LocalR2 {
  readonly #objects: Map<string, StoredObject>;
  readonly #storage: Host["storage"];
  constructor(objects: Map<string, StoredObject>, storage: Host["storage"]) { this.#objects = objects; this.#storage = storage; }

  async put(key: string, body: string | ArrayBuffer | Uint8Array, opts: { httpMetadata?: { contentType?: string }; customMetadata?: Record<string, string> } = {}) {
    const object: StoredObject = { body: bytesOf(body), contentType: opts.httpMetadata?.contentType ?? null, custom: opts.customMetadata ?? {}, uploaded: Date.now() };
    this.#objects.set(key, object);
    this.#storage?.putObject(key, object);
    return this.#head(key, object);
  }

  async get(key: string) {
    const o = this.#objects.get(key);
    if (!o) return null;
    const body = () => new Response(o.body);
    return { ...this.#head(key, o), get body() { return body().body; }, text: () => body().text(), json: () => body().json(), arrayBuffer: () => body().arrayBuffer() };
  }

  async delete(keys: string | string[]) {
    for (const key of [keys].flat()) { this.#objects.delete(key); this.#storage?.deleteObject(key); }
  }

  async list({ prefix = "", limit = 1000 }: { prefix?: string; limit?: number } = {}) {
    const keys = [...this.#objects.keys()].filter((k) => k.startsWith(prefix)).sort();
    return { objects: keys.slice(0, limit).map((k) => this.#head(k, this.#objects.get(k)!)), truncated: keys.length > limit, delimitedPrefixes: [] };
  }

  #head(key: string, o: StoredObject) {
    return { key, size: o.body.byteLength, uploaded: new Date(o.uploaded), httpMetadata: o.contentType ? { contentType: o.contentType } : {}, customMetadata: o.custom };
  }
}

export interface Waiting { queue: string; body: unknown; due: number; attempts: number }
type Consumer = (batch: MessageBatch) => Promise<void>;

const MAX_ATTEMPTS = 8;

/** Queues on timers: a message is delivered when it is due, and again with a delay if it is retried. */
export class LocalQueues {
  readonly waiting = new Set<Waiting>();
  readonly #consume: Consumer;
  constructor(consume: Consumer) { this.#consume = consume; }

  producer(queue: string) {
    const send = async (body: unknown, opts: { delaySeconds?: number } = {}) => { this.add({ queue, body: structuredClone(body), due: Date.now() + (opts.delaySeconds ?? 0) * 1000, attempts: 0 }); };
    return { send, sendBatch: async (batch: { body: unknown }[]) => { for (const m of batch) await send(m.body); } };
  }

  add(w: Waiting) {
    this.waiting.add(w);
    setTimeout(() => void this.#deliver(w), Math.max(0, w.due - Date.now()));
  }

  async #deliver(w: Waiting) {
    let retryAfter: number | null = null;
    const message = { id: crypto.randomUUID(), timestamp: new Date(), body: w.body, attempts: w.attempts + 1, ack() {}, retry: (o?: { delaySeconds?: number }) => { retryAfter = o?.delaySeconds ?? 1; } };
    await this.#consume({ queue: w.queue, messages: [message], ackAll() {}, retryAll() {} } as unknown as MessageBatch);
    this.waiting.delete(w);
    if (retryAfter !== null && message.attempts < MAX_ATTEMPTS) this.add({ ...w, due: Date.now() + retryAfter * 1000, attempts: message.attempts });
  }
}

type DurableClass = new (ctx: never, env: never) => object;

/** One live object per name. Its storage is the only part that is saved. */
export class LocalDurableObjects {
  readonly storage: Map<string, unknown>;
  readonly #live = new Map<string, object>();
  readonly #make: (ctx: unknown) => object;
  constructor(Class: DurableClass, env: () => unknown, storage: Map<string, unknown> = new Map()) {
    this.storage = storage;
    this.#make = (ctx) => new Class(ctx as never, env() as never);
  }

  idFromName(name: string) { return { name, toString: () => name }; }

  get(id: { name: string }) {
    let object = this.#live.get(id.name);
    if (!object) {
      const at = (key: string) => `${id.name}\n${key}`;
      object = this.#make({
        id, getWebSockets: () => [],
        storage: { get: async (k: string) => structuredClone(this.storage.get(at(k))), put: async (k: string, v: unknown) => { this.storage.set(at(k), structuredClone(v)); } },
      });
      this.#live.set(id.name, object);
    }
    const target = object as Record<string, unknown>;
    return new Proxy(target, {
      get(o, name) {
        const member = o[name as string];
        if (typeof member !== "function") return undefined;
        if (name === "fetch") return (input: string, init?: RequestInit) => member.call(o, new Request(input, init));
        return member.bind(o);
      },
    });
  }
}

/** The Worker Loader: a function's isolate is a sandboxed frame's worker, which the page runs. */
export function localLoader(host: Host): WorkerLoader {
  return {
    get: (_id, getCode) => ({
      getEntrypoint: () => ({
        async fetch(_url: string, init: { body: string }) {
          const { modules } = await getCode();
          const reply = await host.runSandboxed({ harness: modules["harness.js"] as string, user: modules["user.js"] as string }, init.body);
          return new Response(reply, { headers: { "content-type": "application/json" } });
        },
      }) as unknown as Fetcher,
    }),
  };
}
