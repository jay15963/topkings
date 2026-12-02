/**
 * M4 AI economy (docs/M4-SPEC.md §13, econ-integration). Runs inside the realm's monthly slot of the
 * economy (every realm but the player's; deterministic, so replays reproduce it without logging):
 *  - head tax keeps the Tesouro at ≥ 6 months of upkeep (raise when short, relax when rich and unhappy);
 *  - subsidises (−50 %) grão and armas at war when short, clears the subsidy in peace;
 *  - at most one treaty proposal a year: shortage of a survival/strategic good → the neighbouring
 *    realm at peace with the cheapest price for it (letter to the player when it is the player);
 *  - full-detail neighbours (tier ≥ 1) commission one crown building a year in the capital (shortage-led);
 *    their lot methods and private investment run in econ-core (construction.ts investSlot).
 */
import type { PolityId } from "../types";
import { GOOD, LOTS_BY_STAGE, MAX_LOTS, type GoodId } from "../economy/types";
import { defaultGoodRate, type EconomyDepsExt, type EconomyImpl, type EconRealm } from "../economy/index";

type EconRealmView = EconRealm;

const WANTED: readonly GoodId[] = [GOOD.grao, GOOD.sal, GOOD.armas, GOOD.cavalos, GOOD.estanho, GOOD.ferro, GOOD.tecidos];
const AT_WAR_SUBSIDY: readonly GoodId[] = [GOOD.grao, GOOD.armas];

export function installEconomyAi(econ: EconomyImpl, deps: EconomyDepsExt): void {
  const tick = (p: PolityId, day: number): void => {
    const r = econ.realmView(p);
    if (!r || r.pop <= 0) return;
    const treasury = deps.treasury(p);
    const upkeep = Math.max(1, deps.armyUpkeep ? deps.armyUpkeep(p) : 0) + r.pop / 1000 * 0.2;
    // 1. Head tax (one step per month).
    const lvl = r.stratumTax[0];
    if (treasury < 6 * upkeep && lvl < 3) {
      for (let c = 0 as 0 | 1 | 2; c < 3; c = (c + 1) as 0 | 1 | 2) econ.applyOrder({ kind: "setStratumTax", polityId: p, stratum: c, level: Math.min(3, r.stratumTax[c] + 1) }, day, "ai");
    } else if (treasury > 24 * upkeep && lvl > 1 && r.sol[0] < 4) {
      for (let c = 0 as 0 | 1 | 2; c < 3; c = (c + 1) as 0 | 1 | 2) econ.applyOrder({ kind: "setStratumTax", polityId: p, stratum: c, level: Math.max(1, r.stratumTax[c] - 1) }, day, "ai");
    }
    // 2. War subsidies.
    const atWar = r.armyPerKPop > 0.02;
    for (const g of AT_WAR_SUBSIDY) {
      const short = r.cons[g] + 0.1 > r.prod[g] * 1.05 || r.armySupply < 0.7;
      const want = atWar && short && treasury > 3 * upkeep ? -50 : defaultGoodRate(g);
      if (r.goodTax[g] !== want) econ.applyOrder({ kind: "setGoodTax", polityId: p, good: g, rate: want }, day, "ai");
    }
    // 3. Crown works (full-detail neighbours only, LOD §9): one building a year in the capital's first
    //    free lot when the Tesouro holds a year of upkeep. Shortages pick the building; econ-core's
    //    investSlot keeps choosing the methods of AI lots every month.
    const year = Math.floor(day / 360);
    //    A rich crown (≥ 48 months of upkeep) invests its surplus every third month (staggered by
    //    realm id, so a day pays for a third of the rich realms) instead of hoarding it; a very rich one
    //    (≥ 120 months) every month.
    if (r.tier >= 1) {
      const month = Math.floor(day / 30);
      if ((day % 360 < 30 && treasury > 12 * upkeep) || treasury > 120 * upkeep || (treasury > 48 * upkeep && p % 3 === month % 3)) crownBuild(p, r, day, atWar);
    }
    // 4. One treaty proposal a year when a wanted good is short.
    // Year of the last proposal lives in the realm ledger (saved by the economy codec).
    if (r.aiCooldown === year + 1 || !r.tier) return;
    let need = -1;
    for (const g of WANTED)
      if (r.dem[g] > 0.5 && r.stock[g] < r.dem[g] * 0.5 && r.price[g] > 1.15 * econ.realmPrice(0, g)) {
        need = g;
        break;
      }
    if (need < 0) return;
    const cap = deps.settlement(deps.capitalOf(p));
    if (!cap) return;
    let best = 0;
    let bestPrice = Infinity;
    // Cached candidate list (see loadCandidates); cheap filters first (distance), then war and
    // stock, which are read live.
    loadCandidates(day);
    for (let j = 0; j < candN; j++) {
      const q = candP[j];
      if (q === p) continue;
      const dx = candLon[j] - cap.lon;
      const dy = candLat[j] - cap.lat;
      if (dx * dx + dy * dy > 15 * 15) continue;
      if (deps.atWar(p, q)) continue;
      const t = econ.realmView(q);
      if (!t || t.stock[need] < 3) continue;
      const pr = t.price[need];
      if (pr < bestPrice || (pr === bestPrice && q < best)) {
        bestPrice = pr;
        best = q;
      }
    }
    if (!best) return;
    r.aiCooldown = year + 1;
    const qty = Math.max(1, Math.round(r.dem[need] * 0.3 * 10) / 10);
    econ.applyOrder({ kind: "proposeTreaty", polityId: p, targetId: best, terms: { good: need, qty, price: Math.round(bestPrice * 1.15 * 100) / 100, months: 24, direction: "receive" } }, day, "ai");
  };
  // Treaty partner candidates: each polity's first live economy slot (slot order) and its position.
  // Rebuilt only when the economy's slot table changes (slotsVersion), so the cache is a pure function
  // of saved state: identical after a checkpoint restore.
  let candVer = -1;
  let candN = 0;
  let candP = new Int32Array(256);
  let candLon = new Float64Array(256);
  let candLat = new Float64Array(256);
  let polStamp = new Int32Array(1024);
  let stamp = 0;
  function loadCandidates(_day: number): void {
    const ver = econ.slotsVersion();
    if (candVer === ver) return;
    candVer = ver;
    candN = 0;
    stamp++;
    const st = econ.state();
    for (let i = 0; i < st.n; i++) {
      const id = st.sid[i];
      if (id < 0) continue;
      const q = st.pol[i];
      if (q < 0) continue;
      if (q >= polStamp.length) {
        const ps = new Int32Array(Math.max(q + 1, polStamp.length * 2));
        ps.set(polStamp);
        polStamp = ps;
      }
      if (polStamp[q] === stamp) continue;
      const sv = deps.settlement(id);
      if (!sv) continue;
      polStamp[q] = stamp;
      if (candN >= candP.length) {
        const n2 = candP.length * 2;
        const a2 = new Int32Array(n2);
        a2.set(candP);
        candP = a2;
        const b2 = new Float64Array(n2);
        b2.set(candLon);
        candLon = b2;
        const c2 = new Float64Array(n2);
        c2.set(candLat);
        candLat = c2;
      }
      candP[candN] = q;
      candLon[candN] = sv.lon;
      candLat[candN] = sv.lat;
      candN++;
    }
  }
  const short = (r: EconRealmView, g: GoodId) => r.cons[g] + r.dem[g] * 0.2 > r.prod[g] * 1.05;
  const pick: string[] = [];
  function crownBuild(p: PolityId, r: EconRealmView, day: number, atWar: boolean): void {
    const capId = deps.capitalOf(p);
    const cap = deps.settlement(capId);
    if (!cap) return;
    const st = econ.state();
    const slot = capId >= 0 && capId < st.slotOf.length ? st.slotOf[capId] : -1;
    if (slot < 0) return;
    const lots = LOTS_BY_STAGE[Math.max(0, Math.min(4, cap.stage))];
    let lot = -1;
    for (let l = 0; l < lots; l++)
      if (st.lotBuilding[slot * MAX_LOTS + l] < 0) {
        lot = l;
        break;
      }
    if (lot < 0) return;
    pick.length = 0;
    if (short(r, GOOD.grao)) pick.push("fazenda", "pesqueiro");
    if (atWar && (short(r, GOOD.armas) || r.armySupply < 0.8)) pick.push("armeiro", "ferraria", "haras");
    if (short(r, GOOD.ferramentas)) pick.push("ferraria");
    if (short(r, GOOD.tecidos)) pick.push("tecelaria", "linhal", "pastagem");
    if (short(r, GOOD.ceramica)) pick.push("olaria", "barreiro");
    if (short(r, GOOD.pao)) pick.push("moinho");
    if (short(r, GOOD.madeira)) pick.push("lenhadores");
    if (short(r, GOOD.pedra)) pick.push("pedreira");
    if (short(r, GOOD.bronze) || short(r, GOOD.cobre) || short(r, GOOD.estanho)) pick.push("mina", "fundicao");
    if (short(r, GOOD.piche)) pick.push("carvoaria");
    if (short(r, GOOD.incenso)) pick.push("templo", "incensal");
    if (short(r, GOOD.papel)) pick.push("papelaria", "linhal");
    if (short(r, GOOD.joias)) pick.push("ourivesaria", "mina");
    if (short(r, GOOD.tinturas)) pick.push("corantes");
    if (short(r, GOOD.especiarias)) pick.push("especiaria");
    if (short(r, GOOD.seda)) pick.push("sericultura");
    // A balanced crown: food, materials, a forge, then a temple and the granary.
    pick.push("fazenda", "pastagem", "lenhadores", "pedreira", "ferraria", "mina", "templo", "armazem");
    for (const key of pick) if (econ.applyOrder({ kind: "buildInLot", polityId: p, settlementId: capId, lot, buildingKey: key }, day, "ai") === null) return;
  }
  econ.setAi(tick);
}
