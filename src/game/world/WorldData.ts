/**
 * Loads and decodes the baked real-Earth data (public/data, see manifest.json) into GPU data
 * textures + CPU samplers. Client-only (uses createImageBitmap / canvas); call from the game.
 *
 * Public API (contract): loadWorld(onProgress) → Promise<WorldData>; WorldData.nascentes is the
 * real list of 135 Nascentes. WorldData is the render contract's WorldAssets.
 */
import * as THREE from "three";
import { assetUrl } from "../core/paths";
import type { Nascente } from "../core/types";
import type { ClimateSample, River, Veio, WorldAssets, WorldManifest, WorldTextures } from "./types";
import { project } from "../render/core/projection";
import { worldFbm, worldNoise } from "../render/core/noise";

export type { WorldAssets, WorldTextures, River, Veio } from "./types";

/** The loaded world. Same object as the render contract's WorldAssets. */
export type WorldData = WorldAssets;

const EW = 4096;
const EH = 2048;
const AW = 2048;
const AH = 1024;

const FILES = [
  "elevation.webp",
  "relief.webp",
  "masks.webp",
  "coast_sdf.webp",
  "climate.webp",
  "ocean.png",
  "snow.png",
  "koppen.png",
  "landmask_small.png",
  "rivers.json",
  "rivers_coarse.json",
  "nascentes.json",
  "veios.json",
] as const;
type FileName = (typeof FILES)[number];

const yieldFrame = () => new Promise<void>((r) => setTimeout(r, 0));

/** Fetch with byte progress. */
async function fetchBytes(url: string, onBytes: (n: number) => void): Promise<ArrayBuffer> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`loadWorld: ${url} → HTTP ${res.status}`);
  if (!res.body) {
    const buf = await res.arrayBuffer();
    onBytes(buf.byteLength);
    return buf;
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.byteLength;
    onBytes(value.byteLength);
  }
  const out = new Uint8Array(total);
  let o = 0;
  for (const c of chunks) {
    out.set(c, o);
    o += c.byteLength;
  }
  return out.buffer;
}

async function toBitmap(buf: ArrayBuffer, type: string): Promise<ImageBitmap> {
  return createImageBitmap(new Blob([buf], { type }), {
    premultiplyAlpha: "none",
    colorSpaceConversion: "none",
  });
}

type Ctx2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
/** Read back RGBA bytes of a bitmap (optionally rescaled; nearest when smooth=false). */
function pixels(bmp: ImageBitmap, w = bmp.width, h = bmp.height, smooth = true): Uint8ClampedArray {
  let ctx: Ctx2D | null;
  if (typeof OffscreenCanvas !== "undefined") {
    ctx = new OffscreenCanvas(w, h).getContext("2d", { willReadFrequently: true });
  } else {
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    ctx = c.getContext("2d", { willReadFrequently: true });
  }
  if (!ctx) throw new Error("loadWorld: no 2D canvas for decoding");
  ctx.imageSmoothingEnabled = smooth;
  if (smooth) ctx.imageSmoothingQuality = "high";
  ctx.drawImage(bmp, 0, 0, w, h);
  const data = ctx.getImageData(0, 0, w, h).data;
  // Release the canvas backing store early on memory-tight devices.
  if ("canvas" in ctx && ctx.canvas) {
    (ctx.canvas as { width: number }).width = 1;
    (ctx.canvas as { height: number }).height = 1;
  }
  return data;
}

function bitmapTexture(bmp: ImageBitmap, nearest: boolean, mips: boolean): THREE.Texture {
  const t = new THREE.Texture(bmp);
  t.flipY = false;
  t.premultiplyAlpha = false;
  t.colorSpace = THREE.NoColorSpace;
  t.wrapS = THREE.RepeatWrapping;
  t.wrapT = THREE.ClampToEdgeWrapping;
  t.magFilter = nearest ? THREE.NearestFilter : THREE.LinearFilter;
  t.minFilter = nearest ? THREE.NearestFilter : mips ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter;
  t.generateMipmaps = !nearest && mips;
  t.needsUpdate = true;
  return t;
}

function dataTexture(
  data: Uint8Array | Uint16Array,
  w: number,
  h: number,
  format: THREE.PixelFormat,
  type: THREE.TextureDataType,
  mips: boolean,
): THREE.DataTexture {
  const t = new THREE.DataTexture(data, w, h, format, type);
  t.flipY = false;
  t.colorSpace = THREE.NoColorSpace;
  t.wrapS = THREE.RepeatWrapping;
  t.wrapT = THREE.ClampToEdgeWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = mips ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter;
  t.generateMipmaps = mips;
  t.anisotropy = mips ? 4 : 1;
  t.unpackAlignment = 1;
  t.needsUpdate = true;
  return t;
}

/** Elevation code (0..4095) → km. */
function codeToKm(v: number): number {
  if (v >= 2048) {
    const t = (v - 2048) / 2047;
    return 8.8 * t * t;
  }
  const t = (2047 - v) / 2047;
  return -11 * t * t;
}

/** Half-float bits → float, as a lookup table (256 KB). */
function halfLut(): Float32Array {
  const lut = new Float32Array(65536);
  for (let h = 0; h < 65536; h++) lut[h] = THREE.DataUtils.fromHalfFloat(h);
  return lut;
}

const smoothstep = (a: number, b: number, v: number) => {
  const t = Math.min(1, Math.max(0, (v - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

export async function loadWorld(onProgress?: (p: number) => void): Promise<WorldData> {
  const report = (p: number) => onProgress?.(Math.max(0, Math.min(1, p)));
  report(0);
  const manifest = (await (await fetch(assetUrl("/data/manifest.json"))).json()) as WorldManifest;
  const totalBytes = FILES.reduce((s, f) => s + (manifest.files[f]?.bytes ?? 0), 0) || 1;
  let loaded = 0;
  const DL = 0.82; // share of the bar for downloads; the rest is decoding
  const bufs = {} as Record<FileName, ArrayBuffer>;
  await Promise.all(
    FILES.map(async (f) => {
      const path = manifest.files[f]?.path ?? `/data/${f}`;
      bufs[f] = await fetchBytes(assetUrl(path), (n) => {
        loaded += n;
        report((DL * loaded) / totalBytes);
      });
    }),
  );
  let step = 0;
  const STEPS = 9;
  const tick = async () => {
    step++;
    report(DL + ((1 - DL) * step) / STEPS);
    await yieldFrame();
  };

  // --- elevation → R16F km + roughness ---
  const elevBmp = await toBitmap(bufs["elevation.webp"], "image/webp");
  const ep = pixels(elevBmp);
  elevBmp.close();
  const kmHalf = new Uint16Array(4096);
  for (let v = 0; v < 4096; v++) kmHalf[v] = THREE.DataUtils.toHalfFloat(codeToKm(v));
  const elev = new Uint16Array(EW * EH);
  const roughFull = new Uint8Array(EW * EH);
  for (let i = 0, j = 0; i < elev.length; i++, j += 4) {
    elev[i] = kmHalf[ep[j] * 16 + (ep[j + 1] >> 4)];
    roughFull[i] = ep[j + 2];
  }
  await tick();

  // --- surface: R ocean SDF, G all-water SDF, B ice, A hillshade ---
  const surface = new Uint8Array(EW * EH * 4);
  const oceanDistFull = new Uint8Array(EW * EH);
  {
    const cp = pixels(await toBitmap(bufs["coast_sdf.webp"], "image/webp"));
    for (let i = 0; i < EW * EH; i++) {
      surface[i * 4] = cp[i * 4];
      surface[i * 4 + 1] = cp[i * 4 + 1];
    }
    await tick();
    for (let i = 0; i < EW * EH; i++) oceanDistFull[i] = cp[i * 4 + 2];
  }
  const aux = new Uint8Array(AW * AH * 4);
  {
    const mp = pixels(await toBitmap(bufs["masks.webp"], "image/webp"));
    for (let i = 0; i < EW * EH; i++) surface[i * 4 + 2] = mp[i * 4 + 2];
    // aux R/G: land & lake coverage, 2×2 box down-sample
    for (let y = 0; y < AH; y++) {
      for (let x = 0; x < AW; x++) {
        const a = ((2 * y) * EW + 2 * x) * 4;
        const b = a + 4;
        const c = a + EW * 4;
        const d = c + 4;
        const o = (y * AW + x) * 4;
        aux[o] = (mp[a] + mp[b] + mp[c] + mp[d] + 2) >> 2;
        aux[o + 1] = (mp[a + 1] + mp[b + 1] + mp[c + 1] + mp[d + 1] + 2) >> 2;
        const ia = 2 * y * EW + 2 * x;
        aux[o + 2] = (oceanDistFull[ia] + oceanDistFull[ia + 1] + oceanDistFull[ia + EW] + oceanDistFull[ia + EW + 1] + 2) >> 2;
        aux[o + 3] = (roughFull[ia] + roughFull[ia + 1] + roughFull[ia + EW] + roughFull[ia + EW + 1] + 2) >> 2;
      }
    }
    await tick();
  }
  {
    const rp = pixels(await toBitmap(bufs["relief.webp"], "image/webp"));
    for (let i = 0; i < EW * EH; i++) surface[i * 4 + 3] = rp[i * 4];
    await tick();
  }

  // --- small rasters: GPU from bitmaps, CPU copies at reduced size ---
  const climateBmp = await toBitmap(bufs["climate.webp"], "image/webp");
  const climateCpu = pixels(climateBmp, 1024, 512, true);
  const oceanBmp = await toBitmap(bufs["ocean.png"], "image/png");
  const snowBmp = await toBitmap(bufs["snow.png"], "image/png");
  const snowCpu = pixels(snowBmp, 2048, 1024, false);
  const koppenBmp = await toBitmap(bufs["koppen.png"], "image/png");
  const koppenCpu = pixels(koppenBmp, AW, AH, false);
  const lmBmp = await toBitmap(bufs["landmask_small.png"], "image/png");
  const landSmall = pixels(lmBmp, 512, 256, false);
  lmBmp.close();
  await tick();

  const textures: WorldTextures = {
    elevation: dataTexture(elev, EW, EH, THREE.RedFormat, THREE.HalfFloatType, false),
    surface: dataTexture(surface, EW, EH, THREE.RGBAFormat, THREE.UnsignedByteType, true),
    aux: dataTexture(aux, AW, AH, THREE.RGBAFormat, THREE.UnsignedByteType, true),
    snow: bitmapTexture(snowBmp, true, false),
    climate: bitmapTexture(climateBmp, false, true),
    koppen: bitmapTexture(koppenBmp, true, false),
    ocean: bitmapTexture(oceanBmp, false, false),
  };
  textures.elevation.internalFormat = "R16F";
  textures.elevation.name = "tElevation";
  textures.surface.name = "tSurface";
  textures.aux.name = "tAux";
  await tick();

  const td = new TextDecoder();
  const json = <T>(f: FileName): T => JSON.parse(td.decode(bufs[f])) as T;
  const rivers = json<{ rivers: River[] }>("rivers.json").rivers;
  await tick();
  const riversCoarse = json<{ rivers: River[] }>("rivers_coarse.json").rivers;
  const nascentes = json<Nascente[]>("nascentes.json");
  const veios = json<Veio[]>("veios.json");
  await tick();

  // ---------------------------------------------------------------- CPU samplers
  const lut = halfLut();
  const wrapI = (x: number, w: number) => ((x % w) + w) % w;
  const clampI = (y: number, h: number) => (y < 0 ? 0 : y >= h ? h - 1 : y);
  /** Texel coords (pixel-is-area, centres at +0.5) of lon/lat in a w×h equirect raster. */
  const tx = (lon: number, w: number) => ((lon + 180) / 360) * w - 0.5;
  const ty = (lat: number, h: number) => ((90 - lat) / 180) * h - 0.5;

  const elevAt = (x: number, y: number) => lut[elev[clampI(y, EH) * EW + wrapI(x, EW)]];
  function heightKmAt(lon: number, lat: number): number {
    const px = tx(lon, EW);
    const py = ty(lat, EH);
    const ix = Math.floor(px);
    const iy = Math.floor(py);
    const fx = px - ix;
    const fy = py - iy;
    const wx = bspline(fx, wxs);
    const wy = bspline(fy, wys);
    let s = 0;
    for (let j = 0; j < 4; j++) {
      let row = 0;
      for (let i = 0; i < 4; i++) row += wx[i] * elevAt(ix - 1 + i, iy - 1 + j);
      s += wy[j] * row;
    }
    return s;
  }
  const wxs = new Float64Array(4);
  const wys = new Float64Array(4);

  /** Bilinear on an RGBA8 raster channel, 0..255 (matches GPU LINEAR filtering). */
  function bilinear(data: ArrayLike<number>, w: number, h: number, ch: number, lon: number, lat: number): number {
    const px = tx(lon, w);
    const py = ty(lat, h);
    const ix = Math.floor(px);
    const iy = Math.floor(py);
    const fx = px - ix;
    const fy = py - iy;
    const x0 = wrapI(ix, w);
    const x1 = wrapI(ix + 1, w);
    const y0 = clampI(iy, h);
    const y1 = clampI(iy + 1, h);
    const a = data[(y0 * w + x0) * 4 + ch];
    const b = data[(y0 * w + x1) * 4 + ch];
    const c = data[(y1 * w + x0) * 4 + ch];
    const d = data[(y1 * w + x1) * 4 + ch];
    return (a + (b - a) * fx) * (1 - fy) + (c + (d - c) * fx) * fy;
  }
  function nearest(data: ArrayLike<number>, w: number, h: number, ch: number, lon: number, lat: number): number {
    const x = wrapI(Math.floor(((lon + 180) / 360) * w), w);
    const y = clampI(Math.floor(((90 - lat) / 180) * h), h);
    return data[(y * w + x) * 4 + ch];
  }
  const sdf = (v: number) => (v - 128) * (150 / 127);
  const coastDistKm = (lon: number, lat: number) => sdf(bilinear(surface, EW, EH, 0, lon, lat));
  const shoreDistKm = (lon: number, lat: number) => sdf(bilinear(surface, EW, EH, 1, lon, lat));
  const roughnessKm = (lon: number, lat: number) => {
    const r = Math.max(0, (bilinear(aux, AW, AH, 3, lon, lat) - 4) / 8 / 31);
    return 1.2 * r * r;
  };
  const xz = { x: 0, z: 0 };
  function groundKmAt(lon: number, lat: number, widthKm: number, seabedScale = 0.12): number {
    const h = heightKmAt(lon, lat);
    const d = coastDistKm(lon, lat);
    const landF = smoothstep(-1.5, 3.0, d);
    let detail = 0;
    const fade = smoothstep(3200, 900, widthKm);
    if (fade > 0) {
      project(lon, lat, xz);
      const n = worldFbm(xz.x, xz.z, 1, 11) * 2 - 1;
      const r1 = 1 - Math.abs(worldNoise(xz.x, xz.z, 2, 23) * 2 - 1);
      const r2 = 1 - Math.abs(worldNoise(xz.x, xz.z, 4, 29) * 2 - 1);
      const r3 = 1 - Math.abs(worldNoise(xz.x, xz.z, 8, 31) * 2 - 1);
      const ridged = 0.5 * r1 * r1 + 0.32 * r2 * r2 * r1 + 0.18 * r3 * r3 * r2;
      detail = fade * roughnessKm(lon, lat) * (0.5 * n + 1.0 * (ridged - 0.33));
    }
    const hp = Math.max(h, 0);
    const land = hp + 0.03 + 0.02 * smoothstep(0, 60, d) + Math.max(detail, -hp * 0.6);
    const sea = Math.min(h, -0.02) * seabedScale - 0.06;
    return sea + (land - sea) * landF;
  }
  function climateAt(lon: number, lat: number, out: ClimateSample = { tempC: 0, moisture: 0, ampC: 0 }): ClimateSample {
    out.tempC = (bilinear(climateCpu, 1024, 512, 0, lon, lat) / 255) * 85 - 50;
    out.moisture = bilinear(climateCpu, 1024, 512, 1, lon, lat) / 255;
    out.ampC = (bilinear(climateCpu, 1024, 512, 2, lon, lat) / 255) * 40;
    return out;
  }
  const cs: ClimateSample = { tempC: 0, moisture: 0, ampC: 0 };
  function monthTempC(lon: number, lat: number, day: number): number {
    climateAt(lon, lat, cs);
    const dCold = 118 + (300 - 118) * smoothstep(-4, 4, lat);
    return cs.tempC - cs.ampC * Math.cos((2 * Math.PI * (day - dCold)) / 365);
  }
  function snowBits(lon: number, lat: number): [number, number] {
    const r = nearest(snowCpu, 2048, 1024, 0, lon, lat);
    const g = nearest(snowCpu, 2048, 1024, 1, lon, lat);
    const b = nearest(snowCpu, 2048, 1024, 2, lon, lat);
    return [r | ((g & 15) << 8), b | ((g >> 4) << 8)];
  }

  const world: WorldData = {
    manifest,
    textures,
    heightKmAt,
    groundKmAt,
    isLand: (lon, lat) => shoreDistKm(lon, lat) > 0,
    coastDistKm,
    shoreDistKm,
    iceAt: (lon, lat) => bilinear(surface, EW, EH, 2, lon, lat) / 255,
    lakeAt: (lon, lat) => bilinear(aux, AW, AH, 1, lon, lat) / 255,
    roughnessKm,
    climateAt,
    monthTempC,
    koppenAt: (lon, lat) => nearest(koppenCpu, AW, AH, 0, lon, lat),
    snowAt: (lon, lat, m) => ((snowBits(lon, lat)[0] >> wrapI(Math.floor(m), 12)) & 1) === 1,
    seaIceAt: (lon, lat, m) => ((snowBits(lon, lat)[1] >> wrapI(Math.floor(m), 12)) & 1) === 1,
    waterFractionAt: (lon, lat) =>
      Math.min(1, Math.max(0, 1 - bilinear(landSmall, 512, 256, 0, lon, lat) / 255 + bilinear(landSmall, 512, 256, 1, lon, lat) / 255)),
    rivers,
    riversCoarse,
    nascentes,
    veios,
  };
  report(1);
  return world;
}

/** Cubic B-spline weights for fraction t (same as GLSL sampleHeightKm). */
function bspline(t: number, out: Float64Array): Float64Array {
  const t2 = t * t;
  const t3 = t2 * t;
  out[0] = (1 - 3 * t + 3 * t2 - t3) / 6;
  out[1] = (4 - 6 * t2 + 3 * t3) / 6;
  out[2] = (1 + 3 * t + 3 * t2 - 3 * t3) / 6;
  out[3] = t3 / 6;
  return out;
}
