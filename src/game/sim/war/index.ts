/**
 * sim-war (docs/M2-SPEC.md §2, §5): units (armies + colonists), HPA* pathfinding, movement, zones of
 * control, postures, battles, sieges, occupation and the realm economy. Owned by sim-war.
 *
 * The machine lives in ./engine (WarEngine); this file only adapts it to the WarApi contract.
 * Spectator mode (no dynasty ever): every phase is a no-op and the checksum folds nothing, so the M1
 * history is bit-identical. Rules: imports only src/game/sim/** + core/{types,names}.ts with relative
 * paths; erasable TS; seeded RNG only; no Math.sin/cos/exp/log/pow/atan2 in state-affecting code.
 */
import { POSTURES, zocKm, type Posture, type UnitKind, type WarApi, type WarContext } from "../types";
import { wrapDLon } from "../society/dmath";
import { WarEngine, type ArmyLite, type WarStats } from "./engine";
import { DEFAULT_UNIT_HOOKS, type UnitBuildInfo, type UnitHooks, type UnitInfo } from "./units";
import type { FleetInfo, NavyHooks, ShipBuildInfo, ShipKind } from "./naval";

export type { WarStats, WarLumeHooks, ArmyLite } from "./engine";
export * from "./units";
export * from "./naval";

/**
 * ArmyLite + the fields the crown/AI read every day (kind, quality, morale, flags, posture, ZOC,
 * destination). Values are rounded exactly like WarEngine.armies() so the AI decides the same way;
 * no names, supply, seen or siege lookups (no view-delta side effects). Rows pooled: valid until
 * the next call.
 */
export interface ArmyAi extends ArmyLite {
  kind: UnitKind;
  polityId: number;
  menMax: number;
  morale: number;
  quality: number;
  flags: number;
  posture: Posture;
  zocKm: number;
  destLon: number;
  destLat: number;
  etaDays: number;
}

/**
 * `warStats` (war score inputs per camp: battles, won, men lost, held settlements/people, occupied
 * cells, camp population, capital held) is additive here until the lead adds it to WarApi.
 */
export function createWar(ctx: WarContext): WarApi & {
  engine: WarEngine;
  warStats: (war: number, attackers: readonly number[], defenders: readonly number[]) => WarStats;
  warBattles: (war: number) => number;
  /** Light AI view of every host (pooled rows; see WarEngine.armiesLite and ArmyAi). */
  armiesLite: (viewer: number) => ReadonlyArray<ArmyAi>;
  spendRiqueza(polity: number, amount: number): boolean;
  addRiqueza(polity: number, amount: number): void;
  spendAutoridade(polity: number, amount: number): boolean;
  armyView: WarEngine["armyView"];
  damageArmy(id: number, lossFrac: number, morale: number, day: number): void;
  spawnTamedUnit(polity: number, kind: string, lon: number, lat: number, day: number): number;
  /** GDD §6f levante: rebel host at the risen town / soldier hosts of a realm / who besieges a town. */
  spawnRebelHost(polity: number, sid: number, men: number, day: number): number;
  hostCount(polity: number): number;
  besieger(sid: number): number;
  /** M5: install injected dependencies (diplo.canEnter, fog.revealAround, econ.budgetTier, research.unitUnlocked); merged over the current ones. */
  setUnitHooks(h: Partial<UnitHooks>): void;
  /** M5 unit panel: every unit of a realm. */
  unitList(polity: number): UnitInfo[];
  /** M5 city window: queued builds of a realm. */
  unitBuilds(polity: number): UnitBuildInfo[];
  /** M5: military units of a realm vs what its towns sustain. */
  supplyOf(polity: number): { used: number; limit: number };
  /** M5 Passada B navy: install seaPath / hasBuilding / chargeGoods / granary / port hooks (merged). */
  setNavyHooks(h: Partial<NavyHooks>): void;
  /** Every fleet (snapshot). */
  fleetList(): FleetInfo[];
  /** Queued ship builds of a realm (city window). */
  shipBuilds(polity: number): ShipBuildInfo[];
  /** Why a ship cannot be built in a town (null = it can). */
  canBuildShip(polity: number, settlementId: number, kind: ShipKind): string | null;
  /** "sobem X · ficam Y" for the Embarcar button. */
  embarkPreview(polity: number, armyId: number, fleetId: number): { board: number; stay: number } | null;
  /** Route preview of a fleet (pure; the same RoutePlan a host gets). */
  fleetRoute(polity: number, fleetId: number, toLon: number, toLat: number, day: number): import("../crownTypes").RoutePlan;
  /** Naval strength (ranking / AI). */
  navyStrength(polity: number): number;
} {
  const e = new WarEngine(ctx);
  const aiRows: ArmyAi[] = [];
  const armiesLite = (viewer: number): ReadonlyArray<ArmyAi> => {
    const base = e.armiesLite(viewer);
    const S = e.S;
    const n = base.length;
    const day = Math.max(0, ctx.world.day);
    while (aiRows.length < n)
      aiRows.push({ id: 0, polity: 0, lon: 0, lat: 0, men: 0, busy: false, kind: "army", polityId: 0, menMax: 0, morale: 0, quality: 0, flags: 0, posture: POSTURES[0], zocKm: 0, destLon: NaN, destLat: NaN, etaDays: -1 });
    aiRows.length = n;
    for (let i = 0; i < n; i++) {
      const b = base[i];
      const r = aiRows[i];
      const s = S.order[i];
      const rt = S.routes[s];
      r.id = b.id;
      r.polity = b.polity;
      r.polityId = b.polity;
      r.lon = b.lon;
      r.lat = b.lat;
      r.men = b.men;
      r.busy = b.busy;
      r.kind = S.kind[s] === 1 ? "colonists" : S.kind[s] === 2 ? "scout" : "army";
      r.menMax = Math.round(S.menMax[s]);
      r.morale = Math.round(S.morale[s] * 1000) / 1000;
      r.quality = Math.round(S.quality[s] * 100) / 100;
      r.flags = S.flags[s];
      r.posture = POSTURES[S.posture[s]];
      r.zocKm = Math.round(zocKm(S.men[s]) * 10) / 10;
      r.destLon = rt ? wrapDLon(rt.destLon) : NaN;
      r.destLat = rt ? rt.destLat : NaN;
      r.etaDays = rt ? Math.max(0, Math.ceil(S.arriveDay[s] - day)) : -1;
    }
    return aiRows;
  };
  return {
    engine: e,
    init: () => e.init(),
    daily: (day) => e.daily(day),
    afterInfluence: (day) => e.afterInfluence(day),
    monthly: (day) => e.monthly(day),
    yearly: (day) => e.yearly(day),
    applyOrder: (order, day) => e.applyOrder(order, day),
    plan: (q, day) => e.plan(q, day),
    endWar: (war, terms, winners, day) => e.endWar(war, terms, winners, day),
    warScore: (war, attackers, defenders) => e.warScore(war, attackers, defenders),
    warStats: (war, attackers, defenders) => e.warStats(war, attackers, defenders),
    warBattles: (war: number) => e.warBattles(war),
    armies: (viewer) => e.armies(viewer),
    armiesLite,
    drainRoutes: (all) => e.drainRoutes(all),
    battles: () => e.battles(),
    sieges: () => e.sieges(),
    occupation: e.occupation,
    get occupationRev() {
      return e.occupationRev;
    },
    economy: (polity) => e.economy(polity),
    // Lume hooks (M2b; Simulation.createLumeModule reads them through an optional cast).
    spendRiqueza: (polity: number, amount: number) => e.spendRiqueza(polity, amount),
    addRiqueza: (polity: number, amount: number) => e.addRiqueza(polity, amount),
    spendAutoridade: (polity: number, amount: number) => e.spendAutoridade(polity, amount),
    armyView: (id: number) => e.armyView(id),
    damageArmy: (id: number, lossFrac: number, morale: number, day: number) => e.damageArmy(id, lossFrac, morale, day),
    spawnTamedUnit: (polity: number, kind: string, lon: number, lat: number, day: number) => e.spawnTamedUnit(polity, kind, lon, lat, day),
    spawnRebelHost: (polity: number, sid: number, men: number, day: number) => e.spawnRebelHost(polity, sid, men, day),
    hostCount: (polity: number) => e.hostCount(polity),
    besieger: (sid: number) => e.besieger(sid),
    setUnitHooks: (h: Partial<UnitHooks>) => {
      e.unitHooks = { ...DEFAULT_UNIT_HOOKS, ...e.unitHooks, ...h };
    },
    unitList: (polity: number) => e.unitList(polity),
    unitBuilds: (polity: number) => e.unitBuilds(polity),
    supplyOf: (polity: number) => e.supplyOf(polity),
    setNavyHooks: (h: Partial<NavyHooks>) => {
      e.navy.hooks = { ...e.navy.hooks, ...h };
    },
    fleetList: () => e.fleetList(),
    shipBuilds: (polity: number) => e.navy.shipBuilds(polity),
    canBuildShip: (polity: number, sid: number, kind: ShipKind) => e.navy.canBuild(polity, sid, kind),
    embarkPreview: (polity: number, armyId: number, fleetId: number) => e.navy.embarkPreview(polity, armyId, fleetId),
    fleetRoute: (polity: number, fleetId: number, toLon: number, toLat: number, day: number) => e.navy.planRoute(polity, fleetId, toLon, toLat, day),
    navyStrength: (polity: number) => e.navy.strength(polity),
    drainAlerts: () => e.drainAlerts(),
    checksum: (h) => e.checksum(h),
    codec: e.codec,
  };
}
