/**
 * render-econ: miniature kits authored in code (footprint 1 = the kit's KIT_FOOTPRINT_KM; x, z in
 * [−0.5, 0.5], y up in the same units, scaled by HEIGHT_K × footprint × exaggeration in the shader).
 * Attributes: position, normal (flat), aPart (material slot), aAnim (kind, seed).
 *   parts: 0 dirt pad · 1 timber · 2 accent (good / Feira colour) · 3 stone · 4 white · 5 foliage · 6 smoke · 7 dark/water
 *   anim:  0 none · 1 grazing animal · 2 smoke puff · 3 waving pennant · 4 glowing ore · 5 bobbing hull
 */
import * as THREE from "three";
import { KIT, KIT_COUNT } from "./style";

export const PART = { dirt: 0, timber: 1, accent: 2, stone: 3, white: 4, foliage: 5, smoke: 6, dark: 7 } as const;
export const ANIM = { none: 0, graze: 1, smoke: 2, flap: 3, glow: 4, bob: 5 } as const;

class Kit {
  pos: number[] = [];
  nrm: number[] = [];
  part: number[] = [];
  anim: number[] = [];
  private p = 0;
  private a = 0;
  private s = 0;
  set(part: number, anim = 0, seed = 0): this {
    this.p = part;
    this.a = anim;
    this.s = seed;
    return this;
  }
  tri(a: number[], b: number[], c: number[]): void {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz) || 1;
    nx /= l;
    ny /= l;
    nz /= l;
    for (const q of [a, b, c]) {
      this.pos.push(q[0], q[1], q[2]);
      this.nrm.push(nx, ny, nz);
      this.part.push(this.p);
      this.anim.push(this.a, this.s);
    }
  }
  quad(a: number[], b: number[], c: number[], d: number[]): void {
    this.tri(a, b, c);
    this.tri(a, c, d);
  }
  /** Axis box centred at (cx, cz), base at y0. Optional yaw (radians). */
  box(cx: number, y0: number, cz: number, sx: number, sy: number, sz: number, yaw = 0): void {
    const c = Math.cos(yaw), s = Math.sin(yaw);
    const P = (x: number, y: number, z: number) => [cx + x * c - z * s, y0 + y, cz + x * s + z * c];
    const hx = sx / 2, hz = sz / 2;
    const v = [P(-hx, 0, -hz), P(hx, 0, -hz), P(hx, 0, hz), P(-hx, 0, hz), P(-hx, sy, -hz), P(hx, sy, -hz), P(hx, sy, hz), P(-hx, sy, hz)];
    this.quad(v[4], v[7], v[6], v[5]); // top
    this.quad(v[3], v[2], v[6], v[7]); // +z
    this.quad(v[1], v[0], v[4], v[5]); // −z
    this.quad(v[2], v[1], v[5], v[6]); // +x
    this.quad(v[0], v[3], v[7], v[4]); // −x
  }
  /** Cone / pyramid with n sides (n = 4 → tent roof). */
  cone(cx: number, y0: number, cz: number, r: number, h: number, n = 7, rot = 0): void {
    const apex = [cx, y0 + h, cz];
    for (let i = 0; i < n; i++) {
      const a0 = rot + (i / n) * Math.PI * 2, a1 = rot + ((i + 1) / n) * Math.PI * 2;
      this.tri([cx + Math.cos(a1) * r, y0, cz + Math.sin(a1) * r], [cx + Math.cos(a0) * r, y0, cz + Math.sin(a0) * r], apex);
    }
  }
  /** Low cylinder (flat disc when h is small). */
  cyl(cx: number, y0: number, cz: number, r: number, h: number, n = 10, rz = r): void {
    for (let i = 0; i < n; i++) {
      const a0 = (i / n) * Math.PI * 2, a1 = ((i + 1) / n) * Math.PI * 2;
      const p0 = [cx + Math.cos(a0) * r, y0, cz + Math.sin(a0) * rz], p1 = [cx + Math.cos(a1) * r, y0, cz + Math.sin(a1) * rz];
      const q0 = [p0[0], y0 + h, p0[2]], q1 = [p1[0], y0 + h, p1[2]];
      this.quad(p1, p0, q0, q1);
      this.tri([cx, y0 + h, cz], q1, q0);
    }
  }
  /** Rough ball (octahedron squashed), for foliage, puffs and heaps. */
  ball(cx: number, cy: number, cz: number, r: number, ry = r): void {
    const t = [cx, cy + ry, cz], b = [cx, cy - ry, cz];
    const ring = [0, 1, 2, 3, 4, 5].map((i) => {
      const a = (i / 6) * Math.PI * 2;
      return [cx + Math.cos(a) * r, cy, cz + Math.sin(a) * r];
    });
    for (let i = 0; i < 6; i++) {
      const p = ring[i], q = ring[(i + 1) % 6];
      this.tri(q, p, t);
      this.tri(p, q, b);
    }
  }
  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute("normal", new THREE.Float32BufferAttribute(this.nrm, 3));
    g.setAttribute("aPart", new THREE.Float32BufferAttribute(this.part, 1));
    g.setAttribute("aAnim", new THREE.Float32BufferAttribute(this.anim, 2));
    return g;
  }
}

/** Deterministic pseudo-random for authoring. */
function rnd(i: number): number {
  const x = Math.sin(i * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
}

function pad(k: Kit, r = 0.46, part: number = PART.dirt): void {
  k.set(part).cyl(0, 0, 0, r, 0.004, 12, r * 0.85);
}

function mine(): Kit {
  const k = new Kit();
  pad(k);
  // spoil heap (grey) and three glowing ore heaps
  k.set(PART.stone).cone(-0.24, 0, 0.18, 0.15, 0.09, 7);
  for (let i = 0; i < 3; i++) k.set(PART.accent, ANIM.glow, i).cone(0.06 + i * 0.12, 0, 0.2 - i * 0.05, 0.08, 0.07, 6, i);
  // timber headframe over the shaft
  k.set(PART.dark).box(-0.05, 0, -0.12, 0.14, 0.008, 0.14);
  k.set(PART.timber);
  k.box(-0.12, 0, -0.18, 0.025, 0.26, 0.025, 0.25);
  k.box(0.02, 0, -0.18, 0.025, 0.26, 0.025, -0.25);
  k.box(-0.12, 0, -0.06, 0.025, 0.26, 0.025, 0.25);
  k.box(0.02, 0, -0.06, 0.025, 0.26, 0.025, -0.25);
  k.box(-0.05, 0.25, -0.12, 0.22, 0.03, 0.16);
  k.set(PART.stone).cyl(-0.05, 0.28, -0.12, 0.05, 0.02, 8);
  // tool shed + a cart of ore
  k.set(PART.timber).box(0.25, 0, -0.18, 0.16, 0.08, 0.12);
  k.set(PART.accent, ANIM.none).cone(0.25, 0.08, -0.18, 0.11, 0.05, 4, Math.PI / 4);
  k.set(PART.timber).box(0.18, 0, 0.02, 0.1, 0.04, 0.06);
  k.set(PART.accent, ANIM.glow, 7).ball(0.18, 0.05, 0.02, 0.04, 0.025);
  return k;
}

function pans(): Kit {
  const k = new Kit();
  pad(k, 0.48);
  for (let i = 0; i < 3; i++)
    for (let j = 0; j < 3; j++) {
      const x = -0.27 + i * 0.25, z = -0.24 + j * 0.24;
      const wet = (i + j) % 3 === 0;
      k.set(PART.stone).box(x, 0, z, 0.23, 0.01, 0.22);
      k.set(wet ? PART.dark : PART.white).box(x, 0.004, z, 0.19, 0.01, 0.18);
    }
  for (let i = 0; i < 5; i++) k.set(PART.white, ANIM.glow, i).cone(-0.36 + rnd(i) * 0.7, 0, 0.36 + rnd(i + 9) * 0.06, 0.06, 0.07, 6);
  k.set(PART.timber).box(0.38, 0, -0.34, 0.1, 0.07, 0.08);
  return k;
}

function herd(): Kit {
  const k = new Kit();
  k.set(PART.foliage).cyl(0, 0, 0, 0.48, 0.003, 12, 0.42);
  // fence posts
  k.set(PART.timber);
  for (let i = 0; i < 14; i++) {
    const a = (i / 14) * Math.PI * 2;
    k.box(Math.cos(a) * 0.44, 0, Math.sin(a) * 0.38, 0.016, 0.05, 0.016);
  }
  for (let i = 0; i < 8; i++) {
    const x = (rnd(i * 3) - 0.5) * 0.55, z = (rnd(i * 3 + 1) - 0.5) * 0.45, yaw = rnd(i * 3 + 2) * 6.28;
    k.set(PART.accent, ANIM.graze, i + 1);
    k.box(x, 0.03, z, 0.11, 0.05, 0.045, yaw);
    k.box(x + Math.cos(yaw) * 0.065, 0.055, z + Math.sin(yaw) * 0.065, 0.04, 0.035, 0.03, yaw);
    k.set(PART.dark, ANIM.graze, i + 1);
    for (const [lx, lz] of [[-0.035, -0.015], [0.035, 0.015], [-0.035, 0.015], [0.035, -0.015]]) {
      k.box(x + lx * Math.cos(yaw) - lz * Math.sin(yaw), 0, z + lx * Math.sin(yaw) + lz * Math.cos(yaw), 0.012, 0.032, 0.012);
    }
  }
  k.set(PART.timber).box(0.3, 0, -0.3, 0.14, 0.07, 0.1);
  k.set(PART.accent).cone(0.3, 0.07, -0.3, 0.1, 0.05, 4, Math.PI / 4);
  return k;
}

function grove(): Kit {
  const k = new Kit();
  pad(k, 0.47, PART.dirt);
  for (let i = 0; i < 9; i++) {
    const row = i % 3, col = Math.floor(i / 3);
    const x = -0.28 + col * 0.28 + (rnd(i) - 0.5) * 0.06, z = -0.26 + row * 0.26 + (rnd(i + 20) - 0.5) * 0.06;
    k.set(PART.timber).box(x, 0, z, 0.025, 0.08, 0.025);
    k.set(PART.foliage).ball(x, 0.13, z, 0.1, 0.075);
    k.set(PART.accent).ball(x + 0.04, 0.17, z - 0.03, 0.03);
    k.set(PART.accent).ball(x - 0.04, 0.12, z + 0.04, 0.025);
  }
  // incense smoke puffs (shader keeps them only for incenso)
  for (let i = 0; i < 4; i++) k.set(PART.smoke, ANIM.smoke, i).ball(0.36, 0.03, 0.34, 0.05);
  k.set(PART.stone).cyl(0.36, 0, 0.34, 0.05, 0.03, 8);
  return k;
}

function kiln(): Kit {
  const k = new Kit();
  pad(k, 0.45);
  k.set(PART.stone).cyl(0, 0, 0, 0.16, 0.08, 10);
  k.set(PART.stone).cone(0, 0.08, 0, 0.16, 0.12, 10);
  k.set(PART.accent, ANIM.glow, 3).box(0, 0, 0.15, 0.06, 0.05, 0.04);
  for (let i = 0; i < 3; i++) k.set(PART.timber).box(-0.3, i * 0.035, -0.18 + i * 0.01, 0.2, 0.035, 0.12);
  k.set(PART.timber).box(0.28, 0, -0.22, 0.2, 0.05, 0.1);
  for (let i = 0; i < 5; i++) k.set(PART.smoke, ANIM.smoke, i).ball(0, 0.2, 0, 0.06);
  return k;
}

function quarry(): Kit {
  const k = new Kit();
  pad(k, 0.46, PART.stone);
  for (let s = 0; s < 3; s++) k.set(PART.accent).box(-0.08 + s * 0.06, 0, -0.08 + s * 0.04, 0.6 - s * 0.16, 0.05 * (3 - s), 0.5 - s * 0.14);
  for (let i = 0; i < 6; i++) k.set(PART.accent).box(0.3 + (rnd(i) - 0.5) * 0.1, 0, 0.3 - i * 0.05, 0.05, 0.04, 0.05, rnd(i) * 3);
  k.set(PART.timber);
  k.box(-0.36, 0, 0.3, 0.025, 0.3, 0.025);
  k.box(-0.26, 0.28, 0.3, 0.22, 0.02, 0.02);
  return k;
}

function fields(): Kit {
  const k = new Kit();
  for (let i = 0; i < 6; i++) {
    k.set(i % 2 ? PART.accent : PART.foliage).box(-0.4 + i * 0.16, 0, 0, 0.14, 0.012 + (i % 2) * 0.01, 0.8);
  }
  k.set(PART.timber).box(0.4, 0, -0.32, 0.12, 0.07, 0.1);
  k.set(PART.accent).cone(0.4, 0.07, -0.32, 0.09, 0.05, 4, Math.PI / 4);
  return k;
}

function boats(): Kit {
  const k = new Kit();
  for (let i = 0; i < 3; i++) {
    const x = -0.25 + i * 0.25, z = (rnd(i) - 0.5) * 0.4;
    k.set(PART.timber, ANIM.bob, i).box(x, 0, z, 0.16, 0.03, 0.05, 0.4);
    k.set(PART.white, ANIM.bob, i).box(x, 0.03, z, 0.01, 0.12, 0.08, 0.4);
  }
  return k;
}

function tent(): Kit {
  const k = new Kit();
  pad(k, 0.5);
  k.set(PART.timber);
  for (const [x, z] of [[-0.2, -0.2], [0.2, -0.2], [0.2, 0.2], [-0.2, 0.2]]) k.box(x, 0, z, 0.03, 0.16, 0.03);
  k.set(PART.accent).cone(0, 0.16, 0, 0.36, 0.16, 4, Math.PI / 4);
  k.set(PART.white).cone(0, 0.16, 0, 0.3, 0.13, 8);
  // pole and pennant
  k.set(PART.timber).box(0, 0.3, 0, 0.018, 0.2, 0.018);
  k.set(PART.accent, ANIM.flap, 1).quad([0, 0.5, 0], [0.16, 0.48, 0], [0.16, 0.44, 0], [0, 0.42, 0]);
  k.set(PART.accent, ANIM.flap, 1).quad([0, 0.42, 0], [0.16, 0.44, 0], [0.16, 0.48, 0], [0, 0.5, 0]);
  // crates and amphorae around
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2 + 0.3;
    if (i % 2) k.set(PART.timber).box(Math.cos(a) * 0.38, 0, Math.sin(a) * 0.38, 0.07, 0.06, 0.07, a);
    else k.set(PART.accent).ball(Math.cos(a) * 0.38, 0.04, Math.sin(a) * 0.38, 0.035, 0.045);
  }
  return k;
}

function caravan(): Kit {
  // faces +x
  const k = new Kit();
  k.set(PART.accent).box(0.18, 0.06, 0, 0.22, 0.12, 0.1);
  k.set(PART.dark).box(0.32, 0.12, 0, 0.08, 0.06, 0.06);
  k.set(PART.dark);
  for (const [x, z] of [[0.1, -0.04], [0.26, -0.04], [0.1, 0.04], [0.26, 0.04]]) k.box(x, 0, z, 0.025, 0.07, 0.025);
  k.set(PART.timber).box(-0.16, 0.05, 0, 0.32, 0.06, 0.22);
  k.set(PART.white).cyl(-0.16, 0.11, 0, 0.11, 0.1, 8, 0.1);
  k.set(PART.dark).cyl(-0.08, 0, 0.12, 0.05, 0.02, 8);
  k.set(PART.dark).cyl(-0.24, 0, 0.12, 0.05, 0.02, 8);
  return k;
}

function barge(): Kit {
  const k = new Kit();
  k.set(PART.timber, ANIM.bob, 0).box(0, 0, 0, 0.6, 0.05, 0.22);
  k.set(PART.accent, ANIM.bob, 0).box(-0.08, 0.05, 0, 0.28, 0.07, 0.16);
  k.set(PART.timber, ANIM.bob, 0).box(0.26, 0.05, 0, 0.02, 0.18, 0.02);
  return k;
}

function ship(): Kit {
  const k = new Kit();
  k.set(PART.timber, ANIM.bob, 0);
  k.box(0, 0, 0, 0.56, 0.07, 0.18);
  k.tri([0.28, 0, -0.09], [0.28, 0.07, -0.09], [0.44, 0.08, 0]);
  k.tri([0.28, 0.07, 0.09], [0.28, 0, 0.09], [0.44, 0.08, 0]);
  k.box(0, 0.07, 0, 0.025, 0.42, 0.025);
  k.set(PART.white, ANIM.bob, 0);
  k.quad([0.02, 0.15, -0.2], [0.02, 0.15, 0.2], [0.02, 0.46, 0.17], [0.02, 0.46, -0.17]);
  k.quad([0.0, 0.46, -0.17], [0.0, 0.46, 0.17], [0.0, 0.15, 0.2], [0.0, 0.15, -0.2]);
  k.set(PART.accent, ANIM.flap, 2).quad([0, 0.52, 0], [0.12, 0.5, 0], [0.12, 0.47, 0], [0, 0.48, 0]);
  return k;
}

/** All kits, indexed by KIT id. */
export function buildKits(): THREE.BufferGeometry[] {
  const out: THREE.BufferGeometry[] = new Array(KIT_COUNT);
  out[KIT.mine] = mine().build();
  out[KIT.pans] = pans().build();
  out[KIT.herd] = herd().build();
  out[KIT.grove] = grove().build();
  out[KIT.kiln] = kiln().build();
  out[KIT.quarry] = quarry().build();
  out[KIT.fields] = fields().build();
  out[KIT.boats] = boats().build();
  out[KIT.tent] = tent().build();
  out[KIT.caravan] = caravan().build();
  out[KIT.barge] = barge().build();
  out[KIT.ship] = ship().build();
  return out;
}
