// Integration probe (M5): which war-state field differs after a checkpoint resume.
import { Simulation } from "../../src/game/sim/Simulation";
import { fsDataSource } from "./fsSource";
const now = () => performance.now();
const D0 = Number(process.argv[2] ?? 73000);
const a = await Simulation.create({ seed: "A7F3", source: fsDataSource(), profile: false, bot: true } as never);
const st = a.staticInfo();
a.submitOrder({ seq: 1, order: { kind: "foundDynasty", polityId: st.followCandidates[0].polityId } } as never);
const adv = (s: Simulation, d: number) => { let g = 0; while (s.day < d && g++ < 1000) { s.advance(d, 1e9, now); if (s.halted) s.clearHalt(); } };
adv(a, D0);
const cp = a.checkpoint();
const b = await Simulation.create({ seed: "A7F3", source: fsDataSource(), profile: false, bot: true, restore: { ...cp, state: cp.state.slice(0), log: cp.log.slice(), versions: cp.versions.slice() } } as never);
function h(v: unknown, d = 0): string {
  if (d > 6) return "?";
  if (v === null || v === undefined) return String(v);
  if (typeof v === "number") return Number.isFinite(v) ? v.toFixed(6) : String(v);
  if (typeof v !== "object") return String(v);
  if (ArrayBuffer.isView(v)) { let s = 0; const a = v as unknown as ArrayLike<number>; for (let i = 0; i < a.length; i++) s = (Math.imul(s, 31) + Math.round((a[i] || 0) * 1000)) | 0; return "T" + s; }
  if (v instanceof Map) return "M" + [...v.entries()].map(([k, x]) => k + ":" + h(x, d + 1)).join(",");
  if (v instanceof Set) return "S" + [...v].join(",");
  if (Array.isArray(v)) return "[" + v.map((x) => h(x, d + 1)).join(",") + "]";
  return "{" + Object.keys(v).sort().map((k) => k + "=" + h((v as Record<string, unknown>)[k], d + 1)).join(";") + "}";
}
const S = (s: Simulation) => ((s as unknown as { war: { engine: { S: Record<string, unknown> } } }).war.engine.S);
const diffKeys = () => { const x = S(a), y = S(b); return Object.keys(x).filter((k) => k !== "pathCache" && k !== "occ" && h(x[k]) !== h(y[k])); };
console.log("at restore diff keys:", diffKeys().join(","));
for (let d = D0 + 1; d <= D0 + 60; d++) { adv(a, d); adv(b, d); const k = diffKeys(); if (k.length) { console.log("day", d, "diff:", k.join(",")); break; } }
{
  const x = S(a).econ as Map<number, Record<string, unknown>>, y = S(b).econ as Map<number, Record<string, unknown>>;
  let n = 0;
  for (const [k, v] of x) { const w = y.get(k); if (h(v) !== h(w) && n++ < 3) { const ks = Object.keys(v).filter((f) => h(v[f]) !== h(w?.[f])); console.log("polity", k, ks.map((f) => `${f}: ${h(v[f])} vs ${h(w?.[f])}`).join(" | ")); } }
  const ea = (a as unknown as { economy: { budgetLevel(p: number, s: string): number } }).economy;
  console.log("player", (a as unknown as { crown: { playerPolity: number } }).crown.playerPolity);
}
