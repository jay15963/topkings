/**
 * Procedural monument geometry (unit space: y up from the ground, ~1 tall, ~1 wide; built once in code).
 * Attributes: position, aPart (material part id, see PART), aUv (u around / along, v up the part).
 * Low-poly and faceted on purpose (flat shading comes from derivatives in the fragment shader).
 */
import * as THREE from "three";

export const PART = {
  rock: 0,
  glow: 1,
  petal: 2,
  gold: 3,
  crystal: 4,
  violet: 5,
  violetCrystal: 6,
  stone: 7,
} as const;

/** Deterministic hash 0..1 (no Math.random: geometry is identical on every load). */
function h1(n: number): number {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return s - Math.floor(s);
}

class Builder {
  pos: number[] = [];
  part: number[] = [];
  uv: number[] = [];
  idx: number[] = [];

  get count(): number {
    return this.pos.length / 3;
  }

  /** Apply a matrix to vertices added since `from`. */
  transform(from: number, m: THREE.Matrix4): void {
    const v = new THREE.Vector3();
    for (let i = from; i < this.count; i++) {
      v.set(this.pos[i * 3], this.pos[i * 3 + 1], this.pos[i * 3 + 2]).applyMatrix4(m);
      this.pos[i * 3] = v.x;
      this.pos[i * 3 + 1] = v.y;
      this.pos[i * 3 + 2] = v.z;
    }
  }

  /**
   * Surface of revolution. profile = [radius, y] from bottom to top; segs around; jitter = radial noise.
   * parts: one part id per profile ring (or one for all). v of uv runs 0..1 along the profile.
   */
  lathe(profile: [number, number][], segs: number, parts: number | number[], jitter = 0, seed = 0, twist = 0): number {
    const from = this.count;
    const n = profile.length;
    for (let j = 0; j < n; j++) {
      const [r, y] = profile[j];
      const pid = Array.isArray(parts) ? parts[j] : parts;
      for (let i = 0; i <= segs; i++) {
        const ii = i % segs;
        const a = (i / segs) * Math.PI * 2 + twist * j;
        const jr = r * (1 + jitter * (h1(seed + ii * 7.13 + j * 31.7) - 0.5) * 2);
        this.pos.push(Math.cos(a) * jr, y, Math.sin(a) * jr);
        this.part.push(pid);
        this.uv.push(i / segs, j / (n - 1));
      }
    }
    for (let j = 0; j < n - 1; j++) {
      for (let i = 0; i < segs; i++) {
        const a = from + j * (segs + 1) + i;
        const b = a + 1;
        const c = a + segs + 1;
        const d = c + 1;
        this.idx.push(a, c, b, b, c, d);
      }
    }
    return from;
  }

  /** Grid patch from a function (u, v in 0..1) → position. */
  patch(nu: number, nv: number, part: number, fn: (u: number, v: number) => [number, number, number]): number {
    const from = this.count;
    for (let j = 0; j <= nv; j++) {
      for (let i = 0; i <= nu; i++) {
        const u = i / nu;
        const v = j / nv;
        this.pos.push(...fn(u, v));
        this.part.push(part);
        this.uv.push(u, v);
      }
    }
    for (let j = 0; j < nv; j++) {
      for (let i = 0; i < nu; i++) {
        const a = from + j * (nu + 1) + i;
        const b = a + 1;
        const c = a + nu + 1;
        const d = c + 1;
        this.idx.push(a, c, b, b, c, d);
      }
    }
    return from;
  }

  /** Slanted, slightly tapered stone block (8 corners); y from 0 to h. uv.v = height fraction. */
  slab(w: number, d: number, h: number, taper: number, part: number, capPart?: number): number {
    const from = this.count;
    const hw = w / 2;
    const hd = d / 2;
    const tw = hw * taper;
    const td = hd * taper;
    // 4 side faces as separate quads (sharp edges), plus a top
    const bot: [number, number, number][] = [
      [-hw, 0, -hd],
      [hw, 0, -hd],
      [hw, 0, hd],
      [-hw, 0, hd],
    ];
    const top: [number, number, number][] = [
      [-tw, h, -td],
      [tw, h, -td],
      [tw, h, td],
      [-tw, h, td],
    ];
    for (let k = 0; k < 4; k++) {
      const k2 = (k + 1) % 4;
      const b = this.count;
      this.pos.push(...bot[k], ...bot[k2], ...top[k], ...top[k2]);
      this.part.push(part, part, part, part);
      this.uv.push(k / 4, 0, (k + 1) / 4, 0, k / 4, 1, (k + 1) / 4, 1);
      this.idx.push(b, b + 2, b + 1, b + 1, b + 2, b + 3);
    }
    const t = this.count;
    const cp = capPart ?? part;
    for (const p of top) {
      this.pos.push(p[0], p[1] + h * 0.08, p[2]);
      this.part.push(cp);
      this.uv.push(0.5, 1);
    }
    this.pos.push(0, h * 1.18, 0);
    this.part.push(cp);
    this.uv.push(0.5, 1);
    for (let k = 0; k < 4; k++) this.idx.push(t + k, t + 4, t + ((k + 1) % 4));
    // bevel ring between body top and cap
    for (let k = 0; k < 4; k++) {
      const k2 = (k + 1) % 4;
      const b = this.count;
      this.pos.push(...top[k], ...top[k2]);
      this.part.push(part, part);
      this.uv.push(k / 4, 1, (k + 1) / 4, 1);
      this.idx.push(b, t + k, b + 1, b + 1, t + k, t + k2);
    }
    return from;
  }

  /** Crystal: hexagonal bipyramid-ish prism (point at both ends). */
  crystal(r: number, h: number, part: number, seed: number): number {
    return this.lathe(
      [
        [0.0, -0.12 * h],
        [r, 0.08 * h],
        [r * 0.82, 0.74 * h],
        [0.0, h],
      ],
      6,
      part,
      0.12,
      seed,
    );
  }

  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute("aPart", new THREE.Float32BufferAttribute(this.part, 1));
    g.setAttribute("aUv", new THREE.Float32BufferAttribute(this.uv, 2));
    g.setIndex(this.idx);
    g.computeBoundingSphere();
    return g;
  }
}

const m4 = () => new THREE.Matrix4();
const TRS = (x: number, y: number, z: number, rx: number, ry: number, rz: number, s = 1) =>
  m4().compose(
    new THREE.Vector3(x, y, z),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz, "YXZ")),
    new THREE.Vector3(s, s, s),
  );

/** Fornalha ridge pattern around the cone (mirror of fRidgePhase() in monuments.ts): −1 gully … +1 crest. */
function fornalhaRidge(a: number): number {
  return Math.sin(9 * a + 0.8 * Math.sin(3 * a + 1.3));
}

/**
 * Fornalha: a layered stratovolcano (concave flanks, radial ridges and gullies, stepped strata),
 * a lipped crater around a lava lake, and a parasitic spatter cone. Lava rivulets, strata colour and
 * the lake crust are painted in the shader from the local position. Unit space: ground ring r ≈ 1.16,
 * rim at y = 0.7 (fixed km per unit in lumeTypeKm, monuments.ts).
 */
export function buildFornalha(): THREE.BufferGeometry {
  const b = new Builder();
  const segs = 44;
  const profile: [number, number][] = [
    [1.55, -0.7],
    [1.28, -0.06],
    [1.16, 0.0],
    [1.0, 0.05],
    [0.85, 0.11],
    [0.71, 0.18],
    [0.58, 0.27],
    [0.47, 0.37],
    [0.38, 0.47],
    [0.31, 0.56],
    [0.26, 0.64],
    [0.235, 0.7],
    [0.205, 0.705],
    [0.175, 0.64],
    [0.14, 0.585],
    [0.1, 0.575],
    [0.0, 0.578],
  ];
  const from = b.lathe(profile, segs, 0, 0, 0);
  // ridges and gullies on the flanks, plus stepped strata (every other ring pushed out a little)
  for (let j = 0; j < profile.length; j++) {
    const y = profile[j][1];
    const flank = y > 0 && y < 0.69 ? Math.pow(Math.sin(Math.PI * Math.min(1, y / 0.69)), 0.7) : 0;
    const step = j >= 2 && j <= 10 && j % 2 === 1 ? 0.025 : 0;
    for (let i = 0; i <= segs; i++) {
      const vi = from + j * (segs + 1) + i;
      const a = ((i % segs) / segs) * Math.PI * 2;
      const noise = (h1((i % segs) * 3.7 + j * 11.3) - 0.5) * 0.05;
      const k = 1 + flank * (0.085 * fornalhaRidge(a) + noise) + step;
      b.pos[vi * 3] *= k;
      b.pos[vi * 3 + 2] *= k;
    }
  }
  // a parasitic spatter cone on the lower flank (uv.v offset by 2 marks it for the shader)
  const pf = b.lathe(
    [
      [0.34, -0.25],
      [0.28, 0.0],
      [0.19, 0.08],
      [0.12, 0.14],
      [0.09, 0.15],
      [0.06, 0.12],
      [0.0, 0.115],
    ],
    14,
    [0, 0, 0, 0, 0, 1, 1],
    0.08,
    9.4,
  );
  for (let i = pf; i < b.count; i++) b.uv[i * 2 + 1] += 2;
  b.transform(pf, TRS(0.74, 0.07, 0.4, 0, 0.6, 0));
  return b.build();
}

/** Encontro: a lotus of light, two rings of cupped petals around a glowing heart, on a gold lily pad. */
export function buildEncontro(): THREE.BufferGeometry {
  const b = new Builder();
  // gold-rimmed pad
  b.lathe(
    [
      [1.02, -0.3],
      [1.02, 0.02],
      [0.96, 0.06],
      [0.0, 0.07],
    ],
    20,
    [3, 3, 3, 3],
    0.02,
    1.7,
  );
  const ring = (count: number, r0: number, len: number, wid: number, rise0: number, rise1: number, off: number, y0: number) => {
    for (let k = 0; k < count; k++) {
      const a = (k / count) * Math.PI * 2 + off;
      const from = b.patch(6, 4, PART.petal, (u, v) => {
        const ang = rise0 + (rise1 - rise0) * u * u;
        // integrate the curve approximately: radial out and up
        const rr = r0 + len * u * Math.cos(ang);
        const yy = y0 + len * u * Math.sin(ang) * 1.05;
        const w = wid * Math.sin(Math.PI * Math.pow(u, 0.72)) * (1 - 0.15 * u);
        const s = (v - 0.5) * 2;
        const cup = s * s * 0.06 * Math.sin(Math.PI * u);
        return [rr, yy + cup, s * w];
      });
      b.transform(from, TRS(0, 0, 0, 0, -a, 0));
    }
  };
  ring(9, 0.18, 0.86, 0.26, 0.28, 0.8, 0, 0.07);
  ring(7, 0.1, 0.6, 0.2, 0.75, 1.25, 0.35, 0.1);
  // heart
  const h = b.lathe(
    [
      [0.0, 0.08],
      [0.16, 0.16],
      [0.2, 0.3],
      [0.14, 0.42],
      [0.0, 0.47],
    ],
    10,
    PART.glow,
  );
  void h;
  return b.build();
}

/** Agulha: a crystal-and-gold spire on a rock pedestal, with satellite crystals and gold bands. */
export function buildAgulha(): THREE.BufferGeometry {
  const b = new Builder();
  b.lathe(
    [
      [0.62, -0.9],
      [0.48, -0.02],
      [0.4, 0.1],
      [0.26, 0.18],
      [0.0, 0.2],
    ],
    9,
    PART.rock,
    0.14,
    5.5,
  );
  const main = b.crystal(0.17, 2.0, PART.crystal, 2.2);
  b.transform(main, TRS(0, 0.12, 0, 0, 0.2, 0));
  const sats: [number, number, number, number][] = [
    [0.22, 0.0, 0.62, 0.5],
    [-0.2, 0.12, 0.5, -0.45],
    [0.06, -0.24, 0.42, 0.35],
    [-0.1, 0.24, 0.36, -0.3],
  ];
  sats.forEach(([x, z, s, tilt], i) => {
    const f = b.crystal(0.16, 1.0, PART.crystal, 7 + i);
    const ang = Math.atan2(z, x);
    b.transform(f, TRS(x, 0.1, z, 0, -ang, -tilt, s));
  });
  // gold bands around the main crystal
  for (const [y, r] of [
    [0.55, 0.185],
    [1.1, 0.17],
    [1.62, 0.155],
  ] as [number, number][]) {
    b.lathe(
      [
        [r * 0.98, y - 0.045],
        [r * 1.14, y - 0.02],
        [r * 1.14, y + 0.02],
        [r * 0.98, y + 0.045],
      ],
      6,
      PART.gold,
    );
  }
  // gold finial ring at the pedestal
  b.lathe(
    [
      [0.34, 0.15],
      [0.4, 0.2],
      [0.36, 0.25],
      [0.24, 0.24],
    ],
    12,
    PART.gold,
  );
  return b.build();
}

/** Fenda: two rows of slanted red-rock slabs flanking a glowing gold rift. */
export function buildFenda(): THREE.BufferGeometry {
  const b = new Builder();
  for (let i = -4; i <= 4; i++) {
    for (const sd of [-1, 1]) {
      const r = h1(i * 3.3 + sd * 1.7);
      const hgt = 0.22 + 0.32 * r * (1 - Math.abs(i) / 6);
      const f = b.slab(0.2 + 0.06 * r, 0.14, hgt, 0.62, PART.rock, PART.rock);
      const x = i * 0.19 + (r - 0.5) * 0.06;
      const z = sd * (0.2 + 0.05 * h1(i * 7.1 + sd));
      b.transform(f, TRS(x, -0.06, z, sd * (0.32 + 0.2 * r), (r - 0.5) * 0.5, 0));
    }
  }
  // glowing floor of the rift (jagged strip)
  b.patch(18, 1, PART.glow, (u, v) => {
    const x = (u - 0.5) * 1.8;
    const j = (h1(Math.round(u * 18) * 5.1) - 0.5) * 0.06;
    const w = 0.1 * Math.sin(Math.PI * u) + 0.02;
    return [x, 0.015, (v - 0.5) * 2 * w + j];
  });
  return b.build();
}

/** Véu: a ring of standing stones with gold caps around an aurora-green altar flame. */
export function buildVeu(): THREE.BufferGeometry {
  const b = new Builder();
  const n = 7;
  for (let k = 0; k < n; k++) {
    const a = (k / n) * Math.PI * 2;
    const r = h1(k * 2.7);
    const f = b.slab(0.16, 0.11, 0.34 + 0.18 * r, 0.7, PART.stone, PART.gold);
    b.transform(f, TRS(Math.cos(a) * 0.62, -0.08, Math.sin(a) * 0.62, (r - 0.5) * 0.2, -a, 0));
  }
  // central altar
  const c = b.lathe(
    [
      [0.3, -0.3],
      [0.28, 0.06],
      [0.2, 0.1],
      [0.0, 0.1],
    ],
    7,
    [7, 7, 1, 1],
    0.1,
    4.4,
  );
  void c;
  return b.build();
}

/** Cicatriz: a jagged impact crater rim around a pool of silver-violet Forasteiro light, with floating shards. */
export function buildCicatriz(): THREE.BufferGeometry {
  const b = new Builder();
  const segs = 18;
  const from = b.lathe(
    [
      [1.45, -0.9],
      [1.12, -0.08],
      [0.86, 0.14],
      [0.7, 0.2],
      [0.6, 0.1],
      [0.5, -0.02],
      [0.28, -0.06],
      [0.0, -0.07],
    ],
    segs,
    [0, 0, 0, 0, 0, 5, 5, 5],
    0.06,
    8.8,
  );
  // jag the rim height
  for (let j = 2; j <= 4; j++) {
    for (let i = 0; i <= segs; i++) {
      const vi = from + j * (segs + 1) + i;
      b.pos[vi * 3 + 1] += (h1((i % segs) * 4.7) - 0.4) * 0.12;
    }
  }
  const shards: [number, number, number, number][] = [
    [0.0, 0.0, 0.5, 0.1],
    [0.16, 0.08, 0.34, 0.55],
    [-0.12, 0.12, 0.3, -0.5],
    [0.02, -0.17, 0.28, 0.4],
  ];
  shards.forEach(([x, z, s, t], i) => {
    const f = b.crystal(0.15, 1.0, PART.violetCrystal, 13 + i);
    b.transform(f, TRS(x, 0.05, z, t * 0.6, i * 1.3, t, s));
  });
  return b.build();
}
