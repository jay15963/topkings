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
import { AREA_POTENTIAL, GOOD, LOTS_BY_STAGE, MAX_LOTS, type GoodId, type TreatyTerms } from "../economy/types";
import { BUILDINGS } from "../economy/catalog";
import { IDEAS } from "../ideas/catalog";
import { defaultGoodRate, type EconomyDepsExt, type EconomyImpl, type EconRealm } from "../economy/index";

type EconRealmView = EconRealm;

const WANTED: readonly GoodId[] = [GOOD.grao, GOOD.sal, GOOD.armas, GOOD.cavalos, GOOD.estanho, GOOD.ferro, GOOD.tecidos];
const AT_WAR_SUBSIDY: readonly GoodId[] = [GOOD.grao, GOOD.armas];
/** M5: build orders an AI realm may send per month (capital + one other town). */
const AI_BUILD_ORDERS_PER_MONTH = 3;
/** Far (tier-0) realms look for a trade treaty every this many years. */
const TIER0_TREATY_YEARS = 3;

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
      ordersLeft = AI_BUILD_ORDERS_PER_MONTH;
      // A capital still missing a basic (forge, wood, stone, clay) with a free lot builds it the same
      // month: level 1 is labour and a little Riqueza only (GDD §6c 2026-12-03).
      const capId = deps.capitalOf(p);
      const capSlot = slotOfSid(capId);
      if ((day % 360 < 30 && treasury > 12 * upkeep) || treasury > 120 * upkeep || (treasury > 48 * upkeep && p % 3 === month % 3) || (treasury > 2 * upkeep && wantsBasics(capSlot)))
        townBuild(p, r, capId, day, atWar);
      // M5 (audit 2026-12-03): the other towns build too, one a month in rotation (slot order), so a
      // non-capital town gets its own wood and stone. Same priorities; never more than
      // AI_BUILD_ORDERS_PER_MONTH orders a month per realm. Same-Feira goods come free (construction.ts).
      // Audit 2026-12-05: once the realm knows the Galé, its main coastal port gets an Estaleiro (one per
      // realm, yearly check) so the navy AI can build warships there.
      if (day % 360 < 30 && galeBit >= 0 && ((deps.ideasMask(p) >>> galeBit) & 1) === 1 && treasury > 12 * upkeep + econ.buildMoney("estaleiro", 1)) {
        const port = mainPort(p, capId);
        if (port >= 0) {
          const res = econ.orderEstaleiro(p, port, day);
          if (res !== null) econ.stats.aiRefusedBy[`${res}:estaleiro`] = (econ.stats.aiRefusedBy[`${res}:estaleiro`] ?? 0) + 1;
        }
      }
      if (ordersLeft > 0 && deps.treasury(p) > 6 * upkeep) {
        const st = econ.state();
        let n = 0;
        for (let i = 0; i < st.n; i++) if (st.sid[i] >= 0 && st.pol[i] === p && st.sid[i] !== capId) n++;
        if (n > 0) {
          let k = (month + p) % n;
          for (let i = 0; i < st.n; i++) {
            if (st.sid[i] < 0 || st.pol[i] !== p || st.sid[i] === capId) continue;
            if (k-- === 0) {
              townBuild(p, r, st.sid[i], day, atWar);
              break;
            }
          }
        }
      }
    }
    // 4. One treaty proposal a year when a wanted good is short.
    // Year of the last proposal lives in the realm ledger (saved by the economy codec).
    // Far (tier-0) realms trade by treaty too (audit 2026-12-05), one look every TIER0_TREATY_YEARS
    // (staggered by id; their books close once a year).
    if (r.aiCooldown === year + 1 || (!r.tier && (year + p) % TIER0_TREATY_YEARS !== 0)) return;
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
      // Far realms' new treaty look stays AI-to-AI: no letters to the player from realms out of play.
      if (!r.tier && q === deps.playerPolity()) continue;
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
    // M5 Teia (spec §6): receive at its own Feira with the least of the good; ship from the partner's
    // Feira with the most to spare (cluster realms: their Feira). Absent = capital Feira.
    const terms: TreatyTerms = { good: need, qty, price: Math.round(bestPrice * 1.15 * 100) / 100, months: 24, direction: "receive" };
    let fi = 0;
    let fiStock = Infinity;
    for (const f of econ.feirasOf(p)) {
      const v = econ.feiraSurplus(f, p, need);
      if (v < fiStock) {
        fiStock = v;
        fi = f;
      }
    }
    if (fi > 0) terms.importFeira = econ.feiraSeat(fi);
    let fe = 0;
    let feSur = -1;
    const theirs = econ.feirasOf(best);
    if (theirs.length === 0 && econ.feiraOf(best) > 0) theirs.push(econ.feiraOf(best));
    for (const f of theirs) {
      const v = econ.feiraSurplus(f, best, need);
      if (v > feSur) {
        feSur = v;
        fe = f;
      }
    }
    if (fe > 0) terms.exportFeira = econ.feiraSeat(fe);
    econ.applyOrder({ kind: "proposeTreaty", polityId: p, targetId: best, terms }, day, "ai");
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
  const want = (...ks: string[]): void => {
    for (const k of ks) if (pick.indexOf(k) < 0) pick.push(k);
  };
  const BASICS = ["lenhadores", "pedreira", "ferraria", "barreiro"];
  const BASIC_IDS = BASICS.map((k) => BUILDINGS.findIndex((d) => d.key === k));
  const BUILDING_ID = new Map<string, number>(BUILDINGS.map((d, i) => [d.key, i]));
  /** Build orders the realm may still send this month (refused ones count too). */
  let ordersLeft = 0;
  const galeBit = IDEAS.findIndex((d) => d.key === "gale");
  const ESTALEIRO = BUILDING_ID.get("estaleiro") ?? -1;
  const IS_INST = BUILDINGS.map((d) => d.kind === "instituicao");
  /**
   * The realm's main coastal port for an Estaleiro: −1 when one already stands / is being built in any
   * of its towns, else the capital when it is a Vila+ on the coast with a free lot, else its largest
   * coastal Vila+ with a free lot.
   */
  function mainPort(p: PolityId, capId: number): number {
    const st = econ.state();
    const coast = deps.grid.coastKm;
    let best = -1;
    let bestPop = -1;
    for (let i = 0; i < st.n; i++) {
      if (st.sid[i] < 0 || st.pol[i] !== p) continue;
      for (let l = 0; l < MAX_LOTS; l++) if (st.lotBuilding[i * MAX_LOTS + l] === ESTALEIRO) return -1;
      const s = deps.settlement(st.sid[i]);
      if (!s || s.stage < 2 || coast[s.cell] > 15) continue;
      const lots = LOTS_BY_STAGE[Math.max(0, Math.min(4, s.stage))];
      let free = false;
      for (let l = 0; l < lots; l++) if (st.lotBuilding[i * MAX_LOTS + l] < 0) free = true;
      if (!free) continue;
      const pop = s.id === capId ? Infinity : s.pop;
      if (pop > bestPop || (pop === bestPop && s.id < best)) {
        bestPop = pop;
        best = s.id;
      }
    }
    return best;
  }
  function realmHasYard(p: PolityId): boolean {
    const st = econ.state();
    for (let i = 0; i < st.n; i++) {
      if (st.sid[i] < 0 || st.pol[i] !== p) continue;
      for (let l = 0; l < MAX_LOTS; l++) if (st.lotBuilding[i * MAX_LOTS + l] === ESTALEIRO) return true;
    }
    return false;
  }
  /** The town is the seat of one of the realm's own Feiras. */
  function feiraSeatOf(p: PolityId, sid: number): boolean {
    for (const f of econ.feirasOf(p)) if (econ.feiraSeat(f) === sid) return true;
    return false;
  }
  function slotOfSid(id: number): number {
    const st = econ.state();
    return id >= 0 && id < st.slotOf.length ? st.slotOf[id] : -1;
  }
  /** Town (by slot) has a free lot and lacks a basic its land allows (area potential > 0; ferraria always). */
  function wantsBasics(slot: number): boolean {
    if (slot < 0) return false;
    const st = econ.state();
    const s = deps.settlement(st.sid[slot]);
    if (!s) return false;
    const lots = LOTS_BY_STAGE[Math.max(0, Math.min(4, s.stage))];
    const lo = slot * MAX_LOTS;
    let free = false;
    for (let l = 0; l < lots; l++) if (st.lotBuilding[lo + l] < 0) free = true;
    if (!free) return false;
    const area = econ.areaOf(slot);
    for (let k = 0; k < BASIC_IDS.length; k++) {
      const b = BASIC_IDS[k];
      let has = false;
      for (let l = 0; l < lots; l++) if (st.lotBuilding[lo + l] === b) has = true;
      if (has) continue;
      const src = BUILDINGS[b].source;
      if (src && src.type === "area" && area && area[AREA_POTENTIAL[src.potential]] === 0) continue;
      return true;
    }
    return false;
  }
  /** One build order (counted against the month's budget; refusals feed the harness stat). */
  function order(p: PolityId, sid: number, lot: number, key: string, day: number, national = false): boolean {
    if (ordersLeft <= 0) return false;
    ordersLeft--;
    const res = econ.applyOrder({ kind: "buildInLot", polityId: p, settlementId: sid, lot, buildingKey: key, ...(national ? { national: true } : null) }, day, "ai");
    if (res !== null) {
      econ.stats.aiBuildRefused++;
      econ.stats.aiRefusedBy[`${res}:${key}`] = (econ.stats.aiRefusedBy[`${res}:${key}`] ?? 0) + 1;
    }
    return res === null;
  }
  /** First free lot (−1 none), lots in use and institutions standing among the town's `lots`. */
  function lotCount(slot: number, lots: number): { lot: number; used: number; inst: number } {
    const st = econ.state();
    const lo = slot * MAX_LOTS;
    let lot = -1;
    let used = 0;
    let inst = 0;
    for (let l = 0; l < lots; l++) {
      const b = st.lotBuilding[lo + l];
      if (b < 0) {
        if (lot < 0) lot = l;
      } else {
        used++;
        if (IS_INST[b]) inst++;
      }
    }
    return { lot, used, inst };
  }
  /** instPick ← the institutions the town wants (by need; Feira seat → Mercado, coast → Porto). */
  function fillInstPick(p: PolityId, r: EconRealmView, sid: number, slot: number, lots: number): void {
    instPick.length = 0;
    const town = deps.settlement(sid);
    if (!town) return;
    const st = econ.state();
    const lo = slot * MAX_LOTS;
    const loyal = deps.loyalty ? deps.loyalty(sid) : 100;
    const capId = deps.capitalOf(p);
    const wantInst = (k: string): void => {
      const b = BUILDING_ID.get(k) ?? -1;
      for (let l = 0; l < lots; l++) if (st.lotBuilding[lo + l] === b) return;
      instPick.push(k);
    };
    if (town.stage >= 2 && loyal < 40) wantInst("casaGovernador");
    if (st.famine[slot] > 0 || short(r, GOOD.grao)) wantInst("armazem");
    if (feiraSeatOf(p, sid)) wantInst("mercado");
    if (deps.grid.coastKm[town.cell] <= 15) {
      wantInst("porto");
      // The capital port keeps a lot for the realm's one Estaleiro once the Galé is known.
      if (sid === capId && town.stage >= 2 && galeBit >= 0 && ((deps.ideasMask(p) >>> galeBit) & 1) === 1 && !realmHasYard(p)) wantInst("estaleiro");
    }
    if (town.stage >= 2) wantInst("escola");
    if (sid !== capId) wantInst("estrada");
    if (loyal < 60) wantInst("templo");
  }
  /** Some institution of instPick could start in the town now (stage, coast, Idea) and the Tesouro pays it. */
  function instStartable(p: PolityId, slot: number): boolean {
    for (const key of instPick) {
      const b = BUILDING_ID.get(key) ?? -1;
      if (b >= 0 && econ.canStartBuild(slot, key) && !tooDear(p, b, 1)) return true;
    }
    return false;
  }
  /** The level's Riqueza alone already exceeds the Tesouro: skip without an order. */
  function tooDear(p: PolityId, b: number, level: number): boolean {
    // Riqueza + goods value, exactly as startBuild checks an order.
    return econ.buildMoney(BUILDINGS[b].key, level) > deps.treasury(p);
  }
  /**
   * Crown works in one town: a new building in its first free lot (shortage-led, basics first), else
   * +1 level of a crown lot that can still rise. Only orders that pass the cheap checks (free lot, land
   * or deposit, stage, Idea, level cap, Riqueza) are sent.
   */
  function townBuild(p: PolityId, r: EconRealmView, sid: number, day: number, atWar: boolean): void {
    if (ordersLeft <= 0) return;
    const town = deps.settlement(sid);
    if (!town || town.polity !== p) return;
    const st = econ.state();
    const slot = slotOfSid(sid);
    if (slot < 0) return;
    const lots = LOTS_BY_STAGE[Math.max(0, Math.min(4, town.stage))];
    const lo = slot * MAX_LOTS;
    const has = (key: string): boolean => {
      const b = BUILDING_ID.get(key) ?? -1;
      for (let l = 0; l < lots; l++) if (st.lotBuilding[lo + l] === b) return true;
      return false;
    };
    const { lot, used, inst } = lotCount(slot, lots);
    // Audit 2026-12-05 (GDD §6h.1): one lot in three is kept for institutions, chosen by the town's need.
    const reserve = Math.floor(lots / 3);
    fillInstPick(p, r, sid, slot, lots);
    // Institutions draw their goods from the whole realm (national sourcing, paying the freight).
    if (lot >= 0 && inst < reserve)
      for (const key of instPick) {
        const b = BUILDING_ID.get(key) ?? -1;
        if (b < 0 || !econ.canStartBuild(slot, key) || tooDear(p, b, 1) || !econ.goodsReady(slot, key, 1, true)) continue;
        if (order(p, sid, lot, key, day, true)) return;
        if (ordersLeft <= 0) return;
      }
    // The reserved lots stay free for an institution the town still wants and could start (waiting for
    // goods) — never before its basics stand (the forge makes the tools they cost), never for one the
    // realm can't afford. Private investors keep off these lots too (construction.ts investSlot).
    const keepFree = lot >= 0 && lots - used <= reserve - inst && instStartable(p, slot) && !wantsBasics(slot);
    pick.length = 0;
    // GDD §6f: a far, restless Vila with no Casa do Governador in reach gets one before anything else.
    if (town.stage >= 2 && !has("casaGovernador") && deps.governorWanted?.(sid)) want("casaGovernador");
    // Basics first (GDD §6c 2026-12-03): wood and stone, then the stone-tool forge they feed (tools gate
    // every level after the first), then clay, where the land allows (refusals fall to the next one).
    for (const key of BASICS) if (!has(key)) want(key);
    if (short(r, GOOD.grao)) want("fazenda", "pesqueiro");
    if (atWar && (short(r, GOOD.armas) || r.armySupply < 0.8)) want("armeiro", "ferraria", "haras");
    if (short(r, GOOD.ferramentas)) want("ferraria");
    if (short(r, GOOD.tecidos)) want("tecelaria", "linhal", "pastagem");
    if (short(r, GOOD.ceramica)) want("olaria", "barreiro");
    if (short(r, GOOD.pao)) want("moinho");
    if (short(r, GOOD.madeira)) want("lenhadores");
    if (short(r, GOOD.pedra)) want("pedreira");
    if (short(r, GOOD.bronze) || short(r, GOOD.cobre) || short(r, GOOD.estanho)) want("mina", "fundicao");
    if (short(r, GOOD.piche)) want("carvoaria");
    if (short(r, GOOD.incenso)) want("templo", "incensal");
    if (short(r, GOOD.papel)) want("papelaria", "linhal");
    if (short(r, GOOD.joias)) want("ourivesaria", "mina");
    if (short(r, GOOD.tinturas)) want("corantes");
    if (short(r, GOOD.especiarias)) want("especiaria");
    if (short(r, GOOD.seda)) want("sericultura");
    // A balanced crown: food, materials, a forge, then a temple and the granary (one starting farm is enough).
    if (!has("fazenda")) want("fazenda");
    want("pastagem", "lenhadores", "pedreira", "ferraria", "mina", "templo", "armazem");
    // A second Ferraria in a new lot only starves the first of stone and hafts: raise the one it has.
    const forge = has("ferraria");
    // Every other month a town with a few lots raises one it has before filling a new one.
    if (used >= 2 && (Math.floor(day / 30) + slot) % 2 === 1 && raise(p, sid, slot, lots, day)) return;
    if (ordersLeft <= 0) return;
    if (lot >= 0 && !keepFree)
      for (const key of pick) {
        if (forge && key === "ferraria") continue;
        const b = BUILDING_ID.get(key) ?? -1;
        if (b < 0 || !econ.canStartBuild(slot, key) || tooDear(p, b, 1) || !econ.goodsReady(slot, key, 1)) continue;
        if (order(p, sid, lot, key, day)) return;
        if (ordersLeft <= 0) return;
      }
    // Nothing new fits: raise a crown lot one level, wanted buildings first — only lots that can rise.
    raise(p, sid, slot, lots, day);
  }
  const instPick: string[] = [];
  /** +1 level of a crown lot (wanted buildings first, then institutions); true when an order went in. */
  function raise(p: PolityId, sid: number, slot: number, lots: number, day: number): boolean {
    const st = econ.state();
    const lo = slot * MAX_LOTS;
    for (const list of [pick, RAISE_INST])
      for (const key of list) {
        const b = BUILDING_ID.get(key) ?? -1;
        if (b < 0) continue;
        for (let l = 0; l < lots; l++)
          if (st.lotBuilding[lo + l] === b && st.lotOwner[lo + l] === 0 && econ.canRaise(slot, l) && !tooDear(p, b, st.lotLevel[lo + l] + 1) && econ.goodsReady(slot, key, st.lotLevel[lo + l] + 1)) {
            if (order(p, sid, l, key, day)) return true;
            if (ordersLeft <= 0) return false;
          }
      }
    return false;
  }
  const RAISE_INST = ["armazem", "escola", "mercado", "porto", "estrada", "templo"];
  econ.setAi(tick);
}
