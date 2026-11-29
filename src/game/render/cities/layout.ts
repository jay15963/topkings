/**
 * Procedural town plans (CPU, deterministic per settlement id). One plan holds every stage at once:
 * each part carries [minStage, maxStage], so the town GROWS in place — new houses fill the next ring,
 * a palisade gives way to stone walls, fields move outward ahead of the houses.
 *
 * Sizes are FIXED world km (GDD §9; M1-SPEC §6): footprint ≈ camp 3, aldeia 5, vila 8, cidade 12,
 * grande cidade 18 km. Heights are real km (the shader multiplies by the relief exaggeration).
 */
import { createRng } from "../core/noise";
import type { SettlementStyle } from "../../sim/types";

export const GEO_BOX = 0;
export const GEO_ROUND = 1;

/** Material codes (mirrored in shaders.ts). */
export const MAT = {
  house: 0,
  wood: 1,
  stoneWall: 2,
  gold: 3,
  temple: 4,
  tent: 5,
  tower: 6,
  palace: 7,
} as const;

/** Round-kit roof shapes. */
export const SHAPE = { cone: 0, dome: 1, flat: 2 } as const;

export interface Part {
  geo: number;
  dx: number;
  dz: number;
  rot: number;
  w: number;
  d: number;
  h: number;
  roofH: number;
  mat: number;
  shape: number;
  stilt: number;
  minStage: number;
  maxStage: number;
  /** Order of appearance inside its stage (growth animation stagger). */
  order: number;
}

export interface Field {
  dx: number;
  dz: number;
  rot: number;
  w: number;
  d: number;
  crop: number;
  minStage: number;
  maxStage: number;
}

export interface Emitter {
  dx: number;
  dz: number;
  /** Real km above the ground. */
  h: number;
  /** 0 chimney smoke, 1 camp fire. */
  kind: number;
  minStage: number;
  maxStage: number;
}

export interface TownPlan {
  parts: Part[];
  fields: Field[];
  emitters: Emitter[];
}

/** Footprint diameter (km) per stage. */
export const STAGE_FOOTPRINT_KM = [3, 5, 8, 12, 18];
/** Outer radius of the houses per stage (km). */
const HOUSE_R = [0.95, 1.75, 2.75, 4.25, 7.0];
/** Cumulative house counts per stage. */
const HOUSE_N = [0, 8, 26, 70, 150];
const PALISADE_R = 3.05;
const WALL_R = 4.6;
const OUTER_R = 7.45;

/** Is the point (km from the anchor, scene axes) usable (dry land, unless the style builds over water)? */
export type LandTest = (dx: number, dz: number) => boolean;

interface StyleSpec {
  /** Grid cell for houses (km). */
  cell: number;
  w: [number, number];
  d: [number, number];
  h: [number, number];
  roof: [number, number];
  round: number;
  shape: number;
  stilt: number;
  chimney: number;
}

const STYLE: Record<SettlementStyle, StyleSpec> = {
  adobe: { cell: 0.74, w: [0.46, 0.7], d: [0.4, 0.62], h: [0.03, 0.045], roof: [0, 0], round: 0.12, shape: SHAPE.dome, stilt: 0, chimney: 0.14 },
  timber: { cell: 0.8, w: [0.48, 0.66], d: [0.36, 0.48], h: [0.026, 0.034], roof: [0.03, 0.042], round: 0, shape: SHAPE.cone, stilt: 0, chimney: 0.32 },
  stilts: { cell: 0.86, w: [0.42, 0.58], d: [0.34, 0.44], h: [0.022, 0.028], roof: [0.034, 0.046], round: 0, shape: SHAPE.cone, stilt: 0.022, chimney: 0.2 },
  stone: { cell: 0.76, w: [0.44, 0.64], d: [0.38, 0.5], h: [0.03, 0.04], roof: [0.018, 0.026], round: 0.05, shape: SHAPE.cone, stilt: 0, chimney: 0.3 },
  hide: { cell: 0.82, w: [0.44, 0.56], d: [0.44, 0.56], h: [0.012, 0.016], roof: [0.026, 0.034], round: 1, shape: SHAPE.dome, stilt: 0, chimney: 0.22 },
  reed: { cell: 0.84, w: [0.5, 0.7], d: [0.32, 0.4], h: [0.012, 0.016], roof: [0.03, 0.036], round: 0.55, shape: SHAPE.dome, stilt: 0, chimney: 0.18 },
};

const TAU = Math.PI * 2;

function rangeOf(r: number, lo: number, hi: number) {
  return lo + (hi - lo) * r;
}

/** Build the full multi-stage plan of one settlement. Deterministic in (id, style). */
export function buildTownPlan(id: number, style: SettlementStyle, isLand: LandTest): TownPlan {
  const rng = createRng((id * 2654435761) >>> 0 || 1);
  const sp = STYLE[style];
  const parts: Part[] = [];
  const fields: Field[] = [];
  const emitters: Emitter[] = [];
  const cityRot = rng() * TAU;
  const ca = Math.cos(cityRot);
  const sa = Math.sin(cityRot);
  const overWater = style === "stilts";
  const ok = (dx: number, dz: number) => overWater || isLand(dx, dz);
  const local = (u: number, v: number): [number, number] => [u * ca - v * sa, u * sa + v * ca];

  // ---- stage 0: the band camp (hide tents around a fire) ----
  const tents = 5 + Math.floor(rng() * 3);
  for (let i = 0; i < tents; i++) {
    const a = (i / tents) * TAU + rng() * 0.5;
    const r = 0.5 + rng() * 0.45;
    const dx = Math.cos(a) * r;
    const dz = Math.sin(a) * r;
    const s = 0.36 + rng() * 0.16;
    parts.push({ geo: GEO_ROUND, dx, dz, rot: rng() * TAU, w: s, d: s, h: 0.004, roofH: 0.04 + rng() * 0.012, mat: MAT.tent, shape: SHAPE.cone, stilt: 0, minStage: 0, maxStage: 0, order: i });
  }
  // drying racks / sledges
  for (let i = 0; i < 2; i++) {
    const a = rng() * TAU;
    parts.push({ geo: GEO_BOX, dx: Math.cos(a) * 1.15, dz: Math.sin(a) * 1.15, rot: a, w: 0.36, d: 0.06, h: 0.012, roofH: 0, mat: MAT.wood, shape: 0, stilt: 0, minStage: 0, maxStage: 0, order: tents + i });
  }
  emitters.push({ dx: 0, dz: 0, h: 0.004, kind: 1, minStage: 0, maxStage: 1 });

  // ---- houses on a jittered street grid, growing outward ----
  interface Cell {
    dx: number;
    dz: number;
    r: number;
    key: number;
    rot: number;
  }
  const cells: Cell[] = [];
  const c = sp.cell;
  const n = Math.ceil(HOUSE_R[4] / c) + 1;
  for (let j = -n; j <= n; j++) {
    for (let i = -n; i <= n; i++) {
      const ju = (rng() - 0.5) * c * 0.32;
      const jv = (rng() - 0.5) * c * 0.32;
      const u = i * c + ju;
      const v = j * c + jv;
      // main streets (cross) and the ring road stay clear
      if (Math.abs(u) < c * 0.42 || Math.abs(v) < c * 0.42) continue;
      const r = Math.hypot(u, v);
      if (r > HOUSE_R[4] || r < 0.62) continue;
      if (Math.abs(r - WALL_R) < 0.42 || Math.abs(r - PALISADE_R) < 0.3) continue;
      const [dx, dz] = local(u, v);
      if (!ok(dx, dz)) continue;
      // aldeias are loose: rotate freely; walled towns follow the grid
      cells.push({ dx, dz, r, key: r + (rng() - 0.5) * 0.9, rot: cityRot + (rng() - 0.5) * 0.25 });
    }
  }
  cells.sort((a, b) => a.key - b.key);
  // reserved zones (plaza, palace): houses there stop at the stage before the monument arrives
  const palace = local(1.75, -1.75);
  let count = 0;
  let order = [0, 0, 0, 0, 0];
  for (const cell of cells) {
    let s = 1;
    while (s <= 4 && (cell.r > HOUSE_R[s] || count >= HOUSE_N[s])) s++;
    if (s > 4) continue;
    count++;
    let maxStage = 4;
    if (cell.r < 1.05) maxStage = Math.max(s, 1); // plaza from the vila on
    if (Math.hypot(cell.dx - palace[0], cell.dz - palace[1]) < 1.25) maxStage = Math.min(maxStage, 3);
    if (maxStage < s) continue;
    if (cell.r < 1.05 && s > 1) continue;
    const round = rng() < sp.round;
    const loose = s <= 1;
    const w = rangeOf(rng(), sp.w[0], sp.w[1]);
    const d = round ? w : rangeOf(rng(), sp.d[0], sp.d[1]);
    // centre of big towns: taller (two storeys)
    const tall = s >= 3 && cell.r < 3.2 && style !== "hide" && style !== "reed" ? 1.45 : 1;
    const h = rangeOf(rng(), sp.h[0], sp.h[1]) * tall;
    const roofH = rangeOf(rng(), sp.roof[0], sp.roof[1]);
    parts.push({
      geo: round ? GEO_ROUND : GEO_BOX,
      dx: cell.dx,
      dz: cell.dz,
      rot: loose ? rng() * TAU : cell.rot + (rng() < 0.5 ? 0 : Math.PI / 2),
      w,
      d,
      h,
      roofH: round ? Math.max(roofH, 0.02) : roofH,
      mat: MAT.house,
      shape: round ? sp.shape : 0,
      stilt: sp.stilt,
      minStage: s,
      maxStage,
      order: order[s]++,
    });
    if (rng() < sp.chimney && emitters.length < 12) emitters.push({ dx: cell.dx, dz: cell.dz, h: h + roofH * 0.7 + sp.stilt, kind: 0, minStage: s, maxStage });
  }
  order = order.map((o) => o + 1);

  // ---- vila: palisade with two gates + a shrine ----
  const ringWall = (r: number, minStage: number, maxStage: number, mat: number, thick: number, h: number, towerEvery: number) => {
    const seg = mat === MAT.wood ? 0.42 : 0.6;
    const nSeg = Math.ceil((TAU * r) / seg);
    const gap = 0.5 / r;
    let k = 0;
    for (let i = 0; i < nSeg; i++) {
      const a = (i + 0.5) / nSeg * TAU;
      // gates where the streets leave the town
      const rel = (((a - cityRot) % (Math.PI / 2)) + Math.PI / 2) % (Math.PI / 2);
      const atGate = rel < gap || rel > Math.PI / 2 - gap;
      const dx = Math.cos(a) * r;
      const dz = Math.sin(a) * r;
      if (!ok(dx, dz)) continue;
      if (atGate) {
        if (rel < gap * 1.4 && rel > gap * 0.6 && mat !== MAT.wood) {
          parts.push({ geo: GEO_ROUND, dx, dz, rot: 0, w: 0.46, d: 0.46, h: h * 1.9, roofH: 0.03, mat: MAT.tower, shape: SHAPE.cone, stilt: 0, minStage, maxStage, order: order[minStage]++ });
        }
        continue;
      }
      parts.push({ geo: GEO_BOX, dx, dz, rot: a + Math.PI / 2, w: (TAU * r) / nSeg + 0.02, d: thick, h, roofH: 0, mat, shape: 0, stilt: 0, minStage, maxStage, order: order[minStage]++ });
      if (towerEvery > 0 && k++ % towerEvery === 0) {
        parts.push({ geo: GEO_ROUND, dx, dz, rot: 0, w: thick * 2.1, d: thick * 2.1, h: h * 1.6, roofH: 0.022, mat: MAT.tower, shape: rng() < 0.5 ? SHAPE.flat : SHAPE.cone, stilt: 0, minStage, maxStage, order: order[minStage]++ });
      }
    }
  };
  ringWall(PALISADE_R, 2, 2, MAT.wood, 0.09, 0.024, 0);
  // shrine of the vila (replaced by the Nume temple at the cidade)
  parts.push({ geo: GEO_BOX, dx: 0, dz: 0, rot: cityRot, w: 0.82, d: 0.62, h: 0.04, roofH: style === "adobe" ? 0 : 0.045, mat: MAT.temple, shape: 0, stilt: 0, minStage: 2, maxStage: 2, order: 0 });
  parts.push({ geo: GEO_ROUND, dx: 0, dz: 0, rot: 0, w: 0.3, d: 0.3, h: 0.07, roofH: 0.03, mat: MAT.gold, shape: SHAPE.cone, stilt: 0, minStage: 2, maxStage: 2, order: 1 });

  // ---- cidade: stone walls with towers; Nume temple on the plaza ----
  ringWall(WALL_R, 3, 4, MAT.stoneWall, 0.2, 0.042, 4);
  // temple: stepped base, white drum, gold dome (the Nume's roof)
  parts.push({ geo: GEO_BOX, dx: 0, dz: 0, rot: cityRot, w: 1.5, d: 1.5, h: 0.012, roofH: 0, mat: MAT.stoneWall, shape: 0, stilt: 0, minStage: 3, maxStage: 4, order: 0 });
  parts.push({ geo: GEO_BOX, dx: 0, dz: 0, rot: cityRot, w: 1.15, d: 1.15, h: 0.024, roofH: 0, mat: MAT.stoneWall, shape: 0, stilt: 0, minStage: 3, maxStage: 4, order: 1 });
  parts.push({ geo: GEO_ROUND, dx: 0, dz: 0, rot: 0, w: 0.86, d: 0.86, h: 0.07, roofH: 0.065, mat: MAT.gold, shape: SHAPE.dome, stilt: 0, minStage: 3, maxStage: 4, order: 2 });
  for (let i = 0; i < 4; i++) {
    const [dx, dz] = local(Math.cos((i + 0.5) * Math.PI / 2) * 0.62, Math.sin((i + 0.5) * Math.PI / 2) * 0.62);
    parts.push({ geo: GEO_ROUND, dx, dz, rot: 0, w: 0.16, d: 0.16, h: 0.1, roofH: 0.03, mat: MAT.gold, shape: SHAPE.cone, stilt: 0, minStage: 3, maxStage: 4, order: 3 + i });
  }

  // ---- grande cidade / capital: outer wall, palace with towers ----
  ringWall(OUTER_R, 4, 4, MAT.stoneWall, 0.24, 0.05, 3);
  parts.push({ geo: GEO_BOX, dx: palace[0], dz: palace[1], rot: cityRot, w: 1.5, d: 1.05, h: 0.07, roofH: 0.05, mat: MAT.palace, shape: 0, stilt: 0, minStage: 4, maxStage: 4, order: 0 });
  parts.push({ geo: GEO_BOX, dx: palace[0], dz: palace[1], rot: cityRot + Math.PI / 2, w: 0.7, d: 0.5, h: 0.1, roofH: 0.04, mat: MAT.palace, shape: 0, stilt: 0, minStage: 4, maxStage: 4, order: 1 });
  for (let i = 0; i < 4; i++) {
    const cu = (i & 1 ? 1 : -1) * 0.8;
    const cv = (i & 2 ? 1 : -1) * 0.58;
    const [ox, oz] = local(cu, cv);
    parts.push({ geo: GEO_ROUND, dx: palace[0] + ox, dz: palace[1] + oz, rot: 0, w: 0.3, d: 0.3, h: 0.13, roofH: 0.05, mat: MAT.tower, shape: SHAPE.cone, stilt: 0, minStage: 4, maxStage: 4, order: 2 + i });
  }

  // ---- fields: patchwork ring just beyond the current edge of town ----
  const edge = [1.2, 1.95, PALISADE_R + 0.25, WALL_R + 0.35, OUTER_R + 0.4];
  for (let r = 1.35; r < 11; r += 0.72) {
    const nA = Math.max(6, Math.floor((TAU * r) / 0.78));
    const a0 = rng() * TAU;
    for (let i = 0; i < nA; i++) {
      if (rng() < 0.14) continue; // meadow gaps
      const a = a0 + (i / nA) * TAU + (rng() - 0.5) * 0.08;
      const rr = r + (rng() - 0.5) * 0.18;
      const dx = Math.cos(a) * rr;
      const dz = Math.sin(a) * rr;
      if (!isLand(dx, dz)) continue;
      // along a street: leave the road free
      const rel = (((a - cityRot) % (Math.PI / 2)) + Math.PI / 2) % (Math.PI / 2);
      if (rel < 0.28 / rr || rel > Math.PI / 2 - 0.28 / rr) continue;
      let minS = -1;
      let maxS = -1;
      for (let s = 1; s <= 4; s++) {
        const inside = rr - 0.35 > edge[s] && rr < edge[s] + (s === 1 ? 2.1 : 2.6);
        if (inside) {
          if (minS < 0) minS = s;
          maxS = s;
        } else if (minS >= 0) break;
      }
      if (minS < 0) continue;
      fields.push({
        dx,
        dz,
        rot: a + (rng() - 0.5) * 0.3,
        w: 0.42 + rng() * 0.3,
        d: (TAU * rr) / nA * (0.82 + rng() * 0.14),
        crop: Math.floor(rng() * 4),
        minStage: minS,
        maxStage: maxS,
      });
    }
  }
  return { parts, fields, emitters };
}
