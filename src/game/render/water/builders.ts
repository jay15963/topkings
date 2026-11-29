/**
 * CPU geometry/texture builders for the water layer (run once at layer creation; deterministic).
 * - River ribbons, bucketed into spatial tiles × rank groups so the view culls them cheaply.
 * - Lakes: connected components of the lake mask → flat quads at each lake's shore level.
 * - Lume field: an equirectangular proximity texture around Nascentes and Veios (night gold on water).
 */
import * as THREE from "three";
import type { River, WorldAssets } from "../core/contract";
import { project } from "../core/contract";

/** JS mirror of GLSL riverRankLimit (visible width km above which a rank is hidden). */
export function riverRankLimit(rank: number): number {
  return 64000 * Math.pow(0.62, rank);
}

export interface RiverTile {
  geo: THREE.BufferGeometry;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  /** Smallest rank in the tile (largest river): the tile is drawn while widthKm < riverRankLimit(minRank). */
  minRank: number;
}

class Acc {
  pos: number[] = [];
  miter: number[] = [];
  info: number[] = [];
  idx: number[] = [];
  n = 0;
  minX = Infinity;
  maxX = -Infinity;
  minZ = Infinity;
  maxZ = -Infinity;
  minRank = 99;
}

const RANK_GROUP = (r: number) => (r <= 4 ? 0 : r <= 7 ? 1 : 2);

/**
 * Build ribbon tiles. binLonDeg/binLatDeg ≤ 0 → a single tile for everything (coarse set).
 */
export function buildRiverTiles(rivers: River[], binLonDeg: number, binLatDeg: number): RiverTile[] {
  const tiles = new Map<string, Acc>();
  const xs: number[] = [];
  const zs: number[] = [];
  for (const r of rivers) {
    if (r.lake || r.points.length < 2) continue;
    xs.length = 0;
    zs.length = 0;
    let minLon = Infinity;
    let maxLon = -Infinity;
    let minLat = Infinity;
    let maxLat = -Infinity;
    for (const [lon, lat] of r.points) {
      const p = project(lon, lat);
      const k = xs.length;
      if (k > 0 && Math.hypot(p.x - xs[k - 1], p.z - zs[k - 1]) < 1e-3) continue;
      xs.push(p.x);
      zs.push(p.z);
      minLon = Math.min(minLon, lon);
      maxLon = Math.max(maxLon, lon);
      minLat = Math.min(minLat, lat);
      maxLat = Math.max(maxLat, lat);
    }
    const n = xs.length;
    if (n < 2) continue;
    const key =
      binLonDeg > 0
        ? `${Math.floor((0.5 * (minLon + maxLon) + 180) / binLonDeg)}:${Math.floor((0.5 * (minLat + maxLat) + 90) / binLatDeg)}:${RANK_GROUP(r.rank)}`
        : "all";
    let t = tiles.get(key);
    if (!t) {
      t = new Acc();
      tiles.set(key, t);
    }
    // cumulative length
    let total = 0;
    const along = new Array<number>(n);
    along[0] = 0;
    for (let i = 1; i < n; i++) {
      total += Math.hypot(xs[i] - xs[i - 1], zs[i] - zs[i - 1]);
      along[i] = total;
    }
    const base = t.n;
    for (let i = 0; i < n; i++) {
      // segment perpendiculars around the point
      const i0 = Math.max(0, i - 1);
      const i1 = Math.min(n - 1, i + 1);
      let ax = 0;
      let az = 0;
      let px = 0;
      let pz = 0;
      if (i > 0) {
        const dx = xs[i] - xs[i0];
        const dz = zs[i] - zs[i0];
        const l = Math.hypot(dx, dz) || 1;
        ax = -dz / l;
        az = dx / l;
      }
      if (i < n - 1) {
        const dx = xs[i1] - xs[i];
        const dz = zs[i1] - zs[i];
        const l = Math.hypot(dx, dz) || 1;
        px = -dz / l;
        pz = dx / l;
      }
      if (i === 0) {
        ax = px;
        az = pz;
      }
      if (i === n - 1) {
        px = ax;
        pz = az;
      }
      let mx = ax + px;
      let mz = az + pz;
      const ml = Math.hypot(mx, mz);
      if (ml < 1e-6) {
        mx = px;
        mz = pz;
      } else {
        mx /= ml;
        mz /= ml;
      }
      const scale = 1 / Math.max(0.55, mx * px + mz * pz);
      for (const side of [-1, 1]) {
        t.pos.push(xs[i], 0, zs[i]);
        t.miter.push(mx * scale, mz * scale, side, along[i]);
        t.info.push(r.width, r.rank, total);
      }
      t.minX = Math.min(t.minX, xs[i]);
      t.maxX = Math.max(t.maxX, xs[i]);
      t.minZ = Math.min(t.minZ, zs[i]);
      t.maxZ = Math.max(t.maxZ, zs[i]);
    }
    for (let i = 0; i < n - 1; i++) {
      const a = base + 2 * i;
      t.idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
    t.n += 2 * n;
    t.minRank = Math.min(t.minRank, r.rank);
  }
  const out: RiverTile[] = [];
  for (const t of tiles.values()) {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(t.pos, 3));
    g.setAttribute("aMiter", new THREE.Float32BufferAttribute(t.miter, 4));
    g.setAttribute("aInfo", new THREE.Float32BufferAttribute(t.info, 3));
    g.setIndex(t.n > 65535 ? new THREE.Uint32BufferAttribute(t.idx, 1) : new THREE.Uint16BufferAttribute(t.idx, 1));
    const m = 60; // km margin: ribbon width + relief lean
    out.push({ geo: g, minX: t.minX - m, maxX: t.maxX + m, minZ: t.minZ - m, maxZ: t.maxZ + m, minRank: t.minRank });
  }
  return out;
}

export interface LakeMesh {
  geo: THREE.BufferGeometry;
  count: number;
}

/** Lakes from the aux texture's G channel (2048×1024 lake coverage): one flat quad per connected lake. */
export function buildLakes(world: WorldAssets): LakeMesh | null {
  const img = world.textures.aux.image as { data: Uint8Array; width: number; height: number };
  const data = img?.data;
  if (!data) return null;
  const AW = img.width;
  const AH = img.height;
  const TH = 40; // coverage threshold (of 255)
  const label = new Int32Array(AW * AH).fill(-1);
  const stack: number[] = [];
  const pos: number[] = [];
  const lakeKm: number[] = [];
  const idx: number[] = [];
  let count = 0;
  const ring: number[] = [];
  for (let y0 = 0; y0 < AH; y0++) {
    for (let x0 = 0; x0 < AW; x0++) {
      const i0 = y0 * AW + x0;
      if (label[i0] >= 0 || data[i0 * 4 + 1] < TH) continue;
      // flood fill (4-connected, no wrap across the antimeridian)
      let bx0 = x0;
      let bx1 = x0;
      let by0 = y0;
      let by1 = y0;
      ring.length = 0;
      stack.length = 0;
      stack.push(i0);
      label[i0] = count;
      while (stack.length) {
        const i = stack.pop() as number;
        const x = i % AW;
        const y = (i - x) / AW;
        if (x < bx0) bx0 = x;
        if (x > bx1) bx1 = x;
        if (y < by0) by0 = y;
        if (y > by1) by1 = y;
        const nb = [x > 0 ? i - 1 : -1, x < AW - 1 ? i + 1 : -1, y > 0 ? i - AW : -1, y < AH - 1 ? i + AW : -1];
        for (const j of nb) {
          if (j < 0) continue;
          if (data[j * 4 + 1] >= TH) {
            if (label[j] < 0) {
              label[j] = count;
              stack.push(j);
            }
          } else if (ring.length < 4000) ring.push(j);
        }
      }
      // surface level: a low percentile of the shore ring (≈ the outlet level), shaped like the ground
      const hs: number[] = [];
      const step = Math.max(1, Math.floor(ring.length / 160));
      for (let k = 0; k < ring.length; k += step) {
        const j = ring[k];
        const x = j % AW;
        const y = (j - x) / AW;
        const lon = -180 + ((x + 0.5) * 360) / AW;
        const lat = 90 - ((y + 0.5) * 180) / AH;
        hs.push(world.groundKmAt(lon, lat, 40000));
      }
      hs.sort((a, b) => a - b);
      const surf = hs.length ? hs[Math.floor(hs.length * 0.25)] : 0.05;
      // quad over the bounding box (+1.5 texel pad)
      const lon0 = -180 + ((bx0 - 1.5) * 360) / AW;
      const lon1 = -180 + ((bx1 + 2.5) * 360) / AW;
      const lat0 = Math.min(89.9, 90 - ((by0 - 1.5) * 180) / AH);
      const lat1 = Math.max(-89.9, 90 - ((by1 + 2.5) * 180) / AH);
      const a = project(lon0, lat0);
      const b = project(lon1, lat1);
      const v = pos.length / 3;
      pos.push(a.x, 0, a.z, b.x, 0, a.z, a.x, 0, b.z, b.x, 0, b.z);
      lakeKm.push(surf, surf, surf, surf);
      idx.push(v, v + 2, v + 1, v + 1, v + 2, v + 3);
      count++;
    }
  }
  if (!count) return null;
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("aLakeKm", new THREE.Float32BufferAttribute(lakeKm, 1));
  g.setIndex(pos.length / 3 > 65535 ? new THREE.Uint32BufferAttribute(idx, 1) : new THREE.Uint16BufferAttribute(idx, 1));
  return { geo: g, count };
}

/** Lume proximity texture (R8, 1024×512 equirectangular, RepeatWrapping in u). */
export function buildLumeField(world: WorldAssets): THREE.DataTexture {
  const TW = 1024;
  const TH = 512;
  const acc = new Float32Array(TW * TH);
  const splat = (lon: number, lat: number, radiusKm: number, weight: number) => {
    const degR = (radiusKm * 2.2) / 111;
    const cosL = Math.max(0.2, Math.cos((lat * Math.PI) / 180));
    const dx = Math.ceil(((degR / cosL) * TW) / 360);
    const dy = Math.ceil((degR * TH) / 180);
    const cx = Math.floor(((lon + 180) / 360) * TW);
    const cy = Math.floor(((90 - lat) / 180) * TH);
    const inv = 1 / (radiusKm * radiusKm);
    for (let y = Math.max(0, cy - dy); y <= Math.min(TH - 1, cy + dy); y++) {
      const dLat = (90 - ((y + 0.5) * 180) / TH - lat) * 111;
      for (let xx = cx - dx; xx <= cx + dx; xx++) {
        const x = ((xx % TW) + TW) % TW;
        const dLon = (-180 + ((xx + 0.5) * 360) / TW - lon) * 111 * cosL; // xx unwrapped near the splat
        acc[y * TW + x] += weight * Math.exp(-(dLat * dLat + dLon * dLon) * inv);
      }
    }
  };
  for (const n of world.nascentes) splat(n.lon, n.lat, 220 + 380 * n.power, 0.55 + 0.45 * n.power);
  for (const v of world.veios) {
    const step = Math.max(1, Math.floor(v.points.length / 40));
    for (let i = 0; i < v.points.length; i += step) {
      const [lon, lat] = v.points[i];
      splat(lon, lat, 70, 0.22 * (0.5 + 0.5 * v.strength));
    }
  }
  const out = new Uint8Array(TW * TH);
  for (let i = 0; i < out.length; i++) out[i] = Math.round(255 * (1 - Math.exp(-acc[i] * 1.4)));
  const t = new THREE.DataTexture(out, TW, TH, THREE.RedFormat, THREE.UnsignedByteType);
  t.flipY = false;
  t.colorSpace = THREE.NoColorSpace;
  t.wrapS = THREE.RepeatWrapping;
  t.wrapT = THREE.ClampToEdgeWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearFilter;
  t.generateMipmaps = false;
  t.needsUpdate = true;
  t.name = "tLume";
  return t;
}
