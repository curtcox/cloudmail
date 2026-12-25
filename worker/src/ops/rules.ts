// Rules and functions (PLAN §7): create, review, dry-run, shadow, enable, trace, undo, AI assistance.
import { actionKind, ADMIN_ONLY, describeRuleSchemaForPrompt, EMAIL_RE, IRREVERSIBLE, validateRule, type FunctionManifest, type Review, type Rule, type RuleApprovalSummary, type RuleInfo, type RuleScope } from "@cloudmail/spec";
import { requireMailbox, requireMessage } from "../access.ts";
import { audit } from "../audit.ts";
import { r2Put } from "../db.ts";
import { ApiError } from "../errors.ts";
import { isPrivateHost } from "../mail/html.ts";
import { destinationsOf, manifestOf, ruleOf, undoRule, type RuleRow } from "../pipeline/engine.ts";
import { describeRule, dryRun, dryRunRisks, factsFromRow, reviewRule, staticRisks } from "../pipeline/review.ts";
import { runFunction } from "../pipeline/sandbox.ts";
import { aiJson, fence } from "../providers/ai.ts";
import { DAY, newId, parseJson, sha256Hex } from "../util.ts";
import { decodeCursor, encodeCursor } from "./mail.ts";
import type { Handlers, OpCtx } from "./types.ts";

const isAdmin = (ctx: OpCtx) => ctx.principal.role === "owner" || ctx.principal.role === "admin";

function ruleOut(r: RuleRow): RuleInfo {
  const review = parseJson<Review | null>(r.review_json, null);
  const dry = parseJson<RuleInfo["dry_run"]>(r.dry_run_json, null);
  return {
    id: r.id, scope: r.scope, mailbox_id: r.mailbox_id, kind: r.kind, name: r.name, description: r.description, position: r.position, state: r.state, version: r.version,
    ...(r.kind === "rule" ? { rule: ruleOf(r), summary: ruleOf(r) ? describeRule(ruleOf(r)!) : null } : { manifest: manifestOf(r), code_hash: r.code_hash }),
    destinations: destinationsOf(r), confirmed_destinations: parseJson<string[]>(r.confirmed_json, []), paused_reason: r.paused_reason,
    matches: r.matches, errors: r.errors, last_matched_at: r.last_matched_at,
    review: review ? { ...review, current: review.version === r.version } : null,
    dry_run: dry ? { scanned: dry.scanned, matched: dry.matched, per_day: dry.per_day, counts: dry.counts, at: dry.at } : null,
    created_by: r.created_by, created_at: r.created_at, updated_at: r.updated_at, state_changed_at: r.state_changed_at,
  };
}

/** Load a rule the caller may see: mailbox rules need membership, admin rules need an admin. */
async function requireRule(ctx: OpCtx, id: string, scope: "mail:read" | "rules:write"): Promise<RuleRow> {
  const r = await ctx.db.first<RuleRow>("SELECT * FROM rules WHERE id = ?", id);
  if (!r) throw new ApiError("not_found", `no rule ${id}`);
  if (r.scope === "admin") { if (!isAdmin(ctx)) throw new ApiError("not_found", `no rule ${id}`); }
  else await requireMailbox(ctx, r.mailbox_id ?? undefined, scope).catch(() => { throw new ApiError("not_found", `no rule ${id}`); });
  return r;
}

async function resolveScope(ctx: OpCtx, input: { mailbox?: string; scope?: RuleScope }): Promise<{ scope: RuleScope; mailboxId: string | null }> {
  if (input.scope === "admin") {
    if (!isAdmin(ctx)) throw new ApiError("forbidden", "only admins can create admin-scope rules", { reason: "admin_scope" });
    return { scope: "admin", mailboxId: null };
  }
  const mb = await requireMailbox(ctx, input.mailbox, "rules:write");
  return { scope: "mailbox", mailboxId: mb.id };
}

async function nextPosition(ctx: OpCtx, scope: string, mailboxId: string | null) {
  const r = await ctx.db.first<{ p: number | null }>("SELECT MAX(position) AS p FROM rules WHERE scope = ? AND COALESCE(mailbox_id, '') = ?", scope, mailboxId ?? "");
  return (r?.p ?? -1) + 1;
}

function checkRule(rule: unknown, admin: boolean): Rule {
  const problems = validateRule(rule, { admin });
  if (problems.length) throw new ApiError("validation_failed", problems.map((p) => `${p.path || "rule"}: ${p.message}`).join("; "), { problems });
  for (const a of (rule as Rule).actions) if (ADMIN_ONLY.has(actionKind(a)) && !admin) throw new ApiError("validation_failed", `${actionKind(a)} is only for admin-scope rules`);
  return rule as Rule;
}

function checkManifest(m: FunctionManifest | undefined): FunctionManifest {
  const out: FunctionManifest = {};
  if (!m) return out;
  if (m.forward_to?.length) { for (const a of m.forward_to) if (!EMAIL_RE.test(a)) throw new ApiError("validation_failed", `manifest.forward_to: ${a} is not an email address`); out.forward_to = m.forward_to.map((a) => a.toLowerCase()); }
  if (m.webhooks?.length) {
    for (const w of m.webhooks) { let u: URL; try { u = new URL(w); } catch { throw new ApiError("validation_failed", `manifest.webhooks: ${w} is not a URL`); } if (u.protocol !== "https:" || isPrivateHost(u.hostname)) throw new ApiError("validation_failed", `manifest.webhooks: ${w} must be https to a public host`); }
    out.webhooks = m.webhooks;
  }
  if (m.subetha_topics?.length) out.subetha_topics = m.subetha_topics;
  if (m.reply) out.reply = true;
  if (m.ai) out.ai = true;
  return out;
}

async function saveVersion(ctx: OpCtx, r: Pick<RuleRow, "id" | "version" | "rule_json" | "code_hash" | "manifest_json">) {
  await ctx.db.run("INSERT INTO rule_versions (rule_id, version, rule_json, code_hash, manifest_json, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)", r.id, r.version, r.rule_json, r.code_hash, r.manifest_json, ctx.principal.userId, ctx.now);
}

async function storeCode(ctx: OpCtx, code: string): Promise<string> {
  const hash = await sha256Hex(code);
  await r2Put(ctx, `fn/${hash}.js`, code, { httpMetadata: { contentType: "text/javascript" } });
  return hash;
}

async function getRow(ctx: OpCtx, id: string) { return (await ctx.db.first<RuleRow>("SELECT * FROM rules WHERE id = ?", id))!; }

/** Move a rule to a state; used by set_rule_state and by approving an agent's request to enable. */
export async function applyRuleState(ctx: OpCtx, id: string, state: RuleRow["state"], expectVersion?: number): Promise<void> {
  const r = await ctx.db.first<RuleRow>("SELECT * FROM rules WHERE id = ?", id);
  if (!r) throw new ApiError("not_found", `no rule ${id}`);
  if (expectVersion !== undefined && r.version !== expectVersion) throw new ApiError("conflict", "the rule changed after enabling was requested; review it again");
  await ctx.db.run("UPDATE rules SET state = ?, paused_reason = CASE WHEN ? = 'paused' THEN paused_reason ELSE NULL END, state_changed_at = ?, updated_at = ? WHERE id = ?", state, state, ctx.now, ctx.now, id);
  await audit(ctx, ctx.principal, `rule.${state}`, id, { version: r.version, destinations: destinationsOf(r) });
}

export const ruleHandlers: Handlers = {
  async list_rules(ctx, input: { mailbox?: string; scope?: RuleScope }) {
    const rows: RuleRow[] = [];
    if (input.scope !== "mailbox" && isAdmin(ctx)) rows.push(...await ctx.db.all<RuleRow>("SELECT * FROM rules WHERE scope = 'admin' ORDER BY position, created_at"));
    if (input.scope !== "admin") {
      const ids = input.mailbox ? [(await requireMailbox(ctx, input.mailbox, "mail:read")).id] : (await ctx.db.all<{ mailbox_id: string }>("SELECT mailbox_id FROM mailbox_members WHERE user_id = ?", ctx.principal.userId)).map((m) => m.mailbox_id);
      if (ids.length) rows.push(...await ctx.db.all<RuleRow>(`SELECT * FROM rules WHERE scope = 'mailbox' AND mailbox_id IN (${ids.map(() => "?").join(",")}) ORDER BY mailbox_id, position, created_at`, ...ids));
    }
    return { rules: rows.map(ruleOut) };
  },

  async get_rule(ctx, input: { id: string }) {
    const r = await requireRule(ctx, input.id, "mail:read");
    const versions = await ctx.db.all<{ version: number; created_by: string; created_at: number; code_hash: string | null }>("SELECT version, created_by, created_at, code_hash FROM rule_versions WHERE rule_id = ? ORDER BY version DESC", r.id);
    const code = r.kind === "function" && r.code_hash ? await (await ctx.env.MAIL.get(`fn/${r.code_hash}.js`))?.text() : undefined;
    const store = r.kind === "function" ? parseJson((await ctx.db.first<{ json: string }>("SELECT json FROM function_store WHERE rule_id = ?", r.id))?.json, {}) : undefined;
    return { ...ruleOut(r), versions, ...(code !== undefined ? { code, store } : {}) };
  },

  async create_rule(ctx, input: { rule: unknown; mailbox?: string; scope?: RuleScope; position?: number }) {
    const { scope, mailboxId } = await resolveScope(ctx, input);
    const rule = checkRule(input.rule, scope === "admin");
    const id = newId("ru");
    const row = { id, version: 1, rule_json: JSON.stringify(rule), code_hash: null, manifest_json: "{}" };
    await ctx.db.run("INSERT INTO rules (id, scope, mailbox_id, kind, name, description, position, state, version, rule_json, manifest_json, created_by, created_at, updated_at, state_changed_at) VALUES (?, ?, ?, 'rule', ?, ?, ?, 'draft', 1, ?, '{}', ?, ?, ?, ?)",
      id, scope, mailboxId, rule.name, rule.description ?? "", input.position ?? await nextPosition(ctx, scope, mailboxId), row.rule_json, ctx.principal.userId, ctx.now, ctx.now, ctx.now);
    await saveVersion(ctx, row);
    await audit(ctx, ctx.principal, "rule.create", id, { scope, mailbox: mailboxId, name: rule.name });
    return { ...ruleOut(await getRow(ctx, id)), next: "Review it (review_rule), try it on recent mail (dry_run_rule), then move it to shadow or live (set_rule_state)." };
  },

  async create_function(ctx, input: { name: string; code: string; description?: string; manifest?: FunctionManifest; mailbox?: string; scope?: RuleScope }) {
    const { scope, mailboxId } = await resolveScope(ctx, input);
    const manifest = checkManifest(input.manifest);
    const hash = await storeCode(ctx, input.code);
    const id = newId("fn");
    await ctx.db.run("INSERT INTO rules (id, scope, mailbox_id, kind, name, description, position, state, version, code_hash, manifest_json, created_by, created_at, updated_at, state_changed_at) VALUES (?, ?, ?, 'function', ?, ?, ?, 'draft', 1, ?, ?, ?, ?, ?, ?)",
      id, scope, mailboxId, input.name, input.description ?? "", await nextPosition(ctx, scope, mailboxId), hash, JSON.stringify(manifest), ctx.principal.userId, ctx.now, ctx.now, ctx.now);
    await saveVersion(ctx, { id, version: 1, rule_json: null, code_hash: hash, manifest_json: JSON.stringify(manifest) });
    await audit(ctx, ctx.principal, "function.create", id, { scope, mailbox: mailboxId, name: input.name, code_hash: hash });
    return ruleOut(await getRow(ctx, id));
  },

  async update_rule(ctx, input: { id: string; rule?: unknown; code?: string; manifest?: FunctionManifest; position?: number }) {
    const r = await requireRule(ctx, input.id, "rules:write");
    if (r.scope === "admin" && !isAdmin(ctx)) throw new ApiError("forbidden", "only admins can change admin-scope rules");
    let ruleJson = r.rule_json, codeHash = r.code_hash, manifestJson = r.manifest_json, name = r.name, description = r.description;
    if (input.rule !== undefined) {
      if (r.kind !== "rule") throw new ApiError("validation_failed", "this is a function; change its code instead");
      const rule = checkRule(input.rule, r.scope === "admin");
      ruleJson = JSON.stringify(rule); name = rule.name; description = rule.description ?? "";
    }
    if (input.code !== undefined) { if (r.kind !== "function") throw new ApiError("validation_failed", "this is a rule; change rule instead"); codeHash = await storeCode(ctx, input.code); }
    if (input.manifest !== undefined) { if (r.kind !== "function") throw new ApiError("validation_failed", "only functions have manifests"); manifestJson = JSON.stringify(checkManifest(input.manifest)); }
    const changed = ruleJson !== r.rule_json || codeHash !== r.code_hash || manifestJson !== r.manifest_json;
    const version = changed ? r.version + 1 : r.version;
    const state = changed && r.state === "live" ? "shadow" : r.state;
    await ctx.db.run(`UPDATE rules SET name = ?, description = ?, rule_json = ?, code_hash = ?, manifest_json = ?, version = ?, state = ?, position = ?, updated_at = ?${changed ? ", review_json = NULL, dry_run_json = NULL, confirmed_json = '[]'" : ""}${state !== r.state ? ", state_changed_at = ?" : ""} WHERE id = ?`,
      name, description, ruleJson, codeHash, manifestJson, version, state, input.position ?? r.position, ctx.now, ...(state !== r.state ? [ctx.now] : []), r.id);
    if (changed) await saveVersion(ctx, { id: r.id, version, rule_json: ruleJson, code_hash: codeHash, manifest_json: manifestJson });
    await audit(ctx, ctx.principal, "rule.update", r.id, { version, state });
    return { ...ruleOut(await getRow(ctx, r.id)), ...(state !== r.state ? { note: "The rule changed while live, so it is back in shadow mode until you enable it again." } : {}) };
  },

  async delete_rule(ctx, input: { id: string }) {
    const r = await requireRule(ctx, input.id, "rules:write");
    if (r.scope === "admin" && !isAdmin(ctx)) throw new ApiError("forbidden", "only admins can delete admin-scope rules");
    const routed = await ctx.db.first<{ address: string }>("SELECT address FROM addresses WHERE routes LIKE ?", `%"${r.id}"%`);
    if (routed) throw new ApiError("conflict", `${routed.address} routes to this function; change its routes first`);
    await ctx.db.batch([["DELETE FROM rules WHERE id = ?", [r.id]], ["DELETE FROM rule_versions WHERE rule_id = ?", [r.id]], ["DELETE FROM function_store WHERE rule_id = ?", [r.id]]]);
    await audit(ctx, ctx.principal, "rule.delete", r.id, { name: r.name });
    return { ok: true };
  },

  async review_rule(ctx, input: { id: string; ai?: boolean }) {
    const r = await requireRule(ctx, input.id, "rules:write");
    const review = await reviewRule(ctx, r, { ai: input.ai ?? true });
    await ctx.db.run("UPDATE rules SET review_json = ? WHERE id = ? AND version = ?", JSON.stringify(review), r.id, r.version);
    return review;
  },

  async dry_run_rule(ctx, input: { id: string; days?: number; limit?: number }) {
    const r = await requireRule(ctx, input.id, "rules:write");
    const mailboxes = r.scope === "admin" ? (await ctx.db.all<{ id: string }>("SELECT id FROM mailboxes")).map((m) => m.id) : [r.mailbox_id!];
    const d = await dryRun(ctx, r, mailboxes, input.days ?? 30, input.limit ?? 1000);
    await ctx.db.run("UPDATE rules SET dry_run_json = ? WHERE id = ? AND version = ?", JSON.stringify({ ...d, at: ctx.now }), r.id, r.version);
    return { ...d, risks: dryRunRisks(d) };
  },

  async set_rule_state(ctx, input: { id: string; state: RuleRow["state"]; confirm_destinations?: string[] }) {
    const r = await requireRule(ctx, input.id, "rules:write");
    if (r.state === input.state) return ruleOut(r);
    if (r.scope === "admin" && !isAdmin(ctx)) throw new ApiError("forbidden", "only admins can change admin-scope rules");
    if (input.state === "shadow" || input.state === "live") {
      const broken = (await staticRisks(ctx, r)).filter((x) => x.category === "error" && x.severity === "high");
      if (broken.length) throw new ApiError("validation_failed", `fix these first: ${broken.map((b) => b.detail).join("; ")}`);
    }
    if (input.state !== "live") {
      await applyRuleState(ctx, r.id, input.state);
      return ruleOut(await getRow(ctx, r.id));
    }
    if (!ctx.principal.holds("rules:enable")) throw new ApiError("forbidden", "going live needs the cloudmail:rules:enable scope", { reason: "missing_scope", scope: "cloudmail:rules:enable" });
    const review = parseJson<Review | null>(r.review_json, null);
    if (!review || review.version !== r.version) throw new ApiError("conflict", "review this version first (review_rule), so you have seen what it does and its risks");
    const needed = destinationsOf(r);
    const given = new Set((input.confirm_destinations ?? []).map((d) => (d.includes("@") ? d.toLowerCase() : d)));
    const missing = needed.filter((d) => !given.has(d));
    if (missing.length) throw new ApiError("validation_failed", `confirm every destination by repeating it in confirm_destinations: ${missing.join(", ")}`, { reason: "confirm_destinations", missing });
    await ctx.db.run("UPDATE rules SET confirmed_json = ? WHERE id = ?", JSON.stringify(needed), r.id);
    if (ctx.principal.isAgent) {
      const id = newId("ap");
      await ctx.db.run("INSERT INTO approvals (id, user_id, kind, target_id, summary_json, requested_by, created_at, expires_at) VALUES (?, ?, 'rule_enable', ?, ?, ?, ?, ?)",
        id, ctx.principal.userId, r.id, JSON.stringify({ name: r.name, version: r.version, summary: review.summary, destinations: needed, risks: review.risks.filter((x) => x.severity !== "info").map((x) => x.detail) } satisfies RuleApprovalSummary), ctx.principal.credentialId ?? ctx.principal.userId, ctx.now, ctx.now + 7 * DAY);
      await audit(ctx, ctx.principal, "rule.enable_requested", r.id, { approval: id });
      return { ...ruleOut(await getRow(ctx, r.id)), status: "held", approval_id: id, note: "An agent can't turn a rule on by itself; the account owner must approve it." };
    }
    await applyRuleState(ctx, r.id, "live");
    return ruleOut(await getRow(ctx, r.id));
  },

  async rule_trace(ctx, input: { id: string; cursor?: string; limit?: number }) {
    const r = await requireRule(ctx, input.id, "mail:read");
    const limit = input.limit ?? 50;
    const cur = decodeCursor(input.cursor);
    const rows = await ctx.db.all<{ id: number; message_id: string; version: number; shadow: number; matched: number; actions_json: string; detail_json: string; error: string | null; at: number; undone: number }>(
      `SELECT id, message_id, version, shadow, matched, actions_json, detail_json, error, at, undone FROM traces WHERE rule_id = ? ${cur ? "AND id < ?" : ""} ORDER BY id DESC LIMIT ?`, r.id, ...(cur ? [Number(cur[1])] : []), limit + 1);
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return {
      traces: page.map((t) => ({ id: t.id, message_id: t.message_id, version: t.version, shadow: !!t.shadow, matched: !!t.matched, actions: parseJson(t.actions_json, []), ...parseJson<Record<string, unknown>>(t.detail_json, {}), error: t.error, at: t.at, undone: !!t.undone })),
      next_cursor: rows.length > limit && last ? encodeCursor(last.at, String(last.id)) : null,
    };
  },

  async undo_rule(ctx, input: { id: string; since?: number }) {
    const r = await requireRule(ctx, input.id, "rules:write");
    const result = await undoRule(ctx, r.id, input.since ?? ctx.now - 7 * DAY, ctx.dryRun);
    if (!ctx.dryRun) await audit(ctx, ctx.principal, "rule.undo", r.id, result);
    return { ...result, dry_run: ctx.dryRun, note: result.skipped ? `${result.skipped} outgoing action${result.skipped === 1 ? "" : "s"} (forwards, replies, webhooks, publishes) can't be undone.` : undefined };
  },

  async assist_rule(ctx, input: { request: string; mailbox?: string }) {
    const mb = await requireMailbox(ctx, input.mailbox, "rules:write");
    const labels = (await ctx.db.all<{ name: string }>("SELECT name FROM labels WHERE mailbox_id = ? ORDER BY name LIMIT 100", mb.id)).map((l) => l.name);
    const out = await aiJson<{ rule?: unknown; explanation?: unknown }>(ctx, {
      feature: "assistant", maxTokens: 900,
      system: `You draft a rule for an email account from the user's request. ${describeRuleSchemaForPrompt()} Existing labels: ${labels.join(", ") || "(none)"}. Prefer reversible actions (label, archive, star) and add known_contact: false before hiding mail unless asked otherwise. Never invent forward or webhook destinations the user did not give. Answer only with JSON: {"rule": {...}, "explanation": "..."}`,
      prompt: fence("request", input.request),
    });
    const problems = validateRule(out.rule, { admin: false });
    const rule = problems.length ? null : (out.rule as Rule);
    const row = rule ? { id: "draft", scope: "mailbox", mailbox_id: mb.id, kind: "rule", name: rule.name, version: 0, rule_json: JSON.stringify(rule), code_hash: null, manifest_json: "{}", confirmed_json: "[]", dry_run_json: null, created_by: ctx.principal.userId, position: 0 } as unknown as RuleRow : null;
    return {
      rule: rule ?? out.rule ?? null,
      valid: !problems.length,
      problems,
      explanation: String(out.explanation ?? "").slice(0, 1000),
      summary: rule ? describeRule(rule) : null,
      risks: row ? await staticRisks(ctx, row) : [],
      note: "Nothing was saved. Create it with create_rule if it looks right.",
    };
  },

  async test_function(ctx, input: { code: string; message_id: string }) {
    const m = await requireMessage(ctx, input.message_id, "mail:read");
    const row = await ctx.db.first<Parameters<typeof factsFromRow>[1]>("SELECT id, mailbox_id, thread_id, from_addr, from_name, to_json, cc_json, recipient, subject, snippet, size, attachments_json, auth_json, received_at, raw_key, parsed_key, starred, unread, archived FROM messages WHERE id = ?", m.id);
    const labels = (await ctx.db.all<{ name: string }>("SELECT l.name FROM message_labels ml JOIN labels l ON l.id = ml.label_id WHERE ml.message_id = ?", m.id)).map((l) => l.name);
    const known = !!(await ctx.db.first("SELECT 1 FROM contacts WHERE address = ?", m.from_addr));
    const facts = await factsFromRow(ctx, row!, { body: true, headers: true }, labels, known);
    const hash = await sha256Hex(input.code);
    const r = await runFunction(ctx, hash, input.code, { ...facts, id: m.id, threadId: m.thread_id, mailbox: m.mailbox_id }, { thread: [], store: {}, now: ctx.now });
    if (!r.ok) return { ok: false, error: r.error, logs: r.logs, ms: r.ms };
    return { ok: true, intents: r.intents, store: r.store ?? null, logs: r.logs, ms: r.ms, irreversible: r.intents.filter((a) => IRREVERSIBLE.has(actionKind(a))).map((a) => actionKind(a)), note: "Nothing was applied. Intents that send mail or data out need the destination in the function's manifest and confirmation when it goes live." };
  },
};
