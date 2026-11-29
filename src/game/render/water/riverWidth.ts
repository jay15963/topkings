/**
 * River width model (water owner) — pure functions, no three.js. The GLSL twin is RIVER_WIDTH_GLSL in
 * riverShaders.ts; keep both in sync.
 *
 * Up close every river has a FIXED width in km by rank (great rivers ~3 km, brooks ~100 m), like the
 * towns it flows past; farther out a minimum stroke in CSS px takes over so the network stays legible
 * at the Atlas and Campanha. Where its centre line runs through a settlement's core footprint
 * (`townCoreKm` / cities' `cityClearRadiusKm`) a river wider than the canal narrows to RIVER_CANAL_HALF_KM
 * of water lined by RIVER_QUAY_KM of stone quay, easing back to its full bed over ≥ RIVER_EASE_MIN_KM
 * outside the core (riverTownHalfKm), so it never washes over a town; the town bridges the canal. Only
 * settlements that hold their own cell of the settlement clearance mask count (core/settleClear.ts).
 *
 * For the cities owner: keep buildings out of `riverBedHalfKm(rank, weight)` around the river centre
 * line outside town cores, and out of RIVER_CANAL_HALF_KM + RIVER_QUAY_KM inside them. The centre line is the smoothed path from
 * `smoothRiverPath` (resample the projected polyline with riverSmoothing(rank), like the water layer);
 * it stays within ~0.5 km of the raw polyline.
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
export const RIVER_EASE_MIN_KM = 4.5;
/** Extra margin (km) added to the town core radius before the river may start widening again. */
export const RIVER_TOWN_MARGIN_KM = 0.3;

/**
 * Drawn half-width (km) of a river at a centre-line point `distKm` from a settlement anchor whose core
 * radius is `coreKm` (JS twin of townRiverHalfKm in town.ts): the canal inside the core, a smooth ease
 * over max(RIVER_EASE_MIN_KM, 1.6 × the width it gains) outside it, never letting the near bank into the
 * core. `fullHalfKm` = the river's half-width away from towns (riverBedHalfKm up close).
 */
export function riverTownHalfKm(fullHalfKm: number, distKm: number, coreKm: number): number {
  const canal = RIVER_CANAL_HALF_KM + RIVER_QUAY_KM;
  if (fullHalfKm <= canal) return fullHalfKm;
  const spare = fullHalfKm - canal;
  const ease = Math.max(RIVER_EASE_MIN_KM, spare * 1.6);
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
 * Centripetal Catmull–Rom resampling of a polyline (scene km): the curve passes through every input
 * point (tributary mouths stay on their parent), each segment is cut into ceil(len / stepKm) pieces
 * (≤ maxSub) when either end turns by more than ~6°, straight runs stay one segment.
 * Returns the new points in `outX`/`outZ` (cleared first).
 */
export function smoothRiverPath(xs: ArrayLike<number>, zs: ArrayLike<number>, n: number, stepKm: number, maxSub: number, outX: number[], outZ: number[]): void {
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
