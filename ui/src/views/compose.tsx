import { useEffect, useRef, useState } from "preact/hooks";
import { call } from "../api.ts";
import { composeState, listVersion, mailboxes, toast, ui } from "../state.ts";

interface Fields { draft_id?: string; id?: string; mailbox?: string; from?: string; to?: string[]; cc?: string[]; bcc?: string[]; subject?: string; text?: string; in_reply_to?: string; forward_of?: string }

const list = (s: string) => s.split(/[,;\n]/).map((x) => x.trim()).filter(Boolean);

export function Compose({ init }: { init: Fields }) {
  const boxes = mailboxes.value;
  const senders = boxes.flatMap((b) => b.addresses.filter((a) => a.send_allowed).map((a) => ({ mailbox: b.id, ...a })));
  const initialFrom = init.from ?? senders.find((s) => s.mailbox === init.mailbox)?.address ?? senders[0]?.address ?? "";
  const [from, setFrom] = useState(initialFrom);
  const [to, setTo] = useState((init.to ?? []).join(", "));
  const [cc, setCc] = useState((init.cc ?? []).join(", "));
  const [bcc, setBcc] = useState((init.bcc ?? []).join(", "));
  const [showCc, setShowCc] = useState(!!(init.cc?.length || init.bcc?.length));
  const [subject, setSubject] = useState(init.subject ?? "");
  const [text, setText] = useState(init.text ?? "");
  const [draftId, setDraftId] = useState<string | undefined>(init.draft_id ?? init.id);
  const [saved, setSaved] = useState<"" | "saving" | "saved">("");
  const [busy, setBusy] = useState(false);
  const [min, setMin] = useState(false);
  const dirty = useRef(false);
  const body = useRef<HTMLTextAreaElement>(null);
  const mailbox = senders.find((s) => s.address === from)?.mailbox ?? init.mailbox;

  const fields = () => ({ from, to: list(to), cc: list(cc), bcc: list(bcc), subject, text, ...(init.in_reply_to ? { in_reply_to: init.in_reply_to } : {}), ...(init.forward_of ? { forward_of: init.forward_of } : {}), ...(mailbox ? { mailbox } : {}) });

  const save = async () => {
    if (!dirty.current) return draftId;
    dirty.current = false;
    setSaved("saving");
    const d = await call("save_draft", { ...(draftId ? { id: draftId } : {}), ...fields() }, { quiet: true }).catch(() => null);
    if (d) { setDraftId(d.id); setSaved("saved"); return d.id as string; }
    setSaved("");
    return draftId;
  };

  useEffect(() => { dirty.current = true; const t = setTimeout(() => void save(), 2500); return () => clearTimeout(t); }, [from, to, cc, bcc, subject, text]);
  useEffect(() => { dirty.current = false; (init.to?.length ? body.current : ui.root.getElementById("compose-to"))?.focus(); if (init.in_reply_to) body.current?.setSelectionRange(0, 0); }, []);

  const close = async () => { await save(); composeState.value = null; listVersion.value++; };
  const discard = async () => { if (draftId) await call("delete_draft", { id: draftId }, { quiet: true }).catch(() => {}); composeState.value = null; listVersion.value++; };

  const send = async (e?: Event) => {
    e?.preventDefault();
    if (!list(to).length && !list(cc).length && !list(bcc).length) { toast("Add at least one recipient", "error"); return; }
    setBusy(true);
    try {
      dirty.current = true;
      const id = await save();
      const r = await call("send_message", id ? { draft_id: id } : fields());
      composeState.value = null;
      listVersion.value++;
      if (r.status === "held") toast(`Held for approval: ${r.hold_reason ?? "agent send"}`, "info", undefined, 8000);
      else {
        const wait = Math.max(0, r.send_after - Date.now());
        if (wait > 500) toast("Sending…", "info", { label: "Undo", run: async () => { const c = await call("cancel_send", { id: r.id }); toast("Not sent. It's back in your drafts."); composeState.value = { ...fields(), draft_id: c.draft_id }; } }, wait);
        else toast("Sent");
      }
    } catch { setBusy(false); }
  };

  return (
    <div class={`compose-win ${min ? "min" : ""}`} role="dialog" aria-label="Compose" onKeyDown={(e) => { if ((e.metaKey || e.ctrlKey) && e.key === "Enter") void send(); if (e.key === "Escape") void close(); }}>
      <header onClick={() => setMin(!min)}>
        <b>{subject || (init.in_reply_to ? "Reply" : init.forward_of ? "Forward" : "New message")}</b>
        <span class="spacer" />
        <span class="muted small">{saved === "saving" ? "Saving…" : saved === "saved" ? "Draft saved" : ""}</span>
        <button class="link" aria-label={min ? "Expand" : "Minimize"} onClick={(e) => { e.stopPropagation(); setMin(!min); }}>{min ? "▴" : "▾"}</button>
        <button class="link" aria-label="Close" onClick={(e) => { e.stopPropagation(); void close(); }}>×</button>
      </header>
      {!min && (
        <form onSubmit={send}>
          {senders.length > 1 ? (
            <label class="row">From <select value={from} onChange={(e) => setFrom((e.target as HTMLSelectElement).value)}>{senders.map((s) => <option value={s.address}>{s.display_name ? `${s.display_name} <${s.address}>` : s.address}</option>)}</select></label>
          ) : senders.length === 0 ? <p class="warn small">No address can send from your mailboxes yet; an admin can allow sending on one.</p> : null}
          <label class="row">To <input id="compose-to" value={to} onInput={(e) => setTo((e.target as HTMLInputElement).value)} placeholder="name@example.com, …" />{!showCc && <button type="button" class="link small" onClick={() => setShowCc(true)}>Cc/Bcc</button>}</label>
          {showCc && <label class="row">Cc <input value={cc} onInput={(e) => setCc((e.target as HTMLInputElement).value)} /></label>}
          {showCc && <label class="row">Bcc <input value={bcc} onInput={(e) => setBcc((e.target as HTMLInputElement).value)} /></label>}
          <label class="row">Subject <input value={subject} onInput={(e) => setSubject((e.target as HTMLInputElement).value)} /></label>
          <textarea ref={body} value={text} onInput={(e) => setText((e.target as HTMLTextAreaElement).value)} aria-label="Message" />
          {init.forward_of && <p class="muted small">The original's attachments are included.</p>}
          <footer>
            <button class="btn primary" type="submit" disabled={busy} title="Send (Ctrl/⌘+Enter)">Send</button>
            <span class="spacer" />
            <button type="button" class="link" onClick={discard}>Discard</button>
          </footer>
        </form>
      )}
    </div>
  );
}
