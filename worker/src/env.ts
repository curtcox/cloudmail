// Bindings and variables (wrangler.jsonc). Optional bindings are absent in local mode.
import type { AuthMode, SinkRecord } from "@cloudmail/spec";

export interface Env {
  DB: D1Database;
  MAIL: R2Bucket;
  ASSETS?: Fetcher;
  INBOUND: Queue<InboundJob>;
  OUTBOUND: Queue<OutboundJob>;
  TASKS: Queue<TaskJob>;
  HUB: DurableObjectNamespace;
  LIMITER: DurableObjectNamespace;
  /** Worker Loader for sandboxed user functions (PLAN §7.2). */
  LOADER?: WorkerLoader;
  /** Cloudflare Email Service binding (production). */
  EMAIL?: SendEmailBinding;
  AI?: Ai;

  ENVIRONMENT: "local" | "production" | "test" | string;
  PUBLIC_URL: string;
  EMAIL_PROVIDER?: "cloudflare" | "capture" | string;
  AI_PROVIDER?: "workers" | "stub" | "none" | string;
  AI_MODEL?: string;
  DBA_ISSUER?: string;
  /** Test/local only: JSON JWKS standing in for the issuer's keys. */
  DBA_JWKS?: string;
  DBA_STATUS_TTL?: string;
  /** The devicebasedauth.org account allowed to claim a new instance as its owner (required in production). */
  OWNER_DBA_ACCOUNT?: string;
  CF_ACCOUNT_ID?: string;
  /** Secret: Cloudflare API token (Email Routing edit, DNS read, Billing read, Analytics read). */
  CF_API_TOKEN?: string;
  CF_API_BASE?: string;
  /** standalone (default): sign-in, sessions, /v1 and /mcp. fronted: behind a gateway (PLAN §5.1). */
  AUTH_MODE?: AuthMode;
  /** Fronted mode: the gateway subject that becomes the owner on its first call. */
  FRONTED_OWNER?: string;
  /** Secret, fronted mode: what the gateway proves itself with to Front (docs/security.md). Without it, the binding alone does. */
  FRONT_KEY?: string;
  /** "true": refuse every Front call while FRONT_KEY is missing (the instance file's auth.front_key). */
  FRONT_KEY_REQUIRED?: string;
  /** The deployed Worker name, for the Email Routing catch-all (default "cloudmail"). */
  WORKER_NAME?: string;
  /** Secret: SubEtha token (or use a DBA grant) for publishing. */
  SUBETHA_TOKEN?: string;
  SUBETHA_URL?: string;
  /** Secret: signs SubEtha inbound webhooks (Standard Webhooks, whsec_…). */
  SUBETHA_WEBHOOK_SECRET?: string;
  /** JSON of the operator's problem report topic, public key and days (spec/src/reports.ts); off when missing or wrong. */
  PROBLEM_REPORTS?: string;
  /** Optional event sink (PLAN §5.1): a queue, or a service binding with record(batch). */
  EVENTS?: Queue<unknown> | { record(batch: unknown[], key?: string): Promise<void> };
  /** Secret: sent beside each batch to a service binding, so that it can tell cloudmail from another caller. */
  EVENTS_KEY?: string;
  EVENTS_KIND?: "queue" | "service" | string;
  /** Internal: the principal a Front.request call asserted (never a binding or variable). */
  FRONT_PRINCIPAL?: import("./auth/principal.ts").Principal;
}

/** What Hono routes are typed with. */
export type AppEnv = { Bindings: Env };

/** Local dev or unit-test environment (relaxed auth helpers, strict internal assertions). */
export const isLocal = (env: Pick<Env, "ENVIRONMENT">): boolean => env.ENVIRONMENT === "local" || env.ENVIRONMENT === "test";
export const isTest = (env: Pick<Env, "ENVIRONMENT">): boolean => env.ENVIRONMENT === "test";
export const isProduction = (env: Pick<Env, "ENVIRONMENT">): boolean => env.ENVIRONMENT === "production";

/** Minimal shape of the Email Service binding's structured send (PLAN §3). */
export interface SendEmailBinding {
  send(message: unknown): Promise<{ messageId?: string } | void>;
}

/** Minimal shape of the Worker Loader binding. */
export interface WorkerLoader {
  get(id: string, getCode: () => Promise<WorkerCode> | WorkerCode): { getEntrypoint(name?: string): Fetcher };
}
interface WorkerCode {
  compatibilityDate: string;
  mainModule: string;
  modules: Record<string, string | { js: string } | { text: string } | { json: unknown }>;
  globalOutbound?: Fetcher | null;
  env?: Record<string, unknown>;
  limits?: { cpuMs?: number; subRequests?: number };
}

export interface InboundJob {
  kind: "inbound";
  rawKey: string;
  envelopeFrom: string;
  recipient: string;
  addressId: string;
  size: number;
  receivedAt: number;
}

export interface OutboundJob {
  kind: "send";
  outboxId: string;
}

export type WebhookTask = { kind: "webhook"; url: string; body: string; secret?: string; ruleId?: string; intentId?: string; webhookId?: string; attempt?: number };
export type SubethaTask = { kind: "subetha"; topic: string; title?: string; message: string; priority?: number; click?: string; intentId?: string };

export type TaskJob =
  | WebhookTask
  | SubethaTask
  | { kind: "send_event"; event: Record<string, unknown> }
  | { kind: "mirror"; mirrorId: string; messageId: string }
  | { kind: "sink"; records: SinkRecord[] };
