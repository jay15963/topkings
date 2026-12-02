/**
 * M4 "O Mercado" — taxes, subsidies and the realm budget (docs/M4-SPEC.md §4 Impostos e subsídios).
 * Owner: econ-market. Per-realm typed arrays indexed by polity id (grown by doubling), no allocation
 * in the hot path. Money = Riqueza: every collection/payment goes through deps.addTreasury.
 *
 * Callers (econ-core / econ-integration / trade / treaties):
 *  - headTax(p, stratum, income)        → moedas taken from the stratum's monthly income
 *  - productionTax(p, profit)           → moedas taken from a building's positive profit
 *  - buyerSurcharge(p, good, value)     → extra the buyer pays on a sale of `value` (rate > 0)
 *  - producerSubsidy(p, good, value)    → moedas the Tesouro pays the producer (rate < 0, cut if broke)
 *  - tariff(importer, value)            → border tariff on imports (organic trade)
 *  - record(p, line, amount)            → other budget lines (terra, exercito, obras, corte, tratados)
 */
import type { PolityId, StateReader, StateWriter } from "../types";
import { fnvWord } from "../world/math";
import { ECON_CYCLE_DAYS, GOOD_COUNT, GOOD_TAX_MAX, GOOD_TAX_MIN, type BudgetView, type EconOrder, type TaxView } from "./types";
import type { MarketHost } from "./market";
import type { OrderRejectReason } from "../types";

const G = GOOD_COUNT;
/** Head tax share of the stratum's income per level 0..4 (Nenhum, Leve, Normal, Pesado, Extorsivo). */
export const HEAD_TAX_RATE: readonly number[] = [0, 0.05, 0.1, 0.2, 0.35];
export const HEAD_TAX_LABEL: readonly string[] = ["Nenhum", "Leve", "Normal", "Pesado", "Extorsivo"];
/** Loyalty per month at head-tax level ≥ 3. */
const HEAD_TAX_LOYALTY: readonly number[] = [0, 0, 0, -0.1, -0.3];

/** Budget lines (index order of BudgetView.income / expense). */
export const INCOME = { capitacao: 0, comercio: 1, producao: 2, bens: 3, tratados: 4, terra: 5 } as const;
export const EXPENSE = { subsidios: 0, exercito: 1, obras: 2, tratados: 3, corte: 4 } as const;
const NI = 6;
const NE = 5;
/** Monthly budget ring per realm (income total, expense total), 12 months. */
const RING = 12;

const DEFAULT_STRATUM = 2;
const DEFAULT_TARIFF = 10;
const DEFAULT_PRODUCTION = 10;

export function createFiscal(host: MarketHost) {
  let cap = 0;
  /** Realm has books (any record or order) — gates the monthly close. */
  let active = new Uint8Array(0);
  /** Per-good rate % −500..500 [p × G]. */
  let goodRate = new Int32Array(0);
  let stratumLvl = new Uint8Array(0); // [p × 3]
  let tariffPct = new Uint8Array(0);
  let prodPct = new Uint8Array(0);
  let incCur = new Float64Array(0); // [p × NI]
  let expCur = new Float64Array(0); // [p × NE]
  let incLast = new Float64Array(0);
  let expLast = new Float64Array(0);
  /** 0..1 share of subsidies the Tesouro can pay this month. */
  let subsidyFactor = new Float32Array(0);
  let ring = new Float32Array(0); // [p × RING × 2]
  let ringHead = new Uint8Array(0);
  let maxP = 0;

  function ensure(p: number): void {
    if (p < cap) {
      if (active[p] === 0) init(p);
      return;
    }
    let nc = Math.max(64, cap);
    while (nc <= p) nc *= 2;
    const grow = <T extends Uint8Array | Int32Array | Float32Array | Float64Array>(a: T, per: number): T => {
      const b = new (a.constructor as { new (n: number): T })(nc * per);
      b.set(a);
      return b;
    };
    active = grow(active, 1);
    goodRate = grow(goodRate, G);
    stratumLvl = grow(stratumLvl, 3);
    tariffPct = grow(tariffPct, 1);
    prodPct = grow(prodPct, 1);
    incCur = grow(incCur, NI);
    expCur = grow(expCur, NE);
    incLast = grow(incLast, NI);
    expLast = grow(expLast, NE);
    subsidyFactor = grow(subsidyFactor, 1);
    ring = grow(ring, RING * 2);
    ringHead = grow(ringHead, 1);
    cap = nc;
    init(p);
  }
  function init(p: number): void {
    active[p] = 1;
    stratumLvl[p * 3] = DEFAULT_STRATUM;
    stratumLvl[p * 3 + 1] = DEFAULT_STRATUM;
    stratumLvl[p * 3 + 2] = DEFAULT_STRATUM;
    tariffPct[p] = DEFAULT_TARIFF;
    prodPct[p] = DEFAULT_PRODUCTION;
    subsidyFactor[p] = 1;
    if (p > maxP) maxP = p;
  }

  function addInc(p: number, line: number, v: number): void {
    incCur[p * NI + line] += v;
  }
  function addExp(p: number, line: number, v: number): void {
    expCur[p * NE + line] += v;
  }

  /** Monthly close of a realm's books (its slot): last ← cur, ring sample, subsidy budget. */
  function closeMonth(p: number): void {
    let ti = 0;
    let te = 0;
    for (let i = 0; i < NI; i++) {
      incLast[p * NI + i] = incCur[p * NI + i];
      ti += incCur[p * NI + i];
      incCur[p * NI + i] = 0;
    }
    for (let i = 0; i < NE; i++) {
      expLast[p * NE + i] = expCur[p * NE + i];
      te += expCur[p * NE + i];
      expCur[p * NE + i] = 0;
    }
    const h = ringHead[p];
    ring[(p * RING + h) * 2] = ti;
    ring[(p * RING + h) * 2 + 1] = te;
    ringHead[p] = (h + 1) % RING;
    const t = host.deps.treasury(p);
    const sub = expLast[p * NE + EXPENSE.subsidios];
    subsidyFactor[p] = t <= 0 ? 0 : sub <= 0 ? 1 : Math.min(1, t / (sub * 1.2));
    // Heavy head taxes weigh on loyalty at the capital (spec: level ≥ 3 → −0.1/−0.3 per month).
    let lo = 0;
    for (let s = 0; s < 3; s++) lo += HEAD_TAX_LOYALTY[stratumLvl[p * 3 + s]];
    if (lo < 0) {
      const cap0 = host.deps.capitalOf(p);
      if (cap0 > 0) host.deps.addLoyalty(cap0, lo);
    }
  }

  const api = {
    ensure,
    /** Head tax on a stratum's monthly income (moedas). Collected into the Tesouro; returns the amount. */
    headTax(p: PolityId, stratum: number, income: number): number {
      if (p <= 0 || income <= 0) return 0;
      ensure(p);
      const v = HEAD_TAX_RATE[stratumLvl[p * 3 + stratum]] * income;
      if (v > 0) {
        host.deps.addTreasury(p, v);
        addInc(p, INCOME.capitacao, v);
      }
      return v;
    },
    /** Production tax on a building's positive monthly profit. Returns the amount collected. */
    productionTax(p: PolityId, profit: number): number {
      if (p <= 0 || profit <= 0) return 0;
      ensure(p);
      const v = (prodPct[p] / 100) * profit;
      host.deps.addTreasury(p, v);
      addInc(p, INCOME.producao, v);
      return v;
    },
    /** Rate % of a good in a realm (−500..500). */
    goodRate(p: PolityId, g: number): number {
      return p > 0 && p < cap ? goodRate[p * G + g] : 0;
    },
    /** Effective price multiplier for a buyer in the realm (1 + max(r,0)/100). */
    buyerMul(p: PolityId, g: number): number {
      const r = p > 0 && p < cap ? goodRate[p * G + g] : 0;
      return r > 0 ? 1 + r / 100 : 1;
    },
    /** Sale of `value` moedas of a good inside the realm with a positive rate: the buyer pays this extra to the Tesouro. */
    buyerSurcharge(p: PolityId, g: number, value: number): number {
      if (p <= 0 || p >= cap || value <= 0) return 0;
      const r = goodRate[p * G + g];
      if (r <= 0) return 0;
      const v = (r / 100) * value;
      host.deps.addTreasury(p, v);
      addInc(p, INCOME.bens, v);
      return v;
    },
    /** Sale of `value` moedas of a good with a negative rate: the Tesouro pays the producer (cut when broke). */
    producerSubsidy(p: PolityId, g: number, value: number): number {
      if (p <= 0 || p >= cap || value <= 0) return 0;
      const r = goodRate[p * G + g];
      if (r >= 0) return 0;
      const v = (-r / 100) * value * subsidyFactor[p];
      if (v <= 0) return 0;
      host.deps.addTreasury(p, -v);
      addExp(p, EXPENSE.subsidios, v);
      return v;
    },
    /** Border tariff paid to the importing realm on `value` moedas crossing it. */
    tariff(importer: PolityId, value: number): number {
      if (importer <= 0 || value <= 0) return 0;
      ensure(importer);
      const v = (tariffPct[importer] / 100) * value;
      host.deps.addTreasury(importer, v);
      addInc(importer, INCOME.comercio, v);
      return v;
    },
    tariffPct(p: PolityId): number {
      return p > 0 && p < cap && active[p] ? tariffPct[p] : DEFAULT_TARIFF;
    },
    /** Book any other line (no treasury move: the caller moved the money). kind: "in" | "out". */
    recordIncome(p: PolityId, line: keyof typeof INCOME, v: number): void {
      if (p <= 0) return;
      ensure(p);
      addInc(p, INCOME[line], v);
    },
    recordExpense(p: PolityId, line: keyof typeof EXPENSE, v: number): void {
      if (p <= 0) return;
      ensure(p);
      addExp(p, EXPENSE[line], v);
    },
    productionPct(p: PolityId): number {
      return p > 0 && p < cap && active[p] ? prodPct[p] : DEFAULT_PRODUCTION;
    },
    /** Share of the requested subsidies the Tesouro pays this month (0..1). */
    subsidyShare(p: PolityId): number {
      return p > 0 && p < cap && active[p] ? subsidyFactor[p] : 1;
    },
    stratumLevel(p: PolityId, s: number): number {
      return p > 0 && p < cap && active[p] ? stratumLvl[p * 3 + s] : DEFAULT_STRATUM;
    },
    /** Daily: close the books of realms on this slot (polity % 30). */
    daily(day: number): void {
      const slot = day % ECON_CYCLE_DAYS;
      for (let p = slot === 0 ? ECON_CYCLE_DAYS : slot; p <= maxP; p += ECON_CYCLE_DAYS) if (active[p]) closeMonth(p);
    },
    closeMonth,
    applyOrder(o: EconOrder): OrderRejectReason | null {
      if (o.polityId <= 0) return "invalid";
      switch (o.kind) {
        case "setGoodTax": {
          if (!(o.good >= 0 && o.good < G) || !Number.isFinite(o.rate)) return "invalid";
          ensure(o.polityId);
          const r = Math.round(o.rate);
          goodRate[o.polityId * G + o.good] = r < GOOD_TAX_MIN ? GOOD_TAX_MIN : r > GOOD_TAX_MAX ? GOOD_TAX_MAX : r;
          return null;
        }
        case "setStratumTax": {
          if (!(o.stratum >= 0 && o.stratum <= 2) || !(o.level >= 0 && o.level <= 4)) return "invalid";
          ensure(o.polityId);
          stratumLvl[o.polityId * 3 + o.stratum] = Math.round(o.level);
          return null;
        }
        case "setTradeTax": {
          if (!(o.tariff >= 0 && o.tariff <= 50) || !(o.production >= 0 && o.production <= 50)) return "invalid";
          ensure(o.polityId);
          tariffPct[o.polityId] = Math.round(o.tariff);
          prodPct[o.polityId] = Math.round(o.production);
          return null;
        }
        default:
          return "invalid";
      }
    },
    /** BudgetView of last month (pooled object). */
    budgetView(p: PolityId, out?: BudgetView): BudgetView {
      const v: BudgetView = out ?? {
        income: { capitacao: 0, comercio: 0, producao: 0, bens: 0, tratados: 0, terra: 0 },
        expense: { subsidios: 0, exercito: 0, obras: 0, tratados: 0, corte: 0 },
        treasury: 0,
        net: 0,
      };
      const ok = p > 0 && p < cap;
      const i = (k: number) => (ok ? incLast[p * NI + k] : 0);
      const e = (k: number) => (ok ? expLast[p * NE + k] : 0);
      v.income.capitacao = i(0);
      v.income.comercio = i(1);
      v.income.producao = i(2);
      v.income.bens = i(3);
      v.income.tratados = i(4);
      v.income.terra = i(5);
      v.expense.subsidios = e(0);
      v.expense.exercito = e(1);
      v.expense.obras = e(2);
      v.expense.tratados = e(3);
      v.expense.corte = e(4);
      let ti = 0;
      let te = 0;
      for (let k = 0; k < NI; k++) ti += i(k);
      for (let k = 0; k < NE; k++) te += e(k);
      v.treasury = p > 0 ? host.deps.treasury(p) : 0;
      v.net = ti - te;
      return v;
    },
    /** Total income / expense last month (history sampling). */
    lastTotals(p: PolityId): { income: number; expense: number } {
      let ti = 0;
      let te = 0;
      if (p > 0 && p < cap) {
        for (let k = 0; k < NI; k++) ti += incLast[p * NI + k];
        for (let k = 0; k < NE; k++) te += expLast[p * NE + k];
      }
      return { income: ti, expense: te };
    },
    /** Last 12 months of (income, expense), oldest first, into out (24 floats). */
    ring12(p: PolityId, out: Float32Array): Float32Array {
      out.fill(0);
      if (p <= 0 || p >= cap) return out;
      const h = ringHead[p];
      for (let k = 0; k < RING; k++) {
        const src = (p * RING + ((h + k) % RING)) * 2;
        out[k * 2] = ring[src];
        out[k * 2 + 1] = ring[src + 1];
      }
      return out;
    },
    taxView(p: PolityId, out?: TaxView): TaxView {
      const v: TaxView = out ?? { goodRate: new Int16Array(G), stratum: [DEFAULT_STRATUM, DEFAULT_STRATUM, DEFAULT_STRATUM], tariff: DEFAULT_TARIFF, production: DEFAULT_PRODUCTION, soldValue: new Float32Array(G), incentivePaid: 1 };
      const ok = p > 0 && p < cap && active[p] === 1;
      for (let g = 0; g < G; g++) v.goodRate[g] = ok ? goodRate[p * G + g] : 0;
      for (let s = 0; s < 3; s++) v.stratum[s] = ok ? stratumLvl[p * 3 + s] : DEFAULT_STRATUM;
      v.tariff = ok ? tariffPct[p] : DEFAULT_TARIFF;
      v.production = ok ? prodPct[p] : DEFAULT_PRODUCTION;
      return v;
    },
    checksum(h: number): number {
      h = fnvWord(h, maxP);
      for (let p = 1; p <= maxP && p < cap; p++) {
        if (!active[p]) continue;
        h = fnvWord(h, p);
        for (let g = 0; g < G; g++) if (goodRate[p * G + g] !== 0) h = fnvWord(h, (g << 16) ^ (goodRate[p * G + g] & 0xffff));
        h = fnvWord(h, stratumLvl[p * 3] | (stratumLvl[p * 3 + 1] << 8) | (stratumLvl[p * 3 + 2] << 16) | (tariffPct[p] << 24));
        for (let k = 0; k < NI; k++) h = fnvWord(h, Math.round(incCur[p * NI + k] * 10) | 0);
        for (let k = 0; k < NE; k++) h = fnvWord(h, Math.round(expCur[p * NE + k] * 10) | 0);
      }
      return h;
    },
    save(w: StateWriter): void {
      w.i32(maxP);
      const n = maxP + 1;
      w.array(active.slice(0, n));
      w.array(goodRate.slice(0, n * G));
      w.array(stratumLvl.slice(0, n * 3));
      w.array(tariffPct.slice(0, n));
      w.array(prodPct.slice(0, n));
      w.array(incCur.slice(0, n * NI));
      w.array(expCur.slice(0, n * NE));
      w.array(incLast.slice(0, n * NI));
      w.array(expLast.slice(0, n * NE));
      w.array(subsidyFactor.slice(0, n));
      w.array(ring.slice(0, n * RING * 2));
      w.array(ringHead.slice(0, n));
    },
    load(r: StateReader): void {
      const mp = r.i32();
      cap = 0;
      maxP = 0;
      active = new Uint8Array(0);
      goodRate = new Int32Array(0);
      stratumLvl = new Uint8Array(0);
      tariffPct = new Uint8Array(0);
      prodPct = new Uint8Array(0);
      incCur = new Float64Array(0);
      expCur = new Float64Array(0);
      incLast = new Float64Array(0);
      expLast = new Float64Array(0);
      subsidyFactor = new Float32Array(0);
      ring = new Float32Array(0);
      ringHead = new Uint8Array(0);
      ensure(mp);
      maxP = mp;
      const n = mp + 1;
      const rd = <T extends Uint8Array | Int32Array | Float32Array | Float64Array>(dst: T, len: number) => {
        const tmp = new (dst.constructor as { new (n: number): T })(len);
        r.arrayInto(tmp);
        dst.set(tmp);
      };
      rd(active, n);
      rd(goodRate, n * G);
      rd(stratumLvl, n * 3);
      rd(tariffPct, n);
      rd(prodPct, n);
      rd(incCur, n * NI);
      rd(expCur, n * NE);
      rd(incLast, n * NI);
      rd(expLast, n * NE);
      rd(subsidyFactor, n);
      rd(ring, n * RING * 2);
      rd(ringHead, n);
    },
  };
  return api;
}
export type Fiscal = ReturnType<typeof createFiscal>;
