/**
 * Procedural tree miniatures for the Maquete Iluminada (vegetation owner).
 * Every species is built in code: chunky faceted primitives (icosahedron lumps, stacked cones,
 * prisms, blades) with authored sRGB vertex colours and a "part" tag the shader uses for
 * seasons (foliage), accents (flowers, fruit) and trunks. Unit space: base at y = 0, top ≈ 1.
 * Pure data (no three.js, no window): safe at module top level.
 */

export const Sp = {
  Broadleaf: 0,
  Conifer: 1,
  Palm: 2,
  Acacia: 3,
  Mega: 4,
  Birch: 5,
  Cactus: 6,
  Shrub: 7,
  Tuft: 8,
  Cypress: 9,
  StonePine: 10,
} as const;
export type Sp = (typeof Sp)[keyof typeof Sp];
export const SPECIES_COUNT = 11;

/** Vertex part tags (aPart). */
export const PART_TRUNK = 0;
export const PART_LEAF = 1;
export const PART_ACCENT = 2;
export const PART_EVERGREEN = 3;

export interface SpeciesGeometry {
  position: Float32Array;
  color: Float32Array;
  part: Float32Array;
  index: Uint16Array;
}

export interface SpeciesDef {
  id: Sp;
  name: string;
  geo: SpeciesGeometry;
  /** Height multiplier relative to the zoom's tree height in px. */
  heightMul: number;
  /** Crown radius / height (ground shadow footprint). */
  crownR: number;
  /** Crown centre height / height (shadow offset). */
  crownY: number;
  /** Seasonal behaviour flags for the shader. */
  deciduous: number;
  conifer: number;
  savanna: number;
  tundra: number;
  flowers: number;
  /** Wind response multiplier (palms and birches dance; cacti are stiff). */
  windMul: number;
}

type RGB = readonly [number, number, number];

class Builder {
  pos: number[] = [];
  col: number[] = [];
  part: number[] = [];
  idx: number[] = [];

  vert(x: number, y: number, z: number, c: RGB, part: number): number {
    this.pos.push(x, y, z);
    this.col.push(c[0] / 255, c[1] / 255, c[2] / 255);
    this.part.push(part);
    return this.pos.length / 3 - 1;
  }

  /** Triangle wound counter-clockwise when seen from outside (away from `cx,cy,cz`). */
  tri(a: number, b: number, c: number, cx: number, cy: number, cz: number): void {
    const p = this.pos;
    const ax = p[a * 3], ay = p[a * 3 + 1], az = p[a * 3 + 2];
    const ux = p[b * 3] - ax, uy = p[b * 3 + 1] - ay, uz = p[b * 3 + 2] - az;
    const vx = p[c * 3] - ax, vy = p[c * 3 + 1] - ay, vz = p[c * 3 + 2] - az;
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const mx = (ax + p[b * 3] + p[c * 3]) / 3 - cx;
    const my = (ay + p[b * 3 + 1] + p[c * 3 + 1]) / 3 - cy;
    const mz = (az + p[b * 3 + 2] + p[c * 3 + 2]) / 3 - cz;
    if (nx * mx + ny * my + nz * mz >= 0) this.idx.push(a, b, c);
    else this.idx.push(a, c, b);
  }

  /** Double-sided triangle (leaf blades). */
  tri2(a: number, b: number, c: number): void {
    this.idx.push(a, b, c, a, c, b);
  }

  build(): SpeciesGeometry {
    return {
      position: new Float32Array(this.pos),
      color: new Float32Array(this.col),
      part: new Float32Array(this.part),
      index: new Uint16Array(this.idx),
    };
  }
}

/** Deterministic tiny hash for geometry jitter (no Math.random). */
function jit(i: number, seed: number): number {
  let h = (i * 374761393 + seed * 668265263) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return ((h >>> 0) % 10000) / 10000 - 0.5;
}

const mixC = (a: RGB, b: RGB, t: number): RGB => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

const ICO_T = (1 + Math.sqrt(5)) / 2;
const ICO_V: [number, number, number][] = [
  [-1, ICO_T, 0], [1, ICO_T, 0], [-1, -ICO_T, 0], [1, -ICO_T, 0],
  [0, -1, ICO_T], [0, 1, ICO_T], [0, -1, -ICO_T], [0, 1, -ICO_T],
  [ICO_T, 0, -1], [ICO_T, 0, 1], [-ICO_T, 0, -1], [-ICO_T, 0, 1],
].map(([x, y, z]) => {
  const l = Math.hypot(x, y, z);
  return [x / l, y / l, z / l] as [number, number, number];
});
const ICO_F = [
  [0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11], [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8],
  [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9], [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1],
];

/** Faceted lump (jittered icosahedron), lit-from-above colour ramp bottom → top. */
function lump(
  b: Builder, cx: number, cy: number, cz: number, rx: number, ry: number, rz: number,
  bottom: RGB, top: RGB, part: number, seed: number, jitter = 0.16,
): void {
  const ids: number[] = [];
  for (let i = 0; i < 12; i++) {
    const [x, y, z] = ICO_V[i];
    const k = 1 + jit(i, seed) * 2 * jitter;
    const t = Math.min(1, Math.max(0, y * 0.55 + 0.5));
    ids.push(b.vert(cx + x * rx * k, cy + y * ry * k, cz + z * rz * k, mixC(bottom, top, t * t * (3 - 2 * t)), part));
  }
  for (const [a, c, d] of ICO_F) b.tri(ids[a], ids[c], ids[d], cx, cy, cz);
}

/** Open cone (no base cap: never seen from the maquete camera). */
function cone(
  b: Builder, cx: number, y0: number, cz: number, r: number, h: number, sides: number,
  base: RGB, tip: RGB, part: number, rot: number, seed: number, droop = 0,
): void {
  const ring: number[] = [];
  for (let i = 0; i < sides; i++) {
    const a = rot + (i / sides) * Math.PI * 2;
    const k = 1 + jit(i, seed) * 0.22;
    ring.push(b.vert(cx + Math.cos(a) * r * k, y0 - droop * (0.5 + jit(i + 7, seed)), cz + Math.sin(a) * r * k, base, part));
  }
  const apex = b.vert(cx + jit(3, seed) * r * 0.15, y0 + h, cz + jit(5, seed) * r * 0.15, tip, part);
  for (let i = 0; i < sides; i++) b.tri(ring[i], ring[(i + 1) % sides], apex, cx, y0 + h * 0.3, cz);
}

/** Tapered prism between two points (trunks, branches, cactus arms). */
function prism(
  b: Builder, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number,
  r0: number, r1: number, sides: number, c0: RGB, c1: RGB, part: number, cap = false,
): void {
  const dx = x1 - x0, dy = y1 - y0, dz = z1 - z0;
  const len = Math.hypot(dx, dy, dz) || 1;
  const ax = dx / len, ay = dy / len, az = dz / len;
  // perpendicular basis: u = normalize(axis × helper), v = axis × u
  const hx = Math.abs(ay) < 0.9 ? 0 : 1, hy = Math.abs(ay) < 0.9 ? 1 : 0;
  let ux = ay * 0 - az * hy, uy = az * hx - ax * 0, uz = ax * hy - ay * hx;
  const ul = Math.hypot(ux, uy, uz) || 1;
  ux /= ul; uy /= ul; uz /= ul;
  const vx = ay * uz - az * uy, vy = az * ux - ax * uz, vz = ax * uy - ay * ux;
  const r0i: number[] = [], r1i: number[] = [];
  for (let i = 0; i < sides; i++) {
    const a = (i / sides) * Math.PI * 2;
    const ca = Math.cos(a), sa = Math.sin(a);
    r0i.push(b.vert(x0 + (ux * ca + vx * sa) * r0, y0 + (uy * ca + vy * sa) * r0, z0 + (uz * ca + vz * sa) * r0, c0, part));
    r1i.push(b.vert(x1 + (ux * ca + vx * sa) * r1, y1 + (uy * ca + vy * sa) * r1, z1 + (uz * ca + vz * sa) * r1, c1, part));
  }
  const mx = (x0 + x1) / 2, my = (y0 + y1) / 2, mz = (z0 + z1) / 2;
  for (let i = 0; i < sides; i++) {
    const j = (i + 1) % sides;
    b.tri(r0i[i], r0i[j], r1i[j], mx, my, mz);
    b.tri(r0i[i], r1i[j], r1i[i], mx, my, mz);
  }
  if (cap) {
    const top = b.vert(x1 + ax * r1 * 0.9, y1 + ay * r1 * 0.9, z1 + az * r1 * 0.9, c1, part);
    for (let i = 0; i < sides; i++) b.tri(r1i[i], r1i[(i + 1) % sides], top, mx, my, mz);
  }
}

/** Double-sided drooping blade (palm frond, grass) from (x0,y0,z0) along an azimuth. */
function blade(
  b: Builder, x0: number, y0: number, z0: number, az: number, len: number, width: number,
  rise: number, droop: number, c0: RGB, c1: RGB, part: number,
): void {
  const dx = Math.cos(az), dz = Math.sin(az);
  const px = -dz, pz = dx;
  const mid = 0.45;
  const base = b.vert(x0, y0, z0, c0, part);
  const mxp = x0 + dx * len * mid, mzp = z0 + dz * len * mid, myp = y0 + rise;
  const l = b.vert(mxp + px * width, myp, mzp + pz * width, mixC(c0, c1, 0.5), part);
  const r = b.vert(mxp - px * width, myp - width * 0.3, mzp - pz * width, mixC(c0, c1, 0.4), part);
  const tip = b.vert(x0 + dx * len, y0 + rise - droop, z0 + dz * len, c1, part);
  b.tri2(base, l, r);
  b.tri2(l, tip, r);
}

// ------------------------------------------------------------------ palettes (sRGB)
const BARK: RGB = [112, 78, 52];
const BARK_D: RGB = [78, 54, 38];

function broadleaf(): SpeciesGeometry {
  const b = new Builder();
  prism(b, 0, 0, 0, 0.02, 0.5, 0.01, 0.075, 0.045, 5, BARK_D, BARK, PART_TRUNK);
  prism(b, 0.01, 0.34, 0, 0.16, 0.52, 0.04, 0.03, 0.02, 4, BARK, BARK, PART_TRUNK);
  lump(b, 0, 0.62, 0, 0.36, 0.3, 0.34, [40, 104, 46], [92, 168, 66], PART_LEAF, 11);
  lump(b, 0.2, 0.52, 0.1, 0.22, 0.19, 0.22, [36, 96, 44], [84, 156, 60], PART_LEAF, 12);
  lump(b, -0.19, 0.55, -0.06, 0.21, 0.19, 0.2, [38, 100, 46], [88, 160, 62], PART_LEAF, 13);
  lump(b, 0.04, 0.84, -0.03, 0.22, 0.17, 0.21, [70, 140, 58], [132, 196, 82], PART_LEAF, 14);
  return b.build();
}

function conifer(): SpeciesGeometry {
  const b = new Builder();
  prism(b, 0, 0, 0, 0, 0.2, 0, 0.06, 0.05, 5, BARK_D, BARK, PART_TRUNK);
  const tiers: [number, number, number, RGB, RGB][] = [
    [0.12, 0.42, 0.37, [22, 72, 58], [44, 116, 84]],
    [0.36, 0.38, 0.29, [28, 84, 64], [54, 132, 90]],
    [0.58, 0.42, 0.2, [36, 98, 70], [78, 156, 102]],
  ];
  tiers.forEach(([y, h, r, c0, c1], i) => cone(b, 0, y, 0, r, h, 7, c0, c1, PART_LEAF, i * 0.45, 20 + i, 0.05));
  return b.build();
}

function palm(): SpeciesGeometry {
  const b = new Builder();
  // curved, ringed trunk
  const segs = 5;
  let px = 0, py = 0;
  for (let i = 0; i < segs; i++) {
    const t0 = i / segs, t1 = (i + 1) / segs;
    const x0 = 0.16 * t0 * t0, x1 = 0.16 * t1 * t1;
    const y0 = 0.78 * t0, y1 = 0.78 * t1;
    const c: RGB = i % 2 ? [156, 118, 76] : [128, 94, 60];
    prism(b, x0, y0, 0, x1, y1, 0, 0.055 - 0.012 * t0, 0.055 - 0.012 * t1, 5, c, c, PART_TRUNK);
    px = x1; py = y1;
  }
  // coconuts
  lump(b, px + 0.03, py - 0.04, 0.03, 0.045, 0.045, 0.045, [96, 64, 36], [140, 100, 54], PART_ACCENT, 31, 0.05);
  lump(b, px - 0.03, py - 0.05, -0.02, 0.04, 0.04, 0.04, [96, 64, 36], [140, 100, 54], PART_ACCENT, 32, 0.05);
  // fronds
  const n = 7;
  for (let i = 0; i < n; i++) {
    const az = (i / n) * Math.PI * 2 + jit(i, 33) * 0.4;
    blade(b, px, py, 0, az, 0.46 + jit(i, 34) * 0.1, 0.085, 0.12, 0.3, [52, 128, 52], [118, 186, 70], PART_EVERGREEN);
  }
  blade(b, px, py, 0, 1.2, 0.3, 0.06, 0.24, 0.02, [64, 140, 56], [130, 196, 80], PART_EVERGREEN);
  return b.build();
}

function acacia(): SpeciesGeometry {
  const b = new Builder();
  prism(b, 0, 0, 0, 0.05, 0.42, 0.02, 0.05, 0.035, 5, BARK_D, [104, 80, 58], PART_TRUNK);
  prism(b, 0.05, 0.42, 0.02, 0.24, 0.6, 0.06, 0.03, 0.02, 4, [104, 80, 58], [104, 80, 58], PART_TRUNK);
  prism(b, 0.05, 0.42, 0.02, -0.18, 0.58, -0.04, 0.028, 0.02, 4, [104, 80, 58], [104, 80, 58], PART_TRUNK);
  lump(b, 0.02, 0.66, 0, 0.56, 0.12, 0.5, [88, 116, 46], [150, 168, 72], PART_LEAF, 41, 0.12);
  lump(b, 0.26, 0.62, 0.12, 0.3, 0.09, 0.28, [86, 112, 44], [140, 160, 66], PART_LEAF, 42, 0.12);
  lump(b, -0.22, 0.63, -0.08, 0.32, 0.09, 0.28, [86, 112, 44], [146, 164, 70], PART_LEAF, 43, 0.12);
  return b.build();
}

function mega(): SpeciesGeometry {
  const b = new Builder();
  // buttressed trunk
  prism(b, 0, 0, 0, 0, 0.66, 0, 0.13, 0.05, 6, [118, 96, 72], [146, 122, 92], PART_TRUNK);
  for (let i = 0; i < 4; i++) {
    const a = i * 1.57 + 0.4;
    prism(b, Math.cos(a) * 0.16, 0, Math.sin(a) * 0.16, 0, 0.2, 0, 0.03, 0.02, 3, [104, 84, 62], [118, 96, 72], PART_TRUNK);
  }
  lump(b, 0, 0.74, 0, 0.46, 0.17, 0.42, [20, 82, 42], [56, 142, 58], PART_LEAF, 51);
  lump(b, 0.24, 0.84, 0.12, 0.28, 0.14, 0.26, [30, 100, 46], [80, 164, 66], PART_ACCENT, 52);
  lump(b, -0.22, 0.86, -0.1, 0.26, 0.13, 0.25, [34, 104, 48], [88, 170, 70], PART_LEAF, 53);
  lump(b, 0.02, 0.97, 0.0, 0.22, 0.1, 0.2, [48, 124, 54], [116, 188, 78], PART_ACCENT, 54);
  return b.build();
}

function birch(): SpeciesGeometry {
  const b = new Builder();
  const bands: RGB[] = [[230, 226, 214], [64, 60, 58], [240, 236, 224], [226, 222, 210], [70, 64, 60], [236, 232, 222]];
  for (let i = 0; i < bands.length; i++) {
    const y0 = (i / bands.length) * 0.62, y1 = ((i + 1) / bands.length) * 0.62;
    prism(b, 0, y0, 0, 0, y1, 0, 0.04 - 0.012 * (i / bands.length), 0.04 - 0.012 * ((i + 1) / bands.length), 5, bands[i], bands[i], PART_TRUNK);
  }
  lump(b, 0, 0.7, 0, 0.21, 0.3, 0.2, [92, 140, 52], [168, 206, 88], PART_LEAF, 61, 0.2);
  lump(b, 0.1, 0.5, 0.05, 0.15, 0.2, 0.14, [86, 134, 50], [156, 198, 80], PART_LEAF, 62, 0.2);
  lump(b, -0.09, 0.56, -0.06, 0.14, 0.18, 0.13, [88, 136, 50], [160, 200, 84], PART_LEAF, 63, 0.2);
  return b.build();
}

function cactus(): SpeciesGeometry {
  const b = new Builder();
  const c0: RGB = [58, 116, 82], c1: RGB = [104, 168, 108];
  prism(b, 0, 0, 0, 0, 0.86, 0, 0.1, 0.085, 7, c0, c1, PART_EVERGREEN, true);
  prism(b, 0.07, 0.34, 0, 0.24, 0.38, 0, 0.055, 0.055, 6, c0, c0, PART_EVERGREEN);
  prism(b, 0.24, 0.36, 0, 0.25, 0.66, 0, 0.06, 0.05, 6, c0, c1, PART_EVERGREEN, true);
  prism(b, -0.07, 0.46, 0, -0.2, 0.5, 0.02, 0.05, 0.05, 6, c0, c0, PART_EVERGREEN);
  prism(b, -0.2, 0.48, 0.02, -0.21, 0.7, 0.02, 0.05, 0.045, 6, c0, c1, PART_EVERGREEN, true);
  lump(b, 0, 0.93, 0, 0.06, 0.04, 0.06, [184, 118, 128], [214, 164, 168], PART_ACCENT, 71, 0.05);
  return b.build();
}

function shrub(): SpeciesGeometry {
  const b = new Builder();
  lump(b, 0, 0.36, 0, 0.42, 0.34, 0.4, [70, 102, 52], [138, 160, 84], PART_LEAF, 81);
  lump(b, 0.3, 0.26, 0.14, 0.28, 0.24, 0.27, [66, 98, 50], [130, 154, 80], PART_LEAF, 82);
  lump(b, -0.28, 0.24, -0.16, 0.26, 0.22, 0.25, [68, 100, 50], [134, 158, 82], PART_LEAF, 83);
  lump(b, 0.12, 0.62, -0.08, 0.06, 0.06, 0.06, [168, 40, 54], [222, 74, 82], PART_ACCENT, 84, 0.05);
  lump(b, -0.16, 0.5, 0.16, 0.055, 0.055, 0.055, [168, 40, 54], [222, 74, 82], PART_ACCENT, 85, 0.05);
  return b.build();
}

function tuft(): SpeciesGeometry {
  const b = new Builder();
  lump(b, 0, 0.12, 0, 0.36, 0.16, 0.34, [70, 104, 80], [118, 146, 96], PART_LEAF, 91, 0.2);
  const n = 7;
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2 + jit(i, 92);
    const r = 0.12 + 0.1 * (jit(i, 93) + 0.5);
    const x = Math.cos(a) * r, z = Math.sin(a) * r;
    const lean = 0.22;
    // a blade as a thin 3-sided spike leaning outward
    const ids = [
      b.vert(x - 0.04, 0.06, z, [112, 136, 82], PART_LEAF),
      b.vert(x + 0.04, 0.06, z + 0.02, [112, 136, 82], PART_LEAF),
      b.vert(x + Math.cos(a) * lean, 0.82 + jit(i, 95) * 0.3, z + Math.sin(a) * lean, [206, 186, 104], PART_LEAF),
    ];
    b.tri2(ids[0], ids[1], ids[2]);
  }
  return b.build();
}

function cypress(): SpeciesGeometry {
  const b = new Builder();
  prism(b, 0, 0, 0, 0, 0.14, 0, 0.05, 0.045, 5, BARK_D, BARK, PART_TRUNK);
  // spindle: two cones back to back
  const c0: RGB = [26, 76, 50], c1: RGB = [58, 122, 70];
  cone(b, 0, 0.42, 0, 0.17, 0.62, 7, c0, c1, PART_LEAF, 0.2, 101);
  const ring: number[] = [];
  for (let i = 0; i < 7; i++) {
    const a = 0.2 + (i / 7) * Math.PI * 2;
    const k = 1 + jit(i, 101) * 0.22;
    ring.push(b.vert(Math.cos(a) * 0.17 * k, 0.42, Math.sin(a) * 0.17 * k, c0, PART_LEAF));
  }
  const bot = b.vert(0, 0.1, 0, [22, 64, 44], PART_LEAF);
  for (let i = 0; i < 7; i++) b.tri(ring[i], ring[(i + 1) % 7], bot, 0, 0.3, 0);
  return b.build();
}

function stonePine(): SpeciesGeometry {
  const b = new Builder();
  const bark: RGB = [138, 88, 58];
  prism(b, 0, 0, 0, 0.06, 0.6, 0.02, 0.055, 0.035, 5, [104, 66, 44], bark, PART_TRUNK);
  prism(b, 0.06, 0.52, 0.02, -0.14, 0.66, -0.02, 0.03, 0.02, 4, bark, bark, PART_TRUNK);
  lump(b, 0.06, 0.74, 0.02, 0.48, 0.15, 0.44, [30, 88, 52], [78, 146, 78], PART_LEAF, 111, 0.12);
  lump(b, -0.2, 0.7, -0.04, 0.26, 0.1, 0.24, [30, 86, 50], [72, 140, 74], PART_LEAF, 112, 0.12);
  lump(b, 0.12, 0.84, 0.0, 0.28, 0.08, 0.26, [44, 104, 58], [96, 164, 88], PART_LEAF, 113, 0.12);
  return b.build();
}

/** All species, index = Sp id. */
export function buildSpecies(): SpeciesDef[] {
  const d = (
    id: Sp, name: string, geo: SpeciesGeometry, heightMul: number, crownR: number, crownY: number,
    flags: Partial<Pick<SpeciesDef, "deciduous" | "conifer" | "savanna" | "tundra" | "flowers" | "windMul">> = {},
  ): SpeciesDef => ({
    id, name, geo, heightMul, crownR, crownY,
    deciduous: flags.deciduous ?? 0,
    conifer: flags.conifer ?? 0,
    savanna: flags.savanna ?? 0,
    tundra: flags.tundra ?? 0,
    flowers: flags.flowers ?? 0,
    windMul: flags.windMul ?? 1,
  });
  return [
    d(Sp.Broadleaf, "broadleaf", broadleaf(), 1.0, 0.38, 0.62, { deciduous: 1 }),
    d(Sp.Conifer, "conifer", conifer(), 1.12, 0.32, 0.4, { conifer: 1, windMul: 0.7 }),
    d(Sp.Palm, "palm", palm(), 1.1, 0.4, 0.75, { windMul: 1.6 }),
    d(Sp.Acacia, "acacia", acacia(), 0.88, 0.5, 0.64, { savanna: 1, windMul: 0.8 }),
    d(Sp.Mega, "mega", mega(), 1.25, 0.44, 0.78, { flowers: 1, windMul: 0.6 }),
    d(Sp.Birch, "birch", birch(), 1.0, 0.24, 0.62, { deciduous: 1, windMul: 1.4 }),
    d(Sp.Cactus, "cactus", cactus(), 0.62, 0.2, 0.5, { flowers: 1, windMul: 0.08 }),
    d(Sp.Shrub, "shrub", shrub(), 0.5, 0.42, 0.35, { deciduous: 0.5, savanna: 0.6, windMul: 0.7 }),
    d(Sp.Tuft, "tuft", tuft(), 0.4, 0.38, 0.2, { tundra: 1, windMul: 1.8 }),
    d(Sp.Cypress, "cypress", cypress(), 1.22, 0.18, 0.5, { windMul: 0.8 }),
    d(Sp.StonePine, "stonePine", stonePine(), 1.0, 0.46, 0.74, { windMul: 0.7 }),
  ];
}
