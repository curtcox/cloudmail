// The event sink (PLAN §5.1): audit entries and mailbox events to an operator-bound EVENTS binding,
// a queue or a service binding with record(batch). Records go through the TASKS queue, which
// retries, so delivery is at least once; each has an id for deduplication. No message bodies.
import type { SinkRecord } from "@cloudmail/spec";
import type { Svc } from "./db.ts";
import type { Env } from "./env.ts";
import { enqueue } from "./queue.ts";

function sinkKind(env: Env): "queue" | "service" | null {
  if (!env.EVENTS) return null;
  return env.EVENTS_KIND === "service" ? "service" : env.EVENTS_KIND === "queue" ? "queue" : null;
}

/** Queue records for the sink, if one is bound. Never fails the caller. */
export async function toSink(svc: Svc, records: SinkRecord[]): Promise<void> {
  if (!records.length || !sinkKind(svc.env)) return;
  await enqueue(svc, "TASKS", { kind: "sink", records }).catch((e) => console.error("event sink: enqueue failed", e));
}

/** Hand records to the sink; throws so the TASKS queue retries. */
export async function deliverToSink(svc: Svc, records: SinkRecord[]): Promise<void> {
  const kind = sinkKind(svc.env);
  if (!kind) return;
  if (kind === "queue") {
    svc.meter.add("queues.operations", records.length);
    await (svc.env.EVENTS as Queue<unknown>).sendBatch(records.map((body) => ({ body })));
  } else {
    await (svc.env.EVENTS as { record(batch: SinkRecord[], key?: string): Promise<void> }).record(records, svc.env.EVENTS_KEY);
  }
}
