/**
 * M5 Passada B navy-core probe: bot dynasty, then buildShip / embark / moveFleet / disembark / fleetStock.
 *   node --import ./scripts/sim/register.mjs scripts/sim/probeNavy.ts --years 150
 */
import { Simulation } from "../../src/game/sim/Simulation";
import type { Order } from "../../src/game/sim/types";
import { fsDataSource } from "./fsSource";

const args = process.argv.slice(2);
const years = Number(args[args.indexOf("--years") + 1] || 150);
const sim = await Simulation.create({ seed: "A7F3", source: fsDataSource(), bot: true });
let seq = 1;
let direct = false;
const send = (order: Order) => {
  const r = direct ? (sim as unknown as { war: { engine: { applyOrder(o: Order, d: number): { ok: boolean; reason?: string; createdId?: number } } } }).war.engine.applyOrder(order, sim.day) : sim.submitOrder({ seq: seq++, order });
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
type Eng = { ctx: { world: { grid: { coastKm: Int16Array } } }; bridge: { polityList(): { id: number; settlements: { id: number; alive: boolean; stage: number; pop: number; name: string; cell: number; lon: number; lat: number }[] }[] }; econOf(p: number): { riqueza: number; mao: number } };
const eng = (sim as unknown as { war: { engine: Eng & { applyOrder(o: Order, d: number): { ok: boolean; reason?: string; createdId?: number } } } }).war.engine;
// Any realm with a coastal town (orders go straight to the war engine: probe only).
let player = 0;
let towns: { id: number; alive: boolean; stage: number; pop: number; name: string; cell: number; lon: number; lat: number }[] = [];
for (const p of eng.bridge.polityList()) {
  const c = p.settlements.filter((s) => s.alive && s.stage >= 2 && eng.ctx.world.grid.coastKm[s.cell] <= 15);
  if (c.length) {
    player = p.id;
    towns = c;
    break;
  }
}
console.log(`day ${sim.day} player ${player} coastal towns ${towns.length}`);
const t = towns.sort((a, b) => b.pop - a.pop)[0];
if (!t) process.exit(0);
direct = true;
const r = eng.econOf(player);
r.riqueza += 2000;
r.mao += 5000;
console.log(`town ${t.name} ${t.lon.toFixed(2)},${t.lat.toFixed(2)}`);
send({ kind: "buildShip", polityId: player, settlementId: t.id, shipKind: "barcoRemo" });
send({ kind: "buildShip", polityId: player, settlementId: t.id, shipKind: "barcaCarga" });
send({ kind: "buildShip", polityId: player, settlementId: t.id, shipKind: "gale" });
send({ kind: "buildUnit", polityId: player, settlementId: t.id, unitKind: "lanceiros" });
console.log(`  shipBuilds ${JSON.stringify(sim.buildSnapshot(null).shipBuilds)}`);
go(90);
const fleets = () => (sim.buildSnapshot(null).fleets ?? []).filter((f) => f.polityId === player);
const show = (tag: string) => {
  for (const f of fleets()) console.log(`  [${tag}] fleet ${f.id} ${f.name} @${f.lon},${f.lat} ships ${f.ships.map((s) => `${s.kind}:${s.hull}/${s.maxHull}`).join(" ")} men ${f.men}/${f.transport} stock ${JSON.stringify(f.stock)}/${f.stockCap} supply ${f.supplyTier} att ${JSON.stringify(f.attrition)} coastal ${f.coastal} port ${f.inPort} eta ${f.etaDays}`);
};
show("built");
const f0 = fleets()[0];
if (!f0) process.exit(0);
send({ kind: "fleetStock", polityId: player, fleetId: f0.id, good: 0, amount: 50 });
const host = (sim.buildSnapshot(null).armies ?? []).find((a) => a.polityId === player && a.kind === "army" && Math.abs(a.lat - t.lat) < 0.5 && Math.abs(a.lon - t.lon) < 0.5);
if (host) {
  const w = (sim as unknown as { war: { embarkPreview(p: number, a: number, f: number): unknown } }).war;
  console.log(`  preview ${JSON.stringify(w.embarkPreview(player, host.id, f0.id))}`);
  send({ kind: "embark", polityId: player, armyId: host.id, fleetId: f0.id });
}
show("embarked");
send({ kind: "moveFleet", polityId: player, fleetId: f0.id, toLon: t.lon + 1.5, toLat: t.lat - 0.5 });
go(5);
show("sailing");
go(20);
show("after 25d");
send({ kind: "disembark", polityId: player, fleetId: f0.id, toLon: t.lon, toLat: t.lat });
go(20);
show("back");
const mine = (sim.buildSnapshot(null).armies ?? []).filter((a) => a.polityId === player && a.kind === "army");
for (const a of mine) console.log(`  army ${a.id} ${a.name} men ${a.men} @${a.lon.toFixed(2)},${a.lat.toFixed(2)}`);
go(200);
show("200d later");
