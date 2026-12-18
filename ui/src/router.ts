// Stable, shareable URLs for every view (agents can read them too):
//   #/m/<mailbox|all>/q/<query>   a mail view or search
//   #/m/<mailbox|all>/t/<thread>  a conversation
//   #/drafts  #/outbox  #/approvals  #/rules[/<id>]  #/admin/<tab>
import { signal } from "@preact/signals";

export type Route =
  | { view: "mail"; mailbox: string; q: string; thread: string | null }
  | { view: "drafts" | "outbox" | "approvals" }
  | { view: "rules"; id: string | null }
  | { view: "admin"; tab: string };

export function parse(hash: string): Route {
  const parts = hash.replace(/^#\/?/, "").split("/").map(decodeURIComponent);
  const [a, b, c, d] = parts;
  if (a === "drafts" || a === "outbox" || a === "approvals") return { view: a };
  if (a === "rules") return { view: "rules", id: b || null };
  if (a === "admin") return { view: "admin", tab: b || "addresses" };
  if (a === "m") return { view: "mail", mailbox: b || "all", q: c === "q" ? d ?? "" : "", thread: c === "t" ? d ?? null : null };
  return { view: "mail", mailbox: "all", q: "", thread: null };
}

export function href(r: Route): string {
  switch (r.view) {
    case "mail": return `#/m/${encodeURIComponent(r.mailbox)}/${r.thread ? `t/${encodeURIComponent(r.thread)}` : `q/${encodeURIComponent(r.q)}`}`;
    case "rules": return r.id ? `#/rules/${encodeURIComponent(r.id)}` : "#/rules";
    case "admin": return `#/admin/${r.tab}`;
    default: return `#/${r.view}`;
  }
}

const hasWindow = typeof location !== "undefined";
export const route = signal<Route>(parse(hasWindow ? location.hash : ""));
if (hasWindow) addEventListener("hashchange", () => { route.value = parse(location.hash); });
export const go = (r: Route) => { location.hash = href(r); };

/** The last mail list the user looked at, so a thread can go back to it. */
export const lastList = signal<{ mailbox: string; q: string }>({ mailbox: "all", q: "" });
