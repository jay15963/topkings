"use client";

/**
 * M5 "Casca da interface" (docs/M5-SPEC.md, owner ui-shell): one tiny store per Bus that
 *  - says which shell window is open (Pesquisa, Diplomacia, Ranking, Enciclopédia…): the button row
 *    under the realm card toggles it, the owners of those windows read it with `useShellWindow`;
 *  - keeps the M5 snapshot fields the shell reads (ranking, myRank, known, pendingEvent), read loosely
 *    so the shell works before / without the sim owners' fields;
 *  - queues decisions for the central decision modal (notices clicked, pending events).
 *
 * Window contract for other owners:
 *   import { attachShell, useShellWindow } from "@/ui/hud/shell/shellStore";
 *   const shell = attachShell(bus); const open = useShellWindow(shell) === "research";
 *   shell.close() when the window's ✕ / Esc closes it.
 */
import { useSyncExternalStore } from "react";
import type { Bus } from "@/game/core/bus";
import type { PolityId } from "@/game/sim/types";

export type ShellWindow = "" | "lume" | "research" | "ledger" | "diplomacy" | "ranking" | "codex" | "save";

export type RankTier = "gold" | "silver" | "bronze";

export interface RankEntry {
  id: PolityId;
  score: number;
  rank: number;
  tier: RankTier;
  known: boolean;
}

export interface EventChoice {
  id: number;
  label: string;
  /** Short effect line shown under the choice ("+20 de relação com…"). */
  effect?: string;
}

/** A pending decision event (sim-diplo `pendingEvent`), read loosely. */
export interface PendingEvent {
  id: number;
  title: string;
  body: string;
  choices: EventChoice[];
  glyph?: string;
}

/** One decision shown in the central modal. */
export interface Decision {
  key: string;
  title: string;
  body: string;
  /** Small caption above the title ("Aviso", "Evento"). */
  kicker?: string;
  /** Optional illustration: a notice category or event glyph name. */
  glyph?: string;
  choices: { label: string; effect?: string; tone?: "gold" | "ink" | "vermilion"; pick: () => void }[];
  /** Pause the game while the modal is open (Lei do Tempo). */
  pause?: boolean;
}

/** Rank tiers (GDD §6c): top 10 gold, 11–32 silver, 33+ bronze. */
export function tierOf(rank: number): RankTier {
  return rank <= 10 ? "gold" : rank <= 32 ? "silver" : "bronze";
}

type Loose = Record<string, unknown>;

function readRanking(v: unknown): RankEntry[] | null {
  if (!Array.isArray(v)) return null;
  const out: RankEntry[] = [];
  for (const r of v as Loose[]) {
    if (!r || typeof r !== "object") continue;
    const rank = Number(r.rank) || 0;
    out.push({
      id: Number(r.id ?? r.polityId) || 0,
      score: Number(r.score) || 0,
      rank,
      tier: r.tier === "gold" || r.tier === "silver" || r.tier === "bronze" ? r.tier : tierOf(rank),
      known: r.known !== false,
    });
  }
  out.sort((a, b) => a.rank - b.rank);
  return out;
}

function readEvent(v: unknown): PendingEvent | null {
  if (!v || typeof v !== "object") return null;
  const e = v as Loose;
  const choices = Array.isArray(e.choices) ? (e.choices as Loose[]) : [];
  return {
    id: Number(e.id ?? e.eventId) || 0,
    title: String(e.title ?? e.name ?? "Uma decisão"),
    body: String(e.body ?? e.text ?? e.description ?? ""),
    glyph: typeof e.glyph === "string" ? e.glyph : typeof e.kind === "string" ? e.kind : undefined,
    choices: choices
      // sim-diplo marks choices the realm cannot afford as disabled: they are not offered
      .filter((c) => !(c && typeof c === "object" && c.disabled === true))
      .map((c, i) => {
        const o = c && typeof c === "object" ? c : null;
        const fx = o ? (o.effect ?? o.effects ?? o.hint) : undefined;
        return {
          id: o && o.index !== undefined ? Number(o.index) : o && o.id !== undefined ? Number(o.id) : i,
          label: String(typeof c === "string" ? c : (o?.label ?? o?.title ?? `Escolha ${i + 1}`)),
          effect: Array.isArray(fx) ? (fx.length ? fx.map(String).join(" · ") : undefined) : fx ? String(fx) : undefined,
        };
      }),
  };
}

export class ShellStore {
  window: ShellWindow = "";
  ranking: RankEntry[] = [];
  myRank = 0;
  known: Set<PolityId> | null = null;
  pendingEvent: PendingEvent | null = null;
  decisions: Decision[] = [];
  private version = 0;
  private listeners = new Set<() => void>();

  constructor(bus: Bus) {
    bus.on("simSnapshot", (s) => {
      const l = s as unknown as Loose;
      let changed = false;
      const rk = readRanking(l.ranking);
      if (rk) {
        this.ranking = rk;
        changed = true;
      }
      if (typeof l.myRank === "number" && l.myRank !== this.myRank) {
        this.myRank = l.myRank;
        changed = true;
      }
      if (Array.isArray(l.known)) {
        this.known = new Set(l.known as number[]);
        changed = true;
      }
      if ("pendingEvent" in l) {
        let ev = readEvent(l.pendingEvent);
        if (ev && this.answered.has(ev.id)) ev = null;
        if ((ev?.id ?? -1) !== (this.pendingEvent?.id ?? -1)) {
          this.pendingEvent = ev;
          changed = true;
        }
      }
      if (changed) this.bump();
    });
  }

  /** Is this realm discovered by the player? Unknown until the fog owner sends `known`. */
  knows(id: PolityId, player: PolityId): boolean {
    if (id === player) return true;
    const r = this.ranking.find((e) => e.id === id);
    if (r && !r.known) return false;
    return !this.known || this.known.has(id);
  }

  rankOf(id: PolityId): RankEntry | undefined {
    return this.ranking.find((e) => e.id === id);
  }

  /** Windows whose owner component is mounted (others fall back to the shell's own view). */
  private owners = new Map<ShellWindow, number>();
  /** A window owner calls this on mount (returns the unregister for its cleanup). */
  registerWindow(w: ShellWindow): () => void {
    this.owners.set(w, (this.owners.get(w) ?? 0) + 1);
    return () => this.owners.set(w, Math.max(0, (this.owners.get(w) ?? 1) - 1));
  }
  hasOwner(w: ShellWindow): boolean {
    return (this.owners.get(w) ?? 0) > 0;
  }

  open(w: ShellWindow): void {
    if (this.window === w) return;
    this.window = w;
    this.bump();
  }
  toggle(w: ShellWindow): void {
    this.open(this.window === w ? "" : w);
  }
  close(): void {
    this.open("");
  }

  /** Event ids already answered (the snapshot may still carry one until the order lands). */
  private answered = new Set<number>();
  answerEvent(id: number): void {
    this.answered.add(id);
    if (this.pendingEvent?.id === id) this.pendingEvent = null;
    this.bump();
  }

  pushDecision(d: Decision): void {
    if (this.decisions.some((x) => x.key === d.key)) return;
    this.decisions = [...this.decisions, d];
    this.bump();
  }
  popDecision(key: string): void {
    const next = this.decisions.filter((d) => d.key !== key);
    if (next.length === this.decisions.length) return;
    this.decisions = next;
    this.bump();
  }

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };
  getVersion = (): number => this.version;
  private bump(): void {
    this.version++;
    for (const fn of this.listeners) fn();
  }
}

const stores = new WeakMap<Bus, ShellStore>();

export function attachShell(bus: Bus): ShellStore {
  let s = stores.get(bus);
  if (!s) {
    s = new ShellStore(bus);
    stores.set(bus, s);
  }
  return s;
}

/** Re-render on any shell change; returns the store version. */
export function useShell(store: ShellStore): number {
  return useSyncExternalStore(store.subscribe, store.getVersion, store.getVersion);
}

/** The open shell window ("" = none). */
export function useShellWindow(store: ShellStore): ShellWindow {
  return useSyncExternalStore(store.subscribe, () => store.window, () => "");
}
