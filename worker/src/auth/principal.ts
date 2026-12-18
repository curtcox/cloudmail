import { roleScopes, type Role, type Scope } from "@cloudmail/spec";

/** Who is making a request and what they may do. */
export interface Principal {
  userId: string;
  role: Role;
  name: string;
  kind: "session" | "device" | "access" | "connector" | "local";
  /** DBA credential id (or a local stand-in); null for browser sessions. */
  credentialId: string | null;
  deviceName: string | null;
  sessionId: string | null;
  /** Devices, connectors and local agents are agents: their sends may be held for approval. */
  isAgent: boolean;
  /** Does the principal hold a scope at all (on some resource)? */
  holds(scope: Scope): boolean;
  /** Does it hold a scope for this resource ("mailbox:<id>", "from:<address>")? */
  allows(scope: Scope, resource?: string): boolean;
}

/** A principal limited only by role (browser sessions). */
export function rolePrincipal(base: Omit<Principal, "holds" | "allows">, extra?: Set<Scope>): Principal {
  const scopes = new Set(roleScopes(base.role));
  const limit = extra ?? scopes;
  const has = (s: Scope) => scopes.has(s) && limit.has(s);
  return { ...base, holds: has, allows: (s) => has(s) };
}
