/**
 * M4 econ-core — aggregated realm economy for LOD tier 0 (distant realms; docs/M4-SPEC.md §9).
 *
 * Instead of one settlement month per town (O(settlements)), every tier-0 realm runs ONE realm month
 * over cached production drivers (O(realms)):
 *  - each slot keeps a linear "contribution" vector (raw output of the 30 goods at ideaMul 1 / no green,
 *    desert farmland, k, strata pop…); the realm aggregate is the running sum of its slots' vectors.
 *  - daily(): slots on the day's cycle slot (i ≡ day mod 30) only get an ownership check (int compare);
 *    a slot is re-measured (grid + pop) once a year (its month bucket), or at once when it changes
 *    owner / is freed / is reused. So the daily cost is ~N/30 int compares + ~N/360 refreshes.
 *  - realmMonth(): goods = drivers × Ideas × Saara Verde; crafts from the realm store; army draw;
 *    survival/comfort/luxury baskets on the realm totals; SoL per stratum; head tax; instrução;
 *    spoilage — all accumulated into the host Realm's *Cur ledgers, so prices (the realm's Feira), the
 *    budget, army supply and history run unchanged in index.ts realmMonth.
 *
 * Determinism: no RNG; contributions are a pure function of saved per-slot inputs (k, strata shares,
 * stage, cell), so load() recomputes them bit-identically; the float64 realm sums are saved as is.
 * No per-day allocation (typed arrays, scratch vectors).
 */
import type { PolityId, StateCodec, StateReader, StateWriter } from "../types";
import { fnv } from "../society/dmath";
import { ECON_CYCLE_DAYS, GOOD, GOOD_COUNT, type EconEvent, type EconomyDeps, type GoodId } from "./types";

const G = GOOD_COUNT;
/** Contribution layout: [0, G) raw goods, then the extras below. */
const X_DESERT = G;
const X_K = G + 1;
const X_KA = G + 2;
const X_KL = G + 3;
const X_POP = G + 4; // + stratum 0..2
const X_BIG = G + 7;
const X_N = G + 8;
export const BASE_D = G + 9;

const SPOIL = new Float32Array([0.06, 0.25, 0.15, 0.3, 0, 0.01, 0, 0, 0.02, 0.02, 0, 0, 0, 0, 0.02, 0, 0, 0.01, 0.01, 0.01, 0.01, 0, 0.3, 0.04, 0.01, 0, 0, 0, 0, 0.01]);
const HEAD_TAX = [0, 0.05, 0.1, 0.2, 0.35];
const WAGE_FLOOR = [1, 1.6, 3];
const EXPECTED_SOL = [4, 5.5, 7];

/** The host realm ledger fields the baseline writes (index.ts Realm, structural). */
export interface BaseRealm {
  id: PolityId;
  price: Float32Array;
  prodCur: Float32Array;
  consCur: Float32Array;
  stockCur: Float32Array;
  supCur: Float32Array;
  demCur: Float32Array;
  goodTax: Int16Array;
  stratumTax: Uint8Array;
  prodTax: number;
  armyNeed: Float32Array;
  armyGot: Float32Array;
  armyPerKPop: number;
  strataPopCur: Float32Array;
  solPopCur: Float32Array;
  instrCur: number;
  headCur: number;
  goodsCur: number;
  prodTaxCur: number;
  subsCur: number;
  ideaMul: number;
  /** Months the books of this sampled month stand for (index.ts LOD period; 1 if absent). */
  lodMonths?: number;
}
/** The host slot arrays the baseline reads. */
export interface BaseSlots {
  n: number;
  sid: Int32Array;
  pol: Int32Array;
  strataShare: Float32Array;
}

interface Agg {
  id: PolityId;
  drv: Float64Array;
  stock: Float64Array;
  sol: Float64Array;
  instr: number;
  famine: number;
  famineYear: number;
}

/** Scratch (no per-month allocation). */
const PROD = new Float64Array(G);
const CONS = new Float64Array(G);
const CONTRIB = new Float32Array(BASE_D);

/** Pure contribution of one town (same formulas as the old per-settlement baseline). */
export function slotContribution(grid: EconomyDeps["grid"], cell: number, pop: number, shC: number, shA: number, shL: number, stage: number, out: Float32Array): void {
  out.fill(0);
  const k = pop / 1000;
  if (k <= 0) return;
  const fert = grid.fertility[cell] ?? 0;
  const coast = grid.coastKm[cell] <= 15;
  const river = grid.river[cell];
  const moist = grid.moisture[cell] / 255;
  const slope = grid.slope[cell] / 255;
  const temp = grid.tempC[cell];
  const farm = k * shC;
  out[GOOD.grao] = farm * 4.4 * (0.25 + fert);
  out[GOOD.peixe] = coast ? farm * 0.9 : river >= 4 ? farm * 0.45 : 0;
  out[GOOD.gado] = farm * 0.35 * (0.4 + (1 - slope) * (1 - fert));
  out[GOOD.frutas] = temp > 12 ? farm * 0.3 * moist : 0;
  out[GOOD.sal] = coast ? k * 0.14 : k * 0.04 * (1 - moist);
  out[GOOD.madeira] = k * 0.4 * moist;
  out[GOOD.pedra] = k * 0.2 * (0.2 + slope);
  out[GOOD.argila] = river > 0 ? k * 0.2 : 0;
  out[GOOD.la] = farm * 0.12 * (1 - fert);
  out[GOOD.linho] = farm * 0.1 * fert;
  out[GOOD.cavalos] = temp < 18 && moist < 0.45 ? farm * 0.04 * (1 - slope) : farm * 0.008;
  const elev = grid.elevM[cell];
  const rough = elev > 500 || slope > 0.06 ? Math.min(1, 0.2 + elev / 2500 + slope) : 0;
  out[GOOD.ferro] = k * 0.06 * rough;
  out[GOOD.cobre] = k * 0.04 * rough;
  out[GOOD.estanho] = k * 0.008 * rough * (temp < 15 ? 1 : 0.3);
  out[X_DESERT] = temp > 18 && moist < 0.2 ? farm : 0;
  out[X_K] = k;
  out[X_KA] = k * shA;
  out[X_KL] = k * shL;
  out[X_POP] = pop * shC;
  out[X_POP + 1] = pop * shA;
  out[X_POP + 2] = pop * shL;
  out[X_BIG] = stage >= 3 ? pop : 0;
  out[X_N] = 1;
}

export interface EconBaseline {
  /** Slot bookkeeping for the day's cycle slot (call once per day, before the settlement loop). */
  daily(st: BaseSlots, day: number): void;
  /** Aggregated month of a tier-0 realm (call right before index.ts realmMonth). */
  realmMonth(st: BaseSlots, r: BaseRealm, day: number): void;
  readonly codec: StateCodec;
  checksum(): number;
  drainEvents(): EconEvent[];
  /** View/debug: realm aggregate (k, towns) or null. */
  realmInfo(p: PolityId): { k: number; towns: number; sol: number[]; instr: number } | null;
  /** Wall ms of the last daily+realm months (view only). */
  readonly stats: { refreshes: number; realmMonths: number };
}

export function createBaseline(getDeps: () => EconomyDeps | null): EconBaseline {
  let cap = 0;
  let slotSid = new Int32Array(0);
  let slotOwner = new Int32Array(0);
  let slotIn = new Float32Array(0); // k-inputs per slot: pop, shC, shA, shL, stage, cell
  let contrib = new Float32Array(0);
  const IN = 6;
  const aggs = new Map<PolityId, Agg>();
  let aggList: Agg[] = [];
  let events: EconEvent[] = [];
  const stats = { refreshes: 0, realmMonths: 0 };

  function ensureCap(n: number): void {
    if (n <= cap) return;
    let c = Math.max(256, cap);
    while (c < n) c *= 2;
    const a = new Int32Array(c).fill(-1);
    a.set(slotSid);
    slotSid = a;
    const b = new Int32Array(c);
    b.set(slotOwner);
    slotOwner = b;
    const i = new Float32Array(c * IN);
    i.set(slotIn);
    slotIn = i;
    const ct = new Float32Array(c * BASE_D);
    ct.set(contrib);
    contrib = ct;
    cap = c;
  }
  function aggOf(p: PolityId): Agg {
    let a = aggs.get(p);
    if (!a) {
      a = { id: p, drv: new Float64Array(BASE_D), stock: new Float64Array(G), sol: new Float64Array([5, 5, 5]), instr: 0, famine: 0, famineYear: -32768 };
      aggs.set(p, a);
      aggList.push(a);
    }
    return a;
  }
  function addTo(p: PolityId, slot: number, sign: number): void {
    const d = aggOf(p).drv;
    const o = slot * BASE_D;
    for (let j = 0; j < BASE_D; j++) d[j] += sign * contrib[o + j];
  }
  function compute(slot: number): void {
    const d = getDeps();
    const o = slot * IN;
    if (!d) return;
    slotContribution(d.grid, slotIn[o + 5], slotIn[o], slotIn[o + 1], slotIn[o + 2], slotIn[o + 3], slotIn[o + 4], CONTRIB);
    contrib.set(CONTRIB, slot * BASE_D);
  }
  /** Re-measure a slot (pop/stage/shares/cell from the live settlement). */
  function refresh(st: BaseSlots, slot: number): void {
    const d = getDeps();
    if (!d) return;
    if (slotSid[slot] >= 0) addTo(slotOwner[slot], slot, -1);
    slotSid[slot] = -1;
    const id = st.sid[slot];
    if (id < 0) return;
    const s = d.settlement(id);
    if (!s) return;
    const o = slot * IN;
    slotIn[o] = s.pop;
    slotIn[o + 1] = st.strataShare[slot * 3];
    slotIn[o + 2] = st.strataShare[slot * 3 + 1];
    slotIn[o + 3] = st.strataShare[slot * 3 + 2];
    slotIn[o + 4] = s.stage;
    slotIn[o + 5] = s.cell;
    compute(slot);
    slotSid[slot] = id;
    slotOwner[slot] = st.pol[slot];
    addTo(slotOwner[slot], slot, 1);
    stats.refreshes++;
  }

  function daily(st: BaseSlots, day: number): void {
    ensureCap(st.n);
    if (day % 360 === 0) prune();
    const cyc = day % ECON_CYCLE_DAYS;
    const bucket = Math.floor(day / ECON_CYCLE_DAYS) % 12;
    // Slots on this cycle slot: freed / reused / transferred at once; a yearly re-measure per bucket.
    for (let i = cyc; i < cap; i += ECON_CYCLE_DAYS) {
      const live = i < st.n ? st.sid[i] : -1;
      const had = slotSid[i];
      if (live < 0) {
        if (had >= 0) {
          addTo(slotOwner[i], i, -1);
          slotSid[i] = -1;
        }
        continue;
      }
      if (had !== live || ((i / ECON_CYCLE_DAYS) | 0) % 12 === bucket) refresh(st, i);
      else if (slotOwner[i] !== st.pol[i]) {
        // Conquest: the town's output moves with it (no re-measure needed).
        addTo(slotOwner[i], i, -1);
        slotOwner[i] = st.pol[i];
        addTo(slotOwner[i], i, 1);
      }
    }
  }

  /** Drop realms with no towns left (deterministic order kept). */
  function prune(): void {
    let w = 0;
    for (let k = 0; k < aggList.length; k++) {
      const a = aggList[k];
      if (a.drv[X_N] >= 0.5) aggList[w++] = a;
      else aggs.delete(a.id);
    }
    aggList.length = w;
  }

  function seedRealm(st: BaseSlots, a: Agg): void {
    // A realm not yet measured (new secession, first month): measure its towns now (rare path).
    for (let i = 0; i < st.n; i++) if (st.sid[i] >= 0 && st.pol[i] === a.id && slotSid[i] !== st.sid[i]) refresh(st, i);
    a.stock[GOOD.grao] = Math.max(a.stock[GOOD.grao], a.drv[X_K] * 9);
  }

  function realmMonth(st: BaseSlots, r: BaseRealm, day: number): void {
    const d = getDeps();
    if (!d) return;
    ensureCap(st.n);
    const a = aggOf(r.id);
    if (a.drv[X_N] < 0.5) seedRealm(st, a);
    const drv = a.drv;
    const K = Math.max(0, drv[X_K]);
    if (K <= 1e-6) return;
    stats.realmMonths++;
    const stock = a.stock;
    const ideaMul = r.ideaMul;
    const green = d.saharaGreen() * 0.4;
    const desert = Math.max(0, drv[X_DESERT]);
    for (let g = 0; g < G; g++) {
      PROD[g] = drv[g] > 0 ? drv[g] : 0;
      CONS[g] = 0;
    }
    PROD[GOOD.grao] = (PROD[GOOD.grao] + desert * 4.4 * green) * ideaMul;
    PROD[GOOD.gado] += desert * 0.35 * green;
    PROD[GOOD.ferro] *= ideaMul;
    const kA = Math.max(0, drv[X_KA]);
    const kL = Math.max(0, drv[X_KL]);
    const shA = kA / K;
    const shL = kL / K;
    const shC = Math.max(0, 1 - shA - shL);
    // Crafts (artesãos), bounded by the raw goods in store.
    const art = kA * (1 + 0.5 * a.instr) * ideaMul;
    craft(stock, art, GOOD.tecidos, 0.5, PROD[GOOD.la] >= PROD[GOOD.linho] ? GOOD.la : GOOD.linho, 1.5);
    craft(stock, art, GOOD.ceramica, 0.6, GOOD.argila, 1);
    craft(stock, art, GOOD.ferramentas, 0.15, GOOD.ferro, 0.8);
    craft(stock, art, GOOD.armas, 0.12, GOOD.ferro, 1);
    craft(stock, art, GOOD.moveis, 0.08, GOOD.madeira, 2);
    craft(stock, art, GOOD.pao, 0.4, GOOD.grao, 0.8);
    craft(stock, art, GOOD.vinho, 0.2, GOOD.frutas, 1.2);
    if (shL > 0.02) craft(stock, art, GOOD.papel, 0.05, GOOD.linho, 1);
    for (let g = 0; g < G; g++) stock[g] += PROD[g] - CONS[g];
    // Army draw (§8).
    const armyK = r.armyPerKPop * K;
    if (armyK > 0)
      for (let i = 0; i < ARMY_ROWS.length; i += 2) {
        const g = ARMY_ROWS[i];
        const q = ARMY_ROWS[i + 1] * armyK;
        const got = Math.min(q, Math.max(0, stock[g]));
        stock[g] -= got;
        CONS[g] += got;
        r.armyNeed[i >> 1] += q;
        r.armyGot[i >> 1] += got;
        r.demCur[g] += q;
      }
    // Baskets on the realm totals.
    const sat = survival(stock, K, r);
    const upper = shA + shL;
    const comfort = (take(stock, GOOD.ceramica, K * (0.1 + upper * 0.3), r) + take(stock, GOOD.vinho, K * (0.2 + upper * 0.3), r) + take(stock, GOOD.gado, K * 0.3, r) + (upper > 0.05 ? take(stock, GOOD.papel, K * upper * 0.1, r) : 1) + take(stock, GOOD.moveis, K * upper * 0.05, r)) / 5;
    const kLux = K * (shA * 0.3 + shL);
    const lux = upper > 0.05 && kLux > 0 ? (take(stock, GOOD.joias, kLux * 0.02, r) + take(stock, GOOD.especiarias, kLux * 0.03, r) + take(stock, GOOD.seda, kLux * 0.01, r) + take(stock, GOOD.incenso, kLux * 0.02, r) + take(stock, GOOD.cavalos, kLux * 0.01, r)) / 5 : 0;
    const sol = 4 * sat + 4 * comfort + 2 * lux;
    const wageBase = 3.05 * r.price[GOOD.grao] + 0.1 * r.price[GOOD.sal] + 0.1 * r.price[GOOD.tecidos];
    for (let c = 0; c < 3; c++) {
      const target = c === 0 ? sol : Math.min(10, sol + c * 0.8);
      a.sol[c] += (target - a.sol[c]) * 0.3;
      const pc = Math.max(0, drv[X_POP + c]);
      r.strataPopCur[c] += pc;
      r.solPopCur[c] += pc * a.sol[c];
      const income = (pc / 1000) * WAGE_FLOOR[c] * wageBase * (c === 0 ? 0.35 : 1);
      r.headCur += income * HEAD_TAX[r.stratumTax[c]];
    }
    // Instrução (letrados teach; big towns a little more).
    const big = Math.max(0, drv[X_BIG]) / (K * 1000);
    const it = Math.min(1, shL * 4 + big * 0.05);
    a.instr += (it - a.instr) * 0.05;
    r.instrCur += a.instr * K * 1000;
    // Spoilage + storage cap, ledgers, goods/production taxes.
    const tp = r.prodTax / 100;
    for (let g = 0; g < G; g++) {
      let v = stock[g];
      if (v < 0) v = 0;
      v *= 1 - SPOIL[g];
      const capQ = Math.max(4, (PROD[g] + CONS[g]) * 12);
      if (v > capQ) v = capQ;
      stock[g] = v;
      r.prodCur[g] += PROD[g];
      r.consCur[g] += CONS[g];
      r.stockCur[g] += v;
      r.supCur[g] += PROD[g];
      const sold = PROD[g] * 0.5 * r.price[g];
      const tg = r.goodTax[g];
      if (tg > 0) r.goodsCur += (sold * tg) / 100;
      else if (tg < 0) r.subsCur += (sold * -tg) / 100;
      r.prodTaxCur += sold * 0.2 * tp;
    }
    // SoL effects on the capital (realm-wide proxy); hunger thins every town (rare full pass).
    const mo = r.lodMonths && r.lodMonths > 1 ? r.lodMonths : 1;
    const cap0 = d.capitalOf(r.id);
    const meanSol = a.sol[0] * shC + a.sol[1] * shA + a.sol[2] * shL;
    const exp = EXPECTED_SOL[0] * shC + EXPECTED_SOL[1] * shA + EXPECTED_SOL[2] * shL;
    if (cap0) d.addLoyalty(cap0, Math.max(-1.5, Math.min(1, (meanSol - exp) * 0.05)) * mo);
    if (sat < 0.6) {
      const loss = Math.min(0.3, (0.6 - sat) * 0.01 * mo);
      for (let i = 0; i < st.n; i++)
        if (st.sid[i] >= 0 && st.pol[i] === r.id) {
          const s = d.settlement(st.sid[i]);
          if (s) d.addPop(s.id, -loss * s.pop);
        }
    }
    if (sat < 0.4) {
      if (a.famine < 255) a.famine++;
      const y = Math.floor(day / 360);
      if (a.famine === 2 && a.famineYear !== y && drv[X_BIG] > 0) {
        a.famineYear = y;
        const s = cap0 ? d.settlement(cap0) : null;
        if (s) events.push({ type: "famine", polityId: r.id, settlementId: s.id, day, lon: s.lon, lat: s.lat });
      }
    } else a.famine = 0;
  }

  function craft(stock: Float64Array, art: number, out: GoodId, rate: number, inp: GoodId, per: number): void {
    const want = art * rate;
    const have = stock[inp] + PROD[inp] - CONS[inp];
    const made = Math.min(want, have / per);
    if (made <= 0) return;
    PROD[out] += made;
    CONS[inp] += made * per;
  }
  function take(stock: Float64Array, g: number, q: number, r: BaseRealm): number {
    r.demCur[g] += q;
    if (q <= 0) return 1;
    const got = Math.min(q, Math.max(0, stock[g]));
    stock[g] -= got;
    CONS[g] += got;
    return got / q;
  }
  function eat(stock: Float64Array, g: number, factor: number, left: number, r: BaseRealm): number {
    if (left <= 0) return 0;
    const want = left / factor;
    r.demCur[g] += want * 0.25;
    const got = Math.min(want, Math.max(0, stock[g]));
    stock[g] -= got;
    CONS[g] += got;
    return left - got * factor;
  }
  function survival(stock: Float64Array, k: number, r: BaseRealm): number {
    const food = k * 3.05;
    let left = food;
    left = eat(stock, GOOD.pao, 1.3, left, r);
    left = eat(stock, GOOD.peixe, 1.1, left, r);
    left = eat(stock, GOOD.grao, 1, left, r);
    left = eat(stock, GOOD.frutas, 0.8, left, r);
    left = eat(stock, GOOD.gado, 1.5, left, r);
    const foodSat = 1 - left / food;
    const salt = take(stock, GOOD.sal, k * 0.11, r);
    const want = k * 0.12;
    const dc = take(stock, GOOD.tecidos, want, r) * want;
    let raw = want - dc;
    const dl = Math.min(raw / 0.4, Math.max(0, stock[GOOD.la]));
    stock[GOOD.la] -= dl;
    CONS[GOOD.la] += dl;
    raw -= dl * 0.4;
    const cloth = 1 - raw / want;
    return Math.max(0, Math.min(1, foodSat * 0.85 + salt * 0.07 + cloth * 0.08));
  }

  const codec: StateCodec = {
    version: 1,
    save(w: StateWriter) {
      w.i32(cap);
      if (cap) {
        w.array(slotSid);
        w.array(slotOwner);
        w.array(slotIn);
      }
      w.i32(aggList.length);
      for (const a of aggList) {
        w.i32(a.id);
        w.array(a.drv);
        w.array(a.stock);
        w.array(a.sol);
        w.f64(a.instr);
        w.i32(a.famine);
        w.i32(a.famineYear);
      }
    },
    load(rd: StateReader) {
      const c = rd.i32();
      cap = 0;
      slotSid = new Int32Array(0);
      slotOwner = new Int32Array(0);
      slotIn = new Float32Array(0);
      contrib = new Float32Array(0);
      ensureCap(c);
      if (c) {
        rd.arrayInto(slotSid);
        rd.arrayInto(slotOwner);
        rd.arrayInto(slotIn);
        // Contributions are a pure function of the saved inputs: bit-identical after a load.
        for (let i = 0; i < c; i++) if (slotSid[i] >= 0) compute(i);
      }
      aggs.clear();
      aggList = [];
      const n = rd.i32();
      for (let k = 0; k < n; k++) {
        const a = aggOf(rd.i32());
        rd.arrayInto(a.drv);
        rd.arrayInto(a.stock);
        rd.arrayInto(a.sol);
        a.instr = rd.f64();
        a.famine = rd.i32();
        a.famineYear = rd.i32();
      }
      events = [];
    },
  };

  return {
    daily,
    realmMonth,
    codec,
    checksum() {
      let h = 0x9e3779b9;
      for (const a of aggList) {
        h = fnv(h, a.id);
        h = fnv(h, Math.round(a.drv[X_K] * 1000));
        h = fnv(h, Math.round(a.drv[GOOD.grao] * 1000));
        for (let g = 0; g < G; g += 3) h = fnv(h, Math.round(a.stock[g] * 100));
        h = fnv(h, Math.round(a.sol[0] * 1000));
        h = fnv(h, Math.round(a.instr * 1e5));
      }
      return h >>> 0;
    },
    drainEvents() {
      if (!events.length) return events;
      const e = events;
      events = [];
      return e;
    },
    realmInfo(p) {
      const a = aggs.get(p);
      return a ? { k: a.drv[X_K], towns: Math.round(a.drv[X_N]), sol: [a.sol[0], a.sol[1], a.sol[2]], instr: a.instr } : null;
    },
    stats,
  };
}

/** ARMY_NEED flattened [good, per-k-men, …] (mirrors index.ts ARMY_NEED; set by setArmyRows). */
let ARMY_ROWS: number[] = [];
export function setBaselineArmyRows(rows: readonly (readonly [number, number, number])[]): void {
  ARMY_ROWS = [];
  for (const r of rows) ARMY_ROWS.push(r[0], r[1]);
}
