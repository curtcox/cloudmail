// Fronted mode (PLAN §5.1): an operator's gateway reaches cloudmail through the `Front` entrypoint
// of a service binding and asserts who is calling. cloudmail trusts the assertion as far as the
// binding goes (only Workers the account owner binds can call it) and then applies everything it
// applies to its own principals: role, mailbox membership, agent holds, person-only operations,
// intent policy, throttles and the budget.
import { satisfiedBy, SCOPES, type Role, type Scope } from "./actions.ts";
import { s, validate, type JsonSchema, type SchemaProblem } from "./schema.ts";

/** Who the gateway says is calling. */
export interface PrincipalAssertion {
  /** The gateway's stable id for the person, such as a devicebasedauth.org account. */
  subject: string;
  display_name?: string;
  /** The gateway's id for the credential in use; agents are throttled and held by it. */
  credential_id?: string | null;
  device_name?: string | null;
  /** An agent: its sends may be held for approval, and it can't do person-only things. */
  agent: boolean;
  /** cloudmail scopes the gateway allows for this call ("mail:read" or "cloudmail:mail:read"). */
  scopes: string[];
  /** Optional resource limits, such as "mailbox:<id>", "from:<address>" or "label:<name>". */
  resources?: string[];
  /** The gateway's reference for this call, kept in cloudmail's audit log. */
  request_id?: string;
}

export const PRINCIPAL_ASSERTION_SCHEMA: JsonSchema = s.obj({
  subject: s.str({ minLength: 1, maxLength: 200 }),
  "display_name?": s.str({ maxLength: 100 }),
  "credential_id?": s.str({ minLength: 1, maxLength: 200, pattern: "^[\\w.:@-]+$" }),
  "device_name?": s.str({ maxLength: 100 }),
  agent: s.bool(),
  scopes: s.arr(s.str({ minLength: 1, maxLength: 100 }), { maxItems: 100 }),
  "resources?": s.arr(s.str({ minLength: 1, maxLength: 400, pattern: "^[a-z]+:.+$" }), { maxItems: 500 }),
  "request_id?": s.str({ maxLength: 200 }),
}, { additionalProperties: true });

/** Problems with an assertion; empty when cloudmail can act on it. Unknown fields are ignored. */
export function checkAssertion(value: unknown): SchemaProblem[] {
  const v = value && typeof value === "object" ? Object.fromEntries(Object.entries(value).filter(([, x]) => x !== null)) : value;
  return validate(PRINCIPAL_ASSERTION_SCHEMA, v).problems;
}

/** The cloudmail scopes an assertion names; others (another service's) are ignored. */
export function assertedScopes(a: Pick<PrincipalAssertion, "scopes">): Scope[] {
  const out = new Set<Scope>();
  for (const raw of a.scopes) {
    const name = raw.startsWith("cloudmail:") ? raw.slice("cloudmail:".length) : raw;
    if ((SCOPES as readonly string[]).includes(name)) out.add(name as Scope);
  }
  return [...out];
}

/**
 * Does the assertion allow `scope` for a person with `roleScopes`? Both must: the gateway's scope
 * list and the role. A broader scope satisfies a narrower one (admin:rates → admin:rates:tighten).
 */
export function frontHolds(a: Pick<PrincipalAssertion, "scopes">, roleScopes: readonly Scope[], scope: Scope): boolean {
  const asserted = new Set(assertedScopes(a));
  const role = new Set(roleScopes);
  return satisfiedBy(scope).some((x) => asserted.has(x) && role.has(x));
}

/**
 * Does the assertion's resource list allow a resource? Resources limit per kind: listing any
 * "mailbox:" resource limits mailboxes to those listed and leaves other kinds unlimited. A
 * trailing "*" matches a prefix. No list, or no resource asked about, allows.
 */
export function frontResourceAllows(resources: readonly string[] | undefined, resource: string | undefined): boolean {
  if (!resources || resource === undefined) return true;
  const kind = resource.slice(0, resource.indexOf(":") + 1);
  const sameKind = resources.filter((r) => r.startsWith(kind));
  if (!sameKind.length) return true;
  return sameKind.some((r) => (r.endsWith("*") ? resource.startsWith(r.slice(0, -1)) : r === resource));
}

/** What `Front.call` returns: the operation's result, or a typed error (spec/errors.json). */
export type FrontResult<T = unknown> =
  | { ok: true; result: T }
  | { ok: false; status: number; error: { code: string; message: string; [k: string]: unknown } };

/**
 * The `Front` entrypoint as a gateway sees it through a service binding (PLAN §5.1).
 * - `call`: any JSON operation.
 * - `stream`: operations whose result is not JSON (raw MIME, attachments, sanitized HTML, mbox).
 * - `events`: a mailbox's live events as Server-Sent Events.
 * - `image`: a signed image-proxy fetch (the URLs `get_message_html` puts in its HTML).
 * - `request`: the REST surface (/v1/…) for an asserted principal, for an embedded UI.
 * - `health`: what /health reports.
 */
export interface FrontBinding {
  call<T = unknown>(operation: string, input: Record<string, unknown>, principal: PrincipalAssertion): Promise<FrontResult<T>>;
  stream(operation: string, input: Record<string, unknown>, principal: PrincipalAssertion): Promise<Response>;
  events(mailbox: string | null, principal: PrincipalAssertion): Promise<Response>;
  image(url: string, signature: string): Promise<Response>;
  request(request: Request, principal: PrincipalAssertion): Promise<Response>;
  health(): Promise<{ ok: boolean; version: string; mode: "fronted" | "standalone" }>;
}

export type { Role };
