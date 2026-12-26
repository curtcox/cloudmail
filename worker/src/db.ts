// D1 access with metering (PLAN §9): every statement's rows read and written, as D1 reports them,
// are added to the request's meter so cost can be attributed to whoever caused it.
import type { UsageDimension } from "@cloudmail/spec";
import type { Env } from "./env.ts";
import { dayOf } from "./util.ts";

export type Param = string | number | null | boolean;
export type DimKind = Exclude<UsageDimension, "product"> | "mailbox";

export class Meter {
  private qty = new Map<string, number>();
  dims: { kind: DimKind; id: string }[] = [];

  add(product: string, qty: number) {
    if (!qty) return;
    this.qty.set(product, (this.qty.get(product) ?? 0) + qty);
  }

  /** Attribute everything recorded on this meter to a dimension too (for breakdowns). */
  attribute(kind: DimKind, id: string | null | undefined) {
    if (id && !this.dims.some((d) => d.kind === kind && d.id === id)) this.dims.push({ kind, id });
  }

  get(product: string) { return this.qty.get(product) ?? 0; }

  entries() { return [...this.qty.entries()]; }

  async flush(d1: D1Database, now = Date.now()) {
    if (this.qty.size === 0) return;
    const day = dayOf(now);
    const stmts: D1PreparedStatement[] = [];
    const up = d1.prepare("INSERT INTO meters (day, product, dim_kind, dim_id, qty) VALUES (?, ?, ?, ?, ?) ON CONFLICT (day, product, dim_kind, dim_id) DO UPDATE SET qty = qty + excluded.qty");
    for (const [product, q] of this.qty) {
      stmts.push(up.bind(day, product, "none", "", q));
      for (const d of this.dims) stmts.push(up.bind(day, product, d.kind, d.id, q));
    }
    this.qty.clear();
    try { await d1.batch(stmts); } catch (e) { console.error("meter flush failed", e); }
  }
}

export class Db {
  readonly d1: D1Database;
  readonly meter: Meter;
  constructor(d1: D1Database, meter: Meter = new Meter()) { this.d1 = d1; this.meter = meter; }

  private note(meta: { rows_read?: number; rows_written?: number } | undefined) {
    if (!meta) return;
    this.meter.add("d1.rows_read", meta.rows_read ?? 0);
    this.meter.add("d1.rows_written", meta.rows_written ?? 0);
  }

  prepare(sql: string, params: Param[]) {
    return this.d1.prepare(sql).bind(...params.map((p) => (typeof p === "boolean" ? (p ? 1 : 0) : p)));
  }

  async all<T>(sql: string, ...params: Param[]): Promise<T[]> {
    const r = await this.prepare(sql, params).all<T>();
    this.note(r.meta);
    return r.results;
  }

  async first<T>(sql: string, ...params: Param[]): Promise<T | null> {
    const r = await this.prepare(sql, params).all<T>();
    this.note(r.meta);
    return r.results[0] ?? null;
  }

  async run(sql: string, ...params: Param[]): Promise<D1Result> {
    const r = await this.prepare(sql, params).run();
    this.note(r.meta);
    return r;
  }

  async batch(stmts: [string, Param[]][]): Promise<D1Result[]> {
    if (stmts.length === 0) return [];
    const rs = await this.d1.batch(stmts.map(([s, p]) => this.prepare(s, p)));
    for (const r of rs) this.note(r.meta);
    return rs;
  }
}

/** Everything one unit of work (a request, a queue message, a cron run) needs. */
export interface Svc {
  env: Env;
  db: Db;
  meter: Meter;
  now: number;
  waitUntil(p: Promise<unknown>): void;
}

export function makeSvc(env: Env, waitUntil: (p: Promise<unknown>) => void): Svc {
  const meter = new Meter();
  return { env, db: new Db(env.DB, meter), meter, now: Date.now(), waitUntil };
}

export interface WithSvcOpts {
  /** Await the meter flush before returning (e.g. queue consumers) instead of scheduling it in waitUntil. */
  awaitFlush?: boolean;
  /** Attribute every meter entry on this unit of work to a feature dimension. */
  feature?: string;
}

/**
 * Entry-point wrapper: builds a Svc, meters one Workers invocation, runs `fn`, and flushes
 * the meter in `finally`, so no entry point can forget to meter or flush.
 */
export async function withSvc<T>(
  env: Env,
  ctx: Pick<ExecutionContext, "waitUntil">,
  fn: (svc: Svc) => Promise<T>,
  opts: WithSvcOpts = {},
): Promise<T> {
  const waitUntil = (p: Promise<unknown>) => ctx.waitUntil(p);
  const svc = makeSvc(env, waitUntil);
  meterWorkerInvocation(svc);
  if (opts.feature) svc.meter.attribute("feature", opts.feature);
  try {
    return await fn(svc);
  } finally {
    const flush = svc.meter.flush(env.DB);
    if (opts.awaitFlush) await flush;
    else waitUntil(flush);
  }
}

/** Record one Worker invocation (called by withSvc, and for nested Worker Loader isolates). */
export function meterWorkerInvocation(svc: Svc) {
  svc.meter.add("workers.requests", 1);
}

/** R2 put with metering. */
export async function r2Put(svc: Svc, key: string, body: string | ArrayBuffer | Uint8Array, opts?: R2PutOptions) {
  svc.meter.add("r2.class_a", 1);
  return svc.env.MAIL.put(key, body, opts);
}

export async function r2Get(svc: Svc, key: string) {
  svc.meter.add("r2.class_b", 1);
  return svc.env.MAIL.get(key);
}
