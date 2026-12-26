// Every operation cloudmail offers, defined once (PLAN §10). The Worker serves each as a REST
// route and (unless rest-only) as an MCP tool; the UI registers the WebMCP-marked ones; the CLI and
// OpenAPI document are generated from this list. One without a handler fails to typecheck.
import { ROLES, type Scope } from "./actions.ts";
import { RULE_SCHEMA } from "./rules.ts";
import { s, type Infer, type JsonSchema, type Schema } from "./schema.ts";

export interface Operation {
  name: string;
  method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  /** Express-style path with {param} placeholders; params are part of the input. */
  path: string;
  summary: string;
  /** Required scope; null means any signed-in principal. */
  scope: Scope | null;
  /** Further scopes the handler checks, and when (PLAN §5.1). `scopesFor` combines them. */
  also?: ScopeNeed[];
  input: JsonSchema;
  tags: string[];
  readOnly?: boolean;
  /** Can lose data or send it out of the account. */
  destructive?: boolean;
  /** Accepts ?dry_run=1 (or dry_run: true) and then reports what it would do without doing it. */
  dryRun?: boolean;
  /** Not JSON in or out (raw MIME, attachments, HTML, streams): REST only. */
  restOnly?: boolean;
  /** Also registered as a WebMCP tool in the browser. */
  webmcp?: boolean;
}

/**
 * A scope an operation checks beyond its own. `when` limits it to inputs whose named fields are
 * present ("present") or hold one of the listed values; without `when` it may be checked on any call.
 * An optional need only narrows what the operation returns or acts on: the call still succeeds
 * without it.
 */
export interface ScopeNeed {
  scope: Scope;
  when?: Record<string, "present" | readonly (string | number | boolean)[]>;
  optional?: boolean;
  why: string;
}

const id = s.str({ minLength: 1, maxLength: 64, description: "Resource id" });
const cursor = s.str({ description: "Opaque cursor from a previous page" });
const limit = s.int({ minimum: 1, maximum: 200, description: "Page size (default 50)" });
const email = s.str({ maxLength: 320, pattern: "^[^\\s@<>]+@[^\\s@<>]+$" });
const emails = s.arr(s.str({ maxLength: 400 }), { maxItems: 50, description: "Addresses, optionally with display names" });
const labelNames = s.arr(s.str({ minLength: 1, maxLength: 100 }), { maxItems: 20 });
const rule = { ...RULE_SCHEMA, $schema: undefined, $id: undefined, $defs: undefined, title: undefined, properties: { ...RULE_SCHEMA.properties, match: s.open({ description: "Matcher (see /v1/schemas/rule.json)" }), actions: s.arr(s.open(), { minItems: 1, maxItems: 20, description: "Actions (see /v1/schemas/rule.json)" }) } } as unknown as Schema<Record<string, unknown>>;
export const ROUTE_TYPES = ["mailbox", "forward", "subetha", "webhook", "function"] as const;
export type RouteType = (typeof ROUTE_TYPES)[number];
export interface Route { type: RouteType; target: string }
export const ROUTE_SCHEMA = s.obj({ type: s.enum([...ROUTE_TYPES]), target: s.str({ maxLength: 500 }) });
export const ROUTES_SCHEMA = s.arr(ROUTE_SCHEMA, { maxItems: 20 });

export const OUTBOX_STATUSES = ["queued", "held", "sending", "sent", "failed", "cancelled"] as const;
export type OutboxStatus = (typeof OUTBOX_STATUSES)[number];

/** True while an outbox entry has not yet been picked up for sending and can be undone back to drafts. */
export function isCancellable(outbox: { status: string; send_after: number }, now = Date.now()): boolean {
  return outbox.status === "held" || (outbox.status === "queued" && outbox.send_after > now);
}

export const AUTOMATION_STATES = ["draft", "shadow", "live", "paused"] as const;
export type AutomationState = (typeof AUTOMATION_STATES)[number];

export const RULE_SCOPES = ["mailbox", "admin"] as const;
export type RuleScope = (typeof RULE_SCOPES)[number];

export const RULE_KINDS = ["rule", "function"] as const;
export type RuleKind = (typeof RULE_KINDS)[number];

export const FILTER_ACTIONS = ["block", "allow"] as const;
export type FilterAction = (typeof FILTER_ACTIONS)[number];

export const FILTER_MATCHES = ["address", "domain", "ip"] as const;
export type FilterMatch = (typeof FILTER_MATCHES)[number];

export const APPROVAL_STATUSES = ["pending", "approved", "denied", "expired"] as const;
export type ApprovalStatus = (typeof APPROVAL_STATUSES)[number];

export const LIMIT_LEVELS = ["global", "domain", "address", "user", "credential"] as const;
export type LimitLevel = (typeof LIMIT_LEVELS)[number];

export const LIMIT_DIRECTIONS = ["outbound", "inbound"] as const;
export type LimitDirection = (typeof LIMIT_DIRECTIONS)[number];

export const RATE_DIMENSIONS = ["domain", "address", "user", "credential", "rule"] as const;
export type RateDimension = (typeof RATE_DIMENSIONS)[number];

export const MIRROR_SOURCES = ["mailbox", "label", "thread"] as const;
export type MirrorSource = (typeof MIRROR_SOURCES)[number];

export const WEBHOOK_EVENTS = ["message.received", "message.sent", "message.failed", "rule.paused", "budget.warning", "approval.pending"] as const;
export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];

const automationState = s.enum([...AUTOMATION_STATES]);
const ruleScope = s.enum([...RULE_SCOPES]);
/** The roles a person can be added with; ownership is only ever passed on. */
export const INVITE_ROLES = ROLES.filter((r) => r !== "owner");
const searchFields = { "q?": s.str({ maxLength: 2000 }), "mailbox?": id, "cursor?": cursor, "limit?": limit };
const inviteFields = { role: s.enum(INVITE_ROLES), "name?": s.str({ maxLength: 100 }), "mailboxes?": s.arr(id, { maxItems: 50 }) };
const mailboxFields = { "members?": s.arr(id, { maxItems: 100 }), "retention_days?": s.int({ minimum: 0, maximum: 36500 }) };
const modify = {
  "add_labels?": labelNames,
  "remove_labels?": labelNames,
  "archive?": s.bool(),
  "star?": s.bool(),
  "read?": s.bool(),
  "trash?": s.bool(),
};
const draftFields = {
  "from?": s.str({ maxLength: 400, description: "From address; defaults to the mailbox's primary address" }),
  "to?": emails,
  "cc?": emails,
  "bcc?": emails,
  "subject?": s.str({ maxLength: 998 }),
  "text?": s.str({ maxLength: 1_000_000 }),
  "html?": s.str({ maxLength: 2_000_000 }),
  "in_reply_to?": s.str({ maxLength: 64, description: "Message id (cloudmail id) this replies to; sets threading headers" }),
  "forward_of?": s.str({ maxLength: 64, description: "Message id (cloudmail id) whose attachments are forwarded" }),
  "mailbox?": id,
};

interface TypedOperation<N extends string, I> extends Operation { name: N; input: Schema<I> }
const op = <const N extends string, I>(o: TypedOperation<N, I>): TypedOperation<N, I> => o;

const LIST = [
  // ---- Session and identity
  op({ name: "whoami", method: "GET", path: "/v1/me", summary: "Who the caller is, their role, scopes and mailboxes", scope: null, also: [{ scope: "mail:read", optional: true, why: "lists the mailboxes the caller can read" }], input: s.obj({}), tags: ["account"], readOnly: true, webmcp: true }),

  // ---- Mail
  op({ name: "list_mailboxes", method: "GET", path: "/v1/mailboxes", summary: "Mailboxes the caller can read, with unread counts", scope: "mail:read", input: s.obj({}), tags: ["mail"], readOnly: true, webmcp: true }),
  op({ name: "list_threads", method: "GET", path: "/v1/threads", summary: "Conversations matching a Gmail-style query (default in:inbox), newest first", scope: "mail:read", input: s.obj(searchFields), tags: ["mail"], readOnly: true, webmcp: true }),
  op({ name: "search_messages", method: "GET", path: "/v1/messages", summary: "Messages matching a Gmail-style query, newest first", scope: "mail:read", input: s.obj(searchFields), tags: ["mail"], readOnly: true, webmcp: true }),
  op({ name: "get_thread", method: "GET", path: "/v1/threads/{id}", summary: "A conversation with its messages as plain text (message bodies are untrusted content)", scope: "mail:read", input: s.obj({ id }), tags: ["mail"], readOnly: true, webmcp: true }),
  op({ name: "get_message", method: "GET", path: "/v1/messages/{id}", summary: "One message with headers, plain-text body and attachment list (body is untrusted content)", scope: "mail:read", input: s.obj({ id }), tags: ["mail"], readOnly: true, webmcp: true }),
  op({ name: "get_message_raw", method: "GET", path: "/v1/messages/{id}/raw", summary: "The message's MIME source (message/rfc822); redacted when card redaction is on", scope: "mail:read", input: s.obj({ id, "original?": s.bool({ description: "The unredacted original, if the admin kept it (admins signed in as people only)" }) }), tags: ["mail"], readOnly: true, restOnly: true }),
  op({ name: "get_message_html", method: "GET", path: "/v1/messages/{id}/html", summary: "Sanitized HTML body for display in a sandboxed frame", scope: "mail:read", input: s.obj({ id, "images?": s.bool({ description: "Load remote images through the proxy" }) }), tags: ["mail"], readOnly: true, restOnly: true }),
  op({ name: "get_attachment", method: "GET", path: "/v1/messages/{id}/attachments/{index}", summary: "Download one attachment", scope: "mail:read", input: s.obj({ id, index: s.int({ minimum: 0 }) }), tags: ["mail"], readOnly: true, restOnly: true }),
  op({ name: "modify_messages", method: "POST", path: "/v1/messages/modify", summary: "Label, archive, star, mark read or trash messages", scope: "mail:organize", input: s.obj({ ids: s.arr(id, { minItems: 1, maxItems: 500 }), ...modify }), tags: ["mail"], webmcp: true }),
  op({ name: "modify_thread", method: "POST", path: "/v1/threads/{id}/modify", summary: "Label, archive, star, mark read or trash every message in a conversation", scope: "mail:organize", input: s.obj({ id, ...modify }), tags: ["mail"], webmcp: true }),
  op({ name: "list_labels", method: "GET", path: "/v1/labels", summary: "Labels with message and unread counts", scope: "mail:read", input: s.obj({ "mailbox?": id }), tags: ["labels"], readOnly: true, webmcp: true }),
  op({ name: "create_label", method: "POST", path: "/v1/labels", summary: "Create a label", scope: "mail:organize", input: s.obj({ name: s.str({ minLength: 1, maxLength: 100 }), "color?": s.str({ pattern: "^#[0-9a-fA-F]{6}$" }), "mailbox?": id }), tags: ["labels"] }),
  op({ name: "update_label", method: "PATCH", path: "/v1/labels/{id}", summary: "Rename or recolor a label", scope: "mail:organize", input: s.obj({ id, "name?": s.str({ minLength: 1, maxLength: 100 }), "color?": s.str({ pattern: "^#[0-9a-fA-F]{6}$" }) }), tags: ["labels"] }),
  op({ name: "delete_label", method: "DELETE", path: "/v1/labels/{id}", summary: "Delete a label (messages keep everything else)", scope: "mail:organize", input: s.obj({ id }), tags: ["labels"] }),
  op({ name: "list_contacts", method: "GET", path: "/v1/contacts", summary: "People you have written to, for completion and the known_contact matcher", scope: "mail:read", input: s.obj({ "q?": s.str({ maxLength: 200 }), "limit?": limit }), tags: ["mail"], readOnly: true }),

  // ---- Drafts and sending
  op({ name: "list_drafts", method: "GET", path: "/v1/drafts", summary: "Drafts, newest first", scope: "mail:draft", input: s.obj({ "mailbox?": id, "cursor?": cursor, "limit?": limit }), tags: ["send"], readOnly: true }),
  op({ name: "get_draft", method: "GET", path: "/v1/drafts/{id}", summary: "One draft", scope: "mail:draft", input: s.obj({ id }), tags: ["send"], readOnly: true }),
  op({ name: "save_draft", method: "POST", path: "/v1/drafts", summary: "Create or update a draft (pass id to update)", scope: "mail:draft", also: [{ scope: "mail:read", when: { in_reply_to: "present" }, why: "reads the message being replied to" }], input: s.obj({ "id?": id, ...draftFields }), tags: ["send"], webmcp: true }),
  op({ name: "delete_draft", method: "DELETE", path: "/v1/drafts/{id}", summary: "Delete a draft", scope: "mail:draft", input: s.obj({ id }), tags: ["send"] }),
  op({ name: "send_message", method: "POST", path: "/v1/send", summary: "Send a draft or a new message. Agents may be held for owner approval; honors Idempotency-Key", scope: "mail:send", also: [{ scope: "mail:draft", when: { draft_id: "present" }, why: "loads the draft" }, { scope: "mail:read", when: { draft_id: "present" }, why: "the draft may reply to or forward a message" }, { scope: "mail:read", when: { in_reply_to: "present" }, why: "reads the message being replied to" }, { scope: "mail:read", when: { forward_of: "present" }, why: "reads the message being forwarded" }], input: s.obj({ "draft_id?": id, ...draftFields, "undo_seconds?": s.int({ minimum: 0, maximum: 30 }) }), tags: ["send"], destructive: true, dryRun: true, webmcp: true }),
  op({ name: "list_outbox", method: "GET", path: "/v1/outbox", summary: "Messages queued, held for approval, sending or failed", scope: "mail:send", input: s.obj({ "status?": s.enum([...OUTBOX_STATUSES]), "cursor?": cursor, "limit?": limit }), tags: ["send"], readOnly: true }),
  op({ name: "cancel_send", method: "POST", path: "/v1/outbox/{id}/cancel", summary: "Undo a send that has not left yet; it returns to drafts", scope: "mail:send", input: s.obj({ id }), tags: ["send"] }),
  op({ name: "list_approvals", method: "GET", path: "/v1/approvals", summary: "Actions held for your approval (agent sends, rule enablement)", scope: null, input: s.obj({ "status?": s.enum([...APPROVAL_STATUSES]) }), tags: ["approvals"], readOnly: true }),
  op({ name: "decide_approval", method: "POST", path: "/v1/approvals/{id}", summary: "Approve or deny a held action (people only, never agents)", scope: "session", input: s.obj({ id, approve: s.bool(), "note?": s.str({ maxLength: 500 }) }), tags: ["approvals"] }),

  // ---- Rules and functions
  op({ name: "list_rules", method: "GET", path: "/v1/rules", summary: "Rules and functions in evaluation order, with state and counters", scope: "mail:read", input: s.obj({ "mailbox?": id, "scope?": ruleScope }), tags: ["rules"], readOnly: true, webmcp: true }),
  op({ name: "get_rule", method: "GET", path: "/v1/rules/{id}", summary: "One rule or function with its versions and review", scope: "mail:read", input: s.obj({ id }), tags: ["rules"], readOnly: true }),
  op({ name: "create_rule", method: "POST", path: "/v1/rules", summary: "Create a declarative rule as a draft", scope: "rules:write", input: s.obj({ rule, "mailbox?": id, "scope?": ruleScope, "position?": s.int({ minimum: 0 }) }), tags: ["rules"], webmcp: true }),
  op({ name: "create_function", method: "POST", path: "/v1/functions", summary: "Create a sandboxed JavaScript function as a draft", scope: "rules:write", input: s.obj({ name: s.str({ minLength: 1, maxLength: 100 }), code: s.str({ minLength: 1, maxLength: 100_000 }), "description?": s.str({ maxLength: 1000 }), "manifest?": s.obj({ "forward_to?": s.arr(email, { maxItems: 20 }), "webhooks?": s.arr(s.str({ maxLength: 500 }), { maxItems: 10 }), "subetha_topics?": s.arr(s.str({ maxLength: 200 }), { maxItems: 10 }), "ai?": s.bool() }), "mailbox?": id, "scope?": ruleScope }), tags: ["rules"] }),
  op({ name: "update_rule", method: "PATCH", path: "/v1/rules/{id}", summary: "Change a rule or function; a live one returns to shadow until enabled again", scope: "rules:write", input: s.obj({ id, "rule?": rule, "code?": s.str({ minLength: 1, maxLength: 100_000 }), "manifest?": s.open(), "position?": s.int({ minimum: 0 }) }), tags: ["rules"] }),
  op({ name: "delete_rule", method: "DELETE", path: "/v1/rules/{id}", summary: "Delete a rule or function (its traces are kept)", scope: "rules:write", input: s.obj({ id }), tags: ["rules"] }),
  op({ name: "review_rule", method: "POST", path: "/v1/rules/{id}/review", summary: "Plain-language explanation, static checks and risk list for a rule or function", scope: "rules:write", input: s.obj({ id, "ai?": s.bool({ description: "Include the AI review (default true when AI is on)" }) }), tags: ["rules"], webmcp: true }),
  op({ name: "dry_run_rule", method: "POST", path: "/v1/rules/{id}/dry-run", summary: "Replay recent mail through the pipeline with this rule and report what would change", scope: "rules:write", input: s.obj({ id, "days?": s.int({ minimum: 1, maximum: 365 }), "limit?": s.int({ minimum: 1, maximum: 5000 }) }), tags: ["rules"], readOnly: true, webmcp: true }),
  op({ name: "set_rule_state", method: "POST", path: "/v1/rules/{id}/state", summary: "Move a rule through draft → shadow → live (or pause). Going live needs rules:enable and, for irreversible actions, confirm_destinations", scope: "rules:write", also: [{ scope: "rules:enable", when: { state: ["live"] }, why: "going live" }], input: s.obj({ id, state: automationState, "confirm_destinations?": s.arr(s.str({ maxLength: 500 }), { maxItems: 50, description: "Every forward, webhook and SubEtha destination, repeated to confirm them" }) }), tags: ["rules"] }),
  op({ name: "rule_trace", method: "GET", path: "/v1/rules/{id}/trace", summary: "What a rule did (or would have done in shadow) to recent messages", scope: "mail:read", input: s.obj({ id, "cursor?": cursor, "limit?": limit }), tags: ["rules"], readOnly: true }),
  op({ name: "undo_rule", method: "POST", path: "/v1/rules/{id}/undo", summary: "Undo a rule's reversible actions (labels, archive, star, read, trash) since a time", scope: "rules:write", input: s.obj({ id, "since?": s.int({ description: "ms since epoch; default the last 7 days" }) }), tags: ["rules"], dryRun: true }),
  op({ name: "assist_rule", method: "POST", path: "/v1/assist/rule", summary: "Ask the AI assistant to draft a rule from a plain-language request (nothing is saved)", scope: "rules:write", input: s.obj({ request: s.str({ minLength: 3, maxLength: 2000 }), "mailbox?": id }), tags: ["rules"], webmcp: true }),
  op({ name: "test_function", method: "POST", path: "/v1/functions/test", summary: "Run function code against one stored message in the sandbox and return its intents", scope: "rules:write", also: [{ scope: "mail:read", why: "reads the message it runs against" }], input: s.obj({ code: s.str({ minLength: 1, maxLength: 100_000 }), message_id: id }), tags: ["rules"], readOnly: true }),

  // ---- Admin: people, domains, addresses, routing
  op({ name: "list_users", method: "GET", path: "/v1/admin/users", summary: "People on this instance and their roles", scope: "admin:addresses", input: s.obj({}), tags: ["admin"], readOnly: true }),
  op({ name: "create_invite", method: "POST", path: "/v1/admin/invites", summary: "Create a single-use invite link for a new person (not in fronted mode: use add_user)", scope: "admin:addresses", input: s.obj(inviteFields), tags: ["admin"] }),
  op({ name: "add_user", method: "POST", path: "/v1/admin/users", summary: "Add a person by their account: a devicebasedauth.org account, or in fronted mode the gateway's subject", scope: "admin:addresses", input: s.obj({ subject: s.str({ minLength: 1, maxLength: 200, description: "devicebasedauth.org account id, or the gateway's subject" }), ...inviteFields }), tags: ["admin"] }),
  op({ name: "update_user", method: "PATCH", path: "/v1/admin/users/{id}", summary: "Change a person's role or name", scope: "admin:addresses", input: s.obj({ id, "role?": s.enum([...ROLES]), "name?": s.str({ maxLength: 100 }) }), tags: ["admin"] }),
  op({ name: "remove_user", method: "DELETE", path: "/v1/admin/users/{id}", summary: "Remove a person; their mailboxes stay", scope: "admin:addresses", input: s.obj({ id }), tags: ["admin"], destructive: true }),
  op({ name: "list_domains", method: "GET", path: "/v1/admin/domains", summary: "Domains with routing, sending and DNS health", scope: "admin:addresses", input: s.obj({}), tags: ["admin"], readOnly: true }),
  op({ name: "add_domain", method: "POST", path: "/v1/admin/domains", summary: "Add a domain from this Cloudflare account; with configure, enable Email Routing and point the catch-all here", scope: "admin:addresses", input: s.obj({ name: s.str({ minLength: 3, maxLength: 253, pattern: "^[a-zA-Z0-9.-]+\\.[a-zA-Z]{2,}$" }), "zone_id?": s.str({ maxLength: 64 }), "configure?": s.bool() }), tags: ["admin"] }),
  op({ name: "check_domain", method: "POST", path: "/v1/admin/domains/{id}/check", summary: "Re-check MX, SPF, DKIM, DMARC and Cloudflare routing/sending status", scope: "admin:addresses", input: s.obj({ id }), tags: ["admin"] }),
  op({ name: "delete_domain", method: "DELETE", path: "/v1/admin/domains/{id}", summary: "Stop handling a domain (mail already stored stays)", scope: "admin:addresses", input: s.obj({ id }), tags: ["admin"], destructive: true }),
  op({ name: "list_all_mailboxes", method: "GET", path: "/v1/admin/mailboxes", summary: "Every mailbox with members, size and retention", scope: "admin:addresses", input: s.obj({}), tags: ["admin"], readOnly: true }),
  op({ name: "create_mailbox", method: "POST", path: "/v1/admin/mailboxes", summary: "Create a mailbox", scope: "admin:addresses", input: s.obj({ name: s.str({ minLength: 1, maxLength: 100 }), ...mailboxFields }), tags: ["admin"] }),
  op({ name: "update_mailbox", method: "PATCH", path: "/v1/admin/mailboxes/{id}", summary: "Rename a mailbox, change members or retention", scope: "admin:addresses", input: s.obj({ id, "name?": s.str({ minLength: 1, maxLength: 100 }), ...mailboxFields }), tags: ["admin"] }),
  op({ name: "list_addresses", method: "GET", path: "/v1/admin/addresses", summary: "Addresses with their routes (the routing table)", scope: "admin:routing", input: s.obj({ "domain?": id }), tags: ["admin"], readOnly: true }),
  op({ name: "create_address", method: "POST", path: "/v1/admin/addresses", summary: "Create a mailbox address, alias, group or catch-all with its routes", scope: "admin:routing", input: s.obj({ address: s.str({ minLength: 3, maxLength: 320, description: "local@domain, or *@domain for a catch-all" }), "routes?": ROUTES_SCHEMA, "send_allowed?": s.bool(), "display_name?": s.str({ maxLength: 100 }), "signature?": s.str({ maxLength: 5000 }) }), tags: ["admin"] }),
  op({ name: "update_address", method: "PATCH", path: "/v1/admin/addresses/{id}", summary: "Change an address's routes, sending permission, display name or signature", scope: "admin:routing", input: s.obj({ id, "routes?": ROUTES_SCHEMA, "send_allowed?": s.bool(), "display_name?": s.str({ maxLength: 100 }), "signature?": s.str({ maxLength: 5000 }), "enabled?": s.bool() }), tags: ["admin"] }),
  op({ name: "delete_address", method: "DELETE", path: "/v1/admin/addresses/{id}", summary: "Delete an address; mail to it is rejected afterwards", scope: "admin:routing", input: s.obj({ id }), tags: ["admin"], destructive: true }),

  // ---- Admin: filtering
  op({ name: "get_settings", method: "GET", path: "/v1/admin/settings", summary: "Instance settings: authentication enforcement, size limits, blocked attachment types, AI features", scope: "admin:filters", input: s.obj({}), tags: ["admin"], readOnly: true }),
  op({ name: "update_settings", method: "PATCH", path: "/v1/admin/settings", summary: "Change instance settings", scope: "admin:filters", input: s.obj({ "dmarc_reject?": s.bool({ description: "Reject mail whose DMARC result is fail" }), "spf_fail_label?": s.str({ maxLength: 100 }), "max_inbound_bytes?": s.int({ minimum: 1024, maximum: 26_214_400 }), "blocked_extensions?": s.arr(s.str({ maxLength: 20 }), { maxItems: 100 }), "ai_features?": s.arr(s.enum(["assistant", "classify", "summarize", "semantic_search", "spam"]), { maxItems: 5 }), "spam_label?": s.str({ maxLength: 100 }), "undo_send_seconds?": s.int({ minimum: 0, maximum: 30 }), "redact_cards?": s.bool({ description: "Replace card numbers in inbound mail before it is stored, indexed, sent to AI, exported or read" }), "redact_keep_original?": s.bool({ description: "With redact_cards, keep the unredacted original for admins" }) }), tags: ["admin"] }),
  op({ name: "list_filters", method: "GET", path: "/v1/admin/filters", summary: "Block and allow list entries", scope: "admin:filters", input: s.obj({}), tags: ["admin"], readOnly: true }),
  op({ name: "create_filter", method: "POST", path: "/v1/admin/filters", summary: "Block or allow a sender address, domain or IP", scope: "admin:filters", input: s.obj({ action: s.enum([...FILTER_ACTIONS]), match: s.enum([...FILTER_MATCHES]), value: s.str({ minLength: 1, maxLength: 320 }), "note?": s.str({ maxLength: 500 }) }), tags: ["admin"] }),
  op({ name: "delete_filter", method: "DELETE", path: "/v1/admin/filters/{id}", summary: "Remove a block or allow entry", scope: "admin:filters", input: s.obj({ id }), tags: ["admin"] }),

  // ---- Admin: rates, throttles, suppressions, audit
  op({ name: "get_rates", method: "GET", path: "/v1/admin/rates", summary: "Message rates by direction and dimension, bounce and complaint rates, queue depth", scope: "admin:rates", input: s.obj({ "hours?": s.int({ minimum: 1, maximum: 720 }), "by?": s.enum([...RATE_DIMENSIONS]) }), tags: ["admin"], readOnly: true }),
  op({ name: "list_limits", method: "GET", path: "/v1/admin/limits", summary: "Throttles in effect, with current usage and paused senders", scope: "admin:rates", input: s.obj({}), tags: ["admin"], readOnly: true }),
  op({ name: "set_limit", method: "PUT", path: "/v1/admin/limits", summary: "Set a throttle for a level (global, domain, address, user, credential). With only admin:rates:tighten, the new limit must be no looser than the one in effect", scope: "admin:rates:tighten", also: [{ scope: "admin:rates", optional: true, why: "raises a limit; without it the new limit must be no looser than the one in effect" }], input: s.obj({ level: s.enum([...LIMIT_LEVELS]), "key?": s.str({ maxLength: 320, description: "Which domain/address/user/credential; omit for global" }), direction: s.enum([...LIMIT_DIRECTIONS]), per_minute: s.int({ minimum: 0, maximum: 100_000 }), per_day: s.int({ minimum: 0, maximum: 10_000_000 }) }), tags: ["admin"], dryRun: true }),
  op({ name: "resume_sender", method: "POST", path: "/v1/admin/limits/resume", summary: "Resume an address or credential that was paused automatically", scope: "admin:rates", input: s.obj({ key: s.str({ maxLength: 320 }) }), tags: ["admin"] }),
  op({ name: "list_suppressions", method: "GET", path: "/v1/admin/suppressions", summary: "Recipients not sent to because they bounced or complained", scope: "admin:rates", input: s.obj({}), tags: ["admin"], readOnly: true }),
  op({ name: "delete_suppression", method: "DELETE", path: "/v1/admin/suppressions/{id}", summary: "Allow sending to a suppressed recipient again", scope: "admin:rates", input: s.obj({ id }), tags: ["admin"] }),
  op({ name: "list_audit", method: "GET", path: "/v1/admin/audit", summary: "The audit log, newest first", scope: "admin:audit", input: s.obj({ "actor?": s.str({ maxLength: 200 }), "action?": s.str({ maxLength: 100 }), "cursor?": cursor, "limit?": limit }), tags: ["admin"], readOnly: true }),

  // ---- Admin: capture instances (PLAN §2.1): outside production, mail is captured, not sent
  op({ name: "inject_message", method: "POST", path: "/v1/admin/capture/inbound", summary: "Capture instances only: deliver a raw message as if Email Routing had received it", scope: "admin:routing", input: s.obj({ to: email, from: email, raw: s.str({ minLength: 1, maxLength: 10_000_000, description: "The whole MIME message (.eml)" }) }), tags: ["capture"] }),
  op({ name: "list_captured", method: "GET", path: "/v1/admin/capture/outbox", summary: "Capture instances only: mail that would have been sent, newest first", scope: "admin:routing", input: s.obj({ "cursor?": cursor, "limit?": limit }), tags: ["capture"], readOnly: true }),
  op({ name: "get_captured", method: "GET", path: "/v1/admin/capture/outbox/{id}", summary: "Capture instances only: the MIME source of one captured message", scope: "admin:routing", input: s.obj({ id }), tags: ["capture"], readOnly: true, restOnly: true }),

  // ---- Admin: costs
  op({ name: "get_costs", method: "GET", path: "/v1/admin/costs", summary: "Month-to-date and projected Cloudflare cost by product, modelled vs billed, and top drivers", scope: "admin:costs", input: s.obj({ "month?": s.str({ pattern: "^\\d{4}-\\d{2}$" }) }), tags: ["costs"], readOnly: true }),
  op({ name: "get_usage", method: "GET", path: "/v1/admin/usage", summary: "Metered units and modelled cost grouped by a dimension", scope: "admin:costs", input: s.obj({ "days?": s.int({ minimum: 1, maximum: 366 }), by: s.enum(["product", "domain", "address", "user", "credential", "rule", "feature"]) }), tags: ["costs"], readOnly: true }),
  op({ name: "set_budget", method: "PUT", path: "/v1/admin/budget", summary: "Set the monthly budget and what happens when it is reached", scope: "admin:costs", input: s.obj({ monthly_usd: s.num({ minimum: 0, maximum: 1_000_000 }), "warn_at?": s.num({ minimum: 0.1, maximum: 1 }), "reserve_sends_per_day?": s.int({ minimum: 0, maximum: 100_000 }) }), tags: ["costs"] }),
  op({ name: "refresh_costs", method: "POST", path: "/v1/admin/costs/refresh", summary: "Fetch Cloudflare billable usage and email analytics now", scope: "admin:costs", input: s.obj({}), tags: ["costs"] }),

  // ---- Integrations
  op({ name: "get_subetha", method: "GET", path: "/v1/admin/integrations/subetha", summary: "SubEtha connection settings and mirrors", scope: "admin:routing", input: s.obj({}), tags: ["subetha"], readOnly: true }),
  op({ name: "set_subetha", method: "PUT", path: "/v1/admin/integrations/subetha", summary: "Configure the SubEtha relay, event topic and inbound topic subscriptions", scope: "admin:routing", input: s.obj({ "base_url?": s.str({ maxLength: 300 }), "events_topic?": s.str({ maxLength: 200 }), "inbound?": s.arr(s.obj({ topic: s.str({ maxLength: 200 }), from: email, to: s.arr(email, { minItems: 1, maxItems: 20 }) }), { maxItems: 50 }) }), tags: ["subetha"] }),
  op({ name: "list_mirrors", method: "GET", path: "/v1/integrations/subetha/mirrors", summary: "Mailboxes, labels or threads mirrored into SubEtha Chat rooms", scope: "mail:read", input: s.obj({}), tags: ["subetha"], readOnly: true }),
  op({ name: "create_mirror", method: "POST", path: "/v1/integrations/subetha/mirrors", summary: "Mirror a mailbox, label or thread into a SubEtha Chat room; replies there go out as email", scope: "rules:enable", input: s.obj({ source: s.enum([...MIRROR_SOURCES]), source_id: s.str({ maxLength: 200 }), workspace: s.str({ maxLength: 100 }), channel: s.str({ maxLength: 100 }), "reply_from?": email }), tags: ["subetha"] }),
  op({ name: "delete_mirror", method: "DELETE", path: "/v1/integrations/subetha/mirrors/{id}", summary: "Stop mirroring", scope: "rules:enable", input: s.obj({ id }), tags: ["subetha"] }),
  op({ name: "list_webhooks", method: "GET", path: "/v1/webhooks", summary: "Event webhooks (message.received, message.sent, rule.paused, budget.warning)", scope: "mail:read", input: s.obj({}), tags: ["events"], readOnly: true }),
  op({ name: "create_webhook", method: "POST", path: "/v1/webhooks", summary: "Send signed event notifications to a URL", scope: "rules:enable", also: [{ scope: "mail:read", when: { mailbox: "present" }, why: "limits the webhook to a mailbox the caller can read" }], input: s.obj({ url: s.str({ maxLength: 500, pattern: "^https://" }), events: s.arr(s.enum([...WEBHOOK_EVENTS]), { minItems: 1 }), "mailbox?": id }), tags: ["events"], dryRun: true }),
  op({ name: "delete_webhook", method: "DELETE", path: "/v1/webhooks/{id}", summary: "Delete a webhook", scope: "rules:enable", input: s.obj({ id }), tags: ["events"] }),

  // ---- Export
  op({ name: "export_account", method: "GET", path: "/v1/export", summary: "Everything except message bodies as JSON, with links to each mailbox's mbox", scope: "mail:read", input: s.obj({}), tags: ["export"], readOnly: true }),
  op({ name: "export_mbox", method: "GET", path: "/v1/export/mailboxes/{id}", summary: "A mailbox as an mbox file", scope: "mail:read", input: s.obj({ id }), tags: ["export"], readOnly: true, restOnly: true }),
] as const;

export const OPERATIONS: Operation[] = [...LIST];

export type OperationName = (typeof LIST)[number]["name"];
/** What each operation takes, derived from its input schema. */
export type OperationInputs = { [O in (typeof LIST)[number] as O["name"]]: Infer<O["input"]> };

/**
 * Every scope an operation can need for this input (PLAN §5.1): its own scope and each `also` whose
 * condition the input meets. Without an input, every scope it could need for any input. Optional
 * needs are included only with `optional: true`. A gateway can require these before it calls.
 */
export function scopesFor(operation: Operation | string, input?: Record<string, unknown>, opts: { optional?: boolean } = {}): Scope[] {
  const op = typeof operation === "string" ? OPERATION_BY_NAME.get(operation) : operation;
  if (!op) throw new Error(`no operation ${String(operation)}`);
  const out = new Set<Scope>(op.scope ? [op.scope] : []);
  for (const need of op.also ?? []) {
    if (need.optional && !opts.optional) continue;
    if (input === undefined || needApplies(need, input)) out.add(need.scope);
  }
  return [...out];
}

function needApplies(need: ScopeNeed, input: Record<string, unknown>): boolean {
  return Object.entries(need.when ?? {}).every(([field, cond]) => {
    const v = input[field];
    if (cond === "present") return v !== undefined && v !== null;
    return (cond as readonly unknown[]).includes(v);
  });
}

export const OPERATION_BY_NAME: ReadonlyMap<string, Operation> = new Map(OPERATIONS.map((o) => [o.name, o]));

/** Compile an operation path into a matcher returning its params, or null. */
export function pathMatcher(path: string): (p: string) => Record<string, string> | null {
  const names: string[] = [];
  const re = new RegExp(`^${path.replace(/\{(\w+)\}/g, (_m, n: string) => { names.push(n); return "([^/]+)"; })}$`);
  return (p) => {
    const m = re.exec(p);
    if (!m) return null;
    return Object.fromEntries(names.map((n, i) => [n, decodeURIComponent(m[i + 1]!)]));
  };
}

/** The OpenAPI 3.1 document for a set of operations. */
export function openApi(opts: { serverUrl: string; version: string }): Record<string, unknown> {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const o of OPERATIONS) {
    const params = [...o.path.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!);
    const props = o.input.properties ?? {};
    const inBody = o.method !== "GET" && o.method !== "DELETE";
    const parameters = [
      ...params.map((n) => ({ name: n, in: "path", required: true, schema: props[n] ?? { type: "string" } })),
      ...(!inBody ? Object.entries(props).filter(([k]) => !params.includes(k)).map(([k, v]) => ({ name: k, in: "query", required: (o.input.required ?? []).includes(k), schema: v })) : []),
      ...(o.dryRun ? [{ name: "dry_run", in: "query", required: false, schema: { type: "boolean" } }] : []),
      ...(o.name === "send_message" ? [{ name: "Idempotency-Key", in: "header", required: false, schema: { type: "string", maxLength: 200 } }] : []),
    ];
    const bodyProps = Object.fromEntries(Object.entries(props).filter(([k]) => !params.includes(k)));
    const body = inBody && Object.keys(bodyProps).length
      ? { requestBody: { required: true, content: { "application/json": { schema: { ...o.input, properties: bodyProps, required: (o.input.required ?? []).filter((r) => !params.includes(r)) } } } } }
      : {};
    (paths[o.path.replace(/\{(\w+)\}/g, "{$1}")] ??= {})[o.method.toLowerCase()] = {
      operationId: o.name, summary: o.summary, tags: o.tags,
      ...(parameters.length ? { parameters } : {}), ...body,
      ...(o.scope ? { "x-cloudmail-scope": `cloudmail:${o.scope}` } : {}),
      ...(o.also?.length ? { "x-cloudmail-also": o.also.map((n) => ({ ...n, scope: `cloudmail:${n.scope}` })) } : {}),
      responses: { 200: { description: "OK" }, default: { description: "Error", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } } },
      security: [{ dba: [] }, { session: [] }],
    };
  }
  return {
    openapi: "3.1.0",
    info: { title: "cloudmail", version: opts.version, description: "Agent-friendly email for Cloudflare domains. Every operation is also an MCP tool at /mcp.", license: { name: "MIT" } },
    servers: [{ url: opts.serverUrl }],
    paths,
    components: {
      securitySchemes: {
        dba: { type: "http", scheme: "DBA", description: "devicebasedauth.org device credential with a DPoP proof header, or a Bearer connector/access token" },
        session: { type: "http", scheme: "bearer", description: "Session token from signing in with devicebasedauth.org" },
      },
      schemas: { Error: { type: "object", required: ["error"], properties: { error: { type: "object", required: ["code", "message"], properties: { code: { type: "string" }, message: { type: "string" } } } } } },
    },
  };
}
