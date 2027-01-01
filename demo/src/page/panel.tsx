// The demo's own controls: everything that, on a real domain, would happen outside cloudmail.
import type { ComponentChildren } from "preact";
import { useEffect, useState } from "preact/hooks";
import { ADMIN_TABS } from "../../../ui/src/router.ts";
import type { AgentStep, AgentTask, Delivery, MailOutcome } from "../contract.ts";
import { PRESETS } from "./presets.ts";
import { SignInDialog, usePeople } from "./signin.tsx";
import { instance, kept, PANEL_TABS, panelOpen, signingIn, tab, type PanelTab } from "./state.ts";

const PROJECT = "https://github.com/curtcox/cloudmail";
const narrow = () => matchMedia("(max-width: 800px)").matches;

/** A link into cloudmail's own UI; on a phone the panel covers it, so it closes. */
function Go({ to, children }: { to: string; children: ComponentChildren }) {
  return <a href={to} onClick={() => { if (narrow()) panelOpen.value = false; }}>{children}</a>;
}

const PLACES: [string, string, string][] = [
  ["#/", "Inbox", "Reply to Lena. They answer a few seconds later."],
  ["#/approvals", "Approvals", "The front desk agent wants to send mail and turn on a rule. Approve one, deny the other."],
  ["#/rules", "Rules & functions", "Six automations, one still in shadow. Ask the assistant for a new one in plain words."],
  ["#/drafts", "Drafts", "One half-written message."],
  ["#/outbox", "Outbox", "Send something, then undo it within ten seconds."],
];

function Try() {
  return (
    <>
      <p>You're signed in as the owner of a small bike shop's mail. This is the real cloudmail, running in this tab.</p>
      <ul class="demo-places">{PLACES.map(([to, name, about]) => <li key={to}><Go to={to}>{name}</Go><span>{about}</span></li>)}</ul>
      <h3>Admin</h3>
      <p class="demo-links">{ADMIN_TABS.map(([t, name]) => <Go key={t} to={`#/admin/${t}`}>{name}</Go>)}</p>
      <h3>What's simulated</h3>
      <p class="small">Cloudflare, other mail servers, sign-in and the AI model are stand-ins inside this page. The AI follows a few fixed patterns. Costs are modelled from made-up use.</p>
    </>
  );
}

function SendIn() {
  const demo = instance.value!;
  const [preset, setPreset] = useState(PRESETS[0]!);
  const [mail, setMail] = useState(preset.mail);
  const [addresses, setAddresses] = useState<string[]>([]);
  const [outcome, setOutcome] = useState<(MailOutcome & { to: string }) | null>(null);
  useEffect(() => { void demo.addresses().then(setAddresses); }, [demo]);
  const choose = (name: string) => { const p = PRESETS.find((x) => x.name === name)!; setPreset(p); setMail(p.mail); setOutcome(null); };
  const edit = (field: "from" | "to" | "subject" | "text") => (e: { currentTarget: { value: string } }) => setMail({ ...mail, [field]: e.currentTarget.value });
  const send = async (e: Event) => { e.preventDefault(); setOutcome({ ...await demo.deliver(mail), to: mail.to }); };
  return (
    <form class="demo-form" onSubmit={(e) => void send(e)}>
      <p>Write to the shop as someone on the internet.</p>
      <label>Start from<select value={preset.name} onChange={(e) => choose(e.currentTarget.value)}>{PRESETS.map((p) => <option key={p.name}>{p.name}</option>)}</select></label>
      <p class="muted small">{preset.about}</p>
      <label>From<input required value={mail.from} onInput={edit("from")} /></label>
      <label>To<input required list="demo-addresses" value={mail.to} onInput={edit("to")} /></label>
      <datalist id="demo-addresses">{addresses.map((a) => <option key={a} value={a} />)}</datalist>
      <label>Subject<input value={mail.subject} onInput={edit("subject")} /></label>
      <label>Message<textarea rows={6} value={mail.text} onInput={edit("text")} /></label>
      {mail.attachment && <p class="small">Attached: {mail.attachment.filename}</p>}
      <button class="btn primary">Send to cloudmail</button>
      {outcome && (outcome.accepted
        ? <p class="demo-accepted" role="status">Accepted for {outcome.to}.</p>
        : <p class="demo-refused" role="status">Refused. The sender's server is told: {outcome.reason}</p>)}
    </form>
  );
}

const KIND: Record<Delivery["kind"], string> = { mail: "Mail", bounce: "Bounced", webhook: "Webhook", subetha: "SubEtha" };

function DeliveryItem({ d }: { d: Delivery }) {
  const [text, setText] = useState("");
  const [sent, setSent] = useState("");
  const reply = async (e: Event) => {
    e.preventDefault();
    const outcome = await instance.value!.deliver({ from: d.to, to: d.from, subject: /^re:/i.test(d.subject) ? d.subject : `Re: ${d.subject}`, text, ...(d.messageId ? { inReplyTo: d.messageId } : {}) });
    setSent(outcome.accepted ? "Sent." : `Refused: ${outcome.reason}`);
    setText("");
  };
  return (
    <details class="demo-delivery">
      <summary><span class={`demo-kind ${d.kind}`}>{KIND[d.kind]}</span> <b>{d.subject || "(reply in a room)"}</b><span class="muted small">{d.to} · {new Date(d.at).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}</span></summary>
      <pre>{d.text}</pre>
      {d.attachments.length > 0 && <p class="small">Attached: {d.attachments.join(", ")}</p>}
      {d.kind === "mail" && d.messageId && (
        <form class="demo-form" onSubmit={(e) => void reply(e)}>
          <label>Reply as {d.to}<textarea required rows={3} value={text} onInput={(e) => setText(e.currentTarget.value)} /></label>
          <button class="btn small">Send reply</button> <span role="status">{sent}</span>
        </form>
      )}
    </details>
  );
}

function Outside({ deliveries }: { deliveries: Delivery[] }) {
  return (
    <>
      <p>Everything that left the instance. Anyone at a .test address answers once by themselves. Mail to bounce@ any domain bounces.</p>
      {deliveries.map((d) => <DeliveryItem key={d.id} d={d} />)}
    </>
  );
}

const TASKS: [AgentTask, string][] = [["triage", "Sort unread support mail"], ["answer", "Answer a customer"], ["rule", "Write a rule"]];

function AgentTab() {
  const demo = instance.value!;
  const [log, setLog] = useState<AgentStep[]>([]);
  const [busy, setBusy] = useState(false);
  const [revoked, setRevoked] = useState(demo.agentRevoked());
  const run = async (task: AgentTask) => {
    setBusy(true); setLog([]);
    try { await demo.runAgent(task, (s) => setLog((l) => [...l, s])); } finally { setBusy(false); }
  };
  return (
    <>
      <p>The front desk agent is a program with Avery's permission to read and sort mail. It uses cloudmail's MCP tools, like any AI assistant would. Its steps are scripted.</p>
      <div class="demo-tasks">{TASKS.map(([task, name]) => <button class="btn" key={task} disabled={busy} onClick={() => void run(task)}>{name}</button>)}</div>
      <label class="demo-check"><input type="checkbox" checked={revoked} onChange={(e) => { setRevoked(e.currentTarget.checked); demo.setAgentRevoked(e.currentTarget.checked); }} /> Revoke its credential at devicebasedauth.org</label>
      <p class="muted small">Once revoked, sending and turning on rules stop at once. Reading stops within a minute.</p>
      <ol class="demo-log" aria-live="polite">
        {log.map((s, i) => <li key={i} class={s.ok ? "" : "bad"}><code>{s.tool}</code> {s.result}{s.input && s.input !== "{}" && <details><summary>Input</summary><pre>{s.input}</pre></details>}</li>)}
      </ol>
      {log.some((s) => s.result.startsWith("held")) && <p><Go to="#/approvals">Open Approvals to decide</Go></p>}
    </>
  );
}

function People({ onSignedIn }: { onSignedIn: () => void }) {
  const demo = instance.value!;
  const people = usePeople();
  const startOver = async () => {
    if (!confirm("Start over with the original sample data? Everything you changed is lost.")) return;
    await demo.reset();
    location.hash = "";
    location.reload();
  };
  return (
    <>
      <p>See what each person can do. Members have no Admin section, and everyone sees only their own mailboxes.</p>
      <div class="demo-people">
        {people.map((p) => <button class="btn" key={p.account} disabled={p.current} onClick={() => void demo.signIn(p.account).then(onSignedIn)}><b>{p.name}</b> <span class="muted">{p.role}{p.current ? ", signed in" : ""}</span></button>)}
      </div>
      <p><button class="link" onClick={() => { signingIn.value = true; }}>Sign in with an invite link</button></p>
      <h3>Your changes</h3>
      <p class="small">{kept.value ? "They're kept in this browser for a week, and nowhere else." : "They aren't kept in this tab: the demo is open in another one, or this browser doesn't allow it. Reloading or signing out starts over."}</p>
      <button class="btn" onClick={() => void startOver()}>Start over</button>
    </>
  );
}

export function Demo({ onSignedIn }: { onSignedIn: () => void }) {
  const demo = instance.value;
  const [deliveries, setDeliveries] = useState<Delivery[]>([]);
  const [seen, setSeen] = useState(0);
  useEffect(() => {
    if (!demo) return;
    const update = () => setDeliveries(demo.deliveries());
    update();
    setSeen(demo.deliveries()[0]?.at ?? 0);
    demo.onDelivery(update);
  }, [demo]);
  const fresh = deliveries.filter((d) => d.at > seen).length;
  const select = (t: PanelTab) => { if (tab.value === "Outside" || t === "Outside") setSeen(Date.now()); tab.value = t; };
  return (
    <>
      <header class="demo-bar">
        <span class="demo-tag">Demo</span>
        <span class="demo-note">A made-up business, running in this tab. No mail is sent.</span>
        <a href={PROJECT}>About cloudmail</a>
        <button class="btn small" aria-expanded={panelOpen.value} aria-controls="demo-panel" disabled={!demo} onClick={() => { panelOpen.value = !panelOpen.value; }}>{panelOpen.value ? "Hide demo panel" : "Demo panel"}</button>
      </header>
      {demo && panelOpen.value && (
        <aside class="demo-panel" id="demo-panel" aria-label="Demo panel">
          <div class="demo-tabs" role="tablist">
            {PANEL_TABS.map((t) => <button key={t} role="tab" aria-selected={tab.value === t} onClick={() => select(t)}>{t}{t === "Outside" && fresh > 0 && tab.value !== t && <span class="demo-count">{fresh}</span>}</button>)}
          </div>
          <div class="demo-body" role="tabpanel" aria-label={tab.value}>
            {tab.value === "Try" && <Try />}
            {tab.value === "Send in" && <SendIn />}
            {tab.value === "Outside" && <Outside deliveries={deliveries} />}
            {tab.value === "Agent" && <AgentTab />}
            {tab.value === "People" && <People onSignedIn={onSignedIn} />}
          </div>
        </aside>
      )}
      {demo && signingIn.value && <SignInDialog onSignedIn={onSignedIn} />}
    </>
  );
}
