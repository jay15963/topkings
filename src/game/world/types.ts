/** Types of the loaded world (render-core owns src/game/world). No runtime code here. */
import type { DataTexture, Texture } from "three";
import type { Nascente } from "../core/types";

/** A polyline river from rivers.json / rivers_coarse.json. */
export interface River {
  /** 0 = largest … 11 = smallest. */
  rank: number;
  /** Relative stroke weight 0.15 … 2. */
  width: number;
  /** [lon, lat] degrees, upstream → downstream, split at the antimeridian. */
  points: [number, number][];
  /** Lake centerline (draw under/inside lakes or skip). */
  lake?: boolean;
  intermittent?: boolean;
}

/** A Veio from veios.json: gold path between Nascentes a and b. */
export interface Veio {
  a: number;
  b: number;
  /** 0..1, sorted strongest first. */
  strength: number;
  /** [lon, lat]; longitudes UNWRAPPED (continuous, may exceed ±180): draw at offsets −360/0/+360. */
  points: [number, number][];
}

/** manifest.json as parsed (see the file for every encoding). */
export interface WorldManifest {
  version: number;
  totalBytes: number;
  files: Record<string, { path: string; bytes: number; width?: number; height?: number; [k: string]: unknown }>;
  koppenLegend: { value: number; code: string; name: string }[];
  credits: unknown[];
  creditsText_ptBR: string[];
  stats: Record<string, unknown>;
  [k: string]: unknown;
}

/**
 * GPU data textures. All equirectangular (u: lon −180→180, v: lat 90→−90, row 0 = north),
 * RepeatWrapping in u, ClampToEdge in v, flipY false, NoColorSpace (bytes arrive exactly).
 * GLSL accessors for all of them are in WORLD_DATA_GLSL; prefer those over raw sampling.
 */
export interface WorldTextures {
  /** R16F 4096×2048 LINEAR: elevation in km (sea floor negative). */
  elevation: DataTexture;
  /** RGBA8 4096×2048 LINEAR + mipmaps: R ocean-coast SDF, G all-water SDF (both (v−128)·150/127 km, + inland), B ice/glacier coverage, A Imhof hillshade. */
  surface: DataTexture;
  /** RGBA8 2048×1024 LINEAR + mipmaps: R land coverage, G lake coverage, B open-ocean distance (×2000 km), A roughness code (manifest elevation B). */
  aux: DataTexture;
  /** RGBA8 4096×2048 NEAREST: snow.png month bit masks. */
  snow: Texture;
  /** RGBA8 2048×1024 LINEAR: climate.webp (T mean, moisture, seasonal range). */
  climate: Texture;
  /** RGBA8 2048×1024 NEAREST: koppen.png class in R. */
  koppen: Texture;
  /** RGBA8 1024×512 LINEAR: ocean.png (SST, SST range, max sea ice). */
  ocean: Texture;
}

export interface ClimateSample {
  /** Annual mean air temperature, °C. */
  tempC: number;
  /** Moisture 0 (hyper-arid) … 1 (very wet). */
  moisture: number;
  /** Seasonal half-range of monthly temperature, °C. */
  ampC: number;
}

/**
 * Everything loadWorld() returns. CPU samplers take lon/lat in degrees (lon any value, wrapped
 * internally) and mirror the GLSL accessors of the same name.
 */
export interface WorldAssets {
  manifest: WorldManifest;
  textures: WorldTextures;
  /** Raw elevation (km, sea floor negative), bicubic B-spline — identical filter to GLSL sampleHeightKm. */
  heightKmAt(lon: number, lat: number): number;
  /**
   * Ground height in km before exaggeration exactly as the terrain mesh shapes it (GLSL groundKm):
   * land slab, coast bevel, sea floor scaled, procedural detail (which depends on widthKm).
   * Scene y = groundKmAt(...) × exaggerationForWidth(widthKm).
   */
  groundKmAt(lon: number, lat: number, widthKm: number, seabedScale?: number): number;
  /** True on dry land (not ocean, not lake). */
  isLand(lon: number, lat: number): boolean;
  /** Signed distance to the ocean coastline, km (+ inland; lakes count as land), ±150 clamp. */
  coastDistKm(lon: number, lat: number): number;
  /** Signed distance to any water (ocean + lakes), km (+ on dry land). */
  shoreDistKm(lon: number, lat: number): number;
  /** Glacier / ice-sheet coverage 0..1. */
  iceAt(lon: number, lat: number): number;
  /** Lake coverage 0..1. */
  lakeAt(lon: number, lat: number): number;
  /** Sub-pixel roughness std-dev, km. */
  roughnessKm(lon: number, lat: number): number;
  climateAt(lon: number, lat: number, out?: ClimateSample): ClimateSample;
  /** Air temperature °C on a game day of the year (continuous seasonal model from the manifest). */
  monthTempC(lon: number, lat: number, dayOfYear: number): number;
  /** Köppen–Geiger class 1..30 (0 = far ocean); see manifest.koppenLegend. */
  koppenAt(lon: number, lat: number): number;
  /** Land snow in game month m (0..11), from snow.png bits (nearest texel). */
  snowAt(lon: number, lat: number, month: number): boolean;
  /** Sea ice in game month m (0..11). */
  seaIceAt(lon: number, lat: number, month: number): boolean;
  /** Water fraction from landmask_small (1 − land + lake), bilinear. */
  waterFractionAt(lon: number, lat: number): number;
  rivers: River[];
  riversCoarse: River[];
  /** The real 135 Nascentes (ids stable per bake). */
  nascentes: Nascente[];
  veios: Veio[];
}
