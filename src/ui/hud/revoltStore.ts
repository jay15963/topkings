/**
 * GDD §6f Revolta, HUD side: the last per-city revolt layer the worker sent (SimSnapshot.cityRevolt;
 * null = unchanged), the town names (deltas accumulated) and each town's realm, shared by the Revolta
 * legend, the city card and the revolt notices. One store per Bus (WeakMap), attached by GameRoot at
 * start so no name delta is missed. Notifies at most ~2×/s.
 */
import { useSyncExternalStore } from "react";
import type { Bus } from "@/game/core/bus";
import type { NoticeInput } from "@/game/core/types";
import type { SimSnapshot } from "@/game/sim/types";
import { REVOLT_FLAG, REVOLT_LABEL, REVOLT_TOP, type CityRevoltBlock } from "@/game/sim/society/revolt";
import { RISE_MONTHS } from "@/game/sim/society/tuning";

export type RevoltTier = "calm" | "risk" | "imminent" | "risen";

export interface TownRevolt {
  revolt: number;
  flags: number;
  months: number;
  tier: RevoltTier;
  /** pt-BR labels of the two biggest causes (may be empty). */
  causes: string[];
}

export function tierOf(flags: number): RevoltTier {
  if (flags & REVOLT_FLAG.risen) return "risen";
  if (flags & REVOLT_FLAG.imminent) return "imminent";
  if (flags & REVOLT_FLAG.risk) return "risk";
  return "calm";
}

/** "~3 anos" / "~8 meses" until a red town rises. */
export function riseIn(months: number): string {
  const left = Math.max(1, RISE_MONTHS - months);
  if (left >= 18) return `~${Math.round(left / 12)} anos`;
  if (left >= 12) return "~1 ano";
  return `~${left} ${left > 1 ? "meses" : "mês"}`;
}

const TIER_RANK: Record<RevoltTier, number> = { calm: 0, risk: 1, imminent: 2, risen: 3 };

export class RevoltStore {
  block: CityRevoltBlock | null = null;
  private idx = new Map<number, number>();
  readonly names = new Map<number, string>();
  readonly polityOf = new Map<number, number>();
  /** Town position (lon, lat) for the notices' tap-to-fly. */
  readonly pos = new Map<number, [number, number]>();
  version = 0;
  /** Last tier seen per town of the player's realm (notices fire on the way up only). */
  private seen = new Map<number, RevoltTier>();
  private seenPlayer = 0;
  private crossVersion = -1;
  private fns = new Set<() => void>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private polAt = -1e9;

  constructor(bus: Bus) {
    bus.on("simSnapshot", (s) => this.ingest(s));
  }

  private ingest(s: SimSnapshot): void {
    for (const nm of s.settlementNames ?? []) this.names.set(nm.id, nm.name);
    const fresh = !!s.cityRevolt && s.cityRevolt !== this.block;
    const now = typeof performance !== "undefined" ? performance.now() : 0;
    if (fresh || now - this.polAt > 1000) {
      this.polAt = now;
      const b = s.settlements;
      if (b) {
        this.polityOf.clear();
        for (let i = 0; i < b.count; i++) {
          this.polityOf.set(b.id[i], b.polityId[i]);
          const p = this.pos.get(b.id[i]);
          if (p) {
            p[0] = b.lon[i];
            p[1] = b.lat[i];
          } else this.pos.set(b.id[i], [b.lon[i], b.lat[i]]);
        }
        if (this.pos.size > b.count * 2 + 64) for (const id of [...this.pos.keys()]) if (!this.polityOf.has(id)) this.pos.delete(id);
      }
    }
    if (!fresh) return;
    this.block = s.cityRevolt!;
    this.idx.clear();
    const ids = this.block.ids;
    for (let k = 0; k < ids.length; k++) this.idx.set(ids[k], k);
    this.version++;
    this.schedule();
  }

  get(id: number): TownRevolt | null {
    const b = this.block;
    const k = b ? this.idx.get(id) : undefined;
    if (!b || k === undefined) return null;
    const causes: string[] = [];
    if (b.top)
      for (let j = 0; j < 2; j++) {
        const c = b.top[k * 2 + j];
        if (c !== 255 && c < REVOLT_TOP.length) causes.push(REVOLT_LABEL[REVOLT_TOP[c]]);
      }
    return { revolt: b.revolt[k], flags: b.flags[k], months: b.months[k], tier: tierOf(b.flags[k]), causes };
  }

  /** The player's towns by tier (Revolta legend). */
  counts(player: number): { towns: number; risk: number; imminent: number; risen: number; worst: number } {
    const out = { towns: 0, risk: 0, imminent: 0, risen: 0, worst: 0 };
    const b = this.block;
    if (!b || !player) return out;
    let worstRv = -1;
    for (let k = 0; k < b.ids.length; k++) {
      const id = b.ids[k];
      if (this.polityOf.get(id) !== player) continue;
      out.towns++;
      const t = tierOf(b.flags[k]);
      if (t === "risk") out.risk++;
      else if (t === "imminent") out.imminent++;
      else if (t === "risen") out.risen++;
      if (!(b.flags[k] & REVOLT_FLAG.capital) && b.revolt[k] > worstRv) {
        worstRv = b.revolt[k];
        out.worst = id;
      }
    }
    return out;
  }

  /**
   * Notices for the player's towns whose revolt tier went up since the last layer (yellow: "Cresce a
   * revolta", red: "Levante iminente"). The first layer after a (re)start only records the tiers.
   * Risings, crushed risings and independences come as Chronicle notices from the sim.
   */
  crossings(player: number): NoticeInput[] {
    const b = this.block;
    if (!b || !player || (player === this.seenPlayer && this.version === this.crossVersion)) return [];
    this.crossVersion = this.version;
    const first = player !== this.seenPlayer;
    if (first) {
      this.seen.clear();
      this.seenPlayer = player;
    }
    const out: NoticeInput[] = [];
    const live = new Set<number>();
    for (let k = 0; k < b.ids.length; k++) {
      const id = b.ids[k];
      if (this.polityOf.get(id) !== player) continue;
      live.add(id);
      const t = tierOf(b.flags[k]);
      const was = this.seen.get(id);
      this.seen.set(id, t);
      if (first || was === undefined || TIER_RANK[t] <= TIER_RANK[was] || t === "risen" || t === "calm") continue;
      const name = this.names.get(id) ?? "uma cidade";
      const tr = this.get(id);
      const why = tr && tr.causes.length ? ` Motivos: ${tr.causes.map((c) => c.toLowerCase()).join(" e ")}.` : "";
      const at = this.pos.get(id);
      const lon = at ? at[0] : undefined;
      const lat = at ? at[1] : undefined;
      const help = " Uma guarnição, o Orçamento da Corte, uma Casa do Governador, uma Rota da Coroa até a capital ou o alívio de imposto acalmam a cidade.";
      if (t === "imminent")
        out.push({
          category: "revolt",
          title: `Levante iminente em ${name}`,
          body: `${name} chegou a ${b.revolt[k]}% de revolta. Se ficar no vermelho, se levanta contra a coroa em ${riseIn(b.months[k])}.${why}${help}`,
          sourceKey: `revolt:imminent:${id}`,
          kind: "unrest",
          lon,
          lat,
        });
      else
        out.push({
          category: "distant",
          title: `Cresce a revolta em ${name}`,
          body: `${name} está com ${b.revolt[k]}% de revolta (risco de levante a partir de 75%).${why}${help}`,
          sourceKey: `revolt:risk:${id}`,
          kind: "unrest",
          lon,
          lat,
        });
    }
    for (const id of [...this.seen.keys()]) if (!live.has(id)) this.seen.delete(id);
    return out;
  }

  subscribe = (fn: () => void): (() => void) => {
    this.fns.add(fn);
    return () => this.fns.delete(fn);
  };

  private schedule(): void {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      for (const fn of this.fns) fn();
    }, 500);
  }
}

const STORES = new WeakMap<Bus, RevoltStore>();

export function attachRevolt(bus: Bus): RevoltStore {
  let s = STORES.get(bus);
  if (!s) {
    s = new RevoltStore(bus);
    STORES.set(bus, s);
  }
  return s;
}

export function useRevolt(store: RevoltStore): number {
  return useSyncExternalStore(
    store.subscribe,
    () => store.version,
    () => 0,
  );
}
