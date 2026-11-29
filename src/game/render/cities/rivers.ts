/**
 * River clearance for the town plans: buildings and fields stay off the river ribbons the water layer
 * draws (fixed width by rank, ~6 km for the great rivers). Lazy spatial hash of river segments in
 * scene km (1° buckets), built once on first use.
 */
import type { River } from "../core/contract";
import { project, W } from "../core/contract";

type Seg = [number, number, number, number, number];

export class RiverClearance {
  private grid: Map<number, Seg[]> | null = null;
  constructor(private rivers: River[]) {}

  private build(): Map<number, Seg[]> {
    const grid = new Map<number, Seg[]>();
    const a = { x: 0, z: 0 };
    const b = { x: 0, z: 0 };
    for (const r of this.rivers) {
      if (r.lake) continue;
      const wn = Math.min(1, Math.max(0, r.width / 2));
      const half = (6 * Math.pow(0.78, r.rank) * (0.75 + 0.5 * wn) * 1.12) / 2 + 0.3;
      for (let i = 1; i < r.points.length; i++) {
        const [lon0, lat0] = r.points[i - 1];
        const [lon1, lat1] = r.points[i];
        project(lon0, lat0, a);
        project(lon1, lat1, b);
        if (Math.abs(b.x - a.x) > W / 2) continue;
        const seg: Seg = [a.x, a.z, b.x, b.z, half];
        const lo0 = Math.floor(Math.min(lon0, lon1));
        const lo1 = Math.floor(Math.max(lon0, lon1));
        const la0 = Math.floor(Math.min(lat0, lat1));
        const la1 = Math.floor(Math.max(lat0, lat1));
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
    const out: Seg[] = [];
    const lo = Math.floor(lon);
    const la = Math.floor(lat);
    for (let i = -1; i <= 1; i++) {
      for (let j = -1; j <= 1; j++) {
        const arr = this.grid.get((lo + i + 360) * 1000 + (la + j + 100));
        if (arr) for (const s of arr) if (!out.includes(s)) out.push(s);
      }
    }
    return out;
  }

  /** True when the scene point (x, z) is outside every river ribbon in `segs` (margin km added). */
  static clear(segs: Seg[], x: number, z: number, margin: number): boolean {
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
      const r = s[4] + margin;
      if (ex * ex + ez * ez < r * r) return false;
    }
    return true;
  }
}
