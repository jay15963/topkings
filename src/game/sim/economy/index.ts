/**
 * M4 "O Mercado" — economy composition root (econ-integration; docs/M4-SPEC.md §8–§14).
 *
 * createEconomy() owns the SoA settlement slots (layout in types.ts), the realm ledgers (one per
 * realm: virtual Feira prices, taxes, budget, army supply, LOD), treaties, monthly history, events and
 * the snapshot. Cadence: every entity once per ECON_CYCLE_DAYS (settlement slot i on day % 30 == i % 30,
 * realm p on p % 30) — daily() never allocates.
 *
 * Settlement month: `parts.settlementMonth` (econ-core production/pops, once it lands) or the built-in
 * baseline below (area production from the grid + survival/comfort baskets with substitution + army
 * draw + spoilage), so the whole chain (prices, taxes, army quality, famine, history, UI) is live.
 *
 * Determinism: seeded state only; dpow from society/dmath (no Math.pow in state); every state array
 * is in the codec and the checksum.
 */
import type { OrderRejectReason, PolityId, SettlementId, StateCodec, StateReader, StateWriter } from "../types";
import { dpow, fnv, kmBetween } from "../society/dmath";
import {
  ECON_CYCLE_DAYS,
  GOOD,
  GOOD_COUNT,
  GOOD_TAX_MAX,
  GOOD_TAX_MIN,
  HISTORY_MONTHS,
  LOTS_BY_STAGE,
  MAX_LOTS,
  PRICE_ELASTICITY,
  PRICE_MAX_MUL,
  PRICE_MIN_MUL,
  STRATA_COUNT,
  type BudgetView,
  type CityEconView,
  type DepositView,
  type EconEvent,
  type EconHistory,
  type EconMapScalars,
  type EconOrder,
  type EconSettlementView,
  type EconSnapshot,
  type EconomyApi,
  type EconomyDeps,
  type FeiraView,
  type GoodId,
  type LotView,
  type NavalChargeOpts,
  type TreatyState,
  type TreatyTerms,
  type TaxView,
  type TreatyView,
  TAX_RELIEF_MUL,
} from "./types";
import type { EconBaseline } from "./baseline";
import { BASE_PRICE as CATALOG_BASE_PRICE, BUILDINGS, buildingByKey, costAt, ideaBit, START_FERRAMENTAS, START_MADEIRA, START_PEDRA } from "./catalog";

/** Shortfall of naval goods bought from the Tesouro costs this × the realm price (econ-navy). */
const NAVAL_BUY_MUL = 1.5;
const BUILDING_KEYS: readonly string[] = BUILDINGS.map((b) => b.key);
import { createFeiraNet } from "./market";
import { createCrownRoutes } from "./crownRoutes";
import { readerRemaining, ROTA_TAIL_MAGIC } from "./saveTail";
import { freightCost, freightPerUnit, planSourcing, STRAIGHT_KM_MUL, type SourcingTown } from "./freight";
/** M5 Teia: share of a realm's sales-tax rate charged on goods passing its Feiras (docs/M5-TEIA-SPEC.md §4). */
const TRANSIT_TAX_SHARE = 0.5;
import { aiBudget, armySupplyMul, courtMul, EDU_SHARE, eduRateMul, eduTargetMul, newBudgetLevels, SECTOR_COUNT, SECTOR_INDEX, sectorEffect, wageMul } from "./budget";
import { BUDGET_SECTORS, bandOffer, budgetTierOf, type BudgetSector, type BudgetSectorView, type BudgetTier } from "./types";

export * from "./types";

// ---------------------------------------------------------------------------------------------
// Tables (spec §1 base prices / spoilage; §8 army needs; §4 fiscal levels)
// ---------------------------------------------------------------------------------------------

export const BASE_PRICE = new Float32Array([1, 1.2, 2, 1.4, 3, 1, 1.2, 0.6, 2, 1.8, 4, 12, 5, 25, 15, 2.5, 10, 6, 9, 7, 4, 2, 1.6, 3, 6, 18, 30, 14, 40, 22]);
const SPOIL = new Float32Array([0.06, 0.25, 0.15, 0.3, 0, 0.01, 0, 0, 0.02, 0.02, 0, 0, 0, 0, 0.02, 0, 0, 0.01, 0.01, 0.01, 0.01, 0, 0.3, 0.04, 0.01, 0, 0, 0, 0, 0.01]);
/** pt-BR names (Chronicle text; the catalog's GoodDef.name is the UI source). */
export const GOOD_NAME: readonly string[] = [
  "grão", "peixe", "gado", "frutas", "sal", "madeira", "pedra", "argila", "lã", "linho", "cobre", "estanho", "ferro", "ouro e prata", "cavalos",
  "piche", "bronze", "ferramentas", "armas", "móveis", "tecidos", "cerâmica", "pão", "vinho", "papel", "incenso", "seda", "tinturas", "joias", "especiarias",
];
/** Army needs per 1000 men per month (§8) and their weight in armySupply. */
export const ARMY_NEED: readonly [GoodId, number, number][] = [
  [GOOD.grao, 3, 0.35],
  [GOOD.armas, 0.15, 0.3],
  [GOOD.cavalos, 0.3 * 0.2, 0.15], // cavalry share ≈ 0.2 until war exposes it
  [GOOD.tecidos, 0.1, 0.1],
  [GOOD.sal, 0.1, 0.05],
  [GOOD.ferro, 0.05, 0.05],
];
const HEAD_TAX = [0, 0.05, 0.1, 0.2, 0.35];
/** Survival-basket wage floors per stratum (spec §4 table). */
const WAGE_FLOOR = [1, 1.6, 3];
const EXPECTED_SOL = [4, 5.5, 7];
/** Land income weight after M4 (§4 "Terra"): the old war income counts 0.5. */
const TERRA_WEIGHT = 0.5;
/** Rate limit: one Chronicle event per type per realm per year. */
const EVT_TYPES = 9;
const MAX_TREATIES_PER_REALM = 8;
/** LOD (§9): a far (tier-0) realm samples one month in LOD_PERIOD and books it × LOD_PERIOD. */
const LOD_PERIOD = 12;
/** Neighbour realms (tier 1) that run econ-core in full detail, nearest first. */
const MAX_TIER1 = 4;
/**
 * Audit 2026-12-05 (GDD §6h.1): far (tier-0) AI realms buy abstract crown works once a year. Levels
 * per town, each +WORKS_MUL output of the aggregated economy; a level costs WORKS_COST × (level + 1)
 * Riqueza per 1,500 people, paid from the Tesouro above WORKS_KEEP_MONTHS of income (at most half of it).
 */
const WORKS_MAX = 8;
const WORKS_MUL = 0.03;
const WORKS_COST = 15;
const WORKS_KEEP_MONTHS = 6;
const WORKS_SPEND_SHARE = 0.5;
/** "AIWK": the AI tail of the economy codec (works, worksSeed, coastal per realm). */
const AI_TAIL_MAGIC = 0x4b574941;

function ideaMulOf(mask: number): number {
  let bits = 0;
  for (let m = mask; m; m &= m - 1) bits++;
  return 1 + Math.min(0.3, bits * 0.015);
}

// ---------------------------------------------------------------------------------------------
// Realm ledger
// ---------------------------------------------------------------------------------------------

interface Realm {
  id: PolityId;
  /** Virtual Feira price per good (one per realm until market.ts splits them). */
  price: Float32Array;
  supCur: Float32Array;
  demCur: Float32Array;
  sup: Float32Array;
  dem: Float32Array;
  prodCur: Float32Array;
  consCur: Float32Array;
  prod: Float32Array;
  cons: Float32Array;
  stock: Float32Array;
  stockCur: Float32Array;
  goodTax: Int16Array;
  stratumTax: Uint8Array;
  tariff: number;
  prodTax: number;
  /** Army: needed / got this month per ARMY_NEED row. */
  armyNeed: Float32Array;
  armyGot: Float32Array;
  armySupply: number;
  armyPerKPop: number;
  strataPopCur: Float32Array;
  solPopCur: Float32Array;
  strataPop: Float32Array;
  sol: Float32Array;
  instrCur: number;
  instr: number;
  pop: number;
  budget: BudgetView;
  /** Income components this month (accumulated by settlements). */
  headCur: number;
  /** View-only, never saved: untaxed bases of the running month (construction.ts noteBase). */
  fcHeadCur?: Float64Array;
  fcGoodsCur?: Float64Array;
  fcProdCur?: number;
  /** View-only, never saved: bases and rates at the last month close (live forecast while paused). */
  fc?: { head: Float64Array; goods: Float64Array; prod: number; stratum: Uint8Array; prodTax: number; tariff: number; goodTax: Int16Array; lv: Uint8Array } | null;
  goodsCur: number;
  prodTaxCur: number;
  subsCur: number;
  /** Crown building upkeep / court costs paid this month by econ-core (view only: budget lines, not saved). */
  obrasCur: number;
  corteCur: number;
  /** View only (not saved): subsidies asked for this month, and the share paid at the last realm month. */
  subsWantCur: number;
  subsPaid: number;
  /**
   * View only (not saved): Tesouro moves outside the lines since the last realm month (budget.extra):
   * crown workshops' profit, loot, the realm's own orders; and the Tesouro after the last realm month
   * (NaN = unknown: first month, a restore, or a realm the war module has not booked yet).
   */
  coroaCur: number;
  saqueCur: number;
  ordemCur: number;
  tPrev: number;
  /** budget.net without the extra lines (the saved value; codec bytes do not depend on the view). */
  baseNet: number;
  /**
   * View only: tier the budget lines were booked under (−1 = none yet). A realm that just changed
   * detail (e.g. chosen by the player: aggregated → econ-core) shows no lines until its first month.
   */
  bookTier: number;
  /** Last event year per type (rate limit). */
  evtYear: Int16Array;
  /** Bit g = good ever present in the realm (goodArrived). */
  seen: number;
  /** 1 = full detail tier, 0 = aggregated (LOD, §9). */
  tier: number;
  lastMonth: number;
  aiCooldown: number;
  /**
   * Audit 2026-12-05 (GDD §6h.1): abstract crown works of a far (tier-0) AI realm, in levels per town
   * (0..WORKS_MAX): bought yearly from the Tesouro, they raise its aggregated output; saved (AI tail).
   */
  works: number;
  /** Works to turn into real lots when the realm wakes to tier 1 (construction.ts adopt); saved. */
  worksSeed: number;
  /** The realm holds a coastal town (AI navy budget); refreshed yearly, saved. */
  coastal: boolean;
  /** Output multiplier from adopted Ideas (view cache, refreshed each realm month from the mask). */
  ideaMul: number;
  /** LOD (§9): realm months left before a tier-0 realm opens its next sampled month. */
  lodWait: number;
  /** LOD: first day of the open 30-day window in which a tier-0 realm's settlements run. */
  winStart: number;
  /** Months the next realm-month books cover (tier 0 = LOD_PERIOD, else 1). */
  lodMonths: number;
  /** Bit g = price of g currently spiking (hysteresis: on at 3×, re-armed below 2.4×). */
  spikeMask: number;
  /** Feira (market region of neighbouring realms, market.ts createFeiraNet) — 0 = none; derived. */
  feira: number;
  /** Trade tariffs since the last realm month (market.ts routes; booked into budget.income.comercio). */
  comCur: number;
  /** M5 Orçamento por setor: level per sector in whole percents (BUDGET_SECTORS order; saved). */
  budgetLv: Uint8Array;
  /** M5: unit wages ("soldo") and unit/ship upkeep ("manutencao") booked since the last realm month (saved). */
  soldoCur: number;
  manutCur: number;
  /** M5 Teia: freight (Rotas da Coroa, imported treaties) since the last realm month → budget.expense.fretes. Saved in the ROTA tail. */
  freteCur?: number;
}

/** Default per-good rate % of a new realm (ai/economy.ts returns to it when a war subsidy ends). */
export function defaultGoodRate(g: GoodId): number {
  for (const [k, rate] of DEFAULT_GOOD_TAX) if (k === g) return rate;
  return 0;
}

function defaultGoodTax(): Int16Array {
  const t = new Int16Array(GOOD_COUNT);
  for (const [g, rate] of DEFAULT_GOOD_TAX) t[g] = rate;
  return t;
}

function newRealm(id: PolityId): Realm {
  const g = () => new Float32Array(GOOD_COUNT);
  const r: Realm = {
    id,
    price: new Float32Array(BASE_PRICE),
    feira: 0,
    comCur: 0,
    budgetLv: newBudgetLevels(),
    soldoCur: 0,
    manutCur: 0,
    supCur: g(),
    demCur: g(),
    sup: g(),
    dem: g(),
    prodCur: g(),
    consCur: g(),
    prod: g(),
    cons: g(),
    stock: g(),
    stockCur: g(),
    goodTax: defaultGoodTax(),
    stratumTax: new Uint8Array([2, 2, 2]),
    tariff: 10,
    prodTax: 10,
    armyNeed: new Float32Array(ARMY_NEED.length),
    armyGot: new Float32Array(ARMY_NEED.length),
    armySupply: 1,
    armyPerKPop: 0,
    strataPopCur: new Float32Array(3),
    solPopCur: new Float32Array(3),
    strataPop: new Float32Array(3),
    sol: new Float32Array([5, 5, 5]),
    instrCur: 0,
    instr: 0,
    pop: 0,
    budget: emptyBudget(),
    headCur: 0,
    goodsCur: 0,
    prodTaxCur: 0,
    subsCur: 0,
    obrasCur: 0,
    corteCur: 0,
    subsWantCur: 0,
    subsPaid: 1,
    coroaCur: 0,
    saqueCur: 0,
    ordemCur: 0,
    tPrev: NaN,
    baseNet: 0,
    bookTier: -1,
    evtYear: new Int16Array(EVT_TYPES).fill(-32768),
    seen: 0,
    tier: 0,
    lastMonth: -1,
    aiCooldown: 0,
    works: 0,
    worksSeed: 0,
    coastal: false,
    ideaMul: 1,
    lodWait: 0,
    winStart: 0,
    lodMonths: 1,
    spikeMask: 0,
  };
  return r;
}

function emptyBudget(): BudgetView {
  return {
    income: { capitacao: 0, comercio: 0, producao: 0, bens: 0, tratados: 0, terra: 0 },
    expense: { subsidios: 0, exercito: 0, obras: 0, tratados: 0, corte: 0 },
    extra: { coroa: 0, saques: 0, ordens: 0, outras: 0 },
    treasury: 0,
    net: 0,
  };
}

interface Treaty {
  id: number;
  fromId: PolityId;
  toId: PolityId;
  terms: TreatyTerms;
  state: TreatyState;
  startDay: number;
  proposedDay: number;
  monthsDone: number;
  lastShipped: number;
  shortMonths: number;
  awaitingPlayer: boolean;
  /** M5 Teia: freight paid on the last delivery (moedas). Absent in older saves. */
  freightLast?: number;
}

/** Ring buffer of the player's monthly series (HISTORY_MONTHS). */
interface HistoryRing {
  owner: PolityId;
  n: number;
  head: number;
  day: Int32Array;
  treasury: Float32Array;
  income: Float32Array;
  expense: Float32Array;
  strataPop: Float32Array;
  sol: Float32Array;
  instrucao: Float32Array;
  armySupply: Float32Array;
  price: Float32Array;
  produced: Float32Array;
  consumed: Float32Array;
  stock: Float32Array;
}

function newHistory(): HistoryRing {
  const H = HISTORY_MONTHS;
  return {
    owner: 0,
    n: 0,
    head: 0,
    day: new Int32Array(H),
    treasury: new Float32Array(H),
    income: new Float32Array(H),
    expense: new Float32Array(H),
    strataPop: new Float32Array(H * 3),
    sol: new Float32Array(H * 3),
    instrucao: new Float32Array(H),
    armySupply: new Float32Array(H),
    price: new Float32Array(H * GOOD_COUNT),
    produced: new Float32Array(H * GOOD_COUNT),
    consumed: new Float32Array(H * GOOD_COUNT),
    stock: new Float32Array(H * GOOD_COUNT),
  };
}

/** Extra deps the Simulation passes beyond the frozen EconomyDeps (optional; additive). */
export interface EconomyDepsExt extends EconomyDeps {
  /** Old land income of the realm last month (war/economy.ts EconRec.income): the "terra" line. */
  landIncome?(polity: PolityId): number;
  /** Army upkeep last month (moedas), for the budget's "exército" line. */
  armyUpkeep?(polity: PolityId): number;
  /** M5: wars the realm is in now (AI budget). */
  warsOf?(polity: PolityId): number;
  polityName?(polity: PolityId): string;
  settlementName?(id: SettlementId): string;
  /** Settlement loyalty 0..100 (AI temple/tax choices). */
  loyalty?(id: SettlementId): number;
  /** True once the war module keeps books (a Tesouro) for the realm; before that treasury() reads 0. */
  hasTreasury?(polity: PolityId): boolean;
  /** Tesouro shown before the realm's first books (war/economy.ts START_RIQUEZA). */
  startTreasury?: number;
  /** A band's mobile camp (null for settled peoples): bands trade by treaty in kind (GDD §6c 2026-12-02). */
  campOf?(polity: PolityId): { pop: number; lon: number; lat: number } | null;
  /** GDD §6f: the town wants a Casa do Governador (society: far Vila+ with no seat in reach). AI only. */
  governorWanted?(id: SettlementId): boolean;
}

/** Hook econ-core installs to replace the baseline settlement month (same slot arrays). */
export interface EconParts {
  settlementMonth?(st: EconState, slot: number, s: EconSettlementView, realm: Realm, day: number): void;
}

/** econ-core installed by wire.ts (construction.ts createCoreParts): full-detail tier realms only (LOD §9). */
export interface EconCoreHook {
  settlementMonth(st: EconState, slot: number, s: EconSettlementView, realm: Realm, day: number): void;
  readonly codec: StateCodec;
  checksum(): number;
  drainEvents(): EconEvent[];
  templeFe(slot: number): number;
  /**
   * Area potentials 0..1 of a slot (AREA_POTENTIAL order). With the town's id, a town the core has not
   * adopted yet (founded this month) gets them computed fresh instead of the slot's stale bytes.
   */
  area(slot: number, id?: SettlementId): number[];
  /** Deposits within reach of a slot (ids). */
  slotDeposits(slot: number): number[];
  /**
   * View: the slot's deposits with the very verdict a build would get (pickDeposit's rules), so the
   * city card never says "ao alcance" for a deposit the order then refuses. A town not adopted yet
   * (founded this month) gets its list computed fresh from (lon, lat).
   */
  depositVerdicts?(slot: number, polity: PolityId, lon: number, lat: number): { ids: number[]; why: string[]; bySlot: number[] };
  /** Revealed deposits for a viewer (null = nothing changed since `sinceDay`). */
  depositViews(viewer: PolityId, day: number): DepositView[] | null;
  /** Methods bitmask the viewer may pick for a building (Ideas). */
  methodsMask(viewer: PolityId, building: number): number;
  /** M5: highest level building b may reach in a slot with deposit `dep` (area / richness caps). */
  maxLevel?(slot: number, b: number, dep: number): number;
  /** M5: a new building b could start in the town (money and goods aside). */
  canStart?(slot: number, s: EconSettlementView, b: number): boolean;
  /** Audit 2026-12-05: on promotion to full detail, turn the realm's worksSeed into crown lots in this town. */
  seedWorks?(st: EconState, slot: number, s: EconSettlementView, realm: Realm): void;
}

// ---------------------------------------------------------------------------------------------
// State (SoA slots per types.ts layout)
// ---------------------------------------------------------------------------------------------

export interface EconState {
  cap: number;
  n: number;
  slotOf: Int32Array;
  sid: Int32Array;
  pol: Int32Array;
  stock: Float32Array;
  produced: Float32Array;
  consumed: Float32Array;
  lotBuilding: Int8Array;
  lotLevel: Uint8Array;
  lotMethod: Uint8Array;
  lotDeposit: Int32Array;
  lotStaff: Float32Array;
  lotEff: Float32Array;
  lotProfit: Float32Array;
  lotBuild: Float32Array;
  lotOwner: Uint8Array;
  strataShare: Float32Array;
  sol: Float32Array;
  wage: Float32Array;
  savings: Float32Array;
  employed: Float32Array;
  instrucao: Float32Array;
  obraCap: Float32Array;
  feira: Uint16Array;
  famine: Uint8Array;
  /** Reconcile mark (last scan stamp). */
  mark: Int32Array;
}

/** Goods that feed people (fedCap). */
const FOOD_GOODS = [GOOD.grao, GOOD.peixe, GOOD.gado, GOOD.frutas, GOOD.pao];

function allocState(cap: number, prev: EconState | null): EconState {
  const G = GOOD_COUNT;
  const L = MAX_LOTS;
  const grow = <T extends Int8Array | Uint8Array | Uint16Array | Int32Array | Float32Array>(a: T | undefined, mk: (n: number) => T, n: number): T => {
    const b = mk(n);
    if (a) b.set(a.subarray(0, Math.min(a.length, n)) as never);
    return b;
  };
  const p = prev;
  const st: EconState = {
    cap,
    n: p ? p.n : 0,
    slotOf: p ? p.slotOf : new Int32Array(1 << 16).fill(-1),
    sid: grow(p?.sid, (n) => new Int32Array(n).fill(-1), cap),
    pol: grow(p?.pol, (n) => new Int32Array(n), cap),
    stock: grow(p?.stock, (n) => new Float32Array(n), cap * G),
    produced: grow(p?.produced, (n) => new Float32Array(n), cap * G),
    consumed: grow(p?.consumed, (n) => new Float32Array(n), cap * G),
    lotBuilding: grow(p?.lotBuilding, (n) => new Int8Array(n).fill(-1), cap * L),
    lotLevel: grow(p?.lotLevel, (n) => new Uint8Array(n), cap * L),
    lotMethod: grow(p?.lotMethod, (n) => new Uint8Array(n), cap * L),
    lotDeposit: grow(p?.lotDeposit, (n) => new Int32Array(n).fill(-1), cap * L),
    lotStaff: grow(p?.lotStaff, (n) => new Float32Array(n), cap * L),
    lotEff: grow(p?.lotEff, (n) => new Float32Array(n), cap * L),
    lotProfit: grow(p?.lotProfit, (n) => new Float32Array(n), cap * L),
    lotBuild: grow(p?.lotBuild, (n) => new Float32Array(n), cap * L),
    lotOwner: grow(p?.lotOwner, (n) => new Uint8Array(n), cap * L),
    strataShare: grow(p?.strataShare, (n) => new Float32Array(n), cap * 3),
    sol: grow(p?.sol, (n) => new Float32Array(n), cap * 3),
    wage: grow(p?.wage, (n) => new Float32Array(n), cap * 3),
    savings: grow(p?.savings, (n) => new Float32Array(n), cap * 3),
    employed: grow(p?.employed, (n) => new Float32Array(n), cap * 3),
    instrucao: grow(p?.instrucao, (n) => new Float32Array(n), cap),
    obraCap: grow(p?.obraCap, (n) => new Float32Array(n), cap),
    feira: grow(p?.feira, (n) => new Uint16Array(n), cap),
    famine: grow(p?.famine, (n) => new Uint8Array(n), cap),
    mark: grow(p?.mark, (n) => new Int32Array(n), cap),
  };
  return st;
}

// ---------------------------------------------------------------------------------------------
// createEconomy
// ---------------------------------------------------------------------------------------------

/** Share of the pooled trade tariffs the Tesouro draws each realm month (smooths the Comércio line). */
const COM_PAYOUT = 0.4;
/** Corte e pompa (GDD §6b): share of the month's gross income the court takes at a full low Tesouro… */
const COURT_SHARE = 0.1;
/** Below this many months of gross income in the Tesouro the court takes no share at all (young realms). */
const COURT_FLOOR_MONTHS = 3;
/** …"low" = below this many months of gross income… */
const COURT_LOW_MONTHS = 12;
/** …and above COURT_RICH_MONTHS it also spends this share of the excess Tesouro each month… */
const COURT_RATE = 0.03;
/** …"rich" = above this many months of gross income in the Tesouro (below it the excess rule is off)… */
const COURT_RICH_MONTHS = 36;
/** …total court ≤ COURT_CAP_LOW of income up to COURT_RICH_MONTHS, rising smoothly to COURT_CAP_HIGH at… */
const COURT_CAP_LOW = 0.15;
const COURT_CAP_HIGH = 0.4;
/** …this many months; below it the court never makes the month negative either. */
const COURT_CAP_MONTHS = 72;
/** …and past COURT_CAP_MONTHS the cap opens by this share of income per extra month held. */
const COURT_CAP_SLOPE = 0.1;
/**
 * Default per-good tax of a new realm (GDD §6b). A positive rate is a sales tax on what the realm's
 * towns buy (consumption: baskets, army, crafts), so it shows real income wherever the good is used:
 * +5 % on the finished goods of the Oficina group, +10 % on the luxuries, 0 on raw goods. A negative
 * rate stays a subsidy to the producers.
 */
const DEFAULT_GOOD_TAX: readonly (readonly [GoodId, number])[] = [
  [GOOD.bronze, 5],
  [GOOD.ferramentas, 5],
  [GOOD.armas, 5],
  [GOOD.moveis, 5],
  [GOOD.tecidos, 5],
  [GOOD.ceramica, 5],
  [GOOD.pao, 5],
  [GOOD.vinho, 5],
  [GOOD.papel, 5],
  [GOOD.incenso, 10],
  [GOOD.seda, 10],
  [GOOD.tinturas, 10],
  [GOOD.joias, 10],
  [GOOD.especiarias, 10],
];

export function createEconomy(parts: EconParts = {}) {
  let deps: EconomyDepsExt | null = null;
  let st = allocState(1024, null);
  const realms = new Map<PolityId, Realm>();
  /** Realms in insertion order (deterministic iteration). */
  let realmList: Realm[] = [];
  let treaties: Treaty[] = [];
  let nextTreatyId = 1;
  let events: EconEvent[] = [];
  let hist = newHistory();
  let histDirty = true;
  let mapDirty = true;
  let citiesSentDay = -1000;
  /** Viewer the last city list was built for: a new ruler (or a fresh realm) gets its cities at once. */
  let citiesSentFor = 0;
  let scanStamp = 0;
  /** Lowest slot index that may be free (ascending free list without a list). */
  let freeHint = 0;
  /** Bumped whenever a slot's settlement or polity changes (derived caches key on it; not saved). */
  let slotsVer = 0;
  let lastDay = 0;
  // Perf (wall time, view only).
  let perfMs = 0;
  const now: () => number = typeof performance !== "undefined" ? () => performance.now() : () => 0;
  const stats = { famines: 0, faminesAgg: 0, worksBought: 0, worksSpent: 0, spikes: 0, treatiesSigned: 0, ordersApplied: 0, aiBuildRefused: 0, aiRefusedBy: {} as Record<string, number> };
  // Scratch (module-level, no per-day allocation).
  const need = new Float32Array(GOOD_COUNT);

  /** Dense polity → tier byte (0xff = no realm): the daily settlement loop skips tier-0 towns without a Map lookup. */
  let polTier = new Uint8Array(1024).fill(0xff);
  /** Bumped when polTier / realmList change: the daily per-slot work lists below are rebuilt lazily. */
  let tierVer = 0;
  let realmListVer = 0;
  // Per-cycle-slot work lists (counting-sorted, ascending order kept, so results are bit-identical to
  // scanning everything with "% ECON_CYCLE_DAYS === slot"): settlement slots that run town by town and
  // realms, both bucketed by the day of the 30-day cycle they act on.
  let actSlotsV = -1;
  let actTierV = -1;
  const actStart = new Int32Array(ECON_CYCLE_DAYS + 1);
  let actIdx = new Int32Array(256);
  let rlVer = -1;
  const rlStart = new Int32Array(ECON_CYCLE_DAYS + 1);
  let rlIdx = new Int32Array(64);
  function buildActive(): void {
    actSlotsV = slotsVer;
    actTierV = tierVer;
    const cnt = actStart;
    cnt.fill(0);
    const keep = (i: number): boolean => {
      if (st.sid[i] < 0) return false;
      if (baseHook) {
        const pp = st.pol[i];
        if (pp >= 0 && pp < polTier.length && polTier[pp] === 0) return false;
      }
      return true;
    };
    let n = 0;
    for (let i = 0; i < st.n; i++)
      if (keep(i)) {
        cnt[(i % ECON_CYCLE_DAYS) + 1]++;
        n++;
      }
    for (let k = 0; k < ECON_CYCLE_DAYS; k++) cnt[k + 1] += cnt[k];
    if (actIdx.length < n) actIdx = new Int32Array(Math.max(n, actIdx.length * 2));
    const fill = rlFill;
    for (let k = 0; k < ECON_CYCLE_DAYS; k++) fill[k] = cnt[k];
    for (let i = 0; i < st.n; i++) if (keep(i)) actIdx[fill[i % ECON_CYCLE_DAYS]++] = i;
  }
  const rlFill = new Int32Array(ECON_CYCLE_DAYS);
  function buildRealmSlots(): void {
    rlVer = realmListVer;
    const cnt = rlStart;
    cnt.fill(0);
    const L = realmList.length;
    for (let k = 0; k < L; k++) cnt[(((realmList[k].id % ECON_CYCLE_DAYS) + ECON_CYCLE_DAYS) % ECON_CYCLE_DAYS) + 1]++;
    for (let k = 0; k < ECON_CYCLE_DAYS; k++) cnt[k + 1] += cnt[k];
    if (rlIdx.length < L) rlIdx = new Int32Array(Math.max(L, rlIdx.length * 2));
    const fill = rlFill;
    for (let k = 0; k < ECON_CYCLE_DAYS; k++) fill[k] = cnt[k];
    for (let k = 0; k < L; k++) rlIdx[fill[((realmList[k].id % ECON_CYCLE_DAYS) + ECON_CYCLE_DAYS) % ECON_CYCLE_DAYS]++] = k;
  }
  const setPolTier = (p: PolityId, t: number): void => {
    if (p < 0) return;
    if (p >= polTier.length) {
      const nb = new Uint8Array(Math.max(p + 1, polTier.length * 2)).fill(0xff);
      nb.set(polTier);
      polTier = nb;
    }
    if (polTier[p] !== t) tierVer++;
    polTier[p] = t;
  };
  const syncPolTiers = (): void => {
    tierVer++;
    polTier.fill(0xff);
    for (const r of realmList) setPolTier(r.id, r.tier);
  };
  /** Set once the Feira net exists (realmOf may run during setup, before it is created). */
  let onRealmsChanged = (): void => {};
  const realmOf = (p: PolityId): Realm => {
    let r = realms.get(p);
    if (!r) {
      r = newRealm(p);
      realms.set(p, r);
      realmList.push(r);
      realmListVer++;
      setPolTier(p, r.tier);
      // A (re)created realm must get its Feira link the same way a load would give it.
      onRealmsChanged();
    }
    return r;
  };

  // ---- Feiras: market regions of neighbouring realms + organic trade (market.ts) ----
  /** A realm's store: the aggregated ledger for far realms, else the capital's celeiro. */
  function storeAvail(p: PolityId, g: GoodId): number {
    const camp = campOfP(p);
    if (camp) return bandOffer(camp.pop, g);
    const r = realms.get(p);
    if (r && r.tier === 0 && baseHook) return baseHook.stockOf(p, g);
    const slot = deps ? capitalSlot(p) : -1;
    return slot >= 0 ? Math.max(0, st.stock[slot * GOOD_COUNT + g]) : 0;
  }
  function storeMove(p: PolityId, g: GoodId, dq: number): void {
    // A band trades in kind: what it sells comes from its herds and hunt, what it buys is used at once.
    if (campOfP(p)) return;
    const r = realms.get(p);
    if (r && r.tier === 0 && baseHook) return baseHook.addStock(p, g, dq);
    const slot = deps ? capitalSlot(p) : -1;
    if (slot < 0) return;
    const i = slot * GOOD_COUNT + g;
    const v = st.stock[i] + dq;
    st.stock[i] = v > 0 ? v : 0;
  }
  const net = createFeiraNet(
    {
      realms: () => realmList,
      capital(p) {
        const s = deps!.settlement(deps!.capitalOf(p));
        return s ? { id: s.id, lon: s.lon, lat: s.lat } : null;
      },
      settlementName: (id) => (deps && deps.settlementName ? deps.settlementName(id) : "capital"),
      atWar: (a, b) => a !== b && deps!.atWar(a, b),
      atWarAny: (p) => !deps!.warsOf || deps!.warsOf(p) > 0,
      available: storeAvail,
      move: storeMove,
      storeRef(p, out) {
        // Same store as storeAvail / storeMove (aggregated ledger for far realms, else the capital).
        const r = realms.get(p);
        if (r && r.tier === 0 && baseHook) {
          out.arr = baseHook.stockArray(p);
          out.off = 0;
          out.core = false;
          return;
        }
        const slot = deps ? capitalSlot(p) : -1;
        out.arr = slot >= 0 ? st.stock : null;
        out.off = slot >= 0 ? slot * GOOD_COUNT : 0;
        out.core = true;
      },
      // ---- M5 Teia host (docs/M5-TEIA-SPEC.md §2) ----
      tierOf: (p) => realms.get(p)?.tier ?? 0,
      isBand: (p) => campOfP(p) !== null,
      capitalStage: (p) => deps?.settlement(deps.capitalOf(p))?.stage ?? 0,
      forEachTown(p, fn) {
        const d = deps;
        if (!d) return;
        for (let slot = 0; slot < st.n; slot++) {
          if (st.sid[slot] < 0 || st.pol[slot] !== p) continue;
          const s = d.settlement(st.sid[slot]);
          if (s) fn(slot, s.id, s.lon, s.lat, s.pop, s.stage, s.cell);
        }
      },
      slotOf: (sid) => slotFor(sid),
      slotStoreRef(slot, out) {
        out.arr = slot >= 0 && slot < st.n ? st.stock : null;
        out.off = slot >= 0 ? slot * GOOD_COUNT : 0;
        out.core = true;
      },
      slotProduced: (slot, g) => st.produced[slot * GOOD_COUNT + g],
      slotUsed: (slot, g) => st.consumed[slot * GOOD_COUNT + g],
      slotHasPort(slot) {
        const b = buildingIdOf("porto");
        if (b < 0) return false;
        for (let l = 0; l < MAX_LOTS; l++) {
          const i = slot * MAX_LOTS + l;
          if (st.lotBuilding[i] === b && st.lotLevel[i] >= 1) return true;
        }
        return false;
      },
      slotHasMarket(slot) {
        const b = buildingIdOf("mercado");
        if (b < 0) return false;
        for (let l = 0; l < MAX_LOTS; l++) {
          const i = slot * MAX_LOTS + l;
          if (st.lotBuilding[i] === b && st.lotLevel[i] >= 1) return true;
        }
        return false;
      },
      grid: () => deps!.grid,
      ideasMask: (p) => (deps ? deps.ideasMask(p) : 0),
      bookToll(p, v) {
        const r = realms.get(p);
        if (r && v > 0) r.comCur += v;
      },
      bookTransitTax(p, g, value) {
        const r = realms.get(p);
        if (!r || !(value > 0)) return;
        const rate = r.goodTax[g] / 100;
        if (rate > 0) r.goodsCur += value * rate * TRANSIT_TAX_SHARE;
      },
      transitTaxRate(p, g) {
        const r = realms.get(p);
        const rate = r ? r.goodTax[g] / 100 : 0;
        return rate > 0 ? rate * TRANSIT_TAX_SHARE : 0;
      },
    },
    {
      push(e: EconEvent) {
        // M5 Teia: the Chronicle names the Feira that became a hub.
        if (e.type === "feiraHub" && e.name === undefined) e.name = net.nameOf(e.feira);
        return events.push(e);
      },
    },
  );
  // ---- M5 Teia: Rotas da Coroa (crownRoutes.ts, SIM-ROUTES) ----
  const routes = createCrownRoutes({
    atWar: (a, b) => a !== b && !!deps && deps.atWar(a, b),
    treasury: (p) => (deps ? deps.treasury(p) : 0),
    payFreight(p, v) {
      if (!deps || !(v > 0)) return;
      deps.addTreasury(p, -v);
      const r = realms.get(p);
      if (r) r.freteCur = (r.freteCur ?? 0) + v;
    },
    feiraBySeat(p, sid) {
      const f = net.nodeBySeat(sid);
      return f > 0 && net.ownerOf(f) === p ? f : 0;
    },
    atWarAny: (p) => !!deps && !!deps.warsOf && deps.warsOf(p) > 0,
    feiraUse(p, f, g) {
      // Σ last month's use of the good by p's towns whose Feira is f (unknown town → the capital's Feira).
      // One pass over the slots per (realm, day): the AI asks for several goods and Feiras in a row.
      if (useFor !== p || useDay !== lastDay) {
        useFor = p;
        useDay = lastDay;
        useTab.clear();
        const own = net.feirasOfRealm(p, routeOwnScratch);
        const capF = own.length > 0 ? own[0] : 0;
        for (let slot = 0; slot < st.n; slot++) {
          if (st.sid[slot] < 0 || st.pol[slot] !== p) continue;
          const nf = net.nodeOfSettlement(st.sid[slot]) || capF;
          let row = useTab.get(nf);
          if (!row) useTab.set(nf, (row = new Float64Array(GOOD_COUNT)));
          for (let k = 0; k < GOOD_COUNT; k++) row[k] += st.consumed[slot * GOOD_COUNT + k];
        }
      }
      return useTab.get(f)?.[g] ?? 0;
    },
    price: (p, g) => realms.get(p)?.price[g] ?? BASE_PRICE[g],
    settlementPos(sid) {
      const s = deps ? deps.settlement(sid) : null;
      return s ? { lon: s.lon, lat: s.lat, name: deps!.settlementName ? deps!.settlementName(sid) : "" } : null;
    },
    net,
    pushEvent: (e) => events.push(e),
  });
  const routeOwnScratch: number[] = [];
  /** feiraUse cache (derived, per realm and day; not saved). */
  let useFor = -1;
  let useDay = -1;
  const useTab = new Map<number, Float64Array>();
  onRealmsChanged = () => net.realmsChanged();

  /** Tax view of a realm: rates, plus the last month's sales value per good (sales-tax base) and the subsidy cut. */
  function taxView(r: Realm): TaxView {
    const sold = new Float32Array(GOOD_COUNT);
    // Everything the realm's towns bought/used last month (baskets, workshop inputs and tools, building
    // materials, army goods) at the capital Feira price: the base of the per-good sales tax.
    for (let g = 0; g < GOOD_COUNT; g++) sold[g] = r.cons[g] * r.price[g];
    return { goodRate: new Int16Array(r.goodTax), stratum: [r.stratumTax[0], r.stratumTax[1], r.stratumTax[2]], tariff: r.tariff, production: r.prodTax, soldValue: sold, incentivePaid: r.subsPaid };
  }

  /** City view: the deposits a town keeps and, per deposit, the build verdict (with the town using it). */
  function depositFields(slot: number, viewer: PolityId, lon: number, lat: number): Pick<CityEconView, "deposits" | "depositWhy"> {
    if (!coreHook) return { deposits: [] };
    if (!coreHook.depositVerdicts) return { deposits: coreHook.slotDeposits(slot) };
    const v = coreHook.depositVerdicts(slot, viewer, lon, lat);
    const why = v.why.map((w, i) => {
      if (w !== "otherTown") return w;
      const os = v.bySlot[i];
      const sid = os >= 0 && os < st.n ? st.sid[os] : -1;
      const nm = sid >= 0 && deps?.settlementName ? deps.settlementName(sid) : "";
      return nm ? `otherTown:${nm}` : w;
    });
    return { deposits: v.ids, depositWhy: why };
  }

  // ---- slots ----
  function slotFor(id: SettlementId): number {
    return id >= 0 && id < st.slotOf.length ? st.slotOf[id] : -1;
  }
  function addSlot(s: EconSettlementView): number {
    if (s.id >= st.slotOf.length) {
      const b = new Int32Array(Math.max(s.id + 1, st.slotOf.length * 2)).fill(-1);
      b.set(st.slotOf);
      st.slotOf = b;
    }
    let slot = -1;
    for (let i = freeHint; i < st.n; i++)
      if (st.sid[i] < 0) {
        slot = i;
        break;
      }
    freeHint = slot < 0 ? st.n + 1 : slot + 1;
    if (slot < 0) {
      if (st.n >= st.cap) st = allocState(st.cap * 2, st);
      slot = st.n++;
    }
    slotsVer++;
    st.slotOf[s.id] = slot;
    st.sid[slot] = s.id;
    st.pol[slot] = s.polity;
    const G = GOOD_COUNT;
    st.stock.fill(0, slot * G, slot * G + G);
    st.produced.fill(0, slot * G, slot * G + G);
    st.consumed.fill(0, slot * G, slot * G + G);
    // A new town starts with three months of grain.
    st.stock[slot * G + GOOD.grao] = (s.pop / 1000) * 9;
    // ...and a village's wood, stone and stone tools (GDD §6c 2026-12-03), enough for a first workshop.
    st.stock[slot * G + GOOD.madeira] = START_MADEIRA;
    st.stock[slot * G + GOOD.pedra] = START_PEDRA;
    st.stock[slot * G + GOOD.ferramentas] = START_FERRAMENTAS;
    st.lotBuilding.fill(-1, slot * MAX_LOTS, slot * MAX_LOTS + MAX_LOTS);
    st.lotLevel.fill(0, slot * MAX_LOTS, slot * MAX_LOTS + MAX_LOTS);
    st.lotDeposit.fill(-1, slot * MAX_LOTS, slot * MAX_LOTS + MAX_LOTS);
    const big = s.stage >= 3;
    st.strataShare[slot * 3] = big ? 0.8 : 0.92;
    st.strataShare[slot * 3 + 1] = big ? 0.16 : 0.07;
    st.strataShare[slot * 3 + 2] = big ? 0.04 : 0.01;
    for (let k = 0; k < 3; k++) {
      st.sol[slot * 3 + k] = 5;
      st.wage[slot * 3 + k] = WAGE_FLOOR[k] * 3.5;
      st.savings[slot * 3 + k] = 0;
      st.employed[slot * 3 + k] = 1;
    }
    st.instrucao[slot] = 0;
    st.obraCap[slot] = 0;
    st.feira[slot] = 0;
    st.famine[slot] = 0;
    st.mark[slot] = scanStamp;
    realmOf(s.polity);
    // M5 Teia: a new town of a full-detail realm may become a Feira seat (or join one).
    webTouch(s.polity);
    return slot;
  }
  /** M5 Teia: towns of full-detail realms shape the web (seats, members): rebuild it at the next slot 0. */
  function webTouch(p: PolityId): void {
    if (p >= 0 && p < polTier.length && polTier[p] !== 0xff && polTier[p] >= 1) net.markDirty();
  }
  function freeSlot(slot: number): void {
    webTouch(st.pol[slot]);
    slotsVer++;
    if (slot < freeHint) freeHint = slot;
    const id = st.sid[slot];
    if (id >= 0 && id < st.slotOf.length) st.slotOf[id] = -1;
    st.sid[slot] = -1;
  }

  /** Society revision last synced (-1 = scan on the next sync). View of the society, not saved: the scan is idempotent. */
  let setlRevSeen = -1;
  /**
   * New settlements get their slot (and their realm) at once: a city founded, a band settled, a new
   * civilization's first village. Only adds what is missing, so running it again (or after a load)
   * changes nothing. Called at the start of each economy day and after every applied order.
   */
  function syncSettlements(): void {
    const d = deps;
    if (!d || !d.settlementRev) return;
    const rev = d.settlementRev();
    if (rev === setlRevSeen) return;
    setlRevSeen = rev;
    d.forEachSettlement((s) => {
      if (slotFor(s.id) < 0) addSlot(s);
    });
  }

  /** Monthly scan (day % 30 === 0): new / gone / transferred settlements (society has no hooks). */
  function reconcile(day: number): void {
    const d = deps!;
    scanStamp++;
    const stamp = scanStamp;
    d.forEachSettlement((s) => {
      let slot = slotFor(s.id);
      if (slot < 0) slot = addSlot(s);
      else if (st.pol[slot] !== s.polity) transfer(slot, st.pol[slot], s.polity, day);
      st.mark[slot] = stamp;
    });
    for (let i = 0; i < st.n; i++) if (st.sid[i] >= 0 && st.mark[i] !== stamp) freeSlot(i);
  }

  function transfer(slot: number, from: PolityId, to: PolityId, _day: number): void {
    // Conquest: 50 % of the stores are looted into the conqueror's Tesouro (§10); crown lots change crown.
    const G = GOOD_COUNT;
    const rTo = realmOf(to);
    let loot = 0;
    for (let g = 0; g < G; g++) {
      const v = st.stock[slot * G + g] * 0.5;
      st.stock[slot * G + g] -= v;
      loot += v * rTo.price[g];
    }
    st.pol[slot] = to;
    slotsVer++;
    webTouch(from);
    webTouch(to);
    if (loot > 0 && from !== to && from > 0) {
      deps!.addTreasury(to, loot * 0.25);
      rTo.saqueCur += loot * 0.25;
    }
  }

  // ---- settlement month (baseline) ----
  function settlementMonth(slot: number, s: EconSettlementView, r: Realm, day: number): void {
    if (coreHook && r.tier >= 1) {
      const t0 = now();
      coreHook.settlementMonth(st, slot, s, r, day);
      coreMsAcc += now() - t0;
      return;
    }
    if (parts.settlementMonth) return parts.settlementMonth(st, slot, s, r, day);
    const d = deps!;
    const G = GOOD_COUNT;
    const o = slot * G;
    const grid = d.grid;
    const cell = s.cell;
    const k = s.pop / 1000;
    if (k <= 0) return;
    // A sampled month of a far realm stands for LOD_PERIOD months (population / loyalty effects).
    const lodMul = r.tier === 0 ? LOD_PERIOD : 1;
    const fert = grid.fertility[cell] ?? 0;
    const coast = grid.coastKm[cell] <= 15;
    const river = grid.river[cell];
    const moist = grid.moisture[cell] / 255;
    const slope = grid.slope[cell] / 255;
    const temp = grid.tempC[cell];
    const prod = st.produced;
    const stock = st.stock;
    const cons = st.consumed;
    prod.fill(0, o, o + G);
    cons.fill(0, o, o + G);
    const shC = st.strataShare[slot * 3];
    const shA = st.strataShare[slot * 3 + 1];
    const shL = st.strataShare[slot * 3 + 2];
    // Ideas lift the land a little (each adopted Idea +1.5 %, max +30 %; cached per realm month).
    const ideaMul = r.ideaMul;
    const instr = st.instrucao[slot];
    const green = d.saharaGreen();
    const desertGreen = temp > 18 && moist < 0.2 ? green * 0.4 : 0;
    // Area production (camponeses work the land; artesãos the crafts).
    const farm = k * shC;
    prod[o + GOOD.grao] = farm * 4.4 * (0.25 + fert + desertGreen) * ideaMul;
    prod[o + GOOD.peixe] = coast ? farm * 0.9 : river >= 4 ? farm * 0.45 : 0;
    prod[o + GOOD.gado] = farm * 0.35 * (0.4 + (1 - slope) * (1 - fert) + desertGreen);
    prod[o + GOOD.frutas] = temp > 12 ? farm * 0.3 * moist : 0;
    prod[o + GOOD.sal] = coast ? k * 0.14 : k * 0.04 * (1 - moist);
    prod[o + GOOD.madeira] = k * 0.4 * moist;
    prod[o + GOOD.pedra] = k * 0.2 * (0.2 + slope);
    prod[o + GOOD.argila] = river > 0 ? k * 0.2 : 0;
    prod[o + GOOD.la] = farm * 0.12 * (1 - fert);
    prod[o + GOOD.linho] = farm * 0.1 * fert;
    prod[o + GOOD.cavalos] = temp < 18 && moist < 0.45 ? farm * 0.04 * (1 - slope) : farm * 0.008;
    // Metals from rough ground (deposits.ts refines this into point deposits).
    const elev = grid.elevM[cell];
    const rough = elev > 500 || slope > 0.06 ? Math.min(1, 0.2 + elev / 2500 + slope) : 0;
    prod[o + GOOD.ferro] = k * 0.06 * rough * ideaMul;
    prod[o + GOOD.cobre] = k * 0.04 * rough;
    prod[o + GOOD.estanho] = k * 0.008 * rough * (temp < 15 ? 1 : 0.3);
    // Crafts (artesãos), bounded by the raw goods in store.
    const art = k * shA * (1 + 0.5 * instr) * ideaMul;
    const craft = (out: GoodId, rate: number, inp: GoodId, per: number) => {
      const want = art * rate;
      const have = stock[o + inp] + prod[o + inp];
      const made = Math.min(want, have / per);
      if (made <= 0) return;
      prod[o + out] += made;
      cons[o + inp] += made * per;
    };
    craft(GOOD.tecidos, 0.5, prod[o + GOOD.la] >= prod[o + GOOD.linho] ? GOOD.la : GOOD.linho, 1.5);
    craft(GOOD.ceramica, 0.6, GOOD.argila, 1);
    craft(GOOD.ferramentas, 0.15, GOOD.ferro, 0.8);
    craft(GOOD.armas, 0.12, GOOD.ferro, 1);
    craft(GOOD.moveis, 0.08, GOOD.madeira, 2);
    craft(GOOD.pao, 0.4, GOOD.grao, 0.8);
    craft(GOOD.vinho, 0.2, GOOD.frutas, 1.2);
    if (shL > 0.02) craft(GOOD.papel, 0.05, GOOD.linho, 1);
    // Bronze: copper with a tenth of tin (both from rough ground).
    if (stock[o + GOOD.estanho] + prod[o + GOOD.estanho] > 0.01) {
      const tin = stock[o + GOOD.estanho] + prod[o + GOOD.estanho];
      const made = Math.min(art * 0.04, (stock[o + GOOD.cobre] + prod[o + GOOD.cobre]) / 0.9, tin / 0.1);
      if (made > 0) {
        prod[o + GOOD.bronze] += made;
        cons[o + GOOD.cobre] += made * 0.9;
        cons[o + GOOD.estanho] += made * 0.1;
      }
    }
    // Into store.
    for (let g = 0; g < G; g++) stock[o + g] += prod[o + g] - cons[o + g];
    // Army draw (§8): this town's share of the realm's men.
    const armyK = r.armyPerKPop * k;
    if (armyK > 0)
      for (let i = 0; i < ARMY_NEED.length; i++) {
        const g = ARMY_NEED[i][0];
        const q = ARMY_NEED[i][1] * armyK;
        const got = Math.min(q, Math.max(0, stock[o + g]));
        stock[o + g] -= got;
        cons[o + g] += got;
        r.armyNeed[i] += q;
        r.armyGot[i] += got;
        r.demCur[g] += q;
      }
    // Baskets (survival → comfort → luxury, substitution by factor; cheapest first is the realm price order).
    const food = k * 3.05;
    const sat = basket(o, need, food, k, r);
    const comfort = comfortBasket(o, k, shA + shL, r);
    const lux = shA + shL > 0.05 ? luxBasket(o, k * (shA * 0.3 + shL), r) : 0;
    // Upkeep sinks (§1 obras): firewood and timber, masonry, tool wear, bronze fittings.
    take(o, GOOD.madeira, k * 0.3, r);
    take(o, GOOD.pedra, k * 0.12, r);
    take(o, GOOD.ferramentas, k * shA * 0.08, r);
    take(o, GOOD.bronze, k * shA * 0.05, r);
    const sol = 4 * sat + 4 * comfort + 2 * lux;
    for (let c = 0; c < 3; c++) {
      const i = slot * 3 + c;
      const target = c === 0 ? sol : Math.min(10, sol + c * 0.8);
      st.sol[i] += (target - st.sol[i]) * 0.3;
      r.strataPopCur[c] += s.pop * st.strataShare[i];
      r.solPopCur[c] += s.pop * st.strataShare[i] * st.sol[i];
      st.wage[i] = WAGE_FLOOR[c] * (3.05 * r.price[GOOD.grao] + 0.1 * r.price[GOOD.sal] + 0.1 * r.price[GOOD.tecidos]);
      // Head tax on the money income of the stratum (subsistence in kind is not taxed for camponeses).
      const income = (s.pop * st.strataShare[i] / 1000) * st.wage[i] * (c === 0 ? 0.35 : 1);
      const tax = income * HEAD_TAX[r.stratumTax[c]] * (s.relief ? TAX_RELIEF_MUL : 1);
      r.headCur += tax;
      st.savings[i] += (income - tax) * (c === 0 ? 0.02 : c === 1 ? 0.1 : 0.2);
    }
    // Instruction: letrados teach slowly (schools in construction.ts raise the cap).
    // M5: the education sector scales the reach (target) and the pace (rate) of the teaching.
    const eLv = r.budgetLv[3] / 100;
    const target = Math.min(1, (shL * 4 + (s.stage >= 3 ? 0.05 : 0)) * eduTargetMul(eLv));
    st.instrucao[slot] += (target - st.instrucao[slot]) * Math.min(0.2, 0.05 * eduRateMul(eLv));
    r.instrCur += st.instrucao[slot] * s.pop;
    // Spoilage + storage cap (a year of use).
    for (let g = 0; g < G; g++) {
      let v = stock[o + g];
      if (v < 0) v = 0;
      v *= 1 - SPOIL[g];
      const capQ = Math.max(4, (prod[o + g] + cons[o + g]) * 12);
      if (v > capQ) v = capQ;
      stock[o + g] = v;
      r.prodCur[g] += prod[o + g];
      r.consCur[g] += cons[o + g];
      r.stockCur[g] += v;
      r.supCur[g] += prod[o + g];
      const tg = r.goodTax[g];
      const sold = prod[o + g] * 0.5 * r.price[g];
      // Positive rate: sales tax on what the town bought/used; negative: subsidy on the producers' sales.
      if (tg > 0) r.goodsCur += (cons[o + g] * r.price[g] * tg) / 100;
      else if (tg < 0) {
        r.subsCur += (sold * -tg) / 100;
        r.subsWantCur += (sold * -tg) / 100;
      }
      r.prodTaxCur += sold * 0.2 * (r.prodTax / 100) * (s.relief ? TAX_RELIEF_MUL : 1);
    }
    // SoL effects (§4): loyalty toward expected, hunger losses, famine.
    const meanSol = st.sol[slot * 3] * shC + st.sol[slot * 3 + 1] * shA + st.sol[slot * 3 + 2] * shL;
    const exp = EXPECTED_SOL[0] * shC + EXPECTED_SOL[1] * shA + EXPECTED_SOL[2] * shL;
    d.addLoyalty(s.id, Math.max(-1.5, Math.min(1, (meanSol - exp) * 0.05)) * lodMul, "sol");
    if (sat < 0.6) d.addPop(s.id, -Math.min(0.3, (0.6 - sat) * 0.01 * lodMul) * s.pop);
    // (Growth bonus from SoL: pops.ts — each addPop re-aggregates the realm, so the baseline only hurts.)
    if (sat < 0.4) {
      if (st.famine[slot] < 255) st.famine[slot]++;
      if (st.famine[slot] === 2) stats.famines++;
      if (st.famine[slot] === 2 && s.stage >= 2) {
        if (allowEvent(r, 0, day, s.polity === d.playerPolity() || s.stage >= 2))
          events.push({ type: "famine", polityId: s.polity, settlementId: s.id, day, lon: s.lon, lat: s.lat });
      }
    } else st.famine[slot] = 0;
  }

  /** Survival basket: food (substitution), salt, clothing. Returns 0..1 satisfaction. */
  function basket(o: number, _n: Float32Array, food: number, k: number, r: Realm): number {
    const stock = st.stock;
    const cons = st.consumed;
    // Food: grão 1, pão 1.3, peixe 1.1, gado 1.5, frutas 0.8 — cheapest per need first (2 passes).
    let left = food;
    left = eat(o, GOOD.pao, 1.3, left, r);
    left = eat(o, GOOD.peixe, 1.1, left, r);
    left = eat(o, GOOD.grao, 1, left, r);
    left = eat(o, GOOD.frutas, 0.8, left, r);
    left = eat(o, GOOD.gado, 1.5, left, r);
    const foodSat = 1 - left / food;
    let salt = k * 0.11;
    const ds = Math.min(salt, stock[o + GOOD.sal]);
    stock[o + GOOD.sal] -= ds;
    cons[o + GOOD.sal] += ds;
    r.demCur[GOOD.sal] += salt;
    salt = ds / (k * 0.11);
    let cloth = k * 0.12;
    const dc = Math.min(cloth, stock[o + GOOD.tecidos]);
    stock[o + GOOD.tecidos] -= dc;
    cons[o + GOOD.tecidos] += dc;
    r.demCur[GOOD.tecidos] += cloth;
    let raw = cloth - dc;
    const dl = Math.min(raw / 0.4, stock[o + GOOD.la]);
    stock[o + GOOD.la] -= dl;
    cons[o + GOOD.la] += dl;
    raw -= dl * 0.4;
    cloth = 1 - raw / cloth;
    return Math.max(0, Math.min(1, foodSat * 0.85 + salt * 0.07 + cloth * 0.08));
  }
  function eat(o: number, g: GoodId, factor: number, left: number, r: Realm): number {
    if (left <= 0) return 0;
    const want = left / factor;
    r.demCur[g] += want * 0.25;
    const got = Math.min(want, st.stock[o + g]);
    st.stock[o + g] -= got;
    st.consumed[o + g] += got;
    return left - got * factor;
  }
  function take(o: number, g: GoodId, q: number, r: Realm): number {
    r.demCur[g] += q;
    if (q <= 0) return 1;
    const got = Math.min(q, st.stock[o + g]);
    st.stock[o + g] -= got;
    st.consumed[o + g] += got;
    return got / q;
  }
  function comfortBasket(o: number, k: number, upper: number, r: Realm): number {
    const a = take(o, GOOD.ceramica, k * (0.1 + upper * 0.3), r);
    const b = Math.max(take(o, GOOD.vinho, k * (0.2 + upper * 0.3), r), 0);
    const c = take(o, GOOD.gado, k * 0.3, r);
    const dd = upper > 0.05 ? take(o, GOOD.papel, k * upper * 0.1, r) : 1;
    const e = take(o, GOOD.moveis, k * upper * 0.05, r);
    return (a + b + c + dd + e) / 5;
  }
  function luxBasket(o: number, k: number, r: Realm): number {
    if (k <= 0) return 0;
    const a = take(o, GOOD.joias, k * 0.02, r);
    const b = take(o, GOOD.especiarias, k * 0.03, r);
    const c = take(o, GOOD.seda, k * 0.01, r);
    const dd = take(o, GOOD.incenso, k * 0.02, r);
    const e = take(o, GOOD.cavalos, k * 0.01, r);
    return (a + b + c + dd + e) / 5;
  }

  function allowEvent(r: Realm, type: number, day: number, ok: boolean): boolean {
    if (!ok) return false;
    const y = Math.floor(day / 360);
    if (r.evtYear[type] === y) return false;
    r.evtYear[type] = y;
    return true;
  }

  // ---- realm month (§4 fiscal, §8 army, prices, AI, history) ----
  function realmMonth(r: Realm, day: number): void {
    const d = deps!;
    const G = GOOD_COUNT;
    // LOD (§9): a far realm sleeps LOD_PERIOD − 1 months, then opens a 30-day window in which its
    // settlements run; the books of that sampled month are scaled to the whole period.
    if (r.tier === 0 && r.lodWait > 0) {
      if (--r.lodWait === 0) r.winStart = day;
      return;
    }
    // Swap the monthly accumulators.
    for (let g = 0; g < G; g++) {
      r.prod[g] = r.prodCur[g];
      r.cons[g] = r.consCur[g];
      r.stock[g] = r.stockCur[g];
      r.sup[g] = r.supCur[g] + r.stockCur[g] / 6;
      r.dem[g] = r.demCur[g];
      r.prodCur[g] = r.consCur[g] = r.stockCur[g] = r.supCur[g] = r.demCur[g] = 0;
      // Price (§4 market): base × clamp(((D+1)/(S+1))^0.75), smoothed 0.35.
      // In a Feira the price is the region's (market.ts feiraMonth writes it to every member), so the
      // (software, deterministic) dpow is only paid by realms outside any Feira.
      if (r.feira === 0) {
        let ratio = (r.dem[g] + 1) / (r.sup[g] + 1);
        if (ratio < 1e-3) ratio = 1e-3;
        let mul = dpow(ratio, PRICE_ELASTICITY);
        if (mul < PRICE_MIN_MUL) mul = PRICE_MIN_MUL;
        else if (mul > PRICE_MAX_MUL) mul = PRICE_MAX_MUL;
        r.price[g] += 0.35 * (BASE_PRICE[g] * mul - r.price[g]);
      }
      // Goods the realm holds or makes itself never "arrive" (goodArrived fires on imports only).
      if (r.stock[g] > 0.05 || r.prod[g] > 0) r.seen |= 1 << g;
      const bit = 1 << g;
      if (r.spikeMask & bit) {
        if (r.price[g] < 2.4 * BASE_PRICE[g]) r.spikeMask &= ~bit;
      } else if (r.price[g] >= 3 * BASE_PRICE[g] && r.dem[g] > 1 && r.prod[g] > 0.5) {
        // Counted once per rising edge (hysteresis), not every month the price stays high.
        r.spikeMask |= bit;
        stats.spikes++;
        if (allowEvent(r, 1, day, r.id === d.playerPolity())) {
          const cap = d.settlement(d.capitalOf(r.id));
          events.push({ type: "priceSpike", polityId: r.id, feira: 0, good: g, mul: r.price[g] / BASE_PRICE[g], day, lon: cap ? cap.lon : 0, lat: cap ? cap.lat : 0 });
        }
      }
    }
    for (let c = 0; c < 3; c++) {
      r.strataPop[c] = r.strataPopCur[c];
      r.sol[c] = r.strataPopCur[c] > 0 ? r.solPopCur[c] / r.strataPopCur[c] : r.sol[c];
      r.strataPopCur[c] = r.solPopCur[c] = 0;
    }
    r.pop = r.strataPop[0] + r.strataPop[1] + r.strataPop[2];
    r.instr = r.pop > 0 ? r.instrCur / r.pop : 0;
    r.instrCur = 0;
    // Army supply (§8).
    let sup = 0;
    let wsum = 0;
    for (let i = 0; i < ARMY_NEED.length; i++) {
      const w = ARMY_NEED[i][2];
      wsum += w;
      sup += w * (r.armyNeed[i] > 0 ? r.armyGot[i] / r.armyNeed[i] : 1);
      r.armyNeed[i] = 0;
      r.armyGot[i] = 0;
    }
    r.armySupply = (wsum > 0 ? sup / wsum : 1) * armySupplyMul(r.budgetLv[0] / 100);
    const men = d.armyMen(r.id);
    r.armyPerKPop = r.pop > 0 ? men / 1000 / (r.pop / 1000) : 0;
    // Treaties of this realm settle in treatyMonth (own slot). Budget.
    const b = r.budget;
    const land = d.landIncome ? d.landIncome(r.id) : 0;
    b.income.capitacao = r.headCur;
    b.income.bens = r.goodsCur;
    b.income.producao = r.prodTaxCur;
    b.income.terra = land * TERRA_WEIGHT;
    b.expense.subsidios = r.subsCur;
    // M5: unit wages booked by the war module ("soldo") join the army line; upkeep ("manutencao") has its own.
    b.expense.exercito = (d.armyUpkeep ? d.armyUpkeep(r.id) : 0) + r.soldoCur / r.lodMonths;
    b.expense.manutencao = r.manutCur / r.lodMonths;
    r.soldoCur = r.manutCur = 0;
    // M5 Teia: freight of Rotas da Coroa and imported treaties, already taken from the Tesouro (payFreight /
    // treatyMonth): booked here so the month's reconciliation ("outras") does not count it again.
    b.expense.fretes = (r.freteCur ?? 0) / r.lodMonths;
    r.freteCur = 0;
    // Subsidies without a Tesouro are cut (§4). Full-detail realms (econ-core) already paid their
    // producers against the Tesouro (construction.ts fiscal.pay caps by it), so their booked line is
    // always charged — cutting it here would leave the producers' money coming from nowhere.
    const treasury = d.treasury(r.id);
    let subs = r.subsCur;
    if (treasury <= 0 && !(coreHook && r.tier >= 1)) subs = 0;
    b.expense.subsidios = subs;
    // View: share of the asked-for subsidies actually paid (1 = in full, 0 = cut by an empty Tesouro).
    r.subsPaid = r.subsWantCur > 1e-9 ? Math.min(1, subs / r.subsWantCur) : 1;
    r.subsWantCur = 0;
    // The war module already credited the full land income: take back the (1 − weight) share.
    const mo = r.lodMonths;
    // Tariffs of the organic trade (market.ts) pool in comCur; route months land unevenly across the
    // cycle and flows come and go with the price gaps, so the Tesouro draws COM_PAYOUT of the pool per
    // month (a sampled far realm takes it all). Booked line and Tesouro move by the same amount.
    const comPay = mo > 1 ? r.comCur : r.comCur * COM_PAYOUT;
    b.income.comercio = comPay / mo;
    const delta = (r.headCur + r.goodsCur + r.prodTaxCur - subs - land * (1 - TERRA_WEIGHT)) * mo + comPay; // treaty payments already moved Tesouro → Tesouro (treatyMonth)
    r.comCur -= comPay;
    if (r.comCur < 1e-6) r.comCur = 0;
    d.addTreasury(r.id, delta);
    // Corte e pompa (GDD §6b "Saídas do Tesouro"): feasts, gifts and monuments, in months m of gross
    // income held in the Tesouro. m ≤ COURT_FLOOR_MONTHS: nothing; up to COURT_LOW_MONTHS the share
    // grows to COURT_SHARE of the month's income; above COURT_RICH_MONTHS, COURT_RATE of the excess
    // Tesouro per month on top. The total (crown institutions' corteCur included) is capped at
    // COURT_CAP_LOW of income up to COURT_RICH_MONTHS, rising smoothly to COURT_CAP_HIGH at
    // COURT_CAP_MONTHS; below COURT_CAP_MONTHS the court also never makes the month negative (a newly
    // chosen realm starts in the black). Far realms book mo months at once.
    const inc = b.income.capitacao + b.income.bens + b.income.producao + b.income.terra + b.income.comercio + b.income.tratados;
    // The court scales with the realm's whole income (§6b "proporcionais à renda"): the booked lines plus
    // the Tesouro inflows outside them (crown workshop profit, tribute and plunder).
    const incC = inc + (r.coroaCur + r.saqueCur) / mo;
    // M5 education sector: masters, scribes and schools paid from the Tesouro (share of the income × level).
    let edu = 0;
    const eduLv = r.budgetLv[3] / 100;
    const tEdu = d.treasury(r.id);
    if (incC > 0 && tEdu > 0 && eduLv > 0) {
      edu = EDU_SHARE * eduLv * incC * mo;
      if (edu > tEdu) edu = tEdu;
      d.addTreasury(r.id, -edu);
    }
    b.expense.educacao = edu / mo;
    const tNow = d.treasury(r.id);
    const months = incC > 0 ? tNow / incC : tNow > 0 ? 99 : 0;
    const courtK = courtMul(r.budgetLv[4] / 100);
    let pomp = 0;
    if (tNow > 0 && incC > 0 && courtK > 0) {
      const inc = incC;
      const m = tNow / inc;
      const fill = m <= COURT_FLOOR_MONTHS ? 0 : m < COURT_LOW_MONTHS ? (m - COURT_FLOOR_MONTHS) / (COURT_LOW_MONTHS - COURT_FLOOR_MONTHS) : 1;
      let want = COURT_SHARE * inc * fill;
      if (m > COURT_RICH_MONTHS) want += (tNow - COURT_RICH_MONTHS * inc) * COURT_RATE;
      let cap = COURT_CAP_LOW;
      if (m > COURT_RICH_MONTHS) {
        const x = m >= COURT_CAP_MONTHS ? 1 : (m - COURT_RICH_MONTHS) / (COURT_CAP_MONTHS - COURT_RICH_MONTHS);
        cap += (COURT_CAP_HIGH - COURT_CAP_LOW) * x * x * (3 - 2 * x);
        // A hoard of many years of income: the cap keeps opening (else a realm with a wide margin
        // would pile up its Tesouro without end; past ~80 months the 3 %/month excess rule runs uncapped).
        if (m > COURT_CAP_MONTHS) cap += COURT_CAP_SLOPE * (m - COURT_CAP_MONTHS);
      }
      // M5: the court sector level scales the pomp and its cap (60 % = the M4 rule).
      want *= courtK;
      if (want > cap * courtK * inc) want = cap * courtK * inc;
      want -= r.corteCur;
      if (m < COURT_CAP_MONTHS) {
        const preNet = incC - (subs + b.expense.exercito + (b.expense.manutencao ?? 0) + (b.expense.educacao ?? 0) + (b.expense.fretes ?? 0) + r.obrasCur + b.expense.tratados + r.corteCur);
        if (want > preNet) want = preNet;
      }
      if (want > 0) pomp = want * mo;
      if (pomp > tNow) pomp = tNow;
      if (pomp > 0) d.addTreasury(r.id, -pomp);
    }
    b.expense.obras = r.obrasCur;
    b.expense.corte = r.corteCur + pomp / mo;
    r.obrasCur = r.corteCur = 0;
    b.treasury = d.treasury(r.id);
    const exp = b.expense.subsidios + b.expense.exercito + b.expense.obras + b.expense.tratados + b.expense.corte + (b.expense.manutencao ?? 0) + (b.expense.educacao ?? 0) + (b.expense.fretes ?? 0);
    // Tesouro moves outside the lines (view only): crown workshops, loot, own orders, and the rest of
    // the real change since the last realm month ("outras"), so the month's net is what the Tesouro did.
    let x = b.extra;
    if (!x) x = b.extra = { coroa: 0, saques: 0, ordens: 0, outras: 0 };
    x.coroa = r.coroaCur / mo;
    x.saques = r.saqueCur / mo;
    x.ordens = r.ordemCur / mo;
    r.coroaCur = r.saqueCur = r.ordemCur = 0;
    const booked = inc - exp + x.coroa + x.saques - x.ordens;
    const booksOpen = d.hasTreasury ? d.hasTreasury(r.id) : true;
    let other = 0;
    if (booksOpen && r.tPrev === r.tPrev) {
      other = (b.treasury - r.tPrev) / mo - booked;
      if (other < 0.05 && other > -0.05) other = 0;
    }
    x.outras = other;
    r.tPrev = booksOpen ? b.treasury : NaN;
    r.baseNet = inc - exp;
    b.net = booked + other;
    r.bookTier = r.tier;
    // Live forecast (view only): keep the month's untaxed bases and the rates they were taxed at.
    if (r.fcHeadCur || r.fcGoodsCur || r.fcProdCur) {
      r.fc = {
        head: r.fcHeadCur ? new Float64Array(r.fcHeadCur) : new Float64Array(3),
        goods: r.fcGoodsCur ? new Float64Array(r.fcGoodsCur) : new Float64Array(G),
        prod: r.fcProdCur ?? 0,
        stratum: new Uint8Array(r.stratumTax),
        prodTax: r.prodTax,
        tariff: r.tariff,
        goodTax: new Int16Array(r.goodTax),
        lv: new Uint8Array(r.budgetLv),
      };
      r.fcHeadCur?.fill(0);
      r.fcGoodsCur?.fill(0);
      r.fcProdCur = 0;
    }
    r.headCur = r.goodsCur = r.prodTaxCur = r.subsCur = 0;
    b.income.tratados = 0;
    b.expense.tratados = 0;
    // Head tax ≥ "Pesado" upsets the towns (§4): applied to the capital as a realm-wide proxy.
    const taxPain = (r.stratumTax[0] >= 3 ? 0.1 : 0) + (r.stratumTax[0] >= 4 ? 0.2 : 0);
    if (taxPain > 0) d.addLoyalty(d.capitalOf(r.id), -taxPain * 5 * mo);
    // M5: a starved court sours the nobles of the capital; a lavish one buys some favour.
    const courtLv = r.budgetLv[4];
    if (courtLv < 35) d.addLoyalty(d.capitalOf(r.id), -((35 - courtLv) / 35) * 0.6 * mo);
    else if (courtLv > 80 && pomp > 0) d.addLoyalty(d.capitalOf(r.id), ((courtLv - 80) / 20) * 0.3 * mo);
    // M5 AI budget (deterministic): every realm but the player's sets its sectors from its Tesouro and wars.
    if (r.id !== d.playerPolity()) aiBudget(r.budgetLv, months, d.warsOf ? d.warsOf(r.id) > 0 : false, r.coastal);
    // Audit 2026-12-05: a far AI realm's yearly abstract works (its books close once a year).
    if (r.tier === 0 && r.id !== d.playerPolity() && r.works < WORKS_MAX && months > WORKS_KEEP_MONTHS && incC > 0) {
      const spare = (tNow - WORKS_KEEP_MONTHS * incC) * WORKS_SPEND_SHARE;
      const per = WORKS_COST * Math.max(1, r.pop / 1500);
      let lv = Math.floor(r.works);
      let paid = 0;
      while (lv < WORKS_MAX && paid + per * (lv + 1) <= spare) {
        paid += per * (lv + 1);
        lv++;
      }
      if (lv > r.works) {
        d.addTreasury(r.id, -paid);
        stats.worksBought += lv - r.works;
        stats.worksSpent += paid;
        r.works = lv;
      }
    }
    // Next window: far realms sample one month in LOD_PERIOD; nearer realms every month.
    r.lodMonths = r.tier === 0 ? LOD_PERIOD : 1;
    r.lodWait = r.tier === 0 ? LOD_PERIOD - 1 : 0;
    if (r.lodWait === 0) r.winStart = day;
    r.lastMonth = Math.floor(day / ECON_CYCLE_DAYS);
    r.ideaMul = ideaMulOf(d.ideasMask(r.id)) * (r.tier === 0 ? 1 + WORKS_MUL * r.works : 1);
    // AI (every realm but the player's).
    if (r.id !== d.playerPolity() && aiHook) {
      const ta = now();
      aiHook(r.id, day);
      // M5 Teia: full-detail AI realms with ≥ 2 own Feiras route goods between them (every 6 months).
      if (r.tier >= 1) routes.aiPlan(r.id, day);
      prof[4] += now() - ta;
    }
    if (r.id === d.playerPolity()) sampleHistory(r, day);
  }

  function sampleHistory(r: Realm, day: number): void {
    const d = deps!;
    const h = hist;
    if (h.owner !== r.id) {
      h.owner = r.id;
      h.n = 0;
      h.head = 0;
    }
    const i = h.head;
    const b = r.budget;
    h.day[i] = day;
    h.treasury[i] = d.treasury(r.id);
    // Whole month, as the Orçamento donuts show it: the fixed lines plus budget.extra (crown workshops,
    // plunder, orders, the unbooked rest), so income − expense = net = the Tesouro's real move.
    let hi = b.income.capitacao + b.income.bens + b.income.producao + b.income.terra + b.income.comercio + b.income.tratados;
    let he = b.expense.subsidios + b.expense.exercito + b.expense.obras + b.expense.tratados + b.expense.corte + (b.expense.manutencao ?? 0) + (b.expense.educacao ?? 0) + (b.expense.fretes ?? 0);
    const x = b.extra;
    if (x) {
      hi += x.coroa + x.saques;
      if (x.ordens < 0) hi -= x.ordens;
      else he += x.ordens;
      if (x.outras > 0) hi += x.outras;
      else he -= x.outras;
    }
    h.income[i] = hi;
    h.expense[i] = he;
    for (let c = 0; c < 3; c++) {
      h.strataPop[i * 3 + c] = r.strataPop[c];
      h.sol[i * 3 + c] = r.sol[c];
    }
    h.instrucao[i] = r.instr;
    h.armySupply[i] = r.armySupply;
    const G = GOOD_COUNT;
    h.price.set(r.price, i * G);
    h.produced.set(r.prod, i * G);
    h.consumed.set(r.cons, i * G);
    h.stock.set(r.stock, i * G);
    h.head = (i + 1) % HISTORY_MONTHS;
    if (h.n < HISTORY_MONTHS) h.n++;
    histDirty = true;
    mapDirty = true;
  }

  // ---- treaties (§7) ----
  // ---- M5 naval economy helpers (econ-navy) ----
  /** Takes up to `amount` of good g from a slot's celeiro; returns what was taken. */
  function takeSlot(slot: number, g: GoodId, amount: number): number {
    const i = slot * GOOD_COUNT + g;
    const t = Math.min(amount, Math.max(0, st.stock[i]));
    if (t > 0) st.stock[i] -= t;
    return t;
  }
  /** Pooled store of the slot's realm when it runs aggregated (LOD tier 0), else null. */
  function poolOfSlot(slot: number): Float64Array | null {
    if (!baseHook) return null;
    const r = realms.get(st.pol[slot]);
    return r && r.tier === 0 ? baseHook.stockArray(r.id) : null;
  }
  const buildingIds = new Map<string, number>();
  function buildingIdOf(key: string): number {
    let b = buildingIds.get(key);
    if (b === undefined) {
      b = buildingByKey(key)?.id ?? -1;
      buildingIds.set(key, b);
    }
    return b;
  }
  /** A far aggregated realm's town "has" building b when it could hold it (coastal, stage, Idea). */
  function couldHold(id: SettlementId, b: number): boolean {
    const d = deps;
    const s = d?.settlement(id);
    if (!d || !s) return false;
    const def = buildingByKey(BUILDING_KEYS[b]);
    if (!def || s.stage < def.minStage) return false;
    if (def.coastal && d.grid.coastKm[s.cell] > 15) return false;
    const bit = ideaBit(def.idea);
    return bit < 0 || ((d.ideasMask(s.polity) >>> bit) & 1) === 1;
  }

  /** The band's camp, or null for a settled people (deps.campOf, GDD §6c 2026-12-02). */
  function campOfP(p: PolityId): { pop: number; lon: number; lat: number } | null {
    return deps && deps.campOf ? deps.campOf(p) : null;
  }
  function capitalSlot(p: PolityId): number {
    return slotFor(deps!.capitalOf(p));
  }
  // ---- M5 Teia: treaties ship between Feiras (docs/M5-TEIA-SPEC.md §6) ----
  const feiraScratch: number[] = [];
  /** Feira f serves realm p: p owns it, or trades in it (cluster member). */
  function feiraServes(f: number, p: PolityId): boolean {
    return f > 0 && (net.ownerOf(f) === p || net.feiraOfPolity(p) === f);
  }
  /** The Feira realm p ships from / receives at for a treaty: the named seat when it still serves p, else its capital Feira. Bands: 0 (camp). */
  function resolveFeira(p: PolityId, sid: SettlementId | undefined): number {
    if (campOfP(p)) return 0;
    if (sid !== undefined && sid >= 0) {
      const f = net.nodeBySeat(sid);
      if (feiraServes(f, p)) return f;
    }
    const own = net.feirasOfRealm(p, feiraScratch);
    return own.length > 0 ? own[0] : net.feiraOfPolity(p);
  }
  /** Map position of a realm's trade point: its Feira, else its camp or capital. */
  function tradePos(p: PolityId, f: number): { lon: number; lat: number } | null {
    if (f > 0) return { lon: net.lonOf(f), lat: net.latOf(f) };
    const camp = campOfP(p);
    if (camp) return camp;
    const c = deps ? deps.settlement(deps.capitalOf(p)) : null;
    return c ? { lon: c.lon, lat: c.lat } : null;
  }
  /** Resolved route of a treaty (scratch, valid until the next call). */
  const tRoute = { exp: 0, imp: 0, fe: 0, fi: 0, km: 0, web: true };
  function treatyRoute(t: Treaty): typeof tRoute {
    const exp = t.terms.direction === "send" ? t.fromId : t.toId;
    const imp = exp === t.fromId ? t.toId : t.fromId;
    const fe = resolveFeira(exp, t.terms.exportFeira);
    const fi = resolveFeira(imp, t.terms.importFeira);
    tRoute.exp = exp;
    tRoute.imp = imp;
    tRoute.fe = fe;
    tRoute.fi = fi;
    tRoute.km = 0;
    tRoute.web = true;
    if (fe > 0 && fi > 0) {
      if (fe === fi) return tRoute;
      const k = net.pathKm(fe, fi);
      if (k >= 0) {
        tRoute.km = k;
        return tRoute;
      }
    }
    // No web path (a band's camp, a cut web): straight km × STRAIGHT_KM_MUL.
    const a = tradePos(exp, fe);
    const b = tradePos(imp, fi);
    tRoute.web = false;
    tRoute.km = a && b ? kmBetween(a.lon, a.lat, b.lon, b.lat) * STRAIGHT_KM_MUL : 0;
    return tRoute;
  }
  /** Freight paid from a realm's Tesouro, booked on its "fretes" line at the realm month. */
  function payFrete(p: PolityId, v: number): number {
    const d = deps;
    if (!d || !(v > 0)) return 0;
    const t = d.treasury(p);
    const paid = t > 0 ? (v < t ? v : t) : 0;
    if (paid <= 0) return 0;
    d.addTreasury(p, -paid);
    const r = realms.get(p);
    if (r) r.freteCur = (r.freteCur ?? 0) + paid;
    return paid;
  }
  function treatyMonth(t: Treaty, day: number): void {
    const d = deps!;
    if (t.state === "proposed") {
      if (t.awaitingPlayer && day - t.proposedDay > 60) t.state = "expired";
      return;
    }
    if (t.state !== "active") return;
    if (d.atWar(t.fromId, t.toId)) return endTreaty(t, "broken", day);
    const rt = treatyRoute(t);
    const exp = rt.exp;
    const imp = rt.imp;
    const fe = rt.fe;
    const fi = rt.fi;
    const a = capitalSlot(exp);
    const b = capitalSlot(imp);
    const campE = campOfP(exp);
    const campI = campOfP(imp);
    if ((a < 0 && !campE) || (b < 0 && !campI)) return endTreaty(t, "broken", day);
    const g = t.terms.good;
    // Freight over the web (GDD §6d "Um só frete"): paid by the importer; a band importer → the exporter.
    const fpu = freightPerUnit(rt.km);
    const impFr = campI ? 0 : fpu;
    // Ships from the exporter's Feira store (seat celeiro / member ledger; a band: its herds and hunt).
    const avail = !campE && fe > 0 ? net.nodeSurplus(fe, exp, g, 0) : storeAvail(exp, g);
    const q = Math.min(t.terms.qty, avail);
    const unit = t.terms.price + impFr;
    const pay = Math.min(q * unit, Math.max(0, d.treasury(imp)));
    let shipped = unit > 0 ? Math.min(q, pay / unit) : q;
    if (shipped > 0) {
      if (!campE && fe > 0) shipped = net.nodeTake(fe, exp, g, shipped);
      else storeMove(exp, g, -shipped);
      if (!campI && fi > 0) net.nodeGive(fi, imp, g, shipped);
      else storeMove(imp, g, shipped);
    }
    const ri = campI ? null : realmOf(imp);
    if (ri && shipped > 0.05 && !(ri.seen & (1 << g))) {
      ri.seen |= 1 << g;
      const cs = d.settlement(d.capitalOf(imp));
      if (allowEvent(ri, 3, day, imp === d.playerPolity())) events.push({ type: "goodArrived", polityId: imp, good: g, day, lon: cs ? cs.lon : 0, lat: cs ? cs.lat : 0 });
    }
    const goodsPay = shipped * t.terms.price;
    if (goodsPay > 0) {
      d.addTreasury(imp, -goodsPay);
      d.addTreasury(exp, goodsPay);
      if (!campE) realmOf(exp).budget.income.tratados += goodsPay;
      if (!campI) realmOf(imp).budget.expense.tratados += goodsPay;
    }
    t.freightLast = shipped > 0 ? payFrete(campI ? exp : imp, shipped * fpu) : 0;
    t.lastShipped = shipped;
    t.monthsDone++;
    t.shortMonths = shipped < 0.5 * t.terms.qty ? t.shortMonths + 1 : 0;
    if (t.shortMonths >= 3) {
      if (!campI) d.addLoyalty(d.capitalOf(imp), -10);
      return endTreaty(t, "broken", day);
    }
    if (t.monthsDone >= t.terms.months) endTreaty(t, "expired", day);
  }
  function endTreaty(t: Treaty, s: TreatyState, day: number): void {
    t.state = s;
    t.awaitingPlayer = false;
    events.push({ type: "treaty", polityId: t.fromId, otherId: t.toId, treatyId: t.id, state: s, day });
  }
  function activeTreaties(p: PolityId): number {
    let n = 0;
    for (const t of treaties) if (t.state === "active" && (t.fromId === p || t.toId === p)) n++;
    return n;
  }
  /** AI answer (§7): sells at ≥ 1.1 × its price with surplus, buys at ≤ 0.9 × with a shortage. */
  function aiAccepts(t: Treaty, who: PolityId): boolean {
    const shipperB = t.terms.direction === "send" ? t.fromId : t.toId;
    const camp = campOfP(who);
    if (camp) {
      // A band (no market, no books): sells its herds and hunt at a fair price, buys what it lacks when cheap.
      const g = t.terms.good;
      if (shipperB === who) {
        // Its herds and hunt are shared by all its treaties of that good.
        let used = 0;
        for (const o of treaties) if (o !== t && o.state === "active" && o.terms.good === g && (o.terms.direction === "send" ? o.fromId : o.toId) === who) used += o.terms.qty;
        return bandOffer(camp.pop, g) - used >= t.terms.qty && t.terms.price >= BASE_PRICE[g];
      }
      return t.terms.price <= BASE_PRICE[g] * 1.1 && deps!.treasury(who) >= t.terms.qty * t.terms.price * 2;
    }
    const r = realmOf(who);
    const g = t.terms.good;
    const sells = (t.terms.direction === "send" ? t.toId : t.fromId) === who ? false : true;
    // `who` exports when it is the shipper.
    const shipper = t.terms.direction === "send" ? t.fromId : t.toId;
    const isShipper = shipper === who;
    void sells;
    if (isShipper) return t.terms.price >= r.price[g] * 1.1 && r.stock[g] > t.terms.qty * 3;
    // M5 Teia: the importer weighs the price plus the freight it pays over the web (a band exporter
    // ships from its camp: straight km × 1.5).
    const cost = t.terms.price + freightPerUnit(treatyRoute(t).km);
    return cost <= r.price[g] * 0.9 || (r.prod[g] < r.cons[g] && cost <= r.price[g] * 1.2);
  }

  // ---- orders (§13) ----
  function applyOrder(o: EconOrder, day: number, source: "player" | "ai"): OrderRejectReason | null {
    const d = deps;
    if (!d) return "notImplemented";
    const r = realmOf(o.polityId);
    switch (o.kind) {
      case "setGoodTax": {
        if (!(o.good >= 0 && o.good < GOOD_COUNT) || (o.good | 0) !== o.good) return "invalid";
        if (!Number.isFinite(o.rate)) return "invalid";
        r.goodTax[o.good] = Math.round(Math.max(GOOD_TAX_MIN, Math.min(GOOD_TAX_MAX, o.rate)));
        break;
      }
      case "setStratumTax": {
        if (!(o.stratum >= 0 && o.stratum < STRATA_COUNT) || !(o.level >= 0 && o.level <= 4)) return "invalid";
        r.stratumTax[o.stratum] = o.level | 0;
        break;
      }
      case "setTradeTax": {
        if (!(o.tariff >= 0 && o.tariff <= 50) || !(o.production >= 0 && o.production <= 50)) return "invalid";
        r.tariff = Math.round(o.tariff);
        r.prodTax = Math.round(o.production);
        break;
      }
      case "fundTreasury": {
        const slot = slotFor(o.settlementId);
        if (slot < 0 || st.pol[slot] !== o.polityId || !Number.isFinite(o.amount)) return "invalid";
        if (o.amount > 0 && d.treasury(o.polityId) < o.amount) return "noWealth";
        // Coffers = artesãos' savings (they invest it, construction.ts); collecting takes it back.
        const i = slot * 3 + 1;
        const amt = o.amount > 0 ? o.amount : -Math.min(-o.amount, st.savings[i]);
        st.savings[i] += amt;
        d.addTreasury(o.polityId, -amt);
        realmOf(o.polityId).ordemCur += amt;
        break;
      }
      case "proposeTreaty": {
        const t = o.terms;
        if (o.targetId === o.polityId || !(t.good >= 0 && t.good < GOOD_COUNT) || !(t.qty > 0 && t.qty <= 1e5) || !(t.price >= 0) || !(t.months >= 1 && t.months <= 600)) return "invalid";
        if (d.atWar(o.polityId, o.targetId)) return "invalid";
        if (activeTreaties(o.polityId) >= MAX_TREATIES_PER_REALM) return "limit";
        // M5 Teia: the named Feiras must be the exporter's / importer's (by role); stored resolved.
        const dir = t.direction === "receive" ? "receive" : "send";
        const expP = dir === "send" ? o.polityId : o.targetId;
        const impP = expP === o.polityId ? o.targetId : o.polityId;
        if (t.exportFeira !== undefined && !campOfP(expP) && !feiraServes(net.nodeBySeat(t.exportFeira), expP)) return "invalid";
        if (t.importFeira !== undefined && !campOfP(impP) && !feiraServes(net.nodeBySeat(t.importFeira), impP)) return "invalid";
        const feE = resolveFeira(expP, t.exportFeira);
        const feI = resolveFeira(impP, t.importFeira);
        const terms: TreatyTerms = { good: t.good, qty: t.qty, price: t.price, months: Math.floor(t.months), direction: dir };
        if (feE > 0) terms.exportFeira = net.seatOf(feE);
        if (feI > 0) terms.importFeira = net.seatOf(feI);
        const tr: Treaty = {
          id: nextTreatyId++,
          fromId: o.polityId,
          toId: o.targetId,
          terms,
          state: "proposed",
          startDay: day,
          proposedDay: day,
          monthsDone: 0,
          lastShipped: 0,
          shortMonths: 0,
          awaitingPlayer: o.targetId === d.playerPolity(),
        };
        treaties.push(tr);
        if (!tr.awaitingPlayer) {
          // The AI answers at once (deterministic rule).
          if (aiAccepts(tr, o.targetId)) {
            tr.state = "active";
            stats.treatiesSigned++;
            events.push({ type: "treaty", polityId: tr.fromId, otherId: tr.toId, treatyId: tr.id, state: "active", day });
          } else {
            tr.state = "refused";
            events.push({ type: "treaty", polityId: tr.fromId, otherId: tr.toId, treatyId: tr.id, state: "refused", day });
          }
        }
        break;
      }
      case "answerTreaty": {
        const t = treaties.find((x) => x.id === o.treatyId);
        if (!t || t.state !== "proposed" || t.toId !== o.polityId) return "noTreaty";
        t.awaitingPlayer = false;
        t.state = o.accept ? "active" : "refused";
        t.startDay = day;
        if (o.accept) stats.treatiesSigned++;
        events.push({ type: "treaty", polityId: t.fromId, otherId: t.toId, treatyId: t.id, state: t.state, day });
        break;
      }
      case "cancelTreaty": {
        const t = treaties.find((x) => x.id === o.treatyId);
        if (!t || (t.fromId !== o.polityId && t.toId !== o.polityId) || (t.state !== "active" && t.state !== "proposed")) return "noTreaty";
        endTreaty(t, "cancelled", day);
        break;
      }
      case "setBudget": {
        // M5 Orçamento por setor: level 0..1, kept as whole percents.
        const k = SECTOR_INDEX[o.sector];
        if (k === undefined || !Number.isFinite(o.level)) return "invalid";
        r.budgetLv[k] = Math.round(Math.max(0, Math.min(1, o.level)) * 100);
        break;
      }
      case "createCrownRoute":
      case "editCrownRoute":
      case "cancelCrownRoute": {
        // M5 Teia: Rotas da Coroa (crownRoutes.ts).
        const res = routes.applyOrder(o, day, source);
        if (res) return res;
        break;
      }
      case "buildInLot":
      case "demolish":
      case "setMethod": {
        const slot = slotFor(o.settlementId);
        if (slot < 0 || st.pol[slot] !== o.polityId) return "notYours";
        const s = d.settlement(o.settlementId);
        const lots = s ? LOTS_BY_STAGE[Math.max(0, Math.min(4, s.stage))] : 0;
        if (!(o.lot >= 0 && o.lot < lots) || (o.lot | 0) !== o.lot) return "noLot";
        if (!lotOrder) return "notImplemented";
        const res = lotOrder(st, slot, o, day, source);
        if (res) return res;
        break;
      }
    }
    stats.ordersApplied++;
    citiesSentDay = -1000;
    return null;
  }

  /** Lot orders (econ-core construction.ts installs this). */
  let coreHook: EconCoreHook | null = null;
  /** Aggregated far-realm economy (econ-core baseline.ts), tier 0 only. */
  let baseHook: EconBaseline | null = null;
  let tierPlayer = -1;
  let coreMsAcc = 0;
  /** View-only wall-time totals per sub-step: baseline daily, settlements, baseline realmMonth, realm loop, AI, treaties, Feira net. */
  const prof = new Float64Array(7);
  const profLast = new Float64Array(7);
  let profDays = 0;
  let profLastDays = 0;
  let coreMs = 0;
  let lotOrder: ((st: EconState, slot: number, o: EconOrder, day: number, source: "player" | "ai") => OrderRejectReason | null) | null = null;
  /** AI economy (ai/economy.ts installs this through setAi). */
  let aiHook: ((p: PolityId, day: number) => void) | null = null;

  // ---- LOD (§9) ----
  function recomputeTiers(): void {
    const d = deps!;
    const player = d.playerPolity();
    const prev = tierScratch;
    prev.clear();
    for (const r of realmList) {
      if (r.tier) prev.add(r.id);
      r.tier = 0;
    }
    if (player) {
      const pr = realms.get(player);
      // Tier 2 = the player's own realm; tier 1 = the nearest neighbours (≤ 1500 km, at most MAX_TIER1)
      // and the player's treaty partners. Both run econ-core (lots, construction, methods); the rest
      // run the sampled baseline (LOD_PERIOD) — §9.
      if (pr) pr.tier = 2;
      const cap = d.settlement(d.capitalOf(player));
      if (cap) {
        const near: { r: Realm; km: number }[] = [];
        for (const r of realmList) {
          if (r.tier || r.pop <= 0) continue;
          const c = d.settlement(d.capitalOf(r.id));
          if (!c) continue;
          const km = kmBetween(cap.lon, cap.lat, c.lon, c.lat);
          if (km <= 1500) near.push({ r, km });
        }
        near.sort((a, b) => a.km - b.km || a.r.id - b.r.id);
        for (let i = 0; i < Math.min(MAX_TIER1, near.length); i++) near[i].r.tier = 1;
      }
      for (const t of treaties)
        if (t.state === "active" && (t.fromId === player || t.toId === player)) {
          // Bands keep no books (no realm row): only the settled side is promoted.
          if (!campOfP(t.fromId)) {
            const a = realmOf(t.fromId);
            if (!a.tier) a.tier = 1;
          }
          if (!campOfP(t.toId)) {
            const b = realmOf(t.toId);
            if (!b.tier) b.tier = 1;
          }
        }
    } else {
      // Spectator: the most populous realms in full detail.
      const top = realmList.slice().sort((a, b) => b.pop - a.pop || a.id - b.id);
      for (let i = 0; i < Math.min(MAX_TIER1, top.length); i++) top[i].tier = 1;
    }
    // Waking realms drop their sleep (their next books cover one month).
    for (const r of realmList)
      if (r.tier && !prev.has(r.id)) {
        r.lodWait = 0;
        r.lodMonths = 1;
        // Audit 2026-12-05: its abstract works become real crown lots in its towns, once, right now
        // (towns already bound from an earlier promotion included); nothing lingers for later adopts.
        if (r.works > 0 && coreHook && coreHook.seedWorks) {
          r.worksSeed = r.works;
          r.works = 0;
          for (let i = 0; i < st.n; i++) {
            if (st.sid[i] < 0 || st.pol[i] !== r.id) continue;
            const s = d.settlement(st.sid[i]);
            if (s) coreHook.seedWorks(st, i, s, r);
          }
        }
        r.worksSeed = 0;
      } else if (r.tier) r.worksSeed = 0;
    syncPolTiers();
  }
  const tierScratch = new Set<number>();

  // ---- snapshot ----
  function snapshot(viewer: PolityId, day: number): EconSnapshot | null {
    const d = deps;
    if (!d) return null;
    const r = viewer ? realms.get(viewer) ?? null : null;
    const G = GOOD_COUNT;
    const feiras: FeiraView[] = [];
    const flows: EconSnapshot["flows"] = [];
    if (r) {
      // The viewer's Feiras first (capital first; M5 Teia: every own Feira), then the Feiras they link to.
      const ownList = net.feirasOfRealm(viewer, []);
      if (ownList.length === 0 && r.feira > 0) ownList.push(r.feira);
      const own = ownList.length > 0 ? ownList[0] : r.feira;
      const fv = net.view(own);
      const listed = new Set<number>();
      for (const f of ownList) {
        const v = net.view(f);
        if (v && !listed.has(f)) {
          listed.add(f);
          feiras.push(v);
        }
      }
      const nb: number[] = [];
      for (const of of ownList)
        for (const f of net.neighbours(of, nb)) {
          if (listed.has(f)) continue;
          const v = net.view(f);
          if (v) {
            listed.add(f);
            feiras.push(v);
          }
        }
      if (!fv) {
        const capId = d.capitalOf(viewer);
        const cap = d.settlement(capId);
        feiras.unshift({
          id: 0,
          name: `Feira de ${d.settlementName ? d.settlementName(capId) : "capital"}`,
          hubSettlementId: capId,
          lon: cap ? cap.lon : 0,
          lat: cap ? cap.lat : 0,
          polityId: viewer,
          members: 1,
          color: 0xc9a14a,
          price: new Float32Array(r.price),
          supply: new Float32Array(r.sup),
          demand: new Float32Array(r.dem),
        });
      }
      // Treaty flows (golden dotted lines on the map).
      for (const t of treaties) {
        if (t.state !== "active" || (t.fromId !== viewer && t.toId !== viewer)) continue;
        // M5 Teia: drawn between the two Feiras of the treaty (camp / capital when there is none).
        const rt = treatyRoute(t);
        const a = tradePos(rt.exp, rt.fe);
        const b = tradePos(rt.imp, rt.fi);
        if (a && b) flows.push({ fromLon: a.lon, fromLat: a.lat, toLon: b.lon, toLat: b.lat, good: t.terms.good, qty: t.lastShipped, kind: "tratado", blocked: false });
      }
    }
    // Organic trade between Feiras (real flows of the last route months, strongest first).
    for (const f of net.flows()) if (flows.length < 200) flows.push(f);
    let cities: CityEconView[] | null = null;
    if (r && (day - citiesSentDay >= 10 || viewer !== citiesSentFor)) {
      citiesSentDay = day;
      citiesSentFor = viewer;
      cities = [];
      const ownF = net.feirasOfRealm(viewer, []);
      const capF = ownF.length > 0 ? ownF[0] : net.feiraOfPolity(viewer);
      for (let slot = 0; slot < st.n; slot++) {
        if (st.sid[slot] < 0 || st.pol[slot] !== viewer) continue;
        const id = st.sid[slot];
        const s = d.settlement(id);
        if (!s) continue;
        const lotsMax = LOTS_BY_STAGE[Math.max(0, Math.min(4, s.stage))];
        const lots: LotView[] = [];
        for (let l = 0; l < lotsMax; l++) {
          const i = slot * MAX_LOTS + l;
          lots.push({
            lot: l,
            building: st.lotBuilding[i],
            level: st.lotLevel[i],
            method: st.lotMethod[i],
            depositId: st.lotDeposit[i],
            staff: st.lotStaff[i],
            eff: st.lotEff[i],
            profit: st.lotProfit[i],
            // GDD §6h: real progress (obra done ÷ the level's obra) and the obra still to spend.
            progress: st.lotBuild[i] > 0 && st.lotBuilding[i] >= 0 ? Math.max(0, Math.min(0.999, 1 - st.lotBuild[i] / Math.max(1, costAt(BUILDINGS[st.lotBuilding[i]], st.lotLevel[i] + 1).obra))) : st.lotBuild[i] > 0 ? 0 : 1,
            obraLeft: st.lotBuild[i] > 0 ? st.lotBuild[i] : 0,
            owner: (st.lotOwner[i] as 0 | 1 | 2) ?? 0,
            methodsMask: coreHook && st.lotBuilding[i] >= 0 ? coreHook.methodsMask(viewer, st.lotBuilding[i]) : 0,
          });
        }
        cities.push({
          settlementId: id,
          name: d.settlementName ? d.settlementName(id) : "",
          feira: st.feira[slot] || 1,
          lots,
          lotsMax,
          stock: st.stock.slice(slot * G, slot * G + G),
          produced: st.produced.slice(slot * G, slot * G + G),
          consumed: st.consumed.slice(slot * G, slot * G + G),
          strataPop: [s.pop * st.strataShare[slot * 3], s.pop * st.strataShare[slot * 3 + 1], s.pop * st.strataShare[slot * 3 + 2]],
          sol: [st.sol[slot * 3], st.sol[slot * 3 + 1], st.sol[slot * 3 + 2]],
          wage: [st.wage[slot * 3], st.wage[slot * 3 + 1], st.wage[slot * 3 + 2]],
          employed: [st.employed[slot * 3], st.employed[slot * 3 + 1], st.employed[slot * 3 + 2]],
          instrucao: st.instrucao[slot],
          obraCap: st.obraCap[slot],
          area: coreHook ? coreHook.area(slot, id) : [],
          ...depositFields(slot, viewer, s.lon, s.lat),
          // M5 Teia: the town's Feira (its nearest own seat; unknown → the capital's).
          feiraNode: net.nodeOfSettlement(id) || capF,
          feiraName: net.nameOf(net.nodeOfSettlement(id) || capF),
        });
        if (cities.length >= 400) break;
      }
    }
    let history: EconHistory | null = null;
    if (r && histDirty && hist.owner === viewer) {
      histDirty = false;
      history = historyView();
    }
    let map: EconMapScalars | null = null;
    if (mapDirty) {
      mapDirty = false;
      map = mapScalars();
    }
    const tv: TreatyView[] = [];
    if (viewer)
      for (const t of treaties) {
        if (t.fromId !== viewer && t.toId !== viewer) continue;
        if (t.state !== "active" && t.state !== "proposed" && day - t.startDay > 360 * 3) continue;
        const rt = treatyRoute(t);
        const fname = (p: PolityId, f: number) => (f > 0 ? net.nameOf(f) : campOfP(p) ? `Acampamento de ${d.polityName ? d.polityName(p) : "bando"}` : "");
        tv.push({
          exportFeiraName: fname(rt.exp, rt.fe),
          importFeiraName: fname(rt.imp, rt.fi),
          freightKm: rt.web ? rt.km : -1,
          freightLast: t.freightLast ?? 0,
          freightPerMonth: freightCost(t.terms.qty, rt.km),
          id: t.id,
          fromId: t.fromId,
          fromName: d.polityName ? d.polityName(t.fromId) : "",
          toId: t.toId,
          toName: d.polityName ? d.polityName(t.toId) : "",
          terms: { ...t.terms },
          state: t.state,
          startDay: t.startDay,
          monthsDone: t.monthsDone,
          lastShipped: t.lastShipped,
          awaitingPlayer: t.awaitingPlayer,
          expiresDay: t.state === "proposed" ? t.proposedDay + 60 : t.startDay + t.terms.months * ECON_CYCLE_DAYS,
        });
      }
    return {
      polityId: viewer,
      month: Math.floor(day / ECON_CYCLE_DAYS),
      treasury: r ? viewTreasury(viewer) : 0,
      budget: r ? (r.bookTier === r.tier ? structuredBudget(r.budget, viewTreasury(viewer)) : { ...emptyBudget(), treasury: viewTreasury(viewer) }) : null,
      taxes: r ? taxView(r) : null,
      forecast: r && r.bookTier === r.tier ? forecastBudget(r, viewTreasury(viewer)) : null,
      stock: r ? new Float32Array(r.stock) : new Float32Array(G),
      produced: r ? new Float32Array(r.prod) : new Float32Array(G),
      consumed: r ? new Float32Array(r.cons) : new Float32Array(G),
      strataPop: r ? [r.strataPop[0], r.strataPop[1], r.strataPop[2]] : [0, 0, 0],
      sol: r ? [r.sol[0], r.sol[1], r.sol[2]] : [0, 0, 0],
      instrucao: r ? r.instr : 0,
      armySupply: r ? r.armySupply : 1,
      feiras,
      cities,
      deposits: coreHook ? coreHook.depositViews(viewer, day) : null,
      flows,
      treaties: tv,
      history,
      map,
      unlocked: [],
      msPerDay: perfMs,
      sectors: r ? sectorViews(r) : null,
      // M5 Teia: the web (null = unchanged for this viewer) and the viewer's Rotas da Coroa.
      teia: net.teiaView(viewer),
      crownRoutes: r ? routes.views(viewer) : [],
    };
  }
  /** M5 Orçamento por setor rows for the UI (BUDGET_SECTORS order). */
  function sectorViews(r: Realm): BudgetSectorView[] {
    const e = r.bookTier === r.tier ? r.budget.expense : null;
    const out: BudgetSectorView[] = [];
    for (let k = 0; k < SECTOR_COUNT; k++) {
      const sector = BUDGET_SECTORS[k];
      const level = r.budgetLv[k] / 100;
      let spend = 0;
      if (e) {
        if (sector === "army") spend = e.exercito;
        else if (sector === "navy") spend = e.manutencao ?? 0;
        else if (sector === "construction") spend = e.obras;
        else if (sector === "education") spend = e.educacao ?? 0;
        else spend = e.corte;
      }
      out.push({ sector, level, tier: budgetTierOf(level), spend, effect: sectorEffect(sector, level) });
    }
    return out;
  }
  /**
   * Live forecast (user request 2026-12-02): the month just closed, re-taxed at today's rates and
   * sector levels — so moving a slider updates the monthly income even with the clock paused. Null when
   * nothing changed since the close (the booked month is the answer).
   */
  function forecastBudget(r: Realm, treasury: number): BudgetView | null {
    const f = r.fc;
    if (!f) return null;
    let same = f.prodTax === r.prodTax && f.tariff === r.tariff;
    for (let k = 0; k < 3 && same; k++) same = f.stratum[k] === r.stratumTax[k];
    for (let g = 0; g < GOOD_COUNT && same; g++) same = f.goodTax[g] === r.goodTax[g];
    for (let k = 0; k < f.lv.length && same; k++) same = f.lv[k] === r.budgetLv[k];
    if (same) return null;
    const b = structuredBudget(r.budget, treasury);
    const inc0 = b.income.capitacao + b.income.bens + b.income.producao + b.income.comercio;
    const exp0 = b.expense.educacao ?? 0;
    const exp1 = b.expense.corte;
    let head = 0;
    for (let k = 0; k < 3; k++) head += f.head[k] * (HEAD_TAX[r.stratumTax[k]] ?? 0.1);
    if (f.head[0] + f.head[1] + f.head[2] > 0) b.income.capitacao = head;
    let goods = 0;
    for (let g = 0; g < GOOD_COUNT; g++) if (r.goodTax[g] > 0) goods += (f.goods[g] * r.goodTax[g]) / 100;
    b.income.bens = goods;
    if (f.prod > 0) b.income.producao = (f.prod * r.prodTax) / 100;
    if (f.tariff > 0) b.income.comercio *= r.tariff / f.tariff;
    // Sectors paid as a share of income × level (education) or the court's pomp: scale with the level.
    const eduK = f.lv[3] > 0 ? r.budgetLv[3] / f.lv[3] : 1;
    if (b.expense.educacao !== undefined) b.expense.educacao *= eduK;
    const ck = courtMul(f.lv[4] / 100);
    b.expense.corte *= ck > 0 ? courtMul(r.budgetLv[4] / 100) / ck : 1;
    const inc1 = b.income.capitacao + b.income.bens + b.income.producao + b.income.comercio;
    b.net += inc1 - inc0 - ((b.expense.educacao ?? 0) - exp0) - (b.expense.corte - exp1);
    return b;
  }
  function structuredBudget(b: BudgetView, treasury: number): BudgetView {
    const x = b.extra;
    return { income: { ...b.income }, expense: { ...b.expense }, extra: x ? { ...x } : { coroa: 0, saques: 0, ordens: 0, outras: 0 }, treasury, net: b.net };
  }
  function savedBudget(r: Realm): Omit<BudgetView, "extra"> {
    const b = r.budget;
    return { income: b.income, expense: b.expense, treasury: b.treasury, net: r.baseNet };
  }
  /** Tesouro for the view: before the war module opens the realm's books it holds its starting Riqueza. */
  function viewTreasury(p: PolityId): number {
    const d = deps!;
    if (d.hasTreasury && !d.hasTreasury(p)) return d.startTreasury ?? 0;
    return d.treasury(p);
  }
  function historyView(): EconHistory {
    const h = hist;
    const n = h.n;
    const G = GOOD_COUNT;
    const start = n < HISTORY_MONTHS ? 0 : h.head;
    const out: EconHistory = {
      n,
      day: new Int32Array(n),
      treasury: new Float32Array(n),
      income: new Float32Array(n),
      expense: new Float32Array(n),
      strataPop: new Float32Array(n * 3),
      sol: new Float32Array(n * 3),
      instrucao: new Float32Array(n),
      armySupply: new Float32Array(n),
      price: new Float32Array(n * G),
      produced: new Float32Array(n * G),
      consumed: new Float32Array(n * G),
      stock: new Float32Array(n * G),
    };
    for (let j = 0; j < n; j++) {
      const i = (start + j) % HISTORY_MONTHS;
      out.day[j] = h.day[i];
      out.treasury[j] = h.treasury[i];
      out.income[j] = h.income[i];
      out.expense[j] = h.expense[i];
      out.instrucao[j] = h.instrucao[i];
      out.armySupply[j] = h.armySupply[i];
      for (let c = 0; c < 3; c++) {
        out.strataPop[j * 3 + c] = h.strataPop[i * 3 + c];
        out.sol[j * 3 + c] = h.sol[i * 3 + c];
      }
      out.price.set(h.price.subarray(i * G, i * G + G), j * G);
      out.produced.set(h.produced.subarray(i * G, i * G + G), j * G);
      out.consumed.set(h.consumed.subarray(i * G, i * G + G), j * G);
      out.stock.set(h.stock.subarray(i * G, i * G + G), j * G);
    }
    return out;
  }
  function mapScalars(): EconMapScalars {
    let n = 0;
    for (let i = 0; i < st.n; i++) if (st.sid[i] >= 0) n++;
    const order = new Int32Array(n);
    n = 0;
    for (let i = 0; i < st.n; i++) if (st.sid[i] >= 0) order[n++] = i;
    order.sort((a, b) => st.sid[a] - st.sid[b]);
    const ids = new Uint32Array(n);
    const sol = new Float32Array(n);
    const instr = new Float32Array(n);
    const feira = new Uint16Array(n);
    for (let j = 0; j < n; j++) {
      const s = order[j];
      ids[j] = st.sid[s];
      const o = s * 3;
      sol[j] = st.sol[o] * st.strataShare[o] + st.sol[o + 1] * st.strataShare[o + 1] + st.sol[o + 2] * st.strataShare[o + 2];
      instr[j] = st.instrucao[s];
      feira[j] = realms.get(st.pol[s])?.feira ?? 0;
    }
    const feiraColor = new Uint32Array(net.count + 1);
    for (let f = 1; f <= net.count; f++) feiraColor[f] = net.color(f);
    return { ids, sol, instrucao: instr, feira, feiraColor };
  }

  // ---- checksum / codec ----
  function checksum(h: number = 0x811c9dc5): number {
    h = fnv(h, st.n);
    const G = GOOD_COUNT;
    for (let i = 0; i < st.n; i++) {
      if (st.sid[i] < 0) continue;
      h = fnv(h, st.sid[i]);
      h = fnv(h, st.pol[i]);
      let s = 0;
      for (let g = 0; g < G; g++) s += st.stock[i * G + g] * (g + 1);
      h = fnv(h, Math.round(s * 16));
      h = fnv(h, Math.round(st.sol[i * 3] * 256));
      h = fnv(h, Math.round(st.instrucao[i] * 4096));
    }
    for (const r of realmList) {
      h = fnv(h, r.id);
      let s = 0;
      for (let g = 0; g < G; g++) s += r.price[g] * (g + 1) + r.goodTax[g];
      h = fnv(h, Math.round(s * 64));
      h = fnv(h, Math.round(r.armySupply * 4096));
      h = fnv(h, r.stratumTax[0] + r.stratumTax[1] * 8 + r.stratumTax[2] * 64);
      h = fnv(h, r.lodWait + r.lodMonths * 64 + r.tier * 4096);
      h = fnv(h, r.spikeMask);
      for (let k = 0; k < SECTOR_COUNT; k++) h = fnv(h, r.budgetLv[k]);
      h = fnv(h, r.works * 16 + r.worksSeed * 256 + (r.coastal ? 1 : 0));
    }
    for (const t of treaties) h = fnv(fnv(h, t.id), t.monthsDone + (t.state === "active" ? 1000 : 0));
    if (coreHook) h = fnv(h, coreHook.checksum());
    if (baseHook) h = fnv(h, baseHook.checksum());
    h = net.checksum(h);
    h = routes.checksum(h);
    return h >>> 0;
  }

  const SLOT_ARRAYS = (s: EconState) =>
    [s.sid, s.pol, s.stock, s.produced, s.consumed, new Uint8Array(s.lotBuilding.buffer, s.lotBuilding.byteOffset, s.lotBuilding.length), s.lotLevel, s.lotMethod, s.lotDeposit, s.lotStaff, s.lotEff, s.lotProfit, s.lotBuild, s.lotOwner, s.strataShare, s.sol, s.wage, s.savings, s.employed, s.instrucao, s.obraCap, s.feira, s.famine, s.mark] as const;

  const codec: StateCodec = {
    version: 6,
    save(w: StateWriter) {
      w.i32(st.cap);
      w.i32(st.n);
      w.i32(scanStamp);
      w.i32(nextTreatyId);
      w.i32(st.slotOf.length);
      w.array(st.slotOf);
      for (const a of SLOT_ARRAYS(st)) w.array(a);
      w.i32(realmList.length);
      for (const r of realmList) {
        w.i32(r.id);
        for (const a of [r.price, r.supCur, r.demCur, r.sup, r.dem, r.prodCur, r.consCur, r.prod, r.cons, r.stock, r.stockCur]) w.array(a);
        w.array(new Int32Array(r.goodTax));
        w.array(r.stratumTax);
        w.i32(r.tariff);
        w.i32(r.prodTax);
        w.array(r.armyNeed);
        w.array(r.armyGot);
        w.f64(r.armySupply);
        w.f64(r.armyPerKPop);
        for (const a of [r.strataPopCur, r.solPopCur, r.strataPop, r.sol]) w.array(a);
        w.f64(r.instrCur);
        w.f64(r.instr);
        w.f64(r.pop);
        w.f64(r.headCur);
        w.f64(r.goodsCur);
        w.f64(r.prodTaxCur);
        w.f64(r.subsCur);
        w.array(new Int32Array(r.evtYear));
        w.i32(r.seen);
        w.u8(r.tier);
        w.i32(r.lastMonth);
        w.i32(r.aiCooldown);
        w.f64(r.ideaMul);
        w.i32(r.lodWait);
        w.i32(r.winStart);
        w.i32(r.lodMonths);
        w.i32(r.spikeMask);
        w.f64(r.comCur);
        // v4: the court share (realmMonth) reads this month's obras/corte already paid, so they are state.
        w.f64(r.obrasCur);
        w.f64(r.corteCur);
        // v5: the court's income base reads the month's crown-workshop profit and plunder (state now);
        // orders and the previous Tesouro keep the view's extra lines exact across a resume.
        w.f64(r.coroaCur);
        w.f64(r.saqueCur);
        w.f64(r.ordemCur);
        w.f64(r.tPrev);
        // v6 (M5): Orçamento por setor levels and the month's booked unit wages / upkeep.
        w.array(r.budgetLv);
        w.f64(r.soldoCur);
        w.f64(r.manutCur);
        // budget.extra is view only (it reads unsaved month accumulators): saved without it, net without it.
        w.str(JSON.stringify(savedBudget(r)));
      }
      w.str(JSON.stringify(treaties));
      w.i32(hist.owner);
      w.i32(hist.n);
      w.i32(hist.head);
      for (const a of [hist.day, hist.treasury, hist.income, hist.expense, hist.strataPop, hist.sol, hist.instrucao, hist.armySupply, hist.price, hist.produced, hist.consumed, hist.stock]) w.array(a);
      w.u8(coreHook ? 1 : 0);
      if (coreHook) coreHook.codec.save(w);
      w.u8(baseHook ? 1 : 0);
      if (baseHook) baseHook.codec.save(w);
      net.save(w);
      // M5 Teia ROTA tail (saveTail.ts): Rotas da Coroa + per-realm freight accumulators.
      w.i32(ROTA_TAIL_MAGIC);
      w.u8(0);
      routes.save(w);
      w.i32(realmList.length);
      for (const r of realmList) w.f64(r.freteCur ?? 0);
      // Audit 2026-12-05 AI tail (absent in older saves → no works, coastal refreshed next year).
      w.i32(AI_TAIL_MAGIC);
      w.i32(realmList.length);
      for (const r of realmList) {
        w.f64(r.works);
        w.f64(r.worksSeed);
        w.u8(r.coastal ? 1 : 0);
      }
    },
    load(rd: StateReader) {
      const cap = rd.i32();
      const fresh = allocState(cap, null);
      fresh.n = rd.i32();
      scanStamp = rd.i32();
      nextTreatyId = rd.i32();
      st = fresh;
      slotsVer++;
      st.slotOf = new Int32Array(rd.i32());
      rd.arrayInto(st.slotOf);
      for (const a of SLOT_ARRAYS(st)) rd.arrayInto(a);
      realms.clear();
      realmList = [];
      realmListVer++;
      const nr = rd.i32();
      for (let k = 0; k < nr; k++) {
        const r = realmOf(rd.i32());
        for (const a of [r.price, r.supCur, r.demCur, r.sup, r.dem, r.prodCur, r.consCur, r.prod, r.cons, r.stock, r.stockCur]) rd.arrayInto(a);
        const gt = new Int32Array(GOOD_COUNT);
        rd.arrayInto(gt);
        r.goodTax.set(gt);
        rd.arrayInto(r.stratumTax);
        r.tariff = rd.i32();
        r.prodTax = rd.i32();
        rd.arrayInto(r.armyNeed);
        rd.arrayInto(r.armyGot);
        r.armySupply = rd.f64();
        r.armyPerKPop = rd.f64();
        for (const a of [r.strataPopCur, r.solPopCur, r.strataPop, r.sol]) rd.arrayInto(a);
        r.instrCur = rd.f64();
        r.instr = rd.f64();
        r.pop = rd.f64();
        r.headCur = rd.f64();
        r.goodsCur = rd.f64();
        r.prodTaxCur = rd.f64();
        r.subsCur = rd.f64();
        const ey = new Int32Array(EVT_TYPES);
        rd.arrayInto(ey);
        r.evtYear.set(ey);
        r.seen = rd.i32();
        r.tier = rd.u8();
        r.lastMonth = rd.i32();
        r.aiCooldown = rd.i32();
        r.ideaMul = rd.f64();
        r.lodWait = rd.i32();
        r.winStart = rd.i32();
        r.lodMonths = rd.i32();
        r.spikeMask = rd.i32();
        r.comCur = rd.f64();
        r.obrasCur = rd.f64();
        r.corteCur = rd.f64();
        r.coroaCur = rd.f64();
        r.saqueCur = rd.f64();
        r.ordemCur = rd.f64();
        r.tPrev = rd.f64();
        rd.arrayInto(r.budgetLv);
        r.soldoCur = rd.f64();
        r.manutCur = rd.f64();
        r.budget = JSON.parse(rd.str()) as BudgetView;
        r.budget.extra = { coroa: 0, saques: 0, ordens: 0, outras: 0 };
        r.baseNet = r.budget.net;
        r.bookTier = r.tier;
      }
      treaties = JSON.parse(rd.str()) as Treaty[];
      syncPolTiers();
      hist = newHistory();
      hist.owner = rd.i32();
      hist.n = rd.i32();
      hist.head = rd.i32();
      for (const a of [hist.day, hist.treasury, hist.income, hist.expense, hist.strataPop, hist.sol, hist.instrucao, hist.armySupply, hist.price, hist.produced, hist.consumed, hist.stock]) rd.arrayInto(a);
      if (rd.u8() === 1 && coreHook) coreHook.codec.load(rd);
      if (rd.u8() === 1 && baseHook) baseHook.codec.load(rd);
      net.load(rd, realmList);
      // M5 Teia ROTA tail (absent in older saves → no routes, no freight booked).
      if (readerRemaining(rd) > 0) {
        if (rd.i32() !== ROTA_TAIL_MAGIC) throw new Error("economy: bad Rotas tail");
        rd.u8();
        routes.load(rd);
        const nf = rd.i32();
        for (let k = 0; k < nf; k++) {
          const v = rd.f64();
          if (k < realmList.length) realmList[k].freteCur = v;
        }
        // Audit 2026-12-05 AI tail (older saves end before it: works 0, coastal from the next year).
        if (readerRemaining(rd) > 0) {
          if (rd.i32() !== AI_TAIL_MAGIC) throw new Error("economy: bad AI tail");
          const na = rd.i32();
          for (let k = 0; k < na; k++) {
            const wk = rd.f64();
            const ws = rd.f64();
            const co = rd.u8() === 1;
            if (k < realmList.length) {
              realmList[k].works = wk;
              realmList[k].worksSeed = ws;
              realmList[k].coastal = co;
            }
          }
        }
      } else routes.reset();
      events = [];
      freeHint = 0;
      histDirty = mapDirty = true;
      citiesSentDay = -1000;
      setlRevSeen = -1;
    },
  };
  // ---- api ----
  const api = {
    codec,
    state: () => st,
    stats,
    init(dp: EconomyDeps) {
      deps = dp as EconomyDepsExt;
      reconcile(0);
    },
    daily(day: number) {
      if (!deps) return;
      const t0 = now();
      lastDay = day;
      const slot = day % ECON_CYCLE_DAYS;
      syncSettlements();
      if (slot === 0) reconcile(day);
      const d = deps;
      // A new dynasty (logged order: deterministic) gets its full-detail tiers at once, not at the next yearly.
      const pl = d.playerPolity();
      // Also when the player's realm row appears later (a band settling creates it at tier 0): without
      // this it ran the aggregated far-realm model (crafts with no buildings) until the next yearly pass.
      const plRealm = pl ? realms.get(pl) : undefined;
      if (pl !== tierPlayer || (plRealm && plRealm.tier !== 2)) {
        tierPlayer = pl;
        if (pl) {
          recomputeTiers();
          // M5 Teia: full-detail realms own per-town Feiras; the LOD reshaped them.
          net.markDirty();
        }
      }
      // econ-core baseline.ts: slot bookkeeping of the aggregated far-realm economy (O(N/30) int compares).
      let tp = now();
      if (baseHook) baseHook.daily(st, day);
      let tq = now();
      prof[0] += tq - tp;
      tp = tq;
      // Settlements on this slot.
      // Far (tier-0) realms run aggregated (baseline.ts realmMonth), not town by town: buildActive
      // leaves them (and free slots) out of the per-slot lists.
      if (actSlotsV !== slotsVer || actTierV !== tierVer) buildActive();
      for (let a = actStart[slot], a1 = actStart[slot + 1]; a < a1; a++) {
        const i = actIdx[a];
        const id = st.sid[i];
        const s = d.settlement(id);
        if (!s) continue;
        const r = realms.get(st.pol[i]) ?? realmOf(st.pol[i]);
        // LOD: a sleeping far realm skips its towns outside the sampled window.
        if (r.lodWait > 0 && r.tier === 0) continue;
        if (r.tier === 0 && (day <= r.winStart || day - r.winStart > ECON_CYCLE_DAYS)) continue;
        settlementMonth(i, s, r, day);
      }
      tq = now();
      prof[1] += tq - tp;
      tp = tq;
      // Realms on this slot (+ their treaties).
      if (rlVer !== realmListVer) buildRealmSlots();
      for (let a = rlStart[slot], a1 = rlStart[slot + 1]; a < a1; a++) {
        const r = realmList[rlIdx[a]];
        // A far realm whose sampled window closes now books one aggregated month (baseline.ts).
        if (baseHook && r.tier === 0 && r.lodWait === 0) {
          const tb = now();
          baseHook.realmMonth(st, r, day);
          prof[2] += now() - tb;
        }
        realmMonth(r, day);
      }
      tq = now();
      prof[3] += tq - tp;
      tp = tq;
      for (let k = 0; k < treaties.length; k++) if (treaties[k].id % ECON_CYCLE_DAYS === slot) treatyMonth(treaties[k], day);
      // M5 Teia: Rotas da Coroa on this slot, before the Feira net's day (they count on its edges).
      routes.daily(day);
      tq = now();
      prof[5] += tq - tp;
      tp = tq;
      // Feiras (regional prices) and organic trade between neighbouring Feiras.
      net.daily(day);
      prof[6] += now() - tp;
      profDays++;
      const ms = now() - t0;
      perfMs = perfMs ? perfMs * 0.995 + ms * 0.005 : ms;
      coreMs = coreMs ? coreMs * 0.995 + coreMsAcc * 0.005 : coreMsAcc;
      coreMsAcc = 0;
    },
    yearly(_yearAS: number, _day: number) {
      if (!deps) return;
      profLast.set(prof);
      profLastDays = profDays;
      prof.fill(0);
      profDays = 0;
      recomputeTiers();
      // Drop dead realms and old closed treaties (compaction, deterministic order kept).
      const live = new Set<number>();
      // Audit 2026-12-05: realms holding a coastal town fund a navy (aiBudget hasNavy), refreshed here.
      const coastSet = new Set<number>();
      const coast = deps.grid.coastKm;
      for (let i = 0; i < st.n; i++)
        if (st.sid[i] >= 0) {
          live.add(st.pol[i]);
          const s = deps.settlement(st.sid[i]);
          if (s && coast[s.cell] >= 0 && coast[s.cell] <= 15) coastSet.add(st.pol[i]);
        }
      const keep: Realm[] = [];
      for (const r of realmList) {
        r.coastal = coastSet.has(r.id);
        if (live.has(r.id)) keep.push(r);
        else realms.delete(r.id);
      }
      realmList = keep;
      realmListVer++;
      syncPolTiers();
      // After the compaction, so the Feira net re-links against the same list a resumed run loads.
      net.yearly();
      treaties = treaties.filter((t) => t.state === "active" || t.state === "proposed" || lastDay - t.startDay < 360 * 5);
      routes.compact((p) => realms.has(p));
    },
    syncSettlements,
    onSettlementFounded(id: SettlementId) {
      const s = deps?.settlement(id);
      if (s && slotFor(id) < 0) addSlot(s);
    },
    onSettlementRemoved(id: SettlementId) {
      const slot = slotFor(id);
      if (slot >= 0) freeSlot(slot);
    },
    onSettlementTransferred(id: SettlementId, from: PolityId, to: PolityId) {
      const slot = slotFor(id);
      if (slot >= 0) transfer(slot, from, to, lastDay);
    },
    applyOrder,
    // ---- M5 Teia (SIM-ROUTES) ----
    /** Rotas da Coroa of every realm (harness), or of one realm. */
    crownRouteCount: (p?: PolityId) => (p === undefined ? routes.total() : routes.countOf(p)),
    /** A crown lot may rise a level now (finished, below its cap): the AI skips hopeless raise orders. */
    canRaise(slot: number, lot: number): boolean {
      if (slot < 0 || slot >= st.n || lot < 0 || lot >= MAX_LOTS || !coreHook || !coreHook.maxLevel) return false;
      const i = slot * MAX_LOTS + lot;
      const b = st.lotBuilding[i];
      if (b < 0 || st.lotBuild[i] > 0) return false;
      return st.lotLevel[i] < coreHook.maxLevel(slot, b, st.lotDeposit[i]);
    },
    /** A NEW building `key` could start in the town now (stage, coast, Idea, land / free deposit); money and goods aside. */
    canStartBuild(slot: number, key: string): boolean {
      if (slot < 0 || slot >= st.n || st.sid[slot] < 0 || !coreHook || !coreHook.canStart || !deps) return false;
      const b = buildingIdOf(key);
      const s = deps.settlement(st.sid[slot]);
      return b >= 0 && !!s && coreHook.canStart(slot, s, b);
    },
    /**
     * Money a crown build of this level costs, as startBuild checks it for an order (Riqueza + goods at
     * the order path's prices: construction.ts lotOrder binds no realm, so the base prices; no freight).
     */
    buildMoney(key: string, level: number): number {
      const def = buildingByKey(key);
      if (!def) return Infinity;
      const c = costAt(def, level);
      let m = c.riqueza;
      for (const g of c.goods) m += g.qty * CATALOG_BASE_PRICE[g.good];
      return m;
    },
    /**
     * The goods of level `level` of building `key` are at hand for a crown build in the town: its own
     * celeiro, else with the other towns of its Feira (planSourcing; `national`: own towns of other
     * Feiras too, as a `national` buildInLot order draws them).
     */
    goodsReady(slot: number, key: string, level: number, national = false): boolean {
      if (slot < 0 || slot >= st.n || st.sid[slot] < 0) return false;
      const def = buildingByKey(key);
      if (!def) return false;
      const goods = costAt(def, level).goods;
      if (goods.length === 0) return true;
      const o = slot * GOOD_COUNT;
      let own = true;
      for (let k = 0; k < goods.length && own; k++) if (st.stock[o + goods[k].good] < goods[k].qty - 1e-6) own = false;
      if (own) return true;
      const src = api.sourcing(st.pol[slot], st.sid[slot]);
      return !!src && planSourcing(src.target, goods, src.towns, src.webKm, national).ok;
    },
    /** A level finished (econ-core): a Porto or Mercado of a full-detail realm re-shapes the Teia. */
    noteBuildingDone(p: PolityId, b: number, level: number): void {
      if (level !== 1) return;
      if (b === buildingIdOf("porto") || b === buildingIdOf("mercado")) webTouch(p);
    },
    /**
     * People a detailed town's own food keeps alive (society demography cap floor, user request
     * 2026-12-04): a fed town of a detailed realm (no famine, at least a month of food in the celeiro,
     * makes at least what it eats) holds its people even where the land around the cell is poor, and
     * grows with what its farms make beyond what it eats (×1.5 at most). 0 = no say.
     */
    fedCap(sid: SettlementId, pop: number): number {
      const slot = slotFor(sid);
      // Only towns of detailed realms: tier-0 slots keep frozen last-month figures.
      if (slot < 0 || !coreHook || (realms.get(st.pol[slot])?.tier ?? 0) < 1 || st.famine[slot] > 0) return 0;
      const o = slot * GOOD_COUNT;
      let made = 0;
      let eaten = 0;
      let held = 0;
      for (const g of FOOD_GOODS) {
        made += st.produced[o + g];
        eaten += st.consumed[o + g];
        held += st.stock[o + g];
      }
      if (eaten <= 0 || held < eaten) return 0;
      // A town that eats more than it makes (fed by Feira imports) gets no floor: its land decides.
      const r = made / eaten;
      return r < 1 ? 0 : pop * (r > 1.5 ? 1.5 : r);
    },
    /**
     * Build-goods sourcing input for a crown order (construction.ts planSourcing): the realm's live towns
     * with their Feira and celeiro, and the web km between Feiras. Built on demand (crown orders are rare).
     */
    sourcing(p: PolityId, targetSid: SettlementId): { target: SourcingTown; towns: SourcingTown[]; webKm: (a: number, b: number) => number } | null {
      const ts = slotFor(targetSid);
      if (ts < 0 || st.pol[ts] !== p) return null;
      const own = net.feirasOfRealm(p, []);
      const capF = own.length > 0 ? own[0] : net.feiraOfPolity(p);
      const G = GOOD_COUNT;
      let target: SourcingTown | null = null;
      const towns: SourcingTown[] = [];
      for (let slot = 0; slot < st.n; slot++) {
        if (st.sid[slot] < 0 || st.pol[slot] !== p) continue;
        const sid = st.sid[slot];
        const t: SourcingTown = { sid, feira: net.nodeOfSettlement(sid) || capF, stock: st.stock.subarray(slot * G, slot * G + G) };
        if (sid === targetSid) target = t;
        towns.push(t);
      }
      if (!target) return null;
      return { target, towns, webKm: (a, b) => net.pathKm(a, b) };
    },
    /** AI treaty letters: own Feiras of a realm (capital first) and their seat ids / surplus. */
    feirasOf: (p: PolityId) => net.feirasOfRealm(p, []),
    feiraOf: (p: PolityId) => net.feiraOfPolity(p),
    feiraSeat: (f: number) => net.seatOf(f),
    feiraSurplus: (f: number, p: PolityId, g: GoodId) => net.nodeSurplus(f, p, g, 0),
    armySupply: (p: PolityId) => realms.get(p)?.armySupply ?? 1,
    armyQualityMul: (p: PolityId) => 0.7 + 0.3 * (realms.get(p)?.armySupply ?? 1),
    templeFe: (id: SettlementId) => {
      const slot = coreHook ? slotFor(id) : -1;
      return slot >= 0 && coreHook ? coreHook.templeFe(slot) : 0;
    },
    snapshot,
    drainEvents() {
      if (coreHook) {
        const ce = coreHook.drainEvents();
        // Harness: famines of detailed realms, aldeias and camps-turned-towns too (audit 2026-12-05).
        for (let i = 0; i < ce.length; i++) {
          if (ce[i].type === "famine") stats.famines++;
          events.push(ce[i]);
        }
      }
      if (baseHook) {
        const be = baseHook.drainEvents();
        for (let i = 0; i < be.length; i++) {
          if (be[i].type === "famine") stats.faminesAgg++;
          events.push(be[i]);
        }
      }
      if (!events.length) return events;
      const e = events;
      events = [];
      return e;
    },
    checksum: () => checksum(),
    perfMsPerDay: () => perfMs,
    /** Slot-table version (derived caches, e.g. ai/economy.ts treaty candidates). */
    slotsVersion: () => slotsVer,
    /** Mean ms/day per sub-step over the last full year (view/harness only; realms includes baseRealm and ai). */
    perfBreakdown() {
      const n = Math.max(1, profLastDays);
      const p = profLast;
      return { baseDaily: p[0] / n, settlements: p[1] / n, baseRealm: p[2] / n, realms: p[3] / n, ai: p[4] / n, treaties: p[5] / n, net: p[6] / n, core: coreMs };
    },
    /** Part of perfMsPerDay spent in econ-core (full-detail settlements). */
    coreMsPerDay: () => coreMs,
    /** Install econ-core (wire.ts). Must run before a checkpoint restore. */
    installCore(h: EconCoreHook | null) {
      coreHook = h;
    },
    /** Install the aggregated far-realm economy (baseline.ts, econ-core). Must run before a restore. */
    installBaseline(h: EconBaseline | null) {
      baseHook = h;
    },
    /** View/debug: aggregated far-realm info (baseline.ts). */
    baselineInfo: (p: PolityId) => (baseHook ? baseHook.realmInfo(p) : null),
    /** Feiras + organic trade of the last full month (harness / dev). */
    marketStats: () => ({ feiras: net.count, ...net.lastMonth() }),
    realmPrice: (p: PolityId, g: GoodId) => realms.get(p)?.price[g] ?? BASE_PRICE[g],
    realmTotals(p: PolityId) {
      const r = realms.get(p);
      return r ? { prod: r.prod, cons: r.cons, stock: r.stock, price: r.price, budget: r.budget, tier: r.tier } : null;
    },
    onRecruit(p: PolityId, men: number) {
      const slot = capitalSlot(p);
      if (slot < 0) return;
      const k = men / 1000;
      const G = GOOD_COUNT;
      st.stock[slot * G + GOOD.armas] = Math.max(0, st.stock[slot * G + GOOD.armas] - k);
      st.stock[slot * G + GOOD.tecidos] = Math.max(0, st.stock[slot * G + GOOD.tecidos] - 0.5 * k);
    },
    /** Installers for the parts that land later (ai/economy.ts, construction.ts). */
    /** Area potentials 0..1 of a slot (econ-core), or null when the core is not installed (AI reads it). */
    areaOf(slot: number): number[] | null {
      return coreHook ? coreHook.area(slot, slot >= 0 && slot < st.n ? st.sid[slot] : -1) : null;
    },
    setAi(fn: ((p: PolityId, day: number) => void) | null) {
      aiHook = fn;
    },
    setLotOrder(fn: typeof lotOrder) {
      lotOrder = fn;
    },
    realmView(p: PolityId) {
      return realms.get(p) ?? null;
    },
    /**
     * Ledger hook for Tesouro moves made outside the economy (view only: the Orçamento's extra lines).
     * Call right after the Riqueza change. kind "saque": war plunder / tribute received (amount > 0);
     * "ordem": the realm's own order paid from the Tesouro (amount > 0 spent, < 0 refunded).
     * Anything not booked here still shows, as "outras", in the month's reconciliation.
     */
    bookExternal(p: PolityId, kind: "saque" | "ordem" | "soldo" | "manutencao", amount: number): void {
      if (!Number.isFinite(amount) || amount === 0) return;
      const r = realms.get(p);
      if (!r) return;
      if (kind === "saque") r.saqueCur += amount;
      else if (kind === "soldo") r.soldoCur += amount;
      else if (kind === "manutencao") r.manutCur += amount;
      else r.ordemCur += amount;
    },
    // ---- M5 Passada B: naval economy (econ-navy; GDD §6c, M5-SPEC "Economia naval") ----
    /**
     * True if the settlement has a finished building `key` (level ≥ 1) in one of its lots, e.g.
     * hasBuilding(id, "estaleiro") for Galé / Galé Grande / Nau. Far aggregated realms (LOD tier 0,
     * no lots simulated) count it when the town could hold one: coastal, stage ≥ the building's
     * minimum and the building's Idea adopted. O(MAX_LOTS).
     */
    hasBuilding(id: SettlementId, key: string): boolean {
      const b = buildingIdOf(key);
      if (b < 0) return false;
      const slot = slotFor(id);
      if (slot < 0) return false;
      const lo = slot * MAX_LOTS;
      for (let l = 0; l < MAX_LOTS; l++) if (st.lotBuilding[lo + l] === b && st.lotLevel[lo + l] > 0) return true;
      const r = realms.get(st.pol[slot]);
      if (!r || r.tier !== 0 || !baseHook || !deps) return false;
      return couldHold(id, b);
    },
    /**
     * GDD §6f: a finished Casa do Governador stands in the town (lots only: far aggregated realms have
     * none, their towns count from the capital as before). O(MAX_LOTS).
     */
    governorSeat(id: SettlementId): boolean {
      const b = buildingIdOf("casaGovernador");
      const slot = b < 0 ? -1 : slotFor(id);
      if (slot < 0) return false;
      const lo = slot * MAX_LOTS;
      for (let l = 0; l < MAX_LOTS; l++) if (st.lotBuilding[lo + l] === b && st.lotLevel[lo + l] > 0) return true;
      return false;
    },
    /**
     * GDD §6f: an active Rota da Coroa links the town's Feira and the capital's Feira (either way): it
     * counts as a river/Veio link in the revolt equation.
     */
    routeLinked(id: SettlementId): boolean {
      const slot = slotFor(id);
      if (slot < 0 || !deps) return false;
      const p = st.pol[slot];
      const cs = capitalSlot(p);
      if (cs < 0 || cs === slot) return false;
      const f = st.feira[slot];
      const cf = st.feira[cs];
      if (!(f > 0) || !(cf > 0) || f === cf) return false;
      return routes.linksSeats(p, net.seatOf(f), net.seatOf(cf));
    },
    /**
     * Charges goods to a realm (ship construction, naval upkeep in madeira…): first from `settlementId`'s
     * celeiro (if it is the realm's), then the capital's; far aggregated realms use their pooled store.
     * With `buy` set, any shortfall is bought at 1.5× the realm price from the Tesouro, booked in the
     * Orçamento on that line ("manutencao" = naval upkeep, "ordem" = construction order), so the month's
     * reconciliation stays exact. Returns the value share delivered, 0..1 (1 = everything paid).
     */
    chargeGoods(p: PolityId, goods: readonly { good: GoodId; qty: number }[], opts?: NavalChargeOpts): number {
      if (!deps || !goods.length) return 1;
      const r = realms.get(p);
      const sSlot = opts?.settlementId !== undefined ? slotFor(opts.settlementId) : -1;
      const s1 = sSlot >= 0 && st.pol[sSlot] === p ? sSlot : -1;
      const c = capitalSlot(p);
      const s2 = c >= 0 && st.pol[c] === p && c !== s1 ? c : -1;
      const pool = r && r.tier === 0 && baseHook ? baseHook.stockArray(p) : null;
      const G = GOOD_COUNT;
      let want = 0;
      let got = 0;
      let buyCost = 0;
      const price = r ? r.price : BASE_PRICE;
      for (let k = 0; k < goods.length; k++) {
        const g = goods[k].good;
        const q = goods[k].qty;
        if (!(g >= 0 && g < G) || !(q > 0) || !Number.isFinite(q)) continue;
        const v = price[g] > 0 ? price[g] : BASE_PRICE[g];
        let need = q;
        if (pool) {
          const t = Math.min(need, Math.max(0, pool[g]));
          pool[g] -= t;
          need -= t;
        } else {
          if (s1 >= 0) need -= takeSlot(s1, g, need);
          if (need > 1e-6 && s2 >= 0) need -= takeSlot(s2, g, need);
        }
        want += q * v;
        got += (q - need) * v;
        if (need > 1e-6) buyCost += need * v * NAVAL_BUY_MUL;
      }
      const buy = opts?.buy;
      if (buy && buyCost > 0 && r) {
        const t = deps.treasury(p);
        const paid = Math.min(buyCost, Math.max(0, t));
        if (paid > 0) {
          deps.addTreasury(p, -paid);
          if (buy === "manutencao") r.manutCur += paid;
          else r.ordemCur += paid;
          got += paid / NAVAL_BUY_MUL;
        }
      }
      return want > 0 ? Math.max(0, Math.min(1, got / want)) : 1;
    },
    /** Units of `good` in a settlement's celeiro (far aggregated realms: the realm's pooled store). */
    celeiroStock(id: SettlementId, good: GoodId): number {
      const slot = slotFor(id);
      if (slot < 0 || !(good >= 0 && good < GOOD_COUNT)) return 0;
      const pool = poolOfSlot(slot);
      return pool ? Math.max(0, pool[good]) : Math.max(0, st.stock[slot * GOOD_COUNT + good]);
    },
    /**
     * Celeiro → fleet stock: takes up to `amount` of `good` from the settlement's celeiro and returns
     * what was taken (the caller adds it to the fleet). No money moves: the goods change hands
     * inside the realm, so the Orçamento is untouched.
     */
    celeiroTake(id: SettlementId, good: GoodId, amount: number): number {
      const slot = slotFor(id);
      if (slot < 0 || !(good >= 0 && good < GOOD_COUNT) || !(amount > 0) || !Number.isFinite(amount)) return 0;
      const pool = poolOfSlot(slot);
      if (pool) {
        const t = Math.min(amount, Math.max(0, pool[good]));
        pool[good] -= t;
        return t;
      }
      return takeSlot(slot, good, amount);
    },
    /** Fleet stock → celeiro: puts `amount` of `good` into the settlement's celeiro; returns what was stored. */
    celeiroPut(id: SettlementId, good: GoodId, amount: number): number {
      const slot = slotFor(id);
      if (slot < 0 || !(good >= 0 && good < GOOD_COUNT) || !(amount > 0) || !Number.isFinite(amount)) return 0;
      const pool = poolOfSlot(slot);
      if (pool) pool[good] += amount;
      else st.stock[slot * GOOD_COUNT + good] += amount;
      return amount;
    },
    /**
     * AI helper (navy-ai): orders an Estaleiro in a free lot of a coastal town of the realm. null =
     * accepted (or one already stands / is being built); else the reject reason of buildInLot.
     */
    orderEstaleiro(p: PolityId, id: SettlementId, day: number): OrderRejectReason | null {
      const b = buildingIdOf("estaleiro");
      const slot = slotFor(id);
      const s = deps?.settlement(id);
      if (b < 0 || slot < 0 || !s || s.polity !== p) return "invalid";
      const lo = slot * MAX_LOTS;
      const n = LOTS_BY_STAGE[Math.max(0, Math.min(4, s.stage))];
      let free = -1;
      for (let l = 0; l < n; l++) {
        const v = st.lotBuilding[lo + l];
        if (v === b) return null;
        if (v < 0 && free < 0) free = l;
      }
      if (free < 0) return "noLot";
      return applyOrder({ kind: "buildInLot", polityId: p, settlementId: id, lot: free, buildingKey: "estaleiro" }, day, "ai");
    },
    /**
     * M5 Orçamento por setor: level 0..1 of a sector (default 0.6 for unknown realms). War/research
     * read it every day/month: O(1) map lookup.
     */
    budgetLevel(p: PolityId, sector: BudgetSector): number {
      const r = realms.get(p);
      const k = SECTOR_INDEX[sector];
      return r && k !== undefined ? r.budgetLv[k] / 100 : 0.6;
    },
    /** < 0.35 red, < 0.7 yellow, else green. */
    budgetTier(p: PolityId, sector: BudgetSector): BudgetTier {
      return budgetTierOf(api.budgetLevel(p, sector));
    },
    /** Wage / upkeep multiplier of the army or navy sector (0.4× at 0 %, 1× at 60 %, 1.4× at 100 %): soldo × this. */
    budgetWageMul(p: PolityId, sector: "army" | "navy" = "army"): number {
      return wageMul(api.budgetLevel(p, sector));
    },
  };
  const checked: EconomyApi = api;
  void checked;
  return api;
}

export type EconomyImpl = ReturnType<typeof createEconomy>;
export type { Realm as EconRealm };
