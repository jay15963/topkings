/**
 * Bit-exact JS mirror of the GLSL hash/noise in COMMON_GLSL (tkPcg, tkHash2s, tkValueNoise,
 * worldNoise, worldFbm), so CPU placement matches the GPU. Deterministic, no Math.random().
 */
import { HALF_W, W } from "./projection";
import { NOISE_CELLS } from "./glsl";

export function pcg(v: number): number {
  const s = (Math.imul(v >>> 0, 747796405) + 2891336453) >>> 0;
  const w = Math.imul(((s >>> ((s >>> 28) + 4)) ^ s) >>> 0, 277803737) >>> 0;
  return ((w >>> 22) ^ w) >>> 0;
}

/** Same as GLSL tkHash2s: 0..1. */
export function hash2s(x: number, y: number, seed: number): number {
  const a = Math.imul(x | 0, 1597334677) >>> 0;
  const b = pcg(((y | 0) + Math.imul(seed | 0, 2654435761 | 0)) >>> 0);
  return pcg((a ^ b) >>> 0) / 4294967295;
}

/** Same as GLSL tkHash2 (unseeded). */
export function hash2(x: number, y: number): number {
  return pcg((Math.imul(x | 0, 1597334677) ^ pcg(y >>> 0)) >>> 0) / 4294967295;
}

export function valueNoise(px: number, py: number, period: number, seed: number): number {
  const ix = Math.floor(px);
  const iy = Math.floor(py);
  const fx = px - ix;
  const fy = py - iy;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  let x0 = ix % period;
  if (x0 < 0) x0 += period;
  let x1 = x0 + 1;
  if (x1 >= period) x1 -= period;
  const a = hash2s(x0, iy, seed);
  const b = hash2s(x1, iy, seed);
  const c = hash2s(x0, iy + 1, seed);
  const d = hash2s(x1, iy + 1, seed);
  const ab = a + (b - a) * ux;
  const cd = c + (d - c) * ux;
  return ab + (cd - ab) * uy;
}

/** Same as GLSL worldNoise(xz, scale, seed): world-anchored, wraps east–west. 0..1. */
export function worldNoise(x: number, z: number, scale: number, seed: number): number {
  const cells = NOISE_CELLS * scale;
  const xw = (((x + HALF_W) % W) + W) % W;
  return valueNoise((xw * cells) / W, ((z + HALF_W) * cells) / W, Math.round(cells), seed);
}

export function worldFbm(x: number, z: number, scale: number, seed: number): number {
  return (
    0.5333 * worldNoise(x, z, scale, seed) +
    0.2667 * worldNoise(x, z, scale * 2, seed + 7) +
    0.2 * worldNoise(x, z, scale * 4, seed + 13)
  );
}

/** Seeded PRNG (mulberry32) for deterministic scatter on the CPU. */
export function createRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
