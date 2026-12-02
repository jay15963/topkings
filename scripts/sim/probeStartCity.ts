/** Day-0 city list of a freshly founded player realm (CityCard needs it). */
import { Simulation } from "../../src/game/sim/Simulation";
import type { Order } from "../../src/game/sim/types";
import { fsDataSource } from "./fsSource";
const sim = await Simulation.create({ seed: "B51C", source: fsDataSource() });
const st = sim.staticInfo();
const br0 = (sim as unknown as { war: { engine: { bridge: { polityList(): { id: number; settlements: { mobile?: boolean; stage: number }[] }[] } } } }).war.engine.bridge;
const settled = new Set(br0.polityList().filter((p) => p.settlements.some((s) => !s.mobile && s.stage >= 1)).map((p) => p.id));
const pl0 = (sim as unknown as { war: { engine: { bridge: { polityList(): { id: number; settlements: { lon: number; lat: number; alive: boolean }[] }[] } } } }).war.engine.bridge.polityList();
const kmTo = (a: { lon: number; lat: number }, b: { lon: number; lat: number }) => Math.hypot((a.lon - b.lon) * 111 * Math.cos((a.lat * Math.PI) / 180), (a.lat - b.lat) * 111);
const closest = (id: number) => {
  const me = pl0.find((p) => p.id === id)?.settlements[0];
  if (!me) return 1e9;
  let best = 1e9;
  for (const p of pl0) if (p.id !== id) for (const x of p.settlements) if (x.alive) best = Math.min(best, kmTo(me, x));
  return best;
};
void settled;
const pid = st.followCandidates.map((c) => c.polityId).sort((a, b) => closest(a) - closest(b))[0];
console.log("closest other people", Math.round(closest(pid)), "km");
console.log("candidates", st.followCandidates.length, "settled", st.followCandidates.filter((c) => settled.has(c.polityId)).length);
console.log("candidate", pid, sim.submitOrder({ seq: 1, order: { kind: "foundDynasty", polityId: pid } as Order }));
const show = (tag: string) => {
  const s = sim.buildSnapshot(null) as unknown as { econ?: { polityId: number; cities: unknown[] | null } | null; economy?: unknown };
  const e = (s as unknown as { economy?: { polityId: number; cities: { settlementId: number }[] | null } }).economy;
  console.log(tag, "day", sim.day, "econ", e ? `pid ${e.polityId} cities ${e.cities === null ? "null" : e.cities.length}` : Object.keys(s).filter((k) => /econ/i.test(k)));
};
const kn = () => (sim as unknown as { knowledge: { known(p: number): number[] } }).knowledge.known(pid).length;
console.log("known before", kn());
console.log("nameHouse", sim.submitOrder({ seq: 2, order: { kind: "nameHouse", polityId: pid, index: 0 } as Order }));
show("t0");
console.log("known after start", kn());
show("t0b");
sim.advance(sim.day + 3, 1e9, () => performance.now());
show("d3");
sim.advance(sim.day + 12, 1e9, () => performance.now());
show("d15");
const br = (sim as unknown as { war: { engine: { bridge: { polityList(): { id: number; settlements: { id: number; stage: number; mobile?: boolean; alive: boolean; name: string }[] }[] } } } }).war.engine.bridge;
const me = br.polityList().find((p) => p.id === pid);
console.log("settlements", JSON.stringify(me?.settlements.map((s) => ({ id: s.id, stage: s.stage, mobile: s.mobile, alive: s.alive, name: s.name }))));
sim.advance(sim.day + 30, 1e9, () => performance.now());
show("d45");
console.log("known d45", kn());
{
  const all = (sim as unknown as { war: { engine: { bridge: { polityList(): { id: number; settlements: { cell: number; lon: number; lat: number; mobile?: boolean; alive: boolean }[] }[] } } } }).war.engine.bridge.polityList();
  const me = all.find((p) => p.id === pid)!.settlements[0];
  const near = all.filter((p) => p.id !== pid).flatMap((p) => p.settlements.filter((s) => s.alive).map((s) => ({ p: p.id, km: Math.hypot((s.lon - me.lon) * 111 * Math.cos((me.lat * Math.PI) / 180), (s.lat - me.lat) * 111), mobile: s.mobile }))).sort((a, b) => a.km - b.km).slice(0, 5);
  const owner = (sim as unknown as { field: { owner: Uint16Array } }).field?.owner;
  let mine = 0;
  if (owner) for (let i = 0; i < owner.length; i++) if (owner[i] === pid) mine++;
  console.log("nearest", JSON.stringify(near.map((n) => [n.p, Math.round(n.km), n.mobile])), "player cells", mine);
}
