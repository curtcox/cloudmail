import { createApp } from "./app.ts";
import { makeSvc } from "./db.ts";
import type { Env, InboundJob, OutboundJob, TaskJob } from "./env.ts";
import { emailFromCloudflare, handleEmail, processInbound } from "./inbound.ts";
import { runTask } from "./tasks.ts";
import { runCron } from "./cron.ts";

export { HubDO } from "./durable/hub.ts";
export { LimiterDO } from "./durable/limiter.ts";

const app = createApp();

export default {
  fetch: app.fetch,

  async email(message: ForwardableEmailMessage, env: Env, ctx: ExecutionContext) {
    const svc = makeSvc(env, (p) => ctx.waitUntil(p));
    try { await handleEmail(svc, emailFromCloudflare(message)); } finally { ctx.waitUntil(svc.meter.flush(env.DB)); }
  },

  async queue(batch: MessageBatch<unknown>, env: Env, ctx: ExecutionContext) {
    for (const msg of batch.messages) {
      const svc = makeSvc(env, (p) => ctx.waitUntil(p));
      svc.meter.add("workers.requests", 1);
      try {
        const body = msg.body as { kind?: string };
        if (batch.queue.includes("send-events")) await runTask(svc, { kind: "send_event", event: msg.body as Record<string, unknown> });
        else if (body.kind === "inbound") await processInbound(svc, msg.body as InboundJob);
        else if (body.kind === "send") { const { processOutbound } = await import("./send.ts"); await processOutbound(svc, msg.body as OutboundJob, msg); }
        else await runTask(svc, msg.body as TaskJob);
        msg.ack();
      } catch (e) {
        console.error("queue job failed", batch.queue, e);
        msg.retry({ delaySeconds: Math.min(3600, 30 * 2 ** msg.attempts) });
      } finally {
        await svc.meter.flush(env.DB);
      }
    }
  },

  async scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext) {
    const svc = makeSvc(env, (p) => ctx.waitUntil(p));
    try { await runCron(svc, controller.scheduledTime); } finally { ctx.waitUntil(svc.meter.flush(env.DB)); }
  },
} satisfies ExportedHandler<Env>;
