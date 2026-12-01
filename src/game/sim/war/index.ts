/**
 * sim-war (docs/M2-SPEC.md §2, §5): units (armies + colonists), HPA* pathfinding, movement, zones of
 * control, postures, battles, sieges, occupation and the realm economy. Owned by sim-war.
 *
 * ARCHITECT STUB: a no-op WarApi with the final names. It owns nothing, changes nothing and folds
 * nothing into the checksum, so the M1 history is bit-identical. Replace the body, keep the export.
 * Rules: imports only src/game/sim/** + core/{types,names}.ts with relative paths; erasable TS; seeded
 * RNG only (createRng/mixSeed); no Math.sin/cos/exp/log/pow/atan2 in state-affecting code.
 */
import { SIM_CELLS, type RoutePlan, type WarApi, type WarContext } from "../types";

export function createWar(ctx: WarContext): WarApi {
  void ctx;
  const occupation = new Uint16Array(SIM_CELLS);
  const noRoute: RoutePlan = { ok: false, reason: "Ainda não é possível.", points: [], pointKm: [], segments: [], totalKm: 0, etaDays: -1, arriveDay: -1 };
  return {
    init() {},
    daily() {},
    afterInfluence() {},
    monthly() {},
    yearly() {},
    applyOrder: () => ({ ok: false, reason: "notImplemented" }),
    plan: () => noRoute,
    endWar() {},
    warScore: () => 0,
    armies: () => [],
    drainRoutes: () => [],
    battles: () => [],
    sieges: () => [],
    occupation,
    occupationRev: 0,
    economy: () => null,
    drainAlerts: () => [],
    checksum: (h) => h,
  };
}
