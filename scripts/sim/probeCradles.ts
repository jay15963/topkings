/**
 * Cradle probe: where do the 4000 a.S. seed bands start, and is every great flood plain covered?
 *   node --import ./scripts/sim/register.mjs scripts/sim/probeCradles.ts [--seed A7F3]
 */
import { Simulation } from "../../src/game/sim/Simulation";
import { SETTLEMENT_FLAG, SIM_CELLS, simLatOf, simLonOf } from "../../src/game/sim/types";
import { fsDataSource } from "./fsSource";

const args = process.argv.slice(2);
const arg = (n: string, d: string) => (args.indexOf(`--${n}`) >= 0 ? args[args.indexOf(`--${n}`) + 1] : d);
const sim = await Simulation.create({ seed: arg("seed", "A7F3"), source: fsDataSource() });
const g = sim.grid;
const boxes: [string, number, number, number, number][] = [
  ["Nilo", 29.5, 33.5, 22, 31.6],
  ["Mesopotâmia", 42, 48.5, 29.5, 37],
  ["Indo", 66, 74, 23.5, 33],
  ["Ganges", 77, 89, 22, 30],
  ["Huang He", 108, 119, 33, 38],
  ["Yangtzé", 111, 122, 28, 32.5],
  ["Amu Dária", 58, 62, 37, 43.5],
  ["Mekong", 103, 107, 9, 16],
  ["Danúbio", 18, 29, 43, 47],
  ["Mississípi", -92, -89, 29, 37],
  ["Amazonas", -70, -50, -4, 0],
  ["Níger", -5, 7, 10, 16],
];
const kmBetween = (lo1: number, la1: number, lo2: number, la2: number) => {
  const r = Math.PI / 180;
  const a = Math.sin(((la2 - la1) * r) / 2) ** 2 + Math.cos(la1 * r) * Math.cos(la2 * r) * Math.sin(((lo2 - lo1) * r) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(a)));
};
const snap = sim.buildSnapshot(null, { fog: false });
const s = snap.settlements;
const seeds: [number, number][] = [];
for (let i = 0; i < s.count; i++) if (s.flags[i] & SETTLEMENT_FLAG.mobile) seeds.push([s.lon[i], s.lat[i]]);
console.log(`seed bands: ${seeds.length}`);
for (const [n, lo0, lo1, la0, la1] of boxes) {
  let cells = 0;
  let maxRiver = 0;
  let maxFert = 0;
  let great = 0;
  for (let c = 0; c < SIM_CELLS; c++) {
    const lo = simLonOf(c);
    const la = simLatOf(c);
    if (lo < lo0 || lo > lo1 || la < la0 || la > la1 || !g.playable[c]) continue;
    cells++;
    if (g.river[c] > maxRiver) maxRiver = g.river[c];
    if (g.fertility[c] > maxFert) maxFert = g.fertility[c];
    if (g.river[c] >= 9 && g.fertility[c] >= 0.5) great++;
  }
  const cx = (lo0 + lo1) / 2;
  const cy = (la0 + la1) / 2;
  let inBox = 0;
  let nearest = Infinity;
  for (const [lo, la] of seeds) {
    if (lo >= lo0 && lo <= lo1 && la >= la0 && la <= la1) inBox++;
    nearest = Math.min(nearest, kmBetween(cx, cy, lo, la));
  }
  console.log(
    `  ${n.padEnd(12)} cells ${String(cells).padStart(4)} · maxRiver ${String(maxRiver).padStart(3)} · maxFert ${maxFert.toFixed(2)} · great-river cells ${String(great).padStart(3)} · seed bands in box ${inBox} · nearest to centre ${Math.round(nearest)} km`,
  );
}
