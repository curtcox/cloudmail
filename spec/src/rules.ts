// The rule language (PLAN §7.1): JSON that matches a message and lists actions. Rules are data, so
// they can be shown, diffed, validated, dry-run and evaluated identically by the Worker, the CLI
// and the conformance vectors in spec/vectors/rules.json.

/** What a rule can see about one message. Built once per message by the pipeline. */
export interface MailFacts {
  /** Sender address, lower case. */
  from: string;
  fromName: string;
  to: string[];
  cc: string[];
  /** The envelope recipient this copy was delivered for, lower case. */
  recipient: string;
  subject: string;
  /** Plain-text body, truncated by the caller. */
  text: string;
  /** Header names lower case; repeated headers joined with "\n". */
  headers: Record<string, string>;
  size: number;
  attachments: { filename: string; contentType: string; size: number }[];
  auth: { spf?: string; dkim?: string; dmarc?: string };
  labels: string[];
  /** Milliseconds since the epoch. */
  date: number;
  knownContact: boolean;
  /** Filled in only when some rule uses an ai matcher and AI classification is on. */
  ai?: { category?: string };
}

export type StrMatch =
  | string
  | { equals: string }
  | { contains: string }
  | { starts_with: string }
  | { ends_with: string }
  | { regex: string; flags?: string }
  | { in: string[] }
  | { domain: string }
  | { domain_in: string[] };

export type Matcher =
  | { all: Matcher[] }
  | { any: Matcher[] }
  | { not: Matcher }
  | { from: StrMatch }
  | { from_name: StrMatch }
  | { to: StrMatch }
  | { cc: StrMatch }
  | { recipient: StrMatch }
  | { subject: StrMatch }
  | { body: StrMatch }
  | { header: { name: string; match?: StrMatch } }
  | { attachment: { has?: boolean; filename?: StrMatch; content_type?: StrMatch } }
  | { size: { gt?: number; lt?: number } }
  | { auth: { spf?: string; dkim?: string; dmarc?: string } }
  | { label: string }
  | { known_contact: boolean }
  | { ai: { category: StrMatch } }
  | { always: true };

export interface ActionPayloads {
  label: string;
  remove_label: string;
  archive: true;
  star: true;
  mark_read: true;
  trash: true;
  deliver: string;
  forward: string;
  reply: { text: string; subject?: string };
  drop: true;
  webhook: { url: string };
  "subetha.publish": { topic: string; title?: string; priority?: number };
  call: string;
  stop: true;
}

export const ACTION_KINDS = ["label", "remove_label", "archive", "star", "mark_read", "trash", "deliver", "forward", "reply", "drop", "webhook", "subetha.publish", "call", "stop"] as const;
export type ActionKind = (typeof ACTION_KINDS)[number];

/** One single-key action object, derived from ActionPayloads. */
export type ActionOf<K extends ActionKind> = { [P in K]: ActionPayloads[K] };
export type Action = { [K in ActionKind]: ActionOf<K> }[ActionKind];

/** Discriminated form of Action for exhaustive switches without casts. */
export type ActionEntry = { [K in ActionKind]: { kind: K; value: ActionPayloads[K] } }[ActionKind];

export interface Rule {
  name: string;
  description?: string;
  match: Matcher;
  actions: Action[];
}

export interface ActionDescriptor<K extends ActionKind = ActionKind> {
  /** Whether the action stays inside the account (undoable), leaves/loses mail, or delegates (call). */
  reversibility: "reversible" | "irreversible" | "delegated";
  /** Only admin-scope rules may use this action. */
  adminOnly: boolean;
  /** Requires a delivered message in a mailbox (cannot run in a route function before delivery). */
  needsMessage: boolean;
  /** Hides matching mail from the inbox (flagged during review and dry runs). */
  hidesFromInbox: boolean;
  validate: (value: unknown, path: string, problem: (path: string, message: string) => void) => void;
  destination: (value: ActionPayloads[K]) => string | null;
  describe: (value: ActionPayloads[K]) => string;
  schema: Record<string, unknown>;
}

export const EMAIL_RE = /^[^\s@<>()",;:]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;
export const LIMITS = { name: 100, regex: 500, depth: 8, nodes: 200, actions: 20, text: 10_000, list: 200 };

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

const validateName = (v: unknown, path: string, p: (path: string, message: string) => void) => {
  if (typeof v !== "string" || !v.trim() || v.length > 200) p(path, "a non-empty name");
};
const validateTrue = (v: unknown, path: string, p: (path: string, message: string) => void) => {
  if (v !== true) p(path, "true");
};
const noDest = (): null => null;

/** Single source of truth for every rule action kind. */
export const ACTION_DESCRIPTORS: { readonly [K in ActionKind]: ActionDescriptor<K> } = {
  label: {
    reversibility: "reversible", adminOnly: false, needsMessage: true, hidesFromInbox: false,
    validate: validateName, destination: noDest, describe: (v) => `label it "${v}"`,
    schema: { type: "string" },
  },
  remove_label: {
    reversibility: "reversible", adminOnly: false, needsMessage: true, hidesFromInbox: false,
    validate: validateName, destination: noDest, describe: (v) => `remove the label "${v}"`,
    schema: { type: "string" },
  },
  archive: {
    reversibility: "reversible", adminOnly: false, needsMessage: true, hidesFromInbox: true,
    validate: validateTrue, destination: noDest, describe: () => "archive it (skip the inbox)",
    schema: { const: true },
  },
  star: {
    reversibility: "reversible", adminOnly: false, needsMessage: true, hidesFromInbox: false,
    validate: validateTrue, destination: noDest, describe: () => "star it",
    schema: { const: true },
  },
  mark_read: {
    reversibility: "reversible", adminOnly: false, needsMessage: true, hidesFromInbox: true,
    validate: validateTrue, destination: noDest, describe: () => "mark it read",
    schema: { const: true },
  },
  trash: {
    reversibility: "reversible", adminOnly: false, needsMessage: true, hidesFromInbox: true,
    validate: validateTrue, destination: noDest, describe: () => "move it to trash",
    schema: { const: true },
  },
  deliver: {
    reversibility: "reversible", adminOnly: false, needsMessage: false, hidesFromInbox: false,
    validate: validateName, destination: noDest, describe: (v) => `also deliver it to mailbox ${v}`,
    schema: { type: "string" },
  },
  forward: {
    reversibility: "irreversible", adminOnly: false, needsMessage: false, hidesFromInbox: false,
    validate: (v, path, p) => { if (typeof v !== "string" || !EMAIL_RE.test(v)) p(path, "an email address"); },
    destination: (v) => v.toLowerCase(),
    describe: (v) => `forward it to ${v}`,
    schema: { type: "string", format: "email" },
  },
  reply: {
    reversibility: "irreversible", adminOnly: false, needsMessage: false, hidesFromInbox: false,
    validate: (v, path, p) => {
      if (!isObj(v) || typeof v.text !== "string" || !v.text.trim() || v.text.length > LIMITS.text) p(path, "{ text, subject? }");
      else if (v.subject !== undefined && (typeof v.subject !== "string" || v.subject.length > 998)) p(`${path}.subject`, "a string");
    },
    destination: () => "reply",
    describe: () => "send an automatic reply to the sender",
    schema: { type: "object", required: ["text"], properties: { text: { type: "string" }, subject: { type: "string" } } },
  },
  drop: {
    reversibility: "irreversible", adminOnly: true, needsMessage: true, hidesFromInbox: true,
    validate: validateTrue,
    destination: () => "drop",
    describe: () => "delete it without delivering it",
    schema: { const: true },
  },
  webhook: {
    reversibility: "irreversible", adminOnly: false, needsMessage: false, hidesFromInbox: false,
    validate: (v, path, p) => {
      if (!isObj(v) || typeof v.url !== "string" || !/^https:\/\/[^\s/]+/.test(v.url)) p(path, "{ url } with an https URL");
    },
    destination: (v) => v.url,
    describe: (v) => `send its contents to ${v.url}`,
    schema: { type: "object", required: ["url"], properties: { url: { type: "string", format: "uri" } } },
  },
  "subetha.publish": {
    reversibility: "irreversible", adminOnly: false, needsMessage: false, hidesFromInbox: false,
    validate: (v, path, p) => {
      if (!isObj(v) || typeof v.topic !== "string" || !v.topic) p(path, "{ topic, title?, priority? }");
      else if (v.priority !== undefined && (typeof v.priority !== "number" || v.priority < 1 || v.priority > 5)) p(`${path}.priority`, "1 to 5");
    },
    destination: (v) => v.topic,
    describe: (v) => `notify SubEtha topic ${v.topic}`,
    schema: { type: "object", required: ["topic"], properties: { topic: { type: "string" }, title: { type: "string" }, priority: { type: "integer", minimum: 1, maximum: 5 } } },
  },
  call: {
    reversibility: "delegated", adminOnly: false, needsMessage: false, hidesFromInbox: false,
    validate: validateName, destination: noDest, describe: (v) => `run function ${v}`,
    schema: { type: "string" },
  },
  stop: {
    reversibility: "reversible", adminOnly: false, needsMessage: false, hidesFromInbox: false,
    validate: validateTrue, destination: noDest, describe: () => "stop processing later rules",
    schema: { const: true },
  },
};

/** Actions whose effect stays inside the account and can be undone from a trace. */
export const REVERSIBLE: ReadonlySet<ActionKind> = new Set(ACTION_KINDS.filter((k) => ACTION_DESCRIPTORS[k].reversibility === "reversible"));
/** Actions that send data out of the account or lose mail: they need a second confirmation. */
export const IRREVERSIBLE: ReadonlySet<ActionKind> = new Set(ACTION_KINDS.filter((k) => ACTION_DESCRIPTORS[k].reversibility === "irreversible"));
/** Actions only admin-scope rules may use. */
export const ADMIN_ONLY: ReadonlySet<ActionKind> = new Set(ACTION_KINDS.filter((k) => ACTION_DESCRIPTORS[k].adminOnly));

export const actionKind = (a: Action): ActionKind => Object.keys(a)[0] as ActionKind;

/** Unpack an Action into a discriminated { kind, value } entry so switches narrow cleanly. */
export function unpackAction(a: Action): ActionEntry {
  const kind = actionKind(a);
  return { kind, value: (a as Record<string, unknown>)[kind] } as ActionEntry;
}

/** The destination an action reaches that must be confirmed before going live, or null. */
export function actionDestination(a: Action): string | null {
  const kind = actionKind(a);
  const desc = ACTION_DESCRIPTORS[kind] as ActionDescriptor;
  return desc.destination((a as Record<string, unknown>)[kind] as never);
}

/** Plain-language description of one action. */
export function describeAction(a: Action): string {
  const kind = actionKind(a);
  const desc = ACTION_DESCRIPTORS[kind] as ActionDescriptor | undefined;
  return desc ? desc.describe((a as Record<string, unknown>)[kind] as never) : kind;
}

const MATCHER_KEYS = ["all", "any", "not", "from", "from_name", "to", "cc", "recipient", "subject", "body", "header", "attachment", "size", "auth", "label", "known_contact", "ai", "always"] as const;
const STR_KEYS = ["equals", "contains", "starts_with", "ends_with", "regex", "in", "domain", "domain_in"] as const;
const AUTH_VALUES = ["pass", "fail", "softfail", "neutral", "none", "temperror", "permerror"];

export interface RuleProblem { path: string; message: string }

/** Validate a rule's shape. Returns every problem found; an empty list means the rule is valid. */
export function validateRule(input: unknown, opts: { admin?: boolean } = {}): RuleProblem[] {
  const problems: RuleProblem[] = [];
  const p = (path: string, message: string): void => { problems.push({ path, message }); };
  if (!isObj(input)) return [{ path: "", message: "a rule is an object" }];
  for (const k of Object.keys(input)) if (!["name", "description", "match", "actions"].includes(k)) p(k, "unknown field");
  if (typeof input.name !== "string" || !input.name.trim() || input.name.length > LIMITS.name) p("name", `a name of 1 to ${LIMITS.name} characters is required`);
  if (input.description !== undefined && (typeof input.description !== "string" || input.description.length > 1000)) p("description", "at most 1000 characters");
  let nodes = 0;
  const str = (v: unknown, path: string) => {
    if (typeof v === "string") { if (v.length > LIMITS.text) p(path, "too long"); return; }
    if (!isObj(v)) return p(path, "a string or a string matcher object");
    const keys = Object.keys(v).filter((k) => k !== "flags");
    if (keys.length !== 1 || !STR_KEYS.includes(keys[0] as (typeof STR_KEYS)[number])) return p(path, `exactly one of ${STR_KEYS.join(", ")}`);
    const k = keys[0]!;
    const val = v[k];
    if (k === "in" || k === "domain_in") {
      if (!Array.isArray(val) || val.length === 0 || val.length > LIMITS.list || val.some((x) => typeof x !== "string")) p(`${path}.${k}`, `a list of 1 to ${LIMITS.list} strings`);
    } else if (typeof val !== "string") p(`${path}.${k}`, "a string");
    if (k === "regex" && typeof val === "string") {
      if (val.length > LIMITS.regex) p(`${path}.regex`, `at most ${LIMITS.regex} characters`);
      try { new RegExp(val, typeof v.flags === "string" ? v.flags : "i"); } catch (e) { p(`${path}.regex`, `invalid: ${(e as Error).message}`); }
      if (v.flags !== undefined && (typeof v.flags !== "string" || !/^[imsu]*$/.test(v.flags))) p(`${path}.flags`, "only i, m, s and u");
    } else if (v.flags !== undefined) p(`${path}.flags`, "flags only go with regex");
  };
  const matcher = (m: unknown, path: string, depth: number): void => {
    if (++nodes > LIMITS.nodes) { if (nodes === LIMITS.nodes + 1) p(path, `at most ${LIMITS.nodes} matcher nodes`); return; }
    if (depth > LIMITS.depth) return p(path, `nested at most ${LIMITS.depth} deep`);
    if (!isObj(m)) return p(path, "a matcher is an object");
    const keys = Object.keys(m);
    if (keys.length !== 1 || !MATCHER_KEYS.includes(keys[0] as (typeof MATCHER_KEYS)[number])) return p(path, `exactly one of ${MATCHER_KEYS.join(", ")}`);
    const k = keys[0]!;
    const v = m[k];
    const sub = `${path}.${k}`;
    switch (k) {
      case "all": case "any":
        if (!Array.isArray(v) || v.length === 0) return p(sub, "a non-empty list of matchers");
        v.forEach((x, i) => matcher(x, `${sub}[${i}]`, depth + 1));
        return;
      case "not": return matcher(v, sub, depth + 1);
      case "from": case "from_name": case "to": case "cc": case "recipient": case "subject": case "body": return str(v, sub);
      case "header":
        if (!isObj(v) || typeof v.name !== "string" || !/^[!-9;-~]+$/.test(v.name)) return p(sub, "{ name, match? } with a valid header name");
        if (v.match !== undefined) str(v.match, `${sub}.match`);
        return;
      case "attachment":
        if (!isObj(v) || Object.keys(v).length === 0) return p(sub, "{ has?, filename?, content_type? }");
        if (v.has !== undefined && typeof v.has !== "boolean") p(`${sub}.has`, "a boolean");
        if (v.filename !== undefined) str(v.filename, `${sub}.filename`);
        if (v.content_type !== undefined) str(v.content_type, `${sub}.content_type`);
        return;
      case "size":
        if (!isObj(v) || (v.gt === undefined && v.lt === undefined)) return p(sub, "{ gt?, lt? } in bytes");
        for (const b of ["gt", "lt"] as const) if (v[b] !== undefined && (typeof v[b] !== "number" || !Number.isFinite(v[b]) || (v[b] as number) < 0)) p(`${sub}.${b}`, "a non-negative number");
        return;
      case "auth":
        if (!isObj(v) || Object.keys(v).length === 0) return p(sub, "{ spf?, dkim?, dmarc? }");
        for (const [ak, av] of Object.entries(v)) {
          if (!["spf", "dkim", "dmarc"].includes(ak)) p(`${sub}.${ak}`, "unknown check");
          else if (typeof av !== "string" || !AUTH_VALUES.includes(av)) p(`${sub}.${ak}`, `one of ${AUTH_VALUES.join(", ")}`);
        }
        return;
      case "label": if (typeof v !== "string" || !v) p(sub, "a label name"); return;
      case "known_contact": if (typeof v !== "boolean") p(sub, "a boolean"); return;
      case "ai": if (!isObj(v) || v.category === undefined) return p(sub, "{ category }"); return str(v.category, `${sub}.category`);
      case "always": if (v !== true) p(sub, "true"); return;
    }
  };
  if (input.match === undefined) p("match", "required");
  else matcher(input.match, "match", 0);
  if (!Array.isArray(input.actions) || input.actions.length === 0 || input.actions.length > LIMITS.actions) p("actions", `a list of 1 to ${LIMITS.actions} actions`);
  else input.actions.forEach((a, i) => {
    const path = `actions[${i}]`;
    if (!isObj(a) || Object.keys(a).length !== 1) return p(path, "an action is an object with one key");
    const k = Object.keys(a)[0]! as ActionKind;
    const v = a[k];
    if (!ACTION_KINDS.includes(k)) return p(path, `unknown action ${k}; one of ${ACTION_KINDS.join(", ")}`);
    const desc = ACTION_DESCRIPTORS[k];
    if (desc.adminOnly && !opts.admin) p(path, `${k} is only allowed in admin rules`);
    desc.validate(v, path, p);
  });
  return problems;
}

const domainOf = (addr: string) => addr.slice(addr.lastIndexOf("@") + 1).toLowerCase();

/** Does one string satisfy a string matcher? Comparisons ignore case. */
export function matchStr(m: StrMatch, value: string): boolean {
  const v = value.toLowerCase();
  if (typeof m === "string") return v.includes(m.toLowerCase());
  if ("equals" in m) return v === m.equals.toLowerCase();
  if ("contains" in m) return v.includes(m.contains.toLowerCase());
  if ("starts_with" in m) return v.startsWith(m.starts_with.toLowerCase());
  if ("ends_with" in m) return v.endsWith(m.ends_with.toLowerCase());
  if ("regex" in m) return new RegExp(m.regex, m.flags ?? "i").test(value);
  if ("in" in m) return m.in.some((x) => x.toLowerCase() === v);
  if ("domain" in m) { const d = domainOf(v); const want = m.domain.toLowerCase(); return d === want || d.endsWith(`.${want}`); }
  if ("domain_in" in m) { const d = domainOf(v); return m.domain_in.some((x) => { const w = x.toLowerCase(); return d === w || d.endsWith(`.${w}`); }); }
  return false;
}

const anyStr = (m: StrMatch, values: string[]) => values.some((x) => matchStr(m, x));

/** Does a message satisfy a matcher? */
export function matches(m: Matcher, f: MailFacts): boolean {
  if ("all" in m) return m.all.every((x) => matches(x, f));
  if ("any" in m) return m.any.some((x) => matches(x, f));
  if ("not" in m) return !matches(m.not, f);
  if ("from" in m) return matchStr(m.from, f.from);
  if ("from_name" in m) return matchStr(m.from_name, f.fromName);
  if ("to" in m) return anyStr(m.to, f.to);
  if ("cc" in m) return anyStr(m.cc, f.cc);
  if ("recipient" in m) return matchStr(m.recipient, f.recipient);
  if ("subject" in m) return matchStr(m.subject, f.subject);
  if ("body" in m) return matchStr(m.body, f.text);
  if ("header" in m) {
    const h = f.headers[m.header.name.toLowerCase()];
    if (h === undefined) return false;
    return m.header.match === undefined || matchStr(m.header.match, h);
  }
  if ("attachment" in m) {
    const a = m.attachment;
    if (a.has === false) return f.attachments.length === 0;
    if (a.filename === undefined && a.content_type === undefined) return f.attachments.length > 0;
    return f.attachments.some((x) => (a.filename === undefined || matchStr(a.filename, x.filename)) && (a.content_type === undefined || matchStr(a.content_type, x.contentType)));
  }
  if ("size" in m) return (m.size.gt === undefined || f.size > m.size.gt) && (m.size.lt === undefined || f.size < m.size.lt);
  if ("auth" in m) return Object.entries(m.auth).every(([k, want]) => (f.auth[k as keyof MailFacts["auth"]] ?? "none") === want);
  if ("label" in m) return f.labels.some((l) => l.toLowerCase() === m.label.toLowerCase());
  if ("known_contact" in m) return f.knownContact === m.known_contact;
  if ("ai" in m) return f.ai?.category !== undefined && matchStr(m.ai.category, f.ai.category);
  if ("always" in m) return true;
  return false;
}

/** True when any matcher in the tree needs AI classification. */
export function usesAi(m: Matcher): boolean {
  if ("all" in m) return m.all.some(usesAi);
  if ("any" in m) return m.any.some(usesAi);
  if ("not" in m) return usesAi(m.not);
  return "ai" in m;
}

export interface RuleOutcome {
  matched: boolean;
  actions: Action[];
  stop: boolean;
}

/** Update a label list with any label/remove_label actions so later rules see earlier changes. */
export function applyLabelActions(labels: string[], actions: Action[]): string[] {
  let next = labels;
  for (const a of actions) {
    if ("label" in a && !next.includes(a.label)) next = [...next, a.label];
    if ("remove_label" in a) next = next.filter((l) => l !== a.remove_label);
  }
  return next;
}

/** Evaluate a list of rules in order. `stop` ends evaluation after the rule that has it. */
export function evaluateRules(rules: { id: string; rule: Rule }[], f: MailFacts): { id: string; outcome: RuleOutcome }[] {
  const out: { id: string; outcome: RuleOutcome }[] = [];
  const facts = { ...f, labels: [...f.labels] };
  for (const { id, rule } of rules) {
    const matched = matches(rule.match, facts);
    const actions = matched ? rule.actions.filter((a) => actionKind(a) !== "stop") : [];
    const stop = matched && rule.actions.some((a) => actionKind(a) === "stop");
    out.push({ id, outcome: { matched, actions, stop } });
    // Later rules see labels added by earlier ones, the way a person reading the rules would expect.
    facts.labels = applyLabelActions(facts.labels, actions);
    if (stop) break;
  }
  return out;
}

/** JSON Schema for a rule (published at /v1/schemas/rule.json and used by MCP tool inputs). */
export const RULE_SCHEMA = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  $id: "urn:cloudmail:schemas:rule",
  title: "cloudmail rule",
  type: "object",
  required: ["name", "match", "actions"],
  additionalProperties: false,
  properties: {
    name: { type: "string", minLength: 1, maxLength: LIMITS.name },
    description: { type: "string", maxLength: 1000 },
    match: { $ref: "#/$defs/matcher" },
    actions: { type: "array", minItems: 1, maxItems: LIMITS.actions, items: { $ref: "#/$defs/action" } },
  },
  $defs: {
    str: {
      oneOf: [
        { type: "string" },
        ...["equals", "contains", "starts_with", "ends_with", "domain"].map((k) => ({ type: "object", required: [k], additionalProperties: false, properties: { [k]: { type: "string" } } })),
        { type: "object", required: ["regex"], additionalProperties: false, properties: { regex: { type: "string", maxLength: LIMITS.regex }, flags: { type: "string", pattern: "^[imsu]*$" } } },
        ...["in", "domain_in"].map((k) => ({ type: "object", required: [k], additionalProperties: false, properties: { [k]: { type: "array", items: { type: "string" }, minItems: 1 } } })),
      ],
    },
    matcher: {
      type: "object", minProperties: 1, maxProperties: 1,
      properties: {
        all: { type: "array", minItems: 1, items: { $ref: "#/$defs/matcher" } },
        any: { type: "array", minItems: 1, items: { $ref: "#/$defs/matcher" } },
        not: { $ref: "#/$defs/matcher" },
        from: { $ref: "#/$defs/str" }, from_name: { $ref: "#/$defs/str" }, to: { $ref: "#/$defs/str" }, cc: { $ref: "#/$defs/str" },
        recipient: { $ref: "#/$defs/str" }, subject: { $ref: "#/$defs/str" }, body: { $ref: "#/$defs/str" },
        header: { type: "object", required: ["name"], properties: { name: { type: "string" }, match: { $ref: "#/$defs/str" } } },
        attachment: { type: "object", properties: { has: { type: "boolean" }, filename: { $ref: "#/$defs/str" }, content_type: { $ref: "#/$defs/str" } } },
        size: { type: "object", properties: { gt: { type: "number" }, lt: { type: "number" } } },
        auth: { type: "object", properties: { spf: { type: "string" }, dkim: { type: "string" }, dmarc: { type: "string" } } },
        label: { type: "string" }, known_contact: { type: "boolean" },
        ai: { type: "object", required: ["category"], properties: { category: { $ref: "#/$defs/str" } } },
        always: { const: true },
      },
      additionalProperties: false,
    },
    action: {
      type: "object", minProperties: 1, maxProperties: 1, additionalProperties: false,
      properties: Object.fromEntries(ACTION_KINDS.map((k) => [k, ACTION_DESCRIPTORS[k].schema])) as { [K in ActionKind]: Record<string, unknown> },
    },
  },
} as const;

/** A compact description of the rule language, for model prompts. */
export function describeRuleSchemaForPrompt(): string {
  return [
    `A rule is {"name": string, "match": Matcher, "actions": Action[]}.`,
    `Matcher is exactly one of: {"all": [Matcher]}, {"any": [Matcher]}, {"not": Matcher}, {"always": true}, {"from"|"from_name"|"to"|"cc"|"recipient"|"subject"|"body": StrMatch}, {"header": {"name": string, "match"?: StrMatch}}, {"attachment": {"has"?: boolean, "filename"?: StrMatch, "content_type"?: StrMatch}}, {"size": {"gt"?: bytes, "lt"?: bytes}}, {"auth": {"spf"|"dkim"|"dmarc": "pass"|"fail"|...}}, {"label": string}, {"known_contact": boolean}, {"ai": {"category": StrMatch}}.`,
    `StrMatch is a string (contains, case-insensitive) or exactly one of {"equals"}, {"contains"}, {"starts_with"}, {"ends_with"}, {"regex", "flags"?}, {"in": [..]}, {"domain"}, {"domain_in": [..]}.`,
    `Action is exactly one of: {"label": name}, {"remove_label": name}, {"archive": true}, {"star": true}, {"mark_read": true}, {"trash": true}, {"forward": email}, {"reply": {"text": string}}, {"webhook": {"url": https-url}}, {"subetha.publish": {"topic": string}}, {"stop": true}.`,
  ].join(" ");
}
