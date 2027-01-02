// The Front entrypoint (PLAN §5.1): how an operator's gateway calls a fronted instance through a
// service binding. Every call carries the gateway's principal assertion (spec/src/front.ts);
// cloudmail turns it into a principal and runs the operation as it would for its own callers.
import { WorkerEntrypoint } from "cloudflare:workers";
import { OPERATION_BY_NAME, type FrontBinding, type FrontCallOptions, type FrontResult, type Health, type PrincipalAssertion } from "@cloudmail/spec";
import { mailboxesFor } from "./access.ts";
import { createApp } from "./app.ts";
import { checkFrontKey } from "./auth/front-key.ts";
import { isFronted, principalFromAssertion } from "./auth/fronted.ts";
import { withSvc, type Svc } from "./db.ts";
import { hubFetch } from "./durable/hub.ts";
import type { Env } from "./env.ts";
import { health } from "./health.ts";
import { ApiError, toApiError } from "./errors.ts";
import { runOperation } from "./ops/run.ts";
import type { OpCtx } from "./ops/types.ts";
import { imageProxy } from "./routes.ts";

const app = createApp();

const errorBody = (e: unknown) => { const err = toApiError(e); return { status: err.status, error: err.toJSON().error }; };
const errorResponse = (e: unknown) => { const { status, error } = errorBody(e); return new Response(JSON.stringify({ error }), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } }); };

export class Front extends WorkerEntrypoint<Env> implements FrontBinding {
  async #with<T>(key: string | undefined, fn: (svc: Svc) => Promise<T>): Promise<T> {
    return await withSvc(this.env, this.ctx, async (svc) => {
      if (!isFronted(this.env)) throw new ApiError("not_configured", "this instance is not in fronted mode (AUTH_MODE=fronted)");
      checkFrontKey(this.env, key);
      return await fn(svc);
    });
  }

  #operation(name: string) {
    const op = OPERATION_BY_NAME.get(name);
    if (!op) throw new ApiError("not_found", `no operation ${name}; see @cloudmail/spec OPERATIONS`);
    return op;
  }

  /** Run any JSON operation. Errors come back as values, typed by spec/errors.json. */
  async call<T = unknown>(operation: string, input: Record<string, unknown>, principal: PrincipalAssertion, opts: FrontCallOptions & { idempotencyKey?: string } = {}): Promise<FrontResult<T>> {
    try {
      return await this.#with(opts.key, async (svc) => {
        const op = this.#operation(operation);
        if (op.restOnly) throw new ApiError("bad_request", `${operation} is not JSON; use stream()`);
        const p = await principalFromAssertion(svc, principal);
        const result = await runOperation(svc, p, op, { ...input }, { req: null, via: "front", coerce: false, idempotencyKey: opts.idempotencyKey ?? null });
        return { ok: true as const, result: result as T };
      });
    } catch (e) {
      return { ok: false, ...errorBody(e) };
    }
  }

  /** Run an operation whose result is a stream (raw MIME, attachments, sanitized HTML, mbox). */
  async stream(operation: string, input: Record<string, unknown>, principal: PrincipalAssertion, opts: FrontCallOptions = {}): Promise<Response> {
    try {
      return await this.#with(opts.key, async (svc) => {
        const op = this.#operation(operation);
        const p = await principalFromAssertion(svc, principal);
        const result = await runOperation(svc, p, op, { ...input }, { req: null, via: "front", coerce: false });
        return result instanceof Response ? result : Response.json(result, { headers: { "cache-control": "no-store" } });
      });
    } catch (e) {
      return errorResponse(e);
    }
  }

  /** A mailbox's live events as Server-Sent Events (the first readable mailbox if none is named). */
  async events(mailbox: string | null, principal: PrincipalAssertion, opts: FrontCallOptions = {}): Promise<Response> {
    try {
      return await this.#with(opts.key, async (svc) => {
        const p = await principalFromAssertion(svc, principal);
        const mbs = await mailboxesFor({ ...svc, principal: p } as OpCtx, "mail:read");
        const id = mailbox ?? mbs[0]?.id;
        if (!id || !mbs.some((m) => m.id === id)) throw new ApiError("not_found", "no such mailbox");
        return await hubFetch(this.env, id, "/sse");
      });
    } catch (e) {
      return errorResponse(e);
    }
  }

  /** A signed image-proxy fetch, for the URLs get_message_html writes into its HTML. */
  async image(url: string, signature: string, opts: FrontCallOptions = {}): Promise<Response> {
    try { return await this.#with(opts.key, (svc) => imageProxy(svc, url, signature)); } catch (e) { return errorResponse(e); }
  }

  /** The REST surface (/v1/…) for an asserted principal: what an embedded UI's transport calls. */
  async request(request: Request, principal: PrincipalAssertion, opts: FrontCallOptions = {}): Promise<Response> {
    try {
      return await this.#with(opts.key, async (svc) => {
        if (!new URL(request.url).pathname.startsWith("/v1/")) throw new ApiError("not_found", "Front.request serves /v1/ only");
        const p = await principalFromAssertion(svc, principal);
        return app.fetch(request, { ...this.env, FRONT_PRINCIPAL: p }, this.ctx);
      });
    } catch (e) {
      return errorResponse(e);
    }
  }

  async health(): Promise<Health> {
    return health(this.env);
  }
}
