/**
 * Band → tribe probe (docs/M2-SPEC.md §12 "band → tribe ≤ 100 years", Decision 4): how long the
 * first follow candidates take to stop being a band, in spectator mode (M1 rules) and as a bot
 * dynasty. Prints the years for each of the first N candidates (lineage-wide: the band itself or any
 * polity of its lineage reaching tribe+).
 *
 *   node --import ./scripts/sim/register.mjs scripts/sim/probeBandTribe.ts --seed A7F3 --n 8 --years 300 [--bot]
 */
import { Simulation } from "../../src/game/sim/Simulation";
import { fsDataSource } from "./fsSource";

const args = process.argv.slice(2);
const arg = (name: string, def: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : def;
};
const seed = arg("seed", "A7F3");
const n = Number(arg("n", "8"));
const years = Number(arg("years", "300"));
const bot = args.includes("--bot");

const sim = await Simulation.create({ seed, source: fsDataSource(), bot });
const cands = sim.staticInfo().followCandidates.slice(0, bot ? 1 : n);
if (bot) sim.submitOrder({ seq: 1, order: { kind: "foundDynasty", polityId: cands[0].polityId } });
const lineage = new Map<number, number>();
for (const c of cands) lineage.set(c.polityId, sim.society.lineageOf(c.polityId));
const done = new Map<number, number>();
for (let y = 0; y < years && done.size < cands.length; y++) {
  sim.advance((y + 1) * 365, 1e9, () => performance.now());
  if (sim.halted) sim.clearHalt();
  const pols = sim.society.polities();
  for (const c of cands) {
    if (done.has(c.polityId)) continue;
    const lin = lineage.get(c.polityId);
    if (pols.some((p) => p.lineageId === lin && p.stage !== "band")) done.set(c.polityId, y + 1);
  }
}
for (const c of cands) console.log(`${c.name.padEnd(28)} polity ${String(c.polityId).padStart(4)} fertility ${c.fertility.toFixed(2)} → tribe ${done.has(c.polityId) ? `${done.get(c.polityId)} years` : `> ${years} years`}`);
