/**
 * M4 "O Mercado" — resource deposits and settlement area potentials (docs/M4-SPEC.md §2). Owned by
 * econ-data. Pure and deterministic: the deposit list is generated once per world from the baked
 * sim grid (terrain, relief, Köppen, rivers, coast, temperature, moisture) with a seeded RNG
 * (`createRng(mixSeed(seed, "deposits"))`), eligible cells scanned in ascending order. No window, no
 * Math.random, no transcendental trig in state (cosDeg from world/math).
 *
 * Mutable per-deposit state (reserves of mines, Saara Verde activity) lives in DepositState, which
 * has its own checksum + codec so econ-integration can fold it into the economy codec.
 */
import { createRng, mixSeed } from "../../core/names";
import type { StateReader, StateWriter } from "../crownTypes";
import { SIM_H, SIM_W, TERRAIN, type SimGrid } from "../types";
import { FNV_OFFSET, cosDeg, fnvWord } from "../world/math";
import { AREA_POTENTIAL, GOOD, GOOD_COUNT, type Deposit, type GoodId } from "./types";

const G = GOOD;

// ---------------------------------------------------------------------------------------------
// Cell helpers
// ---------------------------------------------------------------------------------------------

export function cellLon(cell: number): number {
  return (((cell % SIM_W) + 0.5) * 360) / SIM_W - 180;
}
export function cellLat(cell: number): number {
  return 90 - ((Math.floor(cell / SIM_W) + 0.5) * 180) / SIM_H;
}
export function cellAt(lon: number, lat: number): number {
  let x = Math.floor(((lon + 180) / 360) * SIM_W) % SIM_W;
  if (x < 0) x += SIM_W;
  const y = Math.min(SIM_H - 1, Math.max(0, Math.floor(((90 - lat) / 180) * SIM_H)));
  return y * SIM_W + x;
}

/** Köppen legend values (manifest koppenLegend). */
const K = {
  Af: 1, Am: 2, Aw: 3, BWh: 4, BWk: 5, BSh: 6, BSk: 7, Csa: 8, Csb: 9, Csc: 10, Cwa: 11, Cwb: 12, Cwc: 13,
  Cfa: 14, Cfb: 15, Cfc: 16, Dsa: 17, Dwb: 22, Dfb: 26, Dfd: 28, ET: 29, EF: 30,
} as const;
const isKoppenD = (k: number) => k >= K.Dsa && k <= K.Dfd;

/** Saara band (lat 15–33°N, lon −17–35°E), where Saara Verde changes the land. */
export function inSaharaBand(lon: number, lat: number): boolean {
  return lat >= 15 && lat <= 33 && lon >= -17 && lon <= 35;
}

// ---------------------------------------------------------------------------------------------
// Regions (deposit quotas + selftest table)
// ---------------------------------------------------------------------------------------------

/** Coarse world regions used to keep deposits proportional (big green continents don't take all). */
export const DEPOSIT_REGIONS = [
  "Europa", "Oriente Médio", "Nilo/Egito", "Norte da África", "África subsaariana", "Ásia Central", "Índia",
  "China/Leste", "SE Asiático", "Sibéria", "América do Norte", "América do Sul", "Oceania",
] as const;
export const REGION_COUNT = DEPOSIT_REGIONS.length;

/** Region index (DEPOSIT_REGIONS) of a land point; pure box tests, first match wins. */
export function depositRegion(lon: number, lat: number): number {
  if (lon < -25) return lat >= 8 ? 10 : 11;
  if (lon >= 24 && lon < 37 && lat >= 14 && lat < 32) return 2; // Nile, Eastern Desert, Sinai
  if (lon >= 26 && lon < 63 && lat >= 12 && lat < 42) return 1; // Anatolia, Levant, Arabia, Iran
  if (lon < 26 && lat >= 14 && lat < 37.5) return 3; // Maghreb + Saara
  if (lon < 60 && lat >= 36) return 0;
  if (lon < 60 && lat < 14) return 4;
  if (lat >= 56) return 9;
  if (lon < 92 && lat < 36) return 6;
  if (lon < 100 && lat >= 36) return 5;
  if (lat >= 18 && lon < 150) return 7;
  if (lat >= -11 && lon < 160) return 8;
  return 12;
}

// ---------------------------------------------------------------------------------------------
// Deposit rules (§2 B)
// ---------------------------------------------------------------------------------------------

/** Goods whose deposits run out (Mina): reserve = richness × MINE_RESERVE_PER_RICHNESS. */
export const MINE_GOODS: readonly GoodId[] = [G.cobre, G.estanho, G.ferro, G.ouro];
export const MINE_RESERVE_PER_RICHNESS = 8000;
/** Min distance between two deposits of the same good, km. */
export const DEPOSIT_MIN_SPACING_KM = 150;
/** Saara Verde deposits vanish below this greenness. */
export const SAHARA_DEPOSIT_GREEN = 0.5;

interface Rule {
  good: GoodId;
  /** Deposits of this good in the world, anchors included. */
  target: number;
  /** Spread by regional quota (REGION_SHARE) instead of pure weight. */
  quota?: boolean;
  revealIdea: string | null;
  /** Weight of a cell (0 = not eligible). */
  weight(g: SimGrid, c: number, lon: number, lat: number): number;
}

const land = (g: SimGrid, c: number) => g.playable[c] === 1 && g.land[c] >= 128;
const t = (g: SimGrid, c: number) => g.terrain[c];
const moist = (g: SimGrid, c: number) => g.moisture[c] / 255;
const nb = new Int32Array(8);
function neighbourHas(g: SimGrid, c: number, pred: (n: number) => boolean): boolean {
  const n = g.neighbours(c, nb);
  for (let k = 0; k < n; k++) if (pred(nb[k])) return true;
  return false;
}

/** Real tin regions (lat, lon): Cornwall, Erzgebirge, Galicia, Taurus, Afghan hills, Malay, Yunnan, Bolivia, Jos. */
export const TIN_ANCHORS: readonly [number, number][] = [
  [50.3, -5.2], [50.5, 13], [42.5, -7.5], [37.5, 34.5], [34.5, 66], [4.5, 101.5], [25, 103], [-18, -66], [9.8, 8.9],
];

/** Famous copper lands (lat, lon): Cyprus, Timna, Oman, Ergani, Rio Tinto, Mitterberg, Lake Superior, Atacama, Copperbelt. */
export const COPPER_ANCHORS: readonly [number, number][] = [
  [35.0, 33.0], [29.8, 35.0], [23.6, 57.0], [38.3, 39.7], [37.7, -6.6], [47.4, 13.1], [47.0, -88.5], [-23.0, -69.0], [-12.8, 28.2],
];

/**
 * Gold lands (lat, lon): Nubia (Wadi Allaqi, Red Sea hills), the Eastern Desert of Egypt, Las Médulas
 * (NW Iberia), Transylvania, Lydia (Pactolus), Bambuk (Ghana gold), Zimbabwe plateau.
 */
export const GOLD_ANCHORS: readonly [number, number][] = [
  [21.0, 33.0], [19.0, 34.5], [25.2, 33.8], [42.5, -6.8], [46.1, 23.0], [38.5, 28.0], [13.5, -11.5], [-19.5, 30.5],
];
/** Iron lands (lat, lon): Noricum/Styria, Hittite Anatolia, Elba/Populonia, Meroë, Odisha, Shandong. */
export const IRON_ANCHORS: readonly [number, number][] = [
  [47.5, 14.9], [40.5, 36.0], [42.8, 10.5], [16.9, 33.7], [21.5, 85.5], [36.3, 117.8],
];
/** Nile corridor extras (lat, lon): Sinai copper (Wadi Maghara), Wadi Natrun natron/salt. */
const NILE_COPPER: readonly [number, number][] = [[28.9, 33.4]];
const NILE_SALT: readonly [number, number][] = [[30.4, 30.3]];

/**
 * Relative share of each region (DEPOSIT_REGIONS order) for the quota rules, normalised over the
 * regions that have eligible cells. Area-ish, with the Old World cradle a little favoured, so the
 * big green continents (whose every forest/hills cell is eligible) no longer take everything.
 */
const REGION_SHARE: readonly number[] = [
  0.15, 0.11, 0.05, 0.04, 0.12, 0.08, 0.09, 0.12, 0.07, 0.05, 0.11, 0.1, 0.04,
];
/** Second pass: a region may overshoot its quota by this factor when others have no room. */
const QUOTA_OVERSHOOT = 1.6;

/** Rules in generation order (rare goods first, so they win contested cells). */
const RULES: Rule[] = [
  {
    good: G.incenso, target: 15, revealIdea: null,
    // Arid band of the Horn, Arabia and the Indian west: real frankincense / myrrh lands, near the sea.
    weight: (g, c, lon, lat) => {
      const k = g.koppen[c];
      if (!(k === K.BWh || k === K.BSh || k === K.BWk) || lat < 8 || lat > 25 || lon < 30 || lon > 80) return 0;
      return g.coastKm[c] < 150 ? 1 + (150 - g.coastKm[c]) / 50 : 0.4;
    },
  },
  {
    good: G.seda, target: 15, revealIdea: "tecelagem",
    weight: (g, c, lon, lat) => ((g.koppen[c] === K.Cfa || g.koppen[c] === K.Cwa) && lat >= 20 && lat <= 40 && lon > 90 ? 1 + g.fertility[c] : 0),
  },
  {
    good: G.especiarias, target: 25, revealIdea: null,
    weight: (g, c, lon, lat) => {
      const k = g.koppen[c];
      if (!(k === K.Af || k === K.Am) || lat < -15 || lat > 20 || lon <= 70 || g.coastKm[c] > 40) return 0;
      return 1 + (40 - Math.max(0, g.coastKm[c])) / 20;
    },
  },
  {
    good: G.ouro, target: 60, revealIdea: null, quota: true,
    weight: (g, c) => ((t(g, c) === TERRAIN.mountain || t(g, c) === TERRAIN.hills) && g.river[c] >= 2 ? 0.5 + g.river[c] / 6 : 0),
  },
  {
    good: G.cavalos, target: 60, revealIdea: "cavalo",
    weight: (g, c, _lon, lat) => {
      const k = g.koppen[c];
      const a = Math.abs(lat);
      if (t(g, c) !== TERRAIN.plain || a < 35 || a > 58) return 0;
      return k === K.BSk ? 2 : k === K.BSh || k === K.Dfb || k === K.Dwb ? 1 : 0;
    },
  },
  {
    good: G.sal, target: 90, revealIdea: null, quota: true,
    weight: (g, c) => {
      const tc = t(g, c);
      if (g.coastKm[c] <= 15 && moist(g, c) < 0.35 && g.tempC[c] > 12) return 1.5 - moist(g, c);
      // Desert basin with a (salt) lake next door.
      if (tc === TERRAIN.desert && neighbourHas(g, c, (n) => g.terrain[n] === TERRAIN.lake)) return 2;
      return 0;
    },
  },
  {
    good: G.tinturas, target: 40, revealIdea: null,
    weight: (g, c) => {
      if (g.coastKm[c] > 15) return 0;
      const k = g.koppen[c];
      return k === K.Csa ? 1.5 : k === K.Af || k === K.Aw ? 1 : 0;
    },
  },
  {
    good: G.cobre, target: 130, revealIdea: null, quota: true,
    weight: (g, c, _lon, lat) => {
      const tc = t(g, c);
      if (!(tc === TERRAIN.hills || tc === TERRAIN.mountain) || g.slope[c] < 6 || lat < -45 || lat > 60) return 0;
      return 0.5 + Math.min(2, g.slope[c] / 40);
    },
  },
  {
    good: G.piche, target: 100, revealIdea: "metalurgia", quota: true,
    weight: (g, c) => {
      const tc = t(g, c);
      if (tc === TERRAIN.forest && isKoppenD(g.koppen[c])) return 2;
      if (tc === TERRAIN.hills && neighbourHas(g, c, (n) => g.terrain[n] === TERRAIN.forest)) return 1;
      return 0;
    },
  },
  {
    good: G.ferro, target: 250, revealIdea: "metalurgia", quota: true,
    weight: (g, c, _lon, lat) => {
      const tc = t(g, c);
      if (!(tc === TERRAIN.hills || tc === TERRAIN.forest || tc === TERRAIN.marsh) || lat < -50 || lat > 65) return 0;
      return tc === TERRAIN.marsh ? 1.3 : 1; // bog iron
    },
  },
];

/** Reveal Idea per good (deposit default), for the UI legend. */
export const DEPOSIT_REVEAL_IDEA: readonly (string | null)[] = (() => {
  const a: (string | null)[] = new Array(GOOD_COUNT).fill(null);
  for (const r of RULES) a[r.good] = r.revealIdea;
  return a;
})();
/** Goods that ever appear as point deposits. */
export const DEPOSIT_GOODS: readonly GoodId[] = [G.cobre, G.estanho, G.ferro, G.ouro, G.sal, G.cavalos, G.piche, G.incenso, G.seda, G.especiarias, G.tinturas];

const richnessOf = (r: number) => 0.5 + 1.5 * r * r;

/**
 * Generates the world's deposits once. Deterministic for (grid, seed): every RNG draw happens in a
 * fixed order (rule order, then ascending cell). Result sorted by cell; id = index.
 */
export function generateDeposits(grid: SimGrid, seed: number): Deposit[] {
  const rng = createRng(mixSeed(seed, "deposits"));
  const used = new Uint8Array(SIM_W * SIM_H);
  const picked: Omit<Deposit, "id">[] = [];
  const isMine = (good: GoodId) => MINE_GOODS.includes(good);
  const make = (good: GoodId, cell: number, revealIdea: string | null, needsGreen: number) => {
    const richness = Math.round(richnessOf(rng.next()) * 100) / 100;
    used[cell] = 1;
    picked.push({
      good, cell, lon: cellLon(cell), lat: cellLat(cell), richness,
      reserve: isMine(good) ? Math.round(richness * MINE_RESERVE_PER_RICHNESS) : -1,
      revealIdea, needsGreen,
    });
  };
  const farFromSame = (good: GoodId, cell: number, km: number) => {
    for (const p of picked) if (p.good === good && grid.distKm(p.cell, cell) < km) return false;
    return true;
  };

  // Real anchors: tin = 8 of the 9 known regions (seeded), copper/gold/iron = all famous lands, plus
  // the Nile corridor (Sinai copper, Wadi Natrun salt). Metals snap to the nearest free hills/mountain
  // land cell within 6 cells; salt to the nearest free land cell. Anchors count toward the rule target.
  const skip = rng.int(0, TIN_ANCHORS.length - 1);
  const anchors: [GoodId, number, number][] = [];
  TIN_ANCHORS.forEach(([lat, lon], a) => a !== skip && anchors.push([G.estanho, lat, lon]));
  for (const [lat, lon] of COPPER_ANCHORS) anchors.push([G.cobre, lat, lon]);
  for (const [lat, lon] of NILE_COPPER) anchors.push([G.cobre, lat, lon]);
  for (const [lat, lon] of GOLD_ANCHORS) anchors.push([G.ouro, lat, lon]);
  for (const [lat, lon] of IRON_ANCHORS) anchors.push([G.ferro, lat, lon]);
  for (const [lat, lon] of NILE_SALT) anchors.push([G.sal, lat, lon]);
  const revealOf = (good: GoodId) => RULES.find((r) => r.good === good)?.revealIdea ?? null;
  for (const [good, lat, lon] of anchors) {
    const c0 = cellAt(lon, lat);
    const wantRough = good !== G.sal;
    let best = -1;
    let bestScore = Infinity;
    const x0 = c0 % SIM_W;
    const y0 = (c0 - x0) / SIM_W;
    for (let dy = -6; dy <= 6; dy++) {
      const y = y0 + dy;
      if (y < 0 || y >= SIM_H) continue;
      for (let dx = -6; dx <= 6; dx++) {
        const c = y * SIM_W + ((x0 + dx + SIM_W) % SIM_W);
        if (!land(grid, c) || used[c]) continue;
        const tc = grid.terrain[c];
        const rough = !wantRough || tc === TERRAIN.hills || tc === TERRAIN.mountain ? 0 : 4;
        const score = dx * dx + dy * dy + rough * rough;
        if (score < bestScore) {
          bestScore = score;
          best = c;
        }
      }
    }
    if (best >= 0) make(good, best, revealOf(good), 0);
  }

  // Weighted rules: key = weight × U(0,1) per eligible cell (ascending), best keys first, spaced.
  // Quota rules first fill each region up to its share of the target, then top up anywhere (each
  // region capped at QUOTA_OVERSHOOT × its quota) — still pure key order, so fully deterministic.
  const cand: number[] = [];
  const keys: number[] = [];
  const regionOf: number[] = [];
  const taken = new Int32Array(REGION_COUNT);
  const quota = new Int32Array(REGION_COUNT);
  for (const rule of RULES) {
    cand.length = 0;
    keys.length = 0;
    regionOf.length = 0;
    taken.fill(0);
    let n = 0;
    for (const p of picked) {
      if (p.good !== rule.good) continue;
      n++;
      taken[depositRegion(p.lon, p.lat)]++;
    }
    let present = 0;
    const has = new Uint8Array(REGION_COUNT);
    for (let c = 0; c < SIM_W * SIM_H; c++) {
      if (!land(grid, c) || used[c]) continue;
      const lon = cellLon(c);
      const lat = cellLat(c);
      if (inSaharaBand(lon, lat) && rule.good === G.cavalos) continue; // the green Saara has its own herds
      const w = rule.weight(grid, c, lon, lat);
      if (w <= 0) continue;
      const r = depositRegion(lon, lat);
      cand.push(c);
      keys.push(w * rng.next());
      regionOf.push(r);
      has[r] = 1;
    }
    const order = cand.map((_, k) => k).sort((a, b) => keys[b] - keys[a] || cand[a] - cand[b]);
    const pass = (capFactor: number) => {
      for (const k of order) {
        if (n >= rule.target) break;
        const c = cand[k];
        const r = regionOf[k];
        if (capFactor > 0 && taken[r] >= Math.ceil(quota[r] * capFactor)) continue;
        if (used[c] || !farFromSame(rule.good, c, DEPOSIT_MIN_SPACING_KM)) continue;
        make(rule.good, c, rule.revealIdea, 0);
        taken[r]++;
        n++;
      }
    };
    if (rule.quota) {
      for (let r = 0; r < REGION_COUNT; r++) if (has[r] || taken[r] > 0) present += REGION_SHARE[r];
      for (let r = 0; r < REGION_COUNT; r++) quota[r] = has[r] || taken[r] > 0 ? Math.round((rule.target * REGION_SHARE[r]) / present) : 0;
      pass(1);
      pass(QUOTA_OVERSHOOT);
    } else pass(0);
  }

  // Saara Verde: 6 herds on the green savanna, gone when the sand returns.
  cand.length = 0;
  keys.length = 0;
  for (let c = 0; c < SIM_W * SIM_H; c++) {
    if (!land(grid, c) || used[c]) continue;
    const lon = cellLon(c);
    const lat = cellLat(c);
    if (!inSaharaBand(lon, lat)) continue;
    const tc = grid.terrain[c];
    if (!(tc === TERRAIN.desert || tc === TERRAIN.plain) || grid.river[c] >= 4 || grid.coastKm[c] < 100) continue;
    // Deep Saara: old wadis and lake beds (small rivers, a little moisture) are favoured.
    const w = 0.5 + (grid.river[c] > 0 ? 0.5 : 0) + moist(grid, c);
    cand.push(c);
    keys.push(w * rng.next());
  }
  {
    const order = cand.map((_, k) => k).sort((a, b) => keys[b] - keys[a] || cand[a] - cand[b]);
    let n = 0;
    for (const k of order) {
      if (n >= 6) break;
      const c = cand[k];
      if (!farFromSame(G.cavalos, c, 300)) continue;
      make(G.cavalos, c, "cavalo", SAHARA_DEPOSIT_GREEN);
      n++;
    }
  }

  picked.sort((a, b) => a.cell - b.cell);
  return picked.map((p, id) => ({ id, ...p }));
}

// ---------------------------------------------------------------------------------------------
// Visibility and queries
// ---------------------------------------------------------------------------------------------

/** The realm sees (and may exploit) the deposit: its reveal Idea adopted (bit from IDEAS index). */
export function depositRevealed(dep: Deposit, ideasMask: number, revealBit: number): boolean {
  return dep.revealIdea == null || (revealBit >= 0 && ((ideasMask >>> revealBit) & 1) === 1);
}
/** A Saara Verde deposit exists only while the green holds. */
export function depositActive(dep: Deposit, saharaGreen: number): boolean {
  return dep.needsGreen <= 0 || saharaGreen >= dep.needsGreen;
}

/**
 * Deposits within `km` of (lon, lat), ids written to `out` (ascending id); returns the count.
 * Equirectangular distance with deterministic cosine; allocation-free.
 */
export function depositsNear(deposits: readonly Deposit[], lon: number, lat: number, km: number, out: Int32Array | number[]): number {
  const kx = 111.32 * cosDeg(lat);
  const ky = 110.57;
  const km2 = km * km;
  const dLatMax = km / ky + 0.5;
  let n = 0;
  for (let k = 0; k < deposits.length; k++) {
    const d = deposits[k];
    const dy = (d.lat - lat) * ky;
    if (Math.abs(d.lat - lat) > dLatMax) continue;
    let dl = d.lon - lon;
    if (dl > 180) dl -= 360;
    else if (dl < -180) dl += 360;
    const dx = dl * kx;
    if (dx * dx + dy * dy > km2) continue;
    if (n < out.length || Array.isArray(out)) out[n] = d.id;
    n++;
  }
  return n;
}

// ---------------------------------------------------------------------------------------------
// Mutable state: reserves (mines) — checksum + codec
// ---------------------------------------------------------------------------------------------

export interface DepositState {
  readonly deposits: readonly Deposit[];
  /** Units left (−1 renewable). */
  readonly reserve: Float32Array;
  /** 1 = exhausted (event already raised). */
  readonly exhausted: Uint8Array;
}

export function createDepositState(deposits: readonly Deposit[]): DepositState {
  return {
    deposits,
    reserve: Float32Array.from(deposits, (d) => d.reserve),
    exhausted: new Uint8Array(deposits.length),
  };
}

/**
 * Takes up to `qty` units from a deposit (renewables always give all). Returns the units actually
 * extracted; sets `exhausted` the first time a mine hits zero (caller raises depositExhausted).
 */
export function extractDeposit(st: DepositState, id: number, qty: number): number {
  const r = st.reserve[id];
  if (r < 0) return qty;
  if (r <= 0) return 0;
  const got = qty < r ? qty : r;
  st.reserve[id] = r - got;
  if (st.reserve[id] <= 0) {
    st.reserve[id] = 0;
    st.exhausted[id] = 1;
  }
  return got;
}
/** 0..1 left (1 for renewables). */
export function depositLeft(st: DepositState, id: number): number {
  const d = st.deposits[id];
  return d.reserve < 0 ? 1 : d.reserve > 0 ? st.reserve[id] / d.reserve : 0;
}

export function depositStateChecksum(st: DepositState): number {
  let h = FNV_OFFSET;
  h = fnvWord(h, st.deposits.length);
  for (let k = 0; k < st.reserve.length; k++) {
    if (st.reserve[k] >= 0) h = fnvWord(h, Math.round(st.reserve[k] * 16));
    h = fnvWord(h, st.exhausted[k]);
  }
  return h >>> 0;
}
export function saveDepositState(st: DepositState, w: StateWriter): void {
  w.i32(st.reserve.length);
  w.array(st.reserve);
  w.array(st.exhausted);
}
/** Deposits themselves are regenerated from (grid, seed); only the reserves are stored. */
export function loadDepositState(st: DepositState, r: StateReader): void {
  const n = r.i32();
  if (n === st.reserve.length) {
    r.arrayInto(st.reserve);
    r.arrayInto(st.exhausted);
    return;
  }
  // A save from a build with another deposit list: read it aside and keep the fresh deposits (their
  // reserves stay full; no crash). Indices are not stable across lists, so nothing is carried over.
  r.arrayInto(new Float32Array(n));
  r.arrayInto(new Uint8Array(n));
}

// ---------------------------------------------------------------------------------------------
// Area potentials (§2 A)
// ---------------------------------------------------------------------------------------------

function smooth(a: number, b: number, x: number): number {
  const t = x <= a ? 0 : x >= b ? 1 : (x - a) / (b - a);
  return t * t * (3 - 2 * t);
}

/** Radius of a settlement's lands, km: 30 × √(stage + 1). */
export function areaRadiusKm(stage: number): number {
  return 30 * Math.sqrt(stage + 1);
}

/**
 * Writes the 7 area potentials (0..255, AREA_POTENTIAL order) of the settlement at `cell` into
 * out[off..off+6]. Saara Verde raises effective moisture/fertility inside the Saara band.
 * Allocation-free; ~(2r+1)² cells.
 */
export function areaPotentials(grid: SimGrid, cell: number, stage: number, saharaGreen: number, out: Uint8Array, off: number): void {
  const rKm = areaRadiusKm(stage);
  const x0 = cell % SIM_W;
  const y0 = (cell - x0) / SIM_W;
  const ry = Math.max(0, Math.ceil(rKm / grid.cellKmY));
  let nLand = 0;
  let fert = 0;
  let pasto = 0;
  let pomar = 0;
  let mata = 0;
  let rocha = 0;
  let barro = 0;
  let maxRiver = 0;
  let coastal = false;
  let minE = 32767;
  let maxE = -32768;
  for (let dy = -ry; dy <= ry; dy++) {
    const y = y0 + dy;
    if (y < 0 || y >= SIM_H) continue;
    const kx = grid.cellKmX[y];
    const rx = Math.max(0, Math.min(SIM_W >> 2, Math.ceil(rKm / Math.max(1, kx))));
    const ey = dy * grid.cellKmY;
    for (let dx = -rx; dx <= rx; dx++) {
      const ex = dx * kx;
      if (dx !== 0 || dy !== 0) if (ex * ex + ey * ey > rKm * rKm) continue;
      let x = x0 + dx;
      if (x < 0) x += SIM_W;
      else if (x >= SIM_W) x -= SIM_W;
      const c = y * SIM_W + x;
      if (grid.coastKm[c] <= 15 && grid.land[c] >= 128) coastal = true;
      if (grid.river[c] > maxRiver) maxRiver = grid.river[c];
      if (grid.land[c] < 128) continue;
      nLand++;
      const tc = grid.terrain[c];
      const lon = (((x + 0.5) * 360) / SIM_W) - 180;
      const lat = 90 - ((y + 0.5) * 180) / SIM_H;
      const green = saharaGreen > 0 && inSaharaBand(lon, lat) ? saharaGreen : 0;
      let m = grid.moisture[c] / 255 + green * 0.35;
      if (m > 1) m = 1;
      let f = grid.fertility[c] + green * 0.3 * (1 - grid.fertility[c]);
      if (tc === TERRAIN.desert && green > 0) f = Math.max(f, 0.15 * green);
      fert += f;
      const ice = grid.ice[c] / 255;
      const rv = grid.river[c];
      const e = grid.elevM[c];
      if (e < minE) minE = e;
      if (e > maxE) maxE = e;
      // Pasture (GDD §6c 2026-12-03): open grass with a soft moisture window; woods graze a little,
      // and desert river banks (the Nile's) feed herds too.
      const grassy = tc === TERRAIN.plain || tc === TERRAIN.hills || (tc === TERRAIN.desert && green > 0.3);
      if (grassy) pasto += (1 - ice) * Math.max(smooth(0.12, 0.22, m) * (1 - smooth(0.75, 0.92, m)), rv >= 3 ? 0.3 : 0);
      else if (tc === TERRAIN.forest) pasto += 0.2 * (1 - ice);
      else if (tc === TERRAIN.desert && rv >= 3) pasto += 0.3;
      const tC = grid.tempC[c];
      if (tC >= 12 && tC <= 28 && (m >= 0.35 || rv >= 3)) pomar += 1;
      // Wood: forest; woodland/scrub in damp open land; riverside trees (palm, acacia, sycamore).
      let w = 0;
      if (tc === TERRAIN.forest) w = 1;
      else if (tc === TERRAIN.marsh) w = 0.5;
      else if (tc === TERRAIN.plain || tc === TERRAIN.hills || tc === TERRAIN.tundra || tc === TERRAIN.mountain)
        w = 0.7 * smooth(0.25, 0.7, m) * (tc === TERRAIN.mountain ? 0.6 : 1);
      if (rv >= 3) w = Math.max(w, 0.1 + 0.005 * rv);
      mata += w;
      // Stone: hills/mountains; desert rock (hamada, limestone, sandstone); slopes anywhere.
      const slopeDeg = grid.slope[c] / 4;
      let r = 0;
      if (tc === TERRAIN.hills || tc === TERRAIN.mountain) r = 1;
      else if (tc === TERRAIN.desert) r = e >= 1000 || slopeDeg >= 1.4 ? 1 : 0.55;
      else if (tc === TERRAIN.tundra) r = 0.35;
      else if (tc !== TERRAIN.marsh) r = Math.max(0.06, Math.min(0.5, slopeDeg / 2.8)); // field stone, boulders
      rocha += r;
      // Clay: rivers and marsh; some in damp plains and woods; a trace in desert wadis.
      let bw = rv >= 2 || tc === TERRAIN.marsh ? 1 : 0;
      if (tc === TERRAIN.plain || tc === TERRAIN.forest) bw += 0.3 * smooth(0.2, 0.5, m);
      else if (tc === TERRAIN.desert) bw += 0.05;
      barro += bw > 1 ? 1 : bw;
    }
  }
  const P = AREA_POTENTIAL;
  const q = (v: number) => (v <= 0 ? 0 : v >= 1 ? 255 : Math.round(v * 255));
  if (nLand === 0) {
    for (let k = 0; k < 7; k++) out[off + k] = 0;
    out[off + P.pesca] = coastal ? 255 : q(maxRiver / 12);
    return;
  }
  out[off + P.campos] = q(fert / nLand);
  out[off + P.pasto] = q(pasto / nLand);
  out[off + P.pomar] = q(pomar / nLand);
  out[off + P.pesca] = coastal ? 255 : q(maxRiver / 12);
  out[off + P.mata] = q(mata / nLand);
  // Escarpments and cut valleys (the Nile's limestone cliffs): relief across the lands means quarries.
  const relief = Math.max(0, Math.min(1, (maxE - minE - 150) / 700));
  out[off + P.rocha] = q(Math.max(rocha / nLand, 0.8 * relief));
  out[off + P.barro] = q(barro / nLand);
}
