/**
 * M5 Orçamento por setor selftest: node --import ./scripts/sim/register.mjs src/game/sim/economy/selftest-budget.ts
 * Tiny world (one realm of 4 towns, baseline settlement month, no econ-core):
 *  - sectors start at 60 % (yellow); setBudget clamps to 0..100 % and rejects unknown sectors;
 *  - education: 100 % teaches more (Instrução) and books an "educação" line; 0 % books none;
 *  - court: 0 % spends no pomp even with a full Tesouro; 100 % spends more than 60 %;
 *  - unit wages/upkeep booked as "soldo"/"manutencao" land in their lines and the month closes with
 *    no unexplained Tesouro move (extra.outras = 0): the Orçamento stays exact;
 *  - the AI sets its own sectors; levels survive a codec round trip and enter the checksum.
 * Node-only; never bundled.
 */
import { BufferReader, BufferWriter } from "../save/codec";
import { createEconomy } from "./index";
import { budgetTierOf, type EconSettlementView } from "./types";

let fails = 0;
const check = (ok: boolean, msg: string) => {
  console.log(`  ${ok ? "ok   " : "FALHA"} ${msg}`);
  if (!ok) fails++;
};

const N = 4;
const grid = {
  w: N,
  h: 1,
  fertility: new Float32Array(N).fill(0.6),
  moisture: new Uint8Array(N).fill(120),
  slope: new Uint8Array(N).fill(20),
  tempC: new Int8Array(N).fill(16),
  river: new Uint8Array(N).fill(3),
  coastKm: new Int16Array(N).fill(50),
  elevM: new Int16Array(N).fill(200),
} as unknown as Parameters<ReturnType<typeof createEconomy>["init"]>[0]["grid"];

interface RunOpts {
  edu?: number;
  court?: number;
  treasury?: number;
  days?: number;
  soldo?: number;
  manut?: number;
  player?: number;
}

function run(o: RunOpts) {
  const towns: EconSettlementView[] = [];
  for (let i = 0; i < N; i++) towns.push({ id: i + 1, cell: i, lon: 10 + i * 0.2, lat: 40, pop: 12000, cap: 60000, polity: 1, stage: 3 });
  let treasury = o.treasury ?? 5000;
  const econ = createEconomy();
  econ.init({
    seed: 1,
    grid,
    forEachSettlement: (fn) => towns.forEach(fn),
    settlement: (id) => towns[id - 1] ?? null,
    ideasMask: () => 0,
    atWar: () => false,
    capitalOf: () => 1,
    treasury: () => treasury,
    addTreasury: (_p, d) => {
      treasury += d;
    },
    addPop: () => {},
    addLoyalty: () => {},
    armyMen: () => 0,
    saharaGreen: () => 0,
    playerPolity: () => o.player ?? 1,
    roadFactor: () => 1,
  });
  econ.daily(0);
  const r = econ.realmView(1)!;
  if (o.edu !== undefined) econ.applyOrder({ kind: "setBudget", polityId: 1, sector: "education", level: o.edu }, 0, "player");
  if (o.court !== undefined) econ.applyOrder({ kind: "setBudget", polityId: 1, sector: "court", level: o.court }, 0, "player");
  let eduBooked = 0;
  let courtBooked = 0;
  let maxOther = 0;
  let soldoLine = 0;
  let manutLine = 0;
  let lastMonth = r.lastMonth;
  const days = o.days ?? 720;
  for (let day = 1; day <= days; day++) {
    // Units pay their wages daily from the Tesouro and book them (war/units.ts contract).
    if (o.soldo) {
      treasury -= o.soldo / 30;
      econ.bookExternal(1, "soldo", o.soldo / 30);
    }
    if (o.manut) {
      treasury -= o.manut / 30;
      econ.bookExternal(1, "manutencao", o.manut / 30);
    }
    econ.daily(day);
    if (r.lastMonth !== lastMonth) {
      lastMonth = r.lastMonth;
      eduBooked += r.budget.expense.educacao ?? 0;
      courtBooked += r.budget.expense.corte;
      soldoLine = r.budget.expense.exercito;
      manutLine = r.budget.expense.manutencao ?? 0;
      if (day > 60) maxOther = Math.max(maxOther, Math.abs(r.budget.extra?.outras ?? 0));
    }
  }
  return { econ, r, treasury, eduBooked, courtBooked, maxOther, soldoLine, manutLine, instr: r.instr };
}

console.log("selftest-budget");
const base = run({});
const e = base.econ;
check(e.budgetLevel(1, "army") === 0.6 && e.budgetTier(1, "army") === "green", "setores começam em 60 % (verde)");
check(budgetTierOf(0.2) === "red" && budgetTierOf(0.4) === "yellow" && budgetTierOf(0.8) === "green", "faixas: < 30 % vermelho, < 50 % amarelo, senão verde");
check(e.applyOrder({ kind: "setBudget", polityId: 1, sector: "army", level: 1.7 }, 0, "player") === null && e.budgetLevel(1, "army") === 1, "setBudget limita a 100 %");
check(e.applyOrder({ kind: "setBudget", polityId: 1, sector: "army", level: -1 }, 0, "player") === null && e.budgetTier(1, "army") === "red", "setBudget limita a 0 % (vermelho)");
check(e.applyOrder({ kind: "setBudget", polityId: 1, sector: "bogus" as "army", level: 0.5 }, 0, "player") === "invalid", "setor desconhecido é rejeitado");
check(Math.abs(e.budgetWageMul(1, "navy") - 1) < 1e-9, "soldo da marinha × 1 no padrão");
const snap = e.snapshot(1, 720);
check(!!snap?.sectors && snap.sectors.length === 5 && snap.sectors[0].sector === "army", `snapshot traz os 5 setores (${snap?.sectors?.map((s) => `${s.sector} ${Math.round(s.level * 100)}%`).join(", ")})`);

const eduHi = run({ edu: 1 });
const eduLo = run({ edu: 0 });
check(eduHi.instr > base.instr && base.instr > eduLo.instr, `educação: Instrução 100 % ${eduHi.instr.toFixed(4)} > 60 % ${base.instr.toFixed(4)} > 0 % ${eduLo.instr.toFixed(4)}`);
check(eduHi.eduBooked > base.eduBooked && base.eduBooked > 0 && eduLo.eduBooked === 0, `linha "educação": ${eduHi.eduBooked.toFixed(2)} > ${base.eduBooked.toFixed(2)} > 0 = ${eduLo.eduBooked}`);

const rich = 2e6;
const courtHi = run({ court: 1, treasury: rich });
const courtMid = run({ treasury: rich });
const courtLo = run({ court: 0, treasury: rich });
check(courtLo.courtBooked === 0 && courtMid.courtBooked > 0 && courtHi.courtBooked > courtMid.courtBooked, `corte: 0 % ${courtLo.courtBooked.toFixed(1)} · 60 % ${courtMid.courtBooked.toFixed(1)} · 100 % ${courtHi.courtBooked.toFixed(1)}`);

const paid = run({ soldo: 30, manut: 12 });
check(Math.abs(paid.soldoLine - 30) < 1e-6, `soldo no Exército (${paid.soldoLine.toFixed(3)} = 30/mês)`);
check(Math.abs(paid.manutLine - 12) < 1e-6, `manutenção na sua linha (${paid.manutLine.toFixed(3)} = 12/mês)`);
check(paid.maxOther === 0 && base.maxOther === 0, `Orçamento exato: nada em "outras" (${paid.maxOther.toExponential(2)})`);

const ai = run({ player: 0, treasury: rich, days: 400 });
check(ai.econ.budgetLevel(1, "construction") > 0.6 && ai.econ.budgetLevel(1, "court") > 0.6, `IA rica investe: construção ${ai.econ.budgetLevel(1, "construction")}, corte ${ai.econ.budgetLevel(1, "court")}`);
const aiPoor = run({ player: 0, treasury: -1e6, days: 400 });
check(aiPoor.econ.budgetLevel(1, "court") < 0.35, `IA pobre corta a corte (${aiPoor.econ.budgetLevel(1, "court")})`);

// Codec round trip: levels survive, the checksum sees them.
e.applyOrder({ kind: "setBudget", polityId: 1, sector: "education", level: 0.85 }, 0, "player");
const c0 = e.checksum();
const w = new BufferWriter();
e.codec.save(w);
const e2 = createEconomy();
e2.codec.load(new BufferReader(w.finish()));
check(e2.budgetLevel(1, "education") === 0.85 && e2.budgetLevel(1, "army") === 0, "codec v6 guarda os níveis");
e.applyOrder({ kind: "setBudget", polityId: 1, sector: "education", level: 0.5 }, 0, "player");
check(e.checksum() !== c0, "checksum muda com o nível");
console.log(fails ? `\n${fails} FALHA(S)` : "\nselftest-budget OK");
if (fails) process.exitCode = 1;
