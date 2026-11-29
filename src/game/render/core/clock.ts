/**
 * Cosmetic day clock + sky visibility conventions (GDD §3 rule 4; render-core). Pure, no three.js.
 * Re-exported by contract.ts; kept separate so glsl.ts can import it without a cycle.
 */

const smooth = (a: number, b: number, v: number) => {
  const t = Math.min(1, Math.max(0, (v - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** Cosmetic day length in uAnimTime seconds at speed 1. */
export const DAY_SECONDS = 180;
/** Fixed local sun (x east, y up, z south; normalised) used under uDayLock: high afternoon light from the NW like the key light. */
export const LOCK_SUN_DIR: readonly [number, number, number] = [-0.3466, 0.8665, -0.3592];
/** Day cycles per DAY_SECONDS: speed 1 → 1, 2 → 2, 3–5 → 3 (4–5 are day-locked anyway). */
export function cycleRateForSpeed(speed: number): number {
  return Math.max(1, Math.min(3, Math.round(speed)));
}
/** Target uDayLock / (1 − uCloudAmount) for a speed: 1 at speeds 4–5. */
export function dayLockForSpeed(speed: number): number {
  return speed >= 4 ? 1 : 0;
}
/** Sky (clouds, stars, veil) visibility by zoom: 1 at ≥ 9000 km → 0 at ≤ 5000 km, smooth in log width. */
export const SKY_FADE_FULL_KM = 9000;
export const SKY_FADE_ZERO_KM = 5000;
export function skyFadeForWidth(widthKm: number): number {
  return smooth(Math.log(SKY_FADE_ZERO_KM), Math.log(SKY_FADE_FULL_KM), Math.log(Math.max(1, widthKm)));
}
