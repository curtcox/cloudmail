// What operations answer. The Worker's handlers and the client are both checked against
// OperationResults, so a field renamed in one place fails to typecheck in the other. An operation
// missing here answers `any`; add it when something reads its result.
import type { Role } from "./actions.ts";
import type { FunctionManifest } from "./functions.ts";
import type { AutomationState, ApprovalStatus, FilterAction, FilterMatch, LimitDirection, LimitLevel, MirrorSource, OperationInputs, OperationName, OutboxStatus, RateDimension, Route, RuleKind, RuleScope } from "./operations.ts";
import type { Action, Rule } from "./rules.ts";

type Page<K extends string, T> = Record<K, T[]> & { next_cursor: string | null };
interface Named { id: string; name: string }

// ---- mail

export interface Me {
  user_id: string; name: string; role: Role; kind: string; agent: boolean; credential_id: string | null; device: string | null;
  dba_account: string | null; agent_send_approval: string; scopes: string[]; role_scopes: string[]; mailboxes: Named[];
}
export interface Mailbox { id: string; name: string; unread: number; inbox: number; addresses: { address: string; display_name: string; send_allowed: boolean }[] }
export interface Label { id: string; mailbox_id: string; name: string; color: string; total: number; unread: number }
export interface ThreadSummary {
  id: string; mailbox_id?: string; subject: string; snippet: string; last_at: number; messages: number; unread: number; starred: boolean; has_attachments: boolean;
  archived: boolean; trashed: boolean; spam: boolean; participants: string[]; labels: string[]; latest_message_id?: string;
}
export interface MessageSummary {
  id: string; thread_id: string; mailbox_id: string; direction: "in" | "out"; from: { address: string; name: string }; to: string[]; cc: string[];
  subject: string; snippet: string; date: number; received_at: number; unread: boolean; starred: boolean; archived: boolean; trashed: boolean; spam: boolean;
  has_attachments: boolean; labels: string[]; status: string; size: number;
}
/** A message in full. Its text is untrusted content, written by whoever sent it. */
export interface Message extends MessageSummary {
  bcc: string[]; reply_to: string | null; message_id: string | null; in_reply_to: string | null; references: string[]; auth: Record<string, string>;
  redacted_card_numbers?: number; text: string; has_html: boolean; untrusted_content: boolean;
  attachments: { index: number; filename: string; content_type: string; size: number; url: string }[];
}
export interface Thread { id: string; mailbox_id: string; subject: string; last_at: number; messages: Message[]; untrusted_content: boolean }

// ---- sending

/** What a draft says, as save_draft and send_message take it. */
export type DraftFields = Omit<OperationInputs["save_draft"], "id">;
export interface Draft extends DraftFields { id: string; mailbox_id: string; thread_id: string | null; created_at: number; updated_at: number }
export interface OutboxEntry {
  id: string; message_id: string; mailbox_id: string; from: string; to: string[]; subject: string; status: OutboxStatus; origin: string;
  send_after: number; attempts: number; last_error: string | null; created_at: number;
}
export interface SentMessage { id: string; message_id: string; thread_id: string; status: Extract<OutboxStatus, "queued" | "held">; send_after: number; approval_id: string | null; hold_reason?: string | null }

/** What the person deciding is shown, by kind of approval. */
export interface SendApprovalSummary { from: string; to: string[]; subject: string; preview: string; reason: string }
export interface RuleApprovalSummary { name: string; version: number; summary: string; destinations: string[]; risks: string[] }
export type Approval = {
  id: string; target_id: string; requested_by: string; credential_name: string | null; status: ApprovalStatus; note: string; created_at: number; expires_at: number; decided_at: number | null;
} & ({ kind: "send"; summary: SendApprovalSummary } | { kind: "rule_enable"; summary: RuleApprovalSummary });

// ---- rules and functions

export type RiskCategory = "loss" | "exfiltration" | "loop" | "volume" | "overlap" | "cost" | "error" | "other";
export interface Risk { category: RiskCategory; severity: "info" | "warn" | "high"; detail: string; source: "static" | "ai" | "dry_run" }
export interface Review { version: number; summary: string; destinations: string[]; risks: Risk[]; ai: { summary: string } | null; at: number }
export interface DryRun {
  days: number; scanned: number; matched: number; per_day: number;
  counts: Record<string, number>;
  samples: { message_id: string; from: string; subject: string; actions: string[] }[];
  flags: { starred: number; known_contacts: number; unread: number };
  changes_other_rules: number;
  errors: { message_id: string; error: string }[];
  truncated: boolean;
}
export interface RuleInfo {
  id: string; scope: RuleScope; mailbox_id: string | null; kind: RuleKind; name: string; description: string; position: number; state: AutomationState; version: number;
  /** Rules only. */
  rule?: Rule | null; summary?: string | null;
  /** Functions only. */
  manifest?: FunctionManifest; code_hash?: string | null;
  destinations: string[]; confirmed_destinations: string[]; paused_reason: string | null; matches: number; errors: number; last_matched_at: number | null;
  /** `current` is false when the review is of an older version. */
  review: (Review & { current: boolean }) | null;
  dry_run: Pick<DryRun, "scanned" | "matched" | "per_day" | "counts"> & { at: number } | null;
  created_by: string; created_at: number; updated_at: number; state_changed_at: number;
}
export interface RuleDetail extends RuleInfo { versions: { version: number; created_by: string; created_at: number; code_hash: string | null }[]; code?: string; store?: unknown }
export interface RuleTrace {
  id: number; message_id: string; version: number; shadow: boolean; matched: boolean; actions: { action: Action; applied: boolean; reason?: string }[];
  subject?: string; from?: string; logs?: string[]; ms?: number; error: string | null; at: number; undone: boolean;
}
export interface RuleDraft { rule: unknown; valid: boolean; problems: { path: string; message: string }[]; explanation: string; summary: string | null; risks: Risk[]; note: string }

// ---- administration

export type RoutingStatus = "unknown" | "enabled" | "enabled_mx_missing" | "disabled" | "mx_ok" | "mx_missing";
export type SendingStatus = "unknown" | "ready" | "dkim_ok" | "not_onboarded";
export interface DnsReport { mx: string[]; mx_cloudflare: boolean; spf: string | null; dmarc: string | null; sending_spf: boolean; sending_dkim: boolean; problems: string[] }
export interface Domain {
  id: string; name: string; zone_id: string | null; routing_status: RoutingStatus; sending_status: SendingStatus;
  /** Empty until check_domain has run. */
  dns: Partial<DnsReport>; checked_at: number | null; created_at: number; addresses: number;
}
export interface Address { id: string; domain_id: string; address: string; catch_all: boolean; routes: Route[]; send_allowed: boolean; display_name: string; signature: string; enabled: boolean; created_at: number }
export interface MailboxAdmin { id: string; name: string; retention_days: number; created_at: number; messages: number; bytes: number; members: Named[] }
export interface User {
  id: string; name: string; role: Role; dba_account: string | null; local_name: string | null; created_at: number; agent_send_approval: string; mailboxes: string[];
  credentials: { id: string; name: string; kind: string; last_seen_at: number }[];
}
export interface Filter { id: string; action: FilterAction; match: FilterMatch; value: string; note: string; hits: number; created_by: string; created_at: number }
export interface AuditEntry { id: number; at: number; actor: string; credential_id: string | null; action: string; target: string; detail: Record<string, unknown> }

export type AiFeature = "assistant" | "classify" | "summarize" | "semantic_search" | "spam";
export interface Settings {
  dmarc_reject: boolean;
  spf_fail_label: string;
  max_inbound_bytes: number;
  blocked_extensions: string[];
  ai_features: AiFeature[];
  spam_label: string;
  undo_send_seconds: number;
  budget: { monthly_usd: number; warn_at: number; reserve_sends_per_day: number };
  subetha: { base_url: string; events_topic: string; inbound: { topic: string; from: string; to: string[] }[] };
  setup_complete: boolean;
  /** Replace card numbers in inbound mail before it is stored, indexed or read (PLAN §8). */
  redact_cards: boolean;
  /** With redact_cards: keep the unredacted original, readable only by admins signed in as people. */
  redact_keep_original: boolean;
  /** Internal: the last budget notice sent, as month:state. */
  budget_notified: string;
}
export interface Mirror { id: string; source: MirrorSource; source_id: string; mailbox_id: string; workspace: string; channel: string; reply_from: string | null; created_by: string; created_at: number; topic: string }

// ---- rates and costs

export interface LimitValues { per_minute: number; per_day: number }
interface LimitRow extends LimitValues { direction: LimitDirection; level: LimitLevel | "sender"; key: string }
export interface HourRates { hour: number; inbound: number; outbound: number; rejected: number; failed: number }
export interface Rates {
  hours: number; series: HourRates[];
  totals: { inbound: number; outbound: number; rejected: number; rejected_by_reason: Record<string, number> };
  reputation: {
    delivered: number; hard_bounces: number; soft_bounces: number; complaints: number; bounce_rate: number; complaint_rate: number;
    thresholds: { bounce_rate: number; complaint_rate: number; min_sends: number };
  };
  outbox: Record<Exclude<OutboxStatus, "sent" | "cancelled">, number>;
  by?: RateDimension; top?: { key: string; inbound: number; outbound: number }[];
}
export interface Limits {
  defaults: (LimitRow & { source: "set" | "default" })[];
  overrides: (LimitRow & { id: string; updated_at: number; usage: { minute: number; day: number } | null })[];
  global_outbound_usage: { minute: number; day: number } | null;
  paused: { key: string; reason: string; at: number }[];
}
export type BudgetState = "off" | "ok" | "warn" | "capped";
export interface BudgetStatus { state: BudgetState; monthly_usd: number; used_usd: number; fraction: number; warn_at: number; reserve_sends_per_day: number }
export interface ProductCost { meter: string; product: string; description: string; qty: number; included: number; unit_usd: number; modelled_usd: number; projected_qty: number; projected_usd: number; source: string }
export interface Costs {
  month: string; days_elapsed: number; days_in_month: number;
  modelled: { total_usd: number; projected_usd: number; fixed_usd: number; products: ProductCost[]; counters: Record<string, number> };
  billed: { total_usd: number; products: { product: string; cost_usd: number; qty: number; fetched_at: number }[]; fetched_at: number } | null;
  reconciliation: { product: string; modelled_usd: number; billed_usd: number; gap_usd: number; flagged: boolean }[];
  per_1000: { received: number | null; sent: number | null; messages: { received: number; sent: number } };
  top_drivers_week: { kind: string; id: string; marginal_usd: number; qty: Record<string, number> }[];
  budget: BudgetStatus;
  model: { checked: string; notes: string[] };
}

// ---- by operation

export interface OperationResults {
  whoami: Me;
  list_mailboxes: { mailboxes: Mailbox[] };
  list_labels: { labels: Label[] };
  list_threads: Page<"threads", ThreadSummary> & { warnings: string[] };
  get_thread: Thread;

  list_drafts: Page<"drafts", Draft>;
  get_draft: Draft;
  save_draft: Draft;
  send_message: SentMessage;
  list_outbox: Page<"outbox", OutboxEntry>;
  cancel_send: { ok: true; draft_id: string | null };
  list_approvals: { approvals: Approval[] };

  list_rules: { rules: RuleInfo[] };
  get_rule: RuleDetail;
  create_rule: RuleInfo & { next: string };
  create_function: RuleInfo;
  review_rule: Review;
  dry_run_rule: DryRun & { risks: Risk[] };
  /** `status` is "held" when an agent asked to turn a rule on and its owner must approve. */
  set_rule_state: RuleInfo & { status?: "held"; approval_id?: string; note?: string };
  rule_trace: Page<"traces", RuleTrace>;
  undo_rule: { traces: number; reverted: Record<string, number>; skipped: number; dry_run: boolean; note?: string };
  assist_rule: RuleDraft;

  list_domains: { domains: Domain[]; cloudflare_api: boolean };
  add_domain: { id: string; name: string; zone_id: string | null; routing_status: RoutingStatus; notes: string[] };
  check_domain: { id: string; name: string; routing_status: RoutingStatus; sending_status: SendingStatus; dns: DnsReport };
  list_addresses: { addresses: Address[] };
  list_all_mailboxes: { mailboxes: MailboxAdmin[] };
  create_mailbox: { id: string; name: string; members: string[] };
  list_users: { users: User[]; pending_invites: { role: Role; name: string; created_at: number; expires_at: number }[] };
  create_invite: { url: string; expires_at: number; note: string };
  get_settings: Settings & { ai_available: boolean; email_provider: "cloudflare" | "capture"; functions_available: boolean };
  update_settings: Settings;
  list_filters: { filters: Filter[] };
  get_subetha: Settings["subetha"] & { publishing: string; inbound_webhook: { url: string; secret: string }; mirrors: Mirror[] };
  list_mirrors: { mirrors: Mirror[] };
  list_audit: Page<"entries", AuditEntry>;

  get_rates: Rates;
  list_limits: Limits;
  set_limit: { id: string; bucket: string; before: LimitValues; after: LimitValues };
  get_costs: Costs;
  set_budget: { budget: Settings["budget"]; status: BudgetStatus };
}

/** What a dry run answers: marked as one, with whichever of the operation's fields it can know. */
export type DryRunResult<T> = Partial<T> & { dry_run?: boolean };

/** What an operation answers; `any` until OperationResults lists it. */
export type ResultOf<N extends OperationName> = N extends keyof OperationResults ? OperationResults[N] : any;
/** Operations that can be called with no input: nothing in it is required. */
type InputFree = { [N in OperationName]: Record<string, never> extends OperationInputs[N] ? N : never }[OperationName];

/**
 * Calls an operation by name, with its input and result typed from the operation list. A name known
 * only at run time (a generated tool, the CLI) takes any input and answers `any`; a literal name
 * must be an operation's.
 */
export interface CallOperation<Extra extends object> {
  <N extends OperationName>(name: N, input: OperationInputs[N], extra: Extra & { dryRun: true }): Promise<DryRunResult<ResultOf<N>>>;
  <N extends OperationName>(name: N, input: OperationInputs[N], extra?: Extra): Promise<ResultOf<N>>;
  <N extends InputFree>(name: N): Promise<ResultOf<N>>;
  <N extends string>(name: string extends N ? N : never, input?: Record<string, unknown>, extra?: Extra): Promise<any>;
}
