/**
 * render-navy ship kits (M5 Passada B, see fleets.ts): one painted miniature per ship kind
 * (forward = −z, waterline y = 0, 1 unit = SHIP_KM × unitScale), the wake grid and a unit quad.
 */
import * as THREE from "three";
import { PT } from "./fleetShaders";

// ---------------------------------------------------------------------------------------------
// Ship kits
// ---------------------------------------------------------------------------------------------

export const SHIP_KINDS = ["barcoRemo", "barcaCarga", "gale", "galeGrande", "nauVela"] as const;
export type ShipKind = (typeof SHIP_KINDS)[number];

export const SHIP_LABEL: Record<ShipKind, string> = {
  barcoRemo: "Barco a Remo",
  barcaCarga: "Barca de Carga",
  gale: "Galé",
  galeGrande: "Galé Grande",
  nauVela: "Nau Mercante à Vela",
};

/** Lead order in the wedge (warships first). */
export const SHIP_RANK: Record<ShipKind, number> = { galeGrande: 5, gale: 4, nauVela: 3, barcaCarga: 2, barcoRemo: 1 };

/** Ship length (unit lengths: 1 = SHIP_KM × unitScale). */
export const SHIP_LEN: Record<ShipKind, number> = { barcoRemo: 0.55, barcaCarga: 0.72, gale: 1.0, galeGrande: 1.25, nauVela: 0.95 };



class ShipBuilder {
  pos: number[] = [];
  nor: number[] = [];
  part: number[] = [];
  uv: number[] = [];
  piv: number[] = [];

  tri(a: number[], b: number[], c: number[], part: number, ua: number[], ub: number[], uc: number[], pv: number[] = [0, 0, 0, 0]): void {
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
      this.part.push(part);
      this.uv.push(t[0], t[1]);
      this.piv.push(pv[0], pv[1], pv[2], pv[3]);
    }
  }

  quad(a: number[], b: number[], c: number[], d: number[], part: number, uvs?: number[][], pv?: number[]): void {
    const u = uvs ?? [[0, 0], [1, 0], [1, 1], [0, 1]];
    this.tri(a, b, c, part, u[0], u[1], u[2], pv);
    this.tri(a, c, d, part, u[0], u[2], u[3], pv);
  }

  box(cx: number, cy: number, cz: number, sx: number, sy: number, sz: number, part: number, pv?: number[]): void {
    const x0 = cx - sx / 2, x1 = cx + sx / 2, y0 = cy - sy / 2, y1 = cy + sy / 2, z0 = cz - sz / 2, z1 = cz + sz / 2;
    this.quad([x0, y1, z0], [x0, y1, z1], [x1, y1, z1], [x1, y1, z0], part, undefined, pv);
    this.quad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], part, undefined, pv);
    this.quad([x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], part, undefined, pv);
    this.quad([x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1], part, undefined, pv);
    this.quad([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], part, undefined, pv);
    this.quad([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], part, undefined, pv);
  }

  /** A square sail on a yard (two faces), billowing in the shader (aUv = sail uv). */
  sail(z: number, y0: number, y1: number, half: number, nx = 4, ny = 4): void {
    for (let i = 0; i < nx; i++)
      for (let j = 0; j < ny; j++) {
        const u0 = i / nx, u1 = (i + 1) / nx, v0 = j / ny, v1 = (j + 1) / ny;
        const X = (u: number) => -half + u * 2 * half;
        const Y = (v: number) => y0 + v * (y1 - y0);
        const a = [X(u0), Y(v0), z], b = [X(u1), Y(v0), z], c = [X(u1), Y(v1), z], d = [X(u0), Y(v1), z];
        this.quad(a, b, c, d, PT.sail, [[u0, v0], [u1, v0], [u1, v1], [u0, v1]]);
        this.quad(b, a, d, c, PT.sail, [[u1, v0], [u0, v0], [u0, v1], [u1, v1]]);
      }
    // yard + boom
    this.box(0, y1 + 0.012, z + 0.004, half * 2.15, 0.018, 0.018, PT.wood);
  }

  geometry(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute("normal", new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute("aPart", new THREE.Float32BufferAttribute(this.part, 1));
    g.setAttribute("aUv", new THREE.Float32BufferAttribute(this.uv, 2));
    g.setAttribute("aPiv", new THREE.Float32BufferAttribute(this.piv, 4));
    return g;
  }
}

export interface ShipSpec {
  len: number;
  beam: number;
  side: number;
  oars: number;
  banks: number;
  masts: number[];
  sailHalf: number;
  sailTop: number;
  ram: boolean;
  castle: boolean;
  cargo: boolean;
}

export const SPECS: Record<ShipKind, ShipSpec> = {
  barcoRemo: { len: 0.55, beam: 0.15, side: 0.07, oars: 4, banks: 1, masts: [], sailHalf: 0, sailTop: 0, ram: false, castle: false, cargo: false },
  barcaCarga: { len: 0.72, beam: 0.26, side: 0.1, oars: 0, banks: 0, masts: [0.02], sailHalf: 0.17, sailTop: 0.62, ram: false, castle: false, cargo: true },
  gale: { len: 1.0, beam: 0.15, side: 0.08, oars: 7, banks: 1, masts: [-0.04], sailHalf: 0.17, sailTop: 0.6, ram: true, castle: false, cargo: false },
  galeGrande: { len: 1.25, beam: 0.19, side: 0.1, oars: 8, banks: 2, masts: [-0.1, 0.25], sailHalf: 0.25, sailTop: 0.8, ram: true, castle: true, cargo: false },
  nauVela: { len: 0.95, beam: 0.25, side: 0.13, oars: 0, banks: 0, masts: [-0.16, 0.16], sailHalf: 0.22, sailTop: 0.86, ram: false, castle: true, cargo: true },
};

/** One ship kit, forward = −z, waterline y = 0, length `len` units. */
export function buildShip(kind: ShipKind): THREE.BufferGeometry {
  const sp = SPECS[kind];
  const k = new ShipBuilder();
  const L = sp.len / 2;
  const n = 14;
  const prof = (t: number) => {
    const z = -L + t * 2 * L;
    const e = Math.abs(t * 2 - 1);
    const s = 1 - Math.pow(e, 2.4);
    // stern a little fuller than the bow
    const full = t > 0.5 ? 1.08 : 1;
    return { z, w: sp.beam * Math.sqrt(Math.max(0, s)) * full, rise: sp.side * 0.9 * Math.pow(e, 3.2) };
  };
  const ring = (t: number) => {
    const p = prof(t);
    const top = sp.side + p.rise;
    return [
      [-p.w, top, p.z],
      [-p.w * 0.96, top * 0.45, p.z],
      [-p.w * 0.7, -0.03, p.z],
      [0, -0.06, p.z],
      [p.w * 0.7, -0.03, p.z],
      [p.w * 0.96, top * 0.45, p.z],
      [p.w, top, p.z],
    ];
  };
  for (let i = 0; i < n; i++) {
    const A = ring(i / n), B = ring((i + 1) / n);
    for (let j = 0; j < 6; j++) k.quad(A[j], A[j + 1], B[j + 1], B[j], PT.hull, [[i / n, j / 6], [i / n, (j + 1) / 6], [(i + 1) / n, (j + 1) / 6], [(i + 1) / n, j / 6]]);
    const a = prof(i / n), b = prof((i + 1) / n);
    const dy = sp.side * 0.78;
    k.quad([-a.w * 0.93, dy + a.rise * 0.6, a.z], [-b.w * 0.93, dy + b.rise * 0.6, b.z], [b.w * 0.93, dy + b.rise * 0.6, b.z], [a.w * 0.93, dy + a.rise * 0.6, a.z], PT.deck, [[0, i / n], [0, (i + 1) / n], [1, (i + 1) / n], [1, i / n]]);
  }
  // prow and stern posts (gold-tipped), a ram on warships
  k.box(0, sp.side * 1.9 + 0.02, -L + 0.012, 0.022, 0.07, 0.022, PT.gold);
  k.box(0, sp.side * 2.0 + 0.03, L - 0.01, 0.024, 0.09, 0.024, PT.wood);
  if (sp.ram) k.box(0, -0.005, -L - 0.05, 0.03, 0.03, 0.12, PT.gold);
  // eyes on the bow
  for (const s of [-1, 1]) k.box(s * sp.beam * 0.42, sp.side * 0.82, -L * 0.78, 0.008, 0.026, 0.03, PT.gold);
  // stern castle + lantern
  if (sp.castle) {
    const cz = L * 0.72;
    k.box(0, sp.side + 0.04, cz, sp.beam * 1.25, 0.08, L * 0.42, PT.castle);
    k.box(0, sp.side + 0.12, cz + L * 0.14, 0.03, 0.04, 0.03, PT.lantern);
  } else k.box(0, sp.side + 0.06, L * 0.86, 0.022, 0.035, 0.022, PT.lantern);
  // cargo: bales and amphorae on deck
  if (sp.cargo) {
    const cz = sp.masts.length ? -L * 0.45 : 0;
    for (let i = 0; i < 4; i++) {
      const x = (i % 2 ? 1 : -1) * sp.beam * 0.38;
      const z = cz + Math.floor(i / 2) * 0.07 - 0.03;
      k.box(x, sp.side * 0.78 + 0.03, z, sp.beam * 0.6, 0.06, 0.06, PT.cargo);
    }
  }
  // oars: one box per oar, pivot at the rail, side in aPiv.w (±1), bank offset in aPiv.y
  if (sp.oars > 0) {
    const span = sp.len * 0.62;
    for (let b = 0; b < sp.banks; b++)
      for (let i = 0; i < sp.oars; i++) {
        const z = -span / 2 + (i + 0.5) * (span / sp.oars) + b * (span / sp.oars) * 0.5;
        const w = prof(0.5 + z / sp.len).w;
        for (const s of [-1, 1]) {
          const px = s * (w + 0.004);
          const py = sp.side * (0.62 - b * 0.28);
          const ol = sp.beam * 1.15 + b * 0.03;
          // the oar dips outward and down to the water
          const tipX = px + s * ol;
          const tipY = -0.012;
          const pv = [px, py, z, s];
          const t = 0.009;
          k.quad([px, py + t, z - t], [tipX, tipY + t, z - t], [tipX, tipY + t, z + t], [px, py + t, z + t], PT.oar, [[0, 0], [1, 0], [1, 1], [0, 1]], pv);
          k.quad([px, py - t, z + t], [tipX, tipY - t, z + t], [tipX, tipY - t, z - t], [px, py - t, z - t], PT.oar, [[0, 0], [1, 0], [1, 1], [0, 1]], pv);
          // blade
          const bx = tipX - s * 0.03;
          k.quad([bx, tipY + 0.008, z - 0.018], [tipX + s * 0.01, tipY - 0.004, z - 0.018], [tipX + s * 0.01, tipY - 0.004, z + 0.018], [bx, tipY + 0.008, z + 0.018], PT.oar, [[0.9, 0], [1, 0], [1, 1], [0.9, 1]], pv);
        }
      }
  }
  // masts, sails, pennant on the tallest
  let tallest = 0;
  sp.masts.forEach((mz, mi) => {
    const top = sp.sailTop * (mi === 0 && sp.masts.length > 1 ? 1 : mi > 0 ? 0.86 : 1);
    k.box(0, (sp.side + top + 0.06) / 2, mz, 0.022, top + 0.06 - sp.side * 0.5, 0.022, PT.wood);
    k.sail(mz - 0.022, sp.side + 0.12, top, sp.sailHalf * (mi > 0 ? 0.88 : 1));
    if (top > tallest) tallest = top;
  });
  if (sp.masts.length) {
    const mz = sp.masts[0];
    const y = tallest + 0.065;
    // pennant: 6 segments, aUv.x = distance from the mast (flutter amplitude)
    const seg = 6;
    const lenP = 0.2;
    for (let i = 0; i < seg; i++) {
      const u0 = i / seg, u1 = (i + 1) / seg;
      const h0 = 0.035 * (1 - u0 * 0.8), h1 = 0.035 * (1 - u1 * 0.8);
      const a = [0, y, mz + u0 * lenP], b = [0, y, mz + u1 * lenP], c = [0, y - h1, mz + u1 * lenP], d = [0, y - h0, mz + u0 * lenP];
      k.quad(a, b, c, d, PT.pennant, [[u0, 1], [u1, 1], [u1, 0], [u0, 0]]);
      k.quad(b, a, d, c, PT.pennant, [[u1, 1], [u0, 1], [u0, 0], [u1, 0]]);
    }
  } else {
    // rowing boat: a short staff with the pennant at the stern
    const z = L * 0.8;
    k.box(0, sp.side + 0.1, z, 0.014, 0.2, 0.014, PT.wood);
    const y = sp.side + 0.2;
    for (let i = 0; i < 4; i++) {
      const u0 = i / 4, u1 = (i + 1) / 4;
      const a = [0, y, z + u0 * 0.12], b = [0, y, z + u1 * 0.12], c = [0, y - 0.03, z + u1 * 0.12], d = [0, y - 0.03, z + u0 * 0.12];
      k.quad(a, b, c, d, PT.pennant, [[u0, 1], [u1, 1], [u1, 0], [u0, 0]]);
      k.quad(b, a, d, c, PT.pennant, [[u1, 1], [u0, 1], [u0, 0], [u1, 0]]);
    }
  }
  return k.geometry();
}

export function buildQuad(): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute([-0.5, 0, -0.5, 0.5, 0, -0.5, 0.5, 0, 0.5, -0.5, 0, 0.5], 3));
  g.setIndex([0, 1, 2, 0, 2, 3]);
  return g;
}

export function buildWakeGrid(nx: number, nz: number): THREE.BufferGeometry {
  const pos: number[] = [];
  const idx: number[] = [];
  for (let j = 0; j <= nz; j++)
    for (let i = 0; i <= nx; i++) pos.push(-1 + (2 * i) / nx, 0, -0.5 + (1.5 * j) / nz);
  for (let j = 0; j < nz; j++)
    for (let i = 0; i < nx; i++) {
      const a = j * (nx + 1) + i;
      idx.push(a, a + nx + 1, a + 1, a + 1, a + nx + 1, a + nx + 2);
    }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  return g;
}

