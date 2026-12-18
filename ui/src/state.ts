import { signal } from "@preact/signals";

export interface Me { user_id: string; name: string; role: string; scopes: string[]; mailboxes: { id: string; name: string }[]; agent_send_approval: string }
export interface Mailbox { id: string; name: string; unread: number; inbox: number; addresses: { address: string; display_name: string; send_allowed: boolean }[] }
export interface Label { id: string; mailbox_id: string; name: string; color: string; total: number; unread: number }
export interface Toast { id: number; text: string; kind: "info" | "error"; action?: { label: string; run: () => void }; ms: number }

export const me = signal<Me | null>(null);
export const authConfig = signal<{ environment: string; signin: string[]; issuer: string } | null>(null);
export const mailboxes = signal<Mailbox[]>([]);
export const labels = signal<Label[]>([]);
export const pendingApprovals = signal(0);
export const toasts = signal<Toast[]>([]);
export const composeState = signal<null | Record<string, unknown>>(null);
export const showHelp = signal(false);
export const listVersion = signal(0);

let seq = 0;
export function toast(text: string, kind: Toast["kind"] = "info", action?: Toast["action"], ms = 5000) {
  const t = { id: ++seq, text, kind, action, ms };
  toasts.value = [...toasts.value, t];
  setTimeout(() => { toasts.value = toasts.value.filter((x) => x.id !== t.id); }, ms);
}

export const isAdmin = () => me.value?.role === "owner" || me.value?.role === "admin";

/** Where the UI is rendered: the document standalone, a shadow root when embedded. */
export const ui: { root: Document | ShadowRoot; host: EventTarget } = {
  root: typeof document === "undefined" ? (undefined as never) : document,
  host: typeof document === "undefined" ? (undefined as never) : document,
};
