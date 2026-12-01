/**
 * Replay an order log from a dev start day and print the war state day by day (peace tuning probe).
 *   node --import ./scripts/sim/register.mjs scripts/sim/probeWar.ts --seed A7F3 --start 146000 --orders FILE --days 200
 */
import { readFileSync } from "node:fs";
import { Simulation } from "../../src/game/sim/Simulation";
import type { OrderRecord } from "../../src/game/sim/types";
import { fsDataSource } from "./fsSource";

const args = process.argv.slice(2);
const arg = (n: string, d: string) => {
  const i = args.indexOf(`--${n}`);
  return i >= 0 ? args[i + 1] : d;
};
const start = Number(arg("start", "146000"));
const days = Number(arg("days", "200"));
const replay = JSON.parse(readFileSync(arg("orders", ""), "utf8")) as OrderRecord[];
const sim = await Simulation.create({ seed: arg("seed", "A7F3"), source: fsDataSource(), startDay: start, replay });
let last = "";
for (let d = 0; d < days; d++) {
  sim.advance(sim.day + 1, 1e9, () => performance.now());
  if (sim.halted) sim.clearHalt();
  const snap = sim.buildSnapshot(null);
  const w = snap.wars ?? [];
  const arm = (snap.armies ?? []).map((a) => `${a.polityId}:${a.men}m${a.morale.toFixed(2)}${a.flags & 16 ? "R" : ""}`).join(" ");
  const bat = (snap.battles ?? []).map((b) => `${b.name}:${b.state}:${b.outcome}`).join(" ");
  const off = (snap.peaceOffers ?? []).map((o) => `${o.from}->${o.to}:${o.terms}`).join(" ");
  const ev = snap.events.filter((e) => ["peace", "battle", "warDeclared"].includes(e.type)).map((e) => e.title).join(" | ");
  const line = `wars ${w.map((x) => `${x.id}:${x.score.toFixed(1)} wear ${x.weariness.map((v) => v.toFixed(2))}`).join(",")} | ${arm} | ${bat} | offers ${off} ${ev ? "| EV " + ev : ""}`;
  if (line !== last) console.log(`day ${sim.day}: ${line}`);
  last = line;
}
