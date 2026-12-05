/**
 * Unit-control probe: a fleet's route preview (fleetRoute query, pure) and moveFleet / stopFleet.
 *   node --import ./scripts/sim/register.mjs scripts/sim/probeFleetRoute.ts --years 150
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
send({ kind: "buildShip", polityId: player, settlementId: t.id, shipKind: "gale" });
go(90);
const fleets = () => (sim.buildSnapshot(null).fleets ?? []).filter((f) => f.polityId === player);
const f0 = fleets()[0];
if (!f0) process.exit(0);
console.log(`fleet ${f0.id} @${f0.lon},${f0.lat}`);
const q = (lon: number, lat: number) => sim.query({ kind: "fleetRoute", polityId: player, fleetId: f0.id, toLon: lon, toLat: lat } as never) as unknown as { plan: { ok: boolean; reason?: string; totalKm: number; etaDays: number; points: number[][]; segments: unknown[] } };
for (const [dl, db] of [[1.5, -0.5], [-2, 1], [0, 0], [20, 20], [0.3, 0.3]]) {
  const p = q(f0.lon + dl, f0.lat + db).plan;
  console.log(`  route +${dl},${db} → ${p.ok ? `ok ${Math.round(p.totalKm)} km ${p.etaDays} d pts ${p.points.length} first ${p.points[0]?.map((v) => v.toFixed(2))} segs ${JSON.stringify(p.segments)}` : p.reason}`);
}
const before = JSON.stringify(fleets()[0]);
q(f0.lon + 1.5, f0.lat - 0.5);
console.log(`  pure: ${before === JSON.stringify(fleets()[0])}`);
send({ kind: "moveFleet", polityId: player, fleetId: f0.id, toLon: f0.lon + 1.5, toLat: f0.lat - 0.5 });
go(3);
console.log(`  moving eta ${fleets()[0].etaDays}`);
send({ kind: "stopFleet", polityId: player, fleetId: f0.id } as never);
go(3);
console.log(`  after stop eta ${fleets()[0].etaDays} @${fleets()[0].lon},${fleets()[0].lat}`);
