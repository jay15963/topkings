/**
 * Land hosts never route over the sea (GDD §6c "Mar só de navio"): plans from every host to points
 * 1–6° away; no planned route may cross sea cells, and destinations at sea / overseas are refused.
 *   node --import ./scripts/sim/register.mjs scripts/sim/probeNoLandSea.ts --years 120
 */
import { Simulation } from "../../src/game/sim/Simulation";
import type { Order } from "../../src/game/sim/types";
import { simCellOf } from "../../src/game/sim/types";
import { fsDataSource } from "./fsSource";

const args = process.argv.slice(2);
const years = Number(args[args.indexOf("--years") + 1] || 120);
const sim = await Simulation.create({ seed: "A7F3", source: fsDataSource(), bot: true });
sim.submitOrder({ seq: 1, order: { kind: "foundDynasty", polityId: 6 } as Order });
const to = years * 365;
while (sim.day < to) {
  sim.advance(to, 1e9, () => performance.now());
  if (sim.halted) sim.clearHalt();
}
type E = {
  slotOf: Map<number, number>;
  S: { lon: Float64Array; lat: Float64Array; men: Float64Array };
  ctx: { world: { grid: { land: Uint8Array } } };
  plan(q: { armyId: number; toLon: number; toLat: number }, day: number): { ok: boolean; reason?: string; points: [number, number][] };
};
const eng = (sim as unknown as { war: { engine: E } }).war.engine;
const land = eng.ctx.world.grid.land;
let tried = 0, ok = 0, refused = 0, wet = 0;
for (const [id, s] of eng.slotOf) {
  if (tried >= 120) break;
  if (!(eng.S.men[s] > 0)) continue;
  for (let a = 0; a < 360 && tried < 120; a += 45) {
    const r0 = 1 + (a % 5);
    const tLon = eng.S.lon[s] + r0 * Math.cos((a * Math.PI) / 180);
    const tLat = eng.S.lat[s] + r0 * Math.sin((a * Math.PI) / 180);
    tried++;
    const r = eng.plan({ armyId: id, toLon: tLon, toLat: tLat }, sim.day);
    if (!r.ok) { refused++; continue; }
    ok++;
    const pts = r.points;
    let n = 0;
    for (let i = 1; i < pts.length; i++) {
      const [x0, y0] = pts[i - 1], [x1, y1] = pts[i];
      const steps = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) / 0.03));
      for (let k = 0; k <= steps; k++) if (land[simCellOf(x0 + ((x1 - x0) * k) / steps, y0 + ((y1 - y0) * k) / steps)] === 0) n++;
    }
    if (n >= 3) { wet++; console.log(`  wet route army ${id} → ${tLon.toFixed(2)},${tLat.toFixed(2)} samples ${n}`); }
  }
}
console.log(`tried ${tried} planned ${ok} refused ${refused} over-sea ${wet}`);
console.log(wet ? "NO-LAND-SEA FAILED" : "NO-LAND-SEA OK");
process.exit(wet ? 1 : 0);
