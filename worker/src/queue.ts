// Puts work on the instance's queues, metered. The consumers are in index.ts.
import type { Svc } from "./db.ts";
import type { InboundJob, OutboundJob, TaskJob } from "./env.ts";

interface QueueJobs { INBOUND: InboundJob; OUTBOUND: OutboundJob; TASKS: TaskJob }
export type QueueJob = QueueJobs[keyof QueueJobs];
export type JobRunner = (svc: Svc, job: QueueJob, delaySeconds: number) => Promise<void>;

let runInstead: JobRunner | null = null;

/** For tests: hand each job to `runner` instead of its queue. */
export function interceptJobs(runner: JobRunner | null): void { runInstead = runner; }

export async function enqueue<Q extends keyof QueueJobs>(svc: Svc, queue: Q, job: QueueJobs[Q], delaySeconds = 0): Promise<void> {
  if (runInstead) return runInstead(svc, job, delaySeconds);
  svc.meter.add("queues.operations", 3);
  await (svc.env[queue] as Queue<QueueJobs[Q]>).send(job, { delaySeconds });
}
