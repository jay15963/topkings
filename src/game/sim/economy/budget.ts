/**
 * M5 Orçamento por setor (GDD §6c, M5-SPEC "Orçamento"): five state sectors (army, navy,
 * construction, education, court), each with a spending level 0..100 % (default 60 %). The level
 * scales the sector's cost and its effect; at the default every multiplier is 1, so a realm that
 * never touches the sliders plays exactly like M4 (except the new, small education line).
 *
 * Levels are kept per realm as whole percents (Uint8Array, BUDGET_SECTORS order) so the codec and
 * the checksum stay integer. Pure functions only: index.ts owns the state and the ledger.
 */

import { BUDGET_DEFAULT, BUDGET_SECTORS, type BudgetSector } from "./types";

export const SECTOR_INDEX: Readonly<Record<BudgetSector, number>> = { army: 0, navy: 1, construction: 2, education: 3, court: 4 };
export const SECTOR_COUNT = BUDGET_SECTORS.length;
export const BUDGET_DEFAULT_PCT = Math.round(BUDGET_DEFAULT * 100);

/** Education sector spending at 100 %: this share of the month's gross income (60 % → 2.4 %). */
export const EDU_SHARE = 0.04;

export function newBudgetLevels(): Uint8Array {
  return new Uint8Array(SECTOR_COUNT).fill(BUDGET_DEFAULT_PCT);
}

/** Army / navy wages and upkeep multiplier (soldo): 0 % → 0.4×, 60 % → 1×, 100 % → 1.4×. */
export function wageMul(level: number): number {
  return 0.4 + level;
}
/** Equipment the realm buys for its men: 0 % → 40 % of the supply, ≥ 60 % → full. */
export function armySupplyMul(level: number): number {
  const m = 0.4 + level;
  return m < 1 ? m : 1;
}
/** Construction pace (obra points per month): 0 % → 0.25×, 60 % → 1×, 100 % → 1.5×. */
export function buildPaceMul(level: number): number {
  return 0.25 + 1.25 * level;
}
/** Crown building upkeep ("obras" line): 0 % → 0.6×, 60 % → 1×, 100 % → 1.27×. */
export function obrasCostMul(level: number): number {
  return 0.6 + (2 / 3) * level;
}
/** Instrução: rate toward the schools' target (0.25×..1.5×) and the target itself (0.7×..1.2×). */
export function eduRateMul(level: number): number {
  return 0.25 + 1.25 * level;
}
export function eduTargetMul(level: number): number {
  return 0.7 + 0.5 * level;
}
/** Court pomp (feasts, gifts, monuments): 0 % → none, 60 % → 1×, 100 % → 1.67×. */
export function courtMul(level: number): number {
  return level / BUDGET_DEFAULT;
}

/** The effect multiplier the UI shows for a sector at a level (1 at the default). */
export function sectorEffect(sector: BudgetSector, level: number): number {
  switch (sector) {
    case "army":
    case "navy":
      return wageMul(level);
    case "construction":
      return buildPaceMul(level);
    case "education":
      return eduRateMul(level);
    case "court":
      return courtMul(level);
  }
}

/**
 * AI budget (deterministic, no RNG): poor realms cut court and works, realms at war pay their hosts,
 * rich realms build, teach and feast. `months` = Tesouro in months of gross income.
 */
export function aiBudget(out: Uint8Array, months: number, atWar: boolean, hasNavy: boolean): void {
  let army = 60;
  let construction = 60;
  let education = 60;
  let court = 60;
  if (months < 1.5) {
    army = 45;
    construction = 40;
    education = 40;
    court = 20;
  } else if (months > 24) {
    construction = 85;
    education = 80;
    court = 75;
  } else if (months > 8) {
    construction = 70;
    education = 70;
    court = 60;
  }
  if (atWar) {
    army = months < 1.5 ? 70 : 90;
    court = Math.min(court, 40);
    construction = Math.min(construction, 55);
  }
  out[0] = army;
  out[1] = hasNavy ? Math.max(35, army - 10) : BUDGET_DEFAULT_PCT;
  out[2] = construction;
  out[3] = education;
  out[4] = court;
}
