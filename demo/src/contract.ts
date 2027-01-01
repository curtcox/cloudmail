// What the demo's two halves agree on: the page (src/page, typed for the browser) and the simulated
// Cloudflare account the real Worker runs on (src/cloud, typed for Workers).

/** One stored R2 object. */
export interface StoredObject {
  body: Uint8Array;
  contentType: string | null;
  custom: Record<string, string>;
  uploaded: number;
}

/** Everything but the R2 objects, saved as one record. */
export interface Snapshot {
  version: string;
  db: Uint8Array;
  state: string;
}

/** What the cloud half needs from the page it runs in. */
export interface Host {
  /** Run a function's modules in a sandbox without network access; returns the harness's JSON reply. */
  runSandboxed(modules: { harness: string; user: string }, body: string): Promise<string>;
  /** Saved state, or null in a tab (or browser) that keeps nothing. */
  storage: {
    load(version: string): Promise<{ snapshot: Snapshot; objects: Map<string, StoredObject> } | null>;
    save(snapshot: Snapshot): Promise<void>;
    putObject(key: string, object: StoredObject): void;
    deleteObject(key: string): void;
    clear(): Promise<void>;
  } | null;
}

export interface Person { account: string; name: string; role: string; current: boolean }

/** Something that left the instance, as whoever received it sees it. */
export interface Delivery {
  id: string;
  at: number;
  kind: "mail" | "bounce" | "webhook" | "subetha";
  to: string;
  from: string;
  subject: string;
  text: string;
  /** For replying as the recipient. */
  messageId: string | null;
  attachments: string[];
}

export interface OutsideMail {
  from: string;
  to: string;
  subject: string;
  text: string;
  html?: string;
  inReplyTo?: string;
  attachment?: { filename: string; contentType: string; content: Uint8Array };
  /** Extra headers, such as List-Unsubscribe. */
  headers?: Record<string, string>;
  /** What Email Routing found when it checked the sender's domain. */
  auth?: "pass" | "fail";
}

/** What the sending server is told. */
export type MailOutcome = { accepted: true } | { accepted: false; reason: string };

export interface AgentStep { tool: string; input: string; result: string; ok: boolean }
export const AGENT_TASKS = ["triage", "answer", "rule"] as const;
export type AgentTask = (typeof AGENT_TASKS)[number];

export interface Instance {
  /** Every request the UI makes, answered by the Worker. */
  transport(path: string, init?: RequestInit): Promise<Response>;
  people(): Promise<Person[]>;
  /** The whole devicebasedauth.org round trip, with the simulated issuer approving as `account`. */
  signIn(account: string, invite?: string): Promise<void>;
  signOut(): Promise<void>;
  /** Addresses mail can be sent to. */
  addresses(): Promise<string[]>;
  deliver(mail: OutsideMail): Promise<MailOutcome>;
  deliveries(): Delivery[];
  onDelivery(listener: () => void): void;
  runAgent(task: AgentTask, onStep: (step: AgentStep) => void): Promise<void>;
  agentRevoked(): boolean;
  setAgentRevoked(revoked: boolean): void;
  /** Finish writing to storage, before the page goes away. */
  save(): Promise<void>;
  /** Forget everything; the next start makes a new instance. */
  reset(): Promise<void>;
}

export type StartInstance = (host: Host, onProgress: (done: number, total: number) => void) => Promise<Instance>;
