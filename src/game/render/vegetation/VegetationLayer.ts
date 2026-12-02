/**
 * Vegetation layer (vegetation owner): procedural tree miniatures scattered by real climate.
 *
 * - 11 species built in code (species.ts), one instanced draw per species + one for drop shadows.
 * - Deterministic multi-level scatter (scatter.ts): level L cells are W/256/2^L km. Trees are always
 *   ~uTreePx CSS px tall; a level sprouts tree by tree over one octave as its cells grow on screen,
 *   so density stays even while zooming and nothing pops. Coarse levels retire far out.
 * - The CPU only picks visible 16×16-cell tiles (cached, generated under a time budget) and copies
 *   their packed instances (with the east–west wrap offset) into one buffer per species when the
 *   tile set changes. Ground height, zoom size, wind, seasons and lighting run in the vertex shader.
 */
import * as THREE from "three";
import type { FrameInfo, LayerContext, Quality, RenderLayer } from "../core/contract";
import { HALF_W, RENDER_ORDER, Z_NORTH, Z_SOUTH } from "../core/contract";
import { BASE_CELL_KM, BASE_CELLS, MAX_LEVEL, STRIDE, TILE, TileCache, type Tile } from "./scatter";
import { buildSpecies, SPECIES_COUNT, type SpeciesDef } from "./species";
import { SHADOW_FRAG, SHADOW_VERT, TREE_FRAG, TREE_VERT } from "./shaders";
import { townUniforms } from "../water/town";

/** Per-tier knobs. */
const TIER: Record<Quality, { cellMul: number; maxInstances: number; genMs: number; shadows: boolean }> = {
  low: { cellMul: 1.38, maxInstances: 14000, genMs: 4, shadows: true },
  mid: { cellMul: 1.16, maxInstances: 26000, genMs: 5, shadows: true },
  high: { cellMul: 1.0, maxInstances: 42000, genMs: 6, shadows: true },
};

/**
 * Tree height (CSS px, heightMul 1) by visible width: a fine painted texture of small miniatures at
 * Campanha (~6–10 px), growing through the Campo (~22 px at 150 km, ~25 px at the 50 km floor).
 */
const TREE_PX: [number, number][] = [
  [50, 25],
  [150, 22],
  [300, 18],
  [700, 13],
  [1500, 9.5],
  [3000, 7.5],
  [6000, 6.5],
  [14000, 6],
];
function lerpLog(table: [number, number][], w: number): number {
  if (w <= table[0][0]) return table[0][1];
  for (let i = 1; i < table.length; i++) {
    const [w1, p1] = table[i];
    if (w <= w1) {
      const [w0, p0] = table[i - 1];
      const t = Math.log(w / w0) / Math.log(w1 / w0);
      return p0 + (p1 - p0) * t;
    }
  }
  return table[table.length - 1][1];
}
const treePxForWidth = (w: number) => lerpLog(TREE_PX, w);
/**
 * Cell spacing / tree height by visible width: dense canopy close in, strongly thinned from
 * ~2500 km out so the terrain's painted canopy tint carries the forest and rivers stay readable.
 */
const SPACING: [number, number][] = [
  [50, 0.8],
  [150, 0.8],
  [1200, 0.85],
  [2000, 1.35],
  [3000, 2.3],
  [5000, 3.0],
  [14000, 3.4],
];
/**
 * World-size cap on the heightMul-1 tree (km). The tallest crowns (×~1.6) stay under ~1/5 of a
 * monument's width (Etna ≈ 33 km) through the Campo; relaxed through Campanha where the trees
 * are already a few px.
 */
const CAP_KM: [number, number][] = [
  [50, 1.0],
  [90, 2.0],
  [150, 4.2],
  [900, 4.4],
  [1500, 6],
  [2500, 14],
  [5000, 60],
];
const capKmForWidth = (w: number) => lerpLog(CAP_KM, w);
const smooth = (a: number, b: number, v: number) => {
  const t = Math.min(1, Math.max(0, (v - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

const LEVEL_OUT = 3.0;
const FADE_LO = -1.25;

interface Pool {
  def: SpeciesDef;
  geo: THREE.InstancedBufferGeometry;
  mesh: THREE.Mesh;
  buf: THREE.InstancedInterleavedBuffer;
  cap: number;
}

interface DrawTile {
  tile: Tile;
  offset: number;
  dmin: number;
}

interface MissingTile {
  level: number;
  tx: number;
  ty: number;
  d: number;
}

function makeInstanceGeo(src: THREE.BufferGeometry, buf: THREE.InstancedInterleavedBuffer): THREE.InstancedBufferGeometry {
  const g = new THREE.InstancedBufferGeometry();
  for (const name of Object.keys(src.attributes)) g.setAttribute(name, src.attributes[name]);
  if (src.index) g.setIndex(src.index);
  g.setAttribute("iA", new THREE.InterleavedBufferAttribute(buf, 4, 0));
  g.setAttribute("iB", new THREE.InterleavedBufferAttribute(buf, 4, 4));
  g.setAttribute("iC", new THREE.InterleavedBufferAttribute(buf, 4, 8));
  g.instanceCount = 0;
  return g;
}

export class VegetationLayer implements RenderLayer {
  readonly name = "vegetation";
  readonly object = new THREE.Group();
  private species: SpeciesDef[];
  private baseGeos: THREE.BufferGeometry[] = [];
  private shadowBase: THREE.BufferGeometry;
  private pools: Pool[] = [];
  private shadow: Pool;
  private mats: THREE.ShaderMaterial[] = [];
  private shadowMat: THREE.ShaderMaterial;
  private cache: TileCache;
  private quality: Quality;
  private frameNo = 0;
  private sigA = 0;
  private sigB = 0;
  private counts = new Int32Array(SPECIES_COUNT);
  private draw: DrawTile[] = [];
  private missing: MissingTile[] = [];
  private startT = -1;
  /**
   * Spacing multiplier that keeps the drawn set under the instance budget by thinning the whole
   * view evenly. Without it, fill() drops the farthest tiles and the forest ends at a hard
   * tile-aligned line across the screen.
   */
  private densityMul = 1;
  private densityTarget = 1;
  private shared = {
    uTreePx: { value: 24 },
    uCellPx: { value: 15 },
    uZoomFade: { value: 1 },
    uLevelOut: { value: LEVEL_OUT },
    uTreeCapKm: { value: 4 },
    ...townUniforms(),
  };
  /** Stats for the dev overlay / report. */
  stats = { instances: 0, tiles: 0, cached: 0, triangles: 0, genMs: 0 };

  constructor(ctx: LayerContext) {
    this.quality = ctx.quality;
    this.object.name = "vegetation";
    this.species = buildSpecies();
    this.cache = new TileCache(
      ctx.assets,
      this.species.map((s) => s.heightMul),
    );
    // ~150 ms of index building, paid at load rather than on the first zoom that shows trees
    this.cache.prepare();
    for (const def of this.species) {
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.BufferAttribute(def.geo.position, 3));
      g.setAttribute("aColor", new THREE.BufferAttribute(def.geo.color, 3));
      g.setAttribute("aPart", new THREE.BufferAttribute(def.geo.part, 1));
      g.setIndex(new THREE.BufferAttribute(def.geo.index, 1));
      this.baseGeos.push(g);
      const mat = new THREE.ShaderMaterial({
        uniforms: {
          ...ctx.uniforms,
          ...this.shared,
          uDecid: { value: def.deciduous },
          uConifer: { value: def.conifer },
          uSavanna: { value: def.savanna },
          uTundra: { value: def.tundra },
          uFlowers: { value: def.flowers },
          uWindMul: { value: def.windMul },
        },
        vertexShader: TREE_VERT,
        fragmentShader: TREE_FRAG,
        side: THREE.FrontSide,
      });
      this.mats.push(mat);
      this.pools.push(this.makePool(def, g, mat, 1024, RENDER_ORDER.vegetation));
    }
    // shadow disc: centre + 12-gon
    const n = 12;
    const pos = new Float32Array((n + 1) * 3);
    const idx: number[] = [];
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2;
      pos[(i + 1) * 3] = Math.cos(a);
      pos[(i + 1) * 3 + 2] = Math.sin(a);
      idx.push(0, 1 + ((i + 1) % n), 1 + i);
    }
    this.shadowBase = new THREE.BufferGeometry();
    this.shadowBase.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    this.shadowBase.setIndex(idx);
    this.shadowMat = new THREE.ShaderMaterial({
      uniforms: { ...ctx.uniforms, ...this.shared, uShadowStrength: { value: 0.55 } },
      vertexShader: SHADOW_VERT,
      fragmentShader: SHADOW_FRAG,
      blending: THREE.MultiplyBlending,
      premultipliedAlpha: true,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.shadow = this.makePool(this.species[0], this.shadowBase, this.shadowMat, 4096, RENDER_ORDER.vegetation - 1);
    this.shadow.mesh.name = "vegetation-shadows";
  }

  private makePool(def: SpeciesDef, base: THREE.BufferGeometry, mat: THREE.ShaderMaterial, cap: number, order: number): Pool {
    const buf = new THREE.InstancedInterleavedBuffer(new Float32Array(cap * STRIDE), STRIDE);
    buf.setUsage(THREE.DynamicDrawUsage);
    const geo = makeInstanceGeo(base, buf);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.frustumCulled = false;
    mesh.renderOrder = order;
    mesh.name = `vegetation-${def.name}`;
    mesh.visible = false;
    this.object.add(mesh);
    return { def, geo, mesh, buf, cap };
  }

  private ensure(pool: Pool, base: THREE.BufferGeometry, need: number): void {
    if (need <= pool.cap) return;
    let cap = pool.cap;
    while (cap < need) cap *= 2;
    pool.geo.dispose();
    pool.buf = new THREE.InstancedInterleavedBuffer(new Float32Array(cap * STRIDE), STRIDE);
    pool.buf.setUsage(THREE.DynamicDrawUsage);
    pool.geo = makeInstanceGeo(base, pool.buf);
    pool.mesh.geometry = pool.geo;
    pool.cap = cap;
  }

  update(f: FrameInfo): void {
    this.frameNo++;
    const u = f.uniforms;
    const now = u.uRealTime.value;
    if (this.startT < 0) this.startT = now;
    const w = f.view.widthKm;
    const tier = TIER[f.quality] ?? TIER[this.quality];
    // effective px height: the zoom curve, but never above the world-size cap at the view centre
    const capKm = capKmForWidth(w);
    const kmpp = Math.max(f.view.kmPerPixel, 1e-6);
    const treePx = Math.min(treePxForWidth(w), capKm / kmpp);
    // ease toward the budget target (a few frames) so trees thin gradually, not in one step
    this.densityMul += (this.densityTarget - this.densityMul) * (1 - Math.exp(-f.dt * 6));
    const cellPx = treePx * lerpLog(SPACING, w) * tier.cellMul * this.densityMul;
    this.shared.uTreePx.value = treePx;
    this.shared.uTreeCapKm.value = capKm;
    this.shared.uCellPx.value = cellPx;
    const zf = smooth(9800, 5600, w);
    this.shared.uZoomFade.value = zf;
    // tiny miniatures: a lighter drop shadow, so far-out trees don't read as dark holes
    this.shadowMat.uniforms.uShadowStrength.value = 0.5 * (0.4 + 0.6 * smooth(6, 14, treePx));

    if (zf <= 0) {
      for (const p of this.pools) p.mesh.visible = false;
      this.shadow.mesh.visible = false;
      this.stats.instances = 0;
      this.sigA = this.sigB = 0;
      return;
    }
    this.select(f, cellPx, tier.maxInstances);
    this.adaptDensity(tier.maxInstances);
    // generate missing tiles under a time budget, nearest to the view centre first
    if (this.missing.length) {
      const t0 = performance.now();
      const budget = now - this.startT < 3 ? tier.genMs * 3 : tier.genMs;
      this.missing.sort((a, b) => a.d - b.d);
      for (const m of this.missing) {
        this.cache.generate(m.level, m.tx, m.ty, now, this.frameNo);
        if (performance.now() - t0 > budget) break;
      }
      this.stats.genMs = performance.now() - t0;
    }
    this.fill(tier.maxInstances);
  }

  /** Visible tiles per level (and those still to generate). */
  private select(f: FrameInfo, cellPx: number, maxInstances: number): void {
    const cam = f.camera3.position;
    const pxA = Math.max(f.uniforms.uPxAngle.value, 1e-7);
    const e = f.uniforms.uExaggeration.value;
    const b = f.view.visibleBoundsXZ;
    const draw = this.draw;
    const missing = this.missing;
    draw.length = 0;
    missing.length = 0;
    const camYLow = Math.max(1, cam.y - 9 * e);
    const cx0 = (b.minX + b.maxX) / 2;
    const vcx = f.view.centerX + Math.round((cx0 - f.view.centerX) / (2 * HALF_W)) * 2 * HALF_W;
    const vcz = f.view.centerZ;
    const minZ = Math.max(b.minZ, Z_NORTH);
    const maxZ = Math.min(b.maxZ, Z_SOUTH);
    if (maxZ <= minZ) return;
    for (let L = 0; L <= MAX_LEVEL; L++) {
      const cell = BASE_CELL_KM / 2 ** L;
      const tileKm = cell * TILE;
      const nT = (BASE_CELLS * 2 ** L) / TILE;
      // farthest distance at which this level can be present (lv ≥ FADE_LO)
      const dMax = cell / (cellPx * pxA * 2 ** FADE_LO);
      if (dMax < camYLow) break; // this and finer levels are too small everywhere
      const r = Math.sqrt(dMax * dMax - camYLow * camYLow);
      const x0 = Math.max(b.minX, cam.x - r);
      const x1 = Math.min(b.maxX, cam.x + r);
      const z0 = Math.max(minZ, cam.z - r);
      const z1 = Math.min(maxZ, cam.z + r);
      if (x1 <= x0 || z1 <= z0) continue;
      const tx0 = Math.floor((x0 + HALF_W) / tileKm);
      const tx1 = Math.floor((x1 + HALF_W) / tileKm);
      const ty0 = Math.floor(z0 / tileKm);
      const ty1 = Math.floor(z1 / tileKm);
      if ((tx1 - tx0 + 1) * (ty1 - ty0 + 1) > 6000) continue; // safety
      for (let ty = ty0; ty <= ty1; ty++) {
        const rz0 = ty * tileKm;
        const rz1 = rz0 + tileKm;
        for (let tg = tx0; tg <= tx1; tg++) {
          const rx0 = -HALF_W + tg * tileKm;
          const rx1 = rx0 + tileKm;
          const tx = ((tg % nT) + nT) % nT;
          const key = TileCache.key(L, tx, ty);
          const tile = this.cache.get(key);
          const yT = tile ? Math.max(0, tile.meanHKm) * e : 0;
          const dx = cam.x < rx0 ? rx0 - cam.x : cam.x > rx1 ? cam.x - rx1 : 0;
          const dz = cam.z < rz0 ? rz0 - cam.z : cam.z > rz1 ? cam.z - rz1 : 0;
          const dy = cam.y - yT;
          const dmin = Math.max(1e-3, Math.hypot(dx, dy, dz));
          const fx = Math.max(Math.abs(cam.x - rx0), Math.abs(cam.x - rx1));
          const fz = Math.max(Math.abs(cam.z - rz0), Math.abs(cam.z - rz1));
          const dmax = Math.hypot(fx, cam.y, fz);
          const lvHi = Math.log2(cell / (cellPx * pxA * dmin)) + (tile ? 0.2 : 0.45);
          const lvLo = Math.log2(cell / (cellPx * pxA * dmax)) - 0.2;
          if (lvHi < -1 || lvLo > LEVEL_OUT + 0.75) continue;
          if (tile) {
            tile.lastUsed = this.frameNo;
            if (tile.total > 0) draw.push({ tile, offset: (tg - tx) * tileKm, dmin });
          } else {
            const mx = (rx0 + rx1) / 2 - vcx;
            const mz = (rz0 + rz1) / 2 - vcz;
            missing.push({ level: L, tx, ty, d: Math.hypot(mx, mz) / tileKm + L * 0.01 });
          }
        }
      }
    }
    void maxInstances;
  }

  /** Copy the selected tiles' instances into the per-species buffers (only when the set changed). */
  /**
   * Instance count scales with 1/spacing², so when the selected tiles exceed the budget, widen the
   * spacing by sqrt(over-budget ratio) for the whole view; relax back slowly once well under it.
   * The hysteresis band (0.65–0.95 of the budget) keeps it from oscillating.
   */
  private adaptDensity(maxInstances: number): void {
    let total = 0;
    for (const d of this.draw) total += d.tile.total;
    // judge against the eased value so a pending change is not applied twice
    const cur = this.densityMul;
    if (total > maxInstances * 0.95) {
      this.densityTarget = Math.min(6, Math.max(this.densityTarget, cur * Math.sqrt(total / (maxInstances * 0.85))));
    } else if (total < maxInstances * 0.65 && this.densityTarget > 1 && Math.abs(this.densityTarget - cur) < 0.02) {
      this.densityTarget = Math.max(1, cur * 0.97);
    }
  }

  private fill(maxInstances: number): void {
    const draw = this.draw;
    // signature of the tile set
    let a = 0x811c9dc5 | 0;
    let bb = 0x12345 | 0;
    let total = 0;
    for (const d of draw) {
      a = Math.imul(a ^ (d.tile.key % 2147483647), 16777619);
      a = Math.imul(a ^ (Math.round(d.offset) | 0), 16777619);
      bb = (bb + Math.imul(d.tile.key % 1000003, 2654435761 | 0) + (Math.round(d.offset) | 0)) | 0;
      total += d.tile.total;
    }
    bb = (bb ^ draw.length) | 0;
    if (a === this.sigA && bb === this.sigB) return;
    this.sigA = a;
    this.sigB = bb;
    if (total > maxInstances) {
      draw.sort((p, q) => p.dmin - q.dmin);
      let acc = 0;
      let n = 0;
      for (; n < draw.length; n++) {
        acc += draw[n].tile.total;
        if (acc > maxInstances) break;
      }
      draw.length = n;
    }
    const counts = this.counts;
    counts.fill(0);
    let all = 0;
    for (const d of draw) for (let s = 0; s < SPECIES_COUNT; s++) counts[s] += d.tile.counts[s];
    let tris = 0;
    for (let s = 0; s < SPECIES_COUNT; s++) {
      const pool = this.pools[s];
      this.ensure(pool, this.baseGeos[s], counts[s]);
      all += counts[s];
      tris += counts[s] * (pool.def.geo.index.length / 3);
    }
    this.ensure(this.shadow, this.shadowBase, all);
    const sh = this.shadow.buf.array as Float32Array;
    let so = 0;
    for (let s = 0; s < SPECIES_COUNT; s++) {
      const pool = this.pools[s];
      const dst = pool.buf.array as Float32Array;
      const crownR = pool.def.crownR;
      const crownY = pool.def.crownY;
      let o = 0;
      for (const d of draw) {
        const n = d.tile.counts[s];
        if (!n) continue;
        const src = d.tile.data[s];
        dst.set(src, o);
        sh.set(src, so);
        const off = d.offset;
        for (let i = 0; i < n; i++) {
          dst[o + i * STRIDE] += off;
          const k = so + i * STRIDE;
          sh[k] += off;
          sh[k + 6] = crownR;
          sh[k + 7] = crownY;
        }
        o += n * STRIDE;
        so += n * STRIDE;
      }
      pool.buf.clearUpdateRanges();
      pool.buf.addUpdateRange(0, Math.max(o, STRIDE));
      pool.buf.needsUpdate = true;
      pool.geo.instanceCount = counts[s];
      pool.mesh.visible = counts[s] > 0;
    }
    this.shadow.buf.clearUpdateRanges();
    this.shadow.buf.addUpdateRange(0, Math.max(so, STRIDE));
    this.shadow.buf.needsUpdate = true;
    this.shadow.geo.instanceCount = all;
    this.shadow.mesh.visible = all > 0 && TIER[this.quality].shadows;
    this.stats.instances = all;
    this.stats.tiles = draw.length;
    this.stats.cached = this.cache.size;
    this.stats.triangles = tris + all * 12;
  }

  dispose(): void {
    for (const p of this.pools) p.geo.dispose();
    this.shadow.geo.dispose();
    for (const g of this.baseGeos) g.dispose();
    this.shadowBase.dispose();
    for (const m of this.mats) m.dispose();
    this.shadowMat.dispose();
    this.cache.clear();
    this.object.clear();
  }
}
