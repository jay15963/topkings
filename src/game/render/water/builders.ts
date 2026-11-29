/**
 * CPU geometry/texture builders for the water layer (run once at layer creation; deterministic).
 * - River ribbons, bucketed into spatial tiles × rank groups so the view culls them cheaply.
 * - Lakes: connected components of the lake mask → flat quads at each lake's shore level.
 * - Lume field: an equirectangular proximity texture around Nascentes and Veios (night gold on water).
 */
import * as THREE from "three";
import type { River, WorldAssets } from "../core/contract";
import { project } from "../core/contract";
import { smoothRiverPath } from "./riverWidth";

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

/** Growable typed array (no giant number[] temporaries: the full set is ~800k vertices). */
class Grow<T extends Float32Array | Uint16Array | Uint32Array> {
  n = 0;
  constructor(public a: T) {}
  push(v: number): void {
    if (this.n === this.a.length) {
      const b = new (this.a.constructor as { new (n: number): T })(this.a.length * 2);
      b.set(this.a);
      this.a = b;
    }
    this.a[this.n++] = v;
  }
  view(): T {
    return this.a.subarray(0, this.n) as T;
  }
}

class Acc {
  pos = new Grow(new Float32Array(4096)); // x, z, along km (Float32)
  miter = new Grow(new Uint16Array(4096)); // half: miter x, z (scaled for joins)
  info = new Grow(new Uint16Array(8192)); // half: side ±1, weight, rank, total km
  idx = new Grow(new Uint32Array(8192));
  n = 0;
  minX = Infinity;
  maxX = -Infinity;
  minZ = Infinity;
  maxZ = -Infinity;
  minRank = 99;
}

const RANK_GROUP = (r: number) => (r <= 4 ? 0 : r <= 7 ? 1 : 2);
const half = THREE.DataUtils.toHalfFloat;

/**
 * Build ribbon tiles. binLonDeg/binLatDeg ≤ 0 → a single tile for everything (coarse set).
 * `smooth` (when given) resamples every river along a centripetal Catmull–Rom curve with the
 * (stepKm, maxSub) it returns for the river's rank (riverSmoothing), so up close a river bends instead
 * of zig-zagging.
 */
export function buildRiverTiles(
  rivers: River[],
  binLonDeg: number,
  binLatDeg: number,
  smooth?: (rank: number) => readonly [number, number],
): RiverTile[] {
  const tiles = new Map<string, Acc>();
  const rx: number[] = [];
  const rz: number[] = [];
  const sx: number[] = [];
  const sz: number[] = [];
  const along: number[] = [];
  const p = { x: 0, z: 0 };
  // Heads that continue another river (the data splits a river into pieces, e.g. at rank changes):
  // such a piece must not start with a source taper, or the river pinches to a blade there and meets
  // the previous piece's square end. Keyed by rounded lon/lat of every other river's points.
  const pkey = (q: [number, number]) => `${Math.round(q[0] * 2e3)},${Math.round(q[1] * 2e3)}`;
  const owner = new Map<string, River>();
  for (const r of rivers) {
    if (r.lake) continue;
    for (const q of r.points) if (!owner.has(pkey(q))) owner.set(pkey(q), r);
  }
  const contSet = new Set<River>();
  {
    // (ends counted separately: a head key's first owner may be the river itself)
    const ends = new Map<string, number>();
    for (const r of rivers) if (!r.lake && r.points.length) ends.set(pkey(r.points[r.points.length - 1]), (ends.get(pkey(r.points[r.points.length - 1])) ?? 0) + 1);
    for (const r of rivers) {
      if (r.lake || r.points.length < 2) continue;
      const k = pkey(r.points[0]);
      const o = owner.get(k);
      if ((o && o !== r) || (ends.get(k) ?? 0) > 0) contSet.add(r);
    }
  }
  for (const r of rivers) {
    if (r.lake || r.points.length < 2) continue;
    rx.length = 0;
    rz.length = 0;
    let minLon = Infinity;
    let maxLon = -Infinity;
    let minLat = Infinity;
    let maxLat = -Infinity;
    for (const [lon, lat] of r.points) {
      project(lon, lat, p);
      const k = rx.length;
      if (k > 0 && Math.hypot(p.x - rx[k - 1], p.z - rz[k - 1]) < 1e-3) continue;
      rx.push(p.x);
      rz.push(p.z);
      minLon = Math.min(minLon, lon);
      maxLon = Math.max(maxLon, lon);
      minLat = Math.min(minLat, lat);
      maxLat = Math.max(maxLat, lat);
    }
    if (rx.length < 2) continue;
    let xs: number[] = rx;
    let zs: number[] = rz;
    if (smooth) {
      const [stepKm, maxSub] = smooth(r.rank);
      smoothRiverPath(rx, rz, rx.length, stepKm, maxSub, sx, sz);
      xs = sx;
      zs = sz;
    }
    const n = xs.length;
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
    along.length = n;
    along[0] = 0;
    for (let i = 1; i < n; i++) {
      total += Math.hypot(xs[i] - xs[i - 1], zs[i] - zs[i - 1]);
      along[i] = total;
    }
    const hW = half(r.width);
    const hR = half(r.rank);
    // total < 0 flags a continuation piece (no source taper, keeps the swollen width) for the shader
    const hT = half(Math.min(total, 65000) * (contSet.has(r) ? -1 : 1));
    const hL = half(-1);
    const hRt = half(1);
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
      const hmx = half(mx * scale);
      const hmz = half(mz * scale);
      for (let side = 0; side < 2; side++) {
        t.pos.push(xs[i]);
        t.pos.push(zs[i]);
        t.pos.push(along[i]);
        t.miter.push(hmx);
        t.miter.push(hmz);
        t.info.push(side ? hRt : hL);
        t.info.push(hW);
        t.info.push(hR);
        t.info.push(hT);
      }
      if (xs[i] < t.minX) t.minX = xs[i];
      if (xs[i] > t.maxX) t.maxX = xs[i];
      if (zs[i] < t.minZ) t.minZ = zs[i];
      if (zs[i] > t.maxZ) t.maxZ = zs[i];
    }
    for (let i = 0; i < n - 1; i++) {
      const a = base + 2 * i;
      t.idx.push(a);
      t.idx.push(a + 1);
      t.idx.push(a + 2);
      t.idx.push(a + 1);
      t.idx.push(a + 3);
      t.idx.push(a + 2);
    }
    t.n += 2 * n;
    t.minRank = Math.min(t.minRank, r.rank);
  }
  const out: RiverTile[] = [];
  for (const t of tiles.values()) {
    const g = new THREE.BufferGeometry();
    // "position" = (x, z, along km): the shader reads it as such (frustum culling is done per tile)
    g.setAttribute("position", new THREE.BufferAttribute(t.pos.view().slice(), 3));
    g.setAttribute("aMiter", new THREE.Float16BufferAttribute(t.miter.view(), 2));
    g.setAttribute("aInfo", new THREE.Float16BufferAttribute(t.info.view(), 4));
    const iv = t.idx.view();
    g.setIndex(t.n > 65535 ? new THREE.BufferAttribute(iv.slice(), 1) : new THREE.BufferAttribute(Uint16Array.from(iv), 1));
    const m = 60; // km margin: ribbon width + relief lean
    out.push({ geo: g, minX: t.minX - m, maxX: t.maxX + m, minZ: t.minZ - m, maxZ: t.maxZ + m, minRank: t.minRank });
  }
  return out;
}

export interface LakeMesh {
  geo: THREE.BufferGeometry;
  count: number;
}

/** Ocean components at least this big (surface texels, ~70–100 km² each) are real seas. */
const SEA_MIN_TEXELS = 3000;
/** A smaller ocean component within this many texels of a sea is a real inlet/lagoon (kept). */
const SEA_NEAR_TEXELS = 4;
/** R value written over a demoted inland "ocean" blob: just inland (≈ +3.5 km), so it becomes a lake. */
const DEMOTED_R = 131;

/**
 * The baked ocean SDF (surface R) holds ~1200 detached "ocean" blobs; most are coastal inlets cut off
 * at 10 km resolution (fine), but some sit far inland (small lakes the bake flood-filled as ocean, e.g.
 * near (119.9, 31.9)). The sea layer is a plane at y = 0, so over raised ground those blobs showed as
 * pale beige seabed squares with a foam wedge. Demote every small ocean component that is not next to
 * a real sea to "lake" (R just above the coast, G unchanged), in place: the GPU texture and the CPU
 * mirror (WorldAssets.groundKmAt / coastDistKm read the same array) stay consistent.
 * Returns the number of texels changed. Runs once, before the lakes are built.
 */
export function demoteInlandOcean(world: WorldAssets, labels: Int32Array, changedOut?: number[]): number {
  const img = world.textures.surface.image as { data: Uint8Array; width: number; height: number };
  const d = img?.data;
  if (!d) return 0;
  const SW = img.width;
  const SH = img.height;
  labels.fill(-1);
  const sizes: number[] = [];
  const stack: number[] = [];
  let id = 0;
  const visit = (j: number) => {
    if (labels[j] < 0 && d[j * 4] < 128) {
      labels[j] = id;
      stack.push(j);
    }
  };
  for (let i0 = 0; i0 < SW * SH; i0++) {
    if (labels[i0] >= 0 || d[i0 * 4] >= 128) continue;
    id = sizes.length;
    let n = 0;
    labels[i0] = id;
    stack.push(i0);
    while (stack.length) {
      const i = stack.pop() as number;
      n++;
      const x = i % SW;
      const y = (i - x) / SW;
      const r = y * SW + (x + 1 === SW ? 0 : x + 1);
      const l = y * SW + (x === 0 ? SW - 1 : x - 1);
      visit(r);
      visit(l);
      if (y > 0) visit(i - SW);
      if (y < SH - 1) visit(i + SW);
    }
    sizes.push(n);
  }
  // per small component: is any texel near a sea?
  const nearSea = new Uint8Array(sizes.length);
  const R = SEA_NEAR_TEXELS;
  for (let i = 0; i < SW * SH; i++) {
    const id = labels[i];
    if (id < 0 || sizes[id] >= SEA_MIN_TEXELS || nearSea[id]) continue;
    const x = i % SW;
    const y = (i - x) / SW;
    search: for (let dy = -R; dy <= R; dy++) {
      const yy = y + dy;
      if (yy < 0 || yy >= SH) continue;
      for (let dx = -R; dx <= R; dx++) {
        const j = labels[yy * SW + ((x + dx + SW) % SW)];
        if (j >= 0 && sizes[j] >= SEA_MIN_TEXELS) {
          nearSea[id] = 1;
          break search;
        }
      }
    }
  }
  let changed = 0;
  for (let i = 0; i < SW * SH; i++) {
    const id = labels[i];
    if (id < 0 || sizes[id] >= SEA_MIN_TEXELS || nearSea[id]) continue;
    d[i * 4] = DEMOTED_R;
    if (d[i * 4 + 1] >= 128) d[i * 4 + 1] = 126; // it was water in the bake: keep it water (a lake)
    changed++;
    changedOut?.push(i);
  }
  if (changed) world.textures.surface.needsUpdate = true;
  return changed;
}

/**
 * Sub-texel water slivers of the SDF bake: a channel narrower than one surface texel (~10 km), such as
 * the lower Yangtze below Nanjing, is baked as a line of texels sitting right ON the coast (|d| ≲ 2 km,
 * no texel clearly at sea). The bilinear field then hovers around 0 for tens of km: half-sea ground,
 * a half-transparent sea plane over painted seabed sand (pale beige patches with a foam wedge) and
 * rivers fading out as if they had reached the sea. Raise every such texel (R or G within
 * [126, 129] = −2.4 … +1.2 km, with no texel ≤ 125 within 2 texels) to clear land (+3.5 km); the
 * river that fed the channel is then extended along it to open water (extendRiversThroughSlivers),
 * so the water is still there, drawn as a river. Real coasts always have open water within 2 texels.
 * Runs in place on the shared surface array (GPU + CPU mirror).
 * Returns a copy of the ORIGINAL R channel and the mask of R texels it raised (for the river pass).
 */
export function clearSdfSlivers(
  world: WorldAssets,
): { origR: Uint8Array; sliver: Uint8Array; width: number; height: number; changedR: number[]; changedG: number[] } | null {
  const img = world.textures.surface.image as { data: Uint8Array; width: number; height: number };
  const d = img?.data;
  if (!d) return null;
  const SW = img.width;
  const SH = img.height;
  const origR = new Uint8Array(SW * SH);
  for (let i = 0; i < SW * SH; i++) origR[i] = d[i * 4];
  const sliver = new Uint8Array(SW * SH);
  const fix: number[] = [];
  const changedR: number[] = [];
  const changedG: number[] = [];
  for (let ch = 0; ch < 2; ch++) {
    fix.length = 0;
    for (let y = 2; y < SH - 2; y++) {
      for (let x = 0; x < SW; x++) {
        const v = d[(y * SW + x) * 4 + ch];
        if (v < 126 || v > 129) continue;
        let open = false;
        for (let dy = -2; dy <= 2 && !open; dy++) {
          const row = (y + dy) * SW;
          for (let dx = -2; dx <= 2; dx++) {
            if (d[(row + ((x + dx + SW) % SW)) * 4 + ch] <= 125) {
              open = true;
              break;
            }
          }
        }
        if (!open) fix.push(y * SW + x);
      }
    }
    for (const i of fix) {
      (ch === 0 ? changedR : changedG).push(i);
      d[i * 4 + ch] = DEMOTED_R;
      if (ch === 0) {
        if (origR[i] <= 128) sliver[i] = 1;
        // the all-water distance followed the ocean one here (no lake of its own): raise it too, or
        // the cleared sliver would come back as a tiny "lake" pool notched into the coast
        if (d[i * 4 + 1] >= origR[i] - 1) {
          changedG.push(i);
          d[i * 4 + 1] = DEMOTED_R;
        }
      }
    }
    if (fix.length) world.textures.surface.needsUpdate = true;
  }
  return { origR, sliver, width: SW, height: SH, changedR, changedG };
}

/**
 * Rivers that ended where a sea sliver began (the bake clipped them at its "coast") are extended along
 * the cleared channel to open water: an 8-connected BFS from the mouth through texels that were on the
 * coast (original R ≤ 129) until one that is clearly sea (R ≤ 125); the path's texel centres (every
 * other one) are appended to the river. Mutates `rivers` in place (shared with the vegetation and
 * cities clearances, which then also keep the channel free). Returns the number of rivers extended.
 */
export function extendRiversThroughSlivers(
  rivers: River[],
  sl: { origR: Uint8Array; sliver: Uint8Array; width: number; height: number },
): number {
  const { origR, sliver, width: SW, height: SH } = sl;
  const toXY = (lon: number, lat: number) => [Math.floor(((lon + 180) / 360) * SW), Math.floor(((90 - lat) / 180) * SH)] as const;
  const prev = new Map<number, number>();
  // biggest rivers first; a smaller river whose mouth reaches a channel a bigger one already took
  // simply joins it (no second ribbon drawn down the same channel)
  const claimed = new Uint8Array(SW * SH);
  const order = rivers.map((_, i) => i).sort((a, b) => rivers[a].rank - rivers[b].rank);
  let n = 0;
  for (const ri of order) {
    const r = rivers[ri];
    if (r.lake || r.points.length < 2) continue;
    const [lon, lat] = r.points[r.points.length - 1];
    const [mx, my] = toXY(lon, lat);
    // start: sliver texels within 2 texels of the mouth
    const queue: number[] = [];
    prev.clear();
    for (let dy = -2; dy <= 2; dy++) {
      for (let dx = -2; dx <= 2; dx++) {
        const y = my + dy;
        if (y < 0 || y >= SH) continue;
        const i = y * SW + ((mx + dx + SW) % SW);
        if (sliver[i] && !prev.has(i)) {
          prev.set(i, -1);
          queue.push(i);
        }
      }
    }
    if (!queue.length || queue.some((i) => claimed[i])) continue;
    let goal = -1;
    for (let q = 0; q < queue.length && q < 6000 && goal < 0; q++) {
      const i = queue[q];
      const x = i % SW;
      const y = (i - x) / SW;
      for (let dy = -1; dy <= 1 && goal < 0; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= SH) continue;
        for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dy) continue;
          const j = yy * SW + ((x + dx + SW) % SW);
          if (prev.has(j)) continue;
          const v = origR[j];
          if (v > 129) continue;
          prev.set(j, i);
          if (v <= 125) {
            goal = j;
            break;
          }
          queue.push(j);
        }
      }
    }
    if (goal < 0) continue;
    const path: number[] = [];
    for (let i = goal; i >= 0; i = prev.get(i) ?? -1) path.push(i);
    path.reverse();
    for (const i of path) {
      const x = i % SW;
      const y = (i - x) / SW;
      for (let dy = -1; dy <= 1; dy++) {
        if (y + dy < 0 || y + dy >= SH) continue;
        for (let dx = -1; dx <= 1; dx++) claimed[(y + dy) * SW + ((x + dx + SW) % SW)] = 1;
      }
    }
    for (let k = 1; k < path.length; k += 2) {
      const i = path[k];
      const x = i % SW;
      const y = (i - x) / SW;
      r.points.push([-180 + ((x + 0.5) * 360) / SW, 90 - ((y + 0.5) * 180) / SH]);
    }
    n++;
  }
  return n;
}

/**
 * Lakes from the SAME field the lake shader clips with: surface G < 128 (any water) and R ≥ 128 (not
 * ocean), 4-connected components at full surface resolution. One flat quad per lake over its bounding
 * box (+2 texels), at a low percentile of its shore ring height (≈ the outlet level). Building from the
 * SDF (not the coarser aux lake mask) guarantees every lake the terrain paints a shore around actually
 * gets water: otherwise the terrain's beach ring showed alone as a pale patch cut by the quad edges.
 */
export function buildLakes(world: WorldAssets, labels?: Int32Array): LakeMesh | null {
  const img = world.textures.surface.image as { data: Uint8Array; width: number; height: number };
  const data = img?.data;
  if (!data) return null;
  const SW = img.width;
  const SH = img.height;
  const isLake = (i: number) => data[i * 4 + 1] < 128 && data[i * 4] >= 128;
  const label = labels ?? new Int32Array(SW * SH);
  label.fill(-1);
  const stack: number[] = [];
  const pos: number[] = [];
  const lakeKm: number[] = [];
  const idx: number[] = [];
  let count = 0;
  const ring: number[] = [];
  const hs: number[] = [];
  for (let y0 = 0; y0 < SH; y0++) {
    for (let x0 = 0; x0 < SW; x0++) {
      const i0 = y0 * SW + x0;
      if (label[i0] >= 0 || !isLake(i0)) continue;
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
        const x = i % SW;
        const y = (i - x) / SW;
        if (x < bx0) bx0 = x;
        if (x > bx1) bx1 = x;
        if (y < by0) by0 = y;
        if (y > by1) by1 = y;
        for (let k = 0; k < 4; k++) {
          const j = k === 0 ? (x > 0 ? i - 1 : -1) : k === 1 ? (x < SW - 1 ? i + 1 : -1) : k === 2 ? (y > 0 ? i - SW : -1) : y < SH - 1 ? i + SW : -1;
          if (j < 0) continue;
          if (isLake(j)) {
            if (label[j] < 0) {
              label[j] = count;
              stack.push(j);
            }
          } else if (ring.length < 4000) ring.push(j);
        }
      }
      // surface level: a low percentile of the shore ring (≈ the outlet level), shaped like the ground
      hs.length = 0;
      const step = Math.max(1, Math.floor(ring.length / 160));
      for (let k = 0; k < ring.length; k += step) {
        const j = ring[k];
        const x = j % SW;
        const y = (j - x) / SW;
        const lon = -180 + ((x + 0.5) * 360) / SW;
        const lat = 90 - ((y + 0.5) * 180) / SH;
        hs.push(world.groundKmAt(lon, lat, 40000));
      }
      hs.sort((a, b) => a - b);
      const surf = hs.length ? hs[Math.floor(hs.length * 0.25)] : 0.05;
      // quad over the bounding box (+2 texel pad: the bilinear SDF edge lies within ~1 texel)
      const lon0 = -180 + ((bx0 - 2) * 360) / SW;
      const lon1 = -180 + ((bx1 + 3) * 360) / SW;
      const lat0 = Math.min(89.9, 90 - ((by0 - 2) * 180) / SH);
      const lat1 = Math.max(-89.9, 90 - ((by1 + 3) * 180) / SH);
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

/** Texels (Chebyshev) around a removed water texel whose distances are recomputed by repairSdf. */
const SDF_REPAIR_K = 6;

/**
 * After water texels were turned into land (slivers, glacier "lakes", demoted ocean blobs), the
 * distance field around them still measures to the water that is gone: a beach / wet-line band and
 * fading rivers lingered where nothing was left. Recompute `channel` (0 = R ocean, 1 = G any water) of
 * every land texel within SDF_REPAIR_K texels of a changed texel as the shortest path (8-neighbour
 * chamfer, km) to the trusted field outside that zone, never lowering a value (removing water can only
 * push the shore farther away). In place, on the shared surface array (GPU + CPU mirror).
 * `changed` = texel indices that were water and are land now. Returns the number of texels rewritten.
 */
export function repairSdf(world: WorldAssets, channel: 0 | 1, changed: ArrayLike<number>): number {
  const img = world.textures.surface.image as { data: Uint8Array; width: number; height: number };
  const d = img?.data;
  if (!d || !changed.length) return 0;
  const SW = img.width;
  const SH = img.height;
  const K = SDF_REPAIR_K;
  // affected zone (land texels near a changed one), tracked per row range for a bounded pass
  const zone = new Uint8Array(SW * SH);
  // texels within 2 of water that is still there keep their (sub-texel accurate) value: their nearest
  // shore is that water, and a chamfer estimate would only push a real coast inland in steps
  const nearWater = (j: number) => {
    const x = j % SW;
    const y = (j - x) / SW;
    for (let dy = -2; dy <= 2; dy++) {
      const yy = y + dy;
      if (yy < 0 || yy >= SH) continue;
      for (let dx = -2; dx <= 2; dx++) if (d[(yy * SW + ((x + dx + SW) % SW)) * 4 + channel] < 128) return true;
    }
    return false;
  };
  let y0 = SH;
  let y1 = -1;
  for (let n = 0; n < changed.length; n++) {
    const i = changed[n];
    const x = i % SW;
    const y = (i - x) / SW;
    for (let dy = -K; dy <= K; dy++) {
      const yy = y + dy;
      if (yy < 0 || yy >= SH) continue;
      const row = yy * SW;
      for (let dx = -K; dx <= K; dx++) {
        const j = row + ((x + dx + SW) % SW);
        if (d[j * 4 + channel] >= 128 && !zone[j] && !nearWater(j)) zone[j] = 1;
      }
    }
    if (y - K < y0) y0 = Math.max(0, y - K);
    if (y + K > y1) y1 = Math.min(SH - 1, y + K);
  }
  // chamfer per 128² tile that holds zone texels, over the tile ± 2K texels of trusted context
  const T = 128;
  const M = K + 2;
  const TW = Math.ceil(SW / T);
  // per tile: bounding box of its zone texels (x0, y0, x1, y1)
  const tiles = new Map<number, number[]>();
  for (let y = y0; y <= y1; y++) {
    const row = y * SW;
    for (let x = 0; x < SW; x++) {
      if (!zone[row + x]) continue;
      const k = Math.floor(y / T) * TW + Math.floor(x / T);
      const b = tiles.get(k);
      if (!b) tiles.set(k, [x, y, x, y]);
      else {
        if (x < b[0]) b[0] = x;
        if (x > b[2]) b[2] = x;
        b[3] = y;
      }
    }
  }
  const KM = 150 / 127;
  const dyKm = (111.195 * 180) / SH;
  const dxOf = (y: number) => Math.max(0.05, Math.cos(((90 - ((y + 0.5) * 180) / SH) * Math.PI) / 180)) * ((111.195 * 360) / SW);
  const WW = T + 2 * M;
  const tZ = performance.now();
  const f = new Float32Array(WW * WW);
  let n = 0;
  for (const [t, b] of tiles) {
    const tx = (t % TW) * T;
    const ty = Math.floor(t / TW) * T;
    const wx0 = b[0] - M; // unwrapped; columns wrap
    const ww = b[2] - b[0] + 1 + 2 * M;
    const wy0 = Math.max(0, b[1] - M);
    const wy1 = Math.min(SH - 1, b[3] + M);
    const rows = wy1 - wy0 + 1;
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < ww; x++) {
        const i = (y + wy0) * SW + ((wx0 + x + SW) % SW);
        f[y * WW + x] = zone[i] ? 1e9 : (d[i * 4 + channel] - 128) * KM;
      }
    }
    // two chamfer sweeps (forward, backward), 8 neighbours (inlined: this runs over every window)
    for (let y = 0; y < rows; y++) {
      const dx = dxOf(y + wy0);
      const dg = Math.sqrt(dx * dx + dyKm * dyKm);
      const row = y * WW;
      const up = row - WW;
      for (let x = 0; x < ww; x++) {
        let v = f[row + x];
        let c: number;
        if (x > 0 && (c = f[row + x - 1] + dx) < v) v = c;
        if (y > 0) {
          if ((c = f[up + x] + dyKm) < v) v = c;
          if (x > 0 && (c = f[up + x - 1] + dg) < v) v = c;
          if (x < ww - 1 && (c = f[up + x + 1] + dg) < v) v = c;
        }
        f[row + x] = v;
      }
    }
    for (let y = rows - 1; y >= 0; y--) {
      const dx = dxOf(y + wy0);
      const dg = Math.sqrt(dx * dx + dyKm * dyKm);
      const row = y * WW;
      const dn = row + WW;
      for (let x = ww - 1; x >= 0; x--) {
        let v = f[row + x];
        let c: number;
        if (x < ww - 1 && (c = f[row + x + 1] + dx) < v) v = c;
        if (y < rows - 1) {
          if ((c = f[dn + x] + dyKm) < v) v = c;
          if (x > 0 && (c = f[dn + x - 1] + dg) < v) v = c;
          if (x < ww - 1 && (c = f[dn + x + 1] + dg) < v) v = c;
        }
        f[row + x] = v;
      }
    }
    // write back the tile's own zone texels
    for (let y = ty; y < Math.min(SH, ty + T); y++) {
      for (let x = tx; x < Math.min(SW, tx + T); x++) {
        const i = y * SW + x;
        if (!zone[i]) continue;
        const km = f[(y - wy0) * WW + (x - wx0)];
        const v = Math.max(128, Math.min(255, Math.round(km / KM + 128)));
        if (v > d[i * 4 + channel]) {
          d[i * 4 + channel] = v;
          n++;
        }
      }
    }
  }
  if (n) world.textures.surface.needsUpdate = true;
  REPAIR_DEBUG.push({ ch: channel, changed: changed.length, tiles: tiles.size, rows: y1 - y0, sweepMs: performance.now() - tZ });
  return n;
}
/** Dev diagnostics of repairSdf (per call). */
export const REPAIR_DEBUG: { ch: number; changed: number; tiles: number; rows: number; sweepMs: number }[] = [];

/** A river mouth this close to water (km, all-water SDF) but not on it is walked on to the water. */
const MOUTH_REACH_KM = 24;

/**
 * Rivers whose polyline stops short of the sea or a lake (the bake clipped them on its ~10 km coast)
 * used to fade out on a phantom shore band; with the field repaired they would end in the middle of
 * the fields. Walk each such mouth down the all-water distance field (8-neighbour steepest descent,
 * texel centres) until it reaches water and append the path. Tributaries (mouth on another river's
 * vertex) are left alone. Mutates `rivers` in place. Returns the number of rivers extended.
 */
export function extendRiversToWater(world: WorldAssets, rivers: River[]): number {
  const img = world.textures.surface.image as { data: Uint8Array; width: number; height: number };
  const d = img?.data;
  if (!d) return 0;
  const SW = img.width;
  const SH = img.height;
  const KM = 150 / 127;
  const key = (lon: number, lat: number) => `${Math.round(lon * 1e4)},${Math.round(lat * 1e4)}`;
  const onRiver = new Map<string, number>();
  rivers.forEach((r, ri) => {
    for (let k = 0; k < r.points.length - 1; k++) onRiver.set(key(r.points[k][0], r.points[k][1]), ri);
  });
  const g = (x: number, y: number) => d[(y * SW + ((x + SW) % SW)) * 4 + 1];
  let n = 0;
  rivers.forEach((r, ri) => {
    if (r.lake || r.points.length < 2) return;
    const [lon, lat] = r.points[r.points.length - 1];
    const o = onRiver.get(key(lon, lat));
    if (o !== undefined && o !== ri) return;
    let x = Math.floor(((lon + 180) / 360) * SW);
    let y = Math.floor(((90 - lat) / 180) * SH);
    if (y < 1 || y >= SH - 1) return;
    const km0 = (g(x, y) - 128) * KM;
    if (km0 <= 0 || km0 > MOUTH_REACH_KM) return;
    const add: [number, number][] = [];
    for (let step = 0; step < 8; step++) {
      let bx = x;
      let by = y;
      let bv = g(x, y);
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const yy = y + dy;
          if (yy < 0 || yy >= SH) continue;
          const v = g(x + dx, yy);
          if (v < bv) {
            bv = v;
            bx = x + dx;
            by = yy;
          }
        }
      }
      if (bx === x && by === y) break;
      x = (bx + SW) % SW;
      y = by;
      add.push([-180 + ((x + 0.5) * 360) / SW, 90 - ((y + 0.5) * 180) / SH]);
      if (bv < 126) break; // clearly in the water: the ribbon fades out over it by the SDF
    }
    if (!add.length || g(x, y) >= 128) return;
    // no antimeridian jumps
    let prev = lon;
    for (const p of add) {
      if (Math.abs(p[0] - prev) > 180) return;
      prev = p[0];
    }
    r.points.push(...add);
    n++;
  });
  return n;
}
