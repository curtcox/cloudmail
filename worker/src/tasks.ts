// The TASKS queue consumer: webhook deliveries, SubEtha publishes, provider send events, mirrors.
import { providerFetch } from "./providers/http.ts";
import type { Svc } from "./db.ts";
import type { TaskJob } from "./env.ts";
import { isPrivateHost } from "./mail/html.ts";
import { instanceSecret } from "./secrets.ts";
import { getSettings } from "./settings.ts";
import { b64u, hmacSha256, newId } from "./util.ts";

export class RetryableError extends Error {}

async function setIntent(svc: Svc, id: string | undefined, state: "applied" | "failed" | "refused", reason: string | null) {
  if (id) await svc.db.run("UPDATE intents SET state = ?, reason = ?, applied_at = ? WHERE id = ?", state, reason, svc.now, id);
}

/** Standard Webhooks headers (webhook-id, webhook-timestamp, webhook-signature). */
export async function signWebhook(secret: string, body: string, now = Date.now()) {
  const id = newId("msg");
  const ts = Math.floor(now / 1000).toString();
  const key = secret.startsWith("whsec_") ? Uint8Array.from(atob(secret.slice(6)), (c) => c.charCodeAt(0)) : new TextEncoder().encode(secret);
  const sig = btoa(String.fromCharCode(...(await hmacSha256(key, `${id}.${ts}.${body}`))));
  return { "webhook-id": id, "webhook-timestamp": ts, "webhook-signature": `v1,${sig}` };
}

export async function runTask(svc: Svc, job: TaskJob): Promise<void> {
  svc.meter.add("workers.requests", 1);
  switch (job.kind) {
    case "webhook": {
      let url: URL;
      try { url = new URL(job.url); } catch { return setIntent(svc, job.intentId, "refused", "invalid URL"); }
      if (url.protocol !== "https:" || isPrivateHost(url.hostname)) return setIntent(svc, job.intentId, "refused", "webhooks must use https to a public host");
      const headers = { "content-type": "application/json", "user-agent": "cloudmail-webhooks/1", ...(await signWebhook(job.secret ?? `whsec_${b64u(await hmacSha256(await instanceSecret(svc), "webhooks")).replace(/-/g, "+").replace(/_/g, "/")}`, job.body, svc.now)) };
      let ok = false;
      let status = 0;
      try {
        // Redirects are not followed: the destination was checked, and a hop could point anywhere.
        const r = await providerFetch(url.toString(), { method: "POST", headers, body: job.body, redirect: "manual", signal: AbortSignal.timeout(10_000) });
        status = r.status;
        ok = r.ok;
      } catch (e) { status = 0; console.warn("webhook failed", url.host, (e as Error).message); }
      if (job.webhookId) await svc.db.run(ok ? "UPDATE webhooks SET failures = 0 WHERE id = ?" : "UPDATE webhooks SET failures = failures + 1 WHERE id = ?", job.webhookId);
      await setIntent(svc, job.intentId, ok ? "applied" : "failed", ok ? null : `HTTP ${status || "error"}`);
      if (!ok && status >= 500 && svc.env.SYNC_QUEUES !== "1") throw new RetryableError(`webhook ${url.host} answered ${status}`);
      return;
    }
    case "subetha": {
      if (!svc.env.SUBETHA_TOKEN) return setIntent(svc, job.intentId, "refused", "SubEtha is not configured (set the SUBETHA_TOKEN secret)");
      const { publishEnvelope } = await import("./subetha.ts");
      const r = await publishEnvelope(svc, { topic: job.topic.replace(/^\/+/, ""), message: job.message.slice(0, 4000), ...(job.title ? { title: job.title.slice(0, 200) } : {}), ...(job.priority ? { priority: job.priority } : {}), ...(job.click ? { click: job.click } : {}) });
      await setIntent(svc, job.intentId, r.ok ? "applied" : "failed", r.ok ? null : `SubEtha answered ${r.status || "error"}`);
      if (!r.ok && (r.status === 0 || r.status >= 500) && svc.env.SYNC_QUEUES !== "1") throw new RetryableError("subetha publish failed");
      return;
    }
    case "send_event": {
      const { handleSendEvent } = await import("./outbound.ts");
      return handleSendEvent(svc, job.event);
    }
    case "sink": {
      const { deliverToSink } = await import("./sink.ts");
      try { await deliverToSink(svc, job.records); } catch (e) {
        console.error("event sink: delivery failed", (e as Error).message);
        if (svc.env.SYNC_QUEUES !== "1") throw new RetryableError("event sink delivery failed");
      }
      return;
    }
    case "mirror": {
      const { mirrorMessage } = await import("./subetha.ts");
      return mirrorMessage(svc, job.mirrorId, job.messageId);
    }
    default: {
      const _exhaustive: never = job;
      throw new Error(`unknown task kind ${String((_exhaustive as { kind: string }).kind)}`);
    }
  }
}
