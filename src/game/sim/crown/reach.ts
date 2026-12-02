/**
 * March-neighbours (docs/M2-SPEC.md §12, user decision 2026-12-01 "option (b)"): two tribe-or-larger
 * realms are neighbours for war when a host of one can reach the other's nearest settlement within
 * WAR_REACH_DAYS of march, even without a shared border. Owned by sim-crown.
 *
 * Computed for the player's realm only (the dynasty is the one realm that must find a war; AI realms
 * keep their M1 bordering rhythm and may declare on the player through this map): one bounded
 * multi-source Dijkstra from the realm's settlements over the war route cost grid (war/path
 * PathPlanner: same cost-km as the route preview, days = cost-km / march km per day), refreshed every
 * crown.yearly (and in crown.monthly when the player's realm changed) and saved, so a resumed run reads the same map.
 *
 * Deterministic: + − × ÷ only; pop order (cost, cell); no wall time. ~2–6 k cells per refresh.
 */
import { SIM_CELLS, SIM_H, SIM_W, marchKmPerDay, type PolityId } from "../types";
import type { PathPlanner } from "../war/path";
import type { CrownShared } from "./shared";
import { yearASOf } from "./shared";

/** Max days of march between a realm's settlement and the other's nearest one (PROPOSED). */
export const WAR_REACH_DAYS = 60;
/** Hard cap on visited cells per refresh (perf guard; coastal sea is cheap to cross). */
const REACH_VISIT_CAP = 40000;

class Heap {
  k: number[] = [];
  c: number[] = [];
  clear(): void {
    this.k.length = 0;
    this.c.length = 0;
  }
  get size(): number {
    return this.k.length;
  }
  private less(i: number, j: number): boolean {
    return this.k[i] < this.k[j] || (this.k[i] === this.k[j] && this.c[i] < this.c[j]);
  }
  private swap(i: number, j: number): void {
    const tk = this.k[i];
    this.k[i] = this.k[j];
    this.k[j] = tk;
    const tc = this.c[i];
    this.c[i] = this.c[j];
    this.c[j] = tc;
  }
  push(key: number, cell: number): void {
    this.k.push(key);
    this.c.push(cell);
    let i = this.k.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (!this.less(i, p)) break;
      this.swap(i, p);
      i = p;
    }
  }
  /** Pops the minimum; returns its cell (key in `lastKey`). */
  lastKey = 0;
  pop(): number {
    const cell = this.c[0];
    this.lastKey = this.k[0];
    const lk = this.k.pop() as number;
    const lc = this.c.pop() as number;
    if (this.k.length) {
      this.k[0] = lk;
      this.c[0] = lc;
      let i = 0;
      const n = this.k.length;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < n && this.less(l, m)) m = l;
        if (r < n && this.less(r, m)) m = r;
        if (m === i) break;
        this.swap(i, m);
        i = m;
      }
    }
    return cell;
  }
}

export class MarchReach {
  /** Realm the map was computed for (0 = none). */
  from: PolityId = 0;
  /** Day of the last refresh (−1 = never). */
  day = -1;
  /** Target realm → whole days of march to its nearest settlement (ascending id). */
  days = new Map<PolityId, number>();
  /** Cells visited by the last refresh (harness). */
  lastVisited = 0;

  private readonly sh: CrownShared;
  private readonly heap = new Heap();
  /** Lazily allocated (6 MB): only once a dynasty rules. Stamped per refresh, never cleared. */
  private dist: Float64Array | null = null;
  private stamp: Int32Array | null = null;
  private gen = 0;
  private targets = new Map<number, PolityId>();

  constructor(sh: CrownShared) {
    this.sh = sh;
  }

  /** `p` is a march-neighbour of `player` (the map is only valid for the realm it was made for). */
  has(player: PolityId, p: PolityId): boolean {
    return !!player && player === this.from && this.days.has(p);
  }

  /**
   * crown.monthly: only when the realm changed (founding, following an heir; rare). The yearly refresh
   * runs in crown.yearly (`dueYearly`), so the Dijkstra never lands in the monthly p95.
   */
  due(player: PolityId): boolean {
    return player !== this.from;
  }


  private planner(): PathPlanner | null {
    const w = this.sh.ctx.war as unknown as { engine?: { planner?: PathPlanner } };
    const p = w.engine?.planner;
    return p && p.built ? p : null;
  }

  /** Recompute the map for `player` (a band or a realm without settlements gets an empty map). */
  refresh(player: PolityId, day: number): void {
    this.from = player;
    this.day = day;
    this.days = new Map();
    this.lastVisited = 0;
    const sh = this.sh;
    const b = sh.bridge;
    const pl = this.planner();
    if (!player || !b || !pl) return;
    const stage = b.stageOf(player);
    if (!stage || stage === "band") return;
    // Targets: settlement cells of every other tribe+ realm alive.
    const targets = this.targets;
    targets.clear();
    for (const p of sh.polities(day)) {
      if (p.id === player || p.stage === "band" || !p.capitalId) continue;
      for (const sid of b.settlementsOf(p.id)) {
        const s = b.settlement(sid);
        if (s && !targets.has(s.cell)) targets.set(s.cell, p.id);
      }
    }
    if (!targets.size) return;
    const maxCost = WAR_REACH_DAYS * marchKmPerDay(yearASOf(day));
    if (!this.dist || !this.stamp) {
      this.dist = new Float64Array(SIM_CELLS);
      this.stamp = new Int32Array(SIM_CELLS);
    }
    const dist = this.dist;
    const stamp = this.stamp;
    // stamp = 2·gen: reached (dist valid); 2·gen + 1: finalized.
    this.gen++;
    const seen = 2 * this.gen;
    const fin = seen + 1;
    const heap = this.heap;
    heap.clear();
    for (const sid of b.settlementsOf(player)) {
      const s = b.settlement(sid);
      if (!s || s.cell < 0 || s.cell >= SIM_CELLS || stamp[s.cell] === seen) continue;
      stamp[s.cell] = seen;
      dist[s.cell] = 0;
      heap.push(0, s.cell);
    }
    const found = new Map<PolityId, number>();
    const mc = pl.mc;
    let visited = 0;
    while (heap.size) {
      const c = heap.pop();
      const d = heap.lastKey;
      if (stamp[c] === fin || d > dist[c]) continue;
      stamp[c] = fin;
      if (++visited > REACH_VISIT_CAP) break;
      const tp = targets.get(c);
      if (tp !== undefined && !found.has(tp)) found.set(tp, d);
      const x = c % SIM_W;
      const y = (c - x) / SIM_W;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= SIM_H) continue;
        for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dy) continue;
          const nx = x + dx < 0 ? SIM_W - 1 : x + dx >= SIM_W ? 0 : x + dx;
          const n = ny * SIM_W + nx;
          if (mc[n] >= 255 || stamp[n] === fin) continue;
          const nd = d + pl.stepCost(c, n);
          if (nd > maxCost) continue;
          if (stamp[n] === seen && nd >= dist[n]) continue;
          stamp[n] = seen;
          dist[n] = nd;
          heap.push(nd, n);
        }
      }
    }
    this.lastVisited = visited;
    const kmDay = marchKmPerDay(yearASOf(day));
    for (const p of [...found.keys()].sort((a, c) => a - c)) this.days.set(p, Math.max(1, Math.ceil((found.get(p) as number) / kmDay)));
    targets.clear();
  }

  save(): { from: number; day: number; days: [number, number][] } {
    return { from: this.from, day: this.day, days: [...this.days] };
  }

  load(s: { from: number; day: number; days: [number, number][] } | undefined): void {
    if (!s) {
      this.from = 0;
      this.day = -1;
      this.days = new Map();
      return;
    }
    this.from = s.from;
    this.day = s.day;
    this.days = new Map(s.days);
  }
}
