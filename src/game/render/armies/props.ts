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

export const PROP = { tent: 0, cart: 1, boat: 2 } as const;
/** Part codes inside the kit (fragment colouring). */
const P = { canvas: 0, roof: 1, wood: 2, pennant: 3, hull: 4, deck: 5, sail: 6, wheel: 7, ox: 8, horn: 9, cover: 10 } as const;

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

  box(cx: number, cy: number, cz: number, sx: number, sy: number, sz: number, prop: number, part: number): void {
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
  if (aPart == ${P.pennant}.0 || (prop > 1.5 && aPart == ${P.sail}.0)) {
    // cloth in the wind
    float u = aUv.x;
    float w = sin(t * 5.0 - u * 6.0) * 0.6 + sin(t * 3.1 - u * 3.0 + aUv.y * 2.0) * 0.4;
    if (prop > 1.5) p.z -= (0.06 + 0.04 * uWind.z) * sin(aUv.x * 3.14159) * sin(aUv.y * 3.14159) * (1.0 + 0.15 * w);
    else p.z += w * u * 0.04;
  }
  if (prop > 0.5 && prop < 1.5) {
    // the cart jolts along; the ox nods
    p.y += abs(sin(t * 6.0)) * 0.012 * march;
    if (aPart == ${P.ox}.0 && p.z < -0.58) p.y += sin(t * 6.0) * 0.012 * march;
  }
  if (prop > 1.5) {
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
  if (part < 0.5) {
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
  c *= mix(vec3(1.0), ARMY_FOG_SHADE, gessoAt(vLL));
  gl_FragColor = vec4(c, 1.0);
  ${LUME_TAIL}
}
`;
