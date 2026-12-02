/**
 * Route legs as drawn (render-only). The sim marks a ford / embark leg on the 12 km step that enters
 * a big-river or sea cell of its coarse grid, so the leg can sit several km before or after the river
 * ribbon and the coastline the terrain and water layers actually draw. Here each ford leg is
 * re-centred on the drawn curve's crossing of the drawn (smoothed) river centre line, and each
 * embark / landing leg on its crossing of the drawn ocean coastline (coastDistKm = 0). The leg keeps
 * its length; the stretch it vacated takes the colour of the leg on that side. The sim plan is never
 * changed (ETA, waits and determinism are the sim's); only the ribbon colours and medallions move.
 */
import type { River, WorldAssets } from "../core/contract";
import { project, unproject, W } from "../core/contract";
import type { RoutePlan, RouteSegment, RouteSegmentKind } from "../../sim/types";
import { riverSmoothing, smoothRiverPath } from "../water/riverWidth";
import type { RouteCurve, CurvePoint } from "./curve";

/** How far (km) from the sim's leg a drawn crossing is still taken as that leg's river / coast. */
const SNAP_WINDOW_KM = 30;
/** Sampling step along the route when looking for the crossing, km. */
const SAMPLE_KM = 0.5;
/** A drawn leg is at least this long (km), so the colour reads next to its medallion. */
const MIN_LEG_KM = 3;
/** With no drawn crossing, the medallion goes to the route's closest approach to a drawn river within this, km. */
const NEAR_RIVER_KM = 25;

export interface DisplayLegs {
  /** The sim's segments, with the stretches a moved leg vacated recoloured. */
  base: RouteSegment[];
  /** Moved ford / embark legs and their vacated stretches: checked before `base`. */
  over: RouteSegment[];
  /** Medallion km of each moved (or unmoved) ford / embark leg, in plan order. */
  marks: { km: number; kind: RouteSegmentKind }[];
}

interface RiverPath {
  rank: number;
  xs: number[];
  zs: number[];
}

export class LegSnapper {
  /** River index per 1° bucket (lazy). */
  private buckets: Map<number, number[]> | null = null;
  /** Smoothed scene-km centre lines, per river index (lazy). */
  private smoothed = new Map<number, RiverPath | null>();
  private cache = new WeakMap<RoutePlan, DisplayLegs>();
  private cp: CurvePoint = { x: 0, z: 0, dx: 0, dz: 0 };
  /** Every coast crossing the last coastCrossing search found (km). */
  private crossings: number[] = [];
  private ll = { lon: 0, lat: 0 };

  constructor(private assets: WorldAssets) {}

  legs(plan: RoutePlan, curve: RouteCurve): DisplayLegs {
    let d = this.cache.get(plan);
    if (!d) {
      d = this.compute(plan, curve);
      this.cache.set(plan, d);
    }
    return d;
  }

  private compute(plan: RoutePlan, curve: RouteCurve): DisplayLegs {
    const segs = plan.segments;
    const base = segs.map((s) => ({ ...s }));
    const over: RouteSegment[] = [];
    const marks: { km: number; kind: RouteSegmentKind }[] = [];
    const total = curve.totalKm;
    for (let i = 0; i < segs.length; i++) {
      const sg = segs[i];
      if (sg.kind !== "ford" && sg.kind !== "embark") continue;
      const mid = (sg.fromKm + sg.toKm) / 2;
      let s: number | null = null;
      try {
        s = sg.kind === "ford" ? this.riverCrossing(curve, sg, total) : this.coastCrossing(curve, sg, total);
      } catch {
        s = null;
      }
      if (s === null) {
        marks.push({ km: mid, kind: sg.kind });
        continue;
      }
      const h = Math.max(MIN_LEG_KM, sg.toKm - sg.fromKm) / 2;
      const a = Math.max(0, s - h);
      const b = Math.min(total, s + h);
      over.push({ fromKm: a, toKm: b, kind: sg.kind });
      if (sg.kind === "embark") {
        // around the drawn coastline: the water side reads as sea, the land side as march (the sim's
        // coarse cells put its sea / embark legs up to a cell off the drawn shore)
        const waterAfter = this.coastAt(curve, Math.min(total, b + 0.5)) < 0;
        const land: [number, number] = waterAfter ? [this.lastCrossing(s, -1, Math.max(0, s - SNAP_WINDOW_KM)), a] : [b, this.lastCrossing(s, 1, Math.min(total, s + SNAP_WINDOW_KM))];
        const water: [number, number] = waterAfter ? [b, this.lastCrossing(s, 1, Math.min(total, s + SNAP_WINDOW_KM))] : [this.lastCrossing(s, -1, Math.max(0, s - SNAP_WINDOW_KM)), a];
        for (const bs of segs) {
          const l0 = Math.max(bs.fromKm, land[0]);
          const l1 = Math.min(bs.toKm, land[1]);
          if (l1 > l0 && (bs.kind === "sea" || bs.kind === "embark")) over.push({ fromKm: l0, toKm: l1, kind: "march" });
          const w0 = Math.max(bs.fromKm, water[0]);
          const w1 = Math.min(bs.toKm, water[1]);
          if (w1 > w0 && bs.kind !== "sea") over.push({ fromKm: w0, toKm: w1, kind: "sea" });
        }
        marks.push({ km: s, kind: sg.kind });
        continue;
      }
      // the vacated stretch takes the colour of the leg on its side
      if (s > mid) {
        const prev = i > 0 ? segs[i - 1].kind : "march";
        if (a > sg.fromKm) over.push({ fromKm: sg.fromKm, toKm: a, kind: prev === "ford" || prev === "embark" ? "march" : prev });
      } else {
        const next = i + 1 < segs.length ? segs[i + 1].kind : "march";
        if (sg.toKm > b) over.push({ fromKm: b, toKm: sg.toKm, kind: next === "ford" || next === "embark" ? "march" : next });
      }
      marks.push({ km: s, kind: sg.kind });
    }
    return { base, over, marks };
  }

  /** Signed coast distance (km, + inland) under the curve at km. */
  private coastAt(curve: RouteCurve, k: number): number {
    curve.at(k, this.cp);
    unproject(this.cp.x, this.cp.z, this.ll);
    return this.assets.coastDistKm(this.ll.lon, this.ll.lat);
  }

  /** The next coast crossing after (dir 1) / before (dir −1) km s found by the last search, else `bound`. */
  private lastCrossing(s: number, dir: number, bound: number): number {
    let out = bound;
    for (const c of this.crossings) {
      if (dir > 0 && c > s + 1e-6 && c < out) out = c;
      if (dir < 0 && c < s - 1e-6 && c > out) out = c;
    }
    return out;
  }

  /** km on the curve where it crosses the drawn ocean coastline, nearest the leg (null = none). */
  private coastCrossing(curve: RouteCurve, sg: RouteSegment, total: number): number | null {
    const mid = (sg.fromKm + sg.toKm) / 2;
    const k0 = Math.max(0, sg.fromKm - SNAP_WINDOW_KM);
    const k1 = Math.min(total, sg.toKm + SNAP_WINDOW_KM);
    const f = (k: number) => {
      curve.at(k, this.cp);
      unproject(this.cp.x, this.cp.z, this.ll);
      return this.assets.coastDistKm(this.ll.lon, this.ll.lat);
    };
    let best: number | null = null;
    this.crossings.length = 0;
    let pk = k0;
    let pv = f(k0);
    for (let k = k0 + SAMPLE_KM; pk < k1; k += SAMPLE_KM) {
      const kk = Math.min(k, k1);
      const v = f(kk);
      if ((pv > 0) !== (v > 0)) {
        // bisect the sign change
        let lo = pk;
        let hi = kk;
        const sLo = pv > 0;
        for (let it = 0; it < 10; it++) {
          const m = (lo + hi) / 2;
          if (f(m) > 0 === sLo) lo = m;
          else hi = m;
        }
        const c = (lo + hi) / 2;
        this.crossings.push(c);
        if (best === null || Math.abs(c - mid) < Math.abs(best - mid)) best = c;
      }
      pk = kk;
      pv = v;
    }
    return best;
  }

  /** km on the curve where it crosses a drawn river centre line, nearest the leg (null = none). */
  private riverCrossing(curve: RouteCurve, sg: RouteSegment, total: number): number | null {
    const mid = (sg.fromKm + sg.toKm) / 2;
    const k0 = Math.max(0, sg.fromKm - SNAP_WINDOW_KM);
    const k1 = Math.min(total, sg.toKm + SNAP_WINDOW_KM);
    // route polyline in the window
    const ks: number[] = [];
    const xs: number[] = [];
    const zs: number[] = [];
    for (let k = k0; ; k += SAMPLE_KM) {
      const kk = Math.min(k, k1);
      curve.at(kk, this.cp);
      ks.push(kk);
      xs.push(this.cp.x);
      zs.push(this.cp.z);
      if (kk >= k1) break;
    }
    // rivers near the window
    curve.at(mid, this.cp);
    unproject(this.cp.x, this.cp.z, this.ll);
    const rivers = this.riversNear(this.ll.lon, this.ll.lat);
    const refX = this.cp.x;
    let best: number | null = null;
    let bestRank = 99;
    let nearD = Infinity;
    let nearK = mid;
    for (const ri of rivers) {
      const rp = this.river(ri);
      if (!rp) continue;
      for (let j = 1; j < rp.xs.length; j++) {
        // bring the river segment next to the route (x wraps at ±W/2)
        const sh = W * Math.round((refX - rp.xs[j - 1]) / W);
        const ax = rp.xs[j - 1] + sh;
        const az = rp.zs[j - 1];
        const bx = rp.xs[j] + sh;
        const bz = rp.zs[j];
        if (Math.abs(bx - ax) > W / 2) continue;
        for (let i = 1; i < ks.length; i++) {
          const t = segX(xs[i - 1], zs[i - 1], xs[i], zs[i], ax, az, bx, bz);
          if (t < 0) continue;
          const c = ks[i - 1] + (ks[i] - ks[i - 1]) * t;
          // the largest river wins (a ford is a big river), then the one nearest the sim's leg
          const better = best === null || rp.rank < bestRank - 1 || (rp.rank <= bestRank + 1 && Math.abs(c - mid) < Math.abs(best - mid));
          if (better) {
            best = c;
            bestRank = Math.min(bestRank, rp.rank);
          }
        }
        // closest approach (fallback when the drawn river ends short of the route, e.g. at a mouth
        // the coarse sim cell still counts as river)
        if (best === null) {
          for (let i = 0; i < ks.length; i++) {
            const d = segDist(xs[i], zs[i], ax, az, bx, bz);
            if (d < nearD) {
              nearD = d;
              nearK = ks[i];
            }
          }
        }
      }
    }
    if (best === null && nearD <= NEAR_RIVER_KM) return nearK;
    return best;
  }

  private riversNear(lon: number, lat: number): number[] {
    if (!this.buckets) this.buckets = this.buildBuckets(this.assets.rivers);
    const out = new Set<number>();
    const lo = Math.floor(lon);
    const la = Math.floor(lat);
    for (let i = -1; i <= 1; i++) {
      for (let j = -1; j <= 1; j++) {
        const arr = this.buckets.get(bucketKey(lo + i, la + j));
        if (arr) for (const r of arr) out.add(r);
      }
    }
    return [...out];
  }

  private buildBuckets(rivers: readonly River[]): Map<number, number[]> {
    const m = new Map<number, number[]>();
    for (let r = 0; r < rivers.length; r++) {
      const rv = rivers[r];
      if (rv.lake) continue;
      const seen = new Set<number>();
      for (const [lon, lat] of rv.points) {
        const k = bucketKey(Math.floor(lon), Math.floor(lat));
        if (seen.has(k)) continue;
        seen.add(k);
        let arr = m.get(k);
        if (!arr) m.set(k, (arr = []));
        arr.push(r);
      }
    }
    return m;
  }

  private river(i: number): RiverPath | null {
    let rp = this.smoothed.get(i);
    if (rp !== undefined) return rp;
    const r = this.assets.rivers[i];
    const rx: number[] = [];
    const rz: number[] = [];
    const p = { x: 0, z: 0 };
    for (const [lon, lat] of r.points) {
      project(lon, lat, p);
      const k = rx.length;
      if (k > 0 && Math.hypot(p.x - rx[k - 1], p.z - rz[k - 1]) < 1e-3) continue;
      rx.push(p.x);
      rz.push(p.z);
    }
    if (rx.length < 2) rp = null;
    else {
      const [stepKm, maxSub] = riverSmoothing(r.rank);
      const xs: number[] = [];
      const zs: number[] = [];
      smoothRiverPath(rx, rz, rx.length, stepKm, maxSub, xs, zs);
      rp = { rank: r.rank, xs, zs };
    }
    this.smoothed.set(i, rp);
    return rp;
  }
}

function bucketKey(lo: number, la: number): number {
  const l = ((((lo + 180) % 360) + 360) % 360) - 180;
  return (l + 360) * 1000 + (la + 100);
}

/** Parameter t ∈ [0,1] on p0→p1 where it crosses a0→a1, or −1. */
function segX(p0x: number, p0z: number, p1x: number, p1z: number, a0x: number, a0z: number, a1x: number, a1z: number): number {
  const rx = p1x - p0x;
  const rz = p1z - p0z;
  const sx = a1x - a0x;
  const sz = a1z - a0z;
  const den = rx * sz - rz * sx;
  if (Math.abs(den) < 1e-12) return -1;
  const qx = a0x - p0x;
  const qz = a0z - p0z;
  const t = (qx * sz - qz * sx) / den;
  const u = (qx * rz - qz * rx) / den;
  if (t < 0 || t > 1 || u < 0 || u > 1) return -1;
  return t;
}

/** Distance from p to segment a→b (scene km). */
function segDist(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const sx = bx - ax;
  const sz = bz - az;
  const l2 = sx * sx + sz * sz;
  const t = l2 > 1e-12 ? Math.max(0, Math.min(1, ((px - ax) * sx + (pz - az) * sz) / l2)) : 0;
  return Math.hypot(px - ax - sx * t, pz - az - sz * t);
}
