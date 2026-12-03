/**
 * M5 Teia de Comércio — geometry and graph helpers of the Feira web (docs/M5-TEIA-SPEC.md §2.4, §2.6).
 * Owner: SIM-WEB. Pure / allocation-free in the daily path:
 *  - landmass and river labels of the world grid (derived once, never saved);
 *  - edge candidates between Feira seats (terra / rio / mar, ≤ MAX_EDGES_PER_NODE per node);
 *  - a Dijkstra with a pre-allocated binary heap (hop limit, cost cut, hop + toll weights, optional
 *    congestion weights and "do not expand through" mask).
 */
import type { SimGrid } from "../types";
import { effectiveKm } from "./freight";

/** Edge reach per mode (km between seats). */
export const WEB_LAND_KM = 900;
export const WEB_RIVER_KM = 1200;
/** Extra land reach per cluster end (clusters of far realms span ~850 km around their hub). */
export const WEB_CLUSTER_EXTRA_KM = 300;
export const WEB_SEA_KM = 2500;
/** Sea edges longer than this need the Idea Vela in one of the two owners. */
export const WEB_SEA_NO_VELA_KM = 600;
export const MAX_EDGES_PER_NODE = 6;
/** Every seat joins its nearest own seat by a royal road if it has no own link yet (≤ this km). */
export const ROYAL_ROAD_KM = 1500;
/** Path search: hops, cost cut, per-intermediate weights (search cost only, not freight). */
export const MAX_HOPS = 6;
export const MAX_PATH_COST = 4500;
export const HOP_KM = 60;
export const TOLL_KM = 80;
/** A seat is a port when its cell is ≤ this km from the coast (and, for own seats, a member has a Porto). */
export const PORT_COAST_KM = 15;
const RIVER_MIN = 4;
const LAT_KM = 110.57;

/** Grid cell of a lon/lat (same equirectangular layout as deposits.ts cellAt, sized by the grid). */
export function gridCellAt(grid: SimGrid, lon: number, lat: number): number {
  const W = grid.w;
  const H = grid.h;
  let x = Math.floor(((lon + 180) / 360) * W) % W;
  if (x < 0) x += W;
  const y = Math.min(H - 1, Math.max(0, Math.floor(((90 - lat) / 180) * H)));
  return y * W + x;
}

function labelBy(grid: SimGrid, test: (c: number) => boolean): Int32Array {
  const n = grid.w * grid.h;
  const comp = new Int32Array(n);
  const queue = new Int32Array(n);
  const nb = new Int32Array(8);
  let next = 0;
  for (let c = 0; c < n; c++) {
    if (comp[c] !== 0 || !test(c)) continue;
    next++;
    let qh = 0;
    let qt = 0;
    queue[qt++] = c;
    comp[c] = next;
    while (qh < qt) {
      const k = queue[qh++];
      const m = grid.neighbours(k, nb);
      for (let i = 0; i < m; i++) {
        const o = nb[i];
        if (comp[o] === 0 && test(o)) {
          comp[o] = next;
          queue[qt++] = o;
        }
      }
    }
  }
  return comp;
}

/** 8-connected landmasses (land ≥ 128); 0 = water. */
export function labelLandmasses(grid: SimGrid): Int32Array {
  const land = grid.land;
  // Partial test grids (no land layer): one continent.
  if (!land) return new Int32Array(grid.w * grid.h).fill(1);
  return labelBy(grid, (c) => land[c] >= 128);
}

/** River systems (river ≥ RIVER_MIN, 8-connected); 0 = none. */
export function labelRivers(grid: SimGrid): Int32Array {
  const river = grid.river;
  if (!river) return new Int32Array(grid.w * grid.h);
  return labelBy(grid, (c) => river[c] >= RIVER_MIN);
}

/** Label of a cell, or of its first labelled neighbour (coastal / riverside towns), 0 = none. */
export function labelNear(grid: SimGrid, labels: Int32Array, cell: number, nb: Int32Array): number {
  if (cell < 0 || cell >= labels.length) return 0;
  if (labels[cell] !== 0) return labels[cell];
  const m = grid.neighbours(cell, nb);
  for (let i = 0; i < m; i++) if (labels[nb[i]] !== 0) return labels[nb[i]];
  return 0;
}

/** What edge building needs to know of one node. */
export interface WebSite {
  lon: number;
  lat: number;
  owner: number;
  land: number;
  river: number;
  port: boolean;
  vela: boolean;
  /** 1 capital / 2 sede (own Feiras of a full-detail realm), 0 cluster. */
  kind: number;
}

/** Best mode (0 terra, 1 rio, 2 mar) and its effective km for two sites `km` apart; mode −1 = none. */
export function bestMode(a: WebSite, b: WebSite, km: number, out: { mode: number; ekm: number }): void {
  out.mode = -1;
  out.ekm = Infinity;
  if (a.land > 0 && a.land === b.land) {
    // A cluster Feira stands for realms spread ~NET_HUB_KM around its hub: its roads reach further.
    const reach = WEB_LAND_KM + (a.kind === 0 ? WEB_CLUSTER_EXTRA_KM : 0) + (b.kind === 0 ? WEB_CLUSTER_EXTRA_KM : 0);
    if (km <= reach) {
      out.mode = 0;
      out.ekm = effectiveKm(km, 0);
    }
    if (a.river > 0 && a.river === b.river && km <= WEB_RIVER_KM) {
      const e = effectiveKm(km, 1);
      if (e < out.ekm) {
        out.mode = 1;
        out.ekm = e;
      }
    }
  }
  if (a.port && b.port && km <= WEB_SEA_KM && (km <= WEB_SEA_NO_VELA_KM || a.vela || b.vela)) {
    const e = effectiveKm(km, 2);
    if (e < out.ekm) {
      out.mode = 2;
      out.ekm = e;
    }
  }
}

/**
 * Edges of the web: per node the MAX_EDGES_PER_NODE cheapest candidates (effective km), union of both
 * sides, sorted (a < b, then b); then the royal roads between own seats. `km(i, j)` = straight km.
 */
export function buildEdges(
  sites: readonly WebSite[],
  km: (i: number, j: number) => number,
): { a: number[]; b: number[]; km: number[]; ekm: number[]; mode: number[] } {
  const n = sites.length;
  const keys = new Map<number, number>();
  const ea: number[] = [];
  const eb: number[] = [];
  const ek: number[] = [];
  const ee: number[] = [];
  const em: number[] = [];
  const pick = { mode: -1, ekm: 0 };
  const near: { j: number; d: number; e: number; m: number }[] = [];
  const latMax = WEB_SEA_KM / LAT_KM + 1e-6;
  const add = (i: number, j: number, d: number, e: number, m: number): void => {
    const lo = i < j ? i : j;
    const hi = i < j ? j : i;
    const key = lo * 65536 + hi;
    if (keys.has(key)) return;
    keys.set(key, ea.length);
    ea.push(lo);
    eb.push(hi);
    ek.push(d);
    ee.push(e);
    em.push(m);
  };
  for (let i = 0; i < n; i++) {
    near.length = 0;
    const si = sites[i];
    for (let j = 0; j < n; j++) {
      if (j === i) continue;
      const dl = sites[j].lat - si.lat;
      if (dl > latMax || dl < -latMax) continue;
      const d = km(i, j);
      if (d > WEB_SEA_KM) continue;
      bestMode(si, sites[j], d, pick);
      if (pick.mode >= 0) near.push({ j, d, e: pick.ekm, m: pick.mode });
    }
    near.sort((x, y) => x.e - y.e || x.j - y.j);
    for (let k = 0; k < near.length && k < MAX_EDGES_PER_NODE; k++) add(i, near[k].j, near[k].d, near[k].e, near[k].m);
  }
  // Royal roads: an own seat with no link to another seat of its realm joins the nearest one.
  for (let i = 0; i < n; i++) {
    const si = sites[i];
    if (si.kind === 0) continue;
    let linked = false;
    for (let k = 0; k < ea.length && !linked; k++) {
      const o = ea[k] === i ? eb[k] : eb[k] === i ? ea[k] : -1;
      if (o >= 0 && sites[o].kind !== 0 && sites[o].owner === si.owner) linked = true;
    }
    if (linked) continue;
    let best = -1;
    let bd = ROYAL_ROAD_KM;
    for (let j = 0; j < n; j++) {
      if (j === i || sites[j].kind === 0 || sites[j].owner !== si.owner) continue;
      const d = km(i, j);
      if (d <= bd) {
        bd = d;
        best = j;
      }
    }
    if (best < 0) continue;
    bestMode(si, sites[best], bd, pick);
    if (pick.mode < 0) add(i, best, bd, effectiveKm(bd, 0), 0);
    else add(i, best, bd, pick.ekm, pick.mode);
  }
  // Stable order: (a, b) ascending.
  const idx = ea.map((_, k) => k);
  idx.sort((x, y) => ea[x] - ea[y] || eb[x] - eb[y]);
  return { a: idx.map((k) => ea[k]), b: idx.map((k) => eb[k]), km: idx.map((k) => ek[k]), ekm: idx.map((k) => ee[k]), mode: idx.map((k) => em[k]) };
}

/** Graph view the search reads (node ids 1..n; edges 0..m−1; CSR adjacency). */
export interface WebGraph {
  n: number;
  eA: Int32Array;
  eB: Int32Array;
  eEkm: Float32Array;
  eOpen: Uint8Array;
  eCap: Float32Array;
  eUsed: Float32Array;
  adjStart: Int32Array;
  adjEdge: Int32Array;
  owner: Int32Array;
}

/**
 * Dijkstra with a pre-allocated binary heap (lazy deletion). Reusable: `ensure` grows the buffers only
 * when the web grows (rebuilds), never in the daily path.
 */
export class PathSearch {
  private hNode = new Int32Array(64);
  private hKey = new Float64Array(64);
  private hLen = 0;
  private dist = new Float64Array(2);
  private done = new Int32Array(2);
  private stamp = 0;

  ensure(n: number, m: number): void {
    if (this.dist.length < n + 1) {
      this.dist = new Float64Array(n + 1);
      this.done = new Int32Array(n + 1);
      this.stamp = 0;
    }
    const need = 2 * m + n + 8;
    if (this.hNode.length < need) {
      this.hNode = new Int32Array(need);
      this.hKey = new Float64Array(need);
    }
  }

  private push(v: number, k: number): void {
    let i = this.hLen++;
    const hn = this.hNode;
    const hk = this.hKey;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (hk[p] < k || (hk[p] === k && hn[p] <= v)) break;
      hn[i] = hn[p];
      hk[i] = hk[p];
      i = p;
    }
    hn[i] = v;
    hk[i] = k;
  }

  private popInto(out: { v: number; k: number }): void {
    const hn = this.hNode;
    const hk = this.hKey;
    out.v = hn[0];
    out.k = hk[0];
    const n = --this.hLen;
    if (n === 0) return;
    const lv = hn[n];
    const lk = hk[n];
    let i = 0;
    for (;;) {
      let c = 2 * i + 1;
      if (c >= n) break;
      if (c + 1 < n && (hk[c + 1] < hk[c] || (hk[c + 1] === hk[c] && hn[c + 1] < hn[c]))) c++;
      if (lk < hk[c] || (lk === hk[c] && lv <= hn[c])) break;
      hn[i] = hn[c];
      hk[i] = hk[c];
      i = c;
    }
    hn[i] = lv;
    hk[i] = lk;
  }

  private readonly top = { v: 0, k: 0 };

  /**
   * Cheapest paths from S. Writes per node: `ekm` (effective km of the path, −1 unreached), `prevE`
   * (edge into the node, −1 none), `hops`; and the reached nodes in cost order into `dest` (≤ its length).
   * Weight of an edge leaving an intermediate u: eEkm + HOP_KM + TOLL_KM if owner(u) ≠ owner(S).
   * `congest`: × (1 + 4·used/cap). `avoid[u] = 1`: u is never passed through (may still be reached).
   * Returns the number of `dest` entries.
   */
  run(
    g: WebGraph,
    S: number,
    ekm: Float32Array,
    prevE: Int32Array,
    hops: Uint8Array,
    dest: Int32Array,
    congest: boolean,
    avoid: Uint8Array | null,
  ): number {
    const n = g.n;
    const dist = this.dist;
    const done = this.done;
    const st = ++this.stamp;
    for (let v = 1; v <= n; v++) {
      dist[v] = Infinity;
      ekm[v] = -1;
      prevE[v] = -1;
      hops[v] = 0;
    }
    dist[S] = 0;
    ekm[S] = 0;
    this.hLen = 0;
    this.push(S, 0);
    let nd = 0;
    const oS = g.owner[S];
    const top = this.top;
    while (this.hLen > 0) {
      this.popInto(top);
      const u = top.v;
      const k = top.k;
      if (done[u] === st || k > dist[u]) continue;
      done[u] = st;
      if (u !== S) {
        if (nd < dest.length) dest[nd++] = u;
        if (avoid && avoid[u]) continue;
      }
      if (hops[u] >= MAX_HOPS) continue;
      const extra = u === S ? 0 : HOP_KM + (g.owner[u] !== oS ? TOLL_KM : 0);
      for (let x = g.adjStart[u]; x < g.adjStart[u + 1]; x++) {
        const e = g.adjEdge[x];
        if (!g.eOpen[e]) continue;
        const v = g.eA[e] === u ? g.eB[e] : g.eA[e];
        if (done[v] === st) continue;
        let w = g.eEkm[e];
        if (congest) {
          const c = g.eCap[e];
          w *= 1 + (c > 0 ? (4 * g.eUsed[e]) / c : 4);
        }
        const nk = k + w + extra;
        if (nk > MAX_PATH_COST || nk >= dist[v]) continue;
        dist[v] = nk;
        ekm[v] = ekm[u] + g.eEkm[e];
        prevE[v] = e;
        hops[v] = hops[u] + 1;
        this.push(v, nk);
      }
    }
    return nd;
  }
}

/**
 * Hub tiers from last month's scores (spec §4): top 3 with throughput ≥ 30 → 2 (world); the next ones up
 * to ceil(12 % of the nodes) with throughput ≥ 8 → 1 (regional). `order` is scratch (length ≥ n + 1).
 */
export function assignHubTiers(n: number, score: Float64Array, through: Float64Array, tier: Uint8Array, order: Int32Array): void {
  let m = 0;
  for (let f = 1; f <= n; f++) {
    tier[f] = 0;
    if (through[f] > 0) order[m++] = f;
  }
  const sub = order.subarray(0, m);
  sub.sort((x, y) => score[y] - score[x] || x - y);
  let world = 0;
  let regional = 0;
  const regionalMax = Math.ceil(n * 0.12);
  for (let i = 0; i < m; i++) {
    const f = sub[i];
    if (world < 3 && through[f] >= 30) {
      tier[f] = 2;
      world++;
    } else if (regional < regionalMax && through[f] >= 8) {
      tier[f] = 1;
      regional++;
    }
  }
}
