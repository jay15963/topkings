/**
 * Deterministic math for sim state (docs/M1-SPEC.md §1 rules): only + − × ÷ sqrt floor, so V8 and JSC
 * produce bit-identical results. Never use Math.sin/cos/exp/log/pow/atan2 in state-affecting code.
 */

const PI = 3.141592653589793;
const HALF_PI = PI / 2;

/** cos(x) via an even Taylor polynomial on [−π/2, π/2] (|err| < 1e-12) with range reduction. */
export function detCos(x: number): number {
  // Reduce to [−π, π].
  const twoPi = 2 * PI;
  x = x - twoPi * Math.floor((x + PI) / twoPi);
  let sign = 1;
  if (x > HALF_PI) {
    x = PI - x;
    sign = -1;
  } else if (x < -HALF_PI) {
    x = -PI - x;
    sign = -1;
  }
  const x2 = x * x;
  // 1 − x²/2! + x⁴/4! − … − x¹⁴/14! (Horner)
  const c =
    1 +
    x2 *
      (-1 / 2 +
        x2 *
          (1 / 24 +
            x2 *
              (-1 / 720 +
                x2 * (1 / 40320 + x2 * (-1 / 3628800 + x2 * (1 / 479001600 + x2 * (-1 / 87178291200 + x2 / 20922789888000)))))));
  return sign * c;
}

/** cos of a latitude in degrees. */
export function cosDeg(deg: number): number {
  return detCos((deg * PI) / 180);
}

export function clamp(v: number, a: number, b: number): number {
  return v < a ? a : v > b ? b : v;
}

/** Linear ramp 0 at a → 1 at b (clamped). */
export function ramp(a: number, b: number, v: number): number {
  return clamp((v - a) / (b - a), 0, 1);
}

/** 32-bit FNV-1a step over one 32-bit word (4 bytes, little-endian). */
export function fnvWord(h: number, v: number): number {
  h = Math.imul(h ^ (v & 255), 0x01000193);
  h = Math.imul(h ^ ((v >>> 8) & 255), 0x01000193);
  h = Math.imul(h ^ ((v >>> 16) & 255), 0x01000193);
  h = Math.imul(h ^ ((v >>> 24) & 255), 0x01000193);
  return h >>> 0;
}

export const FNV_OFFSET = 0x811c9dc5;
