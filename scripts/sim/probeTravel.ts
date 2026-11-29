/**
 * travel() cost probe: per polity, cells visited by the capital Dijkstra (full vs targeted).
 *   node --import ./scripts/sim/register.mjs scripts/sim/probeTravel.ts [--from 2200]
 */
import { Simulation } from "../../src/game/sim/Simulation";
import { STAGE_REACH_DAYS } from "../../src/game/sim/types";
import { fsDataSource } from "./fsSource";

const args = process.argv.slice(2);
const arg = (n: string, d: string) => (args.indexOf(`--${n}`) >= 0 ? args[args.indexOf(`--${n}`) + 1] : d);
const day = (4000 - Number(arg("from", "2200"))) * 365 + 10;
const now = () => performance.now();
const sim = await Simulation.create({ seed: arg("seed", "A7F3"), source: fsDataSource() });
while (sim.day < day) sim.advance(Math.min(day, sim.day + 365), 1e9, now);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const soc = (sim.society as any).engine;
const f = sim.field;
const cells = new Int32Array(1 << 17);
const days = new Float32Array(1 << 17);
const tg = new Int32Array(4096);
const out = new Float32Array(4096);
let totFull = 0;
let totTo = 0;
const rows: [number, string][] = [];
for (const p of soc.alive) {
  if (p.died || !p.capital || p.settlements.length < 2) continue;
  const reach = STAGE_REACH_DAYS[p.stage as keyof typeof STAGE_REACH_DAYS];
  const nFull = f.travelDays(p.id, p.capital.cell, reach * 4, cells, days);
  let nt = 0;
  for (const s of p.settlements) if (s !== p.capital) tg[nt++] = s.cell;
  const nTo = f.travelDaysTo(p.id, p.capital.cell, reach * 4, tg, nt, out, 1 << 17);
  let miss = 0;
  let mx = 0;
  for (let i = 0; i < nt; i++) {
    if (out[i] < 0) miss++;
    else mx = Math.max(mx, out[i]);
  }
  totFull += nFull;
  totTo += nTo;
  rows.push([nFull, `${String(nFull).padStart(6)} ${String(nTo).padStart(6)} area ${String(p.area).padStart(5)} towns ${nt} miss ${miss} maxDays ${mx.toFixed(1)}/${reach * 4} ${p.stage}`]);
}
rows.sort((a, b) => b[0] - a[0]);
console.log(rows.slice(0, 25).map((r) => r[1]).join("\n"));
console.log(`polities ${rows.length} visited full ${totFull} targeted ${totTo}`);
