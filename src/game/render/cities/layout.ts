/**
 * Procedural town plans (CPU, deterministic per settlement id). One plan holds every stage at once:
 * each part carries [minStage, maxStage], so the town GROWS in place — new houses fill the next ring,
 * a palisade gives way to stone walls, fields move outward ahead of the houses.
 *
 * Sizes are FIXED world km (GDD §9; M1-SPEC §6): footprint ≈ camp 3, aldeia 5, vila 8, cidade 12,
 * grande cidade 18 km (fields included). Heights are real km (the shader multiplies by the relief
 * exaggeration). A town is a dense street grid of small houses (one per lot, wings and sheds in the
 * centre), a plaza with the Nume's temple and market stalls, palisade → stone walls with towers and
 * gatehouses, a palace for the capital, piers on the water and bridges where a river crosses.
 *
 * Level of detail: every part has `lod` 0 (landmarks + a third of the houses), 1 (the other houses)
 * or 2 (wings, chimneys, stalls, flags, boats, shadows). The layer draws lod ≤ L, with L picked from
 * the town's size on screen, so far-away towns stay cheap and close-ups are dense.
 *
 * This module has no three.js dependency: other layers (water) may import its pure helpers.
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
  /** Banner on a pole (civ colour, waving). Box kit: stilt = pole height above `lift`, h = cloth height. */
  flag: 8,
  /** Market stall: striped awning. */
  awning: 9,
  /** Plain masonry (bridges, quays, chimneys, gatehouses). */
  masonry: 10,
  /** Plank deck (piers). */
  deck: 11,
  /** Boat hull. */
  hull: 12,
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
  /** Real km the part is raised above the ground (chimneys on roofs, flags on towers). */
  lift: number;
  /** 0 always drawn, 1 mid detail, 2 close-up only. */
  lod: number;
  minStage: number;
  maxStage: number;
  /** Order of appearance inside its stage (growth animation stagger). */
  order: number;
  /**
   * Population share 0..1 inside its first stage the town needs before this part is built (a fresh
   * cidade of 20k fills in and grows suburbs as it nears 80k). Ignored at later stages.
   */
  fill: number;
}

export interface Field {
  dx: number;
  dz: number;
  rot: number;
  w: number;
  d: number;
  /** 0..3 crops / pasture, 4 dirt road, 5 paved street. */
  crop: number;
  minStage: number;
  maxStage: number;
  /** From vila up: the field gives way (to suburbs along a road) once the town's fill passes this. */
  fillMax: number;
}

export interface Emitter {
  dx: number;
  dz: number;
  /** Real km above the ground. */
  h: number;
  /** 0 chimney smoke, 1 camp fire, 4 lantern (night only). */
  kind: number;
  lod: number;
  minStage: number;
  maxStage: number;
  fill: number;
}

/** The trampled-earth ground of the town (streets, plaza), one per stage. */
export interface Ground {
  dx: number;
  dz: number;
  rot: number;
  /** Radius km. */
  r: number;
  stage: number;
  /** The town outline: radius factor at 8 directions rot + k·45° (the ground follows the walls). */
  shape: number[];
}

export interface TownPlan {
  /** The plaza (town heart), km from the plan origin: always on dry ground, off any canal. */
  heart: [number, number];
  parts: Part[];
  fields: Field[];
  emitters: Emitter[];
  grounds: Ground[];
  /**
   * Debug tags of what this plan contains (plan form, citadel, castle, harbour, archgate, bridge-intra,
   * pasture, temple-N; stage-bound ones carry "@min-max"): lets dev hooks find real towns showing each.
   */
  features: string[];
}


/** Footprint diameter (km) per stage (fields included). */
export const STAGE_FOOTPRINT_KM = [3, 5, 8, 12, 18];
/** Outer radius of the houses per stage (km). */
const HOUSE_R = [0.95, 1.75, 2.75, 4.25, 7.0];
/** Cumulative house counts per stage (inside the walls; suburbs come on top). */
const HOUSE_N = [0, 16, 60, 190, 460];
const PALISADE_R = 3.05;
const WALL_R = 4.6;
const OUTER_R = 7.45;
/** Radius of the built town (houses, walls) per stage, km from the town heart. */
const BUILT_R = [1.25, 2.0, PALISADE_R + 0.15, WALL_R + 0.2, OUTER_R + 0.25];
/** Plaza radius per stage (houses keep out of it). */
const PLAZA_R = [0, 0, 1.0, 1.5, 1.6];
/** Longest bridge a town builds at each stage (km): footbridges for aldeia / vila, stone for cities. */
const BRIDGE_MAX_KM = [0, 0.8, 1.6, 4.5, 8.5];
/** How far the roads run out of town at each stage (km from the heart); roads to neighbours run on. */
const ROAD_END = [0, 3.8, 6.2, 9.6, 13.2];
const ROAD_FAR = 4.5;
/** Half width of the main streets (km). */
const STREET = 0.17;
/** Suburbs: how far beyond the wall the houses line the roads (km) at full fill. */
const SUBURB_KM = 2.3;

/**
 * Radius (km, around the settlement's anchor) inside which a river ribbon must not be drawn over the
 * town: the built area (houses, walls, quays) at that stage. Pure — safe to import anywhere
 * (no three.js). Fields lie beyond it. Keep the name stable (the water layer uses it).
 */
export function cityClearRadiusKm(stage: number): number {
  const s = Math.max(0, Math.min(4, Math.round(stage)));
  return BUILT_R[s];
}

/** Is the point (km from the anchor, scene axes) usable (dry land, unless the style builds over water)? */
export type LandTest = (dx: number, dz: number) => boolean;

interface StyleSpec {
  /** Grid cell for houses (km). */
  cell: number;
  w: [number, number];
  d: [number, number];
  h: [number, number];
  roof: [number, number];
  /** Share of round houses. */
  round: number;
  shape: number;
  stilt: number;
  /** Share of houses with a chimney (smoke at most on a few). */
  chimney: number;
  /** Share of houses with a wing / shed (in the centre of bigger towns). */
  wing: number;
  /** Fields: 0 concentric patchwork, 1 long open-field strips, 2 small irrigated plots, 3 pasture. */
  fields: number;
}

const STYLE: Record<SettlementStyle, StyleSpec> = {
  adobe: { cell: 0.48, w: [0.28, 0.42], d: [0.26, 0.38], h: [0.022, 0.032], roof: [0, 0], round: 0.1, shape: SHAPE.dome, stilt: 0, chimney: 0.1, wing: 0.5, fields: 2 },
  timber: { cell: 0.5, w: [0.3, 0.42], d: [0.22, 0.3], h: [0.02, 0.026], roof: [0.03, 0.042], round: 0, shape: SHAPE.cone, stilt: 0, chimney: 0.45, wing: 0.35, fields: 1 },
  stilts: { cell: 0.54, w: [0.28, 0.38], d: [0.22, 0.28], h: [0.016, 0.02], roof: [0.034, 0.044], round: 0, shape: SHAPE.cone, stilt: 0.02, chimney: 0.2, wing: 0.15, fields: 0 },
  stone: { cell: 0.48, w: [0.28, 0.4], d: [0.24, 0.32], h: [0.024, 0.032], roof: [0.018, 0.026], round: 0.06, shape: SHAPE.cone, stilt: 0, chimney: 0.4, wing: 0.4, fields: 1 },
  hide: { cell: 0.52, w: [0.3, 0.38], d: [0.3, 0.38], h: [0.01, 0.013], roof: [0.024, 0.032], round: 1, shape: SHAPE.dome, stilt: 0, chimney: 0.25, wing: 0, fields: 3 },
  reed: { cell: 0.54, w: [0.34, 0.48], d: [0.2, 0.26], h: [0.01, 0.013], roof: [0.026, 0.032], round: 0.6, shape: SHAPE.dome, stilt: 0, chimney: 0.18, wing: 0.1, fields: 0 },
};

const TAU = Math.PI * 2;

function smoothstep01(x: number) {
  const t = x < 0 ? 0 : x > 1 ? 1 : x;
  return t * t * (3 - 2 * t);
}

function rangeOf(r: number, lo: number, hi: number) {
  return lo + (hi - lo) * r;
}

export interface PlanOptions {
  /**
   * Is the point (km from the plan origin) in a river ribbon? `canal` = the quayed canal the water
   * layer draws inside a town core; otherwise the full bed as drawn up close.
   */
  wet?: (dx: number, dz: number, canal: boolean) => boolean;
  /** The full bed as drawn at the closest Campanha zooms (min px stroke): fields keep off it. */
  isRiverBed?: LandTest;
  /** The water layer narrows rivers to canals inside the town core (cityClearRadiusKm) around `anchor`. */
  canal?: boolean;
  /** The settlement anchor in plan coordinates (the water layer's core centre). Default (0, 0). */
  anchor?: [number, number];
  coastal?: boolean;
  capital?: boolean;
  /** Directions (radians, atan2(dz, dx) in scene axes) toward neighbouring towns: roads leave that way. */
  roads?: number[];
  /** Direction of a river running through / beside the town (an oval town stretches along it). */
  riverDir?: number;
  /** Ground height (km) as drawn up close: a hill inside the walls carries a citadel / acropolis. */
  heightAt?: (dx: number, dz: number) => number;
  /** Temple form 0..4 (the Nume's); −1 / absent = the style's tradition. */
  temple?: number;
  /**
   * Is the point (km from the plan origin) open water AS DRAWN (all-water SDF, past the lake coves)?
   * The coarse land mask marks some lakes far wider than the water layer draws them (a dry sand rim):
   * a harbour needs real water off its quays.
   */
  openWater?: LandTest;
}

/** Town plan forms: organic oval (follows a river / coast), squared grid, walled polygon. */
const FORM_ORGANIC = 0;
const FORM_GRID = 1;
const FORM_POLY = 2;
/** Chance of a grid / polygon plan per style (the rest grow organically). */
const FORM_P: Record<SettlementStyle, [number, number]> = {
  adobe: [0.5, 0.25],
  stone: [0.3, 0.45],
  timber: [0.12, 0.4],
  stilts: [0.15, 0],
  hide: [0, 0],
  reed: [0, 0.1],
};
/** Temple forms: gold dome, stepped terrace (ziggurat), colonnade, tiered tower, standing stones. */
export const TEMPLE_FORMS = 5;

interface Avenue {
  /** Polyline from the heart outward (plan km), with the radius from the heart of each point. */
  x: number[];
  z: number[];
  r: number[];
  /** Runs on toward a neighbour (beyond the fields). */
  far: boolean;
}

interface HouseRec {
  parts: Part[];
  ems: Emitter[];
}

/** Build the full multi-stage plan of one settlement. Deterministic in (id, style, terrain, options). */
export function buildTownPlan(id: number, style: SettlementStyle, isLand: LandTest, opts: PlanOptions = {}): TownPlan {
  const rng = createRng((id * 2654435761) >>> 0 || 1);
  const sp = STYLE[style];
  // the town's plan form, its axis and its outline (deterministic per id / style / site)
  const fr = rng();
  const [pGrid, pPoly] = FORM_P[style];
  const form = fr < pGrid ? FORM_GRID : fr < pGrid + pPoly ? FORM_POLY : FORM_ORGANIC;
  // loose styles (tents, reed) scatter their huts instead of building terraced blocks
  const loose0 = style === "hide" || style === "reed";
  const parts: Part[] = [];
  const fields: Field[] = [];
  const emitters: Emitter[] = [];
  const grounds: Ground[] = [];
  const rot0 = rng() * TAU;
  // a grid town lays its streets along the river (or squared to nothing in particular)
  const cityRot = form === FORM_GRID && opts.riverDir !== undefined ? opts.riverDir : rot0;
  const ca = Math.cos(cityRot);
  const sa = Math.sin(cityRot);
  const overWater = style === "stilts";
  const wet = opts.wet ?? (() => false);
  const isRiverBed = opts.isRiverBed ?? ((dx: number, dz: number) => wet(dx, dz, false));
  const [ax, az] = opts.anchor ?? [0, 0];
  const canal = opts.canal ?? false;
  // the river at a stage: a canal inside that stage's core (as the water layer draws it), else the bed
  const inCore = (dx: number, dz: number, stage: number) => canal && Math.hypot(dx - ax, dz - az) < cityClearRadiusKm(stage) * 0.9;
  const wetAt = (dx: number, dz: number, stage: number) => wet(dx, dz, inCore(dx, dz, stage));
  // stilt houses may stand in marsh and shallows, never in a river channel
  const okAt = (dx: number, dz: number, stage: number) => !wetAt(dx, dz, stage) && (overWater || isLand(dx, dz));
  const local = (u: number, v: number): [number, number] => [u * ca - v * sa, u * sa + v * ca];
  const P = (p: Omit<Part, "lift" | "lod" | "fill"> & Partial<Pick<Part, "lift" | "lod" | "fill">>) => {
    const part: Part = { lift: 0, lod: 0, fill: 0, ...p };
    parts.push(part);
    return part;
  };
  const E = (e: Omit<Emitter, "fill"> & Partial<Pick<Emitter, "fill">>) => {
    const em: Emitter = { fill: 0, ...e };
    emitters.push(em);
    return em;
  };
  const order = [0, 0, 0, 0, 0];

  // ---- stage 0: the band camp (hide tents around a fire) ----
  const tents = 6 + Math.floor(rng() * 4);
  for (let i = 0; i < tents; i++) {
    const a = (i / tents) * TAU + rng() * 0.5;
    const r = 0.45 + rng() * 0.45;
    const dx = Math.cos(a) * r;
    const dz = Math.sin(a) * r;
    if (!okAt(dx, dz, 0)) continue;
    const s = 0.3 + rng() * 0.14;
    P({ geo: GEO_ROUND, dx, dz, rot: rng() * TAU, w: s, d: s, h: 0.004, roofH: 0.036 + rng() * 0.012, mat: MAT.tent, shape: SHAPE.cone, stilt: 0, minStage: 0, maxStage: 0, order: i });
  }
  // drying racks / sledges
  for (let i = 0; i < 3; i++) {
    const a = rng() * TAU;
    P({ geo: GEO_BOX, dx: Math.cos(a) * 1.1, dz: Math.sin(a) * 1.1, rot: a, w: 0.3, d: 0.05, h: 0.01, roofH: 0, mat: MAT.wood, shape: 0, stilt: 0, lod: 1, minStage: 0, maxStage: 0, order: tents + i });
  }
  E({ dx: 0, dz: 0, h: 0.004, kind: 1, lod: 0, minStage: 0, maxStage: 1 });
  // the band's carried standard: a tall pole by the fire with a waving cloth in the band colour
  P({ geo: GEO_BOX, dx: 0.32, dz: -0.18, rot: rng() * TAU, w: 0.2, d: 0.008, h: 0.06, roofH: 0, mat: MAT.flag, shape: 0, stilt: 0.1, lift: 0, lod: 0, minStage: 0, maxStage: 0, order: tents + 3 });

  // ---- the town heart: the WHOLE plaza disc (temple, stalls, kerb) stands on dry ground, off any
  // canal; a river may cross the town, never its plaza. Search outward for the nearest such disc.
  const discR = PLAZA_R[4] + 0.3;
  const ring: [number, number][] = [[0, 0]];
  for (let i = 0; i < 8; i++) ring.push([Math.cos((i / 8) * TAU) * 0.8, Math.sin((i / 8) * TAU) * 0.8]);
  for (let i = 0; i < 18; i++) ring.push([Math.cos((i / 18) * TAU) * discR, Math.sin((i / 18) * TAU) * discR]);
  const discCost = (cx: number, cz: number) => {
    let cost = 0;
    for (const [ox, oz] of ring) {
      const x = cx + ox;
      const z = cz + oz;
      if (wetAt(x, z, 3)) cost += 3;
      else if (!overWater && !isLand(x, z)) cost += 1;
    }
    return cost;
  };
  let hu = 0;
  let hv = 0;
  {
    let best = discCost(0, 0);
    if (best > 0) {
      search: for (let r = 0.4; r <= 4.0 + 1e-6; r += 0.4) {
        for (let i = 0; i < 16; i++) {
          const a = (i / 16) * TAU;
          const u = Math.cos(a) * r;
          const v = Math.sin(a) * r;
          const [dx, dz] = local(u, v);
          const cost = discCost(dx, dz);
          if (cost < best) {
            best = cost;
            hu = u;
            hv = v;
            if (cost === 0) break search;
          }
        }
      }
    }
  }
  const heart = local(hu, hv);
  const [hx, hz] = heart;

  // ---- the shore around the heart: how far the dry land runs in each direction ----
  const SHORE_N = 32;
  const shoreR: number[] = [];
  let seaA = 0;
  let seaR = 1e9;
  for (let i = 0; i < SHORE_N; i++) {
    const a = (i / SHORE_N) * TAU;
    let R = 1e9;
    if (!overWater) {
      for (let r = 0.6; r <= 11; r += 0.2) {
        if (!isLand(hx + Math.cos(a) * r, hz + Math.sin(a) * r)) {
          R = r;
          break;
        }
      }
    }
    shoreR.push(R);
    if (R < seaR) {
      seaR = R;
      seaA = a;
    }
  }

  // ---- the outline: organic oval (stretched along the river or the shore), squared grid, or a walled
  // polygon of straight runs between corner towers. F(a) = radius factor (max 1.04, so the town stays
  // inside the water layer's clearance) applied to every wall, the houses' rings, the fields, the ground.
  const ph = [rng() * TAU, rng() * TAU, rng() * TAU];
  const amp = form === FORM_ORGANIC ? 0.05 + rng() * 0.05 : 0.015;
  const wallShape = (a: number) => 0.55 * Math.sin(2 * a + ph[0]) + 0.3 * Math.sin(3 * a + ph[1]) + 0.15 * Math.sin(5 * a + ph[2]);
  const axisA = opts.riverDir ?? (seaR < 9 ? seaA + Math.PI / 2 : rot0);
  const ecc = form === FORM_ORGANIC ? (opts.riverDir !== undefined ? 1.4 + rng() * 0.35 : seaR < 9 ? 1.3 + rng() * 0.3 : 1.15 + rng() * 0.35) : form === FORM_POLY ? 1 + rng() * 0.25 : 1;
  const aspect = form === FORM_GRID ? 1 + rng() * 0.3 : 1;
  const polyN = 5 + Math.floor(rng() * 4);
  const polyC: [number, number][] = [];
  for (let i = 0; i < polyN; i++) {
    const a = cityRot + ((i + (rng() - 0.5) * 0.55) / polyN) * TAU;
    const rr = 0.86 + rng() * 0.2;
    polyC.push([Math.cos(a) * rr, Math.sin(a) * rr]);
  }
  const rawF = (a: number) => {
    const da = a - axisA;
    const oval = 1 / Math.hypot(Math.cos(da), Math.sin(da) * ecc);
    if (form === FORM_GRID) {
      const t = a - cityRot;
      const p = 6;
      return Math.pow(Math.pow(Math.abs(Math.cos(t)), p) + Math.pow(Math.abs(Math.sin(t)) * aspect, p), -1 / p) * (1 - amp + amp * wallShape(a));
    }
    if (form === FORM_POLY) {
      // the ray from the heart meets the polygon's edge
      const dx = Math.cos(a);
      const dz = Math.sin(a);
      let best = 1e9;
      for (let i = 0; i < polyN; i++) {
        const [x0, z0] = polyC[i];
        const [x1, z1] = polyC[(i + 1) % polyN];
        const ex = x1 - x0;
        const ez = z1 - z0;
        const den = dx * ez - dz * ex;
        if (Math.abs(den) < 1e-9) continue;
        const t = (x0 * ez - z0 * ex) / den;
        const u = (x0 * dz - z0 * dx) / den;
        if (t > 0 && u >= -1e-6 && u <= 1 + 1e-6) best = Math.min(best, t);
      }
      return (best < 1e8 ? best : 1) * Math.pow(oval, 0.6);
    }
    return oval * (1 - amp + amp * wallShape(a));
  };
  const F_N = 256;
  const fTab = new Float32Array(F_N + 1);
  let fMax = 0;
  for (let i = 0; i < F_N; i++) {
    fTab[i] = rawF((i / F_N) * TAU);
    fMax = Math.max(fMax, fTab[i]);
  }
  for (let i = 0; i < F_N; i++) fTab[i] *= 1.04 / fMax;
  fTab[F_N] = fTab[0];
  /** Outline factor in direction a (from the heart). */
  const F = (a: number) => {
    const u = ((((a / TAU) % 1) + 1) % 1) * F_N;
    const i = Math.floor(u);
    return fTab[i] + (fTab[i + 1] - fTab[i]) * (u - i);
  };
  const wallR = (base: number, a: number) => base * F(a);

  // ---- main streets / roads. Organic and polygon towns: 3–6 gently winding avenues from the plaza
  // toward the neighbours. Grid towns: two straight crossing axes (four gates), the roads beyond the
  // walls bending toward the neighbours.
  const avenues: Avenue[] = [];
  if (form === FORM_GRID) {
    const roads = opts.roads ?? [];
    for (let k = 0; k < 4; k++) {
      const a0 = cityRot + (k * Math.PI) / 2;
      // the nearest neighbour road within ±70° of this axis takes it over beyond the walls
      let target = a0;
      let far = false;
      let bestD = 1.22;
      for (const a of roads) {
        const d = Math.abs(Math.atan2(Math.sin(a - a0), Math.cos(a - a0)));
        if (d < bestD) {
          bestD = d;
          target = a;
          far = true;
        }
      }
      const end = ROAD_END[4] + (far ? ROAD_FAR : 0);
      const straight = wallR(OUTER_R, a0) + 0.7;
      const dT = Math.atan2(Math.sin(target - a0), Math.cos(target - a0));
      const av: Avenue = { x: [hx], z: [hz], r: [0], far };
      let px = hx;
      let pz = hz;
      for (let s = 0.35; s <= end * 1.4; s += 0.35) {
        const h = a0 + dT * smoothstep01((s - straight) / 3.5);
        px += Math.cos(h) * 0.35;
        pz += Math.sin(h) * 0.35;
        const r = Math.hypot(px - hx, pz - hz);
        if (r <= av.r[av.r.length - 1] + 0.05) break;
        av.x.push(px);
        av.z.push(pz);
        av.r.push(r);
        if (r > end) break;
      }
      avenues.push(av);
    }
  } else {
    const dirs: { a: number; far: boolean }[] = [];
    for (const a of opts.roads ?? []) {
      if (dirs.length >= 4) break;
      if (dirs.some((d) => Math.abs(Math.atan2(Math.sin(a - d.a), Math.cos(a - d.a))) < 0.62)) continue;
      dirs.push({ a, far: true });
    }
    if (dirs.length === 0) {
      const n0 = 3 + Math.floor(rng() * 2);
      for (let k = 0; k < n0; k++) dirs.push({ a: cityRot + (k / n0) * TAU + (rng() - 0.5) * 0.35, far: false });
    }
    for (let guard = 0; guard < 6; guard++) {
      dirs.sort((p, q) => p.a - q.a);
      let gi = 0;
      let gap = 0;
      for (let k = 0; k < dirs.length; k++) {
        const a0 = dirs[k].a;
        const a1 = k + 1 < dirs.length ? dirs[k + 1].a : dirs[0].a + TAU;
        if (a1 - a0 > gap) {
          gap = a1 - a0;
          gi = k;
        }
      }
      if ((dirs.length >= 3 && gap <= 2.3) || dirs.length >= 6) break;
      dirs.push({ a: dirs[gi].a + gap * (0.5 + (rng() - 0.5) * 0.2), far: false });
    }
    for (const d of dirs) {
      // organic towns: lanes that wander; polygon towns: straighter streets between the gates
      const bend = (form === FORM_POLY ? 0.04 + rng() * 0.08 : 0.1 + rng() * 0.18) * (rng() < 0.5 ? -1 : 1);
      const freq = 0.22 + rng() * 0.3;
      const pph = rng() * TAU;
      const end = ROAD_END[4] + (d.far ? ROAD_FAR : 0);
      const av: Avenue = { x: [], z: [], r: [], far: d.far };
      for (let r = 0; r <= end + 1e-6; r += 0.35) {
        const a = d.a + bend * (Math.sin(r * freq + pph) - Math.sin(pph)) * Math.min(1, r / 2.5);
        av.x.push(hx + Math.cos(a) * r);
        av.z.push(hz + Math.sin(a) * r);
        av.r.push(r);
      }
      avenues.push(av);
    }
  }
  /** Distance (km) to the nearest avenue (only pieces starting within `upToR` of the heart); `tan.a` = its direction. */
  const tan = { a: 0 };
  const avDist = (x: number, z: number, upToR = 1e9) => {
    let best = 1e9;
    for (const av of avenues) {
      for (let i = 1; i < av.x.length; i++) {
        if (av.r[i - 1] > upToR) break;
        const x0 = av.x[i - 1];
        const z0 = av.z[i - 1];
        const ex = av.x[i] - x0;
        const ez = av.z[i] - z0;
        const l2 = ex * ex + ez * ez;
        let t = l2 > 0 ? ((x - x0) * ex + (z - z0) * ez) / l2 : 0;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const d = Math.hypot(x0 + ex * t - x, z0 + ez * t - z);
        if (d < best) {
          best = d;
          tan.a = Math.atan2(ez, ex);
        }
      }
    }
    return best;
  };
  /** Point at radius R (km from the heart) along an avenue, and its direction. */
  const along = (av: Avenue, R: number): [number, number, number] => {
    let k = 1;
    while (k < av.r.length - 1 && av.r[k] < R) k++;
    const t = Math.max(0, Math.min(1, (R - av.r[k - 1]) / Math.max(1e-6, av.r[k] - av.r[k - 1])));
    const ex = av.x[k] - av.x[k - 1];
    const ez = av.z[k] - av.z[k - 1];
    return [av.x[k - 1] + ex * t, av.z[k - 1] + ez * t, Math.atan2(ez, ex)];
  };
  /** Where an avenue crosses the wall of base radius `base`: point and the street's direction. */
  const crossing = (av: Avenue, base: number): [number, number, number] | null => {
    for (let i = 1; i < av.x.length; i++) {
      const a = Math.atan2(av.z[i] - hz, av.x[i] - hx);
      const R = wallR(base, a);
      if (av.r[i] >= R) return along(av, R);
    }
    return null;
  };

  // ---- the palace (a capital's from cidade, else grande cidade's) on dry ground beside the plaza ----
  const palMin = opts.capital ? 3 : 4;
  let palace: [number, number] | null = null;
  for (const [pu, pv] of [[1.95, -1.95], [-1.95, 1.95], [1.95, 1.95], [-1.95, -1.95]]) {
    const [px, pz] = local(hu + pu, hv + pv);
    let good = avDist(px, pz, 4) > 0.75;
    for (const [ox, oz] of [[0, 0], [0.75, 0.55], [-0.75, 0.55], [0.75, -0.55], [-0.75, -0.55]]) {
      if (!good) break;
      const [lx, lz] = local(ox, oz);
      if (!okAt(px + lx, pz + lz, palMin)) good = false;
    }
    if (good) {
      palace = [px, pz];
      break;
    }
  }

  const dryDisc = (x: number, z: number, half: number, stage: number) => {
    for (const [ox, oz] of [[0, 0], [half, half], [-half, half], [half, -half], [-half, -half], [half * 1.3, 0], [-half * 1.3, 0], [0, half * 1.3], [0, -half * 1.3]]) {
      if (!okAt(x + ox, z + oz, stage)) return false;
    }
    return true;
  };
  /** Areas houses give way to from a stage on (palace, citadel, harbour warehouses): x, z, radius, stage. */
  const keepOut: [number, number, number, number][] = [];
  if (palace) keepOut.push([palace[0], palace[1], 1.0, palMin]);
  /** The first stage from which (x, z) is kept clear of houses (99 = never). */
  const keptOut = (x: number, z: number) => {
    let ms = 99;
    for (const [kx, kz, kr, ks] of keepOut) if (Math.hypot(x - kx, z - kz) < kr) ms = Math.min(ms, ks);
    return ms;
  };

  // ---- a citadel: on the highest knoll inside the walls (an acropolis carrying the Nume's temple),
  // else, for some walled polygon towns, a castle anchoring a corner of the walls ----
  let acro: [number, number] | null = null;
  let castle: [number, number] | null = null;
  if (opts.heightAt && !loose0) {
    const h0 = opts.heightAt(hx, hz);
    let best = 0.028;
    for (const r of [1.5, 2.1, 2.7, 3.3]) {
      for (let i = 0; i < 14; i++) {
        const a = (i / 14) * TAU + r;
        const x = hx + Math.cos(a) * r;
        const z = hz + Math.sin(a) * r;
        if (r > wallR(WALL_R, a) - 0.95) continue;
        if (avDist(x, z, 8) < 0.78) continue;
        if (palace && Math.hypot(x - palace[0], z - palace[1]) < 1.7) continue;
        if (!dryDisc(x, z, 0.62, 3)) continue;
        const prom = opts.heightAt(x, z) - h0;
        if (prom > best) {
          best = prom;
          acro = [x, z];
        }
      }
    }
  }
  if (!acro && form === FORM_POLY && rng() < 0.65) {
    for (let k = 0; k < polyN && !castle; k++) {
      const [cx0, cz0] = polyC[k];
      const a = Math.atan2(cz0, cx0);
      const R = wallR(WALL_R, a) - 0.78;
      const x = hx + Math.cos(a) * R;
      const z = hz + Math.sin(a) * R;
      if (avDist(x, z, 8) < 0.72 || (palace && Math.hypot(x - palace[0], z - palace[1]) < 1.6)) continue;
      if (dryDisc(x, z, 0.5, 3)) castle = [x, z];
    }
  }
  const features: string[] = [form === FORM_GRID ? "grid" : form === FORM_POLY ? "polygon" : "organic"];
  if (acro) features.push("citadel");
  if (castle) features.push("castle");
  if (acro) keepOut.push([acro[0], acro[1], 1.1, 3]);
  if (castle) keepOut.push([castle[0], castle[1], 0.8, 3]);

  // ---- harbour district (a coastal cidade): quays along the shore, warehouses, a mole with a lighthouse ----
  // the sim's coastal flag is coarse (it marks towns tens of km inland, and misses some on the shore):
  // the plan trusts the shore it actually sees — open water within the walls on several rays
  const wetRays = shoreR.filter((R, i) => R < wallR(WALL_R, (i / SHORE_N) * TAU) + 1.5).length;
  // …and the water must really be drawn off the quays (not a sand rim the coarse mask calls lake)
  const drawnWater = !opts.openWater || [0, -0.25, 0.25].every((o) => opts.openWater!(hx + Math.cos(seaA + o) * (seaR + 2.2), hz + Math.sin(seaA + o) * (seaR + 2.2)));
  const harbour = !overWater && drawnWater && seaR > 1.6 && seaR < wallR(WALL_R, seaA) + 1.0 && (wetRays >= 3 || (!!opts.coastal && wetRays >= 1));
  if (harbour) features.push("harbour");
  if (harbour) {
    const da = 0.34 / seaR;
    const shoreAt = (a: number) => {
      for (let r = Math.max(0.6, seaR - 1.6); r <= seaR + 1.6; r += 0.05) {
        if (!isLand(hx + Math.cos(a) * r, hz + Math.sin(a) * r)) return r;
      }
      return -1;
    };
    const sidePts: [number, number, number][][] = [[], []];
    for (let sd = 0; sd < 2; sd++) {
      for (let k = sd === 0 ? 0 : 1; k <= 9; k++) {
        const a = seaA + (sd === 0 ? k : -k) * da;
        const r = shoreAt(a);
        if (r < 0 || r > wallR(WALL_R, a) + 1.0) break;
        sidePts[sd].push([hx + Math.cos(a) * (r - 0.07), hz + Math.sin(a) * (r - 0.07), a]);
      }
    }
    const pts = [...sidePts[1].reverse(), ...sidePts[0]];
    let wh = 0;
    for (let i = 1; i < pts.length; i++) {
      const [x0, z0] = pts[i - 1];
      const [x1, z1] = pts[i];
      const len = Math.hypot(x1 - x0, z1 - z0);
      if (len > 0.9) continue;
      const ra = Math.atan2(z1 - z0, x1 - x0);
      const mx = (x0 + x1) / 2;
      const mz = (z0 + z1) / 2;
      P({ geo: GEO_BOX, dx: mx, dz: mz, rot: ra, w: len + 0.03, d: 0.1, h: 0.007, roofH: 0, mat: MAT.masonry, shape: 0, stilt: 0, lod: 0, minStage: 3, maxStage: 4, order: order[3]++ });
      // warehouses behind the quay (long gabled sheds facing the water), a timber crane in front
      if (i % 2 === 1 && wh < 6) {
        const a = pts[i][2];
        const wx = mx - Math.cos(a) * 0.36;
        const wz = mz - Math.sin(a) * 0.36;
        if (okAt(wx, wz, 3) && avDist(wx, wz) > STREET + 0.24) {
          wh++;
          keepOut.push([wx, wz, 0.36, 3]);
          P({ geo: GEO_BOX, dx: wx, dz: wz, rot: ra, w: 0.44, d: 0.2, h: 0.03, roofH: 0.022, mat: MAT.house, shape: 0, stilt: 0, lod: 0, minStage: 3, maxStage: 4, order: order[3]++ });
          P({ geo: GEO_BOX, dx: mx, dz: mz, rot: ra, w: 0.02, d: 0.02, h: 0.056, roofH: 0, mat: MAT.wood, shape: 0, stilt: 0, lod: 2, minStage: 3, maxStage: 4, order: order[3]++ });
          P({ geo: GEO_BOX, dx: mx + Math.cos(a) * 0.05, dz: mz + Math.sin(a) * 0.05, rot: a, w: 0.16, d: 0.018, h: 0.008, roofH: 0, mat: MAT.wood, shape: 0, stilt: 0, lift: 0.05, lod: 2, minStage: 3, maxStage: 4, order: order[3]++ });
        }
      }
    }
    // the mole: out to sea, then bending to shelter the basin; a lighthouse with a fire at its head
    const r0 = shoreAt(seaA);
    if (r0 > 0) {
      const sx = hx + Math.cos(seaA) * r0;
      const sz = hz + Math.sin(seaA) * r0;
      const sgn = rng() < 0.5 ? 1 : -1;
      let px = sx;
      let pz = sz;
      let head: [number, number] | null = null;
      for (let k = 0; k < 9; k++) {
        const h = k < 5 ? seaA : seaA + sgn * 1.2;
        const nx = px + Math.cos(h) * 0.19;
        const nz = pz + Math.sin(h) * 0.19;
        if (k > 0 && (isLand(nx, nz) || wet(nx, nz, false))) break;
        px = nx;
        pz = nz;
        P({ geo: GEO_BOX, dx: px, dz: pz, rot: h, w: 0.22, d: 0.1, h: 0.009, roofH: 0, mat: MAT.masonry, shape: 0, stilt: 0, lod: 0, minStage: 3, maxStage: 4, order: order[3]++ });
        head = [px, pz];
      }
      if (head) {
        P({ geo: GEO_ROUND, dx: head[0], dz: head[1], rot: 0, w: 0.15, d: 0.15, h: 0.15, roofH: 0.03, mat: MAT.tower, shape: SHAPE.cone, stilt: 0, lod: 0, minStage: 3, maxStage: 4, order: order[3]++ });
        E({ dx: head[0], dz: head[1], h: 0.155, kind: 1, lod: 0, minStage: 3, maxStage: 4 });
        E({ dx: head[0], dz: head[1], h: 0.17, kind: 4, lod: 0, minStage: 3, maxStage: 4 });
        // ships moored in the sheltered basin
        let ships = 0;
        for (let k = 0; k < 10 && ships < 5; k++) {
          const t = 0.3 + (k % 5) * 0.16;
          const off = (0.22 + Math.floor(k / 5) * 0.2) * sgn;
          const bx = sx + Math.cos(seaA) * t - Math.sin(seaA) * off;
          const bz = sz + Math.sin(seaA) * t + Math.cos(seaA) * off;
          if (isLand(bx, bz) || isLand(bx + Math.cos(seaA) * 0.12, bz + Math.sin(seaA) * 0.12)) continue;
          ships++;
          const ba = seaA + (rng() - 0.5) * 0.5;
          P({ geo: GEO_BOX, dx: bx, dz: bz, rot: ba, w: 0.24, d: 0.07, h: 0.009, roofH: 0, mat: MAT.hull, shape: 0, stilt: 0, lod: 1, minStage: 3, maxStage: 4, order: order[3]++ });
          P({ geo: GEO_BOX, dx: bx, dz: bz, rot: ba + Math.PI / 2, w: 0.08, d: 0.004, h: 0.06, roofH: 0, mat: MAT.flag, shape: 1, stilt: 0.012, lift: 0.007, lod: 1, minStage: 3, maxStage: 4, order: order[3]++ });
        }
      }
    }
  }

  // ---- houses on a jittered street grid between the avenues, growing outward ----
  interface Cell {
    dx: number;
    dz: number;
    /** True radius from the heart (plaza rings) and the outline-normalised one (growth rings). */
    r: number;
    rn: number;
    key: number;
    rot: number;
    /** Some lot corner lies in the full river bed (fine only where the river is a canal). */
    bed: boolean;
  }
  const cells: Cell[] = [];
  const c = sp.cell;
  // lots in blocks (3 × 2 lots, the long side along u) separated by lanes: rows of terraced houses
  // that read as streets; loose styles (tents, reed) keep a scattered grid
  const loose = loose0;
  const BU = loose ? 1 : 3;
  const BV = loose ? 1 : 2;
  const lane = loose ? 0 : 0.16;
  const pitchU = BU * c + lane;
  const pitchV = BV * c + lane;
  const n = Math.ceil(HOUSE_R[4] / c) + 2;
  const jit = loose ? 0.24 : 0.06;
  for (let j = -n; j <= n; j++) {
    for (let i = -n; i <= n; i++) {
      const bi = Math.floor(i / BU);
      const bj = Math.floor(j / BV);
      const u = hu + lane * 0.5 + bi * pitchU + (i - bi * BU + 0.5) * c + (rng() - 0.5) * c * jit;
      const v = hv + lane * 0.5 + bj * pitchV + (j - bj * BV + 0.5) * c + (rng() - 0.5) * c * jit;
      const r = Math.hypot(u - hu, v - hv);
      const jr = rng();
      const jo = rng();
      if (r > HOUSE_R[4] * 1.05 || r < 0.55) continue;
      const [dx, dz] = local(u, v);
      const a = Math.atan2(dz - hz, dx - hx);
      const rn = r / F(a);
      if (rn > HOUSE_R[4]) continue;
      if (Math.abs(r - wallR(WALL_R, a)) < 0.36 || Math.abs(r - wallR(PALISADE_R, a)) < 0.26 || r > wallR(OUTER_R, a) - 0.32) continue;
      // the avenues stay clear; lots along them turn to face the street
      const ad = avDist(dx, dz, HOUSE_R[4] + 1);
      if (ad < STREET + c * 0.42) continue;
      const facing = ad < c * 1.6 ? tan.a : NaN;
      if (!okAt(dx, dz, 4)) continue;
      // the whole lot must be dry (no house half in the river)
      const hc = c * 0.42;
      const corners = [local(u + hc, v + hc), local(u - hc, v - hc), local(u + hc, v - hc), local(u - hc, v + hc)];
      if (corners.some(([x, z]) => !okAt(x, z, 4))) continue;
      const bed = [[dx, dz], ...corners].some(([x, z]) => wet(x, z, false));
      const rot = Number.isNaN(facing) ? cityRot + (jo - 0.5) * (loose ? 0.5 : 0.04) : facing + (jo - 0.5) * 0.06;
      cells.push({ dx, dz, r, rn, key: rn + (jr - 0.5) * 0.8, rot, bed });
    }
  }
  cells.sort((a, b) => a.key - b.key);
  let count = 0;
  let smoke = 0;
  const addHouse = (dx: number, dz: number, rot0: number, s: number, maxStage: number, core: boolean, scatter: boolean): HouseRec => {
    const out: HouseRec = { parts: [], ems: [] };
    const round = rng() < sp.round;
    const w = rangeOf(rng(), sp.w[0], sp.w[1]) * (s >= 3 && !loose ? 1.12 : 1);
    const d = round ? w : rangeOf(rng(), sp.d[0], sp.d[1]);
    // the centre of big towns: taller (two or three storeys)
    const tall = core ? 1.4 + 0.4 * rng() : s >= 2 ? 1.1 : 1;
    const h = rangeOf(rng(), sp.h[0], sp.h[1]) * tall;
    const roofH = rangeOf(rng(), sp.roof[0], sp.roof[1]) * (style === "timber" && core ? 1.2 : 1);
    const rot = scatter ? rng() * TAU : rot0 + (rng() < 0.82 ? 0 : Math.PI / 2);
    const lod = rng() < 0.36 ? 0 : 1;
    const o = order[s]++;
    out.parts.push(P({ geo: round ? GEO_ROUND : GEO_BOX, dx, dz, rot, w, d, h, roofH: round ? Math.max(roofH, 0.018) : roofH, mat: MAT.house, shape: round ? sp.shape : 0, stilt: sp.stilt, lod, minStage: s, maxStage, order: o }));
    const cr = Math.cos(rot);
    const sr = Math.sin(rot);
    // a wing or a shed on the lot (denser, L-shaped blocks in the centre)
    if (!round && s >= 2 && rng() < sp.wing * (core ? 1.3 : 0.7)) {
      const side = rng() < 0.5 ? 1 : -1;
      const ww = w * (0.45 + 0.2 * rng());
      const wd = d * (0.6 + 0.25 * rng());
      const lx = side * (w * 0.5 + ww * 0.35);
      const lz = (d - wd) * 0.5 * (rng() < 0.5 ? 1 : -1);
      const wx = dx + lx * cr - lz * sr;
      const wz = dz + lx * sr + lz * cr;
      if (okAt(wx, wz, s)) {
        out.parts.push(P({ geo: GEO_BOX, dx: wx, dz: wz, rot: rot + Math.PI / 2, w: wd, d: ww, h: h * (0.65 + 0.2 * rng()), roofH: roofH * 0.8, mat: MAT.house, shape: 0, stilt: sp.stilt, lod: 2, minStage: s, maxStage, order: o }));
      }
    }
    // chimney on the roof (stone / timber / adobe), smoke on a share of them
    if (!round && roofH > 0 && rng() < sp.chimney) {
      const lx = w * (0.18 + 0.12 * rng()) * (rng() < 0.5 ? 1 : -1);
      const lz = d * 0.16;
      const top = sp.stilt + h + roofH * 0.62;
      const kx = dx + lx * cr - lz * sr;
      const kz = dz + lx * sr + lz * cr;
      out.parts.push(P({ geo: GEO_BOX, dx: kx, dz: kz, rot, w: 0.045, d: 0.045, h: roofH * 0.62, roofH: 0, mat: MAT.masonry, shape: 0, stilt: 0, lift: sp.stilt + h, lod: 2, minStage: s, maxStage, order: o }));
      if (smoke < 44 && rng() < 0.45) {
        smoke++;
        out.ems.push(E({ dx: kx, dz: kz, h: top + 0.004, kind: 0, lod: s >= 3 ? 1 : 0, minStage: s, maxStage }));
      }
    } else if (rng() < sp.chimney * 0.35 && smoke < 44) {
      smoke++;
      out.ems.push(E({ dx, dz, h: sp.stilt + h + roofH * 0.8, kind: 0, lod: 1, minStage: s, maxStage }));
    }
    return out;
  };
  // per stage: the houses in build order (fill thresholds are set once the count is known)
  const byStage: HouseRec[][] = [[], [], [], [], []];
  for (const cell of cells) {
    let s = 1;
    while (s <= 4 && (cell.rn > HOUSE_R[s] || count >= HOUSE_N[s])) s++;
    if (s > 4) continue;
    // a lot in the river's full bed is only buildable where the river is a canal at that stage
    if (cell.bed && !inCore(cell.dx, cell.dz, s)) continue;
    count++;
    let maxStage = 4;
    // the plaza clears as the town grows
    for (let k = 4; k >= s; k--) if (cell.r < PLAZA_R[k] + 0.12) maxStage = Math.min(maxStage, k - 1);
    maxStage = Math.min(maxStage, keptOut(cell.dx, cell.dz) - 1);
    if (maxStage < s) continue;
    const core = s >= 3 && cell.r < 3.0 && style !== "hide" && style !== "reed";
    byStage[s].push(addHouse(cell.dx, cell.dz, cell.rot, s, maxStage, core, s <= 1 || loose));
  }

  // ---- suburbs: as a town nears its next stage, houses line the roads outside its gates ----
  const wallOf = [0, 0, PALISADE_R, WALL_R, OUTER_R];
  const suburbs: (HouseRec & { f: number })[] = [];
  for (let s = 2; s <= 4; s++) {
    const base = wallOf[s];
    for (const av of avenues) {
      const g = crossing(av, base);
      if (!g) continue;
      const gR = Math.hypot(g[0] - hx, g[1] - hz);
      const step = c * 0.95;
      for (let u = 0.45; u <= SUBURB_KM; u += step) {
        const [px, pz, ta] = along(av, gR + u);
        const tx = Math.cos(ta);
        const tz = Math.sin(ta);
        for (const side of [-1, 1]) {
          for (let row = 0; row < (s >= 3 ? 2 : 1); row++) {
            const skip = rng();
            const jo = rng();
            const jf = rng();
            if (row === 1 && skip < 0.45) continue;
            const off = STREET + c * 0.55 + row * c * 1.05 + (jo - 0.5) * 0.05;
            const x = px - tz * off * side;
            const z = pz + tx * off * side;
            if (!okAt(x, z, s) || !okAt(x + tx * c * 0.4, z + tz * c * 0.4, s) || !okAt(x - tx * c * 0.4, z - tz * c * 0.4, s)) continue;
            if (avDist(x, z) < STREET + c * 0.4) continue;
            const a = Math.atan2(z - hz, x - hx);
            if (Math.hypot(x - hx, z - hz) < wallR(base, a) + 0.35) continue;
            if (keptOut(x, z) <= 4) continue;
            const f = Math.min(1, Math.max(0.04, 0.1 + ((u - 0.45) / (SUBURB_KM - 0.45)) * 0.82 + row * 0.12 + (jf - 0.5) * 0.12));
            suburbs.push({ ...addHouse(x, z, ta, s, s, false, loose), f });
          }
        }
      }
    }
  }
  // fill thresholds: a stage's first ~55% of lots stand when it is reached, the rest fill in with the
  // population; the suburbs come last
  for (let s = 1; s <= 4; s++) {
    const list = byStage[s];
    for (let i = 0; i < list.length; i++) {
      const f = Math.max(0, (i / Math.max(1, list.length) - 0.55) / 0.45) * 0.65;
      for (const p of list[i].parts) p.fill = f;
      for (const e of list[i].ems) e.fill = f;
    }
  }
  for (const sb of suburbs) {
    for (const p of sb.parts) p.fill = sb.f;
    for (const e of sb.ems) e.fill = sb.f;
  }

  // ---- ring walls: palisade (vila), stone walls (cidade), outer wall (grande cidade) ----
  const ringWall = (base: number, minStage: number, maxStage: number, mat: number, thick: number, h: number, towerEvery: number) => {
    const seg = mat === MAT.wood ? 0.36 : 0.5;
    const nSeg = Math.ceil((TAU * base) / seg);
    const pts: { x: number; z: number }[] = [];
    for (let i = 0; i < nSeg; i++) {
      const a = ((i + 0.5) / nSeg) * TAU;
      let R = wallR(base, a);
      let x = hx + Math.cos(a) * R;
      let z = hz + Math.sin(a) * R;
      // bend in along a coast (the wall follows the shore instead of stopping short)
      if (!overWater && !isLand(x, z)) {
        for (let t = 1; t <= 4; t++) {
          const R2 = R * (1 - 0.045 * t);
          const x2 = hx + Math.cos(a) * R2;
          const z2 = hz + Math.sin(a) * R2;
          if (isLand(x2, z2)) {
            R = R2;
            x = x2;
            z = z2;
            break;
          }
        }
      }
      pts.push({ x, z });
    }
    // Each segment spans from the midpoint with its previous point to the midpoint with the next; it is
    // sub-sampled (a canal is narrower than a segment) and split into dry runs. Where a run meets a
    // river the wall ends on the bank: a squat tower on each bank and, over a canal, an arched water
    // gate between them (never a wall drawn across the water).
    let k = 0;
    let bankA: [number, number] | null = null;
    let wetRun = false;
    const SUB = 10;
    const drawn: [number, number][] = [];
    const bankTower = (x: number, z: number) => {
      if (mat === MAT.wood) P({ geo: GEO_ROUND, dx: x, dz: z, rot: 0, w: thick * 2.2, d: thick * 2.2, h: h * 1.5, roofH: 0.012, mat: MAT.wood, shape: SHAPE.cone, stilt: 0, minStage, maxStage, order: order[minStage]++ });
      else P({ geo: GEO_ROUND, dx: x, dz: z, rot: 0, w: thick * 2.5, d: thick * 2.5, h: h * 1.8, roofH: 0.026, mat: MAT.tower, shape: SHAPE.cone, stilt: 0, minStage, maxStage, order: order[minStage]++ });
    };
    const waterGate = (bx: number, bz: number) => {
      if (!bankA) return;
      const [lx, lz] = bankA;
      const span = Math.hypot(bx - lx, bz - lz);
      bankTower(lx, lz);
      bankTower(bx, bz);
      if (span < 1.6 && span > 0.04) {
        // the arch: a masonry (timber for a palisade) span carried high over the water
        P({ geo: GEO_BOX, dx: (bx + lx) * 0.5, dz: (bz + lz) * 0.5, rot: Math.atan2(bz - lz, bx - lx), w: span + thick, d: thick * 1.4, h: h * 0.5, roofH: 0, mat: mat === MAT.wood ? MAT.wood : MAT.masonry, shape: 0, stilt: h * 1.05, lod: 0, minStage, maxStage, order: order[minStage]++ });
        if (mat !== MAT.wood) E({ dx: (bx + lx) * 0.5, dz: (bz + lz) * 0.5, h: h * 1.2, kind: 4, lod: 2, minStage, maxStage });
        const tag = `archgate@${minStage}-${maxStage}`;
        if (!features.includes(tag)) features.push(tag);
      }
    };
    for (let i = 0; i < nSeg; i++) {
      const { x, z } = pts[i];
      const nxt = pts[(i + 1) % nSeg];
      const prv = pts[(i + nSeg - 1) % nSeg];
      // gates where the avenues leave the town
      if (avDist(x, z, base + 2) < STREET + 0.2) {
        bankA = null;
        wetRun = false;
        continue;
      }
      if (!overWater && !isLand(x, z)) {
        bankA = null;
        wetRun = false;
        continue;
      }
      const sx = (prv.x + x) * 0.5;
      const sz = (prv.z + z) * 0.5;
      const ex = (nxt.x + x) * 0.5;
      const ez = (nxt.z + z) * 0.5;
      // dry runs along this segment
      let runStart = -1;
      const runs: [number, number][] = [];
      for (let q = 0; q <= SUB; q++) {
        const t = q / SUB;
        const qx = sx + (ex - sx) * t;
        const qz = sz + (ez - sz) * t;
        const w = wetAt(qx, qz, minStage);
        if (!w) {
          if (runStart < 0) runStart = q;
          if (wetRun) {
            // back on the far bank
            waterGate(qx, qz);
            wetRun = false;
            bankA = null;
          }
        } else {
          if (runStart >= 0) runs.push([runStart, q - 1]);
          runStart = -1;
          if (!wetRun) {
            const t0 = Math.max(0, q - 1) / SUB;
            bankA = [sx + (ex - sx) * t0, sz + (ez - sz) * t0];
            wetRun = true;
          }
        }
      }
      if (runStart >= 0) runs.push([runStart, SUB]);
      const ra = Math.atan2(nxt.z - prv.z, nxt.x - prv.x);
      for (const [q0, q1] of runs) {
        if (q1 - q0 < 1) continue;
        const t0 = q0 / SUB;
        const t1 = q1 / SUB;
        const x0 = sx + (ex - sx) * t0;
        const z0 = sz + (ez - sz) * t0;
        const x1 = sx + (ex - sx) * t1;
        const z1 = sz + (ez - sz) * t1;
        const len = Math.hypot(x1 - x0, z1 - z0);
        const full = q0 === 0 && q1 === SUB;
        P({ geo: GEO_BOX, dx: (x0 + x1) * 0.5, dz: (z0 + z1) * 0.5, rot: full ? ra : Math.atan2(z1 - z0, x1 - x0), w: Math.min(len, seg * 1.6) + (full ? 0.03 : 0), d: thick, h, roofH: 0, mat, shape: 0, stilt: 0, minStage, maxStage, order: order[minStage]++ });
        drawn.push([(x0 + x1) * 0.5, (z0 + z1) * 0.5]);
      }
      if (runs.length === 1 && runs[0][0] === 0 && runs[0][1] === SUB && towerEvery > 0 && form !== FORM_POLY && k++ % towerEvery === 0) {
        P({ geo: GEO_ROUND, dx: x, dz: z, rot: 0, w: thick * 2.2, d: thick * 2.2, h: h * 1.6, roofH: 0.022, mat: MAT.tower, shape: rng() < 0.5 ? SHAPE.flat : SHAPE.cone, stilt: 0, minStage, maxStage, order: order[minStage]++ });
      }
    }
    // polygon walls: a tower on every corner (and halfway along the long runs) where the wall stands
    if (form === FORM_POLY && towerEvery > 0) {
      for (let c = 0; c < polyN; c++) {
        const [c0x, c0z] = polyC[c];
        const [c1x, c1z] = polyC[(c + 1) % polyN];
        const a0 = Math.atan2(c0z, c0x);
        const a1 = Math.atan2(c1z, c1x);
        const am = Math.atan2(Math.sin(a0) + Math.sin(a1), Math.cos(a0) + Math.cos(a1));
        const spots: number[] = [a0];
        if (wallR(base, am) * Math.abs(Math.atan2(Math.sin(a1 - a0), Math.cos(a1 - a0))) > 2.6) spots.push(am);
        for (const a of spots) {
          const R = wallR(base, a);
          const tx = hx + Math.cos(a) * R;
          const tz = hz + Math.sin(a) * R;
          if (!drawn.some(([dx, dz]) => Math.hypot(dx - tx, dz - tz) < seg * 0.75)) continue;
          if (avDist(tx, tz, base + 2) < STREET + 0.3) continue;
          const big = a === a0;
          P({ geo: GEO_ROUND, dx: tx, dz: tz, rot: 0, w: thick * (big ? 2.8 : 2.2), d: thick * (big ? 2.8 : 2.2), h: h * (big ? 1.9 : 1.55), roofH: big ? 0.03 : 0.02, mat: MAT.tower, shape: big ? SHAPE.cone : SHAPE.flat, stilt: 0, minStage, maxStage, order: order[minStage]++ });
        }
      }
    }
    // gatehouses where the avenues cross: two towers and an arched gate block (palisade: a timber gate)
    for (const av of avenues) {
      const g = crossing(av, base);
      if (!g) continue;
      const [cx, cz, ta] = g;
      if (!okAt(cx, cz, minStage)) continue;
      const ga = ta + Math.PI / 2;
      const span = STREET + 0.2;
      if (mat === MAT.wood) {
        P({ geo: GEO_BOX, dx: cx, dz: cz, rot: ga, w: span * 2, d: thick * 1.2, h: h * 0.35, roofH: 0, mat: MAT.wood, shape: 0, stilt: h * 1.05, lod: 1, minStage, maxStage, order: order[minStage]++ });
        continue;
      }
      for (const sgn of [-1, 1]) {
        const tx = cx + Math.cos(ga) * span * sgn;
        const tz = cz + Math.sin(ga) * span * sgn;
        P({ geo: GEO_ROUND, dx: tx, dz: tz, rot: 0, w: thick * 2.6, d: thick * 2.6, h: h * 2.0, roofH: 0.03, mat: MAT.tower, shape: SHAPE.cone, stilt: 0, minStage, maxStage, order: order[minStage]++ });
        if (sgn > 0) {
          // banner on the gate tower
          P({ geo: GEO_BOX, dx: tx, dz: tz, rot: ga, w: 0.16, d: 0.006, h: 0.05, roofH: 0, mat: MAT.flag, shape: 0, stilt: 0.06, lift: h * 2.0 + 0.03, lod: 2, minStage, maxStage, order: order[minStage]++ });
          E({ dx: tx, dz: tz, h: h * 1.3, kind: 4, lod: 2, minStage, maxStage });
        }
      }
      P({ geo: GEO_BOX, dx: cx, dz: cz, rot: ga, w: span * 2 + 0.06, d: thick * 1.5, h: h * 0.55, roofH: 0, mat: MAT.masonry, shape: 0, stilt: h * 1.0, lod: 0, minStage, maxStage, order: order[minStage]++ });
    }
  };
  ringWall(PALISADE_R, 2, 2, MAT.wood, 0.07, 0.022, 0);
  ringWall(WALL_R, 3, 4, MAT.stoneWall, 0.16, 0.04, 4);
  ringWall(OUTER_R, 4, 4, MAT.stoneWall, 0.2, 0.048, 3);

  // ---- the plaza: shrine (vila) → the Nume's temple (cidade); market stalls; lanterns ----
  const footDry = (x: number, z: number, half: number, stage: number) => {
    for (const [ox, oz] of [[0, 0], [half, half], [-half, half], [half, -half], [-half, -half]]) if (!okAt(x + ox, z + oz, stage)) return false;
    return true;
  };
  if (footDry(hx, hz, 0.34, 2)) {
    P({ geo: GEO_BOX, dx: hx, dz: hz, rot: cityRot, w: 0.62, d: 0.46, h: 0.032, roofH: style === "adobe" ? 0 : 0.036, mat: MAT.temple, shape: 0, stilt: 0, minStage: 2, maxStage: 2, order: 0 });
    P({ geo: GEO_ROUND, dx: hx, dz: hz, rot: 0, w: 0.2, d: 0.2, h: 0.058, roofH: 0.026, mat: MAT.gold, shape: SHAPE.cone, stilt: 0, minStage: 2, maxStage: 2, order: 1 });
  }
  // ---- the Nume's temple (cidade on): its form follows the Nume (else the style's tradition) and it
  // stands on the acropolis when the town has one (the plaza then keeps a gilded column) ----
  const tForm = opts.temple !== undefined && opts.temple >= 0 ? opts.temple % TEMPLE_FORMS : style === "adobe" ? 1 : style === "stone" ? 2 : style === "hide" || style === "reed" ? 4 : style === "stilts" ? 3 : 0;
  const temple = (tx: number, tz: number, rot: number) => {
    const T = (p: Omit<Part, "lift" | "lod" | "fill" | "minStage" | "maxStage" | "order"> & Partial<Pick<Part, "lift" | "lod">>) =>
      P({ ...p, minStage: 3, maxStage: 4, order: order[3]++ });
    const at = (u: number, v: number): [number, number] => [tx + u * Math.cos(rot) - v * Math.sin(rot), tz + u * Math.sin(rot) + v * Math.cos(rot)];
    if (tForm === 1) {
      // stepped terraces (a ziggurat) with a stair and a gilded shrine on top
      let lift = 0;
      for (const [w, hh] of [[1.3, 0.026], [0.98, 0.026], [0.68, 0.024]]) {
        T({ geo: GEO_BOX, dx: tx, dz: tz, rot, w, d: w, h: hh, roofH: 0, mat: MAT.masonry, shape: 0, stilt: 0, lift });
        lift += hh;
      }
      const [sx, sz] = at(0, -0.72);
      T({ geo: GEO_BOX, dx: sx, dz: sz, rot, w: 0.2, d: 0.5, h: 0.026, roofH: 0, mat: MAT.masonry, shape: 0, stilt: 0 });
      T({ geo: GEO_BOX, dx: tx, dz: tz, rot, w: 0.38, d: 0.3, h: 0.032, roofH: 0, mat: MAT.temple, shape: 0, stilt: 0, lift });
      T({ geo: GEO_ROUND, dx: tx, dz: tz, rot: 0, w: 0.16, d: 0.16, h: 0.02, roofH: 0.03, mat: MAT.gold, shape: SHAPE.dome, stilt: 0, lift: lift + 0.032 });
    } else if (tForm === 2) {
      // a colonnade: podium, ring of columns, cella, pitched roof with gilded ridge ends
      T({ geo: GEO_BOX, dx: tx, dz: tz, rot, w: 1.3, d: 0.84, h: 0.016, roofH: 0, mat: MAT.masonry, shape: 0, stilt: 0 });
      T({ geo: GEO_BOX, dx: tx, dz: tz, rot, w: 0.72, d: 0.38, h: 0.05, roofH: 0, mat: MAT.temple, shape: 0, stilt: 0, lift: 0.016 });
      for (let cI = 0; cI < 7; cI++) {
        for (const v of [-0.3, 0.3]) {
          const [cx, cz] = at(-0.51 + cI * 0.17, v);
          T({ geo: GEO_ROUND, dx: cx, dz: cz, rot: 0, w: 0.05, d: 0.05, h: 0.05, roofH: 0, mat: MAT.masonry, shape: SHAPE.flat, stilt: 0, lift: 0.016, lod: cI === 0 || cI === 6 ? 0 : 1 });
        }
      }
      for (const u of [-0.51, 0.51]) {
        const [cx, cz] = at(u, 0);
        T({ geo: GEO_ROUND, dx: cx, dz: cz, rot: 0, w: 0.05, d: 0.05, h: 0.05, roofH: 0, mat: MAT.masonry, shape: SHAPE.flat, stilt: 0, lift: 0.016, lod: 1 });
      }
      T({ geo: GEO_BOX, dx: tx, dz: tz, rot, w: 1.18, d: 0.72, h: 0.008, roofH: 0.04, mat: MAT.temple, shape: 0, stilt: 0, lift: 0.066 });
      for (const u of [-0.6, 0.6]) {
        const [cx, cz] = at(u, 0);
        T({ geo: GEO_ROUND, dx: cx, dz: cz, rot: 0, w: 0.07, d: 0.07, h: 0.01, roofH: 0.03, mat: MAT.gold, shape: SHAPE.cone, stilt: 0, lift: 0.1, lod: 1 });
      }
    } else if (tForm === 3) {
      // a tiered tower: stacked storeys with flared roofs and a gilded spire
      T({ geo: GEO_BOX, dx: tx, dz: tz, rot, w: 0.95, d: 0.95, h: 0.014, roofH: 0, mat: MAT.masonry, shape: 0, stilt: 0 });
      let lift = 0.014;
      for (let k = 0; k < 4; k++) {
        const w = 0.66 - k * 0.12;
        T({ geo: GEO_BOX, dx: tx, dz: tz, rot: rot + (k & 1 ? Math.PI / 2 : 0), w, d: w, h: 0.028, roofH: 0.02, mat: MAT.temple, shape: 0, stilt: 0, lift });
        lift += 0.042;
      }
      T({ geo: GEO_ROUND, dx: tx, dz: tz, rot: 0, w: 0.07, d: 0.07, h: 0.03, roofH: 0.07, mat: MAT.gold, shape: SHAPE.cone, stilt: 0, lift });
    } else if (tForm === 4) {
      // a ring of standing stones around a gilded monolith and the Nume's fire
      T({ geo: GEO_ROUND, dx: tx, dz: tz, rot: 0, w: 1.2, d: 1.2, h: 0.004, roofH: 0, mat: MAT.masonry, shape: SHAPE.flat, stilt: 0 });
      for (let k = 0; k < 12; k++) {
        const a = rot + (k / 12) * TAU;
        const [cx, cz] = at(Math.cos(a - rot) * 0.5, Math.sin(a - rot) * 0.5);
        T({ geo: GEO_BOX, dx: cx, dz: cz, rot: a + Math.PI / 2, w: 0.09, d: 0.05, h: 0.05 + (k % 3) * 0.008, roofH: 0, mat: MAT.masonry, shape: 0, stilt: 0, lod: k % 2 });
        if (k % 2 === 0) {
          const [lx, lz] = at(Math.cos(a - rot + TAU / 24) * 0.5, Math.sin(a - rot + TAU / 24) * 0.5);
          T({ geo: GEO_BOX, dx: lx, dz: lz, rot: a + TAU / 24 + Math.PI / 2, w: 0.3, d: 0.06, h: 0.012, roofH: 0, mat: MAT.masonry, shape: 0, stilt: 0, lift: 0.052, lod: 1 });
        }
      }
      T({ geo: GEO_ROUND, dx: tx, dz: tz, rot: 0, w: 0.13, d: 0.13, h: 0.11, roofH: 0.04, mat: MAT.gold, shape: SHAPE.cone, stilt: 0 });
      const [fx, fz] = at(0.22, 0.1);
      E({ dx: fx, dz: fz, h: 0.006, kind: 1, lod: 0, minStage: 3, maxStage: 4 });
    } else {
      // stepped base, white drum, gold dome and four gilded spires
      T({ geo: GEO_BOX, dx: tx, dz: tz, rot, w: 1.3, d: 1.3, h: 0.01, roofH: 0, mat: MAT.masonry, shape: 0, stilt: 0 });
      T({ geo: GEO_BOX, dx: tx, dz: tz, rot, w: 1.0, d: 1.0, h: 0.022, roofH: 0, mat: MAT.masonry, shape: 0, stilt: 0 });
      T({ geo: GEO_ROUND, dx: tx, dz: tz, rot: 0, w: 0.72, d: 0.72, h: 0.07, roofH: 0.07, mat: MAT.gold, shape: SHAPE.dome, stilt: 0 });
      for (let k = 0; k < 4; k++) {
        const [dx, dz] = at(Math.cos((k + 0.5) * Math.PI / 2) * 0.55, Math.sin((k + 0.5) * Math.PI / 2) * 0.55);
        T({ geo: GEO_ROUND, dx, dz, rot: 0, w: 0.13, d: 0.13, h: 0.1, roofH: 0.035, mat: MAT.gold, shape: SHAPE.cone, stilt: 0 });
      }
    }
  };
  /** A walled citadel: curtain ring with towers (the gate toward the town heart) and its keep. */
  const citadel = (cx: number, cz: number, R: number, withTemple: boolean) => {
    const toHeart = Math.atan2(hz - cz, hx - cx);
    const nS = Math.ceil((TAU * R) / 0.22);
    for (let k = 0; k < nS; k++) {
      const a = toHeart + ((k + 0.5) / nS) * TAU;
      const da = Math.abs(Math.atan2(Math.sin(a - toHeart), Math.cos(a - toHeart)));
      const x = cx + Math.cos(a) * R;
      const z = cz + Math.sin(a) * R;
      if (da < 0.3 || !okAt(x, z, 3)) continue;
      P({ geo: GEO_BOX, dx: x, dz: z, rot: a + Math.PI / 2, w: ((TAU * R) / nS) * 1.08, d: 0.11, h: 0.05, roofH: 0, mat: MAT.stoneWall, shape: 0, stilt: 0, minStage: 3, maxStage: 4, order: order[3]++ });
      if (k % 3 === 1) P({ geo: GEO_ROUND, dx: x, dz: z, rot: 0, w: 0.2, d: 0.2, h: 0.085, roofH: 0.026, mat: MAT.tower, shape: SHAPE.cone, stilt: 0, minStage: 3, maxStage: 4, order: order[3]++ });
    }
    if (withTemple) {
      temple(cx, cz, toHeart + Math.PI / 2);
    } else {
      // the keep: a tall square tower with a banner
      P({ geo: GEO_BOX, dx: cx, dz: cz, rot: toHeart, w: 0.42, d: 0.42, h: 0.12, roofH: 0.035, mat: MAT.palace, shape: 0, stilt: 0, minStage: 3, maxStage: 4, order: order[3]++ });
      P({ geo: GEO_BOX, dx: cx, dz: cz, rot: toHeart, w: 0.18, d: 0.006, h: 0.055, roofH: 0, mat: MAT.flag, shape: 0, stilt: 0.06, lift: 0.155, lod: 2, minStage: 3, maxStage: 4, order: order[3]++ });
      const [hx2, hz2] = [cx + Math.cos(toHeart + 1.2) * 0.25, cz + Math.sin(toHeart + 1.2) * 0.25];
      P({ geo: GEO_BOX, dx: hx2, dz: hz2, rot: toHeart + 1.2, w: 0.36, d: 0.2, h: 0.05, roofH: 0.03, mat: MAT.palace, shape: 0, stilt: 0, lod: 1, minStage: 3, maxStage: 4, order: order[3]++ });
    }
    // the climb from the town: a road from the citadel gate toward the heart
    const gx = cx + Math.cos(toHeart) * R;
    const gz = cz + Math.sin(toHeart) * R;
    const L = Math.min(0.9, Math.max(0.2, Math.hypot(hx - gx, hz - gz) - PLAZA_R[3]));
    fields.push({ dx: gx + Math.cos(toHeart) * L * 0.5, dz: gz + Math.sin(toHeart) * L * 0.5, rot: toHeart - Math.PI / 2, w: STREET * 1.4, d: L, crop: 5, minStage: 3, maxStage: 4, fillMax: 2 });
  };
  if (acro) {
    citadel(acro[0], acro[1], 0.84, true);
    // the plaza keeps a gilded column on a stepped plinth
    if (footDry(hx, hz, 0.2, 3)) {
      P({ geo: GEO_BOX, dx: hx, dz: hz, rot: cityRot, w: 0.34, d: 0.34, h: 0.012, roofH: 0, mat: MAT.masonry, shape: 0, stilt: 0, minStage: 3, maxStage: 4, order: 0 });
      P({ geo: GEO_ROUND, dx: hx, dz: hz, rot: 0, w: 0.08, d: 0.08, h: 0.11, roofH: 0.03, mat: MAT.gold, shape: SHAPE.cone, stilt: 0, lift: 0.012, minStage: 3, maxStage: 4, order: 1 });
    }
  } else if (footDry(hx, hz, 0.68, 3)) {
    temple(hx, hz, cityRot);
  }
  if (castle) citadel(castle[0], castle[1], 0.52, false);
  // market stalls ringing the plaza (colourful awnings), more as the town grows
  for (let s = 2; s <= 4; s++) {
    const rr = PLAZA_R[s] - 0.22;
    const nSt = s === 2 ? 9 : s === 3 ? 16 : 22;
    const prevR = s > 2 ? PLAZA_R[s - 1] - 0.22 : -1;
    if (Math.abs(rr - prevR) < 0.05) continue; // same ring as the previous stage: keep those stalls
    const maxS = s === 2 ? 2 : 4;
    for (let i = 0; i < nSt; i++) {
      const a = cityRot + ((i + 0.5) / nSt) * TAU + (rng() - 0.5) * 0.1;
      const dx = hx + Math.cos(a) * rr;
      const dz = hz + Math.sin(a) * rr;
      if (avDist(dx, dz, 3) < STREET + 0.12) continue;
      if (!footDry(dx, dz, 0.08, s)) continue;
      P({ geo: GEO_BOX, dx, dz, rot: a + Math.PI / 2, w: 0.13 + rng() * 0.05, d: 0.1, h: 0.008, roofH: 0.01, mat: MAT.awning, shape: 0, stilt: 0, lod: 2, minStage: s, maxStage: maxS, order: order[s]++ });
    }
    // lanterns beside each street's mouth
    for (const av of avenues) {
      const [lx, lz] = along(av, 1.0);
      const a = Math.atan2(lz - hz, lx - hx) + 0.28;
      E({ dx: hx + Math.cos(a) * (rr + 0.12), dz: hz + Math.sin(a) * (rr + 0.12), h: 0.012, kind: 4, lod: 2, minStage: s, maxStage: maxS });
    }
  }

  // ---- capital / grande cidade: palace with towers and banners ----
  if (palace) {
    P({ geo: GEO_BOX, dx: palace[0], dz: palace[1], rot: cityRot, w: 1.25, d: 0.9, h: 0.06, roofH: 0.045, mat: MAT.palace, shape: 0, stilt: 0, minStage: palMin, maxStage: 4, order: 0 });
    P({ geo: GEO_BOX, dx: palace[0], dz: palace[1], rot: cityRot + Math.PI / 2, w: 0.6, d: 0.42, h: 0.095, roofH: 0.04, mat: MAT.palace, shape: 0, stilt: 0, minStage: palMin, maxStage: 4, order: 1 });
    for (let i = 0; i < 4; i++) {
      const [ox, oz] = local((i & 1 ? 1 : -1) * 0.68, (i & 2 ? 1 : -1) * 0.5);
      const tx = palace[0] + ox;
      const tz = palace[1] + oz;
      P({ geo: GEO_ROUND, dx: tx, dz: tz, rot: 0, w: 0.24, d: 0.24, h: 0.12, roofH: 0.05, mat: MAT.tower, shape: SHAPE.cone, stilt: 0, minStage: palMin, maxStage: 4, order: 2 + i });
      P({ geo: GEO_BOX, dx: tx, dz: tz, rot: cityRot, w: 0.2, d: 0.006, h: 0.06, roofH: 0, mat: MAT.flag, shape: 0, stilt: 0.07, lift: 0.165, lod: 2, minStage: palMin, maxStage: 4, order: 6 + i });
    }
  }

  // ---- roads and streets (strips drawn with the fields); bridges where they cross a river ----
  const plazaAt = (s: number) => (s >= 2 ? PLAZA_R[s] + 0.04 : 0.5);
  for (const av of avenues) {
    for (let i = 1; i < av.x.length; i++) {
      const x0 = av.x[i - 1];
      const z0 = av.z[i - 1];
      const x1 = av.x[i];
      const z1 = av.z[i];
      const rm = (av.r[i - 1] + av.r[i]) * 0.5;
      const mx = (x0 + x1) * 0.5;
      const mz = (z0 + z1) * 0.5;
      // kind per stage: -1 none, 4 earth road, 5 paved street (inside a cidade's walls)
      const kinds: number[] = [];
      for (let s = 1; s <= 4; s++) {
        const end = ROAD_END[s] + (av.far ? ROAD_FAR : 0);
        let kind = -1;
        if (av.r[i - 1] >= plazaAt(s) && rm < end && (overWater || isLand(mx, mz)) && !wetAt(mx, mz, s) && !wetAt(x0, z0, s) && !wetAt(x1, z1, s)) {
          kind = s >= 3 && rm < BUILT_R[s] ? 5 : 4;
        }
        kinds.push(kind);
      }
      const len = Math.hypot(x1 - x0, z1 - z0);
      for (let s = 1; s <= 4; s++) {
        const kind = kinds[s - 1];
        if (kind < 0 || (s > 1 && kinds[s - 2] === kind)) continue;
        let e = s;
        while (e < 4 && kinds[e] === kind) e++;
        const inTown = rm < BUILT_R[s];
        const endR = ROAD_END[s] + (av.far ? ROAD_FAR : 0);
        const taper = Math.min(1, Math.max(0.45, (endR - rm) / 2.5));
        fields.push({ dx: mx, dz: mz, rot: Math.atan2(z1 - z0, x1 - x0) - Math.PI / 2, w: (inTown ? STREET * 1.9 : 0.2) * taper, d: len + 0.04, crop: kind, minStage: s, maxStage: e, fillMax: 2 });
      }
    }
    // bridges: walk the avenue at each stage (canal inside the core, the full bed beyond)
    const spans = new Map<string, { s0: number; s1: number; x0: number; z0: number; x1: number; z1: number; stone: boolean }>();
    for (let s = 1; s <= 4; s++) {
      const end = ROAD_END[s] + (av.far ? ROAD_FAR : 0);
      let st = -1;
      let sx = 0;
      let sz = 0;
      for (let R = Math.max(0.3, plazaAt(s)); R < end; R += 0.08) {
        const [x, z] = along(av, R);
        const w = wetAt(x, z, s);
        if (w && st < 0) {
          st = R;
          sx = x;
          sz = z;
        } else if (!w && st >= 0) {
          const len = R - st + 0.24;
          if (len <= BRIDGE_MAX_KM[s] && (overWater || isLand(x, z))) {
            const stone = s >= 3;
            const key = `${st.toFixed(2)}:${R.toFixed(2)}:${stone ? 1 : 0}`;
            const prev = spans.get(key);
            if (prev && prev.s1 === s - 1) prev.s1 = s;
            else if (!prev) spans.set(key, { s0: s, s1: s, x0: sx, z0: sz, x1: x, z1: z, stone });
          }
          st = -1;
        }
      }
    }
    for (const b of spans.values()) {
      const ux = b.x1 - b.x0;
      const uz = b.z1 - b.z0;
      const ul = Math.hypot(ux, uz) || 1;
      const L = ul + 0.24;
      const ra = Math.atan2(uz, ux);
      const nSpan = Math.max(1, Math.round(L / (b.stone ? 0.6 : 0.4)));
      const sl = L / nSpan;
      // inside the walls a stone bridge carries the full paved street (a narrower pale deck read as
      // the paving simply stopping at both banks): street-wide deck, parapets, piers in the water
      const mx = (b.x0 + b.x1) * 0.5;
      const mz = (b.z0 + b.z1) * 0.5;
      const intra = b.stone && Math.hypot(mx - hx, mz - hz) < BUILT_R[b.s0];
      const deckW = intra ? STREET * 1.9 + 0.06 : b.stone ? 0.24 : 0.14;
      const nx = -uz / ul;
      const nz = ux / ul;
      for (let i = 0; i < nSpan; i++) {
        const along2 = -0.12 + sl * (i + 0.5);
        const cx = b.x0 + (ux / ul) * along2;
        const cz = b.z0 + (uz / ul) * along2;
        P({ geo: GEO_BOX, dx: cx, dz: cz, rot: ra, w: sl + 0.01, d: deckW, h: b.stone ? 0.008 : 0.004, roofH: 0, mat: b.stone ? MAT.masonry : MAT.deck, shape: 0, stilt: b.stone ? 0.016 : 0.01, lod: 0, minStage: b.s0, maxStage: b.s1, order: order[b.s0]++ });
        if (!b.stone) continue;
        // parapets along both edges of the deck
        for (const sgn of [-1, 1]) {
          const o = sgn * (deckW * 0.5 - 0.02);
          P({ geo: GEO_BOX, dx: cx + nx * o, dz: cz + nz * o, rot: ra, w: sl + 0.01, d: 0.035, h: 0.009, roofH: 0, mat: MAT.stoneWall, shape: 0, stilt: 0, lift: 0.024, lod: 1, minStage: b.s0, maxStage: b.s1, order: order[b.s0]++ });
        }
        // a cutwater pier under each joint between spans
        if (i > 0) {
          const ja = -0.12 + sl * i;
          P({ geo: GEO_BOX, dx: b.x0 + (ux / ul) * ja, dz: b.z0 + (uz / ul) * ja, rot: ra, w: 0.07, d: deckW + 0.05, h: 0.022, roofH: 0, mat: MAT.masonry, shape: 0, stilt: 0, lod: 1, minStage: b.s0, maxStage: b.s1, order: order[b.s0]++ });
        }
      }
      // inside the walls: a lantern on each bank-end of the bridge (lit at night like the water gates)
      if (intra && !features.includes(`bridge-intra@${b.s0}-${b.s1}`)) features.push(`bridge-intra@${b.s0}-${b.s1}`);
      if (intra) {
        for (const e of [-0.1, L - 0.14]) {
          for (const sgn of [-1, 1]) {
            const o = sgn * (deckW * 0.5 - 0.02);
            const lx = b.x0 + (ux / ul) * e + nx * o;
            const lz = b.z0 + (uz / ul) * e + nz * o;
            P({ geo: GEO_ROUND, dx: lx, dz: lz, rot: 0, w: 0.04, d: 0.04, h: 0.03, roofH: 0.012, mat: MAT.stoneWall, shape: SHAPE.cone, stilt: 0, lift: 0.024, lod: 2, minStage: b.s0, maxStage: b.s1, order: order[b.s0]++ });
            if (sgn > 0) E({ dx: lx, dz: lz, h: 0.06, kind: 4, lod: 2, minStage: b.s0, maxStage: b.s1 });
          }
        }
      }
    }
  }

  // piers: walk the waterfront of the built area (sea coast only: inside town a river is a canal)
  const coastal = opts.coastal ?? false;
  const builtStage = (r: number) => {
    for (let s = 1; s <= 4; s++) if (r < BUILT_R[s] + 0.3) return s;
    return 5;
  };
  let piers = 0;
  for (let i = 0; i < 28 && piers < 8 && coastal; i++) {
    const a = cityRot + ((i + 0.5) / 28) * TAU;
    const ux = Math.cos(a);
    const uz = Math.sin(a);
    let shore = -1;
    for (let r = 0.6; r < BUILT_R[4]; r += 0.1) {
      if (!isLand(hx + ux * r, hz + uz * r) || wet(hx + ux * r, hz + uz * r, false)) {
        shore = r;
        break;
      }
    }
    if (shore < 0 || wet(hx + ux * (shore + 0.1), hz + uz * (shore + 0.1), false)) continue;
    const ms = Math.max(2, builtStage(shore));
    if (ms > 4 || (i & 1) === 0) continue;
    piers++;
    const plen = 0.6;
    const rc = shore + plen * 0.5 - 0.06;
    P({ geo: GEO_BOX, dx: hx + ux * rc, dz: hz + uz * rc, rot: a, w: plen, d: 0.07, h: 0.004, roofH: 0, mat: MAT.deck, shape: 0, stilt: 0.008, lod: 1, minStage: ms, maxStage: 4, order: order[ms]++ });
    // a boat moored beside it
    const side = rng() < 0.5 ? 1 : -1;
    const bx = hx + ux * (rc + 0.08) - uz * side * 0.11;
    const bz = hz + uz * (rc + 0.08) + ux * side * 0.11;
    P({ geo: GEO_BOX, dx: bx, dz: bz, rot: a, w: 0.2, d: 0.065, h: 0.008, roofH: 0, mat: MAT.hull, shape: 0, stilt: 0, lod: 2, minStage: ms, maxStage: 4, order: order[ms]++ });
    P({ geo: GEO_BOX, dx: bx, dz: bz, rot: a + Math.PI / 2, w: 0.07, d: 0.004, h: 0.05, roofH: 0, mat: MAT.flag, shape: 1, stilt: 0.012, lift: 0.006, lod: 2, minStage: ms, maxStage: 4, order: order[ms]++ });
  }

  // ---- the town ground (trampled earth, plaza) per stage ----
  const outline: number[] = [];
  for (let k = 0; k < 8; k++) outline.push(F(cityRot + (k * Math.PI) / 4));
  for (let s = 1; s <= 4; s++) grounds.push({ dx: hx, dz: hz, rot: cityRot, r: BUILT_R[s] + 0.25, stage: s, shape: outline });

  // ---- fields by style: patchwork ring, long open-field strips, small irrigated plots, pasture ----
  const edge = [1.2, 1.95, PALISADE_R + 0.3, WALL_R + 0.4, OUTER_R + 0.45];
  const mode = sp.fields;
  if (mode === 3) features.push("pasture");
  // some towns lay a squared patchwork (grid towns always do)
  const squared = form === FORM_GRID || ((mode === 0 || mode === 2) && rng() < 0.45);
  // pasture (herders): broad fenced paddocks that touch, so they read as a patchwork, not loose tiles
  const ringStep = mode === 1 ? 0.4 : mode === 2 ? 0.46 : mode === 3 ? 0.74 : 0.6;
  const slot = mode === 1 ? 1.15 : mode === 2 ? 0.5 : mode === 3 ? 0.95 : 0.66;
  for (let r = 1.35; r < 11; r += ringStep) {
    const nA = Math.max(6, Math.floor((TAU * r) / slot));
    const a0 = rng() * TAU;
    for (let i = 0; i < nA; i++) {
      const gapR = rng();
      const ja = rng();
      const jr = rng();
      const jw = rng();
      const jd = rng();
      const jrot = rng();
      const jrot2 = rng();
      const jc = rng();
      const jc2 = rng();
      if (gapR < (mode === 3 ? 0.07 : 0.12)) continue; // meadow gaps
      const a = a0 + (i / nA) * TAU + (ja - 0.5) * 0.08;
      // rings follow the town's outline (rr is outline-normalised, fa scales it back to km)
      const rr = r + (jr - 0.5) * 0.14;
      const fa = F(a);
      const dx = hx + Math.cos(a) * rr * fa;
      const dz = hz + Math.sin(a) * rr * fa;
      const fw = mode === 1 ? 0.26 + jw * 0.08 : mode === 2 ? 0.3 + jw * 0.1 : mode === 3 ? 0.66 + jw * 0.08 : 0.38 + jw * 0.22;
      const fd = ((TAU * rr * fa) / nA) * (mode === 2 ? 0.7 + jd * 0.12 : mode === 3 ? 0.97 + jd * 0.03 : 0.84 + jd * 0.12);
      const rot = squared ? cityRot + (jrot < 0.5 ? 0 : Math.PI / 2) + (jrot2 - 0.5) * 0.06 : a + (jrot - 0.5) * 0.24;
      // the whole field must be dry: never under a river as drawn at the closest zooms
      const cr = Math.cos(rot);
      const sr = Math.sin(rot);
      let dry = true;
      for (const [qx, qz] of [[0, 0], [0.5, 0.5], [-0.5, 0.5], [0.5, -0.5], [-0.5, -0.5]]) {
        const lx = qx * fw;
        const lz = qz * fd;
        const x = dx + lx * cr - lz * sr;
        const z = dz + lx * sr + lz * cr;
        if (!isLand(x, z) || isRiverBed(x, z)) {
          dry = false;
          break;
        }
      }
      if (!dry) continue;
      // along a road: leave it free; where suburbs will grow, the field yields to them
      const ad = avDist(dx, dz);
      if (ad < 0.3 + Math.max(fw, fd) * 0.5) continue;
      let minS = -1;
      let maxS = -1;
      for (let s = 1; s <= 4; s++) {
        const inside = rr - 0.3 > edge[s] && rr < edge[s] + (s === 1 ? 2.0 : 2.6);
        if (inside) {
          if (minS < 0) minS = s;
          maxS = s;
        } else if (minS >= 0) break;
      }
      if (minS < 0) continue;
      let fillMax = 2;
      if (ad < 1.1 && maxS >= 2) {
        const u = rr - wallOf[Math.max(2, minS)];
        fillMax = Math.max(0.02, 0.04 + ((u - 0.45) / (SUBURB_KM - 0.45)) * 0.82);
      }
      const crop = mode === 3 ? (jc < 0.8 ? 3 : Math.floor(jc2 * 3)) : Math.floor(jc2 * 4);
      fields.push({ dx, dz, rot, w: fw, d: fd, crop, minStage: minS, maxStage: maxS, fillMax });
    }
  }
  features.push(`temple-${tForm}`);
  return { heart, parts, fields, emitters, grounds, features };
}
