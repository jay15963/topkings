/**
 * The map renderer — "Maquete Iluminada" (M0-SPEC Renderer). render-core owns this file.
 *
 * Public API (kept from the stub): constructor(canvas, world, opts), update(dt, time),
 * flyTo(lon, lat, widthKm?), getSceneStats(), resize(), dispose(); plus requestGyro().
 *
 * Owns the three.js renderer/scene/camera, the shared uniforms, the terrain, the layer registry
 * (src/game/render/layers.ts) and the optional post pipeline. GameRoot drives update() once per frame.
 */
import * as THREE from "three";
import type { CameraState, SceneStats, TimeState, ZoomBand } from "../core/types";
import type { WorldData } from "../world/WorldData";
import type { FrameInfo, LayerContext, PostPipeline, Quality, RenderLayer, SharedUniforms, SimFeed } from "./core/contract";
import { UnitPickRegistry } from "./core/picking";
import type { RoutePlan } from "../sim/types";
import { FIELD_FLAG, SIM_W, type MapMode, type SimSnapshot, type SimStatic } from "../sim/types";
import {
  DAY_SECONDS,
  LOCK_SUN_DIR,
  bandValueForWidth,
  cycleRateForSpeed,
  dayLockForSpeed,
  exaggerationForWidth,
  skyFadeForWidth,
  zoomForWidth,
} from "./core/contract";
import { HALF_W, W, project, unproject, wrapLon } from "./core/projection";
import { CameraRig } from "./core/camera";
import { createSharedUniforms } from "./core/uniforms";
import { SettlementClearance } from "./core/settleClear";
import { DPR_CAP, DynamicResolution, detectQuality } from "./core/quality";
import { IOMAR_SRGB, TerrainLayer } from "./terrain/TerrainLayer";
import { LAYER_FACTORIES, POST_FACTORY } from "./layers";

export interface WorldRendererOptions {
  onTwoFingerTap?: () => void;
  onBandChange?: (band: ZoomBand, previous: ZoomBand) => void;
  onCamera?: (camera: CameraState) => void;
  reducedMotion?: boolean;
  /** M1: single tap/click on the map (no drag) at a ground point. M2a: `unitId` = unit under the finger (0 = none). */
  onTap?: (lon: number, lat: number, clientX: number, clientY: number, unitId: number, unitIds?: number[]) => void;
  /** M1: a snapshot is no longer needed by any layer: return its buffers to the worker pool. */
  onSnapshotRelease?: (snapshot: SimSnapshot) => void;
  /**
   * M2a drag-from-unit (docs/M2-SPEC.md §9.3): a drag that starts on one of the player's units. `unitId`
   * is the unit pressed; "move" while dragging, "end" on release (the destination), "cancel" otherwise.
   */
  onUnitDrag?: (unitId: number, lon: number, lat: number, clientX: number, clientY: number, phase: "move" | "end" | "cancel") => void;
}

/** View-side sim state the lead's wiring sets (WorldRenderer.setSimView). */
export interface SimViewState {
  mapMode: MapMode;
  reveal: boolean;
  followPolity: number;
  followLineage: number;
  selectedPolity: number;
  silence: number;
  // M2a
  playerPolity: number;
  selectedArmy: number;
  routePreview: RoutePlan | null;
}

/** Mutable implementation of the read-only SimFeed contract. */
type MutableSimFeed = { -readonly [K in keyof SimFeed]: SimFeed[K] };

interface DevParams {
  cam?: [number, number, number];
  day?: number;
  hour?: number;
  paused: boolean;
  layers?: Set<string>;
  quality?: Quality;
  freeze?: number;
  /** Dev: cosmetic speed 1..5 for the renderer's day clock / day lock (does not touch the sim). */
  speed?: number;
}

function readParams(): DevParams {
  const p: DevParams = { paused: false };
  if (typeof window === "undefined") return p;
  const q = new URLSearchParams(window.location.search);
  const nums = (s: string | null) => (s ? s.split(",").map(Number) : null);
  const cam = nums(q.get("cam"));
  if (cam && cam.length >= 2 && cam.every(Number.isFinite)) p.cam = [cam[0], cam[1], cam[2] ?? 6000];
  const num = (k: string) => {
    const v = q.get(k);
    return v !== null && v !== "" && Number.isFinite(Number(v)) ? Number(v) : undefined;
  };
  p.day = num("day");
  p.hour = num("hour");
  p.freeze = num("freeze");
  const sp = num("speed");
  if (sp !== undefined) p.speed = Math.max(1, Math.min(5, Math.round(sp)));
  p.paused = q.get("paused") === "1";
  const layers = q.get("layers");
  if (layers) p.layers = new Set(layers.split(",").map((s) => s.trim()));
  const ql = q.get("quality");
  if (ql === "low" || ql === "mid" || ql === "high") p.quality = ql;
  return p;
}

const DEG = Math.PI / 180;
const LOCK_SUN = new THREE.Vector3(...LOCK_SUN_DIR);

/**
 * CPU mirror of GLSL sunDirAt(ll): local sun direction (x east, y up, z south), blended toward the
 * fixed afternoon sun LOCK_SUN_DIR by dayLock (speeds 4–5: always day).
 */
function sunDirAt(lon: number, lat: number, subLon: number, subLat: number, dayLock: number, out: THREE.Vector3): THREE.Vector3 {
  const lam = lon * DEG;
  const phi = lat * DEG;
  const dl = subLon - lam;
  const cd = Math.cos(subLat);
  const sd = Math.sin(subLat);
  const cp = Math.cos(phi);
  const sp = Math.sin(phi);
  const cl = Math.cos(dl);
  out.set(cd * Math.sin(dl), sd * sp + cd * cp * cl, -(sd * cp - cd * sp * cl));
  if (dayLock <= 0) return out;
  out.lerp(LOCK_SUN, dayLock);
  const l = out.length();
  return l > 1e-4 ? out.multiplyScalar(1 / l) : out.copy(LOCK_SUN);
}
/** CPU mirror of GLSL daylightAt (raw elevation → 0 night … 1 day, lifted to 1 by dayLock). */
function daylight(rawSunY: number, dayLock: number): number {
  const d = smoothstep(-0.105, 0.07, rawSunY);
  return d + (1 - d) * dayLock;
}
const smoothstep = (a: number, b: number, v: number) => {
  const t = Math.min(1, Math.max(0, (v - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

export class WorldRenderer {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly uniforms: SharedUniforms;
  readonly rig: CameraRig;
  readonly quality: Quality;
  private terrain: TerrainLayer;
  private layers: RenderLayer[] = [];
  private post: PostPipeline | null = null;
  private ctx: LayerContext;
  /** Settlement clearing discs for the vegetation (M1 integration). */
  private readonly settleClear = new SettlementClearance();
  private simFeed: MutableSimFeed = {
    snapshot: null,
    version: 0,
    static: null,
    mapMode: "reinos",
    reveal: false,
    followPolity: 0,
    followLineage: 0,
    selectedPolity: 0,
    silence: 0,
    sinceSnapshot: 0,
    playerPolity: 0,
    selectedArmy: 0,
    routePreview: null,
    clockDay: 0,
  };
  /** M2a: drawn units for taps (the armies layer fills it every update). */
  private readonly picks = new UnitPickRegistry();
  /** True once a rendered frame has run every layer's update() with the current snapshot. */
  private snapshotConsumed = true;
  /** M2a: last full ArmyInfo.name per unit id (names arrive as deltas, §3.2). */
  private readonly armyNames = new Map<number, string>();
  /** M2a: the own unit a drag-from-unit started on (0 = none). */
  private dragUnit = 0;
  private onSnapshotRelease?: (snapshot: SimSnapshot) => void;
  private params: DevParams;
  private reducedMotion: boolean;
  private dyn = new DynamicResolution();
  private disposed = false;
  /**
   * Shader warm-up (0 = layers loading, 1 = compiling, 2 = compiled, waiting for the warm draw, 3 = done).
   * Most layers stay hidden until a zoom band shows them, so their programs used to compile (and, on
   * ANGLE/D3D, finish their draw-time variants) on the first frame they appeared: multi-second hitches
   * at the first crossing of each level of detail. See prewarm() / warmDraw().
   */
  private warmState = 0;
  /** Late materials (layers that build meshes when sim data arrives): seen, compiling, ready to draw. */
  private warmSeen = new WeakSet<THREE.Material>();
  private warmReady: THREE.Object3D[] = [];
  private warmScanT = 0;
  private contextLost = false;

  private cameraState: CameraState = { lon: 30, lat: 25, widthKm: 12000, band: "atlas", bandBlend: 0 };
  private lastBand: ZoomBand;
  private lastCamEmit = 0;
  private lastCamSig = "";
  private frame: FrameInfo;
  private time: TimeState = {
    day: 0,
    speed: 1,
    paused: false,
    yearAS: 4000,
    dayOfYear: 0,
    yearFrac: 0,
    effectiveDaysPerSecond: 0,
  };
  private dayOffset: number | null = null;
  /** Cosmetic clock phase: UTC hours, unwrapped (advanced by animDt · 24/DAY_SECONDS · eased cycle rate). */
  private utcPhase: number | null = null;
  private cycleRate = 1;
  private dayLock = 0;
  private cloudAmount = 1;
  private clockPrimed = false;
  private seasonDayUnwrapped: number | null = null;
  private pauseEased = 0;
  private animTime = 0;
  private realTime = 0;
  private pendingDt = 0;
  private frameParity = 0;
  private fpsAcc = 0;
  private fpsFrames = 0;
  private fps = 60;
  private lastRenderT = 0;
  private statsT = 0;
  private stats = { sea: 0.6, night: 0, mountain: 0.1 };
  private gyro = new THREE.Vector2();
  private gyroTarget = new THREE.Vector2();
  private gyroActive = false;
  private gyroBase: number | null = null;
  private cssW = 1;
  private cssH = 1;
  private v3 = new THREE.Vector3();
  private ll = { lon: 0, lat: 0 };
  private corner = new THREE.Vector3();
  private disposers: (() => void)[] = [];

  constructor(
    private canvas: HTMLCanvasElement,
    private world: WorldData,
    private opts: WorldRendererOptions = {},
  ) {
    this.params = readParams();
    this.reducedMotion = !!opts.reducedMotion;
    this.quality = this.params.quality ?? detectQuality();
    this.dyn.enabled = this.params.quality === undefined && this.params.freeze === undefined;

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      // The post pipeline does its own AA (4x MSAA scene target on "high", FXAA in the composite
      // otherwise) and draws the canvas with one fullscreen triangle, so a multisampled default
      // framebuffer would only cost memory/bandwidth. Keep it only when post is disabled
      // (?layers= without "post"); if post fails at runtime the map renders un-antialiased.
      antialias: this.quality !== "low" && !this.layerAllowed("post"),
      alpha: false,
      powerPreference: "high-performance",
      stencil: false,
      preserveDrawingBuffer: false,
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.NoToneMapping;
    this.renderer.setClearColor(new THREE.Color(IOMAR_SRGB), 1);
    this.renderer.info.autoReset = true;

    this.uniforms = createSharedUniforms(world.textures, this.reducedMotion);
    this.uniforms.tSettleClear.value = this.settleClear.texture;
    this.rig = new CameraRig(canvas, {
      onTwoFingerTap: () => opts.onTwoFingerTap?.(),
      onTap: (lon, lat, cx, cy) => {
        const id = this.pickUnitAt(cx, cy);
        opts.onTap?.(lon, lat, cx, cy, id, id ? this.picks.lastCandidates() : []);
      },
      unitPress: (cx, cy) => {
        this.dragUnit = opts.onUnitDrag ? this.ownUnitAt(cx, cy) : 0;
        return this.dragUnit !== 0;
      },
      onUnitDrag: (lon, lat, cx, cy, phase) => {
        if (this.dragUnit) opts.onUnitDrag?.(this.dragUnit, lon, lat, cx, cy, phase);
        if (phase !== "move") this.dragUnit = 0;
      },
      reducedMotion: this.reducedMotion,
      groundY: (x, z) => this.groundYAt(x, z),
    });
    this.ctx = {
      assets: world,
      uniforms: this.uniforms,
      three: { renderer: this.renderer, scene: this.scene, camera: this.rig.camera },
      quality: this.quality,
      reducedMotion: this.reducedMotion,
      sim: this.simFeed,
      picks: this.picks,
    };
    this.onSnapshotRelease = opts.onSnapshotRelease;
    this.terrain = new TerrainLayer(this.ctx);
    if (this.layerAllowed("terrain")) this.scene.add(this.terrain.object);

    this.frame = {
      dt: 0,
      animDt: 0,
      time: this.time,
      camera: this.cameraState,
      view: {
        centerX: 0,
        centerZ: 0,
        centerLon: 0,
        centerLat: 0,
        widthKm: 1,
        heightKm: 1,
        tilt: 0,
        visibleBoundsXZ: { minX: 0, maxX: 0, minZ: 0, maxZ: 0 },
        wrapOffsets: [0],
        kmPerPixel: 1,
        viewportWidth: 1,
        viewportHeight: 1,
      },
      uniforms: this.uniforms,
      renderer: this.renderer,
      camera3: this.rig.camera,
      quality: this.quality,
    };

    this.resize();
    const [lon, lat, w] = this.params.cam ?? [20, 30, 24000];
    this.rig.setView(lon, lat, w);
    this.lastBand = this.rig.band;
    if (this.params.freeze !== undefined) this.animTime = this.params.freeze;

    const onLost = (e: Event) => {
      e.preventDefault();
      this.contextLost = true;
    };
    const onRestored = () => {
      this.contextLost = false;
      this.resize();
    };
    canvas.addEventListener("webglcontextlost", onLost);
    canvas.addEventListener("webglcontextrestored", onRestored);
    this.disposers.push(() => {
      canvas.removeEventListener("webglcontextlost", onLost);
      canvas.removeEventListener("webglcontextrestored", onRestored);
    });
    const onHover = (e: PointerEvent) => {
      if (this.gyroActive || e.pointerType !== "mouse") return;
      this.gyroTarget.set((e.clientX / Math.max(1, window.innerWidth)) * 2 - 1, (e.clientY / Math.max(1, window.innerHeight)) * 2 - 1);
    };
    window.addEventListener("pointermove", onHover);
    this.disposers.push(() => window.removeEventListener("pointermove", onHover));

    void this.loadLayers().then(() => this.prewarm());
    this.installDevHooks();
  }

  // ------------------------------------------------------------------ public API

  /** Advance animations and draw one frame. */
  update(dt: number, time: TimeState): void {
    if (this.disposed) return;
    this.time = time;
    this.frame.time = time;
    this.pendingDt += dt;
    const paused = time.paused || this.params.paused;
    const capped = (paused || this.rig.idleSeconds > 20) && this.rig.idleSeconds > 0.6 && !this.rig.flying;
    this.frameParity ^= 1;
    if (capped && this.frameParity === 1) return;
    const fdt = Math.min(0.1, this.pendingDt);
    this.pendingDt = 0;
    if (this.contextLost) return;

    // fps
    const now = performance.now();
    if (this.lastRenderT) {
      const iv = (now - this.lastRenderT) / 1000;
      this.fpsAcc += iv;
      this.fpsFrames++;
      if (this.fpsAcc >= 0.5) {
        this.fps = this.fpsFrames / this.fpsAcc;
        this.fpsAcc = 0;
        this.fpsFrames = 0;
      }
      if (this.dyn.sample(iv, capped)) this.applyPixelRatio();
    }
    this.lastRenderT = now;

    this.rig.update(fdt);
    this.writeUniforms(fdt, time, paused);
    this.writeView();
    this.simFeed.sinceSnapshot += fdt;
    this.simFeed.clockDay = time.day;
    this.uniforms.uSilence.value = this.simFeed.silence;

    for (const l of this.layers) {
      try {
        l.update(this.frame);
      } catch (err) {
        console.error(`[render] layer ${l.name} update failed`, err);
      }
    }
    this.terrain.update(this.frame);
    this.snapshotConsumed = true;
    this.post?.update?.(this.frame);
    if (this.warmState === 2) this.warmDraw();
    else if (this.warmState === 3) this.warmLate(fdt);
    if (this.post) this.post.render(this.scene, this.rig.camera);
    else this.renderer.render(this.scene, this.rig.camera);

    this.emitEvents(now);
    this.statsT += fdt;
    if (this.statsT > 0.25) {
      this.statsT = 0;
      this.computeStats();
    }
  }

  flyTo(lon: number, lat: number, widthKm?: number): void {
    this.rig.flyTo(lon, lat, widthKm);
  }

  // ------------------------------------------------------------------ M1 sim feed (lead wiring)

  /** Static world info from the worker's "ready". */
  setSimStatic(s: SimStatic): void {
    this.simFeed.static = s;
  }

  /**
   * A new snapshot from the worker. The previous one is released to the pool right away if a rendered
   * frame already consumed it; otherwise (two snapshots between frames) its one-shot data — transfers,
   * events, flipped/transfer field bits — is merged into the new one so no layer misses an animation.
   */
  private lastCityTerritory: SimSnapshot["cityTerritory"] = null;
  private lastCityTerritoryCells: SimSnapshot["cityTerritoryCells"] = null;
  private lastCityRevolt: SimSnapshot["cityRevolt"] = null;
  /** Every settlement name seen (view only) and the layer count when the full list was last sent. */
  private allNames = new Map<number, string>();
  private namesLayers = -1;

  pushSimSnapshot(s: SimSnapshot): void {
    // M2a §3.2: ArmyInfo.name is delta-only ("" = unchanged); fill it back before any layer/UI reads it.
    if (s.armies) this.fillArmyNames(s.armies);
    // Towns clear the forest around them (read now: the buffers go back to the pool later).
    if (s.settlements.count > 0 && this.settleClear.update(s.settlements, performance.now() / 1000)) {
      this.uniforms.uSettleClear.value = 1;
    }
    const prev = this.simFeed.snapshot;
    if (prev && prev !== s) {
      if (!this.snapshotConsumed) mergeOneShots(prev, s);
      this.onSnapshotRelease?.(prev);
    }
    // GDD §6f city and revolt layers (structured-cloned, absent = unchanged): every snapshot carries the
    // latest one, so a layer created after the first snapshot (layers load one by one) still gets them.
    // Consumers compare by reference.
    if (s.cityTerritory) {
      this.lastCityTerritory = s.cityTerritory;
      this.lastCityTerritoryCells = s.cityTerritoryCells ?? null;
    } else if (this.lastCityTerritory) {
      s.cityTerritory = this.lastCityTerritory;
      s.cityTerritoryCells = this.lastCityTerritoryCells;
    }
    if (s.cityRevolt) this.lastCityRevolt = s.cityRevolt;
    else if (this.lastCityRevolt) s.cityRevolt = this.lastCityRevolt;
    // Settlement names are deltas after the first snapshot. Layers load one by one, so a layer created
    // after the first (full) list never learned the names of towns that already existed (the player's
    // camp that later became the capital lost its plate until a reload). Keep every name here and send
    // the full list again on the first snapshot after a layer was added.
    const sn = s.settlementNames;
    if (sn) for (let i = 0; i < sn.length; i++) this.allNames.set(sn[i].id, sn[i].name);
    if (this.layers.length !== this.namesLayers) {
      this.namesLayers = this.layers.length;
      const full: { id: number; name: string }[] = [];
      for (const [id, name] of this.allNames) full.push({ id, name });
      s.settlementNames = full;
    }
    this.simFeed.snapshot = s;
    this.simFeed.version++;
    this.simFeed.sinceSnapshot = 0;
    this.snapshotConsumed = false;
  }

  /** View-side sim state (map mode, reveal, follow, selection, Silêncio progress). Partial updates. */
  setSimView(v: Partial<SimViewState>): void {
    Object.assign(this.simFeed, v);
  }

  /**
   * M2a: the unit drawn under a client point (screen-space radius, every wrap copy), 0 = none. Own units
   * win over foreign ones; a repeated tap on a stack cycles from the currently selected unit (§9.3).
   */
  pickUnitAt(clientX: number, clientY: number): number {
    if (!this.picks.count) return 0;
    const feed = this.simFeed;
    const player = feed.playerPolity;
    const armies = feed.snapshot?.armies;
    const fleets = feed.snapshot?.fleets;
    // fleets pick as −fleetId (army and fleet ids share numbers): an own fleet is "own" too
    const isOwn = player
      ? (id: number) => (id < 0 ? !!fleets?.some((f) => f.id === -id && f.polityId === player) : !!armies?.some((a) => a.id === id && a.polityId === player))
      : undefined;
    return this.picks.pick(
      this.rig.camera,
      this.canvas.getBoundingClientRect(),
      clientX,
      clientY,
      this.frame.view.wrapOffsets,
      undefined,
      isOwn,
      feed.selectedArmy,
    );
  }

  /** The player's unit under a client point (drag-from-unit), 0 = none / not ours. */
  private ownUnitAt(clientX: number, clientY: number): number {
    const player = this.simFeed.playerPolity;
    const armies = this.simFeed.snapshot?.armies;
    if (!player || !armies) return 0;
    const id = this.pickUnitAt(clientX, clientY);
    return id && armies.some((a) => a.id === id && a.polityId === player) ? id : 0;
  }

  private fillArmyNames(list: NonNullable<SimSnapshot["armies"]>): void {
    const cache = this.armyNames;
    for (const a of list) {
      if (a.name) cache.set(a.id, a.name);
      else {
        const n = cache.get(a.id);
        if (n !== undefined) a.name = n;
      }
    }
    // Forget dead units now and then (ids are not reused within a session, so this is only memory).
    if (cache.size > list.length * 2 + 64) {
      const live = new Set<number>();
      for (const a of list) live.add(a.id);
      for (const id of cache.keys()) if (!live.has(id)) cache.delete(id);
    }
  }

  /** Put the camera at once (resume from a save). */
  setView(lon: number, lat: number, widthKm: number): void {
    this.rig.setView(lon, lat, widthKm);
  }

  /** Read-only view of the feed (UI/debug). */
  get sim(): SimFeed {
    return this.simFeed;
  }

  getSceneStats(): SceneStats {
    return {
      camera: this.cameraState,
      seaFraction: this.stats.sea,
      nightFraction: this.stats.night,
      mountainFraction: this.stats.mountain,
      fps: Math.round(this.fps),
    };
  }

  resize(): void {
    const r = this.canvas.getBoundingClientRect();
    this.cssW = Math.max(1, Math.round(r.width || window.innerWidth));
    this.cssH = Math.max(1, Math.round(r.height || window.innerHeight));
    this.rig.setViewport(this.cssW, this.cssH);
    this.applyPixelRatio();
  }

  /**
   * Ask for device-orientation access (iOS needs a user gesture) so gold specular follows the
   * phone's tilt. Safe to call anywhere; resolves true when gyro data will flow.
   */
  async requestGyro(): Promise<boolean> {
    if (typeof window === "undefined" || typeof DeviceOrientationEvent === "undefined") return false;
    const DOE = DeviceOrientationEvent as unknown as { requestPermission?: () => Promise<string> };
    try {
      if (typeof DOE.requestPermission === "function") {
        const res = await DOE.requestPermission();
        if (res !== "granted") return false;
      }
    } catch {
      return false;
    }
    const onOrient = (e: DeviceOrientationEvent) => {
      if (e.gamma === null || e.beta === null) return;
      if (this.gyroBase === null) this.gyroBase = e.beta;
      this.gyroActive = true;
      const landscape = window.innerWidth > window.innerHeight;
      const a = landscape ? e.beta - this.gyroBase : e.gamma;
      const b = landscape ? e.gamma : e.beta - this.gyroBase;
      this.gyroTarget.set(Math.max(-1, Math.min(1, a / 30)), Math.max(-1, Math.min(1, b / 30)));
    };
    window.addEventListener("deviceorientation", onOrient);
    this.disposers.push(() => window.removeEventListener("deviceorientation", onOrient));
    return true;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.settleClear.dispose();
    for (const d of this.disposers) d();
    this.disposers = [];
    this.rig.dispose();
    for (const l of this.layers) {
      try {
        l.dispose();
      } catch (err) {
        console.error(`[render] layer ${l.name} dispose failed`, err);
      }
    }
    this.layers = [];
    this.post?.dispose();
    this.post = null;
    this.terrain.dispose();
    const t = this.world.textures;
    for (const tex of [t.elevation, t.surface, t.aux, t.snow, t.climate, t.koppen, t.ocean]) tex.dispose();
    this.uniforms.uCloudShadow.value.dispose();
    this.renderer.dispose();
    if (typeof window !== "undefined") {
      const w = window as unknown as { __topkingsRender?: { renderer: WorldRenderer } };
      if (w.__topkingsRender?.renderer === this) delete w.__topkingsRender;
    }
  }

  // ------------------------------------------------------------------ internals

  private layerAllowed(name: string): boolean {
    return !this.params.layers || this.params.layers.has(name);
  }

  private async loadLayers(): Promise<void> {
    for (const entry of LAYER_FACTORIES) {
      if (!this.layerAllowed(entry.name)) continue;
      try {
        const layer = await entry.factory(this.ctx);
        if (this.disposed) {
          layer?.dispose();
          return;
        }
        if (!layer) continue;
        this.scene.add(layer.object);
        this.layers.push(layer);
        layer.resize?.(this.renderer.domElement.width, this.renderer.domElement.height, this.renderer.getPixelRatio());
        if (entry.name === "water") this.uniforms.uWaterLayer.value = 1;
      } catch (err) {
        console.error(`[render] layer factory "${entry.name}" failed; continuing without it`, err);
      }
    }
    if (!this.layerAllowed("post")) return;
    try {
      const post = await POST_FACTORY(this.ctx);
      if (this.disposed) {
        post?.dispose();
        return;
      }
      if (post) {
        this.post = post;
        post.resize(this.renderer.domElement.width, this.renderer.domElement.height, this.renderer.getPixelRatio());
      }
    } catch (err) {
      console.error("[render] post factory failed; rendering directly", err);
    }
  }

  /** Compile every material of the scene, hidden ones included, off the main thread where supported. */
  private async prewarm(): Promise<void> {
    if (this.disposed || this.warmState !== 0) return;
    this.warmState = 1;
    try {
      await this.renderer.compileAsync(this.scene, this.rig.camera);
    } catch (err) {
      console.warn("[render] shader prewarm failed; continuing", err);
    }
    if (!this.disposed) this.warmState = 2;
  }

  /**
   * One throwaway draw of everything (hidden objects shown, empty instanced batches given one instance,
   * culling off) through the real pipeline, right before the real frame overwrites it, so each program
   * meets its real geometry layout and render targets once at load instead of mid-zoom.
   */
  private warmDraw(): void {
    this.warmState = 3;
    const hidden: THREE.Object3D[] = [];
    const culled: THREE.Object3D[] = [];
    const empty: THREE.InstancedBufferGeometry[] = [];
    const emptyMesh: THREE.InstancedMesh[] = [];
    this.scene.traverse((o) => {
      if (!o.visible) {
        hidden.push(o);
        o.visible = true;
      }
      if (o.frustumCulled) {
        culled.push(o);
        o.frustumCulled = false;
      }
      const g = (o as THREE.Mesh).geometry as THREE.BufferGeometry | undefined;
      if (g && (g as THREE.InstancedBufferGeometry).isInstancedBufferGeometry) {
        const ig = g as THREE.InstancedBufferGeometry;
        if (ig.instanceCount === 0) {
          ig.instanceCount = 1;
          empty.push(ig);
        }
      }
      const im = o as THREE.InstancedMesh;
      if (im.isInstancedMesh && im.count === 0) {
        im.count = 1;
        emptyMesh.push(im);
      }
    });
    try {
      if (this.post) this.post.render(this.scene, this.rig.camera);
      else this.renderer.render(this.scene, this.rig.camera);
    } catch (err) {
      console.warn("[render] warm draw failed; continuing", err);
    }
    for (const o of hidden) o.visible = false;
    for (const o of culled) o.frustumCulled = true;
    for (const g of empty) g.instanceCount = 0;
    for (const m of emptyMesh) m.count = 0;
  }

  /**
   * Meshes built after the load-time warm-up (e.g. Rascunhos when the sim's static data arrives) would
   * compile on the frame a zoom first shows them. Twice a second, find materials no program was made
   * for yet, compile them in parallel (compileAsync), then give each one throwaway draw into a 1-px
   * scissor of the canvas before the real frame (which overwrites it).
   */
  private warmLate(dt: number): void {
    if (this.warmReady.length > 0) {
      const objs = this.warmReady;
      this.warmReady = [];
      this.warmDrawObjects(objs);
    }
    this.warmScanT += dt;
    if (this.warmScanT < 0.5) return;
    this.warmScanT = 0;
    const props = this.renderer.properties;
    const fresh: THREE.Object3D[] = [];
    this.scene.traverse((o) => {
      const m = (o as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined;
      if (!m || !((o as THREE.Mesh).isMesh || (o as THREE.Points).isPoints || (o as THREE.Line).isLine)) return;
      for (const mm of Array.isArray(m) ? m : [m]) {
        if (this.warmSeen.has(mm)) continue;
        this.warmSeen.add(mm);
        if ((props.get(mm) as { currentProgram?: unknown }).currentProgram) continue;
        fresh.push(o);
      }
    });
    if (fresh.length === 0) return;
    void Promise.all(fresh.map((o) => this.renderer.compileAsync(o, this.rig.camera, this.scene).catch(() => null))).then(() => {
      if (!this.disposed) this.warmReady.push(...fresh);
    });
  }

  private warmDrawObjects(objs: THREE.Object3D[]): void {
    const r = this.renderer;
    const prevTarget = r.getRenderTarget();
    const prevAutoClear = r.autoClear;
    const prevScissor = r.getScissorTest();
    const prevRect = r.getScissor(new THREE.Vector4());
    r.setRenderTarget(null);
    r.autoClear = false;
    r.setScissorTest(true);
    r.setScissor(0, 0, 1, 1);
    for (const o of objs) {
      if (!o.parent) continue; // removed meanwhile
      const vis = o.visible;
      const fc = o.frustumCulled;
      const g = (o as THREE.Mesh).geometry as THREE.InstancedBufferGeometry | undefined;
      const ic = g?.isInstancedBufferGeometry ? g.instanceCount : -1;
      o.visible = true;
      o.frustumCulled = false;
      if (g && ic === 0) g.instanceCount = 1;
      try {
        r.render(o, this.rig.camera);
      } catch {
        /* warm-up only */
      }
      o.visible = vis;
      o.frustumCulled = fc;
      if (g && ic === 0) g.instanceCount = 0;
    }
    r.setScissorTest(prevScissor);
    r.setScissor(prevRect);
    r.autoClear = prevAutoClear;
    r.setRenderTarget(prevTarget);
  }

  private applyPixelRatio(): void {
    const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
    const pr = Math.min(dpr, DPR_CAP[this.quality]) * this.dyn.scale;
    this.renderer.setPixelRatio(pr);
    this.renderer.setSize(this.cssW, this.cssH, false);
    const w = this.renderer.domElement.width;
    const h = this.renderer.domElement.height;
    this.uniforms.uResolution.value.set(w, h);
    this.uniforms.uPixelRatio.value = pr;
    for (const l of this.layers) l.resize?.(w, h, pr);
    this.post?.resize(w, h, pr);
  }

  /** Scene y of the ground (CPU mirror) for the orbit target. */
  private groundYAt(x: number, z: number): number {
    unproject(x, z, this.ll);
    const w = this.rig ? this.rig.width : 12000;
    return Math.max(0, this.world.groundKmAt(this.ll.lon, this.ll.lat, w, this.uniforms.uSeabedScale.value)) * exaggerationForWidth(w);
  }

  private writeUniforms(dt: number, time: TimeState, paused: boolean): void {
    const u = this.uniforms;
    const rig = this.rig;
    this.realTime += dt;
    // pause easing (~0.6 s)
    const target = paused ? 1 : 0;
    this.pauseEased += (target - this.pauseEased) * (1 - Math.exp(-dt * 5));
    if (Math.abs(target - this.pauseEased) < 1e-3) this.pauseEased = target;
    const motion = this.reducedMotion ? 0.5 : 1;
    const animDt = this.params.freeze !== undefined ? 0 : dt * (1 - this.pauseEased) * motion;
    this.animTime += animDt;
    this.frame.dt = dt;
    this.frame.animDt = animDt;

    // calendar
    if (this.dayOffset === null) this.dayOffset = this.params.day !== undefined ? this.params.day - time.day : 0;
    const dayAbs = time.day + this.dayOffset;
    if (this.seasonDayUnwrapped === null) this.seasonDayUnwrapped = dayAbs;
    const fastSeasons = !time.paused && time.speed >= 4;
    if (fastSeasons) this.seasonDayUnwrapped += (dayAbs - this.seasonDayUnwrapped) * (1 - Math.exp(-dt / 2));
    else this.seasonDayUnwrapped = dayAbs;
    const doy = ((dayAbs % 365) + 365) % 365;
    const sdoy = ((this.seasonDayUnwrapped % 365) + 365) % 365;
    u.uDayOfYear.value = doy;
    u.uSeasonDay.value = sdoy;
    u.uYearFrac.value = sdoy / 365;
    u.uMonth.value = (sdoy * 12) / 365;

    // cosmetic clock (GDD §3 rule 4): a phase accumulator so speed changes never make the sun jump.
    // Rate eases toward 1/2/3 cycles per DAY_SECONDS (speeds 1/2/3; 4–5 keep 3 under the day lock);
    // animDt is already 0 while paused, so the clock freezes. ?hour= = local solar time at the centre.
    unproject(rig.cx, rig.cz, this.ll);
    const speed = this.params.speed ?? time.speed;
    const rateTarget = cycleRateForSpeed(speed);
    const lockTarget = dayLockForSpeed(speed);
    const cloudTarget = 1 - lockTarget;
    if (!this.clockPrimed || this.params.freeze !== undefined) {
      // first frame (and frozen screenshots): start settled, no easing from defaults
      this.clockPrimed = true;
      this.cycleRate = rateTarget;
      this.dayLock = lockTarget;
      this.cloudAmount = cloudTarget;
    } else {
      // ~1.5 s eases on real time (a speed change while paused still settles)
      const k = 1 - Math.exp(-dt * 2); // 95 % in 1.5 s
      this.cycleRate += (rateTarget - this.cycleRate) * k;
      this.dayLock += (lockTarget - this.dayLock) * k;
      this.cloudAmount += (cloudTarget - this.cloudAmount) * k;
      if (Math.abs(lockTarget - this.dayLock) < 1e-3) this.dayLock = lockTarget;
      if (Math.abs(cloudTarget - this.cloudAmount) < 1e-3) this.cloudAmount = cloudTarget;
    }
    if (this.utcPhase === null) this.utcPhase = (this.params.hour ?? 14) - this.ll.lon / 15;
    this.utcPhase += (animDt * 24 * this.cycleRate) / DAY_SECONDS;
    this.utcPhase = ((this.utcPhase % 24) + 24) % 24;
    const utc = this.utcPhase;
    u.uUtcHours.value = utc;
    u.uDayLock.value = this.dayLock;
    u.uCloudAmount.value = this.cloudAmount;
    const subLon = wrapLon((12 - utc) * 15) * DEG;
    const subLat = 23.44 * Math.sin((2 * Math.PI * sdoy) / 365) * DEG;
    u.uSubsolar.value.set(subLon, subLat);
    sunDirAt(this.ll.lon, this.ll.lat, subLon, subLat, 0, this.v3);
    const rawY = this.v3.y;
    sunDirAt(this.ll.lon, this.ll.lat, subLon, subLat, this.dayLock, u.uSunDir.value);
    u.uNight.value = 1 - daylight(rawY, this.dayLock);

    u.uAnimTime.value = this.animTime;
    u.uRealTime.value = this.realTime;
    u.uPause.value = this.pauseEased;

    const w = rig.width;
    u.uWidthKm.value = w;
    u.uSkyFade.value = skyFadeForWidth(w);
    u.uZoom.value = zoomForWidth(w);
    u.uBand.value = bandValueForWidth(w);
    u.uBandBlend.value = this.cameraState.bandBlend;
    u.uExaggeration.value = exaggerationForWidth(w);
    u.uCameraPos.value.copy(rig.camera.position);
    u.uViewCenter.value.set(rig.cx, rig.cz);
    u.uTilt.value = rig.tilt;
    const pxAngle = (2 * Math.tan((rig.camera.fov * DEG) / 2)) / this.cssH;
    u.uPxAngle.value = pxAngle;
    u.uKmPerPixel.value = w / this.cssW;
    // prevailing wind: trade winds E→W (|lat| < 30), westerlies W→E (30–60), polar easterlies
    const lat = this.ll.lat;
    const wx = -Math.cos((Math.abs(lat) * Math.PI) / 45);
    const wz = (lat > 0 ? 1 : -1) * 0.25 * Math.sin((Math.abs(lat) * Math.PI) / 45);
    u.uWind.value.set(wx, wz, 0.55 + 0.45 * Math.abs(wx));
    // gyro / pointer
    this.gyro.lerp(this.gyroTarget, 1 - Math.exp(-dt * 4));
    u.uGyro.value.copy(this.gyro);
  }

  private writeView(): void {
    const v = this.frame.view;
    const rig = this.rig;
    v.centerX = rig.cx;
    v.centerZ = rig.cz;
    unproject(rig.cx, rig.cz, this.ll);
    v.centerLon = this.ll.lon;
    v.centerLat = this.ll.lat;
    v.widthKm = rig.width;
    v.heightKm = rig.width / rig.camera.aspect;
    v.tilt = rig.tilt;
    v.kmPerPixel = rig.width / this.cssW;
    v.viewportWidth = this.cssW;
    v.viewportHeight = this.cssH;
    const b = v.visibleBoundsXZ;
    b.minX = b.minZ = Infinity;
    b.maxX = b.maxZ = -Infinity;
    const far = rig.distance * 4;
    for (let i = 0; i < 4; i++) {
      const px = i & 1 ? this.cssW : 0;
      const py = i & 2 ? this.cssH : 0;
      // Sea level (y = 0), not the orbit target's height: over high ground (Etna, Himalaya) the
      // target plane sits km above the sea, so its footprint ends short of where the top-edge rays
      // really reach the water — the sea quad stopped there and left a dark strip under the HUD.
      if (!rig.screenToGround(px, py, this.corner, 0)) {
        // above the horizon: clamp to a far point along the view
        this.corner.set(rig.cx + (px / this.cssW - 0.5) * far, 0, rig.cz - far);
      }
      b.minX = Math.min(b.minX, this.corner.x);
      b.maxX = Math.max(b.maxX, this.corner.x);
      b.minZ = Math.min(b.minZ, this.corner.z);
      b.maxZ = Math.max(b.maxZ, this.corner.z);
    }
    const mx = (b.maxX - b.minX) * 0.06;
    const mz = (b.maxZ - b.minZ) * 0.06;
    b.minX -= mx;
    b.maxX += mx;
    b.minZ -= mz;
    b.maxZ += mz;
    const wo = v.wrapOffsets;
    wo.length = 0;
    for (let k = -1; k <= 1; k++) {
      const o = k * W;
      if (o - HALF_W < b.maxX && o + HALF_W > b.minX) wo.push(o);
    }
    this.rig.getState(this.cameraState);
  }

  private emitEvents(now: number): void {
    const cs = this.cameraState;
    if (cs.band !== this.lastBand) {
      const prev = this.lastBand;
      this.lastBand = cs.band;
      this.opts.onBandChange?.(cs.band, prev);
    }
    if (now - this.lastCamEmit > 100) {
      const sig = `${cs.lon.toFixed(3)},${cs.lat.toFixed(3)},${cs.widthKm.toFixed(1)}`;
      if (sig !== this.lastCamSig) {
        this.lastCamSig = sig;
        this.lastCamEmit = now;
        this.opts.onCamera?.({ ...cs });
      }
    }
  }

  private computeStats(): void {
    const rig = this.rig;
    const u = this.uniforms;
    let n = 0;
    let sea = 0;
    let night = 0;
    let mtn = 0;
    const sub = u.uSubsolar.value;
    for (let j = 0; j < 6; j++) {
      for (let i = 0; i < 9; i++) {
        const px = ((i + 0.5) / 9) * this.cssW;
        const py = ((j + 0.5) / 6) * this.cssH;
        if (!rig.screenToGround(px, py, this.corner)) continue;
        unproject(this.corner.x, this.corner.z, this.ll);
        if (this.ll.lat > 80 || this.ll.lat < -58) {
          sea += 1;
          n++;
          continue;
        }
        n++;
        const water = this.world.waterFractionAt(this.ll.lon, this.ll.lat);
        sea += water;
        sunDirAt(this.ll.lon, this.ll.lat, sub.x, sub.y, 0, this.v3);
        night += 1 - daylight(this.v3.y, this.dayLock);
        if (water < 0.5 && this.world.heightKmAt(this.ll.lon, this.ll.lat) > 1.5) mtn++;
      }
    }
    if (n > 0) {
      this.stats.sea = sea / n;
      this.stats.night = night / n;
      this.stats.mountain = mtn / n;
    }
  }

  private installDevHooks(): void {
    if (typeof window === "undefined" || process.env.NODE_ENV === "production") return;
    (window as unknown as Record<string, unknown>).__topkingsRender = {
      renderer: this,
      setView: (lon: number, lat: number, widthKm: number) => {
        this.rig.setView(lon, lat, widthKm);
      },
      setDay: (day: number) => {
        this.dayOffset = day - this.time.day;
        this.seasonDayUnwrapped = null;
      },
      /** Client px of a ground point (nearest wrap copy), for scripted input in tests; null = behind. */
      screenOf: (lon: number, lat: number) => {
        const p = project(lon, lat);
        const x = p.x + Math.round((this.rig.cx - p.x) / W) * W;
        const v = new THREE.Vector3(x, this.groundYAt(x, p.z), p.z).project(this.rig.camera);
        if (v.z > 1) return null;
        const r = this.canvas.getBoundingClientRect();
        return { x: r.left + ((v.x + 1) / 2) * r.width, y: r.top + ((1 - v.y) / 2) * r.height };
      },
      setHour: (h: number) => {
        unproject(this.rig.cx, this.rig.cz, this.ll);
        this.utcPhase = h - this.ll.lon / 15;
      },
      /** Cosmetic speed override for the day clock / day lock (1..5), or null to follow the TimeController. */
      setSpeed: (s: number | null) => {
        this.params.speed = s === null ? undefined : Math.max(1, Math.min(5, Math.round(s)));
      },
      step: (n = 1, dt = 1 / 60) => {
        for (let i = 0; i < n; i++) {
          this.frameParity = 0;
          this.rig.idleSeconds = 0;
          this.update(dt, this.time);
        }
        return this.getSceneStats();
      },
      stats: () => {
        const info = this.renderer.info;
        return {
          ...this.getSceneStats(),
          quality: this.quality,
          pixelRatio: this.renderer.getPixelRatio(),
          drawCalls: info.render.calls,
          triangles: info.render.triangles,
          terrainNodes: this.terrain.nodes,
          terrainTriangles: this.terrain.triangles,
          layers: this.layers.map((l) => l.name),
          post: !!this.post,
          textures: info.memory.textures,
          geometries: info.memory.geometries,
          exaggeration: this.uniforms.uExaggeration.value,
          utcHours: this.uniforms.uUtcHours.value,
          dayLock: this.uniforms.uDayLock.value,
          cloudAmount: this.uniforms.uCloudAmount.value,
          skyFade: this.uniforms.uSkyFade.value,
          dayOfYear: this.uniforms.uDayOfYear.value,
        };
      },
    };
  }
}

/** Carry one-shot data of a snapshot no frame has seen into its successor (see pushSimSnapshot). */
function mergeOneShots(prev: SimSnapshot, next: SimSnapshot): void {
  if (prev.transfers.length) next.transfers = prev.transfers.concat(next.transfers);
  if (prev.events.length) next.events = prev.events.concat(next.events);
  if (next.fog === null && prev.fog !== null) next.fog = prev.fog.slice();
  if (next.culture === null && prev.culture !== null) next.culture = prev.culture.slice();
  // M2a one-shots / deltas: routes (render caches them by armyId), alerts, the occupation plane.
  if (prev.armyRoutes?.length) next.armyRoutes = prev.armyRoutes.concat(next.armyRoutes ?? []);
  if (prev.alerts?.length) next.alerts = prev.alerts.concat(next.alerts ?? []);
  if (!next.occupation && prev.occupation) next.occupation = prev.occupation.slice();
  // GDD §6f city layer (structured-cloned, not pooled: the reference can be carried) and name deltas
  // GDD §6f revolt layer: one-shot too (absent = unchanged): never drop a skipped one.
  if (!next.cityRevolt && prev.cityRevolt) next.cityRevolt = prev.cityRevolt;
  if (!next.cityTerritory && prev.cityTerritory) {
    next.cityTerritory = prev.cityTerritory;
    next.cityTerritoryCells = prev.cityTerritoryCells;
  }
  if (prev.settlementNames?.length) next.settlementNames = prev.settlementNames.concat(next.settlementNames ?? []);
  const d = prev.dirty;
  if (!d || prev.field.length !== next.field.length) return;
  const bits = FIELD_FLAG.flipped | FIELD_FLAG.transfer;
  for (let y = d[1]; y <= d[3]; y++) {
    for (let x = d[0]; x <= d[2]; x++) {
      const i = (y * SIM_W + x) * 4 + 3;
      next.field[i] |= prev.field[i] & bits;
    }
  }
  const n = next.dirty;
  next.dirty = n ? [Math.min(n[0], d[0]), Math.min(n[1], d[1]), Math.max(n[2], d[2]), Math.max(n[3], d[3])] : [d[0], d[1], d[2], d[3]];
}

/** For tests/tools: project helper re-export. */
export { project };
