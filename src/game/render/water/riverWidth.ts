/**
 * River width model (water owner) — pure functions, no three.js. The GLSL twin is RIVER_WIDTH_GLSL in
 * riverShaders.ts; keep both in sync.
 *
 * Up close every river has a FIXED width in km by rank (great rivers ~3 km, brooks ~100 m), like the
 * towns it flows past; farther out a minimum stroke in CSS px takes over so the network stays legible
 * at the Atlas and Campanha. Where its centre line runs through a settlement's core footprint
 * (`townCoreKm` / cities' `cityClearRadiusKm`) EVERY river becomes RIVER_CANAL_HALF_KM of water lined by
 * RIVER_QUAY_KM of stone quay: a wider one narrows to it, easing back to its full bed over
 * ≥ RIVER_EASE_MIN_KM outside the core; a brook is dug out to it inside 0.9 × the core radius
 * (riverTownHalfKm), so no river washes over a town or wanders through it as a thin line; the town
 * bridges the canal. Only
 * settlements that hold their own cell of the settlement clearance mask count (core/settleClear.ts).
 *
 * For the cities owner: keep buildings out of `riverBedHalfKm(rank, weight)` around the river centre
 * line outside town cores, and out of RIVER_CANAL_HALF_KM + RIVER_QUAY_KM inside them. The centre line is the smoothed path from
 * `smoothRiverPath` (resample the projected polyline with riverSmoothing(rank), like the water layer);
 * it stays within ~1 km of the raw polyline on ordinary bends and ≤ 3.3 km at hairpin spikes of the data
 * (relaxRiverPath, RIVER_RELAX_MAX_KM).
 */

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const smooth = (a: number, b: number, v: number) => {
  const t = clamp01((v - a) / (b - a));
  return t * t * (3 - 2 * t);
};

/** Fixed bed width (km) of a river of `rank` (0 largest … 11) and stroke weight 0.15..2 (River.width). */
export function riverRankKm(rank: number, weight: number): number {
  const wn = clamp01(weight / 2);
  return 2.6 * Math.pow(0.72, rank) * (0.7 + 0.6 * wn);
}

/** Minimum stroke (CSS px) at a visible width: chunky at Campanha, a fine line deep in the Campo. */
export function riverMinPx(rank: number, weight: number, viewWidthKm: number): number {
  const wn = clamp01(weight / 2);
  const campo = smooth(2500, 400, viewWidthKm);
  const far = 0.55 + 1.0 * wn + (2.25 + 2.0 * wn) * campo;
  const close = 1.1 + 0.9 * wn;
  const px = far + (close - far) * smooth(600, 200, viewWidthKm);
  return px * (1 - 0.1 * smooth(5, 10, rank));
}

/** Widest point of the bed (the mouth swell ×1.12), km. */
export function riverBedHalfKm(rank: number, weight: number): number {
  return 0.5 * riverRankKm(rank, weight) * 1.12;
}

/**
 * Drawn half-width (km) of a river at a zoom (outside towns), at the swollen lower course.
 * kmPerPx = visible width / viewport CSS width at that point.
 */
export function riverHalfWidthKm(rank: number, weight: number, viewWidthKm: number, kmPerPx: number): number {
  const w = Math.max(riverRankKm(rank, weight), riverMinPx(rank, weight, viewWidthKm) * kmPerPx);
  return 0.5 * w * 1.12;
}

/**
 * Half-width of the water a river keeps inside a town core (a canal), km. It only CAPS the width:
 * brooks narrower than the canal keep their own bed; a great river (≈3 km) runs through a city as a
 * ~0.44 km quayed channel, a mid river as the same channel.
 */
export const RIVER_CANAL_HALF_KM = 0.22;
/** Stone quay painted on each side of the canal (beyond RIVER_CANAL_HALF_KM), km. */
export const RIVER_QUAY_KM = 0.07;
/** Minimum length (km, measured outward from the core rim along the centre line) over which a river eases from the canal back to its full bed. */
export const RIVER_EASE_MIN_KM = 7.5;
/** Ease length per km of half-width the river gains (a gentle taper: never a pinch at the town edge). */
export const RIVER_EASE_PER_KM = 5;
/** Farthest reach (km from the anchor) of core + margin + ease: must stay inside the 3×3 settlement-mask cells town.ts scans (≥ ~17 km). */
export const RIVER_EASE_MAX_KM = 16;
/** Extra margin (km) added to the town core radius before the river may start widening again. */
export const RIVER_TOWN_MARGIN_KM = 0.3;

/**
 * Drawn half-width (km) of a river at a centre-line point `distKm` from a settlement anchor whose core
 * radius is `coreKm` (JS twin of townRiverHalfKm in town.ts). Inside a town core every river is the
 * quayed canal (RIVER_CANAL_HALF_KM + RIVER_QUAY_KM): a wider river narrows to it, with a smooth ease
 * over clamp(RIVER_EASE_PER_KM × the width it gains, RIVER_EASE_MIN_KM, RIVER_EASE_MAX_KM) outside the core that never lets the near bank
 * into the core; a narrower stream (village or larger, `stage` ≥ 1, in a town the cities layer plans
 * with a canal) is dug out to it within 0.9 × coreKm, flaring from its own bed over the last
 * min(1.2, 0.35 × coreKm) km. `fullHalfKm` = the river's half-width away from towns.
 */
export function riverTownHalfKm(fullHalfKm: number, distKm: number, coreKm: number, stage = 1): number {
  const canal = RIVER_CANAL_HALF_KM + RIVER_QUAY_KM;
  if (fullHalfKm <= canal) {
    const r9 = 0.9 * coreKm;
    if (stage < 1 || distKm >= r9) return fullHalfKm;
    const w = 1 - smooth(r9 - Math.min(1.2, 0.35 * coreKm), r9 - 0.05, distKm);
    return fullHalfKm + (canal - fullHalfKm) * w;
  }
  const spare = fullHalfKm - canal;
  const ease = Math.min(RIVER_EASE_MAX_KM - coreKm - RIVER_TOWN_MARGIN_KM, Math.max(RIVER_EASE_MIN_KM, spare * RIVER_EASE_PER_KM));
  return canal + spare * smooth(0, ease, distKm - coreKm - RIVER_TOWN_MARGIN_KM);
}
/**
 * Resampling the water layer uses for the full river set, by rank: (stepKm, maxSub) for
 * smoothRiverPath. Great rivers (wide on screen at 50 km) get ~1 km pieces, brooks coarser ones.
 */
export function riverSmoothing(rank: number, lowQuality = false): readonly [number, number] {
  if (lowQuality) return rank <= 4 ? [1.6, 6] : [3.0, 3];
  return rank <= 4 ? [1.0, 10] : rank <= 7 ? [1.6, 6] : [2.2, 4];
}
/** @deprecated use riverSmoothing(rank); kept for existing callers (≈ the mid ranks). */
export const RIVER_SMOOTH_STEP_KM = 1.8;
/** @deprecated use riverSmoothing(rank). */
export const RIVER_SMOOTH_MAX_SUB = 5;

/**
 * Smoothed river centre line: relaxRiverPath (rounds the grid's stair steps and hairpin spikes) then a
 * centripetal Catmull–Rom resampling through the relaxed points (resampleRiverPath); each segment is cut into ceil(len / stepKm) pieces
 * (≤ maxSub) when either end turns by more than ~6°, straight runs stay one segment.
 * Returns the new points in `outX`/`outZ` (cleared first).
 */
export function smoothRiverPath(xs: ArrayLike<number>, zs: ArrayLike<number>, n: number, stepKm: number, maxSub: number, outX: number[], outZ: number[]): void {
  relaxRiverPath(xs, zs, n, relaxX, relaxZ);
  resampleRiverPath(relaxX, relaxZ, relaxX.length, stepKm, maxSub, outX, outZ);
}
const relaxX: number[] = [];
const relaxZ: number[] = [];
const tmpX: number[] = [];
const tmpZ: number[] = [];

/** Largest shift (km) relaxRiverPath gives a vertex: gentle bends / the sharpest hairpins and spikes. */
export const RIVER_RELAX_MAX_KM = [0.9, 3.3] as const;

/**
 * Corner relaxation of a raw river polyline (scene km) before the curve fit. The data is traced on a
 * grid: 90° stair steps, and hairpin spikes (a 2 km leg back against the flow) that an interpolating
 * spline keeps, so a 3 km-wide river folded into a right-angle notch at the 50 km floor. Three Jacobi
 * passes pull each interior vertex toward its neighbours' midpoint, harder the sharper it turns;
 * the shift is capped (RIVER_RELAX_MAX_KM: ~0.9 km on gentle bends, up to ~3.3 km on spikes).
 * Endpoints never move (continuation pieces and mouths stay joined). Deterministic.
 */
export function relaxRiverPath(xs: ArrayLike<number>, zs: ArrayLike<number>, n: number, outX: number[], outZ: number[]): void {
  outX.length = 0;
  outZ.length = 0;
  for (let i = 0; i < n; i++) {
    outX.push(xs[i]);
    outZ.push(zs[i]);
  }
  if (n < 3) return;
  const sharpAt = (x: ArrayLike<number>, z: ArrayLike<number>, i: number) => {
    const ux = x[i] - x[i - 1];
    const uz = z[i] - z[i - 1];
    const vx = x[i + 1] - x[i];
    const vz = z[i + 1] - z[i];
    const l = Math.hypot(ux, uz) * Math.hypot(vx, vz);
    if (!(l > 0) || Math.abs(ux) > 2000 || Math.abs(vx) > 2000) return -1; // degenerate / antimeridian seam
    return smooth(0.35, -0.55, (ux * vx + uz * vz) / l); // 0 below ~70° of turn … 1 past ~125°
  };
  const [limLo, limHi] = RIVER_RELAX_MAX_KM;
  for (let it = 0; it < 3; it++) {
    tmpX.length = 0;
    tmpZ.length = 0;
    for (let i = 0; i < n; i++) {
      tmpX.push(outX[i]);
      tmpZ.push(outZ[i]);
    }
    for (let i = 1; i < n - 1; i++) {
      const s = sharpAt(tmpX, tmpZ, i);
      if (s < 0) continue;
      const w = 0.22 + 0.68 * s;
      let x = tmpX[i] + w * (0.5 * (tmpX[i - 1] + tmpX[i + 1]) - tmpX[i]);
      let z = tmpZ[i] + w * (0.5 * (tmpZ[i - 1] + tmpZ[i + 1]) - tmpZ[i]);
      const s0 = sharpAt(xs, zs, i);
      const lim = limLo + (limHi - limLo) * Math.max(0, s0);
      const dx = x - xs[i];
      const dz = z - zs[i];
      const d = Math.hypot(dx, dz);
      if (d > lim) {
        x = xs[i] + (dx * lim) / d;
        z = zs[i] + (dz * lim) / d;
      }
      outX[i] = x;
      outZ[i] = z;
    }
  }
}

/** Catmull–Rom resampling only (no relaxation): see smoothRiverPath. */
export function resampleRiverPath(xs: ArrayLike<number>, zs: ArrayLike<number>, n: number, stepKm: number, maxSub: number, outX: number[], outZ: number[]): void {
  outX.length = 0;
  outZ.length = 0;
  if (n < 2) {
    for (let i = 0; i < n; i++) {
      outX.push(xs[i]);
      outZ.push(zs[i]);
    }
    return;
  }
  const COS_MIN = Math.cos((6 * Math.PI) / 180);
  const turnCos = (i: number) => {
    if (i <= 0 || i >= n - 1) return 1;
    const ux = xs[i] - xs[i - 1];
    const uz = zs[i] - zs[i - 1];
    const vx = xs[i + 1] - xs[i];
    const vz = zs[i + 1] - zs[i];
    const l = Math.hypot(ux, uz) * Math.hypot(vx, vz);
    return l > 0 ? (ux * vx + uz * vz) / l : 1;
  };
  outX.push(xs[0]);
  outZ.push(zs[0]);
  for (let i = 0; i < n - 1; i++) {
    const x1 = xs[i];
    const z1 = zs[i];
    const x2 = xs[i + 1];
    const z2 = zs[i + 1];
    const len = Math.hypot(x2 - x1, z2 - z1);
    let k = Math.min(maxSub, Math.max(1, Math.ceil(len / stepKm)));
    if (turnCos(i) > COS_MIN && turnCos(i + 1) > COS_MIN) k = 1;
    if (k > 1) {
      const x0 = i > 0 ? xs[i - 1] : 2 * x1 - x2;
      const z0 = i > 0 ? zs[i - 1] : 2 * z1 - z2;
      const x3 = i + 2 < n ? xs[i + 2] : 2 * x2 - x1;
      const z3 = i + 2 < n ? zs[i + 2] : 2 * z2 - z1;
      const t0 = 0;
      const t1 = t0 + Math.max(1e-4, Math.sqrt(Math.hypot(x1 - x0, z1 - z0)));
      const t2 = t1 + Math.max(1e-4, Math.sqrt(len));
      const t3 = t2 + Math.max(1e-4, Math.sqrt(Math.hypot(x3 - x2, z3 - z2)));
      for (let s = 1; s < k; s++) {
        const t = t1 + ((t2 - t1) * s) / k;
        const a1x = ((t1 - t) * x0 + (t - t0) * x1) / (t1 - t0);
        const a1z = ((t1 - t) * z0 + (t - t0) * z1) / (t1 - t0);
        const a2x = ((t2 - t) * x1 + (t - t1) * x2) / (t2 - t1);
        const a2z = ((t2 - t) * z1 + (t - t1) * z2) / (t2 - t1);
        const a3x = ((t3 - t) * x2 + (t - t2) * x3) / (t3 - t2);
        const a3z = ((t3 - t) * z2 + (t - t2) * z3) / (t3 - t2);
        const b1x = ((t2 - t) * a1x + (t - t0) * a2x) / (t2 - t0);
        const b1z = ((t2 - t) * a1z + (t - t0) * a2z) / (t2 - t0);
        const b2x = ((t3 - t) * a2x + (t - t1) * a3x) / (t3 - t1);
        const b2z = ((t3 - t) * a2z + (t - t1) * a3z) / (t3 - t1);
        outX.push(((t2 - t) * b1x + (t - t1) * b2x) / (t2 - t1));
        outZ.push(((t2 - t) * b1z + (t - t1) * b2z) / (t2 - t1));
      }
    }
    outX.push(x2);
    outZ.push(z2);
  }
}

/**
 * Core footprint radius (km) of a settlement stage: rivers become canals and trees never grow there.
 * Prefers the cities owner's `cityClearRadiusKm` (src/game/render/cities/layout.ts) when it exists;
 * this fallback = STAGE_FOOTPRINT_KM / 2 + a small margin.
 */
export const CITY_CORE_FALLBACK_KM = [1.8, 2.9, 4.4, 6.5, 9.6];
