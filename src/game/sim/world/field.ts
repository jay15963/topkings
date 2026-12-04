/**
 * The influence field "tinta viva" (GDD §3, docs/M1-SPEC.md §2.4): a sparse, incremental cellular
 * automaton over the 1024×512 grid. Only cells in the active set are visited each tick (frontier,
 * changed last tick, or next to an emitter that changed); a stable interior is never touched.
 *
 * Per cell: owner, infl (influence propagated from emitters: support = max over same-owner
 * neighbours of infl_n − entry cost), bonus (núcleo: +1/year while authority > 0.5, never
 * propagates), ctrl = infl + bonus, challenger id + counter (hysteresis), FIELD_FLAG bits.
 * Updates are Jacobi (all reads from the previous tick), so results never depend on visiting order.
 *
 * Deterministic: typed arrays, fixed order, only + − × ÷ sqrt floor. No allocation per tick
 * (buffers grow geometrically on rare occasions).
 */
import {
  FIELD_FLAG,
  MAX_POLITY_ID,
  SIM_CELL_KM_Y,
  SIM_CELLS,
  SIM_H,
  SIM_W,
  STAGE_REACH_DAYS,
  COST_CROSS_RIVER,
  type EmitterSink,
  type InfluenceField,
  type PolityId,
  type SimGrid,
  type StateCodec,
  type StateWriter,
} from "../types";
import { FNV_OFFSET, fnvWord } from "./math";

/** CA tuning (GDD units). Plains advance ~1 cell / 1.5–2 years, mountains ~1 cell / 15–20 years, deserts stall. */
export const FIELD_TUNING = {
  /** Minimum support for an unowned cell to be claimed. */
  claimMin: 2,
  /** Claim progress per tick on plains (cost 10), scaled by sqrt(10 / cost); a cell is claimed at cost + claimMin. */
  growPlain: 0.08,
  /** Owned cells approach their support exponentially (rates per tick, up / down)… */
  kUp: 0.25,
  kDown: 0.08,
  /** …with at least this step up. */
  growMinStep: 0.3,
  /** Minimum decay per tick when support fell below infl. */
  decayMin: 0.12,
  /** Core bonus decay per tick when a cell has lost all support. */
  bonusDecay: 0.5,
  /** Core bonus cap (núcleo ≥ 100 needs infl + bonus). */
  bonusMax: 120,
  /** Hysteresis: challenger needs P > ctrl × flipRatio for flipTicks (core ×2, frontier ÷2). */
  flipRatio: 1.25,
  flipTicks: 30,
  flipTicksCore: 60,
  flipTicksFrontier: 15,
  /** Contested when the challenger is within ±20 %. */
  contestedRatio: 0.8,
  /** ctrl thresholds of GDD §3. */
  core: 100,
  frontier: 25,
  /** River level from which entering the river cell from dry land costs COST_CROSS_RIVER. */
  crossRiverLevel: 8,
  /** After a flip the new owner starts at this share of its support. */
  flipKeep: 0.5,
  /** Travel: km per day on cost-10 ground (march speed). */
  marchKmPerDay: 15,
  /** Authority: core grows while travelDays ≤ reach × this (authority > 0.5). */
  coreReachFactor: 1.5,
  /** Ticks per authority/core cycle of one polity (one simulated year). */
  authorityCycleTicks: 73,
  /** Years between two authority Dijkstras of one polity (cached reach in between). */
  authorityRefreshCycles: 4,
} as const;

const T = FIELD_TUNING;
const N = SIM_CELLS;
const SNAP_EPS = 0.02;
/** Checkpoint save slices (§2.12, no worker step > 10 ms): parts of the cell scan, cells per copy chunk. */
const SAVE_SCAN_PARTS = 8;
const SAVE_COPY_CELLS = 65536;
const ONE_SHOT = FIELD_FLAG.flipped | FIELD_FLAG.transfer;
const FIELD_BITS = FIELD_FLAG.contested | FIELD_FLAG.core | FIELD_FLAG.frontier;

export interface InfluenceFieldImpl extends InfluenceField {
  sink(): EmitterSink;
  /**
   * Fixed borders (user request 2026-12-04): `sticky(owner)` true → owned land never falls back to
   * no one for lack of support (settled peoples; bands keep the old decay as they roam);
   * `mayFlip(owner, challenger)` false → a stronger neighbour cannot take the cell (only at war).
   * Unset = the old fully dynamic field (selftests).
   * City territories (GDD §6f): `mayClaim(polity)` false → that polity never takes unowned land by
   * influence (settled peoples grow only through their cities' territories, assigned by the society).
   */
  setBorderRules(
    sticky: ((owner: PolityId) => boolean) | null,
    mayFlip: ((owner: PolityId, challenger: PolityId) => boolean) | null,
    mayClaim?: ((polity: PolityId) => boolean) | null,
  ): void;
  /** Cells become unowned at once (a city's territory released). Journaled like any owner change. */
  unassign(cells: ArrayLike<number>, count: number): void;
  /** Optional override of a polity's authority reach in travel days (else inferred from its emitters). */
  setReach(polity: PolityId, days: number): void;
  /** Cells processed in the last step (perf/diagnostics). */
  readonly activeCount: number;
  /** Number of influence ticks run. */
  readonly ticks: number;
  /** Diagnostics of the last step (harness spike hunt; view only, never feeds the sim). */
  readonly lastStats: { authDijkstraVisited: number; authCachedCells: number; authRuns: number };
  /** Fold owner + quantized ctrl of every cell into a 32-bit FNV hash. */
  checksum(h: number): number;
  /**
   * The same fold over cells [c0, c1) only, continuing from `h` (no initial seeding): the sliced
   * checkpoint checksum. `checksumRange(h0 >>> 0 || FNV_OFFSET, 0, SIM_CELLS) === checksum(h0)`.
   */
  checksumRange(h: number, c0: number, c1: number): number;
  /**
   * Write the RGBA8 field texture into `out` (SIM_CELLS × 4) and return the rect changed since the
   * previous call [x0, y0, x1, y1] or null. Clears the one-shot flipped/transfer bits afterwards.
   */
  writeTexture(out: Uint8Array): [number, number, number, number] | null;
  /** The seat (strongest emitter cell) of a polity in the last tick, or −1. */
  seatOf(polity: PolityId): number;
  /**
   * Second ownership journal (independent of drainFlips, which belongs to sim-society): cells whose
   * owner changed since the previous call, in no particular order. Used by the fog writer.
   */
  drainOwnerChanges(fn: (cell: number) => void): void;
  /** M2a: a cell's FIELD_FLAG bits were written outside the field (sim-war occupied/ravaged): resend it. */
  touch(cell: number): void;
  /** Save/resume (docs/M2-SPEC.md §2.15): the CA state at a day boundary (sparse over live cells). */
  readonly codec: StateCodec;
}

export function createInfluenceField(grid: SimGrid): InfluenceFieldImpl {
  const owner = new Uint16Array(N);
  const infl = new Float32Array(N);
  const bonus = new Float32Array(N);
  const ctrl = new Float32Array(N);
  const flags = new Uint8Array(N);
  const chal = new Uint16Array(N);
  const chalCnt = new Uint8Array(N);
  const area = new Uint32Array(MAX_POLITY_ID + 1);
  const cost = grid.cost;
  const river = grid.river;

  // Per-cell growth rate and per-row edge scales (E–W and diagonal steps are shorter/longer).
  const grow = new Float32Array(N);
  for (let c = 0; c < N; c++) if (cost[c] < 255) grow[c] = T.growPlain * Math.sqrt(10 / cost[c]);
  const scaleX = new Float32Array(SIM_H);
  const scaleD = new Float32Array(SIM_H);
  const stepKmX = new Float32Array(SIM_H);
  const stepKmD = new Float32Array(SIM_H);
  for (let y = 0; y < SIM_H; y++) {
    const sx = grid.cellKmX[y] / SIM_CELL_KM_Y;
    scaleX[y] = sx;
    scaleD[y] = Math.sqrt(sx * sx + 1);
    stepKmX[y] = grid.cellKmX[y];
    stepKmD[y] = Math.sqrt(grid.cellKmX[y] * grid.cellKmX[y] + SIM_CELL_KM_Y * SIM_CELL_KM_Y);
  }
  // Travel days per unit terrain cost ×10 of one step (Dijkstra), per row.
  const stepDaysX = new Float64Array(SIM_H);
  const stepDaysD = new Float64Array(SIM_H);
  const stepDaysY = SIM_CELL_KM_Y / T.marchKmPerDay;
  for (let y = 0; y < SIM_H; y++) {
    stepDaysX[y] = stepKmX[y] / T.marchKmPerDay;
    stepDaysD[y] = stepKmD[y] / T.marchKmPerDay;
  }

  // Tuning constants as locals (hot per-cell code never reads FIELD_TUNING by name).
  const T_crossRiverLevel = T.crossRiverLevel;
  const T_claimMin = T.claimMin;
  const T_kUp = T.kUp;
  const T_kDown = T.kDown;
  const T_growMinStep = T.growMinStep;
  const T_decayMin = T.decayMin;
  const T_bonusDecay = T.bonusDecay;
  const T_flipRatio = T.flipRatio;
  let stickyFn: ((owner: PolityId) => boolean) | null = null;
  let mayFlipFn: ((owner: PolityId, challenger: PolityId) => boolean) | null = null;
  let mayClaimFn: ((polity: PolityId) => boolean) | null = null;
  const T_flipTicks = T.flipTicks;
  const T_flipTicksCore = T.flipTicksCore;
  const T_flipTicksFrontier = T.flipTicksFrontier;
  const T_flipKeep = T.flipKeep;
  const T_contestedRatio = T.contestedRatio;
  const T_core = T.core;
  const T_frontier = T.frontier;

  // ---- emitters ----
  const emitPol = new Uint16Array(N);
  const emitPow = new Float32Array(N);
  const tmpPol = new Uint16Array(N);
  const tmpPow = new Float32Array(N);
  const tmpStamp = new Uint32Array(N);
  let pushCells = new Int32Array(4096);
  let pushCount = 0;
  let prevCells = new Int32Array(4096);
  let prevCount = 0;
  let pushStampId = 1;
  // Per polity, rebuilt from the pushes each tick.
  const polStamp = new Uint32Array(MAX_POLITY_ID + 1);
  const polSeat = new Int32Array(MAX_POLITY_ID + 1).fill(-1);
  const polSeatPow = new Float32Array(MAX_POLITY_ID + 1);
  const polSum = new Float32Array(MAX_POLITY_ID + 1);
  const polReach = new Float32Array(MAX_POLITY_ID + 1);
  const polList = new Uint16Array(MAX_POLITY_ID + 1);
  let polCount = 0;

  const sink: EmitterSink = {
    push(cell, polity, power) {
      if (cell < 0 || cell >= N || !polity || cost[cell] === 255 || !(power > 0)) return;
      if (tmpStamp[cell] !== pushStampId) {
        tmpStamp[cell] = pushStampId;
        tmpPol[cell] = polity;
        tmpPow[cell] = power;
        if (pushCount === pushCells.length) pushCells = growI32(pushCells);
        pushCells[pushCount++] = cell;
      } else if (power > tmpPow[cell] || (power === tmpPow[cell] && polity < tmpPol[cell])) {
        tmpPol[cell] = polity;
        tmpPow[cell] = power;
      }
      if (polStamp[polity] !== pushStampId) {
        polStamp[polity] = pushStampId;
        polSeat[polity] = cell;
        polSeatPow[polity] = power;
        polSum[polity] = 0;
        polList[polCount++] = polity;
      } else if (power > polSeatPow[polity] || (power === polSeatPow[polity] && cell < polSeat[polity])) {
        polSeat[polity] = cell;
        polSeatPow[polity] = power;
      }
      polSum[polity] += power;
    },
  };

  // ---- active set (double-buffered compact lists + membership stamp) ----
  let curList = new Int32Array(N);
  let nextList = new Int32Array(N);
  let nextCount = 0;
  let curCount = 0;
  const inNext = new Uint8Array(N);
  // Jacobi scratch, indexed by position in the current list.
  const sOwner = new Uint16Array(N);
  const sInfl = new Float32Array(N);
  const sBonus = new Float32Array(N);
  const sChal = new Uint16Array(N);
  const sCnt = new Uint8Array(N);
  const sCont = new Uint8Array(N);

  const activate = (c: number) => {
    if (cost[c] === 255 || inNext[c]) return;
    inNext[c] = 1;
    nextList[nextCount++] = c;
  };
  const activateAround = (c: number) => {
    // Same visiting order as a dy/dx double loop (rows N→S, columns W→E), without modulo per cell.
    const x = c % SIM_W;
    const r0 = c - x;
    const l = x === 0 ? SIM_W - 1 : -1;
    const r = x === SIM_W - 1 ? 1 - SIM_W : 1;
    if (c >= SIM_W) {
      const u = c - SIM_W;
      activate(u + l);
      activate(u);
      activate(u + r);
    }
    activate(c + l);
    activate(c);
    activate(c + r);
    if (r0 + SIM_W < N) {
      const d = c + SIM_W;
      activate(d + l);
      activate(d);
      activate(d + r);
    }
  };

  // ---- flips since drain / one-shot bits since texture write ----
  const flipMark = new Uint8Array(N);
  const flipFrom = new Uint16Array(N);
  let flipList = new Int32Array(4096);
  let flipCount = 0;
  let oneShotList = new Int32Array(4096);
  let oneShotCount = 0;

  const recordFlip = (c: number, from: number, bits: number) => {
    if (!flipMark[c]) {
      flipMark[c] = 1;
      flipFrom[c] = from;
      if (flipCount === flipList.length) flipList = growI32(flipList);
      flipList[flipCount++] = c;
    }
    if (!(flags[c] & ONE_SHOT)) {
      if (oneShotCount === oneShotList.length) oneShotList = growI32(oneShotList);
      oneShotList[oneShotCount++] = c;
    }
    flags[c] |= bits;
  };

  // Cells touched since the last texture write, and the owner journal for the fog writer.
  const texMark = new Uint8Array(N);
  let texList = new Int32Array(4096);
  let texCount = 0;
  let texCalls = 0;
  const markTex = (c: number) => {
    if (texMark[c]) return;
    texMark[c] = 1;
    if (texCount === texList.length) texList = growI32(texList);
    texList[texCount++] = c;
  };
  const ownMark = new Uint8Array(N);
  let ownList = new Int32Array(4096);
  let ownCount = 0;
  /** View helper: bumps on every owner change (and on load); never read by the sim. */
  let ownerRev = 0;

  const setOwner = (c: number, p: number, bits: number) => {
    const from = owner[c];
    if (from === p) return;
    ownerRev++;
    if (!ownMark[c]) {
      ownMark[c] = 1;
      if (ownCount === ownList.length) ownList = growI32(ownList);
      ownList[ownCount++] = c;
    }
    if (from) area[from]--;
    if (p) area[p]++;
    owner[c] = p;
    recordFlip(c, from, bits);
  };

  const refreshFlags = (c: number, contested: boolean) => {
    const v = ctrl[c];
    let f = flags[c] & ~FIELD_BITS;
    if (owner[c]) {
      if (v >= T.core) f |= FIELD_FLAG.core;
      else if (v < T.frontier) f |= FIELD_FLAG.frontier;
      if (contested) f |= FIELD_FLAG.contested;
    }
    flags[c] = f;
    markTex(c);
  };

  // ---- Dijkstra (bounded, lazy-deletion binary heap on typed arrays) ----
  let heapCell = new Int32Array(1 << 14);
  let heapKey = new Float64Array(1 << 14);
  let heapSize = 0;
  const dist = new Float64Array(N);
  const distStamp = new Uint32Array(N);
  let distEpoch = 0;
  const less = (i: number, j: number) => heapKey[i] < heapKey[j] || (heapKey[i] === heapKey[j] && heapCell[i] < heapCell[j]);
  const swap = (i: number, j: number) => {
    const c = heapCell[i];
    heapCell[i] = heapCell[j];
    heapCell[j] = c;
    const k = heapKey[i];
    heapKey[i] = heapKey[j];
    heapKey[j] = k;
  };
  const heapPush = (cell: number, key: number) => {
    if (heapSize === heapCell.length) {
      const nc = new Int32Array(heapCell.length * 2);
      nc.set(heapCell);
      heapCell = nc;
      const nk = new Float64Array(heapKey.length * 2);
      nk.set(heapKey);
      heapKey = nk;
    }
    let i = heapSize++;
    heapCell[i] = cell;
    heapKey[i] = key;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (!less(i, p)) break;
      swap(i, p);
      i = p;
    }
  };
  const heapPop = () => {
    // Caller reads heapCell[0]/heapKey[0] first.
    heapSize--;
    if (heapSize === 0) return;
    heapCell[0] = heapCell[heapSize];
    heapKey[0] = heapKey[heapSize];
    let i = 0;
    for (;;) {
      const l = 2 * i + 1;
      const r = l + 1;
      let m = i;
      if (l < heapSize && less(l, m)) m = l;
      if (r < heapSize && less(r, m)) m = r;
      if (m === i) break;
      swap(i, m);
      i = m;
    }
  };

  /**
   * Bounded Dijkstra in travel days from `from`. Expands only through cells owned by `polity`;
   * with `margin` other passable cells are reached (reported) but not expanded. `visit` is called in
   * pop order (increasing days, ties by cell). Returns the number of visited cells.
   */
  const dijkstra = (polity: number, from: number, maxDays: number, margin: boolean, visit: (cell: number, days: number) => boolean) => {
    if (from < 0 || from >= N) return 0;
    distEpoch = (distEpoch + 1) >>> 0;
    if (distEpoch === 0) {
      distStamp.fill(0);
      distEpoch = 1;
    }
    heapSize = 0;
    distStamp[from] = distEpoch;
    dist[from] = 0;
    heapPush(from, 0);
    let visited = 0;
    // Relax one edge. Pop order is fixed by (days, cell) and the final days are the minimum over all
    // relaxations, so the neighbour order below does not change any result.
    let d = 0;
    const relax = (n: number, stepDays: number) => {
      const k = cost[n];
      if (k === 255) return;
      if (owner[n] !== polity && !margin) return;
      const nd = d + (stepDays * k) / 10;
      if (nd > maxDays) return;
      if (distStamp[n] === distEpoch && nd >= dist[n]) return;
      distStamp[n] = distEpoch;
      dist[n] = nd;
      heapPush(n, nd);
    };
    while (heapSize > 0) {
      const c = heapCell[0];
      d = heapKey[0];
      heapPop();
      if (d > dist[c]) continue;
      if (dist[c] < 0) continue; // already finalized
      visited++;
      if (!visit(c, d)) break;
      // Expand only from own cells (and the start).
      if (c !== from && owner[c] !== polity) continue;
      const x = c % SIM_W;
      const y = (c - x) / SIM_W;
      const xl = x === 0 ? SIM_W - 1 : x - 1;
      const xr = x === SIM_W - 1 ? 0 : x + 1;
      if (y > 0) {
        const r = c - x - SIM_W;
        const sd = stepDaysD[y - 1];
        relax(r + xl, sd);
        relax(r + x, stepDaysY);
        relax(r + xr, sd);
      }
      const r0 = c - x;
      relax(r0 + xl, stepDaysX[y]);
      relax(r0 + xr, stepDaysX[y]);
      if (y < SIM_H - 1) {
        const r = c - x + SIM_W;
        const sd = stepDaysD[y + 1];
        relax(r + xl, sd);
        relax(r + x, stepDaysY);
        relax(r + xr, sd);
      }
      // Mark finalized so stale duplicates are skipped.
      dist[c] = -1;
    }
    return visited;
  };

  // ---- authority / núcleo (one polity per tick slot, once a year each) ----
  const reachOf = (p: number) => {
    if (polReach[p] > 0) return polReach[p];
    const s = polSum[p];
    if (s < 60) return STAGE_REACH_DAYS.band;
    if (s < 200) return STAGE_REACH_DAYS.tribe;
    if (s < 600) return STAGE_REACH_DAYS.chiefdom;
    if (s < 2500) return STAGE_REACH_DAYS.kingdom;
    return STAGE_REACH_DAYS.empire;
  };
  let corePolity = 0;
  let coreLimit = 0;
  const coreVisit = (c: number, d: number) => {
    if (owner[c] !== corePolity || d > coreLimit) return true;
    if (bonus[c] < T.bonusMax) {
      const b = bonus[c] + 1;
      bonus[c] = b > T.bonusMax ? T.bonusMax : b;
      ctrl[c] = infl[c] + bonus[c];
      refreshFlags(c, (flags[c] & FIELD_FLAG.contested) !== 0);
    }
    return true;
  };
  // The reach of a polity barely changes from one year to the next, so the bounded Dijkstra is
  // cached (cells within reach, in visit order) and re-run only every `authorityRefreshCycles`
  // years, or at once when the seat or the reach limit changed. In between, the cached cells still
  // owned by the polity get their yearly +1. Keeps the tick flat (no per-year Dijkstra spikes).
  const authCache = new Map<number, { cells: Int32Array; n: number; seat: number; limit: number; age: number }>();
  let authCollect: { cells: Int32Array; n: number } | null = null;
  const coreCollect = (c: number, d: number) => {
    if (owner[c] !== corePolity || d > coreLimit) return true;
    const e = authCollect!;
    if (e.n === e.cells.length) e.cells = growI32(e.cells);
    e.cells[e.n++] = c;
    return coreVisit(c, d);
  };
  const lastStats = { authDijkstraVisited: 0, authCachedCells: 0, authRuns: 0 };
  const authorityPass = (tick: number) => {
    lastStats.authDijkstraVisited = 0;
    lastStats.authCachedCells = 0;
    lastStats.authRuns = 0;
    const cycle = T.authorityCycleTicks;
    if (tick % cycle === 0) {
      // Drop the caches of polities that no longer emit (dead or landless); view of sim state only.
      for (const p of [...authCache.keys()]) if (polStamp[p] !== pushStampId || !area[p]) authCache.delete(p);
    }
    for (let i = 0; i < polCount; i++) {
      const p = polList[i];
      if ((p + tick) % cycle !== 0 || !area[p]) continue;
      const seat = polSeat[p];
      if (seat < 0 || owner[seat] !== p) continue;
      corePolity = p;
      coreLimit = reachOf(p) * T.coreReachFactor;
      const e = authCache.get(p);
      if (e && e.seat === seat && e.limit === coreLimit && e.age < T.authorityRefreshCycles) {
        e.age++;
        for (let k = 0; k < e.n; k++) coreVisit(e.cells[k], 0);
        lastStats.authCachedCells += e.n;
        continue;
      }
      const ne = e ?? { cells: new Int32Array(256), n: 0, seat, limit: coreLimit, age: 0 };
      ne.n = 0;
      ne.seat = seat;
      ne.limit = coreLimit;
      ne.age = 1;
      authCollect = ne;
      lastStats.authDijkstraVisited += dijkstra(p, seat, coreLimit, false, coreCollect);
      lastStats.authRuns++;
      authCollect = null;
      if (!e) authCache.set(p, ne);
    }
  };

  // ---- the tick ----
  let ticks = 0;
  let lastActive = 0;

  const applyEmitters = () => {
    // Removed / changed emitters of the previous tick.
    for (let i = 0; i < prevCount; i++) {
      const c = prevCells[i];
      if (tmpStamp[c] !== pushStampId && emitPol[c]) {
        emitPol[c] = 0;
        emitPow[c] = 0;
        activateAround(c);
      }
    }
    for (let i = 0; i < pushCount; i++) {
      const c = pushCells[i];
      if (emitPol[c] !== tmpPol[c] || emitPow[c] !== tmpPow[c]) {
        emitPol[c] = tmpPol[c];
        emitPow[c] = tmpPow[c];
        activateAround(c);
      }
    }
    // The pushes become the previous list.
    const t = prevCells;
    prevCells = pushCells;
    prevCount = pushCount;
    pushCells = t;
    pushCount = 0;
  };

  // The per-cell bodies of the tick live in their own functions (not inlined in `step`): when a
  // rarely taken branch is first hit centuries in (a flip, a claim, a core loss), V8 deoptimizes
  // only this small function, which is re-optimized within a few hundred calls, instead of the
  // whole tick loop dropping to the interpreter for the rest of the tick (the M1 "influence-tick
  // p95 spike": isolated 10–50 ms ticks with no extra work). Same arithmetic, same order.
  const computeCell = (i: number) => {
    const c = curList[i];
    const o = owner[c];
    const x = c % SIM_W;
    const y = (c - x) / SIM_W;
    const kc = cost[c];
    const crossing = river[c] >= T_crossRiverLevel;
    const sx = scaleX[y];
    const sd = scaleD[y];
    let bestOwn = -1e9;
    let bestOther = -1e9;
    let bestOtherId = 0;
    // The 8 neighbours, unrolled (hot loop): columns wrap E–W, rows clamp at the poles. The
    // result does not depend on the visiting order (max own; max other, ties to the lower id).
    const r0 = c - x;
    const xl = r0 + (x === 0 ? SIM_W - 1 : x - 1);
    const xr = r0 + (x === SIM_W - 1 ? 0 : x + 1);
    if (y > 0) {
      {
        const n = xl - SIM_W;
        const p = owner[n];
        if (p) {
          let s = infl[n] - kc * sd;
          if (crossing && river[n] === 0) s -= COST_CROSS_RIVER;
          if (p === o) {
            if (s > bestOwn) bestOwn = s;
          } else if (s > bestOther || (s === bestOther && p < bestOtherId)) {
            bestOther = s;
            bestOtherId = p;
          }
        }
      }
        {
        const n = c - SIM_W;
        const p = owner[n];
        if (p) {
          let s = infl[n] - kc * 1;
          if (crossing && river[n] === 0) s -= COST_CROSS_RIVER;
          if (p === o) {
            if (s > bestOwn) bestOwn = s;
          } else if (s > bestOther || (s === bestOther && p < bestOtherId)) {
            bestOther = s;
            bestOtherId = p;
          }
        }
      }
        {
        const n = xr - SIM_W;
        const p = owner[n];
        if (p) {
          let s = infl[n] - kc * sd;
          if (crossing && river[n] === 0) s -= COST_CROSS_RIVER;
          if (p === o) {
            if (s > bestOwn) bestOwn = s;
          } else if (s > bestOther || (s === bestOther && p < bestOtherId)) {
            bestOther = s;
            bestOtherId = p;
          }
        }
      }
      }
    {
      const n = xl;
      const p = owner[n];
      if (p) {
        let s = infl[n] - kc * sx;
        if (crossing && river[n] === 0) s -= COST_CROSS_RIVER;
        if (p === o) {
          if (s > bestOwn) bestOwn = s;
        } else if (s > bestOther || (s === bestOther && p < bestOtherId)) {
          bestOther = s;
          bestOtherId = p;
        }
      }
    }
    {
      const n = xr;
      const p = owner[n];
      if (p) {
        let s = infl[n] - kc * sx;
        if (crossing && river[n] === 0) s -= COST_CROSS_RIVER;
        if (p === o) {
          if (s > bestOwn) bestOwn = s;
        } else if (s > bestOther || (s === bestOther && p < bestOtherId)) {
          bestOther = s;
          bestOtherId = p;
        }
      }
    }
    if (y < SIM_H - 1) {
      {
        const n = xl + SIM_W;
        const p = owner[n];
        if (p) {
          let s = infl[n] - kc * sd;
          if (crossing && river[n] === 0) s -= COST_CROSS_RIVER;
          if (p === o) {
            if (s > bestOwn) bestOwn = s;
          } else if (s > bestOther || (s === bestOther && p < bestOtherId)) {
            bestOther = s;
            bestOtherId = p;
          }
        }
      }
        {
        const n = c + SIM_W;
        const p = owner[n];
        if (p) {
          let s = infl[n] - kc * 1;
          if (crossing && river[n] === 0) s -= COST_CROSS_RIVER;
          if (p === o) {
            if (s > bestOwn) bestOwn = s;
          } else if (s > bestOther || (s === bestOther && p < bestOtherId)) {
            bestOther = s;
            bestOtherId = p;
          }
        }
      }
        {
        const n = xr + SIM_W;
        const p = owner[n];
        if (p) {
          let s = infl[n] - kc * sd;
          if (crossing && river[n] === 0) s -= COST_CROSS_RIVER;
          if (p === o) {
            if (s > bestOwn) bestOwn = s;
          } else if (s > bestOther || (s === bestOther && p < bestOtherId)) {
            bestOther = s;
            bestOtherId = p;
          }
        }
      }
      }
    const ep = emitPol[c];
    if (ep) {
      const s = emitPow[c];
      if (ep === o) {
        if (s > bestOwn) bestOwn = s;
      } else if (s > bestOther || (s === bestOther && ep < bestOtherId)) {
        bestOther = s;
        bestOtherId = ep;
      }
    }

    let nOwner = o;
    let nInfl = infl[c];
    let nBonus = bonus[c];
    let nChal = 0;
    let nCnt = 0;
    let cont = 0;
    if (!o) {
      // Unowned: infl holds the claim progress of challenger `chal` (it sets the front speed:
      // ~(cost + claimMin) / grow ticks per cell — plains 1–2 years, mountains 15–20).
      nBonus = 0;
      if (ep && ep === bestOtherId && (!mayClaimFn || mayClaimFn(ep))) {
        nOwner = ep;
        nInfl = emitPow[c];
      } else if (bestOtherId && bestOther >= T_claimMin && (!mayClaimFn || mayClaimFn(bestOtherId))) {
        const prog = (chal[c] === bestOtherId ? nInfl : 0) + grow[c];
        if (prog >= kc + T_claimMin) {
          nOwner = bestOtherId;
          nInfl = 0;
        } else {
          nInfl = prog;
          nChal = bestOtherId;
          nCnt = 1;
        }
      } else nInfl = 0;
    } else {
      const cur = nInfl;
      const raw = ep === o && emitPow[c] > bestOwn ? emitPow[c] : bestOwn;
      // No support at all reads as a small negative target (steady decay, never a cliff).
      const target = raw < -1 ? -1 : raw;
      if (ep === o && cur < emitPow[c]) nInfl = emitPow[c];
      else if (target > cur) {
        // Owned land fills in quickly; the slow part is the claim of new land.
        const gap = target - cur;
        let inc = gap * T_kUp;
        if (inc < T_growMinStep) inc = T_growMinStep;
        nInfl = gap - inc < SNAP_EPS ? target : cur + inc;
      } else if (target < cur) {
        const gap = cur - target;
        let dec = gap * T_kDown;
        if (dec < T_decayMin) dec = T_decayMin;
        if (target >= 0) nInfl = gap - dec < SNAP_EPS || dec >= gap ? target : cur - dec;
        else nInfl = cur - dec;
        if (nInfl < 0) nInfl = 0;
      }
      if (target <= 0 && nInfl <= 0) {
        nBonus = nBonus - T_bonusDecay;
        if (nBonus <= 0) {
          nBonus = 0;
          if (!stickyFn || !stickyFn(o)) nOwner = 0;
        }
      }
      if (nOwner) {
        const cv = nInfl + nBonus;
        if (bestOtherId && bestOther > cv * T_flipRatio && (!mayFlipFn || mayFlipFn(o, bestOtherId))) {
          nChal = bestOtherId;
          nCnt = chal[c] === bestOtherId ? (chalCnt[c] < 255 ? chalCnt[c] + 1 : 255) : 1;
          const need = cv >= T_core ? T_flipTicksCore : cv < T_frontier ? T_flipTicksFrontier : T_flipTicks;
          if (nCnt >= need) {
            nOwner = bestOtherId;
            nInfl = bestOther * T_flipKeep;
            nBonus = 0;
            nChal = 0;
            nCnt = 0;
          } else cont = 1;
        } else if (bestOtherId && cv > 0 && bestOther >= cv * T_contestedRatio) cont = 1;
      }
    }
    sOwner[i] = nOwner;
    sInfl[i] = nInfl;
    sBonus[i] = nBonus;
    sChal[i] = nChal;
    sCnt[i] = nCnt;
    sCont[i] = cont;
  };

  const commitCell = (i: number) => {
    const c = curList[i];
    const ownerChanged = sOwner[i] !== owner[c];
    const fi = Math.fround(sInfl[i]);
    const inflChanged = fi !== infl[c];
    const bonusChanged = sBonus[i] !== bonus[c];
    const chalChanged = sChal[i] !== chal[c] || sCnt[i] !== chalCnt[c];
    const wasCont = (flags[c] & FIELD_FLAG.contested) !== 0;
    const contChanged = (sCont[i] === 1) !== wasCont;
    if (!ownerChanged && !inflChanged && !bonusChanged && !chalChanged && !contChanged) return;
    if (ownerChanged) setOwner(c, sOwner[i], FIELD_FLAG.flipped);
    infl[c] = fi;
    bonus[c] = sBonus[i];
    ctrl[c] = owner[c] ? fi + sBonus[i] : 0;
    chal[c] = sChal[i];
    chalCnt[c] = sCnt[i];
    refreshFlags(c, sCont[i] === 1);
    // Neighbours read only owner and the infl of OWNED cells, so the claim progress of a cell
    // that stays unowned wakes the cell itself, not its ring (exact: same results, fewer visits).
    if (ownerChanged || (inflChanged && owner[c])) activateAround(c);
    else activate(c);
  };

  const step = (day: number) => {
    void day;
    ticks++;
    applyEmitters();
    authorityPass(ticks);

    // Swap: the next set becomes the current one.
    const tl = curList;
    curList = nextList;
    nextList = tl;
    curCount = nextCount;
    nextCount = 0;
    for (let i = 0; i < curCount; i++) inNext[curList[i]] = 0;
    lastActive = curCount;

    // Phase 1: compute (reads only committed state).
    for (let i = 0; i < curCount; i++) computeCell(i);

    // Phase 2: commit, and activate around every cell whose state changed.
    for (let i = 0; i < curCount; i++) commitCell(i);
  };

  const assign = (cells: ArrayLike<number>, count: number, polity: PolityId, c = 30) => {
    for (let i = 0; i < count; i++) {
      const cell = cells[i];
      if (cell < 0 || cell >= N || cost[cell] === 255) continue;
      if (owner[cell] !== polity) {
        setOwner(cell, polity, FIELD_FLAG.flipped | FIELD_FLAG.transfer);
        bonus[cell] = 0;
      } else recordFlip(cell, polity, FIELD_FLAG.transfer);
      if (infl[cell] < c) infl[cell] = c;
      ctrl[cell] = infl[cell] + bonus[cell];
      chal[cell] = 0;
      chalCnt[cell] = 0;
      refreshFlags(cell, false);
      activateAround(cell);
    }
  };

  const unassign = (cells: ArrayLike<number>, count: number) => {
    for (let i = 0; i < count; i++) {
      const c = cells[i];
      if (c < 0 || c >= N || !owner[c]) continue;
      setOwner(c, 0, FIELD_FLAG.flipped | FIELD_FLAG.transfer);
      infl[c] = 0;
      bonus[c] = 0;
      ctrl[c] = 0;
      chal[c] = 0;
      chalCnt[c] = 0;
      refreshFlags(c, false);
      activateAround(c);
    }
  };

  const release = (polity: PolityId) => {
    if (!polity || !area[polity]) {
      polReach[polity] = 0;
      return;
    }
    for (let c = 0; c < N; c++) {
      if (owner[c] !== polity) continue;
      setOwner(c, 0, FIELD_FLAG.flipped);
      infl[c] = 0;
      bonus[c] = 0;
      ctrl[c] = 0;
      chal[c] = 0;
      chalCnt[c] = 0;
      refreshFlags(c, false);
      activateAround(c);
    }
    area[polity] = 0;
    polReach[polity] = 0;
  };

  const basin = (seed: number, polity: PolityId, maxDays: number, outCells: Int32Array) => {
    let n = 0;
    dijkstra(polity, seed, maxDays, false, (cell) => {
      if (owner[cell] === polity) {
        if (n >= outCells.length) return false;
        outCells[n++] = cell;
      }
      return true;
    });
    return n;
  };

  const travelDays = (polity: PolityId, from: number, maxDays: number, outCells: Int32Array, outDays: Float32Array) => {
    let n = 0;
    const cap = Math.min(outCells.length, outDays.length);
    dijkstra(polity, from, maxDays, true, (cell, d) => {
      if (n >= cap) return false;
      outCells[n] = cell;
      outDays[n] = d;
      n++;
      return true;
    });
    return n;
  };

  // Targeted variant: the same bounded Dijkstra, stopped as soon as every target cell is finalized.
  // Exact: Dijkstra finalizes cells in distance order, so the days of the targets do not depend on
  // where the search stops (the visit cap below matches travelDays' output-buffer cap).
  const tgtStamp = new Uint32Array(N);
  const tgtDay = new Float32Array(N);
  let tgtEpoch = 0;
  const travelDaysTo = (polity: PolityId, from: number, maxDays: number, targets: Int32Array, nTargets: number, outDays: Float32Array, visitCap: number) => {
    // Two stamps per call: `pending` (wanted) and `done` (finalized).
    if (tgtEpoch >= 0xfffffff0) {
      tgtStamp.fill(0);
      tgtEpoch = 0;
    }
    tgtEpoch += 2;
    const pending = tgtEpoch - 1;
    const done = tgtEpoch;
    let remaining = 0;
    for (let i = 0; i < nTargets; i++) {
      const c = targets[i];
      if (tgtStamp[c] !== pending) {
        tgtStamp[c] = pending;
        remaining++;
      }
    }
    let n = 0;
    if (remaining > 0) {
      dijkstra(polity, from, maxDays, true, (cell, d) => {
        if (n >= visitCap) return false;
        n++;
        if (tgtStamp[cell] === pending) {
          tgtStamp[cell] = done;
          tgtDay[cell] = d;
          if (--remaining === 0) return false;
        }
        return true;
      });
    }
    for (let i = 0; i < nTargets; i++) {
      const c = targets[i];
      outDays[i] = tgtStamp[c] === done ? tgtDay[c] : -1;
    }
    return n;
  };

  const drainFlips = (fn: (cell: number, from: PolityId, to: PolityId) => void) => {
    if (!flipCount) return;
    const list = flipList.subarray(0, flipCount);
    list.sort();
    const n = flipCount;
    flipCount = 0;
    for (let i = 0; i < n; i++) {
      const c = list[i];
      flipMark[c] = 0;
      const from = flipFrom[c];
      const to = owner[c];
      if (from !== to) fn(c, from, to);
    }
  };

  // ---- texture writer ----
  const lastSent = new Uint32Array(N);
  const lastSentBytes = new Uint8Array(lastSent.buffer);
  const writeTexture = (out: Uint8Array): [number, number, number, number] | null => {
    let x0 = SIM_W;
    let y0 = SIM_H;
    let x1 = -1;
    let y1 = -1;
    const visit = (c: number) => {
      const o = owner[c];
      let b = 0;
      if (o) {
        const v = ctrl[c];
        b = v >= 255 ? 255 : v <= 0 ? 0 : Math.floor(v + 0.5);
      }
      // Little-endian Uint32 = bytes R, G, B, A.
      const word = (o | (b << 16) | (flags[c] << 24)) >>> 0;
      if (word !== lastSent[c]) {
        lastSent[c] = word;
        const x = c % SIM_W;
        const y = (c - x) / SIM_W;
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    };
    // Incremental over touched cells, plus a rolling 1/8 stripe of the grid per call (the whole grid
    // every 8 calls) that also catches FIELD_FLAG bits sim-society writes directly (unrest,
    // occupied). The first call sweeps everything. Constant cost instead of a full-grid spike.
    if (texCalls === 0) for (let c = 0; c < N; c++) visit(c);
    else {
      for (let i = 0; i < texCount; i++) visit(texList[i]);
      const part = texCalls & 7;
      const c1 = ((part + 1) * N) >> 3;
      for (let c = (part * N) >> 3; c < c1; c++) visit(c);
    }
    texCalls++;
    for (let i = 0; i < texCount; i++) texMark[texList[i]] = 0;
    texCount = 0;
    out.set(lastSentBytes);
    // One-shot bits are cleared after being written once (re-marked so the next write shows it).
    for (let i = 0; i < oneShotCount; i++) {
      const c = oneShotList[i];
      flags[c] &= ~ONE_SHOT;
      markTex(c);
    }
    oneShotCount = 0;
    return x1 < 0 ? null : [x0, y0, x1, y1];
  };

  // ---- save / resume (docs/M2-SPEC.md §2.15) ----
  // Saved at a day boundary (never inside step()): the CA cells (sparse: only cells with any state),
  // the emitters of the last round, the per-polity seat data of that round (seatOf), the reach
  // overrides, the next active set, the pending flip journal (sim-society drains it at the next
  // tick), the one-shot bit list, and the authority caches in Map order. View-only state (texture
  // writer, fog journal) is NOT saved: a fresh writer sweeps the whole grid on its first call.
  // ctrl is not stored: it is always owner ? fround(infl + bonus) : 0.
  // Save scratch (allocated on the first save; a checkpoint is rare and the lists stay sparse).
  let saveCells: Int32Array | null = null;
  // Per-field scratch, grown to the largest sparse count seen (no allocation per autosave → no GC
  // pause: the first M2a-1 measure was 54 ms cold vs 5 ms warm).
  let sO = new Uint16Array(0);
  let sFi = new Float32Array(0);
  let sFb = new Float32Array(0);
  let sCh = new Uint16Array(0);
  let sCn = new Uint8Array(0);
  let sFl = new Uint8Array(0);
  /** The save in slices (checkpointSteps yields between them: each ≤ ~3 ms). Same bytes as save(). */
  function* saveSlices(w: StateWriter): Generator<void, void, void> {
    // One pass: every cell with any CA state (owned, being claimed, a challenger, a flag).
    const all = saveCells ?? (saveCells = new Int32Array(N));
    let k = 0;
    // In SAVE_SCAN_PARTS parts with a yield between (cold, the full scan was the longest single
    // chunk: 6.6 ms for one half on the first autosave of a session, critic r2).
    for (let part = 0; part < SAVE_SCAN_PARTS; part++) {
      const c1 = part === SAVE_SCAN_PARTS - 1 ? N : Math.floor(((part + 1) * N) / SAVE_SCAN_PARTS);
      for (let c = Math.floor((part * N) / SAVE_SCAN_PARTS); c < c1; c++) if ((owner[c] | chal[c] | chalCnt[c] | flags[c]) !== 0 || infl[c] !== 0 || bonus[c] !== 0) all[k++] = c;
      yield;
    }
    const cells = all.subarray(0, k);
    if (sO.length < k) {
      const cap = Math.min(N, Math.ceil(k * 1.25));
      sO = new Uint16Array(cap);
      sFi = new Float32Array(cap);
      sFb = new Float32Array(cap);
      sCh = new Uint16Array(cap);
      sCn = new Uint8Array(cap);
      sFl = new Uint8Array(cap);
    }
    const o = sO.subarray(0, k);
    const fi = sFi.subarray(0, k);
    const fb = sFb.subarray(0, k);
    const ch = sCh.subarray(0, k);
    const cn = sCn.subarray(0, k);
    const fl = sFl.subarray(0, k);
    yield;
    for (let i0 = 0; i0 < k; i0 += SAVE_COPY_CELLS) {
      const i1 = Math.min(k, i0 + SAVE_COPY_CELLS);
      for (let i = i0; i < i1; i++) {
        const c = cells[i];
        o[i] = owner[c];
        fi[i] = infl[c];
        fb[i] = bonus[c];
        ch[i] = chal[c];
        cn[i] = chalCnt[c];
        fl[i] = flags[c];
      }
      yield;
    }
    w.i32(k);
    w.array(cells);
    w.array(o);
    w.array(fi);
    w.array(fb);
    w.array(ch);
    w.array(cn);
    w.array(fl);
    yield;
    // Emitters of the last round (every live emitter cell is in prevCells).
    w.i32(prevCount);
    const pc = prevCells.slice(0, prevCount);
    const pp = new Uint16Array(prevCount);
    const pw = new Float32Array(prevCount);
    for (let i = 0; i < prevCount; i++) {
      pp[i] = emitPol[pc[i]];
      pw[i] = emitPow[pc[i]];
    }
    w.array(pc);
    w.array(pp);
    w.array(pw);
    // Per-polity data of the current round (seatOf / reachOf read them until the next sink()).
    w.i32(polCount);
    const pl = polList.slice(0, polCount);
    const ps = new Int32Array(polCount);
    const psp = new Float32Array(polCount);
    const psum = new Float32Array(polCount);
    for (let i = 0; i < polCount; i++) {
      const p = pl[i];
      ps[i] = polSeat[p];
      psp[i] = polSeatPow[p];
      psum[i] = polSum[p];
    }
    w.array(pl);
    w.array(ps);
    w.array(psp);
    w.array(psum);
    w.u8(polCount > 0 && polStamp[polList[0]] === pushStampId ? 1 : 0);
    // Reach overrides (sparse).
    let nr = 0;
    for (let p = 0; p <= MAX_POLITY_ID; p++) if (polReach[p] !== 0) nr++;
    const rid = new Uint16Array(nr);
    const rv = new Float32Array(nr);
    nr = 0;
    for (let p = 0; p <= MAX_POLITY_ID; p++)
      if (polReach[p] !== 0) {
        rid[nr] = p;
        rv[nr++] = polReach[p];
      }
    w.i32(nr);
    w.array(rid);
    w.array(rv);
    // Next active set, flip journal, one-shot list.
    w.i32(nextCount);
    w.array(nextList.slice(0, nextCount));
    w.i32(flipCount);
    const fc = flipList.slice(0, flipCount);
    const ff = new Uint16Array(flipCount);
    for (let i = 0; i < flipCount; i++) ff[i] = flipFrom[fc[i]];
    w.array(fc);
    w.array(ff);
    w.i32(oneShotCount);
    w.array(oneShotList.slice(0, oneShotCount));
    // Authority caches, in Map (insertion) order.
    w.i32(authCache.size);
    for (const [p, e] of authCache) {
      w.i32(p);
      w.i32(e.n);
      w.i32(e.seat);
      w.f64(e.limit);
      w.i32(e.age);
      w.array(e.cells.slice(0, e.n));
    }
    w.i32(ticks);
    w.i32(lastActive);
  }
  const codec: StateCodec & { saveSlices(w: StateWriter): Generator<void, void, void> } = {
    version: 1,
    saveSlices,
    save(w) {
      const it = saveSlices(w);
      while (!it.next().done);
    },
    load(r) {
      owner.fill(0);
      infl.fill(0);
      bonus.fill(0);
      ctrl.fill(0);
      flags.fill(0);
      chal.fill(0);
      chalCnt.fill(0);
      area.fill(0);
      const k = r.i32();
      const cells = new Int32Array(k);
      const o = new Uint16Array(k);
      const fi = new Float32Array(k);
      const fb = new Float32Array(k);
      const ch = new Uint16Array(k);
      const cn = new Uint8Array(k);
      const fl = new Uint8Array(k);
      r.arrayInto(cells);
      r.arrayInto(o);
      r.arrayInto(fi);
      r.arrayInto(fb);
      r.arrayInto(ch);
      r.arrayInto(cn);
      r.arrayInto(fl);
      for (let i = 0; i < k; i++) {
        const c = cells[i];
        owner[c] = o[i];
        ownerRev++;
        infl[c] = fi[i];
        bonus[c] = fb[i];
        ctrl[c] = o[i] ? fi[i] + fb[i] : 0;
        chal[c] = ch[i];
        chalCnt[c] = cn[i];
        flags[c] = fl[i];
        if (o[i]) area[o[i]]++;
      }
      // Emitters.
      emitPol.fill(0);
      emitPow.fill(0);
      prevCount = r.i32();
      while (prevCells.length < prevCount) prevCells = growI32(prevCells);
      const pc = new Int32Array(prevCount);
      const pp = new Uint16Array(prevCount);
      const pw = new Float32Array(prevCount);
      r.arrayInto(pc);
      r.arrayInto(pp);
      r.arrayInto(pw);
      prevCells.set(pc);
      for (let i = 0; i < prevCount; i++) {
        emitPol[pc[i]] = pp[i];
        emitPow[pc[i]] = pw[i];
      }
      pushCount = 0;
      tmpStamp.fill(0);
      // Per-polity round data (a fresh stamp id: every old stamp is 0).
      polStamp.fill(0);
      polSeat.fill(-1);
      polSeatPow.fill(0);
      polSum.fill(0);
      pushStampId = 1;
      polCount = r.i32();
      const pl = new Uint16Array(polCount);
      const ps = new Int32Array(polCount);
      const psp = new Float32Array(polCount);
      const psum = new Float32Array(polCount);
      r.arrayInto(pl);
      r.arrayInto(ps);
      r.arrayInto(psp);
      r.arrayInto(psum);
      const stamped = r.u8() === 1;
      for (let i = 0; i < polCount; i++) {
        const p = pl[i];
        polList[i] = p;
        if (stamped) polStamp[p] = pushStampId;
        polSeat[p] = ps[i];
        polSeatPow[p] = psp[i];
        polSum[p] = psum[i];
      }
      // Reach overrides.
      polReach.fill(0);
      const nr = r.i32();
      const rid = new Uint16Array(nr);
      const rv = new Float32Array(nr);
      r.arrayInto(rid);
      r.arrayInto(rv);
      for (let i = 0; i < nr; i++) polReach[rid[i]] = rv[i];
      // Active set.
      inNext.fill(0);
      nextCount = r.i32();
      const nl = new Int32Array(nextCount);
      r.arrayInto(nl);
      nextList.set(nl);
      for (let i = 0; i < nextCount; i++) inNext[nl[i]] = 1;
      curCount = 0;
      // Flip journal.
      flipMark.fill(0);
      flipCount = r.i32();
      while (flipList.length < flipCount) flipList = growI32(flipList);
      const fc = new Int32Array(flipCount);
      const ff = new Uint16Array(flipCount);
      r.arrayInto(fc);
      r.arrayInto(ff);
      flipList.set(fc);
      for (let i = 0; i < flipCount; i++) {
        flipMark[fc[i]] = 1;
        flipFrom[fc[i]] = ff[i];
      }
      oneShotCount = r.i32();
      while (oneShotList.length < oneShotCount) oneShotList = growI32(oneShotList);
      const os = new Int32Array(oneShotCount);
      r.arrayInto(os);
      oneShotList.set(os);
      // Authority caches.
      authCache.clear();
      const na = r.i32();
      for (let i = 0; i < na; i++) {
        const p = r.i32();
        const n = r.i32();
        const seat = r.i32();
        const limit = r.f64();
        const age = r.i32();
        const tmp = new Int32Array(n);
        r.arrayInto(tmp);
        const cl = new Int32Array(Math.max(256, n));
        cl.set(tmp);
        authCache.set(p, { cells: cl, n, seat, limit, age });
      }
      ticks = r.i32();
      lastActive = r.i32();
      // View state starts over: the texture writer sweeps everything, the fog journal is empty.
      texMark.fill(0);
      texCount = 0;
      texCalls = 0;
      lastSent.fill(0);
      ownMark.fill(0);
      ownCount = 0;
    },
  };

  const checksumRange = (h: number, c0: number, c1: number) => {
    let hh = h >>> 0;
    const end = Math.min(N, c1);
    for (let c = Math.max(0, c0); c < end; c++) {
      const o = owner[c];
      if (!o && !chal[c]) continue;
      hh = fnvWord(hh, c);
      hh = fnvWord(hh, o | (Math.floor(ctrl[c] * 4) << 16));
      hh = fnvWord(hh, chal[c] | (Math.floor(infl[c] * 16) << 16));
    }
    return hh;
  };
  const checksum = (h: number) => checksumRange(h >>> 0 || FNV_OFFSET, 0, N);

  return {
    owner,
    ctrl,
    flags,
    area,
    sink: () => {
      // A new emitter round: pushes accumulate until the next step().
      pushStampId = (pushStampId + 1) >>> 0 || 1;
      pushCount = 0;
      polCount = 0;
      return sink;
    },
    setBorderRules: (st, mf, mc) => {
      stickyFn = st;
      mayFlipFn = mf;
      mayClaimFn = mc ?? null;
    },
    unassign,
    setReach: (p, days) => {
      if (p > 0 && p <= MAX_POLITY_ID) polReach[p] = days > 0 ? days : 0;
    },
    get activeCount() {
      return lastActive;
    },
    get ticks() {
      return ticks;
    },
    lastStats,
    step,
    assign,
    release,
    basin,
    travelDays,
    travelDaysTo,
    drainFlips,
    checksum,
    checksumRange,
    writeTexture,
    ownerRev: () => ownerRev,
    drainOwnerChanges: (fn) => {
      const n = ownCount;
      ownCount = 0;
      for (let i = 0; i < n; i++) {
        const c = ownList[i];
        ownMark[c] = 0;
        fn(c);
      }
    },
    seatOf: (p) => (polStamp[p] === pushStampId ? polSeat[p] : -1),
    touch: (c) => {
      if (c >= 0 && c < N) markTex(c);
    },
    codec,
  };
}

function growI32(a: Int32Array): Int32Array<ArrayBuffer> {
  const b = new Int32Array(a.length * 2);
  b.set(a);
  return b;
}
