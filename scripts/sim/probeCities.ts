/**
 * Urban growth probe: settlement stage counts and the biggest cities at a few dates.
 *   node --import ./scripts/sim/register.mjs scripts/sim/probeCities.ts [--seed A7F3] [--at 3000,2000,1000,700,300]
 */
import { Simulation } from "../../src/game/sim/Simulation";
import { fsDataSource } from "./fsSource";

const args = process.argv.slice(2);
const arg = (n: string, d: string) => (args.indexOf(`--${n}`) >= 0 ? args[args.indexOf(`--${n}`) + 1] : d);
const ats = arg("at", "3000,2000,1000,700,300").split(",").map(Number);
const now = () => performance.now();
const sim = await Simulation.create({ seed: arg("seed", "A7F3"), source: fsDataSource() });
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const soc = (sim.society as any).engine;
const g = sim.grid;
for (const at of ats) {
  const day = (4000 - at) * 365 + 100;
  while (sim.day < day) sim.advance(Math.min(day, sim.day + 365), 1e9, now);
  const stages = [0, 0, 0, 0, 0];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const live = soc.setl.filter((s: any) => s.alive);
  for (const s of live) stages[s.stage]++;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  live.sort((a: any, b: any) => b.pop - a.pop);
  console.log(`\n== ${at} a.S. stages ${stages.join("/")}`);
  for (const s of live.slice(0, 12)) {
    const p = soc.pol.get(s.polity);
    const tag = (p?.capital === s ? "CAP" : "   ") + (g.coastKm[s.cell] < 40 ? " coast" : "      ") + (g.river[s.cell] >= 4 ? ` river${g.river[s.cell]}` : "       ");
    console.log(
      `${String(Math.round(s.pop)).padStart(6)} cap ${String(Math.round(s.cap)).padStart(6)} st${s.stage} f3 ${soc.food3[s.cell].toFixed(2)} ${tag} ${p?.stage ?? "-"}/${p?.settlements.length ?? 0} ${s.name} (${s.lon.toFixed(1)},${s.lat.toFixed(1)})`,
    );
  }
}
