/**
 * Closed-border routing probe: a player host aimed past a foreign realm must detour or be refused,
 * never cross it.  node --import ./scripts/sim/register.mjs scripts/sim/probeBorderRoute.ts --years 150
 */
import { Simulation } from "../../src/game/sim/Simulation";
import type { Order } from "../../src/game/sim/types";
import { simCellOf } from "../../src/game/sim/types";
import { fsDataSource } from "./fsSource";

const args = process.argv.slice(2);
const years = Number(args[args.indexOf("--years") + 1] || 150);
const sim = await Simulation.create({ seed: "A7F3", source: fsDataSource(), bot: true });
sim.submitOrder({ seq: 1, order: { kind: "foundDynasty", polityId: 6 } as Order });
const to = years * 365;
while (sim.day < to) {
  sim.advance(to, 1e9, () => performance.now());
  if (sim.halted) sim.clearHalt();
}
type E = {
  slotOf: Map<number, number>;
  S: { id: Int32Array; polity: Int32Array; lon: Float64Array; lat: Float64Array; men: Float64Array };
  bridge: { polityList(): { id: number; capital?: { lon: number; lat: number } | null; settlements: { lon: number; lat: number; alive: boolean }[] }[] };
  ctx: { field: { owner: Uint16Array } };
  plan(q: { armyId: number; toLon: number; toLat: number }, day: number): { ok: boolean; reason?: string; points: [number, number][] };
  hostile(a: number, b: number): boolean;
  unitHooks: { canEnter(a: number, b: number): boolean };
};
const eng = (sim as unknown as { war: { engine: E } }).war.engine;
const owner = eng.ctx.field.owner;
let tried = 0;
let ok = 0;
let refused = 0;
let crossed = 0;
const pols = eng.bridge.polityList();
for (const [id, s] of eng.slotOf) {
  if (tried >= 40) break;
  if (!(eng.S.men[s] > 0)) continue;
  const p = eng.S.polity[s];
  for (const q of pols) {
    if (q.id === p || tried >= 40) continue;
    if (eng.hostile(p, q.id) || eng.unitHooks.canEnter(p, q.id)) continue;
    const c = q.settlements.find((x) => x.alive);
    if (!c) continue;
    const dl = c.lon - eng.S.lon[s];
    const dt = c.lat - eng.S.lat[s];
    if (Math.hypot(dl, dt) > 6 || Math.hypot(dl, dt) < 0.5) continue;
    const tLon = c.lon + dl * 0.8;
    const tLat = c.lat + dt * 0.8;
    const o = owner[simCellOf(tLon, tLat)];
    if (o && o !== p && !eng.hostile(p, o) && !eng.unitHooks.canEnter(p, o)) continue; // destination itself closed
    tried++;
    const r = eng.plan({ armyId: id, toLon: tLon, toLat: tLat }, sim.day);
    if (!r.ok) {
      refused++;
      continue;
    }
    ok++;
    const ll = r.points as unknown as [number, number][];
    let badN = 0;
    let total = 0;
    for (let i = 1; i < ll.length; i++)
      for (let k = 1; k < 20; k++) {
        const lo = ll[i - 1][0] + ((ll[i][0] - ll[i - 1][0]) * k) / 20;
        const la = ll[i - 1][1] + ((ll[i][1] - ll[i - 1][1]) * k) / 20;
        const w = owner[simCellOf(lo, la)];
        total++;
        if (w && w !== p && !eng.hostile(p, w) && !eng.unitHooks.canEnter(p, w)) badN++;
      }
    const startClosed = (() => { const w = owner[simCellOf(eng.S.lon[s], eng.S.lat[s])]; return !!w && w !== p && !eng.hostile(p, w) && !eng.unitHooks.canEnter(p, w); })();
    // 1–2 samples = the smoothed line grazing the border edge (or the last hop to the exact click); 3+ = a real crossing.
    if (badN >= 3) {
      crossed++;
      console.log(`  crossing: ${badN}/${total} samples, ${ll.length} points, start in closed land ${startClosed}`);
    }
  }
}
console.log(`tried ${tried} planned ${ok} refused ${refused} crossing-closed ${crossed}`);
console.log(crossed ? "BORDER-ROUTE FAILED" : "BORDER-ROUTE OK");
