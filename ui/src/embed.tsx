// The embeddable UI (PLAN §5.1): a gateway's page mounts cloudmail into an element of its own.
//
//   import { mount } from "./cloudmail-ui.js";
//   mount(document.getElementById("mail"), {
//     transport: (path, init) => fetch(`/mail-api${path}`, { ...init, headers: { ...init?.headers, authorization: `Bearer ${token}` } }),
//     basePath: "/mail",
//   });
//
// The UI renders into a shadow root, so its styles and the host's don't mix. Every request it
// makes goes through the transport: operations, message HTML and images (inlined as data: URLs),
// attachments and exports (saved as blobs) and live events (Server-Sent Events read with fetch).
// The one exception is a problem report, if the host turned them on: it goes to SubEtha, encrypted.
// There is no sign-in screen; the host signs people in and the transport carries that.
import { render } from "preact";
import type { ProblemReports } from "@cloudmail/spec";
import { CloudmailError } from "./api.ts";
import { App } from "./app.tsx";
import { configureReports, startProblemReports } from "./problems.ts";
import { startRouting } from "./router.ts";
import { ui } from "./state.ts";
import css from "./style.css?inline";
import { configure, type Transport } from "./transport.ts";
import { registerWebMcp } from "./webmcp.ts";

export type { Transport };

export interface MountOptions {
  /** A fetch the host authorizes: takes a cloudmail path (`/v1/…`) and returns cloudmail's response. */
  transport: Transport;
  /** The host page's path the UI's routes live under, such as `/mail`. The host serves its page for every path under it. */
  basePath?: string;
  /** Offer the operations to an in-page agent through WebMCP. Off unless the host asks. */
  webmcp?: boolean;
  /**
   * Show "Report a problem", which sends to this SubEtha topic once the person agrees. Off unless the
   * host asks; the page's connect-src must then allow https://subetha.us.
   */
  problemReports?: ProblemReports;
}

export interface Mounted { unmount(): void }

/** The stylesheet with document-level selectors pointed at the shadow host. */
export function shadowCss(source: string): string {
  return `:host { display: block; height: 100%; position: relative; }\n${source.replace(/(^|[\s,}])(?::root|html|body)(?=[\s,{])/g, "$1:host")}\n:host .shell, :host .signin { height: 100%; min-height: 0; }`;
}

let mounted: Mounted | null = null;

/** Mount the mail UI into element. One UI per page: a second mount replaces the first. */
export function mount(element: HTMLElement, opts: MountOptions): Mounted {
  if (typeof opts?.transport !== "function") throw new TypeError("mount needs a transport");
  mounted?.unmount();
  const basePath = (opts.basePath ?? "").replace(/\/+$/, "");
  configure({ transport: opts.transport, embedded: true, direct: false, basePath });
  const shadow = element.shadowRoot ?? element.attachShadow({ mode: "open" });
  const style = document.createElement("style");
  style.textContent = shadowCss(css);
  const container = document.createElement("div");
  container.className = "cm-root";
  container.style.height = "100%";
  container.style.outline = "none";
  // Focusable, so a click anywhere in the UI puts keyboard focus in it and its shortcuts work;
  // keys typed elsewhere on the host page are left alone.
  container.tabIndex = -1;
  shadow.replaceChildren(style, container);
  ui.root = shadow;
  ui.host = element;
  const stopRouting = startRouting(shadow, basePath);
  const stopReports = startProblemReports();
  configureReports(opts.problemReports);
  const quiet = (e: PromiseRejectionEvent) => { if (e.reason instanceof CloudmailError) e.preventDefault(); };
  addEventListener("unhandledrejection", quiet);
  if (opts.webmcp) registerWebMcp();
  render(<App />, container);
  const m: Mounted = {
    unmount() {
      render(null, container);
      stopRouting();
      stopReports();
      removeEventListener("unhandledrejection", quiet);
      shadow.replaceChildren();
      if (mounted === m) mounted = null;
    },
  };
  mounted = m;
  return m;
}
