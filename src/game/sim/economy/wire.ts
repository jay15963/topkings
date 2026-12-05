/**
 * M4 econ-integration glue: builds EconomyDeps from the live Simulation (society bridge, war engine,
 * crown, ideas, eras), routes EconOrders, maps EconEvents to Chronicle events and installs the AI.
 * Everything per-day here is allocation-free (raw settlement records, typed scans).
 */
import type { ChronicleEvent, Order, PolityId, SocietyBridge } from "../types";
import type { WarBridge } from "../society/bridge";
import { ECON_ORDER_KINDS, type BudgetSector, type GoodId, type NavalChargeOpts, type EconEvent, type EconOrder, type EconSettlementView } from "./types";
import { GOOD_NAME, type EconomyDepsExt, type EconomyImpl } from "./index";
import { ARMY_NEED } from "./index";
import { createCoreParts } from "./construction";
import { createBaseline, setBaselineArmyRows } from "./baseline";
import { generateDeposits, areaPotentials, depositRevealed, depositActive } from "./deposits";
import { ideaBit, methodsMaskFor } from "./catalog";
import { SLOT_DEPOSITS, cacheDeposits } from "./production";
import { MAX_LOTS } from "./types";

/** View-only scratch for depositVerdicts (a fresh list for a town not adopted yet). */
const SCRATCH_CORE = { deposits: [] as Deposit[], slotDeps: new Int32Array(SLOT_DEPOSITS).fill(-1) };
/** Scratch for area(slot, id) (filled and read at once). */
const AREA_VIEW = new Uint8Array(7);
import type { Deposit, DepositView } from "./types";
import { installEconomyAi } from "../ai/economy";
import { DAYS_PER_YEAR, START_YEAR_AS } from "../../core/types";
import { START_RIQUEZA } from "../war/economy";
import { kmBetween } from "../society/dmath";

const ECON_KINDS = new Set<string>(ECON_ORDER_KINDS);
export function isEconOrder(o: { kind: string }): o is EconOrder {
  return ECON_KINDS.has(o.kind);
}

/** The parts of Simulation the economy reads (structural; avoids a circular import). */
export interface EconHost {
  readonly seed: number;
  readonly grid: EconomyDepsExt["grid"];
  readonly society: { bridge?: SocietyBridge | null; lineageOf(p: PolityId): number };
  readonly war: { economy(p: PolityId): { riqueza: number } | null; addRiqueza?(p: PolityId, a: number): void; engine?: unknown };
  readonly crown: { playerPolity: PolityId; atWar(a: PolityId, b: PolityId): boolean };
  readonly ideas: { adopted(p: PolityId): number };
  readonly eras: unknown;
  /** Influence field (cell owners): deposits only work inside the realm. */
  readonly field?: { owner: ArrayLike<number> };
}

interface WarEngineLike {
  S: { econ: Map<number, { riqueza: number; income: number; upkeep: number }>; order: Iterable<number>; polity: ArrayLike<number>; men: ArrayLike<number>; kind: ArrayLike<number> };
  addRiqueza(p: number, a: number): void;
  econHooks?: { qualityMul(p: number): number; onRecruit(p: number, men: number): void; book?(p: number, kind: "saque" | "ordem", amount: number): void } | null;
  /** M5: diplomacy (wars per realm, for the AI budget). */
  ctx?: { diplomacy?: { warsOf(p: number): number } };
  /** M5 war/units.ts UnitHooks (budget tier + soldo/manutencao booking are filled here). */
  unitHooks?: object;
  /** Occupier polity per cell (0 = none). */
  occupation?: Uint16Array;
}

export function wireEconomy(econ: EconomyImpl, host: EconHost): void {
  const bridge = (host.society.bridge ?? null) as WarBridge | null;
  const engine = (host.war as { engine?: WarEngineLike }).engine ?? null;
  const eras = host.eras as { view?(day: number): { saaraGreen?: number } | null };
  let greenYear = -1;
  let green = 0;
  // Men under arms per realm: cached once per day (one pass over the war's units).
  // Dense polity-indexed sums with a day stamp per entry (no Map in the per-unit loop).
  let menDay = -1;
  let menOf = new Float64Array(1024);
  let menStamp = new Int32Array(1024).fill(-1);
  let dayRef = 0;
  const armyMen = (p: PolityId): number => {
    if (!engine) return 0;
    if (menDay !== dayRef) {
      menDay = dayRef;
      const S = engine.S;
      const kind = S.kind;
      const pol = S.polity;
      const men = S.men;
      for (const s of S.order) {
        if (kind[s] !== 0) continue;
        const q = pol[s];
        if (q < 0) continue;
        if (q >= menOf.length) {
          const n = Math.max(q + 1, menOf.length * 2);
          const a = new Float64Array(n);
          a.set(menOf);
          menOf = a;
          const b = new Int32Array(n).fill(-1);
          b.set(menStamp);
          menStamp = b;
        }
        if (menStamp[q] !== dayRef) {
          menStamp[q] = dayRef;
          menOf[q] = 0;
        }
        menOf[q] += men[s];
      }
    }
    return p >= 0 && p < menOf.length && menStamp[p] === dayRef ? menOf[p] : 0;
  };
  const deps: EconomyDepsExt = {
    seed: host.seed,
    grid: host.grid,
    forEachSettlement(fn) {
      bridge?.forEachSettlement((s) => {
        if (s.alive && !s.mobile) fn(s as EconSettlementView);
      });
    },
    settlementRev: () => bridge?.settlementRev?.() ?? 0,
    settlement(id) {
      const s = bridge?.raw(id);
      return s && s.alive && !s.mobile ? (s as EconSettlementView) : null;
    },
    ideasMask: (p) => host.ideas.adopted(p),
    atWar: (a, b) => host.crown.atWar(a, b),
    capitalOf: (p) => bridge?.capitalOf(p) ?? 0,
    treasury: (p) => engine?.S.econ.get(p)?.riqueza ?? 0,
    addTreasury(p, d) {
      // Realms the war module has not booked yet have no Tesouro (spectator / first month): skip.
      if (engine && engine.S.econ.has(p) && Number.isFinite(d) && d !== 0) engine.addRiqueza(p, d);
    },
    addPop: (id, d) => {
      if (Number.isFinite(d) && d !== 0) bridge?.addPop(id, d);
    },
    addLoyalty: (id, d, cause) => {
      if (Number.isFinite(d) && d !== 0) bridge?.addLoyalty(id, d, cause);
    },
    // GDD §6f: the AI's Casa do Governador wish (society monthly pass).
    governorWanted: (id) => bridge?.governorWanted?.(id) ?? false,
    armyMen,
    saharaGreen: () => {
      const y = Math.floor(dayRef / DAYS_PER_YEAR);
      if (y !== greenYear) {
        greenYear = y;
        const v = eras.view ? (eras.view(dayRef)?.saaraGreen ?? 0) : 0;
        green = Number.isFinite(v) ? v : 0;
      }
      return green;
    },
    playerPolity: () => host.crown.playerPolity,
    roadFactor: () => 1,
    // GDD §6f: an occupied town's land and nodes serve the occupier until the peace.
    cellOwner: host.field ? (c) => (engine?.occupation ? engine.occupation[c] : 0) || (host.field!.owner[c] ?? 0) : undefined,
    landIncome: (p) => engine?.S.econ.get(p)?.income ?? 0,
    armyUpkeep: (p) => engine?.S.econ.get(p)?.upkeep ?? 0,
    warsOf: (p) => engine?.ctx?.diplomacy?.warsOf(p) ?? 0,
    polityName: (p) => bridge?.shortName(p) ?? "",
    settlementName: (id) => bridge?.raw(id)?.name ?? "",
    loyalty: (id) => bridge?.raw(id)?.loyalty ?? 50,
    hasTreasury: (p) => !!engine && engine.S.econ.has(p),
    startTreasury: START_RIQUEZA,
    campOf(p) {
      const s = bridge ? bridge.raw(bridge.capitalOf(p)) : null;
      return s && s.alive && s.mobile && s.polity === p ? { pop: s.pop, lon: s.lon, lat: s.lat } : null;
    },
  };
  const daily = econ.daily;
  (econ as { daily: (d: number) => void }).daily = (d: number) => {
    dayRef = d;
    daily(d);
  };
  // econ-core (production/pops/construction with lots, deposits, Idea-gated methods) for full-detail realms.
  const deposits: Deposit[] = generateDeposits(host.grid, host.seed);
  const core = createCoreParts({
    getDeps: () => deps,
    deposits: () => deposits,
    area: (s, out, off) => areaPotentials(host.grid, s.cell, s.stage, deps.saharaGreen(), out, off),
    army: ARMY_NEED,
    // M5 Teia: crown builds draw from the towns of the same Feira (and, asked, the national stock).
    sourcing: (p, sid) => econ.sourcing(p, sid),
    onBuildingDone: (p, b, level) => econ.noteBuildingDone(p, b, level),
  });
  // GDD §6f: the society's founding rules keep new towns ~10 km off the resource nodes.
  bridge?.setNodeProbe?.({
    near(lon, lat, km) {
      let best = -1;
      let bd = km;
      const dl = km / 100 + 0.05;
      for (let i = 0; i < deposits.length; i++) {
        const d = deposits[i];
        if (Math.abs(d.lat - lat) > dl) continue;
        const k = kmBetween(lon, lat, d.lon, d.lat);
        if (k <= bd) {
          if (k === bd && best >= 0) continue;
          bd = k;
          best = i;
        }
      }
      return best;
    },
    each(lon, lat, km, fn) {
      const dl = km / 100 + 0.05;
      for (let i = 0; i < deposits.length; i++) {
        const d = deposits[i];
        if (Math.abs(d.lat - lat) > dl) continue;
        if (kmBetween(lon, lat, d.lon, d.lat) <= km) fn(i, d.cell, d.good, d.lon, d.lat);
      }
    },
  });
  // A detailed town's own food keeps its people (society demography cap floor).
  bridge?.setCapFed?.((sid, pop) => econ.fedCap(sid, pop));
  const revealBit = deposits.map((d) => ideaBit(d.revealIdea));
  const initReserve = deposits.map((d) => d.reserve);
  let depSentDay = -1e9;
  let depSentMask = -1;
  let depSentViewer = -1;
  econ.installCore({
    ...core,
    area(slot, id) {
      // A town founded this month is adopted by the core on its first month: until then its land is
      // computed fresh (same rule), never the empty or previous occupant's bytes of the slot.
      const s = id !== undefined && id >= 0 ? deps.settlement(id) : null;
      core.areaView(slot, s, AREA_VIEW);
      const out: number[] = [];
      for (let k = 0; k < 7; k++) out.push(AREA_VIEW[k] / 255);
      return out;
    },
    slotDeposits(slot) {
      const sd = core.core().slotDeps;
      const out: number[] = [];
      for (let k = 0; k < SLOT_DEPOSITS; k++) {
        const v = sd[slot * SLOT_DEPOSITS + k];
        if (v >= 0) out.push(v);
      }
      return out;
    },
    depositVerdicts(slot, polity, lon, lat) {
      const c = core.core();
      let ids: number[] = [];
      for (let k = 0; k < SLOT_DEPOSITS; k++) {
        const v = c.slotDeps[slot * SLOT_DEPOSITS + k];
        if (v >= 0) ids.push(v);
      }
      // A town founded this month has no list yet (the core adopts it on its first month): show
      // the list it will get (same rule), never an empty one.
      if (ids.length === 0) {
        SCRATCH_CORE.deposits = c.deposits;
        cacheDeposits(SCRATCH_CORE as never, 0, lon, lat);
        ids = [];
        for (let k = 0; k < SLOT_DEPOSITS; k++) if (SCRATCH_CORE.slotDeps[k] >= 0) ids.push(SCRATCH_CORE.slotDeps[k]);
      }
      const green = deps.saharaGreen();
      const ideas = host.ideas.adopted(polity);
      const why: string[] = [];
      const bySlot: number[] = [];
      for (const d of ids) {
        const dep = deposits[d];
        let w = "ok";
        let by = -1;
        const own = deps.cellOwner ? deps.cellOwner(dep.cell) : polity;
        if (!depositActive(dep, green)) w = "inactive";
        else if (!depositRevealed(dep, ideas, revealBit[d])) w = "hidden";
        else if (own !== polity) w = own ? "otherRealm" : "freeLand";
        else if (c.depReserve.length > d && c.depReserve[d] === 0) w = "noReserve";
        else if (c.depLot.length > d && c.depLot[d] >= 0 && ((c.depLot[d] / MAX_LOTS) | 0) !== slot) {
          w = "otherTown";
          by = (c.depLot[d] / MAX_LOTS) | 0;
        }
        why.push(w);
        bySlot.push(by);
      }
      return { ids, why, bySlot };
    },
    depositViews(viewer, day) {
      // Map-level data: resend on viewer/Ideas change or once a year (exhaustion / exploitation).
      const mask = viewer ? host.ideas.adopted(viewer) : 0;
      if (viewer === depSentViewer && mask === depSentMask && day - depSentDay < 360) return null;
      depSentViewer = viewer;
      depSentMask = mask;
      depSentDay = day;
      const c = core.core();
      const green = deps.saharaGreen();
      const out: DepositView[] = [];
      for (let i = 0; i < deposits.length; i++) {
        const d = deposits[i];
        if (!depositActive(d, green)) continue;
        if (viewer && !depositRevealed(d, mask, revealBit[i])) continue;
        const res = c.depReserve.length > i ? c.depReserve[i] : d.reserve;
        const left = initReserve[i] > 0 ? Math.max(0, res / initReserve[i]) : 1;
        out.push({ id: d.id, good: d.good, lon: d.lon, lat: d.lat, richness: d.richness, left, exploited: c.depLot.length > i && c.depLot[i] >= 0, exhausted: initReserve[i] > 0 && res <= 0 });
      }
      return out;
    },
    methodsMask: (viewer, building) => methodsMaskFor(building, host.ideas.adopted(viewer)),
  });
  econ.setLotOrder(core.lotOrder);
  // econ-core baseline.ts: far (tier-0) realms run one aggregated month each, O(realms).
  setBaselineArmyRows(ARMY_NEED);
  econ.installBaseline(createBaseline(() => deps));
  econ.init(deps);
  // Army quality + recruit hooks in the war engine (§8; additive field read by war/engine.ts).
  // M5: the same object also carries the Orçamento por setor reads (budgetLevel / budgetTier / budgetWageMul)
  // for war/* (units' soldo × budgetWageMul, attrition colour = worst of supply and budgetTier). Built as a
  // variable so the war module's hook type can grow these fields at its own pace.
  const navalHooks = {
    hasBuilding: (id: number, key: string) => econ.hasBuilding(id, key),
    chargeGoods: (p: number, goods: readonly { good: number; qty: number }[], opts?: NavalChargeOpts) => econ.chargeGoods(p, goods as readonly { good: GoodId; qty: number }[], opts),
    celeiroStock: (id: number, good: number) => econ.celeiroStock(id, good as GoodId),
    celeiroTake: (id: number, good: number, amount: number) => econ.celeiroTake(id, good as GoodId, amount),
    celeiroPut: (id: number, good: number, amount: number) => econ.celeiroPut(id, good as GoodId, amount),
  };
  const econHooks = {
    qualityMul: (p: number) => econ.armyQualityMul(p),
    onRecruit: (p: number, men: number) => econ.onRecruit(p, men),
    book: (p: number, kind: "saque" | "ordem" | "soldo" | "manutencao", amount: number) => econ.bookExternal(p, kind, amount),
    budgetLevel: (p: number, sector: BudgetSector) => econ.budgetLevel(p, sector),
    budgetTier: (p: number, sector: BudgetSector) => econ.budgetTier(p, sector),
    budgetWageMul: (p: number, sector: "army" | "navy" = "army") => econ.budgetWageMul(p, sector),
    // M5 Passada B (econ-navy): shipyard check, goods charges and celeiro ⇄ fleet stock for war/naval.ts.
    ...navalHooks,
  };
  if (engine) {
    engine.econHooks = econHooks;
    // war/units.ts UnitHooks: keep what others installed (canEnter, revealAround, unitUnlocked), add ours.
    // A fresh object: DEFAULT_UNIT_HOOKS is a shared constant and must not be mutated.
    engine.unitHooks = {
      ...(engine.unitHooks ?? {}),
      budgetTier: (p: number, sector: "army" | "navy") => econ.budgetTier(p, sector),
      book: (p: number, kind: "soldo" | "manutencao", amount: number) => econ.bookExternal(p, kind, amount),
      ...navalHooks,
    };
  }
  installEconomyAi(econ, deps);
}

/** pt-BR reason a Rota da Coroa stopped (Chronicle). */
const CROWN_ROUTE_REASON_TEXT: Readonly<Record<string, string>> = {
  ok: "nada a impede",
  paused: "a Coroa a pausou",
  noSurplus: "a feira de origem não tem sobra do bem",
  noPath: "não há caminho aberto pela Teia entre as feiras",
  noWealth: "o Tesouro não tem moedas para o frete",
  war: "a guerra fechou o caminho",
  gone: "uma das feiras deixou de ser sua",
};

/** EconEvent → Chronicle event (pt-BR text, cause "market"). Null = not chronicled. */
export function econEventToChronicle(
  e: EconEvent,
  day: number,
  player: PolityId,
  bridge: SocietyBridge,
  lineageOf: (p: PolityId) => number,
): Omit<ChronicleEvent, "id"> | null {
  const w = bridge as WarBridge;
  const yearAS = START_YEAR_AS - day / DAYS_PER_YEAR;
  const pname = (p: PolityId) => (w.shortName ? w.shortName(p) : "") || "um reino";
  const sname = (id: number) => (w.raw ? w.raw(id)?.name : "") || "uma cidade";
  let polity = 0;
  let lon = 0;
  let lat = 0;
  let type: ChronicleEvent["type"];
  let title: string;
  let text: string;
  let importance: ChronicleEvent["importance"] = 1;
  switch (e.type) {
    case "famine": {
      polity = e.polityId;
      lon = e.lon;
      lat = e.lat;
      type = "famineEcon";
      const n = sname(e.settlementId);
      title = `Fome em ${n}`;
      text = `Fome em ${n}: o celeiro está vazio e o pão sumiu das mesas.`;
      importance = e.polityId === player ? 2 : 1;
      break;
    }
    case "priceSpike": {
      polity = e.polityId;
      lon = e.lon;
      lat = e.lat;
      type = "priceSpike";
      const g = GOOD_NAME[e.good] ?? "um bem";
      const m = e.mul >= 3.5 ? "quadruplica" : "triplica";
      title = `O preço de ${g} dispara`;
      text = `O ${g} ${m} de preço nas feiras de ${pname(e.polityId)}.`;
      importance = e.polityId === player ? 2 : 1;
      break;
    }
    case "goodArrived": {
      polity = e.polityId;
      lon = e.lon;
      lat = e.lat;
      type = "goodArrived";
      const g = GOOD_NAME[e.good] ?? "um bem";
      title = `Chega ${g}`;
      text = `Pela primeira vez, ${g} chega às feiras de ${pname(e.polityId)}.`;
      break;
    }
    case "routeClosed":
      polity = e.a;
      lon = e.lon;
      lat = e.lat;
      type = "routeClosed";
      title = "A guerra fecha uma rota";
      text = `A guerra fecha a rota entre ${pname(e.a)} e ${pname(e.b)}.`;
      break;
    case "depositExhausted": {
      polity = e.polityId;
      lon = e.lon;
      lat = e.lat;
      type = "depositExhausted";
      const g = GOOD_NAME[e.good] ?? "minério";
      title = `A mina de ${g} se esgota`;
      text = `A mina de ${g} de ${pname(e.polityId)} se esgota.`;
      break;
    }
    case "treaty": {
      if (e.state !== "active" && e.state !== "broken" && e.state !== "refused") return null;
      // A refusal only matters to the player who proposed it (the Livro de Contas row alone was too quiet).
      if (e.state === "refused" && e.polityId !== player) return null;
      polity = e.polityId;
      const cap = w.raw ? w.raw(w.capitalOf(e.polityId)) : null;
      lon = cap ? cap.lon : 0;
      lat = cap ? cap.lat : 0;
      type = "tradeTreaty";
      title = e.state === "active" ? "Tratado comercial assinado" : e.state === "refused" ? "Tratado comercial recusado" : "Tratado comercial rompido";
      text =
        e.state === "active"
          ? `${pname(e.polityId)} e ${pname(e.otherId)} assinam um tratado de comércio.`
          : e.state === "refused"
            ? `${pname(e.otherId)} recusa o tratado de comércio proposto por ${pname(e.polityId)}: o preço ou a quantidade não lhe servem. Tente outro preço, outro bem ou outro povo no Livro de Contas.`
            : `O tratado de comércio entre ${pname(e.polityId)} e ${pname(e.otherId)} é rompido.`;
      if (e.polityId === player || e.otherId === player) importance = 2;
      break;
    }
    case "crownRoute": {
      // M5 Teia: only the player's Rotas da Coroa reach the Chronicle.
      if (e.polityId !== player) return null;
      polity = e.polityId;
      lon = e.lon;
      lat = e.lat;
      const g = e.good !== undefined ? GOOD_NAME[e.good] ?? "bens" : "bens";
      const leg = e.fromName && e.toName ? ` de ${e.fromName} para ${e.toName}` : e.fromName ? ` de ${e.fromName}` : "";
      if (e.state === "paused") {
        type = "routeClosed";
        title = "Rota da Coroa parada";
        text = `A Rota da Coroa de ${g}${leg} parou: ${CROWN_ROUTE_REASON_TEXT[e.reason] ?? "algo a impede"}. Veja a aba Rotas do Livro de Contas.`;
      } else {
        type = "tradeTreaty";
        title = "Rota da Coroa retomada";
        text = `A Rota da Coroa de ${g}${leg} voltou a andar.`;
      }
      importance = 2;
      break;
    }
    case "feiraHub": {
      if (e.polityId !== player) return null;
      polity = e.polityId;
      lon = e.lon;
      lat = e.lat;
      type = "tradeTreaty";
      const fname = e.name ?? "";
      const what = e.hubTier >= 2 ? "centro mundial" : "centro regional";
      title = `${fname || "Uma feira sua"} vira ${what}`;
      text = `${fname || "Uma feira sua"} vira ${what} do comércio: mercadores de muitas feiras passam por ela e deixam pedágio e imposto.`;
      importance = 2;
      break;
    }
    default:
      return null;
  }
  // Away from the player: only famines in towns and exhausted mines (§14).
  if (polity !== player && type !== "famineEcon" && type !== "depositExhausted") return null;
  const lineage = polity ? lineageOf(polity) : 0;
  return {
    day,
    yearAS,
    type,
    actors: polity ? [polity] : [],
    actorNames: polity ? [pname(polity)] : [],
    lineages: lineage ? [lineage] : [],
    place: { lon, lat, name: "" },
    causes: [{ kind: "market", text: "o mercado", weight: 1 }],
    title,
    text,
    importance,
    category: polity === player ? "decision" : "distant",
  };
}

export type { Order };
