/**
 * Deterministic math for sim-society (docs/M1-SPEC.md "Determinism"): only + − × ÷ sqrt floor, so
 * V8 / JSC / Node give bit-identical results. Never use Math.sin/cos/exp/log/pow/atan2/cbrt in code
 * whose result can reach simulation state.
 */
import { SIM_CELL_KM_Y } from "../types";

const TAU = 6.283185307179586;
const PI = 3.141592653589793;
const DEG = PI / 180;

/** sin(x) for any x (range-reduced, odd polynomial on [−π/2, π/2]; |err| < 2e-7). */
export function dsin(x: number): number {
  let r = x - TAU * Math.floor(x / TAU + 0.5); // [−π, π]
  if (r > PI / 2) r = PI - r;
  else if (r < -PI / 2) r = -PI - r;
  const r2 = r * r;
  return r * (1 - (r2 / 6) * (1 - (r2 / 20) * (1 - (r2 / 42) * (1 - (r2 / 72) * (1 - r2 / 110)))));
}
export function dcos(x: number): number {
  return dsin(x + PI / 2);
}
export function dsinDeg(d: number): number {
  return dsin(d * DEG);
}
export function dcosDeg(d: number): number {
  return dsin((d + 90) * DEG);
}

/** Real cube root (Newton from a bit-free start; 0 → 0, sign preserved). */
export function dcbrt(x: number): number {
  if (x === 0) return 0;
  const neg = x < 0;
  let a = neg ? -x : x;
  // Bring a into [1/8, 1) by powers of 8 so Newton converges fast from a fixed start.
  let scale = 1;
  while (a >= 1) {
    a /= 8;
    scale *= 2;
  }
  while (a < 0.125) {
    a *= 8;
    scale /= 2;
  }
  let y = 0.7;
  for (let i = 0; i < 8; i++) y = y - (y * y * y - a) / (3 * y * y);
  const r = y * scale;
  return neg ? -r : r;
}

/** e^x via range reduction (x = k·ln2 + r) and a Taylor series on r. */
export function dexp(x: number): number {
  if (x < -700) return 0;
  const LN2 = 0.6931471805599453;
  const k = Math.floor(x / LN2 + 0.5);
  const r = x - k * LN2;
  let term = 1;
  let sum = 1;
  for (let i = 1; i < 18; i++) {
    term = (term * r) / i;
    sum += term;
  }
  let p = 1;
  if (k > 0) for (let i = 0; i < k; i++) p *= 2;
  else for (let i = 0; i < -k; i++) p /= 2;
  return sum * p;
}

/** ln(x), x > 0 (mantissa reduction + atanh series). */
export function dlog(x: number): number {
  if (x <= 0) return -Infinity;
  const LN2 = 0.6931471805599453;
  let k = 0;
  while (x >= 2) {
    x /= 2;
    k++;
  }
  while (x < 1) {
    x *= 2;
    k--;
  }
  const s = (x - 1) / (x + 1);
  const s2 = s * s;
  let term = s;
  let sum = 0;
  for (let i = 1; i < 40; i += 2) {
    sum += term / i;
    term *= s2;
  }
  return 2 * sum + k * LN2;
}

export function dpow(x: number, y: number): number {
  if (x <= 0) return 0;
  return dexp(y * dlog(x));
}

export function clamp(x: number, a: number, b: number): number {
  return x < a ? a : x > b ? b : x;
}
export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}
export function smooth01(t: number): number {
  const x = clamp(t, 0, 1);
  return x * x * (3 - 2 * x);
}

/** Wrap a longitude difference into [−180, 180). */
export function wrapDLon(d: number): number {
  let x = d;
  while (x >= 180) x -= 360;
  while (x < -180) x += 360;
  return x;
}
export function wrapLon(lon: number): number {
  return wrapDLon(lon);
}

/** km per degree of latitude. */
export const KM_PER_DEG = SIM_CELL_KM_Y / (180 / 512);

/** Local-scale distance between two lon/lat points, km (equirectangular at the mean latitude). */
export function kmBetween(lonA: number, latA: number, lonB: number, latB: number): number {
  const dx = wrapDLon(lonB - lonA) * KM_PER_DEG * dcosDeg((latA + latB) * 0.5);
  const dy = (latB - latA) * KM_PER_DEG;
  return Math.sqrt(dx * dx + dy * dy);
}

/** Offset a point by (east km, north km). */
export function offsetKm(lon: number, lat: number, eastKm: number, northKm: number): [number, number] {
  const nlat = clamp(lat + northKm / KM_PER_DEG, -89, 89);
  const c = Math.max(0.05, dcosDeg((lat + nlat) * 0.5));
  return [wrapLon(lon + eastKm / (KM_PER_DEG * c)), nlat];
}

/** pt-BR compass word for the direction from A to B ("norte", "sudeste"…; use "rumo ao …"). Text only. */
export function compassPt(lonA: number, latA: number, lonB: number, latB: number): string {
  const dx = wrapDLon(lonB - lonA) * dcosDeg((latA + latB) * 0.5);
  const dy = latB - latA;
  const ax = Math.abs(dx);
  const ay = Math.abs(dy);
  // tan(22.5°) ≈ 0.4142
  if (ay > ax / 0.4142) return dy > 0 ? "norte" : "sul";
  if (ax > ay / 0.4142) return dx > 0 ? "leste" : "oeste";
  if (dy > 0) return dx > 0 ? "nordeste" : "noroeste";
  return dx > 0 ? "sudeste" : "sudoeste";
}

/** 32-bit FNV-1a step over an integer. */
export function fnv(h: number, v: number): number {
  let x = h >>> 0;
  const n = v | 0;
  x ^= n & 255;
  x = Math.imul(x, 0x01000193);
  x ^= (n >>> 8) & 255;
  x = Math.imul(x, 0x01000193);
  x ^= (n >>> 16) & 255;
  x = Math.imul(x, 0x01000193);
  x ^= (n >>> 24) & 255;
  x = Math.imul(x, 0x01000193);
  return x >>> 0;
}
