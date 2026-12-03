/**
 * "Continuar" keeps the player's dynasty: found + name a house, checkpoint, restore, check the crown.
 *   node --import ./scripts/sim/register.mjs scripts/sim/probeResumeDynasty.ts
 */
import { Simulation } from "../../src/game/sim/Simulation";
import type { Order } from "../../src/game/sim/types";
import { fsDataSource } from "./fsSource";

const sim = await Simulation.create({ seed: "B51C", source: fsDataSource() });
const go = (to: number) => {
  while (sim.day < to) {
    sim.advance(to, 1e9, () => performance.now());
    if (sim.halted) sim.clearHalt();
  }
};
go(1);
sim.submitOrder({ seq: 1, order: { kind: "foundDynasty", polityId: 2 } as Order });
go(20);
sim.submitOrder({ seq: 2, order: { kind: "nameHouse", polityId: 2, index: 0 } as Order });
go(66);
const before = sim.buildSnapshot(null).dynasty;
console.log("before", before?.status, before?.houseName, before?.polityId);
const cp = sim.checkpoint();
const r = await Simulation.create({ seed: "B51C", source: fsDataSource(), restore: cp });
const after = r.buildSnapshot(null).dynasty;
console.log("after", after?.status, after?.houseName, after?.polityId);
const ok = !!after && after.status === "ruling" && after.polityId === before?.polityId;
console.log(ok ? "RESUME-DYNASTY OK" : "RESUME-DYNASTY FAILED");
process.exit(ok ? 0 : 1);
