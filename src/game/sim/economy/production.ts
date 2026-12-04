/**
 * M4 econ-core — per-settlement economic state (SoA slots) and the monthly production step
 * (docs/M4-SPEC.md §4). Pure functions over `EconCore`; `index.ts` (econ-integration) owns the
 * cadence and wires the market / fiscal ports (econ-market). Deterministic: only + − × ÷ sqrt floor,
 * typed arrays, no per-day allocation (module scratch buffers), lots ordered by selection (no sort).
 *
 * Money model: the settlement stock is the city's share of its Feira's goods. A lot SELLS its output
 * into the stock at the Feira price (revenue) and BUYS its inputs out of it (port.take: own stock
 * first, then the Feira); wages go to the strata, who buy their baskets (pops.ts). Crown profit goes
 * to the Tesouro through the fiscal port; organic lots (owner 1/2) feed their stratum's savings.
 */
import {
  AREA_POTENTIAL_COUNT,
  DEPOSIT_REACH_KM,
  ECON_CYCLE_DAYS,
  GOOD,
  GOOD_COUNT,
  LOTS_BY_STAGE,
  MAX_BUILDING_LEVEL,
  MAX_LOTS,
  STRATA_COUNT,
  TAX_RELIEF_MUL,
  type BuildingDef,
  type Deposit,
  type EconEvent,
  type EconomyDeps,
  type EconSettlementView,
} from "./types";
import { BASE_PRICE, BUILDINGS, GOODS, IDEA_BOOSTS, NEEDS, START_FERRAMENTAS, START_MADEIRA, START_PEDRA, STRATA } from "./catalog";
import { IDEAS } from "../ideas/catalog";
import { cosDeg, fnvWord, FNV_OFFSET } from "../world/math";
import type { StateReader, StateWriter } from "../types";

// ---------------------------------------------------------------------------------------------
// Ports (implemented by econ-market; local fallbacks below keep econ-core runnable alone)
// ---------------------------------------------------------------------------------------------

/** Feira access for one settlement slot. All quantities in units, prices in moedas/unit. */
export interface EconMarketPort {
  /** Current Feira price of a good for this slot (fallback: local scarcity price). */
  price(slot: number, feira: number, good: number): number;
  /**
   * Take up to `qty` of `good` for this slot: from its own stock (st.stock) first, then from other
   * cities of the Feira (the port moves those units). Records the full `qty` as Feira demand.
   * Returns the units obtained (already removed from the stocks; NOT added to this slot's stock).
   */
  take(slot: number, feira: number, good: number, qty: number): number;
  /** `qty` was just produced into this slot's stock (Feira supply accounting). */
  offer(slot: number, feira: number, good: number, qty: number): void;
}

/** Realm taxes and the Tesouro (econ-market fiscal.ts). */
export interface EconFiscalPort {
  /** Head tax share of a stratum's income (0..0.35). */
  headTaxRate(polity: number, stratum: number): number;
  /** Production tax share of positive lot profit (0..0.5). */
  productionTaxRate(polity: number): number;
  /** Per-good rate as a fraction (−5..+5): >0 tax, <0 subsidy. */
  goodRate(polity: number, good: number): number;
  /** Money into the Tesouro, by budget line. */
  collect(polity: number, line: EconIncomeLine, amount: number): void;
  /** Money out of the Tesouro by budget line; returns the amount actually paid (≤ amount). */
  pay(polity: number, line: EconExpenseLine, amount: number): number;
  /** View-only: the untaxed base of a tax this month (stratum income, good use, lot profit) for the live forecast. */
  noteBase?(polity: number, line: "capitacao" | "bens" | "producao", key: number, base: number): void;
}
export type EconIncomeLine = "capitacao" | "producao" | "bens" | "coroa";
export type EconExpenseLine = "subsidios" | "obras" | "corte";

export interface EconCoreCtx {
  deps: EconomyDeps;
  market: EconMarketPort;
  fiscal: EconFiscalPort;
  /** Events for the Chronicle (pushed only on rare transitions). */
  events: EconEvent[];
  /** True once the Silêncio fell (blocks preSilence methods and pre-Silence boosts). */
  silenced: boolean;
  /**
   * M5 Orçamento por setor multipliers of the settlement's realm (budget.ts; 1 = default 60 %):
   * construction pace, crown building upkeep, Instrução rate and target. Optional: absent = 1.
   */
  buildPace?: number;
  obrasMul?: number;
  eduRate?: number;
  eduTarget?: number;
  /**
   * M5 Teia (docs/M5-TEIA-SPEC.md §7): the crown build order being applied asked for the national
   * stock (buildInLot.national). Set around applyLotOrder only.
   */
  national?: boolean;
  /**
   * M5 Teia: the realm's live towns as the build-goods sourcing sees them (freight.ts planSourcing) and
   * the web km between Feiras. Crown orders only (rare): built on demand. Absent = own celeiro only.
   */
  sourcing?: (p: number, targetSid: number) => EconSourcing | null;
  /** A level finished (Porto / Mercado re-shape the Teia). */
  onBuildingDone?: (polity: number, building: number, level: number) => void;
}

/** M5 Teia: input of planSourcing for one crown build (index.ts builds it). */
export interface EconSourcing {
  target: import("./freight").SourcingTown;
  towns: import("./freight").SourcingTown[];
  webKm: (fromFeira: number, toFeira: number) => number;
}

// ---------------------------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------------------------

/** Working share of a stratum's people (the rest are children, elders, carers). */
export const LABOR_SHARE = 0.6;
/** Workshop closure: months of loss with staff < 0.3. */
const CLOSE_AFTER_MONTHS = 6;
/** Household knapping (see produceSlot): stone tools a month per 1000 people, and the reserve it fills. */
const KNAP_PER_KPOP = 0.25;
const KNAP_RESERVE = 12;
const WAGE_UP = 1.03;
const WAGE_DOWN = 0.97;
const WAGE_CAP_MUL = 3;
export const LOT_OWNER_CROWN = 0;
/** Point deposits cached per slot (nearest within reach). */
export const SLOT_DEPOSITS = 6;

// ---------------------------------------------------------------------------------------------
// Static tables (flattened once from the catalog)
// ---------------------------------------------------------------------------------------------

export interface CoreTables {
  basePrice: Float32Array;
  spoil: Float32Array;
  spoilStored: Float32Array;
  /** Per building, per method: required idea index (−1 = none). */
  methodIdea: Int8Array[];
  buildingIdea: Int8Array;
  /** Boosts flattened per building: [start, end) into boostIdea/boostBonus/boostPre. */
  boostStart: Int32Array;
  boostEnd: Int32Array;
  boostIdea: Int8Array;
  boostBonus: Float32Array;
  boostPre: Uint8Array;
  /** Building kind code: 0 extracao, 1 oficina, 2 instituicao. */
  kind: Uint8Array;
  /** Area potential index (−1 = deposit source / none). */
  areaKey: Int8Array;
  /** Deposit goods mask (bit per good) for deposit-bound extraction. */
  depositGoods: Uint32Array;
  /** Obra points per level. */
  obra: Float32Array;
  ideaIndex: Map<string, number>;
  /** Survival basket cost weights are computed live; these are the need tables. */
  needStart: Int32Array;
  needEnd: Int32Array;
  needGood: Int8Array;
  needFactor: Float32Array;
  /** Basket lines per stratum × tier: [start,end) into lineNeed/lineQty. Index = s*3+tier. */
  lineStart: Int32Array;
  lineEnd: Int32Array;
  lineNeed: Int16Array;
  lineQty: Float32Array;
}

let TABLES: CoreTables | null = null;

const PRE_SILENCE_IDEAS = new Set(["hidromancia", "geomancia", "astromancia", "escritaViva"]);

export function coreTables(): CoreTables {
  if (TABLES) return TABLES;
  const ideaIndex = new Map<string, number>();
  for (let i = 0; i < IDEAS.length; i++) ideaIndex.set(IDEAS[i].key, i);
  const idx = (k: string | null): number => (k == null ? -1 : (ideaIndex.get(k) ?? -2));
  const nb = BUILDINGS.length;
  const basePrice = new Float32Array(GOOD_COUNT);
  const spoil = new Float32Array(GOOD_COUNT);
  const spoilStored = new Float32Array(GOOD_COUNT);
  for (const g of GOODS) {
    basePrice[g.id] = g.basePrice;
    spoil[g.id] = g.spoil;
    spoilStored[g.id] = g.spoilStored;
  }
  const methodIdea: Int8Array[] = [];
  const buildingIdea = new Int8Array(nb);
  const kind = new Uint8Array(nb);
  const areaKey = new Int8Array(nb).fill(-1);
  const depositGoods = new Uint32Array(nb);
  const obra = new Float32Array(nb);
  const boostStart = new Int32Array(nb);
  const boostEnd = new Int32Array(nb);
  const bi: number[] = [];
  const bb: number[] = [];
  const bp: number[] = [];
  for (let b = 0; b < nb; b++) {
    const d = BUILDINGS[b];
    const mi = new Int8Array(d.methods.length);
    for (let m = 0; m < d.methods.length; m++) mi[m] = idx(d.methods[m].idea);
    methodIdea.push(mi);
    buildingIdea[b] = idx(d.idea);
    kind[b] = d.kind === "extracao" ? 0 : d.kind === "oficina" ? 1 : 2;
    if (d.source?.type === "area") {
      const keys = ["campos", "pasto", "pomar", "pesca", "mata", "rocha", "barro"];
      areaKey[b] = keys.indexOf(d.source.potential);
    } else if (d.source?.type === "deposit") {
      let mask = 0;
      for (const g of d.source.goods) mask |= 1 << g;
      depositGoods[b] = mask >>> 0;
    }
    obra[b] = d.cost.obra;
    boostStart[b] = bi.length;
    for (const ib of IDEA_BOOSTS) {
      const hit = (ib.building != null && ib.building === d.key) || (ib.building == null && ib.kind != null && ib.kind === d.kind);
      if (!hit) continue;
      const ii = idx(ib.idea);
      if (ii < 0) continue;
      bi.push(ii);
      bb.push(ib.bonus);
      bp.push(PRE_SILENCE_IDEAS.has(ib.idea) ? 1 : 0);
    }
    boostEnd[b] = bi.length;
  }
  // Needs.
  const needList = (Array.isArray(NEEDS) ? NEEDS : Object.values(NEEDS as object)) as {
    key: string;
    goods: { good: number; factor: number }[];
  }[];
  const needKey = new Map<string, number>();
  const ns: number[] = [];
  const ne: number[] = [];
  const ng: number[] = [];
  const nf: number[] = [];
  needList.forEach((n, i) => {
    needKey.set(n.key, i);
    ns.push(ng.length);
    for (const g of n.goods) {
      ng.push(g.good);
      nf.push(g.factor);
    }
    ne.push(ng.length);
  });
  const ls: number[] = [];
  const le: number[] = [];
  const ln: number[] = [];
  const lq: number[] = [];
  const tiers = ["sobrevivencia", "conforto", "luxo"] as const;
  for (let s = 0; s < STRATA_COUNT; s++) {
    const sd = STRATA[s];
    for (let t = 0; t < 3; t++) {
      ls.push(ln.length);
      for (const line of sd.baskets[tiers[t]]) {
        const k = needKey.get(line.need);
        if (k === undefined) continue;
        ln.push(k);
        lq.push(line.qty);
      }
      le.push(ln.length);
    }
  }
  TABLES = {
    basePrice,
    spoil,
    spoilStored,
    methodIdea,
    buildingIdea,
    boostStart,
    boostEnd,
    boostIdea: Int8Array.from(bi),
    boostBonus: Float32Array.from(bb),
    boostPre: Uint8Array.from(bp),
    kind,
    areaKey,
    depositGoods,
    obra,
    ideaIndex,
    needStart: Int32Array.from(ns),
    needEnd: Int32Array.from(ne),
    needGood: Int8Array.from(ng),
    needFactor: Float32Array.from(nf),
    lineStart: Int32Array.from(ls),
    lineEnd: Int32Array.from(le),
    lineNeed: Int16Array.from(ln),
    lineQty: Float32Array.from(lq),
  };
  return TABLES;
}

function hasIdea(mask: number, idea: number): boolean {
  return idea === -1 || (idea >= 0 && ((mask >>> idea) & 1) === 1);
}

/** Bit m = method m of building b usable with the realm's Ideas (and Silêncio state). */
export function methodsMask(b: number, ideasMask: number, silenced = false): number {
  const T = coreTables();
  if (!hasIdea(ideasMask, T.buildingIdea[b])) return 0;
  const mi = T.methodIdea[b];
  const methods = BUILDINGS[b].methods;
  let out = 0;
  for (let m = 0; m < mi.length; m++) {
    if (silenced && methods[m].preSilence) continue;
    if (hasIdea(ideasMask, mi[m])) out |= 1 << m;
  }
  return out;
}

/** 1 + Σ applicable IdeaBoost for a building. */
export function ideaMul(b: number, ideasMask: number, silenced: boolean): number {
  const T = coreTables();
  let m = 1;
  for (let i = T.boostStart[b]; i < T.boostEnd[b]; i++) {
    if (silenced && T.boostPre[i] === 1) continue;
    if (hasIdea(ideasMask, T.boostIdea[i])) m += T.boostBonus[i];
  }
  return m;
}

// ---------------------------------------------------------------------------------------------
// State (SoA) — layout documented in types.ts
// ---------------------------------------------------------------------------------------------

export interface EconCore {
  /** Slot capacity (arrays sized for it). */
  cap: number;
  /** Highest used slot + 1. */
  count: number;
  /** settlement id → slot (−1 none); grown by doubling. */
  slotOf: Int32Array;
  /** slot → settlement id (−1 = free). */
  slotId: Int32Array;
  stock: Float32Array;
  produced: Float32Array;
  consumed: Float32Array;
  /** This month's accumulators (swapped into produced/consumed at the end of the slot's cycle). */
  producedCur: Float32Array;
  consumedCur: Float32Array;
  area: Uint8Array;
  lotBuilding: Int8Array;
  lotLevel: Uint8Array;
  lotMethod: Uint8Array;
  lotDeposit: Int32Array;
  lotStaff: Float32Array;
  lotEff: Float32Array;
  lotProfit: Float32Array;
  lotBuild: Float32Array;
  lotOwner: Uint8Array;
  lotLoss: Uint8Array;
  strataShare: Float32Array;
  sol: Float32Array;
  wage: Float32Array;
  savings: Float32Array;
  employed: Float32Array;
  /** Last month's money income per stratum (wages + organic profit), moedas. */
  income: Float32Array;
  /** Last month's basket satisfaction per stratum × tier (slot×9). */
  basketSat: Float32Array;
  instrucao: Float32Array;
  obraCap: Float32Array;
  /** Institution outputs last month. */
  instPts: Float32Array;
  fe: Float32Array;
  lealdade: Float32Array;
  armazem: Float32Array;
  comercio: Float32Array;
  obraBonus: Float32Array;
  lume: Float32Array;
  feira: Uint16Array;
  lastSlotDay: Int32Array;
  /** Owner realm cached at the last cycle. */
  polity: Int32Array;
  /** Consecutive months of famine (survival < 0.4). */
  famine: Uint8Array;
  /** Months processed (organic investment every 3rd). */
  months: Uint16Array;
  /** Nearest point deposits within reach (−1 pad), SLOT_DEPOSITS per slot. */
  slotDeps: Int32Array;
  /** Deposits (world-static) and their reserves (owned here: −1 renewable). */
  deposits: Deposit[];
  depReserve: Float64Array;
  /** Deposit → slot*MAX_LOTS+lot exploiting it (−1 = free). */
  depLot: Int32Array;
  /** Per-Feira migration target (best SoL with room): slot, SoL, day written. */
  feiraBestSlot: Int32Array;
  feiraBestSol: Float32Array;
  feiraBestDay: Int32Array;
}

const G = GOOD_COUNT;
const L = MAX_LOTS;
const S = STRATA_COUNT;

function grow<T extends Float32Array | Uint8Array | Int8Array | Int32Array | Uint16Array | Float64Array>(a: T, n: number, fill = 0): T {
  const C = a.constructor as unknown as { new (n: number): T };
  const b = new C(n);
  b.set(a as never);
  if (fill !== 0) b.fill(fill as never, a.length);
  return b;
}

export function createCore(capacity = 256): EconCore {
  const c = Math.max(16, capacity);
  return {
    cap: c,
    count: 0,
    slotOf: new Int32Array(1024).fill(-1),
    slotId: new Int32Array(c).fill(-1),
    stock: new Float32Array(c * G),
    produced: new Float32Array(c * G),
    consumed: new Float32Array(c * G),
    producedCur: new Float32Array(c * G),
    consumedCur: new Float32Array(c * G),
    area: new Uint8Array(c * AREA_POTENTIAL_COUNT),
    lotBuilding: new Int8Array(c * L).fill(-1),
    lotLevel: new Uint8Array(c * L),
    lotMethod: new Uint8Array(c * L),
    lotDeposit: new Int32Array(c * L).fill(-1),
    lotStaff: new Float32Array(c * L),
    lotEff: new Float32Array(c * L),
    lotProfit: new Float32Array(c * L),
    lotBuild: new Float32Array(c * L),
    lotOwner: new Uint8Array(c * L),
    lotLoss: new Uint8Array(c * L),
    strataShare: new Float32Array(c * S),
    sol: new Float32Array(c * S),
    wage: new Float32Array(c * S),
    savings: new Float32Array(c * S),
    employed: new Float32Array(c * S),
    income: new Float32Array(c * S),
    basketSat: new Float32Array(c * 9),
    instrucao: new Float32Array(c),
    obraCap: new Float32Array(c),
    instPts: new Float32Array(c),
    fe: new Float32Array(c),
    lealdade: new Float32Array(c),
    armazem: new Float32Array(c),
    comercio: new Float32Array(c),
    obraBonus: new Float32Array(c),
    lume: new Float32Array(c),
    feira: new Uint16Array(c),
    lastSlotDay: new Int32Array(c).fill(-1),
    polity: new Int32Array(c),
    famine: new Uint8Array(c),
    months: new Uint16Array(c),
    slotDeps: new Int32Array(c * SLOT_DEPOSITS).fill(-1),
    deposits: [],
    depReserve: new Float64Array(0),
    depLot: new Int32Array(0),
    feiraBestSlot: new Int32Array(64).fill(-1),
    feiraBestSol: new Float32Array(64),
    feiraBestDay: new Int32Array(64).fill(-1),
  };
}

function growSlots(st: EconCore, need: number): void {
  if (need <= st.cap) return;
  let c = st.cap;
  while (c < need) c *= 2;
  st.slotId = grow(st.slotId, c, -1);
  st.stock = grow(st.stock, c * G);
  st.produced = grow(st.produced, c * G);
  st.consumed = grow(st.consumed, c * G);
  st.producedCur = grow(st.producedCur, c * G);
  st.consumedCur = grow(st.consumedCur, c * G);
  st.area = grow(st.area, c * AREA_POTENTIAL_COUNT);
  st.lotBuilding = grow(st.lotBuilding, c * L, -1);
  st.lotLevel = grow(st.lotLevel, c * L);
  st.lotMethod = grow(st.lotMethod, c * L);
  st.lotDeposit = grow(st.lotDeposit, c * L, -1);
  st.lotStaff = grow(st.lotStaff, c * L);
  st.lotEff = grow(st.lotEff, c * L);
  st.lotProfit = grow(st.lotProfit, c * L);
  st.lotBuild = grow(st.lotBuild, c * L);
  st.lotOwner = grow(st.lotOwner, c * L);
  st.lotLoss = grow(st.lotLoss, c * L);
  st.strataShare = grow(st.strataShare, c * S);
  st.sol = grow(st.sol, c * S);
  st.wage = grow(st.wage, c * S);
  st.savings = grow(st.savings, c * S);
  st.employed = grow(st.employed, c * S);
  st.income = grow(st.income, c * S);
  st.basketSat = grow(st.basketSat, c * 9);
  st.instrucao = grow(st.instrucao, c);
  st.obraCap = grow(st.obraCap, c);
  st.instPts = grow(st.instPts, c);
  st.fe = grow(st.fe, c);
  st.lealdade = grow(st.lealdade, c);
  st.armazem = grow(st.armazem, c);
  st.comercio = grow(st.comercio, c);
  st.obraBonus = grow(st.obraBonus, c);
  st.lume = grow(st.lume, c);
  st.feira = grow(st.feira, c);
  st.lastSlotDay = grow(st.lastSlotDay, c, -1);
  st.polity = grow(st.polity, c);
  st.famine = grow(st.famine, c);
  st.months = grow(st.months, c);
  st.slotDeps = grow(st.slotDeps, c * SLOT_DEPOSITS, -1);
  st.cap = c;
}

/** Feira-indexed arrays sized for id `f`. */
export function ensureFeira(st: EconCore, f: number): void {
  if (f < st.feiraBestSlot.length) return;
  let n = st.feiraBestSlot.length;
  while (n <= f) n *= 2;
  st.feiraBestSlot = grow(st.feiraBestSlot, n, -1);
  st.feiraBestSol = grow(st.feiraBestSol, n);
  st.feiraBestDay = grow(st.feiraBestDay, n, -1);
}

/** Attach the world's deposits (after generateDeposits); reserves start full. */
export function attachDeposits(st: EconCore, deposits: Deposit[]): void {
  st.deposits = deposits;
  st.depReserve = new Float64Array(deposits.length);
  st.depLot = new Int32Array(deposits.length).fill(-1);
  for (let i = 0; i < deposits.length; i++) st.depReserve[i] = deposits[i].reserve;
}

export function slotOfId(st: EconCore, id: number): number {
  return id >= 0 && id < st.slotOf.length ? st.slotOf[id] : -1;
}

/** Great-circle-ish distance in km (equirectangular, deterministic). */
export function distKm(lon1: number, lat1: number, lon2: number, lat2: number): number {
  let dLon = lon2 - lon1;
  if (dLon > 180) dLon -= 360;
  else if (dLon < -180) dLon += 360;
  const x = dLon * cosDeg((lat1 + lat2) * 0.5) * 111.32;
  const y = (lat2 - lat1) * 110.57;
  return Math.sqrt(x * x + y * y);
}

/** Initial strata shares by stage (spec §4: 92/7/1 aldeia … 80/16/4 cidade). */
function initShares(st: EconCore, slot: number, stage: number): void {
  const o = slot * S;
  const t = stage <= 1 ? 0 : stage >= 3 ? 1 : 0.5;
  st.strataShare[o] = 0.92 - 0.12 * t;
  st.strataShare[o + 1] = 0.07 + 0.09 * t;
  st.strataShare[o + 2] = 0.01 + 0.03 * t;
}

/**
 * Create the slot of a settlement (founding / world load). `area` (AREA_POTENTIAL_COUNT bytes) comes
 * from econ-data's areaPotentials (the caller fills `st.area` at slot×7 after this returns if it
 * prefers). A village (stage ≥ 1) with campos > 0 starts with one Fazenda level 1.
 */
export function addSlot(st: EconCore, s: EconSettlementView, grid: EconomyDeps["grid"] | null, area: Uint8Array | null): number {
  if (s.id >= st.slotOf.length) {
    let n = st.slotOf.length;
    while (n <= s.id) n *= 2;
    st.slotOf = grow(st.slotOf, n, -1);
  }
  const existing = st.slotOf[s.id];
  if (existing >= 0) return existing;
  let slot = -1;
  for (let i = 0; i < st.count; i++)
    if (st.slotId[i] < 0) {
      slot = i;
      break;
    }
  if (slot < 0) {
    slot = st.count;
    growSlots(st, slot + 1);
    st.count = slot + 1;
  }
  resetSlot(st, slot);
  st.slotId[slot] = s.id;
  st.slotOf[s.id] = slot;
  st.polity[slot] = s.polity;
  if (area) st.area.set(area.subarray(0, AREA_POTENTIAL_COUNT), slot * AREA_POTENTIAL_COUNT);
  initShares(st, slot, s.stage);
  const so = slot * S;
  for (let k = 0; k < S; k++) st.sol[so + k] = STRATA[k].expectedSol;
  // Starting granary: two months of grain; first wages at the floor of base prices.
  const people = s.pop;
  st.stock[slot * G + GOOD.grao] = (people / 1000) * 6;
  st.stock[slot * G + GOOD.madeira] = START_MADEIRA;
  st.stock[slot * G + GOOD.pedra] = START_PEDRA;
  st.stock[slot * G + GOOD.ferramentas] = START_FERRAMENTAS;
  for (let k = 0; k < S; k++) st.wage[so + k] = wageFloorAt(st, slot, k, null);
  cacheDeposits(st, slot, s.lon, s.lat);
  if (s.stage >= 1 && st.area[slot * AREA_POTENTIAL_COUNT] > 0) {
    const fb = buildingIndex("fazenda");
    if (fb >= 0) {
      const lo = slot * L;
      st.lotBuilding[lo] = fb;
      st.lotLevel[lo] = 1;
      st.lotMethod[lo] = 0;
      st.lotOwner[lo] = LOT_OWNER_CROWN;
    }
  }
  void grid;
  return slot;
}

function resetSlot(st: EconCore, slot: number): void {
  st.stock.fill(0, slot * G, slot * G + G);
  st.produced.fill(0, slot * G, slot * G + G);
  st.consumed.fill(0, slot * G, slot * G + G);
  st.producedCur.fill(0, slot * G, slot * G + G);
  st.consumedCur.fill(0, slot * G, slot * G + G);
  st.area.fill(0, slot * AREA_POTENTIAL_COUNT, slot * AREA_POTENTIAL_COUNT + AREA_POTENTIAL_COUNT);
  const lo = slot * L;
  st.lotBuilding.fill(-1, lo, lo + L);
  st.lotLevel.fill(0, lo, lo + L);
  st.lotMethod.fill(0, lo, lo + L);
  st.lotDeposit.fill(-1, lo, lo + L);
  st.lotStaff.fill(0, lo, lo + L);
  st.lotEff.fill(0, lo, lo + L);
  st.lotProfit.fill(0, lo, lo + L);
  st.lotBuild.fill(0, lo, lo + L);
  st.lotOwner.fill(0, lo, lo + L);
  st.lotLoss.fill(0, lo, lo + L);
  const so = slot * S;
  for (const a of [st.strataShare, st.sol, st.wage, st.savings, st.employed, st.income]) a.fill(0, so, so + S);
  st.basketSat.fill(0, slot * 9, slot * 9 + 9);
  st.instrucao[slot] = 0;
  st.obraCap[slot] = 0;
  st.instPts[slot] = 0;
  st.fe[slot] = 0;
  st.lealdade[slot] = 0;
  st.armazem[slot] = 0;
  st.comercio[slot] = 0;
  st.obraBonus[slot] = 0;
  st.lume[slot] = 0;
  st.feira[slot] = 0;
  st.lastSlotDay[slot] = -1;
  st.famine[slot] = 0;
  st.months[slot] = 0;
  st.slotDeps.fill(-1, slot * SLOT_DEPOSITS, slot * SLOT_DEPOSITS + SLOT_DEPOSITS);
}

/** Free a slot (settlement removed): stock lost, deposits released. */
export function removeSlot(st: EconCore, id: number): void {
  const slot = slotOfId(st, id);
  if (slot < 0) return;
  for (let l = 0; l < L; l++) {
    const d = st.lotDeposit[slot * L + l];
    if (d >= 0 && d < st.depLot.length && st.depLot[d] === slot * L + l) st.depLot[d] = -1;
  }
  resetSlot(st, slot);
  st.slotId[slot] = -1;
  st.slotOf[id] = -1;
  while (st.count > 0 && st.slotId[st.count - 1] < 0) st.count--;
}

/**
 * Conquest: buildings stay, crown lots pass to the new crown; 50% of the stock is plundered (returns
 * its value at base price so the caller can credit the conqueror's Tesouro).
 */
export function transferSlot(st: EconCore, id: number, to: number): number {
  const slot = slotOfId(st, id);
  if (slot < 0) return 0;
  const T = coreTables();
  let loot = 0;
  for (let g = 0; g < G; g++) {
    const half = st.stock[slot * G + g] * 0.5;
    st.stock[slot * G + g] -= half;
    loot += half * T.basePrice[g];
  }
  st.polity[slot] = to;
  return loot;
}

/**
 * Cache the point deposits within DEPOSIT_REACH_KM (founding; deposits are static): the nearest one of
 * each good first (a town ringed by six clay pits must still see the salt pan 40 km away), then the
 * nearest others, up to SLOT_DEPOSITS. Ties by deposit index (deterministic).
 */
export function cacheDeposits(st: EconCore, slot: number, lon: number, lat: number): void {
  const o = slot * SLOT_DEPOSITS;
  st.slotDeps.fill(-1, o, o + SLOT_DEPOSITS);
  const cand = SCR_CAND;
  cand.length = 0;
  for (let i = 0; i < st.deposits.length; i++) {
    const d = st.deposits[i];
    if (Math.abs(d.lat - lat) > 1) continue;
    const km = distKm(lon, lat, d.lon, d.lat);
    if (km > DEPOSIT_REACH_KM) continue;
    cand.push({ i, km, good: d.good });
  }
  cand.sort((a, b) => a.km - b.km || a.i - b.i);
  const seen = new Set<number>();
  let n = 0;
  // pass 1: the nearest deposit of each good
  for (const c of cand) {
    if (n >= SLOT_DEPOSITS) break;
    if (seen.has(c.good)) continue;
    seen.add(c.good);
    st.slotDeps[o + n++] = c.i;
    c.good = -1; // taken
  }
  // pass 2: the nearest remaining
  for (const c of cand) {
    if (n >= SLOT_DEPOSITS) break;
    if (c.good === -1) continue;
    st.slotDeps[o + n++] = c.i;
  }
}

const BUILDING_INDEX = new Map<string, number>();
export function buildingIndex(key: string): number {
  if (BUILDING_INDEX.size === 0) BUILDINGS.forEach((b, i) => BUILDING_INDEX.set(b.key, i));
  return BUILDING_INDEX.get(key) ?? -1;
}

// ---------------------------------------------------------------------------------------------
// Scratch (module-level, never reallocated)
// ---------------------------------------------------------------------------------------------

const SCR_CAND: { i: number; km: number; good: number }[] = [];
/** Prices of the current slot (filled once per cycle). */
export const SCR_PRICE = new Float64Array(G);
/** Monthly money upkeep of a crown building: share of its build cost per level. */
const CROWN_UPKEEP = 0.01;
/** Per-building monthly upkeep per level (CROWN_UPKEEP × build cost at base prices): O(1) per lot month. */
let CROWN_UPKEEP_OF: Float64Array | null = null;
function crownUpkeepOf(b: number): number {
  let t = CROWN_UPKEEP_OF;
  if (!t) {
    t = CROWN_UPKEEP_OF = new Float64Array(BUILDINGS.length);
    for (let i = 0; i < BUILDINGS.length; i++) {
      let c = 0;
      for (const x of BUILDINGS[i].cost.goods) c += x.qty * BASE_PRICE[x.good];
      t[i] = c * CROWN_UPKEEP;
    }
  }
  return t[b];
}
const SCR_ORDER = new Int32Array(L);
const SCR_LABOR = new Float64Array(S);
const SCR_USED = new Float64Array(S);
const SCR_WAGEBILL = new Float64Array(S);
/** Unfilled jobs per stratum (people) of the slot just produced (pops.ts mobility reads it). */
export const SCR_VACANCY = new Float64Array(S);
const SCR_TAKEN = new Float64Array(G);
const SCR_TAKEN_IN = new Int8Array(G);
const SCR_INSAT = new Float64Array(8);

/** Producer's share of the sale value per good after the realm's goods tax (subsidy > 1). */
export const SCR_NETMUL = new Float64Array(G).fill(1);
/** Buyer's cost multiplier per good: 1 + the realm's sales tax (positive per-good rate), else 1. */
export const SCR_TAXMUL = new Float64Array(G).fill(1);
/** Fill SCR_PRICE for a slot (and SCR_NETMUL from the realm's per-good tax when `fiscal` is given). */
export function loadPrices(st: EconCore, slot: number, market: EconMarketPort, fiscal?: EconFiscalPort, polity?: number): void {
  const f = st.feira[slot];
  for (let g = 0; g < G; g++) SCR_PRICE[g] = market.price(slot, f, g);
  for (let g = 0; g < G; g++) {
    // Only subsidies change the producer's take (the positive rate is a sales tax on the buyers).
    const rate = fiscal && polity !== undefined ? fiscal.goodRate(polity, g) : 0;
    SCR_NETMUL[g] = rate < 0 ? 1 - rate : 1;
    SCR_TAXMUL[g] = rate > 0 ? 1 + rate : 1;
  }
}

/** Cost (moedas) of the survival basket of 1000 people of stratum k at the given prices. */
export function survivalCost(k: number, prices: Float64Array | null): number {
  const T = coreTables();
  const li = k * 3;
  let cost = 0;
  for (let i = T.lineStart[li]; i < T.lineEnd[li]; i++) {
    const n = T.lineNeed[i];
    // Cheapest good per need unit.
    let best = Infinity;
    for (let j = T.needStart[n]; j < T.needEnd[n]; j++) {
      const g = T.needGood[j];
      const p = (prices ? prices[g] : T.basePrice[g]) / T.needFactor[j];
      if (p < best) best = p;
    }
    if (best < Infinity) cost += best * T.lineQty[i];
  }
  return cost;
}

/** Wage floor per 1000 workers (covers the survival basket of the workers' households). */
export function wageFloorAt(st: EconCore, slot: number, k: number, prices: Float64Array | null): number {
  void st;
  void slot;
  return (STRATA[k].wageFloor * survivalCost(k, prices)) / LABOR_SHARE;
}

// ---------------------------------------------------------------------------------------------
// Lot helpers
// ---------------------------------------------------------------------------------------------

export function lotsFor(stage: number): number {
  return LOTS_BY_STAGE[stage < 0 ? 0 : stage > 4 ? 4 : stage];
}

/** Max level a building may reach in this slot (area potential / deposit richness / def cap). */
export function maxLevelAt(st: EconCore, slot: number, b: number, depositId: number): number {
  const T = coreTables();
  const def = BUILDINGS[b];
  let m = Math.min(def.maxLevel, MAX_BUILDING_LEVEL);
  const ak = T.areaKey[b];
  if (ak >= 0) m = Math.min(m, Math.ceil((st.area[slot * AREA_POTENTIAL_COUNT + ak] / 255) * 5));
  if (T.depositGoods[b] !== 0) {
    if (depositId < 0) return 0;
    m = Math.min(m, Math.ceil(st.deposits[depositId].richness * 2.5));
  }
  return m;
}

/** Output multiplier from the source (deposit richness or area potential). */
function sourceMul(st: EconCore, slot: number, b: number, depositId: number): number {
  const T = coreTables();
  const ak = T.areaKey[b];
  if (ak >= 0) {
    const p = st.area[slot * AREA_POTENTIAL_COUNT + ak];
    // Wood, stone and clay (mata/rocha/barro, keys 4..6): a poor land means few levels, not useless
    // ones (GDD §6c 2026-12-03). Food sources keep the linear rule.
    if (ak >= 4) return p > 0 ? 0.5 + p / 255 : 0;
    return (p / 255) * 1.5;
  }
  if (T.depositGoods[b] !== 0) {
    if (depositId < 0) return 0;
    const dep = st.deposits[depositId];
    let m = dep.richness;
    if (dep.good === GOOD.ouro) m *= 0.25;
    else if (dep.good === GOOD.estanho) m *= 0.5;
    return m;
  }
  return 1;
}

function instrMul(instr: number, minInstr: number): number {
  if (minInstr <= 0) return 1 + Math.min(0.2, 0.5 * instr);
  if (instr >= minInstr) return 1 + Math.min(0.2, 0.5 * (instr - minInstr));
  return 0.5 + (0.5 * instr) / minInstr;
}

/** Workers per level for the lot's method, total people. */
function workersOf(b: number, m: number): number {
  const w = BUILDINGS[b].methods[m].workers;
  return w[0] + w[1] + w[2];
}

/**
 * Per-level monthly value estimate of a method at current prices (revenue − inputs − wages − tools),
 * full staffing, eff from source × ideas × instruction (no tools bonus). Used by investment / AI.
 */
export function methodMargin(st: EconCore, slot: number, b: number, m: number, depositId: number, ideas: number, silenced: boolean): { revenue: number; cost: number } {
  const def = BUILDINGS[b];
  const md = def.methods[m];
  const eff = sourceMul(st, slot, b, depositId) * ideaMul(b, ideas, silenced) * instrMul(st.instrucao[slot], md.minInstrucao);
  let revenue = 0;
  for (const o of md.outputs) {
    const g = o.good < 0 ? (depositId >= 0 ? st.deposits[depositId].good : -1) : o.good;
    // Net of the goods tax / plus the subsidy: taxes steer investment and method choice.
    if (g >= 0) revenue += o.qty * eff * SCR_PRICE[g] * SCR_NETMUL[g];
  }
  let cost = 0;
  for (const i of md.inputs) {
    let p = SCR_PRICE[i.good];
    if (i.alt) for (const a of i.alt) if (SCR_PRICE[a] < p) p = SCR_PRICE[a];
    cost += i.qty * p;
  }
  cost += md.tools * SCR_PRICE[GOOD.ferramentas];
  const so = slot * S;
  for (let k = 0; k < S; k++) cost += (md.workers[k] / 1000) * st.wage[so + k];
  MARGIN.revenue = revenue;
  MARGIN.cost = cost;
  return MARGIN;
}
const MARGIN = { revenue: 0, cost: 0 };

/** Best unlocked method (highest margin; ties → later method) whose river need is met. */
export function bestMethod(st: EconCore, slot: number, b: number, depositId: number, ideas: number, silenced: boolean, grid: EconomyDeps["grid"], cell: number): number {
  const mask = methodsMask(b, ideas, silenced);
  const methods = BUILDINGS[b].methods;
  let best = -1;
  let bestV = -Infinity;
  for (let m = 0; m < methods.length; m++) {
    if (((mask >>> m) & 1) === 0) continue;
    if (methods[m].needsRiver && grid.river[cell] < 2) continue;
    const mm = methodMargin(st, slot, b, m, depositId, ideas, silenced);
    // Institutions: later methods are better (stronger effects); otherwise by margin per level.
    const v = coreTables().kind[b] === 2 ? m : mm.revenue - mm.cost;
    if (v >= bestV) {
      bestV = v;
      best = m;
    }
  }
  return best;
}

// ---------------------------------------------------------------------------------------------
// Production step (one settlement, once per economic month)
// ---------------------------------------------------------------------------------------------

/**
 * Runs every built lot of the slot: staffing (lots by profit per worker, camponês first), inputs
 * with substitutes (cheapest), tools bonus, efficiency, outputs, money (sales, wages, taxes,
 * subsidies, crown/organic profit), wage drift, closures, institution outputs, spoilage.
 * Leaves per-stratum wage income in st.income (pops.ts adds organic profits and spends it).
 */
export function produceSlot(st: EconCore, slot: number, s: EconSettlementView, ideas: number, ctx: EconCoreCtx, day: number): void {
  const T = coreTables();
  const grid = ctx.deps.grid;
  const polity = s.polity;
  const feira = st.feira[slot];
  const go = slot * G;
  const lo = slot * L;
  const so = slot * S;
  const market = ctx.market;
  const fiscal = ctx.fiscal;

  // --- Spoilage (Armazém divides the stored rate by its level).
  const arm = st.armazem[slot];
  for (let g = 0; g < G; g++) {
    const v = st.stock[go + g];
    if (v <= 0) continue;
    const rate = arm > 0 ? T.spoilStored[g] / arm : T.spoil[g];
    if (rate > 0) st.stock[go + g] = v * (1 - rate);
  }

  // --- Labour pools (and a fresh money month).
  st.income.fill(0, so, so + S);
  for (let k = 0; k < S; k++) {
    SCR_LABOR[k] = s.pop * st.strataShare[so + k] * LABOR_SHARE;
    SCR_USED[k] = 0;
    SCR_WAGEBILL[k] = 0;
    SCR_VACANCY[k] = 0;
  }

  // --- Lot order: highest last-month profit per worker first (selection, ≤ 12 lots).
  let nLots = 0;
  for (let l = 0; l < L; l++) if (st.lotBuilding[lo + l] >= 0 && st.lotLevel[lo + l] > 0) SCR_ORDER[nLots++] = l;
  for (let i = 0; i < nLots; i++) {
    let bi = i;
    let bv = -Infinity;
    for (let j = i; j < nLots; j++) {
      const l = SCR_ORDER[j];
      const b = st.lotBuilding[lo + l];
      // Institutions are staffed first (the crown pays them), then by profit/worker.
      const w = workersOf(b, st.lotMethod[lo + l]) * st.lotLevel[lo + l];
      const v = T.kind[b] === 2 ? 1e9 - l : st.lotProfit[lo + l] / (w > 0 ? w : 1);
      if (v > bv) {
        bv = v;
        bi = j;
      }
    }
    const t = SCR_ORDER[i];
    SCR_ORDER[i] = SCR_ORDER[bi];
    SCR_ORDER[bi] = t;
  }

  // Institution accumulators.
  let instPts = 0;
  let fe = 0;
  let leal = 0;
  let armz = 0;
  let com = 0;
  let obraB = 0;
  let lume = 0;
  const instr = st.instrucao[slot];
  // GDD §6f Alívio de imposto: a relieved town pays TAX_RELIEF_MUL of its production tax.
  const prodTax = fiscal.productionTaxRate(polity) * (s.relief ? TAX_RELIEF_MUL : 1);
  const toolPrice = SCR_PRICE[GOOD.ferramentas];

  for (let oi = 0; oi < nLots; oi++) {
    const l = SCR_ORDER[oi];
    const li = lo + l;
    const b = st.lotBuilding[li];
    const def: BuildingDef = BUILDINGS[b];
    let m = st.lotMethod[li];
    if (m >= def.methods.length) m = st.lotMethod[li] = 0;
    const md = def.methods[m];
    const level = st.lotLevel[li];
    const kind = T.kind[b];

    // Staffing per stratum (camponês first; an artesão may fill a camponês job, not the reverse).
    let need = 0;
    let got = 0;
    for (let k = 0; k < S; k++) {
      const want = md.workers[k] * level;
      if (want <= 0) continue;
      need += want;
      let free = SCR_LABOR[k] - SCR_USED[k];
      let take = free < want ? (free > 0 ? free : 0) : want;
      SCR_USED[k] += take;
      SCR_WAGEBILL[k] += (take / 1000) * st.wage[so + k];
      got += take;
      if (k === 0 && take < want) {
        // Peasant shortfall filled by idle artesãos (paid the peasant wage).
        free = SCR_LABOR[1] - SCR_USED[1];
        const t2 = Math.min(want - take, free > 0 ? free : 0);
        SCR_USED[1] += t2;
        SCR_WAGEBILL[1] += (t2 / 1000) * st.wage[so];
        got += t2;
        take += t2;
      }
      SCR_VACANCY[k] += want - take;
    }
    const staff = need > 0 ? Math.min(1, got / need) : 1;
    let wages = 0;
    for (let k = 0; k < S; k++) wages += ((md.workers[k] * level * staff) / 1000) * st.wage[so + k];

    // Deposit / source.
    const dep = st.lotDeposit[li];
    let srcMul = sourceMul(st, slot, b, dep);
    if (dep >= 0 && st.depReserve[dep] === 0) srcMul = 0;
    // A deposit outside the realm's land (border moved, or another realm's) yields nothing (GDD §6c 2026-12-02).
    if (dep >= 0 && ctx.deps.cellOwner && ctx.deps.cellOwner(st.deposits[dep].cell) !== s.polity) srcMul = 0;
    if (md.needsRiver && grid.river[s.cell] < 2) srcMul *= 0.5;
    if (ctx.silenced && md.preSilence) srcMul = 0;

    // Inputs (substitutes: cheapest first): take the full need from the stock / Feira, inSat = min
    // over inputs of got/want, then return the unused share of the better-supplied inputs.
    let inSat = 1;
    let inCost = 0;
    const nIn = md.inputs.length;
    if (nIn > 0 && staff > 0 && srcMul > 0) {
      SCR_TAKEN.fill(0);
      for (let ii = 0; ii < nIn; ii++) {
        const inp = md.inputs[ii];
        const want = inp.qty * level * staff;
        const got = takeWithAlt(st, slot, feira, go, inp.good, inp.alt, want, market, ii);
        const sat = want > 0 ? got / want : 1;
        SCR_INSAT[ii] = sat;
        if (sat < inSat) inSat = sat;
      }
      for (let g = 0; g < G; g++) {
        const t = SCR_TAKEN[g];
        if (t <= 0) continue;
        const sat = SCR_INSAT[SCR_TAKEN_IN[g]];
        const keep = sat > 0 ? inSat / sat : 0;
        const back = t * (1 - keep);
        st.stock[go + g] += back;
        st.consumedCur[go + g] -= back;
        inCost += t * keep * SCR_PRICE[g] * SCR_TAXMUL[g];
      }
    } else if (nIn > 0) inSat = 0;
    // Tools (consumed for the bonus).
    let toolsSat = 0;
    if (md.tools > 0 && staff > 0) {
      const want = md.tools * level * staff;
      const gotT = market.take(slot, feira, GOOD.ferramentas, want);
      st.consumedCur[go + GOOD.ferramentas] += gotT;
      toolsSat = gotT / want;
      inCost += gotT * toolPrice * SCR_TAXMUL[GOOD.ferramentas];
    }
    const eff = staff * (1 + 0.5 * toolsSat) * instrMul(instr, md.minInstrucao) * ideaMul(b, ideas, ctx.silenced) * srcMul;
    const work = eff * inSat;

    // Outputs.
    let revenue = 0;
    let subsidy = 0;
    for (let oo = 0; oo < md.outputs.length; oo++) {
      const out = md.outputs[oo];
      const g = out.good < 0 ? (dep >= 0 ? st.deposits[dep].good : -1) : out.good;
      if (g < 0) continue;
      let q = out.qty * level * work;
      if (q <= 0) continue;
      if (dep >= 0 && out.good < 0 && st.depReserve[dep] > 0) {
        if (q > st.depReserve[dep]) q = st.depReserve[dep];
        st.depReserve[dep] -= q;
        if (st.depReserve[dep] <= 1e-6) {
          st.depReserve[dep] = 0;
          const d = st.deposits[dep];
          ctx.events.push({ type: "depositExhausted", polityId: polity, depositId: dep, good: d.good, day, lon: d.lon, lat: d.lat });
        }
      }
      st.stock[go + g] += q;
      st.producedCur[go + g] += q;
      market.offer(slot, feira, g, q);
      const v = q * SCR_PRICE[g];
      revenue += v;
      // A positive goods rate is a sales tax paid by the buyers (pops.ts buyNeed); a negative one is a
      // subsidy on the producer's sales, paid only while the Tesouro covers it.
      const r = fiscal.goodRate(polity, g);
      if (r < 0) subsidy += fiscal.pay(polity, "subsidios", -v * r);
    }

    // Institutions: effects scale with work.
    const inst = md.institution;
    if (inst) {
      if (inst.instrucao) instPts += inst.instrucao * level * work;
      if (inst.fe) fe += inst.fe * level * work;
      if (inst.lealdade) leal += inst.lealdade * level * work;
      if (inst.armazem) armz += inst.armazem * level * (work > 0 ? 1 : 0);
      if (inst.comercio) com += inst.comercio * level * work;
      if (inst.obras) obraB += inst.obras * level * work;
      if (inst.lume) lume += inst.lume * level * work;
    }

    // Money.
    let profit = revenue + subsidy - inCost - wages;
    if (profit > 0 && kind !== 2) {
      const tax = profit * prodTax;
      fiscal.noteBase?.(polity, "producao", 0, profit);
      if (tax > 0) fiscal.collect(polity, "producao", tax);
      profit -= tax;
    }
    const owner = st.lotOwner[li];
    if (owner === LOT_OWNER_CROWN) {
      if (profit >= 0) fiscal.collect(polity, "coroa", profit);
      else fiscal.pay(polity, kind === 2 ? "corte" : "subsidios", -profit);
      // Upkeep of the crown's buildings (GDD §6b sink): CROWN_UPKEEP of the build cost per level per
      // month, paid in money from the Tesouro (roofs, walls, wardens), whether the lot earns or not.
      if (level > 0 && st.lotBuild[li] <= 0) {
        const costM = crownUpkeepOf(b);
        if (costM > 0) fiscal.pay(polity, "obras", costM * level * (ctx.obrasMul ?? 1));
      }
    } else {
      const sv = so + owner;
      st.savings[sv] = Math.max(0, st.savings[sv] + profit);
      if (profit > 0) st.income[sv] += profit;
    }
    st.lotStaff[li] = staff;
    st.lotEff[li] = eff;
    st.lotProfit[li] = profit;

    // Closure: 6 months of loss with low staff → −1 level (organic lots vanish at 0).
    if (kind !== 2 && profit < 0 && staff < 0.3) {
      if (++st.lotLoss[li] >= CLOSE_AFTER_MONTHS) {
        st.lotLoss[li] = 0;
        st.lotLevel[li] = level - 1;
        ctx.events.push({ type: "workshopClosed", polityId: polity, settlementId: s.id, building: b, day, lon: s.lon, lat: s.lat });
        if (st.lotLevel[li] === 0 && owner !== LOT_OWNER_CROWN && st.lotBuild[li] <= 0) clearLot(st, slot, l);
      }
    } else st.lotLoss[li] = 0;
  }

  // --- Household knapping (GDD §6c 2026-12-03): every town knaps a few stone tools at home from its
  // own granary (2 pedra + a haft: 1 madeira, or 1 gado as bone where wood is short), KNAP_PER_KPOP per
  // 1000 people a month, up to a small village reserve. No lot needed, so a town whose lots are full is
  // never locked out of tools; more than the reserve (workshops, institutions) needs a Ferraria or trade.
  {
    const ft = st.stock[go + GOOD.ferramentas];
    if (ft < KNAP_RESERVE) {
      const wood = Math.max(0, st.stock[go + GOOD.madeira]);
      const bone = Math.max(0, st.stock[go + GOOD.gado]);
      const made = Math.min(KNAP_RESERVE - ft, (s.pop / 1000) * KNAP_PER_KPOP, st.stock[go + GOOD.pedra] / 2, wood + bone);
      if (made > 0) {
        const w = made < wood ? made : wood;
        st.stock[go + GOOD.pedra] -= 2 * made;
        st.stock[go + GOOD.madeira] -= w;
        st.stock[go + GOOD.gado] -= made - w;
        st.consumedCur[go + GOOD.pedra] += 2 * made;
        st.consumedCur[go + GOOD.madeira] += w;
        st.consumedCur[go + GOOD.gado] += made - w;
        st.stock[go + GOOD.ferramentas] = ft + made;
        st.producedCur[go + GOOD.ferramentas] += made;
      }
    }
  }

  st.instPts[slot] = instPts;
  st.fe[slot] = fe;
  st.lealdade[slot] = leal;
  st.armazem[slot] = armz;
  st.comercio[slot] = com;
  st.obraBonus[slot] = obraB;
  st.lume[slot] = lume;

  // --- Employment, wage income, wage drift (profit of the lots that hire each stratum).
  for (let k = 0; k < S; k++) {
    const lab = SCR_LABOR[k];
    st.employed[so + k] = lab > 0 ? Math.min(1, SCR_USED[k] / lab) : 0;
    st.income[so + k] += SCR_WAGEBILL[k];
    const floor = wageFloorAt(st, slot, k, SCR_PRICE);
    let pSum = 0;
    let wSum = 0;
    for (let oi = 0; oi < nLots; oi++) {
      const li = lo + SCR_ORDER[oi];
      const b = st.lotBuilding[li];
      // A lot closed for good this month (organic, level 0) was cleared above.
      if (b < 0 || T.kind[b] === 2) continue;
      const w = BUILDINGS[b].methods[st.lotMethod[li]].workers[k];
      if (w <= 0) continue;
      pSum += st.lotProfit[li];
      wSum += w;
    }
    let wg = st.wage[so + k];
    if (wSum > 0) wg = pSum > 0 ? wg * WAGE_UP : wg * WAGE_DOWN;
    if (wg < floor) wg = floor;
    if (wg > floor * WAGE_CAP_MUL) wg = floor * WAGE_CAP_MUL;
    st.wage[so + k] = wg;
  }
}

/** Take `qty` of good or its substitutes (cheapest first) into SCR_TAKEN; returns units obtained. */
function takeWithAlt(st: EconCore, slot: number, feira: number, go: number, good: number, alt: number[] | undefined, qty: number, market: EconMarketPort, input: number): number {
  if (qty <= 0) return 0;
  if (!alt || alt.length === 0) {
    const got = market.take(slot, feira, good, qty);
    st.consumedCur[go + good] += got;
    SCR_TAKEN[good] += got;
    SCR_TAKEN_IN[good] = input;
    return got;
  }
  // Up to 1 + alt.length passes, cheapest remaining first (no allocation).
  let left = qty;
  let usedMask = 0;
  for (let pass = 0; pass <= alt.length && left > 1e-9; pass++) {
    let bg = -2;
    let bp = Infinity;
    for (let i = -1; i < alt.length; i++) {
      if ((usedMask >>> (i + 1)) & 1) continue;
      const g = i < 0 ? good : alt[i];
      if (SCR_PRICE[g] < bp) {
        bp = SCR_PRICE[g];
        bg = i;
      }
    }
    if (bg === -2) break;
    usedMask |= 1 << (bg + 1);
    const g = bg < 0 ? good : alt[bg];
    const got = market.take(slot, feira, g, left);
    st.consumedCur[go + g] += got;
    SCR_TAKEN[g] += got;
    SCR_TAKEN_IN[g] = input;
    left -= got;
  }
  return qty - left;
}

export function clearLot(st: EconCore, slot: number, l: number): void {
  const li = slot * L + l;
  const d = st.lotDeposit[li];
  if (d >= 0 && d < st.depLot.length && st.depLot[d] === li) st.depLot[d] = -1;
  st.lotBuilding[li] = -1;
  st.lotLevel[li] = 0;
  st.lotMethod[li] = 0;
  st.lotDeposit[li] = -1;
  st.lotStaff[li] = 0;
  st.lotEff[li] = 0;
  st.lotProfit[li] = 0;
  st.lotBuild[li] = 0;
  st.lotOwner[li] = 0;
  st.lotLoss[li] = 0;
}

/** End of a slot's month: current accumulators become last month's figures. */
export function closeMonth(st: EconCore, slot: number): void {
  const go = slot * G;
  for (let g = 0; g < G; g++) {
    st.produced[go + g] = st.producedCur[go + g];
    st.consumed[go + g] = st.consumedCur[go + g];
    st.producedCur[go + g] = 0;
    st.consumedCur[go + g] = 0;
  }
}

// ---------------------------------------------------------------------------------------------
// Local fallback ports (standalone / selftest / aggregated realms without econ-market)
// ---------------------------------------------------------------------------------------------

/** Scarcity price from the slot's own last month (D/S with a linear-in-log-free clamp). */
export function createLocalMarket(st: EconCore): EconMarketPort {
  const T = coreTables();
  return {
    price(slot, _f, g) {
      const go = slot * G;
      const d = st.consumed[go + g] + 1;
      const s = st.produced[go + g] + st.stock[go + g] / 3 + 1;
      let r = d / s;
      // r^0.75 ≈ sqrt(r) * sqrt(sqrt(r)) (deterministic).
      const sq = Math.sqrt(r);
      r = sq * Math.sqrt(sq);
      if (r < 0.2) r = 0.2;
      else if (r > 5) r = 5;
      return T.basePrice[g] * r;
    },
    take(slot, _f, g, qty) {
      const i = slot * G + g;
      const v = st.stock[i];
      const got = v < qty ? (v > 0 ? v : 0) : qty;
      st.stock[i] = v - got;
      return got;
    },
    offer() {},
  };
}

/** Fiscal fallback: no taxes, profits straight into the Tesouro via deps. */
export function createLocalFiscal(deps: EconomyDeps): EconFiscalPort {
  return {
    headTaxRate: () => 0.1,
    productionTaxRate: () => 0.1,
    goodRate: () => 0,
    collect: (p, _line, v) => deps.addTreasury(p, v),
    pay: (p, _line, v) => {
      const t = deps.treasury(p);
      const paid = t > 0 ? Math.min(t, v) : 0;
      deps.addTreasury(p, -paid);
      return paid;
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Codec + checksum
// ---------------------------------------------------------------------------------------------

export const CORE_CODEC_VERSION = 1;

export function saveCore(st: EconCore, w: StateWriter): void {
  w.i32(CORE_CODEC_VERSION);
  w.i32(st.cap);
  w.i32(st.count);
  w.i32(st.slotOf.length);
  w.array(st.slotOf);
  w.array(st.slotId);
  w.array(st.stock);
  w.array(st.produced);
  w.array(st.consumed);
  w.array(st.producedCur);
  w.array(st.consumedCur);
  w.array(st.area);
  w.array(new Uint8Array(st.lotBuilding.buffer, st.lotBuilding.byteOffset, st.lotBuilding.length));
  w.array(st.lotLevel);
  w.array(st.lotMethod);
  w.array(st.lotDeposit);
  w.array(st.lotStaff);
  w.array(st.lotEff);
  w.array(st.lotProfit);
  w.array(st.lotBuild);
  w.array(st.lotOwner);
  w.array(st.lotLoss);
  for (const a of [st.strataShare, st.sol, st.wage, st.savings, st.employed, st.income, st.basketSat]) w.array(a);
  for (const a of [st.instrucao, st.obraCap, st.instPts, st.fe, st.lealdade, st.armazem, st.comercio, st.obraBonus, st.lume]) w.array(a);
  w.array(st.feira);
  w.array(st.lastSlotDay);
  w.array(st.polity);
  w.array(st.famine);
  w.array(st.months);
  w.array(st.slotDeps);
  w.i32(st.depReserve.length);
  w.array(st.depReserve);
  w.array(st.depLot);
  w.i32(st.feiraBestSlot.length);
  w.array(st.feiraBestSlot);
  w.array(st.feiraBestSol);
  w.array(st.feiraBestDay);
}

/** Loads into `st` (deposits must already be attached: same world). */
export function loadCore(st: EconCore, r: StateReader): void {
  const v = r.i32();
  if (v !== CORE_CODEC_VERSION) throw new Error(`econ-core codec ${v} != ${CORE_CODEC_VERSION}`);
  const cap = r.i32();
  const count = r.i32();
  const nOf = r.i32();
  const fresh = createCore(cap);
  Object.assign(st, fresh);
  st.cap = cap;
  st.count = count;
  st.slotOf = new Int32Array(nOf);
  r.arrayInto(st.slotOf);
  r.arrayInto(st.slotId);
  r.arrayInto(st.stock);
  r.arrayInto(st.produced);
  r.arrayInto(st.consumed);
  r.arrayInto(st.producedCur);
  r.arrayInto(st.consumedCur);
  r.arrayInto(st.area);
  r.arrayInto(new Uint8Array(st.lotBuilding.buffer, st.lotBuilding.byteOffset, st.lotBuilding.length));
  r.arrayInto(st.lotLevel);
  r.arrayInto(st.lotMethod);
  r.arrayInto(st.lotDeposit);
  r.arrayInto(st.lotStaff);
  r.arrayInto(st.lotEff);
  r.arrayInto(st.lotProfit);
  r.arrayInto(st.lotBuild);
  r.arrayInto(st.lotOwner);
  r.arrayInto(st.lotLoss);
  for (const a of [st.strataShare, st.sol, st.wage, st.savings, st.employed, st.income, st.basketSat]) r.arrayInto(a);
  for (const a of [st.instrucao, st.obraCap, st.instPts, st.fe, st.lealdade, st.armazem, st.comercio, st.obraBonus, st.lume]) r.arrayInto(a);
  r.arrayInto(st.feira);
  r.arrayInto(st.lastSlotDay);
  r.arrayInto(st.polity);
  r.arrayInto(st.famine);
  r.arrayInto(st.months);
  r.arrayInto(st.slotDeps);
  const nd = r.i32();
  if (st.depReserve.length !== nd) {
    st.depReserve = new Float64Array(nd);
    st.depLot = new Int32Array(nd);
  }
  r.arrayInto(st.depReserve);
  r.arrayInto(st.depLot);
  const nf = r.i32();
  st.feiraBestSlot = new Int32Array(nf);
  st.feiraBestSol = new Float32Array(nf);
  st.feiraBestDay = new Int32Array(nf);
  r.arrayInto(st.feiraBestSlot);
  r.arrayInto(st.feiraBestSol);
  r.arrayInto(st.feiraBestDay);
}

function hashF(h: number, a: Float32Array | Float64Array, n: number, q: number): number {
  for (let i = 0; i < n; i++) h = fnvWord(h, Math.round(a[i] * q) | 0);
  return h;
}
function hashI(h: number, a: Int32Array | Uint8Array | Int8Array | Uint16Array, n: number): number {
  for (let i = 0; i < n; i++) h = fnvWord(h, a[i] | 0);
  return h;
}

export function checksumCore(st: EconCore): number {
  let h = FNV_OFFSET;
  const n = st.count;
  h = fnvWord(h, n);
  h = hashI(h, st.slotId, n);
  h = hashF(h, st.stock, n * G, 64);
  h = hashI(h, st.lotBuilding, n * L);
  h = hashI(h, st.lotLevel, n * L);
  h = hashI(h, st.lotMethod, n * L);
  h = hashI(h, st.lotOwner, n * L);
  h = hashF(h, st.lotBuild, n * L, 16);
  h = hashF(h, st.strataShare, n * S, 4096);
  h = hashF(h, st.sol, n * S, 256);
  h = hashF(h, st.wage, n * S, 16);
  h = hashF(h, st.savings, n * S, 4);
  h = hashF(h, st.instrucao, n, 4096);
  h = hashF(h, st.depReserve, st.depReserve.length, 1);
  return h >>> 0;
}

export { ECON_CYCLE_DAYS };
