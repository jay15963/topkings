/**
 * M4 econ-core — construction and the settlement month (docs/M4-SPEC.md §3, §4, §10):
 *  - lot orders (buildInLot / demolish / setMethod) with validation → OrderRejectReason;
 *  - construction queue per city: obra points/month = (20 + pop/1000 × 4) × (1 + 0.5 × tools) +
 *    Estrada/obras bonus, spent on lots under construction in lot order; goods (pedra, madeira,
 *    ferramentas) are paid when a level starts;
 *  - organic investment: every 3rd month artesãos/letrados spend savings on the best-ROI workshop or
 *    extraction (ROI ≥ 15 %), and switch their lots (and AI crown lots) to the best unlocked method;
 *  - runSlotMonth / coreDaily (standalone cadence) and `createCoreParts` (adapter for index.ts).
 */
import {
  ECON_CYCLE_DAYS,
  GOOD,
  GOOD_COUNT,
  MAX_BUILDING_LEVEL,
  MAX_LOTS,
  STRATA_COUNT,
  type EconOrder,
  type EconSettlementView,
  type EconomyDeps,
} from "./types";
import type { OrderRejectReason, StateCodec, StateReader, StateWriter } from "../types";
import { BUILDINGS, costAt } from "./catalog";
import { planSourcing, type SourcingPlan } from "./freight";
import {
  LOT_OWNER_CROWN,
  SCR_PRICE,
  SCR_TAXMUL,
  SLOT_DEPOSITS,
  bestMethod,
  cacheDeposits,
  clearLot,
  closeMonth,
  coreTables,
  createCore,
  ensureFeira,
  loadPrices,
  lotsFor,
  maxLevelAt,
  methodMargin,
  methodsMask,
  produceSlot,
  type EconCore,
  type EconCoreCtx,
  type EconFiscalPort,
  type EconMarketPort,
} from "./production";
import { popsSlot } from "./pops";
import { buildPaceMul, eduRateMul, eduTargetMul, obrasCostMul } from "./budget";
import { fnvWord, FNV_OFFSET } from "../world/math";

const G = GOOD_COUNT;
const L = MAX_LOTS;
const S = STRATA_COUNT;
/** Moedas per obra point when estimating an investment's cost (labour of the builders). */
const OBRA_PRICE = 0.25;
/** Minimum yearly ROI for organic investment. */
const MIN_ROI = 0.15;
/** Tools used by the builders per obra point (for the +50 % obra bonus). */
const OBRA_TOOLS = 0.02;

// ---------------------------------------------------------------------------------------------
// Validation helpers
// ---------------------------------------------------------------------------------------------

/** First eligible deposit within reach for building b (revealed, active, free, not exhausted). */
export function pickDeposit(st: EconCore, slot: number, b: number, ideas: number, green: number, wanted: number, polity = -1, cellOwner?: (cell: number) => number): number {
  const T = coreTables();
  const mask = T.depositGoods[b];
  if (mask === 0) return -1;
  const o = slot * SLOT_DEPOSITS;
  for (let i = 0; i < SLOT_DEPOSITS; i++) {
    const d = st.slotDeps[o + i];
    if (d < 0) continue;
    if (wanted >= 0 && d !== wanted) continue;
    const dep = st.deposits[d];
    if (((mask >>> dep.good) & 1) === 0) continue;
    if (dep.revealIdea) {
      const ii = T.ideaIndex.get(dep.revealIdea);
      if (ii !== undefined && ((ideas >>> ii) & 1) === 0) continue;
    }
    if (dep.needsGreen > 0 && green < dep.needsGreen) continue;
    // Only inside the town's own territory (GDD §6c 2026-12-02): outside, or on another realm's land, no.
    if (polity >= 0 && cellOwner && cellOwner(dep.cell) !== polity) continue;
    if (st.depReserve[d] === 0) continue;
    const owner = st.depLot[d];
    if (owner >= 0 && ((owner / L) | 0) !== slot) continue;
    return d;
  }
  return -1;
}

/** Money value of one level's goods at current SCR_PRICE (+ obra labour estimate). */
let MIN_OBRA = -1;
/** Lower bound of any non-institution level's cost (labour only; goods only add). */
function minObraCost(): number {
  if (MIN_OBRA < 0) {
    const T = coreTables();
    let m = Infinity;
    for (let b = 0; b < BUILDINGS.length; b++) if (T.kind[b] !== 2) m = Math.min(m, BUILDINGS[b].cost.obra * OBRA_PRICE);
    MIN_OBRA = Number.isFinite(m) ? m : 0;
  }
  return MIN_OBRA;
}
function levelCost(b: number, level: number): number {
  const c = costAt(BUILDINGS[b], level);
  let v = c.obra * OBRA_PRICE + c.riqueza;
  for (const g of c.goods) v += g.qty * SCR_PRICE[g.good];
  return v;
}

/** Take a level's goods from the stock/Feira; all-or-nothing (returns false and restores). */
function payGoods(st: EconCore, slot: number, c: { goods: readonly { good: number; qty: number }[] }, market: EconMarketPort): boolean {
  const go = slot * G;
  const f = st.feira[slot];
  let ok = true;
  let i = 0;
  for (; i < c.goods.length; i++) {
    const g = c.goods[i];
    const got = market.take(slot, f, g.good, g.qty);
    st.consumedCur[go + g.good] += got;
    if (got < g.qty - 1e-6) {
      // Restore what this line and the previous ones took (into the own stock).
      st.stock[go + g.good] += got;
      st.consumedCur[go + g.good] -= got;
      ok = false;
      break;
    }
  }
  if (!ok)
    for (let j = 0; j < i; j++) {
      const g = c.goods[j];
      st.stock[go + g.good] += g.qty;
      st.consumedCur[go + g.good] -= g.qty;
    }
  return ok;
}

/** The town's own celeiro holds every good of the level (the common case: no sourcing needed). */
function ownCovers(st: EconCore, slot: number, goods: readonly { good: number; qty: number }[]): boolean {
  const go = slot * G;
  for (let i = 0; i < goods.length; i++) if (st.stock[go + goods[i].good] < goods[i].qty - 1e-6) return false;
  return true;
}

/** Apply a validated sourcing plan: take each draw from its town (own celeiro first); used at the target. */
function applyDraws(st: EconCore, slot: number, plan: SourcingPlan): void {
  const go = slot * G;
  for (let k = 0; k < plan.draws.length; k++) {
    const d = plan.draws[k];
    const ds = d.sid >= 0 && d.sid < st.slotOf.length ? st.slotOf[d.sid] : -1;
    if (ds < 0) continue;
    const i = ds * G + d.good;
    const v = st.stock[i];
    const got = v < d.qty ? (v > 0 ? v : 0) : d.qty;
    st.stock[i] = v - got;
    st.consumedCur[go + d.good] += got;
  }
}

/**
 * Start a building (or +1 level of the same building) in a lot. `owner` 0 crown (paid by the Tesouro
 * through fiscal.pay "obras"), 1/2 organic (paid from that stratum's savings). Prices must be loaded.
 */
export function startBuild(
  st: EconCore,
  slot: number,
  s: EconSettlementView,
  lot: number,
  b: number,
  depositId: number,
  owner: number,
  ctx: EconCoreCtx,
): OrderRejectReason | null {
  const T = coreTables();
  if (b < 0 || b >= BUILDINGS.length) return "invalid";
  const def = BUILDINGS[b];
  if (lot < 0 || lot >= lotsFor(s.stage) || (lot | 0) !== lot) return "noLot";
  if (s.stage < def.minStage) return "stageLow";
  if (def.coastal && ctx.deps.grid.coastKm[s.cell] > 15) return "notCoastal";
  const ideas = ctx.deps.ideasMask(s.polity);
  if (methodsMask(b, ideas, ctx.silenced) === 0) return "methodLocked";
  const li = slot * L + lot;
  const cur = st.lotBuilding[li];
  let dep = -1;
  if (cur >= 0) {
    if (cur !== b) return "noLot";
    if (st.lotBuild[li] > 0) return "noLot";
    if (owner !== LOT_OWNER_CROWN && st.lotOwner[li] !== owner) return "noLot";
    dep = st.lotDeposit[li];
    if (st.lotLevel[li] >= maxLevelAt(st, slot, b, dep)) return "noLot";
  } else {
    if (T.depositGoods[b] !== 0) {
      dep = pickDeposit(st, slot, b, ideas, ctx.deps.saharaGreen(), depositId >= 0 ? depositId : -1, s.polity, ctx.deps.cellOwner);
      if (dep < 0) return "noDeposit";
    } else if (T.areaKey[b] >= 0 && st.area[slot * 7 + T.areaKey[b]] === 0) return "noDeposit";
    if (maxLevelAt(st, slot, b, dep) < 1) return "noDeposit";
  }
  // Money first (no goods moved when it fails). Level 1 of primitive buildings: no goods (costAt).
  const cost = costAt(def, cur >= 0 ? st.lotLevel[li] + 1 : 1);
  let money = cost.riqueza;
  for (const g of cost.goods) money += g.qty * SCR_PRICE[g.good];
  // M5 Teia (GDD §6d "Estoque nacional nas obras"): a crown build whose own celeiro falls short takes
  // the rest from the other towns of its Feira (free) and, with `national`, from own towns of other
  // Feiras paying the national freight. Organic builds keep using only their own granary.
  let plan: SourcingPlan | null = null;
  if (owner === LOT_OWNER_CROWN && ctx.sourcing && cost.goods.length > 0 && !ownCovers(st, slot, cost.goods)) {
    const src = ctx.sourcing(s.polity, s.id);
    if (src) {
      plan = planSourcing(src.target, cost.goods, src.towns, src.webKm, ctx.national === true);
      if (!plan.ok) return "noGoods";
      money += plan.freightTotal;
    }
  }
  if (owner === LOT_OWNER_CROWN) {
    if (ctx.deps.treasury(s.polity) < money) return "noWealth";
  } else if (st.savings[slot * S + owner] < money) return "noWealth";
  if (plan) applyDraws(st, slot, plan);
  else if (!payGoods(st, slot, cost, ctx.market)) return "noGoods";
  if (owner === LOT_OWNER_CROWN) ctx.fiscal.pay(s.polity, "obras", money);
  else st.savings[slot * S + owner] -= money;
  if (cur < 0) {
    st.lotBuilding[li] = b;
    st.lotLevel[li] = 0;
    st.lotDeposit[li] = dep;
    st.lotOwner[li] = owner;
    st.lotProfit[li] = 0;
    st.lotLoss[li] = 0;
    const m = bestMethod(st, slot, b, dep, ideas, ctx.silenced, ctx.deps.grid, s.cell);
    st.lotMethod[li] = m < 0 ? 0 : m;
    if (dep >= 0) st.depLot[dep] = li;
  }
  st.lotBuild[li] = cost.obra > 0 ? cost.obra : 1;
  return null;
}

/** Demolish a lot (no refund). */
export function demolishLot(st: EconCore, slot: number, lot: number): OrderRejectReason | null {
  const li = slot * L + lot;
  if (st.lotBuilding[li] < 0) return "noLot";
  clearLot(st, slot, lot);
  return null;
}

export function setLotMethod(st: EconCore, slot: number, lot: number, m: number, ideas: number, silenced: boolean, grid: EconomyDeps["grid"], cell: number): OrderRejectReason | null {
  const li = slot * L + lot;
  const b = st.lotBuilding[li];
  if (b < 0) return "noLot";
  const def = BUILDINGS[b];
  if (!(m >= 0 && m < def.methods.length) || (m | 0) !== m) return "invalid";
  if (((methodsMask(b, ideas, silenced) >>> m) & 1) === 0) return "methodLocked";
  if (def.methods[m].needsRiver && grid.river[cell] < 2) return "methodLocked";
  st.lotMethod[li] = m;
  return null;
}

/** Route a lot order (index.ts calls this through setLotOrder). Loads prices for the slot. */
export function applyLotOrder(st: EconCore, slot: number, o: EconOrder, ctx: EconCoreCtx): OrderRejectReason | null {
  if (o.kind !== "buildInLot" && o.kind !== "demolish" && o.kind !== "setMethod") return "invalid";
  const s = ctx.deps.settlement(o.settlementId);
  if (!s || s.polity !== o.polityId) return "notYours";
  if (!(o.lot >= 0 && o.lot < lotsFor(s.stage)) || (o.lot | 0) !== o.lot) return "noLot";
  loadPrices(st, slot, ctx.market);
  if (o.kind === "demolish") return demolishLot(st, slot, o.lot);
  if (o.kind === "setMethod") return setLotMethod(st, slot, o.lot, o.method, ctx.deps.ideasMask(s.polity), ctx.silenced, ctx.deps.grid, s.cell);
  const b = BUILDINGS.findIndex((d) => d.key === o.buildingKey);
  if (b < 0) return "invalid";
  return startBuild(st, slot, s, o.lot, b, o.depositId ?? -1, LOT_OWNER_CROWN, ctx);
}

// ---------------------------------------------------------------------------------------------
// Construction progress
// ---------------------------------------------------------------------------------------------

export function constructSlot(st: EconCore, slot: number, s: EconSettlementView, ctx: EconCoreCtx, day: number): void {
  const lo = slot * L;
  let pending = 0;
  for (let l = 0; l < L; l++) if (st.lotBuild[lo + l] > 0) pending++;
  const base = 20 + (s.pop / 1000) * 4;
  let toolsSat = 0;
  if (pending > 0) {
    const want = base * OBRA_TOOLS;
    const got = ctx.market.take(slot, st.feira[slot], GOOD.ferramentas, want);
    st.consumedCur[slot * G + GOOD.ferramentas] += got;
    toolsSat = want > 0 ? got / want : 0;
  }
  let cap = (base * (1 + 0.5 * toolsSat) + st.obraBonus[slot]) * (ctx.buildPace ?? 1);
  st.obraCap[slot] = cap;
  if (pending === 0) return;
  for (let l = 0; l < L && cap > 0; l++) {
    const li = lo + l;
    const left = st.lotBuild[li];
    if (left <= 0) continue;
    const use = left < cap ? left : cap;
    cap -= use;
    st.lotBuild[li] = left - use;
    if (st.lotBuild[li] <= 1e-6) {
      st.lotBuild[li] = 0;
      st.lotLevel[li]++;
      ctx.events.push({
        type: "buildingDone",
        polityId: s.polity,
        settlementId: s.id,
        building: st.lotBuilding[li],
        level: st.lotLevel[li],
        organic: st.lotOwner[li] !== LOT_OWNER_CROWN,
        day,
        lon: s.lon,
        lat: s.lat,
      });
      if (ctx.onBuildingDone) ctx.onBuildingDone(s.polity, st.lotBuilding[li], st.lotLevel[li]);
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Organic investment + method upgrades
// ---------------------------------------------------------------------------------------------

/**
 * Every 3rd month of the slot: (1) organic lots — and crown lots of AI realms — switch to the best
 * unlocked method; (2) artesãos then letrados try to fund one level of the best-ROI workshop /
 * extraction (new free lot or +1 level of a lot they own).
 */
export function investSlot(st: EconCore, slot: number, s: EconSettlementView, ideas: number, ctx: EconCoreCtx): void {
  const T = coreTables();
  const lo = slot * L;
  const grid = ctx.deps.grid;
  const isPlayer = s.polity === ctx.deps.playerPolity();
  for (let l = 0; l < L; l++) {
    const li = lo + l;
    const b = st.lotBuilding[li];
    if (b < 0 || st.lotLevel[li] === 0) continue;
    if (st.lotOwner[li] === LOT_OWNER_CROWN && isPlayer) continue;
    const m = bestMethod(st, slot, b, st.lotDeposit[li], ideas, ctx.silenced, grid, s.cell);
    if (m >= 0) st.lotMethod[li] = m;
  }
  const nLots = lotsFor(s.stage);
  // GDD §6h.1 (audit 2026-12-05): in AI towns one lot in three is kept for the crown's institutions
  // (ai/economy.ts townBuild); private investors never take the last free lots still owed to them.
  const owed = isPlayer ? 0 : Math.floor(nLots / 3);
  const firstFree = (): number => {
    let first = -1;
    let free = 0;
    let inst = 0;
    for (let l = 0; l < nLots; l++) {
      const b = st.lotBuilding[lo + l];
      if (b < 0) {
        free++;
        if (first < 0) first = l;
      } else if (T.kind[b] === 2) inst++;
    }
    return free > owed - inst ? first : -1;
  };
  let freeLot = firstFree();
  // Perf: nobody can afford even the labour of the cheapest level → skip the building scan.
  const sv1 = st.savings[slot * S + 1];
  const sv2 = st.savings[slot * S + 2];
  if ((sv1 > sv2 ? sv1 : sv2) < minObraCost()) return;
  const green = ctx.deps.saharaGreen();
  for (let owner = 1; owner <= 2; owner++) {
    const savings = st.savings[slot * S + owner];
    if (savings <= 0) continue;
    let bestRoi = MIN_ROI;
    let bestB = -1;
    let bestLot = -1;
    let bestDep = -1;
    for (let b = 0; b < BUILDINGS.length; b++) {
      if (T.kind[b] === 2) continue;
      const def = BUILDINGS[b];
      if (s.stage < def.minStage) continue;
      if (def.coastal && grid.coastKm[s.cell] > 15) continue;
      const mask = methodsMask(b, ideas, ctx.silenced);
      if (mask === 0) continue;
      // Placement: a lot this owner already has with b, else the first free lot.
      let lot = -1;
      let dep = -1;
      let nextLevel = 1;
      for (let l = 0; l < nLots; l++) {
        const li = lo + l;
        if (st.lotBuilding[li] === b && st.lotOwner[li] === owner && st.lotBuild[li] <= 0 && st.lotLevel[li] < maxLevelAt(st, slot, b, st.lotDeposit[li])) {
          lot = l;
          dep = st.lotDeposit[li];
          nextLevel = st.lotLevel[li] + 1;
          break;
        }
      }
      if (lot < 0) {
        if (freeLot < 0) continue;
        if (T.depositGoods[b] !== 0) {
          dep = pickDeposit(st, slot, b, ideas, green, -1, s.polity, ctx.deps.cellOwner);
          if (dep < 0) continue;
        } else if (T.areaKey[b] >= 0 && st.area[slot * 7 + T.areaKey[b]] === 0) continue;
        if (maxLevelAt(st, slot, b, dep) < 1) continue;
        lot = freeLot;
      }
      const m = bestMethod(st, slot, b, dep, ideas, ctx.silenced, grid, s.cell);
      if (m < 0) continue;
      const cost = levelCost(b, nextLevel);
      if (cost <= 0 || cost > savings) continue;
      // The building goods must be in the town's own granary (startBuild takes them from there):
      // never pick a level that can only fail with noGoods and block the cheaper ones.
      const bc = costAt(def, nextLevel);
      let goodsOk = true;
      for (let k = 0; k < bc.goods.length; k++) if (st.stock[slot * G + bc.goods[k].good] < bc.goods[k].qty) goodsOk = false;
      if (!goodsOk) continue;
      const mm = methodMargin(st, slot, b, m, dep, ideas, ctx.silenced);
      // Inputs must actually be on hand (own stock + last month's local output, any substitute).
      const md = def.methods[m];
      let avail = 1;
      const go = slot * G;
      for (let ii = 0; ii < md.inputs.length; ii++) {
        const inp = md.inputs[ii];
        let have = st.stock[go + inp.good] + st.produced[go + inp.good];
        if (inp.alt) for (let j = 0; j < inp.alt.length; j++) have += st.stock[go + inp.alt[j]] + st.produced[go + inp.alt[j]];
        const a = have / (inp.qty * 3);
        if (a < avail) avail = a;
      }
      if (avail <= 0.05) continue;
      const roi = ((mm.revenue * avail - mm.cost) * 12) / cost;
      if (roi > bestRoi) {
        bestRoi = roi;
        bestB = b;
        bestLot = lot;
        bestDep = dep;
      }
    }
    if (bestB >= 0) {
      const r = startBuild(st, slot, s, bestLot, bestB, bestDep, owner, ctx);
      if (r === null && st.lotBuilding[lo + bestLot] === bestB && freeLot === bestLot) freeLot = firstFree();
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Settlement month and standalone cadence
// ---------------------------------------------------------------------------------------------

/** One settlement's economic month: production → strata → construction → investment → close. */
export function runSlotMonth(st: EconCore, slot: number, s: EconSettlementView, ctx: EconCoreCtx, day: number): void {
  if (s.polity !== st.polity[slot]) st.polity[slot] = s.polity;
  const ideas = ctx.deps.ideasMask(s.polity);
  loadPrices(st, slot, ctx.market, ctx.fiscal, s.polity);
  produceSlot(st, slot, s, ideas, ctx, day);
  popsSlot(st, slot, s, ctx, day);
  constructSlot(st, slot, s, ctx, day);
  const mo = st.months[slot];
  if (mo % 3 === slot % 3) investSlot(st, slot, s, ideas, ctx);
  st.months[slot] = (mo + 1) & 0xffff;
  st.lastSlotDay[slot] = day;
  closeMonth(st, slot);
  // Sales tax (GDD §6b): the positive per-good rate is booked on the town's whole month of use
  // (baskets, workshop inputs and tools, building materials, army goods) at this slot's prices, still
  // in SCR_PRICE / SCR_TAXMUL from loadPrices (buyers already paid price × (1 + rate)).
  const go = slot * G;
  let salesTax = 0;
  for (let g = 0; g < G; g++) {
    const c = st.consumed[go + g];
    if (c > 0 && SCR_TAXMUL[g] > 1) salesTax += c * SCR_PRICE[g] * (SCR_TAXMUL[g] - 1);
    if (c > 0) ctx.fiscal.noteBase?.(st.polity[slot], "bens", g, c * SCR_PRICE[g]);
  }
  if (salesTax > 0) ctx.fiscal.collect(st.polity[slot], "bens", salesTax);
}

/** Standalone daily step: slots with slot % 30 === day % 30. */
export function coreDaily(st: EconCore, day: number, ctx: EconCoreCtx): void {
  for (let slot = day % ECON_CYCLE_DAYS; slot < st.count; slot += ECON_CYCLE_DAYS) {
    const id = st.slotId[slot];
    if (id < 0) continue;
    const s = ctx.deps.settlement(id);
    if (!s) continue;
    runSlotMonth(st, slot, s, ctx, day);
  }
}

// ---------------------------------------------------------------------------------------------
// Adapter for index.ts (econ-integration): EconParts.settlementMonth + setLotOrder
// ---------------------------------------------------------------------------------------------

/** The fields of index.ts EconState that econ-core aliases (same SoA layout from types.ts). */
export interface HostSlots {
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
}

/** The realm ledger fields of index.ts Realm the adapter feeds (virtual Feira + budget accumulators). */
export interface HostRealm {
  price: Float32Array;
  supCur: Float32Array;
  demCur: Float32Array;
  prodCur: Float32Array;
  consCur: Float32Array;
  stockCur: Float32Array;
  goodTax: Int16Array;
  stratumTax: Uint8Array;
  prodTax: number;
  headCur: number;
  goodsCur: number;
  prodTaxCur: number;
  subsCur: number;
  /** View-only month totals of crown upkeep (obras) and court costs (corte) paid here. */
  obrasCur?: number;
  corteCur?: number;
  /** View-only: subsidies asked for this month (before the Tesouro cut). */
  subsWantCur?: number;
  /** View-only: crown workshops' profit paid into the Tesouro this month (budget.extra.coroa). */
  coroaCur?: number;
  /** View-only (never saved): untaxed bases of this month for the live forecast (index.ts forecast). */
  fcHeadCur?: Float64Array;
  fcGoodsCur?: Float64Array;
  fcProdCur?: number;
  armyNeed: Float32Array;
  armyGot: Float32Array;
  armyPerKPop: number;
  /** Audit 2026-12-05: abstract works (levels per town) of a realm just woken to tier 1 → lots in adopt. */
  worksSeed?: number;
  /** M5 Orçamento por setor levels in percents (index.ts Realm.budgetLv); absent = defaults. */
  budgetLv?: Uint8Array;
  strataPopCur: Float32Array;
  solPopCur: Float32Array;
  instrCur: number;
}

const HEAD_TAX = [0, 0.05, 0.1, 0.2, 0.35];

export interface CoreParts {
  /** EconParts.settlementMonth. */
  settlementMonth(host: HostSlots, slot: number, s: EconSettlementView, realm: HostRealm, day: number): void;
  /** For setLotOrder(...). */
  lotOrder(host: HostSlots, slot: number, o: EconOrder, day: number, source: "player" | "ai"): OrderRejectReason | null;
  /** econ-core extras (area, lot loss, institutions, months, deposit reserves…): add to the economy codec/checksum. */
  readonly codec: StateCodec;
  checksum(): number;
  /** Chronicle-bound events (buildingDone, workshopClosed, depositExhausted, famine). */
  drainEvents(): import("./types").EconEvent[];
  /** Internal core (aliased to the host arrays after the first call). */
  core(): EconCore;
  /** Fé / Lume / commerce outputs of institutions by slot (faith, Lume, trade capacity hooks). */
  templeFe(slot: number): number;
  /** M5: highest level building b may reach in this slot with deposit `dep` (area / richness caps). */
  maxLevel(slot: number, b: number, dep: number): number;
  /**
   * M5: a NEW building b could start in this town (stage, coast, Idea, land or a free deposit in reach),
   * money and goods aside: the AI checks before ordering, instead of collecting refusals.
   */
  canStart(slot: number, s: EconSettlementView, b: number): boolean;
  /**
   * The 7 area potentials (0..255) of the town in `slot` into out[0..6]. A town the core has not
   * adopted yet (founded this month, or a reused slot still holding the previous town's values) gets
   * them computed fresh by the same rule adopt() uses. Read-only: never adopts or touches sim state.
   */
  areaView(slot: number, s: EconSettlementView | null, out: Uint8Array): void;
  /** Promotion to full detail: the realm's worksSeed becomes crown lots in this town (once). */
  seedWorks(host: HostSlots, slot: number, s: EconSettlementView, realm: HostRealm): void;
}

/**
 * Build the econ-core parts for createEconomy. `getDeps` returns the live deps (null before init);
 * `deposits` the world's deposits (generateDeposits); `silenced` whether the Silêncio fell; `area`
 * fills the 7 area potentials of a slot (econ-data areaPotentials) when a slot gets a new settlement.
 * `army` = ARMY_NEED rows of index.ts ([good, qty per 1000 men]).
 */
/** Stable identity of a deposit across builds: good × 2^20 + cell. */
function depKey(d: import("./types").Deposit): number {
  return d.good * 1048576 + d.cell;
}

export function createCoreParts(opts: {
  getDeps: () => EconomyDeps | null;
  deposits: () => import("./types").Deposit[];
  silenced?: () => boolean;
  area?: (s: EconSettlementView, out: Uint8Array, off: number) => void;
  army?: readonly (readonly [number, number, number?])[];
  /** M5 Teia: build-goods sourcing for crown orders (index.ts econ.sourcing). */
  sourcing?: (p: number, targetSid: number) => import("./production").EconSourcing | null;
  /** M5 Teia: a level finished (index.ts marks the web dirty for Porto / Mercado). */
  onBuildingDone?: (polity: number, building: number, level: number) => void;
}): CoreParts {
  const core = createCore(16);
  let attachedDeposits: import("./types").Deposit[] | null = null;
  /** Settlement id the extras of a slot belong to (−1 = none): detects slot reuse. */
  let boundId = new Int32Array(16).fill(-1);
  let realm: HostRealm | null = null;
  let host: HostSlots | null = null;
  const events: import("./types").EconEvent[] = [];
  let deps: EconomyDeps | null = null;
  /** Old → new deposit index after loading a save with another deposit list (applied on next bind). */
  let pendingRemap: Int32Array | null = null;
  /** Set by load(): re-pick each town's deposit list on the next bind (see bind). */
  let recacheAll = false;
  /** Set by load() for a save from before the 2026-12-03 area rule: recompute every bound town's potentials. */
  let recomputeArea = false;

  const market: EconMarketPort = {
    price: (_slot, _f, g) => (realm ? realm.price[g] : coreTables().basePrice[g]),
    take(slot, _f, g, qty) {
      if (realm) realm.demCur[g] += qty;
      const i = slot * G + g;
      const v = core.stock[i];
      const got = v < qty ? (v > 0 ? v : 0) : qty;
      core.stock[i] = v - got;
      return got;
    },
    offer(_slot, _f, g, qty) {
      if (realm) realm.supCur[g] += qty;
    },
  };
  const fiscal: EconFiscalPort = {
    headTaxRate: (_p, k) => (realm ? HEAD_TAX[realm.stratumTax[k]] ?? 0.1 : 0.1),
    productionTaxRate: () => (realm ? realm.prodTax / 100 : 0.1),
    goodRate: (_p, g) => (realm ? realm.goodTax[g] / 100 : 0),
    noteBase(_p, line, key, base) {
      if (!realm || !(base > 0)) return;
      if (line === "capitacao") (realm.fcHeadCur ??= new Float64Array(3))[key] += base;
      else if (line === "bens") (realm.fcGoodsCur ??= new Float64Array(G))[key] += base;
      else realm.fcProdCur = (realm.fcProdCur ?? 0) + base;
    },
    collect(p, line, v) {
      if (!realm || v <= 0) return;
      if (line === "capitacao") realm.headCur += v;
      else if (line === "bens") realm.goodsCur += v;
      else if (line === "producao") realm.prodTaxCur += v;
      else if (deps) {
        deps.addTreasury(p, v);
        if (line === "coroa") realm.coroaCur = (realm.coroaCur ?? 0) + v;
      }
    },
    pay(p, line, v) {
      if (v <= 0) return 0;
      if (line === "subsidios" && realm) {
        // Booked now, charged at the realm month (index.ts): only what the Tesouro still covers after
        // this month's earlier subsidies is paid, so a broke realm pays (and producers get) nothing.
        realm.subsWantCur = (realm.subsWantCur ?? 0) + v;
        const room = deps ? deps.treasury(p) - realm.subsCur : 0;
        const paid = room > 0 ? (v < room ? v : room) : 0;
        realm.subsCur += paid;
        return paid;
      }
      if (!deps) return 0;
      const t = deps.treasury(p);
      const paid = t > 0 ? Math.min(t, v) : 0;
      if (paid > 0) deps.addTreasury(p, -paid);
      if (realm && paid > 0) {
        if (line === "obras") realm.obrasCur = (realm.obrasCur ?? 0) + paid;
        else if (line === "corte") realm.corteCur = (realm.corteCur ?? 0) + paid;
      }
      return paid;
    },
  };
  const ctx: EconCoreCtx = {
    deps: null as unknown as EconomyDeps,
    market,
    fiscal,
    events,
    silenced: false,
    sourcing: opts.sourcing,
    onBuildingDone: opts.onBuildingDone,
  };

  function bind(h: HostSlots): void {
    host = h;
    const d = opts.deposits();
    if (d !== attachedDeposits) {
      attachedDeposits = d;
      core.deposits = d;
      if (core.depReserve.length !== d.length) {
        core.depReserve = new Float64Array(d.length);
        core.depLot = new Int32Array(d.length).fill(-1);
        for (let i = 0; i < d.length; i++) core.depReserve[i] = d[i].reserve;
      }
    }
    if (h.cap > core.cap) {
      // Grow the extras (core-owned arrays) to the host capacity; the aliased ones are reassigned below.
      const fresh = createCore(h.cap);
      const keep = core;
      const copy = <T extends Float32Array | Uint8Array | Uint16Array | Int32Array>(dst: T, src: T) => dst.set(src.subarray(0, Math.min(src.length, dst.length)) as never);
      copy(fresh.producedCur, keep.producedCur);
      copy(fresh.consumedCur, keep.consumedCur);
      copy(fresh.area, keep.area);
      copy(fresh.lotLoss, keep.lotLoss);
      copy(fresh.income, keep.income);
      copy(fresh.basketSat, keep.basketSat);
      for (const k of ["instPts", "fe", "lealdade", "armazem", "comercio", "obraBonus", "lume"] as const) copy(fresh[k], keep[k]);
      copy(fresh.lastSlotDay, keep.lastSlotDay);
      copy(fresh.months, keep.months);
      copy(fresh.slotDeps, keep.slotDeps);
      for (const k of ["producedCur", "consumedCur", "area", "lotLoss", "income", "basketSat", "instPts", "fe", "lealdade", "armazem", "comercio", "obraBonus", "lume", "lastSlotDay", "months", "slotDeps"] as const)
        (core as unknown as Record<string, unknown>)[k] = fresh[k];
      core.cap = h.cap;
      const nb = new Int32Array(h.cap).fill(-1);
      nb.set(boundId.subarray(0, Math.min(boundId.length, h.cap)));
      boundId = nb;
    }
    core.count = h.n;
    core.slotOf = h.slotOf;
    core.slotId = h.sid;
    core.polity = h.pol;
    core.stock = h.stock;
    core.produced = h.produced;
    core.consumed = h.consumed;
    core.lotBuilding = h.lotBuilding;
    core.lotLevel = h.lotLevel;
    core.lotMethod = h.lotMethod;
    core.lotDeposit = h.lotDeposit;
    core.lotStaff = h.lotStaff;
    core.lotEff = h.lotEff;
    core.lotProfit = h.lotProfit;
    core.lotBuild = h.lotBuild;
    core.lotOwner = h.lotOwner;
    core.strataShare = h.strataShare;
    core.sol = h.sol;
    core.wage = h.wage;
    core.savings = h.savings;
    core.employed = h.employed;
    core.instrucao = h.instrucao;
    core.obraCap = h.obraCap;
    core.feira = h.feira;
    core.famine = h.famine;
    if (pendingRemap) remapDeposits(h, pendingRemap);
    else if (recacheAll) {
      // A save from before "nearest of each good first": re-pick every town's deposits under the
      // current rule (deposits are static, so an uninterrupted game holds the very same lists).
      const dp = deps ?? opts.getDeps();
      for (let slot = 0; slot < h.n; slot++) {
        const id = boundId[slot];
        const st = id >= 0 && dp ? dp.settlement(id) : null;
        if (st) cacheDeposits(core, slot, st.lon, st.lat);
      }
    }
    recacheAll = false;
    if (recomputeArea) {
      const dp = deps ?? opts.getDeps();
      for (let slot = 0; slot < h.n && dp; slot++) {
        const id = boundId[slot];
        const st = id >= 0 ? dp.settlement(id) : null;
        if (!st) continue;
        core.area.fill(0, slot * 7, slot * 7 + 7);
        if (opts.area) opts.area(st, core.area, slot * 7);
        else defaultArea(dp, st, core.area, slot * 7);
      }
    }
    recomputeArea = false;
  }

  /** After loading a save whose deposit list differs: remap / relink every lot's deposit (no crash). */
  function remapDeposits(h: HostSlots, map: Int32Array): void {
    pendingRemap = null;
    const dp = deps ?? opts.getDeps();
    for (let slot = 0; slot < h.n; slot++) {
      const o = slot * SLOT_DEPOSITS;
      for (let k = 0; k < SLOT_DEPOSITS; k++) {
        const v = core.slotDeps[o + k];
        core.slotDeps[o + k] = v >= 0 && v < map.length ? map[v] : -1;
      }
      const id = boundId[slot];
      const s = id >= 0 && dp ? dp.settlement(id) : null;
      if (s) cacheDeposits(core, slot, s.lon, s.lat);
      for (let l = 0; l < L; l++) {
        const li = slot * L + l;
        const v = core.lotDeposit[li];
        if (v < 0) continue;
        let nv = v < map.length ? map[v] : -1;
        if (nv >= 0 && core.depLot[nv] >= 0) nv = -1;
        if (nv < 0 && s && dp && core.lotBuilding[li] >= 0) nv = pickDeposit(core, slot, core.lotBuilding[li], dp.ideasMask(s.polity), dp.saharaGreen(), -1);
        core.lotDeposit[li] = nv;
        if (nv >= 0) core.depLot[nv] = li;
      }
    }
  }

  /** New occupant of a slot: reset the extras, area potentials, nearby deposits, starting farm. */
  function adopt(slot: number, s: EconSettlementView): void {
    boundId[slot] = s.id;
    core.producedCur.fill(0, slot * G, slot * G + G);
    core.consumedCur.fill(0, slot * G, slot * G + G);
    core.lotLoss.fill(0, slot * L, slot * L + L);
    core.income.fill(0, slot * S, slot * S + S);
    core.basketSat.fill(0, slot * 9, slot * 9 + 9);
    for (const k of ["instPts", "fe", "lealdade", "armazem", "comercio", "obraBonus", "lume"] as const) core[k][slot] = 0;
    core.months[slot] = 0;
    core.area.fill(0, slot * 7, slot * 7 + 7);
    if (opts.area) opts.area(s, core.area, slot * 7);
    else defaultArea(deps!, s, core.area, slot * 7);
    cacheDeposits(core, slot, s.lon, s.lat);
    // Starting farm (crown) for every town with fields (tribes too: stage 0 has 2 lots), if the lots are empty.
    const lo = slot * L;
    let any = false;
    for (let l = 0; l < L; l++) if (core.lotBuilding[lo + l] >= 0) any = true;
    if (!any && s.stage >= 0 && core.area[slot * 7] > 0) {
      const fb = BUILDINGS.findIndex((b) => b.key === "fazenda");
      if (fb >= 0) {
        core.lotBuilding[lo] = fb;
        core.lotLevel[lo] = 1;
        core.lotMethod[lo] = 0;
        core.lotOwner[lo] = LOT_OWNER_CROWN;
        core.lotBuild[lo] = 0;
      }
    }
    // Audit 2026-12-05 (GDD §6h.1): a far realm woken to full detail keeps the abstract works it
    // bought as real crown lots (basics and a temple / granary, no deposits; one lot stays free).
    const seed = realm && realm.worksSeed ? Math.floor(realm.worksSeed) : 0;
    if (seed > 0 && deps) seedWorks(slot, s, seed, deps);
  }
  const SEED_KEYS = ["lenhadores", "pedreira", "ferraria", "barreiro", "pastagem", "templo", "armazem", "olaria", "tecelaria", "moinho"].map((k) => BUILDINGS.findIndex((b) => b.key === k));
  function seedWorks(slot: number, s: EconSettlementView, seed: number, d: EconomyDeps): void {
    const T = coreTables();
    const lo = slot * L;
    const n = lotsFor(s.stage);
    const ideas = d.ideasMask(s.polity);
    const level = 1 + Math.floor(seed / 3);
    let left = seed;
    for (let k = 0; k < SEED_KEYS.length && left > 0; k++) {
      const b = SEED_KEYS[k];
      if (b < 0) continue;
      const def = BUILDINGS[b];
      if (s.stage < def.minStage || T.depositGoods[b] !== 0) continue;
      if (T.areaKey[b] >= 0 && core.area[slot * 7 + T.areaKey[b]] === 0) continue;
      if (methodsMask(b, ideas, ctx.silenced) === 0) continue;
      let free = -1;
      let freeN = 0;
      let has = false;
      for (let l = 0; l < n; l++) {
        const v = core.lotBuilding[lo + l];
        if (v === b) has = true;
        if (v < 0) {
          freeN++;
          if (free < 0) free = l;
        }
      }
      if (has || freeN < 2) continue;
      const lvl = Math.min(level, maxLevelAt(core, slot, b, -1));
      if (lvl < 1) continue;
      const li = lo + free;
      core.lotBuilding[li] = b;
      core.lotLevel[li] = lvl;
      core.lotDeposit[li] = -1;
      core.lotOwner[li] = LOT_OWNER_CROWN;
      core.lotProfit[li] = 0;
      core.lotLoss[li] = 0;
      core.lotBuild[li] = 0;
      const m = bestMethod(core, slot, b, -1, ideas, ctx.silenced, d.grid, s.cell);
      core.lotMethod[li] = m < 0 ? 0 : m;
      left--;
    }
  }

  /** The core holds this town's own extras in `slot` (adopt() ran for it). */
  function isBound(slot: number, s: EconSettlementView): boolean {
    return slot >= 0 && slot < boundId.length && boundId[slot] === s.id && (slot + 1) * 7 <= core.area.length;
  }
  const areaTmp = new Uint8Array(7);
  function areaView(slot: number, s: EconSettlementView | null, out: Uint8Array): void {
    if (s && !isBound(slot, s)) {
      out.fill(0, 0, 7);
      if (opts.area) opts.area(s, out, 0);
      else {
        const dp = deps ?? opts.getDeps();
        if (dp) defaultArea(dp, s, out, 0);
      }
      return;
    }
    if (slot < 0 || (slot + 1) * 7 > core.area.length) {
      out.fill(0, 0, 7);
      return;
    }
    for (let k = 0; k < 7; k++) out[k] = core.area[slot * 7 + k];
  }

  function prep(h: HostSlots, slot: number, s: EconSettlementView, r: HostRealm | null): boolean {
    deps = opts.getDeps();
    if (!deps) return false;
    ctx.deps = deps;
    ctx.silenced = opts.silenced ? opts.silenced() : false;
    realm = r;
    bind(h);
    if (boundId[slot] !== s.id) adopt(slot, s);
    return true;
  }

  return {
    settlementMonth(h, slot, s, r, day) {
      if (!prep(h, slot, s, r)) return;
      const go = slot * G;
      // Army draw (§8) before the baskets: this town's share of the realm's men.
      const armyK = r.armyPerKPop * (s.pop / 1000);
      if (armyK > 0 && opts.army)
        for (let i = 0; i < opts.army.length; i++) {
          const g = opts.army[i][0];
          const q = opts.army[i][1] * armyK;
          const v = core.stock[go + g];
          const got = q < v ? q : v > 0 ? v : 0;
          core.stock[go + g] = v - got;
          core.consumedCur[go + g] += got;
          r.armyNeed[i] += q;
          r.armyGot[i] += got;
          r.demCur[g] += q;
        }
      // M5 Orçamento por setor: this realm's construction / education levels.
      const lv = r.budgetLv;
      if (lv) {
        const c = lv[2] / 100;
        const e = lv[3] / 100;
        ctx.buildPace = buildPaceMul(c);
        ctx.obrasMul = obrasCostMul(c);
        ctx.eduRate = eduRateMul(e);
        ctx.eduTarget = eduTargetMul(e);
      } else ctx.buildPace = ctx.obrasMul = ctx.eduRate = ctx.eduTarget = 1;
      runSlotMonth(core, slot, s, ctx, day);
      // Realm accumulators (index.ts closes them in the realm's slot).
      for (let g = 0; g < G; g++) {
        r.prodCur[g] += core.produced[go + g];
        r.consCur[g] += core.consumed[go + g];
        r.stockCur[g] += core.stock[go + g];
      }
      for (let k = 0; k < S; k++) {
        const ppl = s.pop * core.strataShare[slot * S + k];
        r.strataPopCur[k] += ppl;
        r.solPopCur[k] += ppl * core.sol[slot * S + k];
      }
      r.instrCur += core.instrucao[slot] * s.pop;
      realm = null;
    },
    lotOrder(h, slot, o, _day, _source) {
      const d = opts.getDeps();
      if (!d) return "invalid";
      const s = d.settlement((o as { settlementId: number }).settlementId);
      if (!s) return "notYours";
      if (!prep(h, slot, s, null)) return "invalid";
      ctx.national = o.kind === "buildInLot" && o.national === true;
      try {
        return applyLotOrder(core, slot, o, ctx);
      } finally {
        ctx.national = false;
      }
    },
    codec: {
      version: 1,
      save(w: StateWriter) {
        // −(cap + 1) marks the 2026-12-03 area-potential rule (older saves recompute on load).
        w.i32(-core.cap - 1);
        w.array(boundId);
        w.array(core.producedCur);
        w.array(core.consumedCur);
        w.array(core.area);
        w.array(core.lotLoss);
        w.array(core.income);
        w.array(core.basketSat);
        for (const k of ["instPts", "fe", "lealdade", "armazem", "comercio", "obraBonus", "lume"] as const) w.array(core[k]);
        w.array(core.lastSlotDay);
        w.array(core.months);
        w.array(core.slotDeps);
        // Deposit block: −(n + 1) marks the keyed layout (good × 2^20 + cell per deposit), so a build
        // whose deposit list changed can map reserves and lot links by (good, cell) on load.
        const ndw = core.depReserve.length;
        w.i32(-ndw - 1);
        const keys = new Int32Array(ndw);
        for (let i = 0; i < ndw && i < core.deposits.length; i++) keys[i] = depKey(core.deposits[i]);
        w.array(keys);
        w.array(core.depReserve);
        w.array(core.depLot);
        w.i32(core.feiraBestSlot.length);
        w.array(core.feiraBestSlot);
        w.array(core.feiraBestSol);
        w.array(core.feiraBestDay);
      },
      load(r: StateReader) {
        const capRaw = r.i32();
        const cap = capRaw < 0 ? -capRaw - 1 : capRaw;
        recomputeArea = capRaw >= 0;
        const fresh = createCore(cap);
        for (const k of ["producedCur", "consumedCur", "area", "lotLoss", "income", "basketSat", "instPts", "fe", "lealdade", "armazem", "comercio", "obraBonus", "lume", "lastSlotDay", "months", "slotDeps"] as const)
          (core as unknown as Record<string, unknown>)[k] = fresh[k];
        core.cap = cap;
        boundId = new Int32Array(cap);
        r.arrayInto(boundId);
        r.arrayInto(core.producedCur);
        r.arrayInto(core.consumedCur);
        r.arrayInto(core.area);
        r.arrayInto(core.lotLoss);
        r.arrayInto(core.income);
        r.arrayInto(core.basketSat);
        for (const k of ["instPts", "fe", "lealdade", "armazem", "comercio", "obraBonus", "lume"] as const) r.arrayInto(core[k]);
        r.arrayInto(core.lastSlotDay);
        r.arrayInto(core.months);
        r.arrayInto(core.slotDeps);
        const ndRaw = r.i32();
        const nd = ndRaw < 0 ? -ndRaw - 1 : ndRaw;
        let keys: Int32Array | null = null;
        if (ndRaw < 0) {
          keys = new Int32Array(nd);
          r.arrayInto(keys);
        }
        const savedRes = new Float64Array(nd);
        const savedLot = new Int32Array(nd);
        r.arrayInto(savedRes);
        r.arrayInto(savedLot);
        const d = opts.deposits();
        let same = d.length === nd;
        if (same && keys) for (let i = 0; i < nd && same; i++) if (keys[i] !== depKey(d[i])) same = false;
        pendingRemap = null;
        recacheAll = true;
        if (nd === 0) {
          // Saved before the first bind (an early "Continuar"): stay unbound, exactly as saved —
          // the next bind fills the fresh reserves just as the uninterrupted game does.
          core.depReserve = new Float64Array(0);
          core.depLot = new Int32Array(0);
          attachedDeposits = null;
        } else if (same) {
          core.depReserve = savedRes;
          core.depLot = savedLot;
          attachedDeposits = d;
        } else {
          // Save from a build with another deposit list (e.g. 798 → 799): keep the fresh deposits,
          // carry reserves over by (good, cell) when the save has keys, relink lots on the next bind.
          core.depReserve = Float64Array.from(d, (x) => x.reserve);
          core.depLot = new Int32Array(d.length).fill(-1);
          const map = new Int32Array(nd).fill(-1);
          if (keys) {
            const byKey = new Map<number, number>();
            for (let i = 0; i < d.length; i++) if (!byKey.has(depKey(d[i]))) byKey.set(depKey(d[i]), i);
            for (let i = 0; i < nd; i++) {
              const j = byKey.get(keys[i]);
              if (j === undefined) continue;
              map[i] = j;
              if (d[j].reserve >= 0 && savedRes[i] >= 0) core.depReserve[j] = Math.min(d[j].reserve, savedRes[i]);
            }
          }
          pendingRemap = map;
          attachedDeposits = d;
        }
        core.deposits = d;
        const nf = r.i32();
        core.feiraBestSlot = new Int32Array(nf);
        core.feiraBestSol = new Float32Array(nf);
        core.feiraBestDay = new Int32Array(nf);
        r.arrayInto(core.feiraBestSlot);
        r.arrayInto(core.feiraBestSol);
        r.arrayInto(core.feiraBestDay);
      },
    },
    checksum() {
      let h = FNV_OFFSET;
      const n = core.cap; // host binds lazily; cap-length arrays are saved whole, so restore matches
      for (let i = 0; i < n; i++) h = fnvWord(h, boundId[i]);
      for (let i = 0; i < n * 7; i++) h = fnvWord(h, core.area[i]);
      for (let i = 0; i < n * L; i++) h = fnvWord(h, core.lotLoss[i]);
      for (let i = 0; i < n; i++) h = fnvWord(h, Math.round(core.instPts[i] * 4096) | 0);
      for (let i = 0; i < n; i++) h = fnvWord(h, core.months[i]);
      for (let i = 0; i < core.depReserve.length; i++) h = fnvWord(h, Math.round(core.depReserve[i]) | 0);
      return h >>> 0;
    },
    drainEvents() {
      if (events.length === 0) return EMPTY;
      const out = events.slice();
      events.length = 0;
      return out;
    },
    core: () => core,
    templeFe: (slot) => (slot >= 0 && slot < core.cap ? core.fe[slot] : 0),
    areaView,
    seedWorks(h, slot, s, r) {
      // Promotion to full detail: the realm's abstract works become crown lots in this town, once —
      // through adopt() when the slot is new to the core, directly when it was bound before.
      const wasBound = slot < boundId.length && boundId[slot] === s.id;
      if (!prep(h, slot, s, r)) return;
      const seed = r.worksSeed ? Math.floor(r.worksSeed) : 0;
      if (wasBound && seed > 0 && deps) seedWorks(slot, s, seed, deps);
      realm = null;
    },
    canStart(slot, s, b) {
      const d = opts.getDeps();
      if (!d || slot < 0 || b < 0 || b >= BUILDINGS.length) return false;
      const T = coreTables();
      const def = BUILDINGS[b];
      if (s.stage < def.minStage) return false;
      if (def.coastal && d.grid.coastKm[s.cell] > 15) return false;
      const ideas = d.ideasMask(s.polity);
      if (methodsMask(b, ideas, opts.silenced ? opts.silenced() : false) === 0) return false;
      // A town not adopted yet (founded this month): its land as it will be, not the slot's old bytes.
      if (!isBound(slot, s) && T.areaKey[b] >= 0) {
        areaView(slot, s, areaTmp);
        const v = areaTmp[T.areaKey[b]];
        return v > 0 && Math.min(def.maxLevel, MAX_BUILDING_LEVEL, Math.ceil((v / 255) * 5)) >= 1;
      }
      if ((slot + 1) * 7 > core.area.length) return false;
      let dep = -1;
      if (T.depositGoods[b] !== 0) {
        if (core.deposits.length === 0) return false;
        dep = pickDeposit(core, slot, b, ideas, d.saharaGreen(), -1, s.polity, d.cellOwner);
        if (dep < 0) return false;
      } else if (T.areaKey[b] >= 0 && core.area[slot * 7 + T.areaKey[b]] === 0) return false;
      return maxLevelAt(core, slot, b, dep) >= 1;
    },
    maxLevel(slot, b, dep) {
      if (slot < 0 || b < 0 || b >= BUILDINGS.length || (slot + 1) * 7 > core.area.length) return 0;
      if (dep >= core.deposits.length) return 0;
      return maxLevelAt(core, slot, b, dep);
    },
  };
}
const EMPTY: import("./types").EconEvent[] = [];

/** Fallback area potentials from the settlement cell alone (when econ-data's areaPotentials isn't wired). */
export function defaultArea(deps: EconomyDeps, s: EconSettlementView, out: Uint8Array, off: number): void {
  const g = deps.grid;
  const c = s.cell;
  const to255 = (v: number) => (v <= 0 ? 0 : v >= 1 ? 255 : Math.round(v * 255));
  const moist = g.moisture[c] / 255;
  const fert = g.fertility[c] ?? 0;
  const slope = g.slope[c] / 255;
  out[off] = to255(fert);
  out[off + 1] = to255(moist >= 0.2 && moist <= 0.6 ? 0.8 * (1 - slope) : 0.2);
  out[off + 2] = to255(g.tempC[c] >= 12 && g.tempC[c] <= 28 && moist >= 0.35 ? 0.7 : g.river[c] >= 3 ? 0.5 : 0);
  out[off + 3] = to255(g.coastKm[c] <= 15 ? 1 : g.river[c] / 12);
  out[off + 4] = to255(Math.max(moist > 0.45 ? moist : moist * 0.5, g.river[c] >= 3 ? 0.12 : 0));
  out[off + 5] = to255(Math.max(0.06, slope * 2));
  out[off + 6] = to255(g.river[c] >= 2 ? 0.8 : 0.1);
}

export { createCore, ensureFeira };
