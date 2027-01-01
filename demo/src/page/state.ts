import { signal } from "@preact/signals";
import type { Instance } from "../contract.ts";

export const PANEL_TABS = ["Try", "Send in", "Outside", "Agent", "People"] as const;
export type PanelTab = (typeof PANEL_TABS)[number];

export const instance = signal<Instance | null>(null);
/** False in a second tab, or where the browser keeps nothing. */
export const kept = signal(true);
export const tab = signal<PanelTab>("Try");
export const panelOpen = signal(false);
export const signingIn = signal(false);
/** Goes up each time someone signs in. */
export const signIns = signal(0);
