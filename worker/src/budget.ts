// Monthly budget and hard caps (PLAN §9). Filled in by the costs phase.
import type { Svc } from "./db.ts";

export type SpendKind = "send" | "ai" | "function";

export async function assertSpendAllowed(_svc: Svc, _kind: SpendKind, _units = 1): Promise<void> {}
