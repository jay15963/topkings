/**
 * CPU profile of a late-era window (sim-world perf work): fast-forward, then profile N years.
 *   node --import ./scripts/sim/register.mjs scripts/sim/profLate.ts [--from 2000] [--years 200] [--out file.cpuprofile]
 */
import { writeFileSync } from "node:fs";
import { Session } from "node:inspector/promises";
import { Simulation } from "../../src/game/sim/Simulation";
import { fsDataSource } from "./fsSource";

const args = process.argv.slice(2);
const arg = (n: string, d: string) => (args.indexOf(`--${n}`) >= 0 ? args[args.indexOf(`--${n}`) + 1] : d);
const from = (4000 - Number(arg("from", "2000"))) * 365;
const years = Number(arg("years", "200"));
const now = () => performance.now();
const sim = await Simulation.create({ seed: arg("seed", "A7F3"), source: fsDataSource(), profile: true });
const st = sim.staticInfo();
if (st.followCandidates.length) sim.setFollow(st.followCandidates[0].polityId);
while (sim.day < from) sim.advance(Math.min(from, sim.day + 365), 1e9, now);
sim.profile!.influence.length = 0;
const doProf = !args.includes("--noprof");
const session = new Session();
if (doProf) {
  session.connect();
  await session.post("Profiler.enable");
  await session.post("Profiler.setSamplingInterval", { interval: 200 });
  await session.post("Profiler.start");
}
// Per-phase timings of the influence tick (view only).
const acc: Record<string, number[]> = { fill: [], step: [], after: [] };
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const wrap = (obj: any, name: string, key: string) => {
  const fn = obj[name].bind(obj);
  obj[name] = (...a: unknown[]) => {
    const t = now();
    const r = fn(...a);
    acc[key].push(now() - t);
    return r;
  };
};
wrap(sim.society, "fillEmitters", "fill");
wrap(sim.field, "step", "step");
wrap(sim.society, "afterInfluence", "after");
const end = from + years * 365;
let next = sim.day + 18;
const t0 = now();
while (sim.day < end) {
  sim.advance(Math.min(end, sim.day + 7), 1e9, now);
  if (sim.day >= next) {
    if (sim.labelsStale) sim.refreshLabels();
    sim.buildSnapshot(null, { fog: true, labels: false });
    next = sim.day + 18;
  }
}
const stat = (k: string) => {
  const v = [...acc[k]].sort((x, y) => x - y);
  return `${k} mean ${(v.reduce((x, y) => x + y, 0) / v.length).toFixed(3)} p95 ${v[Math.floor(v.length * 0.95)].toFixed(3)}`;
};
console.log(`${stat("fill")} · ${stat("step")} · ${stat("after")}`);
const profile = doProf ? (await session.post("Profiler.stop")).profile : null;
const a = [...sim.profile!.influence].sort((x, y) => x - y);
console.log(`window ${years} y in ${((now() - t0) / 1000).toFixed(1)} s · tick mean ${(a.reduce((x, y) => x + y, 0) / a.length).toFixed(3)} · p95 ${a[Math.floor(a.length * 0.95)].toFixed(3)} · active ${sim.field.activeCount}`);
if (profile) writeFileSync(arg("out", "late.cpuprofile"), JSON.stringify(profile));
