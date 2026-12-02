/**
 * M5 "Ranking de potências" (GDD §6c, Victoria 3 style). Owned by sim-diplo.
 *
 * Monthly score per realm (bands excluded): army, navy, Ideas, standard of living, area, population and
 * economy, each as a share of the world's best (0..1) times its weight, ×1000. Rank 1..N by score (ties
 * by id). Tiers: gold 1–10 (great powers), silver 11–32, bronze 33+.
 * Pure view: derived from sim state, never folded into the checksum nor saved (recomputed on demand).
 */
import type { PolityId, PolityInfo } from "../types";

export type RankTier = "gold" | "silver" | "bronze";

export interface RankEntry {
  id: PolityId;
  score: number;
  rank: number;
  tier: RankTier;
  /** The viewer has discovered this realm (else the UI shows "?" / "Desconhecida"). */
  known: boolean;
  /** Per-component points (army, navy, ideas, living, area, pop, economy), for the tooltip. */
  parts?: RankParts;
}

export interface RankParts {
  army: number;
  navy: number;
  ideas: number;
  living: number;
  area: number;
  pop: number;
  economy: number;
}

export const RANK_WEIGHTS: RankParts = { army: 0.2, navy: 0.05, ideas: 0.15, living: 0.1, area: 0.15, pop: 0.15, economy: 0.2 };
export const RANK_PART_NAME: Record<keyof RankParts, string> = {
  army: "Exército",
  navy: "Marinha",
  ideas: "Ideias",
  living: "Padrão de vida",
  area: "Território",
  pop: "População",
  economy: "Economia",
};
export const GOLD_MAX = 10;
export const SILVER_MAX = 32;

export function tierOf(rank: number): RankTier {
  return rank <= GOLD_MAX ? "gold" : rank <= SILVER_MAX ? "silver" : "bronze";
}

/** Raw inputs per realm (crown/index.ts fills them from the army list, the economy and the Ideas). */
export interface RankInputs {
  army(p: PolityId): number;
  navy(p: PolityId): number;
  ideas(p: PolityId): number;
  /** 0..1 standard of living. */
  living(p: PolityInfo): number;
  economy(p: PolityInfo): number;
}

const KEYS = Object.keys(RANK_WEIGHTS) as (keyof RankParts)[];

const NK = KEYS.length;
const MIN_MAX: readonly number[] = KEYS.map((k) => (k === "living" ? 0.01 : 1));
const W_K: readonly number[] = KEYS.map((k) => RANK_WEIGHTS[k]);
const I_ARMY = KEYS.indexOf("army");
const I_NAVY = KEYS.indexOf("navy");
const I_IDEAS = KEYS.indexOf("ideas");
const I_LIVING = KEYS.indexOf("living");
const I_AREA = KEYS.indexOf("area");
const I_POP = KEYS.indexOf("pop");
const I_ECON = KEYS.indexOf("economy");

export class Ranking {
  day = -1;
  /**
   * Perf (M5 Passada B): raw inputs per realm (NK numbers), refreshed for one slice of the realms per
   * call (id % slices === slice; a realm new to the list is read at once). Scores live in flat arrays;
   * the RankEntry objects are built only when the view asks (snapshot time, not the sim month). A pure
   * view cache: never saved, never in the checksum, no sim decision reads the ranking.
   */
  private rawCache = new Map<number, Float64Array>();
  private ids: number[] = [];
  private parts = new Int32Array(0);
  private scores = new Int32Array(0);
  private order: number[] = [];
  private built: { day: number; entries: RankEntry[]; byId: Map<number, RankEntry> } | null = null;

  compute(list: readonly PolityInfo[], inp: RankInputs, day: number, slice = 0, slices = 1): void {
    const ids: number[] = [];
    const rows: Float64Array[] = [];
    const max = MIN_MAX.slice();
    const cache = this.rawCache;
    for (const p of list) {
      if (p.stage === "band") continue;
      let raw = cache.get(p.id);
      if (!raw || slices <= 1 || p.id % slices === slice) {
        if (!raw) cache.set(p.id, (raw = new Float64Array(NK)));
        raw[I_ARMY] = Math.max(0, inp.army(p.id));
        raw[I_NAVY] = Math.max(0, inp.navy(p.id));
        raw[I_IDEAS] = Math.max(0, inp.ideas(p.id));
        raw[I_LIVING] = Math.max(0, Math.min(1, inp.living(p)));
        raw[I_ECON] = Math.max(0, inp.economy(p));
      }
      // area and pop live on the info object: always current.
      raw[I_AREA] = Math.max(0, p.area);
      raw[I_POP] = Math.max(0, p.pop);
      for (let k = 0; k < NK; k++) if (raw[k] > max[k]) max[k] = raw[k];
      ids.push(p.id);
      rows.push(raw);
    }
    if (cache.size > ids.length) {
      const seen = new Set(ids);
      for (const id of [...cache.keys()]) if (!seen.has(id)) cache.delete(id);
    }
    const n = ids.length;
    const parts = new Int32Array(n * NK);
    const scores = new Int32Array(n);
    const inv = max.map((m) => 1 / m);
    for (let i = 0; i < n; i++) {
      const raw = rows[i];
      let sc = 0;
      for (let k = 0; k < NK; k++) {
        // sqrt: a realm half as big as the largest still scores ~70% of the part (less winner-takes-all).
        const v = Math.round(1000 * W_K[k] * Math.sqrt(raw[k] * inv[k]));
        parts[i * NK + k] = v;
        sc += v;
      }
      scores[i] = sc;
    }
    const order: number[] = new Array(n);
    for (let i = 0; i < n; i++) order[i] = i;
    order.sort((a, b) => scores[b] - scores[a] || ids[a] - ids[b]);
    this.ids = ids;
    this.parts = parts;
    this.scores = scores;
    this.order = order;
    this.built = null;
    this.day = day;
  }

  private build(): { entries: RankEntry[]; byId: Map<number, RankEntry> } {
    if (this.built && this.built.day === this.day) return this.built;
    const entries: RankEntry[] = [];
    const byId = new Map<number, RankEntry>();
    for (let r = 0; r < this.order.length; r++) {
      const i = this.order[r];
      const o = i * NK;
      const parts = {} as RankParts;
      for (let k = 0; k < NK; k++) parts[KEYS[k]] = this.parts[o + k];
      const e: RankEntry = { id: this.ids[i], score: this.scores[i], rank: r + 1, tier: tierOf(r + 1), known: true, parts };
      entries.push(e);
      byId.set(e.id, e);
    }
    this.built = { day: this.day, entries, byId };
    return this.built;
  }

  get entries(): RankEntry[] {
    return this.build().entries;
  }

  of(p: PolityId): RankEntry | null {
    return this.build().byId.get(p) ?? null;
  }

  /** Snapshot list for the viewer: `known` from sim-explore (unknown realms keep score/rank, UI hides them). */
  view(viewer: PolityId, knows: (a: PolityId, b: PolityId) => boolean): RankEntry[] {
    return this.build().entries.map((e) => ({ ...e, known: !viewer || e.id === viewer || knows(viewer, e.id) }));
  }
}
