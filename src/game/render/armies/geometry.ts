/**
 * render-armies geometry kits, built in code once (docs/M2-SPEC.md §7.2):
 *  - unit kit (near): a round painted base and 7 figurines (robe, head, headgear, shield, spear; a horn
 *    bearer; the standard bearer with pole, finial and an 8×3 cloth). Unit space: the base has radius
 *    0.5 (diameter 1 = the unit's footprint), y up in the same unit, forward = −z (north at heading 0).
 *  - unit kit (far): base + 3 simple figures + the standard (same attributes, a fraction of the tris).
 *  - decal grid (draped ground marks), quad (billboards), dome (battle bubble).
 *
 * Per-vertex attributes: position, normal, aPart (see PART), aFig (figure slot 0..6, −1 = base),
 * aPivot (slot x, slot z, figure seed), aUv.
 */
import * as THREE from "three";

export const PART = {
  baseTop: 0,
  baseSide: 1,
  body: 2,
  head: 3,
  headgear: 4,
  shield: 5,
  spear: 6,
  pole: 7,
  cloth: 8,
  finial: 9,
  horn: 10,
} as const;

/** Figure slots (unit space x, z). Shown in FIG_ORDER as strength grows (3 → 7 figures). */
export const FIG_SLOTS: readonly [number, number][] = [
  [0.0, -0.25],
  [-0.2, -0.15],
  [0.2, -0.15],
  [-0.13, 0.07],
  [0.13, 0.07],
  [0.31, 0.12],
  [-0.02, 0.26],
];
/** Rank of each slot in the reveal order (slot 6, the standard bearer, is always first). */
export const FIG_RANK: readonly number[] = [3, 1, 2, 4, 5, 6, 0];

class Builder {
  pos: number[] = [];
  nor: number[] = [];
  part: number[] = [];
  fig: number[] = [];
  piv: number[] = [];
  uv: number[] = [];
  idx: number[] = [];
  curPart = 0;
  curFig = -1;
  curPiv: [number, number, number] = [0, 0, 0];

  set(part: number, fig: number, piv: [number, number, number]): void {
    this.curPart = part;
    this.curFig = fig;
    this.curPiv = piv;
  }

  v(x: number, y: number, z: number, nx: number, ny: number, nz: number, u = 0, w = 0): number {
    const l = Math.hypot(nx, ny, nz) || 1;
    this.pos.push(x, y, z);
    this.nor.push(nx / l, ny / l, nz / l);
    this.part.push(this.curPart);
    this.fig.push(this.curFig);
    this.piv.push(...this.curPiv);
    this.uv.push(u, w);
    return this.pos.length / 3 - 1;
  }

  tri(a: number, b: number, c: number): void {
    this.idx.push(a, b, c);
  }

  /** Tapered cylinder around (cx, cz), y0 → y1, radius r0 → r1. */
  cylinder(cx: number, cz: number, y0: number, y1: number, r0: number, r1: number, seg: number, capTop: boolean, capBottom: boolean, uvRadial = false): void {
    const slope = (r0 - r1) / Math.max(1e-6, y1 - y0);
    const ring0: number[] = [];
    const ring1: number[] = [];
    for (let i = 0; i <= seg; i++) {
      const a = (i / seg) * Math.PI * 2;
      const c = Math.cos(a);
      const s = Math.sin(a);
      ring0.push(this.v(cx + c * r0, y0, cz + s * r0, c, slope, s, i / seg, 0));
      ring1.push(this.v(cx + c * r1, y1, cz + s * r1, c, slope, s, i / seg, 1));
    }
    for (let i = 0; i < seg; i++) {
      this.tri(ring0[i], ring1[i], ring0[i + 1]);
      this.tri(ring0[i + 1], ring1[i], ring1[i + 1]);
    }
    if (capTop && r1 > 0) this.cap(cx, cz, y1, r1, seg, 1, uvRadial);
    if (capBottom && r0 > 0) this.cap(cx, cz, y0, r0, seg, -1, false);
  }

  /** Flat disc cap (uv = (radius 0..1, angle 0..1) when uvRadial). */
  cap(cx: number, cz: number, y: number, r: number, seg: number, dir: number, uvRadial: boolean, rings = 1): void {
    const centre = this.v(cx, y, cz, 0, dir, 0, 0, 0);
    let prev: number[] = [];
    for (let k = 1; k <= rings; k++) {
      const rr = (r * k) / rings;
      const cur: number[] = [];
      for (let i = 0; i <= seg; i++) {
        const a = (i / seg) * Math.PI * 2;
        cur.push(this.v(cx + Math.cos(a) * rr, y, cz + Math.sin(a) * rr, 0, dir, 0, uvRadial ? k / rings : 0, i / seg));
      }
      for (let i = 0; i < seg; i++) {
        if (k === 1) {
          if (dir > 0) this.tri(centre, cur[i + 1], cur[i]);
          else this.tri(centre, cur[i], cur[i + 1]);
        } else if (dir > 0) {
          this.tri(prev[i], prev[i + 1], cur[i]);
          this.tri(prev[i + 1], cur[i + 1], cur[i]);
        } else {
          this.tri(prev[i], cur[i], prev[i + 1]);
          this.tri(prev[i + 1], cur[i], cur[i + 1]);
        }
      }
      prev = cur;
    }
  }

  sphere(cx: number, cy: number, cz: number, r: number, su: number, sv: number, sy = 1): void {
    const rows: number[][] = [];
    for (let j = 0; j <= sv; j++) {
      const ph = (j / sv) * Math.PI;
      const row: number[] = [];
      for (let i = 0; i <= su; i++) {
        const th = (i / su) * Math.PI * 2;
        const nx = Math.sin(ph) * Math.cos(th);
        const ny = Math.cos(ph);
        const nz = Math.sin(ph) * Math.sin(th);
        row.push(this.v(cx + nx * r, cy + ny * r * sy, cz + nz * r, nx, ny, nz, i / su, j / sv));
      }
      rows.push(row);
    }
    for (let j = 0; j < sv; j++)
      for (let i = 0; i < su; i++) {
        this.tri(rows[j][i], rows[j][i + 1], rows[j + 1][i]);
        this.tri(rows[j][i + 1], rows[j + 1][i + 1], rows[j + 1][i]);
      }
  }

  /** Disc facing (nx, 0, nz) (both faces visible: materials are DoubleSide). */
  disc(cx: number, cy: number, cz: number, r: number, nx: number, nz: number, seg: number, ry = 1): void {
    const l = Math.hypot(nx, nz) || 1;
    const fx = nx / l;
    const fz = nz / l;
    // tangent (horizontal) and up
    const tx = -fz;
    const tz = fx;
    const c = this.v(cx, cy, cz, fx, 0.15, fz, 0.5, 0.5);
    const ring: number[] = [];
    for (let i = 0; i <= seg; i++) {
      const a = (i / seg) * Math.PI * 2;
      const u = Math.cos(a) * r;
      const w = Math.sin(a) * r * ry;
      ring.push(this.v(cx + tx * u, cy + w, cz + tz * u, fx, 0.15, fz, 0.5 + 0.5 * Math.cos(a), 0.5 + 0.5 * Math.sin(a)));
    }
    for (let i = 0; i < seg; i++) this.tri(c, ring[i], ring[i + 1]);
  }

  /** Thin box along a segment a → b with square half-thickness t. */
  stick(ax: number, ay: number, az: number, bx: number, by: number, bz: number, t: number): void {
    const dx = bx - ax;
    const dy = by - ay;
    const dz = bz - az;
    const len = Math.hypot(dx, dy, dz) || 1;
    const d = [dx / len, dy / len, dz / len];
    // two perpendiculars
    const up = Math.abs(d[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
    let p = [d[1] * up[2] - d[2] * up[1], d[2] * up[0] - d[0] * up[2], d[0] * up[1] - d[1] * up[0]];
    const pl = Math.hypot(p[0], p[1], p[2]);
    p = p.map((x) => x / pl);
    const q = [d[1] * p[2] - d[2] * p[1], d[2] * p[0] - d[0] * p[2], d[0] * p[1] - d[1] * p[0]];
    const corners = [
      [1, 1],
      [-1, 1],
      [-1, -1],
      [1, -1],
    ];
    const ia: number[] = [];
    const ib: number[] = [];
    for (const [s1, s2] of corners) {
      const ox = (p[0] * s1 + q[0] * s2) * t;
      const oy = (p[1] * s1 + q[1] * s2) * t;
      const oz = (p[2] * s1 + q[2] * s2) * t;
      const nx = p[0] * s1 + q[0] * s2;
      const ny = p[1] * s1 + q[1] * s2;
      const nz = p[2] * s1 + q[2] * s2;
      ia.push(this.v(ax + ox, ay + oy, az + oz, nx, ny, nz, 0, 0));
      ib.push(this.v(bx + ox, by + oy, bz + oz, nx, ny, nz, 0, 1));
    }
    for (let i = 0; i < 4; i++) {
      const j = (i + 1) % 4;
      this.tri(ia[i], ib[i], ia[j]);
      this.tri(ia[j], ib[i], ib[j]);
    }
    const top = this.v(bx + d[0] * t, by + d[1] * t, bz + d[2] * t, d[0], d[1], d[2], 0, 1);
    for (let i = 0; i < 4; i++) this.tri(ib[i], top, ib[(i + 1) % 4]);
  }

  /** Cloth grid in the xy plane at z: from (x0, y0) spanning w × h, nu × nv cells; uv 0..1 (x = fly). */
  cloth(x0: number, y0: number, z: number, w: number, h: number, nu: number, nv: number): void {
    const base = this.pos.length / 3;
    for (let j = 0; j <= nv; j++)
      for (let i = 0; i <= nu; i++) this.v(x0 + (w * i) / nu, y0 + (h * j) / nv, z, 0, 0, -1, i / nu, j / nv);
    for (let j = 0; j < nv; j++)
      for (let i = 0; i < nu; i++) {
        const a = base + j * (nu + 1) + i;
        this.tri(a, a + nu + 1, a + 1);
        this.tri(a + 1, a + nu + 1, a + nu + 2);
      }
  }

  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute("normal", new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute("aPart", new THREE.Float32BufferAttribute(this.part, 1));
    g.setAttribute("aFig", new THREE.Float32BufferAttribute(this.fig, 1));
    g.setAttribute("aPivot", new THREE.Float32BufferAttribute(this.piv, 3));
    g.setAttribute("aUv", new THREE.Float32BufferAttribute(this.uv, 2));
    g.setIndex(this.idx);
    return g;
  }
}

/** Unit space heights (base diameter = 1). */
export const BASE_TOP = 0.045;

/** The full miniature: base + 7 figurines + standard. */
export function buildUnitKit(): THREE.BufferGeometry {
  const b = new Builder();
  b.set(PART.baseTop, -1, [0, 0, 0]);
  b.cap(0, 0, BASE_TOP, 0.5, 28, 1, true, 3);
  b.set(PART.baseSide, -1, [0, 0, 0]);
  b.cylinder(0, 0, -0.14, BASE_TOP, 0.5, 0.5, 28, false, false);
  for (let f = 0; f < FIG_SLOTS.length; f++) {
    const [sx, sz] = FIG_SLOTS[f];
    const seed = ((f * 0.6180339) % 1) + 0.05;
    const piv: [number, number, number] = [sx, sz, seed];
    const bearer = f === 6;
    const horn = f === 5;
    // robe: a wide skirt, a torso, round shoulders (chunky toy proportions)
    b.set(PART.body, f, piv);
    b.cylinder(sx, sz, BASE_TOP - 0.005, 0.165, 0.088, 0.064, 9, false, false);
    b.cylinder(sx, sz, 0.165, 0.262, 0.064, 0.05, 9, false, false);
    b.sphere(sx, 0.262, sz, 0.05, 7, 2, 0.55);
    // head + headgear
    b.set(PART.head, f, piv);
    b.sphere(sx, 0.318, sz, 0.05, 7, 4);
    b.set(PART.headgear, f, piv);
    b.cylinder(sx, sz, 0.335, 0.405, 0.056, 0.0, 9, false, true);
    if (!bearer) {
      // shield on the left arm, a little turned out
      b.set(PART.shield, f, piv);
      b.disc(sx - 0.07, 0.165, sz - 0.045, 0.085, -0.35, -1, 14, 1.12);
    }
    if (horn) {
      // the horn bearer: a curved horn raised to the mouth
      b.set(PART.horn, f, piv);
      b.stick(sx + 0.02, 0.31, sz - 0.045, sx + 0.08, 0.35, sz - 0.09, 0.013);
      b.stick(sx + 0.08, 0.35, sz - 0.09, sx + 0.115, 0.42, sz - 0.08, 0.022);
    } else if (!bearer) {
      b.set(PART.spear, f, piv);
      b.stick(sx + 0.075, 0.05, sz + 0.0, sx + 0.08, 0.56, sz - 0.05, 0.012);
    }
    if (bearer) {
      b.set(PART.pole, f, piv);
      b.stick(sx + 0.058, 0.03, sz, sx + 0.058, 0.93, sz, 0.013);
      b.set(PART.finial, f, piv);
      b.sphere(sx + 0.058, 0.955, sz, 0.034, 4, 2, 1.5);
      b.set(PART.cloth, f, piv);
      b.cloth(sx + 0.066, 0.62, sz, 0.34, 0.27, 8, 3);
    }
  }
  return b.build();
}

/** Far kit: base + 3 simple figures (slots 6, 1, 2) + the standard. */
export function buildUnitKitFar(): THREE.BufferGeometry {
  const b = new Builder();
  b.set(PART.baseTop, -1, [0, 0, 0]);
  b.cap(0, 0, BASE_TOP, 0.5, 14, 1, true, 2);
  b.set(PART.baseSide, -1, [0, 0, 0]);
  b.cylinder(0, 0, -0.14, BASE_TOP, 0.5, 0.5, 14, false, false);
  for (const f of [6, 1, 2, 0]) {
    const [sx, sz] = FIG_SLOTS[f];
    const piv: [number, number, number] = [sx, sz, ((f * 0.6180339) % 1) + 0.05];
    b.set(PART.body, f, piv);
    b.cylinder(sx, sz, BASE_TOP - 0.005, 0.3, 0.07, 0.036, 5, true, false);
    b.set(PART.head, f, piv);
    b.sphere(sx, 0.338, sz, 0.045, 4, 3);
    if (f === 6) {
      b.set(PART.pole, f, piv);
      b.stick(sx + 0.058, 0.03, sz, sx + 0.058, 0.93, sz, 0.016);
      b.set(PART.cloth, f, piv);
      b.cloth(sx + 0.066, 0.62, sz, 0.34, 0.27, 3, 1);
    } else {
      b.set(PART.spear, f, piv);
      b.stick(sx + 0.064, 0.05, sz, sx + 0.07, 0.6, sz - 0.05, 0.014);
    }
  }
  return b.build();
}

/** n × n grid over [-1, 1]² in the xz plane (draped decals). */
export function buildDecalGrid(n: number): THREE.BufferGeometry {
  const pos: number[] = [];
  const idx: number[] = [];
  for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) pos.push((2 * i) / n - 1, 0, (2 * j) / n - 1);
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      const a = j * (n + 1) + i;
      idx.push(a, a + n + 1, a + 1, a + 1, a + n + 1, a + n + 2);
    }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  return g;
}

/** Unit quad [-1, 1]² (billboards). */
export function buildQuad(): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
  g.setIndex([0, 1, 2, 0, 2, 3]);
  return g;
}

/** Unit hemisphere (y ≥ 0), uv = (azimuth 0..1, elevation 0..1). */
export function buildDome(su = 24, sv = 9): THREE.BufferGeometry {
  const pos: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  for (let j = 0; j <= sv; j++) {
    const el = (j / sv) * (Math.PI / 2);
    for (let i = 0; i <= su; i++) {
      const az = (i / su) * Math.PI * 2;
      pos.push(Math.cos(el) * Math.cos(az), Math.sin(el), Math.cos(el) * Math.sin(az));
      uv.push(i / su, j / sv);
    }
  }
  for (let j = 0; j < sv; j++)
    for (let i = 0; i < su; i++) {
      const a = j * (su + 1) + i;
      idx.push(a, a + 1, a + su + 1, a + 1, a + su + 2, a + su + 1);
    }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("aUv", new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  return g;
}
