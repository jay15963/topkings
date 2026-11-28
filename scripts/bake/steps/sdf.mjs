// Coast signed-distance fields (km) from the 8192×4096 binary masks, averaged down to 4096×2048.
import { LAND_8192_U8, WATER_8192_U8, LAND_4096, loadU8 } from "./masks.mjs";
import { loadGrid, resampleArea, resampleBilinear, interleave, clamp, writeWebPLossless, saveGrid } from "../lib/raster.mjs";
import { signedDistanceKm, distanceToKm } from "../lib/edt.mjs";
import { halve } from "../lib/rasterize.mjs";
import { cache, out, upToDate } from "../lib/paths.mjs";
import { log } from "../lib/log.mjs";

export const SDF_RANGE_KM = 150; // R,G: d = (v − 128) · 150/127
export const OCEAN_DIST_MAX_KM = 2000; // B: d = v/255 · 2000
export const SDF_4096 = cache("coast_sdf_4096.f32");
export const OCEANDIST_1024 = cache("ocean_dist_1024.f32");

function sdfAt4096(file, label) {
  const m = loadU8(file);
  log.info(`${label}: EDT at ${m.w}×${m.h}`);
  const sd = signedDistanceKm(m.data, m.w, m.h);
  return halve({ w: m.w, h: m.h, data: sd });
}

export async function runSdf({ force = false, stepFiles = [] } = {}) {
  const outs = [out("coast_sdf.webp"), SDF_4096, OCEANDIST_1024];
  if (!force && upToDate(outs, [LAND_8192_U8, WATER_8192_U8, LAND_4096, ...stepFiles])) {
    log.info("sdf: up to date");
    return;
  }
  const coast = sdfAt4096(LAND_8192_U8, "coast SDF (ocean only)");
  saveGrid(SDF_4096, coast);
  const shore = sdfAt4096(WATER_8192_U8, "shore SDF (ocean + lakes)");

  log.info("open-ocean distance at 1024×512");
  const land1 = resampleArea(loadGrid(LAND_4096), 1024, 512);
  const bin = new Uint8Array(land1.data.length);
  for (let i = 0; i < bin.length; i++) bin[i] = land1.data[i] >= 0.5 ? 1 : 0;
  const od = distanceToKm(bin, 1024, 512, 1).dist;
  const odg = { w: 1024, h: 512, data: od };
  saveGrid(OCEANDIST_1024, odg);
  const od4 = resampleBilinear(odg, 4096, 2048);

  const n = 4096 * 2048;
  const enc = (d) => clamp(Math.round(128 + (d * 127) / SDF_RANGE_KM), 0, 255);
  const R = new Uint8Array(n),
    G = new Uint8Array(n),
    B = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    R[i] = enc(coast.data[i]);
    G[i] = enc(shore.data[i]);
    B[i] = coast.data[i] > 0 ? 0 : clamp(Math.round((od4.data[i] / OCEAN_DIST_MAX_KM) * 255), 0, 255);
  }
  const s = await writeWebPLossless(out("coast_sdf.webp"), interleave(R, G, B), 4096, 2048, 3);
  log.info(`coast_sdf.webp ${(s / 1e6).toFixed(2)} MB`);
}
