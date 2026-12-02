/**
 * Codex store: the encyclopedia window state, the bus used for small UI sfx and
 * the "one root tooltip at a time" rule. Module-level, client-only (no window at import).
 */
import { useSyncExternalStore } from "react";
import type { Bus } from "@/game/core/bus";
import type { SfxName } from "@/game/core/types";

export type CodexTab = "verbetes" | "tutorial";

interface CodexState {
  open: boolean;
  entryId: string | null;
  tab: CodexTab;
  /** Bumped on every open request so the window can scroll/flash the entry again. */
  nonce: number;
}

let state: CodexState = { open: false, entryId: null, tab: "verbetes", nonce: 0 };
const listeners = new Set<() => void>();
let bus: Bus | null = null;

function set(next: Partial<CodexState>): void {
  state = { ...state, ...next };
  for (const l of listeners) l();
}

export function subscribeCodex(l: () => void): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}

export function getCodex(): CodexState {
  return state;
}

export function useCodex(): CodexState {
  return useSyncExternalStore(subscribeCodex, getCodex, getCodex);
}

/** Called once by <CodexLayer bus> so tooltips and the encyclopedia can play sfx. */
export function bindCodexBus(b: Bus | null): void {
  bus = b;
}

export function codexSfx(name: SfxName): void {
  bus?.emit("sfx", { name });
}

/**
 * Open the encyclopedia, optionally on one entry. `entryId` may also be "tutorial"
 * to open the Tutorial tab. Safe to call from any component (the shell's button).
 */
export function openEncyclopedia(entryId?: string): void {
  if (entryId === "tutorial") {
    set({ open: true, tab: "tutorial", entryId: null, nonce: state.nonce + 1 });
  } else {
    set({ open: true, tab: "verbetes", entryId: entryId ?? state.entryId, nonce: state.nonce + 1 });
  }
  closeAllTips();
  codexSfx("rustle");
}

export function closeEncyclopedia(): void {
  if (!state.open) return;
  set({ open: false });
  codexSfx("close");
}

export function toggleEncyclopedia(): void {
  if (state.open) closeEncyclopedia();
  else openEncyclopedia();
}

export function setCodexTab(tab: CodexTab): void {
  if (tab !== state.tab) codexSfx("tick");
  set({ tab });
}

export function selectCodexEntry(entryId: string): void {
  if (entryId !== state.entryId) codexSfx("tick");
  set({ entryId, tab: "verbetes" });
}

// ---- root tooltip registry (only one tooltip tree at a time) ----

let rootClose: (() => void) | null = null;

/** A depth-0 tooltip opened; closes the previous tree. */
export function claimRootTip(close: () => void): void {
  if (rootClose && rootClose !== close) rootClose();
  rootClose = close;
}

export function releaseRootTip(close: () => void): void {
  if (rootClose === close) rootClose = null;
}

export function closeAllTips(): void {
  const c = rootClose;
  rootClose = null;
  c?.();
}
