// Admin: people, domains, mailboxes, addresses and routes, settings, filters (PLAN §8).
import { EMAIL_RE, type FilterAction, type Filter, type FilterMatch, type Role, type Route, type RoutingStatus, type SendingStatus, type Settings } from "@cloudmail/spec";
import { requireHuman } from "../access.ts";
import { audit } from "../audit.ts";
import { ApiError } from "../errors.ts";
import { cloudflareApi } from "../providers/cloudflare.ts";
import { checkDomainDns } from "../providers/dns.ts";
import { emailProviderName } from "../providers/email.ts";
import { getSettings, putSettings } from "../settings.ts";
import { DAY, newId, parseJson, randomSecret, sha256Hex } from "../util.ts";
import type { Handlers, OpCtx } from "./types.ts";

async function validateRoutes(ctx: OpCtx, routes: Route[]) {
  for (const r of routes) {
    switch (r.type) {
      case "mailbox":
        if (!(await ctx.db.first("SELECT 1 FROM mailboxes WHERE id = ?", r.target))) throw new ApiError("validation_failed", `no mailbox ${r.target}`);
        break;
      case "forward":
        if (!EMAIL_RE.test(r.target)) throw new ApiError("validation_failed", `forward target ${r.target} is not an email address`);
        break;
      case "webhook":
        if (!/^https:\/\//.test(r.target)) throw new ApiError("validation_failed", "webhook routes need an https URL");
        break;
      case "function":
        if (!(await ctx.db.first("SELECT 1 FROM rules WHERE id = ? AND kind = 'function'", r.target))) throw new ApiError("validation_failed", `no function ${r.target}`);
        break;
      case "subetha":
        if (!r.target.trim()) throw new ApiError("validation_failed", "subetha routes need a topic");
        break;
      default: {
        const _exhaustive: never = r.type;
        throw new ApiError("validation_failed", `unknown route type ${String(_exhaustive)}`);
      }
    }
  }
}

function addressOut(a: { id: string; domain_id: string; address: string; routes: string; send_allowed: number; display_name: string; signature: string; enabled: number; created_at: number }) {
  return { id: a.id, domain_id: a.domain_id, address: a.address, catch_all: a.address.startsWith("*@"), routes: parseJson<Route[]>(a.routes, []), send_allowed: !!a.send_allowed, display_name: a.display_name, signature: a.signature, enabled: !!a.enabled, created_at: a.created_at };
}

export const adminHandlers: Handlers = {
  // ---- people
  async list_users(ctx) {
    const users = await ctx.db.all<{ id: string; name: string; role: Role; dba_account: string | null; local_name: string | null; created_at: number; agent_send_approval: string }>("SELECT id, name, role, dba_account, local_name, created_at, agent_send_approval FROM users WHERE removed_at IS NULL ORDER BY created_at");
    const members = await ctx.db.all<{ user_id: string; mailbox_id: string }>("SELECT user_id, mailbox_id FROM mailbox_members");
    const creds = await ctx.db.all<{ id: string; user_id: string; name: string; kind: string; last_seen_at: number }>("SELECT id, user_id, name, kind, last_seen_at FROM credentials ORDER BY last_seen_at DESC");
    const invites = await ctx.db.all<{ role: Role; name: string; created_at: number; expires_at: number }>("SELECT role, name, created_at, expires_at FROM invites WHERE used_at IS NULL AND expires_at > ?", ctx.now);
    return {
      users: users.map((u) => ({ ...u, mailboxes: members.filter((m) => m.user_id === u.id).map((m) => m.mailbox_id), credentials: creds.filter((c) => c.user_id === u.id) })),
      pending_invites: invites,
    };
  },

  async create_invite(ctx, input: { role: "admin" | "member"; name?: string; mailboxes?: string[] }) {
    if (ctx.env.AUTH_MODE === "fronted") throw new ApiError("not_configured", "a fronted instance has no sign-in of its own, so no invites; add people with add_user", { reason: "fronted" });
    requireHuman(ctx, "Inviting people");
    if (input.role === "admin" && ctx.principal.role !== "owner") throw new ApiError("forbidden", "only the owner can invite admins");
    const code = randomSecret(18);
    await ctx.db.run("INSERT INTO invites (code_hash, role, name, mailboxes, created_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)", await sha256Hex(code), input.role, input.name ?? "", JSON.stringify(input.mailboxes ?? []), ctx.principal.userId, ctx.now, ctx.now + 7 * DAY);
    await audit(ctx, ctx.principal, "invite.create", input.name ?? "", { role: input.role });
    return { url: `${ctx.env.PUBLIC_URL.replace(/\/$/, "")}/auth/invite/${code}`, expires_at: ctx.now + 7 * DAY, note: "Single use; share it privately. The person signs in with devicebasedauth.org to claim it." };
  },

  async add_user(ctx, input: { subject: string; role: "admin" | "member"; name?: string; mailboxes?: string[] }) {
    requireHuman(ctx, "Adding people");
    if (input.role === "admin" && ctx.principal.role !== "owner") throw new ApiError("forbidden", "only the owner can add admins");
    const existing = await ctx.db.first<{ id: string; removed_at: number | null }>("SELECT id, removed_at FROM users WHERE dba_account = ?", input.subject);
    if (existing && !existing.removed_at) throw new ApiError("conflict", `${input.subject} is already a member`);
    for (const mb of input.mailboxes ?? []) if (!(await ctx.db.first("SELECT 1 FROM mailboxes WHERE id = ?", mb))) throw new ApiError("validation_failed", `no mailbox ${mb}`);
    const id = existing?.id ?? newId("u");
    if (existing) await ctx.db.run("UPDATE users SET role = ?, name = ?, removed_at = NULL WHERE id = ?", input.role, input.name ?? "", id);
    else await ctx.db.run("INSERT INTO users (id, dba_account, name, role, created_at) VALUES (?, ?, ?, ?, ?)", id, input.subject, input.name ?? "", input.role, ctx.now);
    for (const mb of input.mailboxes ?? []) await ctx.db.run("INSERT OR IGNORE INTO mailbox_members (mailbox_id, user_id) VALUES (?, ?)", mb, id);
    await audit(ctx, ctx.principal, "user.add", id, { subject: input.subject, role: input.role });
    return { id, subject: input.subject, role: input.role, name: input.name ?? "", mailboxes: input.mailboxes ?? [] };
  },

  async update_user(ctx, input: { id: string; role?: Role; name?: string }) {
    const u = await ctx.db.first<{ role: string }>("SELECT role FROM users WHERE id = ? AND removed_at IS NULL", input.id);
    if (!u) throw new ApiError("not_found", "no such person");
    if (input.role !== undefined && input.role !== u.role) {
      requireHuman(ctx, "Changing roles");
      if (ctx.principal.role !== "owner") throw new ApiError("forbidden", "only the owner changes roles");
      if (u.role === "owner") {
        const owners = await ctx.db.first<{ n: number }>("SELECT COUNT(*) AS n FROM users WHERE role = 'owner' AND removed_at IS NULL");
        if ((owners?.n ?? 0) <= 1) throw new ApiError("conflict", "the instance needs at least one owner");
      }
      await ctx.db.run("UPDATE users SET role = ? WHERE id = ?", input.role, input.id);
    }
    if (input.name !== undefined) await ctx.db.run("UPDATE users SET name = ? WHERE id = ?", input.name, input.id);
    await audit(ctx, ctx.principal, "user.update", input.id, { role: input.role, name: input.name });
    return { ok: true };
  },

  async remove_user(ctx, input: { id: string }) {
    requireHuman(ctx, "Removing people");
    const u = await ctx.db.first<{ role: string }>("SELECT role FROM users WHERE id = ? AND removed_at IS NULL", input.id);
    if (!u) throw new ApiError("not_found", "no such person");
    if (u.role === "owner") throw new ApiError("conflict", "make someone else owner first");
    if (u.role === "admin" && ctx.principal.role !== "owner") throw new ApiError("forbidden", "only the owner removes admins");
    await ctx.db.batch([
      ["UPDATE users SET removed_at = ? WHERE id = ?", [ctx.now, input.id]],
      ["UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL", [ctx.now, input.id]],
      ["DELETE FROM mailbox_members WHERE user_id = ?", [input.id]],
    ]);
    await audit(ctx, ctx.principal, "user.remove", input.id);
    return { ok: true };
  },

  // ---- domains
  async list_domains(ctx) {
    const rows = await ctx.db.all<{ id: string; name: string; zone_id: string | null; routing_status: RoutingStatus; sending_status: SendingStatus; dns_json: string; checked_at: number | null; created_at: number }>("SELECT * FROM domains ORDER BY name");
    const counts = await ctx.db.all<{ domain_id: string; n: number }>("SELECT domain_id, COUNT(*) AS n FROM addresses GROUP BY domain_id");
    return { domains: rows.map((d) => ({ ...d, dns: parseJson(d.dns_json, {}), dns_json: undefined, addresses: counts.find((c) => c.domain_id === d.id)?.n ?? 0 })), cloudflare_api: !!(ctx.env.CF_API_TOKEN && ctx.env.CF_ACCOUNT_ID) };
  },

  async add_domain(ctx, input: { name: string; zone_id?: string; configure?: boolean }) {
    const name = input.name.toLowerCase();
    if (await ctx.db.first("SELECT 1 FROM domains WHERE name = ?", name)) throw new ApiError("conflict", `${name} is already added`);
    const id = newId("dm");
    let zoneId = input.zone_id ?? null;
    let routing: RoutingStatus = "unknown";
    const notes: string[] = [];
    const cf = cloudflareApi(ctx.env);
    if (cf) {
      try {
        zoneId ??= await cf.zoneIdFor(name);
        if (zoneId && input.configure) {
          await cf.enableRouting(zoneId);
          await cf.setCatchAllToWorker(zoneId, ctx.env.WORKER_NAME ?? "cloudmail");
          routing = "enabled";
          notes.push("Email Routing enabled and the catch-all points at this Worker.");
        }
      } catch (e) { notes.push(`Cloudflare API: ${(e as Error).message}`); }
    } else if (input.configure) {
      notes.push("No Cloudflare API token is configured; enable Email Routing for the zone and point its catch-all at this Worker in the dashboard.");
    }
    await ctx.db.run("INSERT INTO domains (id, name, zone_id, routing_status, created_at) VALUES (?, ?, ?, ?, ?)", id, name, zoneId, routing, ctx.now);
    await audit(ctx, ctx.principal, "domain.add", name, { zone_id: zoneId, configure: !!input.configure });
    return { id, name, zone_id: zoneId, routing_status: routing, notes };
  },

  async check_domain(ctx, input: { id: string }) {
    const d = await ctx.db.first<{ name: string; zone_id: string | null }>("SELECT name, zone_id FROM domains WHERE id = ?", input.id);
    if (!d) throw new ApiError("not_found", "no such domain");
    const dns = await checkDomainDns(d.name);
    let routing: RoutingStatus = dns.mx_cloudflare ? "mx_ok" : "mx_missing";
    let sending: SendingStatus = dns.sending_dkim ? "dkim_ok" : "not_onboarded";
    const cf = cloudflareApi(ctx.env);
    if (cf && d.zone_id) {
      try {
        const st = await cf.routingStatus(d.zone_id);
        routing = st.enabled ? (dns.mx_cloudflare ? "enabled" : "enabled_mx_missing") : "disabled";
      } catch (e) { dns.problems.push(`Cloudflare API: ${(e as Error).message}`); }
    }
    if (dns.sending_dkim && dns.sending_spf) sending = "ready";
    await ctx.db.run("UPDATE domains SET routing_status = ?, sending_status = ?, dns_json = ?, checked_at = ? WHERE id = ?", routing, sending, JSON.stringify(dns), ctx.now, input.id);
    return { id: input.id, name: d.name, routing_status: routing, sending_status: sending, dns };
  },

  async delete_domain(ctx, input: { id: string }) {
    requireHuman(ctx, "Removing a domain");
    const d = await ctx.db.first<{ name: string }>("SELECT name FROM domains WHERE id = ?", input.id);
    if (!d) throw new ApiError("not_found", "no such domain");
    await ctx.db.batch([["DELETE FROM addresses WHERE domain_id = ?", [input.id]], ["DELETE FROM domains WHERE id = ?", [input.id]]]);
    await audit(ctx, ctx.principal, "domain.delete", d.name);
    return { ok: true, note: "Mail already stored stays. Turn off Email Routing for the zone in Cloudflare if nothing else uses it." };
  },

  // ---- mailboxes
  async list_all_mailboxes(ctx) {
    const rows = await ctx.db.all<{ id: string; name: string; retention_days: number; created_at: number; messages: number; bytes: number }>("SELECT mb.id, mb.name, mb.retention_days, mb.created_at, COUNT(m.id) AS messages, COALESCE(SUM(m.size), 0) AS bytes FROM mailboxes mb LEFT JOIN messages m ON m.mailbox_id = mb.id GROUP BY mb.id ORDER BY mb.created_at");
    const members = await ctx.db.all<{ mailbox_id: string; user_id: string; name: string }>("SELECT mm.mailbox_id, mm.user_id, u.name FROM mailbox_members mm JOIN users u ON u.id = mm.user_id WHERE u.removed_at IS NULL");
    return { mailboxes: rows.map((m) => ({ ...m, members: members.filter((x) => x.mailbox_id === m.id).map((x) => ({ id: x.user_id, name: x.name })) })) };
  },

  async create_mailbox(ctx, input: { name: string; members?: string[]; retention_days?: number }) {
    const id = newId("mb");
    const members = input.members ?? [ctx.principal.userId];
    await ctx.db.batch([
      ["INSERT INTO mailboxes (id, name, retention_days, created_at) VALUES (?, ?, ?, ?)", [id, input.name, input.retention_days ?? 0, ctx.now]],
      ...members.map((u): [string, string[]] => ["INSERT OR IGNORE INTO mailbox_members (mailbox_id, user_id) VALUES (?, ?)", [id, u]]),
    ]);
    await audit(ctx, ctx.principal, "mailbox.create", id, { name: input.name, members });
    return { id, name: input.name, members };
  },

  async update_mailbox(ctx, input: { id: string; name?: string; members?: string[]; retention_days?: number }) {
    if (!(await ctx.db.first("SELECT 1 FROM mailboxes WHERE id = ?", input.id))) throw new ApiError("not_found", "no such mailbox");
    const stmts: [string, (string | number)[]][] = [];
    if (input.name !== undefined) stmts.push(["UPDATE mailboxes SET name = ? WHERE id = ?", [input.name, input.id]]);
    if (input.retention_days !== undefined) stmts.push(["UPDATE mailboxes SET retention_days = ? WHERE id = ?", [input.retention_days, input.id]]);
    if (input.members !== undefined) {
      stmts.push(["DELETE FROM mailbox_members WHERE mailbox_id = ?", [input.id]]);
      for (const u of input.members) stmts.push(["INSERT OR IGNORE INTO mailbox_members (mailbox_id, user_id) VALUES (?, ?)", [input.id, u]]);
    }
    await ctx.db.batch(stmts);
    // Adding yourself to someone else's mailbox is visible to everyone in the audit log.
    await audit(ctx, ctx.principal, "mailbox.update", input.id, { name: input.name, members: input.members, retention_days: input.retention_days });
    return { ok: true };
  },

  // ---- addresses and routing
  async list_addresses(ctx, input: { domain?: string }) {
    const rows = await ctx.db.all<Parameters<typeof addressOut>[0]>(`SELECT * FROM addresses ${input.domain ? "WHERE domain_id = ?" : ""} ORDER BY address`, ...(input.domain ? [input.domain] : []));
    return { addresses: rows.map(addressOut) };
  },

  async create_address(ctx, input: { address: string; routes?: Route[]; send_allowed?: boolean; display_name?: string; signature?: string }) {
    const address = input.address.trim().toLowerCase();
    const at = address.lastIndexOf("@");
    const local = address.slice(0, at);
    const domainName = address.slice(at + 1);
    if (at < 1 || !(local === "*" || /^[a-z0-9!#$%&'*+/=?^_`{|}~.-]+$/.test(local))) throw new ApiError("validation_failed", "address must be local@domain or *@domain");
    const domain = await ctx.db.first<{ id: string }>("SELECT id FROM domains WHERE name = ?", domainName);
    if (!domain) throw new ApiError("validation_failed", `add the domain ${domainName} first`);
    if (await ctx.db.first("SELECT 1 FROM addresses WHERE address = ?", address)) throw new ApiError("conflict", `${address} already exists`);
    const routes = input.routes ?? [];
    await validateRoutes(ctx, routes);
    const id = newId("ad");
    const sendAllowed = input.send_allowed ?? local !== "*";
    await ctx.db.run("INSERT INTO addresses (id, domain_id, address, routes, send_allowed, display_name, signature, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", id, domain.id, address, JSON.stringify(routes), sendAllowed ? 1 : 0, input.display_name ?? "", input.signature ?? "", ctx.now);
    await audit(ctx, ctx.principal, "address.create", address, { routes });
    return { id, address, routes, send_allowed: sendAllowed };
  },

  async update_address(ctx, input: { id: string; routes?: Route[]; send_allowed?: boolean; display_name?: string; signature?: string; enabled?: boolean }) {
    const a = await ctx.db.first<{ address: string; routes: string }>("SELECT address, routes FROM addresses WHERE id = ?", input.id);
    if (!a) throw new ApiError("not_found", "no such address");
    if (input.routes) await validateRoutes(ctx, input.routes);
    const sets: string[] = [];
    const params: (string | number)[] = [];
    if (input.routes) { sets.push("routes = ?"); params.push(JSON.stringify(input.routes)); }
    if (input.send_allowed !== undefined) { sets.push("send_allowed = ?"); params.push(input.send_allowed ? 1 : 0); }
    if (input.display_name !== undefined) { sets.push("display_name = ?"); params.push(input.display_name); }
    if (input.signature !== undefined) { sets.push("signature = ?"); params.push(input.signature); }
    if (input.enabled !== undefined) { sets.push("enabled = ?"); params.push(input.enabled ? 1 : 0); }
    if (sets.length) await ctx.db.run(`UPDATE addresses SET ${sets.join(", ")} WHERE id = ?`, ...params, input.id);
    await audit(ctx, ctx.principal, "address.update", a.address, { before: parseJson(a.routes, []), routes: input.routes, send_allowed: input.send_allowed, enabled: input.enabled });
    return { ok: true };
  },

  async delete_address(ctx, input: { id: string }) {
    const a = await ctx.db.first<{ address: string }>("SELECT address FROM addresses WHERE id = ?", input.id);
    if (!a) throw new ApiError("not_found", "no such address");
    await ctx.db.run("DELETE FROM addresses WHERE id = ?", input.id);
    await audit(ctx, ctx.principal, "address.delete", a.address);
    return { ok: true };
  },

  // ---- settings and filters
  async get_settings(ctx) {
    const s = await getSettings(ctx);
    return { ...s, ai_available: ctx.env.AI_PROVIDER !== "none", email_provider: emailProviderName(ctx.env), functions_available: !!ctx.env.LOADER };
  },

  async update_settings(ctx, input: Partial<Settings>) {
    await putSettings(ctx, input);
    await audit(ctx, ctx.principal, "settings.update", "", input as Record<string, unknown>);
    return getSettings(ctx);
  },

  async list_filters(ctx) {
    return { filters: await ctx.db.all<Filter>("SELECT id, action, match, value, note, hits, created_by, created_at FROM filters ORDER BY created_at DESC") };
  },

  async create_filter(ctx, input: { action: FilterAction; match: FilterMatch; value: string; note?: string }) {
    const value = input.value.trim().toLowerCase();
    if (input.match === "address" && !EMAIL_RE.test(value)) throw new ApiError("validation_failed", "not an email address");
    if (input.match === "domain" && !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(value)) throw new ApiError("validation_failed", "not a domain name");
    if (input.match === "ip" && !/^[0-9a-f:.]+$/.test(value)) throw new ApiError("validation_failed", "not an IP address");
    const id = newId("fl");
    try {
      await ctx.db.run("INSERT INTO filters (id, action, match, value, note, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)", id, input.action, input.match, value, input.note ?? "", ctx.principal.userId, ctx.now);
    } catch { throw new ApiError("conflict", `a filter for ${input.match} ${value} already exists`); }
    await audit(ctx, ctx.principal, "filter.create", value, { action: input.action, match: input.match });
    return { id, action: input.action, match: input.match, value };
  },

  async delete_filter(ctx, input: { id: string }) {
    const f = await ctx.db.first<{ value: string }>("SELECT value FROM filters WHERE id = ?", input.id);
    if (!f) throw new ApiError("not_found", "no such filter");
    await ctx.db.run("DELETE FROM filters WHERE id = ?", input.id);
    await audit(ctx, ctx.principal, "filter.delete", f.value);
    return { ok: true };
  },
};
