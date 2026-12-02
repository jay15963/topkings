/**
 * GDD §6c probe: the Barco a Remo keeps to the coast and holds a mixed fleet to it.
 *   node --import ./scripts/sim/register.mjs scripts/sim/probeCoastOnly.ts --years 120
 * Expects: boats launched apart by class, a mixed fleet refused offshore with "openSea",
 * the same fleet without the boat (split) routed fine.
 */
import { Simulation } from "../../src/game/sim/Simulation";
import type { Order } from "../../src/game/sim/types";
import { simCellOf } from "../../src/game/sim/types";
import { isOpenSeaCell } from "../../src/game/sim/war/seaPath";
import { fsDataSource } from "./fsSource";

const args = process.argv.slice(2);
const years = Number(args[args.indexOf("--years") + 1] || 120);
const sim = await Simulation.create({ seed: "A7F3", source: fsDataSource(), bot: true });
const go = (days: number) => {
  const to = sim.day + days;
  while (sim.day < to) {
    sim.advance(to, 1e9, () => performance.now());
    if (sim.halted) sim.clearHalt();
  }
};
sim.submitOrder({ seq: 1, order: { kind: "foundDynasty", polityId: 6 } as Order });
go(years * 365);
type Town = { id: number; alive: boolean; stage: number; pop: number; name: string; cell: number; lon: number; lat: number };
type Eng = {
  ctx: { world: { grid: { coastKm: Int16Array } } };
  bridge: { polityList(): { id: number; settlements: Town[] }[] };
  econOf(p: number): { riqueza: number; mao: number };
  applyOrder(o: Order, d: number): { ok: boolean; reason?: string; createdId?: number };
};
const eng = (sim as unknown as { war: { engine: Eng } }).war.engine;
const send = (o: Record<string, unknown>) => {
  const r = eng.applyOrder(o as unknown as Order, sim.day);
  console.log(`  ${o.kind} → ${r.ok ? "ok" : r.reason}${r.createdId ? " id " + r.createdId : ""}`);
  return r;
};

/** An open-sea cell 250–900 km from (lon, lat), or null. */
function openSeaNear(lon: number, lat: number): { lon: number; lat: number } | null {
  for (let r = 2.5; r <= 8; r += 0.5)
    for (let a = 0; a < 360; a += 15) {
      const x = lon + (r * Math.cos((a * Math.PI) / 180)) / Math.max(0.3, Math.cos((lat * Math.PI) / 180));
      const y = lat + r * Math.sin((a * Math.PI) / 180);
      if (Math.abs(y) < 70 && isOpenSeaCell(simCellOf(x, y))) return { lon: x, lat: y };
    }
  return null;
}

let fails = 0;
const expect = (ok: boolean, what: string) => {
  console.log(`${ok ? "OK  " : "FAIL"} ${what}`);
  if (!ok) fails++;
};

let done = false;
for (const p of eng.bridge.polityList()) {
  if (done) break;
  const towns = p.settlements.filter((s) => s.alive && s.stage >= 2 && eng.ctx.world.grid.coastKm[s.cell] <= 15).sort((a, b) => b.pop - a.pop);
  for (const t of towns.slice(0, 3)) {
    const sea = openSeaNear(t.lon, t.lat);
    if (!sea) continue;
    const player = p.id;
    const r = eng.econOf(player);
    r.riqueza += 3000;
    r.mao += 6000;
    const before = new Set((sim.buildSnapshot(null).fleets ?? []).flatMap((f) => f.ships.map((x) => x.id)));
    if (!send({ kind: "buildShip", polityId: player, settlementId: t.id, shipKind: "barcaCarga" }).ok) continue;
    if (!send({ kind: "buildShip", polityId: player, settlementId: t.id, shipKind: "barcoRemo" }).ok) continue;
    go(120);
    const mine = (sim.buildSnapshot(null).fleets ?? []).filter((f) => f.polityId === player && f.ships.some((x) => !before.has(x.id)));
    console.log(`town ${t.name} (${t.lon.toFixed(1)},${t.lat.toFixed(1)}) → open sea ${sea.lon.toFixed(1)},${sea.lat.toFixed(1)}; new fleets ${mine.map((f) => `${f.id}:[${f.ships.map((s) => s.kind).join(",")}]`).join(" ")}`);
    const remo = mine.find((f) => f.ships.every((s) => s.kind === "barcoRemo"));
    const barca = mine.find((f) => f.ships.every((s) => s.kind !== "barcoRemo"));
    expect(!mine.some((f) => f.ships.some((s) => s.kind === "barcoRemo") && f.ships.some((s) => s.kind !== "barcoRemo")), "no fleet mixed at launch");
    expect(!!remo && !!barca, "launched apart by class (Barco a Remo alone, Barca alone)");
    if (!remo || !barca) break;
    const alone = send({ kind: "moveFleet", polityId: player, fleetId: remo.id, toLon: sea.lon, toLat: sea.lat });
    expect(!alone.ok && alone.reason === "openSea", "lone Barco a Remo refused offshore with openSea");
    const coastT = towns.find((x) => x.id !== t.id && Math.abs(x.lon - t.lon) + Math.abs(x.lat - t.lat) < 6);
    if (coastT) {
      const c = send({ kind: "moveFleet", polityId: player, fleetId: remo.id, toLon: coastT.lon, toLat: coastT.lat });
      expect(c.ok || c.reason === "unreachable", `lone Barco a Remo along the coast to ${coastT.name} (${c.ok ? "ok" : c.reason})`);
      send({ kind: "stopFleet", polityId: player, fleetId: remo.id });
    }
    const free = send({ kind: "moveFleet", polityId: player, fleetId: barca.id, toLon: sea.lon, toLat: sea.lat });
    expect(free.ok, "Barca de Carga alone sails offshore");
    send({ kind: "stopFleet", polityId: player, fleetId: barca.id });
    const m = send({ kind: "mergeFleets", polityId: player, fleetId: remo.id, intoFleetId: barca.id });
    expect(m.ok, "merge Barco a Remo into the Barca fleet");
    const mixed = send({ kind: "moveFleet", polityId: player, fleetId: barca.id, toLon: sea.lon, toLat: sea.lat });
    expect(!mixed.ok && mixed.reason === "openSea", "mixed fleet refused offshore with openSea");
    const f = (sim.buildSnapshot(null).fleets ?? []).find((x) => x.id === barca.id)!;
    const boat = f.ships.find((s) => s.kind === "barcoRemo")!;
    const sp = send({ kind: "splitFleet", polityId: player, fleetId: barca.id, shipIds: [boat.id] });
    expect(sp.ok, "split the Barco a Remo off");
    const again = send({ kind: "moveFleet", polityId: player, fleetId: barca.id, toLon: sea.lon, toLat: sea.lat });
    expect(again.ok, "after the split the Barca sails offshore");
    done = true;
    break;
  }
}
expect(done, "found a coastal town with open sea nearby");
console.log(fails ? `COAST-ONLY ${fails} FAILED` : "COAST-ONLY ALL OK");
process.exit(fails ? 1 : 0);
