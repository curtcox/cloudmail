// Where inbound mail meets rules and functions (PLAN §7).
import type { MailFacts } from "@cloudmail/spec";
import type { Svc } from "../db.ts";
import type { InboundJob } from "../env.ts";
import { factsOf, type ParsedMail } from "../mail/parse.ts";
import { activeRules, classifyIfNeeded, execute, plan, type MessageCtx, type RuleRow } from "./engine.ts";

export interface AutomationInput { id: string; threadId: string; mailboxId: string; facts: MailFacts; parsed: ParsedMail; recipient: string; rawKey?: string | null; size?: number; receivedAt?: number }
export interface AutomationResult { archived: boolean }

/** Run a mailbox's live and shadow rules on a newly delivered message. */
export async function runAutomations(svc: Svc, m: AutomationInput): Promise<AutomationResult> {
  const rules = await activeRules(svc, m.mailboxId);
  if (!rules.length) return { archived: false };
  const ctx: MessageCtx = { id: m.id, threadId: m.threadId, mailboxId: m.mailboxId, facts: { ...m.facts }, parsed: m.parsed, recipient: m.recipient, rawKey: m.rawKey ?? null, size: m.size ?? m.facts.size, receivedAt: m.receivedAt ?? svc.now };
  await classifyIfNeeded(svc, rules, ctx.facts);
  const planned = await plan(svc, rules, ctx, { runFunctions: true, persist: true });
  const r = await execute(svc, planned, ctx);
  return { archived: r.archived || r.dropped };
}

/** An address routed to a function: the function decides where the message goes (deliver, forward, ...). */
export async function runRouteFunction(svc: Svc, ruleId: string, parsed: ParsedMail, job: InboundJob): Promise<void> {
  const rule = await svc.db.first<RuleRow>("SELECT * FROM rules WHERE id = ? AND kind = 'function' AND state IN ('live', 'shadow')", ruleId);
  if (!rule) { console.warn("route to a function that is missing or not enabled", ruleId); return; }
  const known = await svc.db.first("SELECT 1 FROM contacts WHERE address = ?", parsed.from);
  const ctx: MessageCtx = { id: `raw:${job.rawKey}`, threadId: "", mailboxId: null, facts: factsOf(parsed, job.recipient, job.size, job.receivedAt, { knownContact: !!known }), parsed, recipient: job.recipient, rawKey: job.rawKey, size: job.size, receivedAt: job.receivedAt };
  await classifyIfNeeded(svc, [rule], ctx.facts);
  const planned = await plan(svc, [rule], ctx, { runFunctions: true, persist: true });
  await execute(svc, planned, ctx);
}
