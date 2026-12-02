/**
 * render-armies props (docs/M2-SPEC.md §7.2, M2a-2/3): one instanced kit holding three painted toys,
 * picked per instance — a siege tent (pavilion with a striped roof in the besieger's colour, a
 * pennant, a lantern glow at night), an ox cart (colonists: canvas tilt, spoked wheels, an ox) and a
 * small sail boat (embarked hosts: planked hull, mast, a sail in the realm's colour). Fixed km size
 * like the miniatures (the CPU passes the footprint in km × unitScale). One draw call.
 */
import * as THREE from "three";
import { LUME_GLSL, LUME_TAIL } from "../lume/glsl";
import { ARMY_GLSL } from "./shaders";

export const PROP = { tent: 0, cart: 1, boat: 2, wolves: 3, colosso: 4, serpe: 5, standard: 6 } as const;
/** Part codes inside the kit (fragment colouring). */
const P = {
  canvas: 0, roof: 1, wood: 2, pennant: 3, hull: 4, deck: 5, sail: 6, wheel: 7, ox: 8, horn: 9, cover: 10,
  // M2b: tamed Rascunhos (hide/stone, swinging limbs with aUv = (phase, hip y), glowing eyes, Lume seams,
  // the realm's harness) and the hero standard (gold-trimmed banner, gold finial)
  beast: 11, limb: 12, eye: 13, gold: 14, banner: 15, seam: 16, harness: 17,
} as const;

class KitBuilder {
  pos: number[] = [];
  nor: number[] = [];
  prop: number[] = [];
  part: number[] = [];
  uv: number[] = [];

  tri(a: number[], b: number[], c: number[], prop: number, part: number, ua: number[] = [0, 0], ub: number[] = [0, 0], uc: number[] = [0, 0]): void {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz) || 1;
    nx /= l;
    ny /= l;
    nz /= l;
    for (const [p, t] of [[a, ua], [b, ub], [c, uc]] as const) {
      this.pos.push(p[0], p[1], p[2]);
      this.nor.push(nx, ny, nz);
      this.prop.push(prop);
      this.part.push(part);
      this.uv.push(t[0], t[1]);
    }
  }

  quad(a: number[], b: number[], c: number[], d: number[], prop: number, part: number, uvs?: number[][]): void {
    const u = uvs ?? [[0, 0], [1, 0], [1, 1], [0, 1]];
    this.tri(a, b, c, prop, part, u[0], u[1], u[2]);
    this.tri(a, c, d, prop, part, u[0], u[2], u[3]);
  }

  box(cx: number, cy: number, cz: number, sx: number, sy: number, sz: number, prop: number, part: number, uv?: number[]): void {
    if (uv) {
      const u = [uv, uv, uv, uv];
      const x0 = cx - sx / 2, x1 = cx + sx / 2, y0 = cy - sy / 2, y1 = cy + sy / 2, z0 = cz - sz / 2, z1 = cz + sz / 2;
      this.quad([x0, y1, z0], [x0, y1, z1], [x1, y1, z1], [x1, y1, z0], prop, part, u);
      this.quad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], prop, part, u);
      this.quad([x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], prop, part, u);
      this.quad([x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1], prop, part, u);
      this.quad([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], prop, part, u);
      return;
    }
    const x0 = cx - sx / 2, x1 = cx + sx / 2, y0 = cy - sy / 2, y1 = cy + sy / 2, z0 = cz - sz / 2, z1 = cz + sz / 2;
    this.quad([x0, y1, z0], [x0, y1, z1], [x1, y1, z1], [x1, y1, z0], prop, part); // top
    this.quad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], prop, part); // +z
    this.quad([x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], prop, part); // -z
    this.quad([x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1], prop, part); // +x
    this.quad([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], prop, part); // -x
  }

  /** A disc wheel facing ±x at (cx, cy, cz). */
  wheel(cx: number, cy: number, cz: number, r: number, w: number, prop: number): void {
    const n = 10;
    for (let i = 0; i < n; i++) {
      const a0 = (i / n) * Math.PI * 2, a1 = ((i + 1) / n) * Math.PI * 2;
      const p0 = [Math.cos(a0) * r, Math.sin(a0) * r], p1 = [Math.cos(a1) * r, Math.sin(a1) * r];
      for (const sx of [-1, 1]) {
        const x = cx + (sx * w) / 2;
        const c = [x, cy, cz];
        const a = [x, cy + p0[1], cz + p0[0]];
        const b = [x, cy + p1[1], cz + p1[0]];
        if (sx > 0) this.tri(c, a, b, prop, P.wheel, [0.5, 0.5], [0.5 + p0[0] / (2 * r), 0.5 + p0[1] / (2 * r)], [0.5 + p1[0] / (2 * r), 0.5 + p1[1] / (2 * r)]);
        else this.tri(c, b, a, prop, P.wheel, [0.5, 0.5], [0.5 + p1[0] / (2 * r), 0.5 + p1[1] / (2 * r)], [0.5 + p0[0] / (2 * r), 0.5 + p0[1] / (2 * r)]);
      }
      this.quad([cx - w / 2, cy + p0[1], cz + p0[0]], [cx + w / 2, cy + p0[1], cz + p0[0]], [cx + w / 2, cy + p1[1], cz + p1[0]], [cx - w / 2, cy + p1[1], cz + p1[0]], prop, P.wheel, [[1, 1], [1, 1], [1, 1], [1, 1]]);
    }
  }

  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute("normal", new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute("aProp", new THREE.Float32BufferAttribute(this.prop, 1));
    g.setAttribute("aPart", new THREE.Float32BufferAttribute(this.part, 1));
    g.setAttribute("aUv", new THREE.Float32BufferAttribute(this.uv, 2));
    const n = this.pos.length / 3;
    const idx: number[] = [];
    for (let i = 0; i < n; i++) idx.push(i);
    g.setIndex(idx);
    return g;
  }
}

/** Local space: unit footprint 1 (−0.5..0.5), y up (scaled like the miniatures), forward = −z. */
export function buildPropKit(): THREE.BufferGeometry {
  const k = new KitBuilder();
  // ---- tent: a hexagonal pavilion
  {
    const n = 8;
    const r = 0.42;
    const wall = 0.24;
    const apex = 0.66;
    for (let i = 0; i < n; i++) {
      const a0 = (i / n) * Math.PI * 2, a1 = ((i + 1) / n) * Math.PI * 2;
      const p0 = [Math.cos(a0) * r, Math.sin(a0) * r], p1 = [Math.cos(a1) * r, Math.sin(a1) * r];
      k.quad([p0[0], 0, p0[1]], [p1[0], 0, p1[1]], [p1[0], wall, p1[1]], [p0[0], wall, p0[1]], PROP.tent, P.canvas, [[i / n, 0], [(i + 1) / n, 0], [(i + 1) / n, 1], [i / n, 1]]);
      k.tri([p0[0] * 1.08, wall - 0.02, p0[1] * 1.08], [p1[0] * 1.08, wall - 0.02, p1[1] * 1.08], [0, apex, 0], PROP.tent, P.roof, [i / n, 0], [(i + 1) / n, 0], [(i + 0.5) / n, 1]);
    }
    k.box(0, apex + 0.06, 0, 0.025, 0.16, 0.025, PROP.tent, P.wood);
    k.quad([0.012, apex + 0.13, 0], [0.2, apex + 0.1, 0], [0.2, apex + 0.04, 0], [0.012, apex + 0.07, 0], PROP.tent, P.pennant, [[0, 1], [1, 1], [1, 0], [0, 0]]);
  }
  // ---- ox cart: bed, canvas tilt, two wheels, shafts, one ox ahead (forward = −z)
  {
    k.box(0, 0.15, 0.12, 0.3, 0.06, 0.5, PROP.cart, P.wood);
    const segs = 6;
    for (let i = 0; i < segs; i++) {
      const a0 = (i / segs) * Math.PI, a1 = ((i + 1) / segs) * Math.PI;
      const x0 = Math.cos(a0) * 0.16, y0 = 0.18 + Math.sin(a0) * 0.16;
      const x1 = Math.cos(a1) * 0.16, y1 = 0.18 + Math.sin(a1) * 0.16;
      k.quad([x0, y0, 0.36], [x0, y0, -0.12], [x1, y1, -0.12], [x1, y1, 0.36], PROP.cart, P.cover, [[i / segs, 0], [i / segs, 1], [(i + 1) / segs, 1], [(i + 1) / segs, 0]]);
      k.tri([0, 0.18, 0.36], [x0, y0, 0.36], [x1, y1, 0.36], PROP.cart, P.cover);
      k.tri([0, 0.18, -0.12], [x1, y1, -0.12], [x0, y0, -0.12], PROP.cart, P.cover);
    }
    k.wheel(-0.18, 0.1, 0.16, 0.1, 0.03, PROP.cart);
    k.wheel(0.18, 0.1, 0.16, 0.1, 0.03, PROP.cart);
    k.box(-0.07, 0.15, -0.25, 0.02, 0.02, 0.3, PROP.cart, P.wood);
    k.box(0.07, 0.15, -0.25, 0.02, 0.02, 0.3, PROP.cart, P.wood);
    // the ox
    k.box(0, 0.17, -0.46, 0.15, 0.13, 0.28, PROP.cart, P.ox);
    k.box(0, 0.2, -0.64, 0.09, 0.09, 0.11, PROP.cart, P.ox);
    k.box(-0.06, 0.25, -0.65, 0.07, 0.02, 0.02, PROP.cart, P.horn);
    k.box(0.06, 0.25, -0.65, 0.07, 0.02, 0.02, PROP.cart, P.horn);
    for (const [lx, lz] of [[-0.05, -0.36], [0.05, -0.36], [-0.05, -0.56], [0.05, -0.56]]) k.box(lx, 0.06, lz, 0.035, 0.11, 0.035, PROP.cart, P.ox);
  }
  // ---- sail boat: a lofted hull, deck, mast and a square sail (forward = −z)
  {
    const L = 0.62;
    const n = 10;
    const prof = (t: number) => {
      const z = -L + t * 2 * L;
      const s = 1 - Math.pow(Math.abs(t * 2 - 1), 2.2);
      return { z, w: 0.3 * Math.sqrt(Math.max(0, s)), rise: 0.03 * Math.pow(Math.abs(t * 2 - 1), 3) };
    };
    const ring = (t: number) => {
      const p = prof(t);
      const top = 0.1 + p.rise;
      return [
        [-p.w, top, p.z],
        [-p.w * 0.85, 0.02, p.z],
        [0, -0.05, p.z],
        [p.w * 0.85, 0.02, p.z],
        [p.w, top, p.z],
      ];
    };
    for (let i = 0; i < n; i++) {
      const A = ring(i / n), B = ring((i + 1) / n);
      for (let j = 0; j < 4; j++) k.quad(A[j], A[j + 1], B[j + 1], B[j], PROP.boat, P.hull, [[i / n, j / 4], [i / n, (j + 1) / 4], [(i + 1) / n, (j + 1) / 4], [(i + 1) / n, j / 4]]);
      // deck
      const a = prof(i / n), b = prof((i + 1) / n);
      k.quad([-a.w * 0.92, 0.075, a.z], [-b.w * 0.92, 0.075, b.z], [b.w * 0.92, 0.075, b.z], [a.w * 0.92, 0.075, a.z], PROP.boat, P.deck, [[i / n, 0], [(i + 1) / n, 0], [(i + 1) / n, 1], [i / n, 1]]);
    }
    k.box(0, 0.5, -0.08, 0.03, 0.86, 0.03, PROP.boat, P.wood);
    k.box(0, 0.86, -0.08, 0.5, 0.025, 0.025, PROP.boat, P.wood);
    const sx = 0.24;
    k.quad([-sx, 0.86, -0.06], [sx, 0.86, -0.06], [sx, 0.34, -0.06], [-sx, 0.34, -0.06], PROP.boat, P.sail, [[0, 1], [1, 1], [1, 0], [0, 0]]);
    k.quad([sx, 0.86, -0.06], [-sx, 0.86, -0.06], [-sx, 0.34, -0.06], [sx, 0.34, -0.06], PROP.boat, P.sail, [[1, 1], [0, 1], [0, 0], [1, 0]]);
  }
  // ---- tamed Lobos-Tormenta: a pack of three storm wolves (forward = −z)
  {
    const wolf = (ox: number, oz: number, s: number, ph: number) => {
      const W = PROP.wolves;
      const b = (x: number, y: number, z: number, sx: number, sy: number, sz: number, part: number, uv: number[] = [ph, 0]) =>
        k.box(ox + x * s, y * s, oz + z * s, sx * s, sy * s, sz * s, W, part, uv);
      b(0, 0.24, 0.02, 0.13, 0.12, 0.34, P.beast); // body
      b(0, 0.27, -0.12, 0.16, 0.15, 0.14, P.beast); // ruff
      b(0, 0.25, -0.13, 0.165, 0.035, 0.1, P.harness); // the realm's collar
      b(0, 0.31, -0.24, 0.1, 0.1, 0.11, P.beast); // head
      b(0, 0.28, -0.32, 0.055, 0.05, 0.09, P.beast); // snout
      b(-0.03, 0.385, -0.22, 0.03, 0.06, 0.025, P.beast); // ears
      b(0.03, 0.385, -0.22, 0.03, 0.06, 0.025, P.beast);
      b(-0.028, 0.325, -0.296, 0.022, 0.018, 0.012, P.eye);
      b(0.028, 0.325, -0.296, 0.022, 0.018, 0.012, P.eye);
      b(0, 0.27, 0.24, 0.035, 0.035, 0.16, P.limb, [ph + 0.5, -1]); // tail (wags)
      for (const [lx, lz, lp] of [[-0.045, -0.1, 0], [0.045, -0.1, 0.5], [-0.045, 0.13, 0.5], [0.045, 0.13, 0]]) {
        b(lx, 0.1, lz, 0.035, 0.19, 0.04, P.limb, [ph + lp, 0.19 * s]);
      }
    };
    wolf(0, -0.2, 1.05, 0);
    wolf(-0.24, 0.16, 0.9, 0.31);
    wolf(0.24, 0.12, 0.92, 0.67);
  }
  // ---- tamed Colosso de Basalto: a stone giant striding on the base
  {
    const C = PROP.colosso;
    const b = (x: number, y: number, z: number, sx: number, sy: number, sz: number, part: number, uv: number[] = [0, 0]) => k.box(x, y, z, sx, sy, sz, C, part, uv);
    b(-0.1, 0.17, 0, 0.13, 0.34, 0.15, P.limb, [0, 0.34]); // legs (hip at 0.34)
    b(0.1, 0.17, 0, 0.13, 0.34, 0.15, P.limb, [0.5, 0.34]);
    b(0, 0.38, 0, 0.32, 0.1, 0.2, P.beast); // hips
    b(0, 0.56, 0, 0.3, 0.26, 0.2, P.beast); // torso
    b(0, 0.46, -0.105, 0.28, 0.035, 0.01, P.harness); // the realm's girdle
    b(0, 0.6, -0.102, 0.025, 0.2, 0.01, P.seam); // Lume seams through the chest
    b(-0.06, 0.56, -0.102, 0.1, 0.02, 0.01, P.seam);
    b(0.05, 0.64, -0.102, 0.08, 0.02, 0.01, P.seam);
    b(-0.25, 0.66, 0, 0.16, 0.14, 0.18, P.beast); // shoulder boulders
    b(0.25, 0.66, 0, 0.16, 0.14, 0.18, P.beast);
    b(-0.27, 0.45, 0, 0.11, 0.36, 0.12, P.limb, [0.5, 0.64]); // arms (shoulder at 0.64)
    b(0.27, 0.45, 0, 0.11, 0.36, 0.12, P.limb, [0, 0.64]);
    b(-0.27, 0.25, -0.01, 0.15, 0.1, 0.15, P.limb, [0.5, 0.64]); // fists
    b(0.27, 0.25, -0.01, 0.15, 0.1, 0.15, P.limb, [0, 0.64]);
    b(0, 0.77, -0.02, 0.14, 0.13, 0.13, P.beast); // head
    b(-0.035, 0.785, -0.087, 0.035, 0.02, 0.01, P.eye);
    b(0.035, 0.785, -0.087, 0.035, 0.02, 0.01, P.eye);
  }
  // ---- any other tamed Rascunho: a serpent arching through the base (aUv.x = 0 head .. 1 tail)
  {
    const S = PROP.serpe;
    const n = 9;
    for (let i = 0; i < n; i++) {
      const t = i / (n - 1);
      const r = 0.11 * (1 - t * 0.65);
      k.box(0, 0.12 + r * 0.5, -0.36 + t * 0.78, r * 1.3, r * 1.2, 0.1, S, i === 2 ? P.harness : P.beast, [t, 0]);
    }
    k.box(0, 0.2, -0.45, 0.13, 0.1, 0.13, S, P.beast, [0, 0]);
    k.box(-0.04, 0.23, -0.5, 0.025, 0.02, 0.02, S, P.eye, [0, 0]);
    k.box(0.04, 0.23, -0.5, 0.025, 0.02, 0.02, S, P.eye, [0, 0]);
  }
  // ---- hero standard: a tall pole, a crossbar, a swallow-tailed banner trimmed in gold, a gold finial
  {
    const H = PROP.standard;
    k.box(0, 0.62, 0, 0.026, 1.24, 0.026, H, P.wood);
    k.box(0, 1.15, 0, 0.36, 0.022, 0.022, H, P.gold);
    k.box(-0.18, 1.15, 0, 0.035, 0.035, 0.035, H, P.gold);
    k.box(0.18, 1.15, 0, 0.035, 0.035, 0.035, H, P.gold);
    k.box(0, 1.27, 0, 0.05, 0.05, 0.05, H, P.gold);
    k.tri([-0.035, 1.27, 0], [0.035, 1.27, 0], [0, 1.36, 0], H, P.gold);
    k.tri([0, 1.27, -0.035], [0, 1.27, 0.035], [0, 1.36, 0], H, P.gold);
    // the banner, subdivided so it can ripple
    const nx = 4, ny = 6, x0 = -0.17, x1 = 0.17, yt = 1.135, yb = 0.6;
    for (let i = 0; i < nx; i++) {
      for (let j = 0; j < ny; j++) {
        const u0 = i / nx, u1 = (i + 1) / nx, v0 = 1 - j / ny, v1 = 1 - (j + 1) / ny;
        const X = (u: number) => x0 + (x1 - x0) * u;
        const Y = (v: number) => yb + (yt - yb) * v;
        k.quad([X(u0), Y(v0), 0.016], [X(u1), Y(v0), 0.016], [X(u1), Y(v1), 0.016], [X(u0), Y(v1), 0.016], H, P.banner, [[u0, v0], [u1, v0], [u1, v1], [u0, v1]]);
      }
    }
  }
  return k.build();
}

export const PROP_VERT = LUME_GLSL + ARMY_GLSL + /* glsl */ `
attribute float aProp;
attribute float aPart;
attribute vec2 aUv;
attribute vec4 iA;   // x, z (scene km), heading (rad), footprint km
attribute vec4 iB;   // colour (sRGB 0..1), prop type
attribute vec4 iC;   // seed, rise 0..1, march 0..1 (cart / boat under way), own (1) / night lantern
varying vec3 vN;
varying vec2 vUv;
varying vec2 vLL;
varying vec3 vLocal;
flat varying float vPart;
flat varying vec3 vCiv;
flat varying vec4 vInfo;
void main() {
  if (abs(aProp - iB.w) > 0.5 || iC.y <= 0.002) { gl_Position = vec4(0.0, 0.0, -2.0, 1.0); return; }
  vec3 p = position;
  vec3 n = normal;
  float t = uAnimTime + iC.x * 23.0;
  float march = iC.z;
  float prop = iB.w;
  bool isBoat = prop > 1.5 && prop < 2.5;
  if (aPart == ${P.pennant}.0 || (isBoat && aPart == ${P.sail}.0)) {
    // cloth in the wind
    float u = aUv.x;
    float w = sin(t * 5.0 - u * 6.0) * 0.6 + sin(t * 3.1 - u * 3.0 + aUv.y * 2.0) * 0.4;
    if (isBoat) p.z -= (0.06 + 0.04 * uWind.z) * sin(aUv.x * 3.14159) * sin(aUv.y * 3.14159) * (1.0 + 0.15 * w);
    else p.z += w * u * 0.04;
  }
  if (prop > 0.5 && prop < 1.5) {
    // the cart jolts along; the ox nods
    p.y += abs(sin(t * 6.0)) * 0.012 * march;
    if (aPart == ${P.ox}.0 && p.z < -0.58) p.y += sin(t * 6.0) * 0.012 * march;
  }
  if (prop > 2.5 && prop < 5.5) {
    // tamed Rascunhos: limbs swing about their hip (aUv.y), bodies bob, idle breathing
    float fast = prop < 3.5 ? 9.0 : (prop < 4.5 ? 2.6 : 3.2);
    float m = max(march, 0.12);
    float ph = t * fast + aUv.x * 6.2832;
    if (prop < 4.5) {
      if (aPart == ${P.limb}.0) {
        if (aUv.y < 0.0) p.x += sin(t * 7.0 + aUv.x * 6.2832) * 0.05 * (p.z - 0.18); // tail wag
        else p.z += sin(ph) * (aUv.y - p.y) * (prop < 3.5 ? 0.9 : 0.55) * m;
      }
      p.y += abs(sin(ph)) * (prop < 3.5 ? 0.02 : 0.012) * march;
      p.y *= 1.0 + sin(t * 1.6 + aUv.x * 4.0) * 0.012;
      if (prop > 3.5) p.x += sin(t * fast) * 0.03 * p.y * m; // the giant's lumbering sway
    } else {
      // the serpent undulates and rears its head
      p.x += sin(t * 3.2 - aUv.x * 7.0) * 0.07 * (0.4 + aUv.x);
      p.y += max(0.0, sin(t * 2.0 - aUv.x * 5.0)) * 0.06 * (1.0 - aUv.x) + (1.0 - aUv.x) * 0.06;
    }
  }
  if (prop > 5.5 && aPart == ${P.banner}.0) {
    // the hero's banner ripples from the crossbar down
    float d = 1.0 - aUv.y;
    float w = sin(t * 4.2 - aUv.y * 5.0 + aUv.x * 2.0) * 0.6 + sin(t * 2.7 - aUv.x * 4.0) * 0.4;
    p.z += w * d * (0.05 + 0.03 * uWind.z);
    p.x += sin(t * 1.3) * d * 0.02;
  }
  if (isBoat) {
    // the boat rides the swell: pitch and roll
    float pitch = sin(t * 1.3) * 0.05 + sin(t * 2.1) * 0.02;
    float roll = sin(t * 1.7 + 1.0) * 0.06;
    float cp = cos(pitch), sp = sin(pitch);
    p = vec3(p.x, p.y * cp - p.z * sp, p.y * sp + p.z * cp);
    n = vec3(n.x, n.y * cp - n.z * sp, n.y * sp + n.z * cp);
    float cr = cos(roll), sr = sin(roll);
    p = vec3(p.x * cr - p.y * sr, p.x * sr + p.y * cr, p.z);
    n = vec3(n.x * cr - n.y * sr, n.x * sr + n.y * cr, n.z);
    p.y += sin(t * 1.1) * 0.015;
  }
  float rise = iC.y;
  float h = iA.z;
  float ch = cos(h), sh = sin(h);
  vec2 wl = vec2(p.x * ch - p.z * sh, p.x * sh + p.z * ch);
  vec2 wn = vec2(n.x * ch - n.z * sh, n.x * sh + n.z * ch);
  float s = iA.w * (0.35 + 0.65 * rise);
  vec2 c = armyCopy(iA.xy);
  float gy = max(groundY(c), 0.0);
  float vmul = iA.w * clamp(uExaggeration / 9.0, 0.82, 1.3) * rise;
  vec3 world = vec3(c.x + wl.x * s, gy + p.y * vmul, c.y + wl.y * s);
  vec2 ll = xzToLonLat(c);
  if (gessoAt(ll) > 0.6) { gl_Position = vec4(0.0, 0.0, -2.0, 1.0); return; }
  world = armyPull(world, 6.0);
  vN = normalize(vec3(wn.x, n.y, wn.y));
  vUv = aUv;
  vLL = ll;
  vLocal = position;
  vPart = aPart;
  vCiv = srgb2lin(iB.rgb);
  vInfo = vec4(iC.x, prop, march, iC.w);
  gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);
}
`;

export const PROP_FRAG = LUME_GLSL + ARMY_GLSL + /* glsl */ `
varying vec3 vN;
varying vec2 vUv;
varying vec2 vLL;
varying vec3 vLocal;
flat varying float vPart;
flat varying vec3 vCiv;
flat varying vec4 vInfo;
void main() {
  vec3 N = normalize(vN);
  if (!gl_FrontFacing) N = -N;
  float part = vPart;
  float seed = vInfo.x;
  vec3 canvas = mix(armyC(236., 224., 196.), armyC(214., 196., 160.), fract(seed * 5.3));
  vec3 wood = armyC(112., 78., 48.);
  vec3 gold = armyC(236., 186., 84.);
  vec3 col;
  float glow = 0.0;
  vec3 emit = vec3(0.0);
  if (part > 10.5) {
    vec3 lume = armyC(150., 226., 255.);
    if (vInfo.y > 5.5) {
      // hero standard: realm-coloured banner, gold trim, a gold crown, swallowtail
      vec2 q = vUv;
      float cut = 0.24 * (1.0 - 2.0 * abs(q.x - 0.5));
      if (part > 14.5 && q.y < cut) discard;
      if (part < 14.5) {
        col = gold;
        emit = gold * (0.25 + 0.2 * sin(uAnimTime * 2.0 + seed * 9.0));
      } else {
        col = vCiv * (0.85 + 0.15 * q.y);
        float trim = step(min(min(q.x, 1.0 - q.x), 1.0 - q.y), 0.09) + step(q.y - cut, 0.06);
        // the crown: a band and three points, centred
        vec2 c = q - vec2(0.5, 0.56);
        float band = step(abs(c.x), 0.2) * step(abs(c.y + 0.06), 0.04);
        float pts = step(abs(c.x), 0.2) * step(-0.02, c.y) * step(c.y, 0.14 - abs(fract((c.x + 0.2) * 2.5) - 0.5) * 0.36);
        float crown = max(band, pts);
        col = mix(col, gold, clamp(max(trim, crown), 0.0, 1.0));
        float sweep = smoothstep(0.08, 0.0, abs(fract(uAnimTime * 0.25 + seed) * 1.6 - 0.3 - q.x - q.y * 0.4));
        emit = gold * (max(trim, crown) * 0.18 + sweep * 0.35 * max(trim, crown));
      }
    } else {
      // a tamed Rascunho: half-painted (gesso below, colour above), Lume in the eyes and seams
      float isStone = step(3.5, vInfo.y) * step(vInfo.y, 4.5);
      vec3 hide = mix(armyC(96., 104., 120.), armyC(170., 178., 190.), smoothstep(0.15, 0.4, vLocal.y));
      if (vInfo.y > 4.5) hide = mix(armyC(46., 92., 96.), armyC(120., 170., 150.), fract(vLocal.z * 12.0) * 0.5 + 0.25);
      vec3 stone = mix(armyC(96., 100., 116.), armyC(132., 134., 146.), 0.5 + 0.5 * sin(vLocal.x * 23.0 + vLocal.y * 17.0 + vLocal.z * 11.0));
      vec3 body = mix(hide, stone, isStone);
      float paint = smoothstep(0.02, 0.2, vLocal.y + 0.06 * sin(vLocal.x * 40.0 + vLocal.z * 30.0));
      col = mix(armyC(232., 222., 200.), body, paint);
      if (part > 16.5) col = mix(vCiv, gold, step(0.8, fract(vLocal.x * 14.0)) * 0.6);
      float pulse = 0.75 + 0.25 * sin(uAnimTime * 3.0 + seed * 11.0);
      if (part > 12.5 && part < 13.5) { col = lume; emit = lume * 1.6 * pulse; }
      if (part > 15.5 && part < 16.5) { col = lume; emit = lume * 1.1 * pulse; }
      // storm streaks crackling along the wolves' flanks
      if (vInfo.y < 3.5 && part < 12.5) {
        float st = step(0.93, fract(vLocal.z * 8.0 + vLocal.y * 5.0 - uAnimTime * 1.7 + seed * 3.0));
        emit += lume * st * 0.5 * paint;
      }
    }
  } else if (part < 0.5) {
    // tent wall: canvas with a dark door flap and a hem
    col = canvas * mix(0.82, 1.0, vUv.y);
    float door = step(abs(fract(vUv.x * 8.0 + seed * 3.0) - 0.5), 0.12) * step(vUv.y, 0.8) * step(0.5, fract(seed * 7.7 + floor(vUv.x * 8.0) * 0.37));
    col = mix(col, armyC(70., 50., 40.), door * 0.8);
    glow = (1.0 - vUv.y * 0.6) * (0.7 + 0.3 * sin(uAnimTime * 9.0 + seed * 40.0));
  } else if (part < 1.5) {
    // roof: stripes in the besieger's colour, a gold crown band at the eaves
    float stripe = step(0.5, fract(vUv.x * 8.0));
    col = mix(canvas, vCiv, stripe * 0.9);
    col = mix(col, gold, smoothstep(0.1, 0.0, vUv.y) * 0.8);
  } else if (part < 2.5) {
    col = wood;
  } else if (part < 3.5) {
    col = vCiv;
  } else if (part < 4.5) {
    // hull: planks, a painted band in the realm's colour below the gunwale, tarred keel
    float plank = 0.86 + 0.14 * step(0.5, fract(vUv.y * 4.0 * 2.0));
    col = armyC(126., 88., 54.) * plank;
    col = mix(col, vCiv, step(0.75, vUv.y) * 0.85);
    col = mix(col, armyC(40., 30., 28.), step(vUv.y, 0.28) * 0.8);
  } else if (part < 5.5) {
    col = armyC(170., 130., 84.) * (0.9 + 0.1 * step(0.5, fract(vUv.y * 6.0)));
  } else if (part < 6.5) {
    // sail: the realm's colour with a pale centre stripe
    col = mix(vCiv, canvas, step(abs(vUv.x - 0.5), 0.12) * 0.85);
    col *= 0.85 + 0.15 * vUv.y;
  } else if (part < 7.5) {
    // spoked wheel turning with the march
    vec2 q = vUv - 0.5;
    float a = atan(q.y, q.x) + uAnimTime * 6.0 * vInfo.z;
    float r = length(q) * 2.0;
    float spoke = step(abs(fract(a * 6.0 / 6.2832) - 0.5), 0.12);
    col = mix(armyC(88., 60., 38.), armyC(150., 110., 70.), max(spoke * step(r, 0.8), smoothstep(0.78, 0.86, r)));
    if (vUv.x > 0.99) col = armyC(70., 48., 30.);
  } else if (part < 8.5) {
    col = mix(armyC(150., 104., 70.), armyC(226., 214., 196.), step(0.5, fract(seed * 9.1)));
  } else if (part < 9.5) {
    col = armyC(236., 226., 200.);
  } else {
    // cart tilt: weathered canvas, the realm's colour as a ribbon
    col = canvas * (0.9 + 0.1 * sin(vUv.x * 30.0));
    col = mix(col, vCiv, step(abs(vUv.y - 0.5), 0.07) * 0.8);
  }
  float day;
  vec3 L = armyLight(N, vLL, day);
  vec3 c = col * L;
  float night = 1.0 - day;
  // tents glow from the lanterns inside at night (bloom picks it up)
  if (part < 0.5) c += armyC(255., 170., 90.) * glow * night * 1.6;
  c += emit * (0.6 + 0.6 * night);
  c *= mix(vec3(1.0), ARMY_FOG_SHADE, gessoAt(vLL));
  gl_FragColor = vec4(c, 1.0);
  ${LUME_TAIL}
}
`;
