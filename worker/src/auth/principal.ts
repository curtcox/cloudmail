import { roleScopes, satisfiedBy, type Role, type Scope } from "@cloudmail/spec";

/** Who is making a request and what they may do. */
export interface Principal {
  userId: string;
  role: Role;
  name: string;
  kind: "session" | "device" | "access" | "connector" | "local" | "gateway";
  /** DBA credential id (or a local stand-in); null for browser sessions. */
  credentialId: string | null;
  deviceName: string | null;
  sessionId: string | null;
  /** Devices, connectors and local agents are agents: their sends may be held for approval. */
  isAgent: boolean;
  /** Fronted mode: the gateway's reference for this call, kept in the audit log. */
  requestId?: string;
  /** For a verified DBA credential, require a newly fetched signed status list. */
  requireFreshStatus?: () => Promise<void>;
  /** Does the principal hold a scope at all (on some resource)? */
  holds(scope: Scope): boolean;
  /** Does it hold a scope for this resource ("mailbox:<id>", "from:<address>")? */
  allows(scope: Scope, resource?: string): boolean;
}

/** A principal limited only by role (browser sessions). */
export function rolePrincipal(base: Omit<Principal, "holds" | "allows" | "requestId">, extra?: Set<Scope>): Principal {
  const scopes = new Set(roleScopes(base.role));
  const limit = extra ?? scopes;
  const has = (s: Scope) => satisfiedBy(s).some((x) => scopes.has(x) && limit.has(x));
  return { ...base, holds: has, allows: (s) => has(s) };
}

const RAW = Symbol("unguarded principal");

/**
 * The principal a handler sees: it may only check scopes its operation declares (scopesFor). An
 * undeclared check is a bug in the declaration; `onUndeclared` reports it (tests and local mode
 * throw, deployments log).
 */
export function guardScopes(p: Principal, declared: ReadonlySet<Scope>, onUndeclared: (scope: Scope) => void): Principal {
  const check = (s: Scope) => { if (!declared.has(s)) onUndeclared(s); };
  const guarded: Principal = {
    ...p,
    holds: (s) => { check(s); return p.holds(s); },
    allows: (s, resource) => { check(s); return p.allows(s, resource); },
  };
  Object.defineProperty(guarded, RAW, { value: p, enumerable: false });
  return guarded;
}

/** The principal without the guard, for reporting what it holds rather than checking it (whoami). */
export function unguarded(p: Principal): Principal {
  return (p as Principal & { [RAW]?: Principal })[RAW] ?? p;
}
