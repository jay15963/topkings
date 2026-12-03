/**
 * render-world2 / cities (docs/M1-SPEC.md §6, GDD §9 "Cidades"): city miniatures in 5 stages
 * (acampamento → aldeia → vila → cidade → grande cidade/capital) built in code per SettlementStyle
 * and tinted by the civ palette, at FIXED km size (camp ~3, aldeia ~5, vila ~8, cidade ~12, grande
 * ~18 km footprint). Growth: new buildings rise one by one inside timber scaffolds with dust; walls
 * replace the palisade; fields patchwork moves outward and follows the seasons. Chimney smoke,
 * camp fires, candle-lit windows at night (bloom), a warm night glow. Band camps glide along their
 * migrations (anchors are eased in a float texture, no rebuild).
 *
 * 4 draw calls (box kit, round kit, fields, puffs), all instanced; instance buffers are rebuilt only
 * when the visible set or a town's stage changes.
 */
import * as THREE from "three";
import type { FrameInfo, LayerContext, RenderLayer } from "../core/contract";
import { RENDER_ORDER, project, unproject, W } from "../core/contract";
import type { PolityInfo, SettlementBlock } from "../../sim/types";
import { SETTLEMENT_FLAG, SETTLEMENT_STAGE_POP, SETTLEMENT_STYLES } from "../../sim/types";
import { buildBoxKit, buildFieldKit, buildPuffKit, buildRoundKit } from "./geometry";
import { buildTownPlan, cityClearRadiusKm, GEO_BOX, MAT, STAGE_FOOTPRINT_KM, type TownPlan } from "./layout";
import { BUILD_FRAG, BUILD_VERT, FIELD_FRAG, FIELD_VERT, GROUND_FRAG, GROUND_VERT, PUFF_FRAG, PUFF_VERT, SHADOW_FRAG, SHADOW_VERT } from "./shaders";
import { FAKE_COLORS, fakeMode, fakeSettlements } from "./fake";
import { CANAL_CLEAR_KM, RIVER_FAR, RIVER_NEAR, RiverClearance } from "./rivers";
import { CLEAR_RADIUS_KM } from "../core/settleClear";
import { MARK_FRAG, MARK_VERT } from "./marks";
import { uTeiaFocus } from "../core/teiaFocus";
import { ARRIVAL_ID_BASE, ArrivalTrails, fakeArrivals, readArrivals, type ArrivalView } from "./arrivals";

const HIDE_STYLE = SETTLEMENT_STYLES.indexOf("hide");

/** Map standards draw above the miniatures and the political fills, below stamps, the cloud sea and labels. */
const MARK_ORDER = RENDER_ORDER.politicalFx - 1;

const SLOTS_PER_ROW = 256;
const NEVER = 1e9;
const LONG_AGO = -1e6;
/** Town footprint on screen (px) above which mid / close-up detail is drawn. */
const LOD1_PX = 26;
const LOD2_PX = 110;
/** Per-frame time (ms) for building town plans inside a rebuild, and for pre-building on spare frames. */
const PLAN_BUDGET_MS = 4;
/** Per-rebuild time (ms) for writing towns whose instances at the new LOD are not cached yet. */
const LOD_BUILD_MS = 3;
/** Visibility hysteresis: a miniature appears above this footprint (px) and goes below 0.85 of it. */
const VIS_PX = 1.5;
/** Minimum real seconds between instance rebuilds caused only by sim changes (see simDirty). */
const SIM_REBUILD_S = 0.6;
/** While deferred plans are still being built, rebuild the instances at most this often (s). */
const PENDING_REBUILD_S = 0.3;
const PLAN_WARM_MS = 2.5;
/** Night-light budget: neighbourhood radius (km) over which lit towns share their glow. */
const LIGHT_R_KM = 90;
/** Same, for the Atlas standards' candle glows (fixed screen size: they crowd over a wider area). */
const LIGHT_FAR_KM = 420;
/** Standards fade in / out over this many seconds when the declutter adds or drops them. */
const MARK_FADE_S = 0.45;

interface Town {
  id: number;
  slot: number;
  stage: number;
  /** Stage shown before the latest change (−1 = founded now, −2 = already there when first seen). */
  prevStage: number;
  growAt: number;
  style: number;
  flags: number;
  polity: number;
  lon: number;
  lat: number;
  /** Displayed anchor (eased toward lon/lat for mobile camps). */
  x: number;
  z: number;
  tx: number;
  tz: number;
  col: [number, number, number];
  tcol: [number, number, number];
  plan: TownPlan | null;
  seen: number;
  visible: boolean;
  /** The civ's Nume (temple form); 0 = none yet. */
  nume: number;
  /** Its estandarte is drawn (zoomed out: the miniature is too small to read). */
  marked: boolean;
  /** Level of detail drawn (0 landmarks, 1 houses, 2 close-up). */
  lod: number;
  /** Night-light budget 0..1 (dense regions share it, so lights never merge into a white mass). */
  light: number;
  /** Night-light budget over a wide area (standards seen from the Atlas). */
  lightFar: number;
  /** M2a-2: wall damage under siege shown (eased) and its target, 0..1 (1 = fallen: walls crumbled). */
  siege?: number;
  siegeT?: number;
  /**
   * The water layer surely narrows rivers to canals around this town (it owns the settlement mask
   * cells there). Otherwise the plan keeps houses off the full river bed.
   */
  canal: boolean;
  /** On-screen footprint px (draw priority when the instance budget is short). */
  px: number;
  /** Population progress inside its stage 0..1 (quantized): lots fill in, suburbs line the roads. */
  fill: number;
  prevFill: number;
  fillAt: number;
  /** Standard fade: shown since / hidden since (uAnimTime s) after screen-space decluttering. */
  markOn: number;
  markOff: number;
  /**
   * Instances last written for this town at each LOD (index = lod), valid while its plan, stage, fill,
   * slot and style are unchanged and no growth animation runs: crossing a detail level or the view
   * edge then copies them instead of walking the plan again (the old full rebuild cost 20–30 ms).
   */
  cache?: (TownCache | undefined)[];
}

interface TownCache {
  plan: TownPlan;
  stage: number;
  fill: number;
  slot: number;
  style: number;
  /** Instances per batch (CACHED_BATCHES order) and their attribute data. */
  n: number[];
  data: Float32Array[][];
  used: number;
}

/** Population progress inside a stage, quantized to sixths (a plan change every ~10% of growth). */
function fillOf(stage: number, pop: number): number {
  const lo = SETTLEMENT_STAGE_POP[stage] ?? 0;
  const hi = stage >= 4 ? lo * 2.5 : SETTLEMENT_STAGE_POP[stage + 1] ?? lo * 4;
  const f = Math.max(0, Math.min(1, (pop - lo) / Math.max(1, hi - lo)));
  return Math.floor(f * 6 + 1e-6) / 6;
}

/** A growable instanced batch (one InstancedBufferGeometry + named vec4 attributes). */
class Batch {
  readonly geo = new THREE.InstancedBufferGeometry();
  readonly mesh: THREE.Mesh;
  private cap = 0;
  data: Record<string, Float32Array> = {};
  count = 0;

  constructor(
    private kit: THREE.BufferGeometry,
    private names: string[],
    mat: THREE.ShaderMaterial,
    order: number,
    name: string,
  ) {
    for (const k of Object.keys(kit.attributes)) this.geo.setAttribute(k, kit.getAttribute(k));
    this.mesh = new THREE.Mesh(this.geo, mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = order;
    this.mesh.name = name;
    this.ensure(256);
    this.geo.instanceCount = 0;
  }

  ensure(n: number): void {
    if (n <= this.cap) return;
    let cap = Math.max(256, this.cap);
    while (cap < n) cap *= 2;
    for (const k of this.names) {
      const old = this.data[k];
      const arr = new Float32Array(cap * 4);
      if (old) arr.set(old);
      this.data[k] = arr;
    }
    if (this.cap > 0) this.geo.dispose(); // frees the old GPU buffers (re-uploaded below)
    for (const k of this.names) {
      const a = new THREE.InstancedBufferAttribute(this.data[k], 4);
      a.setUsage(THREE.DynamicDrawUsage);
      this.geo.setAttribute(k, a);
    }
    this.cap = cap;
  }

  push(...vals: number[][]): void {
    this.ensure(this.count + 1);
    const o = this.count * 4;
    for (let i = 0; i < this.names.length; i++) this.data[this.names[i]].set(vals[i], o);
    this.count++;
  }

  /** Appends `n` instances copied from per-attribute arrays (a town's cached instances). */
  append(src: Float32Array[], n: number): void {
    if (n <= 0) return;
    this.ensure(this.count + n);
    const o = this.count * 4;
    for (let i = 0; i < this.names.length; i++) this.data[this.names[i]].set(src[i], o);
    this.count += n;
  }

  /** Copies instances [from, count) out (per attribute), for the town cache. */
  slice(from: number): Float32Array[] {
    return this.names.map((k) => this.data[k].slice(from * 4, this.count * 4));
  }

  commit(): void {
    for (const k of this.names) {
      const a = this.geo.getAttribute(k) as THREE.InstancedBufferAttribute;
      a.clearUpdateRanges();
      a.addUpdateRange(0, Math.max(1, this.count) * 4);
      a.needsUpdate = true;
    }
    this.geo.instanceCount = this.count;
  }

  dispose(): void {
    this.geo.dispose();
    this.kit.dispose();
  }
}

class CitiesLayer implements RenderLayer {
  readonly name = "cities";
  readonly object = new THREE.Group();
  private ctx: LayerContext;
  private towns = new Map<number, Town>();
  private freeSlots: number[] = [];
  private nextSlot = 0;
  private slotData: Float32Array;
  private slotTex: THREE.DataTexture;
  private slotRows = 8;
  private tSlots: { value: THREE.DataTexture };
  private mats: THREE.ShaderMaterial[] = [];
  private box: Batch;
  private round: Batch;
  private fields: Batch;
  private puffs: Batch;
  private grounds: Batch;
  private shadows: Batch;
  private marks: Batch;
  private marksDirty = true;
  /** Screen-space decluttering of the standards: last run (time, view) and the next fade-out end. */
  private declutterAt = -1;
  private declutterKmpp = 0;
  private declutterX = 0;
  private declutterZ = 0;
  private declutterN = -1;
  private marksEndAt = NEVER;
  private v3 = new THREE.Vector3();
  private lastVersion = -1;
  private primed = false;
  private syncNo = 0;
  private dirty = true;
  private rebuildAt = NEVER;
  /**
   * Sim-driven changes of visible towns (stage, fill, style, faith): a full instance rebuild costs
   * 10-20 ms with ~1 000 towns on screen, and the sim streams snapshots several times a second, so
   * these coalesce to at most one rebuild per SIM_REBUILD_S (real time; growth animations are keyed
   * to their own timestamps, so a short delay only starts them a little advanced). View changes
   * (visibility, LOD) and removals still rebuild at once.
   */
  private simDirty = false;
  private simBuiltAt = -1e9;
  /**
   * Town plans are built lazily and cost ~1-10 ms each. Zooming across the threshold where hundreds of
   * towns become visible used to build them all in one frame (a multi-second hitch). Now a rebuild
   * builds new plans only until this deadline (performance.now() ms; biggest on screen first), the rest
   * follow over the next frames, and idle frames pre-build plans of towns about to become visible.
   */
  private planDeadline = Infinity;
  private planPending = false;
  /** Some towns were drawn at a cached neighbour LOD (build budget spent): rebuild next frame. */
  private lodPending = false;
  private warm: Town[] = [];
  private fake = fakeMode();
  private fakeT = 0;
  private fakeTick = 0;
  /** M2a-2 sieges: the ?warfake=1 demo cycle and a dev override per town. */
  private siegeFake = typeof window !== "undefined" && new URLSearchParams(window.location.search).get("warfake") === "1";
  private siegeDev = new Map<number, number>();
  private maxInstances: number;
  private xz = { x: 0, z: 0 };
  private ll = { lon: 0, lat: 0 };
  private riverClear: RiverClearance;
  /** Arriving bands (GDD §4 "Povos que chegam"): dotted trails and settle pops. */
  private trails: ArrivalTrails;

  constructor(ctx: LayerContext) {
    this.ctx = ctx;
    this.object.name = "cities";
    this.riverClear = new RiverClearance(ctx.assets.rivers);
    // build the river segment grid at load (~250 ms), not inside the first town plan of a zoom
    this.riverClear.near(0, 0);
    // dev hook: list the real towns whose plan contains a feature (harbour, citadel, archgate, …)
    if (typeof window !== "undefined") {
      (window as unknown as Record<string, unknown>).__topkingsCities = {
        find: (feature: string, minStage = 2) => this.debugFind(feature, minStage),
        /** M2a-2 dev: force a town's wall damage 0..1 (1 = fallen); a negative value clears the override. */
        siege: (id: number, dmg: number) => (dmg < 0 ? this.siegeDev.delete(id) : this.siegeDev.set(id, Math.min(1, dmg))) && true,
        trailCount: () => (this.trails.mesh.geometry as THREE.InstancedBufferGeometry).instanceCount,
        trailMat: () => this.trails.material,
        trailDebug: () => {
          const g = this.trails.mesh.geometry as THREE.InstancedBufferGeometry;
          const a = (g.getAttribute("iA") as THREE.InstancedBufferAttribute).array;
          const b = (g.getAttribute("iB") as THREE.InstancedBufferAttribute).array;
          const c = (g.getAttribute("iC") as THREE.InstancedBufferAttribute).array;
          return {
            n: g.instanceCount,
            visible: this.trails.mesh.visible && this.object.visible,
            inScene: !!this.trails.mesh.parent?.parent,
            first: [...Array(Math.min(4, g.instanceCount)).keys()].map((i) => [...a.slice(i * 4, i * 4 + 4), ...b.slice(i * 4, i * 4 + 4), ...c.slice(i * 4, i * 4 + 4)]),
            heads: this.heads.map((h) => [h.id, h.x, h.z]),
          };
        },
        /** Internals of one town (dev): stage, style, flags, visibility, LOD and its plan's part counts. */
        town: (id: number) => {
          const t = this.towns.get(id);
          if (!t) return null;
          const plan = t.visible ? this.planOf(t) : t.plan;
          const live = plan ? plan.parts.filter((p) => p.lod <= t.lod && p.minStage <= t.stage && t.stage <= p.maxStage) : [];
          return {
            stage: t.stage,
            style: t.style,
            flags: t.flags,
            polity: t.polity,
            visible: t.visible,
            lod: t.lod,
            px: t.px,
            x: t.x,
            z: t.z,
            tx: t.tx,
            tz: t.tz,
            parts: plan?.parts.length ?? -1,
            live: live.length,
            liveFill: live.filter((p) => t.stage > p.minStage || t.fill >= p.fill).length,
            fill: t.fill,
            emitters: plan?.emitters.length ?? -1,
            grounds: plan?.grounds.length ?? -1,
          };
        },
        arrivals: () =>
          [...this.arrivalTown.values()].map((id) => {
            const t = this.towns.get(id);
            return t ? { id, lon: t.lon, lat: t.lat } : null;
          }),
      };
    }
    this.maxInstances = ctx.quality === "low" ? 9000 : ctx.quality === "mid" ? 18000 : 30000;
    this.slotData = new Float32Array(SLOTS_PER_ROW * 2 * 4 * this.slotRows);
    this.slotTex = this.makeSlotTex();
    this.tSlots = { value: this.slotTex };
    const base = { ...ctx.uniforms, tSlots: this.tSlots } as unknown as Record<string, THREE.IUniform>;
    const mk = (vert: string, frag: string, extra: Record<string, THREE.IUniform>, opts: Partial<THREE.ShaderMaterialParameters> = {}) => {
      const m = new THREE.ShaderMaterial({ uniforms: { ...base, ...extra }, vertexShader: vert, fragmentShader: frag, ...opts });
      this.mats.push(m);
      return m;
    };
    const boxMat = mk(BUILD_VERT, BUILD_FRAG, { uKit: { value: 0 } }, { side: THREE.DoubleSide });
    const roundMat = mk(BUILD_VERT, BUILD_FRAG, { uKit: { value: 1 } }, { side: THREE.DoubleSide });
    const fieldMat = mk(FIELD_VERT, FIELD_FRAG, {}, { polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 });
    const puffMat = mk(PUFF_VERT, PUFF_FRAG, {}, {
      transparent: true,
      depthWrite: false,
      blending: THREE.CustomBlending,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneMinusSrcAlphaFactor,
      blendSrcAlpha: THREE.OneFactor,
      blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
    });
    const groundMat = mk(GROUND_VERT, GROUND_FRAG, {}, {
      transparent: true,
      depthWrite: false,
      blending: THREE.CustomBlending,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneMinusSrcAlphaFactor,
      blendSrcAlpha: THREE.OneFactor,
      blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
    });
    // soft contact shadows multiply the ground under and beside each building
    const shadowMat = mk(SHADOW_VERT, SHADOW_FRAG, {}, {
      transparent: true,
      depthWrite: false,
      blending: THREE.CustomBlending,
      blendEquation: THREE.AddEquation,
      blendSrc: THREE.DstColorFactor,
      blendDst: THREE.ZeroFactor,
      blendSrcAlpha: THREE.ZeroFactor,
      blendDstAlpha: THREE.OneFactor,
    });
    const B = ["iA", "iB", "iC", "iD"];
    this.box = new Batch(buildBoxKit(), B, boxMat, RENDER_ORDER.cities, "cities.box");
    this.round = new Batch(buildRoundKit(), B, roundMat, RENDER_ORDER.cities, "cities.round");
    this.fields = new Batch(buildFieldKit(), ["iA", "iB", "iD"], fieldMat, RENDER_ORDER.cities - 1, "cities.fields");
    this.puffs = new Batch(buildPuffKit(), ["iA", "iB", "iD"], puffMat, RENDER_ORDER.cities + 1, "cities.puffs");
    const markMat = mk(MARK_VERT, MARK_FRAG, { uTeiaFocus }, {
      transparent: true,
      depthTest: false,
      depthWrite: false,
      blending: THREE.CustomBlending,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneMinusSrcAlphaFactor,
      blendSrcAlpha: THREE.OneFactor,
      blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
    });
    this.marks = new Batch(buildPuffKit(), ["iA", "iB"], markMat, MARK_ORDER, "cities.marks");
    // the town ground goes under the rivers (a river crossing the town stays visible, its banks bridged)
    this.grounds = new Batch(buildFieldKit(14), ["iA", "iB", "iD", "iC", "iE"], groundMat, RENDER_ORDER.rivers - 1, "cities.grounds");
    this.shadows = new Batch(buildPuffKit(), ["iA", "iB", "iD"], shadowMat, RENDER_ORDER.cities - 1, "cities.shadows");
    for (const b of [this.grounds, this.fields, this.shadows, this.box, this.round, this.puffs, this.marks]) this.object.add(b.mesh);
    this.trails = new ArrivalTrails({ ...ctx.uniforms } as unknown as Record<string, THREE.IUniform>);
    this.object.add(this.trails.mesh);
  }

  private makeSlotTex(): THREE.DataTexture {
    const t = new THREE.DataTexture(this.slotData, SLOTS_PER_ROW * 2, this.slotRows, THREE.RGBAFormat, THREE.FloatType);
    t.minFilter = THREE.NearestFilter;
    t.magFilter = THREE.NearestFilter;
    t.generateMipmaps = false;
    t.needsUpdate = true;
    return t;
  }

  private allocSlot(): number {
    const s = this.freeSlots.pop() ?? this.nextSlot++;
    if (s >= this.slotRows * SLOTS_PER_ROW) {
      const rows = this.slotRows * 2;
      const data = new Float32Array(SLOTS_PER_ROW * 2 * 4 * rows);
      data.set(this.slotData);
      this.slotData = data;
      this.slotRows = rows;
      this.slotTex.dispose();
      this.slotTex = this.makeSlotTex();
      this.tSlots.value = this.slotTex;
    }
    return s;
  }

  /**
   * Wall damage targets (docs/M2-SPEC.md §7.3): 1 − wallHp/wallHpMax of every active siege (progress for
   * unwalled towns), 1 once fallen (the walls crumble). `?warfake=1`: every 5th walled town cycles through
   * a siege; `__topkingsCities.siege(id, dmg)` overrides (dev).
   */
  private syncSieges(now: number): void {
    const sieges = this.ctx.sim.snapshot?.sieges;
    const target = new Map<number, number>();
    if (sieges) {
      for (const g of sieges) {
        if (g.state === "lifted") continue;
        const dmg = g.state === "fallen" ? 1 : g.wallHpMax > 0 ? 1 - g.wallHp / g.wallHpMax : g.progress;
        target.set(g.settlementId, Math.max(0, Math.min(1, dmg)));
      }
    }
    if (this.siegeFake) {
      for (const t of this.towns.values()) {
        if (t.stage < 2 || t.id % 5 !== 0) continue;
        // a slow cycle: walls hold, crack, break, crumble, then stand again (rebuilt) for the next demo
        const ph = (now * 0.05 + (t.id % 13) / 13) % 1;
        target.set(t.id, ph < 0.8 ? ph / 0.8 : 1);
      }
    }
    for (const [id, d] of this.siegeDev) target.set(id, d);
    for (const t of this.towns.values()) {
      const d = target.get(t.id) ?? 0;
      if ((t.siegeT ?? 0) === d) continue;
      // crumbled walls are rebuilt off-screen-time: a town freed after the fall shows them whole again
      t.siegeT = d;
      if (d === 0 && (t.siege ?? 0) >= 0.999) t.siege = 0;
    }
  }

  private writeSlot(t: Town, alive: boolean): void {
    const o = t.slot * 8;
    const d = this.slotData;
    d[o] = t.x;
    d[o + 1] = t.z;
    d[o + 2] = alive ? 1 + Math.min(t.siege ?? 0, 0.999) : 0;
    d[o + 3] = t.light;
    d[o + 4] = t.col[0] / 255;
    d[o + 5] = t.col[1] / 255;
    d[o + 6] = t.col[2] / 255;
    d[o + 7] = t.lightFar;
  }

  // ---------------------------------------------------------------- data in

  /** Polity → its Nume (temple form of its towns). */
  private numeOf = new Map<number, number>();

  private source(f: FrameInfo): { block: SettlementBlock; colors: (id: number) => [number, number, number]; arrivals: ArrivalView[] } | null {
    const snap = this.ctx.sim.snapshot;
    if (this.fake) this.fakeT += f.dt;
    if (snap && snap.settlements.count > 0) {
      if (snap.seq === this.lastVersion) return null;
      this.lastVersion = snap.seq;
      const map = new Map<number, PolityInfo>();
      for (const p of snap.polities) map.set(p.id, p);
      this.numeOf.clear();
      for (const p of snap.polities) this.numeOf.set(p.id, p.numeId);
      const colors = (id: number): [number, number, number] => {
        const p = map.get(id);
        return p ? [p.color[0], p.color[1], p.color[2]] : [150, 140, 130];
      };
      // dev: with ?w2fake the fake arrivals walk over the real world until the sim publishes its own
      const real = readArrivals(snap) ?? [];
      return { block: snap.settlements, colors, arrivals: real.length > 0 || !this.fake ? real : fakeArrivals(this.fakeT, this.fake) };
    }
    if (!this.fake) return null;
    this.fakeTick += f.dt;
    if (this.fakeTick < 0.25 && this.primed) return null;
    this.fakeTick = 0;
    return {
      block: fakeSettlements(this.fakeT, this.fake),
      colors: (id) => FAKE_COLORS[id] ?? [150, 140, 130],
      arrivals: fakeArrivals(this.fakeT, this.fake),
    };
  }

  /** Trek key → the town drawing its camp (the sim's own camp, or an injected one). */
  private arrivalTown = new Map<number, number>();
  /** Towns that are arriving camps (standards always drawn, prioritised). */
  private arrivalSet = new Set<number>();

  /**
   * Peoples on the move (GDD §4 "Povos que chegam"): their camp is the sim's own stage-0 settlement
   * when it is in the block, otherwise (fakes) a mobile stage-0 camp is injected here. A trek that
   * leaves the list settled: gold ring + dust where its camp stood.
   */
  private syncArrivals(list: ArrivalView[], stamp: number, now: number): void {
    const live = new Set<number>();
    this.arrivalSet.clear();
    for (const a of list) {
      live.add(a.id);
      this.trails.origin(a.id, a.originLon, a.originLat, a.toLon, a.toLat);
      const own = a.settlementId ? this.towns.get(a.settlementId) : undefined;
      if (own) {
        own.tcol = a.color;
        if (this.arrivalTown.get(a.id) !== own.id) this.marksDirty = true;
        this.arrivalTown.set(a.id, own.id);
        this.arrivalSet.add(own.id);
        continue;
      }
      const id = ARRIVAL_ID_BASE + (a.id % 0x3fffffff);
      this.arrivalTown.set(a.id, id);
      this.arrivalSet.add(id);
      project(a.lon, a.lat, this.xz);
      let t = this.towns.get(id);
      if (!t) {
        t = {
          id,
          slot: this.allocSlot(),
          stage: 0,
          prevStage: -2,
          growAt: now,
          style: HIDE_STYLE,
          flags: SETTLEMENT_FLAG.mobile,
          polity: 0,
          lon: a.lon,
          lat: a.lat,
          x: this.xz.x,
          z: this.xz.z,
          tx: this.xz.x,
          tz: this.xz.z,
          col: [a.color[0], a.color[1], a.color[2]],
          tcol: a.color,
          nume: 0,
          plan: null,
          seen: stamp,
          visible: false,
          marked: false,
          lod: 0,
          light: 1,
          lightFar: 1,
          canal: false,
          px: 0,
          fill: 0,
          prevFill: 0,
          fillAt: LONG_AGO,
          markOn: LONG_AGO,
          markOff: LONG_AGO,
        };
        this.towns.set(id, t);
        this.dirty = true;
        continue;
      }
      t.seen = stamp;
      t.tcol = a.color;
      let tx = this.xz.x;
      tx += W * Math.round((t.x - tx) / W);
      t.tx = tx;
      t.tz = this.xz.z;
      t.lon = a.lon;
      t.lat = a.lat;
    }
    for (const [key, townId] of this.arrivalTown) {
      if (live.has(key)) continue;
      const t = this.towns.get(townId);
      if (t) this.trails.settle(t.x, t.z, t.col, now);
      this.trails.forget(key);
      this.arrivalTown.delete(key);
      this.marksDirty = true;   // its standard stops walking
    }
  }

  private sync(block: SettlementBlock, colors: (id: number) => [number, number, number], now: number, arrivals: ArrivalView[] = []): void {
    const stamp = ++this.syncNo;
    for (let i = 0; i < block.count; i++) {
      const id = block.id[i];
      let t = this.towns.get(id);
      const stage = block.stage[i];
      const lon = block.lon[i];
      const lat = block.lat[i];
      project(lon, lat, this.xz);
      if (!t) {
        const col = colors(block.polityId[i]);
        t = {
          id,
          slot: this.allocSlot(),
          stage,
          prevStage: this.primed ? -1 : -2,
          growAt: now,
          style: block.style[i],
          flags: block.flags[i],
          polity: block.polityId[i],
          lon,
          lat,
          x: this.xz.x,
          z: this.xz.z,
          tx: this.xz.x,
          tz: this.xz.z,
          col: [col[0], col[1], col[2]],
          tcol: col,
          nume: this.numeFor(block.polityId[i]),
          plan: null,
          seen: stamp,
          visible: false,
          marked: false,
          lod: 0,
          light: 1,
          lightFar: 1,
          canal: false,
          px: 0,
          fill: fillOf(stage, block.pop[i]),
          prevFill: 0,
          fillAt: LONG_AGO,
          markOn: LONG_AGO,
          markOff: LONG_AGO,
        };
        t.prevFill = t.fill;
        // a town that arrives having just grown plays its last stage-up
        if (!this.primed && block.flags[i] & SETTLEMENT_FLAG.grew && stage > 0) t.prevStage = stage - 1;
        this.towns.set(id, t);
        // not drawn until the view pass marks it visible (which sets dirty itself)
      } else {
        if (stage !== t.stage) {
          t.prevStage = t.stage;
          t.stage = stage;
          t.growAt = now;
          if (t.visible) this.simDirty = true;
        }
        if (block.style[i] !== t.style) {
          t.style = block.style[i];
          t.plan = null;
          if (t.visible) this.simDirty = true;
        }
        if ((block.flags[i] ^ t.flags) & SETTLEMENT_FLAG.capital) {
          t.plan = null;
          if (t.visible) this.simDirty = true;
        }
        const fill = fillOf(stage, block.pop[i]);
        if (fill !== t.fill) {
          // a stage-up plays its own growth; a fill change inside a stage grows the new lots / suburbs
          const stageUp = t.growAt === now;
          t.prevFill = stageUp ? fill : t.fill;
          t.fill = fill;
          t.fillAt = stageUp ? LONG_AGO : now;
          if (t.visible) this.simDirty = true;
        }
        t.flags = block.flags[i];
        t.polity = block.polityId[i];
        // a town that changes faith (conquest, conversion) rebuilds its temple
        const nume = this.numeFor(t.polity);
        if (nume !== t.nume && t.stage >= 3) {
          t.plan = null;
          if (t.visible) this.simDirty = true;
        }
        t.nume = nume;
        t.tcol = colors(t.polity);
        t.seen = stamp;
        // wrap-safe target (camps crossing ±180)
        let tx = this.xz.x;
        tx += W * Math.round((t.x - tx) / W);
        t.tx = tx;
        t.tz = this.xz.z;
        t.lon = lon;
        t.lat = lat;
        // a settlement that jumps far (founding elsewhere, id reuse): snap
        if (Math.hypot(t.tx - t.x, t.tz - t.z) > 400) {
          t.x = t.tx;
          t.z = t.tz;
        }
      }
    }
    this.syncArrivals(arrivals, stamp, now);
    for (const [id, t] of this.towns) {
      if (t.seen !== stamp) {
        this.writeSlot(t, false);
        this.freeSlots.push(t.slot);
        this.towns.delete(id);
        if (t.visible) this.dirty = true;
      }
    }
    this.primed = true;
    this.computeLightBudget();
    this.computeCanals();
  }

  /**
   * Night-light budget per town: lit towns in a crowded region share a fixed amount of glow, so a late
   * era's dense heartland reads as many warm points instead of one blown-out white-gold mass.
   */
  private computeLightBudget(): void {
    const near = this.budgetAt(LIGHT_R_KM);
    const far = this.budgetAt(LIGHT_FAR_KM);
    for (const t of this.towns.values()) {
      const l = near.get(t) ?? 1;
      const lf = far.get(t) ?? 1;
      if (Math.abs(l - t.light) > 0.01 || Math.abs(lf - t.lightFar) > 0.01) {
        t.light = l;
        t.lightFar = lf;
        this.writeSlot(t, true);
      }
    }
  }

  /**
   * A town can count on the water layer's canal only where it wins the settlement clearance mask
   * (core/settleClear.ts: per ~19.5 km cell the largest clearing disc wins): no other town with an
   * equal or larger disc may reach its cells. Fake data has no mask at all.
   */
  private computeCanals(): void {
    const real = !!this.ctx.sim.snapshot && this.ctx.sim.snapshot.settlements.count > 0;
    const cell = 60;
    const grid = new Map<number, Town[]>();
    const key = (i: number, j: number) => (i + 4096) * 8192 + (j + 4096);
    if (real) {
      for (const t of this.towns.values()) {
        const k = key(Math.floor(t.tx / cell), Math.floor(t.tz / cell));
        let a = grid.get(k);
        if (!a) grid.set(k, (a = []));
        a.push(t);
      }
    }
    for (const t of this.towns.values()) {
      let ok = real;
      if (ok) {
        const ci = Math.floor(t.tx / cell);
        const cj = Math.floor(t.tz / cell);
        const mine = CLEAR_RADIUS_KM[t.stage] ?? 0;
        search: for (let i = -1; i <= 1; i++) {
          for (let j = -1; j <= 1; j++) {
            for (const o of grid.get(key(ci + i, cj + j)) ?? []) {
              if (o === t) continue;
              const theirs = CLEAR_RADIUS_KM[o.stage] ?? 0;
              if (theirs < mine) continue;
              // their disc + one mask cell (~20 km) + our built radius
              if (Math.hypot(o.tx - t.tx, o.tz - t.tz) < theirs + 21 + cityClearRadiusKm(4)) {
                ok = false;
                break search;
              }
            }
          }
        }
      }
      if (ok !== t.canal) {
        t.canal = ok;
        if (t.plan) {
          t.plan = null;
          this.dirty = true;
        }
      }
    }
  }

  /** Share of glow each town keeps given its lit neighbours within `radius` km (1 = alone). */
  private budgetAt(radius: number): Map<Town, number> {
    const cell = radius;
    const grid = new Map<number, Town[]>();
    const key = (i: number, j: number) => (i + 4096) * 8192 + (j + 4096);
    for (const t of this.towns.values()) {
      const k = key(Math.floor(t.tx / cell), Math.floor(t.tz / cell));
      let a = grid.get(k);
      if (!a) grid.set(k, (a = []));
      a.push(t);
    }
    const r2 = cell * cell;
    const out = new Map<Town, number>();
    for (const t of this.towns.values()) {
      const ci = Math.floor(t.tx / cell);
      const cj = Math.floor(t.tz / cell);
      let w = 0;
      for (let i = -1; i <= 1; i++) {
        for (let j = -1; j <= 1; j++) {
          const a = grid.get(key(ci + i, cj + j));
          if (!a) continue;
          for (const o of a) {
            if (o === t) continue;
            const dx = o.tx - t.tx;
            const dz = o.tz - t.tz;
            const d2 = dx * dx + dz * dz;
            if (d2 > r2) continue;
            const sz = o.stage + 1;
            w += sz * sz * (1 - d2 / r2);
          }
        }
      }
      const self = (t.stage + 1) * (t.stage + 1);
      out.set(t, Math.max(0.12, Math.min(1, Math.sqrt((self + 6) / (self + 6 + w)))));
    }
    return out;
  }

  private numeFor(polity: number): number {
    // fake data has no Numes: each fake polity gets its own temple form
    return this.fake ? polity : this.numeOf.get(polity) ?? 0;
  }

  /** Dev hook: towns (stage ≥ minStage, biggest first) whose plan has the feature tag; "*" lists all. */
  private debugFind(feature: string, minStage: number) {
    const out: { id: number; lon: number; lat: number; stage: number; style: number; features: string[] }[] = [];
    const list = [...this.towns.values()].filter((t) => t.stage >= minStage && !(t.flags & SETTLEMENT_FLAG.mobile));
    list.sort((a, b) => b.stage - a.stage);
    for (const t of list.slice(0, 2500)) {
      const plan = this.planOf(t);
      // stage-bound tags ("archgate@2-2") count only when the town's current stage shows them
      const has = plan.features.some((f) => {
        if (f === feature) return true;
        if (!f.startsWith(feature + "@")) return false;
        const [lo, hi] = f.slice(feature.length + 1).split("-").map(Number);
        return t.stage >= lo && t.stage <= hi;
      });
      if (feature === "*" || has) out.push({ id: t.id, lon: t.lon, lat: t.lat, stage: t.stage, style: t.style, features: plan.features });
      if (out.length >= 60) break;
    }
    return out;
  }

  /** The town's plan, or null (and a rebuild queued) when this frame's plan-building budget is spent. */
  private planOrDefer(t: Town): TownPlan | null {
    if (t.plan) return t.plan;
    if (performance.now() > this.planDeadline) {
      this.planPending = true;
      return null;
    }
    return this.planOf(t);
  }

  private planOf(t: Town): TownPlan {
    if (t.plan) return t.plan;
    const style = SETTLEMENT_STYLES[t.style] ?? "timber";
    const ax = t.tx;
    const az = t.tz;
    const segs = this.riverClear.near(t.lon, t.lat);
    const land = (dx: number, dz: number) => {
      unproject(ax + dx, az + dz, this.ll);
      return this.ctx.assets.isLand(this.ll.lon, this.ll.lat);
    };
    // as the water layer draws it: a quayed canal inside the town core, the full bed (at its closest-zoom
    // stroke) beyond; fields keep off the bed as drawn at the near Campanha (small rivers are wider there)
    const loc = RiverClearance.local(segs, ax, az);
    const wet = (dx: number, dz: number, canal: boolean) =>
      !RiverClearance.clearLocal(loc, ax + dx, az + dz, 0.04, canal ? CANAL_CLEAR_KM : undefined, RIVER_NEAR);
    const bed = (dx: number, dz: number) => !RiverClearance.clearLocal(loc, ax + dx, az + dz, 0.1, undefined, RIVER_FAR);
    // a town whose anchor sits in the sea moves to the nearest dry shore (a river instead runs THROUGH
    // the town: the plan keeps its houses off the water and bridges it)
    let ox = 0;
    let oz = 0;
    if (style !== "stilts" && !land(0, 0)) {
      search: for (let r = 1.5; r <= 9; r += 1.5) {
        for (let i = 0; i < 12; i++) {
          const a = (i / 12) * Math.PI * 2;
          if (land(Math.cos(a) * r, Math.sin(a) * r) && land(Math.cos(a) * (r + 1.2), Math.sin(a) * (r + 1.2))) {
            ox = Math.cos(a) * (r + 0.6);
            oz = Math.sin(a) * (r + 0.6);
            break search;
          }
        }
      }
    }
    // roads leave toward the nearest neighbours (up to 4 within ~160 km)
    const near: { d: number; a: number }[] = [];
    for (const o of this.towns.values()) {
      if (o === t || o.stage < 1 || o.flags & SETTLEMENT_FLAG.mobile) continue;
      let dx = o.tx - t.tx;
      dx -= W * Math.round(dx / W);
      const dz = o.tz - t.tz;
      const d = Math.hypot(dx, dz);
      if (d < 160 && d > 4) near.push({ d, a: Math.atan2(dz, dx) });
    }
    near.sort((p, q) => p.d - q.d);
    // the river's course through the town (an oval town stretches along it)
    let riverDir: number | undefined;
    {
      let best = 7;
      for (const sg of segs) {
        let px = ax + ox;
        px += W * Math.round((sg[0] - px) / W);
        const ex = sg[2] - sg[0];
        const ez = sg[3] - sg[1];
        const l2 = ex * ex + ez * ez;
        if (l2 <= 0) continue;
        const u = Math.max(0, Math.min(1, ((px - sg[0]) * ex + (az + oz - sg[1]) * ez) / l2));
        const d = Math.hypot(sg[0] + ex * u - px, sg[1] + ez * u - (az + oz));
        if (d < best) {
          best = d;
          riverDir = Math.atan2(ez, ex);
        }
      }
    }
    // ground height as the close zooms shape it (hills: a citadel / acropolis)
    const heightAt = (dx: number, dz: number) => {
      unproject(ax + dx + ox, az + dz + oz, this.ll);
      return this.ctx.assets.groundKmAt(this.ll.lon, this.ll.lat, 60);
    };
    // temple form: the Nume's (stable per Nume), else the culture's style tradition
    const temple = t.nume > 0 ? Math.floor(((Math.imul(t.nume, 2654435761) >>> 0) / 4294967296) * 5) : -1;
    // open water as the water layer draws it: the sea always (its coast follows the land mask), a lake
    // only inside its drawn shore (all-water SDF; the coarse mask can be far wider than the lake drawn)
    // only inside its drawn shore AND below the town: the lake surface sits at a low shore level and the
    // terrain above it shows as a sand rim (a shallow reservoir's mask can reach the walls, all dry sand)
    let townKm = NaN;
    const openWater = (dx: number, dz: number) => {
      const a = this.ctx.assets;
      if (Number.isNaN(townKm)) {
        unproject(ax + ox, az + oz, this.ll);
        townKm = a.groundKmAt(this.ll.lon, this.ll.lat, 60);
      }
      unproject(ax + dx + ox, az + dz + oz, this.ll);
      if (a.coastDistKm(this.ll.lon, this.ll.lat) < 2) return true;
      return a.shoreDistKm(this.ll.lon, this.ll.lat) < -0.6 && a.groundKmAt(this.ll.lon, this.ll.lat, 60) < townKm - 0.008;
    };
    const plan = buildTownPlan(t.id, style, (dx, dz) => land(dx + ox, dz + oz), {
      riverDir,
      openWater,
      heightAt,
      temple,
      wet: segs.length ? (dx, dz, canal) => wet(dx + ox, dz + oz, canal) : undefined,
      isRiverBed: segs.length ? (dx, dz) => bed(dx + ox, dz + oz) : undefined,
      canal: t.canal,
      anchor: [-ox, -oz],
      coastal: (t.flags & SETTLEMENT_FLAG.coastal) !== 0,
      capital: (t.flags & SETTLEMENT_FLAG.capital) !== 0,
      roads: near.slice(0, 6).map((n) => n.a),
    });
    if (ox !== 0 || oz !== 0) {
      for (const p of [...plan.parts, ...plan.fields, ...plan.emitters, ...plan.grounds]) {
        p.dx += ox;
        p.dz += oz;
      }
      plan.heart = [plan.heart[0] + ox, plan.heart[1] + oz];
    }
    t.plan = plan;
    return plan;
  }

  // ---------------------------------------------------------------- instances

  private rebuild(now: number): void {
    const batches = [this.box, this.round, this.fields, this.puffs, this.grounds, this.shadows];
    for (const b of batches) b.count = 0;
    // dev A/B: window.__tkCityCacheOff = true walks every plan again (the pre-cache behaviour)
    const useCache = (globalThis as { __tkCityCacheOff?: boolean }).__tkCityCacheOff !== true;
    const buildEnd = performance.now() + LOD_BUILD_MS;
    let lodLeft = false;
    let budget = this.maxInstances;
    let nextEnd = NEVER;
    // biggest on screen first: when the budget runs short, the far small towns go, not the close-up
    const list: Town[] = [];
    for (const t of this.towns.values()) if (t.visible) list.push(t);
    list.sort((a, b) => b.px - a.px);
    this.planDeadline = performance.now() + PLAN_BUDGET_MS;
    for (const t of list) {
      const plan = this.planOrDefer(t);
      if (!plan) continue;
      const s = t.stage;
      const ps = t.prevStage;
      const L = t.lod;
      const animStage = ps >= -1 && now - t.growAt < 14;
      const animFill = !animStage && now - t.fillAt < 14;
      const animating = animStage || animFill;
      const f = t.fill;
      // a part stands at stage st with fill fl (lots and suburbs of a stage need population)
      const shows = (min: number, max: number, need: number, st: number, fl: number) => min <= st && st <= max && (st > min || fl >= need);
      const showsF = (min: number, max: number, fmax: number, st: number, fl: number) => min <= st && st <= max && !(st >= 2 && fl > fmax);
      // what stood before the change being animated (stage-up: the old stage; fill: the old fill)
      const before = (min: number, max: number, need: number) =>
        animStage ? ps >= 0 && shows(min, max, need, ps, f) : animFill ? shows(min, max, need, s, t.prevFill) : shows(min, max, need, s, f);
      const t0 = animStage ? t.growAt : t.fillAt;
      const cacheOk = (c: TownCache | undefined) => !!c && c.plan === plan && c.stage === s && c.fill === f && c.slot === t.slot && c.style === t.style;
      if (useCache && !animating) {
        let c = t.cache?.[L];
        let hit = cacheOk(c);
        // over this rebuild's budget: draw the town at a detail level already cached and finish it later
        if (!hit && performance.now() > buildEnd && t.cache) {
          for (const alt of [L - 1, L + 1, L - 2, L + 2]) {
            if (cacheOk(t.cache[alt])) {
              c = t.cache[alt];
              hit = true;
              lodLeft = true;
              break;
            }
          }
        }
        if (hit && c) {
          for (let i = 0; i < batches.length; i++) batches[i].append(c.data[i], c.n[i]);
          budget -= c.used;
          if (budget <= 0) break;
          continue;
        }
      }
      const starts = batches.map((b) => b.count);
      const budget0 = budget;
      // stagger: new parts rise one by one; at most ~7 s for a whole stage
      let newCount = 0;
      if (animating) for (const p of plan.parts) if (p.lod <= L && shows(p.minStage, p.maxStage, p.fill, s, f) && !before(p.minStage, p.maxStage, p.fill)) newCount++;
      const step = newCount > 0 ? Math.min(0.12, 7 / newCount) : 0;
      let k = 0;
      let dust = 0;
      const style = t.style;
      for (const p of plan.parts) {
        if (p.lod > L) continue;
        const alive = shows(p.minStage, p.maxStage, p.fill, s, f);
        const wasAlive = before(p.minStage, p.maxStage, p.fill);
        let born = LONG_AGO;
        let dies = NEVER;
        if (alive) {
          if (animating && !wasAlive) born = t0 + 0.3 + step * k++;
        } else if (animating && wasAlive) {
          dies = t0 + 0.2;
        } else continue;
        if (budget-- <= 0) break;
        const b = p.geo === GEO_BOX ? this.box : this.round;
        const seed = ((t.id * 131 + k * 17 + p.order * 7 + Math.floor(p.dx * 97)) % 997 + 997) % 997 / 997;
        b.push([p.dx, p.dz, p.rot, t.slot], [p.w, p.d, p.h, p.roofH], [p.mat, p.shape, p.stilt, seed], [born, dies, style, p.lift]);
        // contact shadow (close-ups): grounded, solid parts only
        if (L >= 2 && p.lift === 0 && p.mat !== MAT.flag && p.mat !== MAT.deck && p.mat !== MAT.hull && p.w > 0.08) {
          const tall = p.h + p.roofH * 0.6 + p.stilt;
          this.shadows.push([p.dx, p.dz, p.rot, t.slot], [p.w, p.d, tall, p.geo], [born, dies, p.stilt > 0.012 ? 1 : 0, 0]);
          budget--;
        }
        if (born > LONG_AGO && dust < 24 && (k & 1) === 0) {
          dust++;
          this.puffs.push([p.dx, p.dz, t.slot, 2], [0.0, Math.max(p.w, p.d) * 0.7, 0, seed], [born, NEVER, 0, 0]);
        }
      }
      for (const g of plan.grounds) {
        const alive = g.stage === s;
        const wasAlive = g.stage === ps;
        if (!alive && !(animStage && wasAlive)) continue;
        const born = alive && animStage && !wasAlive && ps >= 0 ? t.growAt : LONG_AGO;
        const dies = alive ? NEVER : t.growAt + 1.2;
        const sh = g.shape;
        this.grounds.push([g.dx, g.dz, g.rot, t.slot], [g.r, g.stage, style, (t.id % 97) / 97], [born, dies, 0, 0], [sh[0], sh[1], sh[2], sh[3]], [sh[4], sh[5], sh[6], sh[7]]);
        budget--;
      }
      for (const fl of plan.fields) {
        const alive = showsF(fl.minStage, fl.maxStage, fl.fillMax, s, f);
        const wasAlive = animStage ? ps >= 0 && showsF(fl.minStage, fl.maxStage, fl.fillMax, ps, f) : animFill ? showsF(fl.minStage, fl.maxStage, fl.fillMax, s, t.prevFill) : alive;
        let born = LONG_AGO;
        let dies = NEVER;
        if (alive) {
          if (animating && !wasAlive) born = t0 + 0.5 + ((fl.dx * 13.1 + fl.dz * 7.3) % 1 + 1) % 1 * 3;
        } else if (animating && wasAlive) dies = t0;
        else continue;
        if (budget-- <= 0) break;
        this.fields.push([fl.dx, fl.dz, fl.rot, t.slot], [fl.w, fl.d, fl.crop, ((fl.dx * 3.7 + fl.dz) % 1 + 1) % 1], [born, dies, style, 0]);
      }
      let e = 0;
      for (const em of plan.emitters) {
        if (em.lod > L || !shows(em.minStage, em.maxStage, em.fill, s, f)) continue;
        const born = animating && !before(em.minStage, em.maxStage, em.fill) ? t0 + 2 + 0.3 * e : LONG_AGO;
        const n = em.kind === 1 ? 3 : em.kind === 4 ? 1 : 5;
        for (let i = 0; i < n; i++) {
          const size = em.kind === 1 ? 0.12 : em.kind === 4 ? 0.07 : 0.2;
          this.puffs.push([em.dx, em.dz, t.slot, em.kind], [em.h, size, i / n, (e * 0.37 + i * 0.11) % 1], [born, NEVER, 0, 0]);
        }
        if (em.kind === 1) this.puffs.push([em.dx, em.dz, t.slot, 0], [em.h + 0.01, 0.2, 0.5, 0.3], [born, NEVER, 0, 0]);
        e++;
      }
      if (s >= 1) this.puffs.push([plan.heart[0], plan.heart[1], t.slot, 3], [0, STAGE_FOOTPRINT_KM[s] * 0.5, 0, 0], [animStage ? t.growAt : LONG_AGO, NEVER, 0, 0]);
      if (animating) nextEnd = Math.min(nextEnd, t0 + 14.5);
      if (budget <= 0) break;
      if (useCache && !animating) {
        if (!t.cache) t.cache = [];
        t.cache[L] = {
          plan,
          stage: s,
          fill: f,
          slot: t.slot,
          style: t.style,
          n: batches.map((b, i) => b.count - starts[i]),
          data: batches.map((b, i) => b.slice(starts[i])),
          used: budget0 - budget,
        };
      }
    }
    for (const b of batches) b.commit();
    this.planDeadline = Infinity;
    this.rebuildAt = nextEnd;
    // towns drawn at a stand-in detail level: write the rest on the next frames
    if (lodLeft) this.lodPending = true;
  }

  private rebuildMarks(now: number): void {
    const m = this.marks;
    m.count = 0;
    let end = NEVER;
    for (const t of this.towns.values()) {
      // shown, or fading out after the declutter dropped it
      const fading = !t.marked && now - t.markOff < MARK_FADE_S;
      if (!t.marked && !fading) continue;
      if (fading) end = Math.min(end, t.markOff + MARK_FADE_S);
      const cap = t.flags & SETTLEMENT_FLAG.capital ? 1 : 0;
      // pop only for a real stage-up seen live (not on load or for a new founding)
      const grewAt = t.prevStage >= 0 && t.stage > t.prevStage ? t.growAt : LONG_AGO;
      m.push([t.slot, t.stage, cap, grewAt], [(t.id % 997) / 997, t.markOn, t.marked ? NEVER : t.markOff, this.arrivalSet.has(t.id) ? 1 : 0]);
    }
    m.commit();
    this.marksEndAt = end;
  }

  /**
   * Standards are a map symbol at a fixed screen size: where towns crowd (late eras, the Atlas) keep
   * only the most important one per ~30–46 px neighbourhood (capitals, then bigger stages) so the
   * banners, their candle glows and the realm names never pile into an unreadable wall. Dropped
   * standards fade out, new ones fade in.
   */
  private declutter(cands: Town[], f: FrameInfo, now: number): void {
    const kmpp = f.view.kmPerPixel;
    const cell = kmpp > 8 ? 46 : kmpp > 3 ? 40 : 32;
    const cam = f.camera3;
    const vw = f.view.viewportWidth;
    const vh = f.view.viewportHeight;
    const prio = (t: Town) => (t.flags & SETTLEMENT_FLAG.capital ? 10 : 0) + (this.arrivalSet.has(t.id) ? 4 : 0) + t.stage + t.fill * 0.5 + (t.marked ? 0.25 : 0);
    cands.sort((a, b) => prio(b) - prio(a) || a.id - b.id);
    const grid = new Map<number, [number, number][]>();
    const keep = new Set<Town>();
    const v = this.v3;
    for (const t of cands) {
      const x = t.x + W * Math.round((f.view.centerX - t.x) / W);
      v.set(x, 0, t.z).project(cam);
      const sx = (v.x * 0.5 + 0.5) * vw;
      const sy = (0.5 - v.y * 0.5) * vh;
      const ci = Math.floor(sx / cell);
      const cj = Math.floor(sy / cell);
      let free = true;
      for (let i = -1; i <= 1 && free; i++) {
        for (let j = -1; j <= 1 && free; j++) {
          for (const [px, py] of grid.get((ci + i) * 4096 + cj + j) ?? []) {
            // a little wider across than tall: the banners hang, their names sit beside them
            if (Math.abs(px - sx) < cell * 0.9 && Math.abs(py - sy) < cell * 0.75) {
              free = false;
              break;
            }
          }
        }
      }
      if (!free) continue;
      keep.add(t);
      const k = ci * 4096 + cj;
      let a = grid.get(k);
      if (!a) grid.set(k, (a = []));
      a.push([sx, sy]);
    }
    const candSet = new Set(cands);
    for (const t of this.towns.values()) {
      const on = keep.has(t);
      if (on === t.marked) continue;
      this.marksDirty = true;
      t.marked = on;
      if (on) {
        t.markOn = now;
        t.markOff = NEVER;
      } else {
        // fade out where it was decluttered; gone at once when it left the view
        t.markOff = candSet.has(t) ? now : LONG_AGO;
      }
    }
  }

  update(f: FrameInfo): void {
    const now = f.uniforms.uAnimTime.value;
    const src = this.source(f);
    if (src) this.sync(src.block, src.colors, now, src.arrivals);
    this.updateTrails(f, now);
    if (this.towns.size === 0) {
      if (this.box.count + this.round.count + this.fields.count + this.puffs.count + this.grounds.count + this.marks.count > 0) {
        this.towns.clear();
        this.rebuild(now);
        this.rebuildMarks(now);
      }
      return;
    }
    // ease anchors (migrating camps) and colours (a town changing hands)
    const kPos = 1 - Math.exp(-f.dt * 1.2);
    const kCol = 1 - Math.exp(-f.dt * 2.0);
    const v = f.view;
    const b = v.visibleBoundsXZ;
    const mx = (b.maxX - b.minX) * 0.15 + 20;
    const mz = (b.maxZ - b.minZ) * 0.15 + 20;
    const kmpp = Math.max(1e-6, v.kmPerPixel);
    // standards: fewer and only the bigger towns when zoomed far out (capitals always)
    const minMarkStage = kmpp > 14 ? 3 : kmpp > 5 ? 2 : kmpp > 2 ? 1 : 0;
    let slotsChanged = false;
    const cands: Town[] = [];
    const warm = this.warm;
    warm.length = 0;
    this.syncSieges(now);
    const kSiege = 1 - Math.exp(-f.dt * 1.5);
    for (const t of this.towns.values()) {
      let changed = src !== null;
      const st = t.siegeT ?? 0;
      if ((t.siege ?? 0) !== st) {
        const cur = t.siege ?? 0;
        t.siege = Math.abs(st - cur) < 0.004 ? st : cur + (st - cur) * kSiege;
        changed = true;
      }
      if (t.x !== t.tx || t.z !== t.tz) {
        t.x += (t.tx - t.x) * kPos;
        t.z += (t.tz - t.z) * kPos;
        if (Math.abs(t.tx - t.x) + Math.abs(t.tz - t.z) < 0.01) {
          t.x = t.tx;
          t.z = t.tz;
        }
        changed = true;
      }
      for (let c = 0; c < 3; c++) {
        const d = t.tcol[c] - t.col[c];
        if (d !== 0) {
          t.col[c] = Math.abs(d) < 0.5 ? t.tcol[c] : t.col[c] + d * kCol;
          changed = true;
        }
      }
      // visibility: in view (any wrap copy); miniature at least ~1.5 px wide, standard while < ~44 px
      const footPx = (STAGE_FOOTPRINT_KM[t.stage] ?? 3) / kmpp;
      const x = t.x + W * Math.round((v.centerX - t.x) / W);
      const inView = x > b.minX - mx && x < b.maxX + mx && t.z > b.minZ - mz && t.z < b.maxZ + mz;
      // (a migrating camp stays "visible" far out: its standard is the only thing that shows it there)
      const vis = inView && (footPx > VIS_PX * (t.visible ? 0.85 : 1) || this.arrivalSet.has(t.id));
      if (vis !== t.visible) {
        t.visible = vis;
        this.dirty = true;
      }
      t.px = footPx;
      // about to become visible (zooming in): pre-build its plan on a spare frame
      if (!vis && !t.plan && footPx > 0.35 && inView) warm.push(t);
      // level of detail with hysteresis (no flicker at the threshold)
      const lod = footPx > LOD2_PX * (t.lod >= 2 ? 0.85 : 1) ? 2 : footPx > LOD1_PX * (t.lod >= 1 ? 0.85 : 1) ? 1 : 0;
      if (lod !== t.lod) {
        t.lod = lod;
        if (vis) this.dirty = true;
      }
      const arriving = this.arrivalSet.has(t.id);
      if (inView && footPx < (arriving ? 150 : 44) && (t.stage >= minMarkStage || (t.flags & SETTLEMENT_FLAG.capital) !== 0 || arriving)) cands.push(t);
      if (changed) {
        this.writeSlot(t, true);
        slotsChanged = true;
      }
    }
    if (slotsChanged) this.slotTex.needsUpdate = true;
    // declutter the standards when the view or the candidate set changed (at most 5× a second)
    const moved = Math.hypot(v.centerX - this.declutterX, v.centerZ - this.declutterZ) / kmpp > 24 || Math.abs(Math.log(kmpp / Math.max(1e-6, this.declutterKmpp))) > 0.06;
    if ((moved || cands.length !== this.declutterN || src !== null) && now - this.declutterAt > 0.2) {
      this.declutterAt = now;
      this.declutterKmpp = kmpp;
      this.declutterX = v.centerX;
      this.declutterZ = v.centerZ;
      this.declutterN = cands.length;
      this.declutter(cands, f, now);
    }
    if (now >= this.marksEndAt) this.marksDirty = true;
    const wall = performance.now() / 1000;
    if (this.simDirty && wall - this.simBuiltAt >= SIM_REBUILD_S) this.dirty = true;
    if (this.lodPending) {
      this.lodPending = false;
      this.dirty = true;
    }
    if (this.dirty || now >= this.rebuildAt) {
      this.simDirty = false;
      this.simBuiltAt = wall;
      this.marksDirty = this.marksDirty || this.dirty;
      this.dirty = false;
      this.rebuild(now);
      this.slotTex.needsUpdate = true;
    }
    if (this.marksDirty) {
      this.marksDirty = false;
      this.rebuildMarks(now);
    }
    if (this.planPending) {
      // plans left over by the budget: build them here on their own budget (no instance rebuild per
      // frame, which costs 10-20 ms with many towns on screen); one rebuild once they are all ready,
      // or every PENDING_REBUILD_S so the closest ones still pop in while a big batch is pending
      const end = performance.now() + PLAN_BUDGET_MS;
      let left = false;
      for (const t of this.towns.values()) {
        if (!t.visible || t.plan) continue;
        if (performance.now() > end) {
          left = true;
          break;
        }
        this.planOf(t);
      }
      if (!left || wall - this.simBuiltAt >= PENDING_REBUILD_S) {
        this.planPending = false;
        this.dirty = true;
      }
    } else if (warm.length > 0) {
      warm.sort((a, b) => b.px - a.px);
      const end = performance.now() + PLAN_WARM_MS;
      for (const t of warm) {
        this.planOf(t);
        if (performance.now() > end) break;
      }
    }
    warm.length = 0;
  }

  private heads: { id: number; x: number; z: number; col: [number, number, number] }[] = [];

  private updateTrails(f: FrameInfo, now: number): void {
    this.heads.length = 0;
    for (const [key, townId] of this.arrivalTown) {
      const t = this.towns.get(townId);
      if (t) this.heads.push({ id: key, x: t.x, z: t.z, col: t.col });
    }
    this.trails.update(this.heads, Math.max(1e-6, f.view.kmPerPixel), now);
  }

  dispose(): void {
    this.trails.dispose();
    if (typeof window !== "undefined") delete (window as unknown as Record<string, unknown>).__topkingsCities;
    for (const b of [this.box, this.round, this.fields, this.puffs, this.grounds, this.shadows, this.marks]) b.dispose();
    for (const m of this.mats) m.dispose();
    this.slotTex.dispose();
  }
}

export function createCitiesLayer(ctx: LayerContext): RenderLayer | null {
  return new CitiesLayer(ctx);
}
