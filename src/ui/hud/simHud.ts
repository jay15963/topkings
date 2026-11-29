/**
 * HUD-side memory of the simulation (ui-audio): every Chronicle event seen on the bus, the followed
 * band/lineage, the latest polity table and a few view flags shared by the M1 HUD pieces (Crônica,
 * civ card, onboarding, Year-0 screen). One store per Bus (WeakMap), attached on first use.
 * Snapshot handling is the hot path: it only keeps references and notifies at ≤ 2 Hz.
 */
import { useSyncExternalStore } from "react";
import type { Bus } from "@/game/core/bus";
import type { ChronicleEvent, LineageId, MapMode, PolityId, PolityInfo, WorldClock } from "@/game/sim/types";

/** Keep at most this many events (oldest trivia dropped first). */
const MAX_EVENTS = 4000;

export interface FollowState {
  polityId: PolityId;
  lineageId: LineageId;
  name: string;
}

export class SimHud {
  events: ChronicleEvent[] = [];
  /** Event id → event (for the civ card's recent entries and the Year-0 summary). */
  readonly byId = new Map<number, ChronicleEvent>();
  follow: FollowState = { polityId: 0, lineageId: 0, name: "" };
  polities: PolityInfo[] = [];
  polityById = new Map<PolityId, PolityInfo>();
  day = 0;
  yearAS = 4000;
  clock: WorldClock = { lacuna: 0, lumeTotal: 1, silenced: 0 };
  mapMode: MapMode = "reinos";
  reveal = false;
  ready = false;
  /** The follow onboarding is open: map taps pick a band instead of opening the civ card. */
  onboarding = false;
  /** The Year-0 screen is up (map taps ignored). */
  ended = false;
  /** The Crônica panel is open (TopBar button state). */
  chronicleOpen = false;

  eventsVersion = 0;
  stateVersion = 0;
  worldVersion = 0;

  private eventFns = new Set<() => void>();
  private stateFns = new Set<() => void>();
  private worldFns = new Set<() => void>();
  private lastWorldNotify = 0;
  private worldTimer: ReturnType<typeof setTimeout> | null = null;
  private eventTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(bus: Bus) {
    bus.on("chronicleEvent", (e) => this.addEvent(e));
    bus.on("followChanged", (f) => {
      this.follow = { ...f };
      this.bumpState();
    });
    bus.on("simReady", () => {
      this.ready = true;
      this.bumpState();
    });
    bus.on("mapMode", ({ mode }) => {
      this.mapMode = mode;
      this.bumpState();
    });
    bus.on("revealWorld", ({ reveal }) => {
      this.reveal = reveal;
      this.bumpState();
    });
    bus.on("simSnapshot", (s) => {
      this.polities = s.polities;
      this.day = s.day;
      this.yearAS = s.yearAS;
      this.clock = s.clock;
      if (!this.ready) {
        this.ready = true;
        this.bumpState();
      }
      if (s.follow.polityId !== this.follow.polityId || s.follow.lineageId !== this.follow.lineageId) {
        const p = s.polities.find((x) => x.id === s.follow.polityId);
        this.follow = { polityId: s.follow.polityId, lineageId: s.follow.lineageId, name: p?.name ?? this.follow.name };
        this.bumpState();
      }
      this.scheduleWorld();
    });
  }

  private addEvent(e: ChronicleEvent): void {
    if (this.byId.has(e.id)) return;
    this.events.push(e);
    this.byId.set(e.id, e);
    if (this.events.length > MAX_EVENTS) {
      // Drop the oldest trivia first; then the oldest of anything.
      let i = this.events.findIndex((x) => x.importance === 0);
      if (i < 0 || i > MAX_EVENTS / 2) i = 0;
      const [gone] = this.events.splice(i, 1);
      this.byId.delete(gone.id);
    }
    // Bursts (a yearly step can emit dozens) re-render once.
    if (!this.eventTimer)
      this.eventTimer = setTimeout(() => {
        this.eventTimer = null;
        this.eventsVersion++;
        for (const fn of this.eventFns) fn();
      }, 60);
  }

  private bumpState(): void {
    this.stateVersion++;
    for (const fn of this.stateFns) fn();
  }

  private scheduleWorld(): void {
    if (this.worldTimer) return;
    const now = typeof performance !== "undefined" ? performance.now() : 0;
    const wait = Math.max(0, 500 - (now - this.lastWorldNotify));
    this.worldTimer = setTimeout(() => {
      this.worldTimer = null;
      this.lastWorldNotify = typeof performance !== "undefined" ? performance.now() : 0;
      this.polityById = new Map(this.polities.map((p) => [p.id, p]));
      this.worldVersion++;
      for (const fn of this.worldFns) fn();
    }, wait);
  }

  setOnboarding(v: boolean): void {
    if (this.onboarding === v) return;
    this.onboarding = v;
    this.bumpState();
  }

  setChronicleOpen(v: boolean): void {
    if (this.chronicleOpen === v) return;
    this.chronicleOpen = v;
    this.bumpState();
  }

  setEnded(v: boolean): void {
    if (this.ended === v) return;
    this.ended = v;
    this.bumpState();
  }

  polity(id: PolityId): PolityInfo | undefined {
    return this.polityById.get(id) ?? this.polities.find((p) => p.id === id);
  }

  subscribeEvents = (fn: () => void) => {
    this.eventFns.add(fn);
    return () => this.eventFns.delete(fn);
  };
  subscribeState = (fn: () => void) => {
    this.stateFns.add(fn);
    return () => this.stateFns.delete(fn);
  };
  subscribeWorld = (fn: () => void) => {
    this.worldFns.add(fn);
    return () => this.worldFns.delete(fn);
  };
}

const stores = new WeakMap<Bus, SimHud>();

/** The HUD sim store of this bus (created and subscribed on first call; call it as early as possible). */
export function attachSimHud(bus: Bus): SimHud {
  let s = stores.get(bus);
  if (!s) {
    s = new SimHud(bus);
    stores.set(bus, s);
  }
  return s;
}

const zero = () => 0;

export function useSimEvents(store: SimHud): number {
  return useSyncExternalStore(store.subscribeEvents, () => store.eventsVersion, zero);
}

export function useSimState(store: SimHud): number {
  return useSyncExternalStore(store.subscribeState, () => store.stateVersion, zero);
}

export function useSimWorld(store: SimHud): number {
  return useSyncExternalStore(store.subscribeWorld, () => store.worldVersion, zero);
}

// ------------------------------------------------------------------------- formatting (pt-BR)

const NUM = typeof Intl !== "undefined" ? new Intl.NumberFormat("pt-BR") : null;

export function fmtInt(n: number): string {
  const v = Math.round(n);
  return NUM ? NUM.format(v) : String(v);
}

/** 12400 → "12,4 mil", 2300000 → "2,3 milhões". */
export function fmtPeople(n: number): string {
  if (n >= 1e6) return `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1).replace(".", ",")} ${n >= 2e6 ? "milhões" : "milhão"}`;
  if (n >= 1e4) return `${(n / 1e3).toFixed(n >= 1e5 ? 0 : 1).replace(".", ",")} mil`;
  return fmtInt(n);
}

/** Year label: 2311 → "2311 a.S.", 0 → "Ano 0", −12 → "12 d.S.". */
export function fmtYear(yearAS: number): string {
  const y = Math.round(yearAS);
  if (y > 0) return `${y} a.S.`;
  if (y === 0) return "Ano 0";
  return `${-y} d.S.`;
}

/** Whole years between two game days: "1 ano", "312 anos". */
export function fmtAge(days: number): string {
  const y = Math.max(0, Math.floor(days / 365));
  if (y < 1) return "menos de um ano";
  return y === 1 ? "1 ano" : `${fmtInt(y)} anos`;
}

/** Roman numerals for century dividers. */
export function roman(n: number): string {
  const map: [number, string][] = [
    [1000, "M"],
    [900, "CM"],
    [500, "D"],
    [400, "CD"],
    [100, "C"],
    [90, "XC"],
    [50, "L"],
    [40, "XL"],
    [10, "X"],
    [9, "IX"],
    [5, "V"],
    [4, "IV"],
    [1, "I"],
  ];
  let out = "";
  let v = Math.max(0, Math.floor(n));
  for (const [k, s] of map)
    while (v >= k) {
      out += s;
      v -= k;
    }
  return out || "0";
}
