/**
 * Render-only route curve (docs/M2-SPEC.md §2.4 "render draws a Catmull-Rom spline through points"):
 * the sim's string-pulled waypoints, projected to scene km (lon unwrapped along the path, so x is
 * continuous across ±180°), and a non-uniform Catmull-Rom (Hermite with chord-weighted tangents: no
 * loops or overshoot on uneven legs) parameterised by the sim's own km per waypoint. A unit at
 * `routeKm` sits on the curve at that km, so the sim's straight legs and the drawn curve agree on
 * every waypoint.
 */
import { project } from "../core/contract";
import type { RoutePlan } from "../../sim/types";

export interface CurvePoint {
  x: number;
  z: number;
  /** Unit tangent (scene xz). */
  dx: number;
  dz: number;
}

const XZ = { x: 0, z: 0 };

export class RouteCurve {
  readonly n: number;
  readonly xs: Float64Array;
  readonly zs: Float64Array;
  readonly km: Float64Array;
  readonly totalKm: number;
  constructor(readonly plan: RoutePlan) {
    const pts = plan.points;
    this.n = pts.length;
    this.xs = new Float64Array(this.n);
    this.zs = new Float64Array(this.n);
    this.km = new Float64Array(this.n);
    for (let i = 0; i < this.n; i++) {
      project(pts[i][0], pts[i][1], XZ);
      this.xs[i] = XZ.x;
      this.zs[i] = XZ.z;
      this.km[i] = plan.pointKm[i] ?? (i === 0 ? 0 : this.km[i - 1] + Math.hypot(XZ.x - this.xs[i - 1], XZ.z - this.zs[i - 1]));
    }
    // guard against a non-increasing km list
    for (let i = 1; i < this.n; i++) if (this.km[i] <= this.km[i - 1]) this.km[i] = this.km[i - 1] + 1e-3;
    this.totalKm = this.n > 0 ? Math.max(plan.totalKm || 0, this.km[this.n - 1]) : 0;
  }

  /** Index of the leg containing km (0..n−2). */
  leg(km: number): number {
    const n = this.n;
    if (n < 2) return 0;
    let lo = 0;
    let hi = n - 2;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.km[mid] <= km) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }

  /** km of the first waypoint strictly after km (the route end if none). */
  nextWaypointKm(km: number): number {
    if (this.n < 2) return 0;
    const i = this.leg(km);
    return this.km[Math.min(this.n - 1, i + 1)];
  }

  at(km: number, out: CurvePoint): CurvePoint {
    const n = this.n;
    if (n === 0) {
      out.x = out.z = 0;
      out.dx = 0;
      out.dz = -1;
      return out;
    }
    if (n === 1) {
      out.x = this.xs[0];
      out.z = this.zs[0];
      out.dx = 0;
      out.dz = -1;
      return out;
    }
    const k = Math.max(this.km[0], Math.min(this.km[n - 1], km));
    const i = this.leg(k);
    const xs = this.xs;
    const zs = this.zs;
    const i0 = Math.max(0, i - 1);
    const i3 = Math.min(n - 1, i + 2);
    const x1 = xs[i], z1 = zs[i], x2 = xs[i + 1], z2 = zs[i + 1];
    const d12 = Math.hypot(x2 - x1, z2 - z1) || 1e-6;
    // chord-weighted tangents (scaled to the leg length)
    let m1x: number, m1z: number, m2x: number, m2z: number;
    if (i0 === i) {
      m1x = x2 - x1;
      m1z = z2 - z1;
    } else {
      const d01 = Math.hypot(x1 - xs[i0], z1 - zs[i0]) || 1e-6;
      const s = d12 / (d01 + d12);
      m1x = (x2 - xs[i0]) * s;
      m1z = (z2 - zs[i0]) * s;
    }
    if (i3 === i + 1) {
      m2x = x2 - x1;
      m2z = z2 - z1;
    } else {
      const d23 = Math.hypot(xs[i3] - x2, zs[i3] - z2) || 1e-6;
      const s = d12 / (d12 + d23);
      m2x = (xs[i3] - x1) * s;
      m2z = (zs[i3] - z1) * s;
    }
    const t = (k - this.km[i]) / Math.max(1e-6, this.km[i + 1] - this.km[i]);
    const t2 = t * t;
    const t3 = t2 * t;
    const h00 = 2 * t3 - 3 * t2 + 1;
    const h10 = t3 - 2 * t2 + t;
    const h01 = -2 * t3 + 3 * t2;
    const h11 = t3 - t2;
    out.x = h00 * x1 + h10 * m1x + h01 * x2 + h11 * m2x;
    out.z = h00 * z1 + h10 * m1z + h01 * z2 + h11 * m2z;
    const g00 = 6 * t2 - 6 * t;
    const g10 = 3 * t2 - 4 * t + 1;
    const g01 = -6 * t2 + 6 * t;
    const g11 = 3 * t2 - 2 * t;
    let dx = g00 * x1 + g10 * m1x + g01 * x2 + g11 * m2x;
    let dz = g00 * z1 + g10 * m1z + g01 * z2 + g11 * m2z;
    const l = Math.hypot(dx, dz);
    if (l < 1e-9) {
      dx = x2 - x1;
      dz = z2 - z1;
    }
    const l2 = Math.hypot(dx, dz) || 1;
    out.dx = dx / l2;
    out.dz = dz / l2;
    return out;
  }
}
