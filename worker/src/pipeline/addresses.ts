import type { Route } from "@cloudmail/spec";
import type { Svc } from "../db.ts";
import { parseJson } from "../util.ts";

export type { Route, RouteType } from "@cloudmail/spec";
export interface AddressRow { id: string; domain_id: string; address: string; routes: string; send_allowed: number; display_name: string; signature: string; enabled: number }

/** True when an address's stored routes JSON delivers to `mailboxId`. */
export const routesToMailbox = (routesJson: string, mailboxId: string): boolean =>
  parseJson<Route[]>(routesJson, []).some((r) => r.type === "mailbox" && r.target === mailboxId);

/** The address that receives mail for `rcpt`: exact, then without +tag, then the domain's catch-all. */
export async function resolveAddress(svc: Svc, rcpt: string): Promise<(AddressRow & { routeList: Route[] }) | null> {
  const r = rcpt.trim().toLowerCase();
  const at = r.lastIndexOf("@");
  if (at < 1) return null;
  const local = r.slice(0, at);
  const domain = r.slice(at + 1);
  const plus = local.indexOf("+");
  const candidates = [r, ...(plus > 0 ? [`${local.slice(0, plus)}@${domain}`] : []), `*@${domain}`];
  const rows = await svc.db.all<AddressRow>(`SELECT * FROM addresses WHERE address IN (${candidates.map(() => "?").join(",")}) AND enabled = 1`, ...candidates);
  for (const c of candidates) {
    const row = rows.find((x) => x.address === c);
    if (row) return { ...row, routeList: parseJson<Route[]>(row.routes, []) };
  }
  return null;
}
