/**
 * M2b "A Coroa: o Lume" contracts of the lume module (docs/M2-SPEC.md §13): Profecia, heroes' deeds,
 * Rascunho hunt/tame, Relicários. Owned by sim-lume (src/game/sim/lume/**). Pure types + constant
 * tables, erasable TS only (runs under node strip-types). The lead moves the public parts (orders,
 * snapshot shapes) into crownTypes.ts when integrating.
 *
 * Units: lon/lat degrees, days = game days since 4000 a.S. day 0, km, men.
 */
import type { RascunhoKind } from "../../core/names";
import type { NoticeCategory } from "../../core/types";
import type { ArmyId, OrderRejectReason, PolityId, SettlementId, SettlementStage } from "../types";

// ---------------------------------------------------------------------------------------------
// Constants (PROPOSED; GDD §8 / M2-SPEC §13)
// ---------------------------------------------------------------------------------------------

export const LUME_COST = {
  prophecyLume: 40,
  prophecyCooldownDays: 5 * 365,
  tameLume: 40,
  reliquaryRiqueza: 200,
  reliquaryLume: 30,
} as const;

/** A prophecy looks this far ahead for known intents (reveals ≥ 1 year ahead: AI keeps war intents ≥ 365 d). */
export const PROPHECY_HORIZON_DAYS = 3 * 365;
/** Neighbours "discover your prophet": their AI war-intent weight vs the prophet's realm ×1.2 for 10 years. */
export const PROPHET_EXPOSED_DAYS = 10 * 365;
export const PROPHET_AI_WEIGHT = 1.2;

/** Relicário: Lume capacity; a cidade (stage 3) or more. */
export const RELIQUARY_CAPACITY = 100;
export const RELIQUARY_MIN_STAGE: SettlementStage = 3;

/** Hunting / taming range: the army must stand within this of the Rascunho. */
export const RASCUNHO_REACH_KM = 80;
/** Live power a slain Rascunho takes from the region's nearest Nascente. */
export const HUNT_NASCENTE_DIM = 0.3;
/** Legado ("Memória") points. */
export const LEGADO_HUNT = 10;
export const LEGADO_TAME = 15;
export const LEGADO_RELIQUARY = 5;
export const LEGADO_SEMIDEUS = 25;

/** Rascunho strength by kind, in men-equivalents of quality 1 (PROPOSED). */
export const RASCUNHO_STRENGTH: Record<RascunhoKind, number> = {
  lobos: 6000,
  vurme: 9000,
  serpe: 10000,
  ilhamar: 12000,
  colosso: 16000,
};
/** Tamed form by kind: a unique unit (Lobos-Tormenta fast, Colosso siege-breaker) or the Ermo's guardian. */
export const TAMED_FORM: Record<RascunhoKind, TamedForm> = {
  lobos: "unit",
  colosso: "unit",
  vurme: "guardian",
  serpe: "guardian",
  ilhamar: "guardian",
};

/** Heroes per realm (Decision 20). */
export const MAX_HEROES_PER_REALM = 3;
/** Deed weights; a hero whose score reaches SEMIDEUS_SCORE becomes a Semideus at death. */
export const DEED_SCORE: Record<DeedKind, number> = { battle: 3, siege: 3, city: 2, rascunho: 5 };
/** Score an army must reach before a hero is born from it (one battle/siege/Rascunho deed; two cities). */
export const HERO_BIRTH_SCORE = 3;
export const SEMIDEUS_SCORE = 12;
/** "battle won at ≥ 1:1.5 odds": enemy men / own men must be at least this. */
export const HEROIC_ODDS = 1.5;
/** Hero bonuses on the attached army (sim-war reads `heroBonus`). */
export const HERO_BONUS = { quality: 0.15, morale: 0.1, zocKm: 5 } as const;

// ---------------------------------------------------------------------------------------------
// Records
// ---------------------------------------------------------------------------------------------

export type DeedKind = "battle" | "siege" | "city" | "rascunho";
export interface Deed {
  kind: DeedKind;
  day: number;
  lon: number;
  lat: number;
  /** pt-BR short line for the hero card: "Venceu no Vau Cinzento contra o dobro". */
  text: string;
}

export type HeroTrait = "bravo" | "astuto" | "incansavel" | "devoto" | "cacador";
export const HERO_TRAIT_LABEL: Record<HeroTrait, string> = {
  bravo: "Bravo",
  astuto: "Astuto",
  incansavel: "Incansável",
  devoto: "Devoto do Lume",
  cacador: "Caçador",
};

export interface HeroInfo {
  id: number;
  /** "Ithra Venn". */
  name: string;
  /** "a Lança do Vau". */
  epithet: string;
  polityId: PolityId;
  /** Army the hero rides with (0 = none). */
  armyId: ArmyId;
  traits: HeroTrait[];
  bornDay: number;
  /** Pre-rolled day of natural death (folded; never shown). */
  deathDay: number;
  deeds: Deed[];
  /** Σ DEED_SCORE. */
  score: number;
  /** Score ≥ SEMIDEUS_SCORE: becomes a Semideus at death. */
  semideus: boolean;
  alive: boolean;
  diedDay: number;
}

/** A Semideus' tomb (fixed km, gold; +loyalty/+legitimacy within 200 km — applied by sim-crown). */
export interface TombInfo {
  heroId: number;
  name: string;
  polityId: PolityId;
  lon: number;
  lat: number;
  day: number;
}

export type ProphecyKind = "war" | "rulerDeath" | "secession" | "fade" | "siege" | "silence";
/** An intent already decided in the world (passed in by crown/AI/society; never forked). */
export interface KnownIntent {
  kind: Exclude<ProphecyKind, "silence">;
  /** Absolute game day the event is due. */
  day: number;
  lon: number;
  lat: number;
  /** pt-BR names: who acts ("Toruma") and what is touched ("Vessa", the ruler's name, a Nascente's name). */
  actor: string;
  target: string;
}

export interface ProphecyVision {
  id: number;
  polityId: PolityId;
  kind: ProphecyKind;
  /** Day the vision was had. */
  madeDay: number;
  /** Day the foreseen event is due (= madeDay for "silence"). */
  eventDay: number;
  lon: number;
  lat: number;
  /** Notice title / Chronicle line (pt-BR). */
  title: string;
  text: string;
  category: NoticeCategory;
}

export type TamedForm = "unit" | "guardian";
export type RascunhoFateState = "slain" | "tamed";
export interface RascunhoFate {
  rascunhoId: number;
  kind: RascunhoKind;
  state: RascunhoFateState;
  polityId: PolityId;
  day: number;
  form: TamedForm | null;
  /** Unique unit spawned (0 = none / guardian). */
  armyId: ArmyId;
}

export interface HuntResult {
  kind: "hunt" | "tame";
  rascunhoId: number;
  armyId: ArmyId;
  polityId: PolityId;
  day: number;
  success: boolean;
  /** Share of men lost by the army (0..1). */
  lossFrac: number;
  /** Nascente dimmed by a slaying (−1 = none). */
  nascenteId: number;
  form: TamedForm | null;
  /** pt-BR Chronicle/notice line. */
  title: string;
  text: string;
  lon: number;
  lat: number;
}

export interface ReliquaryInfo {
  id: number;
  settlementId: SettlementId;
  polityId: PolityId;
  name: string;
  lon: number;
  lat: number;
  builtDay: number;
  /** 0..RELIQUARY_CAPACITY. */
  lume: number;
  /** Always true: Relicários keep their gold through the Silêncio sweep (render reads this). */
  survivesSilence: true;
}

// ---------------------------------------------------------------------------------------------
// Orders (to be merged into the Order union of crownTypes.ts)
// ---------------------------------------------------------------------------------------------

export type LumeOrder =
  | { kind: "prophecy"; polityId: PolityId }
  | { kind: "hunt"; polityId: PolityId; armyId: ArmyId; rascunhoId: number }
  | { kind: "tame"; polityId: PolityId; armyId: ArmyId; rascunhoId: number }
  | { kind: "buildReliquary"; polityId: PolityId; settlementId: SettlementId }
  | { kind: "storeLume"; polityId: PolityId; settlementId: SettlementId; amount: number }
  | { kind: "assignHero"; polityId: PolityId; heroId: number; armyId: ArmyId };
export type LumeOrderKind = LumeOrder["kind"];
export const LUME_ORDER_KINDS: readonly LumeOrderKind[] = ["prophecy", "hunt", "tame", "buildReliquary", "storeLume", "assignHero"];

export interface LumeOrderResult {
  ok: boolean;
  reason?: OrderRejectReason;
  /** prophecy → vision id; buildReliquary → reliquary id; tame (unit) → army id. */
  createdId?: number;
}

/** Snapshot view (render/UI). All arrays sorted by id. */
export interface LumeSnapshot {
  heroes: HeroInfo[];
  tombs: TombInfo[];
  reliquaries: ReliquaryInfo[];
  rascunhoFates: RascunhoFate[];
  /** Visions of the viewer's realm (newest last, ≤ 8). */
  visions: ProphecyVision[];
  /** Day the viewer's next prophecy is available (0 = now). */
  prophecyReadyDay: number;
  /** Legado "Memória" points of the viewer's realm. */
  legado: number;
}

// ---------------------------------------------------------------------------------------------
// Narrow dependencies (Simulation wires them from bridge / war / crown / world)
// ---------------------------------------------------------------------------------------------

export interface LumeArmyView {
  id: ArmyId;
  polityId: PolityId;
  men: number;
  quality: number;
  morale: number;
  lon: number;
  lat: number;
  /** In battle, besieging, retreating or embarked: cannot hunt/tame. */
  busy: boolean;
}
export interface LumeSettlementView {
  id: SettlementId;
  polityId: PolityId;
  stage: SettlementStage;
  lon: number;
  lat: number;
  name: string;
}
export interface LumeRascunhoView {
  id: number;
  kind: RascunhoKind;
  name: string;
  lon: number;
  lat: number;
  ermoId: number;
}
export interface LumeNascenteView {
  id: number;
  lon: number;
  lat: number;
  /** Polity holding it (0 = free). */
  holder: PolityId;
  /** Live power 0..1. */
  live: number;
}

export interface LumeDeps {
  /** World seed (number). Every roll derives a stateless stream from it + stable keys: nothing to save. */
  seed: number;
  lume(polity: PolityId): number;
  /** False (nothing spent) if the realm has less. */
  spendLume(polity: PolityId, amount: number): boolean;
  riqueza(polity: PolityId): number;
  spendRiqueza(polity: PolityId, amount: number): boolean;
  army(id: ArmyId): LumeArmyView | null;
  /** Hunt losses / failed taming: men × (1 − lossFrac), morale set to ≤ `morale`. */
  damageArmy(id: ArmyId, lossFrac: number, morale: number, day: number): void;
  settlement(id: SettlementId): LumeSettlementView | null;
  rascunho(id: number): LumeRascunhoView | null;
  nascentes(): readonly LumeNascenteView[];
  /** Live −delta on a Nascente (society/field owns it). */
  dimNascente(id: number, delta: number, day: number): void;
  /** Intents already decided that a prophecy of `polity` may see (AI wars vs it, its ruler's death…). */
  knownIntents(polity: PolityId, day: number): readonly KnownIntent[];
  /** Optional: name word in the polity's language (bridge.word). Fallback: built-in syllables. */
  word?(polity: PolityId, seed: number): string;
  /** Optional: spawn a tamed unique unit (sim-war). Returns its ArmyId (0 = could not). */
  spawnTamedUnit?(polity: PolityId, kind: RascunhoKind, lon: number, lat: number, day: number): ArmyId;
}
