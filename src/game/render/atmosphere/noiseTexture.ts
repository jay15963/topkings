/**
 * Tileable cloud noise, generated once on the CPU (deterministic, seeded hashes; no Math.random).
 *
 *   R  gradient-noise fBm, lowest octave 4 periods per tile   → broad cloud masses / ink marbling
 *   G  "dome" field, 5 cells per tile (max of soft hemispheres) → cumulus bodies
 *   B  dome field, 12 cells per tile                          → cauliflower lobes on the edges
 *   A  gradient-noise fBm, lowest octave 8 periods per tile   → wisps, erosion
 *
 * Every channel tiles in both axes, so sampling at `xz / T` with T = W / n (integer n) keeps the
 * east–west wrap seamless. Mipmapped (Atlas minification stays calm).
 */
import * as THREE from "three";
import { hash2s } from "../core/noise";

export interface CloudNoise {
  texture: THREE.DataTexture;
  /** Mean of each channel (0..1), for variance-preserving blends in the shader. */
  mean: THREE.Vector4;
}

const fade = (t: number) => t * t * t * (t * (t * 6 - 15) + 10);

/** Periodic gradient noise (period in lattice cells), returns ≈ −0.7..0.7. */
function gradNoise(x: number, y: number, period: number, seed: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const g = (cx: number, cy: number, dx: number, dy: number) => {
    const px = ((cx % period) + period) % period;
    const py = ((cy % period) + period) % period;
    const a = hash2s(px, py, seed) * Math.PI * 2;
    return Math.cos(a) * dx + Math.sin(a) * dy;
  };
  const n00 = g(ix, iy, fx, fy);
  const n10 = g(ix + 1, iy, fx - 1, fy);
  const n01 = g(ix, iy + 1, fx, fy - 1);
  const n11 = g(ix + 1, iy + 1, fx - 1, fy - 1);
  const u = fade(fx);
  const v = fade(fy);
  return n00 + (n10 - n00) * u + (n01 - n00) * v + (n00 - n10 - n01 + n11) * u * v;
}

function fbm(u: number, v: number, base: number, octaves: number, seed: number): number {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let p = base;
  for (let o = 0; o < octaves; o++) {
    sum += amp * gradNoise(u * p, v * p, p, seed + o * 17);
    norm += amp;
    amp *= 0.5;
    p *= 2;
  }
  return 0.5 + (sum / norm) * 0.95;
}

/** Max of soft hemispheres placed one per cell (periodic). 0..1. */
function domes(u: number, v: number, cells: number, seed: number): number {
  const x = u * cells;
  const y = v * cells;
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  let best = 0;
  for (let j = -1; j <= 1; j++) {
    for (let i = -1; i <= 1; i++) {
      const cx = ix + i;
      const cy = iy + j;
      const px = ((cx % cells) + cells) % cells;
      const py = ((cy % cells) + cells) % cells;
      const fx = cx + 0.15 + 0.7 * hash2s(px, py, seed);
      const fy = cy + 0.15 + 0.7 * hash2s(px, py, seed + 1);
      const r = 0.55 + 0.5 * hash2s(px, py, seed + 2);
      const dx = (x - fx) / r;
      const dy = (y - fy) / r;
      const d2 = dx * dx + dy * dy;
      if (d2 < 1) {
        const h = Math.sqrt(1 - d2) * (0.75 + 0.25 * hash2s(px, py, seed + 3));
        if (h > best) best = h;
      }
    }
  }
  return best;
}

export function createCloudNoise(size = 256): CloudNoise {
  const data = new Uint8Array(size * size * 4);
  const sums = [0, 0, 0, 0];
  for (let y = 0; y < size; y++) {
    const v = (y + 0.5) / size;
    for (let x = 0; x < size; x++) {
      const u = (x + 0.5) / size;
      const r = fbm(u, v, 4, 4, 901);
      const g = domes(u, v, 5, 1301);
      const b = domes(u, v, 12, 1709);
      const a = fbm(u, v, 8, 3, 2203);
      const k = (y * size + x) * 4;
      const vals = [r, g, b, a];
      for (let c = 0; c < 4; c++) {
        const q = Math.max(0, Math.min(255, Math.round(vals[c] * 255)));
        data[k + c] = q;
        sums[c] += q / 255;
      }
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 4;
  tex.colorSpace = THREE.NoColorSpace;
  tex.needsUpdate = true;
  const n = size * size;
  return { texture: tex, mean: new THREE.Vector4(sums[0] / n, sums[1] / n, sums[2] / n, sums[3] / n) };
}
