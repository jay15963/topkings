/**
 * Render core contract (M0-SPEC "Renderer — Maquete Iluminada" → "Core contract").
 * Every render sub-module (water, vegetation, lume, atmosphere, post) codes against THIS file only.
 * render-core keeps it stable: fields may be added, never removed or renamed.
 *
 * World units: kilometres. Scene axes: X = east, Z = south (north is up on screen), Y = up.
 * Ground height: scene y = groundKm × uExaggeration (use GLSL groundY(xz) / JS groundY()).
 * The world repeats east–west with period W; draw anything you own at every x in view.wrapOffsets.
 */
import type {
  DataTexture,
  Object3D,
  PerspectiveCamera,
  Scene,
  Texture,
  Vector2,
  Vector3,
  Vector4,
  WebGLRenderer,
} from "three";
import type { CameraState, TimeState, ZoomBand } from "../../core/types";
import type { WorldAssets } from "../../world/types";
import type { ArmyId, LineageId, MapMode, PolityId, RoutePlan, SimSnapshot, SimStatic } from "../../sim/types";
import type { UnitPickRegistry } from "./picking";

import { project } from "./projection";
export { UnitPickRegistry, UNIT_PICK_RADIUS_PX } from "./picking";

export * from "./projection";
export * from "./clock";
export { COMMON_GLSL, PATTERSON_GLSL, WORLD_DATA_GLSL, WORLD_GLSL, NOISE_CELLS } from "./glsl";
export type { WorldAssets, WorldTextures, River, Veio, ClimateSample, WorldManifest } from "../../world/types";

/** Device quality tier (chosen from cores/memory/DPR; overridable with ?quality=). */
export type Quality = "low" | "mid" | "high";

/** A three.js uniform slot. */
export interface U<T> {
  value: T;
}

/**
 * The ONE shared uniform object. Core mutates `.value`s every frame before layers update.
 * Put it in your material with `uniforms: { ...ctx.uniforms, ...yours }` (keeps the same slot objects).
 * GLSL declarations for all of these are in COMMON_GLSL / WORLD_DATA_GLSL (see their comments).
 */
export interface SharedUniforms {
  /** s; eases to a stop while paused (uAnimTime += dt·(1−uPause)), ×0.5 under reduced motion; fixed by ?freeze=. */
  uAnimTime: U<number>;
  /** s since renderer start, never freezes (UI-ish shimmer only). */
  uRealTime: U<number>;
  /** 0 running → 1 paused, eased. */
  uPause: U<number>;
  /** 0..365 fractional day of the year (0 = northern vernal equinox). */
  uDayOfYear: U<number>;
  /** Low-passed day of year (smooth at speeds 4–5) — use for anything seasonal. */
  uSeasonDay: U<number>;
  /** uSeasonDay / 365. */
  uYearFrac: U<number>;
  /** 0..12 fractional game month (from uSeasonDay). */
  uMonth: U<number>;
  /**
   * Cosmetic clock: hours at lon 0, 0..24. A continuous phase: one day = DAY_SECONDS of uAnimTime at
   * speed 1, ×2 at speed 2, ×3 at speed 3 (cycleRateForSpeed; changes ease over ~1.5 s, the sun never
   * jumps). Frozen while paused. At speeds 4–5 it keeps running underneath uDayLock.
   */
  uUtcHours: U<number>;
  /** Subsolar point (lon, lat) in radians. */
  uSubsolar: U<Vector2>;
  /** Local sun direction at the view centre (scene axes, y up). Per-point: GLSL sunDirAt(ll). */
  uSunDir: U<Vector3>;
  /** Fixed studio key light from the NW, high; points TO the light. */
  uKeyLightDir: U<Vector3>;
  /** 0 day … 1 night at the view centre (already includes uDayLock). */
  uNight: U<number>;
  /**
   * 0 normal day/night … 1 ALWAYS DAY (speeds 4–5, GDD §3 rule 4), eased ~1.5 s both ways.
   * GLSL sunDirAt() and daylightAt() already apply it (sun blends to the fixed afternoon sun
   * LOCK_SUN_DIR, daylight → 1), so any layer lighting through them needs nothing else. Use it
   * directly only for night-only effects that do not go through daylightAt (multiply them by 1 − uDayLock).
   */
  uDayLock: U<number>;
  /**
   * Cloud cover multiplier: 1 normally, eased to 0 at speeds 4–5 (no clouds while time races).
   * Atmosphere multiplies cloud opacity and uCloudShadowStrength's effect by it.
   */
  uCloudAmount: U<number>;
  /**
   * Sky elements (clouds, stars, the Nume constellation veil) visibility by zoom: 1 at the Atlas
   * (≥ 9000 km) → smoothly 0 entering the Campanha (≤ 5000 km), log-smooth (skyFadeForWidth).
   * Near the ground night is lighting only.
   */
  uSkyFade: U<number>;
  /** Visible width at the view centre, km. */
  uWidthKm: U<number>;
  /** 0 at 40 000 km → 1 at 150 km (log). */
  uZoom: U<number>;
  /** Continuous band: 0 atlas, 1 campanha, 2 campo (index + bandBlend). */
  uBand: U<number>;
  /** CameraState.bandBlend. */
  uBandBlend: U<number>;
  /** Vertical exaggeration (= exaggerationForWidth(uWidthKm)). */
  uExaggeration: U<number>;
  /** Extra seabed depth factor (water owner may tune; default SEABED_SCALE). */
  uSeabedScale: U<number>;
  /** Camera position (scene km). */
  uCameraPos: U<Vector3>;
  /** Ground point at the view centre (x, z). */
  uViewCenter: U<Vector2>;
  /** Camera tilt from straight down, radians. */
  uTilt: U<number>;
  /** (dirX, dirZ, strength 0..1) prevailing wind at the view centre (trade winds E→W, westerlies W→E). */
  uWind: U<Vector3>;
  /** Cloud shadow texture, atmosphere writes (R = shadow 0..1), sampled at worldUv(xz) + uCloudShadowOffset. */
  uCloudShadow: U<Texture>;
  /** 0 until atmosphere sets it. */
  uCloudShadowStrength: U<number>;
  uCloudShadowOffset: U<Vector2>;
  /** −1..1 device tilt (gyro) or pointer position fallback, smoothed. */
  uGyro: U<Vector2>;
  /** 1 under prefers-reduced-motion. */
  uReducedMotion: U<number>;
  /** Drawing buffer size, device px. */
  uResolution: U<Vector2>;
  /** Effective device px per CSS px (with dynamic resolution). */
  uPixelRatio: U<number>;
  /** km per CSS px at 1 km distance. kmPerPx(p) = distance(p, camera) · uPxAngle. */
  uPxAngle: U<number>;
  /** km per CSS px at the view centre. */
  uKmPerPixel: U<number>;
  /** 1 when a water layer is registered (terrain stops painting its temporary flat sea). */
  uWaterLayer: U<number>;
  /**
   * M2a unit clearings (render-armies writes; vegetation reads via UNIT_CLEAR_GLSL in
   * render/armies/clearing.ts): up to 24 discs (scene x, scene z, radius km, strength 0..1).
   */
  uUnitClear: U<Vector4[]>;
  /** Number of live discs in uUnitClear (0 = no clearing). */
  uUnitClearCount: U<number>;

  // ---- M1 hooks (docs/M1-SPEC.md §6 "Render hooks"). Defaults are no-ops; owners only SET values. ----
  /**
   * Sim influence field (render-political uploads SimSnapshot.field here): RGBA8 1024x512 NEAREST,
   * owner = R + 256*G, B = control strength, A = FIELD_FLAG bits. Default 1x1 zero (no owner anywhere).
   */
  tSimField: U<Texture>;
  /** Polity palette: RGBA8 256x256 NEAREST, texel (id % 256, id / 256) = polity sRGB colour, A = 255 alive. */
  tSimPalette: U<Texture>;
  /** Two free texture slots for render-political (e.g. jump-flood distance, wet-edge age, culture field). */
  tPoliticalA: U<Texture>;
  tPoliticalB: U<Texture>;
  /** 0 = political paint hidden ... 1 fully shown (render-political eases it; terrain chunk multiplies by it). */
  uPolitical: U<number>;
  /** 0 reinos, 1 culturas, 2 lume (render-political may ease between modes with fractional values). */
  uMapMode: U<number>;
  /** Free parameters for render-political's terrain chunk (meaning documented in political/glsl.ts). */
  uPoliticalParams: U<Vector4>;
  /**
   * Nevoa de gesso (render-world2/fog sets them): tGesso R = painted/revealed 0..1 (LINEAR, equirect
   * like the sim grid), uGesso = global strength (0 = no fog anywhere, the default; "Revelar o mundo"
   * eases it to 0). GLSL gessoAt(ll) = uGesso * (1 - tGesso.r).
   */
  tGesso: U<Texture>;
  uGesso: U<number>;
  /**
   * The Lacuna (render-world2/sky sets it): (skyX km in [0, W), skyZ km, radius km, strength 0..1) in the
   * night veil's sky space (see skySpaceX). Atmosphere's stars and constellations are eaten by
   * GLSL lacunaMask(sky). Default strength 0.
   */
  uLacuna: U<Vector4>;
  /**
   * Year-0 colour drain (render-world2/sky sets them; post's composite calls GLSL year0Post() from
   * sky/glsl.ts): uSepia 0..1 amount; uSepiaFront = (nx, ny, d, soft): the drain covers screen uv where
   * dot(uv, n) < d (soft edge), so a sweeping line is just d moving. Default (0, 0, 1, 0.05) = whole screen.
   */
  uSepia: U<number>;
  uSepiaFront: U<Vector4>;
  /** 0 -> 1 progress of the Silencio sweep (WorldRenderer mirrors SimFeed.silence here every frame). */
  uSilence: U<number>;
  /**
   * Live Nascente state for the lume layer: RGBA8 Nx1 NEAREST, texel i = Nascente id i: R = live power
   * 0..1, G = held 255 / free 0, B = depleting pulse, A = 255. uNascenteLiveCount = N (0 = no data:
   * lume uses baked power). Filled by render-world2/sky from snapshots (lead wires lume to read it).
   */
  tNascenteLive: U<Texture>;
  uNascenteLiveCount: U<number>;
  /** Settlement clearing discs (lead, core/settleClear.ts): trees never grow in towns. uSettleClear 0 = off. */
  tSettleClear: U<Texture>;
  uSettleClear: U<number>;

  // ---- M2a hooks (docs/M2-SPEC.md §7). Defaults are no-ops; owners only SET values. ----
  /**
   * Occupation (render-political uploads SimSnapshot.occupation here): RG8 1024x512 NEAREST, occupier =
   * R + 256*G (0 = free). GLSL simOccupierAt(ivec2). uOccupation = 1 once data exists (0 = skip).
   */
  tSimOccupation: U<Texture>;
  uOccupation: U<number>;
  // Data textures (see WorldTextures for packing; GLSL accessors in WORLD_DATA_GLSL)
  tElevation: U<DataTexture>;
  tSurface: U<DataTexture>;
  tAux: U<DataTexture>;
  tSnow: U<Texture>;
  tClimate: U<Texture>;
  tKoppen: U<Texture>;
  tOcean: U<Texture>;
}

export interface BoundsXZ {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

/** What the camera sees this frame (all scene km). */
export interface ViewInfo {
  /** Ground point at the screen centre; centerX is wrapped to [−W/2, W/2). */
  centerX: number;
  centerZ: number;
  centerLon: number;
  centerLat: number;
  /** Visible width / height at the centre, km. */
  widthKm: number;
  heightKm: number;
  /** Tilt from straight down, radians. */
  tilt: number;
  /** Ground-plane (y = 0) footprint of the frustum, clamped to a sane horizon; x NOT wrapped (may exceed ±W/2). */
  visibleBoundsXZ: BoundsXZ;
  /** x offsets (multiples of W: e.g. [-W, 0] or [0] or [-W, 0, W]) at which world copies are visible. */
  wrapOffsets: number[];
  /** km per CSS px at the view centre. */
  kmPerPixel: number;
  /** Viewport CSS px. */
  viewportWidth: number;
  viewportHeight: number;
}

/** Passed to every layer's update() each rendered frame. Read-only: never keep references across frames except uniforms. */
export interface FrameInfo {
  /** Real seconds since the previous rendered frame (≤ 0.1). */
  dt: number;
  /** Animation seconds since the previous frame: dt·(1−uPause)·motionScale (0 while paused). */
  animDt: number;
  time: TimeState;
  camera: CameraState;
  view: ViewInfo;
  uniforms: SharedUniforms;
  renderer: WebGLRenderer;
  camera3: PerspectiveCamera;
  quality: Quality;
}

/**
 * The renderer's live view of the simulation (M1). One object per WorldRenderer, mutated only by
 * WorldRenderer (pushSimSnapshot / setSimView, called by the lead's wiring). Layers poll it in update():
 * compare `version` with the last one they consumed. Never keep snapshot buffers across frames: after
 * the frame in which a new snapshot arrived, WorldRenderer returns the previous snapshot's buffers to
 * the worker pool. Copy (upload) what you need during update().
 */
export interface SimFeed {
  /** Latest snapshot, or null before the worker is ready. */
  readonly snapshot: SimSnapshot | null;
  /** Increments on every new snapshot. */
  readonly version: number;
  /** Static world info (Ermos, Rascunhos, follow candidates), null before ready. */
  readonly static: SimStatic | null;
  readonly mapMode: MapMode;
  /** "Revelar o mundo" is on (fog layer eases uGesso to 0). */
  readonly reveal: boolean;
  /** Followed band and lineage (0 = none yet: onboarding; the world shows fully painted). */
  readonly followPolity: PolityId;
  readonly followLineage: LineageId;
  /** Polity the civ card shows (highlight its border), 0 = none. */
  readonly selectedPolity: PolityId;
  /** 0 -> 1 Silencio sweep progress (Year 0), 0 before. */
  readonly silence: number;
  /** Real seconds since the latest snapshot arrived (for easing borders between snapshots). */
  readonly sinceSnapshot: number;

  // ---- M2a (docs/M2-SPEC.md §7) ----
  /** The player's realm (dynasty), 0 = spectator / not chosen: political draws its gold border accent. */
  readonly playerPolity: PolityId;
  /** Unit selected in the HUD (ring + ZOC disc + its route), 0 = none. */
  readonly selectedArmy: ArmyId;
  /** Route preview to draw (tap destination → curve + ETA + coloured segments), null = none. */
  readonly routePreview: RoutePlan | null;
  /** Game day of the main clock (fractional): units extrapolate along their routes between snapshots. */
  readonly clockDay: number;
}

/** Given to factories once. */
export interface LayerContext {
  assets: WorldAssets;
  uniforms: SharedUniforms;
  three: { renderer: WebGLRenderer; scene: Scene; camera: PerspectiveCamera };
  quality: Quality;
  reducedMotion: boolean;
  /** M1: the simulation feed (always present; snapshot null until the worker is ready). */
  sim: SimFeed;
  /** M2a: register drawn units here every update (WorldRenderer answers taps with it). */
  picks: UnitPickRegistry;
}

/**
 * A render layer. `object` is added to the scene by core (don't add it yourself).
 * Draw order: set renderOrder on your meshes (see RENDER_ORDER). update() is called every rendered
 * frame after the shared uniforms were written; dispose() must free every GPU resource you made.
 */
export interface RenderLayer {
  readonly name: string;
  readonly object: Object3D;
  update(f: FrameInfo): void;
  resize?(width: number, height: number, dpr: number): void;
  dispose(): void;
}

/** Factory signature for createWaterLayer / createVegetationLayer / createLumeLayer / createAtmosphereLayer. May be async. */
export type LayerFactory = (ctx: LayerContext) => RenderLayer | null | Promise<RenderLayer | null>;

/** Post-processing pipeline. If present, core calls render() instead of renderer.render(scene, camera). */
export interface PostPipeline {
  /** Draw the scene to the canvas (linear → sRGB at the end, as you prefer). */
  render(scene: Scene, camera: PerspectiveCamera): void;
  /** Called on canvas resize and on dynamic-resolution changes; width/height in device px of the drawing buffer. */
  resize(width: number, height: number, dpr: number): void;
  /** Optional per-frame hook (before render). */
  update?(f: FrameInfo): void;
  dispose(): void;
}
export type PostFactory = (ctx: LayerContext) => PostPipeline | null | Promise<PostPipeline | null>;

/** Suggested renderOrder values (lower draws first among transparent; opaque sort front-to-back). */
export const RENDER_ORDER = {
  terrain: 0,
  water: 10,
  rivers: 15,
  vegetation: 20,
  veios: 30,
  monuments: 40,
  cloudShadowFx: 45,
  clouds: 60,
  nightVeil: 70,
  edges: 80,
  // ---- M1 ----
  /** Draped political overlays that are not in the terrain shader (decals, hatch meshes). */
  political: 18,
  /** City miniatures and band camps (opaque; fixed km size). */
  cities: 25,
  /** Rascunhos (half-painted sculptures fixed in the Ermos). */
  rascunhos: 26,
  /** Stamp seal / crack fx above the ground. */
  politicalFx: 48,
  /** M2a: army standard pins + strength plates (screen-space; hide under the cloud sea themselves). */
  armyPins: 54,
  /** Curved civ labels (above miniatures, below clouds). */
  labels: 55,
  /** The Lacuna void + rim, just above the night veil. */
  lacuna: 72,
  /** Year-0 sweep: line of white light, gold leaf peeling up. */
  silence: 85,
  // ---- M2a ----
  /** Route ribbons / preview splines draped on the ground (below miniatures). */
  routes: 19,
  /** Army miniatures, colonist wagons, siege tent rings (opaque; fixed km size). */
  armies: 27,
  /** Battle bubble dome, dust, Tormenta cloud / Tremor crack, siege fires. */
  battleFx: 49,
} as const;

/**
 * Unit scale (GDD §3/§9, user rule 2026-11-29): units have a FIXED km size up to UNIT_BOOST_FROM_WIDTH_KM
 * of view width; only beyond it they grow slightly (≤ UNIT_BOOST_MAX) to stay readable — always small,
 * and always smaller than an aldeia (cities/layout.ts STAGE_FOOTPRINT_KM[1] = 5 km; a camp is 3 km).
 * Past UNIT_PIN_FROM_WIDTH_KM (Atlas) the miniature is not enlarged further: units read through the
 * screen-space standard pin + strength plate only (UI elements, not structures).
 * Hit targets are screen-space (UNIT_PICK_RADIUS_PX), never a reason to enlarge the miniature.
 */
export const UNIT_BASE_KM = 3;
export const UNIT_BOOST_FROM_WIDTH_KM = 1500;
export const UNIT_BOOST_MAX = 1.5;
/** View width (km) beyond which units are drawn as a screen-space standard pin + plate (miniature hidden). */
export const UNIT_PIN_FROM_WIDTH_KM = 5000;
/** Scale factor for a unit miniature at a given visible width (1 = its fixed km size). */
export function unitScale(widthKm: number): number {
  if (widthKm <= UNIT_BOOST_FROM_WIDTH_KM) return 1;
  return Math.min(UNIT_BOOST_MAX, Math.pow(widthKm / UNIT_BOOST_FROM_WIDTH_KM, 0.35));
}

/** Altitude of the night veil (sky plane) as a fraction of the camera height (atmosphere uses it). */
export const SKY_VEIL_ALT_FACTOR = 0.3;
/**
 * Sky-space x of a scene x on the night veil: stars ride with the night (fixed relative to the sun's
 * meridian). skyX = mod(x - subsolarLonRad * R, W); skyZ = z, on the plane y = SKY_VEIL_ALT_FACTOR * cameraY.
 * Same mapping as atmosphere's VEIL_FRAG; pass uniforms.uSubsolar.value.x.
 */
export function skySpaceX(x: number, subsolarLonRad: number): number {
  const w = 2 * Math.PI * 6371;
  const v = (x - subsolarLonRad * 6371) % w;
  return v < 0 ? v + w : v;
}

// ---------------------------------------------------------------------------------------------
// Zoom conventions (pure functions; the same formulas drive the uniforms)
// ---------------------------------------------------------------------------------------------

/**
 * Closest zoom (visible width, km). GDD §2 decision 2026-11-29: lowered from 150 to ~50 km so a big
 * city fills a good part of the screen.
 */
export const MIN_WIDTH_KM = 50;
export const MAX_WIDTH_KM = 40000;
/**
 * Reference "deepest" width of the normalised zoom curves (uZoom = 1, uBand = 3, campo bandBlend = 1).
 * Kept at the M0 floor (150 km) so every shader tuned on uZoom/uBand keeps its look; below it those
 * values simply stay saturated. Use uWidthKm for anything that must keep changing down to 50 km.
 */
export const ZOOM_REF_MIN_KM = 150;
/** Band thresholds (visible width, km). */
export const BAND_ATLAS_KM = 8000;
export const BAND_CAMPO_KM = 1500;
/** Vertical FOV of the perspective camera, degrees. */
export const CAMERA_FOV_DEG = 30;
export const SEABED_SCALE = 0.12;


const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const smooth = (a: number, b: number, v: number) => {
  const t = clamp01((v - a) / (b - a));
  return t * t * (3 - 2 * t);
};

/** 0 at 40 000 km → 1 at 150 km (log). */
export function zoomForWidth(widthKm: number): number {
  return clamp01(Math.log(MAX_WIDTH_KM / widthKm) / Math.log(MAX_WIDTH_KM / ZOOM_REF_MIN_KM));
}

export function bandForWidth(widthKm: number): ZoomBand {
  return widthKm >= BAND_ATLAS_KM ? "atlas" : widthKm >= BAND_CAMPO_KM ? "campanha" : "campo";
}

/** 0..1 position inside the current band toward the next closer one (log). */
export function bandBlendForWidth(widthKm: number): number {
  const w = Math.max(ZOOM_REF_MIN_KM, Math.min(MAX_WIDTH_KM, widthKm));
  const seg = (hi: number, lo: number) => clamp01(Math.log(hi / w) / Math.log(hi / lo));
  if (w >= BAND_ATLAS_KM) return seg(MAX_WIDTH_KM, BAND_ATLAS_KM);
  if (w >= BAND_CAMPO_KM) return seg(BAND_ATLAS_KM, BAND_CAMPO_KM);
  return seg(BAND_CAMPO_KM, ZOOM_REF_MIN_KM);
}

/** Continuous band 0..3 (0 atlas … 2 campo, 3 at ≤ 150 km). */
export function bandValueForWidth(widthKm: number): number {
  const b = bandForWidth(widthKm);
  return (b === "atlas" ? 0 : b === "campanha" ? 1 : 2) + bandBlendForWidth(widthKm);
}

/**
 * Camera tilt from straight down (radians): 0 ≥ 8000 km, ~30° at 1500 km, ~45° at 150 km, ~49° at
 * 50 km. Each segment is a smoothstep in log width and the segments meet with zero slope, so the
 * tilt never kinks while zooming.
 */
export function tiltForWidth(widthKm: number): number {
  const l = Math.log(widthKm);
  const a = smooth(Math.log(BAND_ATLAS_KM), Math.log(BAND_CAMPO_KM), l); // 0 → 1 over atlas→campo edge
  const b = smooth(Math.log(BAND_CAMPO_KM), Math.log(ZOOM_REF_MIN_KM), l);
  const c = smooth(Math.log(ZOOM_REF_MIN_KM), Math.log(MIN_WIDTH_KM), l);
  return ((30 * a + 15 * b + 4 * c) * Math.PI) / 180;
}

/** Exaggeration table (widthKm, factor), log-linear in between. */
const EXAG_TABLE: [number, number][] = [
  [50, 5.5],
  [150, 8],
  [600, 13],
  [1500, 18],
  [4000, 24],
  [10000, 28],
  [40000, 30],
];

/**
 * Vertical exaggeration by zoom (scene y = km × e). Chosen so relief always reads as chunky volume:
 * the factor eases from ≈30 at the Atlas to ≈8 at 150 km and ≈5.5 at 50 km, while relief ON SCREEN (e·h / width)
 * grows steadily as the camera comes in (mountains become bigger and bigger on screen).
 */
export function exaggerationForWidth(widthKm: number): number {
  const w = Math.max(EXAG_TABLE[0][0], Math.min(EXAG_TABLE[EXAG_TABLE.length - 1][0], widthKm));
  for (let i = 1; i < EXAG_TABLE.length; i++) {
    const [w1, e1] = EXAG_TABLE[i];
    if (w <= w1) {
      const [w0, e0] = EXAG_TABLE[i - 1];
      const t = Math.log(w / w0) / Math.log(w1 / w0);
      const s = t * t * (3 - 2 * t);
      return e0 + (e1 - e0) * (0.5 * t + 0.5 * s);
    }
  }
  return EXAG_TABLE[EXAG_TABLE.length - 1][1];
}

/**
 * Size in km of an object that should appear `px` CSS pixels big at the view centre.
 * E.g. a tree 24 px tall at widthKm = 3000 on a 1280-px-wide viewport: miniatureKm(24, 3000, 1280) ≈ 56 km.
 * For per-instance accuracy in tilted views use GLSL kmPerPixelAt(worldPos) · px.
 */
export function miniatureKm(px: number, widthKm: number, viewportWidthCssPx: number): number {
  return (px * widthKm) / Math.max(1, viewportWidthCssPx);
}

/** km per CSS pixel at a world point, given the frame (same as GLSL kmPerPixelAt). */
export function kmPerPixelAt(f: FrameInfo, x: number, y: number, z: number): number {
  const c = f.camera3.position;
  return Math.hypot(x - c.x, y - c.y, z - c.z) * f.uniforms.uPxAngle.value;
}

// ---------------------------------------------------------------------------------------------
// Fixed world size (GDD §3/§9 rule 1): structures, Nascente monuments, buildings and cities keep
// the SAME size in km at every zoom — small far away, detailed up close. Never scale them with
// kmPerPixel / miniatureKm (that is for vegetation only). Only their height follows the terrain's
// vertical exaggeration, so a volcano cone stays as tall relative to its relief as the ground it sits on.
// GLSL twins: fixedSizeWorldPos(), fixedSizeScreenPx(), fixedSizeDetail() in WORLD_DATA_GLSL.
// ---------------------------------------------------------------------------------------------

const PLACE_XZ = { x: 0, z: 0 };

/** Scale/position for an object of fixed footprint (km) and real height (km) standing on the ground. */
export interface FixedPlacement {
  /** Scene position of the object's base (ground at the anchor; x not wrapped). */
  x: number;
  y: number;
  z: number;
  /** Horizontal scale = footprintKm (model authored with a unit footprint). Constant across zoom. */
  scaleXZ: number;
  /** Vertical scale = heightKm × exaggeration (model authored with unit height). */
  scaleY: number;
  /** On-screen size of the footprint at the view centre, CSS px (for LOD / fading sub-pixel objects). */
  screenPx: number;
}

/**
 * Fixed-world-size placement for a unit model (footprint 1, height 1, base at y = 0).
 * `assets.groundKmAt` gives the same ground the terrain mesh shows, so the base never floats or sinks.
 *
 *   const p = fixedPlacement(f, ctx.assets, lon, lat, 18, 3.3);        // e.g. an 18-km cone, 3.3 km high
 *   mesh.position.set(p.x + wrapOffset, p.y, p.z); mesh.scale.set(p.scaleXZ, p.scaleY, p.scaleXZ);
 *   mesh.visible = p.screenPx > 1.5;                                    // too small to read: hide
 *
 * For instanced or shader-placed geometry use GLSL fixedSizeWorldPos(anchorXZ, localKm) instead.
 */
export function fixedPlacement(
  f: FrameInfo,
  assets: Pick<WorldAssets, "groundKmAt">,
  lon: number,
  lat: number,
  footprintKm: number,
  heightKm: number,
  out?: FixedPlacement,
): FixedPlacement {
  const u = f.uniforms;
  const e = u.uExaggeration.value;
  const r = out ?? { x: 0, y: 0, z: 0, scaleXZ: 1, scaleY: 1, screenPx: 0 };
  project(lon, lat, PLACE_XZ);
  r.x = PLACE_XZ.x;
  r.z = PLACE_XZ.z;
  r.y = Math.max(0, assets.groundKmAt(lon, lat, u.uWidthKm.value, u.uSeabedScale.value)) * e;
  r.scaleXZ = footprintKm;
  r.scaleY = heightKm * e;
  r.screenPx = footprintKm / Math.max(1e-6, kmPerPixelAt(f, r.x, r.y, r.z));
  return r;
}

/** Re-export so layers can type-check their textures without importing three at runtime. */
export type { ZoomBand };
