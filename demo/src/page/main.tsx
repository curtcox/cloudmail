// The demo page: cloudmail's own UI on a cloudmail instance that runs in this tab, plus the panel
// that plays everyone outside it.
import { render } from "preact";
import { CloudmailError } from "../../../ui/src/api.ts";
import { App } from "../../../ui/src/app.tsx";
import { lastList, startRouting } from "../../../ui/src/router.ts";
import { composeState, labels, mailboxes, me } from "../../../ui/src/state.ts";
import { configure } from "../../../ui/src/transport.ts";
import { registerWebMcp } from "../../../ui/src/webmcp.ts";
import "../../../ui/src/style.css";
import "./demo.css";
import { HTMLRewriter } from "./htmlrewriter.ts";
import { Demo } from "./panel.tsx";
import { startSandbox } from "./sandbox.ts";
import { instance, kept, panelOpen, signingIn, signIns } from "./state.ts";
import { openStorage } from "./storage.ts";

const PANEL_KEY = "cloudmail-demo-panel";
const app = document.getElementById("app")!;

// call() has already shown an operation's error as a toast; don't report it twice.
addEventListener("unhandledrejection", (e) => { if (e.reason instanceof CloudmailError) e.preventDefault(); });

/** Show cloudmail as the person signed in now, as a fresh page load would. */
function showApp() {
  signIns.value++;
  render(null, app);
  me.value = null; mailboxes.value = []; labels.value = []; composeState.value = null;
  lastList.value = { mailbox: "all", q: "" };
  location.hash = "";
  render(<App />, app);
}

const remembered = () => { try { return localStorage.getItem(PANEL_KEY); } catch { return null; } };

async function start() {
  panelOpen.value = (remembered() ?? (matchMedia("(min-width: 1280px)").matches ? "open" : "")) === "open";
  panelOpen.subscribe((open) => {
    document.body.classList.toggle("panel-open", open);
    try { localStorage.setItem(PANEL_KEY, open ? "open" : "closed"); } catch { /* not kept */ }
  });
  render(<Demo onSignedIn={showApp} />, document.getElementById("demo")!);

  Object.assign(globalThis, { HTMLRewriter });
  const progress = document.getElementById("progress") as HTMLProgressElement;
  const [{ startInstance }, storage] = await Promise.all([import("demo:instance"), openStorage()]);
  kept.value = storage !== null;
  const demo = await startInstance({ runSandboxed: startSandbox(), storage }, (done, total) => { progress.max = total; progress.value = done; });
  addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") void demo.save(); });

  // The real link leaves for devicebasedauth.org; here a dialog plays its part.
  document.addEventListener("click", (e) => {
    if (!(e.target as Element).closest?.('a[href^="/auth/signin"]')) return;
    e.preventDefault();
    signingIn.value = true;
  }, true);

  configure({ transport: demo.transport, direct: false });
  startRouting(document, null);
  app.replaceChildren();
  render(<App />, app);
  registerWebMcp();
  instance.value = demo;
}

start().catch((e: unknown) => {
  console.error(e);
  app.textContent = `The demo couldn't start in this browser: ${e instanceof Error ? e.message : String(e)}`;
  app.classList.add("starting");
});
