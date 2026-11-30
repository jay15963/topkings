/**
 * Water layer (owner: water). Sea surface at y = 0 over the terrain's seabed, lakes at their shore
 * level, and rivers as ribbons draped on the relief. Name "water" flips uWaterLayer (terrain then
 * paints the seabed instead of its temporary flat sea).
 *
 * Draw calls: sea 1 + lakes 1–2 + rivers (coarse 1–2 at the Atlas, a few culled tiles closer).
 */
import * as THREE from "three";
import type { FrameInfo, LayerContext, Quality, RenderLayer } from "../core/contract";
import { RENDER_ORDER, W, Z_DRAW_NORTH, Z_DRAW_SOUTH } from "../core/contract";
import { buildLakes, buildLumeField, buildRiverTiles, clearSdfSlivers, demoteInlandOcean, REPAIR_DEBUG, extendRiversToWater, joinTributaryMouths, repairSdf, extendRiversThroughSlivers, riverRankLimit, type RiverTile } from "./builders";
import { LAKE_FRAG, LAKE_VERT } from "./lakeShaders";
import { RIVER_FRAG, RIVER_VERT } from "./riverShaders";
import { SEA_FRAG, SEA_VERT } from "./seaShaders";
import { riverSmoothing } from "./riverWidth";
import { townUniforms } from "./town";

const DETAIL: Record<Quality, number> = { low: 0, mid: 0.6, high: 1 };
/** Rivers: the coarse set above this visible width (km), the full set below (with hysteresis). */
const COARSE_ABOVE = 9000;
const FULL_BELOW = 8000;
const WRAP_SLOTS = [-W, 0, W];

interface TileMeshes {
  tile: RiverTile;
  meshes: THREE.Mesh[]; // one per wrap slot
}

export class WaterLayer implements RenderLayer {
  readonly name = "water";
  readonly object = new THREE.Group();
  private sea: THREE.Mesh;
  private seaGeo: THREE.PlaneGeometry;
  private seaMat: THREE.ShaderMaterial;
  private lakeMat: THREE.ShaderMaterial | null = null;
  private lakeMeshes: THREE.Mesh[] = [];
  private lakeGeo: THREE.BufferGeometry | null = null;
  private riverCoarseMat: THREE.ShaderMaterial;
  private riverFullMat: THREE.ShaderMaterial;
  private coarse: TileMeshes[] = [];
  private full: TileMeshes[] = [];
  private useCoarse = true;
  private lume: THREE.DataTexture;
  private uDetail: { value: number };
  /** CPU time spent building the layer (data clean-up, lakes, river ribbons), ms — for the stats overlay. */
  readonly buildMs: number;
  /** Part of buildMs spent repairing the distance field after the clean-up, ms. */
  readonly repairMs: number = 0;
  readonly repairDebug = REPAIR_DEBUG;

  constructor(ctx: LayerContext) {
    const t0 = performance.now();
    const world = ctx.assets;
    this.object.name = "water";
    this.uDetail = { value: DETAIL[ctx.quality] };
    this.lume = buildLumeField(world);
    const common = { ...ctx.uniforms, tLume: { value: this.lume }, uWaterDetail: this.uDetail, ...townUniforms() };

    // ---- sea ----
    this.seaGeo = new THREE.PlaneGeometry(1, 1, 1, 1);
    this.seaGeo.rotateX(-Math.PI / 2);
    this.seaMat = new THREE.ShaderMaterial({
      uniforms: common,
      vertexShader: SEA_VERT,
      fragmentShader: SEA_FRAG,
      transparent: true,
      depthWrite: false,
    });
    this.sea = new THREE.Mesh(this.seaGeo, this.seaMat);
    this.sea.name = "sea";
    this.sea.frustumCulled = false;
    this.sea.renderOrder = RENDER_ORDER.water;
    this.object.add(this.sea);

    // ---- lakes (after demoting stray inland "ocean" blobs of the bake to lakes) ----
    const sImg = world.textures.surface.image as { width: number; height: number } | undefined;
    const labels = sImg ? new Int32Array(sImg.width * sImg.height) : undefined;
    const slivers = clearSdfSlivers(world);
    if (slivers) extendRiversThroughSlivers(world.rivers, slivers);
    const demoted: number[] = [];
    if (labels) demoteInlandOcean(world, labels, demoted);
    // the field around removed water still measured to it (lingering beach bands, rivers fading out)
    const changedR = slivers ? slivers.changedR.concat(demoted) : demoted;
    const tRep = performance.now();
    repairSdf(world, 0, changedR);
    if (slivers) repairSdf(world, 1, slivers.changedG);
    this.repairMs = performance.now() - tRep;
    extendRiversToWater(world, world.rivers);
    // confluences the simplified data left a few hundred m apart (a stub beside the river in a town)
    const joined = joinTributaryMouths(world, world.rivers);
    const lakes = buildLakes(world, labels);
    if (lakes) {
      this.lakeGeo = lakes.geo;
      this.lakeMat = new THREE.ShaderMaterial({
        uniforms: common,
        vertexShader: LAKE_VERT,
        fragmentShader: LAKE_FRAG,
        transparent: true,
        depthWrite: false,
      });
      for (const off of WRAP_SLOTS) {
        const m = new THREE.Mesh(lakes.geo, this.lakeMat);
        m.name = "lakes";
        m.position.x = off;
        m.frustumCulled = false;
        m.renderOrder = RENDER_ORDER.water + 1;
        this.lakeMeshes.push(m);
        this.object.add(m);
      }
    }

    // ---- rivers ----
    const riverMat = () =>
      new THREE.ShaderMaterial({
        uniforms: { ...common, uSetFade: { value: 1 } },
        vertexShader: RIVER_VERT,
        fragmentShader: RIVER_FRAG,
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -2,
      });
    this.riverCoarseMat = riverMat();
    this.riverFullMat = riverMat();
    const mk = (tiles: RiverTile[], mat: THREE.ShaderMaterial, out: TileMeshes[]) => {
      for (const tile of tiles) {
        const meshes = WRAP_SLOTS.map((off) => {
          const m = new THREE.Mesh(tile.geo, mat);
          m.name = "rivers";
          m.position.x = off;
          m.frustumCulled = false;
          m.renderOrder = RENDER_ORDER.rivers;
          m.visible = false;
          this.object.add(m);
          return m;
        });
        out.push({ tile, meshes });
      }
    };
    mk(buildRiverTiles(world.riversCoarse, 0, 0), this.riverCoarseMat, this.coarse);
    mk(buildRiverTiles(world.rivers, 40, 30, (rank) => riverSmoothing(rank, ctx.quality === "low"), joined), this.riverFullMat, this.full);
    this.buildMs = performance.now() - t0;
  }

  update(f: FrameInfo): void {
    const v = f.view;
    const b = v.visibleBoundsXZ;
    // sea quad over the visible ground footprint (x unwrapped: data textures repeat in u)
    const z0 = Math.max(b.minZ, Z_DRAW_NORTH);
    const z1 = Math.min(b.maxZ, Z_DRAW_SOUTH);
    this.sea.visible = z1 > z0;
    this.sea.position.set(0.5 * (b.minX + b.maxX), 0, 0.5 * (z0 + z1));
    this.sea.scale.set(Math.max(1, b.maxX - b.minX), 1, Math.max(1, z1 - z0));

    // lakes: one whole-world mesh per visible wrap copy
    for (let i = 0; i < this.lakeMeshes.length; i++) this.lakeMeshes[i].visible = v.wrapOffsets.includes(WRAP_SLOTS[i]);

    // rivers
    const w = v.widthKm;
    if (this.useCoarse && w < FULL_BELOW) this.useCoarse = false;
    else if (!this.useCoarse && w > COARSE_ABOVE) this.useCoarse = true;
    this.cull(this.coarse, this.useCoarse, f);
    this.cull(this.full, !this.useCoarse, f);
  }

  private cull(set: TileMeshes[], on: boolean, f: FrameInfo): void {
    const b = f.view.visibleBoundsXZ;
    const w = f.view.widthKm;
    // tilted views: relief leans toward the camera beyond the y = 0 footprint
    const mz = (b.maxZ - b.minZ) * 0.08;
    for (const t of set) {
      const rankOn = on && w < riverRankLimit(t.tile.minRank);
      for (let i = 0; i < WRAP_SLOTS.length; i++) {
        const off = WRAP_SLOTS[i];
        t.meshes[i].visible =
          rankOn &&
          t.tile.minX + off < b.maxX &&
          t.tile.maxX + off > b.minX &&
          t.tile.minZ < b.maxZ + mz &&
          t.tile.maxZ > b.minZ - mz;
      }
    }
  }

  dispose(): void {
    this.seaGeo.dispose();
    this.seaMat.dispose();
    this.lakeGeo?.dispose();
    this.lakeMat?.dispose();
    for (const t of [...this.coarse, ...this.full]) t.tile.geo.dispose();
    this.riverCoarseMat.dispose();
    this.riverFullMat.dispose();
    this.lume.dispose();
  }
}
