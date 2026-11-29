/**
 * sim-society tuning report (owner: sim-society). Runs the real Simulation headless and prints what
 * the society did: stages, births, cities, Numes, Lume, the biggest polities and a sample of the
 * Chronicle. Node-only.
 *
 *   node --import ./scripts/sim/register.mjs scripts/sim/society-report.ts --seed A7F3 --years 4000 [--every 250] [--events 2]
 */
import { Simulation } from "../../src/game/sim/Simulation";
import { CIV_BIRTH_KINDS, POLITY_STAGES, SILENCE_DAY, type ChronicleEvent } from "../../src/game/sim/types";
import type { SocietyEngine } from "../../src/game/sim/society/engine";
import { fsDataSource } from "./fsSource";

const args = process.argv.slice(2);
const arg = (name: string, def: string): string => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : def;
};
const seed = arg("seed", "A7F3");
const years = Math.min(4000, Number(arg("years", "4000")));
const every = Number(arg("every", "250"));
const minImp = Number(arg("events", "3"));
const sampleEvents = Number(arg("sample", "6"));
const perType = Number(arg("per-type", "0"));

const now = () => performance.now();
const sim = await Simulation.create({ seed, source: fsDataSource() });
const eng = (sim.society as unknown as { engine: SocietyEngine }).engine;
const st = sim.staticInfo();
console.log(`mundo#${seed}: ${st.bands} bandos, ${st.cultures} culturas, ${st.ermos.length} Ermos (${st.ermos.map((e) => e.name).join(", ")}), ${st.rascunhos.length} Rascunhos`);
console.log(`  rascunhos: ${st.rascunhos.map((r) => r.name).join("; ")}`);
console.log(`  escolher por mim: ${st.followCandidates[0]?.name} (${st.followCandidates[0]?.lon.toFixed(1)}, ${st.followCandidates[0]?.lat.toFixed(1)})`);

const end = Math.min(SILENCE_DAY, years * 365);
const byType = new Map<string, number>();
const kept: ChronicleEvent[] = [];
let next = every * 365;
const t0 = now();
let maxAlive = 0;
// Territorial turnover between checkpoints: share of cells held by a kingdom/empire at the previous
// checkpoint whose owner is different now (the "is the map alive?" metric).
const field = eng.world.field;
let prevOwner: Uint16Array | null = null;
let prevBig: Uint8Array | null = null;
const turnover: string[] = [];
while (sim.day < end && !sim.ended) {
  sim.advance(Math.min(end, sim.day + 73), 1e9, now);
  const simAny = sim as unknown as { pendingEvents: ChronicleEvent[] };
  for (const e of simAny.pendingEvents.splice(0)) {
    byType.set(e.type, (byType.get(e.type) ?? 0) + 1);
    if (perType && (byType.get(e.type) ?? 0) <= perType) console.log(`   ¶ [${e.type} ${e.importance} ${e.category}] «${e.title}» (${e.title.length}) — ${e.text} | causas: ${e.causes.map((c) => c.kind).join(",")} | ${e.place.name}`);
    if (e.importance >= minImp) kept.push(e);
  }
  const alive = eng.alive.filter((p) => !p.died).length;
  if (alive > maxAlive) maxAlive = alive;
  if (sim.day >= next || sim.day >= end || sim.ended) {
    next += every * 365;
    const s = eng.stats();
    const d = eng.debugStats();
    const civ = CIV_BIRTH_KINDS.reduce((a, k) => a + (s.births[k] ?? 0), 0);
    const yearAS = 4000 - Math.floor(sim.day / 365);
    console.log(
      `\n== ${yearAS} a.S. · vivos ${d.alive} [${POLITY_STAGES.map((k) => `${k.slice(0, 4)} ${s.polities[k]}`).join(", ")}] · nascimentos civ ${civ} ${JSON.stringify(s.births)} · assent. ${JSON.stringify(s.settlements)} · pop ${(s.pop / 1e6).toFixed(1)} M · culturas ${d.cultures} · Numes ${d.numes} · esgotadas ${d.depleted} · ${((now() - t0) / 1000).toFixed(0)} s`,
    );
    const top = eng.alive
      .filter((p) => !p.died)
      .sort((a, b) => b.pop - a.pop)
      .slice(0, 6);
    for (const p of top) {
      console.log(
        `   ${p.name.padEnd(30)} ${p.stage.padEnd(8)} pop ${(p.pop / 1000).toFixed(0).padStart(5)}k urb ${(p.urban / 1000).toFixed(0).padStart(4)}k área ${String(p.area).padStart(5)} cap ${p.capacity.toFixed(0).padStart(5)} assent ${String(p.settlements.length).padStart(3)} leg ${p.legitimacy.toFixed(0).padStart(3)} coes ${p.cohesion.toFixed(0).padStart(3)} cult ${p.cultures} lume ${p.lume.toFixed(0)} @ ${p.capital?.lon.toFixed(0)},${p.capital?.lat.toFixed(0)}`,
      );
    }
    {
      const own = field.owner;
      const big = new Uint8Array(own.length);
      for (let c = 0; c < own.length; c++) {
        const p = own[c] ? eng.pol.get(own[c]) : undefined;
        if (p && !p.died && (p.stage === "kingdom" || p.stage === "empire")) big[c] = 1;
      }
      if (prevOwner && prevBig) {
        let n = 0;
        let ch = 0;
        let chName = 0;
        for (let c = 0; c < own.length; c++) {
          if (!prevBig[c]) continue;
          n++;
          if (own[c] === prevOwner[c]) continue;
          ch++;
          // A same-root heir ("Segundo Reino de X") reads as the same realm on the map.
          if (eng.pol.get(own[c])?.root !== eng.pol.get(prevOwner[c])?.root) chName++;
        }
        const pct = n ? (100 * ch) / n : 0;
        const pctName = n ? (100 * chName) / n : 0;
        turnover.push(`${yearAS}:${pct.toFixed(0)}%/${pctName.toFixed(0)}%`);
        console.log(`   giro territorial: ${pct.toFixed(1)}% das células de reinos+ mudaram de dono (${pctName.toFixed(1)}% para outro nome) desde o último marco (${n} células)`);
      }
      prevOwner = own.slice();
      prevBig = big;
    }
    const pick = kept.splice(0);
    const step = Math.max(1, Math.floor(pick.length / sampleEvents));
    for (let i = 0; i < pick.length; i += step) console.log(`   · [${pick[i].type} ${pick[i].importance}] ${pick[i].title} — ${pick[i].text}`);
  }
}
console.log(`\nmax vivos ${maxAlive} · eventos por tipo ${JSON.stringify(Object.fromEntries(byType))}`);
const d = eng.debugStats();
console.log(`estágios alcançados ${d.reached.join(", ")} · Numes ${d.numes} · Nascentes esgotadas ${d.depleted} · Marco Zero ${JSON.stringify(d.marcoZero)}`);
const kingdomsByContinent = new Map<string, number>();
for (const p of eng.pol.values()) {
  if (p.stage !== "kingdom" && p.stage !== "empire") continue;
  const c = p.capital ?? null;
  if (!c) continue;
  const k = continent(c.lon, c.lat);
  kingdomsByContinent.set(k, (kingdomsByContinent.get(k) ?? 0) + 1);
}
console.log(`reinos/impérios por continente (vivos no fim ou ao morrer com capital): ${JSON.stringify(Object.fromEntries(kingdomsByContinent))}`);
const L = st.followCandidates[0] ? eng.legacy(eng.lineageOf(st.followCandidates[0].polityId)) : null;
if (L) console.log(`Legado de ${L.name}: total ${L.total} (Sangue ${L.sangue}, Terra ${L.terra}, Filhas ${L.filhas}, Memória ${L.memoria}, Fratura ${L.fratura}) — ${L.lines.join(" ")}`);

function continent(lon: number, lat: number): string {
  if (lon < -30) return lat > 12 ? "América do Norte" : "América do Sul";
  if (lon > 110 && lat < -10) return "Oceania";
  if (lon < 60 && lat < 36 && !(lon > 25 && lat > 12)) return "África";
  if (lon < 45 && lat >= 36) return "Europa";
  return "Ásia";
}
