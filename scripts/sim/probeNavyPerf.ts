/**
 * M5 Passada B navy perf probe: bot game (same default people as run.ts), times the navy daily step and
 * its parts, sea-route searches (count / ms / work / worst), the naval AI (daily, monthly, seaReach,
 * fleetsToday), the war-engine helpers the navy calls, war.daily and crown.monthly, per century.
 *
 *   node --import ./scripts/sim/register.mjs scripts/sim/probeNavyPerf.ts [--years 400] [--seed A7F3]
 */
import { Simulation } from "../../src/game/sim/Simulation";
import { seaRouter } from "../../src/game/sim/war/seaPath";
import { kmBetween } from "../../src/game/sim/society/dmath";
import { NavyAi } from "../../src/game/sim/ai/navy";
import { fsDataSource } from "./fsSource";

const args = process.argv.slice(2);
const arg = (n: string, d: string) => (args.indexOf(`--${n}`) >= 0 ? args[args.indexOf(`--${n}`) + 1] : d);
const years = Number(arg("years", "400"));
/** --light: only the top-level steps (the per-call wrappers of the full mode inflate tiny helpers). */
const light = args.includes("--light");
const now = () => performance.now();
const sim = await Simulation.create({ seed: arg("seed", "A7F3"), source: fsDataSource(), profile: true, bot: true });
const st = sim.staticInfo();
const cands = st.followCandidates;
const social = cands.find((c) => cands.filter((d) => d !== c && kmBetween(c.lon, c.lat, d.lon, d.lat) <= 600).length >= 3);
const dyn = social?.polityId || cands[0]?.polityId || 0;
sim.submitOrder({ seq: 1, order: { kind: "foundDynasty", polityId: dyn } });
sim.setFollow(dyn);

interface Acc {
  n: number;
  ms: number;
  max: number;
  maxDay: number;
}
const acc = new Map<string, Acc>();
const add = (k: string, ms: number) => {
  let a = acc.get(k);
  if (!a) acc.set(k, (a = { n: 0, ms: 0, max: 0, maxDay: 0 }));
  a.n++;
  a.ms += ms;
  if (ms > a.max) {
    a.max = ms;
    a.maxDay = sim.day;
  }
};
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyObj = any;
function wrap(obj: AnyObj, name: string, key: string): void {
  const fn = obj[name];
  if (typeof fn !== "function") {
    console.log(`  (no ${key})`);
    return;
  }
  obj[name] = function (this: unknown, ...a: unknown[]) {
    const t = now();
    try {
      return fn.apply(this, a);
    } finally {
      add(key, now() - t);
    }
  };
}
const war: AnyObj = (sim as AnyObj).war;
const eng: AnyObj = war.engine;
const navy: AnyObj = eng.navy;
if (light) {
  for (const m of ["daily", "monthly", "battles", "feed"]) wrap(navy, m, `navy.${m}`);
  for (const m of ["unitsDay", "contacts", "siegeStep", "guardStep", "econStep", "flagsNear", "markFoes", "captureColonists"]) wrap(eng, m, `war.${m}`);
} else {
  for (const m of ["daily", "monthly", "sail", "battles", "scanForeignPort", "wear", "feed", "suppliesAt", "portNear", "friendlyPort", "buildStep", "route", "fleetList", "homePort"]) wrap(navy, m, `navy.${m}`);
  for (const m of ["navyTake", "navyLand", "suppliedAt", "unitsDay", "upkeepDay", "moveUnit", "contacts", "siegeStep", "guardStep", "econStep", "buildStep", "rebuildHash", "flagsNear", "markFoes", "captureColonists", "planFor"]) wrap(eng, m, `war.${m}`);
  // Host callbacks (bound closures on navy.host).
  for (const m of ["townNear", "townsOf", "town", "forHostsNear", "revealAround", "hostile", "budgetTier", "coastKmAt"]) wrap(navy.host, m, `host.${m}`);
}
// Sea router.
const router: AnyObj = seaRouter();
let routeWork = 0;
let routeWorst = 0;
let routeFail = 0;
let routeWorstDesc = "";
let okWorkMax = 0;
const okWorks: number[] = [];
if (router) {
  const fn = router.route.bind(router);
  router.route = (a: unknown, b: unknown, o: unknown) => {
    const t = now();
    const r = fn(a, b, o);
    const ms = now() - t;
    add("sea.route", ms);
    routeWork += r.work;
    if (!r.ok) routeFail++;
    else if (r.work > 0) {
      okWorks.push(r.work);
      okWorkMax = Math.max(okWorkMax, r.work);
    }
    if (ms > routeWorst) {
      routeWorst = ms;
      routeWorstDesc = `day ${sim.day} ok ${r.ok} ${r.reason} work ${r.work} km ${r.km} ${JSON.stringify(a)}→${JSON.stringify(b)}`;
    }
    return r;
  };
}
// Naval AI.
const crown: AnyObj = (sim as AnyObj).crown;
// The NavyAi lives in a crown closure: time it through its prototype.
const nai: AnyObj = NavyAi.prototype;
for (const m of light ? ["daily", "monthly", "fleetsToday"] : ["daily", "monthly", "think", "seaReach", "fleetsToday", "planStrike", "planColony", "step", "portsOf", "overseas"]) wrap(nai, m, `ai.${m}`);
void crown;
// Strategy / crown monthly parts.
const ai: AnyObj = crown.ai;
for (const m of ["daily", "monthly"]) wrap(ai, m, `warAi.${m}`);

const prof = sim.profile!;
const end = years * 365;
const C = 100 * 365;
let mark = { day: 0, war: 0, cm: 0 };
const report = (label: string) => {
  const rows = [...acc.entries()].sort((a, b) => b[1].ms - a[1].ms);
  const days = Math.max(1, sim.day - mark.day);
  console.log(`\n== ${label} (day ${sim.day}, ${days} days) fleets ${navy.S.fleets.length} builds ${navy.S.builds.length} hosts ${eng.S.order.length}`);
  for (const [k, a] of rows) if (a.ms > 0.5) console.log(`  ${k.padEnd(22)} n ${String(a.n).padStart(8)}  total ${a.ms.toFixed(0).padStart(7)} ms  per day ${(a.ms / days).toFixed(4)}  mean ${(a.ms / a.n).toFixed(4)}  max ${a.max.toFixed(2)} @${a.maxDay}`);
  const w = prof.war.slice(mark.war);
  const cm = prof.crownMonthly.slice(mark.cm);
  const st = (v: number[]) => {
    const s = [...v].sort((x, y) => x - y);
    return `mean ${(s.reduce((x, y) => x + y, 0) / Math.max(1, s.length)).toFixed(3)} p95 ${(s[Math.floor(s.length * 0.95)] ?? 0).toFixed(3)} max ${(s[s.length - 1] ?? 0).toFixed(1)}`;
  };
  console.log(`  war.daily ${st(w)} | crown.monthly ${st(cm)}`);
  if (router) console.log(`  sea: work ${routeWork} fail ${routeFail} stats ${JSON.stringify(router.stats())} worst ${routeWorst.toFixed(1)} ms: ${routeWorstDesc}`);
  if (router) {
    const w = [...okWorks].sort((x, y) => x - y);
    console.log(`  sea ok searches ${w.length}: work p50 ${w[w.length >> 1] ?? 0} p99 ${w[Math.floor(w.length * 0.99)] ?? 0} max ${okWorkMax}`);
  }
  okWorks.length = 0;
  okWorkMax = 0;
  acc.clear();
  routeWork = 0;
  routeWorst = 0;
  routeFail = 0;
  mark = { day: sim.day, war: prof.war.length, cm: prof.crownMonthly.length };
};
const t0 = now();
while (sim.day < end) {
  const to = Math.min(end, sim.day + 73);
  sim.advance(to, 1e9, now);
  if (sim.halted) sim.clearHalt();
  if (sim.day >= mark.day + C) report(`century ending ${Math.round(sim.day / 365)} y`);
}
report("tail");
console.log(`wall ${((now() - t0) / 1000).toFixed(1)} s, ${((now() - t0) / end).toFixed(3)} ms/day`);
