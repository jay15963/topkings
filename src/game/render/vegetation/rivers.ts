/**
 * River corridor index (vegetation owner): a scene-km bucket grid of river segments so the scatter
 * can keep trees out of river corridors and rivers stay readable through the forests.
 * Built lazily once from WorldAssets.rivers. Pure TS (no three.js / window).
 */
import { HALF_W, W, Z_NORTH, Z_SOUTH, project, type River } from "../core/contract";
import { relaxRiverPath } from "../water/riverWidth";

/** Bucket size, scene km (must exceed the largest corridor half-width queried). */
const BIN_KM = 40;
/** Largest clearance (beyond the ribbon's half width) ever queried, km. */
export const MAX_CLEAR_KM = 30;

/** JS mirror of the water layer's riverRankLimit: visible width (km) above which a rank is hidden. */
export function riverRankLimitKm(rank: number): number {
  return 64000 * Math.pow(0.62, rank);
}

export class RiverIndex {
  private nx: number;
  private nz: number;
  private start: Int32Array;
  private segs: Int32Array;
  private x0: Float32Array;
  private z0: Float32Array;
  private x1: Float32Array;
  private z1: Float32Array;
  private half: Float32Array;
  private rank: Uint8Array;

  constructor(rivers: River[]) {
    this.nx = Math.ceil(W / BIN_KM);
    this.nz = Math.ceil((Z_SOUTH - Z_NORTH) / BIN_KM);
    // collect segments
    let n = 0;
    for (const r of rivers) if (!r.lake) n += Math.max(0, r.points.length - 1);
    const x0 = new Float32Array(n), z0 = new Float32Array(n), x1 = new Float32Array(n), z1 = new Float32Array(n);
    const half = new Float32Array(n);
    const rank = new Uint8Array(n);
    const p = { x: 0, z: 0 };
    let k = 0;
    const rx: number[] = [], rz: number[] = [], sx: number[] = [], sz: number[] = [];
    for (const r of rivers) {
      if (r.lake) continue;
      const wn = Math.min(1, Math.max(0, r.width / 2));
      // same width model as the river ribbons (rankKm), half of it
      const h = 0.5 * 6 * Math.pow(0.78, r.rank) * (0.75 + 0.5 * wn);
      // the water layer's corner-relaxed centre line (its ribbons round the data's spikes by up to ~3 km)
      const pts = r.points;
      rx.length = 0;
      rz.length = 0;
      for (const q of pts) {
        project(q[0], q[1], p);
        rx.push(p.x);
        rz.push(p.z);
      }
      relaxRiverPath(rx, rz, rx.length, sx, sz);
      for (let i = 1; i < sx.length; i++) {
        if (Math.abs(sx[i] - sx[i - 1]) < HALF_W) {
          x0[k] = sx[i - 1]; z0[k] = sz[i - 1]; x1[k] = sx[i]; z1[k] = sz[i];
          half[k] = h;
          rank[k] = r.rank;
          k++;
        }
      }
    }
    // counting sort into bins (each segment goes into every bin its bbox ± 1 bin touches)
    const nb = this.nx * this.nz;
    const count = new Int32Array(nb + 1);
    const forEachBin = (s: number, f: (b: number) => void) => {
      const bx0 = Math.floor((Math.min(x0[s], x1[s]) + HALF_W) / BIN_KM) - 1;
      const bx1 = Math.floor((Math.max(x0[s], x1[s]) + HALF_W) / BIN_KM) + 1;
      const bz0 = Math.max(0, Math.floor((Math.min(z0[s], z1[s]) - Z_NORTH) / BIN_KM) - 1);
      const bz1 = Math.min(this.nz - 1, Math.floor((Math.max(z0[s], z1[s]) - Z_NORTH) / BIN_KM) + 1);
      for (let bz = bz0; bz <= bz1; bz++)
        for (let bx = bx0; bx <= bx1; bx++) f(bz * this.nx + (((bx % this.nx) + this.nx) % this.nx));
    };
    for (let s = 0; s < k; s++) forEachBin(s, (b) => count[b + 1]++);
    for (let b = 0; b < nb; b++) count[b + 1] += count[b];
    const fill = count.slice(0, nb);
    const segs = new Int32Array(count[nb]);
    for (let s = 0; s < k; s++) forEachBin(s, (b) => (segs[fill[b]++] = s));
    this.start = count;
    this.segs = segs;
    this.x0 = x0; this.z0 = z0; this.x1 = x1; this.z1 = z1;
    this.half = half;
    this.rank = rank;
  }

  /**
   * True if (x, z) lies within a river corridor: the ribbon's half width + `clearKm` (≤ MAX_CLEAR_KM),
   * counting only rivers of rank ≤ maxRank. x is canonical in [−W/2, W/2).
   */
  near(x: number, z: number, clearKm: number, maxRank: number): boolean {
    const bx = Math.floor((x + HALF_W) / BIN_KM);
    const bz = Math.floor((z - Z_NORTH) / BIN_KM);
    if (bz < 0 || bz >= this.nz) return false;
    const b = bz * this.nx + (((bx % this.nx) + this.nx) % this.nx);
    const s0 = this.start[b], s1 = this.start[b + 1];
    const c = Math.min(clearKm, MAX_CLEAR_KM);
    for (let i = s0; i < s1; i++) {
      const s = this.segs[i];
      if (this.rank[s] > maxRank) continue;
      const r = this.half[s] + c;
      let ax = this.x0[s], bxx = this.x1[s];
      // segment stored with unwrapped x near ±W/2: bring it next to the query point
      const mid = (ax + bxx) / 2;
      if (mid - x > HALF_W) { ax -= W; bxx -= W; } else if (x - mid > HALF_W) { ax += W; bxx += W; }
      const az = this.z0[s], bz2 = this.z1[s];
      const dx = bxx - ax, dz = bz2 - az;
      const l2 = dx * dx + dz * dz;
      let t = l2 > 0 ? ((x - ax) * dx + (z - az) * dz) / l2 : 0;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const ex = ax + dx * t - x, ez = az + dz * t - z;
      if (ex * ex + ez * ez < r * r) return true;
    }
    return false;
  }
}
