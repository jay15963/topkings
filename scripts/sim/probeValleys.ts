/**
 * sim-world probe: are the great river valleys settled and claimed? (Critic A #9)
 *   node --import ./scripts/sim/register.mjs scripts/sim/probeValleys.ts [--years 400] [--seed A7F3]
 */
import { Simulation } from "../../src/game/sim/Simulation";
import { SIM_CELLS, simLatOf, simLonOf } from "../../src/game/sim/types";
import { fsDataSource } from "./fsSource";

const args = process.argv.slice(2);
const arg = (n: string, d: string) => (args.indexOf(`--${n}`) >= 0 ? args[args.indexOf(`--${n}`) + 1] : d);
const sim = await Simulation.create({ seed: arg("seed", "A7F3"), source: fsDataSource() });
const boxes: [string, number, number, number, number][] = [
  ["Nilo (vale+delta)", 29.5, 33.5, 22, 31.6],
  ["Mesopotâmia", 42, 48.5, 29.5, 37],
  ["Indo", 66, 74, 23.5, 33],
  ["Ganges", 77, 89, 22, 30],
  ["Huang He", 108, 119, 33, 38],
  ["Yangtzé", 111, 122, 28, 32.5],
  ["Amu Dária", 58, 62, 37, 43.5],
  ["Bacia de Paris", 0, 5, 47, 50],
];
const now = () => performance.now();
for (const yrs of String(arg("at", "200,400,800")).split(",").map(Number)) {
  while (sim.day < yrs * 365) sim.advance(Math.min(yrs * 365, sim.day + 365), 1e9, now);
  const snap = sim.buildSnapshot(null, { fog: false });
  const s = snap.settlements;
  console.log(`-- ${4000 - yrs} a.S.`);
  for (const [n, lo0, lo1, la0, la1] of boxes) {
    let owned = 0, cells = 0;
    for (let c = 0; c < SIM_CELLS; c++) {
      const lo = simLonOf(c), la = simLatOf(c);
      if (lo < lo0 || lo > lo1 || la < la0 || la > la1 || !sim.grid.playable[c] || sim.grid.fertility[c] < 0.3) continue;
      cells++;
      if (sim.field.owner[c]) owned++;
    }
    let st = 0, big = 0;
    for (let i = 0; i < s.count; i++)
      if (s.lon[i] >= lo0 && s.lon[i] <= lo1 && s.lat[i] >= la0 && s.lat[i] <= la1) { st++; if (s.stage[i] >= 2) big++; }
    console.log(`  ${n.padEnd(18)} fertile cells ${String(cells).padStart(4)} owned ${String(owned).padStart(4)} · settlements ${st} (vila+ ${big})`);
  }
}
