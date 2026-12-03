/**
 * Guerreiros da Tribo probe: a band/tribe player queues the unit at its camp (mobile) and later at a
 * fixed Aldeia (stage 1); the unit must muster within ~15 days.
 *   node --import ./scripts/sim/register.mjs scripts/sim/probeGuerreiros.ts [--years 120]
 */
import { Simulation } from "../../src/game/sim/Simulation";
import type { Order } from "../../src/game/sim/types";
import { fsDataSource } from "./fsSource";

const args = process.argv.slice(2);
const years = Number(args[args.indexOf("--years") + 1] || 120);
const sim = await Simulation.create({ seed: "A7F3", source: fsDataSource(), bot: false });
let seq = 1;
const send = (order: Order) => {
  const r = sim.submitOrder({ seq: seq++, order });
  console.log(`  ${order.kind} ${"unitKind" in order ? order.unitKind : ""} → ${r.ok ? "ok" : r.reason}`);
  return r;
};
const go = (days: number) => {
  const to = sim.day + days;
  while (sim.day < to) {
    sim.advance(to, 1e9, () => performance.now());
    if (sim.halted) sim.clearHalt();
  }
};
const cand = sim.staticInfo().followCandidates[0];
send({ kind: "foundDynasty", polityId: cand.polityId });
go(5);
type St = { id: number; alive: boolean; stage: number; pop: number; name: string; mobile?: boolean };
const eng = (sim as unknown as { war: { engine: { bridge: { raw(sid: number): St & { polity: number } | null; polityList(): { id: number; settlements: St[] }[] }; econOf(p: number): { riqueza: number; mao: number } } } }).war.engine;
const player = () => (sim as unknown as { crown: { playerPolity: number } }).crown.playerPolity;
const mineArmies = () => (sim.buildSnapshot(null).armies ?? []).filter((a) => a.polityId === player());
const tryAt = (label: string, pick: (s: St) => boolean): void => {
  const p = player();
  const towns = eng.bridge.polityList().find((x) => x.id === p)?.settlements.filter((s) => s.alive && pick(s)) ?? [];
  const t = towns.sort((a, b) => b.pop - a.pop)[0];
  if (!t) {
    console.log(`${label}: no settlement (player ${p}) ${JSON.stringify(eng.bridge.polityList().find((x) => x.id === p)?.settlements.map((s) => [s.stage, s.mobile]))}`);
    return;
  }
  const raw = eng.bridge.raw(t.id);
  const ec = eng.econOf(p);
  ec.riqueza = Math.max(ec.riqueza, 50);
  ec.mao = Math.max(ec.mao, 500);
  console.log(`${label}: day ${sim.day} player ${p} ${t.name} sid ${t.id} stage ${t.stage} mobile ${raw?.mobile} pop ${Math.round(t.pop)} armies ${mineArmies().length}`);
  const before = mineArmies().length;
  const r = send({ kind: "buildUnit", polityId: p, settlementId: t.id, unitKind: "guerreiros" });
  if (!r.ok) return;
  console.log(`  builds ${JSON.stringify(sim.buildSnapshot(null).unitBuilds)}`);
  for (let d = 1; d <= 20; d++) {
    go(1);
    const snap = sim.buildSnapshot(null);
    const n = (snap.armies ?? []).filter((a) => a.polityId === player()).length;
    if (!snap.unitBuilds?.length || n > before) {
      console.log(`  day +${d}: builds ${JSON.stringify(snap.unitBuilds)} armies ${n} supply ${JSON.stringify(snap.unitSupply)}`);
      for (const a of mineArmies()) console.log(`    army ${a.id} ${a.kind} ${a.name} men ${a.men} units ${JSON.stringify(a.units?.map((u) => u.kind))}`);
      return;
    }
  }
  console.log(`  FAIL: still queued after 20 d ${JSON.stringify(sim.buildSnapshot(null).unitBuilds)} day ${sim.day}`);
};
tryAt("camp", () => true);
let y = 0;
while (y < years && !eng.bridge.polityList().find((x) => x.id === player())?.settlements.some((s) => s.alive && s.stage === 1 && !eng.bridge.raw(s.id)?.mobile)) {
  go(365);
  y++;
}
tryAt("aldeia", (s) => s.stage === 1 && !eng.bridge.raw(s.id)?.mobile);
