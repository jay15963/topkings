/**
 * Névoa de gesso (GDD §0 "M1 sem dinastia", §9): the explored mask of the followed lineage —
 * every cell its polities have controlled, plus what they have seen ≤ ~300 km beyond the border.
 * Explored never un-explores. View state only: it never feeds back into the simulation.
 */
import { SIM_CELL_KM_Y, SIM_CELLS, SIM_H, SIM_W, simCellOf, type SimGrid } from "../types";

/** Fully seen within this many km of a controlled border cell… */
export const FOG_CLEAR_KM = 200;
/** …fading to unexplored at this distance. */
export const FOG_SIGHT_KM = 300;

export interface FogTracker {
  /** Lineage being tracked (0 = none). Changing it resets the mask. */
  readonly lineage: number;
  setLineage(lineage: number): void;
  /**
   * Fold the current territory into the mask. `isLineage[polityId]` = 1 for polities of the lineage.
   * With `cells` only those cells (owner changed since the last call) are examined; without, every
   * cell. Returns true when the mask changed.
   */
  update(owner: Uint16Array, isLineage: Uint8Array, cells?: Int32Array, count?: number): boolean;
  readonly seen: Uint8Array;
}

export function createFogTracker(grid: SimGrid): FogTracker {
  const seen = new Uint8Array(SIM_CELLS);
  const owned = new Uint8Array(SIM_CELLS);
  let lineage = 0;
  // Per row: half-width (in cells) of the sight disk at each dy.
  const ry = Math.ceil(FOG_SIGHT_KM / SIM_CELL_KM_Y);

  const stamp = (c: number): boolean => {
    let changed = false;
    const x = c % SIM_W;
    const y = (c - x) / SIM_W;
    for (let dy = -ry; dy <= ry; dy++) {
      const yy = y + dy;
      if (yy < 0 || yy >= SIM_H) continue;
      const kmY = dy * SIM_CELL_KM_Y;
      const kmX = Math.max(1, grid.cellKmX[yy]);
      const rem = FOG_SIGHT_KM * FOG_SIGHT_KM - kmY * kmY;
      if (rem <= 0) continue;
      let rx = Math.floor(Math.sqrt(rem) / kmX);
      if (rx > SIM_W / 2) rx = SIM_W / 2;
      const r = yy * SIM_W;
      for (let dx = -rx; dx <= rx; dx++) {
        const ex = dx * kmX;
        const d = Math.sqrt(ex * ex + kmY * kmY);
        const v = d <= FOG_CLEAR_KM ? 255 : Math.floor((255 * (FOG_SIGHT_KM - d)) / (FOG_SIGHT_KM - FOG_CLEAR_KM));
        if (v <= 0) continue;
        let xx = (x + dx) % SIM_W;
        if (xx < 0) xx += SIM_W;
        const n = r + xx;
        if (seen[n] < v) {
          seen[n] = v;
          changed = true;
        }
      }
    }
    return changed;
  };

  return {
    get lineage() {
      return lineage;
    },
    seen,
    setLineage(l) {
      if (l === lineage) return;
      lineage = l;
      seen.fill(0);
      owned.fill(0);
    },
    update(owner, isLineage, cells, count) {
      if (!lineage) return false;
      let changed = false;
      const n = cells ? (count ?? cells.length) : SIM_CELLS;
      for (let i = 0; i < n; i++) {
        const c = cells ? cells[i] : i;
        const o = owner[c];
        if (!o || owned[c] || !isLineage[o]) continue;
        owned[c] = 1;
        if (seen[c] !== 255) {
          seen[c] = 255;
          changed = true;
        }
        // Only border cells look outward (interior disks are covered by the border's).
        const x = c % SIM_W;
        const y = (c - x) / SIM_W;
        const l = y * SIM_W + (x === 0 ? SIM_W - 1 : x - 1);
        const rr = y * SIM_W + (x === SIM_W - 1 ? 0 : x + 1);
        const u = y > 0 ? c - SIM_W : c;
        const d = y < SIM_H - 1 ? c + SIM_W : c;
        const border = !isLineage[owner[l]] || !isLineage[owner[rr]] || !isLineage[owner[u]] || !isLineage[owner[d]];
        if (border && stamp(c)) changed = true;
      }
      return changed;
    },
  };
}

// ---------------------------------------------------------------------------------------------
// M5 "Névoa" (GDD §6c "Exploração e névoa", docs/M5-SPEC.md): who knows whom.
//
// Knowledge is SIM state (deterministic, saved): every realm has a set of realms it has met. AI and
// player alike meet by border contact (a staggered scan of the owner grid, ~150 km reach), by their
// units' sight (`revealAround`) and by treaties/wars (`revealPolity`, called by sim-diplo). Lists,
// treaties, trade and the ranking only target known realms.
//
// The cloud-sea VIEW of the followed lineage additionally gets the stamps of those reveals (unit sight
// disks, the whole territory of a revealed realm) in `viewMask`; Simulation folds it into the fog mask
// it sends to the renderer. That mask is view state: it never feeds back into the sim.
// ---------------------------------------------------------------------------------------------

/** The fog API other sim modules call (exposed as `world.fog` and `Simulation.knowledge`). */
export interface FogApi {
  /** `viewer` sees everything within `km` of lon/lat: it meets the owners there; the player's clouds open. */
  revealAround(viewer: number, lon: number, lat: number, km: number): void;
  /** `viewer` learns `target` and its whole territory (treaty, war, mapShare). */
  revealPolity(viewer: number, target: number): void;
  /** True when `viewer` has discovered `polity` (itself and its own lineage always). */
  knows(viewer: number, polity: number): boolean;
  /** Every polity `viewer` knows, sorted by id (itself and its lineage included; alive only). */
  known(viewer: number): number[];
}

export interface FogKnowledgeDeps {
  grid: SimGrid;
  /** Owner per cell (field.owner). */
  owner: () => Uint16Array;
  lineageOf: (p: number) => number;
  /** Ids of living polities (any order). */
  alive: () => Iterable<number>;
  /** Wandering bands (no territory of their own): polity and cell of each mobile settlement, in a stable order. */
  forEachBand?(fn: (polity: number, cell: number) => void): void;
  /** The lineage whose clouds the view shows (0 = none): its reveals also stamp `viewMask`. */
  viewLineage: () => number;
}

export interface FogKnowledge extends FogApi {
  /** One slice of the border-contact scan (call once per sim day; ~1/120 of the rows). */
  daily(day: number): void;
  /**
   * Full contact pass for one realm right now (a new player dynasty): it meets every realm and band
   * within the border-contact reach, instead of waiting for the staggered scan.
   */
  scanPolity(p: number): void;
  /** Drop dead realms (call yearly). */
  yearly(): void;
  /** Cloud stamps of the view lineage (0…255); `viewRev` bumps when it changes. */
  readonly viewMask: Uint8Array;
  readonly viewRev: number;
  /** Check the view lineage (a different one forgets the stamps); call before reading `viewMask`. */
  syncView(): void;
  /** Rows [y0, y1) of `viewMask` stamped since the last call (null = none): the view merges only those. */
  takeViewRows(): [number, number] | null;
  /** Bumps whenever any realm's known set changes (snapshot caches). */
  readonly rev: number;
  readonly codec: import("../crownTypes").StateCodec;
}

/** Contact reach of the border scan, in cells (1 and this offset compared right and down). 4 ≈ 150 km. */
const CONTACT_FAR = 4;
/** The whole map is scanned for contacts every this many days. */
const CONTACT_SCAN_DAYS = 120;
/** Sight disks fade over this last fraction of their radius in the view mask. */
const VIEW_FADE = 0.3;

/** Calls fn with each owner (non-zero) in the (2·far+1)² window around a cell (x wraps, y clamps). */
function aroundCell(owner: Uint16Array, c: number, far: number, fn: (o: number) => void): void {
  const cx = c % SIM_W;
  const cy = (c / SIM_W) | 0;
  let last = 0;
  for (let dy = -far; dy <= far; dy++) {
    const y = cy + dy;
    if (y < 0 || y >= SIM_H) continue;
    const r = y * SIM_W;
    for (let dx = -far; dx <= far; dx++) {
      const o = owner[r + ((cx + dx) & (SIM_W - 1))];
      if (o && o !== last) {
        last = o;
        fn(o);
      }
    }
  }
}

/** Two cells within `far` cells of each other (x wraps). */
function cellsNear(a: number, b: number, far: number): boolean {
  const dy = Math.abs(((a / SIM_W) | 0) - ((b / SIM_W) | 0));
  let dx = Math.abs((a % SIM_W) - (b % SIM_W));
  if (dx > SIM_W / 2) dx = SIM_W - dx;
  return dx <= far && dy <= far;
}

export function createFogKnowledge(deps: FogKnowledgeDeps): FogKnowledge {
  const { grid } = deps;
  let sets = new Map<number, Set<number>>();
  const viewMask = new Uint8Array(SIM_CELLS);
  let viewUsed = false;
  let viewRev = 0;
  let rev = 0;
  /** Realms whose whole territory the view must stamp at the next flush (view lineage only). */
  const pendingTerritory = new Set<number>();
  /** Last reveal key per viewer (cell·4096 + km): armies that stand still cost nothing. */
  const lastReveal = new Map<number, number>();
  const rowsPerDay = Math.ceil(SIM_H / CONTACT_SCAN_DAYS);
  let dirtyY0 = SIM_H;
  let dirtyY1 = 0;
  const dirtyRows = (y0: number, y1: number): void => {
    if (y0 < dirtyY0) dirtyY0 = Math.max(0, y0);
    if (y1 > dirtyY1) dirtyY1 = Math.min(SIM_H, y1);
  };

  const learn = (a: number, b: number): void => {
    if (!a || !b || a === b) return;
    let s = sets.get(a);
    if (!s) sets.set(a, (s = new Set()));
    if (!s.has(b)) {
      s.add(b);
      rev++;
    }
  };

  /** Lineage the view stamps belong to; a different view lineage starts a clean mask. */
  let viewLin = 0;
  const syncView = (): number => {
    const l = deps.viewLineage();
    if (l !== viewLin) {
      viewLin = l;
      viewMask.fill(0);
      viewUsed = false;
      pendingTerritory.clear();
      viewRev++;
    }
    return l;
  };
  const isView = (viewer: number): boolean => {
    const l = syncView();
    return l !== 0 && deps.lineageOf(viewer) === l;
  };

  /** Stamp a sight disk into the view mask (fully clear inside, fading at the rim). */
  const stampView = (cx: number, cy: number, km: number): boolean => {
    let changed = false;
    const clear = km * (1 - VIEW_FADE);
    const ry = Math.ceil(km / SIM_CELL_KM_Y);
    for (let dy = -ry; dy <= ry; dy++) {
      const yy = cy + dy;
      if (yy < 0 || yy >= SIM_H) continue;
      const kmY = dy * SIM_CELL_KM_Y;
      const rem = km * km - kmY * kmY;
      if (rem < 0) continue;
      const kmX = Math.max(1, grid.cellKmX[yy]);
      const rx = Math.min(SIM_W >> 1, Math.floor(Math.sqrt(rem) / kmX));
      const r = yy * SIM_W;
      for (let dx = -rx; dx <= rx; dx++) {
        const ex = dx * kmX;
        const d = Math.sqrt(ex * ex + kmY * kmY);
        const v = d <= clear ? 255 : Math.floor((255 * (km - d)) / Math.max(1, km - clear));
        if (v <= 0) continue;
        let xx = (cx + dx) % SIM_W;
        if (xx < 0) xx += SIM_W;
        const n = r + xx;
        if (viewMask[n] < v) {
          viewMask[n] = v;
          changed = true;
        }
      }
    }
    return changed;
  };

  const flushTerritory = (): void => {
    if (!pendingTerritory.size) return;
    const owner = deps.owner();
    let changed = false;
    for (let c = 0; c < SIM_CELLS; c++) {
      const o = owner[c];
      if (o && viewMask[c] !== 255 && pendingTerritory.has(o)) {
        viewMask[c] = 255;
        changed = true;
      }
    }
    pendingTerritory.clear();
    if (changed) {
      viewUsed = true;
      viewRev++;
      dirtyRows(0, SIM_H);
    }
  };

  const api: FogKnowledge = {
    get viewMask() {
      return viewMask;
    },
    get viewRev() {
      return viewRev;
    },
    get rev() {
      return rev;
    },
    revealAround(viewer, lon, lat, km) {
      if (!viewer || !(km > 0)) return;
      const c = simCellOf(lon, lat);
      const kmi = Math.min(4095, Math.round(km));
      const key = c * 4096 + kmi;
      if (lastReveal.get(viewer) === key) return;
      lastReveal.set(viewer, key);
      const owner = deps.owner();
      const cx = c % SIM_W;
      const cy = (c - cx) / SIM_W;
      // Meet every owner within the disk (sampled every other cell for wide disks: cheap, still exact
      // enough for realms, which are never a single cell wide at those radii).
      const ry = Math.ceil(kmi / SIM_CELL_KM_Y);
      const step = ry > 6 ? 2 : 1;
      let last = 0;
      for (let dy = -ry; dy <= ry; dy += step) {
        const yy = cy + dy;
        if (yy < 0 || yy >= SIM_H) continue;
        const kmY = dy * SIM_CELL_KM_Y;
        const rem = kmi * kmi - kmY * kmY;
        if (rem < 0) continue;
        const rx = Math.min(SIM_W >> 1, Math.floor(Math.sqrt(rem) / Math.max(1, grid.cellKmX[yy])));
        const r = yy * SIM_W;
        for (let dx = -rx; dx <= rx; dx += step) {
          let xx = (cx + dx) % SIM_W;
          if (xx < 0) xx += SIM_W;
          const o = owner[r + xx];
          if (o && o !== last) {
            last = o;
            learn(viewer, o);
          }
        }
      }
      // The followed realm also meets the wandering bands it sees (they own no land for the loop above).
      if (isView(viewer))
        deps.forEachBand?.((q, bc) => {
          if (q === viewer) return;
          const by = (bc / SIM_W) | 0;
          const ky = (by - cy) * SIM_CELL_KM_Y;
          if (Math.abs(ky) > kmi) return;
          let dx = Math.abs((bc % SIM_W) - cx);
          if (dx > SIM_W / 2) dx = SIM_W - dx;
          const kx = dx * grid.cellKmX[by];
          if (kx * kx + ky * ky <= kmi * kmi) {
            learn(viewer, q);
            learn(q, viewer);
          }
        });
      if (isView(viewer) && stampView(cx, cy, kmi)) {
        viewUsed = true;
        viewRev++;
        dirtyRows(cy - ry, cy + ry + 1);
      }
    },
    revealPolity(viewer, target) {
      if (!viewer || !target || viewer === target) return;
      learn(viewer, target);
      if (isView(viewer)) {
        pendingTerritory.add(target);
        // Rare (treaties, wars, map shares): one owner pass right away, so the clouds open now.
        flushTerritory();
      }
    },
    knows(viewer, polity) {
      if (viewer === polity) return true;
      if (sets.get(viewer)?.has(polity)) return true;
      return deps.lineageOf(viewer) === deps.lineageOf(polity);
    },
    known(viewer) {
      const out: number[] = [];
      if (!viewer) return out;
      const s = sets.get(viewer);
      const lin = deps.lineageOf(viewer);
      for (const p of deps.alive()) if (p === viewer || s?.has(p) || deps.lineageOf(p) === lin) out.push(p);
      out.sort((a, b) => a - b);
      return out;
    },
    scanPolity(p) {
      if (!p) return;
      const owner = deps.owner();
      const far = CONTACT_FAR;
      const pair = (b: number): void => {
        if (b && b !== p) {
          learn(p, b);
          learn(b, p);
        }
      };
      // Territory: the same neighbour offsets as the daily scan, both directions, only pairs with p.
      for (let y = 0; y < SIM_H; y++) {
        const r = y * SIM_W;
        for (let x = 0; x < SIM_W; x++) {
          const a = owner[r + x];
          if (!a) continue;
          for (let k = 0; k < 4; k++) {
            const dx = k === 0 ? 1 : k === 1 ? far : 0;
            const dy = k === 2 ? 1 : k === 3 ? far : 0;
            if (y + dy >= SIM_H) continue;
            const b = owner[(y + dy) * SIM_W + ((x + dx) & (SIM_W - 1))];
            if (!b || b === a) continue;
            if (a === p) pair(b);
            else if (b === p) pair(a);
          }
        }
      }
      // Bands: p's own band meets what is around it; other bands meet p when p's land or band is near.
      const mine: number[] = [];
      deps.forEachBand?.((q, c) => {
        if (q === p) mine.push(c);
      });
      deps.forEachBand?.((q, c) => {
        if (q === p) {
          aroundCell(owner, c, far, pair);
          return;
        }
        let met = false;
        aroundCell(owner, c, far, (o) => {
          if (o === p) met = true;
        });
        if (!met) for (const m of mine) if (cellsNear(m, c, far)) met = true;
        if (met) pair(q);
      });
    },
    daily(day) {
      const owner = deps.owner();
      const slice = ((day % CONTACT_SCAN_DAYS) + CONTACT_SCAN_DAYS) % CONTACT_SCAN_DAYS;
      const y0 = slice * rowsPerDay;
      const y1 = Math.min(SIM_H, y0 + rowsPerDay);
      const far = CONTACT_FAR;
      let la = 0;
      let lb = 0;
      const meet = (a: number, b: number): void => {
        if (b === lb && a === la) return;
        la = a;
        lb = b;
        learn(a, b);
        learn(b, a);
      };
      for (let y = y0; y < y1; y++) {
        const r = y * SIM_W;
        const down1 = y + 1 < SIM_H ? SIM_W : 0;
        const downF = y + far < SIM_H ? far * SIM_W : 0;
        for (let x = 0; x < SIM_W; x++) {
          const a = owner[r + x];
          if (!a) continue;
          let b = owner[r + ((x + 1) & (SIM_W - 1))];
          if (b && b !== a) meet(a, b);
          b = owner[r + ((x + far) & (SIM_W - 1))];
          if (b && b !== a) meet(a, b);
          b = owner[r + x + down1];
          if (b && b !== a) meet(a, b);
          b = owner[r + x + downF];
          if (b && b !== a) meet(a, b);
        }
      }
      // Wandering bands own no land: those in today's rows meet the realms within the same reach.
      deps.forEachBand?.((q, c) => {
        const y = (c / SIM_W) | 0;
        if (y < y0 || y >= y1) return;
        aroundCell(owner, c, far, (o) => {
          if (o !== q) meet(q, o);
        });
      });
    },
    yearly() {
      const live = new Set<number>(deps.alive());
      for (const v of [...lastReveal.keys()]) if (!live.has(v)) lastReveal.delete(v);
      for (const [v, s] of sets) {
        if (!live.has(v)) {
          sets.delete(v);
          continue;
        }
        for (const p of s) if (!live.has(p)) s.delete(p);
      }
    },
    syncView() {
      syncView();
    },
    takeViewRows() {
      if (dirtyY1 <= dirtyY0) return null;
      const r: [number, number] = [dirtyY0, dirtyY1];
      dirtyY0 = SIM_H;
      dirtyY1 = 0;
      return r;
    },
    codec: {
      version: 1,
      save(w) {
        // Deterministic order: viewers and their sets sorted by id.
        const vs = [...sets.keys()].sort((a, b) => a - b);
        w.i32(vs.length);
        for (const v of vs) {
          const s = [...sets.get(v)!].sort((a, b) => a - b);
          w.u16(v);
          w.i32(s.length);
          for (const p of s) w.u16(p);
        }
        // The reveal de-dup cache changes what a later reveal does: saved so a resume matches.
        const lr = [...lastReveal.keys()].sort((a, b) => a - b);
        w.i32(lr.length);
        for (const v of lr) {
          w.u16(v);
          w.f64(lastReveal.get(v)!);
        }
        w.i32(viewLin);
        w.u8(viewUsed ? 1 : 0);
        if (viewUsed) w.array(viewMask);
      },
      load(r) {
        sets = new Map();
        lastReveal.clear();
        pendingTerritory.clear();
        const n = r.i32();
        for (let i = 0; i < n; i++) {
          const v = r.u16();
          const m = r.i32();
          const s = new Set<number>();
          for (let j = 0; j < m; j++) s.add(r.u16());
          sets.set(v, s);
        }
        const nl = r.i32();
        for (let i = 0; i < nl; i++) {
          const v = r.u16();
          lastReveal.set(v, r.f64());
        }
        viewLin = r.i32();
        viewUsed = r.u8() === 1;
        if (viewUsed) r.arrayInto(viewMask);
        else viewMask.fill(0);
        rev++;
        viewRev++;
      },
    },
  };
  return api;
}
