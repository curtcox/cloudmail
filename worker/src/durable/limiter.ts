// Token-style rate limits (PLAN §8): one LimiterDO per bucket ("out:address:a@b"), counting the
// current minute and day. take() is atomic within the object, so concurrent requests can't overshoot.
import { DurableObject } from "cloudflare:workers";
import type { Env } from "../env.ts";
import { DAY } from "../util.ts";
import { checkOwnCaller, ownCallerKey } from "./own-callers.ts";

export interface TakeResult { ok: boolean; minute: number; day: number; retryAfterS: number }

/** Whoever binds the object can call every method here that is not #private, so each one checks its caller's key first. */
export class LimiterDO extends DurableObject<Env> {
  async #counts(now: number) {
    const minute = Math.floor(now / 60_000);
    const day = Math.floor(now / DAY);
    const s = (await this.ctx.storage.get<{ minute: number; m: number; day: number; d: number }>("c")) ?? { minute, m: 0, day, d: 0 };
    if (s.minute !== minute) { s.minute = minute; s.m = 0; }
    if (s.day !== day) { s.day = day; s.d = 0; }
    return s;
  }

  async take(caller: string | undefined, perMinute: number, perDay: number, n = 1, now = Date.now()): Promise<TakeResult> {
    await checkOwnCaller(this.env, caller);
    const s = await this.#counts(now);
    if (s.m + n > perMinute) return { ok: false, minute: s.m, day: s.d, retryAfterS: 60 - Math.floor((now % 60_000) / 1000) };
    if (s.d + n > perDay) return { ok: false, minute: s.m, day: s.d, retryAfterS: Math.ceil((DAY - (now % DAY)) / 1000) };
    s.m += n; s.d += n;
    await this.ctx.storage.put("c", s);
    return { ok: true, minute: s.m, day: s.d, retryAfterS: 0 };
  }

  async refund(caller: string | undefined, n = 1, now = Date.now()) {
    await checkOwnCaller(this.env, caller);
    const s = await this.#counts(now);
    s.m = Math.max(0, s.m - n); s.d = Math.max(0, s.d - n);
    await this.ctx.storage.put("c", s);
  }

  async peek(caller: string | undefined, now = Date.now()): Promise<{ minute: number; day: number }> {
    await checkOwnCaller(this.env, caller);
    const s = await this.#counts(now);
    return { minute: s.m, day: s.d };
  }
}

/** The limiter of one bucket, called as this Worker. */
export function limiter(env: Env, name: string) {
  const stub = env.LIMITER.get(env.LIMITER.idFromName(name)) as unknown as DurableObjectStub<LimiterDO>;
  return {
    take: async (perMinute: number, perDay: number, n: number): Promise<TakeResult> => await stub.take(await ownCallerKey(env), perMinute, perDay, n),
    refund: async (n: number) => { await stub.refund(await ownCallerKey(env), n); },
    peek: async () => await stub.peek(await ownCallerKey(env)),
  };
}
