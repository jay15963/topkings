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

export class Ranking {
  entries: RankEntry[] = [];
  private byId = new Map<number, RankEntry>();
  day = -1;

  compute(list: readonly PolityInfo[], inp: RankInputs, day: number): void {
    const rows: { p: PolityInfo; raw: RankParts }[] = [];
    const max: RankParts = { army: 1, navy: 1, ideas: 1, living: 0.01, area: 1, pop: 1, economy: 1 };
    for (const p of list) {
      if (p.stage === "band") continue;
      const raw: RankParts = {
        army: Math.max(0, inp.army(p.id)),
        navy: Math.max(0, inp.navy(p.id)),
        ideas: Math.max(0, inp.ideas(p.id)),
        living: Math.max(0, Math.min(1, inp.living(p))),
        area: Math.max(0, p.area),
        pop: Math.max(0, p.pop),
        economy: Math.max(0, inp.economy(p)),
      };
      for (const k of KEYS) if (raw[k] > max[k]) max[k] = raw[k];
      rows.push({ p, raw });
    }
    const out: RankEntry[] = [];
    for (const { p, raw } of rows) {
      const parts = {} as RankParts;
      let s = 0;
      for (const k of KEYS) {
        // sqrt: a realm half as big as the largest still scores ~70% of the part (less winner-takes-all).
        const v = Math.round(1000 * RANK_WEIGHTS[k] * Math.sqrt(raw[k] / max[k]));
        parts[k] = v;
        s += v;
      }
      out.push({ id: p.id, score: s, rank: 0, tier: "bronze", known: true, parts });
    }
    out.sort((a, b) => b.score - a.score || a.id - b.id);
    this.byId.clear();
    for (let i = 0; i < out.length; i++) {
      out[i].rank = i + 1;
      out[i].tier = tierOf(i + 1);
      this.byId.set(out[i].id, out[i]);
    }
    this.entries = out;
    this.day = day;
  }

  of(p: PolityId): RankEntry | null {
    return this.byId.get(p) ?? null;
  }

  /** Snapshot list for the viewer: `known` from sim-explore (unknown realms keep score/rank, UI hides them). */
  view(viewer: PolityId, knows: (a: PolityId, b: PolityId) => boolean): RankEntry[] {
    return this.entries.map((e) => ({ ...e, known: !viewer || e.id === viewer || knows(viewer, e.id) }));
  }
}
