// Rules and functions run here (PLAN §7). Filled in by the rules phase.
import type { MailFacts } from "@cloudmail/spec";
import type { Svc } from "../db.ts";
import type { InboundJob } from "../env.ts";
import type { ParsedMail } from "../mail/parse.ts";

export interface AutomationInput { id: string; threadId: string; mailboxId: string; facts: MailFacts; parsed: ParsedMail; recipient: string }
export interface AutomationResult { archived: boolean }

export async function runAutomations(_svc: Svc, _m: AutomationInput): Promise<AutomationResult> {
  return { archived: false };
}

export async function runRouteFunction(_svc: Svc, _ruleId: string, _parsed: ParsedMail, _job: InboundJob): Promise<void> {}
