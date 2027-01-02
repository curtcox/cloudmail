// Fronted mode (PLAN §5.1): an operator's gateway reaches cloudmail through the `Front` entrypoint
// of a service binding and asserts who is calling. cloudmail trusts the assertion as far as the
// binding goes, and the front key where one is set (FrontCallOptions), and then applies everything it
// applies to its own principals: role, mailbox membership, agent holds, person-only operations,
// intent policy, throttles and the budget.
import { satisfiedBy, SCOPES, type Role, type Scope } from "./actions.ts";
import { CloudmailError } from "./client.ts";
import { OPERATION_BY_NAME, scopesFor } from "./operations.ts";
import type { CallOperation } from "./results.ts";
import { s, validate, type JsonSchema, type SchemaProblem } from "./schema.ts";

/**
 * The gateway contract (PLAN Q9), as MAJOR.MINOR: what a gateway built against @cloudmail/spec
 * relies on. That is the Front methods, the principal assertion and the operation list. The minor
 * goes up when something is only added (an operation, an optional field). The major goes up when a
 * gateway built for the old contract could break: something removed, renamed, newly required, or
 * changed in meaning. /health and Front.health() report it. cloudmail doesn't refuse a gateway built
 * for another contract; the gateway decides (see contractSatisfies). spec/vectors/contract.json
 * records what each version covers, and a test fails when it changes without a new version.
 */
export const GATEWAY_CONTRACT = "1.1";

/** What /health and Front.health() report. */
export interface Health {
  ok: boolean;
  /** The cloudmail release. */
  version: string;
  mode: "fronted" | "standalone";
  /** The gateway contract this instance serves (GATEWAY_CONTRACT). */
  contract: string;
}

/**
 * Whether an instance serving contract `instance` can serve a gateway built for contract
 * `gateway`: the same major, and at least the gateway's minor.
 */
export function contractSatisfies(instance: string, gateway: string): boolean {
  const parse = (v: string) => { const m = /^(\d+)\.(\d+)$/.exec(v.trim()); return m ? [Number(m[1]), Number(m[2])] as const : null; };
  const i = parse(instance), g = parse(gateway);
  return !!i && !!g && i[0] === g[0] && i[1] >= g[1];
}

/**
 * What the gateway contract covers, for spec/vectors/contract.json: the Front methods, the
 * principal assertion's fields, and each operation's method, path, scope and input fields
 * (required ones marked with !). A change here needs a new GATEWAY_CONTRACT.
 */
export function contractSurface(): { front: string[]; assertion: string[]; operations: Record<string, string> } {
  const fields = (schema: JsonSchema | undefined): string => {
    const props = Object.keys((schema?.properties as Record<string, unknown> | undefined) ?? {}).sort();
    const required = new Set((schema?.required as string[] | undefined) ?? []);
    return props.map((p) => (required.has(p) ? `${p}!` : p)).join(",");
  };
  const operations: Record<string, string> = {};
  for (const name of [...OPERATION_BY_NAME.keys()].sort()) {
    const op = OPERATION_BY_NAME.get(name)!;
    operations[name] = `${op.method} ${op.path} ${op.scope} (${fields(op.input)})`;
  }
  return {
    front: ["call", "events", "health", "image", "request", "stream"],
    assertion: fields(PRINCIPAL_ASSERTION_SCHEMA).split(","),
    operations,
  };
}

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

/** What every Front method but `health` takes last. */
export interface FrontCallOptions {
  /** The instance's FRONT_KEY, where it has one: proof that the caller is the gateway (docs/security.md). */
  key?: string;
}

/**
 * The `Front` entrypoint as a gateway sees it through a service binding (PLAN §5.1).
 * - `call`: any JSON operation.
 * - `stream`: operations whose result is not JSON (raw MIME, attachments, sanitized HTML, mbox).
 * - `events`: a mailbox's live events as Server-Sent Events.
 * - `image`: a signed image-proxy fetch (the URLs `get_message_html` puts in its HTML).
 * - `request`: the REST surface (/v1/…) for an asserted principal, for an embedded UI.
 * - `health`: what /health reports, including the gateway contract. It takes no key.
 */
export interface FrontBinding {
  call<T = unknown>(operation: string, input: Record<string, unknown>, principal: PrincipalAssertion, opts?: FrontCallOptions & { idempotencyKey?: string }): Promise<FrontResult<T>>;
  stream(operation: string, input: Record<string, unknown>, principal: PrincipalAssertion, opts?: FrontCallOptions): Promise<Response>;
  events(mailbox: string | null, principal: PrincipalAssertion, opts?: FrontCallOptions): Promise<Response>;
  image(url: string, signature: string, opts?: FrontCallOptions): Promise<Response>;
  request(request: Request, principal: PrincipalAssertion, opts?: FrontCallOptions): Promise<Response>;
  health(): Promise<Health>;
}

export interface FrontClientOptions extends FrontCallOptions {
  /**
   * Check `scopesFor(operation, input)` against the asserted scopes before calling, and refuse
   * locally when one is missing: a gateway's own, stronger check. Off by default, since cloudmail
   * checks anyway.
   */
  precheck?: boolean;
}

async function errorFrom(res: Response): Promise<CloudmailError> {
  let body: { error?: { code?: string; message?: string } } = {};
  try { body = (await res.json()) as typeof body; } catch { /* not JSON */ }
  return new CloudmailError(res.status, body);
}

/**
 * A client for a fronted instance through its service binding, acting for one principal.
 * Errors are thrown as CloudmailError, as the HTTP client does.
 *
 *   const mail = createFrontClient(env.CLOUDMAIL, { subject, agent: false, scopes: ["mail:read"] });
 *   const { threads } = await mail.call("list_threads", { q: "is:unread" });
 */
export function createFrontClient(binding: FrontBinding, principal: PrincipalAssertion, opts: FrontClientOptions = {}) {
  const proof: FrontCallOptions = opts.key === undefined ? {} : { key: opts.key };
  const precheck = (operation: string, input: Record<string, unknown>) => {
    if (!opts.precheck) return;
    if (!OPERATION_BY_NAME.has(operation)) throw new CloudmailError(404, { error: { code: "not_found", message: `no operation ${operation}` } });
    const asserted = new Set(assertedScopes(principal));
    const missing = scopesFor(operation, input).filter((sc) => !satisfiedBy(sc).some((x) => asserted.has(x)));
    if (missing.length) throw new CloudmailError(403, { error: { code: "forbidden", message: `${operation} needs ${missing.map((m) => `cloudmail:${m}`).join(", ")}`, reason: "missing_scope", scopes: missing } });
  };
  return {
    principal,
    /** The same client acting for someone else. */
    as: (other: PrincipalAssertion) => createFrontClient(binding, other, opts),
    call: (async (operation: string, input: Record<string, unknown> = {}, extra: { idempotencyKey?: string } = {}): Promise<unknown> => {
      precheck(operation, input);
      const r = await binding.call(operation, input, principal, { ...extra, ...proof });
      if (!r.ok) throw new CloudmailError(r.status, { error: r.error });
      return r.result;
    }) as CallOperation<{ idempotencyKey?: string }>,
    async stream(operation: string, input: Record<string, unknown> = {}): Promise<Response> {
      precheck(operation, input);
      const res = await binding.stream(operation, input, principal, proof);
      if (!res.ok) throw await errorFrom(res);
      return res;
    },
    async events(mailbox: string | null = null): Promise<Response> {
      const res = await binding.events(mailbox, principal, proof);
      if (!res.ok) throw await errorFrom(res);
      return res;
    },
    image: (url: string, signature: string) => binding.image(url, signature, proof),
    request: (request: Request) => binding.request(request, principal, proof),
    health: () => binding.health(),
  };
}

export type FrontClient = ReturnType<typeof createFrontClient>;

export type { Role };
