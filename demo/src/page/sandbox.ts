// Runs user functions in a frame of their own origin (public/sandbox.html): no access to this page,
// its storage or the network.
import type { Host } from "../contract.ts";

const START_MS = 5000;

export function startSandbox(): Host["runSandboxed"] {
  const frame = Object.assign(document.createElement("iframe"), { hidden: true, src: "sandbox.html", title: "Function sandbox" });
  frame.setAttribute("sandbox", "allow-scripts");
  const waiting = new Map<number, (reply: string) => void>();
  let ready: () => void;
  const started = new Promise<void>((resolve) => { ready = resolve; setTimeout(resolve, START_MS); });
  addEventListener("message", (e: MessageEvent<{ ready?: true; id?: number; reply?: string }>) => {
    if (e.source !== frame.contentWindow) return;
    if (e.data.ready) return ready();
    waiting.get(e.data.id!)?.(String(e.data.reply));
    waiting.delete(e.data.id!);
  });
  document.body.append(frame);
  let last = 0;
  return async (modules, body) => {
    await started;
    return new Promise((resolve) => {
      waiting.set(++last, resolve);
      // The frame's origin is opaque, so there is no name to address it by.
      frame.contentWindow!.postMessage({ id: last, ...modules, body }, "*");
    });
  };
}
