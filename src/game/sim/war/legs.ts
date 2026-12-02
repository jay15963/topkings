/**
 * Route-plan legs placed where the crossing really is (view data of RoutePlan.segments; never read
 * by state code), owned by sim-war.
 *
 * The march integrator flags a ford / embark on the ≤ 12 km step that ENTERS a big-river / sea cell
 * of the 39 km grid, so the leg can sit up to a cell away from the river and the coast the map draws.
 * Here each such leg is re-centred (same length) on:
 * - ford: the route's crossing of the river's centre chain (segments joining the centres of 8-adjacent
 *   big-river cells: the rasterised river line, within ~½ cell of the drawn one);
 * - embark / landing: the zero of the bilinear coast distance (grid.coastKm, + inland), i.e. the
 *   coastline the grid was built from.
 * The vacated stretch takes the kind of the leg on that side. The render (render/armies/legs.ts)
 * then snaps the medallion onto the drawn river / coastline within its window, which now always
 * contains the crossing. Deterministic and cheap (only on plans, ~0.02 ms per leg).
 */
import { SIM_H, SIM_W, type RouteSegment, type RouteSegmentKind, type SimGrid } from "../types";
import { CK_BIG_RIVER } from "./path";

/** How far (km) from the integrator's leg a crossing is still taken as that leg's river / coast. */
const WINDOW_KM = 45;
const SAMPLE_KM = 1.5;
const DEG_X = SIM_W / 360;

/** Position (lon, lat) at km `k` of a polyline with cumulative km `pkm`. */
function at(px: readonly number[], py: readonly number[], pkm: readonly number[], k: number, out: { lon: number; lat: number }): void {
  let i = 0;
  const n = pkm.length;
  if (k <= 0) {
    out.lon = px[0];
    out.lat = py[0];
    return;
  }
  while (i < n - 2 && pkm[i + 1] < k) i++;
  const len = pkm[i + 1] - pkm[i];
  const t = len > 1e-9 ? Math.min(1, Math.max(0, (k - pkm[i]) / len)) : 0;
  out.lon = px[i] + (px[i + 1] - px[i]) * t;
  out.lat = py[i] + (py[i + 1] - py[i]) * t;
}

/** Bilinear coast distance (km, + inland) at (lon, lat). */
function coastAt(g: SimGrid, lon: number, lat: number): number {
  let fx = ((lon + 180) / 360) * SIM_W - 0.5;
  const fy = Math.min(SIM_H - 1.001, Math.max(0, ((90 - lat) / 180) * SIM_H - 0.5));
  fx = ((fx % SIM_W) + SIM_W) % SIM_W;
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const tx = fx - x0;
  const ty = fy - y0;
  const x1 = x0 + 1 === SIM_W ? 0 : x0 + 1;
  const ck = g.coastKm;
  const a = ck[y0 * SIM_W + x0];
  const b = ck[y0 * SIM_W + x1];
  const c = ck[(y0 + 1) * SIM_W + x0];
  const d = ck[(y0 + 1) * SIM_W + x1];
  return (a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + d * tx) * ty;
}

/** Parameter t on AB where AB crosses CD (planar), or −1. */
function cross(ax: number, ay: number, bx: number, by: number, cx: number, cy: number, dx: number, dy: number): number {
  const rx = bx - ax;
  const ry = by - ay;
  const sx = dx - cx;
  const sy = dy - cy;
  const den = rx * sy - ry * sx;
  if (Math.abs(den) < 1e-12) return -1;
  const qx = cx - ax;
  const qy = cy - ay;
  const t = (qx * sy - qy * sx) / den;
  const u = (qx * ry - qy * rx) / den;
  return t >= 0 && t <= 1 && u >= 0 && u <= 1 ? t : -1;
}

/**
 * km (on the step A→B, given as fractional grid coords, x unwrapped) where it crosses the river
 * centre chain, or −1.
 */
function riverCross(ck: Uint8Array, ax: number, ay: number, bx: number, by: number): number {
  const cxm = Math.floor((ax + bx) / 2);
  const cym = Math.floor((ay + by) / 2);
  let best = -1;
  for (let dy = -2; dy <= 2; dy++) {
    const y = cym + dy;
    if (y < 0 || y >= SIM_H - 1) continue;
    for (let dx = -2; dx <= 2; dx++) {
      const xu = cxm + dx;
      const x = ((xu % SIM_W) + SIM_W) % SIM_W;
      const c = y * SIM_W + x;
      if (!(ck[c] & CK_BIG_RIVER)) continue;
      // edges to E, S, SE, SW (each chain edge once); a diagonal only where no 4-path closes it
      for (let e = 0; e < 4; e++) {
        const ex = e === 0 ? 1 : e === 1 ? 0 : e === 2 ? 1 : -1;
        const ey = e === 0 ? 0 : 1;
        const nx = (((x + ex) % SIM_W) + SIM_W) % SIM_W;
        const n = (y + ey) * SIM_W + nx;
        if (!(ck[n] & CK_BIG_RIVER)) continue;
        if (ex !== 0 && ey !== 0) {
          const l1 = y * SIM_W + nx;
          const l2 = (y + ey) * SIM_W + x;
          if (ck[l1] & CK_BIG_RIVER || ck[l2] & CK_BIG_RIVER) continue;
        }
        const t = cross(ax, ay, bx, by, xu + 0.5, y + 0.5, xu + ex + 0.5, y + ey + 0.5);
        if (t >= 0 && (best < 0 || t < best)) best = t;
      }
    }
  }
  return best;
}

/** Paint [a, b) with `kind` over an ordered, gap-free segment list (splits what it overlaps). */
function paint(segs: RouteSegment[], a: number, b: number, kind: RouteSegmentKind): RouteSegment[] {
  const out: RouteSegment[] = [];
  let placed = false;
  for (const s of segs) {
    if (s.toKm <= a || s.fromKm >= b) {
      if (!placed && s.fromKm >= b) {
        out.push({ fromKm: a, toKm: b, kind });
        placed = true;
      }
      out.push(s);
      continue;
    }
    if (s.fromKm < a) out.push({ fromKm: s.fromKm, toKm: a, kind: s.kind });
    if (!placed) {
      out.push({ fromKm: a, toKm: b, kind });
      placed = true;
    }
    if (s.toKm > b) out.push({ fromKm: b, toKm: s.toKm, kind: s.kind });
  }
  if (!placed) out.push({ fromKm: a, toKm: b, kind });
  // merge neighbours of the same kind
  const m: RouteSegment[] = [];
  for (const s of out) {
    if (s.toKm - s.fromKm <= 1e-9) continue;
    const top = m.length ? m[m.length - 1] : null;
    if (top && top.kind === s.kind && Math.abs(top.toKm - s.fromKm) < 1e-6) top.toKm = s.toKm;
    else m.push({ fromKm: s.fromKm, toKm: s.toKm, kind: s.kind });
  }
  return m;
}

/**
 * Re-centre the ford / embark legs of a plan's segments on the real crossings (returns a new list;
 * legs with no crossing in the window stay where the integrator put them).
 */
export function placeCrossingLegs(segs: RouteSegment[], px: readonly number[], py: readonly number[], pkm: readonly number[], grid: SimGrid, ck: Uint8Array): RouteSegment[] {
  let any = false;
  for (const s of segs) if (s.kind === "ford" || s.kind === "embark") any = true;
  if (!any || pkm.length < 2) return segs;
  const total = pkm[pkm.length - 1];
  const pa = { lon: 0, lat: 0 };
  const pb = { lon: 0, lat: 0 };
  const moves: { from: number; to: number; c: number; kind: RouteSegmentKind; prev: RouteSegmentKind; next: RouteSegmentKind }[] = [];
  for (let i = 0; i < segs.length; i++) {
    const sg = segs[i];
    if (sg.kind !== "ford" && sg.kind !== "embark") continue;
    const mid = (sg.fromKm + sg.toKm) / 2;
    const k0 = Math.max(0, sg.fromKm - WINDOW_KM);
    const k1 = Math.min(total, sg.toKm + WINDOW_KM);
    let best = -1;
    at(px, py, pkm, k0, pa);
    let va = sg.kind === "embark" ? coastAt(grid, pa.lon, pa.lat) : 0;
    for (let k = k0; k < k1 - 1e-9; ) {
      const kk = Math.min(k1, k + SAMPLE_KM);
      at(px, py, pkm, kk, pb);
      let c = -1;
      if (sg.kind === "embark") {
        const vb = coastAt(grid, pb.lon, pb.lat);
        if (va > 0 !== vb > 0 && va !== vb) c = k + ((kk - k) * va) / (va - vb);
        va = vb;
      } else {
        const ax = ((pa.lon + 180) / 360) * SIM_W;
        const ay = ((90 - pa.lat) / 180) * SIM_H;
        const bx = ax + (pb.lon - pa.lon) * DEG_X;
        const by = ((90 - pb.lat) / 180) * SIM_H;
        const t = riverCross(ck, ax, ay, bx, by);
        if (t >= 0) c = k + (kk - k) * t;
      }
      if (c >= 0 && (best < 0 || Math.abs(c - mid) < Math.abs(best - mid))) best = c;
      pa.lon = pb.lon;
      pa.lat = pb.lat;
      k = kk;
    }
    if (best < 0) continue;
    const prev = i > 0 ? segs[i - 1].kind : "march";
    const next = i + 1 < segs.length ? segs[i + 1].kind : "march";
    moves.push({ from: sg.fromKm, to: sg.toKm, c: best, kind: sg.kind, prev, next });
  }
  if (!moves.length) return segs;
  let out = segs;
  for (const mv of moves) {
    const h = Math.max(1.5, (mv.to - mv.from) / 2);
    const a = Math.max(0, mv.c - h);
    const b = Math.min(total, mv.c + h);
    // vacate the old leg with the kind of its side, then place the leg on the crossing
    const side = (k: RouteSegmentKind) => (k === "ford" || k === "embark" ? "march" : k);
    const midOld = (mv.from + mv.to) / 2;
    out = paint(out, mv.from, mv.to, side(mv.c > midOld ? mv.prev : mv.next));
    out = paint(out, a, b, mv.kind);
  }
  return out;
}

