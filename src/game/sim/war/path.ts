/**
 * HPA* route planning on the sim grid (docs/M2-SPEC.md §2.4), owned by sim-war.
 *
 * - Movement cost grid `mc` (0..254, 255 = impassable): land = grid.cost (terrain × river/Veio
 *   discounts; glacier 90 inside the crop); coastal sea (coastKm ≥ −COASTAL_SEA_MAX_KM) = 8 after an
 *   embark; open sea / lakes / outside the crop = 255.
 * - Step cost (symmetric, in "cost-km": km × cost / 10, so days = cost-km / march km/day):
 *   km × (mc[a] + mc[b]) / 20 + transition penalties (land↔sea: EMBARK_DAYS; entering/leaving a
 *   large river outside a ford: half of RIVER_CROSS_DAYS each way), penalties × PEN_KM_DAY.
 * - Abstract graph built once (32×16 clusters of 32×32 cells, E–W wrap): entrances on shared borders
 *   (one per maximal passable run, two at the ends when the run is longer than 12 cells), inter-edges
 *   across the border, intra-edges by bounded Dijkstra inside the cluster.
 * - Query: start/goal connected to their cluster's entrances, A* over the abstract graph, each hop
 *   refined with an in-cluster A* (no corner cutting past impassable cells), then string-pulled
 *   (exact line of sight on the cost grid) to ≤ 64 waypoints where possible (never by decimation).
 *   AI plans may stop after the first hops (`lazy`): the rest stays as abstract cells and
 *   is refined when the unit gets there (`refine`). Abstract paths are cached per (cluster from,
 *   cluster to) in a fixed LRU (the cost grid is static).
 *
 * Work = node expansions (abstract + cells), a deterministic count (never wall time).
 * Deterministic: + − × ÷ sqrt only; fixed neighbour order; ties broken by insertion order.
 */
import {
  COASTAL_SEA_MAX_KM,
  EMBARK_DAYS,
  HPA_CLUSTER,
  RIVER_CROSS_DAYS,
  RIVER_FORD_RANK,
  SIM_CELLS,
  SIM_H,
  SIM_LAT_NORTH,
  SIM_LAT_SOUTH,
  SIM_W,
  TERRAIN,
  simCellOf,
  type SimGrid,
} from "../types";

/** Cell kind bits. */
export const CK_SEA = 1;
export const CK_BIG_RIVER = 2;
/** Inland cell partly covered by a lake (costly; string pulling never cuts across one). */
export const CK_LAKE = 4;
/** Penalties are converted to cost-km at this reference march speed. */
const PEN_KM_DAY = 20;
const EMBARK_PEN = EMBARK_DAYS * PEN_KM_DAY;
const RIVER_PEN_HALF = (RIVER_CROSS_DAYS * PEN_KM_DAY) / 2;
/**
 * M2 let land hosts wade into coastal sea on their own ("embark"). Since M5 Passada B the sea is
 * crossed only aboard a transport fleet (GDD §6c), so coastal sea is closed to the land planner.
 */
const LAND_SEA_CROSSING = false;
/** Cost of coastal sea after embarking. */
export const SEA_COST = 8;
export const GLACIER_COST = 90;
/** Large rivers outside a ford: rank ≥ this (ranks RIVER_FORD_RANK..+1 are narrow = fords). */
export const BIG_RIVER_RANK = RIVER_FORD_RANK + 2;
/** Land fraction (0..255) under which an inland cell counts as lake shore (see build()). */
const LAKE_SHORE_LAND = 208;
/** coastKm above which a partly-wet cell is a lake shore, not a sea coast. */
const LAKE_INLAND_KM = 10;
const CL = HPA_CLUSTER;
const CX = SIM_W / CL;
const CY = SIM_H / CL;
const NCL = CX * CY;
const LCELLS = CL * CL;
const LRU_MAX = 512;
/** Cells kept in the entrance-edge memo (a few hundred bytes each). */
const EDGE_MEMO_MAX = 8192;
/** Max cells per string-pulled segment (keeps the spline detailed and LOS checks bounded). */
const MAX_SEG_CELLS = 20;
export const MAX_WAYPOINTS = 64;

export class MinHeap {
  keys: Float64Array;
  vals: Int32Array;
  n = 0;
  constructor(cap: number) {
    this.keys = new Float64Array(cap);
    this.vals = new Int32Array(cap);
  }
  clear(): void {
    this.n = 0;
  }
  push(k: number, v: number): void {
    if (this.n === this.keys.length) {
      const nk = new Float64Array(this.n * 2);
      nk.set(this.keys);
      const nv = new Int32Array(this.n * 2);
      nv.set(this.vals);
      this.keys = nk;
      this.vals = nv;
    }
    let i = this.n++;
    const keys = this.keys;
    const vals = this.vals;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (keys[p] <= k) break;
      keys[i] = keys[p];
      vals[i] = vals[p];
      i = p;
    }
    keys[i] = k;
    vals[i] = v;
  }
  /** Pops the min value (topKey holds its key). */
  topKey = 0;
  pop(): number {
    const keys = this.keys;
    const vals = this.vals;
    const v = vals[0];
    this.topKey = keys[0];
    const n = --this.n;
    if (n > 0) {
      const k = keys[n];
      const x = vals[n];
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= n) break;
        if (c + 1 < n && keys[c + 1] < keys[c]) c++;
        if (keys[c] >= k) break;
        keys[i] = keys[c];
        vals[i] = vals[c];
        i = c;
      }
      keys[i] = k;
      vals[i] = x;
    }
    return v;
  }
}

export interface PathResult {
  ok: boolean;
  reason: "openSea" | "unreachable" | null;
  /** Refined cell path (start … last refined cell). */
  cells: number[];
  /** Abstract cells still to refine (lazy plans; empty when fully refined). */
  pending: number[];
  /** Work units spent (node expansions). */
  work: number;
}

export class PathPlanner {
  readonly mc = new Uint8Array(SIM_CELLS);
  readonly ck = new Uint8Array(SIM_CELLS);
  /** Movement cost for march SPEED (= mc without the lake-shore planning penalty). */
  readonly speedCost = new Uint8Array(SIM_CELLS);
  readonly grid: SimGrid;
  private rowKmX = new Float64Array(SIM_H);
  private diagUp = new Float64Array(SIM_H);
  private diagDn = new Float64Array(SIM_H);
  private minF = 0.1;
  // abstract graph
  private nodeCell = new Int32Array(0);
  private cellNode = new Int32Array(SIM_CELLS).fill(-1);
  private edgeStart = new Int32Array(0);
  private edgeTo = new Int32Array(0);
  private edgeCost = new Float64Array(0);
  private clStart = new Int32Array(NCL + 1);
  private clNodes = new Int32Array(0);
  nodes = 0;
  edges = 0;
  built = false;
  // in-cluster search scratch
  private lDist = new Float64Array(LCELLS);
  private lStamp = new Int32Array(LCELLS);
  private lClosed = new Int32Array(LCELLS);
  private lParent = new Int16Array(LCELLS);
  private lGen = 0;
  private lHeap = new MinHeap(4096);
  // abstract search scratch
  private aG = new Float64Array(0);
  private aParent = new Int32Array(0);
  private aStamp = new Int32Array(0);
  private aClosed = new Int32Array(0);
  private aGoalCost = new Float64Array(0);
  private aGoalStamp = new Int32Array(0);
  private aGen = 0;
  private aHeap = new MinHeap(4096);
  private sEdgeNode: number[] = [];
  private sEdgeCost: number[] = [];
  /** Abstract path cache: key → interior node cells (LRU by Map insertion order). */
  cache = new Map<number, Int32Array>();
  /**
   * Perf memo of the start/goal cluster Dijkstras of abstractSearch: cell → its cluster's entrance
   * nodes reached and their in-cluster costs (the cost grid is static, costs are symmetric, so the
   * same entry serves a start or a goal). The entry keeps the work count of the search it replaces
   * and charges it again on a hit: the AI budget, hence the history, is unchanged (pure perf, never
   * saved). LRU by Map insertion order.
   */
  private edgeMemo = new Map<number, { nodes: Int32Array; costs: Float64Array; work: number }>();
  edgeMemoHits = 0;
  /** Work counter of the current query. */
  private work = 0;
  /** Totals (harness). */
  totalWork = 0;
  cacheHits = 0;

  constructor(grid: SimGrid) {
    this.grid = grid;
  }

  /** Build the cost grid and the abstract graph (≤ 300 ms desktop). */
  build(): void {
    const g = this.grid;
    const mc = this.mc;
    const ck = this.ck;
    const yN = Math.floor(((90 - SIM_LAT_NORTH) / 180) * SIM_H);
    const yS = Math.floor(((90 - SIM_LAT_SOUTH) / 180) * SIM_H);
    let minCost = 255;
    for (let y = 0; y < SIM_H; y++) {
      this.rowKmX[y] = g.cellKmX[y];
      for (let x = 0; x < SIM_W; x++) {
        const c = y * SIM_W + x;
        let k = 255;
        let kind = 0;
        if (y >= yN && y < yS) {
          if (g.land[c] >= 128) {
            if (g.playable[c]) k = g.cost[c];
            else if (g.terrain[c] === TERRAIN.glacier) k = GLACIER_COST;
            // Inland cells that are partly lake: the renderer draws the water at a finer scale than
            // the sim cell, so a route through them reads as "marching across the lake". Make them
            // costly (A* goes round; string pulling never cuts across them from cheaper ground).
            this.speedCost[c] = k;
            if (k < 255 && g.land[c] < LAKE_SHORE_LAND && g.coastKm[c] > LAKE_INLAND_KM) {
              const lk = Math.round(10 + (LAKE_SHORE_LAND - g.land[c]) * 2.2);
              if (lk > k) k = lk > 250 ? 250 : lk;
              kind |= CK_LAKE;
            }
            if (g.river[c] >= BIG_RIVER_RANK) kind |= CK_BIG_RIVER;
          } else if (LAND_SEA_CROSSING && g.terrain[c] === TERRAIN.sea && g.coastKm[c] >= -COASTAL_SEA_MAX_KM) {
            k = SEA_COST;
            kind |= CK_SEA;
          }
        }
        mc[c] = k;
        ck[c] = kind;
        if (!(kind & CK_LAKE)) this.speedCost[c] = k;
        if (k < minCost) minCost = k;
      }
    }
    this.minF = Math.max(0.05, minCost / 10);
    const kmY = g.cellKmY;
    for (let y = 0; y < SIM_H; y++) {
      const up = y > 0 ? (this.rowKmX[y] + this.rowKmX[y - 1]) / 2 : this.rowKmX[y];
      const dn = y < SIM_H - 1 ? (this.rowKmX[y] + this.rowKmX[y + 1]) / 2 : this.rowKmX[y];
      this.diagUp[y] = Math.sqrt(up * up + kmY * kmY);
      this.diagDn[y] = Math.sqrt(dn * dn + kmY * kmY);
    }
    this.buildGraph();
    this.built = true;
  }

  /** Step cost between two 8-neighbours (symmetric). */
  stepCost(a: number, b: number): number {
    const ya = (a / SIM_W) | 0;
    const yb = (b / SIM_W) | 0;
    const km = ya === yb ? this.rowKmX[ya] : yb < ya ? (a % SIM_W === b % SIM_W ? this.grid.cellKmY : this.diagUp[ya]) : a % SIM_W === b % SIM_W ? this.grid.cellKmY : this.diagDn[ya];
    let c = (km * (this.mc[a] + this.mc[b])) / 20;
    const ka = this.ck[a];
    const kb = this.ck[b];
    if (ka !== kb) {
      if ((ka ^ kb) & CK_SEA) c += EMBARK_PEN;
      if ((ka ^ kb) & CK_BIG_RIVER) c += RIVER_PEN_HALF;
    }
    return c;
  }

  clusterOf(cell: number): number {
    const x = cell % SIM_W;
    const y = (cell - x) / SIM_W;
    return ((y / CL) | 0) * CX + ((x / CL) | 0);
  }

  passable(cell: number): boolean {
    return this.mc[cell] < 255;
  }

  // ------------------------------------------------------------------------------------------
  // Abstract graph
  // ------------------------------------------------------------------------------------------

  private buildGraph(): void {
    const mc = this.mc;
    const cellsOfNode: number[] = [];
    const interA: number[] = [];
    const interB: number[] = [];
    const nodeOf = (c: number) => {
      let n = this.cellNode[c];
      if (n < 0) {
        n = cellsOfNode.length;
        cellsOfNode.push(c);
        this.cellNode[c] = n;
      }
      return n;
    };
    const run = (len: number, cellA: (i: number) => number, cellB: (i: number) => number) => {
      let s = -1;
      for (let i = 0; i <= len; i++) {
        const ok = i < len && mc[cellA(i)] < 255 && mc[cellB(i)] < 255;
        if (ok && s < 0) s = i;
        if (!ok && s >= 0) {
          const e = i - 1;
          const picks = e - s + 1 > 12 ? [s, e] : [(s + e) >> 1];
          for (const p of picks) {
            interA.push(nodeOf(cellA(p)));
            interB.push(nodeOf(cellB(p)));
          }
          s = -1;
        }
      }
    };
    for (let cy = 0; cy < CY; cy++) {
      for (let cx = 0; cx < CX; cx++) {
        const x0 = cx * CL;
        const y0 = cy * CL;
        const xe = ((cx + 1) % CX) * CL;
        run(
          CL,
          (i) => (y0 + i) * SIM_W + x0 + CL - 1,
          (i) => (y0 + i) * SIM_W + xe,
        );
        if (cy + 1 < CY) {
          run(
            CL,
            (i) => (y0 + CL - 1) * SIM_W + x0 + i,
            (i) => (y0 + CL) * SIM_W + x0 + i,
          );
        }
      }
    }
    const N = cellsOfNode.length;
    this.nodes = N;
    this.nodeCell = Int32Array.from(cellsOfNode);
    // Nodes per cluster (ascending node id).
    const count = new Int32Array(NCL + 1);
    for (let n = 0; n < N; n++) count[this.clusterOf(cellsOfNode[n]) + 1]++;
    for (let i = 0; i < NCL; i++) count[i + 1] += count[i];
    this.clStart = count.slice();
    const fill = count.slice();
    this.clNodes = new Int32Array(N);
    for (let n = 0; n < N; n++) this.clNodes[fill[this.clusterOf(cellsOfNode[n])]++] = n;
    // Edges.
    const adj: number[][] = [];
    const adjC: number[][] = [];
    for (let n = 0; n < N; n++) {
      adj.push([]);
      adjC.push([]);
    }
    for (let i = 0; i < interA.length; i++) {
      const a = interA[i];
      const b = interB[i];
      if (a === b) continue;
      const c = this.stepCost(cellsOfNode[a], cellsOfNode[b]);
      adj[a].push(b);
      adjC[a].push(c);
      adj[b].push(a);
      adjC[b].push(c);
    }
    for (let cl = 0; cl < NCL; cl++) {
      const s = this.clStart[cl];
      const e = this.clStart[cl + 1];
      if (e - s < 2) continue;
      for (let i = s; i < e; i++) {
        const u = this.clNodes[i];
        this.clusterSearch(cellsOfNode[u], cl, -1, e - s - 1);
        for (let j = s; j < e; j++) {
          if (j === i) continue;
          const v = this.clNodes[j];
          const d = this.localDist(cellsOfNode[v]);
          if (d < 0) continue;
          adj[u].push(v);
          adjC[u].push(d);
        }
      }
    }
    let E = 0;
    for (let n = 0; n < N; n++) E += adj[n].length;
    this.edges = E;
    this.edgeStart = new Int32Array(N + 1);
    this.edgeTo = new Int32Array(E);
    this.edgeCost = new Float64Array(E);
    let k = 0;
    for (let n = 0; n < N; n++) {
      this.edgeStart[n] = k;
      for (let j = 0; j < adj[n].length; j++) {
        this.edgeTo[k] = adj[n][j];
        this.edgeCost[k] = adjC[n][j];
        k++;
      }
    }
    this.edgeStart[N] = k;
    this.aG = new Float64Array(N + 2);
    this.aParent = new Int32Array(N + 2);
    this.aStamp = new Int32Array(N + 2);
    this.aClosed = new Int32Array(N + 2);
    this.aGoalCost = new Float64Array(N);
    this.aGoalStamp = new Int32Array(N);
  }

  // ------------------------------------------------------------------------------------------
  // In-cluster search (Dijkstra when goal < 0, else A*)
  // ------------------------------------------------------------------------------------------

  private localIndex(cell: number, cl: number): number {
    const x = cell % SIM_W;
    const y = (cell - x) / SIM_W;
    const cx = cl % CX;
    const cy = (cl - cx) / CX;
    return (y - cy * CL) * CL + (x - cx * CL);
  }

  /** dist of `cell` after the last clusterSearch (−1 = not reached). */
  private localDist(cell: number): number {
    const li = this.localIndex(cell, this.lastCl);
    return this.lStamp[li] === this.lGen && this.lClosed[li] === this.lGen ? this.lDist[li] : -1;
  }
  private lastCl = 0;

  /**
   * Search inside cluster `cl` from `start`. goal ≥ 0: A* to goal, returns its cost (−1 = none).
   * goal < 0: Dijkstra; stops after `stopAfterNodes` abstract nodes were settled (−1 = full).
   */
  private clusterSearch(start: number, cl: number, goal: number, stopAfterNodes: number): number {
    this.lastCl = cl;
    const gen = ++this.lGen;
    const dist = this.lDist;
    const stamp = this.lStamp;
    const closed = this.lClosed;
    const parent = this.lParent;
    const heap = this.lHeap;
    const mc = this.mc;
    const cx = cl % CX;
    const cy = (cl - cx) / CX;
    const x0 = cx * CL;
    const y0 = cy * CL;
    const gx = goal >= 0 ? goal % SIM_W : 0;
    const gy = goal >= 0 ? (goal - gx) / SIM_W : 0;
    const kmY = this.grid.cellKmY;
    const minF = this.minF;
    const rowKmX = this.rowKmX;
    const diagUp = this.diagUp;
    const diagDn = this.diagDn;
    const ck = this.ck;
    const cellNode = this.cellNode;
    const hasGoal = goal >= 0;
    const h = (c: number) => {
      if (!hasGoal) return 0;
      const x = c % SIM_W;
      const y = (c - x) / SIM_W;
      const dx = (x - gx) * rowKmX[y];
      const dy = (y - gy) * kmY;
      return Math.sqrt(dx * dx + dy * dy) * minF;
    };
    heap.clear();
    const s = this.localIndex(start, cl);
    dist[s] = 0;
    stamp[s] = gen;
    parent[s] = -1;
    heap.push(h(start), s);
    let settledNodes = 0;
    while (heap.n) {
      const li = heap.pop();
      if (closed[li] === gen) continue;
      closed[li] = gen;
      this.work++;
      const lx = li % CL;
      const ly = (li - lx) / CL;
      const cell = (y0 + ly) * SIM_W + x0 + lx;
      if (cell === goal) return dist[li];
      if (!hasGoal && stopAfterNodes > 0 && cellNode[cell] >= 0 && cell !== start) {
        if (++settledNodes >= stopAfterNodes) return 0;
      }
      const d0 = dist[li];
      // stepCost(cell, nc) inlined (perf; same float expressions → same costs).
      const ya = y0 + ly;
      const mca = mc[cell];
      const ka = ck[cell];
      const kmRow = rowKmX[ya];
      const kmUp = diagUp[ya];
      const kmDn = diagDn[ya];
      for (let dy = -1; dy <= 1; dy++) {
        const ny = ly + dy;
        if (ny < 0 || ny >= CL) continue;
        const rowBase = (y0 + ny) * SIM_W + x0;
        for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dy) continue;
          const nx = lx + dx;
          if (nx < 0 || nx >= CL) continue;
          const nl = ny * CL + nx;
          if (closed[nl] === gen) continue;
          const nc = rowBase + nx;
          const mcb = mc[nc];
          if (mcb >= 255 && nc !== goal) continue;
          // No corner cutting: a diagonal step needs both orthogonal cells passable, or a host would
          // slip between two water cells that touch only at a corner (a lake or strait running
          // diagonally across the grid: Baikal).
          if (dx && dy && (mc[(y0 + ly) * SIM_W + x0 + nx] >= 255 || mc[rowBase + lx] >= 255)) continue;
          const km = dy === 0 ? kmRow : dy < 0 ? (dx === 0 ? kmY : kmUp) : dx === 0 ? kmY : kmDn;
          let c = (km * (mca + mcb)) / 20;
          const kb = ck[nc];
          if (ka !== kb) {
            if ((ka ^ kb) & CK_SEA) c += EMBARK_PEN;
            if ((ka ^ kb) & CK_BIG_RIVER) c += RIVER_PEN_HALF;
          }
          const nd = d0 + c;
          if (stamp[nl] !== gen || nd < dist[nl]) {
            stamp[nl] = gen;
            dist[nl] = nd;
            parent[nl] = li;
            heap.push(hasGoal ? nd + h(nc) : nd, nl);
          }
        }
      }
    }
    return goal >= 0 ? -1 : 0;
  }

  /** Cells of the last A* clusterSearch from start to goal (inclusive of goal, exclusive of start). */
  private appendLocalPath(goal: number, out: number[]): void {
    const cl = this.lastCl;
    const cx = cl % CX;
    const cy = (cl - cx) / CX;
    const x0 = cx * CL;
    const y0 = cy * CL;
    const tmp: number[] = [];
    let li = this.localIndex(goal, cl);
    while (li >= 0 && this.lParent[li] >= 0) {
      const lx = li % CL;
      const ly = (li - lx) / CL;
      tmp.push((y0 + ly) * SIM_W + x0 + lx);
      li = this.lParent[li];
    }
    for (let i = tmp.length - 1; i >= 0; i--) out.push(tmp[i]);
  }

  /** Refine one hop (a → b: same cluster = in-cluster A*, else adjacent). False if impossible. */
  private hop(a: number, b: number, out: number[]): boolean {
    if (a === b) return true;
    const ca = this.clusterOf(a);
    if (ca === this.clusterOf(b)) {
      if (this.clusterSearch(a, ca, b, -1) < 0) return false;
      this.appendLocalPath(b, out);
      return true;
    }
    out.push(b);
    return true;
  }

  // ------------------------------------------------------------------------------------------
  // Queries
  // ------------------------------------------------------------------------------------------

  private kmCells(a: number, b: number): number {
    return this.grid.distKm(a, b);
  }

  /**
   * Plan from `from` to `to`. `lazy` (AI): refine only the first `lazyHops` hops; the rest is
   * returned in `pending` (abstract cells). `useCache`: reuse/store the abstract interior path.
   */
  plan(from: number, to: number, lazy: boolean, useCache: boolean, lazyHops = 3): PathResult {
    this.work = 0;
    const fail = (reason: "openSea" | "unreachable"): PathResult => {
      this.totalWork += this.work;
      return { ok: false, reason, cells: [], pending: [], work: this.work };
    };
    if (!this.built) return fail("unreachable");
    if (this.mc[to] >= 255) {
      const g = this.grid;
      return fail(g.land[to] < 128 && g.terrain[to] === TERRAIN.sea ? "openSea" : "unreachable");
    }
    const cs = this.clusterOf(from);
    const cg = this.clusterOf(to);
    let abs: number[] | null = null;
    const key = cs * NCL + cg;
    if (useCache && cs !== cg) {
      const hit = this.cache.get(key);
      if (hit) {
        // Connect start → first entrance and last entrance → goal inside their clusters.
        if (this.clusterSearch(from, cs, hit[0], -1) >= 0 && this.clusterSearch(hit[hit.length - 1], cg, to, -1) >= 0) {
          this.cache.delete(key);
          this.cache.set(key, hit);
          this.cacheHits++;
          abs = [from];
          for (let i = 0; i < hit.length; i++) abs.push(hit[i]);
          abs.push(to);
        }
      }
    }
    if (!abs) {
      abs = this.abstractSearch(from, to, cs, cg);
      if (!abs) return fail("unreachable");
      if (useCache && abs.length > 2) {
        const interior = Int32Array.from(abs.slice(1, abs.length - 1));
        this.cache.set(key, interior);
        if (this.cache.size > LRU_MAX) {
          const first = this.cache.keys().next().value as number;
          this.cache.delete(first);
        }
      }
    }
    const cells: number[] = [from];
    let i = 1;
    const hops = lazy ? Math.min(abs.length - 1, lazyHops) : abs.length - 1;
    for (; i <= hops; i++) {
      if (!this.hop(abs[i - 1], abs[i], cells)) return fail("unreachable");
    }
    const pending = i < abs.length ? abs.slice(i) : [];
    this.totalWork += this.work;
    return { ok: true, reason: null, cells, pending, work: this.work };
  }

  /** Lazy leg: refine the next `hops` pending cells after `last`. Returns the new cells (null = blocked). */
  refine(last: number, pending: number[], hops: number): { cells: number[]; rest: number[]; work: number } | null {
    this.work = 0;
    const cells: number[] = [];
    let prev = last;
    let i = 0;
    for (; i < pending.length && i < hops; i++) {
      if (!this.hop(prev, pending[i], cells)) {
        this.totalWork += this.work;
        return null;
      }
      prev = pending[i];
    }
    this.totalWork += this.work;
    return { cells, rest: pending.slice(i), work: this.work };
  }

  /** Entrance nodes of cluster `cl` reachable from `cell` inside it, with their costs (memoised; see edgeMemo). */
  private entranceEdges(cell: number, cl: number): { nodes: Int32Array; costs: Float64Array; work: number } {
    const memo = this.edgeMemo;
    const hit = memo.get(cell);
    if (hit) {
      memo.delete(cell);
      memo.set(cell, hit);
      this.work += hit.work;
      this.edgeMemoHits++;
      return hit;
    }
    const s0 = this.clStart[cl];
    const s1 = this.clStart[cl + 1];
    const nodes: number[] = [];
    const costs: number[] = [];
    const w0 = this.work;
    if (s1 > s0) {
      this.clusterSearch(cell, cl, -1, s1 - s0);
      for (let j = s0; j < s1; j++) {
        const v = this.clNodes[j];
        const d = this.nodeCell[v] === cell ? 0 : this.localDist(this.nodeCell[v]);
        if (d < 0) continue;
        nodes.push(v);
        costs.push(d);
      }
    }
    const e = { nodes: Int32Array.from(nodes), costs: Float64Array.from(costs), work: this.work - w0 };
    memo.set(cell, e);
    if (memo.size > EDGE_MEMO_MAX) memo.delete(memo.keys().next().value as number);
    return e;
  }

  /** Abstract A*: returns [from, entrance cells…, to] or null. */
  private abstractSearch(from: number, to: number, cs: number, cg: number): number[] | null {
    const N = this.nodes;
    const S = N;
    const G = N + 1;
    const gen = ++this.aGen;
    const aG = this.aG;
    const par = this.aParent;
    const st = this.aStamp;
    const closed = this.aClosed;
    const goalCost = this.aGoalCost;
    const goalStamp = this.aGoalStamp;
    // Start edges.
    this.sEdgeNode.length = 0;
    this.sEdgeCost.length = 0;
    let direct = -1;
    if (cs === cg) {
      direct = this.clusterSearch(from, cs, to, -1);
    }
    {
      const se = this.entranceEdges(from, cs);
      for (let j = 0; j < se.nodes.length; j++) {
        this.sEdgeNode.push(se.nodes[j]);
        this.sEdgeCost.push(se.costs[j]);
      }
      const ge = this.entranceEdges(to, cg);
      for (let j = 0; j < ge.nodes.length; j++) {
        goalCost[ge.nodes[j]] = ge.costs[j];
        goalStamp[ge.nodes[j]] = gen;
      }
    }
    const heap = this.aHeap;
    heap.clear();
    const hOf = (n: number) => (n >= N ? 0 : this.kmCells(this.nodeCell[n], to) * this.minF);
    aG[S] = 0;
    st[S] = gen;
    par[S] = -1;
    heap.push(this.kmCells(from, to) * this.minF, S);
    const relax = (u: number, v: number, c: number) => {
      if (closed[v] === gen) return;
      const nd = aG[u] + c;
      if (st[v] !== gen || nd < aG[v]) {
        st[v] = gen;
        aG[v] = nd;
        par[v] = u;
        heap.push(nd + hOf(v), v);
      }
    };
    let found = false;
    while (heap.n) {
      const u = heap.pop();
      if (closed[u] === gen) continue;
      closed[u] = gen;
      this.work++;
      if (u === G) {
        found = true;
        break;
      }
      if (u === S) {
        for (let j = 0; j < this.sEdgeNode.length; j++) relax(S, this.sEdgeNode[j], this.sEdgeCost[j]);
        if (direct >= 0) relax(S, G, direct);
        continue;
      }
      for (let k = this.edgeStart[u]; k < this.edgeStart[u + 1]; k++) relax(u, this.edgeTo[k], this.edgeCost[k]);
      if (goalStamp[u] === gen) relax(u, G, goalCost[u]);
    }
    if (!found) return null;
    const rev: number[] = [];
    for (let n = G; n >= 0; n = par[n]) {
      rev.push(n === G ? to : n === S ? from : this.nodeCell[n]);
      if (n === S) break;
    }
    rev.reverse();
    // Drop consecutive duplicates (a start/goal standing on an entrance).
    const out: number[] = [];
    for (const c of rev) if (!out.length || out[out.length - 1] !== c) out.push(c);
    if (out.length === 1) out.push(to);
    return out;
  }

  // ------------------------------------------------------------------------------------------
  // String pulling
  // ------------------------------------------------------------------------------------------

  /**
   * Line of sight between two cells on the cost grid (see header). Exact grid traversal of the
   * centre-to-centre segment (every cell it enters, and both side cells where it passes through a
   * cell corner), so a straight leg never clips water a sampled check would miss. `blocked`: extra
   * cells the leg may not enter (closed borders), endpoints excepted.
   */
  los(a: number, b: number, blocked?: (cell: number) => boolean): boolean {
    const mc = this.mc;
    const ck = this.ck;
    const seaA = ck[a] & CK_SEA;
    if (seaA !== (ck[b] & CK_SEA)) return false;
    const big = (ck[a] | ck[b]) & CK_BIG_RIVER;
    const maxC = mc[a] > mc[b] ? mc[a] : mc[b];
    const ax = a % SIM_W;
    const ay = (a - ax) / SIM_W;
    const bx0 = b % SIM_W;
    const by = (b - bx0) / SIM_W;
    let dx = bx0 - ax;
    if (dx > SIM_W / 2) dx -= SIM_W;
    else if (dx < -SIM_W / 2) dx += SIM_W;
    const dy = by - ay;
    const ok = (x: number, y: number): boolean => {
      if (y < 0 || y >= SIM_H) return false;
      const c = y * SIM_W + (((x % SIM_W) + SIM_W) % SIM_W);
      if (c === a || c === b) return true;
      if (mc[c] >= 255 || mc[c] > maxC || (ck[c] & CK_SEA) !== seaA) return false;
      if (ck[c] & CK_BIG_RIVER && !big) return false;
      if (ck[c] & CK_LAKE) return false;
      return !blocked || !blocked(c);
    };
    // Amanatides–Woo in integer form: the next x border is crossed at t = (2i+1)/(2|dx|), the next y
    // border at (2j+1)/(2|dy|); compare (2i+1)·|dy| with (2j+1)·|dx| (exact, deterministic).
    const adx = dx < 0 ? -dx : dx;
    const ady = dy < 0 ? -dy : dy;
    const sx = dx < 0 ? -1 : 1;
    const sy = dy < 0 ? -1 : 1;
    let x = ax;
    let y = ay;
    let i = 0;
    let j = 0;
    while (i < adx || j < ady) {
      const tx = i < adx ? (2 * i + 1) * ady : Infinity;
      const ty = j < ady ? (2 * j + 1) * adx : Infinity;
      if (tx < ty) {
        x += sx;
        i++;
      } else if (ty < tx) {
        y += sy;
        j++;
      } else {
        // Through a corner: both side cells count (water touching only at a corner still blocks).
        if (!ok(x + sx, y) || !ok(x, y + sy)) return false;
        x += sx;
        y += sy;
        i++;
        j++;
      }
      if (!ok(x, y)) return false;
    }
    return true;
  }

  /**
   * Whether a free lon/lat leg (a host's exact position or an exact click point, not a cell centre)
   * stays on cells a pulled leg may use: sampled 8× per cell (deterministic). Cells `a` and `b`
   * (the leg's own start/end cells) are always allowed. Used for the first/last leg of a route,
   * which `los` (centre to centre) does not cover.
   */
  legClear(lon0: number, lat0: number, lon1: number, lat1: number, a: number, b: number, blocked?: (cell: number) => boolean): boolean {
    const mc = this.mc;
    const ck = this.ck;
    const seaA = ck[a] & CK_SEA;
    const big = (ck[a] | ck[b]) & CK_BIG_RIVER;
    let dl = lon1 - lon0;
    if (dl > 180) dl -= 360;
    else if (dl < -180) dl += 360;
    const dLat = lat1 - lat0;
    const n = Math.max(1, Math.ceil((Math.max(Math.abs(dl), Math.abs(dLat)) * SIM_W * 8) / 360));
    for (let i = 1; i < n; i++) {
      let lon = lon0 + (dl * i) / n;
      lon = lon >= 180 ? lon - 360 : lon < -180 ? lon + 360 : lon;
      const c = simCellOf(lon, lat0 + (dLat * i) / n);
      if (c === a || c === b) continue;
      if (mc[c] >= 255 || (ck[c] & CK_SEA) !== seaA || ck[c] & CK_LAKE) return false;
      if (ck[c] & CK_BIG_RIVER && !big) return false;
      if (blocked && blocked(c)) return false;
    }
    return true;
  }

  /**
   * Greedy string pulling of a cell path: indices of the kept cells (first and last always).
   * `blocked`: cells a pulled leg may not cross (see los).
   */
  pull(cells: readonly number[], blocked?: (cell: number) => boolean): number[] {
    const n = cells.length;
    if (n <= 2) return n === 2 ? [0, 1] : [0];
    const keep: number[] = [0];
    let a = 0;
    let k = a + 2;
    while (k < n) {
      if (k - a > MAX_SEG_CELLS || !this.los(cells[a], cells[k], blocked)) {
        a = k - 1;
        keep.push(a);
      }
      k++;
    }
    keep.push(n - 1);
    if (keep.length <= MAX_WAYPOINTS) return keep;
    // Too many waypoints: merge legs again without the segment-length cap, still only where the
    // merged leg has line of sight (an even decimation would cut across lakes and straits). If the
    // route still has more, it keeps them all: a correct route beats a short list.
    const out: number[] = [keep[0]];
    let p = 0;
    for (let q = 2; q < keep.length; q++) {
      if (!this.los(cells[keep[p]], cells[keep[q]], blocked)) {
        p = q - 1;
        out.push(keep[p]);
      }
    }
    out.push(keep[keep.length - 1]);
    return out;
  }
}
