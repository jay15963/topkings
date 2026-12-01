/**
 * Checkpoint round-trip probe (docs/M2-SPEC.md §2.15): runs to a year, saves several times (cold and
 * warm timings per module), restores into a fresh Simulation, checks the state checksum and that
 * save(load(save(x))) gives the same bytes per module.
 *
 *   node --import ./scripts/sim/register.mjs scripts/sim/probeCheckpoint.ts --seed A7F3 --years 200 [--bot]
 */
import { Simulation } from "../../src/game/sim/Simulation";
import { checkpointTimings } from "../../src/game/sim/save/checkpoint";
import { fsDataSource } from "./fsSource";

const args = process.argv.slice(2);
const arg = (name: string, def: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : def;
};
const seed = arg("seed", "A7F3");
const years = Number(arg("years", "200"));
const bot = args.includes("--bot");
const now = () => performance.now();

const sim = await Simulation.create({ seed, source: fsDataSource(), bot });
if (bot) sim.submitOrder({ seq: 1, order: { kind: "foundDynasty", polityId: sim.staticInfo().followCandidates[0].polityId } });
while (sim.day < years * 365) {
  sim.advance(years * 365, 1e9, now);
  if (sim.halted) sim.clearHalt();
}
const fmtT = (r: Record<string, number>) => Object.entries(r).map(([m, v]) => `${m} ${v.toFixed(1)}`).join(" · ");
let cp = sim.checkpoint();
for (let i = 0; i < 4; i++) {
  const t = now();
  cp = sim.checkpoint();
  console.log(`save #${i + 1}: ${(now() - t).toFixed(1)} ms total — ${fmtT(checkpointTimings.save)} ms · ${(cp.state.byteLength / 1048576).toFixed(2)} MB`);
}
const t = now();
const sum0 = sim.stateChecksum();
console.log(`state checksum alone: ${(now() - t).toFixed(1)} ms`);
const copy = { ...cp, state: cp.state.slice(0) };
const r = await Simulation.create({ seed, source: fsDataSource(), restore: copy, bot });
console.log(`restore: ${fmtT(checkpointTimings.load)} ms · checksum ${r.stateChecksum() === sum0 ? "equal" : "DIFFERENT"}`);
const again = r.checkpoint();
const a = new Uint8Array(cp.state);
const b = new Uint8Array(again.state);
let same = a.length === b.length;
if (same) for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) {
  same = false;
  console.log(`first differing byte ${i} of ${a.length}`);
  break;
}
console.log(`save(load(save)) bytes: ${same ? "identical" : `DIFFERENT (${a.length} vs ${b.length})`}`);
