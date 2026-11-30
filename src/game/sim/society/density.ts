/**
 * Old World cluster (GDD §4 "Aglomerado do Velho Mundo", decision 2026-11-29): two static per-cell
 * fields computed once at init, pure and deterministic (no RNG).
 *
 * - density 0..1: a smooth sum of soft lon/lat hotspots over the Mediterranean – Fertile Crescent –
 *   Europe arc (full weight) and, milder, over the great Asian river lands, India, South-East Asia
 *   and Japan/Korea. It raises the number of seed bands and cradle cultures there, shrinks their
 *   Poisson spacing and lets births there use the whole alive budget.
 * - rugged 0..1: geographic fragmentation — peninsulas, islands and ragged coasts (share of sea
 *   around the cell) plus mountains (elevation relief around it). Rugged land is costlier to
 *   hold together: it lowers a crown's span of control and raises secession pressure.
 *
 * Both are geographic facts of the data grid, never names: no real nation is modelled.
 */
import { SIM_CELLS, SIM_H, SIM_W, simLatOf, simLonOf, type SimGrid } from "../types";
import { dcosDeg, dexp, wrapDLon } from "./dmath";

/** [lon, lat, radius km, weight] — soft Gaussian hotspots. */
const HOTSPOTS: readonly (readonly [number, number, number, number])[] = [
  // Mediterranean / Aegean / Europe
  [23.5, 38.5, 480, 1], // Aegean, Greek peninsula
  [12.5, 42.5, 520, 1], // Italian peninsula, Tyrrhenian isles
  [-4, 40, 620, 0.95], // Iberia
  [2.5, 46.5, 560, 1], // Gaul
  [10, 51, 520, 1], // Germania
  [-3, 53.5, 480, 1], // Britain and Ireland
  [-8, 53, 300, 0.7], // Ireland
  [13, 59.5, 560, 0.85], // Scandinavia
  [21, 43.5, 430, 1], // Balkans
  [32, 39, 560, 1], // Anatolia
  [35.6, 33, 380, 1], // Levant
  [44.5, 33, 480, 1], // Mesopotamia
  [52, 32.5, 620, 0.85], // Persian plateau
  [31.3, 27.5, 560, 1], // Nile valley and delta
  [3, 35.5, 620, 0.85], // Maghreb coast
  [13, 33, 420, 0.65], // Syrtic coast
  [44, 42, 360, 0.7], // Caucasus
  [26, 50.5, 560, 0.6], // the eastern plains
  [17, 47.5, 420, 0.75], // Danube basin
  // Asia (milder)
  [69, 28, 560, 0.6], // Indus
  [82, 26, 640, 0.55], // Ganges
  [77, 16.5, 560, 0.4], // Deccan
  [113, 35.5, 560, 0.6], // Huang He plain
  [115, 30, 560, 0.55], // Yangtze
  [110, 24, 480, 0.4], // the southern hills
  [102, 15, 640, 0.42], // South-East Asian rivers
  [107, -4, 560, 0.3], // the island seas
  [137, 36, 460, 0.5], // the eastern islands
  [127.5, 37, 330, 0.5], // the eastern peninsula
  [65, 39, 480, 0.4], // the oasis rivers of Inner Asia
];

export interface DensityFields {
  density: Float32Array;
  rugged: Float32Array;
}

export function computeDensityFields(g: SimGrid): DensityFields {
  const density = new Float32Array(SIM_CELLS);
  const rugged = new Float32Array(SIM_CELLS);
  // Deterministic math only (dmath): these fields reach simulation state.
  const hs = HOTSPOTS.map(([lon, lat, r, w]) => ({ lon, lat, cosLat: dcosDeg(lat), inv: 1 / (r * r), w }));
  for (let c = 0; c < SIM_CELLS; c++) {
    if (!g.playable[c]) continue;
    const lon = simLonOf(c);
    const lat = simLatOf(c);
    const cosLat = dcosDeg(lat);
    let d = 0;
    for (const h of hs) {
      const dyKm = (lat - h.lat) * 111.2;
      if (dyKm > 2500 || dyKm < -2500) continue;
      const dxKm = wrapDLon(lon - h.lon) * 111.2 * (0.5 * (h.cosLat + cosLat));
      const q = (dxKm * dxKm + dyKm * dyKm) * h.inv;
      if (q < 9) d += h.w * dexp(-q);
    }
    density[c] = d >= 1 ? 1 : d;
  }
  // Rugged: share of sea within ±R cells (peninsulas, islands, ragged coasts) and elevation relief.
  const R = 4;
  for (let c = 0; c < SIM_CELLS; c++) {
    if (!g.playable[c]) continue;
    const x0 = c % SIM_W;
    const y0 = (c - x0) / SIM_W;
    let sea = 0;
    let n = 0;
    let lo = 32767;
    let hi = -32768;
    for (let dy = -R; dy <= R; dy++) {
      const y = y0 + dy;
      if (y < 0 || y >= SIM_H) continue;
      for (let dx = -R; dx <= R; dx++) {
        const q = y * SIM_W + ((x0 + dx + SIM_W) % SIM_W);
        n++;
        sea += 1 - g.land[q] / 255;
        // Relief over the inner ±2 cells (~80 km), dry land only.
        if (dx >= -2 && dx <= 2 && dy >= -2 && dy <= 2 && g.land[q] > 128) {
          const e = g.elevM[q];
          if (e < lo) lo = e;
          if (e > hi) hi = e;
        }
      }
    }
    const seaShare = sea / n; // 0 inland … ~0.5 on a straight coast … 0.7+ on a cape or an island
    const coastal = Math.max(0, Math.min(1, (seaShare - 0.12) / 0.5));
    const relief = hi > lo ? hi - lo : 0; // metres: plains < 300, hill country ~800, high ranges 2000+
    const mountain = Math.max(0, Math.min(1, (relief - 450) / 1600));
    const r = 0.65 * coastal + 0.6 * mountain;
    rugged[c] = r >= 1 ? 1 : r;
  }
  return { density, rugged };
}
