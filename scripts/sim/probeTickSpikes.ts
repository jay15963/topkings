/**
 * Influence-tick spike hunt (M1 carry-over, docs/M2-SPEC.md §1.1 item 13: field tick p95 ≤ 1.2 ms
 * with no spike > 3 ms). Times every tick phase and prints the slowest ticks with the field's
 * diagnostics (authority Dijkstra work, active cells). Spectator by default; --bot for a dynasty.
 *
 *   node --import ./scripts/sim/register.mjs scripts/sim/probeTickSpikes.ts --seed A7F3 --years 1500 [--bot] [--top 15]
 */
import { Simulation } from "../../src/game/sim/Simulation";
import { INFLUENCE_EVERY_DAYS } from "../../src/game/sim/types";
import { fsDataSource } from "./fsSource";

const args = process.argv.slice(2);
const arg = (name: string, def: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : def;
};
const seed = arg("seed", "A7F3");
const years = Number(arg("years", "1500"));
const top = Number(arg("top", "15"));
const bot = args.includes("--bot");

const sim = await Simulation.create({ seed, source: fsDataSource(), profile: true, bot });
if (bot) sim.submitOrder({ seq: 1, order: { kind: "foundDynasty", polityId: sim.staticInfo().followCandidates[0].polityId } });
const rows: { day: number; emit: number; field: number; after: number; active: number; dij: number; cached: number; runs: number }[] = [];
const prof = sim.profile!;
const end = years * 365;
let last = 0;
while (sim.day < end) {
  sim.advance(sim.day + 1, 1e9, () => performance.now());
  if (sim.halted) sim.clearHalt();
  if (sim.day % INFLUENCE_EVERY_DAYS === 0 && prof.tickField.length > last) {
    last = prof.tickField.length;
    const st = sim.field.lastStats;
    rows.push({
      day: sim.day,
      emit: prof.tickEmit[last - 1],
      field: prof.tickField[last - 1],
      after: prof.tickAfter[last - 1],
      active: sim.field.activeCount,
      dij: st.authDijkstraVisited,
      cached: st.authCachedCells,
      runs: st.authRuns,
    });
  }
}
const tot = (r: (typeof rows)[number]) => r.emit + r.field + r.after;
const sorted = rows.slice().sort((a, b) => tot(b) - tot(a));
const p95 = (f: (r: (typeof rows)[number]) => number) => {
  const v = rows.map(f).sort((a, b) => a - b);
  return v[Math.floor(v.length * 0.95)];
};
console.log(`ticks ${rows.length} · p95 total ${p95(tot).toFixed(3)} · field ${p95((r) => r.field).toFixed(3)} · emit ${p95((r) => r.emit).toFixed(3)} · after ${p95((r) => r.after).toFixed(3)} ms · > 3 ms: ${rows.filter((r) => tot(r) > 3).length}`);
console.log(`p95 active ${p95((r) => r.active)} · p95 dijkstra visited ${p95((r) => r.dij)} · p95 cached ${p95((r) => r.cached)}`);
for (const r of sorted.slice(0, top))
  console.log(
    `  day ${String(r.day).padStart(7)} (${4000 - Math.floor(r.day / 365)} a.S.)  total ${tot(r).toFixed(2).padStart(6)} = emit ${r.emit.toFixed(2)} + field ${r.field.toFixed(2)} + after ${r.after.toFixed(2)}  · active ${r.active} · auth dijkstra ${r.runs} runs / ${r.dij} cells · cached ${r.cached}`,
  );
// Correlation: ticks with big field.step vs Dijkstra work.
const big = rows.filter((r) => r.field > 3);
console.log(`field.step > 3 ms: ${big.length} ticks; with an authority Dijkstra: ${big.filter((r) => r.runs > 0).length}; mean dijkstra cells there ${big.length ? Math.round(big.reduce((a, r) => a + r.dij, 0) / big.length) : 0}`);
