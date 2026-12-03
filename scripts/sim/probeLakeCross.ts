/**
 * Land routes never cross lakes / straits on foot: plans across known lakes and straits and checks
 * every planned leg (sampled ~3 km) against the land fraction of the cells it passes.
 *   node --import ./scripts/sim/register.mjs scripts/sim/probeLakeCross.ts
 */
import { loadSimGrid } from "../../src/game/sim/world/grid";
import { PathPlanner } from "../../src/game/sim/war/path";
import { simCellOf, simLonOf, simLatOf } from "../../src/game/sim/types";
import { fsDataSource } from "./fsSource";

const grid = await loadSimGrid(fsDataSource());
const P = new PathPlanner(grid);
const t0 = performance.now();
P.build();
console.log(`build ${(performance.now() - t0).toFixed(0)} ms nodes ${P.nodes} edges ${P.edges}`);
// [name, lonA, latA, lonB, latB] — the two shores of a lake / strait.
const cases: [string, number, number, number, number][] = [
  ["Baikal", 105.5, 52.6, 107.9, 52.0],
  ["Baikal N", 108.2, 54.6, 109.8, 54.4],
  ["Tanganyika", 29.2, -6.0, 30.6, -6.2],
  ["Malawi", 34.2, -11.5, 35.0, -12.0],
  ["Ladoga", 30.6, 60.8, 32.3, 60.7],
  ["Onega", 34.4, 61.9, 35.9, 62.0],
  ["Victoria", 32.0, -0.4, 33.8, -2.2],
  ["Titicaca", -70.0, -15.5, -69.0, -16.2],
  ["Balkhash", 74.5, 46.0, 75.0, 47.0],
  ["Caspian", 49.5, 40.5, 53.0, 40.0],
  ["Bosporus", 28.9, 41.05, 29.1, 41.05],
  ["Dardanelles", 26.3, 40.1, 26.5, 40.25],
  ["Gibraltar", -5.6, 36.0, -5.6, 35.8],
  ["Kerch", 36.4, 45.3, 36.7, 45.3],
  ["Oresund", 12.7, 55.7, 13.0, 55.7],
  ["Messina", 15.6, 38.2, 15.7, 38.25],
  ["Hormuz", 56.2, 26.6, 56.5, 26.0],
  ["Bab-el-Mandeb", 43.3, 12.6, 43.4, 12.5],
  ["Palk", 79.5, 9.5, 79.8, 9.0],
  ["Geneva", 6.5, 46.5, 6.6, 46.35],
  ["Constance", 9.2, 47.7, 9.5, 47.55],
  ["Vanern", 12.6, 58.9, 14.0, 58.9],
  ["Great Lakes Erie", -81.5, 41.5, -81.0, 42.5],
  ["Michigan", -87.8, 43.0, -86.3, 43.0],
];
for (const [name, a0, b0, a1, b1] of cases) {
  const from = simCellOf(a0, b0), to = simCellOf(a1, b1);
  const r = P.plan(from, to, false, false);
  if (!r.ok) {
    console.log(`${name.padEnd(18)} refused (${r.reason}) from land ${grid.land[from]} to land ${grid.land[to]}`);
    continue;
  }
  const keep = P.pull(r.cells);
  const pts = keep.map((i) => [simLonOf(r.cells[i]), simLatOf(r.cells[i])]);
  let wet = 0, minLand = 255, km = 0;
  for (let i = 1; i < pts.length; i++) {
    const [x0, y0] = pts[i - 1], [x1, y1] = pts[i];
    km += grid.distKm(simCellOf(x0, y0), simCellOf(x1, y1));
    const steps = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) / 0.03));
    for (let k = 0; k <= steps; k++) {
      const l = grid.land[simCellOf(x0 + ((x1 - x0) * k) / steps, y0 + ((y1 - y0) * k) / steps)];
      if (l < minLand) minLand = l;
      if (l < 128) wet++;
    }
  }
  const direct = grid.distKm(from, to);
  // Info only: a start/goal cell may itself be partly wet, and lakes smaller than a cell (~39 km) are
  // below the grid (Geneva, Constance); the pass/fail test is the random one below.
  console.log(`${name.padEnd(18)} ok cells ${r.cells.length} km ${km.toFixed(0)} direct ${direct.toFixed(0)} minLand ${minLand} wetSamples ${wet}`);
}

// Random land pairs 1–8° apart: no pulled leg may pass over a cell the planner cannot walk.
let seed = 12345;
const rnd = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
let tried = 0, planned = 0, wetRoutes = 0, maxPts = 0;
const t1 = performance.now();
while (tried < 3000) {
  const lon = -180 + 360 * rnd(), lat = -55 + 130 * rnd();
  const from = simCellOf(lon, lat);
  if (!P.passable(from)) continue;
  const ang = rnd() * Math.PI * 2, r = 1 + 7 * rnd();
  const to = simCellOf(((lon + r * Math.cos(ang) + 540) % 360) - 180, Math.max(-57, Math.min(79, lat + r * Math.sin(ang))));
  if (!P.passable(to)) continue;
  tried++;
  const res = P.plan(from, to, false, false);
  if (!res.ok) continue;
  planned++;
  const keep = P.pull(res.cells);
  if (keep.length > maxPts) maxPts = keep.length;
  let wet = 0;
  for (let i = 1; i < keep.length; i++) {
    const a = res.cells[keep[i - 1]], b = res.cells[keep[i]];
    const x0 = simLonOf(a), y0 = simLatOf(a), y1 = simLatOf(b);
    let x1 = simLonOf(b);
    if (x1 - x0 > 180) x1 -= 360; else if (x1 - x0 < -180) x1 += 360;
    const steps = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) / 0.01));
    for (let k = 1; k < steps; k++) {
      const c = simCellOf(((x0 + ((x1 - x0) * k) / steps + 540) % 360) - 180, y0 + ((y1 - y0) * k) / steps);
      if (!P.passable(c)) wet++;
    }
  }
  if (wet) wetRoutes++;
}
console.log(`random: tried ${tried} planned ${planned} routes over impassable cells ${wetRoutes} max waypoints ${maxPts} (${(performance.now() - t1).toFixed(0)} ms)`);
console.log(wetRoutes ? "LAKE-CROSS FAILED" : "LAKE-CROSS OK");
process.exit(wetRoutes ? 1 : 0);
