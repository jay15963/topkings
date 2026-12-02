/**
 * M5 sim-diplo probe: runs the bot for N years and prints alliances, calls to arms, decision events,
 * the ranking and a few player diplomacy orders.
 *   node --import ./scripts/sim/register.mjs scripts/sim/probeDiplo.ts [years]
 */
import { Simulation } from "../../src/game/sim/Simulation";
import { fsDataSource } from "./fsSource";

const years = Number(process.argv[2] ?? 200);
const now = () => performance.now();

async function main(): Promise<void> {
  const sim = await Simulation.create({ seed: "A7F3", source: fsDataSource(), bot: true });
  const st = sim.staticInfo();
  const p0 = st.followCandidates[3]?.polityId ?? st.followCandidates[0].polityId;
  console.log("foundDynasty", sim.submitOrder({ seq: 1, order: { kind: "foundDynasty", polityId: p0 } }));
  sim.setFollow(p0);
  const rl = sim.crown.relations;
  const orig = rl.monthly.bind(rl);
  let relMs = 0;
  let relN = 0;
  let relMax = 0;
  rl.monthly = (d: number) => {
    const t = now();
    orig(d);
    const dt = now() - t;
    relMs += dt;
    relN++;
    if (dt > relMax) relMax = dt;
  };
  let halts = 0;
  let seq = 10;
  const events = new Map<string, number>();
  let lastEv = 0;
  const end = years * 365;
  while (sim.day < end && !sim.ended) {
    sim.advance(Math.min(end, sim.day + 30), 1e9, now);
    if (sim.halted) {
      halts++;
      sim.clearHalt();
    }
    const pe = sim.crown.pendingEvent(sim.day);
    if (pe && pe.id !== lastEv) {
      lastEv = pe.id;
      events.set(pe.key, (events.get(pe.key) ?? 0) + 1);
      if (events.get(pe.key) === 1) console.log(`  event day ${sim.day}: ${pe.title} — ${pe.text.slice(0, 90)}… [${pe.choices.map((c) => `${c.label}: ${c.effects.join(", ")}`).join(" | ")}]`);
    }
  }
  const rel = sim.crown.relations;
  let alliances = 0;
  let ob = 0;
  let ms = 0;
  for (const m of rel.treaties.values()) {
    if (m & 4) alliances++;
    if (m & 2) ob++;
    if (m & 1) ms++;
  }
  console.log(`years ${years} · halts ${halts} · stored relations ${rel.rel.size} · alliances ${alliances} · open borders ${ob} · map shares ${ms} · envoys ${rel.envoys.length}`);
  console.log(`relations.monthly: mean ${(relMs / Math.max(1, relN)).toFixed(3)} ms, max ${relMax.toFixed(2)} ms over ${relN} months`);
  console.log("ally calls", JSON.stringify(sim.crown.stats().allyCalls ?? {}), "· events", JSON.stringify([...events]));
  const wars = sim.crown.wars().filter((w) => w.attackers.length + w.defenders.length > 2);
  console.log(`coalition wars now: ${wars.length}`, wars.slice(0, 3).map((w) => `${w.name} [${w.attackers}] vs [${w.defenders}]`));
  const p = sim.crown.playerPolity;
  const rv = sim.crown.rankingView(p, sim.day);
  console.log("top 5", rv.ranking.slice(0, 5).map((e) => `${e.rank}. #${e.id} ${e.score} ${e.tier}`).join(" · "), "· me", rv.myRank && `${rv.myRank.rank} ${rv.myRank.tier}`);
  const dv = sim.crown.diploView(sim.day);
  console.log(`diplo view: ${dv?.realms.length} realms, allies ${dv?.allies}`);
  if (dv && p) {
    const best = dv.realms.filter((r) => !r.atWar).sort((a, b) => b.rel - a.rel)[0];
    if (best) {
      console.log("best friend", JSON.stringify(best));
      console.log("improveRelations", sim.submitOrder({ seq: ++seq, order: { kind: "improveRelations", polityId: p, targetId: best.id } }));
      console.log("proposePact mapShare", sim.submitOrder({ seq: ++seq, order: { kind: "proposePact", polityId: p, targetId: best.id, treaty: "mapShare" } }));
      console.log("proposePact alliance", sim.submitOrder({ seq: ++seq, order: { kind: "proposePact", polityId: p, targetId: best.id, treaty: "alliance" } }));
    }
  }
}
void main();
