// DBA actions this instance checks (spec/actions.md). A credential's grants name them as
// "cloudmail:<scope>", optionally limited to resources (mailbox ids, addresses or "label:<name>").

export const NAMESPACE = "cloudmail";

export const SCOPES = [
  "session",
  "mail:read",
  "mail:organize",
  "mail:draft",
  "mail:send",
  "rules:write",
  "rules:enable",
  "admin:addresses",
  "admin:routing",
  "admin:filters",
  "admin:rates",
  "admin:rates:tighten",
  "admin:costs",
  "admin:audit",
] as const;

export type Scope = (typeof SCOPES)[number];

/** Scopes that a broader one includes: holding admin:rates also allows admin:rates:tighten. */
export const IMPLIED_BY: Partial<Record<Scope, readonly Scope[]>> = {
  "admin:rates:tighten": ["admin:rates"],
};

/** The scopes any one of which satisfies a check for `scope`. */
export function satisfiedBy(scope: Scope): Scope[] {
  return [scope, ...(IMPLIED_BY[scope] ?? [])];
}

export const ROLES = ["owner", "admin", "member"] as const;
export type Role = (typeof ROLES)[number];
/** The owner can do whatever an admin can. */
export const isAdminRole = (role: string | null | undefined): boolean => role === "owner" || role === "admin";

/** What a signed-in person's session may do, by role. Device credentials are limited by their grants as well. */
export function roleScopes(role: Role): Scope[] {
  const member: Scope[] = ["session", "mail:read", "mail:organize", "mail:draft", "mail:send", "rules:write", "rules:enable"];
  if (role === "member") return member;
  return [...SCOPES];
}

export const SCOPE_DESCRIPTIONS: Record<Scope, string> = {
  session: "Sign in to the web UI",
  "mail:read": "Read messages, optionally limited to mailboxes or labels",
  "mail:organize": "Label, archive, star, mark read and trash",
  "mail:draft": "Create and edit drafts",
  "mail:send": "Send mail, optionally limited to from-addresses, recipients and a daily budget",
  "rules:write": "Create and edit rules and functions as drafts or in shadow mode",
  "rules:enable": "Put a rule or function live",
  "admin:addresses": "Manage domains, addresses, mailboxes and users",
  "admin:routing": "Manage address routing",
  "admin:filters": "Manage account-wide filters and admin rules",
  "admin:rates": "See rates and change throttles",
  "admin:rates:tighten": "Lower throttles, never raise them (admin:rates includes this)",
  "admin:costs": "See costs and change the budget",
  "admin:audit": "Read the audit log and approve held actions",
};
