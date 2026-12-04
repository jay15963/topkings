/**
 * M5 "Unidades e suprimento" (docs/M5-SPEC.md, GDD §6c): unit types, build costs, supply limits and
 * attrition tiers. Pure data + small pure helpers; the state machine lives in ./engine (WarEngine).
 * Owned by sim-units.
 */
import type { PolityId, SettlementId } from "../types";

export type UnitDomain = "land" | "sea";
/** Land unit kinds of Passada A (Ideas may unlock more; navy comes in Passada B). */
export type LandUnitKind =
  | "lanceiros"
  | "arqueiros"
  | "cavaleiros"
  | "colono"
  | "explorador"
  // Unlocked by Ideas (ideas/catalog.ts `unlocks`; research.unitUnlocked gates them).
  | "falange"
  | "carroDeGuerra"
  | "cavalariaPesada"
  | "arqueirosCompostos"
  | "arqueirosMontados"
  // Tribal levy (2026-12-02): the only war unit of a camp or an Aldeia.
  | "guerreiros";
export type UnitTypeId = LandUnitKind;

export interface UnitDef {
  kind: UnitTypeId;
  /** pt-BR singular label ("Lanceiros"). */
  label: string;
  domain: UnitDomain;
  /** Men at full strength. */
  men: number;
  /** Build time, days. */
  days: number;
  /** Riqueza charged when the build starts. */
  riqueza: number;
  /** Mão de obra (manpower) charged when the build starts (colono: people taken from the town instead). */
  mao: number;
  /** People taken from the town (colono). */
  popCost: number;
  /** Combat quality multiplier relative to lanceiros. */
  quality: number;
  /** Counts against the supply limit. */
  military: boolean;
  /** Food eaten per month while alive (colono shows it before building). */
  foodMonth: number;
  /** Riqueza upkeep per month (soldo). */
  upkeepMonth: number;
  /** Minimum settlement stage to build it. */
  minStage: number;
  /** Can be raised at a band's mobile camp too (guerreiros). */
  allowMobile?: boolean;
  /** Vision radius, km (explorador ~3x). */
  visionKm: number;
  /** pt-BR description for tooltips. */
  blurb: string;
}

export const UNIT_DEFS: Record<UnitTypeId, UnitDef> = {
  lanceiros: { kind: "lanceiros", label: "Lanceiros", domain: "land", men: 1000, days: 30, riqueza: 40, mao: 1000, popCost: 0, quality: 1, military: true, foodMonth: 30, upkeepMonth: 4, minStage: 2, visionKm: 60, blurb: "Infantaria de lança: barata, firme na defesa." },
  arqueiros: { kind: "arqueiros", label: "Arqueiros", domain: "land", men: 800, days: 40, riqueza: 55, mao: 800, popCost: 0, quality: 1.15, military: true, foodMonth: 24, upkeepMonth: 5, minStage: 2, visionKm: 70, blurb: "Atiram de longe: ferem mais do que são feridos." },
  cavaleiros: { kind: "cavaleiros", label: "Cavaleiros", domain: "land", men: 500, days: 60, riqueza: 90, mao: 500, popCost: 0, quality: 1.6, military: true, foodMonth: 30, upkeepMonth: 9, minStage: 3, visionKm: 90, blurb: "Cavalaria: rápida e decisiva no choque, cara de manter." },
  colono: { kind: "colono", label: "Colono", domain: "land", men: 1000, days: 20, riqueza: 60, mao: 0, popCost: 1000, quality: 1, military: false, foodMonth: 120, upkeepMonth: 0, minStage: 2, visionKm: 60, blurb: "Gente que parte para fundar uma aldeia. Come muito até assentar." },
  falange: { kind: "falange", label: "Falange", domain: "land", men: 1200, days: 45, riqueza: 70, mao: 1200, popCost: 0, quality: 1.3, military: true, foodMonth: 36, upkeepMonth: 6, minStage: 3, visionKm: 60, blurb: "Muralha de lanças longas em fileiras cerradas." },
  carroDeGuerra: { kind: "carroDeGuerra", label: "Carros de Guerra", domain: "land", men: 400, days: 60, riqueza: 110, mao: 400, popCost: 0, quality: 1.8, military: true, foodMonth: 30, upkeepMonth: 10, minStage: 3, visionKm: 90, blurb: "Carros puxados a cavalo: choque terrível em campo aberto." },
  cavalariaPesada: { kind: "cavalariaPesada", label: "Cavalaria Pesada", domain: "land", men: 500, days: 75, riqueza: 140, mao: 500, popCost: 0, quality: 2.1, military: true, foodMonth: 36, upkeepMonth: 12, minStage: 3, visionKm: 90, blurb: "Cavaleiros couraçados: a carga que decide batalhas." },
  arqueirosCompostos: { kind: "arqueirosCompostos", label: "Arqueiros de Arco Composto", domain: "land", men: 800, days: 45, riqueza: 75, mao: 800, popCost: 0, quality: 1.4, military: true, foodMonth: 24, upkeepMonth: 6, minStage: 2, visionKm: 70, blurb: "Arcos de chifre e tendão: flechas que voam o dobro." },
  arqueirosMontados: { kind: "arqueirosMontados", label: "Arqueiros Montados", domain: "land", men: 600, days: 55, riqueza: 95, mao: 600, popCost: 0, quality: 1.6, military: true, foodMonth: 30, upkeepMonth: 9, minStage: 1, visionKm: 110, blurb: "Flechas a galope: o terror da estepe." },
  guerreiros: { kind: "guerreiros", label: "Guerreiros da Tribo", domain: "land", men: 80, days: 15, riqueza: 8, mao: 80, popCost: 0, quality: 0.8, military: true, foodMonth: 3, upkeepMonth: 1, minStage: 0, allowMobile: true, visionKm: 70, blurb: "Homens do clã com lanças de pau e fundas: baratos, rápidos de reunir, frágeis contra soldados de ofício. Recrutam-se já no Acampamento ou na Aldeia." },
  explorador: { kind: "explorador", label: "Explorador", domain: "land", men: 50, days: 10, riqueza: 15, mao: 50, popCost: 0, quality: 0.5, military: false, foodMonth: 2, upkeepMonth: 1, minStage: 1, visionKm: 180, blurb: "Batedores rápidos que enxergam longe. Também se desgastam." },
};

export const UNIT_KINDS: readonly UnitTypeId[] = ["guerreiros", "lanceiros", "arqueiros", "cavaleiros", "falange", "carroDeGuerra", "cavalariaPesada", "arqueirosCompostos", "arqueirosMontados", "colono", "explorador"];
export const MILITARY_KINDS: readonly UnitTypeId[] = ["guerreiros", "lanceiros", "arqueiros", "cavaleiros", "falange", "carroDeGuerra", "cavalariaPesada", "arqueirosCompostos", "arqueirosMontados"];

/** Unit codes (saved as numbers in the state graph). */
export const UNIT_CODE: Record<UnitTypeId, number> = { lanceiros: 0, arqueiros: 1, cavaleiros: 2, colono: 3, explorador: 4, falange: 5, carroDeGuerra: 6, cavalariaPesada: 7, arqueirosCompostos: 8, arqueirosMontados: 9, guerreiros: 10 };
export const UNIT_OF_CODE: readonly UnitTypeId[] = ["lanceiros", "arqueiros", "cavaleiros", "colono", "explorador", "falange", "carroDeGuerra", "cavalariaPesada", "arqueirosCompostos", "arqueirosMontados", "guerreiros"];

/** Saved unit record (inside WarState.units, keyed by army id). */
export interface UnitRec {
  id: number;
  /** UNIT_CODE. */
  k: number;
  men: number;
  wounded: number;
  maxMen: number;
  home: number;
}

/** A build in a settlement's queue (WarState.builds). */
export interface BuildRec {
  sid: number;
  polity: number;
  k: number;
  start: number;
  done: number;
}

export type AttritionTier = "red" | "yellow" | "green";
export type AttritionReason = "overSupply" | "farFromCities" | "closedTerritory" | "budgetCut" | "budgetLow" | "starving" | "winter";

export const ATTRITION_REASON_BIT: Record<AttritionReason, number> = { overSupply: 1, farFromCities: 2, closedTerritory: 4, budgetCut: 8, budgetLow: 16, starving: 32, winter: 64 };
export const ATTRITION_REASONS: readonly AttritionReason[] = ["overSupply", "farFromCities", "closedTerritory", "budgetCut", "budgetLow", "starving", "winter"];
export const ATTRITION_TIERS: readonly AttritionTier[] = ["green", "yellow", "red"];

/** pt-BR reason text (UI tooltip; numbers come from AttritionInfo). */
export const ATTRITION_REASON_TEXT: Record<AttritionReason, string> = {
  overSupply: "As cidades do reino não sustentam tantas unidades",
  farFromCities: "Longe de cidades que abasteçam",
  closedTerritory: "Território fechado: ninguém abastece aqui",
  budgetCut: "Orçamento do exército cortado",
  budgetLow: "Orçamento do exército apertado",
  starving: "Sem comida",
  winter: "Inverno rigoroso",
};

export const ATTRITION_TIER_TEXT: Record<AttritionTier, string> = {
  green: "Abastecida: feridos se recuperam",
  yellow: "Estável: feridos não se recuperam",
  red: "Desgaste: perde homens aos poucos",
};

export interface AttritionInfo {
  tier: AttritionTier;
  reasons: AttritionReason[];
  /** Military units the realm keeps vs what its cities sustain. */
  supplyUsed: number;
  supplyLimit: number;
}

/** Snapshot row of one unit (ArmyInfo.units and SimSnapshot unit panel). */
export interface UnitInfo {
  id: number;
  kind: UnitTypeId;
  domain: UnitDomain;
  label: string;
  men: number;
  wounded: number;
  maxMen: number;
  home: SettlementId;
  armyId: number;
  /** Colono only: the place where it stands is on the coast (the village would reach the sea). */
  coastal?: boolean;
}

/** A queued build (city window). */
export interface UnitBuildInfo {
  settlementId: SettlementId;
  kind: UnitTypeId;
  startDay: number;
  doneDay: number;
}

/** M5 unit orders (routed to the war module). */
export type UnitOrder =
  | { kind: "buildUnit"; polityId: PolityId; settlementId: SettlementId; unitKind: UnitTypeId }
  | { kind: "cancelBuild"; polityId: PolityId; settlementId: SettlementId; index: number }
  | { kind: "splitArmy"; polityId: PolityId; armyId: number; unitIds: number[] }
  | { kind: "mergeArmies"; polityId: PolityId; armyId: number; intoArmyId: number }
  | { kind: "disbandUnit"; polityId: PolityId; unitId: number }
  | { kind: "colonize"; polityId: PolityId; armyId?: number; unitId?: number }
  // M5 Passada B: fleets (./naval).
  | import("./naval").NavyOrder;

/** Injected dependencies (wired by Simulation / the owners of diplomacy, fog, budget and research). */
export interface UnitHooks {
  /** diplo.canEnter(polity, owner): own land, war, open borders, alliance. Default permissive. */
  canEnter(polity: number, owner: number): boolean;
  /** fog.revealAround(viewer, lon, lat, km). Default no-op. */
  revealAround(polity: number, lon: number, lat: number, km: number): void;
  /** fog.knows(viewer, polity): exploradores seek peoples the realm has not met. Default: known. */
  knows?(viewer: number, polity: number): boolean;
  /** econ.budgetTier(polity, "army"). Default green. */
  budgetTier(polity: number, sector: "army" | "navy"): AttritionTier;
  /** research.unitUnlocked(polity, kind). Default: every kind (Ideas gate the rest). */
  unitUnlocked?(polity: number, kind: UnitTypeId): boolean;
  /** econ.bookExternal(polity, "soldo" | "manutencao", amount). */
  book?(polity: number, kind: "soldo" | "manutencao", amount: number): void;
}

export const DEFAULT_UNIT_HOOKS: UnitHooks = {
  canEnter: () => true,
  revealAround: () => {},
  budgetTier: () => "green",
};

/** Military units one settlement sustains (GDD §6c: proportional to population). */
export function settlementSupply(pop: number, stage: number): number {
  // Every camp or Aldeia sustains one war unit (2026-12-02: tribes and bands can field Guerreiros).
  if (stage < 2) return 1;
  return 1 + Math.floor(pop / 5000);
}

/** Daily rates. */
export const RED_WOUND_PER_DAY = 0.005; // healthy -> wounded in red
export const RED_DIE_PER_DAY = 0.02; // wounded -> dead in red
export const GREEN_HEAL_PER_DAY = 0.03; // wounded -> healthy in green
/** Share of battle/attrition losses that come back as wounded (the rest are dead). */
export const WOUNDED_SHARE = 0.5;
/** Max units per army (keeps the panel readable). */
export const MAX_UNITS_PER_ARMY = 20;
/** Max queued builds per settlement. */
export const MAX_BUILDS_PER_CITY = 4;

export function unitDef(kind: string): UnitDef | null {
  return (UNIT_DEFS as Record<string, UnitDef>)[kind] ?? null;
}

export function tierRank(t: AttritionTier): number {
  return t === "red" ? 2 : t === "yellow" ? 1 : 0;
}

/** Smallest host the AI keeps (below it, hosts melt home): bands and tribes field small Guerreiros bands. */
export const MIN_TRIBAL_HOST_MEN = 40;
/** Smallest real host for a polity stage: Guerreiros bands of a band/tribe count, realms need MIN_ARMY_MEN. */
export function minHostMen(stage: string | null | undefined, minArmyMen: number): number {
  return stage === "band" || stage === "tribe" ? MIN_TRIBAL_HOST_MEN : minArmyMen;
}
