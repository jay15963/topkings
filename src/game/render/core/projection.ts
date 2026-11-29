/**
 * Patterson cylindrical projection in kilometres (M0-SPEC "Core contract").
 *
 *   x = R·λ                                   (λ in radians, east positive)
 *   y = R·(1.0148φ + 0.23185φ⁵ − 0.14499φ⁷ + 0.02406φ⁹)   (φ in radians, north positive)
 *
 * Scene axes: X = east, Z = south (z = −y, so north is up on screen), Y = height.
 * The map is cropped to 80°N … 58°S and wraps east–west with period W = 2πR.
 *
 * Pure math, no three.js and no DOM: safe to import anywhere (also in Node).
 */

/** Earth radius used by the projection, km. */
export const R_KM = 6371;
/** World width (east–west period), km ≈ 40 030. */
export const W = 2 * Math.PI * R_KM;
/** Half world width, km. Scene x of the world copy at offset 0 spans [−W/2, W/2). */
export const HALF_W = W / 2;

const C1 = 1.0148;
const C3 = 0.23185;
const C5 = -0.14499;
const C7 = 0.02406;
const DEG = Math.PI / 180;

/** Patterson y (unitless, multiply by R) for φ in radians. */
export function pattersonY(phi: number): number {
  const p2 = phi * phi;
  const p4 = p2 * p2;
  return phi * (C1 + p4 * (C3 + p2 * (C5 + p2 * C7)));
}

/** dy/dφ (unitless). */
function pattersonDY(phi: number): number {
  const p2 = phi * phi;
  const p4 = p2 * p2;
  return C1 + p4 * (5 * C3 + p2 * (7 * C5 + p2 * 9 * C7));
}

/** Northern crop latitude (degrees). */
export const LAT_NORTH = 80;
/** Southern crop latitude (degrees). */
export const LAT_SOUTH = -58;
/** Patterson y (km) of the northern crop, ≈ 10 397. Scene z of the north edge is −Y_NORTH. */
export const Y_NORTH = R_KM * pattersonY(LAT_NORTH * DEG);
/** Patterson y (km) of the southern crop, ≈ −7 280. Scene z of the south edge is −Y_SOUTH (positive). */
export const Y_SOUTH = R_KM * pattersonY(LAT_SOUTH * DEG);
/** Scene z of the north crop edge (negative). */
export const Z_NORTH = -Y_NORTH;
/** Scene z of the south crop edge (positive). */
export const Z_SOUTH = -Y_SOUTH;
/** Cropped map height, km ≈ 17 677. */
export const MAP_HEIGHT = Y_NORTH - Y_SOUTH;

/** Latitudes the terrain mesh is drawn to (beyond the crop it fades into the Iomar). */
export const LAT_DRAW_NORTH = 86;
export const LAT_DRAW_SOUTH = -70;
export const Z_DRAW_NORTH = -R_KM * pattersonY(LAT_DRAW_NORTH * DEG);
export const Z_DRAW_SOUTH = -R_KM * pattersonY(LAT_DRAW_SOUTH * DEG);

export interface XZ {
  x: number;
  z: number;
}
export interface LonLat {
  lon: number;
  lat: number;
}

/** Wrap a longitude to [−180, 180). */
export function wrapLon(lon: number): number {
  const l = (((lon + 180) % 360) + 360) % 360;
  return l - 180;
}

/** Wrap a scene x to [−W/2, W/2). */
export function wrapX(x: number): number {
  const v = (((x + HALF_W) % W) + W) % W;
  return v - HALF_W;
}

/** Shortest signed x difference b − a across the wrap, in (−W/2, W/2]. */
export function deltaX(a: number, b: number): number {
  return -wrapX(a - b);
}

/** lon/lat (degrees) → scene x/z (km). Longitude is NOT wrapped (x = R·lon·π/180). */
export function project(lon: number, lat: number, out: XZ = { x: 0, z: 0 }): XZ {
  out.x = R_KM * lon * DEG;
  out.z = -R_KM * pattersonY(lat * DEG);
  return out;
}

/** Latitude (degrees) of a Patterson y in km (Newton, 5 iterations, |err| < 1e-9°). */
export function latFromY(yKm: number): number {
  const t = yKm / R_KM;
  let phi = t / C1;
  for (let i = 0; i < 5; i++) phi -= (pattersonY(phi) - t) / pattersonDY(phi);
  return phi / DEG;
}

/** Scene x/z (km) → lon/lat (degrees). Longitude IS wrapped to [−180, 180). */
export function unproject(x: number, z: number, out: LonLat = { lon: 0, lat: 0 }): LonLat {
  out.lon = wrapLon(x / R_KM / DEG);
  out.lat = latFromY(-z);
  return out;
}

/**
 * East–west scale factor at a latitude: km of scene x per real ground km.
 * (Patterson is not conformal; this is 1/cos φ.)
 */
export function xStretchAt(lat: number): number {
  return 1 / Math.max(0.05, Math.cos(lat * DEG));
}

/** North–south scale factor: km of scene z per real ground km (dy/dφ). */
export function zStretchAt(lat: number): number {
  return pattersonDY(lat * DEG);
}

/** Scene z → lat helper used by the shaders' LUT-free Newton inverse (kept here for documentation). */
export const PATTERSON_COEFFS = { C1, C3, C5, C7 } as const;
