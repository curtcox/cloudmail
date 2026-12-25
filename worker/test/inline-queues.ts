// Tests run queued work at once, so an API call returns after its effects. Delayed work (undo
// windows) stays put, and a delivery the real queue would retry is only logged.
import { processInbound } from "../src/inbound.ts";
import type { JobRunner } from "../src/queue.ts";
import { processOutbound } from "../src/send.ts";
import { RetryableError, runTask } from "../src/tasks.ts";

export const runInline: JobRunner = async (svc, job, delaySeconds) => {
  if (delaySeconds) return;
  try {
    if (job.kind === "inbound") await processInbound(svc, job);
    else if (job.kind === "send") await processOutbound(svc, job);
    else await runTask(svc, job);
  } catch (e) {
    if (!(e instanceof RetryableError)) throw e;
    console.error("would retry:", e.message);
  }
};
