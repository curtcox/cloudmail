import { useEffect, useState } from "preact/hooks";
import { call, fetchText } from "../api.ts";
import { FileLink } from "../link.tsx";
import { config, inlineProxiedImages, send } from "../transport.ts";
import { refreshSidebar } from "../app.tsx";
import { go, href, lastList, type Route } from "../router.ts";
import { replyInit } from "../reply.ts";
import { composeState, listVersion, mailboxes, toast } from "../state.ts";

export interface ThreadRow { id: string; mailbox_id: string; subject: string; snippet: string; last_at: number; messages: number; unread: number; starred: boolean; has_attachments: boolean; participants: string[]; labels: string[]; latest_message_id: string }
interface Msg { id: string; thread_id: string; mailbox_id: string; direction: string; from: { address: string; name: string }; to: string[]; cc: string[]; reply_to: string | null; subject: string; date: number; text: string; has_html: boolean; unread: boolean; starred: boolean; labels: string[]; attachments: { index: number; filename: string; size: number; url: string }[]; auth: Record<string, string>; status: string }

export function when(ms: number): string {
  const d = new Date(ms);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  if (d.getFullYear() === now.getFullYear()) return d.toLocaleDateString([], { month: "short", day: "numeric" });
  return d.toLocaleDateString();
}
export const size = (n: number) => (n < 1024 ? `${n} B` : n < 1048576 ? `${Math.round(n / 1024)} KB` : `${(n / 1048576).toFixed(1)} MB`);

type MailRoute = Extract<Route, { view: "mail" }>;

export function Mail({ route }: { route: MailRoute }) {
  if (route.thread) return <ThreadView id={route.thread} mailbox={route.mailbox} />;
  return <ThreadList mailbox={route.mailbox} q={route.q} />;
}

async function modifyThreads(ids: string[], change: Record<string, unknown>, undo?: Record<string, unknown>) {
  await Promise.all(ids.map((id) => call("modify_thread", { id, ...change })));
  listVersion.value++;
  void refreshSidebar();
  if (undo) toast(`${ids.length === 1 ? "Conversation" : `${ids.length} conversations`} ${change.archive ? "archived" : change.trash ? "moved to trash" : "updated"}`, "info", { label: "Undo", run: async () => { await Promise.all(ids.map((id) => call("modify_thread", { id, ...undo }))); listVersion.value++; void refreshSidebar(); } });
}

function ThreadList({ mailbox, q }: { mailbox: string; q: string }) {
  const [threads, setThreads] = useState<ThreadRow[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [focus, setFocus] = useState(0);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const params = { q, ...(mailbox !== "all" ? { mailbox } : {}) };
  useEffect(() => { lastList.value = { mailbox, q }; }, [mailbox, q]);
  useEffect(() => {
    let live = true;
    call("list_threads", params).then((r) => { if (live) { setThreads(r.threads); setCursor(r.next_cursor); setWarnings(r.warnings ?? []); } }).catch(() => setThreads([]));
    return () => { live = false; };
  }, [mailbox, q, listVersion.value]);
  useEffect(() => { setFocus(0); setSelected(new Set()); }, [mailbox, q]);
  const targets = () => (selected.size ? [...selected] : threads?.[focus] ? [threads[focus]!.id] : []);
  useEffect(() => {
    const h = (e: Event) => {
      const k = (e as CustomEvent<string>).detail;
      const list = threads ?? [];
      if (k === "j") setFocus((f) => Math.min(f + 1, list.length - 1));
      else if (k === "k") setFocus((f) => Math.max(f - 1, 0));
      else if ((k === "o" || k === "Enter") && list[focus]) go({ view: "mail", mailbox, q, thread: list[focus]!.id });
      else if (k === "x" && list[focus]) setSelected((s) => { const n = new Set(s); n.has(list[focus]!.id) ? n.delete(list[focus]!.id) : n.add(list[focus]!.id); return n; });
      else if (k === "e") void modifyThreads(targets(), { archive: true }, { archive: false });
      else if (k === "#") void modifyThreads(targets(), { trash: true }, { trash: false });
      else if (k === "s" && list[focus]) void modifyThreads([list[focus]!.id], { star: !list[focus]!.starred });
      else if (k === "U") void modifyThreads(targets(), { read: false });
    };
    document.addEventListener("cm-key", h);
    return () => document.removeEventListener("cm-key", h);
  }, [threads, focus, selected]);
  const more = async () => {
    if (!cursor) return;
    const r = await call("list_threads", { ...params, cursor });
    setThreads([...(threads ?? []), ...r.threads]);
    setCursor(r.next_cursor);
  };
  if (!threads) return <div class="loading">Loading…</div>;
  return (
    <section class="list" aria-label="Conversations">
      <div class="toolbar">
        <input type="checkbox" aria-label="Select all" checked={threads.length > 0 && selected.size === threads.length} onChange={(e) => setSelected((e.target as HTMLInputElement).checked ? new Set(threads.map((t) => t.id)) : new Set())} />
        <button class="btn small" disabled={!targets().length} onClick={() => modifyThreads(targets(), { archive: true }, { archive: false })} title="Archive (e)">Archive</button>
        <button class="btn small" disabled={!targets().length} onClick={() => modifyThreads(targets(), { trash: true }, { trash: false })} title="Trash (#)">Trash</button>
        <button class="btn small" disabled={!targets().length} onClick={() => modifyThreads(targets(), { read: true })}>Mark read</button>
        <button class="btn small" disabled={!targets().length} onClick={() => modifyThreads(targets(), { read: false })}>Mark unread</button>
        <button class="btn small" disabled={!targets().length} onClick={() => { const l = prompt("Label name"); if (l) void modifyThreads(targets(), { add_labels: [l] }); }} title="Label (l)">Label…</button>
        <span class="spacer" />
        {q && <span class="muted small">Search: {q}</span>}
      </div>
      {warnings.length > 0 && <p class="warn small">{warnings.join("; ")}</p>}
      {threads.length === 0 ? <p class="empty">{q ? "No conversations match." : "Nothing in your inbox."}</p> : (
        <ul class="threads" role="listbox" aria-label="Conversations">
          {threads.map((t, i) => (
            <li key={t.id} role="option" aria-selected={i === focus} class={`${t.unread ? "unread" : ""} ${i === focus ? "focus" : ""} ${selected.has(t.id) ? "selected" : ""}`} onClick={() => go({ view: "mail", mailbox, q, thread: t.id })}>
              <input type="checkbox" aria-label="Select" checked={selected.has(t.id)} onClick={(e) => e.stopPropagation()} onChange={() => setSelected((s) => { const n = new Set(s); n.has(t.id) ? n.delete(t.id) : n.add(t.id); return n; })} />
              <button class={`star ${t.starred ? "on" : ""}`} aria-label={t.starred ? "Unstar" : "Star"} onClick={(e) => { e.stopPropagation(); void modifyThreads([t.id], { star: !t.starred }); }}>★</button>
              <span class="who">{t.participants.join(", ")}{t.messages > 1 && <span class="n"> {t.messages}</span>}</span>
              <span class="what">{t.labels.map((l) => <span class="chip">{l}</span>)}<b>{t.subject || "(no subject)"}</b> <span class="snippet">— {t.snippet}</span></span>
              {t.has_attachments && <span class="clip" aria-label="Has attachments">📎</span>}
              <time>{when(t.last_at)}</time>
            </li>
          ))}
        </ul>
      )}
      {cursor && <button class="btn more" onClick={more}>Older</button>}
    </section>
  );
}

function HtmlBody({ id }: { id: string }) {
  const [doc, setDoc] = useState<string | null>(null);
  const [blocked, setBlocked] = useState(false);
  const [images, setImages] = useState(false);
  useEffect(() => {
    // A srcdoc frame doesn't get the response's CSP header, so the same policy goes in as a meta tag:
    // nothing loads except inline styles and images through this instance's signed proxy. Embedded,
    // the proxy is behind the host's transport, so images are fetched through it and inlined, and
    // the frame loads nothing at all.
    const csp = `default-src 'none'; img-src data:${config.embedded ? "" : ` ${location.origin}/v1/image-proxy`}; style-src 'unsafe-inline'; font-src data:; form-action 'none'`;
    let live = true;
    fetchText(`/v1/messages/${id}/html${images ? "?images=true" : ""}`).then(async ({ text: fetched, headers }) => {
      const text = config.embedded ? await inlineProxiedImages(fetched, send) : fetched;
      if (!live) return;
      setDoc(`<!doctype html><meta http-equiv="Content-Security-Policy" content="${csp}"><base target="_blank"><style>body{font:14px/1.5 system-ui,sans-serif;margin:0;color:#1d2433;word-wrap:break-word}img{max-width:100%;height:auto}</style>${text}`);
      setBlocked(headers.get("x-blocked-images") !== "0" && headers.get("x-blocked-images") !== null);
    });
    return () => { live = false; };
  }, [id, images]);
  if (doc === null) return <div class="loading">Loading…</div>;
  return (
    <div>
      {blocked && !images && <p class="notice small">Remote images are hidden to protect your privacy. <button class="link" onClick={() => setImages(true)}>Show images</button></p>}
      {/* No scripts, no same-origin, no forms: the frame can only show the sanitized message. allow-same-origin is left off so mail can't reach this page. */}
      <iframe class="mailframe" sandbox="allow-popups allow-popups-to-escape-sandbox" srcdoc={doc} title="Message" referrerpolicy="no-referrer" />
    </div>
  );
}

function MessageView({ m, open, onToggle, onReply }: { m: Msg; open: boolean; onToggle: () => void; onReply: (m: Msg, mode: "reply" | "all" | "forward") => void }) {
  const [html, setHtml] = useState(m.has_html);
  const auth = m.auth?.dmarc ? `DMARC ${m.auth.dmarc}` : m.auth?.spf ? `SPF ${m.auth.spf}` : "";
  return (
    <article class={`msg ${open ? "open" : ""}`}>
      <header onClick={onToggle}>
        <b>{m.direction === "out" ? "me" : m.from.name || m.from.address}</b>
        {open && <span class="muted small"> &lt;{m.from.address}&gt; to {m.to.join(", ")}{m.cc.length ? `, cc ${m.cc.join(", ")}` : ""}</span>}
        {!open && <span class="snippet"> — {m.text.slice(0, 120)}</span>}
        <span class="spacer" />
        {m.status !== "received" && m.direction === "out" && <span class="chip">{m.status}</span>}
        {auth && open && <span class={`chip ${/fail/.test(auth) ? "bad" : ""}`} title="Sender authentication">{auth}</span>}
        <time>{new Date(m.date).toLocaleString()}</time>
      </header>
      {open && (
        <>
          {m.has_html && <div class="viewtoggle small"><button class={`link ${html ? "on" : ""}`} onClick={() => setHtml(true)}>Formatted</button> · <button class={`link ${!html ? "on" : ""}`} onClick={() => setHtml(false)}>Plain text</button></div>}
          {html ? <HtmlBody id={m.id} /> : <pre class="plain">{m.text}</pre>}
          {m.attachments.length > 0 && (
            <ul class="attachments">{m.attachments.map((a) => <li><FileLink path={a.url} filename={a.filename}>📎 {a.filename}</FileLink> <span class="muted small">{size(a.size)}</span></li>)}</ul>
          )}
          <div class="actions">
            <button class="btn small" onClick={() => onReply(m, "reply")}>Reply</button>
            {(m.to.length + m.cc.length > 1) && <button class="btn small" onClick={() => onReply(m, "all")}>Reply all</button>}
            <button class="btn small" onClick={() => onReply(m, "forward")}>Forward</button>
            <FileLink class="btn small subtle" path={`/v1/messages/${m.id}/raw`} filename={`${m.id}.eml`} title="Download the original message">Original</FileLink>
          </div>
        </>
      )}
    </article>
  );
}

function ThreadView({ id, mailbox }: { id: string; mailbox: string }) {
  const [t, setT] = useState<{ id: string; subject: string; mailbox_id: string; messages: Msg[] } | null>(null);
  const [open, setOpen] = useState<Set<string>>(new Set());
  const list = lastList.value;
  useEffect(() => {
    call("get_thread", { id }).then((r) => {
      setT(r);
      const msgs = r.messages as Msg[];
      setOpen(new Set([...msgs.filter((m) => m.unread).map((m) => m.id), msgs[msgs.length - 1]?.id].filter(Boolean) as string[]));
      if (msgs.some((m) => m.unread)) call("modify_thread", { id, read: true }, { quiet: true }).then(() => refreshSidebar());
    }).catch(() => setT(null));
  }, [id, listVersion.value]);
  const back = () => go({ view: "mail", mailbox: list.mailbox || mailbox, q: list.q, thread: null });
  const reply = (m: Msg, mode: "reply" | "all" | "forward") => {
    composeState.value = replyInit(m, mode, mailboxes.value.flatMap((b) => b.addresses.map((a) => a.address)));
  };
  useEffect(() => {
    const h = (e: Event) => {
      const k = (e as CustomEvent<string>).detail;
      const last = t?.messages[t.messages.length - 1];
      if (k === "u") back();
      else if (k === "e") modifyThreads([id], { archive: true }, { archive: false }).then(back);
      else if (k === "#") modifyThreads([id], { trash: true }, { trash: false }).then(back);
      else if (k === "s") void modifyThreads([id], { star: !t?.messages.some((m) => m.starred) });
      else if (k === "U") modifyThreads([id], { read: false }).then(back);
      else if (k === "l") { const l = prompt("Label name"); if (l) void modifyThreads([id], { add_labels: [l] }); }
      else if (last && (k === "r" || k === "a" || k === "f")) reply(last, k === "r" ? "reply" : k === "a" ? "all" : "forward");
    };
    document.addEventListener("cm-key", h);
    return () => document.removeEventListener("cm-key", h);
  }, [t]);
  if (!t) return <div class="loading">Loading…</div>;
  const labels = [...new Set(t.messages.flatMap((m) => m.labels))];
  return (
    <section class="thread" aria-label="Conversation">
      <div class="toolbar">
        <a class="btn small" href={href({ view: "mail", mailbox: list.mailbox || mailbox, q: list.q, thread: null })} title="Back (u)">← Back</a>
        <button class="btn small" onClick={() => modifyThreads([id], { archive: true }, { archive: false }).then(back)}>Archive</button>
        <button class="btn small" onClick={() => modifyThreads([id], { trash: true }, { trash: false }).then(back)}>Trash</button>
        <button class="btn small" onClick={() => modifyThreads([id], { read: false }).then(back)}>Mark unread</button>
        <button class="btn small" onClick={() => { const l = prompt("Label name"); if (l) void modifyThreads([id], { add_labels: [l] }); }}>Label…</button>
      </div>
      <h1>{t.subject || "(no subject)"} {labels.map((l) => <span class="chip" title="Remove label" onClick={() => modifyThreads([id], { remove_labels: [l] })}>{l} ×</span>)}</h1>
      {t.messages.map((m) => <MessageView key={m.id} m={m} open={open.has(m.id)} onToggle={() => setOpen((s) => { const n = new Set(s); n.has(m.id) ? n.delete(m.id) : n.add(m.id); return n; })} onReply={reply} />)}
    </section>
  );
}

export function Drafts() {
  const [drafts, setDrafts] = useState<any[] | null>(null);
  useEffect(() => { call("list_drafts").then((r) => setDrafts(r.drafts)); }, [listVersion.value]);
  if (!drafts) return <div class="loading">Loading…</div>;
  return (
    <section class="list">
      <h2>Drafts</h2>
      {drafts.length === 0 ? <p class="empty">No drafts.</p> : (
        <ul class="threads">{drafts.map((d) => (
          <li onClick={() => { composeState.value = { ...d, draft_id: d.id }; }}>
            <span class="who">{(d.to ?? []).join(", ") || "(no recipients)"}</span>
            <span class="what"><b>{d.subject || "(no subject)"}</b> <span class="snippet">— {(d.text ?? "").slice(0, 100)}</span></span>
            <time>{when(d.updated_at)}</time>
          </li>
        ))}</ul>
      )}
    </section>
  );
}

export function Outbox() {
  const [rows, setRows] = useState<any[] | null>(null);
  useEffect(() => { call("list_outbox").then((r) => setRows(r.outbox)); }, [listVersion.value]);
  if (!rows) return <div class="loading">Loading…</div>;
  return (
    <section class="list">
      <h2>Outbox</h2>
      {rows.length === 0 ? <p class="empty">Nothing sent yet.</p> : (
        <table class="grid"><thead><tr><th>To</th><th>Subject</th><th>Status</th><th>From</th><th>When</th><th /></tr></thead><tbody>
          {rows.map((o) => (
            <tr><td>{o.to.join(", ")}</td><td>{o.subject}</td><td><span class={`chip ${o.status === "failed" ? "bad" : ""}`}>{o.status}</span>{o.last_error && <div class="muted small">{o.last_error}</div>}</td><td>{o.origin}</td><td>{when(o.created_at)}</td>
              <td>{(o.status === "held" || (o.status === "queued" && o.send_after > Date.now())) && <button class="btn small" onClick={async () => { const r = await call("cancel_send", { id: o.id }); toast("Cancelled; it's back in drafts"); listVersion.value++; if (r.draft_id) go({ view: "drafts" }); }}>Cancel</button>}</td></tr>
          ))}
        </tbody></table>
      )}
    </section>
  );
}
