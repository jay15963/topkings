/**
 * Who could the bot dynasty fight early on? Prints, every --step years, the nearest tribe+ realms to
 * the dynasty's capital (km between capitals) and whether their territory touches the dynasty's.
 *   node --import ./scripts/sim/register.mjs scripts/sim/probeBotNeighbours.ts --seed A7F3 --years 200 --step 25
 */
import { Simulation } from "../../src/game/sim/Simulation";
import { kmBetween } from "../../src/game/sim/society/dmath";
import { fsDataSource } from "./fsSource";

const args = process.argv.slice(2);
const arg = (n: string, d: string) => {
  const i = args.indexOf(`--${n}`);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : d;
};
const years = Number(arg("years", "200"));
const step = Number(arg("step", "25"));
const now = () => performance.now();
const sim = await Simulation.create({ seed: arg("seed", "A7F3"), source: fsDataSource(), bot: true });
const me = sim.staticInfo().followCandidates[0].polityId;
sim.submitOrder({ seq: 1, order: { kind: "foundDynasty", polityId: me } });
for (let y = step; y <= years; y += step) {
  while (sim.day < y * 365) {
    sim.advance(y * 365, 1e9, now);
    if (sim.halted) sim.clearHalt();
  }
  const snap = sim.buildSnapshot(null);
  const pols = snap.polities;
  const mine = pols.find((p) => p.id === me);
  if (!mine) {
    console.log(`year ${y}: dynasty realm ${me} gone`);
    break;
  }
  const sh = (sim as unknown as { crown: { sh?: { neighboursOf(p: number, out: Set<number>): Set<number> } } }).crown.sh;
  const nb = sh ? sh.neighboursOf(me, new Set()) : new Set<number>();
  const near = pols
    .filter((p) => p.id !== me && p.capitalId && p.stage !== "band")
    .map((p) => ({ p, km: kmBetween(mine.capitalLon, mine.capitalLat, p.capitalLon, p.capitalLat) }))
    .sort((a, b) => a.km - b.km)
    .slice(0, 5);
  const rc = sim.crown.reach;
  const reachTxt = [...rc.days].map(([id, d]) => `${pols.find((q) => q.id === id)?.shortName ?? id}:${d}d`).join(" ");
  const bandsNb = [...nb].map((id) => pols.find((p) => p.id === id)?.stage ?? "?");
  console.log(
    `year ${y}: me ${mine.shortName} ${mine.stage} pop ${mine.pop} area ${mine.area} at ${mine.capitalLon.toFixed(1)},${mine.capitalLat.toFixed(1)} · touching [${bandsNb.join(",")}] · nearest tribe+: ${near.map((n) => `${n.p.shortName}(${n.p.stage},${Math.round(n.km)}km,pop ${n.p.pop}${nb.has(n.p.id) ? ",BORDER" : ""})`).join(" ")} · reach(${rc.from === me ? "ok" : "stale"}, ${rc.lastVisited} cells) [${reachTxt}]`,
  );
}
process.exit(0);
