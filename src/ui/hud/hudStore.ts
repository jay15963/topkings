/**
 * Tiny client-side store shared by the HUD components (Astrolábio, TopBar, NoticeStack):
 * persisted preferences (left-handed layout) and one-shot signals (next notice, open menu).
 * Module singleton: the HUD only ever runs in one tab/document.
 */
import { useSyncExternalStore } from "react";

export type MenuTab = "som" | "leis" | "jogo" | "creditos";

export type HudSignal = { type: "nextNotice" } | { type: "openMenu"; tab?: MenuTab } | { type: "closeMenu" };

interface HudPrefs {
  leftHanded: boolean;
}

const PREFS_KEY = "topkings.hud.v1";

function loadPrefs(): HudPrefs {
  try {
    if (typeof window === "undefined") return { leftHanded: false };
    const raw = window.localStorage.getItem(PREFS_KEY);
    const p = raw ? (JSON.parse(raw) as Partial<HudPrefs>) : {};
    return { leftHanded: p.leftHanded === true };
  } catch {
    return { leftHanded: false };
  }
}

class HudStore {
  private prefs: HudPrefs | null = null;
  private menuOpen = false;
  private listeners = new Set<() => void>();
  private signalListeners = new Set<(s: HudSignal) => void>();

  private get p(): HudPrefs {
    if (!this.prefs) this.prefs = loadPrefs();
    return this.prefs;
  }

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  private changed(): void {
    for (const fn of this.listeners) fn();
  }

  getLeftHanded = (): boolean => this.p.leftHanded;
  getMenuOpen = (): boolean => this.menuOpen;

  setLeftHanded(v: boolean): void {
    if (this.p.leftHanded === v) return;
    this.prefs = { ...this.p, leftHanded: v };
    try {
      window.localStorage.setItem(PREFS_KEY, JSON.stringify(this.prefs));
    } catch {
      /* not persisted */
    }
    this.changed();
  }

  setMenuOpen(v: boolean): void {
    if (this.menuOpen === v) return;
    this.menuOpen = v;
    this.changed();
  }

  signal(s: HudSignal): void {
    for (const fn of this.signalListeners) fn(s);
  }

  onSignal(fn: (s: HudSignal) => void): () => void {
    this.signalListeners.add(fn);
    return () => this.signalListeners.delete(fn);
  }
}

export const hud = new HudStore();

const serverFalse = () => false;

export function useLeftHanded(override?: boolean): boolean {
  const v = useSyncExternalStore(hud.subscribe, hud.getLeftHanded, serverFalse);
  return override ?? v;
}

export function useMenuOpen(): boolean {
  return useSyncExternalStore(hud.subscribe, hud.getMenuOpen, serverFalse);
}

/** Short haptic tick where supported (Android Chrome); silently ignored elsewhere. */
export function haptic(pattern: number | number[] = 10): void {
  try {
    if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") navigator.vibrate(pattern);
  } catch {
    /* blocked by permissions policy or no user activation yet */
  }
}

export function isFullscreen(): boolean {
  return typeof document !== "undefined" && !!document.fullscreenElement;
}

export function fullscreenSupported(): boolean {
  return typeof document !== "undefined" && !!document.documentElement.requestFullscreen;
}

export async function toggleFullscreen(): Promise<void> {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await document.documentElement.requestFullscreen({ navigationUI: "hide" });
  } catch {
    /* refused (iOS Safari, iframe without allowfullscreen) */
  }
}

export function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/**
 * Development-only debug handle (`window.__topkings`) so the clock and bus can be driven from
 * the console or automated checks (e.g. in a hidden preview where requestAnimationFrame stalls).
 * Stripped from production builds by the NODE_ENV check.
 */
export function exposeDebugHandle(handle: Record<string, unknown>): () => void {
  if (process.env.NODE_ENV === "production" || typeof window === "undefined") return () => {};
  const w = window as unknown as { __topkings?: Record<string, unknown> };
  w.__topkings = { ...w.__topkings, ...handle };
  return () => {
    if (w.__topkings) for (const k of Object.keys(handle)) delete w.__topkings[k];
  };
}

/** True when keyboard shortcuts must not fire (typing in a field, or a modal panel is open). */
export function shortcutsBlocked(e: KeyboardEvent): boolean {
  const t = e.target as HTMLElement | null;
  if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return true;
  return e.ctrlKey || e.metaKey || e.altKey;
}
