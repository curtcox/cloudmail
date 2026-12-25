import { env } from "cloudflare:test";
import { afterEach, describe, expect, it } from "vitest";
import { makeSvc } from "../src/db.ts";
import { enqueue, interceptJobs } from "../src/queue.ts";
import { runInline } from "./inline-queues.ts";

describe("enqueue", () => {
  afterEach(() => interceptJobs(runInline));

  it("sends to the named queue with its delay, and meters it", async () => {
    interceptJobs(null);
    const sent: unknown[] = [];
    const queue = (name: string) => ({ async send(job: unknown, options: unknown) { sent.push([name, job, options]); } });
    const svc = makeSvc({ ...env, INBOUND: queue("INBOUND"), OUTBOUND: queue("OUTBOUND"), TASKS: queue("TASKS") } as never, () => {});
    await enqueue(svc, "OUTBOUND", { kind: "send", outboxId: "ob_1" }, 10);
    await enqueue(svc, "TASKS", { kind: "mirror", mirrorId: "mi_1", messageId: "m_1" });
    expect(sent).toEqual([
      ["OUTBOUND", { kind: "send", outboxId: "ob_1" }, { delaySeconds: 10 }],
      ["TASKS", { kind: "mirror", mirrorId: "mi_1", messageId: "m_1" }, { delaySeconds: 0 }],
    ]);
    expect(svc.meter.get("queues.operations")).toBe(6);
  });
});
