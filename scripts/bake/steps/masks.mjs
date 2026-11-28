// Natural Earth polygons → anti-aliased land / lake / ice coverage masks.
import fs from "node:fs";
import { neZip } from "../sources.mjs";
import { readShpZip, polygonsOf } from "../lib/shp.mjs";
import { rasterizePolygons, halve } from "../lib/rasterize.mjs";
import { saveGrid, loadGrid, resampleArea, interleave, toU8, writePNG, writeWebPLossless } from "../lib/raster.mjs";
import { cache, out, upToDate } from "../lib/paths.mjs";
import { log } from "../lib/log.mjs";

export const LAND_8192_U8 = cache("land_8192.u8"); // binary (coverage ≥ 0.5) at 8192×4096, for the SDF
export const WATER_8192_U8 = cache("landnolake_8192.u8"); // binary land minus lakes at 8192×4096
export const LAND_4096 = cache("land_4096.f32");
export const LAKE_4096 = cache("lake_4096.f32");
export const ICE_4096 = cache("ice_4096.f32");

export function saveU8(file, w, h, u8) {
  const head = Buffer.alloc(16);
  head.write("TKU1", 0);
  head.writeUInt32LE(w, 4);
  head.writeUInt32LE(h, 8);
  fs.writeFileSync(file, Buffer.concat([head, Buffer.from(u8.buffer, u8.byteOffset, u8.byteLength)]));
}
export function loadU8(file) {
  const b = fs.readFileSync(file);
  return { w: b.readUInt32LE(4), h: b.readUInt32LE(8), data: new Uint8Array(b.buffer, b.byteOffset + 16, b.length - 16) };
}

async function polys(layers) {
  const all = [];
  for (const l of layers) {
    const feats = await readShpZip(neZip(l));
    for (const p of polygonsOf(feats)) all.push(p);
  }
  return all;
}

export async function runMasks({ force = false, stepFiles = [] } = {}) {
  const outs = [out("masks.webp"), out("landmask_small.png"), LAND_8192_U8, WATER_8192_U8, LAND_4096, LAKE_4096, ICE_4096];
  const ins = [
    ...["ne_10m_land", "ne_10m_minor_islands", "ne_10m_lakes", "ne_10m_lakes_europe", "ne_10m_lakes_north_america", "ne_10m_glaciated_areas", "ne_10m_antarctic_ice_shelves_polys"].map(neZip),
    ...stepFiles,
  ];
  if (!force && upToDate(outs, ins)) {
    log.info("masks: up to date");
    return;
  }
  const W2 = 8192,
    H2 = 4096;
  log.info("rasterising land + minor islands at 8192×4096");
  const land8 = rasterizePolygons(await polys(["ne_10m_land", "ne_10m_minor_islands"]), W2, H2);
  log.info(`  ${land8.count} polygons`);
  log.info("rasterising lakes (+ Europe / North America supplements)");
  const lake8 = rasterizePolygons(await polys(["ne_10m_lakes", "ne_10m_lakes_europe", "ne_10m_lakes_north_america"]), W2, H2);
  log.info(`  ${lake8.count} polygons`);
  log.info("rasterising glaciated areas + Antarctic ice shelves");
  const ice8 = rasterizePolygons(await polys(["ne_10m_glaciated_areas", "ne_10m_antarctic_ice_shelves_polys"]), W2, H2);
  log.info(`  ${ice8.count} polygons`);

  // Lakes only count where there is land (NE lakes sit inside land polygons).
  for (let i = 0; i < lake8.data.length; i++) lake8.data[i] = Math.min(lake8.data[i], land8.data[i]);

  const bin = new Uint8Array(W2 * H2);
  const binNoLake = new Uint8Array(W2 * H2);
  for (let i = 0; i < bin.length; i++) {
    bin[i] = land8.data[i] >= 0.5 ? 1 : 0;
    binNoLake[i] = land8.data[i] - lake8.data[i] >= 0.5 ? 1 : 0;
  }
  saveU8(LAND_8192_U8, W2, H2, bin);
  saveU8(WATER_8192_U8, W2, H2, binNoLake);

  const land = halve(land8);
  const lake = halve(lake8);
  const ice = halve(ice8);
  saveGrid(LAND_4096, land);
  saveGrid(LAKE_4096, lake);
  saveGrid(ICE_4096, ice);

  let landFrac = 0;
  for (let i = 0; i < land.data.length; i++) landFrac += land.data[i] * Math.cos(((90 - ((Math.floor(i / land.w) + 0.5) * 180) / land.h) * Math.PI) / 180);
  let norm = 0;
  for (let y = 0; y < land.h; y++) norm += land.w * Math.cos(((90 - ((y + 0.5) * 180) / land.h) * Math.PI) / 180);
  log.info(`land fraction of Earth's surface (area-weighted): ${((landFrac / norm) * 100).toFixed(1)}% (expected ≈29%)`);

  const R = toU8(land, (v) => v * 255);
  const G = toU8(lake, (v) => v * 255);
  const B = toU8(ice, (v) => v * 255);
  const s = await writeWebPLossless(out("masks.webp"), interleave(R, G, B), land.w, land.h, 3);
  log.info(`masks.webp ${(s / 1e6).toFixed(2)} MB`);

  const ls = resampleArea(land, 512, 256);
  const lk = resampleArea(lake, 512, 256);
  const ic = resampleArea(ice, 512, 256);
  await writePNG(
    out("landmask_small.png"),
    interleave(
      toU8(ls, (v) => v * 255),
      toU8(lk, (v) => v * 255),
      toU8(ic, (v) => v * 255),
    ),
    512,
    256,
    3,
  );
  // keep loadGrid referenced for consumers
  void loadGrid;
}
