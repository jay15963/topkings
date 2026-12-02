/**
 * Synthetic self-test of the Ideas module (no society): determinism, diffusion, codec round trip.
 * Run: node src/game/sim/ideas/selftest.ts
 */
import { BufferReader, BufferWriter } from "../save/codec";
import { createIdeas, IDEAS, ideaNames, type IdeaSettlement } from "./index";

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
  };
  let ideas = createIdeas(deps);
  let events = 0;
  for (let y = 0; y < years; y++) {
    if (y === splitAt) {
      const w = new BufferWriter();
      ideas.codec.save(w);
      ideas = createIdeas(deps);
      ideas.codec.load(new BufferReader(w.finish()));
    }
    ideas.yearly(y * 365);
    events += ideas.drainEvents().length;
  }
  return { h: ideas.checksum(0x811c9dc5) >>> 0, ideas, events };
}
const t0 = performance.now();
const a = run(1200);
const ms = performance.now() - t0;
const b = run(1200, 600);
console.log("checksum", a.h.toString(16), "resumed", b.h.toString(16), a.h === b.h ? "MATCH" : "MISMATCH", `${ms.toFixed(0)} ms`);
console.log("events", a.events);
for (const p of [1, 7, 12, 30]) console.log("realm", p, "lean", a.ideas.lean(p), "adopted:", ideaNames(a.ideas.adopted(p)).join(", "));
const snap = a.ideas.snapshot(7);
console.log("fronts", (snap.fronts?.length ?? 0) / 4, "firstBy", snap.firstBy.filter(Boolean).length, "/", IDEAS.length, "maosNuas", snap.realm?.maosNuas, "effects", JSON.stringify(snap.realm?.effects));
