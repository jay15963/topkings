/**
 * M4 econ-core — the three strata of a settlement (docs/M4-SPEC.md §4 "Camadas e padrão de vida"):
 * head tax, baskets (survival → comfort → luxury) bought with money income + subsistence in kind,
 * substitution (cheapest price/factor first), standard of living 0..10, growth / hunger / famine,
 * loyalty, instruction from schools, mobility between strata and migration inside a Feira.
 * Runs right after produceSlot for the same slot (reads SCR_PRICE / SCR_VACANCY). No allocation.
 */
import { GOOD, GOOD_COUNT, STRATA_COUNT, TAX_RELIEF_MUL, type EconSettlementView } from "./types";
import { STRATA } from "./catalog";
import { LABOR_SHARE, SCR_PRICE, SCR_TAXMUL, SCR_VACANCY, coreTables, ensureFeira, type EconCore, type EconCoreCtx } from "./production";

const G = GOOD_COUNT;
const S = STRATA_COUNT;

/** Instruction points → instruction share: target = instPts × INSTR_SCALE / (pop / 1000), cap 1. */
export const INSTR_SCALE = 100;
/** Base logistic growth per month that the SoL multiplier scales (society keeps its own growth). */
const BASE_GROWTH = 0.0005;
/** Share of savings a stratum may draw per month when its income cannot buy the survival basket. */
const SAVINGS_DRAW = 0.25;
/** Migration key of a realm without Feiras (market not wired): above any real Feira id. */
const MIG_REALM_BASE = 4096;

const SCR_SAT = new Float64Array(9);
const SCR_STRATUM_POP = new Float64Array(S);

/**
 * Fill one basket line for a stratum: `needQty` need units with ≤ `budget` moedas, cheapest good per
 * need unit first. `inKind` need units are already covered (subsistence food). Returns money spent;
 * LINE_FILLED gets the need units filled.
 */
let LINE_FILLED = 0;
function buyNeed(st: EconCore, slot: number, ctx: EconCoreCtx, need: number, needQty: number, budget: number): number {
  const T = coreTables();
  const go = slot * G;
  const feira = st.feira[slot];
  let left = needQty;
  let spent = 0;
  let used = 0;
  const a = T.needStart[need];
  const n = T.needEnd[need] - a;
  for (let pass = 0; pass < n && left > 1e-9 && budget - spent > 1e-9; pass++) {
    let bj = -1;
    let bp = Infinity;
    for (let j = 0; j < n; j++) {
      if ((used >>> j) & 1) continue;
      const p = SCR_PRICE[T.needGood[a + j]] / T.needFactor[a + j];
      if (p < bp) {
        bp = p;
        bj = j;
      }
    }
    if (bj < 0) break;
    used |= 1 << bj;
    const g = T.needGood[a + bj];
    const f = T.needFactor[a + bj];
    // Sales tax (positive per-good rate, GDD §6b): the buyer pays price × (1 + rate); the Tesouro books
    // it on the town's whole month of consumption (construction.ts settlementMonth), not here.
    const price = SCR_PRICE[g] * SCR_TAXMUL[g];
    let units = left / f;
    const afford = (budget - spent) / (price > 1e-6 ? price : 1e-6);
    if (units > afford) units = afford;
    if (units <= 0) continue;
    const got = ctx.market.take(slot, feira, g, units);
    if (got <= 0) continue;
    st.consumedCur[go + g] += got;
    spent += got * price;
    left -= got * f;
  }
  LINE_FILLED = needQty - (left > 0 ? left : 0);
  return spent;
}

/**
 * Monthly strata step for one slot. Needs st.income (wages + organic profit of this month, filled by
 * produceSlot) and SCR_PRICE. st.income stays as "last month" for the UI; produceSlot zeroes it at the
 * start of the next cycle.
 */
export function popsSlot(st: EconCore, slot: number, s: EconSettlementView, ctx: EconCoreCtx, day: number): void {
  const T = coreTables();
  const deps = ctx.deps;
  const fiscal = ctx.fiscal;
  const polity = s.polity;
  const so = slot * S;
  const go = slot * G;
  const grid = deps.grid;
  const pop = s.pop;
  if (pop <= 0) return;

  // Subsistence of idle camponeses: food in kind (no wage, no tax).
  const peasants = pop * st.strataShare[so];
  const idle = peasants * (1 - st.employed[so]);
  const fert = grid.fertility[s.cell] ?? 0;
  const campos = st.area[slot * 7] / 255;
  let foodInKind = (idle / 1000) * 6 * fert * (1 + 0.5 * campos);
  if (foodInKind > 0) {
    st.producedCur[go + GOOD.grao] += foodInKind;
    st.consumedCur[go + GOOD.grao] += foodInKind;
  }

  let survPop = 0;
  let solPop = 0;
  let expPop = 0;
  for (let k = 0; k < S; k++) {
    const sd = STRATA[k];
    const people = pop * st.strataShare[so + k];
    SCR_STRATUM_POP[k] = people;
    const kp = people / 1000;
    const income = st.income[so + k];
    // GDD §6f Alívio de imposto: the town pays only TAX_RELIEF_MUL of its head tax.
    const tax = income * fiscal.headTaxRate(polity, k) * (s.relief ? TAX_RELIEF_MUL : 1);
    if (income > 0) fiscal.noteBase?.(polity, "capitacao", k, income);
    if (tax > 0) fiscal.collect(polity, "capitacao", tax);
    const net = income - tax;
    const save = net * sd.saveRate;
    let budget = net - save;
    // Survival first; savings cover a shortfall.
    let sv = st.savings[so + k] + save;
    let spentTotal = 0;
    for (let t = 0; t < 3; t++) {
      const li = k * 3 + t;
      let needSum = 0;
      let fillSum = 0;
      for (let i = T.lineStart[li]; i < T.lineEnd[li]; i++) {
        const need = T.lineNeed[i];
        let q = T.lineQty[i] * kp;
        if (q <= 0) continue;
        needSum += q;
        let filled = 0;
        if (t === 0 && need === 0 && k === 0 && foodInKind > 0) {
          const f = foodInKind < q ? foodInKind : q;
          foodInKind -= f;
          filled += f;
          q -= f;
        }
        if (q > 0) {
          let money = budget - spentTotal;
          if (t === 0) money += sv * SAVINGS_DRAW;
          if (money > 0) {
            const spent = buyNeed(st, slot, ctx, need, q, money);
            spentTotal += spent;
            filled += LINE_FILLED;
          }
        }
        fillSum += filled;
      }
      SCR_SAT[k * 3 + t] = needSum > 0 ? fillSum / needSum : 1;
    }
    if (spentTotal > budget) {
      sv -= spentTotal - budget;
      budget = 0;
    } else budget -= spentTotal;
    // Unspent money is kept (half saved, half hoarded the same: both feed savings).
    sv += budget;
    st.savings[so + k] = sv > 0 ? sv : 0;
    for (let t = 0; t < 3; t++) st.basketSat[slot * 9 + k * 3 + t] = SCR_SAT[k * 3 + t];
    const target = 4 * SCR_SAT[k * 3] + 4 * SCR_SAT[k * 3 + 1] + 2 * SCR_SAT[k * 3 + 2];
    st.sol[so + k] += (target - st.sol[so + k]) * 0.3;
    survPop += SCR_SAT[k * 3] * people;
    solPop += st.sol[so + k] * people;
    expPop += sd.expectedSol * people;
    void save;
  }
  const surv = survPop / pop;
  const meanSol = solPop / pop;
  const meanExp = expPop / pop;

  // --- Growth / hunger / famine.
  if (surv < 0.6) deps.addPop(s.id, -(0.6 - surv) * 0.01 * pop);
  else if (s.cap > pop) deps.addPop(s.id, pop * BASE_GROWTH * (1 - pop / s.cap) * (0.4 + 0.12 * meanSol));
  if (surv < 0.4) {
    if (st.famine[slot] < 255) st.famine[slot]++;
    if (st.famine[slot] === 2) ctx.events.push({ type: "famine", polityId: polity, settlementId: s.id, day, lon: s.lon, lat: s.lat });
  } else st.famine[slot] = 0;

  // --- Loyalty: SoL vs expectation, institutions, heavy head tax (filed by cause for the revolt
  // tooltip, GDD §6f; a town under Alívio de imposto does not feel the heavy tax).
  let loy = (meanSol - meanExp) * 0.05 + st.lealdade[slot];
  if (loy < -1.5) loy = -1.5;
  else if (loy > 1) loy = 1;
  if (loy !== 0) deps.addLoyalty(s.id, loy, "sol");
  if (!s.relief) {
    const ht = fiscal.headTaxRate(polity, 0);
    const pain = ht >= 0.35 ? -0.3 : ht >= 0.2 ? -0.1 : 0;
    if (pain !== 0) deps.addLoyalty(s.id, pain, "tax");
  }

  // --- Instruction (schools).
  const pts = st.instPts[slot];
  let instr = st.instrucao[slot];
  if (pts > 0) {
    // M5: the education sector scales the schools' reach and how fast the town learns.
    let target = ((pts * INSTR_SCALE) / (pop / 1000)) * (ctx.eduTarget ?? 1);
    if (target > 1) target = 1;
    let rate = 0.05 * (ctx.eduRate ?? 1);
    if (rate > 0.2) rate = 0.2;
    instr += (target - instr) * rate;
  } else instr -= 0.002;
  st.instrucao[slot] = instr < 0 ? 0 : instr > 1 ? 1 : instr;

  // --- Mobility between strata (1 %/month toward vacancies; unemployment pushes down).
  const sh0 = st.strataShare[so];
  const sh1 = st.strataShare[so + 1];
  const sh2 = st.strataShare[so + 2];
  let d01 = 0;
  let d12 = 0;
  if (SCR_VACANCY[1] > 0 && st.sol[so] >= 3) d01 = Math.min(sh0 * 0.01, SCR_VACANCY[1] / LABOR_SHARE / pop);
  else if (st.employed[so + 1] < 0.8 && SCR_STRATUM_POP[1] > 0) d01 = -sh1 * 0.01;
  if (SCR_VACANCY[2] > 0 && st.instrucao[slot] >= 0.15) d12 = Math.min(sh1 * 0.01, SCR_VACANCY[2] / LABOR_SHARE / pop);
  else if (st.employed[so + 2] < 0.8 && SCR_STRATUM_POP[2] > 0) d12 = -sh2 * 0.01;
  // Keep a floor of artesãos/letrados so a town never loses its crafts entirely.
  let n0 = sh0 - d01;
  let n1 = sh1 + d01 - d12;
  let n2 = sh2 + d12;
  if (n1 < 0.03) n1 = 0.03;
  if (n2 < 0.005) n2 = 0.005;
  n0 = 1 - n1 - n2;
  if (n0 < 0.3) {
    n0 = 0.3;
    const r = 0.7 / (n1 + n2);
    n1 *= r;
    n2 *= r;
  }
  st.strataShare[so] = n0;
  st.strataShare[so + 1] = n1;
  st.strataShare[so + 2] = n2;

  // --- Migration inside the Feira toward the best SoL with room (no Feira yet: inside the realm,
  // keyed MIG_REALM_BASE + polity bucket; a bucket shared by two realms only loses moves — dest.polity).
  const f = st.feira[slot] > 0 ? st.feira[slot] : MIG_REALM_BASE + (polity & 1023);
  if (f > 0) {
    ensureFeira(st, f);
    const best = st.feiraBestSlot[f];
    const fresh = st.feiraBestDay[f] >= day - 30;
    if (fresh && best >= 0 && best !== slot && st.slotId[best] >= 0 && (st.feira[best] > 0 ? st.feira[best] : MIG_REALM_BASE + (st.polity[best] & 1023)) === f) {
      const gap = st.feiraBestSol[f] - meanSol - 1;
      if (gap > 0) {
        const dest = deps.settlement(st.slotId[best]);
        if (dest && dest.polity === polity && dest.cap > dest.pop) {
          let m = (pop * 0.005 * gap) / 10;
          if (m > dest.cap - dest.pop) m = dest.cap - dest.pop;
          if (m >= 1) {
            deps.addPop(s.id, -m);
            deps.addPop(dest.id, m);
          }
        }
      }
    }
    if (s.cap > pop * 1.02 && (!fresh || best < 0 || best === slot || meanSol > st.feiraBestSol[f])) {
      st.feiraBestSlot[f] = slot;
      st.feiraBestSol[f] = meanSol;
      st.feiraBestDay[f] = day;
    } else if (best === slot && s.cap <= pop * 1.02) st.feiraBestDay[f] = -1;
  }
}

/** Pop-weighted mean SoL of a slot (map mode Prosperidade). */
export function meanSolOf(st: EconCore, slot: number): number {
  const so = slot * S;
  return st.sol[so] * st.strataShare[so] + st.sol[so + 1] * st.strataShare[so + 1] + st.sol[so + 2] * st.strataShare[so + 2];
}
