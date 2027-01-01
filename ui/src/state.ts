import { signal } from "@preact/signals";
import { isAdminRole, type DraftFields, type Label, type Mailbox, type Me } from "@cloudmail/spec";

interface Toast { id: number; text: string; kind: "info" | "error"; action?: { label: string; run: () => void }; ms: number }

/** What the compose window opens with; with `draft_id`, it edits that draft. */
export type ComposeInit = DraftFields & { draft_id?: string };

export const me = signal<Me | null>(null);
export const authConfig = signal<{ environment: string; signin: string[]; issuer: string } | null>(null);
export const mailboxes = signal<Mailbox[]>([]);
export const labels = signal<Label[]>([]);
export const pendingApprovals = signal(0);
export const toasts = signal<Toast[]>([]);
export const composeState = signal<null | ComposeInit>(null);
export const showHelp = signal(false);
/** Whether the side menu covers the page, where there is no room for it beside the page. */
export const menuOpen = signal(false);
export const listVersion = signal(0);

let seq = 0;
export function toast(text: string, kind: Toast["kind"] = "info", action?: Toast["action"], ms = 5000) {
  const t = { id: ++seq, text, kind, action, ms };
  toasts.value = [...toasts.value, t];
  setTimeout(() => { toasts.value = toasts.value.filter((x) => x.id !== t.id); }, ms);
}

export const isAdmin = () => isAdminRole(me.value?.role);

/** Where the UI is rendered: the document standalone, a shadow root when embedded. */
export const ui: { root: Document | ShadowRoot; host: EventTarget } = {
  root: typeof document === "undefined" ? (undefined as never) : document,
  host: typeof document === "undefined" ? (undefined as never) : document,
};
