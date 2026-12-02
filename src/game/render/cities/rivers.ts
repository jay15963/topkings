/**
 * River clearance for the town plans: buildings and fields stay off the river ribbons the water layer
 * draws. Mirrors the water owner's width model (water/riverWidth.ts): the ribbon follows the smoothed
 * centre line (`smoothRiverPath`) with a fixed bed width by rank up close, and narrows to a canal lined
 * with stone quays inside a town core (`cityClearRadiusKm`). Lazy spatial hash of river segments in
 * scene km (1° buckets), built once on first use.
 */
import type { River } from "../core/contract";
import { project, unproject, W } from "../core/contract";
import { RIVER_CANAL_HALF_KM, RIVER_QUAY_KM, riverBedHalfKm, riverHalfWidthKm, riverSmoothing, smoothRiverPath } from "../water/riverWidth";

/**
 * [x0, z0, x1, z1, bed half-width km, drawn half-width at the closest zoom (50–80 km view),
 *  drawn half-width at the near Campanha (~150 km view on a phone: small rivers are drawn wider than
 *  their bed there, at a minimum px stroke)]
 */
type Seg = [number, number, number, number, number, number, number];

/** Which half-width `clear` tests: the bed, as drawn up close, as drawn at ~150 km. */
export const RIVER_BED = 4;
export const RIVER_NEAR = 5;
export const RIVER_FAR = 6;

/** Half-width (km) of the quayed canal a river becomes inside a town core (keep buildings behind it). */
export const CANAL_CLEAR_KM = RIVER_CANAL_HALF_KM + RIVER_QUAY_KM;

/** Segments sorted by distance from an anchor (see RiverClearance.local). */
export interface LocalSegs {
  segs: Seg[];
  dist: Float64Array;
  ax: number;
  az: number;
  /** Widest half-width of any kind in the set (km). */
  maxR: number;
}

/** Distance (km) from (x, z) to segment s, on the wrap copy nearest the segment's start. */
function segDist(s: Seg, x: number, z: number): number {
  let px = x;
  px += W * Math.round((s[0] - px) / W);
  const dx = s[2] - s[0];
  const dz = s[3] - s[1];
  const l2 = dx * dx + dz * dz;
  let t = l2 > 0 ? ((px - s[0]) * dx + (z - s[1]) * dz) / l2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return Math.hypot(s[0] + dx * t - px, s[1] + dz * t - z);
}

export class RiverClearance {
  private grid: Map<number, Seg[]> | null = null;
  constructor(private rivers: River[]) {}

  private build(): Map<number, Seg[]> {
    const grid = new Map<number, Seg[]>();
    const p = { x: 0, z: 0 };
    const ll = { lon: 0, lat: 0 };
    const rx: number[] = [];
    const rz: number[] = [];
    const sx: number[] = [];
    const sz: number[] = [];
    for (const r of this.rivers) {
      if (r.lake) continue;
      const half = riverBedHalfKm(r.rank, r.width);
      const near = Math.max(half, riverHalfWidthKm(r.rank, r.width, 80, 80 / 844));
      const far = Math.max(near, riverHalfWidthKm(r.rank, r.width, 150, 150 / 844));
      rx.length = 0;
      rz.length = 0;
      for (const [lon, lat] of r.points) {
        project(lon, lat, p);
        const k = rx.length;
        if (k > 0 && Math.hypot(p.x - rx[k - 1], p.z - rz[k - 1]) < 1e-3) continue;
        rx.push(p.x);
        rz.push(p.z);
      }
      if (rx.length < 2) continue;
      const [stepKm, maxSub] = riverSmoothing(r.rank);
      smoothRiverPath(rx, rz, rx.length, stepKm, maxSub, sx, sz);
      for (let i = 1; i < sx.length; i++) {
        const ax = sx[i - 1];
        const az = sz[i - 1];
        const bx = sx[i];
        const bz = sz[i];
        if (Math.abs(bx - ax) > W / 2) continue;
        const seg: Seg = [ax, az, bx, bz, half, near, far];
        unproject(ax, az, ll);
        const lon0 = ll.lon;
        const lat0 = ll.lat;
        unproject(bx, bz, ll);
        const lo0 = Math.floor(Math.min(lon0, ll.lon));
        const lo1 = Math.floor(Math.max(lon0, ll.lon));
        const la0 = Math.floor(Math.min(lat0, ll.lat));
        const la1 = Math.floor(Math.max(lat0, ll.lat));
        if (lo1 - lo0 > 4) continue;
        for (let lo = lo0; lo <= lo1; lo++) {
          for (let la = la0; la <= la1; la++) {
            const k = (lo + 360) * 1000 + (la + 100);
            let arr = grid.get(k);
            if (!arr) grid.set(k, (arr = []));
            arr.push(seg);
          }
        }
      }
    }
    return grid;
  }

  /** Segments near a lon/lat (±1° buckets) — call once per town, then test points with `clear`. */
  near(lon: number, lat: number): Seg[] {
    if (!this.grid) this.grid = this.build();
    const out = new Set<Seg>();
    const lo = Math.floor(lon);
    const la = Math.floor(lat);
    for (let i = -1; i <= 1; i++) {
      for (let j = -1; j <= 1; j++) {
        const arr = this.grid.get((((lo + i + 540) % 360) - 180 + 360) * 1000 + (la + j + 100));
        if (arr) for (const s of arr) out.add(s);
      }
    }
    return [...out];
  }

  /**
   * The segments of `segs` sorted by distance from an anchor (a town), for many `clearLocal` tests
   * around it: a town plan tests thousands of points, and scanning every segment of the ±1° buckets
   * for each one cost seconds when a zoom revealed a few dozen towns at once.
   */
  static local(segs: Seg[], ax: number, az: number): LocalSegs {
    const n = segs.length;
    const d = new Float64Array(n);
    const order = new Array<number>(n);
    let maxR = 0;
    for (let i = 0; i < n; i++) {
      const s = segs[i];
      d[i] = segDist(s, ax, az);
      order[i] = i;
      maxR = Math.max(maxR, s[4], s[5], s[6]);
    }
    order.sort((p, q) => d[p] - d[q]);
    const sorted = order.map((i) => segs[i]);
    const dist = Float64Array.from(order, (i) => d[i]);
    return { segs: sorted, dist, ax, az, maxR };
  }

  /**
   * Same answer as `clear(segs, …)` for the `local` set: segments are visited nearest-first and the scan
   * stops once a segment is farther from the anchor than the query point's own distance plus the widest
   * ribbon (triangle inequality: none beyond can reach the point).
   */
  static clearLocal(loc: LocalSegs, x: number, z: number, margin: number, halfKm?: number, which = RIVER_BED): boolean {
    const segs = loc.segs;
    const dist = loc.dist;
    let qx = x - loc.ax;
    qx -= W * Math.round(qx / W);
    const q = Math.hypot(qx, z - loc.az);
    const reach = q + (halfKm ?? loc.maxR) + margin;
    for (let i = 0; i < segs.length; i++) {
      if (dist[i] > reach) break;
      const s = segs[i];
      let px = x;
      px += W * Math.round((s[0] - px) / W);
      const dx = s[2] - s[0];
      const dz = s[3] - s[1];
      const l2 = dx * dx + dz * dz;
      let t = l2 > 0 ? ((px - s[0]) * dx + (z - s[1]) * dz) / l2 : 0;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const ex = s[0] + dx * t - px;
      const ez = s[1] + dz * t - z;
      const r = (halfKm ?? s[which]) + margin;
      if (ex * ex + ez * ez < r * r) return false;
    }
    return true;
  }

  /**
   * True when the scene point (x, z) is outside every river ribbon in `segs`. `halfKm` overrides the
   * half-width, else `which` picks it (RIVER_BED / RIVER_NEAR / RIVER_FAR); `margin` km is added.
   */
  static clear(segs: Seg[], x: number, z: number, margin: number, halfKm?: number, which = RIVER_BED): boolean {
    for (const s of segs) {
      let px = x;
      px += W * Math.round((s[0] - px) / W);
      const dx = s[2] - s[0];
      const dz = s[3] - s[1];
      const l2 = dx * dx + dz * dz;
      let t = l2 > 0 ? ((px - s[0]) * dx + (z - s[1]) * dz) / l2 : 0;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const ex = s[0] + dx * t - px;
      const ez = s[1] + dz * t - z;
      const r = (halfKm ?? s[which]) + margin;
      if (ex * ex + ez * ez < r * r) return false;
    }
    return true;
  }
}
