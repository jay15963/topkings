/**
 * Static simulation grids (docs/M1-SPEC.md §2.1–2.2). Decodes public/data/sim/grid.bin (gzip, "TKSG")
 * with DecompressionStream — same path in the Worker and in Node ≥ 18 — rasterizes Veios and
 * Nascentes, and derives terrain, entry cost, fertility, Ermos and the playable mask.
 * Pure TS, deterministic (no transcendental Math in anything that feeds the sim state).
 */
import {
  COST_ALONG_RIVER,
  COST_ALONG_VEIO,
  SIM_CELL_KM_Y,
  SIM_CELLS,
  SIM_H,
  SIM_LAT_NORTH,
  SIM_LAT_SOUTH,
  SIM_W,
  TERRAIN,
  TERRAIN_COST,
  type SimGrid,
  type TerrainClass,
} from "../types";
import { clamp, cosDeg, ramp } from "./math";

/** Where the worker / harness reads data from (browser: fetch under basePath; Node: fs under public/). */
export interface SimDataSource {
  /** Path relative to public/, e.g. "data/sim/grid.bin". */
  bytes(path: string): Promise<ArrayBuffer>;
  json<T>(path: string): Promise<T>;
}

export const SIM_GRID_PATH = "data/sim/grid.bin";

/** Fertility weights (GDD §4: climate × river proximity × coast × (1 − slope)). Tunable. */
export const FERTILITY_WEIGHTS = {
  /** Temperature suitability: 0 at tMin, 1 on [tLo, tHi], falls to tHotFloor at tHot. */
  tMin: -4,
  tLo: 10,
  tHi: 24,
  tHot: 32,
  tHotFloor: 0.5,
  /** Moisture suitability (0..1): ramps from mDry to mLo, flat to mHi, wet floor at 1. */
  mDry: 0.08,
  mLo: 0.45,
  mHi: 0.8,
  mWetFloor: 0.72,
  /** River proximity: base share without a river, weight by distance ring (0, 1, 2 cells). */
  riverBase: 0.62,
  riverRing: [1, 0.55, 0.25] as readonly number[],
  /**
   * Flood-plain boost on great rivers (level ≥ floodLevel) even in deserts (Nile, Tigris–Euphrates,
   * Indus valleys): the river cell gets floodMax × strength, its 8 neighbours floodRing × that, where
   * strength ramps from floodLo at floodLevel to 1 at floodLevel + floodRamp. Such river cells are
   * also classed plain (not desert) and never belong to an Ermo: the great valleys are cradles.
   */
  floodLevel: 8,
  floodMax: 0.9,
  floodLo: 0.72,
  floodRamp: 2,
  floodRing: 0.68,
  /** Coast: bonus near the sea, malus deep inland. */
  coastNear: 1.08,
  coastFar: 0.9,
  coastFarKm: 150,
  /** Slope: fertility × (1 − min(slopeMax, slopeDeg / slopeDegFull)). */
  slopeDegFull: 7,
  slopeMax: 0.85,
  /** Altitude malus above altLo m, floor altFloor. */
  altLo: 2500,
  altSpan: 2000,
  altFloor: 0.2,
} as const;

/** Terrain classification thresholds. */
export const TERRAIN_RULES = {
  mountainElev: 2300,
  mountainSlopeDeg: 3.0,
  hillsElev: 1000,
  hillsSlopeDeg: 1.4,
  desertMoist: 0.16,
  forestMoist: 0.7,
  marshElev: 90,
  marshMoist: 0.8,
  marshRiver: 5,
  tundraTemp: -6,
  /** River level from which the along-river discount applies. */
  riverDiscount: 6,
  /** Veio strength (0..255) from which the along-Veio discount applies. */
  veioDiscount: 64,
} as const;

/** The four Ermos of GDD §8 (ids in SimGrid.ermo). sim-society names them and places Rascunhos. */
export const ERMO_REGIONS: readonly { id: number; key: string; label: string }[] = [
  { id: 1, key: "amazonia", label: "Amazônia" },
  { id: 2, key: "congo", label: "Congo" },
  { id: 3, key: "taiga", label: "Taiga" },
  { id: 4, key: "saaraVerde", label: "Saara Verde" },
];

interface Channel {
  name: string;
  type: number;
  offset: number;
}

async function gunzip(buf: ArrayBuffer): Promise<ArrayBuffer> {
  const stream = new Blob([buf]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Response(stream).arrayBuffer();
}

function parsePack(ab: ArrayBuffer): { dv: DataView; channels: Map<string, Channel> } {
  const dv = new DataView(ab);
  const magic = String.fromCharCode(dv.getUint8(0), dv.getUint8(1), dv.getUint8(2), dv.getUint8(3));
  if (magic !== "TKSG") throw new Error(`sim: grid.bin bad magic "${magic}"`);
  const version = dv.getUint16(4, true);
  const w = dv.getUint16(6, true);
  const h = dv.getUint16(8, true);
  const n = dv.getUint16(10, true);
  if (version !== 1 || w !== SIM_W || h !== SIM_H) throw new Error(`sim: grid.bin v${version} ${w}×${h} unsupported`);
  const channels = new Map<string, Channel>();
  let offset = 12 + n * 9;
  for (let k = 0; k < n; k++) {
    let name = "";
    for (let i = 0; i < 8; i++) {
      const c = dv.getUint8(12 + k * 9 + i);
      if (c) name += String.fromCharCode(c);
    }
    const type = dv.getUint8(12 + k * 9 + 8);
    channels.set(name, { name, type, offset });
    offset += SIM_CELLS * (type === 2 ? 2 : 1);
  }
  if (offset > ab.byteLength) throw new Error("sim: grid.bin truncated");
  return { dv, channels };
}

function readU8(ab: ArrayBuffer, ch: Channel | undefined): Uint8Array {
  if (!ch) throw new Error("sim: grid.bin missing channel");
  return new Uint8Array(ab.slice(ch.offset, ch.offset + SIM_CELLS));
}
function readI8(ab: ArrayBuffer, ch: Channel | undefined): Int8Array {
  if (!ch) throw new Error("sim: grid.bin missing channel");
  return new Int8Array(ab.slice(ch.offset, ch.offset + SIM_CELLS));
}
function readI16(dv: DataView, ch: Channel | undefined): Int16Array {
  if (!ch) throw new Error("sim: grid.bin missing channel");
  const out = new Int16Array(SIM_CELLS);
  for (let i = 0; i < SIM_CELLS; i++) out[i] = dv.getInt16(ch.offset + i * 2, true);
  return out;
}

function cellOf(lon: number, lat: number): number {
  let x = Math.floor(((lon + 180) / 360) * SIM_W) % SIM_W;
  if (x < 0) x += SIM_W;
  const y = Math.min(SIM_H - 1, Math.max(0, Math.floor(((90 - lat) / 180) * SIM_H)));
  return y * SIM_W + x;
}

/** Shared 8-neighbourhood with E–W wrap (none past the poles). */
export function neighbours8(cell: number, out: Int32Array): number {
  const x = cell % SIM_W;
  const y = (cell - x) / SIM_W;
  const xl = x === 0 ? SIM_W - 1 : x - 1;
  const xr = x === SIM_W - 1 ? 0 : x + 1;
  let n = 0;
  if (y > 0) {
    const r = (y - 1) * SIM_W;
    out[n++] = r + xl;
    out[n++] = r + x;
    out[n++] = r + xr;
  }
  const r0 = y * SIM_W;
  out[n++] = r0 + xl;
  out[n++] = r0 + xr;
  if (y < SIM_H - 1) {
    const r = (y + 1) * SIM_W;
    out[n++] = r + xl;
    out[n++] = r + x;
    out[n++] = r + xr;
  }
  return n;
}

/** East–west km of a cell per row (deterministic cos). */
export function makeCellKmX(): Float32Array {
  const out = new Float32Array(SIM_H);
  for (let y = 0; y < SIM_H; y++) out[y] = SIM_CELL_KM_Y * cosDeg(90 - ((y + 0.5) * 180) / SIM_H);
  return out;
}

type VeioJson = { a: number; b: number; strength: number; points: [number, number][] }[];
type NascenteJson = { id: number; type: string; lon: number; lat: number; power: number }[];

/** Build the static grids (decode grid.bin, rasterize Veios, derive cost/fertility/Ermos). */
export async function loadSimGrid(source: SimDataSource): Promise<SimGrid> {
  const [packGz, veios, nascentes] = await Promise.all([
    source.bytes(SIM_GRID_PATH),
    source.json<VeioJson>("data/veios.json"),
    source.json<NascenteJson>("data/nascentes.json"),
  ]);
  const ab = await gunzip(packGz);
  const { dv, channels } = parsePack(ab);
  const land = readU8(ab, channels.get("land"));
  const elevM = readI16(dv, channels.get("elev"));
  const slope = readU8(ab, channels.get("slope"));
  const koppen = readU8(ab, channels.get("koppen"));
  const tempC = readI8(ab, channels.get("temp"));
  const moisture = readU8(ab, channels.get("moist"));
  const river = readU8(ab, channels.get("river"));
  const coastKm = readI16(dv, channels.get("coast"));
  const ice = readU8(ab, channels.get("ice"));
  return deriveGrid({ land, elevM, slope, koppen, tempC, moisture, river, coastKm, ice }, veios, nascentes);
}

interface BaseChannels {
  land: Uint8Array;
  elevM: Int16Array;
  slope: Uint8Array;
  koppen: Uint8Array;
  tempC: Int8Array;
  moisture: Uint8Array;
  river: Uint8Array;
  coastKm: Int16Array;
  ice: Uint8Array;
}

function deriveGrid(b: BaseChannels, veios: VeioJson, nascentesJson: NascenteJson): SimGrid {
  const { land, elevM, slope, koppen, tempC, moisture, river, coastKm, ice } = b;
  const cellKmX = makeCellKmX();
  const N = SIM_CELLS;
  const R = TERRAIN_RULES;

  // Veios: 1-cell strokes, strength 0..255 (max over overlapping Veios). Lons are unwrapped.
  const veio = new Uint8Array(N);
  const step = 360 / SIM_W / 3;
  for (const v of veios) {
    const s = clamp(Math.floor(v.strength * 255 + 0.5), 1, 255);
    const p = v.points;
    for (let k = 0; k + 1 < p.length; k++) {
      const x0 = p[k][0];
      const y0 = p[k][1];
      const x1 = p[k + 1][0];
      const y1 = p[k + 1][1];
      const dx = Math.abs(x1 - x0);
      const dy = Math.abs(y1 - y0);
      const n = Math.max(1, Math.ceil((dx > dy ? dx : dy) / step));
      for (let t = 0; t <= n; t++) {
        const c = cellOf(x0 + ((x1 - x0) * t) / n, y0 + ((y1 - y0) * t) / n);
        if (veio[c] < s) veio[c] = s;
      }
    }
  }

  const nascentes = nascentesJson.map((n) => ({ id: n.id, type: n.type, lon: n.lon, lat: n.lat, power: n.power }));
  const nascenteCell = new Int32Array(nascentes.length);
  for (let i = 0; i < nascentes.length; i++) nascenteCell[i] = cellOf(nascentes[i].lon, nascentes[i].lat);

  const terrain = new Uint8Array(N);
  const playable = new Uint8Array(N);
  const cost = new Uint8Array(N);
  const ermo = new Uint8Array(N);
  const fertility = new Float32Array(N);
  const yNorth = Math.floor(((90 - SIM_LAT_NORTH) / 180) * SIM_H);
  const ySouth = Math.ceil(((90 - SIM_LAT_SOUTH) / 180) * SIM_H);

  // River proximity (0..1) within 2 rings, weighted by river size.
  const riverNear = new Float32Array(N);
  const ring = FERTILITY_WEIGHTS.riverRing;
  for (let y = 0; y < SIM_H; y++) {
    for (let x = 0; x < SIM_W; x++) {
      const lv = river[y * SIM_W + x];
      if (!lv) continue;
      const size = 0.35 + (0.65 * lv) / 12;
      for (let dy = -2; dy <= 2; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= SIM_H) continue;
        for (let dx = -2; dx <= 2; dx++) {
          const d = Math.max(Math.abs(dx), Math.abs(dy));
          const v = size * ring[d];
          const c = yy * SIM_W + ((x + dx + SIM_W) % SIM_W);
          if (riverNear[c] < v) riverNear[c] = v;
        }
      }
    }
  }

  const F = FERTILITY_WEIGHTS;
  // Flood-plain strength (0..1) of great rivers: the river cell and, weaker, its 8 neighbours.
  const flood = new Float32Array(N);
  for (let y = 1; y < SIM_H - 1; y++) {
    for (let x = 0; x < SIM_W; x++) {
      const lv = river[y * SIM_W + x];
      if (lv < F.floodLevel) continue;
      const s = Math.min(1, F.floodLo + ((1 - F.floodLo) * (lv - F.floodLevel)) / F.floodRamp);
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const c = (y + dy) * SIM_W + ((x + dx + SIM_W) % SIM_W);
          const v = dx || dy ? s * F.floodRing : s;
          if (flood[c] < v) flood[c] = v;
        }
      }
    }
  }
  for (let y = 0; y < SIM_H; y++) {
    const lat = 90 - ((y + 0.5) * 180) / SIM_H;
    for (let x = 0; x < SIM_W; x++) {
      const c = y * SIM_W + x;
      const kp = koppen[c];
      const t = tempC[c];
      const m = moisture[c] / 255;
      const sDeg = slope[c] / 4;
      const e = elevM[c];
      let tc: TerrainClass;
      if (land[c] < 128) tc = coastKm[c] > 10 ? TERRAIN.lake : TERRAIN.sea;
      else if (ice[c] >= 128 || kp === 30) tc = TERRAIN.glacier;
      else if (e >= R.mountainElev || sDeg >= R.mountainSlopeDeg) tc = TERRAIN.mountain;
      else if (kp === 29 || t <= R.tundraTemp) tc = TERRAIN.tundra;
      else if ((kp === 4 || kp === 5 || m < R.desertMoist) && river[c] < F.floodLevel) tc = TERRAIN.desert;
      else if (e >= R.hillsElev || sDeg >= R.hillsSlopeDeg) tc = TERRAIN.hills;
      else if (e < R.marshElev && m >= R.marshMoist && river[c] >= R.marshRiver) tc = TERRAIN.marsh;
      else if (m >= R.forestMoist) tc = TERRAIN.forest;
      else tc = TERRAIN.plain;
      terrain[c] = tc;
      const play = y >= yNorth && y < ySouth && land[c] >= 128 && tc !== TERRAIN.glacier ? 1 : 0;
      playable[c] = play;

      if (!play) {
        cost[c] = 255;
        continue;
      }
      let k = TERRAIN_COST[tc];
      if (river[c] >= R.riverDiscount) k *= COST_ALONG_RIVER;
      if (veio[c] >= R.veioDiscount) k *= COST_ALONG_VEIO;
      cost[c] = clamp(Math.floor(k + 0.5), 1, 254);

      // Fertility.
      let tS: number;
      if (t <= F.tMin) tS = 0;
      else if (t < F.tLo) tS = (t - F.tMin) / (F.tLo - F.tMin);
      else if (t <= F.tHi) tS = 1;
      else tS = 1 - (1 - F.tHotFloor) * ramp(F.tHi, F.tHot, t);
      let mS: number;
      if (m < F.mDry) mS = 0.02;
      else if (m < F.mLo) mS = 0.02 + 0.98 * ((m - F.mDry) / (F.mLo - F.mDry));
      else if (m <= F.mHi) mS = 1;
      else mS = 1 - (1 - F.mWetFloor) * ramp(F.mHi, 1, m);
      const clim = tS * mS;
      let fert = clim * (F.riverBase + (1 - F.riverBase) * riverNear[c]);
      if (flood[c] > 0 && tS > 0.5) {
        const boost = F.floodMax * tS * flood[c];
        if (boost > fert) fert = boost;
      }
      const ck = coastKm[c];
      fert *= ck <= 0 ? F.coastNear : F.coastNear + (F.coastFar - F.coastNear) * ramp(0, F.coastFarKm, ck);
      fert *= 1 - Math.min(F.slopeMax, sDeg / F.slopeDegFull);
      if (e > F.altLo) fert *= Math.max(F.altFloor, 1 - (e - F.altLo) / F.altSpan);
      if (ice[c] > 64) fert *= 1 - ice[c] / 255;
      fertility[c] = clamp(fert, 0, 1);

      // Ermos (GDD §8): the wildest regions.
      let er = 0;
      if (flood[c] > 0) er = 0;
      else if ((kp === 1 || kp === 2) && x >= lonCol(-78) && x <= lonCol(-46) && lat >= -14 && lat <= 5 && e < 500) er = 1;
      else if ((kp === 1 || kp === 2) && x >= lonCol(10) && x <= lonCol(30) && lat >= -6 && lat <= 5) er = 2;
      else if ((kp === 23 || kp === 24 || kp === 27 || kp === 28) && x >= lonCol(60) && x <= lonCol(140) && lat >= 55 && lat <= 68) er = 3;
      // The desert Ermo spares a 2-cell band (Chebyshev) along rivers of level 4+: the sim raster
      // runs 1-2 cells off the drawn (smoothed) river, and its banks must stay foundable.
      else if (kp === 4 && x >= lonCol(-12) && x <= lonCol(32) && lat >= 16 && lat <= 29 && !riverWithin(river, c, 2, 4)) er = 4;
      ermo[c] = er;
    }
  }

  return {
    w: SIM_W,
    h: SIM_H,
    cellKmX,
    cellKmY: SIM_CELL_KM_Y,
    land,
    elevM,
    slope,
    terrain,
    koppen,
    tempC,
    moisture,
    river,
    coastKm,
    ice,
    playable,
    cost,
    veio,
    ermo,
    fertility,
    nascentes,
    nascenteCell,
    neighbours: neighbours8,
    distKm: (a, b) => cellDistKm(cellKmX, a, b),
  };
}

function lonCol(lon: number): number {
  return Math.floor(((lon + 180) / 360) * SIM_W);
}

/** Equirectangular local distance between two cell centres, km (E–W wrap; mean-row scale). */
export function cellDistKm(cellKmX: Float32Array, a: number, b: number): number {
  const ax = a % SIM_W;
  const ay = (a - ax) / SIM_W;
  const bx = b % SIM_W;
  const by = (b - bx) / SIM_W;
  let dx = Math.abs(ax - bx);
  if (dx > SIM_W / 2) dx = SIM_W - dx;
  const dy = ay - by;
  const kx = (cellKmX[ay] + cellKmX[by]) * 0.5;
  const ex = dx * kx;
  const ey = dy * SIM_CELL_KM_Y;
  return Math.sqrt(ex * ex + ey * ey);
}

/** True when cell `c` or a cell within `r` cells of it (Chebyshev, x wraps) carries a river of level >= `minLevel`. */
export function riverWithin(river: Uint8Array, c: number, r: number, minLevel: number): boolean {
  const x = c % SIM_W;
  const y = (c - x) / SIM_W;
  for (let dy = -r; dy <= r; dy++) {
    const yy = y + dy;
    if (yy < 0 || yy >= SIM_H) continue;
    for (let dx = -r; dx <= r; dx++) if (river[yy * SIM_W + ((x + dx + SIM_W) % SIM_W)] >= minLevel) return true;
  }
  return false;
}
