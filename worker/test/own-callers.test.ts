import { runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { HubDO, hubFetch } from "../src/durable/hub.ts";
import { LimiterDO, limiter } from "../src/durable/limiter.ts";
import { ownCallerKey } from "../src/durable/own-callers.ts";
import type { Env } from "../src/env.ts";
import { testEnv } from "./helpers.ts";

const KEY = "k".repeat(43);
const withEnv = (e: Partial<Env>): Env => ({ ...testEnv, ...e });
let n = 0;

/** Runs `fn` with an object whose own environment is `its`, and a caller's environment bound to that object. */
async function meet<T>(Class: typeof HubDO | typeof LimiterDO, its: Partial<Env>, fn: (object: any, caller: (e: Partial<Env>) => Env) => Promise<T>): Promise<T> {
  const real = Class === HubDO ? testEnv.HUB : testEnv.LIMITER;
  return await runInDurableObject(real.get(real.idFromName(`own-callers-${++n}`)), async (_, state) => {
    const object = new Class(state, withEnv(its)) as any;
    const binding = { idFromName: (name: string) => name, get: () => ({ fetch: (url: string, init: RequestInit) => object.fetch(new Request(url, init)), take: object.take?.bind(object), refund: object.refund?.bind(object), peek: object.peek?.bind(object) }) } as never;
    return await fn(object, (e) => withEnv({ ...e, HUB: binding, LIMITER: binding }));
  });
}

describe("Durable Objects of an instance with a front key", () => {
  it("answer the instance's own Worker", async () => {
    await meet(LimiterDO, { FRONT_KEY: KEY }, async (_, caller) => {
      const own = limiter(caller({ FRONT_KEY: KEY }), "x");
      expect(await own.take(5, 5, 2)).toMatchObject({ ok: true, minute: 2 });
      await own.refund(1);
      expect(await own.peek()).toMatchObject({ minute: 1, day: 1 });
    });
    await meet(HubDO, { FRONT_KEY: KEY }, async (_, caller) => {
      expect((await hubFetch(caller({ FRONT_KEY: KEY }), "x", "/broadcast", { method: "POST", body: "{}" })).status).toBe(200);
    });
  });

  it("refuse every other caller, on every method, and change nothing", async () => {
    const strangers = [undefined, "", 7, KEY, `${(await ownCallerKey(withEnv({ FRONT_KEY: KEY })))!.slice(1)}x`];
    // Every method the class has, so that a new one that forgets to check fails here.
    const methods = Object.getOwnPropertyNames(LimiterDO.prototype).filter((m) => m !== "constructor");
    expect(methods).toContain("take");
    await meet(LimiterDO, { FRONT_KEY: KEY }, async (object, caller) => {
      for (const m of methods) for (const s of strangers) await expect(object[m](s, 1, 1, 1), `${m} for ${s}`).rejects.toMatchObject({ code: "unauthorized" });
      expect(await limiter(caller({ FRONT_KEY: KEY }), "x").peek()).toEqual({ minute: 0, day: 0 });
    });
    await meet(HubDO, { FRONT_KEY: KEY }, async (object, caller) => {
      for (const path of ["/broadcast", "/ws", "/sse", "/"]) {
        for (const s of strangers) expect((await object.fetch(new Request(`https://hub${path}`, { method: "POST", body: "{}", headers: s === undefined ? {} : { "x-caller-key": String(s) } }))).status).toBe(401);
      }
      // A caller's own header is never passed on in place of the Worker's.
      expect((await hubFetch(caller({}), "x", "/sse", { headers: { "x-caller-key": "mine" } })).status).toBe(401);
    });
  });

  it("refuse everyone while a required key is missing, or is too short to be random", async () => {
    for (const its of [{ FRONT_KEY_REQUIRED: "true" }, { FRONT_KEY: "short" }]) {
      await meet(LimiterDO, its, async (_, caller) => {
        await expect(limiter(caller({ FRONT_KEY: KEY }), "x").take(1, 1, 1)).rejects.toMatchObject({ code: "not_configured" });
      });
      await meet(HubDO, its, async (_, caller) => {
        expect((await hubFetch(caller({ FRONT_KEY: KEY }), "x", "/sse")).status).toBe(503);
      });
    }
  });

  it("are as they were without a key", async () => {
    await meet(LimiterDO, {}, async (_, caller) => { expect(await limiter(caller({}), "x").take(1, 1, 1)).toMatchObject({ ok: true }); });
  });
});
