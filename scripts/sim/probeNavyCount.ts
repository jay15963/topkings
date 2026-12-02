import { Simulation } from "../../src/game/sim/Simulation";
import { fsDataSource } from "./fsSource";
const a = await Simulation.create({ seed: "A7F3", source: fsDataSource(), profile: false, bot: true } as never);
const st = a.staticInfo();
a.submitOrder({ seq: 1, order: { kind: "foundDynasty", polityId: st.followCandidates[0].polityId } } as never);
const now = () => performance.now();
for (const D of [36500, 73000, 109500]) {
  while (a.day < D) { a.advance(D, 1e9, now); if (a.halted) a.clearHalt(); }
  const n = (a as unknown as { war: { engine: { S: { navy: { fleets: { ships: unknown[]; cargo: unknown[] }[]; builds: unknown[] } } } } }).war.engine.S.navy;
  console.log(D, "fleets", n.fleets.length, "ships", n.fleets.reduce((s, f) => s + f.ships.length, 0), "cargo", n.fleets.reduce((s, f) => s + f.cargo.length, 0), "builds", n.builds.length);
}
