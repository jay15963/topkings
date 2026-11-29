/**
 * Névoa de gesso (GDD §0 "M1 sem dinastia", §9): the explored mask of the followed lineage —
 * every cell its polities have controlled, plus what they have seen ≤ ~300 km beyond the border.
 * Explored never un-explores. View state only: it never feeds back into the simulation.
 */
import { SIM_CELL_KM_Y, SIM_CELLS, SIM_H, SIM_W, type SimGrid } from "../types";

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
