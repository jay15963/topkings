/**
 * Synthetic self-test of the Ideas module (no society): determinism, research tree, diffusion bonus,
 * research order, unit unlocks, codec round trip.
 * Run: node src/game/sim/ideas/selftest.ts
 */
import { BufferReader, BufferWriter } from "../save/codec";
import { createIdeas, IDEAS, IDEA_COST, ideaNames, UNIT_UNLOCKS, type IdeaSettlement } from "./index";

const MONTHS = [0, 30, 60, 91, 122, 152, 183, 213, 243, 274, 304, 334];
const PLAYER = 7;

function world() {
  const list: IdeaSettlement[] = [];
  let id = 1;
  for (let p = 1; p <= 40; p++) {
    const lon = -10 + (p % 8) * 4;
    const lat = 15 + Math.floor(p / 8) * 3;
    for (let k = 0; k < 8; k++) list.push({ id: id++, cell: id, lon: lon + k * 0.6, lat: lat + (k % 3) * 0.7, pop: 800 + k * 300, cap: 3000, polity: p });
  }
  return list;
}
function run(years: number, splitAt = -1) {
  const list = world();
  const deps = {
    seed: 12345,
    forEachSettlement: (fn: (s: IdeaSettlement) => void) => list.forEach(fn),
    stageOf: (p: number) => (["tribe", "chiefdom", "kingdom", "empire"] as const)[p % 4],
    lume: (p: number) => (p % 3) * 30,
    addLoyalty: () => {},
    addPop: (id: number, d: number) => {
      const s = list.find((x) => x.id === id)! as { pop: number; cap: number };
      s.pop = Math.min(s.cap, s.pop + d);
    },
    letrados: (p: number) => 100 + p * 20,
    instrucao: (p: number) => (p % 5) * 0.1,
    education: (p: number) => (p === PLAYER ? 0.9 : 0.6),
    isPlayer: (p: number) => p === PLAYER,
  };
  let ideas = createIdeas(deps);
  let events = 0;
  let rejects = 0;
  for (let y = 0; y < years; y++) {
    if (y === splitAt) {
      const w = new BufferWriter();
      ideas.codec.save(w);
      ideas = createIdeas(deps);
      ideas.codec.load(new BufferReader(w.finish()));
    }
    for (const m of MONTHS) {
      const day = y * 365 + m;
      // the "player": every month research the cheapest available Idea (order path; queue one more)
      const rs = ideas.snapshot(PLAYER).research!;
      if (rs.current < 0 && rs.available.length) {
        const pick = rs.available.slice().sort((a, b) => IDEA_COST[a] - IDEA_COST[b] || a - b)[0];
        if (ideas.applyOrder({ kind: "research", polityId: PLAYER, idea: pick })) rejects++;
        const after = ideas.snapshot(PLAYER).research!;
        const nxt = after.available.find((i) => i !== pick);
        if (nxt !== undefined && ideas.applyOrder({ kind: "research", polityId: PLAYER, idea: nxt, queue: true })) rejects++;
      }
      ideas.monthly(day);
      events += ideas.drainEvents().length;
    }
  }
  return { h: ideas.checksum(0x811c9dc5) >>> 0, ideas, events, rejects };
}
let fail = 0;
const check = (ok: boolean, msg: string) => {
  if (!ok) {
    fail++;
    console.log("FAIL", msg);
  }
};
const t0 = performance.now();
const a = run(150);
const ms = performance.now() - t0;
const b = run(150, 75);
console.log("checksum", a.h.toString(16), "resumed", b.h.toString(16), a.h === b.h ? "MATCH" : "MISMATCH", `${ms.toFixed(0)} ms`);
check(a.h === b.h, "resume checksum");
console.log("events", a.events, "player rejects", a.rejects);
check(a.rejects === 0, "player orders accepted");
for (const p of [1, PLAYER, 12, 30]) console.log("realm", p, "pts/mo", a.ideas.points(p), "lean", a.ideas.lean(p), "known:", ideaNames(a.ideas.known(p)).join(", "));
const snap = a.ideas.snapshot(PLAYER);
const r = snap.research!;
console.log("fronts", (snap.fronts?.length ?? 0) / 4, "firstBy", snap.firstBy.filter(Boolean).length, "/", IDEAS.length, "effects", JSON.stringify(snap.realm?.effects));
console.log("research", JSON.stringify({ current: r.current, next: r.next, progress: r.progress, cost: r.cost, perMonth: r.perMonth, known: r.known.length, available: r.available, spread: r.spreadBonus, blocked: r.blocked }));
check(r.known.length >= 6, "player researched a few Ideas in 150 years");
check(Object.values(r.spreadBonus).every((v) => v > 0 && v <= 0.75), "spread bonus ≤ 75%");
check(a.ideas.known(1) !== 0, "AI researches by itself");
// invalid orders
check(a.ideas.applyOrder({ kind: "research", polityId: PLAYER, idea: 99 }) === "invalid", "out of range rejected");
if (r.known.length) check(a.ideas.applyOrder({ kind: "research", polityId: PLAYER, idea: r.known[0] }) === "invalid", "known rejected");
// unit unlocks follow the known mask
for (const u of UNIT_UNLOCKS) check(a.ideas.unitUnlocked(PLAYER, u.kind) === r.known.includes(u.idea), `unit ${u.kind}`);
check(a.ideas.unitUnlocked(PLAYER, "lanceiros"), "base units always");
console.log("units", UNIT_UNLOCKS.map((u) => `${u.kind}:${a.ideas.unitUnlocked(PLAYER, u.kind) ? "sim" : "não"}`).join(" "));
console.log(fail ? `${fail} FAILED` : "ALL OK");
if (fail) process.exitCode = 1;
