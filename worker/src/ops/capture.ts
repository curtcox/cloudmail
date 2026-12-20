// Capture instances (PLAN §2.1): a deployed instance outside production with EMAIL_PROVIDER=capture
// takes injected inbound mail and shows what it would have sent, through admin operations, so a
// staging instance needs no mail DNS. Production and sending instances refuse them.
import { audit } from "../audit.ts";
import { r2Get } from "../db.ts";
import { isProduction } from "../env.ts";
import { ApiError } from "../errors.ts";
import { handleEmail } from "../inbound.ts";
import { emailProviderName, isCaptureInstance } from "../providers/email.ts";
import type { Handlers, OpCtx } from "./types.ts";

function requireCapture(ctx: OpCtx) {
  if (isCaptureInstance(ctx.env)) return;
  throw new ApiError("not_configured", isProduction(ctx.env)
    ? "production instances send real mail; capture operations are for staging and test instances"
    : `this instance sends mail through ${emailProviderName(ctx.env)}; capture operations need EMAIL_PROVIDER=capture`, { reason: "not_capture_instance" });
}

export const captureHandlers: Handlers = {
  async inject_message(ctx, input: { to: string; from: string; raw: string }) {
    requireCapture(ctx);
    let rejected: string | null = null;
    const forwarded: string[] = [];
    const outcome = await handleEmail(ctx, {
      from: input.from, to: input.to, raw: input.raw, rawSize: new TextEncoder().encode(input.raw).byteLength, headers: new Headers(),
      setReject: (r) => { rejected = r; }, forward: async (rcpt) => { forwarded.push(rcpt); },
    });
    await audit(ctx, ctx.principal, "capture.inject", input.to, { from: input.from, outcome: outcome.action });
    return { ...outcome, rejected, would_forward: forwarded };
  },

  async list_captured(ctx, input: { cursor?: string; limit?: number }) {
    requireCapture(ctx);
    ctx.meter.add("r2.class_a", 1);
    const list = await ctx.env.MAIL.list({ prefix: "capture/", limit: input.limit ?? 50, ...(input.cursor ? { cursor: input.cursor } : {}), include: ["customMetadata"] } as R2ListOptions);
    const captured = list.objects.map((o) => ({ id: o.key.slice("capture/".length).replace(/\.eml$/, ""), size: o.size, captured_at: +o.uploaded, ...(o.customMetadata ?? {}) }));
    return { captured: captured.sort((a, b) => b.captured_at - a.captured_at), next_cursor: list.truncated ? list.cursor : null };
  },

  async get_captured(ctx, input: { id: string }) {
    requireCapture(ctx);
    if (!/^[\w-]+$/.test(input.id)) throw new ApiError("not_found", "no such captured message");
    const obj = await r2Get(ctx, `capture/${input.id}.eml`);
    if (!obj) throw new ApiError("not_found", "no such captured message");
    return new Response(obj.body, { headers: { "content-type": "message/rfc822", "content-disposition": `attachment; filename="${input.id}.eml"`, "cache-control": "no-store" } });
  },
};
