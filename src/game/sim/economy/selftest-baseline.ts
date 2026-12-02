/**
 * econ-core baseline selftest (headless): `node --import ./scripts/sim/register.mjs src/game/sim/economy/selftest-baseline.ts`
 * Synthetic world of N towns in R realms; runs 20 years of the aggregated far-realm economy and checks:
 * realm aggregates == sum of towns (k, count), finite non-negative ledgers, SoL 0..10, conquest moves a
 * town's output at once, determinism (two runs), codec round-trip mid-run (same checksum after),
 * and the per-day cost at 4300 towns.
 */
import { BufferReader, BufferWriter } from "../save/codec";
import { BASE_PRICE, ARMY_NEED } from "./index";
import { ECON_CYCLE_DAYS, GOOD, GOOD_COUNT, type EconomyDeps, type EconSettlementView } from "./types";
import { createBaseline, setBaselineArmyRows, type BaseRealm, type BaseSlots } from "./baseline";

setBaselineArmyRows(ARMY_NEED);
let fails = 0;
const check = (ok: boolean, msg: string) => {
  if (!ok) {
    fails++;
    console.log("FAIL " + msg);
  } else console.log("ok   " + msg);
};

function grid(n: number): EconomyDeps["grid"] {
  const u8 = (f: (i: number) => number) => Uint8Array.from({ length: n }, (_, i) => f(i));
  return {
    w: n,
    h: 1,
    fertility: Float32Array.from({ length: n }, (_, i) => 0.3 + (0.5 * ((i * 37) % 10)) / 10),
    moisture: u8((i) => 80 + ((i * 53) % 120)),
    slope: u8((i) => (i * 29) % 160),
    tempC: Int8Array.from({ length: n }, (_, i) => 10 + ((i * 7) % 15)),
    river: u8((i) => (i * 11) % 6),
    coastKm: Int16Array.from({ length: n }, (_, i) => (i % 4 === 0 ? 5 : 200)),
    elevM: Int16Array.from({ length: n }, (_, i) => (i * 131) % 1500),
  } as unknown as EconomyDeps["grid"];
}

function realm(id: number): BaseRealm {
  const g = () => new Float32Array(GOOD_COUNT);
  return {
    id,
    price: new Float32Array(BASE_PRICE),
    prodCur: g(),
    consCur: g(),
    stockCur: g(),
    supCur: g(),
    demCur: g(),
    goodTax: new Int16Array(GOOD_COUNT),
    stratumTax: new Uint8Array([2, 2, 2]),
    prodTax: 10,
    armyNeed: new Float32Array(ARMY_NEED.length),
    armyGot: new Float32Array(ARMY_NEED.length),
    armyPerKPop: 0.02,
    strataPopCur: new Float32Array(3),
    solPopCur: new Float32Array(3),
    instrCur: 0,
    headCur: 0,
    goodsCur: 0,
    prodTaxCur: 0,
    subsCur: 0,
    ideaMul: 1.1,
  };
}

function run(n: number, R: number, years: number, saveAt = -1, lod = 1) {
  const towns: { -readonly [K in keyof EconSettlementView]: EconSettlementView[K] }[] = [];
  for (let i = 0; i < n; i++)
    towns.push({ id: i + 1, cell: i, lon: 0, lat: 0, pop: 1500 + ((i * 977) % 20000), cap: 60000, polity: 1 + (i % R), stage: i % 5 } as EconSettlementView);
  const st: BaseSlots = { n, sid: Int32Array.from(towns, (t) => t.id), pol: Int32Array.from(towns, (t) => t.polity), strataShare: new Float32Array(n * 3) };
  for (let i = 0; i < n; i++) st.strataShare.set([0.85, 0.12, 0.03], i * 3);
  const deps = {
    seed: 1,
    grid: grid(n),
    settlement: (id: number) => towns[id - 1] ?? null,
    capitalOf: (p: number) => p,
    addPop: (id: number, d: number) => {
      towns[id - 1].pop = Math.max(100, towns[id - 1].pop + d);
    },
    addLoyalty: () => {},
    saharaGreen: () => 0,
  } as unknown as EconomyDeps;
  let b = createBaseline(() => deps);
  const realms = Array.from({ length: R }, (_, k) => realm(k + 1));
  let ms = 0;
  let days = 0;
  let restored = false;
  for (let day = 1; day <= years * 360; day++) {
    if (day === saveAt) {
      const w = new BufferWriter();
      b.codec.save(w);
      b = createBaseline(() => deps);
      b.codec.load(new BufferReader(w.finish()));
      restored = true;
    }
    // Conquest on year 5: town 1 goes to realm 2.
    if (day === 5 * 360 + 7) {
      towns[0].polity = 2;
      st.pol[0] = 2;
    }
    const t0 = performance.now();
    b.daily(st, day);
    for (const r of realms) if (r.id % ECON_CYCLE_DAYS === day % ECON_CYCLE_DAYS && ((day / ECON_CYCLE_DAYS) | 0) % lod === r.id % lod) b.realmMonth(st, r, day);
    ms += performance.now() - t0;
    days++;
  }
  return { b, realms, towns, ms: ms / days, restored };
}

// 1. Aggregates == towns.
const A = run(600, 12, 20);
let okAgg = true;
for (const r of A.realms) {
  const info = A.b.realmInfo(r.id);
  let k = 0;
  let c = 0;
  for (const t of A.towns) if (t.polity === r.id) (k += t.pop / 1000), c++;
  // Pops drift between yearly re-measures: aggregates within 5 %.
  if (!info || info.towns !== c || Math.abs(info.k - k) > 0.05 * k) {
    okAgg = false;
    console.log("  realm", r.id, info, k, c);
  }
}
check(okAgg, "realm aggregates match their towns (count exact, k ±5 %; conquest moved town 1)");
let finite = true;
let solOk = true;
let grain = 0;
for (const r of A.realms) {
  for (let g = 0; g < GOOD_COUNT; g++) if (!Number.isFinite(r.prodCur[g]) || r.prodCur[g] < 0 || r.stockCur[g] < 0 || !Number.isFinite(r.consCur[g])) finite = false;
  for (let c = 0; c < 3; c++) {
    const s = r.strataPopCur[c] > 0 ? r.solPopCur[c] / r.strataPopCur[c] : 5;
    if (!(s >= 0 && s <= 10.001)) solOk = false;
  }
  grain += r.prodCur[GOOD.grao];
}
check(finite, "ledgers finite and non-negative");
check(solOk, "SoL per stratum in 0..10");
check(grain > 0 && A.realms[0].headCur > 0 && A.realms[0].armyNeed[0] > 0, `realms produce (grão ${grain.toFixed(0)}), pay head tax and feed the army`);
const sol0 = A.b.realmInfo(1)!.sol;
check(sol0[0] > 2, `camponeses SoL ${sol0.map((v) => v.toFixed(2)).join("/")}`);

// 2. Determinism and codec round-trip.
const B = run(600, 12, 20);
check(A.b.checksum() === B.b.checksum(), `determinism ${A.b.checksum().toString(16)} == ${B.b.checksum().toString(16)}`);
const C = run(600, 12, 20, 7 * 360 + 13);
check(C.restored && C.b.checksum() === A.b.checksum(), `codec round-trip mid-run ${C.b.checksum().toString(16)}`);

// 3. Cost at 4300 towns / 390 realms.
// In game far realms book one sampled month in 12 (index.ts LOD_PERIOD).
const P = run(4300, 390, 10, -1, 12);
const P1 = run(4300, 390, 10, -1, 1);
check(P.ms < 0.02, `cost ${(P.ms * 1000).toFixed(1)} µs/day at 4300 towns, 390 realms, LOD 1-in-12 (≤ 20); every month ${(P1.ms * 1000).toFixed(1)} µs/day`);

console.log(fails ? `${fails} FAILED` : "ALL OK");
if (fails) process.exitCode = 1;
