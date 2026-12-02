/**
 * M5 sim-units probe: bot dynasty, then buildUnit / splitArmy / disbandUnit / colonize on the player realm.
 *   node --import ./scripts/sim/register.mjs scripts/sim/probeUnits.ts --years 250
 */
import { Simulation } from "../../src/game/sim/Simulation";
import type { Order } from "../../src/game/sim/types";
import { fsDataSource } from "./fsSource";

const args = process.argv.slice(2);
const years = Number(args[args.indexOf("--years") + 1] || 250);
const sim = await Simulation.create({ seed: "A7F3", source: fsDataSource(), bot: true });
let seq = 1;
const send = (order: Order) => {
  const r = sim.submitOrder({ seq: seq++, order });
  console.log(`  ${order.kind} → ${r.ok ? "ok" : r.reason}${r.createdId ? " id " + r.createdId : ""}`);
  return r;
};
send({ kind: "foundDynasty", polityId: 6 });
const go = (days: number) => {
  const to = sim.day + days;
  while (sim.day < to) {
    sim.advance(to, 1e9, () => performance.now());
    if (sim.halted) sim.clearHalt();
  }
};
go(years * 365);
const snap0 = sim.buildSnapshot(null);
const player = (sim as unknown as { crown: { playerPolity: number } }).crown.playerPolity;
const eng = (sim as unknown as { war: { engine: { bridge: { polityList(): { id: number; settlements: { id: number; alive: boolean; stage: number; pop: number; name: string }[] }[] } } } }).war.engine;
const towns = eng.bridge.polityList().find((p) => p.id === player)?.settlements.filter((s) => s.alive && s.stage >= 2) ?? [];
console.log(`day ${sim.day} player ${player} towns ${towns.length} supply ${JSON.stringify(snap0.unitSupply)}`);
const t = towns.sort((a, b) => b.pop - a.pop)[0];
if (!t) process.exit(0);
console.log(`town ${t.name} pop ${Math.round(t.pop)} stage ${t.stage}`);
send({ kind: "buildUnit", polityId: player, settlementId: t.id, unitKind: "lanceiros" });
send({ kind: "buildUnit", polityId: player, settlementId: t.id, unitKind: "arqueiros" });
send({ kind: "buildUnit", polityId: player, settlementId: t.id, unitKind: "explorador" });
send({ kind: "buildUnit", polityId: player, settlementId: t.id, unitKind: "colono" });
console.log(`  builds ${JSON.stringify(sim.buildSnapshot(null).unitBuilds)}`);
go(120);
const mine = () => (sim.buildSnapshot(null).armies ?? []).filter((a) => a.polityId === player);
for (const a of mine()) console.log(`  army ${a.id} ${a.kind} ${a.name} men ${a.men} att ${JSON.stringify(a.attrition)} units ${JSON.stringify(a.units?.map((u) => `${u.id}:${u.kind}:${u.men}/${u.wounded}/${u.maxMen}${u.coastal !== undefined ? (u.coastal ? ":mar" : ":terra") : ""}`))}`);
const host = mine().find((a) => a.kind === "army" && (a.units?.length ?? 0) >= 2);
if (host) {
  const r = send({ kind: "splitArmy", polityId: player, armyId: host.id, unitIds: [host.units![0].id] });
  if (r.createdId) send({ kind: "mergeArmies", polityId: player, armyId: r.createdId, intoArmyId: host.id });
  const h2 = mine().find((a) => a.id === host.id)!;
  send({ kind: "disbandUnit", polityId: player, unitId: h2.units![h2.units!.length - 1].id });
}
const col = mine().find((a) => a.kind === "colonists");
if (col) {
  send({ kind: "move", polityId: player, armyId: col.id, toLon: col.lon + 1.2, toLat: col.lat + 0.4 });
  go(40);
  const c2 = mine().find((a) => a.id === col.id);
  if (c2) send({ kind: "colonize", polityId: player, armyId: c2.id });
}
const sc = mine().find((a) => a.kind === "scout");
if (sc) {
  send({ kind: "move", polityId: player, armyId: sc.id, toLon: sc.lon + 4, toLat: sc.lat });
  go(60);
  const s2 = mine().find((a) => a.id === sc.id);
  console.log(`  scout after 60 d: ${s2 ? `men ${s2.men} at ${s2.lon.toFixed(1)},${s2.lat.toFixed(1)} att ${JSON.stringify(s2.attrition)}` : "gone"}`);
}
for (const a of mine()) console.log(`  end army ${a.id} ${a.kind} men ${a.men} units ${a.units?.length} tier ${a.attrition?.tier}`);
