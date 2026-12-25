import { LIMIT_DIRECTIONS, LIMIT_LEVELS, RATE_DIMENSIONS, ROLES, type AiFeature, type AuditEntry, type HourRates, type OperationResults, type Route, type RoutingStatus, type SendingStatus } from "@cloudmail/spec";
import { useEffect, useState } from "preact/hooks";
import { call } from "../api.ts";
import { when } from "../format.ts";
import { FileLink } from "../link.tsx";
import { refreshSidebar } from "../sidebar.ts";
import { listVersion, toast } from "../state.ts";

const usd = (n: number | null | undefined) => (n == null ? "—" : n < 0.01 && n > 0 ? `$${n.toFixed(4)}` : `$${n.toFixed(2)}`);
const pct = (n: number) => `${(n * 100).toFixed(2)}%`;
const num = (n: number) => n.toLocaleString();

function useOp<N extends keyof OperationResults>(name: N, input: Record<string, unknown> = {}, deps: unknown[] = []): [OperationResults[N] | null, () => void] {
  const [v, setV] = useState<OperationResults[N] | null>(null);
  const [n, setN] = useState(0);
  useEffect(() => { call(name, input).then(setV).catch(() => {}); }, [name, n, listVersion.value, ...deps]);
  return [v, () => setN((x) => x + 1)];
}

/** Run a change, show it, refresh. */
async function change(f: () => Promise<unknown>, done: string, reload: () => void) {
  await f();
  toast(done);
  reload();
  void refreshSidebar();
}

const RECEIVING_OK: ReadonlySet<RoutingStatus> = new Set(["enabled", "mx_ok"]);
const SENDING_OK: ReadonlySet<SendingStatus> = new Set(["ready", "dkim_ok"]);

function Routes({ routes }: { routes: Route[] }) {
  return <>{routes.map((r) => <span class="chip">{r.type === "mailbox" ? "→ mailbox" : `${r.type} → ${r.target}`}</span>)}</>;
}

function Addresses() {
  const [domains, reloadD] = useOp("list_domains");
  const [addrs, reloadA] = useOp("list_addresses");
  const [boxes, reloadB] = useOp("list_all_mailboxes");
  const reload = () => { reloadD(); reloadA(); reloadB(); };
  const [dom, setDom] = useState("");
  const [configure, setConfigure] = useState(true);
  const [addr, setAddr] = useState("");
  const [target, setTarget] = useState("new");
  const [fwd, setFwd] = useState("");
  const [send, setSend] = useState(true);
  if (!domains || !addrs || !boxes) return <div class="loading">Loading…</div>;
  const boxName = (id: string) => boxes.mailboxes.find((b) => b.id === id)?.name ?? id;
  const addAddress = async (e: Event) => {
    e.preventDefault();
    let routes;
    if (target === "forward") routes = [{ type: "forward", target: fwd }];
    else if (target === "new") { const local = addr.split("@")[0] || addr; const mb = await call("create_mailbox", { name: local }); routes = [{ type: "mailbox", target: mb.id }]; }
    else routes = [{ type: "mailbox", target }];
    await change(() => call("create_address", { address: addr, routes, send_allowed: send && target !== "forward" }), `Added ${addr}`, reload);
    setAddr("");
  };
  return (
    <>
      <div class="card">
        <h2>Domains</h2>
        {!domains.cloudflare_api && <p class="notice small">Without CF_API_TOKEN and CF_ACCOUNT_ID, add each domain's Email Routing catch-all to this Worker by hand in the Cloudflare dashboard. See docs/self-hosting.md.</p>}
        <table class="grid"><thead><tr><th>Domain</th><th>Receiving</th><th>Sending</th><th>DNS</th><th>Addresses</th><th /></tr></thead><tbody>
          {domains.domains.map((d) => (
            <tr><td><b>{d.name}</b></td><td><span class={`chip ${RECEIVING_OK.has(d.routing_status) ? "good" : "bad"}`}>{d.routing_status}</span></td><td><span class={`chip ${SENDING_OK.has(d.sending_status) ? "good" : ""}`}>{d.sending_status}</span></td>
              <td>{d.dns.problems?.length ? <ul class="risks">{d.dns.problems.map((p) => <li class="warn small">{p}</li>)}</ul> : d.checked_at ? <span class="chip good">ok</span> : <span class="muted small">not checked</span>}</td>
              <td>{d.addresses}</td>
              <td><button class="btn small" onClick={() => change(() => call("check_domain", { id: d.id }), "Checked", reload)}>Check</button></td></tr>
          ))}
        </tbody></table>
        <form class="inline" onSubmit={(e) => { e.preventDefault(); void change(() => call("add_domain", { name: dom, configure }), `Added ${dom}`, reload).then(() => setDom("")); }}>
          <input value={dom} onInput={(e) => setDom((e.target as HTMLInputElement).value)} placeholder="example.com" required />
          {domains.cloudflare_api && <label class="small"><input type="checkbox" checked={configure} onChange={(e) => setConfigure((e.target as HTMLInputElement).checked)} /> Turn on Email Routing and point the catch-all here</label>}
          <button class="btn" type="submit">Add domain</button>
        </form>
      </div>
      <div class="card">
        <h2>Addresses and routes</h2>
        <table class="grid"><thead><tr><th>Address</th><th>Routes</th><th>Sends</th><th>Enabled</th><th /></tr></thead><tbody>
          {addrs.addresses.map((a) => (
            <tr class={a.enabled ? "" : "muted"}><td><b>{a.address}</b>{a.display_name && <div class="muted small">{a.display_name}</div>}</td>
              <td>{a.routes.map((r) => <span class="chip">{r.type === "mailbox" ? `→ ${boxName(r.target)}` : `${r.type} → ${r.target}`}</span>)}</td>
              <td><input type="checkbox" aria-label="Can send" checked={a.send_allowed} onChange={(e) => change(() => call("update_address", { id: a.id, send_allowed: (e.target as HTMLInputElement).checked }), "Saved", reload)} /></td>
              <td><input type="checkbox" aria-label="Enabled" checked={a.enabled} onChange={(e) => change(() => call("update_address", { id: a.id, enabled: (e.target as HTMLInputElement).checked }), "Saved", reload)} /></td>
              <td><button class="btn small subtle" onClick={() => { if (confirm(`Delete ${a.address}? Mail to it will be rejected.`)) void change(() => call("delete_address", { id: a.id }), "Deleted", reload); }}>Delete</button></td></tr>
          ))}
        </tbody></table>
        <form class="inline" onSubmit={addAddress}>
          <input value={addr} onInput={(e) => setAddr((e.target as HTMLInputElement).value)} placeholder="name@example.com or *@example.com" required />
          <select value={target} onChange={(e) => setTarget((e.target as HTMLSelectElement).value)}>
            <option value="new">to a new mailbox</option>
            {boxes.mailboxes.map((b) => <option value={b.id}>to mailbox {b.name}</option>)}
            <option value="forward">forward to…</option>
          </select>
          {target === "forward" && <input value={fwd} onInput={(e) => setFwd((e.target as HTMLInputElement).value)} placeholder="someone@example.net" required />}
          {target !== "forward" && <label class="small"><input type="checkbox" checked={send} onChange={(e) => setSend((e.target as HTMLInputElement).checked)} /> can send</label>}
          <button class="btn" type="submit">Add address</button>
        </form>
        <p class="muted small">Other route types (SubEtha topics, webhooks, functions) are available through the API: <code>create_address</code>.</p>
      </div>
      <div class="card">
        <h2>Mailboxes</h2>
        <table class="grid"><thead><tr><th>Mailbox</th><th>Members</th><th>Messages</th><th>Retention</th></tr></thead><tbody>
          {boxes.mailboxes.map((b) => <tr><td><b>{b.name}</b></td><td>{b.members.map((m) => m.name).join(", ") || <span class="muted">none</span>}</td><td>{num(b.messages)} <span class="muted small">{Math.round(b.bytes / 1048576)} MB</span></td><td>{b.retention_days ? `${b.retention_days} days` : "keep"}</td></tr>)}
        </tbody></table>
      </div>
    </>
  );
}

function People() {
  const [u, reload] = useOp("list_users");
  const [boxes] = useOp("list_all_mailboxes");
  const [role, setRole] = useState("member");
  const [name, setName] = useState("");
  const [mbs, setMbs] = useState<string[]>([]);
  const [link, setLink] = useState("");
  if (!u || !boxes) return <div class="loading">Loading…</div>;
  return (
    <div class="card">
      <h2>People</h2>
      <table class="grid"><thead><tr><th>Name</th><th>Role</th><th>Mailboxes</th><th>Devices and agents</th><th /></tr></thead><tbody>
        {u.users.map((x) => (
          <tr><td><b>{x.name}</b><div class="muted small">{x.dba_account ?? x.local_name ?? ""}</div></td>
            <td><select value={x.role} onChange={(e) => change(() => call("update_user", { id: x.id, role: (e.target as HTMLSelectElement).value }), "Saved", reload)}>{ROLES.map((r) => <option>{r}</option>)}</select></td>
            <td>{x.mailboxes.map((id) => boxes.mailboxes.find((b) => b.id === id)?.name ?? id).join(", ")}</td>
            <td>{x.credentials.map((c) => <div class="small">{c.name} <span class="muted">({c.kind}, {when(c.last_seen_at)})</span></div>)}</td>
            <td><button class="btn small subtle" onClick={() => { if (confirm(`Remove ${x.name}? Their sessions and agent credentials stop working.`)) void change(() => call("remove_user", { id: x.id }), "Removed", reload); }}>Remove</button></td></tr>
        ))}
      </tbody></table>
      {u.pending_invites.length > 0 && <p class="muted small">Pending invites: {u.pending_invites.map((i) => `${i.name || "unnamed"} (${i.role}, expires ${when(i.expires_at)})`).join(", ")}</p>}
      <h3>Invite someone</h3>
      <form class="inline" onSubmit={async (e) => { e.preventDefault(); const r = await call("create_invite", { role, ...(name ? { name } : {}), mailboxes: mbs }); setLink(r.url); reload(); }}>
        <input value={name} onInput={(e) => setName((e.target as HTMLInputElement).value)} placeholder="Name (optional)" />
        <select value={role} onChange={(e) => setRole((e.target as HTMLSelectElement).value)}><option>member</option><option>admin</option></select>
        <select multiple onChange={(e) => setMbs([...(e.target as HTMLSelectElement).selectedOptions].map((o) => o.value))} aria-label="Mailboxes">{boxes.mailboxes.map((b) => <option value={b.id} selected={mbs.includes(b.id)}>{b.name}</option>)}</select>
        <button class="btn" type="submit">Create invite link</button>
      </form>
      {link && <p class="notice">Single-use link, valid 7 days. Share it privately: <input class="mono wide" readOnly value={link} onFocus={(e) => (e.target as HTMLInputElement).select()} /></p>}
    </div>
  );
}

function Spark({ series, keys }: { series: HourRates[]; keys: [keyof HourRates, string][] }) {
  const w = 600, h = 120;
  const max = Math.max(1, ...series.flatMap((s) => keys.map(([k]) => s[k])));
  const x = (i: number) => (series.length < 2 ? 0 : (i / (series.length - 1)) * w);
  return (
    <figure class="spark">
      <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" role="img" aria-label="Messages per hour">
        {keys.map(([k, color]) => <polyline fill="none" stroke={color} stroke-width="2" vector-effect="non-scaling-stroke" points={series.map((s, i) => `${x(i)},${h - (s[k] / max) * (h - 4) - 2}`).join(" ")} />)}
      </svg>
      <figcaption class="small">{keys.map(([k, color]) => <span><span class="dot" style={{ background: color }} />{k}</span>)} <span class="muted">peak {max}/hour</span></figcaption>
    </figure>
  );
}

function Rates() {
  const [hours, setHours] = useState(24);
  const [by, setBy] = useState("address");
  const [r, reloadR] = useOp("get_rates", { hours, by }, [hours, by]);
  const [l, reloadL] = useOp("list_limits");
  const [level, setLevel] = useState("address");
  const [key, setKey] = useState("");
  const [dir, setDir] = useState("outbound");
  const [pm, setPm] = useState(10);
  const [pd, setPd] = useState(500);
  if (!r || !l) return <div class="loading">Loading…</div>;
  const rep = r.reputation;
  const setLimit = async (e: Event) => {
    e.preventDefault();
    const input = { level, ...(level === "global" ? {} : { key }), direction: dir, per_minute: pm, per_day: pd };
    const preview = await call("set_limit", input, { dryRun: true });
    const before = preview.before ? `${preview.before.per_minute}/min, ${preview.before.per_day}/day` : "the default";
    if (!confirm(`Change ${dir} ${level}${key ? ` ${key}` : ""} from ${before} to ${pm}/min, ${pd}/day?`)) return;
    await change(() => call("set_limit", input), "Limit saved", reloadL);
  };
  return (
    <>
      <div class="card">
        <div class="toolbar"><h2>Rates</h2><span class="spacer" /><select value={hours} onChange={(e) => setHours(+(e.target as HTMLSelectElement).value)}>{[[24, "Last day"], [168, "Last week"], [720, "Last 30 days"]].map(([v, t]) => <option value={v}>{t}</option>)}</select></div>
        <div class="stats">
          <div><b>{num(r.totals.inbound)}</b><span>received</span></div>
          <div><b>{num(r.totals.outbound)}</b><span>sent</span></div>
          <div><b>{num(r.totals.rejected)}</b><span>rejected</span></div>
          <div class={rep.bounce_rate > rep.thresholds.bounce_rate ? "bad" : ""}><b>{pct(rep.bounce_rate)}</b><span>bounce rate (pause at {pct(rep.thresholds.bounce_rate)})</span></div>
          <div class={rep.complaint_rate > rep.thresholds.complaint_rate ? "bad" : ""}><b>{pct(rep.complaint_rate)}</b><span>complaints (pause at {pct(rep.thresholds.complaint_rate)})</span></div>
          <div><b>{r.outbox.queued + r.outbox.sending}</b><span>in the queue · {r.outbox.held} held · {r.outbox.failed} failed</span></div>
        </div>
        <Spark series={r.series} keys={[["inbound", "#2456d6"], ["outbound", "#1f9d6b"], ["rejected", "#d6452f"]]} />
        {r.totals.rejected > 0 && <p class="small">Rejected: {Object.entries(r.totals.rejected_by_reason).filter(([, n]) => n).map(([k, n]) => `${k.replace("_", " ")} ${n}`).join(", ")}</p>}
        <h3>Busiest by <select value={by} onChange={(e) => setBy((e.target as HTMLSelectElement).value)}>{RATE_DIMENSIONS.map((b) => <option>{b}</option>)}</select></h3>
        <table class="grid"><thead><tr><th>{by}</th><th>In</th><th>Out</th></tr></thead><tbody>{(r.top ?? []).slice(0, 15).map((t) => <tr><td>{t.key}</td><td>{num(t.inbound)}</td><td>{num(t.outbound)}</td></tr>)}</tbody></table>
      </div>
      <div class="card">
        <h2>Limits</h2>
        {l.paused.length > 0 && (<><h3>Paused senders</h3><table class="grid"><tbody>{l.paused.map((p) => <tr class="bad"><td><b>{p.key}</b></td><td>{p.reason}</td><td>{when(p.at)}</td><td><button class="btn small" onClick={() => change(() => call("resume_sender", { key: p.key }), "Resumed", reloadL)}>Resume</button></td></tr>)}</tbody></table></>)}
        <table class="grid"><thead><tr><th>Direction</th><th>Level</th><th>Key</th><th>Per minute</th><th>Per day</th><th>Usage</th></tr></thead><tbody>
          {[...l.defaults, ...l.overrides].map((x) => <tr><td>{x.direction}</td><td>{x.level}</td><td>{x.key === "*" ? <span class="muted">each</span> : x.key}</td><td>{num(x.per_minute)}</td><td>{num(x.per_day)}</td><td class="small muted">{"source" in x ? x.source : x.usage ? `${x.usage.minute}/min, ${x.usage.day}/day` : ""}</td></tr>)}
        </tbody></table>
        <form class="inline" onSubmit={setLimit}>
          <select value={dir} onChange={(e) => setDir((e.target as HTMLSelectElement).value)}>{LIMIT_DIRECTIONS.map((d) => <option>{d}</option>)}</select>
          <select value={level} onChange={(e) => setLevel((e.target as HTMLSelectElement).value)}>{LIMIT_LEVELS.map((x) => <option>{x}</option>)}</select>
          {level !== "global" && <input value={key} onInput={(e) => setKey((e.target as HTMLInputElement).value)} placeholder={level === "domain" ? "example.com" : level === "address" ? "name@example.com, or * for each" : "id, or * for each"} required />}
          <label class="small">per min <input type="number" min={0} value={pm} onInput={(e) => setPm(+(e.target as HTMLInputElement).value)} /></label>
          <label class="small">per day <input type="number" min={0} value={pd} onInput={(e) => setPd(+(e.target as HTMLInputElement).value)} /></label>
          <button class="btn" type="submit">Set limit…</button>
        </form>
      </div>
    </>
  );
}

function Costs() {
  const [c, reload] = useOp("get_costs");
  const [budget, setBudget] = useState<number | null>(null);
  const [warnAt, setWarnAt] = useState(0.8);
  useEffect(() => { if (c?.budget) { setBudget(c.budget.monthly_usd ?? 0); setWarnAt(c.budget.warn_at ?? 0.8); } }, [c]);
  if (!c) return <div class="loading">Loading…</div>;
  const b = c.budget;
  const products = c.modelled.products.filter((p) => p.qty > 0 || p.modelled_usd > 0);
  return (
    <>
      <div class="card">
        <div class="toolbar"><h2>Cloudflare costs, {c.month}</h2><span class="spacer" /><button class="btn small" onClick={() => change(() => call("refresh_costs"), "Fetched billing data", reload)}>Fetch billed usage</button></div>
        <div class="stats">
          <div><b>{usd(c.modelled.total_usd)}</b><span>so far (modelled, day {c.days_elapsed} of {c.days_in_month})</span></div>
          <div><b>{usd(c.modelled.projected_usd)}</b><span>projected for the month</span></div>
          <div><b>{c.billed ? usd(c.billed.total_usd) : "—"}</b><span>{c.billed ? `billed, as of ${when(c.billed.fetched_at)}` : "billed (needs CF_API_TOKEN)"}</span></div>
          <div><b>{usd(c.per_1000.received)}</b><span>per 1,000 received, plan included ({num(c.per_1000.messages.received)} so far)</span></div>
          <div><b>{usd(c.per_1000.sent)}</b><span>per 1,000 sent, plan included ({num(c.per_1000.messages.sent)} so far)</span></div>
          <div class={b.state === "capped" ? "bad" : b.state === "warn" ? "warn" : ""}><b>{b.state === "off" ? "No budget" : usd(b.monthly_usd)}</b><span>{b.state === "off" ? "set one below" : `budget · ${b.state}`}</span></div>
        </div>
        <table class="grid"><thead><tr><th>Product</th><th>Used</th><th>Included</th><th>Unit</th><th>So far</th><th>Projected</th></tr></thead><tbody>
          <tr><td>Workers Paid plan</td><td /><td /><td /><td>{usd(c.modelled.fixed_usd)}</td><td>{usd(c.modelled.fixed_usd)}</td></tr>
          {products.map((p) => <tr><td>{p.description} <span class="muted small">{p.meter}</span> <a class="small" href={p.source} target="_blank" rel="noreferrer">price</a></td><td>{num(p.qty)}</td><td>{num(p.included)}</td><td class="small">{usd(p.unit_usd * 1_000_000)}/M</td><td>{usd(p.modelled_usd)}</td><td>{usd(p.projected_usd)}</td></tr>)}
        </tbody></table>
        {c.reconciliation.some((r) => r.flagged) && <p class="warn">The model and the bill disagree for {c.reconciliation.filter((r) => r.flagged).map((r) => `${r.product} (model ${usd(r.modelled_usd)}, billed ${usd(r.billed_usd)})`).join(", ")}. The bill is right; the model may need updating.</p>}
        <p class="muted small">Prices checked {c.model.checked}. {c.model.notes.join(" ")}</p>
      </div>
      {c.top_drivers_week.length > 0 && (
        <div class="card"><h2>What cost the most this week</h2>
          <table class="grid"><thead><tr><th>What</th><th>Cost beyond the included amounts</th><th>Usage</th></tr></thead><tbody>
            {c.top_drivers_week.map((d) => <tr><td>{d.kind} <b>{d.id}</b></td><td>{usd(d.marginal_usd)}</td><td class="small muted">{Object.entries(d.qty).map(([k, v]) => `${k} ${num(v)}`).join(", ")}</td></tr>)}
          </tbody></table>
        </div>
      )}
      <div class="card">
        <h2>Budget</h2>
        <p class="small">At the budget, AI features and functions stop and sending is limited to a small daily reserve. Mail keeps arriving. Set a Cloudflare billing alert too: this budget follows the model, not the bill.</p>
        <form class="inline" onSubmit={(e) => { e.preventDefault(); void change(() => call("set_budget", { monthly_usd: budget ?? 0, warn_at: warnAt }), "Budget saved", reload); }}>
          <label>Monthly $ <input type="number" min={0} step="0.5" value={budget ?? 0} onInput={(e) => setBudget(+(e.target as HTMLInputElement).value)} /></label>
          <label>Warn at <select value={warnAt} onChange={(e) => setWarnAt(+(e.target as HTMLSelectElement).value)}>{[0.5, 0.75, 0.8, 0.9].map((v) => <option value={v}>{v * 100}%</option>)}</select></label>
          <button class="btn" type="submit">Save</button>
          <span class="muted small">0 turns the budget off.</span>
        </form>
      </div>
    </>
  );
}

function Filters() {
  const [f, reload] = useOp("list_filters");
  const [action, setAction] = useState("block");
  const [match, setMatch] = useState("domain");
  const [value, setValue] = useState("");
  if (!f) return <div class="loading">Loading…</div>;
  return (
    <div class="card">
      <h2>Block and allow lists</h2>
      <p class="muted small">Checked before anything else when mail arrives. Allow wins over block.</p>
      <table class="grid"><thead><tr><th /><th>Match</th><th>Value</th><th>Hits</th><th>Note</th><th /></tr></thead><tbody>
        {f.filters.map((x) => <tr><td><span class={`chip ${x.action === "block" ? "bad" : "good"}`}>{x.action}</span></td><td>{x.match}</td><td><b>{x.value}</b></td><td>{x.hits}</td><td>{x.note}</td><td><button class="btn small subtle" onClick={() => change(() => call("delete_filter", { id: x.id }), "Removed", reload)}>Remove</button></td></tr>)}
      </tbody></table>
      <form class="inline" onSubmit={(e) => { e.preventDefault(); void change(() => call("create_filter", { action, match, value }), "Added", reload).then(() => setValue("")); }}>
        <select value={action} onChange={(e) => setAction((e.target as HTMLSelectElement).value)}><option>block</option><option>allow</option></select>
        <select value={match} onChange={(e) => setMatch((e.target as HTMLSelectElement).value)}><option>address</option><option>domain</option><option>ip</option></select>
        <input value={value} onInput={(e) => setValue((e.target as HTMLInputElement).value)} required placeholder={match === "ip" ? "203.0.113.7" : match === "domain" ? "spammy.example" : "someone@spammy.example"} />
        <button class="btn" type="submit">Add</button>
      </form>
    </div>
  );
}

function Settings() {
  const [s, reload] = useOp("get_settings");
  const [sub, reloadSub] = useOp("get_subetha");
  if (!s || !sub) return <div class="loading">Loading…</div>;
  const set = (patch: Record<string, unknown>) => change(() => call("update_settings", patch), "Saved", reload);
  const aiFeatures: [AiFeature, string][] = [["assistant", "Rule assistant and AI review"], ["classify", "Classify mail for rules"], ["summarize", "Summaries"], ["spam", "Spam scoring"], ["semantic_search", "Semantic search"]];
  return (
    <>
      <div class="card">
        <h2>Settings</h2>
        <p class="small">Email provider: <b>{s.email_provider}</b>{s.email_provider === "capture" && " (mail is stored, not sent: set EMAIL_PROVIDER=cloudflare to send)"} · Functions: <b>{s.functions_available ? "available" : "unavailable (no Worker Loader)"}</b> · AI: <b>{s.ai_available ? "available" : "off"}</b></p>
        <label class="row"><input type="checkbox" checked={s.dmarc_reject} onChange={(e) => set({ dmarc_reject: (e.target as HTMLInputElement).checked })} /> Reject mail that fails DMARC</label>
        <label class="row">Label for SPF failures <input value={s.spf_fail_label} onChange={(e) => set({ spf_fail_label: (e.target as HTMLInputElement).value })} /></label>
        <label class="row">Largest message accepted (MB) <input type="number" min={1} max={25} value={Math.round(s.max_inbound_bytes / 1048576)} onChange={(e) => set({ max_inbound_bytes: +(e.target as HTMLInputElement).value * 1048576 })} /></label>
        <label class="row">Blocked attachment types <input value={(s.blocked_extensions ?? []).join(", ")} onChange={(e) => set({ blocked_extensions: (e.target as HTMLInputElement).value.split(",").map((x) => x.trim()).filter(Boolean) })} /></label>
        <h3>Card numbers</h3>
        <label class="row"><input type="checkbox" checked={s.redact_cards} onChange={(e) => set({ redact_cards: (e.target as HTMLInputElement).checked })} /> Replace card numbers in new mail before it is stored, searched, sent to AI or exported</label>
        <label class="row"><input type="checkbox" disabled={!s.redact_cards} checked={s.redact_keep_original} onChange={(e) => set({ redact_keep_original: (e.target as HTMLInputElement).checked })} /> Keep the unredacted original (readable only by admins, and audited)</label>
        <h3>AI features</h3>
        <p class="muted small">Off unless you turn them on. Message text sent to the model is marked as untrusted, and every feature counts toward the budget.</p>
        {aiFeatures.map(([f, label]) => <label class="row"><input type="checkbox" disabled={!s.ai_available} checked={(s.ai_features ?? []).includes(f)} onChange={(e) => set({ ai_features: (e.target as HTMLInputElement).checked ? [...(s.ai_features ?? []), f] : (s.ai_features ?? []).filter((x) => x !== f) })} /> {label}</label>)}
        <label class="row">Seconds to undo a send <input type="number" min={0} max={30} value={s.undo_send_seconds} onChange={(e) => set({ undo_send_seconds: +(e.target as HTMLInputElement).value })} /></label>
      </div>
      <div class="card">
        <h2>SubEtha</h2>
        <p class="small">Relay: <b>{sub.base_url || "not set"}</b> · publishing {sub.publishing}</p>
        <p class="small">Webhook for SubEtha to call: <code>{sub.inbound_webhook.url}</code> · signing secret {sub.inbound_webhook.secret}</p>
        {sub.mirrors.length > 0 && <p class="small">Mirrored to Chat: {sub.mirrors.map((m) => m.topic).join(", ")}</p>}
        <details><summary>Configuration</summary><pre class="code">{JSON.stringify(sub, null, 2)}</pre><p class="muted small">Change with <code>set_subetha</code> and <code>create_mirror</code> through the API or MCP.</p></details>
        <button class="btn small" onClick={reloadSub}>Refresh</button>
      </div>
      <div class="card">
        <h2>Export</h2>
        <p class="small">Your data is yours. <FileLink path="/v1/export" filename="cloudmail-export.json">Download everything but the messages as JSON</FileLink>; it links an mbox file for each mailbox.</p>
      </div>
    </>
  );
}

function Audit() {
  const [action, setAction] = useState("");
  const [entries, setEntries] = useState<AuditEntry[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  useEffect(() => { call("list_audit", action ? { action } : {}).then((r) => { setEntries(r.entries); setCursor(r.next_cursor); }); }, [action, listVersion.value]);
  if (!entries) return <div class="loading">Loading…</div>;
  return (
    <div class="card">
      <div class="toolbar"><h2>Audit log</h2><span class="spacer" /><input value={action} onChange={(e) => setAction((e.target as HTMLInputElement).value)} placeholder="Filter by action, e.g. limit.set or rule.*" /></div>
      <table class="grid"><thead><tr><th>When</th><th>Who</th><th>Action</th><th>Target</th><th>Detail</th></tr></thead><tbody>
        {entries.map((e) => <tr><td class="small">{new Date(e.at).toLocaleString()}</td><td>{e.actor}{e.credential_id && <div class="muted small">{e.credential_id}</div>}</td><td><code>{e.action}</code></td><td class="small">{e.target}</td><td class="small mono">{Object.keys(e.detail).length ? JSON.stringify(e.detail) : ""}</td></tr>)}
      </tbody></table>
      {cursor && <button class="btn more" onClick={async () => { const r = await call("list_audit", { ...(action ? { action } : {}), cursor }); setEntries([...entries, ...r.entries]); setCursor(r.next_cursor); }}>Older</button>}
    </div>
  );
}

export function Admin({ tab }: { tab: string }) {
  const views: Record<string, () => preact.JSX.Element> = { addresses: Addresses, users: People, rates: Rates, costs: Costs, filters: Filters, settings: Settings, audit: Audit };
  const View = views[tab] ?? Addresses;
  return <section class="admin"><View /></section>;
}

export { Routes };
