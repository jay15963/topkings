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
}

export interface TownPlan {
  /** The plaza (town heart), km from the plan origin: always on dry ground, off any canal. */
  heart: [number, number];
  parts: Part[];
  fields: Field[];
  emitters: Emitter[];
  grounds: Ground[];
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
}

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
  const parts: Part[] = [];
  const fields: Field[] = [];
  const emitters: Emitter[] = [];
  const grounds: Ground[] = [];
  const cityRot = rng() * TAU;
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

  // ---- walls: an irregular ring (noisy radius; pulled in along a coast) ----
  const ph = [rng() * TAU, rng() * TAU, rng() * TAU];
  const amp = 0.05 + rng() * 0.05;
  const wallShape = (a: number) => 0.55 * Math.sin(2 * a + ph[0]) + 0.3 * Math.sin(3 * a + ph[1]) + 0.15 * Math.sin(5 * a + ph[2]);
  const wallR = (base: number, a: number) => base * (1 - amp + amp * wallShape(a));

  // ---- main streets / roads: 3–6 gently winding avenues from the plaza, toward the neighbours ----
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
  const avenues: Avenue[] = [];
  for (const d of dirs) {
    const bend = (0.06 + rng() * 0.12) * (rng() < 0.5 ? -1 : 1);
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

  // ---- houses on a jittered street grid between the avenues, growing outward ----
  interface Cell {
    dx: number;
    dz: number;
    r: number;
    key: number;
    rot: number;
    /** Some lot corner lies in the full river bed (fine only where the river is a canal). */
    bed: boolean;
  }
  const cells: Cell[] = [];
  const c = sp.cell;
  // lots in blocks (3 × 2 lots, the long side along u) separated by lanes: rows of terraced houses
  // that read as streets; loose styles (tents, reed) keep a scattered grid
  const loose = style === "hide" || style === "reed";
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
      if (r > HOUSE_R[4] || r < 0.55) continue;
      const [dx, dz] = local(u, v);
      const a = Math.atan2(dz - hz, dx - hx);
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
      cells.push({ dx, dz, r, key: r + (jr - 0.5) * 0.8, rot, bed });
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
    while (s <= 4 && (cell.r > HOUSE_R[s] || count >= HOUSE_N[s])) s++;
    if (s > 4) continue;
    // a lot in the river's full bed is only buildable where the river is a canal at that stage
    if (cell.bed && !inCore(cell.dx, cell.dz, s)) continue;
    count++;
    let maxStage = 4;
    // the plaza clears as the town grows
    for (let k = 4; k >= s; k--) if (cell.r < PLAZA_R[k] + 0.12) maxStage = Math.min(maxStage, k - 1);
    if (palace && Math.hypot(cell.dx - palace[0], cell.dz - palace[1]) < 1.0) maxStage = Math.min(maxStage, palMin - 1);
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
            if (palace && Math.hypot(x - palace[0], z - palace[1]) < 1.0) continue;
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
    let k = 0;
    let lastDry: [number, number] | null = null;
    let inRiver = false;
    for (let i = 0; i < nSeg; i++) {
      const { x, z } = pts[i];
      const nxt = pts[(i + 1) % nSeg];
      const prv = pts[(i + nSeg - 1) % nSeg];
      // gates where the avenues leave the town
      if (avDist(x, z, base + 2) < STREET + 0.2) {
        lastDry = null;
        inRiver = false;
        continue;
      }
      if (wetAt(x, z, minStage)) {
        inRiver = inRiver || overWater || isLand(x, z);
        continue;
      }
      if (!overWater && !isLand(x, z)) {
        lastDry = null;
        inRiver = false;
        continue;
      }
      if (inRiver && lastDry) {
        // a water gate over the canal: an arch carried on two squat towers
        const [lx, lz] = lastDry;
        const span = Math.hypot(x - lx, z - lz);
        if (span < 1.4) {
          P({ geo: GEO_BOX, dx: (x + lx) * 0.5, dz: (z + lz) * 0.5, rot: Math.atan2(z - lz, x - lx), w: span + thick, d: thick * 1.3, h: h * 0.45, roofH: 0, mat: MAT.masonry, shape: 0, stilt: h * 0.95, lod: 0, minStage, maxStage, order: order[minStage]++ });
          if (mat !== MAT.wood) {
            for (const [tx, tz] of [[lx, lz], [x, z]]) {
              P({ geo: GEO_ROUND, dx: tx, dz: tz, rot: 0, w: thick * 2.4, d: thick * 2.4, h: h * 1.7, roofH: 0.024, mat: MAT.tower, shape: SHAPE.cone, stilt: 0, minStage, maxStage, order: order[minStage]++ });
            }
          }
        }
      }
      inRiver = false;
      lastDry = [x, z];
      // the segment follows the irregular outline
      const len = Math.hypot(nxt.x - x, nxt.z - z) * 0.5 + Math.hypot(x - prv.x, z - prv.z) * 0.5;
      P({ geo: GEO_BOX, dx: x, dz: z, rot: Math.atan2(nxt.z - prv.z, nxt.x - prv.x), w: Math.min(len, seg * 1.6) + 0.03, d: thick, h, roofH: 0, mat, shape: 0, stilt: 0, minStage, maxStage, order: order[minStage]++ });
      if (towerEvery > 0 && k++ % towerEvery === 0) {
        P({ geo: GEO_ROUND, dx: x, dz: z, rot: 0, w: thick * 2.2, d: thick * 2.2, h: h * 1.6, roofH: 0.022, mat: MAT.tower, shape: rng() < 0.5 ? SHAPE.flat : SHAPE.cone, stilt: 0, minStage, maxStage, order: order[minStage]++ });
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
  // temple: stepped base, white drum, gold dome (the Nume's roof) and four gilded spires — never on water
  if (footDry(hx, hz, 0.68, 3)) {
    P({ geo: GEO_BOX, dx: hx, dz: hz, rot: cityRot, w: 1.3, d: 1.3, h: 0.01, roofH: 0, mat: MAT.masonry, shape: 0, stilt: 0, minStage: 3, maxStage: 4, order: 0 });
    P({ geo: GEO_BOX, dx: hx, dz: hz, rot: cityRot, w: 1.0, d: 1.0, h: 0.022, roofH: 0, mat: MAT.masonry, shape: 0, stilt: 0, minStage: 3, maxStage: 4, order: 1 });
    P({ geo: GEO_ROUND, dx: hx, dz: hz, rot: 0, w: 0.72, d: 0.72, h: 0.07, roofH: 0.07, mat: MAT.gold, shape: SHAPE.dome, stilt: 0, minStage: 3, maxStage: 4, order: 2 });
    for (let i = 0; i < 4; i++) {
      const [dx, dz] = local(hu + Math.cos((i + 0.5) * Math.PI / 2) * 0.55, hv + Math.sin((i + 0.5) * Math.PI / 2) * 0.55);
      P({ geo: GEO_ROUND, dx, dz, rot: 0, w: 0.13, d: 0.13, h: 0.1, roofH: 0.035, mat: MAT.gold, shape: SHAPE.cone, stilt: 0, minStage: 3, maxStage: 4, order: 3 + i });
    }
  }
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
      for (let i = 0; i < nSpan; i++) {
        const along2 = -0.12 + sl * (i + 0.5);
        P({ geo: GEO_BOX, dx: b.x0 + (ux / ul) * along2, dz: b.z0 + (uz / ul) * along2, rot: ra, w: sl + 0.01, d: b.stone ? 0.24 : 0.14, h: b.stone ? 0.008 : 0.004, roofH: 0, mat: b.stone ? MAT.masonry : MAT.deck, shape: 0, stilt: b.stone ? 0.016 : 0.01, lod: 0, minStage: b.s0, maxStage: b.s1, order: order[b.s0]++ });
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
  for (let s = 1; s <= 4; s++) grounds.push({ dx: hx, dz: hz, rot: cityRot, r: BUILT_R[s] + 0.25, stage: s });

  // ---- fields by style: patchwork ring, long open-field strips, small irrigated plots, pasture ----
  const edge = [1.2, 1.95, PALISADE_R + 0.3, WALL_R + 0.4, OUTER_R + 0.45];
  const mode = sp.fields;
  const squared = (mode === 0 || mode === 2) && rng() < 0.45; // some towns lay a squared patchwork
  const ringStep = mode === 1 ? 0.4 : mode === 2 ? 0.46 : 0.6;
  const slot = mode === 1 ? 1.15 : mode === 2 ? 0.5 : 0.66;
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
      if (gapR < (mode === 3 ? 0.25 : 0.12)) continue; // meadow gaps
      const a = a0 + (i / nA) * TAU + (ja - 0.5) * 0.08;
      const rr = r + (jr - 0.5) * 0.14;
      const dx = hx + Math.cos(a) * rr;
      const dz = hz + Math.sin(a) * rr;
      const fw = mode === 1 ? 0.26 + jw * 0.08 : mode === 2 ? 0.3 + jw * 0.1 : 0.38 + jw * 0.22;
      const fd = ((TAU * rr) / nA) * (mode === 2 ? 0.7 + jd * 0.12 : 0.84 + jd * 0.12);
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
  return { heart, parts, fields, emitters, grounds };
}
