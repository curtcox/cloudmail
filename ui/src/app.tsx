import { useEffect, useLayoutEffect, useState } from "preact/hooks";
import { call, fetchText } from "./api.ts";
import { Admin } from "./views/admin.tsx";
import { Compose } from "./views/compose.tsx";
import { Mail, Drafts, Outbox } from "./views/mail.tsx";
import { Approvals, Rules } from "./views/rules.tsx";
import { configureReports, openReport, reporting } from "./problems.ts";
import { Loading, useLoad } from "./load.tsx";
import { refreshSidebar } from "./sidebar.ts";
import { ADMIN_TABS, go, href, lastList, route } from "./router.ts";
import { authConfig, composeState, isAdmin, labels, listVersion, mailboxes, me, menuOpen, pendingApprovals, showHelp, toast, toasts, ui } from "./state.ts";
import { config, followEvents, send } from "./transport.ts";

/** Shown signed in or not, and only when the operator (or the host page) set where reports go. */
function ReportButton() {
  return reporting.value ? <button class="link report" type="button" aria-label="Report a problem" title="Report a problem" onClick={openReport}><span class="long">Report a problem</span><span class="short" aria-hidden="true">⚑</span></button> : null;
}

function SignIn() {
  const [name, setName] = useState("");
  const cfg = authConfig.value;
  const local = async (e: Event) => {
    e.preventDefault();
    const r = await send("/auth/local", { method: "POST", headers: { "content-type": "application/json", "x-requested-with": "cloudmail" }, body: JSON.stringify({ name }) });
    if (r.ok) location.reload(); else toast((await r.json()).error?.message ?? "sign-in failed", "error");
  };
  return (
    <div class="signin">
      <div class="signin-card">
        <h1><span class="logo" aria-hidden="true" /> cloudmail</h1>
        <p>Email for your own domains, built for people and their agents.</p>
        {cfg?.signin.includes("dba") && <a class="btn primary wide" href="/auth/signin">Sign in with your device</a>}
        {cfg?.signin.includes("dba") && <p class="muted small">Uses <a href={cfg.issuer} target="_blank" rel="noreferrer">devicebasedauth.org</a>: no password, your device holds the key.</p>}
        {cfg?.signin.includes("local") && (
          <form onSubmit={local} class="local-signin">
            <label>Local mode: sign in as <input value={name} onInput={(e) => setName((e.target as HTMLInputElement).value)} placeholder="alice" required autofocus /></label>
            <button class="btn" type="submit">Sign in</button>
          </form>
        )}
        {reporting.value && <p class="small"><ReportButton /></p>}
      </div>
    </div>
  );
}

/** As in style.css: below this there is no room for the side menu beside the page. */
const NARROW = "(max-width: 800px)";

function MenuButton() {
  return <button id="menu" class="menu" type="button" aria-label="Menu" aria-expanded={menuOpen.value} aria-controls="rail" onClick={() => { menuOpen.value = !menuOpen.value; }}>☰</button>;
}

function closeMenu() {
  if (!menuOpen.value) return;
  menuOpen.value = false;
  ui.root.getElementById("menu")?.focus();
}

/** The open menu takes the focus, and closes when the page changes or gets room for both. */
function useMenu() {
  const open = menuOpen.value;
  useEffect(() => { menuOpen.value = false; }, [route.value]);
  // As it is shown, not after: a quick Escape must find the focus here, to give it back.
  useLayoutEffect(() => {
    if (!open) return;
    ui.root.getElementById("rail")?.focus();
    const room = matchMedia(NARROW);
    const close = () => { menuOpen.value = false; };
    room.addEventListener("change", close);
    return () => room.removeEventListener("change", close);
  }, [open]);
}

function Rail() {
  const r = route.value;
  const mb = r.view === "mail" ? r.mailbox : lastList.value.mailbox;
  const q = r.view === "mail" && !r.thread ? r.q : null;
  const views: [string, string][] = [["Inbox", ""], ["Starred", "is:starred"], ["Sent", "in:sent"], ["All mail", "in:anywhere"], ["Spam", "in:spam"], ["Trash", "in:trash"]];
  const unread = mailboxes.value.filter((m) => mb === "all" || m.id === mb).reduce((n, m) => n + m.unread, 0);
  const ls = labels.value.filter((l) => mb === "all" || l.mailbox_id === mb);
  const names = [...new Map(ls.map((l) => [l.name, l])).values()];
  return (
    <nav class={`rail ${menuOpen.value ? "open" : ""}`} id="rail" tabIndex={-1} aria-label="Mail" onClick={(e) => { if ((e.target as Element).closest("a, button")) menuOpen.value = false; }}>
      <button class="btn compose" onClick={() => { composeState.value = {}; }} title="Compose (c)">✎ Compose</button>
      {mailboxes.value.length > 1 && (
        <select class="mbsel" value={mb} onChange={(e) => go({ view: "mail", mailbox: (e.target as HTMLSelectElement).value, q: "", thread: null })} aria-label="Mailbox">
          <option value="all">All mailboxes</option>
          {mailboxes.value.map((m) => <option value={m.id}>{m.name}</option>)}
        </select>
      )}
      <ul>
        {views.map(([label, query]) => (
          <li><a class={q === query ? "active" : ""} href={href({ view: "mail", mailbox: mb, q: query, thread: null })}>{label}{label === "Inbox" && unread > 0 && <span class="count">{unread}</span>}</a></li>
        ))}
        <li><a class={r.view === "drafts" ? "active" : ""} href={href({ view: "drafts" })}>Drafts</a></li>
        <li><a class={r.view === "outbox" ? "active" : ""} href={href({ view: "outbox" })}>Outbox</a></li>
      </ul>
      {names.length > 0 && <h3>Labels</h3>}
      <ul>
        {names.map((l) => {
          const query = `label:"${l.name}"`;
          return <li><a class={q === query ? "active" : ""} href={href({ view: "mail", mailbox: mb, q: query, thread: null })}><span class="dot" style={{ background: l.color || "#8a94a6" }} />{l.name}{l.unread > 0 && <span class="count">{l.unread}</span>}</a></li>;
        })}
      </ul>
      <h3>Automation</h3>
      <ul>
        <li><a class={r.view === "approvals" ? "active" : ""} href={href({ view: "approvals" })}>Approvals{pendingApprovals.value > 0 && <span class="count attention">{pendingApprovals.value}</span>}</a></li>
        <li><a class={r.view === "rules" ? "active" : ""} href={href({ view: "rules", id: null })}>Rules &amp; functions</a></li>
      </ul>
      {isAdmin() && (<><h3>Admin</h3><ul>
        {ADMIN_TABS.map(([tab, label]) => (
          <li><a class={r.view === "admin" && r.tab === tab ? "active" : ""} href={href({ view: "admin", tab })}>{label}</a></li>
        ))}
      </ul></>)}
      <p class="signed-in small muted">Signed in as {me.value?.name}</p>
    </nav>
  );
}

function SearchBar() {
  const r = route.value;
  const current = r.view === "mail" ? r.q : "";
  const [q, setQ] = useState(current);
  useEffect(() => setQ(current), [current]);
  const mb = r.view === "mail" ? r.mailbox : lastList.value.mailbox;
  return (
    <form class="search" role="search" onSubmit={(e) => { e.preventDefault(); go({ view: "mail", mailbox: mb, q, thread: null }); }}>
      <input id="search" type="search" value={q} onInput={(e) => setQ((e.target as HTMLInputElement).value)} placeholder="Search mail — from:, to:, subject:, label:, has:attachment, is:unread, newer_than:7d" aria-label="Search mail" />
    </form>
  );
}

function Toasts() {
  return (
    <div class="toasts" role="status" aria-live="polite">
      {toasts.value.map((t) => (
        <div class={`toast ${t.kind}`} key={t.id}>
          <span>{t.text}</span>
          {t.action && <button class="link" onClick={() => { t.action!.run(); toasts.value = toasts.value.filter((x) => x.id !== t.id); }}>{t.action.label}</button>}
        </div>
      ))}
    </div>
  );
}

const SHORTCUTS: [string, string][] = [["c", "Compose"], ["/", "Search"], ["j / k", "Next / previous conversation"], ["o or Enter", "Open"], ["u", "Back to the list"], ["e", "Archive"], ["#", "Trash"], ["s", "Star"], ["Shift+u", "Mark unread"], ["l", "Label"], ["x", "Select"], ["r / a / f", "Reply / reply all / forward"], ["g i", "Go to inbox"], ["g r", "Go to rules"], ["?", "This help"]];

function Help() {
  if (!showHelp.value) return null;
  return (
    <div class="modal-back" onClick={() => { showHelp.value = false; }}>
      <div class="modal help" role="dialog" aria-label="Keyboard shortcuts" onClick={(e) => e.stopPropagation()}>
        <h2>Keyboard shortcuts</h2>
        <dl>{SHORTCUTS.map(([k, v]) => <><dt><kbd>{k}</kbd></dt><dd>{v}</dd></>)}</dl>
        <button class="btn" onClick={() => { showHelp.value = false; }}>Close</button>
      </div>
    </div>
  );
}

let pendingG = false;
function onKey(e: KeyboardEvent) {
  // composedPath: inside a shadow root (embedded), e.target is the host element, not the input.
  const t = e.composedPath()[0] as HTMLElement;
  if (!(t instanceof Element) || t.closest("input, textarea, select, [contenteditable]") || e.metaKey || e.ctrlKey || e.altKey) return;
  // The report dialog is outside the UI, and keys pressed in it are its own.
  if (e.composedPath().some((n) => n instanceof HTMLElement && n.dataset.subethaReport)) return;
  // Embedded, only keys typed inside the mail UI are its shortcuts.
  if (config.embedded && !e.composedPath().includes(ui.host)) return;
  if (pendingG) {
    pendingG = false;
    if (e.key === "i") go({ view: "mail", mailbox: lastList.value.mailbox, q: "", thread: null });
    if (e.key === "r") go({ view: "rules", id: null });
    if (e.key === "a") go({ view: "approvals" });
    return;
  }
  if (e.key === "g") { pendingG = true; setTimeout(() => { pendingG = false; }, 1200); return; }
  if (e.key === "c") { e.preventDefault(); composeState.value = {}; }
  else if (e.key === "/") { e.preventDefault(); (ui.root.getElementById("search") as HTMLInputElement | null)?.focus(); }
  else if (e.key === "?") showHelp.value = !showHelp.value;
  else if (e.key === "Escape") { showHelp.value = false; closeMenu(); }
  else document.dispatchEvent(new CustomEvent("cm-key", { detail: e.key }));
}

function onLiveEvent(data: string) {
  try {
    const e = JSON.parse(data);
    if (e.type === "hello") return;
    if (e.type === "message.received" && !e.archived) toast("New mail", "info");
    if (e.type === "rule.paused") toast(`A rule was paused: ${e.reason}`, "error", { label: "Open", run: () => go({ view: "rules", id: e.id }) }, 10000);
  } catch { /* ignore */ }
  listVersion.value++;
  void refreshSidebar();
}

/**
 * Live updates, one stream per mailbox the user can read: a WebSocket standalone, or Server-Sent
 * Events read with fetch through the transport when it is the only way to cloudmail (embedded, a
 * gateway can't authorize a socket).
 */
function useLive() {
  useEffect(() => {
    const ids = (me.value?.mailboxes ?? []).map((m) => m.id);
    if (!config.direct) {
      const ctl = new AbortController();
      for (const id of ids) void followEvents(`/v1/events?mailbox=${encodeURIComponent(id)}`, onLiveEvent, ctl.signal);
      return () => ctl.abort();
    }
    const sockets: WebSocket[] = [];
    let closed = false;
    const open = (id: string, delay = 1000) => {
      if (closed) return;
      const ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/v1/live?mailbox=${encodeURIComponent(id)}`);
      ws.onmessage = (ev) => onLiveEvent(String(ev.data));
      ws.onclose = () => setTimeout(() => open(id, Math.min(delay * 2, 30000)), delay);
      sockets.push(ws);
    };
    for (const id of ids) open(id);
    return () => { closed = true; sockets.forEach((s) => s.close()); };
  }, [me.value?.user_id]);
}

/** Embedded, there is no sign-in here: the host signs people in. */
function NotConnected({ reason }: { reason: string }) {
  return (
    <div class="signin">
      <div class="signin-card">
        <h1><span class="logo" aria-hidden="true" /> cloudmail</h1>
        <p>Mail isn't available here right now.</p>
        <p class="muted small">{reason}</p>
        <button class="btn" onClick={() => location.reload()}>Try again</button> <ReportButton />
      </div>
    </div>
  );
}

export function App() {
  const [failure, setFailure] = useState("");
  const [ready, start] = useLoad(async () => {
    if (!config.embedded) {
      const cfg = JSON.parse((await fetchText("/auth/config")).text);
      authConfig.value = cfg;
      configureReports(cfg.problem_reports);
    }
    try {
      me.value = await call("whoami", {}, { quiet: true });
      await refreshSidebar();
    } catch (e) { me.value = null; setFailure(e instanceof Error ? e.message : String(e)); }
    return true;
  }, "start");
  useEffect(() => {
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, []);
  useLive();
  useMenu();
  if (!ready) return <Loading of={[start]} />;
  if (!me.value) return <>{config.embedded ? <NotConnected reason={failure} /> : <SignIn />}<Toasts /></>;
  const r = route.value;
  return (
    <div class="shell">
      <header class="top">
        <MenuButton />
        <a class="brand" href={href({ view: "mail", mailbox: "all", q: "", thread: null })} aria-label="cloudmail"><span class="logo" aria-hidden="true" /><span class="name">cloudmail</span></a>
        <SearchBar />
        <div class="who">
          <button class="link keys" onClick={() => { showHelp.value = true; }} title="Keyboard shortcuts (?)">?</button>
          <ReportButton />
          <span class="name" title={me.value.role}>{me.value.name}</span>
          {!config.embedded && <button class="link" onClick={async () => { await send("/auth/signout", { method: "POST", headers: { "x-requested-with": "cloudmail" } }); location.reload(); }}>Sign out</button>}
        </div>
      </header>
      <Rail />
      {menuOpen.value && <div class="menu-back" onClick={closeMenu} />}
      <main class="main" inert={menuOpen.value}>
        {r.view === "mail" && <Mail route={r} />}
        {r.view === "drafts" && <Drafts />}
        {r.view === "outbox" && <Outbox />}
        {r.view === "approvals" && <Approvals />}
        {r.view === "rules" && <Rules id={r.id} />}
        {r.view === "admin" && (isAdmin() ? <Admin tab={r.tab} /> : <p class="empty">Admins only.</p>)}
      </main>
      {composeState.value && <Compose init={composeState.value} />}
      <Help />
      <Toasts />
    </div>
  );
}
