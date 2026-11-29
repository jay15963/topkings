/**
 * Perf breakdown probe for the sim hot paths (influence tick and snapshot build).
 *
 *   node --import ./scripts/sim/register.mjs scripts/sim/perf.ts [--seed A7F3] [--years 4000]
 *        [--snapshot 18] [--worker]   (--worker: labels outside the snapshot, fog folded ≤ 2 Hz,
 *                                      as src/game/sim/worker.ts does)
 *
 * Wraps the phases in place (view-only timing; the simulation itself is unchanged) and prints
 * mean / p95 / p99 / max per phase, per era of 500 years.
 */
import { Simulation } from "../../src/game/sim/Simulation";
import { SILENCE_DAY } from "../../src/game/sim/types";
import { fsDataSource } from "./fsSource";

const args = process.argv.slice(2);
const arg = (n: string, d: string) => (args.indexOf(`--${n}`) >= 0 ? args[args.indexOf(`--${n}`) + 1] : d);
const workerMode = args.includes("--worker");
const years = Number(arg("years", "4000"));
const snapEvery = Number(arg("snapshot", "18"));
const now = () => performance.now();

const sim = await Simulation.create({ seed: arg("seed", "A7F3"), source: fsDataSource(), profile: true });
const st = sim.staticInfo();
if (st.followCandidates.length) sim.setFollow(st.followCandidates[0].polityId);

type Acc = Record<string, number[]>;
const acc: Acc = {};
const add = (k: string, v: number) => (acc[k] ??= []).push(v);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const wrap = (obj: any, name: string, key: string) => {
  const f = obj[name].bind(obj);
  obj[name] = (...a: unknown[]) => {
    const t = now();
    const r = f(...a);
    add(key, now() - t);
    return r;
  };
};
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const S = sim as any;
wrap(sim.society, "fillEmitters", "tick.fill");
wrap(sim.field, "step", "tick.step");
wrap(sim.society, "afterInfluence", "tick.after");
wrap(sim.field, "writeTexture", "snap.texture");
wrap(S, "writeFog", "snap.fog");
wrap(S.labels, "compute", "labels");
wrap(sim.society, "polities", "snap.polities");
wrap(sim.society, "writeSettlements", "snap.settlements");
wrap(sim.society, "numes", "snap.numes");
wrap(sim.society, "nascentes", "snap.nascentes");

const p = (a: number[], q: number) => {
  if (!a.length) return 0;
  const s = [...a].sort((x, y) => x - y);
  return s[Math.min(s.length - 1, Math.floor(s.length * q))];
};
const report = (title: string) => {
  console.log(`\n-- ${title} (${workerMode ? "worker mode" : "harness mode"})`);
  const prof = sim.profile!;
  const rows: [string, number[]][] = [["TICK total", prof.influence], ["SNAPSHOT total", prof.snapshot], ...Object.entries(acc)];
  for (const [k, a] of rows) {
    if (!a.length) continue;
    const mean = a.reduce((x, y) => x + y, 0) / a.length;
    console.log(`  ${k.padEnd(16)} n ${String(a.length).padStart(6)} · mean ${mean.toFixed(3)} · p95 ${p(a, 0.95).toFixed(3)} · p99 ${p(a, 0.99).toFixed(3)} · max ${p(a, 1).toFixed(2)}`);
  }
};

const end = Math.min(SILENCE_DAY, years * 365);
let nextSnap = snapEvery;
let lastFog = -1e9;
const t0 = now();
while (sim.day < end && !sim.ended) {
  if (workerMode && sim.labelsStale) sim.refreshLabels();
  sim.advance(Math.min(end, sim.day + 7), 1e9, now);
  if (snapEvery && sim.day >= nextSnap) {
    // Worker: fog folds at most every 500 ms ≈ every 5th snapshot at 10 Hz.
    const fog = workerMode ? sim.day - lastFog >= snapEvery * 5 : true;
    if (fog) lastFog = sim.day;
    sim.buildSnapshot(null, { fog, labels: !workerMode });
    nextSnap = sim.day + snapEvery;
  }
  if (sim.day % (500 * 365) < 7 && sim.day > 365) report(`${4000 - Math.floor(sim.day / 365)} a.S. · ${((now() - t0) / 1000).toFixed(0)} s`);
}
report(`end · ${((now() - t0) / 1000).toFixed(0)} s · checksum ${sim.lastChecksum.toString(16)}`);
