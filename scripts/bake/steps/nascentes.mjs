// Nascentes (sources of Lume) from real geography: volcanoes, river confluences, great peaks,
// rifts, the auroral oval and impact craters. Output: public/data/nascentes.json = Nascente[].
import fs from "node:fs";
import path from "node:path";
import { VOLCANOES, CRATERS, RIFTS, AURORA } from "../curated/nascentes.mjs";
import { loadGrid, sampleLonLat, latOfRow, lonOfCol, rowOfLat, colOfLon } from "../lib/raster.mjs";
import { haversineKm, round3 } from "../lib/geo.mjs";
import { ELEV_FULL } from "./etopo.mjs";
import { LAND_4096 } from "./masks.mjs";
import { SDF_4096 } from "./sdf.mjs";
import { CONFLUENCES } from "./rivers.mjs";
import { BAKE_DIR, cache, out, upToDate } from "../lib/paths.mjs";
import { log } from "../lib/log.mjs";

export const TYPES = ["fornalha", "encontro", "agulha", "fenda", "veu", "cicatriz"];
/** id = 100·(type index + 1) + rank within type → stable blocks per type. */
const idOf = (type, i) => 100 * (TYPES.indexOf(type) + 1) + i;
// Display crop of the renderer (GDD §3): keep every Nascente reachable by the camera.
const LAT_MIN = -56.5;
const LAT_MAX = 78.5;
export const NASCENTES_DEBUG = cache("nascentes_debug.json");

function greedy(cands, minKm, max, placed = [], minOtherKm = 0) {
  const chosen = [];
  for (const c of cands) {
    if (chosen.length >= max) break;
    if (c.lat < LAT_MIN || c.lat > LAT_MAX) continue;
    if (chosen.some((o) => haversineKm(o.lon, o.lat, c.lon, c.lat) < minKm)) continue;
    if (minOtherKm && placed.some((o) => haversineKm(o.lon, o.lat, c.lon, c.lat) < minOtherKm)) continue;
    chosen.push(c);
  }
  return chosen;
}

/** Snap a point to land if it sits in the sea (within maxKm); returns null if no land nearby. */
function snapToLand(land, c, maxKm = 45) {
  const at = (lon, lat) => sampleLonLat(land, lon, lat);
  // Small volcanic islands have only fractional coverage at 4096×2048: any land keeps the point.
  if (at(c.lon, c.lat) >= 0.04) return c;
  let best = null;
  const step = 360 / land.w;
  for (let r = 1; r <= 12; r++) {
    for (let dy = -r; dy <= r; dy++)
      for (let dx = -r; dx <= r; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
        const lat = c.lat + dy * step;
        const lon = c.lon + (dx * step) / Math.max(0.2, Math.cos((c.lat * Math.PI) / 180));
        if (at(lon, lat) < 0.04) continue;
        const d = haversineKm(c.lon, c.lat, lon, lat);
        if (d <= maxKm && (!best || d < best.d)) best = { d, lon, lat };
      }
    if (best) break;
  }
  if (!best) return null;
  return { ...c, lon: best.lon, lat: best.lat, snappedKm: best.d };
}

/** Great peaks from the 2′ ETOPO grid: isolated local maxima with strong local relief. */
export function findPeaks(full) {
  const { w, h, data } = full;
  const CELL = 15; // 0.5° blocks
  const cw = w / CELL,
    ch = h / CELL;
  const cmax = new Float32Array(cw * ch).fill(-Infinity);
  const cmin = new Float32Array(cw * ch).fill(Infinity);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const c = ((y / CELL) | 0) * cw + ((x / CELL) | 0);
      const z = data[y * w + x];
      if (z > cmax[c]) cmax[c] = z;
      if (z < cmin[c]) cmin[c] = z;
    }
  const peaks = [];
  const R_ISO = 260; // km
  const R_REL = 130;
  for (let y = 3; y < h - 3; y++) {
    const lat = latOfRow(y, h);
    if (lat < LAT_MIN || lat > LAT_MAX) continue;
    for (let x = 0; x < w; x++) {
      const z = data[y * w + x];
      if (z < 3900) continue;
      let isMax = true;
      for (let dy = -3; dy <= 3 && isMax; dy++)
        for (let dx = -3; dx <= 3; dx++) {
          if (!dx && !dy) continue;
          if (data[(y + dy) * w + ((x + dx + w) % w)] > z) {
            isMax = false;
            break;
          }
        }
      if (!isMax) continue;
      const lon = lonOfCol(x, w);
      // isolation & relief via 0.5° block extrema
      const cy = (y / CELL) | 0,
        cx = (x / CELL) | 0;
      const ry = Math.ceil(R_ISO / 55) + 1;
      const rx = Math.min(cw >> 1, Math.ceil(R_ISO / (55 * Math.max(0.15, Math.cos((lat * Math.PI) / 180)))) + 1);
      let isolated = true;
      let lo = Infinity;
      for (let by = Math.max(0, cy - ry); by <= Math.min(ch - 1, cy + ry) && isolated; by++)
        for (let bx = cx - rx; bx <= cx + rx; bx++) {
          const bxx = ((bx % cw) + cw) % cw;
          const c = by * cw + bxx;
          const blat = 90 - (by + 0.5) * 0.5;
          const blon = -180 + (bxx + 0.5) * 0.5;
          const d = haversineKm(lon, lat, blon, blat);
          if (d < R_REL && cmin[c] < lo) lo = cmin[c];
          if (cmax[c] > z && d < R_ISO - 40) {
            // confirm with the exact samples of that block
            for (let yy = by * CELL; yy < (by + 1) * CELL && isolated; yy++)
              for (let xx = bxx * CELL; xx < (bxx + 1) * CELL; xx++)
                if (data[yy * w + xx] > z && haversineKm(lon, lat, lonOfCol(xx, w), latOfRow(yy, h)) < R_ISO) {
                  isolated = false;
                  break;
                }
            if (!isolated) break;
          }
        }
      if (!isolated) continue;
      const relief = z - lo;
      if (relief < 1800) continue;
      peaks.push({ lon, lat, z, relief });
    }
  }
  // Rank by height and local relief together, so lone giants (high relief) compete with plateau summits.
  return peaks.sort((a, b) => b.relief + 0.3 * b.z - (a.relief + 0.3 * a.z));
}

export async function runNascentes({ force = false, stepFiles = [] } = {}) {
  const curated = path.join(BAKE_DIR, "curated", "nascentes.mjs");
  const outs = [out("nascentes.json"), NASCENTES_DEBUG];
  if (!force && upToDate(outs, [curated, ELEV_FULL, LAND_4096, SDF_4096, CONFLUENCES, ...stepFiles])) {
    log.info("nascentes: up to date");
    return;
  }
  const land = loadGrid(LAND_4096);
  const sdf = loadGrid(SDF_4096);
  const placed = []; // all chosen so far (for cross-type spacing)
  const dropped = [];
  const prep = (list, type, powerOf) =>
    list
      .map((v) => {
        const s = snapToLand(land, { ...v, type, power: powerOf(v) });
        if (!s) dropped.push({ type, ref: v.ref, reason: "no land within 45 km" });
        return s;
      })
      .filter(Boolean);

  // Fornalha
  const volc = prep(VOLCANOES, "fornalha", (v) => v.p).sort((a, b) => b.power - a.power);
  const forn = greedy(volc, 230, 46);
  placed.push(...forn);
  // Cicatriz
  const maxLogD = Math.log(250);
  const crat = prep(CRATERS, "cicatriz", (c) => Math.min(1, 0.35 + (0.65 * Math.log(Math.max(1, c.d))) / maxLogD + (c.bonus || 0))).sort(
    (a, b) => b.power - a.power,
  );
  const cic = greedy(crat, 280, 20, placed, 80);
  placed.push(...cic);
  // Fenda
  const rift = prep(RIFTS, "fenda", (r) => r.p).sort((a, b) => b.power - a.power);
  const fen = greedy(rift, 220, 16, placed, 70);
  placed.push(...fen);
  // Véu: power peaks on the auroral oval (~67°N)
  const aur = prep(AURORA, "veu", (a) => Math.max(0.55, 1 - Math.abs(a.lat - 67) / 12));
  const veu = greedy(aur, 450, 12, placed, 80);
  placed.push(...veu);

  // Agulha (detected)
  log.info("detecting great peaks (isolated maxima > 3900 m with > 1800 m relief) on the 2′ grid");
  const full = loadGrid(ELEV_FULL);
  const peaks = findPeaks(full).map((p) => ({ ...p, type: "agulha", power: Math.max(0.35, Math.min(1, (p.z - 4000) / 4400)) }));
  log.info(`  ${peaks.length} isolated peaks`);
  // Two passes for a world-wide spread: first one giant per ~900 km region, then fill at 520 km.
  const agu1 = greedy(peaks, 900, 22, placed, 100);
  const rest = peaks.filter((p) => !agu1.includes(p) && agu1.every((o) => haversineKm(o.lon, o.lat, p.lon, p.lat) >= 520));
  const agu = [...agu1, ...greedy(rest, 520, 22 - agu1.length, placed, 100)].sort((a, b) => b.z - a.z);
  placed.push(...agu);

  // Encontro (detected from the river network)
  const conf = JSON.parse(fs.readFileSync(CONFLUENCES, "utf8")).filter((c) => sampleLonLat(sdf, c.lon, c.lat) > 60);
  const maxScore = conf.length ? conf[0].score : 1;
  const confC = conf.map((c) => ({ ...c, type: "encontro", power: Math.min(1, 0.35 + (0.65 * c.score) / maxScore) }));
  const enc = greedy(confC, 550, 20, placed, 120);
  placed.push(...enc);

  const byType = { fornalha: forn, encontro: enc, agulha: agu, fenda: fen, veu, cicatriz: cic };
  const result = [];
  const debug = [];
  for (const t of TYPES)
    byType[t].forEach((n, i) => {
      result.push({ id: idOf(t, i), type: t, lon: round3(n.lon), lat: round3(n.lat), power: Math.round(n.power * 1000) / 1000 });
      debug.push({ id: idOf(t, i), type: t, ref: n.ref ?? null, z: n.z ? Math.round(n.z) : undefined, snappedKm: n.snappedKm });
    });
  fs.writeFileSync(out("nascentes.json"), JSON.stringify(result));
  fs.writeFileSync(NASCENTES_DEBUG, JSON.stringify({ debug, dropped }, null, 1));
  log.info(
    `nascentes.json: ${result.length} — ` + TYPES.map((t) => `${t} ${byType[t].length}`).join(", ") + (dropped.length ? `; dropped ${dropped.length}` : ""),
  );
  for (const d of dropped) log.warn(`  dropped ${d.type} ${d.ref}: ${d.reason}`);
  void rowOfLat;
  void colOfLon;
}
