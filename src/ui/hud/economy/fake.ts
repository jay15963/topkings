/**
 * `?econfake=1` (and the fallback while the sim sends no `economy` yet): a living fake EconSnapshot so
 * the Livro de Contas, the city card and the treaty letters can be built and judged before data flows.
 * UI-only (never in the sim), seeded so screenshots are stable. Orders are answered locally.
 */
import {
  GOOD_COUNT,
  HISTORY_MONTHS,
  LOTS_BY_STAGE,
  MAX_LOTS,
  type CityEconView,
  type EconHistory,
  type EconOrder,
  type EconSnapshot,
  type FeiraView,
  type LotView,
  type TreatyView,
} from "@/game/sim/economy/types";
import type { OrderRejectReason } from "@/game/sim/types";
import { BUILDINGS_UI, GOODS_UI } from "./meta";

function rng(seed: number) {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return ((s >>> 0) % 100000) / 100000;
  };
}

const CITY_NAMES = ["Varanda Alta", "Pedra-Funda", "Ribeira do Lume", "Areal", "Monte Calado"];
const FEIRA_NAMES = ["Feira de Varanda Alta", "Feira de Ribeira do Lume", "Feira de Quorassa"];

/** Base monthly production / consumption profile of a modest realm (units). */
const PROFILE_P = [520, 90, 70, 60, 18, 210, 80, 60, 40, 30, 14, 2, 8, 2, 4, 20, 6, 22, 9, 8, 30, 34, 120, 40, 6, 2, 0.6, 2, 1, 1];
const PROFILE_C = [480, 95, 60, 64, 22, 190, 70, 58, 42, 32, 12, 3, 9, 1.6, 5, 18, 7, 20, 12, 7, 33, 30, 118, 44, 7, 2.6, 0.9, 1.8, 1.4, 1.5];

export class FakeEcon {
  private month = 0;
  private r = rng(0x5eed);
  private treasury = 4200;
  private tax = new Int16Array(GOOD_COUNT);
  private stratumTax: [number, number, number] = [2, 2, 1];
  private tariff = 10;
  private production = 5;
  private hist: EconHistory;
  private cities: CityEconView[] = [];
  private feiras: FeiraView[] = [];
  private treaties: TreatyView[] = [];
  private unlocked: { building: number; method: number }[] = [];
  private nextTreaty = 3;

  constructor() {
    const n = HISTORY_MONTHS;
    this.hist = {
      n: 0,
      day: new Int32Array(n),
      treasury: new Float32Array(n),
      income: new Float32Array(n),
      expense: new Float32Array(n),
      strataPop: new Float32Array(n * 3),
      sol: new Float32Array(n * 3),
      instrucao: new Float32Array(n),
      armySupply: new Float32Array(n),
      price: new Float32Array(n * GOOD_COUNT),
      produced: new Float32Array(n * GOOD_COUNT),
      consumed: new Float32Array(n * GOOD_COUNT),
      stock: new Float32Array(n * GOOD_COUNT),
    };
    this.tax[0] = -20;
    this.tax[25] = 60;
    this.tax[28] = 120;
    this.buildCities();
    this.buildFeiras();
    this.treaties = [
      this.treaty(1, 12, "Quorassa", "send", 0, 60, 1.2, 24, "active"),
      this.treaty(2, 12, "Quorassa", "receive", 12, 4, 13, 36, "active"),
    ];
    // Ten years of history at once.
    for (let i = 0; i < HISTORY_MONTHS; i++) this.step();
  }

  private treaty(id: number, other: number, otherName: string, dir: "send" | "receive", good: number, qty: number, price: number, months: number, state: TreatyView["state"]): TreatyView {
    return {
      id,
      fromId: 1,
      fromName: "Reino de Varanda",
      toId: other,
      toName: otherName,
      terms: { good, qty, price, months, direction: dir },
      state,
      startDay: 0,
      monthsDone: 4,
      lastShipped: qty,
      awaitingPlayer: false,
      expiresDay: months * 30,
    };
  }

  private buildCities(): void {
    const r = this.r;
    const plan: [number, number, number][][] = [
      [[0, 3, 1], [22, 2, 1], [17, 2, 2], [20, 1, 1], [26, 1, 1], [27, 2, 1], [29, 1, 1], [5, 2, 1], [-1, 0, 0]],
      [[0, 2, 0], [6, 2, 1], [8, 1, 0], [18, 1, 1], [-1, 0, 0], [-1, 0, 0]],
      [[3, 2, 0], [2, 1, 1], [21, 2, 1], [23, 1, 1], [30, 1, 0], [28, 1, 0], [-1, 0, 0], [-1, 0, 0], [-1, 0, 0]],
      [[0, 1, 0], [7, 1, 0], [-1, 0, 0], [-1, 0, 0]],
    ];
    const stages = [4, 2, 3, 1];
    this.cities = plan.map((lots, i) => {
      const lotsMax = LOTS_BY_STAGE[stages[i]];
      const lv: LotView[] = [];
      for (let l = 0; l < lotsMax; l++) {
        const p = lots[l] ?? [-1, 0, 0];
        const b = p[0];
        const bm = b >= 0 ? BUILDINGS_UI[b] : null;
        lv.push({
          lot: l,
          building: b,
          level: p[1],
          method: p[2],
          depositId: b === 8 ? 17 : -1,
          staff: b >= 0 ? 0.6 + 0.4 * r() : 0,
          eff: b >= 0 ? 0.7 + 0.6 * r() : 0,
          profit: b >= 0 ? (r() - 0.25) * 60 : 0,
          progress: i === 0 && l === 7 ? 0.45 : 1,
          owner: (l % 4 === 3 ? 1 : 0) as 0 | 1 | 2,
          methodsMask: bm ? (1 << Math.min(bm.methods.length, 3)) - 1 : 0,
        });
      }
      const stock = new Float32Array(GOOD_COUNT);
      const produced = new Float32Array(GOOD_COUNT);
      const consumed = new Float32Array(GOOD_COUNT);
      const w = [0.46, 0.18, 0.24, 0.12][i];
      for (let g = 0; g < GOOD_COUNT; g++) {
        produced[g] = PROFILE_P[g] * w * (0.6 + 0.8 * r());
        consumed[g] = PROFILE_C[g] * w * (0.6 + 0.8 * r());
        stock[g] = (produced[g] + 5) * (1 + 4 * r());
      }
      const pop = [38000, 9000, 17000, 3200][i];
      return {
        settlementId: 100 + i,
        name: CITY_NAMES[i],
        feira: i === 2 ? 2 : 1,
        lots: lv,
        lotsMax,
        stock,
        produced,
        consumed,
        strataPop: [pop * 0.72, pop * 0.2, pop * 0.08],
        sol: [4.2 + r(), 5.6 + r(), 6.8 + r()],
        wage: [3.1, 6.4, 11.8],
        employed: [0.92, 0.85, 0.7],
        instrucao: [0.34, 0.12, 0.21, 0.05][i],
        obraCap: [180, 60, 110, 30][i],
        area: [0.7, 0.4, 0.2, 0.3, 0.5, 0.35, 0.6].map((v) => Math.min(1, v * (0.6 + 0.8 * r()))),
        deposits: i === 1 ? [17, 18] : [],
      } as CityEconView;
    });
  }

  private buildFeiras(): void {
    const r = this.r;
    this.feiras = FEIRA_NAMES.map((name, i) => {
      const price = new Float32Array(GOOD_COUNT);
      const supply = new Float32Array(GOOD_COUNT);
      const demand = new Float32Array(GOOD_COUNT);
      for (let g = 0; g < GOOD_COUNT; g++) {
        supply[g] = PROFILE_P[g] * (0.5 + r());
        demand[g] = PROFILE_C[g] * (0.5 + r());
        price[g] = GOODS_UI[g].basePrice * Math.min(5, Math.max(0.2, Math.pow(demand[g] / Math.max(0.1, supply[g]), 0.75)));
      }
      return { id: i + 1, name, hubSettlementId: 100 + i, lon: 30 + i * 4, lat: 35 - i, polityId: i < 2 ? 1 : 12, members: [7, 4, 9][i], color: [0xe0b23c, 0x5fa8c9, 0xa04040][i], price, supply, demand };
    });
  }

  /** One fake economic month. */
  step(): void {
    const r = this.r;
    this.month++;
    const season = Math.sin((this.month / 12) * Math.PI * 2);
    for (const f of this.feiras)
      for (let g = 0; g < GOOD_COUNT; g++) {
        f.supply[g] = Math.max(0.1, f.supply[g] * (0.94 + 0.12 * r()) + (g < 4 ? season * PROFILE_P[g] * 0.04 : 0));
        f.demand[g] = Math.max(0.1, f.demand[g] * (0.95 + 0.1 * r()));
        f.price[g] = GOODS_UI[g].basePrice * Math.min(5, Math.max(0.2, Math.pow(f.demand[g] / f.supply[g], 0.75)));
      }
    for (const c of this.cities) {
      for (let g = 0; g < GOOD_COUNT; g++) {
        c.produced[g] *= 0.97 + 0.07 * r();
        c.consumed[g] *= 0.97 + 0.065 * r();
        c.stock[g] = Math.max(0, c.stock[g] + (c.produced[g] - c.consumed[g]) * 0.3);
      }
      for (const l of c.lots) if (l.progress < 1) l.progress = Math.min(1, l.progress + 0.08);
      c.sol = c.sol.map((v) => Math.max(0, Math.min(10, v + (r() - 0.48) * 0.3))) as [number, number, number];
      c.instrucao = Math.min(1, c.instrucao + 0.002 * (c.lots.some((l) => l.building === 26) ? 1 : 0));
      c.strataPop = c.strataPop.map((p) => p * (1.0015 + (r() - 0.5) * 0.002)) as [number, number, number];
    }
    const b = this.budgetRaw();
    this.treasury += b.net;
    const h = this.hist;
    const n = HISTORY_MONTHS;
    if (h.n === n) {
      // Shift one month left (the sim keeps a ring; the snapshot is oldest-first).
      h.day.copyWithin(0, 1);
      for (const k of ["treasury", "income", "expense", "instrucao", "armySupply"] as const) h[k].copyWithin(0, 1);
      h.strataPop.copyWithin(0, 3);
      h.sol.copyWithin(0, 3);
      for (const k of ["price", "produced", "consumed", "stock"] as const) h[k].copyWithin(0, GOOD_COUNT);
    } else h.n++;
    const i = h.n - 1;
    const tot = this.totals();
    h.day[i] = this.month * 30;
    h.treasury[i] = this.treasury;
    h.income[i] = b.inc;
    h.expense[i] = b.exp;
    const sp = this.strata();
    for (let s = 0; s < 3; s++) {
      h.strataPop[i * 3 + s] = sp.pop[s];
      h.sol[i * 3 + s] = sp.sol[s];
    }
    h.instrucao[i] = sp.instr;
    h.armySupply[i] = 0.62 + 0.2 * Math.sin(this.month / 9);
    for (let g = 0; g < GOOD_COUNT; g++) {
      h.price[i * GOOD_COUNT + g] = this.feiras[0].price[g];
      h.produced[i * GOOD_COUNT + g] = tot.produced[g];
      h.consumed[i * GOOD_COUNT + g] = tot.consumed[g];
      h.stock[i * GOOD_COUNT + g] = tot.stock[g];
    }
    // A letter from the AI now and then.
    if (this.month > HISTORY_MONTHS && this.month % 5 === 0 && !this.treaties.some((t) => t.awaitingPlayer)) {
      const g = [4, 12, 26, 29, 14][this.month % 5];
      this.treaties.push({
        ...this.treaty(this.nextTreaty++, 12, "Quorassa", "receive", g, 3 + Math.round(r() * 8), Math.round(GOODS_UI[g].basePrice * (0.9 + 0.4 * r()) * 10) / 10, 24, "proposed"),
        fromId: 12,
        fromName: "Liga de Quorassa",
        toId: 1,
        toName: "Reino de Varanda",
        awaitingPlayer: true,
        monthsDone: 0,
      });
    }
    if (this.month === HISTORY_MONTHS + 3) this.unlocked.push({ building: 0, method: 2 });
  }

  private totals() {
    const stock = new Float32Array(GOOD_COUNT);
    const produced = new Float32Array(GOOD_COUNT);
    const consumed = new Float32Array(GOOD_COUNT);
    for (const c of this.cities)
      for (let g = 0; g < GOOD_COUNT; g++) {
        stock[g] += c.stock[g];
        produced[g] += c.produced[g];
        consumed[g] += c.consumed[g];
      }
    return { stock, produced, consumed };
  }

  private strata() {
    const pop: [number, number, number] = [0, 0, 0];
    const sol: [number, number, number] = [0, 0, 0];
    let instr = 0;
    let all = 0;
    for (const c of this.cities)
      for (let s = 0; s < 3; s++) {
        pop[s] += c.strataPop[s];
        sol[s] += c.sol[s] * c.strataPop[s];
        instr += c.instrucao * c.strataPop[s];
        all += c.strataPop[s];
      }
    for (let s = 0; s < 3; s++) sol[s] /= Math.max(1, pop[s]);
    return { pop, sol, instr: instr / Math.max(1, all) };
  }

  private budgetRaw() {
    const sp = this.strata();
    const lvl = [0, 0.5, 1, 1.6, 2.4];
    const capitacao = (sp.pop[0] * 0.004 * lvl[this.stratumTax[0]] + sp.pop[1] * 0.012 * lvl[this.stratumTax[1]] + sp.pop[2] * 0.03 * lvl[this.stratumTax[2]]) * (0.95 + 0.1 * this.r());
    const tot = this.totals();
    let bens = 0;
    let subsidios = 0;
    for (let g = 0; g < GOOD_COUNT; g++) {
      const v = tot.produced[g] * GOODS_UI[g].basePrice * 0.25 * (this.tax[g] / 100);
      if (v >= 0) bens += v;
      else subsidios -= v;
    }
    const comercio = 40 * (this.tariff / 10);
    const producao = 30 * (this.production / 5);
    const income = { capitacao, comercio, producao, bens, tratados: 72, terra: 140 };
    const expense = { subsidios, exercito: 260 + 30 * Math.sin(this.month / 7), obras: 90, tratados: 52, corte: 110 };
    const inc = Object.values(income).reduce((a, b) => a + b, 0);
    const exp = Object.values(expense).reduce((a, b) => a + b, 0);
    return { income, expense, inc, exp, net: inc - exp };
  }

  snapshot(): EconSnapshot {
    const tot = this.totals();
    const sp = this.strata();
    const b = this.budgetRaw();
    const unlocked = this.unlocked;
    this.unlocked = [];
    return {
      polityId: 1,
      month: this.month,
      treasury: this.treasury,
      budget: { income: b.income, expense: b.expense, treasury: this.treasury, net: b.net },
      taxes: { goodRate: this.tax.slice(), stratum: [...this.stratumTax] as [number, number, number], tariff: this.tariff, production: this.production, soldValue: tot.consumed.map((c, g) => c * GOODS_UI[g].basePrice), incentivePaid: 1 },
      stock: tot.stock,
      produced: tot.produced,
      consumed: tot.consumed,
      strataPop: sp.pop,
      sol: sp.sol,
      instrucao: sp.instr,
      armySupply: 0.62 + 0.2 * Math.sin(this.month / 9),
      feiras: this.feiras,
      cities: this.cities.map((c) => ({ ...c, lots: c.lots.map((l) => ({ ...l })) })),
      deposits: [
        { id: 17, good: 10, lon: 31, lat: 36, richness: 1.4, left: 0.72, exploited: true, exhausted: false },
        { id: 18, good: 12, lon: 32, lat: 37, richness: 0.9, left: 1, exploited: false, exhausted: false },
      ],
      flows: [],
      treaties: this.treaties.map((t) => ({ ...t })),
      history: this.hist,
      map: null,
      unlocked,
      msPerDay: 0.041,
    };
  }

  apply(o: EconOrder): OrderRejectReason | null {
    switch (o.kind) {
      case "setGoodTax":
        this.tax[o.good] = Math.max(-500, Math.min(500, Math.round(o.rate)));
        return null;
      case "setStratumTax":
        this.stratumTax[o.stratum] = o.level;
        return null;
      case "setTradeTax":
        this.tariff = o.tariff;
        this.production = o.production;
        return null;
      case "buildInLot":
      case "demolish":
      case "setMethod": {
        const c = this.cities.find((x) => x.settlementId === o.settlementId);
        const l = c?.lots[o.lot];
        if (!c || !l || o.lot >= MAX_LOTS) return "noLot";
        if (o.kind === "demolish") Object.assign(l, { building: -1, level: 0, method: 0, staff: 0, eff: 0, profit: 0, progress: 1, methodsMask: 0 });
        else if (o.kind === "setMethod") {
          if (!(l.methodsMask & (1 << o.method))) return "methodLocked";
          l.method = o.method;
        } else {
          const b = BUILDINGS_UI.findIndex((x) => x.key === o.buildingKey);
          if (b < 0) return "invalid";
          if (l.building === b) l.level = Math.min(5, l.level + 1);
          else Object.assign(l, { building: b, level: 1, method: 0, staff: 0, eff: 0, profit: 0, methodsMask: (1 << Math.min(BUILDINGS_UI[b].methods.length, 2)) - 1 });
          l.progress = 0.05;
          this.treasury -= 120;
        }
        return null;
      }
      case "proposeTreaty":
        this.treaties.push({ ...this.treaty(this.nextTreaty++, o.targetId, "Liga de Quorassa", o.terms.direction, o.terms.good, o.terms.qty, o.terms.price, o.terms.months, "active"), monthsDone: 0 });
        return null;
      case "answerTreaty": {
        const t = this.treaties.find((x) => x.id === o.treatyId);
        if (!t) return "noTreaty";
        t.awaitingPlayer = false;
        t.state = o.accept ? "active" : "refused";
        return null;
      }
      case "cancelTreaty": {
        const t = this.treaties.find((x) => x.id === o.treatyId);
        if (!t) return "noTreaty";
        t.state = "cancelled";
        return null;
      }
      case "fundTreasury":
        this.treasury -= o.amount;
        return null;
      default:
        return null;
    }
  }
}
