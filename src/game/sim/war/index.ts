/**
 * sim-war (docs/M2-SPEC.md §2, §5): units (armies + colonists), HPA* pathfinding, movement, zones of
 * control, postures, battles, sieges, occupation and the realm economy. Owned by sim-war.
 *
 * The machine lives in ./engine (WarEngine); this file only adapts it to the WarApi contract.
 * Spectator mode (no dynasty ever): every phase is a no-op and the checksum folds nothing, so the M1
 * history is bit-identical. Rules: imports only src/game/sim/** + core/{types,names}.ts with relative
 * paths; erasable TS; seeded RNG only; no Math.sin/cos/exp/log/pow/atan2 in state-affecting code.
 */
import type { WarApi, WarContext } from "../types";
import { WarEngine, type ArmyLite, type WarStats } from "./engine";

export type { WarStats, WarLumeHooks, ArmyLite } from "./engine";

/**
 * `warStats` (war score inputs per camp: battles, won, men lost, held settlements/people, occupied
 * cells, camp population, capital held) is additive here until the lead adds it to WarApi.
 */
export function createWar(ctx: WarContext): WarApi & {
  engine: WarEngine;
  warStats: (war: number, attackers: readonly number[], defenders: readonly number[]) => WarStats;
  warBattles: (war: number) => number;
  /** Light AI view of every host (pooled rows; see WarEngine.armiesLite). */
  armiesLite: (viewer: number) => ReadonlyArray<ArmyLite>;
  spendRiqueza(polity: number, amount: number): boolean;
  addRiqueza(polity: number, amount: number): void;
  spendAutoridade(polity: number, amount: number): boolean;
  armyView: WarEngine["armyView"];
  damageArmy(id: number, lossFrac: number, morale: number, day: number): void;
  spawnTamedUnit(polity: number, kind: string, lon: number, lat: number, day: number): number;
} {
  const e = new WarEngine(ctx);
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
    armiesLite: (viewer: number) => e.armiesLite(viewer),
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
    drainAlerts: () => e.drainAlerts(),
    checksum: (h) => e.checksum(h),
    codec: e.codec,
  };
}
