import { useEffect, useState } from "preact/hooks";
import { RULE_SCHEMA, type Approval, type OperationResults, type Risk, type RuleDetail as Detail, type RuleDraft, type RuleInfo, type RuleTrace } from "@cloudmail/spec";
import { call } from "../api.ts";
import { when } from "../format.ts";
import { JsonLink } from "../link.tsx";
import { refreshSidebar } from "../sidebar.ts";
import { go } from "../router.ts";
import { listVersion, mailboxes, me, toast } from "../state.ts";

const STATES: Record<string, string> = { draft: "Draft: does nothing", shadow: "Shadow: logs what it would do", live: "Live", paused: "Paused" };
const RULE_TEMPLATE = JSON.stringify({ name: "Receipts", match: { all: [{ subject: { regex: "receipt|invoice" } }, { known_contact: false }] }, actions: [{ label: "Receipts" }, { archive: true }] }, null, 2);
const FN_TEMPLATE = `// Return intents; the function can't send mail or reach the network itself.
export async function process(msg, ctx) {
  if (msg.attachments.some((a) => a.filename.endsWith(".pdf")) && /invoice/i.test(msg.subject)) {
    return [{ label: "Invoices" }];
  }
  return [];
}`;

function Risks({ risks }: { risks: Risk[] }) {
  if (!risks?.length) return <p class="muted small">No risks found.</p>;
  return <ul class="risks">{risks.map((r) => <li class={r.severity}><span class="chip">{r.category}</span> {r.detail} <span class="muted small">({r.source})</span></li>)}</ul>;
}

function NewRule({ onDone }: { onDone: (id: string) => void }) {
  const [mode, setMode] = useState<"assist" | "rule" | "function">("assist");
  const [mailbox, setMailbox] = useState(mailboxes.value[0]?.id ?? "");
  const [json, setJson] = useState(RULE_TEMPLATE);
  const [code, setCode] = useState(FN_TEMPLATE);
  const [name, setName] = useState("");
  const [manifest, setManifest] = useState("{}");
  const [request, setRequest] = useState("");
  const [draft, setDraft] = useState<RuleDraft | null>(null);
  const create = async () => {
    let r;
    if (mode === "function") r = await call("create_function", { name, code, manifest: JSON.parse(manifest || "{}"), mailbox });
    else r = await call("create_rule", { rule: JSON.parse(json), mailbox });
    toast("Created as a draft. Review it next.");
    onDone(r.id);
  };
  return (
    <div class="card">
      <h2>New automation</h2>
      <div class="tabs">{(["assist", "rule", "function"] as const).map((m) => <button class={`tab ${mode === m ? "on" : ""}`} onClick={() => setMode(m)}>{m === "assist" ? "Describe it" : m === "rule" ? "Rule (JSON)" : "Function (JS)"}</button>)}</div>
      {mailboxes.value.length > 1 && <label class="row">Mailbox <select value={mailbox} onChange={(e) => setMailbox((e.target as HTMLSelectElement).value)}>{mailboxes.value.map((m) => <option value={m.id}>{m.name}</option>)}</select></label>}
      {mode === "assist" && (
        <div>
          <textarea rows={3} value={request} onInput={(e) => setRequest((e.target as HTMLTextAreaElement).value)} placeholder="File anything from my kids' school under School and star it if it mentions a closure" />
          <button class="btn" onClick={async () => { const d = await call("assist_rule", { request, mailbox }); setDraft(d); if (d.rule) setJson(JSON.stringify(d.rule, null, 2)); }}>Draft it</button>
          {draft && (
            <div class="assist">
              {draft.summary && <p><b>{draft.summary}</b></p>}
              {draft.explanation && <p class="muted">{draft.explanation}</p>}
              {!draft.valid && <p class="warn">The draft isn't valid: {draft.problems.map((p) => `${p.path} ${p.message}`).join("; ")}</p>}
              <Risks risks={draft.risks} />
              <p class="muted small">Nothing is saved until you create it. You can edit the JSON first.</p>
              <textarea class="code" rows={10} value={json} onInput={(e) => setJson((e.target as HTMLTextAreaElement).value)} />
              <button class="btn primary" onClick={create} disabled={!draft.rule}>Create as draft</button>
            </div>
          )}
        </div>
      )}
      {mode === "rule" && (<div><p class="muted small">See <JsonLink value={RULE_SCHEMA} path="/v1/schemas/rule.json">the rule schema</JsonLink>.</p><textarea class="code" rows={14} value={json} onInput={(e) => setJson((e.target as HTMLTextAreaElement).value)} /><button class="btn primary" onClick={create}>Create as draft</button></div>)}
      {mode === "function" && (
        <div>
          <label class="row">Name <input value={name} onInput={(e) => setName((e.target as HTMLInputElement).value)} /></label>
          <textarea class="code" rows={14} value={code} onInput={(e) => setCode((e.target as HTMLTextAreaElement).value)} />
          <label class="row">Manifest <input class="mono" value={manifest} onInput={(e) => setManifest((e.target as HTMLInputElement).value)} placeholder='{"forward_to": ["x@y.test"], "webhooks": [], "subetha_topics": [], "reply": false, "ai": false}' /></label>
          <p class="muted small">The manifest lists every destination the function may reach. Anything else it returns is refused.</p>
          <button class="btn primary" onClick={create} disabled={!name}>Create as draft</button>
        </div>
      )}
    </div>
  );
}

function RuleDetail({ id }: { id: string }) {
  const [r, setR] = useState<Detail | null>(null);
  const [trace, setTrace] = useState<RuleTrace[]>([]);
  const [dry, setDry] = useState<OperationResults["dry_run_rule"] | null>(null);
  const [busy, setBusy] = useState("");
  const load = async () => { setR(await call("get_rule", { id })); setTrace((await call("rule_trace", { id, limit: 30 })).traces); };
  useEffect(() => { void load(); }, [id, listVersion.value]);
  if (!r) return <div class="loading">Loading…</div>;
  const act = async (label: string, f: () => Promise<unknown>) => { setBusy(label); try { await f(); await load(); } finally { setBusy(""); } };
  const goLive = () => act("live", async () => {
    const dests = r.destinations;
    let confirm: string[] = [];
    if (dests.length) {
      const typed = prompt(`This sends mail or data out of your account. Type every destination to confirm, separated by commas:\n\n${dests.join("\n")}`);
      if (!typed) return;
      confirm = typed.split(",").map((s) => s.trim()).filter(Boolean);
    }
    const res = await call("set_rule_state", { id, state: "live", confirm_destinations: confirm });
    toast(res.status === "held" ? "Waiting for the owner's approval" : "Live");
  });
  return (
    <div class="card">
      <h2>{r.name} <span class={`chip state-${r.state}`}>{STATES[r.state]}</span> <span class="muted small">v{r.version} · {r.kind}{r.scope === "admin" ? " · all mailboxes" : ""}</span></h2>
      {r.paused_reason && <p class="warn">Paused: {r.paused_reason}</p>}
      {r.summary && <p class="summary">{r.summary}</p>}
      <p class="muted small">Matched {r.matches} time{r.matches === 1 ? "" : "s"}{r.last_matched_at ? `, last ${when(r.last_matched_at)}` : ""}{r.errors ? ` · ${r.errors} errors` : ""}</p>
      <div class="actions">
        <button class="btn" disabled={!!busy} onClick={() => act("review", () => call("review_rule", { id }))}>{busy === "review" ? "Reviewing…" : "Review"}</button>
        <button class="btn" disabled={!!busy} onClick={() => act("dry", async () => setDry(await call("dry_run_rule", { id, days: 30 })))}>{busy === "dry" ? "Replaying…" : "Dry run (30 days)"}</button>
        {r.state !== "shadow" && <button class="btn" disabled={!!busy} onClick={() => act("shadow", () => call("set_rule_state", { id, state: "shadow" }))}>Shadow</button>}
        {r.state !== "live" && <button class="btn primary" disabled={!!busy || !r.review?.current} title={r.review?.current ? "" : "Review this version first"} onClick={goLive}>Go live</button>}
        {(r.state === "live" || r.state === "shadow") && <button class="btn" disabled={!!busy} onClick={() => act("pause", () => call("set_rule_state", { id, state: "paused" }))}>Pause</button>}
        <button class="btn" disabled={!!busy} onClick={() => act("undo", async () => { const p = await call("undo_rule", { id }, { dryRun: true }); const n = Object.values(p.reverted ?? {}).reduce((a, b) => a + b, 0); if (n && confirm(`Undo ${n} change${n === 1 ? "" : "s"} from the last 7 days?`)) { await call("undo_rule", { id }); toast("Undone"); refreshSidebar(); } else if (!n) toast("Nothing to undo"); })}>Undo…</button>
        <span class="spacer" />
        <button class="btn subtle" onClick={async () => { if (confirm("Delete this rule? Its traces are kept.")) { await call("delete_rule", { id }); go({ view: "rules", id: null }); listVersion.value++; } }}>Delete</button>
      </div>
      {r.review && (
        <section><h3>Review {r.review.current ? "" : <span class="warn small">(of an older version)</span>}</h3>
          <p>{r.review.summary}</p>{r.review.ai?.summary && <p class="muted">AI: {r.review.ai.summary}</p>}
          {r.review.destinations.length > 0 && <p><b>Reaches:</b> {r.review.destinations.join(", ")}</p>}
          <Risks risks={r.review.risks} />
        </section>
      )}
      {dry && (
        <section><h3>Dry run</h3>
          <p>Of {dry.scanned} messages in {dry.days} days, it would match <b>{dry.matched}</b> (about {dry.per_day} a day): {Object.entries(dry.counts).map(([k, v]) => `${k} ${v}`).join(", ") || "no actions"}.</p>
          <Risks risks={dry.risks} />
          {dry.samples.length > 0 && <table class="grid"><thead><tr><th>From</th><th>Subject</th><th>Would</th></tr></thead><tbody>{dry.samples.map((s) => <tr><td>{s.from}</td><td>{s.subject}</td><td>{s.actions.join(", ")}</td></tr>)}</tbody></table>}
        </section>
      )}
      {r.kind === "rule" ? <details><summary>Rule JSON</summary><pre class="code">{JSON.stringify(r.rule, null, 2)}</pre></details> : <details><summary>Code and manifest</summary><pre class="code">{r.code}</pre><pre class="code">{JSON.stringify(r.manifest, null, 2)}</pre></details>}
      <section><h3>Recent activity</h3>
        {trace.length === 0 ? <p class="muted small">Nothing yet.</p> : (
          <table class="grid"><thead><tr><th>When</th><th>Message</th><th>Result</th></tr></thead><tbody>
            {trace.map((t) => <tr class={t.error ? "bad" : ""}><td>{when(t.at)}</td><td>{t.subject} <span class="muted small">{t.from}</span></td>
              <td>{t.error ? <span class="warn">{t.error}</span> : t.actions.map((a) => <span class={`chip ${a.applied ? "" : "muted"}`} title={a.reason ?? ""}>{Object.keys(a.action)[0]}{a.applied ? "" : t.shadow ? " (shadow)" : " ✕"}</span>)}{t.undone && <span class="chip">undone</span>}</td></tr>)}
          </tbody></table>
        )}
      </section>
    </div>
  );
}

export function Rules({ id }: { id: string | null }) {
  const [rules, setRules] = useState<RuleInfo[] | null>(null);
  const [creating, setCreating] = useState(false);
  useEffect(() => { call("list_rules").then((r) => setRules(r.rules)); }, [listVersion.value, id]);
  return (
    <section class="split">
      <div class="list">
        <div class="toolbar"><h2>Rules &amp; functions</h2><span class="spacer" /><button class="btn primary small" onClick={() => { setCreating(true); go({ view: "rules", id: null }); }}>New</button></div>
        {!rules ? <div class="loading">Loading…</div> : rules.length === 0 ? <p class="empty">No automations yet. Describe one and the assistant drafts it; nothing runs until you review and turn it on.</p> : (
          <ul class="threads">{rules.map((r) => (
            <li class={id === r.id ? "focus" : ""} onClick={() => { setCreating(false); go({ view: "rules", id: r.id }); }}>
              <span class={`chip state-${r.state}`}>{r.state}</span>
              <span class="what"><b>{r.name}</b> <span class="snippet">— {r.summary ?? `function, ${r.destinations.length ? `reaches ${r.destinations.join(", ")}` : "internal only"}`}</span></span>
              <span class="muted small">{r.matches}</span>
            </li>
          ))}</ul>
        )}
      </div>
      <div class="detail">
        {creating && !id ? <NewRule onDone={(nid) => { setCreating(false); listVersion.value++; go({ view: "rules", id: nid }); }} /> : id ? <RuleDetail id={id} /> : <p class="empty">Pick a rule, or create one.</p>}
      </div>
    </section>
  );
}

export function Approvals() {
  const [items, setItems] = useState<Approval[] | null>(null);
  useEffect(() => { call("list_approvals").then((r) => setItems(r.approvals)); }, [listVersion.value]);
  const decide = async (id: string, approve: boolean) => { await call("decide_approval", { id, approve }); toast(approve ? "Approved" : "Denied"); listVersion.value++; void refreshSidebar(); };
  if (!items) return <div class="loading">Loading…</div>;
  return (
    <section class="list">
      <h2>Waiting for your approval</h2>
      <p class="muted small">Agents acting for you ({me.value?.agent_send_approval === "always" ? "every send" : me.value?.agent_send_approval === "never" ? "sends aren't held" : "first messages to new people"}) and requests to turn rules on wait here.</p>
      {items.length === 0 ? <p class="empty">Nothing waiting.</p> : items.map((a) => (
        <div class="card approval">
          <h3>{a.kind === "send" ? `Send “${a.summary.subject || "(no subject)"}”` : `Turn on rule “${a.summary.name}”`}</h3>
          {a.kind === "send" ? (<><p><b>From</b> {a.summary.from} <b>to</b> {a.summary.to.join(", ")}</p><p class="muted small">Why held: {a.summary.reason}</p><pre class="plain">{a.summary.preview}</pre></>) : (<><p>{a.summary.summary}</p>{a.summary.destinations.length > 0 && <p><b>Reaches:</b> {a.summary.destinations.join(", ")}</p>}{a.summary.risks.length > 0 && <ul class="risks">{a.summary.risks.map((r) => <li class="warn">{r}</li>)}</ul>}</>)}
          <p class="muted small">Requested by {a.credential_name ?? a.requested_by} · {when(a.created_at)} · expires {when(a.expires_at)}</p>
          <div class="actions"><button class="btn primary" onClick={() => decide(a.id, true)}>Approve</button><button class="btn" onClick={() => decide(a.id, false)}>Deny</button></div>
        </div>
      ))}
    </section>
  );
}
