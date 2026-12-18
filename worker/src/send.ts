// The outbound queue consumer. Filled in by the sending phase.
import type { Svc } from "./db.ts";
import type { OutboundJob } from "./env.ts";

export async function processOutbound(_svc: Svc, _job: OutboundJob, _msg?: Message): Promise<void> {}
