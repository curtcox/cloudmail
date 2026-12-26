// The event sink contract (PLAN §5.1): what an operator-bound EVENTS binding receives. A service
// binding gets `record(batch)`; a queue gets one message per record. Delivery is at least once,
// so receivers deduplicate by `id`. Records never carry message bodies.
import { WEBHOOK_EVENTS, type WebhookEvent } from "./operations.ts";

/** An audit log entry: who did what to which target. */
export interface SinkAuditRecord {
  id: string;
  kind: "audit";
  at: number;
  actor: string;
  credential_id: string | null;
  action: string;
  target: string;
  detail: Record<string, unknown>;
}

/** A mailbox or instance event, the same ones webhooks and SubEtha topics hear about. */
export interface SinkEventRecord {
  id: string;
  kind: "event";
  at: number;
  type: WebhookEvent;
  mailbox: string | null;
  data: Record<string, unknown>;
}

export type SinkRecord = SinkAuditRecord | SinkEventRecord;

/** What a service binding used as the sink implements. */
export interface EventSink {
  record(batch: SinkRecord[]): Promise<void>;
}

/** Event types a sink may receive: the webhook vocabulary. */
export const SINK_EVENT_TYPES = WEBHOOK_EVENTS;
