/**
 * Per-phase timings of the society yearly step in a late-era window.
 *   node --import ./scripts/sim/register.mjs scripts/sim/profYear.ts [--from 2200] [--years 300]
 */
import { Simulation } from "../../src/game/sim/Simulation";
import { fsDataSource } from "./fsSource";

const args = process.argv.slice(2);
const arg = (n: string, d: string) => (args.indexOf(`--${n}`) >= 0 ? args[args.indexOf(`--${n}`) + 1] : d);
const from = (4000 - Number(arg("from", "2200"))) * 365;
const years = Number(arg("years", "300"));
const now = () => performance.now();
const sim = await Simulation.create({ seed: arg("seed", "A7F3"), source: fsDataSource(), profile: true });
const st = sim.staticInfo();
if (st.followCandidates.length) sim.setFollow(st.followCandidates[0].polityId);
while (sim.day < from) sim.advance(Math.min(from, sim.day + 365), 1e9, now);
const phases = [
  "yearly", "scanTerritory", "demography", "travel", "foundSettlements", "governance", "absorption", "conquest",
  "refreshAlive", "birthsExodus", "birthsUnion", "birthsSecession", "birthsCollapse", "birthsColony", "identity",
  "numesYear", "timeline", "legacyYear",
];
const acc: Record<string, number[]> = {};
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const soc = (sim.society as any).engine;
for (const name of phases) {
  if (typeof soc[name] !== "function") continue;
  acc[name] = [];
  const fn = soc[name].bind(soc);
  soc[name] = (...a: unknown[]) => {
    const t = now();
    const r = fn(...a);
    acc[name].push(now() - t);
    return r;
  };
}
// Capital Dijkstras run by travel(): calls and cells visited.
let tdCalls = 0;
let tdCells = 0;
let tdMs = 0;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const fld = soc.world.field as any;
const tdTo = fld.travelDaysTo.bind(fld);
fld.travelDaysTo = (...a: unknown[]) => {
  const t = now();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const n = (tdTo as any)(...a);
  tdMs += now() - t;
  tdCalls++;
  tdCells += n;
  return n;
};
const end = from + years * 365;
while (sim.day < end) sim.advance(Math.min(end, sim.day + 7), 1e9, now);
// refreshAlive runs twice a year: report the per-year sum by pairing.
const rows: [string, number, number, number][] = [];
for (const [k, v0] of Object.entries(acc)) {
  if (!v0.length) continue;
  const v = [...v0].sort((x, y) => x - y);
  const mean = v.reduce((x, y) => x + y, 0) / v.length;
  rows.push([k, mean, v[Math.floor(v.length * 0.95)], v[v.length - 1]]);
}
rows.sort((a, b) => b[1] - a[1]);
for (const [k, m, p, mx] of rows) console.log(`${k.padEnd(18)} mean ${m.toFixed(3)}  p95 ${p.toFixed(3)}  max ${mx.toFixed(2)}`);
const stages = [0, 0, 0, 0, 0];
let top = 0;
for (const s of soc.setl) if (s.alive) { stages[s.stage]++; top = Math.max(top, s.pop); }
console.log(`travelDaysTo per year: ${(tdCalls / years).toFixed(1)} calls, ${(tdCells / years).toFixed(0)} cells, ${(tdMs / years).toFixed(2)} ms`);
console.log(`settlement stages ${stages.join("/")} top pop ${Math.round(top)}`);
