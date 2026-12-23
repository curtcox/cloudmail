// Stable, shareable URLs for every view (agents can read them too):
//   #/m/<mailbox|all>/q/<query>   a mail view or search
//   #/m/<mailbox|all>/t/<thread>  a conversation
//   #/drafts  #/outbox  #/approvals  #/rules[/<id>]  #/admin/<tab>
// Embedded in a host page, the same routes are paths under the host's base path
// (`/mail/m/all/q/…`), so the UI doesn't take over the host's fragment.
import { signal } from "@preact/signals";

export type Route =
  | { view: "mail"; mailbox: string; q: string; thread: string | null }
  | { view: "drafts" | "outbox" | "approvals" }
  | { view: "rules"; id: string | null }
  | { view: "admin"; tab: string };

/** The admin views, and what the menu calls them. */
export const ADMIN_TABS: [string, string][] = [["addresses", "Domains & addresses"], ["users", "People"], ["rates", "Rates & limits"], ["costs", "Costs"], ["filters", "Filters"], ["settings", "Settings"], ["audit", "Audit log"]];

export function parse(hash: string): Route {
  const parts = hash.replace(/^#?\/?/, "").split("/").map(decodeURIComponent);
  const [a, b, c, d] = parts;
  if (a === "drafts" || a === "outbox" || a === "approvals") return { view: a };
  if (a === "rules") return { view: "rules", id: b || null };
  if (a === "admin") return { view: "admin", tab: b || "addresses" };
  if (a === "m") return { view: "mail", mailbox: b || "all", q: c === "q" ? d ?? "" : "", thread: c === "t" ? d ?? null : null };
  return { view: "mail", mailbox: "all", q: "", thread: null };
}

function routePath(r: Route): string {
  switch (r.view) {
    case "mail": return `/m/${encodeURIComponent(r.mailbox)}/${r.thread ? `t/${encodeURIComponent(r.thread)}` : `q/${encodeURIComponent(r.q)}`}`;
    case "rules": return r.id ? `/rules/${encodeURIComponent(r.id)}` : "/rules";
    case "admin": return `/admin/${r.tab}`;
    case "drafts":
    case "outbox":
    case "approvals":
      return `/${r.view}`;
  }
}

/** null: hash routes. A string: path routes under that base (empty for the host's root). */
let base: string | null = null;

export function href(r: Route): string {
  return base === null ? `#${routePath(r)}` : `${base}${routePath(r)}`;
}

/** The route for a path under the base, or null when the path is outside it. */
export function parsePath(pathname: string, basePath: string): Route | null {
  if (basePath && pathname !== basePath && !pathname.startsWith(`${basePath}/`)) return null;
  return parse(pathname.slice(basePath.length));
}

const hasWindow = typeof location !== "undefined";
const current = (): Route => (base === null ? parse(hasWindow ? location.hash : "") : parsePath(location.pathname, base) ?? parse(""));
export const route = signal<Route>(hasWindow ? parse(location.hash) : parse(""));

export function go(r: Route) {
  if (base === null) { location.hash = href(r); return; }
  history.pushState(null, "", href(r));
  route.value = r;
}

let stop: (() => void) | null = null;

/**
 * Start following the URL: the fragment standalone, or paths under basePath when embedded. Links
 * the UI renders under the base are handled without a page load. Returns a function that stops.
 */
export function startRouting(root: HTMLElement | ShadowRoot | Document, basePath: string | null): () => void {
  stop?.();
  base = basePath;
  route.value = current();
  const onChange = () => { route.value = current(); };
  const onClick = (e: Event) => {
    const me = e as MouseEvent;
    if (base === null || me.defaultPrevented || me.button !== 0 || me.metaKey || me.ctrlKey || me.shiftKey || me.altKey) return;
    const a = (e.composedPath() as Element[]).find((n) => n instanceof HTMLAnchorElement) as HTMLAnchorElement | undefined;
    if (!a || a.target || a.hasAttribute("download") || a.origin !== location.origin) return;
    const r = parsePath(a.pathname, base);
    if (!r) return;
    e.preventDefault();
    go(r);
  };
  addEventListener(base === null ? "hashchange" : "popstate", onChange);
  root.addEventListener("click", onClick);
  stop = () => { removeEventListener("hashchange", onChange); removeEventListener("popstate", onChange); root.removeEventListener("click", onClick); stop = null; };
  return stop;
}

/** The last mail list the user looked at, so a thread can go back to it. */
export const lastList = signal<{ mailbox: string; q: string }>({ mailbox: "all", q: "" });
