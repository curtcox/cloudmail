// Hourly maintenance. Later phases add cost snapshots, monitors and retention.
import type { Svc } from "./db.ts";

export async function runCron(svc: Svc, _at: number): Promise<void> {
  await svc.db.run("DELETE FROM signin_states WHERE expires_at < ?", svc.now);
  await svc.db.run("DELETE FROM idempotency WHERE created_at < ?", svc.now - 7 * 86_400_000);
}
