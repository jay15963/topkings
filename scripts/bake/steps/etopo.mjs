// ETOPO 2022 → elevation (land + bathymetry), Imhof-style relief, small preview grids.
import fs from "node:fs";
import { ETOPO, etopoBand } from "../sources.mjs";
import { openNetcdf3, readVar } from "../lib/netcdf3.mjs";
import {
  makeGrid,
  saveGrid,
  loadGrid,
  resampleArea,
  blurKm,
  kmPerPxX,
  kmPerPxY,
  clamp,
  interleave,
  writePNG,
  writeWebPLossless,
  writeWebPLossy,
} from "../lib/raster.mjs";
import { cache, out, upToDate } from "../lib/paths.mjs";
import { log } from "../lib/log.mjs";

export const W = 4096;
export const H = 2048;
export const ELEV_FULL = cache("etopo_10800x5400.f32");
export const ELEV_4096 = cache("elev_4096.f32");
export const ELEV_2048 = cache("elev_2048.f32");
export const ELEV_1024 = cache("elev_1024.f32");

// elevation.png encoding (documented in manifest.json)
export const DISPLAY_LAND_MAX = 8800;
export const DISPLAY_SEA_MAX = 11000;
const SLOPE_KNEE = 2.2;
const LAND_EXAG = 22;
const SEA_EXAG = 7;
export const ROUGH_MAX = 1200; // m, roughness channel scale
const ROUGH_BLUR_KM = 10;

/** 12-bit elevation code: sqrt-compressed so precision is finest near sea level (see manifest). */
export function elevCode(z) {
  return z >= 0
    ? 2048 + Math.round(2047 * Math.sqrt(Math.min(z, DISPLAY_LAND_MAX) / DISPLAY_LAND_MAX))
    : 2047 - Math.round(2047 * Math.sqrt(Math.min(-z, DISPLAY_SEA_MAX) / DISPLAY_SEA_MAX));
}
export function elevDecode(v) {
  return v >= 2048 ? DISPLAY_LAND_MAX * ((v - 2048) / 2047) ** 2 : -DISPLAY_SEA_MAX * ((2047 - v) / 2047) ** 2;
}

/** Assemble the 12 NetCDF bands into one north-up 10800×5400 grid (cached). */
function assemble() {
  if (upToDate([ELEV_FULL], Array.from({ length: ETOPO.bands }, (_, b) => etopoBand(b)))) return loadGrid(ELEV_FULL);
  log.info("assembling ETOPO bands → 10800×5400");
  const g = makeGrid(ETOPO.cols, ETOPO.rows);
  let filled = 0;
  for (let b = 0; b < ETOPO.bands; b++) {
    const nc = openNetcdf3(etopoBand(b));
    const lat = readVar(nc, "latitude").data;
    const lon = readVar(nc, "longitude").data;
    const z = readVar(nc, "z").data;
    if (lon.length !== ETOPO.cols) throw new Error(`band ${b}: ${lon.length} cols`);
    for (let i = 0; i < lat.length; i++) {
      // row from the north edge, pixel-is-area with 1/30° cells
      const row = Math.round((90 - lat[i]) * 30 - 0.5);
      if (row < 0 || row >= ETOPO.rows) continue;
      g.data.set(z.subarray(i * lon.length, (i + 1) * lon.length), row * ETOPO.cols);
      filled++;
    }
  }
  if (filled !== ETOPO.rows) throw new Error(`ETOPO: filled ${filled} of ${ETOPO.rows} rows`);
  let nan = 0;
  for (let i = 0; i < g.data.length; i++)
    if (!(g.data[i] === g.data[i])) {
      g.data[i] = 0;
      nan++;
    }
  if (nan) log.warn(`ETOPO: ${nan} NaN samples set to 0`);
  saveGrid(ELEV_FULL, g);
  return g;
}

/**
 * Multi-directional Lambert hillshade (Imhof: main light 315°, fills 270° and 360°, sun 45° high),
 * exaggerated separately on land and sea. Returns 0..1 with flat ground = sin(45°) ≈ 0.707.
 */
function hillshade(g, landExag, seaExag) {
  const { w, h, data } = g;
  const kx = kmPerPxX(w, h);
  const ky = kmPerPxY(h) * 1000;
  const lights = [
    [315, 0.6],
    [270, 0.2],
    [360, 0.2],
  ].map(([az, wt]) => {
    const a = (az * Math.PI) / 180;
    const alt = (45 * Math.PI) / 180;
    // light vector in (east, north, up)
    return { lx: Math.sin(a) * Math.cos(alt), ly: Math.cos(a) * Math.cos(alt), lz: Math.sin(alt), wt };
  });
  const outA = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const dx = Math.max(kx[y] * 1000, 0.3 * ky);
    const yn = Math.max(0, y - 1);
    const ys = Math.min(h - 1, y + 1);
    for (let x = 0; x < w; x++) {
      const xe = (x + 1) % w;
      const xw = (x - 1 + w) % w;
      const z = data[y * w + x];
      const ex = z >= 0 ? landExag : seaExag;
      // Horn's method
      const a = data[yn * w + xw],
        b = data[yn * w + x],
        c = data[yn * w + xe];
      const d = data[y * w + xw],
        f = data[y * w + xe];
      const gg = data[ys * w + xw],
        hh = data[ys * w + x],
        ii = data[ys * w + xe];
      let dzdx = ((c + 2 * f + ii - (a + 2 * d + gg)) / (8 * dx)) * ex; // east
      let dzdy = ((a + 2 * b + c - (gg + 2 * hh + ii)) / (8 * ky)) * ex; // north
      // Soft-clamp the exaggerated slope (tone-maps relief: plains gain, cliffs never go black).
      const m = Math.sqrt(dzdx * dzdx + dzdy * dzdy);
      if (m > 1e-9) {
        const k = 1 / (1 + m / SLOPE_KNEE);
        dzdx *= k;
        dzdy *= k;
      }
      // surface normal (-dzdx, -dzdy, 1) normalised
      const inv = 1 / Math.sqrt(dzdx * dzdx + dzdy * dzdy + 1);
      const nx = -dzdx * inv,
        ny = -dzdy * inv,
        nz = inv;
      let s = 0;
      for (const L of lights) s += L.wt * Math.max(0, nx * L.lx + ny * L.ly + nz * L.lz);
      outA[y * w + x] = s;
    }
  }
  return { w, h, data: outA };
}

export async function runEtopo({ force = false, stepFiles = [] } = {}) {
  const outs = [out("elevation.webp"), out("relief.webp"), out("elevation_small.png"), ELEV_4096, ELEV_2048, ELEV_1024];
  const ins = [...Array.from({ length: ETOPO.bands }, (_, b) => etopoBand(b)), ...stepFiles];
  if (!force && upToDate(outs, ins)) {
    log.info("etopo: up to date");
    return;
  }
  const full = assemble();
  log.info("downsampling (area-weighted) → 4096×2048, 2048×1024, 1024×512");
  const e4 = resampleArea(full, W, H);
  saveGrid(ELEV_4096, e4);
  const e2 = resampleArea(e4, 2048, 1024);
  saveGrid(ELEV_2048, e2);
  const e1 = resampleArea(e4, 1024, 512);
  saveGrid(ELEV_1024, e1);

  // ---- sub-pixel roughness: std-dev of the 2′ samples inside each 4096 pixel
  const sq = { w: full.w, h: full.h, data: new Float32Array(full.data.length) };
  for (let i = 0; i < sq.data.length; i++) sq.data[i] = full.data[i] * full.data[i];
  const e4sq = resampleArea(sq, W, H);
  sq.data = null;
  const rough = makeGrid(W, H);
  for (let i = 0; i < rough.data.length; i++) rough.data[i] = Math.sqrt(Math.max(0, e4sq.data[i] - e4.data[i] ** 2));
  const roughB = blurKm(rough, ROUGH_BLUR_KM); // smooth + 32 levels: cheap to store, plenty for detail modulation

  // ---- elevation.webp: 12-bit sqrt code v (R = v >> 4, G = (v & 15) << 4 | 8), B = roughness
  const n = W * H;
  const R = new Uint8Array(n),
    G = new Uint8Array(n),
    B = new Uint8Array(n);
  let zmin = Infinity,
    zmax = -Infinity,
    maxErr = 0;
  for (let i = 0; i < n; i++) {
    const z = e4.data[i];
    zmin = Math.min(zmin, z);
    zmax = Math.max(zmax, z);
    const v = elevCode(z);
    R[i] = v >> 4;
    G[i] = ((v & 15) << 4) | 8;
    const q = Math.min(31, Math.floor(Math.sqrt(Math.min(roughB.data[i], ROUGH_MAX) / ROUGH_MAX) * 32));
    B[i] = q * 8 + 4;
    if (z > -6000 && z < 6000) maxErr = Math.max(maxErr, Math.abs(elevDecode(v) - z));
  }
  log.info(`elevation range ${zmin.toFixed(0)} … ${zmax.toFixed(0)} m; 12-bit max quantisation error ${maxErr.toFixed(1)} m (|z|<6000)`);
  const sz = await writeWebPLossless(out("elevation.webp"), interleave(R, G, B), W, H, 3);
  log.info(`elevation.webp ${(sz / 1e6).toFixed(2)} MB`);

  // ---- relief.webp (grayscale): multi-azimuth Imhof hillshade, flat ground = 180
  log.info("relief: hillshade at 2′ then area-downsample, blended with generalised 4096 shade");
  const hsFine = resampleArea(hillshade(blurKm(full, 2.0), LAND_EXAG, SEA_EXAG), W, H);
  const hsBroad = hillshade(blurKm(e4, 12), LAND_EXAG * 1.6, SEA_EXAG * 1.6);
  const RR = new Uint8Array(n);
  for (let i = 0; i < n; i++) RR[i] = clamp(Math.round((0.6 * hsFine.data[i] + 0.4 * hsBroad.data[i]) * 255), 0, 255);
  const rs = await writeWebPLossy(out("relief.webp"), RR, W, H, 1, 88);
  log.info(`relief.webp ${(rs / 1e6).toFixed(2)} MB`);

  // ---- elevation_small.png 1024×512: same 12-bit code (B = 0), for CPU sampling (mountain fraction)
  const r1 = new Uint8Array(1024 * 512),
    g1 = new Uint8Array(1024 * 512),
    b1 = new Uint8Array(1024 * 512);
  for (let i = 0; i < r1.length; i++) {
    const v = elevCode(e1.data[i]);
    r1[i] = v >> 4;
    g1[i] = ((v & 15) << 4) | 8;
  }
  await writePNG(out("elevation_small.png"), interleave(r1, g1, b1), 1024, 512, 3);
  fs.utimesSync(ELEV_1024, new Date(), new Date());
}
