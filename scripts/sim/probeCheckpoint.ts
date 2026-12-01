/**
 * Checkpoint round-trip probe (docs/M2-SPEC.md §2.15): runs to a year, saves several times (cold and
 * warm timings per module), restores into a fresh Simulation, checks the state checksum and that
 * save(load(save(x))) gives the same bytes per module.
 *
 *   node --import ./scripts/sim/register.mjs scripts/sim/probeCheckpoint.ts --seed A7F3 --years 200 [--bot]
 */
import { Simulation } from "../../src/game/sim/Simulation";
import { CHECKPOINT_STEP_MS, checkpointTimings } from "../../src/game/sim/save/checkpoint";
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
// --cold: the FIRST checkpoint of the process in steps (cold JIT: the worker's first autosave).
if (args.includes("--cold")) {
  const job = sim.beginCheckpoint();
  const steps: number[] = [];
  for (let got = null; !got; ) {
    const t = now();
    got = job.step(args.includes("--chunks") ? 0 : CHECKPOINT_STEP_MS, now);
    steps.push(now() - t);
  }
  console.log(`cold stepped save: ${steps.length} steps, max ${Math.max(...steps).toFixed(1)} ms [${steps.map((v) => v.toFixed(1)).join(" ")}]`);
}
const fmtT = (r: Record<string, number>) => Object.entries(r).map(([m, v]) => `${m} ${v.toFixed(1)}`).join(" · ");
let cp = sim.checkpoint();
for (let i = 0; i < 4; i++) {
  const t = now();
  cp = sim.checkpoint();
  console.log(`save #${i + 1}: ${(now() - t).toFixed(1)} ms total — ${fmtT(checkpointTimings.save)} ms · ${(cp.state.byteLength / 1048576).toFixed(2)} MB`);
}
// The worker path: the same checkpoint in steps of ≤ CHECKPOINT_STEP_MS (§2.12: no step > 10 ms).
for (let i = 0; i < 3; i++) {
  const job = sim.beginCheckpoint();
  const steps: number[] = [];
  let got = null;
  while (!got) {
    const t = now();
    got = job.step(CHECKPOINT_STEP_MS, now);
    steps.push(now() - t);
  }
  const same = Buffer.compare(Buffer.from(got.state), Buffer.from(cp.state)) === 0;
  console.log(`stepped save #${i + 1}: ${steps.length} steps, max ${Math.max(...steps).toFixed(1)} ms, total ${steps.reduce((a, b) => a + b, 0).toFixed(1)} ms [${steps.map((v) => v.toFixed(1)).join(", ")}] — bytes ${same ? "identical" : "DIFFERENT"} to save()`);
}
// Chunk by chunk (budget 0 → one chunk per step): the largest indivisible piece of work.
for (let i = 0; i < 2; i++) {
  const job = sim.beginCheckpoint();
  const chunks: number[] = [];
  let got = null;
  while (!got) {
    const t = now();
    got = job.step(0, now);
    chunks.push(now() - t);
  }
  console.log(`chunks #${i + 1}: ${chunks.length}, max ${Math.max(...chunks).toFixed(2)} ms [${chunks.map((v) => v.toFixed(2)).join(" ")}]`);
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
