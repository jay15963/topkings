/**
 * Deterministic tree scatter (vegetation owner). The world is covered by a hierarchy of square
 * cell grids: level L has 256·2^L cells around the world (cell = W/256/2^L km). Every cell may hold
 * one tree at a hashed point; whether it does, and which species, comes from the real climate
 * (Köppen class, moisture, temperature), elevation, slope, ice and water — never Math.random().
 * Cells are generated in 16×16 tiles, lazily, cached with LRU eviction.
 * No three.js / window at module top level.
 */
import { HALF_W, W, Z_NORTH, Z_SOUTH, project, unproject, type LonLat, type WorldAssets, type ClimateSample } from "../core/contract";
import { lumeFootprintKm } from "../lume/glsl";
import { TYPE_INDEX } from "../lume/monuments";
import { hash2s, worldNoise } from "../core/noise";
import { SPECIES_COUNT, Sp } from "./species";
import { RiverIndex, riverRankLimitKm } from "./rivers";

/** Cells around the world at level 0 (cell ≈ 156 km). */
export const BASE_CELLS = 256;
export const BASE_CELL_KM = W / BASE_CELLS;
export const TILE = 16;
export const MAX_LEVEL = 13;
/** Floats per instance: x, z, cellKm, birth | rnd, size, tMean, tAmp | lat, moist, fx, hKm */
export const STRIDE = 12;

const SEED = 0x7e6e7a;

export interface Tile {
  key: number;
  level: number;
  tx: number;
  ty: number;
  /** per species packed instances (STRIDE floats each), canonical x in [−W/2, W/2) */
  data: Float32Array[];
  counts: Int32Array;
  total: number;
  /** mean raw elevation of the trees (km), for the CPU zoom-level estimate */
  meanHKm: number;
  birth: number;
  lastUsed: number;
}

/** Species pick table entry: [species, weight]. */
type Mix = [number, number][];

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const smooth = (a: number, b: number, v: number) => {
  const t = clamp01((v - a) / (b - a));
  return t * t * (3 - 2 * t);
};

function pick(mix: Mix, r: number): number {
  let tot = 0;
  for (const [, w] of mix) tot += w;
  let acc = 0;
  const t = r * tot;
  for (const [s, w] of mix) {
    acc += w;
    if (t < acc) return s;
  }
  return mix[mix.length - 1][0];
}

export interface Biome {
  density: number;
  mix: Mix;
  /** >0 Ermo darkness, <0 savanna dryness */
  fx: number;
}

/** A Nascente monument's ground footprint (scene km): no tree may stand on it. */
interface Keepout {
  x: number;
  z: number;
  /** clearance radius, km */
  r: number;
}

/** Monument footprints (fixed world km, same table as the lume renderer) plus a thin clearing ring. */
function buildKeepouts(world: WorldAssets): Keepout[] {
  const out: Keepout[] = [];
  for (const n of world.nascentes ?? []) {
    if (!Number.isFinite(n.lon) || !Number.isFinite(n.lat)) continue;
    const ti = TYPE_INDEX[n.type];
    if (ti === undefined) continue;
    const p = project(n.lon, n.lat);
    out.push({ x: p.x, z: p.z, r: 0.5 * lumeFootprintKm(ti) * 1.12 + 1.5 });
  }
  return out;
}

const tmpBiome: Biome = { density: 0, mix: [], fx: 0 };

/**
 * Climate → forest density and species mix. Mirrors the terrain's painted canopy (forestD):
 * moist, not too cold, below ~3.5 km; patchy in temperate zones; dense and dark in the Ermos.
 */
export function biomeAt(k: number, c: ClimateSample, hKm: number, coastKm: number, patch: number, out: Biome = tmpBiome): Biome {
  const T = c.tempC;
  const m = c.moisture;
  const lush = smooth(0.5, 0.92, m);
  let d = 0;
  let mix: Mix;
  let fx = 0;
  const coastal = smooth(60, 8, coastKm);
  if (k === 1 || k === 2) {
    // tropical rainforest / monsoon — Ermos where wettest
    const ermo = k === 1 ? smooth(0.8, 0.95, m) : smooth(0.88, 0.98, m) * 0.6;
    d = 0.78 + 0.22 * ermo;
    fx = ermo;
    mix = [[Sp.Mega, 0.42 + 0.3 * ermo], [Sp.Broadleaf, 0.4], [Sp.Palm, 0.1 + 0.9 * coastal]];
  } else if (k === 3) {
    d = 0.18 + 0.42 * smooth(0.3, 0.75, m);
    fx = -1;
    mix = [[Sp.Acacia, 0.55], [Sp.Broadleaf, 0.18 * lush + 0.05], [Sp.Palm, 0.06 + 0.6 * coastal], [Sp.Shrub, 0.2]];
  } else if (k === 4) {
    d = 0.035 + 0.1 * smooth(0.05, 0.3, m);
    fx = -0.5;
    mix = [[Sp.Cactus, 0.5], [Sp.Shrub, 0.35], [Sp.Palm, 0.15 + 0.8 * coastal]];
  } else if (k === 5) {
    d = 0.04 + 0.08 * smooth(0.05, 0.3, m);
    mix = [[Sp.Shrub, 0.7], [Sp.Tuft, 0.3]];
  } else if (k === 6) {
    d = 0.1 + 0.18 * smooth(0.2, 0.5, m);
    fx = -0.8;
    mix = [[Sp.Acacia, 0.45], [Sp.Shrub, 0.4], [Sp.Cactus, 0.12]];
  } else if (k === 7) {
    d = 0.08 + 0.14 * smooth(0.2, 0.5, m);
    mix = [[Sp.Shrub, 0.55], [Sp.Conifer, 0.2], [Sp.Tuft, 0.25]];
  } else if (k >= 8 && k <= 10) {
    // Mediterranean: cypresses, stone pines, maquis
    d = 0.22 + 0.3 * smooth(0.3, 0.7, m);
    mix = [[Sp.Cypress, 0.26], [Sp.StonePine, 0.3], [Sp.Shrub, 0.3], [Sp.Broadleaf, 0.14]];
  } else if (k >= 11 && k <= 13) {
    d = 0.4 + 0.35 * lush;
    mix = [[Sp.Broadleaf, 0.6], [Sp.Conifer, 0.2 + (k === 13 ? 0.3 : 0)], [Sp.Palm, k === 11 ? 0.06 + 0.4 * coastal : 0], [Sp.Mega, k === 11 ? 0.12 : 0]];
  } else if (k === 14) {
    d = 0.45 + 0.35 * lush;
    mix = [[Sp.Broadleaf, 0.68], [Sp.Conifer, 0.2], [Sp.Palm, 0.05 * coastal + (T > 17 ? 0.06 : 0)], [Sp.StonePine, 0.06]];
  } else if (k === 15 || k === 16) {
    d = 0.42 + 0.35 * lush;
    mix = [[Sp.Broadleaf, 0.58], [Sp.Conifer, 0.26 + (k === 16 ? 0.3 : 0)], [Sp.Birch, 0.16]];
  } else if (k === 17 || k === 18 || k === 21 || k === 22 || k === 25 || k === 26) {
    d = 0.5 + 0.35 * smooth(0.35, 0.8, m);
    mix = [[Sp.Broadleaf, 0.42], [Sp.Conifer, 0.38], [Sp.Birch, 0.2]];
  } else if (k === 19 || k === 20 || k === 23 || k === 24 || k === 27 || k === 28) {
    // taiga — Ermo when wet and cold
    const ermo = smooth(0.6, 0.85, m) * smooth(-1, -7, T);
    d = 0.66 + 0.34 * ermo;
    fx = ermo;
    mix = [[Sp.Conifer, 0.8], [Sp.Birch, 0.2 - 0.12 * ermo]];
  } else if (k === 29) {
    d = 0.24;
    mix = [[Sp.Tuft, 0.78], [Sp.Shrub, 0.12], [Sp.Conifer, 0.1 * smooth(-12, -4, T)]];
  } else {
    d = 0;
    mix = [];
  }
  if (mix.length) {
    // generic limits (same spirit as the terrain's forestD)
    const forestLike = k <= 3 || (k >= 11 && k <= 28);
    if (forestLike) {
      d *= 0.35 + 0.65 * smooth(0.12, 0.55, m);
      // temperate patchwork: woods among meadows (not in the Ermos)
      if (k >= 11 && k <= 26) d *= smooth(0.3, 0.62, patch + lush * 0.25);
    } else if (k >= 8 && k <= 10) {
      d *= smooth(0.25, 0.6, patch + 0.1);
    }
    if (k !== 29) {
      d *= smooth(-10, -4, T); // far north: only tundra
      d *= smooth(4.4, 3.0, hKm); // treeline
      // uplands turn to conifers
      const alp = smooth(1.6, 2.8, hKm) + smooth(4, -2, T) * (k >= 11 ? 0.6 : 0);
      if (alp > 0.05 && k !== 4 && k !== 5) mix = mix.concat([[Sp.Conifer, 1.4 * alp]]);
      if (hKm > 3.3) mix = mix.concat([[Sp.Tuft, 2 * smooth(3.3, 4.2, hKm)]]);
    } else {
      d *= smooth(5.2, 4.0, hKm);
    }
  }
  out.density = d;
  out.mix = mix;
  out.fx = fx;
  return out;
}

export class TileCache {
  private tiles = new Map<number, Tile>();
  private ll: LonLat = { lon: 0, lat: 0 };
  private cs: ClimateSample = { tempC: 0, moisture: 0, ampC: 0 };
  private scratch: number[][] = Array.from({ length: SPECIES_COUNT }, () => []);
  private biome: Biome = { density: 0, mix: [], fx: 0 };
  private rivers: RiverIndex | null = null;
  private keepouts: Keepout[] | null = null;
  /** Species height multipliers (from SpeciesDef). */
  constructor(
    private world: WorldAssets,
    private heightMul: number[],
    private capacity = 1600,
  ) {}

  /** Build the river index and monument keep-outs now (load time) instead of inside the first tile. */
  prepare(): void {
    if (!this.rivers) this.rivers = new RiverIndex(this.world.rivers ?? []);
    if (!this.keepouts) this.keepouts = buildKeepouts(this.world);
  }

  static key(level: number, tx: number, ty: number): number {
    // ty in [−2^12, 2^12), tx < 2^17, level < 16
    return (level * 131072 + tx) * 16384 + (ty + 8192);
  }

  get(key: number): Tile | undefined {
    return this.tiles.get(key);
  }

  get size(): number {
    return this.tiles.size;
  }

  /** Generate one tile (tx wrapped into [0, tilesAround)). */
  generate(level: number, tx: number, ty: number, now: number, frame: number): Tile {
    const key = TileCache.key(level, tx, ty);
    const cellKm = BASE_CELL_KM / 2 ** level;
    const scratch = this.scratch;
    for (const s of scratch) s.length = 0;
    const w = this.world;
    const ll = this.ll;
    const cs = this.cs;
    const seed = SEED + level * 1013;
    let hSum = 0;
    let n = 0;
    const tex = 360 / 4096;
    if (!this.rivers) this.rivers = new RiverIndex(w.rivers ?? []);
    const rivers = this.rivers;
    if (!this.keepouts) this.keepouts = buildKeepouts(w);
    // monuments touching this tile (x wraps around the world)
    const tx0 = -HALF_W + tx * TILE * cellKm;
    const tz0 = ty * TILE * cellKm;
    const tSpan = TILE * cellKm;
    const near: Keepout[] = [];
    for (const k of this.keepouts) {
      let kx = k.x;
      const cx0 = tx0 + tSpan / 2;
      if (kx - cx0 > HALF_W) kx -= W;
      else if (cx0 - kx > HALF_W) kx += W;
      if (kx + k.r < tx0 || kx - k.r > tx0 + tSpan || k.z + k.r < tz0 || k.z - k.r > tz0 + tSpan) continue;
      near.push({ x: kx, z: k.z, r: k.r });
    }
    // River corridors: rivers visible while this level is on screen (the level lives from roughly
    // 20·cell to 120·cell km of view width) keep a clearance ~ a crown's reach, so ribbons stay readable.
    let maxRank = -1;
    while (maxRank < 11 && riverRankLimitKm(maxRank + 1) > 20 * cellKm) maxRank++;
    const riverClear = Math.min(0.62 * cellKm, 30);
    // lake / sea shores keep a strip of open ground of the same order
    const shoreClear = Math.max(0.6, Math.min(0.7 * cellKm, 34));
    for (let j = 0; j < TILE; j++) {
      const cy = ty * TILE + j;
      for (let i = 0; i < TILE; i++) {
        const cx = tx * TILE + i;
        const rDens = hash2s(cx, cy, seed);
        if (rDens > 0.995) continue;
        const fxr = 0.12 + 0.76 * hash2s(cx, cy, seed + 1);
        const fzr = 0.12 + 0.76 * hash2s(cx, cy, seed + 2);
        const x = -HALF_W + (cx + fxr) * cellKm;
        const z = (cy + fzr) * cellKm;
        if (z < Z_NORTH + 50 || z > Z_SOUTH - 50) continue;
        let onMonument = false;
        for (const k of near) {
          const ddx = x - k.x, ddz = z - k.z;
          if (ddx * ddx + ddz * ddz < k.r * k.r) {
            onMonument = true;
            break;
          }
        }
        if (onMonument) continue;
        unproject(x, z, ll);
        // water / ice first (cheap rejections)
        const shore = w.shoreDistKm(ll.lon, ll.lat);
        if (shore < shoreClear * (0.6 + 0.5 * fzr)) continue;
        if (w.iceAt(ll.lon, ll.lat) > 0.25) continue;
        const k = w.koppenAt(ll.lon, ll.lat);
        if (k === 0 || k === 30) continue;
        if (maxRank >= 0 && rivers.near(x, z, riverClear * (0.75 + 0.5 * fxr), maxRank)) continue;
        w.climateAt(ll.lon, ll.lat, cs);
        const h = w.heightKmAt(ll.lon, ll.lat);
        const coast = w.coastDistKm(ll.lon, ll.lat);
        const patch =
          0.45 * worldNoise(x, z, 0.25, 79) + 0.35 * worldNoise(x, z, 1, 83) + 0.2 * worldNoise(x, z, 4, 89);
        const b = biomeAt(k, cs, h, coast, patch, this.biome);
        if (b.density <= 0 || rDens >= b.density) continue;
        // steep rock: no trees (same slope measure as the terrain's rock mask)
        const hE = w.heightKmAt(ll.lon + tex, ll.lat);
        const hW = w.heightKmAt(ll.lon - tex, ll.lat);
        const hN = w.heightKmAt(ll.lon, ll.lat + tex / 2);
        const hS = w.heightKmAt(ll.lon, ll.lat - tex / 2);
        const dx = 6371 * (tex * Math.PI / 180) * 2 * Math.cos((ll.lat * Math.PI) / 180);
        const dz = 6371 * ((tex / 2) * Math.PI / 180) * 2;
        const gx = ((hE - hW) * 9) / Math.max(dx, 1);
        const gz = ((hN - hS) * 9) / dz;
        const slope = 1 - 1 / Math.sqrt(1 + gx * gx + gz * gz);
        if (slope > 0.4 + 0.15 * hash2s(cx, cy, seed + 5)) continue;
        const rnd = hash2s(cx, cy, seed + 3);
        const sp = pick(b.mix, hash2s(cx, cy, seed + 4));
        const sizeVar = b.fx > 0 ? 0.8 + 0.5 * rnd * rnd : 0.82 + 0.36 * hash2s(cx, cy, seed + 6);
        const arr = scratch[sp];
        arr.push(
          x, z, cellKm, now,
          rnd, sizeVar * this.heightMul[sp], cs.tempC, cs.ampC,
          ll.lat, cs.moisture, b.fx, h,
        );
        hSum += Math.max(0, h);
        n++;
      }
    }
    const data: Float32Array[] = [];
    const counts = new Int32Array(SPECIES_COUNT);
    for (let s = 0; s < SPECIES_COUNT; s++) {
      data.push(new Float32Array(scratch[s]));
      counts[s] = scratch[s].length / STRIDE;
    }
    const tile: Tile = { key, level, tx, ty, data, counts, total: n, meanHKm: n ? hSum / n : 0, birth: now, lastUsed: frame };
    this.tiles.set(key, tile);
    if (this.tiles.size > this.capacity) this.evict(frame);
    return tile;
  }

  private evict(frame: number): void {
    // drop the least-recently-used quarter (never tiles used this frame)
    const arr = [...this.tiles.values()].filter((t) => t.lastUsed < frame).sort((a, b) => a.lastUsed - b.lastUsed);
    const drop = Math.min(arr.length, Math.ceil(this.capacity / 4));
    for (let i = 0; i < drop; i++) this.tiles.delete(arr[i].key);
  }

  clear(): void {
    this.tiles.clear();
  }
}
