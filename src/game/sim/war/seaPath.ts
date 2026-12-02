/**
 * M5 Passada B, navy-path (docs/M5-SPEC.md "Marinha — rotas e zona marítima", GDD §6c).
 *
 * - Sea grid (static, built once per SimGrid and shared): every cell inside the crop is
 *   SK_COAST (sea ≤ 80 km from the coast), SK_OPEN (open sea), SK_RIVER (navigable river cell
 *   reached upstream from a mouth; Barco a Remo only) or SK_NONE. Connected components of the
 *   navigable water reject impossible routes in O(1).
 * - Maritime zone: every sea cell ≤ ZONE_KM from the coast keeps its nearest coastal land cell
 *   (`anchor`, multi-source BFS). The zone's owner is `owner[anchor]` (field.owner, live), so the
 *   zones follow the borders for free (no per-day work).
 * - Routes: weighted A* on the cell grid (E–W wrap, 8 neighbours); step cost = km × kind weight
 *   (open sea dearer). The unconstrained path per (from, to, mode) is cached (LRU; the grid is
 *   static). A query checks it against the closed zones and replans around them only when needed.
 *   Rejections: `noSea`, `unreachable`, `closedSea` (with `blockedBy`).
 *
 * Deterministic: + − × ÷ sqrt only, fixed neighbour order, ties by insertion order. Work counts
 * expansions (never wall time). Pure perf caches (never saved).
 */
import { SIM_CELLS, SIM_H, SIM_LAT_NORTH, SIM_LAT_SOUTH, SIM_W, TERRAIN, simCellOf, type SimGrid } from "../types";
import { MinHeap } from "./path";

export const SK_NONE = 0;
export const SK_COAST = 1;
export const SK_OPEN = 2;
export const SK_RIVER = 3;
/** Sea within this distance of the coast is "costa" (slow wear); beyond it, "alto mar". */
export const SEA_COAST_KM = 80;
/** A realm's maritime zone: sea within this distance of its coast. */
export const SEA_ZONE_KM = 60;
/** Rivers of at least this rank are navigable for the Barco a Remo when they reach the sea. */
export const RIVER_NAV_RANK = 6;
/** Max navigable river length upstream from the mouth, in cells (~40 km each). */
const RIVER_NAV_CELLS = 12;
/** Land this close to the coast (km) with sea within 2 cells is a coastal site. */
const COASTAL_SITE_KM = 30;
/** Step-cost weights per kind entered. */
const W_COAST = 1;
const W_OPEN_DEFAULT = 1.6;
/** Open-sea weight of the Nau (shipRouteOpts). */
const W_OPEN_NAU = 1.2;
const W_RIVER = 1.25;
/** Weighted A* (bounded sub-optimality, far fewer expansions over oceans). */
const H_WEIGHT = 1.35;
/**
 * Default expansion cap of one A*. Kept at 260k: legitimate long voyages need more than 40k
 * (Lisbon→Mumbai round Africa ~51k, Lisbon→Lima ~63k). The failed searches that used to exhaust it
 * (110-320 ms inside crown.monthly) are now rejected up front by the exact per-mode components and the
 * walled-in floods, so the unconstrained search only runs when a path is known to exist.
 */
const MAX_WORK = 260_000;
const LRU_MAX = 384;
/** Cells a walled-in check floods before giving up (then the constrained A* decides). */
const WALL_FLOOD_MAX = 40_000;
/** Snap radius (cells) from a land point (port city, landing beach) to navigable water. */
const SNAP_R = 2;
/** Max cells of one string-pulled segment. */
const MAX_SEG = 18;
/** Max hop of the polyline handed to navy-core, km. */
const HOP_KM = 100;

/** Cached marker of a failed unconstrained search. */
const NO_PATH = new Int32Array(0);

export type SeaPoint = number | { lon: number; lat: number };

export interface SeaRouteOpts {
  /** The fleet's realm (zones of realms that do not let it in are closed). 0 = ignore zones. */
  polity?: number;
  /** Rowboat: may use navigable rivers. */
  river?: boolean;
  /** Keep to the coast (no open sea). */
  coastOnly?: boolean;
  /** Cost weight of open-sea cells (default 1.6; a Nau may pass ~1.2). */
  openSeaWeight?: number;
  /** Override of the zone rule: may `polity`'s ships enter `owner`'s waters? */
  mayEnter?(polity: number, owner: number): boolean;
  /** Override of the live owner grid (field.owner). */
  owner?: Uint16Array;
  /** Expansion cap (default 260k). */
  maxWork?: number;
}

export type SeaRouteReason = "noSea" | "unreachable" | "closedSea" | null;

export interface SeaRouteResult {
  ok: boolean;
  reason: SeaRouteReason;
  /** Realm whose closed waters block the route (reason "closedSea"), else 0. */
  blockedBy: number;
  /** Full cell path (start … goal), navigable cells. */
  cells: number[];
  /** String-pulled waypoints; lon is unwrapped (continuous from the start), lat plain. */
  waypoints: { lon: number; lat: number }[];
  /** Length of the route, km; and how much of it is open sea / river. */
  km: number;
  openKm: number;
  riverKm: number;
  /** Snapped start / goal cells (−1 when none). */
  from: number;
  to: number;
  /** Expansions spent (0 on a cache hit + clear zones). */
  work: number;
}

/** Live dependencies (installed by Simulation; defaults permissive). */
export interface SeaHooks {
  owner: Uint16Array | null;
  /** Ships of `polity` may sail in `owner`'s maritime zone (war, openBorders, alliance, portShare). */
  mayEnterSea(polity: number, owner: number): boolean;
}

// ---------------------------------------------------------------------------------------------
// Static data (per grid)
// ---------------------------------------------------------------------------------------------

export interface SeaStatic {
  readonly grid: SimGrid;
  /** SK_* per cell. */
  readonly kind: Uint8Array;
  /** Component id of navigable water (0 = none). River cells take their mouth's component. */
  readonly comp: Int32Array;
  /** Nearest coastal land cell of a sea cell inside the zone radius (−1 = none / outside). */
  readonly anchor: Int32Array;
  /** 1 = land cell touching sea (coastal site), 2 = land cell touching a navigable river (and not sea). */
  readonly access: Uint8Array;
  readonly kmX: Float64Array;
  readonly kmY: number;
  readonly buildMs: number;
}

const statics = new WeakMap<SimGrid, SeaStatic>();

/** Wrapped 8-neighbour of (x, y) by direction d (fixed order); −1 past the poles. */
const DX = [1, -1, 0, 0, 1, -1, 1, -1];
const DY = [0, 0, 1, -1, 1, 1, -1, -1];
function nb(c: number, d: number): number {
  const y = ((c / SIM_W) | 0) + DY[d];
  if (y < 0 || y >= SIM_H) return -1;
  let x = (c % SIM_W) + DX[d];
  if (x < 0) x += SIM_W;
  else if (x >= SIM_W) x -= SIM_W;
  return y * SIM_W + x;
}

/** Build (once per grid) the sea kinds, components, zone anchors and access flags. */
export function seaStatic(grid: SimGrid): SeaStatic {
  const hit = statics.get(grid);
  if (hit) return hit;
  const t0 = typeof performance !== "undefined" ? performance.now() : 0;
  const kind = new Uint8Array(SIM_CELLS);
  const comp = new Int32Array(SIM_CELLS);
  const anchor = new Int32Array(SIM_CELLS).fill(-1);
  const access = new Uint8Array(SIM_CELLS);
  const yN = Math.floor(((90 - SIM_LAT_NORTH) / 180) * SIM_H);
  const yS = Math.floor(((90 - SIM_LAT_SOUTH) / 180) * SIM_H);
  const isSea = (c: number) => grid.land[c] < 128 && grid.terrain[c] === TERRAIN.sea;
  for (let y = yN; y < yS; y++)
    for (let x = 0; x < SIM_W; x++) {
      const c = y * SIM_W + x;
      if (isSea(c)) kind[c] = grid.coastKm[c] >= -SEA_COAST_KM ? SK_COAST : SK_OPEN;
    }
  // Components of sea water (BFS, fixed order).
  const q = new Int32Array(SIM_CELLS);
  let nComp = 0;
  for (let s = 0; s < SIM_CELLS; s++) {
    if (!kind[s] || comp[s]) continue;
    const id = ++nComp;
    let h = 0;
    let t = 0;
    q[t++] = s;
    comp[s] = id;
    while (h < t) {
      const c = q[h++];
      for (let d = 0; d < 8; d++) {
        const n = nb(c, d);
        if (n >= 0 && kind[n] && !comp[n]) {
          comp[n] = id;
          q[t++] = n;
        }
      }
    }
  }
  // Coastal land cells (touch sea) seed the zone BFS and are coastal sites.
  let h = 0;
  let t = 0;
  for (let y = yN; y < yS; y++)
    for (let x = 0; x < SIM_W; x++) {
      const c = y * SIM_W + x;
      if (kind[c] || grid.land[c] < 128) continue;
      for (let d = 0; d < 8; d++) {
        const n = nb(c, d);
        if (n >= 0 && (kind[n] === SK_COAST || kind[n] === SK_OPEN)) {
          access[c] = 1;
          break;
        }
      }
    }
  // Zone anchors: BFS over sea cells within SEA_ZONE_KM, sourced from coastal land.
  for (let c = 0; c < SIM_CELLS; c++)
    if (access[c] === 1) {
      anchor[c] = c;
      q[t++] = c;
    }
  while (h < t) {
    const c = q[h++];
    const a = anchor[c];
    for (let d = 0; d < 8; d++) {
      const n = nb(c, d);
      if (n < 0 || !kind[n] || anchor[n] >= 0) continue;
      if (grid.coastKm[n] < -SEA_ZONE_KM) continue;
      anchor[n] = a;
      q[t++] = n;
    }
  }
  // Coastal sites also include land ≤ COASTAL_SITE_KM from the coast with sea within 2 cells (the
  // 40 km sim cell is coarser than the drawn coastline: a harbour town may sit one cell inland).
  for (let y = yN; y < yS; y++)
    for (let x = 0; x < SIM_W; x++) {
      const c = y * SIM_W + x;
      if (access[c]) continue;
      // A partly dry sea cell (a harbour drawn on the coastline) is a coastal site too.
      if (kind[c] === SK_COAST && grid.land[c] > 0 && grid.coastKm[c] >= -COASTAL_SITE_KM) {
        access[c] = 1;
        continue;
      }
      if (kind[c] || grid.land[c] < 128 || grid.coastKm[c] > COASTAL_SITE_KM) continue;
      for (let dy = -2; dy <= 2 && !access[c]; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= SIM_H) continue;
        for (let dx = -2; dx <= 2; dx++) {
          const n = yy * SIM_W + ((x + dx + SIM_W) % SIM_W);
          if (kind[n] === SK_COAST || kind[n] === SK_OPEN) {
            access[c] = 1;
            break;
          }
        }
      }
    }
  // Navigable rivers: from big-river land cells at a mouth, walk upstream along big-river cells.
  h = 0;
  t = 0;
  const steps = new Int16Array(SIM_CELLS);
  for (let c = 0; c < SIM_CELLS; c++) {
    if (access[c] !== 1 || grid.river[c] < RIVER_NAV_RANK || !grid.playable[c]) continue;
    let mouth = 0;
    for (let d = 0; d < 8 && !mouth; d++) {
      const n = nb(c, d);
      if (n >= 0 && kind[n] === SK_COAST) mouth = comp[n];
    }
    if (!mouth) continue;
    kind[c] = SK_RIVER;
    comp[c] = mouth;
    steps[c] = 1;
    q[t++] = c;
  }
  while (h < t) {
    const c = q[h++];
    if (steps[c] >= RIVER_NAV_CELLS) continue;
    for (let d = 0; d < 8; d++) {
      const n = nb(c, d);
      if (n < 0 || kind[n] || grid.land[n] < 128 || grid.river[n] < RIVER_NAV_RANK || !grid.playable[n]) continue;
      kind[n] = SK_RIVER;
      comp[n] = comp[c];
      steps[n] = steps[c] + 1;
      q[t++] = n;
    }
  }
  // River access for land cells that are not on the coast: on a navigable river or touching one.
  for (let c = 0; c < SIM_CELLS; c++) {
    if (access[c] || grid.land[c] < 128) continue;
    if (kind[c] === SK_RIVER) {
      access[c] = 2;
      continue;
    }
    for (let d = 0; d < 4; d++) {
      const n = nb(c, d);
      if (n >= 0 && kind[n] === SK_RIVER) {
        access[c] = 2;
        break;
      }
    }
  }
  const kmX = new Float64Array(SIM_H);
  for (let y = 0; y < SIM_H; y++) kmX[y] = grid.cellKmX[y];
  const st: SeaStatic = {
    grid,
    kind,
    comp,
    anchor,
    access,
    kmX,
    kmY: grid.cellKmY,
    buildMs: typeof performance !== "undefined" ? performance.now() - t0 : 0,
  };
  statics.set(grid, st);
  return st;
}

// ---------------------------------------------------------------------------------------------
// Router
// ---------------------------------------------------------------------------------------------

export class SeaRouter {
  readonly st: SeaStatic;
  hooks: SeaHooks;
  private g = new Float64Array(SIM_CELLS);
  private parent = new Int32Array(SIM_CELLS);
  private stamp = new Int32Array(SIM_CELLS);
  private closed = new Int32Array(SIM_CELLS);
  private gen = 0;
  private heap = new MinHeap(8192);
  /** Unconstrained paths: key → cells, or NO_PATH for a failed search (LRU by Map insertion order). */
  private cache = new Map<number, Int32Array>();
  /**
   * Perf (M5 B): connected components of the A* graph per mode (river × coastOnly), with the same
   * no-corner-cutting rule as the search, built lazily. A goal outside the start's component is
   * rejected in O(1) instead of exhausting the expansion cap (the static `comp` ignores both the
   * corner rule and coast-only fleets). Pure function of the static grid.
   */
  private modeComp: (Int32Array | null)[] = [null, null, null, null];
  cacheHits = 0;
  totalWork = 0;
  queries = 0;

  constructor(grid: SimGrid, hooks?: Partial<SeaHooks>) {
    this.st = seaStatic(grid);
    this.hooks = { owner: null, mayEnterSea: () => true, ...hooks };
    // Components of the two modes fleets use (Barco a Remo: river + coast only; the rest: any sea),
    // built at world load rather than inside the first order that needs them (~40 ms each).
    this.compFor(true, true);
    this.compFor(false, false);
  }

  setHooks(h: Partial<SeaHooks>): void {
    this.hooks = { ...this.hooks, ...h };
  }

  private cellOf(p: SeaPoint): number {
    return typeof p === "number" ? p : simCellOf(p.lon, p.lat);
  }

  /** Land cell on the sea coast (port, colono "mar" icon). */
  isCoastalSite(lon: number, lat: number): boolean {
    return this.st.access[simCellOf(lon, lat)] === 1;
  }

  isCoastalCell(cell: number): boolean {
    return this.st.access[cell] === 1;
  }

  /** "coast" = sea port (any ship); "river" = river with a way out to sea (Barco a Remo only). */
  seaAccessAt(cell: number): "coast" | "river" | null {
    const a = this.st.access[cell];
    return a === 1 ? "coast" : a === 2 ? "river" : null;
  }

  hasSeaAccess(s: { cell?: number; lon?: number; lat?: number }): "coast" | "river" | null {
    const c = typeof s.cell === "number" ? s.cell : s.lon !== undefined && s.lat !== undefined ? simCellOf(s.lon, s.lat) : -1;
    return c >= 0 ? this.seaAccessAt(c) : null;
  }

  /** SK_* of a cell. */
  kindAt(cell: number): number {
    return this.st.kind[cell];
  }

  /** Coast (≤ 80 km) vs open sea at a point (attrition); river counts as coast. */
  isOpenSea(cell: number): boolean {
    return this.st.kind[cell] === SK_OPEN;
  }

  /** Owner of the maritime zone at a cell (0 = none / unowned coast). */
  zoneOwner(cell: number, owner?: Uint16Array): number {
    const o = owner ?? this.hooks.owner;
    if (!o) return 0;
    const st = this.st;
    if (st.kind[cell] === SK_RIVER) return o[cell];
    const a = st.anchor[cell];
    return a >= 0 && st.kind[cell] ? o[a] : 0;
  }

  /**
   * The realm whose closed waters `polity` would enter at (lon, lat), or 0 (free / own / allowed).
   * For the "mar fechado" cursor and order validation.
   */
  closedZoneAt(polity: number, lon: number, lat: number, opts?: Pick<SeaRouteOpts, "mayEnter" | "owner">): number {
    const c = simCellOf(lon, lat);
    const z = this.zoneOwner(c, opts?.owner);
    if (!z || z === polity || !polity) return 0;
    const may = opts?.mayEnter ?? this.hooks.mayEnterSea;
    return may(polity, z) ? 0 : z;
  }

  /** Nearest navigable cell to `c` within SNAP_R (the cell itself first); −1 none. */
  snap(c: number, river: boolean, coastOnly: boolean): number {
    const k = this.st.kind;
    const ok = (n: number) => {
      const v = k[n];
      return v === SK_COAST || (v === SK_OPEN && !coastOnly) || (v === SK_RIVER && river);
    };
    if (ok(c)) return c;
    const y0 = (c / SIM_W) | 0;
    const x0 = c % SIM_W;
    let best = -1;
    let bestD = 1e9;
    for (let dy = -SNAP_R; dy <= SNAP_R; dy++) {
      const y = y0 + dy;
      if (y < 0 || y >= SIM_H) continue;
      for (let dx = -SNAP_R; dx <= SNAP_R; dx++) {
        let x = x0 + dx;
        if (x < 0) x += SIM_W;
        else if (x >= SIM_W) x -= SIM_W;
        const n = y * SIM_W + x;
        if (!ok(n)) continue;
        const d = dx * dx + dy * dy;
        if (d < bestD) {
          bestD = d;
          best = n;
        }
      }
    }
    return best;
  }

  /** Plan a fleet route. See the module doc. */
  route(fromP: SeaPoint, toP: SeaPoint, opts: SeaRouteOpts = {}): SeaRouteResult {
    this.queries++;
    const river = !!opts.river;
    const coastOnly = !!opts.coastOnly;
    const wOpen = opts.openSeaWeight ?? W_OPEN_DEFAULT;
    const res: SeaRouteResult = { ok: false, reason: null, blockedBy: 0, cells: [], waypoints: [], km: 0, openKm: 0, riverKm: 0, from: -1, to: -1, work: 0 };
    const from = this.snap(this.cellOf(fromP), river, coastOnly);
    const to = this.snap(this.cellOf(toP), river, coastOnly);
    res.from = from;
    res.to = to;
    if (from < 0 || to < 0) {
      res.reason = "noSea";
      return res;
    }
    if (this.st.comp[from] !== this.st.comp[to]) {
      res.reason = "unreachable";
      return res;
    }
    const mc = this.compFor(river, coastOnly);
    if (mc[from] !== mc[to]) {
      res.reason = "unreachable";
      return res;
    }
    // Zones.
    const polity = opts.polity ?? 0;
    const owner = opts.owner ?? this.hooks.owner;
    const may = opts.mayEnter ?? this.hooks.mayEnterSea;
    const verdict = new Map<number, boolean>();
    const startZone = owner ? this.zoneOwner(from, owner) : 0;
    const blockedOwner = (c: number): number => {
      if (!polity || !owner) return 0;
      const z = this.zoneOwner(c, owner);
      if (!z || z === polity || z === startZone) return 0;
      let v = verdict.get(z);
      if (v === undefined) {
        v = may(polity, z);
        verdict.set(z, v);
      }
      return v ? 0 : z;
    };
    const goalBlock = blockedOwner(to);
    if (goalBlock) {
      res.reason = "closedSea";
      res.blockedBy = goalBlock;
      return res;
    }
    // Unconstrained path (cached).
    // Cache key: from, to, river, coastOnly and the open-sea weight (default / Nau; others uncached),
    // and the expansion cap (default only). A failed search is cached too (NO_PATH): same answer.
    const wIdx = wOpen === W_OPEN_DEFAULT ? 0 : wOpen === W_OPEN_NAU ? 1 : -1;
    const cacheable = wIdx >= 0 && (opts.maxWork === undefined || opts.maxWork === MAX_WORK);
    const key = (from * SIM_CELLS + to) * 16 + ((river ? 1 : 0) | (coastOnly ? 2 : 0) | (wIdx << 2));
    let base = cacheable ? this.cache.get(key) : undefined;
    if (base) {
      this.cacheHits++;
      this.cache.delete(key);
      this.cache.set(key, base);
      if (base === NO_PATH) {
        res.reason = "unreachable";
        return res;
      }
    } else {
      const p = this.astar(from, to, river, coastOnly, wOpen, null, opts.maxWork ?? MAX_WORK);
      res.work += this.lastWork;
      if (cacheable) {
        this.cache.set(key, p ?? NO_PATH);
        if (this.cache.size > LRU_MAX) this.cache.delete(this.cache.keys().next().value as number);
      }
      if (!p) {
        res.reason = "unreachable";
        return res;
      }
      base = p;
    }
    let firstBlock = 0;
    for (let i = 0; i < base.length && !firstBlock; i++) firstBlock = blockedOwner(base[i]);
    let path: Int32Array | null = base;
    if (firstBlock) {
      // Perf (M5 B): closed waters often wall in one end (a bay, a strait): a small flood from each
      // end proves it before the full constrained A* exhausts its cap. Exact (same graph and rules).
      if (this.walledIn(to, from, river, coastOnly, blockedOwner) || this.walledIn(from, to, river, coastOnly, blockedOwner)) {
        res.reason = "closedSea";
        res.blockedBy = firstBlock;
        return res;
      }
      path = this.astar(from, to, river, coastOnly, wOpen, blockedOwner, opts.maxWork ?? MAX_WORK);
      res.work += this.lastWork;
      if (!path) {
        res.reason = "closedSea";
        res.blockedBy = firstBlock;
        return res;
      }
    }
    this.totalWork += res.work;
    res.ok = true;
    res.cells = Array.from(path);
    this.measure(res);
    res.waypoints = this.pull(path, river, coastOnly, firstBlock ? blockedOwner : null);
    return res;
  }

  private lastWork = 0;

  /** Flood scratch (walledIn). */
  private fq = new Int32Array(WALL_FLOOD_MAX + 8);

  /**
   * True when the region reachable from `seed` (same moves as the constrained A*: passable, no corner
   * cutting, no blocked cell but `other`) is exhausted within WALL_FLOOD_MAX cells without meeting
   * `other`: no route exists. False = unknown (too big) or reachable.
   */
  private walledIn(seed: number, other: number, river: boolean, coastOnly: boolean, blocked: (c: number) => number): boolean {
    const kind = this.st.kind;
    const gen = ++this.gen;
    const seen = this.closed;
    const q = this.fq;
    let h = 0;
    let t = 0;
    q[t++] = seed;
    seen[seed] = gen;
    while (h < t) {
      const c = q[h++];
      for (let d = 0; d < 8; d++) {
        const n = nb(c, d);
        if (n < 0 || seen[n] === gen || !this.passable(n, river, coastOnly)) continue;
        if (d >= 4) {
          const a = nb(c, d === 4 ? 0 : d === 5 ? 1 : d === 6 ? 0 : 1);
          const b = nb(c, d === 4 || d === 5 ? 2 : 3);
          if ((a < 0 || !kind[a]) && (b < 0 || !kind[b])) continue;
        }
        if (n === other) return false;
        if (blocked(n)) continue;
        if (t >= WALL_FLOOD_MAX) return false;
        seen[n] = gen;
        q[t++] = n;
      }
    }
    return true;
  }

  /** Components of the A* graph for a mode (see modeComp). */
  private compFor(river: boolean, coastOnly: boolean): Int32Array {
    const m = (river ? 1 : 0) | (coastOnly ? 2 : 0);
    const hit = this.modeComp[m];
    if (hit) return hit;
    const kind = this.st.kind;
    const comp = new Int32Array(SIM_CELLS);
    const q = new Int32Array(SIM_CELLS);
    let n = 0;
    for (let s = 0; s < SIM_CELLS; s++) {
      if (comp[s] || !this.passable(s, river, coastOnly)) continue;
      const id = ++n;
      let h = 0;
      let t = 0;
      q[t++] = s;
      comp[s] = id;
      while (h < t) {
        const c = q[h++];
        for (let d = 0; d < 8; d++) {
          const nn = nb(c, d);
          if (nn < 0 || comp[nn] || !this.passable(nn, river, coastOnly)) continue;
          if (d >= 4) {
            // Same corner rule as astar().
            const a = nb(c, d === 4 ? 0 : d === 5 ? 1 : d === 6 ? 0 : 1);
            const b = nb(c, d === 4 || d === 5 ? 2 : 3);
            if ((a < 0 || !kind[a]) && (b < 0 || !kind[b])) continue;
          }
          comp[nn] = id;
          q[t++] = nn;
        }
      }
    }
    this.modeComp[m] = comp;
    return comp;
  }

  private passable(c: number, river: boolean, coastOnly: boolean): boolean {
    const v = this.st.kind[c];
    return v === SK_COAST || (v === SK_OPEN && !coastOnly) || (v === SK_RIVER && river);
  }

  private stepKm(a: number, b: number): number {
    const st = this.st;
    const ya = (a / SIM_W) | 0;
    const yb = (b / SIM_W) | 0;
    const sameX = a % SIM_W === b % SIM_W;
    if (ya === yb) return st.kmX[ya];
    if (sameX) return st.kmY;
    const kx = (st.kmX[ya] + st.kmX[yb]) / 2;
    return Math.sqrt(kx * kx + st.kmY * st.kmY);
  }

  private astar(
    from: number,
    to: number,
    river: boolean,
    coastOnly: boolean,
    wOpen: number,
    blocked: ((c: number) => number) | null,
    maxWork: number,
  ): Int32Array | null {
    const st = this.st;
    const gen = ++this.gen;
    const g = this.g;
    const par = this.parent;
    const stamp = this.stamp;
    const closed = this.closed;
    const heap = this.heap;
    heap.clear();
    const tx = to % SIM_W;
    const ty = (to / SIM_W) | 0;
    const kmY = st.kmY;
    const h = (c: number): number => {
      const y = (c / SIM_W) | 0;
      let dx = Math.abs((c % SIM_W) - tx);
      if (dx > SIM_W / 2) dx = SIM_W - dx;
      const kx = st.kmX[(y + ty) >> 1];
      const ex = dx * kx;
      const ey = (y - ty) * kmY;
      return Math.sqrt(ex * ex + ey * ey) * H_WEIGHT;
    };
    g[from] = 0;
    stamp[from] = gen;
    par[from] = -1;
    heap.push(h(from), from);
    let work = 0;
    let found = false;
    while (heap.n > 0) {
      const c = heap.pop();
      if (closed[c] === gen) continue;
      closed[c] = gen;
      if (c === to) {
        found = true;
        break;
      }
      if (++work > maxWork) break;
      const gc = g[c];
      for (let d = 0; d < 8; d++) {
        const n = nb(c, d);
        if (n < 0 || closed[n] === gen || !this.passable(n, river, coastOnly)) continue;
        if (d >= 4) {
          // No corner cutting across land.
          const a = nb(c, d === 4 ? 0 : d === 5 ? 1 : d === 6 ? 0 : 1);
          const b = nb(c, d === 4 || d === 5 ? 2 : 3);
          if ((a < 0 || !st.kind[a]) && (b < 0 || !st.kind[b])) continue;
        }
        if (blocked && n !== to && blocked(n)) continue;
        const k = st.kind[n];
        const w = k === SK_OPEN ? wOpen : k === SK_RIVER ? W_RIVER : W_COAST;
        const ng = gc + this.stepKm(c, n) * w;
        if (stamp[n] === gen && ng >= g[n]) continue;
        stamp[n] = gen;
        g[n] = ng;
        par[n] = c;
        heap.push(ng + h(n), n);
      }
    }
    this.lastWork = work;
    if (!found) return null;
    let len = 0;
    for (let c = to; c >= 0; c = par[c]) len++;
    const out = new Int32Array(len);
    let i = len;
    for (let c = to; c >= 0; c = par[c]) out[--i] = c;
    return out;
  }

  private measure(res: SeaRouteResult): void {
    const cells = res.cells;
    const k = this.st.kind;
    let km = 0;
    let open = 0;
    let riv = 0;
    for (let i = 1; i < cells.length; i++) {
      const s = this.stepKm(cells[i - 1], cells[i]);
      km += s;
      if (k[cells[i]] === SK_OPEN) open += s;
      else if (k[cells[i]] === SK_RIVER) riv += s;
    }
    res.km = Math.round(km);
    res.openKm = Math.round(open);
    res.riverKm = Math.round(riv);
  }

  /** Line of sight on navigable water no "worse" than maxKind (coast-only stays coastal). */
  private los(a: number, b: number, maxKind: number, river: boolean, coastOnly: boolean, blocked: ((c: number) => number) | null): boolean {
    const ax = a % SIM_W;
    const ay = (a / SIM_W) | 0;
    let dx = (b % SIM_W) - ax;
    if (dx > SIM_W / 2) dx -= SIM_W;
    else if (dx < -SIM_W / 2) dx += SIM_W;
    const dy = ((b / SIM_W) | 0) - ay;
    const n = Math.max(Math.abs(dx), Math.abs(dy)) * 2;
    const k = this.st.kind;
    for (let i = 1; i < n; i++) {
      let x = Math.floor(ax + 0.5 + (dx * i) / n);
      const y = Math.floor(ay + 0.5 + (dy * i) / n);
      x = ((x % SIM_W) + SIM_W) % SIM_W;
      const c = y * SIM_W + x;
      if (!this.passable(c, river, coastOnly)) return false;
      const kc = k[c] === SK_RIVER ? 0 : k[c];
      if (kc > maxKind) return false;
      if (blocked && blocked(c)) return false;
    }
    return true;
  }

  /** Greedy string pulling to waypoints (lon unwrapped from the start). */
  private pull(path: Int32Array, river: boolean, coastOnly: boolean, blocked: ((c: number) => number) | null): { lon: number; lat: number }[] {
    const k = this.st.kind;
    const keep: number[] = [path[0]];
    let i = 0;
    while (i < path.length - 1) {
      let j = Math.min(path.length - 1, i + MAX_SEG);
      for (; j > i + 1; j--) {
        let maxKind = 0;
        for (let m = i; m <= j; m++) {
          const v = k[path[m]] === SK_RIVER ? 0 : k[path[m]];
          if (v > maxKind) maxKind = v;
        }
        if (this.los(path[i], path[j], maxKind, river, coastOnly, blocked)) break;
      }
      keep.push(path[j]);
      i = j;
    }
    const out: { lon: number; lat: number }[] = [];
    const deg = 360 / SIM_W;
    let prevLon = 0;
    for (let m = 0; m < keep.length; m++) {
      const c = keep[m];
      let lon = -180 + ((c % SIM_W) + 0.5) * deg;
      const lat = 90 - (((c / SIM_W) | 0) + 0.5) * (180 / SIM_H);
      if (m > 0) {
        while (lon - prevLon > 180) lon -= 360;
        while (lon - prevLon < -180) lon += 360;
      }
      prevLon = lon;
      out.push({ lon, lat });
    }
    return out;
  }

  stats(): { queries: number; cacheHits: number; totalWork: number; cached: number; buildMs: number } {
    return { queries: this.queries, cacheHits: this.cacheHits, totalWork: this.totalWork, cached: this.cache.size, buildMs: Math.round(this.st.buildMs) };
  }
}

// ---------------------------------------------------------------------------------------------
// Default router (installed by Simulation at world load; navy-core / AI / UI call these)
// ---------------------------------------------------------------------------------------------

let current: SeaRouter | null = null;

/** Build (or rebuild for a new grid) the default router; precomputes the static sea grid. */
export function installSeaRouter(grid: SimGrid, hooks?: Partial<SeaHooks>): SeaRouter {
  if (!current || current.st.grid !== grid) current = new SeaRouter(grid, hooks);
  else if (hooks) current.setHooks(hooks);
  return current;
}

export function seaRouter(): SeaRouter | null {
  return current;
}

const NO_ROUTER: SeaRouteResult = { ok: false, reason: "noSea", blockedBy: 0, cells: [], waypoints: [], km: 0, openKm: 0, riverKm: 0, from: -1, to: -1, work: 0 };

/** Fleet route by sea (see SeaRouter.route). */
export function seaRoute(from: SeaPoint, to: SeaPoint, opts?: SeaRouteOpts): SeaRouteResult {
  return current ? current.route(from, to, opts) : { ...NO_ROUTER };
}

/** Land cell on the sea coast (port, colono "mar" icon). */
export function isCoastalSite(lon: number, lat: number): boolean {
  return current ? current.isCoastalSite(lon, lat) : false;
}

/** "coast" (sea port), "river" (river with a way out to sea: Barco a Remo only) or null. */
export function hasSeaAccess(s: { cell?: number; lon?: number; lat?: number }): "coast" | "river" | null {
  return current ? current.hasSeaAccess(s) : null;
}

/** Realm whose closed maritime zone `polity` would enter at (lon, lat), or 0. */
export function closedSeaAt(polity: number, lon: number, lat: number): number {
  return current ? current.closedZoneAt(polity, lon, lat) : 0;
}

/** Open sea (fast wear) vs coast/river at a cell. */
export function isOpenSeaCell(cell: number): boolean {
  return current ? current.isOpenSea(cell) : false;
}

// ---------------------------------------------------------------------------------------------
// Adapter to war/naval.ts NavyHooks (seaPath / hasSeaAccess)
// ---------------------------------------------------------------------------------------------

/** Per ship kind route options (GDD §6c): the Barco a Remo keeps to the coast and may go up rivers; the Nau wears less offshore. */
export function shipRouteOpts(ship: string): Pick<SeaRouteOpts, "river" | "coastOnly" | "openSeaWeight"> {
  if (ship === "barcoRemo") return { river: true, coastOnly: true };
  // A mixed fleet with a Barco a Remo: held to the coast like the boat, but no rivers (the big hulls can't go up).
  if (ship === "coastal") return { coastOnly: true };
  if (ship === "nauVela") return { openSeaWeight: W_OPEN_NAU };
  return {};
}

/**
 * NavyHooks for navy-core: `seaPath` returns the waypoints after the start (lon wrapped to
 * −180..180, the last one the exact target when it is navigable water) or "closedSea" / null.
 */
export function navyPathHooks(
  router: SeaRouter,
  townCell: (sid: number) => number,
): {
  seaPath(polity: number, ship: string, lon0: number, lat0: number, lon1: number, lat1: number): { lon: number[]; lat: number[] } | "closedSea" | "openSea" | null;
  hasSeaAccess(settlement: number, river: boolean): boolean;
} {
  return {
    seaPath(polity, ship, lon0, lat0, lon1, lat1) {
      const opts = shipRouteOpts(ship);
      // A destination out in the open sea is refused outright (the router would quietly snap it to the coast).
      if (opts.coastOnly && router.isOpenSea(simCellOf(lon1, lat1))) return "openSea";
      const r = router.route({ lon: lon0, lat: lat0 }, { lon: lon1, lat: lat1 }, { polity, ...opts });
      if (!r.ok) {
        if (r.reason === "closedSea") return "closedSea";
        // Coast-bound fleet (Barco a Remo): if the same trip works offshore, say why it was refused.
        if (opts.coastOnly) {
          const off = router.route({ lon: lon0, lat: lat0 }, { lon: lon1, lat: lat1 }, { polity, river: opts.river });
          if (off.ok) return "openSea";
        }
        return null;
      }
      const lon: number[] = [];
      const lat: number[] = [];
      // Hops of ≤ HOP_KM (navy-core samples wear and sight at the fleet's position).
      const wp = r.waypoints;
      for (let i = 1; i < wp.length; i++) {
        const a = wp[i - 1];
        const b = wp[i];
        const ky = (b.lat - a.lat) * 111.2;
        const kx = (b.lon - a.lon) * 111.2 * router.st.kmX[((90 - (a.lat + b.lat) / 2) / 180) * SIM_H | 0] / router.st.kmY;
        const n = Math.max(1, Math.ceil(Math.sqrt(kx * kx + ky * ky) / HOP_KM));
        for (let m = 1; m <= n; m++) {
          let x = a.lon + ((b.lon - a.lon) * m) / n;
          while (x > 180) x -= 360;
          while (x < -180) x += 360;
          lon.push(x);
          lat.push(a.lat + ((b.lat - a.lat) * m) / n);
        }
      }
      const exact = simCellOf(lon1, lat1) === r.to;
      if (!lon.length) {
        lon.push(exact ? lon1 : -180 + ((r.to % SIM_W) + 0.5) * (360 / SIM_W));
        lat.push(exact ? lat1 : 90 - (((r.to / SIM_W) | 0) + 0.5) * (180 / SIM_H));
      } else if (exact) {
        lon[lon.length - 1] = lon1;
        lat[lat.length - 1] = lat1;
      }
      return { lon, lat };
    },
    hasSeaAccess(settlement, river) {
      const c = townCell(settlement);
      if (c < 0) return false;
      const a = router.seaAccessAt(c);
      return a === "coast" || (river && a === "river");
    },
  };
}
