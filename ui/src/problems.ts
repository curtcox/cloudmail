// "Report a problem" (docs/security.md): what the UI did and what failed, kept in memory and sent
// to the operator's SubEtha topic only when the person reads the report and presses Send. Nothing
// here may hold mail: steps have fixed names, requests are recorded by their operation's path
// template, views without their ids or search, and errors without any text that could quote data.
import { effect, signal } from "@preact/signals";
import { CloudmailError, ERRORS, OPERATIONS, parseProblemReports, REPORTS_ORIGIN, SPEC_VERSION } from "@cloudmail/spec";
import { offerReport, openReportDialog, Reporter } from "../vendor/subetha/reports.js";
import { ADMIN_TABS, route, type Route } from "./router.ts";
import { composeState, me } from "./state.ts";
import { config, onAnswer } from "./transport.ts";

/** Is there somewhere to send reports? The buttons show only when there is. */
export const reporting = signal(false);

const dialog = { readers: "the people who run this mail service", days: 30 };

/** The view's name only: a mail route also holds a search or a conversation's id. */
export function viewName(r: Route): string {
  return r.view === "admin" ? `admin/${ADMIN_TABS.some(([tab]) => tab === r.tab) ? r.tab : "other"}` : r.view;
}

const reporter = new Reporter({ app: "cloudmail", version: SPEC_VERSION, relay: REPORTS_ORIGIN, page: () => `/${me.value ? viewName(route.value) : "signed-out"}` });

/** Set where reports go, from the instance's configuration or the host page. Off unless all of it is right. */
export function configureReports(value: unknown): void {
  const settings = parseProblemReports(value);
  if (settings) dialog.days = settings.days;
  reporter.configure({ topic: settings?.topic ?? null, key: settings?.key ?? null });
  reporting.value = reporter.enabled;
}

export const openReport = () => void openReportDialog(reporter, dialog);
/** The report as the dialog would show it now. */
export const currentReport = () => reporter.build().report;

const templates = OPERATIONS.map((o) => ({ method: o.method as string, path: o.path.replace(/\{(\w+)\}/g, ":$1"), re: new RegExp(`^${o.path.replace(/\{\w+\}/g, "[^/]+")}$`) }))
  .sort((a, b) => a.path.split(":").length - b.path.split(":").length);
const OTHER_PATHS = ["/v1/events", "/v1/image-proxy", "/auth/config", "/auth/local", "/auth/signout"];

/** A request's path without the ids, addresses and names in it, or anything after its "?". */
export function pathTemplate(method: string, address: string): string {
  const path = address.split("?")[0]!;
  return templates.find((t) => t.method === method && t.re.test(path))?.path ?? OTHER_PATHS.find((p) => p === path) ?? "/other";
}

// Engines' own wordings, which name code. Any other message may quote what was being read or typed:
// JSON.parse, for one, repeats the text it couldn't parse.
const SAFE_MESSAGES = [
  /^Cannot (?:read|set) properties of (?:undefined|null)(?: \((?:reading|setting) '[\w$]{1,40}'\))?$/,
  /^[\w$.()]{1,80} is (?:not (?:a function|defined|iterable|a constructor)|undefined|null)$/,
  /^(?:undefined|null) is not an object \(evaluating '[\w$.()]{1,80}'\)$/,
  /^can't access property "[\w$]{1,40}", [\w$.()]{1,80} is (?:undefined|null)$/,
  /^(?:Maximum call stack size exceeded\.?|too much recursion|Failed to fetch|Load failed|NetworkError when attempting to fetch resource\.)$/,
];
const FRAME = /^\s*(?:at (?:(?:async |new )*([\w$.<>]+)(?: \[as [\w$]+\])? \()?|([\w$.<>/]*)@)\S*?([\w.-]+\.(?:m?js|tsx?))(?:\?[^\s:)]*)?:(\d+):(\d+)\)?$/;

/** What may be kept of an error: its kind, a wording known to hold no data, and where in the code it was. */
export function safeError(e: unknown): { name: string; message: string; stack: string } {
  const { name, message, stack } = (typeof e === "object" && e ? e : {}) as { name?: unknown; message?: unknown; stack?: unknown };
  const text = typeof message === "string" ? message : "", trace = typeof stack === "string" ? stack : "";
  // Chrome's stack starts with "Name: message", and a message may itself hold lines shaped like frames.
  const at = trace.indexOf(text), headed = /^(?:[\w$.]+: )?$/.test(trace.slice(0, Math.max(at, 0)));
  const frames = trace.slice(at >= 0 && headed ? at + text.length : 0).split("\n").flatMap((line) => {
    const m = FRAME.exec(line);
    return m ? [`at ${m[1] || m[2] || "(anonymous)"} (${m[3]}:${m[4]}:${m[5]})`] : [];
  });
  return {
    name: typeof name === "string" && /^[A-Z]\w{0,40}$/.test(name) ? name : "Error",
    message: SAFE_MESSAGES.some((re) => re.test(text)) ? text : "(message left out: it may quote mail)",
    stack: frames.join("\n"),
  };
}

/** Is this error from the mail UI? Standalone every one is; embedded, the host page has errors of its own. */
const isOurs = (e: unknown) => !config.embedded || String((e as { stack?: unknown } | null)?.stack ?? "").includes(import.meta.url);

function failed(e: unknown): void {
  // An operation's refusal was recorded with its request, and its message can name addresses.
  if (e instanceof CloudmailError || (e as { name?: unknown } | null)?.name === "AbortError" || !isOurs(e)) return;
  reporter.error(safeError(e));
  offerReport(reporter, dialog);
}

/** Record how a request ended, and offer a report when it was the service that failed. */
async function answered(method: string, address: string, r: Response | null, error: unknown): Promise<void> {
  if ((error as { name?: unknown } | null)?.name === "AbortError") return;
  const path = pathTemplate(method, address);
  let code: string | null = r ? null : "no_answer";
  if (r && !r.ok) {
    const said = ((await r.json().catch(() => null)) as { error?: { code?: unknown } } | null)?.error?.code;
    code = typeof said === "string" && Object.hasOwn(ERRORS, said) ? said : null;
  }
  reporter.request({ method, url: path, code, ...(r ? { status: r.status } : {}) });
  // Live events reconnect by themselves, and a remote image that won't load is the sender's affair.
  const background = path === "/v1/events" || path === "/v1/image-proxy";
  if (!background && (!r || r.status >= 500) && code !== "not_configured") offerReport(reporter, dialog);
}

/** Start recording. Returns how to stop. */
export function startProblemReports(): () => void {
  const onError = (e: ErrorEvent) => { if (e.error) failed(e.error); };
  const onRejection = (e: PromiseRejectionEvent) => failed(e.reason);
  addEventListener("error", onError);
  addEventListener("unhandledrejection", onRejection);
  onAnswer((method, path, r, error) => void answered(method, path, r, error));
  const stops = [
    effect(() => { const r = route.value; reporter.step("view", { view: viewName(r), ...(r.view === "mail" ? { conversation: !!r.thread, search: !!r.q } : {}) }); }),
    effect(() => { if (composeState.value) reporter.step("compose", { reply: !!composeState.value.in_reply_to, forward: !!composeState.value.forward_of }); }),
    effect(() => { if (me.value) reporter.step("signed in", { role: me.value.role }); }),
  ];
  return () => {
    removeEventListener("error", onError);
    removeEventListener("unhandledrejection", onRejection);
    onAnswer(null);
    for (const stop of stops) stop();
    configureReports(null);
  };
}
