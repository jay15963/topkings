/**
 * Realm economy (docs/M2-SPEC.md §2.10, GDD §6), owned by sim-war. Monthly, for EVERY realm (the AI
 * plays by the same rules): Riqueza (settlement income × land factor × focus − army upkeep),
 * Mão de obra (8 % of the people, refills in 5 years; Recrutar ×1.5), Comida ("Grão": Σ capacity −
 * pop), Autoridade 0..100. Only runs once a dynasty exists (spectator mode = M1, nothing here).
 *
 * State: one record per realm in a Map keyed by polity id (insertion order = first month seen, so
 * iteration is deterministic); city focus per settlement id. No objects allocated per month except a
 * record the first time a realm is seen.
 */
import {
  FIELD_FLAG,
  MANPOWER_REFILL_MONTHS,
  MANPOWER_SHARE,
  ORDER_COST,
  type PolityId,
  type SettlementFocus,
  type SettlementId,
} from "../types";
import { fnv } from "../society/dmath";

export interface EconRec {
  id: PolityId;
  riqueza: number;
  riquezaNet: number;
  income: number;
  upkeep: number;
  comida: number;
  mao: number;
  maoMax: number;
  /** Extra refill from Recrutar settlements (people-share of the realm). */
  recruitShare: number;
  autoridade: number;
  autoridadeNet: number;
  pop: number;
  /** Month stamp of the last scan. */
  month: number;
}

/** Riqueza per 1000 people by settlement stage. */
const STAGE_INCOME = [0.4, 0.5, 0.6, 0.8, 1.0];
export const FOCUS_CODE: Record<SettlementFocus, number> = { crescer: 1, construir: 2, recrutar: 3 };
export const FOCUS_OF_CODE: (SettlementFocus | null)[] = [null, "crescer", "construir", "recrutar"];
export const START_RIQUEZA = 100;
export const START_AUTORIDADE = 50;

export function newEconRec(id: PolityId): EconRec {
  return { id, riqueza: START_RIQUEZA, riquezaNet: 0, income: 0, upkeep: 0, comida: 0, mao: -1, maoMax: 0, recruitShare: 0, autoridade: START_AUTORIDADE, autoridadeNet: 0, pop: 0, month: -1 };
}

/** Land factor of a settlement's cell (core 1 · normal 0.6 · frontier 0.25 · contested 0.5 · occupied 0 · ravaged ×0.5). */
export function cellFactor(flags: number): number {
  if (flags & FIELD_FLAG.occupied) return 0;
  let f = flags & FIELD_FLAG.core ? 1 : flags & FIELD_FLAG.contested ? 0.5 : flags & FIELD_FLAG.frontier ? 0.25 : 0.6;
  if (flags & FIELD_FLAG.ravaged) f *= 0.5;
  return f;
}

export function settlementIncome(pop: number, stage: number, flags: number, focus: number): number {
  return (pop / 1000) * STAGE_INCOME[stage] * cellFactor(flags) * (focus === FOCUS_CODE.construir ? 1.3 : 1);
}

export function upkeepOf(men: number): number {
  return (men / 1000) * ORDER_COST.upkeepPer1000Month;
}

export function raiseCost(men: number): number {
  return (men / 1000) * ORDER_COST.raisePer1000;
}

/** Fold an economy record into a checksum (quantized). */
export function foldEcon(h: number, r: EconRec): number {
  h = fnv(h, r.id);
  h = fnv(h, Math.round(r.riqueza * 16));
  h = fnv(h, Math.round(r.mao));
  h = fnv(h, Math.round(r.autoridade * 64));
  return h;
}

export function refillMonth(r: EconRec): void {
  const max = MANPOWER_SHARE * r.pop;
  r.maoMax = max;
  if (r.mao < 0) r.mao = max;
  r.mao = Math.min(max, r.mao + (max / MANPOWER_REFILL_MONTHS) * (1 + 0.5 * r.recruitShare));
}

export type FocusMap = Map<SettlementId, number>;
