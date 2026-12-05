/**
 * SocietyBridge (docs/M2-SPEC.md §2.2): the only door from war/crown into the society. Owned by
 * sim-war. Thin wrappers over the additive hooks in engine.ts ("M2 bridge hooks"): every mutation
 * keeps aggregates, Chronicle and lineage milestones consistent. Deterministic; the per-day paths
 * (settlementAt, isAlive, stageOf, capitalOf) never allocate.
 *
 * `WarBridge` extends the contract with sim-war internals (allocation-free scans, loyalty war terms);
 * the crown only sees `SocietyBridge`.
 */
import type { ChronicleEvent, PolityId, PolityStage, SettlementId, SettlementView, SocietyBridge, TransferFx } from "../types";
import type { SocietyEngine } from "./engine";
import type { Polity, Settlement } from "./model";
import type { NodeProbe } from "./territory";
import type { RevoltHooks, RevoltView, RisingRec } from "./revolt";

/** Basin of a transferred settlement: cells of the old owner within this many travel days. */
const TRANSFER_BASIN_DAYS = 3;

export interface WarBridge extends SocietyBridge {
  /** Every live settlement (economy / siege scans; no allocation). */
  forEachSettlement(fn: (s: Readonly<Settlement>) => void): void;
  /**
   * The society's `alive` polity list (read-only; may hold entries with `died` set until the next
   * compaction; the array itself is replaced on compaction — fetch it again each time).
   */
  polityList(): readonly Readonly<Polity>[];
  /** Raw settlement record (read-only use; null if gone). */
  raw(id: SettlementId): Readonly<Settlement> | null;
  /**
   * A live polity's own settlement records, in settlementsOf order but unfiltered (skip `!alive`);
   * no allocation (M5 B navy perf). Empty when the polity is gone.
   */
  settlementObjsOf(polity: PolityId): readonly Readonly<Settlement>[];
  /** Changes whenever a settlement is founded or a band settles. */
  settlementRev(): number;
  /** Live polity population (urban + rural), 0 if gone. */
  polityPop(polity: PolityId): number;
  legitimacy(polity: PolityId): number;
  overextension(polity: PolityId): number;
  lume(polity: PolityId): number;
  lumeIncome(polity: PolityId): number;
  lineageOf(polity: PolityId): number;
  /** "Toruma". */
  shortName(polity: PolityId): string;
  /** Install the loyalty war terms (GDD §4: − 10 × cansaço de guerra + 0.3 × guarnição). */
  setWarTerms(fn: ((polity: PolityId, settlement: SettlementId, cell: number) => number) | null): void;
  /** Install the city-focus capacity multiplier (Crescer ×1.1). */
  setCapFocus(fn: ((settlement: SettlementId) => number) | null): void;
  /** Economy floor for a town's capacity: people its own food keeps (0 = no say). */
  setCapFed?(fn: ((settlement: SettlementId, pop: number) => number) | null): void;
  readonly warsEnabled: boolean;
  isPlayerControlled(polity: PolityId): boolean;
  /**
   * Decision 4 (revised): the founding ceremony makes a band a tribe at once (camps settle as
   * aldeias, stage tribe). False if the polity is gone or not a band. Contract request: add to
   * SocietyBridge so sim-crown's foundDynasty can call it.
   */
  promoteToTribe(polity: PolityId, day: number): boolean;
  /** M5 Passada B (create-civ): apply "Criar civilização" names, hue and flag to the player's realm. */
  applyCustomCiv(polity: PolityId, civ: Parameters<SocietyEngine["applyCustomCiv"]>[1]): boolean;
  /** GDD §6f: resource nodes for the founding rules (installed by the economy wiring). */
  setNodeProbe(probe: NodeProbe | null): void;
  // ---- GDD §6f Revolta ----
  /** Merge the administration inputs of the revolt equation (economy, war). */
  setRevoltHooks(h: Partial<RevoltHooks>): void;
  /** Alívio de imposto of a town of `polity` (false = not its town). */
  setTaxRelief(id: SettlementId, polity: PolityId, on: boolean): boolean;
  /** AI economy: the town wants a Casa do Governador. */
  governorWanted(id: SettlementId): boolean;
  /** Risings waiting for their war of independence (empties the queue; fixed order). */
  drainRisings(): number[];
  rising(id: number): Readonly<RisingRec> | null;
  risingAtWar(id: number, warId: number): void;
  /** Far (abstract) war of independence: the monthly roll of the crown crushing it. */
  risingRoll(id: number, day: number): boolean;
  risingResolve(id: number, outcome: "won" | "crushed", day: number): void;
  revoltView(id: SettlementId, day: number): RevoltView | null;
}

export function createSocietyBridge(e: SocietyEngine): WarBridge {
  const scratch = new Int32Array(1 << 15);
  const emptyIds: readonly SettlementId[] = [];
  const noSetl: readonly Settlement[] = [];
  return {
    settlement(id: SettlementId): SettlementView | null {
      const s = e.liveSettlement(id);
      if (!s) return null;
      return {
        id: s.id,
        cell: s.cell,
        lon: s.lon,
        lat: s.lat,
        stage: s.stage,
        pop: s.pop,
        polityId: s.polity,
        cultureId: s.culture,
        flags: s.flags,
        name: s.name,
        loyalty: s.loyalty,
        capacity: s.cap,
      };
    },
    settlementsOf(polity: PolityId): readonly SettlementId[] {
      const p = e.livePolity(polity);
      if (!p || !p.settlements.length) return emptyIds;
      const out: SettlementId[] = [];
      for (const s of p.settlements) if (s.alive) out.push(s.id);
      return out;
    },
    settlementAt: (cell) => e.settlementOnCell(cell),
    capitalOf: (polity) => e.livePolity(polity)?.capital?.id ?? 0,
    isAlive: (polity) => !!e.livePolity(polity),
    stageOf: (polity): PolityStage | null => e.livePolity(polity)?.stage ?? null,
    transferSettlement(id, to, day, cause, withBasin) {
      void cause;
      e.transferSettlementTo(id, to, day, withBasin, TRANSFER_BASIN_DAYS, scratch);
    },
    addPop: (id, delta) => e.addSettlementPop(id, delta),
    addLoyalty: (id, delta, cause) => e.addSettlementLoyalty(id, delta, cause),
    addLegitimacy: (polity, delta) => e.addPolityLegitimacy(polity, delta),
    spendLume: (polity, amount) => e.spendPolityLume(polity, amount),
    foundSettlement: (polity, cell, pop, day) => e.foundSettlementAt(polity, cell, pop, day),
    foundCity: (polity, lon, lat, pop, day, nudge) => e.foundCityAt(polity, lon, lat, pop, day, !!nudge),
    checkFound: (polity, lon, lat) => e.checkFound(polity, lon, lat),
    cityAt: (cell) => e.cityAt(cell),
    territoryCells: (id) => e.territoryCells(id),
    setNodeProbe: (probe) => e.setNodeProbe(probe),
    setRevoltHooks: (h) => e.setRevoltHooks(h),
    setTaxRelief: (id, polity, on) => e.setTaxRelief(id, polity, on),
    governorWanted: (id) => e.governorWanted(id),
    drainRisings: () => e.drainRisings(),
    rising: (id) => e.risingRec(id),
    risingAtWar: (id, warId) => e.risingAtWar(id, warId),
    risingRoll: (id, day) => e.risingRoll(id, day),
    risingResolve: (id, outcome, day) => e.risingResolve(id, outcome, day),
    revoltView: (id, day) => e.revoltView(id, day),
    setCampTarget: (id, lon, lat) => e.setCampTarget(id, lon, lat),
    setPlayerControlled: (polity, on) => e.setPlayerControlled(polity, on),
    // M5 Passada B (create-civ): custom realm name / people / colour / flag at the ceremony.
    applyCustomCiv: (polity: PolityId, civ: Parameters<SocietyEngine["applyCustomCiv"]>[1]) => e.applyCustomCiv(polity, civ),
    setWarsEnabled(on: boolean) {
      e.warsEnabled = on;
    },
    abstractConquest: (attacker, defender, day) => e.abstractConquestRoll(attacker, defender, day),
    emitEvent: (ev: Omit<ChronicleEvent, "id">) => e.emitExternal(ev),
    pushTransfer: (fx: TransferFx) => e.pushTransferFx(fx),
    placeName: (cell) => e.placeNameAt(cell),
    word: (polity, seed) => e.polityWord(polity, seed),
    // ---- WarBridge ----
    forEachSettlement: (fn) => e.forEachSettlement(fn),
    polityList: () => e.alive,
    raw: (id) => e.liveSettlement(id),
    settlementObjsOf: (polity) => e.livePolity(polity)?.settlements ?? noSetl,
    settlementRev: () => e.setlRev,
    polityPop: (polity) => e.livePolity(polity)?.pop ?? 0,
    legitimacy: (polity) => e.legitimacyOf(polity),
    overextension: (polity) => e.overextOf(polity),
    lume: (polity) => e.livePolity(polity)?.lume ?? 0,
    lumeIncome: (polity) => e.livePolity(polity)?.lumeIncome ?? 0,
    lineageOf: (polity) => e.lineageOf(polity),
    shortName: (polity) => e.shortNameOf(polity),
    setWarTerms(fn) {
      e.warTerms = fn;
    },
    setCapFocus(fn) {
      e.capFocus = fn;
    },
    setCapFed(fn) {
      e.capFed = fn;
    },
    get warsEnabled() {
      return e.warsEnabled;
    },
    isPlayerControlled: (polity) => e.playerCtl.has(polity),
    promoteToTribe: (polity, day) => e.promoteBandToTribe(polity, day),
    promoteToKingdom: (polity: number, day: number) => e.promoteToKingdom(polity, day, 3),
  };
}
