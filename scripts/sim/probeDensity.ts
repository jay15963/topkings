/**
 * Old World cluster probe (GDD §4 "Aglomerado do Velho Mundo"): alive polities by stage per region box.
 *   node --import ./scripts/sim/register.mjs scripts/sim/probeDensity.ts [--seed A7F3] [--at 3000,2000,1000,300]
 * Polities are placed by their capital (or first settlement). Also prints the largest realm per box.
 */
import { Simulation } from "../../src/game/sim/Simulation";
import { POLITY_STAGES } from "../../src/game/sim/types";
import { fsDataSource } from "./fsSource";

const args = process.argv.slice(2);
const arg = (n: string, d: string) => (args.indexOf(`--${n}`) >= 0 ? args[args.indexOf(`--${n}`) + 1] : d);
const t0 = performance.now();
const sim = await Simulation.create({ seed: arg("seed", "A7F3"), source: fsDataSource() });
const boxes: [string, number, number, number, number][] = [
  ["Europe", -11, 40, 35, 71],
  ["MiddleEast", 25, 63, 12, 42],
  ["NAfrica+Nile", -17, 35, 15, 37],
  ["India", 63, 93, 5, 37],
  ["China", 97, 125, 18, 45],
];
interface PolLike {
  id: number;
  died: number;
  stage: string;
  name: string;
  capital: { lon: number; lat: number } | null;
  settlements: { lon: number; lat: number }[];
}
const now = () => performance.now();
let dayMs = 0;
// Turnover (--turnover): share of the Old World cluster's crowns at the previous checkpoint still alive now.
const CLUSTER = new Set(["Europe", "MiddleEast", "NAfrica+Nile"]);
let prevIds: Set<number> | null = null;
let prevAt = 0;
for (const yAS of String(arg("at", "3000,2000,1000,300")).split(",").map(Number)) {
  const target = Math.round((4000 - yAS) * 365.25);
  const a = now();
  while (sim.day < target) sim.advance(Math.min(target, sim.day + 365), 1e9, now);
  dayMs += now() - a;
  const alive = (sim.society as unknown as { engine: { alive: PolLike[] } }).engine.alive;
  const rows = new Map<string, number[]>();
  const big = new Map<string, [number, string]>();
  const names = new Map<string, string[]>();
  for (const b of [...boxes.map((x) => x[0]), "Rest"]) rows.set(b, POLITY_STAGES.map(() => 0));
  const ids = new Set<number>();
  for (const p of alive) {
    const at = p.capital ?? p.settlements[0];
    if (!at || p.died) continue;
    let box = "Rest";
    for (const [n, lo0, lo1, la0, la1] of boxes)
      if (at.lon >= lo0 && at.lon <= lo1 && at.lat >= la0 && at.lat <= la1) {
        box = n;
        break;
      }
    rows.get(box)![POLITY_STAGES.indexOf(p.stage as never)]++;
    if (CLUSTER.has(box) && p.stage !== "band") ids.add(p.id);
    const n = p.settlements.length;
    if (n > (big.get(box)?.[0] ?? 0)) big.set(box, [n, p.name]);
    if (p.stage !== "band") (names.get(box) ?? names.set(box, []).get(box)!).push(p.name);
  }
  const eng = (sim.society as unknown as { engine: { density: Float32Array } }).engine;
  let denseN = 0;
  for (const p of alive) {
    const at = p.capital ?? p.settlements[0];
    if (at && !p.died && eng.density[(at as unknown as { cell: number }).cell] >= 0.45) denseN++;
  }
  console.log(`-- ${yAS} a.S. (day ${sim.day}) alive ${alive.length} (dense class ${denseN})  [${POLITY_STAGES.join("/")}]`);
  let combined = 0;
  for (const [b, r] of rows) {
    const nonBand = r.slice(1).reduce((x, y) => x + y, 0);
    if (b === "Europe" || b === "MiddleEast" || b === "NAfrica+Nile") combined += nonBand;
    const bg = big.get(b);
    console.log(`  ${b.padEnd(13)} ${r.map((v) => String(v).padStart(3)).join(" ")}  non-band ${String(nonBand).padStart(3)}  biggest ${bg ? `${bg[1]} (${bg[0]} setl)` : "-"}`);
  }
  console.log(`  Europe+ME+NAfrica non-band: ${combined}`);
  if (prevIds) {
    let kept = 0;
    for (const id of prevIds) if (ids.has(id)) kept++;
    console.log(`  turnover: ${kept}/${prevIds.size} cluster crowns of ${prevAt} a.S. still alive (${((100 * kept) / Math.max(1, prevIds.size)).toFixed(0)}%)`);
  }
  prevIds = ids;
  prevAt = yAS;
  if (args.includes("--names")) for (const [b, l] of names) console.log(`  ${b}: ${l.join(", ")}`);
}
const days = sim.day;
console.log(`avg ${(dayMs / Math.max(1, days)).toFixed(3)} ms/day · wall ${((performance.now() - t0) / 1000).toFixed(0)} s`);
