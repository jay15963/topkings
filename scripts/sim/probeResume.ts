import { Simulation } from "../../src/game/sim/Simulation";
import { fsDataSource } from "./fsSource";
import { kmBetween } from "../../src/game/sim/society/dmath";
const now = () => performance.now();
const a = await Simulation.create({ seed: "A7F3", source: fsDataSource(), profile: false, bot: true } as never);
const st = a.staticInfo();
const cands = st.followCandidates;
const social = cands.find((c) => cands.filter((d) => d !== c && kmBetween(c.lon, c.lat, d.lon, d.lat) <= 600).length >= 3);
console.log(a.submitOrder({ seq: 1, order: { kind: "foundDynasty", polityId: social?.polityId || cands[0].polityId } }));
const adv = (s: Simulation, d: number) => { let g = 0; while (s.day < d && g++ < 1000) { s.advance(d, 1e9, now); if (s.halted) s.clearHalt(); } };
const D0 = Number(process.argv[2] ?? 36500); adv(a, D0);
const cp = a.checkpoint();
const b = await Simulation.create({ seed: "A7F3", source: fsDataSource(), profile: false, bot: true, restore: { ...cp, state: cp.state.slice(0), log: cp.log.slice(), versions: cp.versions.slice() } } as never);
const mods = (s: Simulation) => {
  const x = s as unknown as Record<string, { checksum(h?: number): number }>;
  return { fog: 0, ideas: x.ideas.checksum(0x811c9dc5) >>> 0, society: x.society.checksum(0x811c9dc5) >>> 0, war: x.war.checksum(0x811c9dc5) >>> 0, crown: x.crown.checksum(0x811c9dc5) >>> 0, faith: x.faith.checksum(0x811c9dc5) >>> 0, econ: (x.economy.checksum() >>> 0) };
};
{
  const inp = (s: Simulation) => {
    const x = s as unknown as { economy: { realmView(p: number): { strataPop: Float32Array; instr: number } | null; budgetLevel(p: number, k: string): number }; crown: { playerPolity: number; bot: boolean; realmDelegated: boolean } };
    const out: string[] = [];
    for (const p of s.society.polities()) { const r = x.economy.realmView(p.id); out.push(`${p.id}:${r?.strataPop[2]}:${r?.instr}:${x.economy.budgetLevel(p.id, "education")}:${s.ideas.points(p.id)}`); }
    out.push(`player ${x.crown.playerPolity} bot ${x.crown.bot} del ${x.crown.realmDelegated}`);
    return out;
  };
  const ia = inp(a), ib = inp(b);
  let n = 0;
  for (let i = 0; i < Math.max(ia.length, ib.length); i++) if (ia[i] !== ib[i] && n++ < 5) console.log("A", ia[i], "B", ib[i]);
  console.log("input diffs", n, ia.length, ib.length);
}
console.log("at restore", JSON.stringify(mods(a)) === JSON.stringify(mods(b)) ? "same" : JSON.stringify([mods(a), mods(b)]));
for (let d = D0 + 1; d <= D0 + 800; d++) {
  adv(a, d);
  adv(b, d);
  const ma = mods(a), mb = mods(b);
  const diff = Object.keys(ma).filter((k) => ma[k as keyof typeof ma] !== mb[k as keyof typeof mb]);
  if (diff.length) {
    console.log("first diff day", d, "doy", d % 365, diff.join(","));
    break;
  }
}
console.log("done");
