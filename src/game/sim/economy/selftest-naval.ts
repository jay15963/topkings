/**
 * M5 Passada B "Economia naval" selftest: node --import ./scripts/sim/register.mjs src/game/sim/economy/selftest-naval.ts
 * Tiny world (one coastal realm of 3 towns, baseline settlement month, no econ-core):
 *  - the Estaleiro is a coastal Instituição gated by the Barco a Remo Idea (methods by Galé / Vela);
 *  - hasBuilding sees only a finished lot (level ≥ 1), not one under construction;
 *  - celeiroTake / celeiroPut move goods between a celeiro and a fleet and never lose or invent units;
 *  - chargeGoods draws the port town first, then the capital, and buys the shortfall from the Tesouro
 *    booked as "manutenção" (or "ordem"): the Orçamento stays exact (extra.outras = 0);
 *  - the charge is deterministic (two runs → same checksum).
 * Node-only; never bundled.
 */
import { createEconomy } from "./index";
import { BUILDINGS, buildingByKey, methodsMaskFor, buildingUnlocked } from "./catalog";
import { IDEAS } from "../ideas/catalog";
import { GOOD, GOOD_COUNT, MAX_LOTS, type EconSettlementView } from "./types";

let fails = 0;
const check = (ok: boolean, msg: string) => {
  console.log(`  ${ok ? "ok   " : "FALHA"} ${msg}`);
  if (!ok) fails++;
};
const bit = (k: string) => IDEAS.find((d) => d.key === k)!.index;

console.log("selftest-naval");
// ---- catalog
const est = buildingByKey("estaleiro");
check(!!est && est.kind === "instituicao" && est.coastal === true && est.idea === "barcoRemo", "Estaleiro: Instituição costeira, exige Barco a Remo");
check(!!est && est.id === BUILDINGS.length - 1 && BUILDINGS.findIndex((b) => b.key === "porto") === est.id - 2, `Estaleiro anexado no fim (id ${est?.id}): ids antigos não mudam`);
const remo = 1 << bit("barcoRemo");
const gale = remo | (1 << bit("gale"));
const vela = gale | (1 << bit("vela"));
check(!!est && !buildingUnlocked(est, 0) && buildingUnlocked(est, remo), "sem Barco a Remo não se constrói");
check(!!est && methodsMaskFor(est, remo) === 1 && methodsMaskFor(est, gale) === 3 && methodsMaskFor(est, vela) === 7, "métodos: Rampa (Barco a Remo) → Calafeto (Galé) → Velame (Vela)");

// ---- tiny world
const N = 3;
const grid = {
  w: N,
  h: 1,
  fertility: new Float32Array(N).fill(0.6),
  moisture: new Uint8Array(N).fill(120),
  slope: new Uint8Array(N).fill(20),
  tempC: new Int8Array(N).fill(16),
  river: new Uint8Array(N).fill(3),
  coastKm: new Int16Array([40, 5, 5]),
  elevM: new Int16Array(N).fill(50),
} as unknown as Parameters<ReturnType<typeof createEconomy>["init"]>[0]["grid"];

function run() {
  const towns: EconSettlementView[] = [];
  for (let i = 0; i < N; i++) towns.push({ id: i + 1, cell: i, lon: 10 + i * 0.2, lat: 40, pop: 12000, cap: 60000, polity: 1, stage: 3 });
  let treasury = 5000;
  const econ = createEconomy();
  econ.init({
    seed: 7,
    grid,
    forEachSettlement: (fn) => towns.forEach(fn),
    settlement: (id) => towns[id - 1] ?? null,
    ideasMask: () => vela,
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
  econ.daily(0);
  const r = econ.realmView(1)!;
  const st = econ.state();
  const G = GOOD_COUNT;
  const slotOf = (id: number) => st.slotOf[id];
  // Known celeiros: capital 100 madeira, port (town 2) 30 madeira.
  st.stock[slotOf(1) * G + GOOD.madeira] = 100;
  st.stock[slotOf(2) * G + GOOD.madeira] = 30;
  // hasBuilding: under construction (level 0) → false; finished (level 1) → true.
  const li = slotOf(2) * MAX_LOTS + 2;
  st.lotBuilding[li] = est!.id;
  st.lotLevel[li] = 0;
  const building = econ.hasBuilding(2, "estaleiro");
  st.lotLevel[li] = 1;
  const built = econ.hasBuilding(2, "estaleiro");
  const other = econ.hasBuilding(3, "estaleiro") || econ.hasBuilding(2, "porto") || econ.hasBuilding(99, "estaleiro") || econ.hasBuilding(2, "nada");

  // Celeiro ⇄ fleet: load 20 madeira into a fleet at the port, unload 5 back.
  let fleet = econ.celeiroTake(2, GOOD.madeira, 20);
  const afterLoad = econ.celeiroStock(2, GOOD.madeira);
  const over = econ.celeiroTake(2, GOOD.madeira, 1000);
  econ.celeiroPut(2, GOOD.madeira, over);
  fleet -= econ.celeiroPut(2, GOOD.madeira, 5);
  const afterUnload = econ.celeiroStock(2, GOOD.madeira);

  // Upkeep from the port first (15 there), then the capital (100): 40 madeira.
  const f1 = econ.chargeGoods(1, [{ good: GOOD.madeira, qty: 40 }], { settlementId: 2, buy: "manutencao" });
  const port1 = econ.celeiroStock(2, GOOD.madeira);
  const cap1 = econ.celeiroStock(1, GOOD.madeira);
  // Shortfall without buying: share < 1, nothing paid.
  const t0 = treasury;
  const f2 = econ.chargeGoods(1, [{ good: GOOD.madeira, qty: 200 }], { settlementId: 2 });
  const paidNoBuy = t0 - treasury;
  // Shortfall bought from the Tesouro and booked: run whole months and check "outras" stays 0.
  let lastMonth = r.lastMonth;
  let maxOther = 0;
  let manut = 0;
  let bought = 1;
  for (let day = 1; day <= 360; day++) {
    if (day % 30 === 5) bought = Math.min(bought, econ.chargeGoods(1, [{ good: GOOD.madeira, qty: 25 }, { good: GOOD.piche, qty: 3 }], { settlementId: 2, buy: "manutencao" }));
    if (day % 90 === 7) econ.chargeGoods(1, [{ good: GOOD.madeira, qty: 60 }], { settlementId: 2, buy: "ordem" });
    econ.daily(day);
    if (r.lastMonth !== lastMonth) {
      lastMonth = r.lastMonth;
      manut += r.budget.expense.manutencao ?? 0;
      if (day > 60) maxOther = Math.max(maxOther, Math.abs(r.budget.extra?.outras ?? 0));
    }
  }
  return { econ, building, built, other, fleet, afterLoad, afterUnload, f1, port1, cap1, f2, paidNoBuy, maxOther, manut, bought, treasury };
}

const a = run();
check(!a.building && a.built && !a.other, "hasBuilding: só lote pronto (nível ≥ 1) da construção pedida");
check(a.afterLoad === 10 && a.fleet === 15 && a.afterUnload === 15, `celeiro ⇄ frota sem perda: carregou 20 (celeiro 30 → ${a.afterLoad}), descarregou 5 (→ ${a.afterUnload}), frota ${a.fleet}`);
check(a.f1 === 1 && a.port1 === 0 && Math.abs(a.cap1 - 75) < 1e-4, `cobrança: porto primeiro (15 → ${a.port1}), depois a capital (100 → ${a.cap1})`);
check(a.f2 > 0 && a.f2 < 1 && a.paidNoBuy === 0, `sem compra: entrega parcial ${a.f2.toFixed(3)} e o Tesouro não muda`);
check(a.manut > 0 && a.bought === 1, `falta comprada no Tesouro na linha "manutenção" (${a.manut.toFixed(2)} no ano)`);
check(a.maxOther < 1e-6, `Orçamento exato: nada em "outras" (${a.maxOther.toExponential(2)})`);
const b = run();
check(a.econ.checksum() === b.econ.checksum() && a.treasury === b.treasury, `determinismo ${a.econ.checksum().toString(16)}`);

console.log(fails ? `\n${fails} FALHA(S)` : "\nselftest-naval OK");
if (fails) process.exitCode = 1;
