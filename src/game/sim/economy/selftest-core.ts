/**
 * econ-core selftest (headless): `node --import ./scripts/sim/register.mjs src/game/sim/economy/selftest-core.ts`
 * Synthetic world of N settlements in one realm/Feira, all Ideas adopted for realm 1 and none for
 * realm 2; runs 10 years of the standalone cadence (coreDaily + local market/fiscal) and checks:
 * finite non-negative state, SoL 0..10, instruction 0..1, organic workshops built, Idea-unlocked
 * methods in use only where adopted, determinism (two runs → same checksum), codec round-trip,
 * and the per-day cost.
 */
import { BufferReader, BufferWriter } from "../save/codec";
import { BUILDINGS } from "./catalog";
import { GOOD_COUNT, MAX_LOTS, type EconEvent, type EconSettlementView, type EconomyDeps } from "./types";
import { addSlot, checksumCore, createCore, createLocalFiscal, createLocalMarket, loadCore, saveCore, type EconCore, type EconCoreCtx } from "./production";
import { applyLotOrder, coreDaily, defaultArea } from "./construction";
import { meanSolOf } from "./pops";

interface FakeS extends EconSettlementView {
  id: number;
  cell: number;
  lon: number;
  lat: number;
  pop: number;
  cap: number;
  polity: number;
  stage: number;
}

function fakeGrid(n: number): EconomyDeps["grid"] {
  const u8 = (f: (i: number) => number) => Uint8Array.from({ length: n }, (_, i) => f(i));
  return {
    w: n,
    h: 1,
    fertility: Float32Array.from({ length: n }, (_, i) => 0.3 + 0.5 * ((i * 37) % 10) / 10),
    moisture: u8((i) => 80 + ((i * 53) % 120)),
    slope: u8((i) => (i * 29) % 160),
    tempC: Int8Array.from({ length: n }, (_, i) => 10 + ((i * 7) % 15)),
    river: u8((i) => (i * 11) % 6),
    coastKm: Int16Array.from({ length: n }, (_, i) => (i % 4 === 0 ? 5 : 200)),
  } as unknown as EconomyDeps["grid"];
}

function world(n: number, rich: boolean) {
  const towns: FakeS[] = [];
  for (let i = 0; i < n; i++)
    towns.push({ id: i + 1, cell: i, lon: 10 + (i % 20) * 0.3, lat: 40 + ((i / 20) | 0) * 0.3, pop: 2000 + ((i * 977) % 30000), cap: 60000, polity: i % 5 === 4 ? 2 : 1, stage: 1 + (i % 4), });
  const treasury = new Map<number, number>([
    [1, 5000],
    [2, 5000],
  ]);
  const grid = fakeGrid(n);
  const deps: EconomyDeps = {
    seed: 7,
    grid,
    forEachSettlement: (fn) => towns.forEach(fn),
    settlement: (id) => towns[id - 1] ?? null,
    ideasMask: (p) => (p === 1 && rich ? 0xffffff : 0),
    atWar: () => false,
    capitalOf: (p) => (p === 1 ? 1 : 5),
    treasury: (p) => treasury.get(p) ?? 0,
    addTreasury: (p, d) => treasury.set(p, (treasury.get(p) ?? 0) + d),
    addPop: (id, d) => {
      const s = towns[id - 1];
      s.pop = Math.max(100, s.pop + d);
    },
    addLoyalty: () => {},
    armyMen: () => 0,
    saharaGreen: () => 0,
    playerPolity: () => 0,
    roadFactor: () => 1,
  };
  const st = createCore(64);
  for (const s of towns) {
    const area = new Uint8Array(7);
    defaultArea(deps, s, area, 0);
    const slot = addSlot(st, s, grid, area);
    st.feira[slot] = s.polity;
    // Seed some materials so workshops can start.
    const go = slot * GOOD_COUNT;
    st.stock[go + 5] += 200; // madeira
    st.stock[go + 6] += 200; // pedra
    st.stock[go + 17] += 60; // ferramentas
    st.savings[slot * 3 + 1] = 400;
  }
  const events: EconEvent[] = [];
  const ctx: EconCoreCtx = { deps, market: createLocalMarket(st), fiscal: createLocalFiscal(deps), events, silenced: false };
  return { st, ctx, towns, treasury, events };
}

function run(n: number, days: number, rich = true) {
  const w = world(n, rich);
  // Crown orders: a school and a workshop in the capital (Ideas-gated).
  const cap = w.towns[0];
  cap.stage = 4;
  const school = BUILDINGS.findIndex((b) => b.key === "escola");
  const r1 = applyLotOrder(w.st, 0, { kind: "buildInLot", polityId: 1, settlementId: cap.id, lot: 3, buildingKey: BUILDINGS[school].key }, w.ctx);
  const r2 = applyLotOrder(w.st, 0, { kind: "buildInLot", polityId: 1, settlementId: cap.id, lot: 4, buildingKey: "olaria" }, w.ctx);
  const t0 = performance.now();
  for (let d = 0; d < days; d++) coreDaily(w.st, d, w.ctx);
  const ms = (performance.now() - t0) / days;
  return { ...w, ms, r1, r2 };
}

function check(st: EconCore): string[] {
  const errs: string[] = [];
  for (let i = 0; i < st.count * GOOD_COUNT; i++) if (!(st.stock[i] >= 0) || !Number.isFinite(st.stock[i])) errs.push(`stock[${i}]=${st.stock[i]}`);
  for (let i = 0; i < st.count * 3; i++) {
    if (!(st.sol[i] >= 0 && st.sol[i] <= 10)) errs.push(`sol[${i}]=${st.sol[i]}`);
    if (!Number.isFinite(st.wage[i]) || !Number.isFinite(st.savings[i])) errs.push(`money[${i}]`);
  }
  for (let i = 0; i < st.count; i++) if (!(st.instrucao[i] >= 0 && st.instrucao[i] <= 1)) errs.push(`instr[${i}]=${st.instrucao[i]}`);
  return errs.slice(0, 10);
}

const DAYS = 3600;
const a = run(60, DAYS);
const b = run(60, DAYS);
const errs = check(a.st);
const ca = checksumCore(a.st);
const cb = checksumCore(b.st);
// Codec round-trip.
const wr = new BufferWriter();
saveCore(a.st, wr);
const buf = wr.finish();
const c = createCore(16);
c.deposits = a.st.deposits;
loadCore(c, new BufferReader(buf));
const cc = checksumCore(c);

// Stats.
let organic = 0;
let crown = 0;
let lotsBusy = 0;
let unlockedInUse = 0;
let unlockedPoor = 0;
const built = new Map<string, number>();
for (let slot = 0; slot < a.st.count; slot++) {
  const pol = a.towns[a.st.slotId[slot] - 1].polity;
  for (let l = 0; l < MAX_LOTS; l++) {
    const li = slot * MAX_LOTS + l;
    const bId = a.st.lotBuilding[li];
    if (bId < 0) continue;
    lotsBusy++;
    if (a.st.lotOwner[li] === 0) crown++;
    else organic++;
    const def = BUILDINGS[bId];
    built.set(def.key, (built.get(def.key) ?? 0) + 1);
    if (def.methods[a.st.lotMethod[li]].idea) {
      if (pol === 1) unlockedInUse++;
      else unlockedPoor++;
    }
  }
}
let solSum = 0;
for (let slot = 0; slot < a.st.count; slot++) solSum += meanSolOf(a.st, slot);
const ev = new Map<string, number>();
for (const e of a.events) ev.set(e.type, (ev.get(e.type) ?? 0) + 1);
const capSlot = 0;
console.log(
  JSON.stringify(
    {
      orders: [a.r1, a.r2],
      errors: errs,
      deterministic: ca === cb,
      codecRoundTrip: cc === ca,
      msPerDay60: +a.ms.toFixed(4),
      lotsBusy,
      crown,
      organic,
      methodsFromIdeas: { realm1: unlockedInUse, realm2NoIdeas: unlockedPoor },
      built: Object.fromEntries(built),
      meanSol: +(solSum / a.st.count).toFixed(2),
      capital: {
        sol: Array.from(a.st.sol.subarray(0, 3), (v) => +v.toFixed(2)),
        strata: Array.from(a.st.strataShare.subarray(0, 3), (v) => +v.toFixed(3)),
        wage: Array.from(a.st.wage.subarray(0, 3), (v) => +v.toFixed(2)),
        employed: Array.from(a.st.employed.subarray(0, 3), (v) => +v.toFixed(2)),
        instrucao: +a.st.instrucao[capSlot].toFixed(3),
        pop: Math.round(a.towns[0].pop),
      },
      treasury: Object.fromEntries(a.treasury),
      events: Object.fromEntries(ev),
    },
    null,
    1,
  ),
);
const big = run(600, 1440);
console.log(`perf: 600 settlements → ${big.ms.toFixed(4)} ms/day (target ≤ 0.06 for the whole economy)`);
if (errs.length || ca !== cb || cc !== ca || unlockedPoor > 0) {
  console.error("SELFTEST FAILED");
  process.exit(1);
}
console.log("econ-core selftest OK");
