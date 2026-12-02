/**
 * Naval AI order/reject counters after N years (bot, A7F3).
 *   node --import ./scripts/sim/register.mjs scripts/sim/probeNavyAiRejects.ts --years 400
 */
import { Simulation } from "../../src/game/sim/Simulation";
import type { Order } from "../../src/game/sim/types";
import { navyAiStats } from "../../src/game/sim/ai/navy";
import { fsDataSource } from "./fsSource";

const args = process.argv.slice(2);
const years = Number(args[args.indexOf("--years") + 1] || 400);
const sim = await Simulation.create({ seed: "A7F3", source: fsDataSource(), bot: true });
sim.submitOrder({ seq: 1, order: { kind: "foundDynasty", polityId: 6 } as Order });
const to = years * 365;
while (sim.day < to) {
  sim.advance(to, 1e9, () => performance.now());
  if (sim.halted) sim.clearHalt();
}
const fl = sim.buildSnapshot(null).fleets ?? [];
console.log(`fleets ${fl.length} ships ${fl.reduce((a, f) => a + f.ships.length, 0)} mixed-with-remo ${fl.filter((f) => f.ships.some((s) => s.kind === "barcoRemo") && f.ships.some((s) => s.kind !== "barcoRemo")).length}`);
console.log("orders", JSON.stringify(navyAiStats.orders));
console.log("rejects", JSON.stringify(navyAiStats.rejects));
