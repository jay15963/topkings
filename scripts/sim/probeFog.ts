/** M5 sim-explore probe: knowledge growth, reveal cost, checkpoint round trip of the fog codec. */
import { Simulation } from "../../src/game/sim/Simulation";
import { fsDataSource } from "./fsSource";

const years = Number(process.argv[2] ?? 300);
const sim = await Simulation.create({ seed: "A7F3", source: fsDataSource(), bot: true });
const now = () => performance.now();
let tDaily = 0;
const kd = sim.knowledge.daily.bind(sim.knowledge);
sim.knowledge.daily = (d) => {
  const t = now();
  kd(d);
  tDaily += now() - t;
};
const end = years * 365;
for (let d = 0; d < end && !sim.ended; d++) {
  sim.stepDay(d);
  if (d % (365 * 50) === 0 && d) {
    const ps = sim.society.polities();
    let sum = 0;
    let max = 0;
    for (const p of ps) {
      const n = sim.knowledge.known(p.id).length - 1;
      sum += n;
      if (n > max) max = n;
    }
    console.log(`y${d / 365}: polities ${ps.length}, avg known ${(sum / Math.max(1, ps.length)).toFixed(1)}, max ${max}, daily scan ${(tDaily / d).toFixed(4)} ms/day`);
  }
}
const ps = sim.society.polities();
const a = ps[0].id;
const t = now();
for (let i = 0; i < 1000; i++) sim.knowledge.revealAround(a, -10 + (i % 50), 40 + (i % 7), 450);
console.log(`revealAround 450 km x1000: ${(now() - t).toFixed(2)} ms`);
const t2 = now();
sim.knowledge.revealPolity(a, ps[ps.length - 1].id);
console.log(`revealPolity: ${(now() - t2).toFixed(2)} ms, knows=${sim.knowledge.knows(a, ps[ps.length - 1].id)}`);
const cp = sim.checkpoint();
const sim2 = await Simulation.create({ seed: "A7F3", source: fsDataSource(), bot: true, restore: { ...cp, state: cp.state.slice(0) } });
const same = ps.every((p) => sim2.knowledge.known(p.id).join() === sim.knowledge.known(p.id).join());
console.log(`checkpoint round trip known sets equal: ${same}`);
