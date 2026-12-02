/**
 * Fiscal selftest (M4 §4 Impostos): node --import ./scripts/sim/register.mjs src/game/sim/economy/selftest-fiscal.ts
 * Tiny world (one realm of 4 hill towns that mine ferro, baseline settlement month, no econ-core):
 *  - a new realm starts with the light luxury duty (GDD §6b default) and 0 on everything else;
 *  - a ferro subsidy (negative per-good tax) is booked as "subsídios" and leaves the Tesouro, by the
 *    booked amount, against an identical run without it; with an empty Tesouro it is cut;
 *  - pooled trade tariffs pay out COM_PAYOUT per month (smooth Comércio line, Tesouro = booked line).
 * Node-only; never bundled.
 */
import { createEconomy } from "./index";
import { GOOD, GOOD_COUNT, type EconSettlementView } from "./types";

let fails = 0;
const check = (ok: boolean, msg: string) => {
  console.log(`  ${ok ? "ok   " : "FALHA"} ${msg}`);
  if (!ok) fails++;
};

const N = 4;
const grid = {
  w: N,
  h: 1,
  fertility: new Float32Array(N).fill(0.5),
  moisture: new Uint8Array(N).fill(120),
  slope: new Uint8Array(N).fill(60),
  tempC: new Int8Array(N).fill(14),
  river: new Uint8Array(N).fill(2),
  coastKm: new Int16Array(N).fill(200),
  elevM: new Int16Array(N).fill(1200),
} as unknown as Parameters<ReturnType<typeof createEconomy>["init"]>[0]["grid"];

function run(subsidy: number, startTreasury: number, days: number, tariffPool = 0) {
  const towns: EconSettlementView[] = [];
  for (let i = 0; i < N; i++) towns.push({ id: i + 1, cell: i, lon: 10 + i * 0.2, lat: 40, pop: 8000, cap: 60000, polity: 1, stage: 2 });
  let treasury = startTreasury;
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
    playerPolity: () => 1,
    roadFactor: () => 1,
  });
  const r = econ.realmView(1)!;
  const defaults = Array.from(r.goodTax);
  if (subsidy) check(econ.applyOrder({ kind: "setGoodTax", polityId: 1, good: GOOD.ferro, rate: subsidy }, 0, "player") === null, `ordem setGoodTax ferro ${subsidy}% aceita`);
  let subsBooked = 0;
  let courtBooked = 0;
  const comLines: number[] = [];
  let lastMonth = r.lastMonth;
  for (let day = 1; day <= days; day++) {
    if (tariffPool && day === 31) r.comCur += tariffPool;
    econ.daily(day);
    if (r.lastMonth !== lastMonth) {
      lastMonth = r.lastMonth;
      subsBooked += r.budget.expense.subsidios;
      courtBooked += r.budget.expense.corte;
      comLines.push(r.budget.income.comercio);
    }
  }
  return { treasury, subsBooked, courtBooked, defaults, comLines, pool: r.comCur, ferroProd: r.prod[GOOD.ferro] };
}

console.log("selftest-fiscal");
const base = run(0, 5000, 360);
check(base.defaults[GOOD.joias] > 0 && base.defaults[GOOD.especiarias] > 0 && base.defaults[GOOD.seda] > 0, "luxo nasce com imposto leve (joias/especiarias/seda > 0)");
// Pass 2: bens is a sales tax; the 9 workshop goods start at +5 %, luxuries at +10 %, raw goods at 0.
check(base.defaults[GOOD.ferro] === 0 && base.defaults[GOOD.grao] === 0, `bens brutos começam em 0 (${base.defaults.filter((v) => v !== 0).length} bens com taxa)`);
check(base.ferroProd > 0, `as cidades do morro produzem ferro (${base.ferroProd.toFixed(3)}/mês)`);
const sub = run(-300, 5000, 360);
check(sub.subsBooked > 0, `subsídio do ferro lançado em "subsídios" (${sub.subsBooked.toFixed(3)} no ano)`);
// Court pomp spends a share of the surplus, so a poorer Tesouro also spends less on the court.
const drop = base.treasury - sub.treasury - (sub.courtBooked - base.courtBooked);
check(Math.abs(drop - sub.subsBooked) < 1e-6 * Math.max(1, sub.subsBooked) + 1e-9, `o Tesouro paga exatamente o lançado (Δ ${drop.toFixed(4)} = ${sub.subsBooked.toFixed(4)})`);
const broke = run(-300, -1e6, 360);
check(broke.subsBooked === 0, "Tesouro em dívida: o subsídio é cortado");
const com = run(0, 5000, 150, 10);
const paid = com.comLines.reduce((a, b) => a + b, 0);
check(com.comLines.some((v) => Math.abs(v - 4) < 1e-9), `Comércio paga 40% do fundo no primeiro mês (${com.comLines.map((v) => v.toFixed(2)).join(" · ")})`);
check(Math.abs(paid + com.pool - 10) < 1e-6, `fundo de tarifas conservado (pago ${paid.toFixed(3)} + resto ${com.pool.toFixed(3)} = 10)`);
check(GOOD_COUNT === 30, "30 bens");
console.log(fails ? `\n${fails} FALHA(S)` : "\nselftest-fiscal OK");
if (fails) process.exitCode = 1;
