/**
 * Name-persistence probe: which polity names (short names) are alive at several dates, and are
 * repeated names the same polity (long-lived), the same lineage (heir/restoration) or a reuse?
 *   node --import ./scripts/sim/register.mjs scripts/sim/probeNames.ts [--seed A7F3] [--at 2000,1000,300]
 */
import { Simulation } from "../../src/game/sim/Simulation";
import type { PolityInfo } from "../../src/game/sim/types";
import { fsDataSource } from "./fsSource";

const args = process.argv.slice(2);
const arg = (n: string, d: string) => (args.indexOf(`--${n}`) >= 0 ? args[args.indexOf(`--${n}`) + 1] : d);
const sim = await Simulation.create({ seed: arg("seed", "A7F3"), source: fsDataSource() });
const now = () => performance.now();
const dates = String(arg("at", "2000,1000,300")).split(",").map(Number);
const seen = new Map<string, { year: number; p: PolityInfo; lineage: number }[]>();
for (const yAS of dates) {
  const day = (4000 - yAS) * 365;
  while (sim.day < day && !sim.ended) sim.advance(day, 1e9, now);
  const list = sim.society.polities().filter((p) => p.stage !== "band" && p.stage !== "tribe");
  console.log(`-- ${yAS} a.S.: ${list.length} chiefdoms+`);
  for (const p of list) {
    const k = p.shortName.toUpperCase();
    const arr = seen.get(k) ?? [];
    arr.push({ year: yAS, p: { ...p }, lineage: sim.society.lineageOf(p.id) });
    seen.set(k, arr);
  }
}
let same = 0;
let lineage = 0;
let reuse = 0;
for (const [k, arr] of seen) {
  const years = new Set(arr.map((a) => a.year));
  if (years.size < 2) continue;
  const ids = new Set(arr.map((a) => a.p.id));
  const lins = new Set(arr.map((a) => a.lineage));
  const kind = ids.size === 1 ? "SAME polity" : lins.size === 1 ? "same lineage (heir)" : "REUSE (different lineages)";
  if (ids.size === 1) same++;
  else if (lins.size === 1) lineage++;
  else reuse++;
  console.log(`  ${k.padEnd(14)} ${kind} · ${arr.map((a) => `${a.year}:#${a.p.id}/L${a.lineage} ${a.p.stage} "${a.p.name}"`).join(" · ")}`);
}
console.log(`\nrepeated names: same polity ${same} · same lineage ${lineage} · reuse ${reuse}`);
