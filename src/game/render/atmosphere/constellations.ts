/**
 * Seeded Nume constellations (GDD §8: every Nume has a constellation in the night sky).
 * M0 has no Numes yet, so these are anonymous figures, stable across sessions (fixed seed).
 *
 * The sky is a grid of CONST_COLS × CONST_ROWS cells in "sky km" (scene x relative to the
 * subsolar meridian, scene z). Each cell holds at most one figure of ≤ CONST_STARS stars kept
 * inside the cell (with a margin), so the shader only ever looks at the cell under the pixel.
 * Texture: width CONST_STARS, height cells; texel = (x km, z km from the cell's NW corner, magnitude
 * 0..1 (0 = no star), parent star index or −1).
 */
import * as THREE from "three";
import { createRng } from "../core/noise";
import { MAP_HEIGHT, W } from "../core/projection";

export const CONST_COLS = 9;
export const CONST_ROWS = 4;
export const CONST_STARS = 8;
export const CONST_CELL_W = W / CONST_COLS;
export const CONST_CELL_H = MAP_HEIGHT / CONST_ROWS;

interface P {
  x: number;
  z: number;
}

function segCross(a: P, b: P, c: P, d: P): boolean {
  const o = (p: P, q: P, r: P) => (q.x - p.x) * (r.z - p.z) - (q.z - p.z) * (r.x - p.x);
  const d1 = o(c, d, a);
  const d2 = o(c, d, b);
  const d3 = o(a, b, c);
  const d4 = o(a, b, d);
  return d1 * d2 < 0 && d3 * d4 < 0;
}

export function createConstellations(seed = 4000): THREE.DataTexture {
  const cells = CONST_COLS * CONST_ROWS;
  const data = new Float32Array(CONST_STARS * cells * 4);
  const rnd = createRng(seed);
  const margin = 0.16;
  for (let c = 0; c < cells; c++) {
    for (let k = 0; k < CONST_STARS; k++) data[(c * CONST_STARS + k) * 4 + 3] = -1;
    // Roughly 60 % of the cells hold a figure; never two empty neighbours in a row on the same band.
    const row = Math.floor(c / CONST_COLS);
    const col = c % CONST_COLS;
    const fill = rnd() < 0.62 || (col > 0 && data[((c - 1) * CONST_STARS) * 4 + 2] === 0 && rnd() < 0.7);
    if (!fill || (row === 0 && rnd() < 0.25)) continue;
    let stars: P[] = [];
    let parents: number[] = [];
    for (let attempt = 0; attempt < 30; attempt++) {
      const n = 4 + Math.floor(rnd() * 5); // 4..8
      const pts: P[] = [{ x: (0.3 + 0.4 * rnd()) * CONST_CELL_W, z: (0.3 + 0.4 * rnd()) * CONST_CELL_H }];
      const par: number[] = [-1];
      let dir = rnd() * Math.PI * 2;
      let ok = true;
      for (let i = 1; i < n && ok; i++) {
        // mostly a chain, sometimes a branch from an earlier star
        const from = i > 2 && rnd() < 0.3 ? Math.floor(rnd() * (i - 1)) : i - 1;
        dir += (rnd() < 0.5 ? -1 : 1) * (0.35 + rnd() * 0.95);
        const len = (0.11 + rnd() * 0.12) * Math.min(CONST_CELL_W, CONST_CELL_H);
        const p = { x: pts[from].x + Math.cos(dir) * len, z: pts[from].z + Math.sin(dir) * len * 0.9 };
        if (p.x < margin * CONST_CELL_W || p.x > (1 - margin) * CONST_CELL_W || p.z < margin * CONST_CELL_H || p.z > (1 - margin) * CONST_CELL_H) {
          ok = false;
          break;
        }
        // keep stars apart and lines from crossing
        for (const q of pts) if (Math.hypot(q.x - p.x, q.z - p.z) < len * 0.55) ok = false;
        for (let s = 1; s < pts.length && ok; s++) {
          if (s === from || par[s] === from) continue;
          if (segCross(pts[from], p, pts[s], pts[par[s]])) ok = false;
        }
        pts.push(p);
        par.push(from);
      }
      if (ok) {
        stars = pts;
        parents = par;
        break;
      }
    }
    for (let k = 0; k < stars.length; k++) {
      const o = (c * CONST_STARS + k) * 4;
      data[o] = stars[k].x;
      data[o + 1] = stars[k].z;
      data[o + 2] = k === 0 ? 1 : 0.45 + 0.5 * rnd();
      data[o + 3] = parents[k];
    }
  }
  const tex = new THREE.DataTexture(data, CONST_STARS, cells, THREE.RGBAFormat, THREE.FloatType);
  tex.magFilter = tex.minFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}
