// public/data/manifest.json: every published file with size, hash and exact encoding, plus credits.
import fs from "node:fs";
import crypto from "node:crypto";
import sharp from "sharp";
import { CREDITS } from "../sources.mjs";
import { out } from "../lib/paths.mjs";
import { log, fmtBytes } from "../lib/log.mjs";
import { DISPLAY_LAND_MAX, DISPLAY_SEA_MAX, ROUGH_MAX } from "./etopo.mjs";
import { SDF_RANGE_KM, OCEAN_DIST_MAX_KM } from "./sdf.mjs";
import { KOPPEN_LEGEND, T_MIN, T_MAX, AMP_MAX, SST_MIN, SST_MAX, SST_AMP_MAX, COLD_DAY_NORTH, COLD_DAY_SOUTH, LAPSE_K_PER_M } from "./climate.mjs";
import { TYPES } from "./nascentes.mjs";
import { SIM_CHANNELS, SIM_GRID_VERSION, SIM_W, SIM_H } from "./simgrid.mjs";

const RASTER_NOTE =
  "Equirectangular, pixel-is-area: pixel (x, y) covers lon −180 + 360·[x, x+1)/W, lat 90 − 180·[y, y+1)/H (row 0 = north). Wraps east–west. Upload with premultiplyAlpha 'none' and colorSpaceConversion 'none' (createImageBitmap) / UNPACK_COLORSPACE_CONVERSION_WEBGL = NONE so bytes arrive exactly; files have no alpha and no colour profile.";

const SPECS = {
  "elevation.webp": {
    kind: "raster",
    format: "WebP lossless, RGB",
    filter: "R alone may be sampled LINEAR (8-bit sqrt elevation). For the full 12 bits sample NEAREST (or 4 taps + manual bilinear).",
    channels: {
      R: "high 8 bits of the 12-bit elevation code v",
      G: "low 4 bits of v in the high nibble: G = (v & 15) << 4 | 8",
      B: `sub-pixel terrain roughness (std-dev of the 2′ ETOPO samples inside the pixel, blurred 10 km), 32 levels: rough_m = ${ROUGH_MAX}·((B − 4)/8/31)². Use to modulate procedural relief detail at close zoom.`,
    },
    decode: {
      code: "v = R·16 + floor(G/16)   (0..4095; linear-filtered approximation: v ≈ R·16 + 8)",
      elevation_m: `v ≥ 2048 → z = ${DISPLAY_LAND_MAX}·((v − 2048)/2047)²   (land, 0…${DISPLAY_LAND_MAX} m);  v < 2048 → z = −${DISPLAY_SEA_MAX}·((2047 − v)/2047)²   (sea floor, 0…−${DISPLAY_SEA_MAX} m)`,
      glsl: `float v = floor(c.r*255.0+0.5)*16.0 + floor(c.g*255.0/16.0); float z = v >= 2048.0 ? ${DISPLAY_LAND_MAX}.0*pow((v-2048.0)/2047.0,2.0) : -${DISPLAY_SEA_MAX}.0*pow((2047.0-v)/2047.0,2.0);`,
      precision: "12 bits, sqrt-compressed: < 0.5 m near sea level, ~4 m at 1000 m, ≤ 9 m at 8800 m, ≤ 11 m in the deepest trenches",
      note: "Cell means at ~9.8 km: the highest pixel is ~6400 m (summits are averaged). Sign comes from ETOPO, not from the coastline: use masks.webp for land/sea.",
    },
  },
  "relief.webp": {
    kind: "raster",
    format: "WebP lossy (q88), grayscale (R=G=B)",
    filter: "LINEAR, mipmaps welcome",
    channels: {
      R: "Imhof multi-directional Lambert hillshade (main light 315° (NW), fills 270° and 360°, sun 45° high). Flat ground = 180 (= sin 45°·255). Land exaggerated ×22, sea floor ×7, slopes soft-clamped; 60% shading computed at 2′ then averaged + 40% generalised (12 km blur) for large forms.",
    },
    decode: { shade: "s = R/255; relative to flat: s/0.707 (≈1 on plains, <1 in shade, >1 on lit slopes)" },
  },
  "masks.webp": {
    kind: "raster",
    format: "WebP lossless, RGB",
    filter: "LINEAR",
    channels: {
      R: "land coverage 0..255 (Natural Earth 10m land + minor islands, anti-aliased, 2×2 supersampled). The Caspian Sea is water (as in Natural Earth).",
      G: "lake coverage (Natural Earth 10m lakes + Europe/North America supplements); always ≤ R",
      B: "glacier / ice coverage (glaciated areas + Antarctic ice shelves; shelves lie over the sea, R = 0 there)",
    },
  },
  "coast_sdf.webp": {
    kind: "raster",
    format: "WebP lossless, RGB",
    filter: "LINEAR",
    channels: {
      R: `signed distance to the ocean coastline (lakes count as land): d_km = (R − 128)·${SDF_RANGE_KM}/127, positive inland, clamped to ±${SDF_RANGE_KM} km. 128 ≈ coast.`,
      G: `same for the shoreline of ALL water (ocean + lakes): d_km = (G − 128)·${SDF_RANGE_KM}/127. Use for water-lining around lakes too.`,
      B: `open-ocean distance from land: d_km = B/255·${OCEAN_DIST_MAX_KM} (0 on land, saturates at ${OCEAN_DIST_MAX_KM} km). Smooth, 1024×512 upsampled. For sea marginalia / depth washes.`,
    },
    decode: { method: "Exact EDT (vector propagation, latitude-aware km metric, wraps E–W) on an 8192×4096 binary mask, averaged 2×2." },
  },
  "climate.webp": {
    kind: "raster",
    format: "WebP lossless, RGB, 2048×1024",
    filter: "LINEAR",
    channels: {
      R: `annual mean air temperature over land, °C = R/255·${T_MAX - T_MIN} + (${T_MIN})  (lapse-rate downscaled with ETOPO, ${LAPSE_K_PER_M * 1000} K/km; blurred 8 km)`,
      G: "moisture 0..1 = G/255: aridity index P/PET (Thornthwaite PET) mapped as clamp((log10(AI) + 1.5)/2, 0, 1): ≈0 hyper-arid desert, 0.25 arid, 0.4 semi-arid, 0.6 sub-humid, 0.75 humid (AI 1), 1 very wet; blurred 22 km",
      B: `seasonal half-range of monthly air temperature, °C = B/255·${AMP_MAX}`,
    },
    decode: {
      monthly_temperature: `T(gameDay) ≈ Tmean − amp·cos(2π·(gameDay − dCold)/365), dCold = ${COLD_DAY_NORTH} in the north, ${COLD_DAY_SOUTH} in the south (fitted: 304 / 119). Gives a continuous snowline through the year.`,
      coverage: "Land fields are extended smoothly over the sea (so coast pixels are valid); use ocean.png for water. Antarctica (no station coverage) is modelled: Tmean = −11 − 0.0126·z °C, amp = 8 + 0.0028·z °C.",
    },
  },
  "ocean.png": {
    kind: "raster",
    format: "PNG, RGB, 1024×512",
    filter: "LINEAR",
    channels: {
      R: `annual mean sea-surface temperature, °C = R/255·${SST_MAX - SST_MIN} + (${SST_MIN})`,
      G: `seasonal half-range of SST, °C = G/255·${SST_AMP_MAX} (same phase convention as climate.webp)`,
      B: "maximum monthly sea-ice concentration in the year, 0..1 = B/255",
    },
    decode: { coverage: "Sea fields are extended smoothly over land so coast pixels are valid." },
  },
  "snow.png": {
    kind: "raster",
    format: "PNG, RGB, 4096×2048",
    filter: "NEAREST (bit masks; for smooth edges decode 4 taps and blend, then add noise)",
    channels: {
      R: "land snow, game months 0–7: bit m set ⇔ monthly mean temperature at that pixel's elevation < 0 °C in game month m",
      G: "low nibble: land snow months 8–11 (bit m−8); high nibble: sea-ice months 8–11 (bit m−8+4)",
      B: "sea ice, game months 0–7: bit m set ⇔ climatological ice concentration ≥ 25% (OISST 1991–2020, smoothed 70 km)",
    },
    decode: {
      glsl: "int r=int(c.r*255.+.5), g=int(c.g*255.+.5), b=int(c.b*255.+.5); int snow = r | ((g & 15) << 8); int ice = b | ((g >> 4) << 8); bool snowy = ((snow >> month) & 1) == 1;",
      months:
        "Game month m spans game days [m·365/12, (m+1)·365/12); day 0 = northern vernal equinox (~20 March). Month 0 ≈ late Mar–Apr, 3 ≈ late Jun–Jul, 6 ≈ late Sep–Oct, 9 ≈ late Dec–Jan. Values are evaluated at each game month's centre from the calendar-month climatology.",
      permanent: "Glaciers / ice sheets (masks.B ≥ 0.5) have all 12 snow bits; Antarctic ice shelves all 12 sea-ice bits.",
    },
  },
  "koppen.png": {
    kind: "raster",
    format: "PNG, grayscale, 2048×1024",
    filter: "NEAREST",
    channels: { L: "Köppen–Geiger class 1..30 (Beck et al. 2018, present day), 0 = far ocean; classes are extended ~120 km past coasts. See koppenLegend." },
  },
  "landmask_small.png": {
    kind: "raster",
    format: "PNG, RGB, 512×256 (for CPU sampling: sea fraction)",
    filter: "any",
    channels: { R: "land coverage", G: "lake coverage", B: "ice coverage (same as masks.webp, area-averaged)" },
    decode: { seaFraction: "water = 1 − R/255 + G/255" },
  },
  "elevation_small.png": {
    kind: "raster",
    format: "PNG, RGB, 1024×512 (for CPU sampling: mountain fraction)",
    filter: "any",
    channels: { R: "high 8 bits of the 12-bit elevation code (same as elevation.webp)", G: "low 4 bits << 4 | 8", B: "0" },
  },
  "rivers.json": {
    kind: "vector",
    format: "JSON {version, note, toleranceDeg, maxRank, count, rivers: [{rank, width, points: [[lon,lat],…], lake?, intermittent?}]}",
    decode: {
      rank: "0 = largest … 11 = smallest (Natural Earth scalerank − 1); sorted by rank",
      width: "Natural Earth stroke weight: 0.15 (brook) … 2 (great river); use as relative line width",
      points: "ordered upstream → downstream (best effort from smoothed elevation; mouths at the coast); simplified 0.008° (~0.9 km); split at the antimeridian",
      lake: "true for lake centerlines (draw under/inside lakes or skip)",
    },
  },
  "rivers_coarse.json": {
    kind: "vector",
    format: "same schema as rivers.json; ranks 0–6 only, simplified 0.04° (~4.5 km) — for the Atlas zoom band",
  },
  "nascentes.json": {
    kind: "vector",
    format: "JSON Nascente[] (src/game/core/types.ts): {id, type, lon, lat, power}",
    decode: {
      id: "stable per bake: 100·(typeIndex+1) + rank within the type; type order: " + TYPES.join(", "),
      fornalha: "volcanoes (curated coordinates; power = prominence)",
      encontro: "confluences of large rivers detected from the river network (power = size of both rivers)",
      agulha: "great peaks: isolated maxima of ETOPO 2′ (> 3900 m, > 1800 m local relief, highest within 260 km), spread world-wide",
      fenda: "continental rifts (curated points on land)",
      veu: "auroral oval on land, 59–70°N (power peaks at 67°N; pulses in real winter). None in the south: the southern oval lies over Antarctica, outside the map crop.",
      cicatriz: "confirmed impact structures (power ∝ log diameter, + bonus for iconic small craters)",
      range: "all within 56.5°S–78.5°N (the renderer's crop)",
    },
  },
  "sim/grid.bin": {
    kind: "binary",
    format: `gzip of "TKSG" u16 version (${SIM_GRID_VERSION}) u16 W (${SIM_W}) u16 H (${SIM_H}) u16 channelCount, channelCount × {u8[8] name, u8 type (0 u8, 1 i8, 2 i16)}, then the planes row-major little-endian`,
    decode: {
      channels: Object.fromEntries(SIM_CHANNELS.map(([n, t, d]) => [n, `${["u8", "i8", "i16"][t]}: ${d}`])),
      grid: "equirectangular, pixel-is-area, row 0 = north, column 0 = lon −180; read by src/game/sim/world (DecompressionStream gzip in the worker and in Node)",
    },
  },
  "veios.json": {
    kind: "vector",
    format: "JSON [{a, b, strength, points: [[lon,lat],…]}] — a, b are Nascente ids",
    decode: {
      points:
        "Polyline from Nascente a to Nascente b (endpoints exact). Longitudes are UNWRAPPED (continuous; may go beyond ±180 near the antimeridian): draw at offsets −360/0/+360 for the wrap.",
      strength: "0..1 (spanning-tree Veios ≥ ~0.5, extra loops weaker; scaled by the Nascentes' power, slightly weaker when very long). Sorted strongest first.",
      method:
        "Least-cost paths on a 2048×1024 grid (cheap along major rivers, valleys and ridgelines; mild slope penalty; ×22–32 over open water; open-water runs ≤ 260 km so only straits are crossed), minimum spanning forest + loops where the network detour is ≥ 1.9× the direct path; Chaikin-smoothed and simplified.",
    },
  },
};

async function hashOf(file) {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex").slice(0, 16);
}

export async function runManifest() {
  const files = {};
  let total = 0;
  for (const [name, spec] of Object.entries(SPECS)) {
    const p = out(name);
    if (!fs.existsSync(p)) throw new Error(`missing output ${name}`);
    const bytes = fs.statSync(p).size;
    total += bytes;
    const entry = { path: `/data/${name}`, bytes, sha256_16: await hashOf(p), ...spec };
    if (spec.kind === "raster") {
      const m = await sharp(p).metadata();
      entry.width = m.width;
      entry.height = m.height;
      entry.note = RASTER_NOTE;
    }
    files[name] = entry;
  }
  const nas = JSON.parse(fs.readFileSync(out("nascentes.json"), "utf8"));
  const veios = JSON.parse(fs.readFileSync(out("veios.json"), "utf8"));
  const rivers = JSON.parse(fs.readFileSync(out("rivers.json"), "utf8"));
  const manifest = {
    version: 1,
    generator: "npm run bake (scripts/bake/index.mjs)",
    projection: "equirectangular (plate carrée), lon −180→180 left→right, lat +90→−90 top→bottom, WGS84 degrees",
    calendar: "game day 0 = northern vernal equinox; game month m = days [m·365/12, (m+1)·365/12)",
    totalBytes: total,
    files,
    stats: {
      nascentes: Object.fromEntries(TYPES.map((t) => [t, nas.filter((n) => n.type === t).length])),
      nascentesTotal: nas.length,
      veios: veios.length,
      rivers: rivers.count,
    },
    koppenLegend: KOPPEN_LEGEND.map((e, i) => (e ? { value: i, code: e[0], name: e[1] } : null)).filter(Boolean),
    credits: CREDITS,
    creditsText_ptBR: [
      "Natural Earth — dados vetoriais físicos 1:10m (domínio público)",
      "NOAA NCEI ETOPO 2022 — relevo e batimetria (domínio público)",
      "Köppen-Geiger — Beck et al. (2018), Scientific Data, CC BY 4.0",
      "NOAA PSL — GHCN_CAMS (temperatura), PREC/L (precipitação), OISST V2 (temperatura do mar e gelo marinho) (domínio público)",
      "Coordenadas de vulcões (Smithsonian GVP) e crateras de impacto (Earth Impact Database) como fatos geográficos",
    ],
  };
  // Write only when something changed, so re-running the bake leaves the tree untouched.
  const text = JSON.stringify(manifest, null, 2);
  const prev = fs.existsSync(out("manifest.json")) ? fs.readFileSync(out("manifest.json"), "utf8") : "";
  if (prev !== text) fs.writeFileSync(out("manifest.json"), text);
  else log.info("manifest.json unchanged");
  log.info(`manifest.json: ${Object.keys(files).length} files, total ${fmtBytes(total)}`);
  for (const [k, v] of Object.entries(files)) log.info(`  ${k.padEnd(22)} ${fmtBytes(v.bytes).padStart(10)}${v.width ? `  ${v.width}×${v.height}` : ""}`);
  return manifest;
}
