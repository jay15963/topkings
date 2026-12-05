/**
 * The war machine (docs/M2-SPEC.md §2.4–2.10), owned by sim-war: unit slot store (SoA typed arrays,
 * ids monotonic, iteration in id order), HPA* plans with a work budget for the AI, marching along
 * string-pulled waypoints, zones of control (spatial hash), postures Marcha/Defender (+ Seguir),
 * food, battles (bubble, reinforcements, daily Lanchester, acts, reserves, retreat, pursuit), the
 * realm economy, snapshots (`armies(viewer)` with view-only `seen`, route deltas, alerts), checksum
 * and save/resume.
 *
 * After a battle (round 2): a DECISIVE loser (broke, routed, or lost ≥ 35 % of its men) marches home
 * (un-engageable on the way, ≤ 60 days) and regroups 30 days (never initiates; AI hosts keep the
 * `retreating` flag so the war AI leaves them alone; a player order ends the player's regroup); a host
 * that cannot reach home from foreign land disperses; AI remnants below MIN_ARMY_MEN melt back into
 * their town. The same two hosts fight at most CLASH_CAP battles around one site per season (then the
 * weaker one withdraws, unless the player re-commits the attacker). The monthly books are closed over
 * the month (econStep) so no month boundary scans every settlement at once.
 *
 * Spectator mode (no dynasty ever): `active` stays false, every phase returns at once and the
 * checksum folds nothing → the M1 history is bit-identical. Everything below is deterministic:
 * seeded streams per (purpose, id, day), fixed iteration order, + − × ÷ sqrt in state code (the
 * heading for the snapshot uses atan2: view only).
 */
import { createRng, mixSeed, type Rng } from "../../core/names";
import {
  AI_REPLAN_MIN_DAYS,
  ARMY_FLAG,
  ARMY_FOOD_DAYS,
  BATTLE_BUBBLE_ZOC,
  BATTLE_MAX_DAYS,
  EMBARK_DAYS,
  EMBARKED_DEFENSE,
  FOCUS_LABEL,
  MAX_ARMIES_BY_STAGE,
  MAX_COLONISTS_PER_REALM,
  MAX_UNITS_WORLD,
  MANPOWER_SHARE,
  MIN_ARMY_MEN,
  ORDER_COST,
  PLAN_BUDGET_CARRY,
  PLAN_BUDGET_PER_DAY,
  POSTURES,
  ORDER_REJECT_TEXT,
  RIVER_CROSS_DAYS,
  SIM_CELLS,
  SIM_H,
  SIM_W,
  STARVING_LOSS_PER_DAY,
  TERRAIN,
  marchKmPerDay,
  simCellOf,
  simLatOf,
  simLonOf,
  zocKm,
  type ArmyInfo,
  type ArmySeason,
  type ArmySupply,
  type ArmyRoute,
  type BattleInfo,
  type BattleOutcome,
  type BattleSide,
  type ChronicleEvent,
  type LineageId,
  type Order,
  type OrderRejectReason,
  type PeaceTerms,
  type PolityId,
  type Posture,
  type RealmEconomy,
  type SettlementFocus,
  type RouteQuery,
  type RoutePlan,
  type RouteSegment,
  type RouteSegmentKind,
  type SiegeInfo,
  type SiegeState,
  type ProdigyKind,
  type SettlementStage,
  COLONIST_MEN,
  FIELD_FLAG,
  type StateCodec,
  type StateReader,
  type StateWriter,
  type TerrainClass,
  type WarAlert,
  type WarContext,
} from "../types";
import { foundRefusalText, type FoundRefusal } from "../society/territory";
import type { WarBridge } from "../society/bridge";
import type { Polity, Settlement } from "../society/model";
import { GraphReader, GraphWriter } from "../society/codec";
import { clamp, dcosDeg, fnv, kmBetween, KM_PER_DEG, wrapDLon } from "../society/dmath";
import { yearPhrase } from "../society/naming";
import { REVOLT_CRIT } from "../society/tuning";
import { COLONY_RING, LAND_BLOCK, LAND_H, LAND_W, landBlockOf } from "../world/fog";
import { FOCUS_CODE, FOCUS_OF_CODE, foldEcon, newEconRec, raiseCost, refillMonth, settlementIncome, upkeepOf, type EconRec } from "./economy";
import { battleName, battlePlace, colonistsName, emPlace, hostName, menPt } from "./names";
import { CK_BIG_RIVER, CK_SEA, MinHeap, PathPlanner } from "./path";
import { placeCrossingLegs } from "./legs";
import { ATTRITION_REASON_BIT, ATTRITION_REASONS, ATTRITION_TIERS, DEFAULT_UNIT_HOOKS, GREEN_HEAL_PER_DAY, MAX_BUILDS_PER_CITY, MAX_UNITS_PER_ARMY, MILITARY_KINDS, minHostMen, RED_DIE_PER_DAY, RED_WOUND_PER_DAY, settlementSupply, UNIT_CODE, UNIT_DEFS, UNIT_OF_CODE, unitDef, WOUNDED_SHARE, type AttritionInfo, type BuildRec, type UnitBuildInfo, type UnitHooks, type UnitInfo, type UnitOrder, type UnitRec, type UnitTypeId } from "./units";
import { NavyEngine, newNavyState, type CargoRec, type NavyHost, type NavyOrder, type NavyState } from "./naval";
import { RASCUNHO_ACTS, RASCUNHO_EVENT_CHANCE, RASCUNHO_REACH_KM, SEASON, seasonAt, seasonAttrition, seasonMarch, SUPPLY_EVERY_DAYS, SUPPLY_FOOD_PER_DAY, SUPPLY_KM, UNSUPPLIED_LOSS_PER_DAY } from "./depth";

/** Daily loss share of a host on mountain / glacier cells outside its realm (PROPOSED). */
const MOUNTAIN_LOSS_PER_DAY = 0.004;
/** SEASON code → snapshot name. */
const SEASON_NAMES: ArmySeason[] = [];
SEASON_NAMES[SEASON.none] = "none";
SEASON_NAMES[SEASON.winter] = "winter";
SEASON_NAMES[SEASON.monsoon] = "monsoon";
SEASON_NAMES[SEASON.harshWinter] = "harshWinter";

type Result = { ok: boolean; reason?: OrderRejectReason; createdId?: number };

const DAYS_PER_YEAR = 365;

const MAX = MAX_UNITS_WORLD;
/** Movement sub-step (km): a unit re-reads its cell's speed and transitions at least this often. */
const SUB_KM = 12;
const RETREAT_DAYS = 5;
/** A routed host marches home for at most this long (it cannot be engaged on the way). */
const RETREAT_MAX_DAYS = 60;
/** A loss is decisive when the loser lost at least this share of the men it brought (or broke/routed). */
const DECISIVE_LOSS = 0.35;
/** After a decisive defeat the host regroups this long (does not initiate battle; AI hosts take no orders). */
const REGROUP_DAYS = 30;
/** After a narrow defeat / a withdrawal. */
const REGROUP_SHORT_DAYS = 15;
/**
 * A realm fights one enemy host at most this many battles around one site within CLASH_SEASON_DAYS
 * (keyed by (attacking realm, defending host), so taking turns with several hosts, or spacing the
 * visits, never dodges it)…
 */
const CLASH_CAP = 3;
const CLASH_SEASON_DAYS = 120;
/** …where "one site" = within this many km of an earlier battle of the pair. */
const CLASH_SITE_KM = 120;
/**
 * Ward: once an AI host breaks off at an enemy host's own town (a beaten host regrouping there, or the
 * clash cap), its realm leaves that site alone this long: no AI-started battle within WARD_KM of it and
 * no AI move order into it (no storming of towns before sieges, M2a-2).
 */
const WARD_DAYS = 60;
const WARD_KM = 60;
/** A host stands "at its own town" (shelter) within this many km of an own settlement, on own land. */
const SHELTER_KM = 15;
/** Exploradores below this share of their full strength stop exploring and head home. */
const SCOUT_HOME_FRAC = 0.6;
/** AI exploradores alive or queued in the whole world at most (perf). */
const AI_SCOUTS_MAX = 32;
/** AI exploradores look for unknown peoples within this many km of their home town (GDD §6h.1). */
const AI_SCOUT_REACH_KM = 900;
/** An AI explorador heads home after this many days in the field (bounds a hunt that cannot get through). */
const AI_SCOUT_DAYS = 4 * 365;
/**
 * GDD §6h.1 "Exploração por mar": a fresh AI explorador with nothing to find on its own land mass waits
 * this long at home for the naval AI to ship it (then melts away); one held by the naval AI (the
 * delegated bit on an AI realm's scout) is never retired while on that errand (≤ AI_SCOUT_DAYS).
 */
const AI_SEA_SCOUT_WAIT = 60;
/** Unknown land across the water a sea explorer may be sent to (km from the port). */
const AI_SEA_SCOUT_LAND_KM = 700;
/** An AI explorador put ashore abroad roams unknown land this long after landing when no people is left. */
const AI_SEA_SCOUT_ROAM_DAYS = 540;
/**
 * A land wish (GDD §6h.1 "Mapa conhecido da IA") sends AI exploradores to unknown blocks inside the
 * asking Vila's colony ring (COLONY_RING cells) plus this many cells of slack.
 */
const AI_SCOUT_RING_SLACK = 2;
/** GDD §6f: a host this close to its own town, standing, is its garrison (society/tuning GARRISON_KM). */
const GARRISON_KM = 22;
/**
 * GDD §6h.1 "Exército da IA" (2026-12-05): the AI's units per role, best first (line, missile, shock),
 * the share of each role in its hosts, and the role of each unit code (UNIT_OF_CODE order).
 */
const AI_ROLE_UNITS: readonly (readonly UnitTypeId[])[] = [
  ["falange", "lanceiros", "guerreiros"],
  ["arqueirosCompostos", "arqueiros"],
  ["cavalariaPesada", "carroDeGuerra", "cavaleiros", "arqueirosMontados"],
];
const AI_ROLE_SHARE = [0.5, 0.3, 0.2];
// lanceiros, arqueiros, cavaleiros, colono, explorador, falange, carroDeGuerra, cavalariaPesada, arqueirosCompostos, arqueirosMontados, guerreiros
// (-1: civilian, not counted in the mix)
const AI_ROLE_OF = [0, 1, 2, -1, -1, 0, 2, 2, 1, 2, 0];
/** An AI town critical this many months with no host of its own recruits one (aiUnits; rising.ts sends one after as many). */
const AI_GARRISON_MONTHS = 6;
/** A realm out of real wars, bleeding coins with less than this in the treasury, sends an idle host home. */
const AI_DISBAND_RIQUEZA = 100;
/** An AI host sent home to resupply regroups at least this long after its ETA (the war AI leaves it be). */
const RESUPPLY_DAYS = 5;
const DRAW_DISENGAGE_DAYS = 3;
/** A draw sends home the side whose morale trails by more than this. */
const DRAW_RETREAT_MORALE = 0.05;
/** At BATTLE_MAX_DAYS a side ahead in morale by at least this wins the field (else a draw). */
const DECIDE_MORALE_GAP = 0.12;
/** Units below this many men are destroyed. */
const DEAD_MEN = 100;
/** Riqueza floor (bankruptcy): monthly upkeep cannot push a realm's treasury below this. */
const RIQUEZA_FLOOR = -50;
/** A tamed Rascunho fights as a small, terrible host (quality ×4 of a levy). */
const TAMED_MEN = 400;
const TAMED_QUALITY = 4;
const TAMED_LABEL: Record<string, string> = {
  serpe: "A Serpe-Abissal domada",
  colosso: "O Colosso de Basalto domado",
  vurme: "O Vurme Ígneo domado",
  lobos: "Os Lobos-Tormenta domados",
  ilhamar: "A Ilhamar domada",
};
const SEEN_KM = 300;
/** The monthly books are closed over this many days (the shortest month has 30). */
const ECON_DAYS = 28;
/** Lazy legs: abstract hops refined per leg for AI plans. */
const LAZY_HOPS = 3;
/** Spatial hash buckets of 4×4 cells. */
const HB = 4;
const HW = SIM_W / HB;
const HH = SIM_H / HB;
/** View-only "seen" bins of 8×8 cells. */
const VB = 8;
const VW = SIM_W / VB;
const VH = SIM_H / VB;
/** A host this close to an enemy town invests it (about half a cell). */
const SIEGE_KM = 22;
/** Walls, garrison cap and food days by settlement stage (docs/M2-SPEC.md §2.7). */
const WALL_HP = [0, 0, 20, 60, 120];
const GARRISON_CAP = [100, 300, 1500, 5000, 15000];
const SIEGE_FOOD = [15, 30, 60, 90, 120];
/** An idle AI host on enemy land seeks enemy towns this many cells / km around it. */
const SEEK_CELLS = 4;
const SEEK_KM = 160;
/** Hosts engage within this multiple of the wider ZOC (they meet and fight, they do not slide past). */
const ENGAGE_MUL = 1.5;
/** Widest ZOC (search radius for colonist capture). */
const ZOC_REACH = 60;

/** The settlement fields the siege code reads. */
type TownView = Readonly<{ id: number; cell: number; lon: number; lat: number; stage: number; pop: number; polity: number; name: string }>;

/** City focus entries pack the owner with the code (a focus never survives a change of owner). */
function focusCode(v: number): number {
  return v & 7;
}
function focusOwner(v: number): number {
  return v >>> 3;
}

const POSTURE_CODE: Record<Posture, number> = { marcha: 0, defender: 1, guardar: 2, saquear: 3, seguir: 4 };

/** Per-unit committed route. Points lon-unwrapped (first = where the unit stood). */
interface RouteRec {
  px: number[];
  py: number[];
  pkm: number[];
  seg: number;
  segKm: number;
  /** Abstract cells still to refine (AI lazy legs). */
  pending: number[];
  destLon: number;
  destLat: number;
  plan: RoutePlan;
}

interface SideRec {
  polities: number[];
  armies: number[];
  menStart: number;
  reserves: number;
  morale: number;
  losses: number;
  committed: boolean;
  retreating: boolean;
}

interface BattleRec {
  id: number;
  warId: number;
  cell: number;
  lon: number;
  lat: number;
  radiusKm: number;
  startDay: number;
  days: number;
  terrain: number;
  river: boolean;
  name: string;
  side: SideRec[];
  ended: boolean;
  outcome: BattleOutcome;
  log: { day: number; men: [number, number]; losses: [number, number]; morale: [number, number] }[];
  /** Prodígio worked by each side (card). */
  prod?: [ProdigyKind | null, ProdigyKind | null];
  /** Tormenta: side index whose losses are ×1.5 until `stormUntil`. */
  stormSide?: number;
  stormUntil?: number;
}

interface WarTally {
  battles: number;
  by: Map<number, number[]>;
}

/** War score inputs of one war, per camp ([attackers, defenders]); see WarEngine.warStats. */
/** One row of WarEngine.armiesLite (AI view: no supply/route/seen). busy = in battle, retreating or besieging. */
export interface ArmyLite {
  id: number;
  polity: number;
  lon: number;
  lat: number;
  men: number;
  busy: boolean;
}

export interface WarStats {
  battles: number;
  won: [number, number];
  menLost: [number, number];
  /** Enemy settlements held (M2a-1: an own army stands on them, inside its ZOC) and their people. */
  occSettlements: [number, number];
  occPop: [number, number];
  /** Enemy cells marked in the occupation overlay (M2a-2; 0 until occupation lands). */
  occCells: [number, number];
  /** Live population of each camp. */
  pop: [number, number];
  /** The enemy capital is held (an own army stands on it and no hostile army defends it). */
  capitalHeld: [boolean, boolean];
}

interface PlanReq {
  slot: number;
  armyId: number;
  toLon: number;
  toLat: number;
  day: number;
}

/** All mutable sim state of the war module (saved whole by the codec). */
interface WarState {
  active: boolean;
  nextArmyId: number;
  nextBattleId: number;
  budget: number;
  revCounter: number;
  used: Uint8Array;
  id: Int32Array;
  kind: Uint8Array;
  polity: Int32Array;
  men: Float64Array;
  menMax: Float64Array;
  morale: Float64Array;
  quality: Float64Array;
  food: Float64Array;
  posture: Uint8Array;
  targetArmy: Int32Array;
  targetSettlement: Int32Array;
  flags: Int32Array;
  lon: Float64Array;
  lat: Float64Array;
  cell: Int32Array;
  home: Int32Array;
  raised: Int32Array;
  battle: Int32Array;
  retreatUntil: Int32Array;
  wait: Float64Array;
  routeRev: Int32Array;
  routeKm: Float64Array;
  speed: Float64Array;
  arriveDay: Float64Array;
  ordinal: Int32Array;
  lastPlan: Int32Array;
  /** People taken from the home settlement when raised (disband gives 80 % of it back). */
  drawn: Float64Array;
  /** Regrouping after a defeat until this day: never initiates a battle (AI hosts take no orders). */
  regroupUntil: Int32Array;
  /** Last day the player gave this host a move/posture order (re-commit: lifts the clash cap). */
  commitDay: Int32Array;
  /**
   * Clash memory (cap): one record per host per battle, `p` = the lead realm of the OTHER side, `x` = the
   * host; last CLASH_SEASON_DAYS, oldest first.
   */
  clashes: { p: number; x: number; lon: number; lat: number; day: number }[];
  /** Wards (WARD_DAYS cooldowns): realm `p` leaves the site around (lon, lat) alone until `until`. Oldest first. */
  wards: { p: number; x: number; lon: number; lat: number; until: number }[];
  /** Slots in id order. */
  order: number[];
  names: string[];
  routes: (RouteRec | null)[];
  queue: PlanReq[];
  battles: BattleRec[];
  /**
   * Battles that ended today or yesterday (BattleInfo copies). battles() lists them by DAY, not by
   * caller, so the AI (which reads battles() too) sees the same thing whatever the snapshot cadence.
   */
  ended: { day: number; info: BattleInfo }[];
  econ: Map<number, EconRec>;
  focus: Map<number, number>;
  /** Economy spread over the month: next index of the society polity list to close (econStep). */
  econCursor: number;
  /** Per war: battles fought and, per polity, [battles won, battles lost, men lost, enemy men killed]. */
  tally: Map<number, WarTally>;
  month: number;
  occupationRev: number;
  /** Planner LRU cache (affects AI routes: part of the state). */
  pathCache: Map<number, Int32Array>;
  /** Battles fought per place name (ordinal names: "Segunda Batalha de …"). */
  battleSites: Map<string, number>;
  // ---- M2a-2 / M2a-3 (sieges, occupation, colonists, Prodígios, Guardar/Saquear) ----
  nextSiegeId: number;
  sieges: SiegeRec[];
  /** Sieges that ended today or yesterday (SiegeInfo copies, by day like `ended`). */
  siegeEnded: { day: number; info: SiegeInfo }[];
  /** Occupier per cell (the engine's `occupation` array, attached at save time). */
  occ: Uint16Array | null;
  occCount: number;
  /** Guardar área anchor per slot. */
  guardLon: Float64Array;
  guardLat: Float64Array;
  /** Ravaged cells (Saquear): cell → day the land recovers. */
  ravaged: Map<number, number>;
  /** Prodígio cooldown per polity: day it is ready again. */
  prodReady: Map<number, number>;
  /** Last sim day seen by daily() (M2b; absent in older saves). */
  lastDay?: number;
  // ---- M3 (supply, seasons, Rascunhos ATIVOS; absent in older saves) ----
  /** Per slot: 1 = inside a friendly supply radius (cached, re-evaluated every SUPPLY_EVERY_DAYS). */
  supplyOk?: Uint8Array;
  /** Per slot: day the supply was last evaluated. */
  supplyAt?: Int32Array;
  /** Rascunho events fired so far. */
  rascEvents?: number;
  // ---- M5 sim-units (codec v3) ----
  /** Units per army id. */
  units: Map<number, UnitRec[]>;
  nextUnitId: number;
  /** Build queues (all settlements; per-city order = array order). */
  builds: BuildRec[];
  /** Per slot: attrition tier (0 green, 1 yellow, 2 red) and ATTRITION_REASON_BIT bits. */
  attTier: Uint8Array;
  attWhy: Int32Array;
  /** Per polity: [military units, supply limit] (monthly). */
  cap: Map<number, number[]>;
  // ---- M5 Passada B navy-core (codec v4) ----
  navy: NavyState;
}

interface SiegeRec {
  id: number;
  warId: number;
  sid: number;
  cell: number;
  lon: number;
  lat: number;
  stage: number;
  name: string;
  att: number;
  def: number;
  armies: number[];
  startDay: number;
  wallHp: number;
  wallMax: number;
  garrison: number;
  garMax: number;
  food: number;
  state: SiegeState;
  lastAssault: number;
  ended: boolean;
}

function newState(): WarState {
  return {
    active: false,
    nextArmyId: 1,
    nextBattleId: 1,
    budget: 0,
    revCounter: 0,
    used: new Uint8Array(MAX),
    id: new Int32Array(MAX),
    kind: new Uint8Array(MAX),
    polity: new Int32Array(MAX),
    men: new Float64Array(MAX),
    menMax: new Float64Array(MAX),
    morale: new Float64Array(MAX),
    quality: new Float64Array(MAX),
    food: new Float64Array(MAX),
    posture: new Uint8Array(MAX),
    targetArmy: new Int32Array(MAX),
    targetSettlement: new Int32Array(MAX),
    flags: new Int32Array(MAX),
    lon: new Float64Array(MAX),
    lat: new Float64Array(MAX),
    cell: new Int32Array(MAX),
    home: new Int32Array(MAX),
    raised: new Int32Array(MAX),
    battle: new Int32Array(MAX),
    retreatUntil: new Int32Array(MAX),
    wait: new Float64Array(MAX),
    routeRev: new Int32Array(MAX),
    routeKm: new Float64Array(MAX),
    speed: new Float64Array(MAX),
    arriveDay: new Float64Array(MAX),
    ordinal: new Int32Array(MAX),
    lastPlan: new Int32Array(MAX).fill(-99999),
    drawn: new Float64Array(MAX),
    regroupUntil: new Int32Array(MAX),
    commitDay: new Int32Array(MAX).fill(-99999),
    clashes: [],
    wards: [],
    order: [],
    names: new Array<string>(MAX).fill(""),
    routes: new Array<RouteRec | null>(MAX).fill(null),
    queue: [],
    battles: [],
    ended: [],
    econ: new Map(),
    focus: new Map(),
    tally: new Map(),
    econCursor: 0,
    month: 0,
    occupationRev: 0,
    pathCache: new Map(),
    battleSites: new Map(),
    nextSiegeId: 1,
    sieges: [],
    siegeEnded: [],
    occ: null,
    occCount: 0,
    guardLon: new Float64Array(MAX),
    guardLat: new Float64Array(MAX),
    ravaged: new Map(),
    prodReady: new Map(),
    supplyOk: new Uint8Array(MAX),
    supplyAt: new Int32Array(MAX).fill(-99999),
    rascEvents: 0,
    units: new Map(),
    nextUnitId: 1,
    builds: [],
    attTier: new Uint8Array(MAX),
    attWhy: new Int32Array(MAX),
    cap: new Map(),
    navy: newNavyState(),
  };
}

const EMPTY_ALERTS: WarAlert[] = [];
const EMPTY_ROUTES: ArmyRoute[] = [];
const EMPTY_BATTLES: BattleInfo[] = [];
const EMPTY_SIEGES: SiegeInfo[] = [];

function yearASOf(day: number): number {
  return 4000 - Math.floor(day / DAYS_PER_YEAR);
}

/** Local km between two lon/lat points (lon may be unwrapped). */
function segKm(lonA: number, latA: number, lonB: number, latB: number): number {
  const dx = (lonB - lonA) * KM_PER_DEG * dcosDeg((latA + latB) * 0.5);
  const dy = (latB - latA) * KM_PER_DEG;
  return Math.sqrt(dx * dx + dy * dy);
}

/** Unwrapped lon of a unit along its route. */
function routeLon(r: RouteRec): number {
  const i = r.seg;
  if (i >= r.px.length - 1) return r.px[r.px.length - 1];
  const len = r.pkm[i + 1] - r.pkm[i];
  return r.px[i] + (r.px[i + 1] - r.px[i]) * (len > 0 ? r.segKm / len : 0);
}

function wrapLon(lon: number): number {
  return wrapDLon(lon);
}

/** Scratch of the movement integrator (live and dry runs share the code). */
interface MoveScratch {
  seg: number;
  segKm: number;
  routeKm: number;
  cell: number;
  wait: number;
  emb: boolean;
  lon: number;
  lat: number;
  food: number;
  days: number;
  stoppedByZoc: boolean;
  arrived: boolean;
}

/** The narrow slice of the Lume module (src/game/sim/lume) the war calls into. */
export interface WarLumeHooks {
  recordBattleWon(armyId: number, polityId: number, ownMen: number, enemyMen: number, day: number, lon: number, lat: number, place: string): unknown;
  recordDeed(armyId: number, polityId: number, kind: "battle" | "siege" | "city" | "rascunho", day: number, lon: number, lat: number, place: string): unknown;
  armyGone(armyId: number, day: number, destroyed: boolean): void;
  heroBonus(armyId: number): { quality: number; morale: number; zocKm: number } | null;
}

/** Node budget of the closed-border detour (player routes only). */
const DETOUR_MAX_WORK = 250_000;
/** Largest pocket the detour's fail-fast flood explores from each end (cells). */
const DETOUR_POCKET = 24_000;

/** Founding refusal (society/territory.ts) → order rejection reason. */
const FOUND_REJECT: Record<FoundRefusal, OrderRejectReason> = {
  land: "foundLand",
  ermo: "foundErmo",
  rascunho: "foundRascunho",
  foreign: "foundForeign",
  nearCity: "foundNearCity",
  onNode: "foundOnNode",
};

export class WarEngine {
  readonly ctx: WarContext;
  readonly bridge: WarBridge | null;
  readonly planner: PathPlanner;
  S: WarState = newState();
  /** M4 econ-integration: equipment → quality (0.7..1) and recruit consumption (armas/tecidos). */
  econHooks: {
    qualityMul(polity: number): number;
    onRecruit(polity: number, men: number): void;
    /** M4 ledger (view only): Tesouro moves made here, shown in the Orçamento. */
    book?(polity: number, kind: "saque" | "ordem", amount: number): void;
    /** M5 Orçamento por setor: soldo multiplier of the army budget (sim-budget). */
    budgetWageMul?(polity: number, sector: "army" | "navy"): number;
  } | null = null;
  readonly occupation = new Uint16Array(SIM_CELLS);
  /** Scratch of the closed-border detour A* (allocated on first use; not state). */
  private detG: Float64Array | null = null;
  private detPrev: Int32Array | null = null;
  private detStamp: Uint32Array | null = null;
  private detHeap: MinHeap | null = null;
  private detGen = 0;
  private detQueue = new Int32Array(DETOUR_POCKET + 8);
  private seed: number;
  private slotOf = new Map<number, number>();
  // view-only
  private sentRev = new Int32Array(MAX);
  private sentName: string[] = new Array<string>(MAX).fill("");
  private sentId = new Int32Array(MAX);
  private alerts: WarAlert[] = [];
  private seenMask = new Uint8Array(VW * VH);
  private seenDay = -999;
  private seenViewer = -1;
  private seenKey = "";
  private viewerPol = new Uint8Array(65536);
  // spatial hash (rebuilt daily)
  private hHead = new Int32Array(HW * HH).fill(-1);
  private hNext = new Int32Array(MAX).fill(-1);
  private hUsed = new Int32Array(MAX);
  private hUsedN = 0;
  private mv: MoveScratch = { seg: 0, segKm: 0, routeKm: 0, cell: 0, wait: 0, emb: false, lon: 0, lat: 0, food: 0, days: 0, stoppedByZoc: false, arrived: false };
  /**
   * Lume hooks (M2b, wired by Simulation after createLume). Deterministic: every call happens at a
   * fixed point of the day loop. Null in tests / before wiring (the war plays the same without heroes).
   */
  lumeHooks: WarLumeHooks | null = null;
  /** M5 injected dependencies (diplomacy borders, fog, budget, research); permissive defaults. */
  unitHooks: UnitHooks = DEFAULT_UNIT_HOOKS;
  /** M5 Passada B: fleets (./naval). Its state is S.navy (saved with the war codec). */
  readonly navy: NavyEngine = this.makeNavy();
  /** Profile (harness; view only). */
  readonly prof = { playerPlanMs: [] as number[], planWork: 0, kindWork: [0, 0, 0], kindPlans: [0, 0, 0], queuePeak: 0, detours: 0, detourFails: 0, detourWork: 0 };
  now: () => number = () => 0;

  constructor(ctx: WarContext) {
    this.ctx = ctx;
    this.bridge = (ctx.bridge as WarBridge | null) ?? null;
    this.planner = new PathPlanner(ctx.world.grid);
    this.seed = mixSeed(ctx.world.seedText, ctx.world.seed, "war");
  }

  init(): void {
    if (!this.bridge) return;
    this.planner.build();
    this.S.pathCache = this.planner.cache;
  }

  // ===========================================================================================
  // Activation (first dynasty) and hooks into the society
  // ===========================================================================================

  private checkActive(): boolean {
    if (this.S.active) return true;
    const d = this.ctx.diplomacy;
    if (!this.bridge || !(d.playerPolity || d.playerLineage)) return false;
    this.S.active = true;
    this.installHooks();
    return true;
  }

  private installHooks(): void {
    const b = this.bridge;
    if (!b) return;
    const dip = this.ctx.diplomacy;
    // War weariness (GDD §4); the garrison is its own revolt term now (GDD §6f: a host standing in the town).
    b.setWarTerms((polity) => -10 * dip.weariness(polity));
    b.setRevoltHooks({ garrison: (polity, lon, lat) => this.garrisonAt(polity, lon, lat) });
    b.setCapFocus((sid) => {
      const v = this.S.focus.get(sid);
      if (v === undefined || focusCode(v) !== FOCUS_CODE.crescer) return 1;
      const st = b.raw(sid);
      return st && st.polity === focusOwner(v) ? 1.1 : 1;
    });
  }

  // ===========================================================================================
  // Slot store
  // ===========================================================================================

  private alloc(): number {
    const S = this.S;
    for (let s = 0; s < MAX; s++) if (!S.used[s]) return s;
    return -1;
  }

  private spawn(kind: number, polity: number, men: number, cell: number, lon: number, lat: number, day: number, home: number, quality: number, name: string, ordinal: number): number {
    const S = this.S;
    const s = this.alloc();
    if (s < 0) return -1;
    const id = S.nextArmyId++;
    S.used[s] = 1;
    S.id[s] = id;
    S.kind[s] = kind;
    S.polity[s] = polity;
    S.men[s] = men;
    S.menMax[s] = men;
    S.morale[s] = 1;
    S.quality[s] = quality;
    S.food[s] = ARMY_FOOD_DAYS;
    S.posture[s] = POSTURE_CODE.marcha;
    S.targetArmy[s] = 0;
    S.targetSettlement[s] = 0;
    S.flags[s] = 0;
    S.lon[s] = lon;
    S.lat[s] = lat;
    S.cell[s] = cell;
    S.home[s] = home;
    S.raised[s] = day;
    S.battle[s] = 0;
    S.retreatUntil[s] = 0;
    S.regroupUntil[s] = 0;
    S.commitDay[s] = -99999;
    S.wait[s] = 0;
    S.routeRev[s] = 0;
    S.routeKm[s] = 0;
    S.speed[s] = 0;
    S.arriveDay[s] = -1;
    S.ordinal[s] = ordinal;
    S.lastPlan[s] = -99999;
    if (S.supplyAt && S.supplyOk) {
      S.supplyAt[s] = -99999;
      S.supplyOk[s] = 0;
    }
    S.names[s] = name;
    S.routes[s] = null;
    S.order.push(s);
    this.slotOf.set(id, s);
    this.sentRev[s] = 0;
    this.sentName[s] = "";
    this.sentId[s] = 0;
    S.attTier[s] = 0;
    S.attWhy[s] = 0;
    this.quietMen[s] = NaN;
    S.units.set(id, this.defaultUnits(kind, men, home));
    return s;
  }

  /**
   * Below this many men a soldier host is gone: DEAD_MEN, but at most half its full strength, so a
   * small host (Guerreiros da Tribo, 80 men) is not wiped the day it musters.
   */
  private deadMen(s: number): number {
    return Math.min(DEAD_MEN, Math.max(1, 0.5 * this.S.menMax[s]));
  }

  private kill(s: number): void {
    const S = this.S;
    if (this.lumeHooks && S.kind[s] === 0) this.lumeHooks.armyGone(S.id[s], this.lastDay, S.men[s] < this.deadMen(s));
    if (S.kind[s] === 2 && !this.isPlayerDriven(s)) this.scoutStats.gone++;
    S.used[s] = 0;
    this.quietMen[s] = NaN;
    S.units.delete(S.id[s]);
    this.slotOf.delete(S.id[s]);
    const i = S.order.indexOf(s);
    if (i >= 0) S.order.splice(i, 1);
    S.routes[s] = null;
    for (let k = S.queue.length - 1; k >= 0; k--) if (S.queue[k].slot === s) S.queue.splice(k, 1);
  }

  private slot(armyId: number): number {
    const s = this.slotOf.get(armyId);
    return s === undefined ? -1 : s;
  }

  private armiesOf(polity: number, kind: number): number {
    const S = this.S;
    let n = 0;
    for (const s of S.order) if (S.polity[s] === polity && S.kind[s] === kind) n++;
    return n;
  }

  private nextOrdinal(polity: number): number {
    const S = this.S;
    for (let o = 1; o < 32; o++) {
      let used = false;
      for (const s of S.order) if (S.polity[s] === polity && S.kind[s] === 0 && S.ordinal[s] === o) used = true;
      if (!used) return o;
    }
    return 32;
  }

  // ===========================================================================================
  // Relations
  // ===========================================================================================

  hostile(a: number, b: number): boolean {
    if (a === b) return false;
    const d = this.ctx.diplomacy;
    if (!d.atWar(a, b)) return false;
    return d.warMode(d.warBetween(a, b)) === "real";
  }

  private isPlayerDriven(s: number): boolean {
    return this.S.polity[s] === this.ctx.diplomacy.playerPolity && !(this.S.flags[s] & ARMY_FLAG.delegated);
  }

  /** A unit of an AI realm (not the player's, delegated or not): AI-only explorer rules use this. */
  private isAiRealmUnit(s: number): boolean {
    return this.S.polity[s] !== this.ctx.diplomacy.playerPolity;
  }

  private march(day: number): number {
    return marchKmPerDay(yearASOf(day));
  }

  /** km/day on a cell for a unit kind (cost-10 ground = march). */
  private speedOn(cell: number, kind: number, day: number): number {
    // Lake shores are costly to PLAN through (routes go round), not slow to walk.
    const mc = this.planner.speedCost[cell];
    const k = mc >= 255 ? 10 : mc < 1 ? 1 : mc;
    return ((this.march(day) * 10) / k) * (kind === 1 ? 0.8 : kind === 2 ? 1.8 : 1);
  }

  // ===========================================================================================
  // Spatial hash + ZOC
  // ===========================================================================================

  private rebuildHash(): void {
    const S = this.S;
    for (let i = 0; i < this.hUsedN; i++) this.hHead[this.hUsed[i]] = -1;
    this.hUsedN = 0;
    for (const s of S.order) {
      const c = S.cell[s];
      const x = c % SIM_W;
      const y = (c - x) / SIM_W;
      const b = ((y / HB) | 0) * HW + ((x / HB) | 0);
      if (this.hHead[b] < 0) this.hUsed[this.hUsedN++] = b;
      this.hNext[s] = this.hHead[b];
      this.hHead[b] = s;
    }
  }

  /** Visit slots whose bucket may lie within `km` of (lon, lat). fn returns true to stop. */
  private near(lon: number, lat: number, km: number, fn: (s: number) => boolean | void): void {
    const c = simCellOf(lon, lat);
    const x = c % SIM_W;
    const y = (c - x) / SIM_W;
    const g = this.ctx.world.grid;
    const ry = Math.ceil(km / (HB * g.cellKmY)) + 1;
    const kx = Math.max(1, g.cellKmX[y]);
    const rx = Math.min(HW >> 1, Math.ceil(km / (HB * kx)) + 1);
    const by = (y / HB) | 0;
    const bx = (x / HB) | 0;
    for (let dy = -ry; dy <= ry; dy++) {
      const yy = by + dy;
      if (yy < 0 || yy >= HH) continue;
      for (let dx = -rx; dx <= rx; dx++) {
        const xx = (((bx + dx) % HW) + HW) % HW;
        for (let s = this.hHead[yy * HW + xx]; s >= 0; s = this.hNext[s]) if (this.S.used[s] && fn(s)) return;
      }
    }
  }

  /**
   * GDD §6f guarnição: men of `polity`'s soldier hosts standing in a town (within GARRISON_KM of it, no
   * route, not in battle). Spatial hash of the day.
   */
  garrisonAt(polity: number, lon: number, lat: number): number {
    const S = this.S;
    if (!S.order.length) return 0;
    // Straight scan of the hosts (not the day's spatial hash): a host that arrived after the hash was
    // built, or while the game is paused, counts at once in the city card (bug 2026-12-04).
    let men = 0;
    for (const s of S.order)
      if (S.polity[s] === polity && S.kind[s] === 0 && !S.routes[s] && !S.battle[s] && Math.abs(S.lat[s] - lat) < 0.3 && kmBetween(lon, lat, S.lon[s], S.lat[s]) <= GARRISON_KM) men += S.men[s];
    return men;
  }

  /** Soldier hosts of a realm (rebels with none left lose their rising). */
  hostCount(polity: number): number {
    return this.armiesOf(polity, 0);
  }

  /** Polity besieging the town (0 = no siege). */
  besieger(sid: number): number {
    for (const sg of this.S.sieges) if (sg.sid === sid) return sg.att;
    return 0;
  }

  /**
   * GDD §6f levante: the rebel host musters at once in the town that rose (no stage, cap, manpower or
   * Autoridade gate: the people take up arms). The men were already taken from the risen towns.
   */
  spawnRebelHost(polity: number, sid: number, men: number, day: number, floor = MIN_ARMY_MEN, drawn = 0): number {
    const b = this.bridge;
    if (!b || this.S.order.length >= MAX || !this.checkActive()) return 0;
    const st = b.raw(sid);
    if (!st || !st.alive || st.polity !== polity) return 0;
    const n = Math.max(floor, Math.floor(men));
    const ord = this.nextOrdinal(polity);
    const q = 0.75 + 0.05 * st.stage;
    const s = this.spawn(0, polity, n, st.cell, st.lon, st.lat, day, sid, q, hostName(b.shortName(polity) || "Sem-Nome", ord), ord);
    if (s < 0) return 0;
    // A militia's men go home when it disbands (like a levy); a rising's rebels do not.
    this.S.drawn[s] = drawn;
    return this.S.id[s];
  }

  /** Moving from (lon0, lat0) to (lon1, lat1) enters deeper into a hostile ZOC? */
  private zocBlock(polity: number, lon0: number, lat0: number, lon1: number, lat1: number, self: number, day: number): boolean {
    const S = this.S;
    let hit = false;
    this.near(lon1, lat1, 60, (s) => {
      if (s === self || S.kind[s] !== 0 || S.retreatUntil[s] > day) return false;
      if (!this.hostile(polity, S.polity[s])) return false;
      const d1 = kmBetween(lon1, lat1, S.lon[s], S.lat[s]);
      if (d1 < zocKm(S.men[s]) && d1 < kmBetween(lon0, lat0, S.lon[s], S.lat[s])) {
        hit = true;
        return true;
      }
      return false;
    });
    return hit;
  }

  /** Is (lon, lat) inside the ZOC of an army hostile to `polity` (not retreating, not `self`)? */
  private inHostileZoc(polity: number, lon: number, lat: number, self: number, day: number): boolean {
    const S = this.S;
    let hit = false;
    this.near(lon, lat, 60, (s) => {
      if (s === self || S.kind[s] !== 0 || S.retreatUntil[s] > day) return false;
      if (!this.hostile(polity, S.polity[s])) return false;
      if (kmBetween(lon, lat, S.lon[s], S.lat[s]) < zocKm(S.men[s])) {
        hit = true;
        return true;
      }
      return false;
    });
    return hit;
  }

  // ===========================================================================================
  // Routes
  // ===========================================================================================

  /**
   * Build waypoints from a refined cell path (string-pulled), first = (lon0, lat0), last = (lon1, lat1).
   * `blocked`: cells a pulled leg may not cut through (closed borders).
   */
  private waypoints(cells: number[], lon0: number, lat0: number, lon1: number, lat1: number, closeAtGoal: boolean, blocked?: (cell: number) => boolean): { px: number[]; py: number[] } {
    const keep = this.planner.pull(cells, blocked);
    const P = this.planner;
    const px: number[] = [lon0];
    const py: number[] = [lat0];
    const push = (lon: number, lat: number) => {
      px.push(px[px.length - 1] + wrapDLon(lon - px[px.length - 1]));
      py.push(lat);
    };
    for (let i = 1; i < keep.length; i++) {
      const c = cells[keep[i]];
      const last = i === keep.length - 1;
      const lon = last && closeAtGoal ? lon1 : simLonOf(c);
      const lat = last && closeAtGoal ? lat1 : simLatOf(c);
      const prev = cells[keep[i - 1]];
      // String pulling checks centre-to-centre legs only. The first leg starts at the host's exact
      // spot and the last may end at the exact click point: if either free end would clip water (or
      // closed land) beside the checked line, pass through the cell centre first.
      if (i === 1 && !P.legClear(lon0, lat0, lon, lat, prev, c, blocked)) push(simLonOf(prev), simLatOf(prev));
      if (last && closeAtGoal && !P.legClear(px[px.length - 1], py[py.length - 1], lon, lat, prev, c, blocked)) push(simLonOf(c), simLatOf(c));
      push(lon, lat);
    }
    if (px.length === 1) {
      px.push(lon0 + wrapDLon(lon1 - lon0));
      py.push(lat1);
    }
    return { px, py };
  }

  private kmList(px: number[], py: number[]): number[] {
    const out = [0];
    for (let i = 1; i < px.length; i++) out.push(out[i - 1] + segKm(px[i - 1], py[i - 1], px[i], py[i]));
    return out;
  }

  /**
   * Integrate movement along a route for `budget` days (live: writes the unit; dry: ETA + segment
   * kinds). Returns days used.
   */
  private integrate(s: number, r: RouteRec, budget: number, day: number, live: boolean, segs: RouteSegment[] | null, polity: number, kind: number): number {
    const m = this.mv;
    const ck = this.planner.ck;
    const owner = this.ctx.field.owner;
    const terrain = this.ctx.world.grid.terrain;
    let used = 0;
    const S = this.S;
    const retreating = live && S.retreatUntil[s] > day;
    const pushSeg = (k: RouteSegmentKind, a: number, b: number) => {
      if (!segs || b <= a) return;
      const top = segs.length ? segs[segs.length - 1] : null;
      if (top && top.kind === k && Math.abs(top.toKm - a) < 1e-6) top.toKm = b;
      else segs.push({ fromKm: a, toKm: b, kind: k });
    };
    let flagKind: RouteSegmentKind | null = null;
    let guard = 0;
    while (budget - used > 1e-9 && guard++ < 100000) {
      if (m.wait > 0) {
        const t = Math.min(m.wait, budget - used);
        m.wait -= t;
        used += t;
        if (!live) m.days += t;
        continue;
      }
      if (m.seg >= r.px.length - 1) {
        m.arrived = true;
        break;
      }
      const len = r.pkm[m.seg + 1] - r.pkm[m.seg];
      const rem = len - m.segKm;
      if (rem <= 1e-9) {
        m.seg++;
        m.segKm = 0;
        continue;
      }
      const spd = this.speedOn(m.cell, kind, day);
      const step = Math.min(rem, SUB_KM, spd * (budget - used));
      if (step <= 1e-9) break;
      const t1 = (m.segKm + step) / len;
      const x0 = r.px[m.seg];
      const y0 = r.py[m.seg];
      const nlon = x0 + (r.px[m.seg + 1] - x0) * t1;
      const nlat = y0 + (r.py[m.seg + 1] - y0) * t1;
      // A unit cannot march through a hostile ZOC: it steps in (contact) and stops there.
      const blocked = live && !retreating && S.kind[s] === 0 && this.zocBlock(polity, wrapLon(m.lon), m.lat, wrapLon(nlon), nlat, s, day);
      const dt = step / spd;
      const fromKm = m.routeKm;
      m.segKm += step;
      m.routeKm += step;
      used += dt;
      m.lon = nlon;
      m.lat = nlat;
      const nc = simCellOf(wrapLon(nlon), nlat);
      if (!live) {
        m.days += dt;
        const own = owner[nc] === polity;
        m.food = own ? Math.min(ARMY_FOOD_DAYS, m.food + 5 * dt) : m.food - dt;
      }
      if (nc !== m.cell) {
        const ka = ck[m.cell];
        const kb = ck[nc];
        if ((ka ^ kb) & CK_SEA) {
          m.wait += EMBARK_DAYS;
          m.emb = (kb & CK_SEA) !== 0;
          flagKind = "embark";
        } else if (kb & CK_BIG_RIVER && !(ka & CK_BIG_RIVER)) {
          m.wait += RIVER_CROSS_DAYS;
          flagKind = "ford";
        }
        m.cell = nc;
      }
      if (segs) {
        let k: RouteSegmentKind = "march";
        if (flagKind) {
          k = flagKind;
          flagKind = null;
        } else if (ck[nc] & CK_SEA) k = "sea";
        else if (this.inHostileZoc(polity, wrapLon(nlon), nlat, s, day)) k = "enemyZoc";
        else if (owner[nc] !== polity && (m.food <= 0 || terrain[nc] === TERRAIN.mountain || terrain[nc] === TERRAIN.glacier)) k = "attrition";
        pushSeg(k, fromKm, m.routeKm);
      }
      if (m.segKm >= len - 1e-9) {
        m.seg++;
        m.segKm = 0;
      }
      if (blocked) {
        m.stoppedByZoc = true;
        break;
      }
    }
    return used;
  }

  /** Build a full RoutePlan (dry run) for a route record starting at slot s's state. */
  private finishPlan(s: number, r: RouteRec, day: number, polity: number, kind: number, lon0: number, lat0: number, cell0: number, food0: number, emb0: boolean): RoutePlan {
    const m = this.mv;
    m.seg = 0;
    m.segKm = 0;
    m.routeKm = 0;
    m.cell = cell0;
    m.wait = 0;
    m.emb = emb0;
    m.lon = lon0;
    m.lat = lat0;
    m.food = food0;
    m.days = 0;
    m.stoppedByZoc = false;
    m.arrived = false;
    let segs: RouteSegment[] = [];
    this.integrate(s, r, 1e9, day, false, segs, polity, kind);
    // Fords / embarks on the real river / coast crossing (view data; the waits stay the integrator's).
    segs = placeCrossingLegs(segs, r.px, r.py, r.pkm, this.ctx.world.grid, this.planner.ck);
    const totalKm = r.pkm[r.pkm.length - 1];
    const eta = Math.ceil(m.days);
    const points: [number, number][] = [];
    for (let i = 0; i < r.px.length; i++) points.push([r.px[i], r.py[i]]);
    return { ok: true, points, pointKm: r.pkm.slice(), segments: segs, totalKm, etaDays: eta, arriveDay: day + eta };
  }

  /** Plan for slot s to (toLon, toLat). lazy = AI (charged). Returns a route or a reject reason. */
  private planFor(s: number, toLon: number, toLat: number, day: number, lazy: boolean): RouteRec | OrderRejectReason {
    const S = this.S;
    const to = simCellOf(toLon, toLat);
    const from = S.cell[s];
    const t0 = this.now();
    const res = this.planner.plan(from, to, lazy, lazy, LAZY_HOPS);
    if (!lazy) this.prof.playerPlanMs.push(this.now() - t0);
    this.prof.planWork += res.work;
    if (lazy) S.budget -= res.work;
    if (!res.ok) return res.reason === "openSea" ? "openSea" : "unreachable";
    const full = res.pending.length === 0;
    let cells = res.cells;
    // Player routes (and their preview) keep out of realms whose borders are closed to this host
    // (GDD §6c): detour around them, or refuse. AI routes are lazy and keep the older behaviour.
    if (!lazy && full) {
      const pol = S.polity[s];
      const closed = this.closedCells(pol);
      if (cells.some((c, i) => i > 0 && closed(c))) {
        const d = this.detour(from, to, closed);
        if (!d) return "closedBorder";
        cells = d;
      }
    }
    // String pulling never cuts a corner through closed land (player routes), nor water (always). The
    // old fallback subsampled the cell chain every few cells, and those straight legs could cross lakes.
    const { px, py } = this.waypoints(cells, S.lon[s], S.lat[s], toLon, toLat, full, !lazy && full ? this.closedCells(S.polity[s]) : undefined);
    const r: RouteRec = { px, py, pkm: this.kmList(px, py), seg: 0, segKm: 0, pending: res.pending, destLon: toLon, destLat: toLat, plan: null as unknown as RoutePlan };
    r.plan = this.finishPlan(s, r, day, S.polity[s], S.kind[s], S.lon[s], S.lat[s], S.cell[s], S.food[s], (S.flags[s] & ARMY_FLAG.embarked) !== 0);
    if (!full) {
      // ETA of a lazy route: refined part + straight-line rest at the mean march speed.
      const last = res.pending[res.pending.length - 1];
      const restKm = this.ctx.world.grid.distKm(res.cells[res.cells.length - 1], last);
      const extra = Math.ceil(restKm / this.march(day));
      r.plan.etaDays += extra;
      r.plan.arriveDay += extra;
    }
    return r;
  }

  /** Test for cells a host of `polity` may not walk through (closed borders; per-call owner cache). */
  private closedCells(polity: number): (cell: number) => boolean {
    const owner = this.ctx.field.owner;
    const memo = new Map<number, boolean>();
    return (cell: number) => {
      const o = owner[cell];
      if (!o || o === polity) return false;
      let v = memo.get(o);
      if (v === undefined) {
        v = !this.hostile(polity, o) && !this.unitHooks.canEnter(polity, o);
        memo.set(o, v);
      }
      return v;
    };
  }

  /** Cell-level A* from → to that never steps on a closed cell (the goal itself excepted). Null = no way. */
  private detour(from: number, to: number, closed: (cell: number) => boolean): number[] | null {
    const P = this.planner;
    const grid = this.ctx.world.grid;
    if (!this.detG || this.detG.length !== SIM_CELLS) {
      this.detG = new Float64Array(SIM_CELLS);
      this.detPrev = new Int32Array(SIM_CELLS);
      this.detStamp = new Uint32Array(SIM_CELLS);
      this.detHeap = new MinHeap(4096);
    }
    // Fail fast (perf): an exhaustive A* that cannot reach the goal floods the whole open region first
    // (~90K cells for the bot realm hemmed in by closed borders). Reachability is symmetric (same
    // passable / closed / corner rules both ways), so a small pocket around either end that never
    // meets the other end proves "no way" exactly: same answer, a fraction of the work.
    if (this.detourPocket(to, from, closed) || this.detourPocket(from, to, closed)) {
      this.prof.detours++;
      this.prof.detourFails++;
      return null;
    }
    const g = this.detG;
    const prev = this.detPrev!;
    const stamp = this.detStamp!;
    const heap = this.detHeap!;
    const gen = ++this.detGen;
    heap.clear();
    g[from] = 0;
    prev[from] = -1;
    stamp[from] = gen;
    heap.push(grid.distKm(from, to), from);
    let work = 0;
    while (heap.n > 0) {
      const c = heap.pop();
      if (c === to) break;
      if (++work > DETOUR_MAX_WORK) {
        this.prof.detours++;
        this.prof.detourFails++;
        this.prof.detourWork += work;
        return null;
      }
      const cx = c % SIM_W;
      const cy = (c - cx) / SIM_W;
      const gc = g[c];
      for (let dy = -1; dy <= 1; dy++) {
        const y = cy + dy;
        if (y < 0 || y >= SIM_H) continue;
        for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dy) continue;
          const n = y * SIM_W + ((cx + dx) & (SIM_W - 1));
          if (!P.passable(n) || (n !== to && closed(n))) continue;
          // No cutting the corner of closed land or of water on a diagonal step.
          if (dx && dy) {
            const o1 = cy * SIM_W + ((cx + dx) & (SIM_W - 1));
            const o2 = y * SIM_W + cx;
            if (closed(o1) || closed(o2) || !P.passable(o1) || !P.passable(o2)) continue;
          }
          const ng = gc + P.stepCost(c, n);
          if (stamp[n] === gen && g[n] <= ng) continue;
          stamp[n] = gen;
          g[n] = ng;
          prev[n] = c;
          heap.push(ng + grid.distKm(n, to), n);
        }
      }
    }
    this.prof.detours++;
    this.prof.detourWork += work;
    if (stamp[to] !== gen) {
      this.prof.detourFails++;
      return null;
    }
    const out: number[] = [];
    for (let c = to; c >= 0; c = prev[c]) out.push(c);
    out.reverse();
    return out;
  }

  /**
   * Flood from `a` over the detour's step rules (closed cells blocked; `a` and `b` need not be open) up to
   * DETOUR_POCKET cells. True = the flood ran out without meeting `b` (b is unreachable from a).
   */
  private detourPocket(a: number, b: number, closed: (cell: number) => boolean): boolean {
    const P = this.planner;
    const stamp = this.detStamp!;
    const gen = ++this.detGen;
    const q = this.detQueue;
    let head = 0;
    let tail = 0;
    q[tail++] = a;
    stamp[a] = gen;
    while (head < tail) {
      const c = q[head++];
      const cx = c % SIM_W;
      const cy = (c - cx) / SIM_W;
      for (let dy = -1; dy <= 1; dy++) {
        const y = cy + dy;
        if (y < 0 || y >= SIM_H) continue;
        for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dy) continue;
          const n = y * SIM_W + ((cx + dx) & (SIM_W - 1));
          if (stamp[n] === gen) continue;
          // Exactly the A*'s edge rule: the corner test first (no exceptions, as in detour), then the
          // other end (start / goal need not be open), then open cells only.
          if (dx && dy) {
            const o1 = cy * SIM_W + ((cx + dx) & (SIM_W - 1));
            const o2 = y * SIM_W + cx;
            if (closed(o1) || closed(o2) || !P.passable(o1) || !P.passable(o2)) continue;
          }
          if (n === b) return false;
          if (!P.passable(n) || closed(n)) continue;
          if (tail >= DETOUR_POCKET) return false;
          stamp[n] = gen;
          q[tail++] = n;
        }
      }
    }
    return true;
  }

  private setRoute(s: number, r: RouteRec, day: number): void {
    const S = this.S;
    S.routes[s] = r;
    S.routeRev[s] = ++S.revCounter;
    S.routeKm[s] = 0;
    S.arriveDay[s] = r.plan.arriveDay;
    S.flags[s] |= ARMY_FLAG.moving;
    S.lastPlan[s] = day;
  }

  private clearRoute(s: number): void {
    const S = this.S;
    if (S.routes[s]) S.routeRev[s] = ++S.revCounter;
    S.routes[s] = null;
    S.flags[s] &= ~ARMY_FLAG.moving;
    S.arriveDay[s] = -1;
    S.speed[s] = 0;
  }

  /** Lazy leg: refine the next hops when the refined part is exhausted. */
  private extendRoute(s: number, day: number): boolean {
    const S = this.S;
    const r = S.routes[s];
    if (!r || !r.pending.length) return false;
    const lastCell = simCellOf(wrapLon(r.px[r.px.length - 1]), r.py[r.py.length - 1]);
    const ext = this.planner.refine(lastCell, r.pending, LAZY_HOPS);
    if (!ext) return false;
    S.budget -= ext.work;
    this.prof.planWork += ext.work;
    const full = ext.rest.length === 0;
    const cells = [lastCell, ...ext.cells];
    const wp = this.waypoints(cells, r.px[r.px.length - 1], r.py[r.py.length - 1], r.destLon, r.destLat, full);
    for (let i = 1; i < wp.px.length; i++) {
      r.px.push(wp.px[i]);
      r.py.push(wp.py[i]);
    }
    r.pkm = this.kmList(r.px, r.py);
    r.pending = ext.rest;
    const pts: [number, number][] = [];
    for (let i = 0; i < r.px.length; i++) pts.push([r.px[i], r.py[i]]);
    r.plan = { ...r.plan, points: pts, pointKm: r.pkm.slice(), totalKm: r.pkm[r.pkm.length - 1] };
    S.routeRev[s] = ++S.revCounter;
    void day;
    return true;
  }

  // ===========================================================================================
  // Daily
  // ===========================================================================================

  daily(day: number): void {
    if (!this.checkActive()) return;
    this.lastDay = day;
    const S = this.S;
    if (this.bridge) this.econStep(false);
    while (S.ended.length && S.ended[0].day < day - 1) S.ended.shift();
    while (S.siegeEnded.length && S.siegeEnded[0].day < day - 1) S.siegeEnded.shift();
    while (S.clashes.length && day - S.clashes[0].day > CLASH_SEASON_DAYS) S.clashes.shift();
    while (S.wards.length && S.wards[0].until <= day) S.wards.shift();
    if (S.builds.length) this.buildStep(day);
    if (S.navy.fleets.length || S.navy.builds.length) this.navy.daily(day);
    if (!S.order.length && !S.queue.length && !S.battles.length) {
      S.budget = Math.min(PLAN_BUDGET_CARRY, S.budget + PLAN_BUDGET_PER_DAY);
      return;
    }
    // 0. Spatial hash of the start-of-day positions (ZOC checks of plans and marches).
    this.rebuildHash();
    // 1. AI plan queue (work budget, FIFO by request day then army id).
    S.budget = Math.min(PLAN_BUDGET_CARRY, S.budget + PLAN_BUDGET_PER_DAY);
    while (S.queue.length && S.budget > 0) {
      // AI exploradores only plan out of a full day's budget: low on budget, hosts and colonists go first.
      let qi = 0;
      if (S.budget < PLAN_BUDGET_PER_DAY) {
        while (qi < S.queue.length && S.used[S.queue[qi].slot] && S.kind[S.queue[qi].slot] === 2) qi++;
        if (qi >= S.queue.length) break;
      }
      const q = qi ? S.queue.splice(qi, 1)[0] : S.queue.shift()!;
      if (!S.used[q.slot] || S.id[q.slot] !== q.armyId) continue;
      if (S.battle[q.slot] || S.retreatUntil[q.slot] > day) continue;
      const w0 = this.prof.planWork;
      const r = this.planFor(q.slot, q.toLon, q.toLat, day, true);
      const k = S.kind[q.slot];
      this.prof.kindWork[k] += this.prof.planWork - w0;
      this.prof.kindPlans[k]++;
      if (typeof r !== "string") this.setRoute(q.slot, r, day);
    }
    // 3. Movement (id order).
    for (let i = 0; i < S.order.length; i++) {
      const s = S.order[i];
      this.moveUnit(s, day);
      if (S.order[i] !== s) i--; // disbanded on arrival
    }
    this.rebuildHash();
    this.markFoes();
    this.flagsNear(day);
    // 4. Contacts → battles; reinforcements; one battle day each.
    this.contacts(day);
    for (let i = 0; i < S.battles.length; i++) this.battleDay(S.battles[i], day);
    for (let i = S.battles.length - 1; i >= 0; i--) if (S.battles[i].ended) S.battles.splice(i, 1);
    // 4b. Sieges (M2a-2), Guardar área, colonists caught by hostile hosts.
    this.siegeStep(day);
    this.guardStep(day);
    this.captureColonists(day);
    // 5. Food, retreat expiry, Seguir, cleanup.
    for (let i = S.order.length - 1; i >= 0; i--) {
      const s = S.order[i];
      this.upkeepDay(s, day);
    }
    // 6. M5 units: wounded/dead bookkeeping, attrition tiers, healing, vision.
    this.unitsDay(day);
    for (let i = S.order.length - 1; i >= 0; i--) {
      const s = S.order[i];
      if (S.kind[s] === 0 && S.men[s] < this.deadMen(s) && !S.battle[s]) this.kill(s);
    }
  }

  /**
   * Today's foe marks: foe[p] = 1 when a host of a realm in a REAL war with p is in the field. Hosts
   * of unmarked realms cannot be near a hostile host nor make contact, so flagsNear / contacts skip
   * their spatial queries (most hosts belong to abstract wars). Pure skip of no-op work: same results.
   */
  private markFoes(): void {
    const S = this.S;
    const foe = this.foe;
    const pols = this.foePols;
    for (let i = 0; i < pols.length; i++) foe[pols[i]] = 0;
    pols.length = 0;
    // distinct realms with hosts, in id order of first appearance (seen = 2 marks "listed")
    // Realms at no war at all are never hostile to anyone: they stay unmarked and out of the pairs.
    const dip = this.ctx.diplomacy;
    for (const s of S.order) {
      if (S.kind[s] !== 0) continue;
      const p = S.polity[s];
      if (foe[p] !== 0) continue;
      foe[p] = dip.warsOf(p) > 0 ? 2 : 3;
      pols.push(p);
    }
    let n = 0;
    for (let i = 0; i < pols.length; i++) {
      const p = pols[i];
      if (foe[p] === 2) pols[n++] = p;
      foe[p] = 0;
    }
    pols.length = n;
    for (let i = 0; i < pols.length; i++) {
      const a = pols[i];
      for (let j = i + 1; j < pols.length; j++) {
        const b = pols[j];
        if (this.hostile(a, b)) {
          foe[a] = 1;
          foe[b] = 1;
        }
      }
    }
  }

  /** Foe marks per polity id (see markFoes) and the realms marked today. */
  private foe = new Uint8Array(65536);
  private foePols: number[] = [];

  private flagsNear(day: number): void {
    const S = this.S;
    for (const s of S.order) {
      S.flags[s] &= ~(ARMY_FLAG.nearHostile | ARMY_FLAG.inEnemyZoc);
      if (S.kind[s] !== 0 || !this.foe[S.polity[s]]) continue;
      const pol = S.polity[s];
      const lon = S.lon[s];
      const lat = S.lat[s];
      this.near(lon, lat, 120, (o) => {
        if (o === s || S.kind[o] !== 0 || !this.hostile(pol, S.polity[o])) return false;
        const km = kmBetween(lon, lat, S.lon[o], S.lat[o]);
        const z = zocKm(S.men[o]);
        if (km < 2 * z) S.flags[s] |= ARMY_FLAG.nearHostile;
        if (km < z && S.retreatUntil[o] <= day) S.flags[s] |= ARMY_FLAG.inEnemyZoc;
        return false;
      });
    }
  }

  private moveUnit(s: number, day: number): void {
    const S = this.S;
    S.speed[s] = 0;
    if (S.battle[s]) return;
    let r = S.routes[s];
    if (!r) return;
    if (r.seg >= r.px.length - 1 && r.pending.length) {
      if (!this.extendRoute(s, day)) {
        this.clearRoute(s);
        return;
      }
      r = S.routes[s]!;
    }
    const m = this.mv;
    m.seg = r.seg;
    m.segKm = r.segKm;
    m.routeKm = S.routeKm[s];
    m.cell = S.cell[s];
    m.wait = S.wait[s];
    m.emb = (S.flags[s] & ARMY_FLAG.embarked) !== 0;
    // The unit's lon unwrapped consistently with the route.
    m.lon = routeLon(r);
    m.lat = S.lat[s];
    m.stoppedByZoc = false;
    m.arrived = false;
    const kmBefore = m.routeKm;
    const waited = m.wait > 0;
    this.integrate(s, r, seasonMarch(seasonAt(S.lat[s], day)), day, true, null, S.polity[s], S.kind[s]);
    r.seg = m.seg;
    r.segKm = m.segKm;
    S.routeKm[s] = m.routeKm;
    S.wait[s] = m.wait;
    S.cell[s] = m.cell;
    S.lon[s] = wrapLon(m.lon);
    S.lat[s] = m.lat;
    if (m.emb) S.flags[s] |= ARMY_FLAG.embarked;
    else S.flags[s] &= ~ARMY_FLAG.embarked;
    S.speed[s] = m.wait > 0 || waited ? 0 : m.routeKm - kmBefore;
    if (m.stoppedByZoc) S.flags[s] |= ARMY_FLAG.inEnemyZoc;
    if (r.seg >= r.px.length - 1 && r.pending.length) {
      if (!this.extendRoute(s, day)) this.clearRoute(s);
      return;
    }
    if (m.arrived || r.seg >= r.px.length - 1) {
      const wasRetreat = S.retreatUntil[s] > day;
      this.clearRoute(s);
      if (S.kind[s] === 1) {
        // The player's colonists only march: they found the village when Colonizar is pressed
        // (user request 2026-12-04); AI columns still settle on arrival.
        if (this.isPlayerDriven(s)) {
          this.alertFor(s, "colonistsArrived", "armyArrived", day, `${S.names[s]} chegaram`, "Os colonos aguardam: aperte Colonizar para fundar a aldeia aqui, ou mova-os para outro lugar.");
          return;
        }
        this.colonistsArrive(s, day);
        return;
      }
      if (S.kind[s] === 2 && S.flags[s] & ARMY_FLAG.exploring) {
        this.exploreNext(s, day);
        return;
      }
      // AI scouts back home from exploring melt into the town (frees the realm for a fresh party).
      if (S.kind[s] === 2 && !this.isPlayerDriven(s) && !this.seaHeld(s, day) && this.disband(S.polity[s], S.id[s], day).ok) {
        this.scoutStats.home++;
        return;
      }
      if (wasRetreat) {
        // Safe at the refuge: the rout ends today (upkeepDay clears it), the regroup goes on.
        S.retreatUntil[s] = day;
        if (S.regroupUntil[s] > day + REGROUP_DAYS) S.regroupUntil[s] = day + REGROUP_DAYS;
        // An AI remnant too small to be a host melts back into the town (frees the host slot).
        if (S.men[s] < this.minHost(S.polity[s]) && !this.isPlayerDriven(s) && this.disband(S.polity[s], S.id[s], day).ok) return;
        this.alertFor(s, "armyArrived", "armyArrived", day, `${S.names[s]} chegou ao refúgio`, "A hoste vencida alcançou terra amiga e se reagrupa: por algumas semanas não buscará batalha.");
      } else if (S.posture[s] !== POSTURE_CODE.seguir) this.alertFor(s, "armyArrived", "armyArrived", day, `${S.names[s]} chegou`, "A hoste alcançou o destino e aguarda ordens.");
    }
  }

  /**
   * Exploradores on their own (user request 2026-12-04): pick a deterministic next destination,
   * preferring land of peoples the realm does not know, then free land, far from home. Worn below
   * half strength they head home and stop exploring.
   */
  private exploreNext(s: number, day: number): void {
    const S = this.S;
    const pol = S.polity[s];
    const g = this.ctx.world.grid;
    const own = this.ctx.field.owner;
    const knows = this.unitHooks.knows;
    const home = this.bridge?.raw(S.home[s]);
    const ai = this.isAiRealmUnit(s);
    const rng = createRng(mixSeed(this.seed, "explore", S.id[s], day));
    let hLon = home ? home.lon : S.lon[s];
    let hLat = home ? home.lat : S.lat[s];
    // GDD §6h.1 "Exploração por mar": an AI party put ashore on another land mass hunts around where it
    // stands (its home's land mass is out of reach on foot); done, it melts away there (retireScout).
    let abroad = false;
    if (ai) {
      const comp = this.landComp();
      const cc = comp[S.cell[s]];
      if (cc && cc !== comp[simCellOf(wrapLon(hLon), hLat)]) {
        abroad = true;
        hLon = S.lon[s];
        hLat = S.lat[s];
      }
    }
    // GDD §6h.1: an AI party hunts the nearest peoples its realm has not met (within AI_SCOUT_REACH_KM
    // of home) or unknown land its realm wants to settle, and turns home when nothing is left or after
    // AI_SCOUT_DAYS in the field.
    const target = ai && day - S.raised[s] <= AI_SCOUT_DAYS ? this.scoutTarget(pol, S.lon[s], S.lat[s], hLon, hLat, rng, day) : null;
    if (target && S.men[s] >= S.menMax[s] * SCOUT_HOME_FRAC) {
      if (target.land) this.scoutStats.legsLand++;
      else this.scoutStats.legsTown++;
    }
    // Abroad with no unmet people left in reach: it roams the unknown land for a while (map only).
    const roam = abroad && !target && day - S.raised[s] <= AI_SEA_SCOUT_ROAM_DAYS;
    if (S.men[s] < S.menMax[s] * SCOUT_HOME_FRAC || (ai && !target && !roam)) {
      S.flags[s] &= ~ARMY_FLAG.exploring;
      const back = !abroad && !!home && home.polity === pol && kmBetween(S.lon[s], S.lat[s], home.lon, home.lat) > 30;
      const moving = back && !this.requestMove(s, home.lon, home.lat, day);
      // Home lost or already there: an AI party melts away at once instead of standing idle for ever.
      if (ai && !moving) {
        this.retireScout(s, day);
        return;
      }
      this.alertFor(s, "armyArrived", "armyArrived", day, `${S.names[s]} voltam para casa`, "Cansados e desfalcados, os batedores encerram a exploração e retornam à cidade.");
      return;
    }
    if (target) {
      // A 150-350 km leg toward the target town, a little off the bearing; a few tries for a cell
      // the planner can reach (sight is 180 km: stopping ~90 km short is enough to meet them).
      const d = kmBetween(S.lon[s], S.lat[s], target.lon, target.lat);
      let dLon = target.lon - S.lon[s];
      if (dLon > 180) dLon -= 360;
      else if (dLon < -180) dLon += 360;
      const dLat = target.lat - S.lat[s];
      const g2 = this.ctx.world.grid;
      for (let k = 0; k < 6; k++) {
        const f = Math.min(1, Math.max(150, Math.min(350, d - 90)) / Math.max(1, d)) * (1 - 0.15 * k * rng.next());
        const side = (rng.next() - 0.5) * 0.5 * (k + 1);
        const lat = S.lat[s] + dLat * f - dLon * f * side * 0.5;
        const lon = wrapLon(S.lon[s] + dLon * f + dLat * f * side * 0.5);
        if (lat > 72 || lat < -55) continue;
        const c = simCellOf(lon, lat);
        if (!g2.playable[c] || g2.cost[c] >= 255 || this.planner.mc[c] >= 255) continue;
        if (!this.requestMove(s, lon, lat, day)) return;
      }
      S.lastPlan[s] = day; // no reachable cell today: retried in upkeep
      return;
    }
    let best = -1;
    let bLon = 0;
    let bLat = 0;
    for (let k = 0; k < 14; k++) {
      const ang = rng.next() * Math.PI * 2;
      const km = 180 + rng.next() * 220;
      const lat = S.lat[s] + (km / 111) * Math.sin(ang);
      if (lat > 72 || lat < -55) continue;
      const lon = wrapLon(S.lon[s] + ((km / 111) * Math.cos(ang)) / Math.max(0.2, Math.cos((lat * Math.PI) / 180)));
      const c = simCellOf(lon, lat);
      if (!g.playable[c] || g.cost[c] >= 255 || this.planner.mc[c] >= 255) continue;
      const o = own[c];
      const novelty = o === 0 ? 2 : o === pol ? 0 : knows && !knows(pol, o) ? 3 : 0.5;
      const score = novelty + Math.min(1.5, kmBetween(lon, lat, hLon, hLat) / 1500) + rng.next() * 0.3;
      if (score > best) {
        best = score;
        bLon = lon;
        bLat = lat;
      }
    }
    if (best < 0 || this.requestMove(s, bLon, bLat, day)) S.lastPlan[s] = day; // retried in upkeep
  }

  /**
   * Connected land per cell for exploradores (0 = impassable): flood fill over the planner's cost grid
   * (8-neighbour, x wraps). Built once on first use from static data (never saved).
   */
  private landComp(): Int32Array {
    if (this.compGrid) return this.compGrid;
    const mc = this.planner.mc;
    const comp = new Int32Array(SIM_CELLS);
    const stack: number[] = [];
    let id = 0;
    for (let c0 = 0; c0 < SIM_CELLS; c0++) {
      if (comp[c0] || mc[c0] >= 255) continue;
      comp[c0] = ++id;
      stack.push(c0);
      while (stack.length) {
        const c = stack.pop()!;
        const x = c % SIM_W;
        const y = (c - x) / SIM_W;
        for (let dy = -1; dy <= 1; dy++) {
          const yy = y + dy;
          if (yy < 0 || yy >= SIM_H) continue;
          for (let dx = -1; dx <= 1; dx++) {
            const n = yy * SIM_W + ((x + dx + SIM_W) % SIM_W);
            if (comp[n] || mc[n] >= 255) continue;
            comp[n] = id;
            stack.push(n);
          }
        }
      }
    }
    return (this.compGrid = comp);
  }
  private compGrid: Int32Array | null = null;

  /** An AI party done exploring: melts into its town on own land, else (abroad, no way home) is gone. */
  private retireScout(s: number, day: number): void {
    if (this.seaHeld(s, day)) return;
    if (this.disband(this.S.polity[s], this.S.id[s], day).ok) this.scoutStats.home++;
    else this.kill(s);
  }

  /**
   * GDD §6h.1 "Exploração por mar": an AI party kept for the naval AI: held by an errand (delegated bit,
   * within AI_SCOUT_DAYS of mustering), or fresh and idle (AI_SEA_SCOUT_WAIT days to be picked up).
   */
  private seaHeld(s: number, day: number): boolean {
    const S = this.S;
    if (!this.isAiRealmUnit(s) || S.flags[s] & ARMY_FLAG.exploring || S.men[s] < S.menMax[s] * SCOUT_HOME_FRAC) return false;
    const age = day - S.raised[s];
    if (S.flags[s] & ARMY_FLAG.delegated) return age <= AI_SCOUT_DAYS;
    const home = this.bridge?.raw(S.home[s]);
    // Just put ashore (spawned again on landing): a few days for the naval AI to send it exploring.
    return age < AI_SEA_SCOUT_WAIT && (age <= 10 || (!!home && kmBetween(S.lon[s], S.lat[s], home.lon, home.lat) <= 100));
  }

  /**
   * Naval AI (GDD §6h.1 "Exploração por mar"): where an explorador shipped from the port at lon/lat
   * would go: the nearest town of a realm `pol` has not met on ANOTHER land mass within
   * AI_SCOUT_REACH_KM, else the nearest block of its known map not yet known on another land mass within
   * AI_SEA_SCOUT_LAND_KM (its best cell; only that with landOnly). Null when there is nothing across the water.
   */
  seaScoutTarget(pol: number, lon: number, lat: number, day: number, landOnly = false): { lon: number; lat: number; town: boolean } | null {
    if (!this.bridge || !this.unitHooks.knows) return null;
    const comp = this.landComp();
    const hc = comp[simCellOf(wrapLon(lon), lat)];
    if (!hc) return null;
    const rng = createRng(mixSeed(this.seed, "seaScout", pol, day));
    const town = landOnly ? null : this.scoutTownTarget(pol, lon, lat, lon, lat, hc, rng, true);
    if (town) return { lon: town.lon, lat: town.lat, town: true };
    const m = this.ctx.world.fog?.landMap?.(pol);
    if (!m) return null;
    const reps = this.landReps();
    const c0 = simCellOf(wrapLon(lon), lat);
    const bx = Math.floor((c0 % SIM_W) / LAND_BLOCK);
    const by = Math.floor(Math.floor(c0 / SIM_W) / LAND_BLOCK);
    const R = 6;
    let best = -1;
    let bKm = Infinity;
    for (let gy = Math.max(0, by - R); gy <= Math.min(LAND_H - 1, by + R); gy++)
      for (let gx = bx - R; gx <= bx + R; gx++) {
        const k = gy * LAND_W + (((gx % LAND_W) + LAND_W) % LAND_W);
        if (m[k >> 3] & (1 << (k & 7))) continue;
        const c = reps[k];
        if (c < 0 || !comp[c] || comp[c] === hc) continue;
        const km = kmBetween(lon, lat, simLonOf(c), simLatOf(c));
        if (km > AI_SEA_SCOUT_LAND_KM) continue;
        if (km < bKm || (km === bKm && c < best)) {
          bKm = km;
          best = c;
        }
      }
    return best >= 0 ? { lon: simLonOf(best), lat: simLatOf(best), town: false } : null;
  }

  /**
   * GDD §6h.1: where an AI party heads next: a town of a realm (not a band) that `pol` has not met,
   * within AI_SCOUT_REACH_KM of home, or (while the realm has a land wish) unknown land around the Vila
   * that wants a colony. With an rng: the nearest to lon/lat; without one: any (the "anything left to
   * find?" test of aiScouts). Null when nothing is left to find in reach.
   */
  private scoutTarget(pol: number, lon: number, lat: number, hLon: number, hLat: number, rng: Rng | null, day: number): { lon: number; lat: number; land: boolean } | null {
    const b = this.bridge;
    const knows = this.unitHooks.knows;
    if (!b || !knows) return null;
    // Only peoples a party on foot can reach: the same land mass as the home town (no sea crossing).
    const comp = this.landComp();
    const hc = comp[simCellOf(wrapLon(hLon), hLat)];
    if (!hc) return null;
    // GDD §6h.1 "Mapa conhecido da IA": a realm that wants a colony and knows no site also hunts
    // unknown land around the Vila that asked (preferred unless an unmet town is much nearer).
    const fog = this.ctx.world.fog;
    const wish = fog?.landWish ? fog.landWish(pol, day) : -1;
    const land = wish >= 0 ? this.scoutLandTarget(pol, wish, hc, lon, lat, hLon, hLat) : -1;
    if (land >= 0 && !rng) return { lon: simLonOf(land), lat: simLatOf(land), land: true };
    const town = this.scoutTownTarget(pol, lon, lat, hLon, hLat, hc, rng);
    // The realm wants land: an unmet town wins only when it is less than half as far.
    if (land >= 0 && (!town || kmBetween(lon, lat, simLonOf(land), simLatOf(land)) <= 2 * kmBetween(lon, lat, town.lon, town.lat)))
      return { lon: simLonOf(land), lat: simLatOf(land), land: true };
    return town ? { lon: town.lon, lat: town.lat, land: false } : null;
  }

  /**
   * The unknown land block nearest the party around a land wish (GDD §6h.1): blocks of `pol`'s
   * known map not yet known, inside the wish Vila's colony ring (+ AI_SCOUT_RING_SLACK) and AI_SCOUT_REACH_KM of
   * home, on the home land mass, whose best cell is colonizable-looking land, free or own. Returns
   * that cell (−1 = none).
   */
  private scoutLandTarget(pol: number, wishCell: number, hc: number, lon: number, lat: number, hLon: number, hLat: number): number {
    const m = this.ctx.world.fog?.landMap?.(pol);
    if (!m) return -1;
    const reps = this.landReps();
    const comp = this.landComp();
    const owner = this.ctx.field.owner;
    const wLon = simLonOf(wishCell);
    const wLat = simLatOf(wishCell);
    const wcx = wishCell % SIM_W;
    const wcy = (wishCell - wcx) / SIM_W;
    // Only blocks colonySite can use: the same COLONY_RING (in cells) around the Vila, measured to the
    // block's best cell with a little slack (a block straddling the ring edge still holds ring cells).
    const rr = COLONY_RING + AI_SCOUT_RING_SLACK;
    const gy0 = Math.max(0, Math.floor((wcy - rr) / LAND_BLOCK));
    const gy1 = Math.min(LAND_H - 1, Math.floor((wcy + rr) / LAND_BLOCK));
    const gx0 = Math.floor((wcx - rr) / LAND_BLOCK);
    const gx1 = Math.floor((wcx + rr) / LAND_BLOCK);
    let best = -1;
    let bScore = Infinity;
    for (let gy = gy0; gy <= gy1; gy++) {
      for (let gx = gx0; gx <= gx1; gx++) {
        const k = gy * LAND_W + ((gx % LAND_W) + LAND_W) % LAND_W;
        if (m[k >> 3] & (1 << (k & 7))) continue;
        const c = reps[k];
        if (c < 0 || comp[c] !== hc) continue;
        const o = owner[c];
        if (o && o !== pol) continue;
        const cx = c % SIM_W;
        const ddx = ((cx - wcx + SIM_W + (SIM_W >> 1)) % SIM_W) - (SIM_W >> 1);
        const ddy = (c - cx) / SIM_W - wcy;
        if (ddx * ddx + ddy * ddy > rr * rr) continue;
        const cLon = simLonOf(c);
        const cLat = simLatOf(c);
        const dw = kmBetween(wLon, wLat, cLon, cLat);
        if (kmBetween(hLon, hLat, cLon, cLat) > AI_SCOUT_REACH_KM) continue;
        const score = kmBetween(lon, lat, cLon, cLat) + dw;
        if (score < bScore || (score === bScore && c < best)) {
          bScore = score;
          best = c;
        }
      }
    }
    return best;
  }

  /**
   * Static per known-map block: its most fertile cell an explorer would look for (playable land, not
   * Ermo, walkable, fertility > 0), −1 = none. Built once on first use (never saved).
   */
  private landReps(): Int32Array {
    if (this.repGrid) return this.repGrid;
    const g = this.ctx.world.grid;
    const mc = this.planner.mc;
    const reps = new Int32Array(LAND_W * LAND_H).fill(-1);
    const bestF = new Float32Array(LAND_W * LAND_H);
    for (let c = 0; c < SIM_CELLS; c++) {
      if (!g.playable[c] || g.land[c] < 140 || g.ermo[c] || mc[c] >= 255) continue;
      const f = g.fertility[c];
      if (!(f > 0)) continue;
      const k = landBlockOf(c);
      if (f > bestF[k]) {
        bestF[k] = f;
        reps[k] = c;
      }
    }
    return (this.repGrid = reps);
  }
  private repGrid: Int32Array | null = null;

  /** The nearest town of a realm `pol` has not met (see scoutTarget); with no rng the first found. */
  private scoutTownTarget(pol: number, lon: number, lat: number, hLon: number, hLat: number, hc: number, rng: Rng | null, abroad = false): Readonly<Settlement> | null {
    const b = this.bridge!;
    const knows = this.unitHooks.knows!;
    const lin = b.lineageOf(pol);
    const comp = this.landComp();
    const latReach = AI_SCOUT_REACH_KM / KM_PER_DEG;
    // Towns bucketed by whole degree of latitude, rebuilt when a town is founded (derived, never saved).
    const rev = b.settlementRev();
    let byLat = this.scoutIdx;
    if (!byLat || this.scoutIdxRev !== rev) {
      byLat = this.scoutIdx = Array.from({ length: 181 }, () => []);
      this.scoutIdxRev = rev;
      for (const p of b.polityList())
        if (!p.died) for (const st of b.settlementObjsOf(p.id)) if (st.alive && !st.mobile) byLat[Math.max(0, Math.min(180, Math.floor(st.lat) + 90))].push(st);
    }
    // Who-knows-whom once per realm per call (1 = a target, 2 = skip), only when a town is in reach.
    const seen = this.scoutSeen;
    const touched = this.scoutTouched;
    touched.length = 0;
    let best: Readonly<Settlement> | null = null;
    let bScore = Infinity;
    // Noise hashed per town id (one rng draw for the salt), so the pick never depends on bucket
    // order: towns that changed hands keep their old slot until the next rebuild, a restored game not.
    const salt = rng ? Math.floor(rng.next() * 0x7fffffff) : 0;
    const y0 = Math.max(0, Math.floor(hLat - latReach) + 90);
    const y1 = Math.min(180, Math.floor(hLat + latReach) + 90);
    for (let y = y0; y <= y1 && !(best && !rng); y++) {
      for (const st of byLat[y]) {
        const q = st.polity;
        if (!st.alive || q === pol || seen[q] === 2) continue;
        // abroad (naval AI): only towns on another land mass than hc.
        if ((abroad ? !comp[st.cell] || comp[st.cell] === hc : comp[st.cell] !== hc) || kmBetween(hLon, hLat, st.lon, st.lat) > AI_SCOUT_REACH_KM) continue;
        if (seen[q] === 0) {
          seen[q] = b.lineageOf(q) === lin || knows(pol, q) || b.stageOf(q) === "band" ? 2 : 1;
          touched.push(q);
          if (seen[q] === 2) continue;
        }
        if (!rng) {
          best = st;
          break;
        }
        const score = kmBetween(lon, lat, st.lon, st.lat) + ((fnv(fnv(salt, st.id), st.id) >>> 8) & 0xffff) * (250 / 65536);
        if (score < bScore || (score === bScore && best && st.id < best.id)) {
          bScore = score;
          best = st;
        }
      }
    }
    for (const q of touched) seen[q] = 0;
    return best;
  }
  private scoutIdx: Readonly<Settlement>[][] | null = null;
  private scoutIdxRev = -1;
  private scoutSeen = new Uint8Array(65536);
  private scoutTouched: number[] = [];

  private upkeepDay(s: number, day: number): void {
    const S = this.S;
    // An exploring scout worn below SCOUT_HOME_FRAC turns home mid-leg (checked every 5 days), not only
    // at the next waypoint: legs are 180-400 km, and waiting for the waypoint lost ~4 in 10 AI parties.
    if (S.kind[s] === 2 && S.flags[s] & ARMY_FLAG.exploring && S.men[s] < S.menMax[s] * SCOUT_HOME_FRAC && !S.battle[s] && (day + S.id[s]) % 5 === 0) {
      this.exploreNext(s, day);
      if (!S.used[s]) return; // an AI party melted away
    }
    // An exploring scout left without a route (blocked plan, new order) tries again every 10 days; an
    // AI party done exploring whose way home failed melts away instead of standing idle for ever.
    if (S.kind[s] === 2 && !S.routes[s] && !S.battle[s] && (day + S.id[s]) % 10 === 0 && (S.flags[s] & ARMY_FLAG.exploring || this.isAiRealmUnit(s))) {
      let queued = false;
      for (const q of S.queue) if (q.slot === s) queued = true;
      if (!queued) {
        if (S.flags[s] & ARMY_FLAG.exploring) this.exploreNext(s, day);
        else this.retireScout(s, day);
        if (!S.used[s]) return;
      }
    }
    if (S.retreatUntil[s] && S.retreatUntil[s] <= day) {
      S.retreatUntil[s] = 0;
      // An AI host keeps the "retreating" flag while it regroups: the war AI leaves it alone.
      if (!(S.regroupUntil[s] > day && !this.isPlayerDriven(s))) S.flags[s] &= ~ARMY_FLAG.retreating;
    }
    if (S.regroupUntil[s] && S.regroupUntil[s] <= day && !S.retreatUntil[s]) {
      S.regroupUntil[s] = 0;
      S.flags[s] &= ~ARMY_FLAG.retreating;
    } else if (S.regroupUntil[s] > day && !S.retreatUntil[s] && S.flags[s] & ARMY_FLAG.retreating && this.isPlayerDriven(s)) {
      // Delegation was switched off while regrouping: the player gets the host back at once.
      S.flags[s] &= ~ARMY_FLAG.retreating;
    }
    // Morale recovers slowly out of battle (fed hosts only).
    if (!S.battle[s] && !(S.flags[s] & ARMY_FLAG.starving) && S.morale[s] < 1) S.morale[s] = Math.min(1, S.morale[s] + 0.01);
    // Food (GDD §7): +5/day at home, −1/day elsewhere; then forage or attrition.
    const own = this.ctx.field.owner[S.cell[s]] === S.polity[s];
    if (own) {
      S.food[s] = Math.min(ARMY_FOOD_DAYS, S.food[s] + 5);
      S.flags[s] &= ~ARMY_FLAG.starving;
    }
    // Starving only once the carried food was already gone at the start of the day (the food check
    // used to be chained to the mountain-pass check below, so every host abroad starved at once).
    // M3 supply: a host abroad within SUPPLY_KM of a friendly settlement (or on land it occupies)
    // draws food from the supply line; cut off, it lives on carried food, then starves.
    const supplied = !own && this.suppliedAt(s, day);
    let hungry = false;
    if (supplied) {
      S.food[s] = Math.min(ARMY_FOOD_DAYS, S.food[s] + SUPPLY_FOOD_PER_DAY);
      S.flags[s] &= ~ARMY_FLAG.starving;
    } else if (!own) {
      if (S.food[s] > 0) S.food[s] = Math.max(0, S.food[s] - 1);
      else hungry = true;
    }
    // M3 seasons + attrition in the field (winter at high latitude, monsoon in the tropics).
    if (!own && !S.battle[s]) {
      const loss = seasonAttrition(seasonAt(S.lat[s], day), supplied) + (supplied || S.kind[s] !== 0 ? 0 : UNSUPPLIED_LOSS_PER_DAY);
      if (loss > 0) S.men[s] -= S.men[s] * loss;
    }
    // Bare mountain / glacier passes outside the realm bleed the host a little (the red route leg).
    const tr = this.ctx.world.grid.terrain[S.cell[s]];
    if (!own && !S.battle[s] && (tr === TERRAIN.mountain || tr === TERRAIN.glacier)) S.men[s] -= S.men[s] * MOUNTAIN_LOSS_PER_DAY;
    if (hungry) {
      S.men[s] -= S.men[s] * STARVING_LOSS_PER_DAY;
      S.morale[s] = Math.max(0, S.morale[s] - 0.01);
      if (!(S.flags[s] & ARMY_FLAG.starving)) {
        S.flags[s] |= ARMY_FLAG.starving;
        this.alertFor(s, "starving", "armyArrived", day, `${S.names[s]} passa fome`, "Os víveres acabaram longe de casa: a hoste definha a cada dia. Sua hoste precisa de você.");
      }
      // An AI host idling hungry in foreign land (e.g. a winner parked in enemy land) goes home to
      // resupply instead of wasting away where it stands.
      if (S.kind[s] === 0 && !S.battle[s] && !S.routes[s] && S.retreatUntil[s] <= day && !(S.flags[s] & ARMY_FLAG.retreating) && !this.isPlayerDriven(s) && !this.queued(s)) {
        this.resupply(s, day, false);
        if (!S.used[s]) return;
      }
    }
    // Seguir: re-plan the last leg when the target moved more than a cell.
    if (S.posture[s] === POSTURE_CODE.seguir && !S.battle[s] && S.retreatUntil[s] <= day) {
      const t = this.slot(S.targetArmy[s]);
      if (t < 0) {
        S.posture[s] = POSTURE_CODE.marcha;
        S.targetArmy[s] = 0;
      } else if (day - S.lastPlan[s] >= AI_REPLAN_MIN_DAYS) {
        const r = S.routes[s];
        const tc = S.cell[t];
        const dest = r ? simCellOf(wrapLon(r.destLon), r.destLat) : S.cell[s];
        if (dest !== tc && this.ctx.world.grid.distKm(dest, tc) > 45) this.requestMove(s, S.lon[t], S.lat[t], day);
      }
    }
  }

  /**
   * M3 supply (cached per slot in state, re-evaluated every SUPPLY_EVERY_DAYS or when unknown): on
   * land the host's realm occupies, or within SUPPLY_KM of one of its live settlements.
   */
  private suppliedAt(s: number, day: number): boolean {
    const S = this.S;
    const ok = S.supplyOk!;
    const at = S.supplyAt!;
    if (day - at[s] < SUPPLY_EVERY_DAYS && day >= at[s]) return ok[s] === 1;
    const was = at[s] > -99999 && ok[s] === 1;
    at[s] = day;
    const pol = S.polity[s];
    let v = this.occupation[S.cell[s]] === pol;
    const b = this.bridge;
    if (!v && b) {
      const lon = S.lon[s];
      const lat = S.lat[s];
      for (const id of b.settlementsOf(pol)) {
        const st = b.raw(id);
        if (st && kmBetween(lon, lat, st.lon, st.lat) <= SUPPLY_KM) {
          v = true;
          break;
        }
      }
    }
    if (!v && S.navy.fleets.length) v = this.navy.suppliesAt(pol, S.lon[s], S.lat[s]);
    ok[s] = v ? 1 : 0;
    if (was && !v && S.kind[s] === 0) this.alertFor(s, "starving", "armyArrived", day, `${S.names[s]} perdeu o suprimento`, "A hoste marchou além das linhas de suprimento: agora vive dos víveres que carrega. Volte para perto de suas cidades ou de terra ocupada.");
    return v;
  }

  private queued(s: number): boolean {
    const q = this.S.queue;
    for (let k = 0; k < q.length; k++) if (q[k].slot === s) return true;
    return false;
  }

  /** Player: plan now (uncharged). AI/delegated: queue for the work budget. */
  private requestMove(s: number, toLon: number, toLat: number, day: number): OrderRejectReason | null {
    const S = this.S;
    if (this.isPlayerDriven(s)) {
      const r = this.planFor(s, toLon, toLat, day, false);
      if (typeof r === "string") return r;
      this.setRoute(s, r, day);
      return null;
    }
    const to = simCellOf(toLon, toLat);
    if (this.planner.mc[to] >= 255) return this.ctx.world.grid.land[to] < 128 && this.ctx.world.grid.terrain[to] === TERRAIN.sea ? "openSea" : "unreachable";
    for (let k = S.queue.length - 1; k >= 0; k--) if (S.queue[k].slot === s) S.queue.splice(k, 1);
    S.queue.push({ slot: s, armyId: S.id[s], toLon, toLat, day });
    if (S.queue.length > this.prof.queuePeak) this.prof.queuePeak = S.queue.length;
    S.lastPlan[s] = day;
    return null;
  }

  // ===========================================================================================
  // Battles (docs/M2-SPEC.md §2.6)
  // ===========================================================================================

  /** Would this host start a battle? Not in Defender, not while regrouping after a defeat. */
  private aggressive(s: number, day: number): boolean {
    return this.S.posture[s] !== POSTURE_CODE.defender && this.S.regroupUntil[s] <= day;
  }

  private contacts(day: number): void {
    const S = this.S;
    for (const s of S.order) {
      if (S.kind[s] !== 0 || S.battle[s] || S.retreatUntil[s] > day) continue;
      const pol = S.polity[s];
      // Join a battle in reach first (reinforcements).
      let joined = false;
      // A host regrouping after a defeat does not march into someone else's battle.
      if (S.regroupUntil[s] <= day) for (const b of S.battles) {
        if (b.ended || kmBetween(S.lon[s], S.lat[s], b.lon, b.lat) > b.radiusKm) continue;
        const side = this.sideFor(b, pol);
        if (side < 0) continue;
        this.joinBattle(b, side, s);
        joined = true;
        break;
      }
      if (joined || !this.foe[pol]) continue;
      let foe = -1;
      let foeKm = 1e9;
      this.near(S.lon[s], S.lat[s], 120, (o) => {
        if (o === s || S.kind[o] !== 0 || S.retreatUntil[o] > day || !this.hostile(pol, S.polity[o])) return false;
        const km = kmBetween(S.lon[s], S.lat[s], S.lon[o], S.lat[o]);
        const reach = ENGAGE_MUL * Math.max(zocKm(S.men[s]), zocKm(S.men[o]));
        if (km > reach || !(this.aggressive(s, day) || this.aggressive(o, day))) return false;
        if (km < foeKm || (km === foeKm && S.id[o] < S.id[foe])) {
          foeKm = km;
          foe = o;
        }
        return false;
      });
      if (foe < 0) continue;
      if (S.battle[foe]) {
        const b = this.battleById(S.battle[foe]);
        if (b) {
          const side = this.sideFor(b, pol);
          if (side >= 0) this.joinBattle(b, side, s);
        }
        continue;
      }
      // Attacker: the aggressive one that marches; ties → lower id.
      let att = s;
      let def = foe;
      const aggS = this.aggressive(s, day);
      const aggF = this.aggressive(foe, day);
      const sMoves = aggS && (S.flags[s] & ARMY_FLAG.moving) !== 0;
      const fMoves = aggF && (S.flags[foe] & ARMY_FLAG.moving) !== 0;
      if ((!aggS && aggF) || (fMoves && !sMoves) || (fMoves === sMoves && aggF && aggS && S.id[foe] < S.id[s])) {
        att = foe;
        def = s;
      }
      // An AI host does not storm a host sheltered at its own town, nor a site its realm is
      // warded off (it broke off there before): it breaks off and goes home.
      if (!this.isPlayerDriven(att) && this.spared(att, def, day)) {
        this.breakOff(att, def, day);
        continue;
      }
      // A realm does not grind one enemy host at one ford all season: past the cap the weaker host
      // withdraws instead (unless the player re-committed the attacker since).
      if (this.clashCapped(att, def, day) && this.withdrawWeaker(att, def, day)) continue;
      this.startBattle(att, def, day);
    }
  }

  private battleById(id: number): BattleRec | null {
    for (const b of this.S.battles) if (b.id === id) return b;
    return null;
  }

  /** Side a polity would fight on in battle b (−1 = neither). */
  private sideFor(b: BattleRec, pol: number): number {
    if (b.side[0].polities.includes(pol)) return 0;
    if (b.side[1].polities.includes(pol)) return 1;
    const h0 = b.side[0].polities.some((p) => this.hostile(pol, p));
    const h1 = b.side[1].polities.some((p) => this.hostile(pol, p));
    if (h1 && !h0) return 0;
    if (h0 && !h1) return 1;
    return -1;
  }

  private sideMen(side: SideRec): number {
    const S = this.S;
    let n = 0;
    for (const id of side.armies) {
      const s = this.slot(id);
      if (s >= 0) n += S.men[s];
    }
    return n;
  }

  private startBattle(att: number, def: number, day: number): void {
    const S = this.S;
    const lon = S.lon[att] + wrapDLon(S.lon[def] - S.lon[att]) * 0.5;
    const lat = (S.lat[att] + S.lat[def]) * 0.5;
    const cell = simCellOf(wrapLon(lon), lat);
    const g = this.ctx.world.grid;
    const radius = BATTLE_BUBBLE_ZOC * Math.max(zocKm(S.men[att]), zocKm(S.men[def]));
    let name = "Batalha";
    if (this.bridge) {
      // A field already fought over gets an ordinal ("Segunda Batalha das Margens de …").
      const place = this.bridge.placeName(cell);
      const nth = (S.battleSites.get(place) ?? 0) + 1;
      S.battleSites.set(place, nth);
      name = battleName(place, nth);
    }
    const heroMorale = (s: number): number => {
      const hb = this.lumeHooks ? this.lumeHooks.heroBonus(S.id[s]) : null;
      return hb ? Math.min(1, S.morale[s] + hb.morale) : S.morale[s];
    };
    const mk = (s: number): SideRec => ({ polities: [S.polity[s]], armies: [S.id[s]], menStart: S.men[s], reserves: 0.2 * S.men[s], morale: heroMorale(s), losses: 0, committed: false, retreating: false });
    const b: BattleRec = {
      id: S.nextBattleId++,
      warId: this.ctx.diplomacy.warBetween(S.polity[att], S.polity[def]),
      cell,
      lon: wrapLon(lon),
      lat,
      radiusKm: radius,
      startDay: day,
      days: 0,
      terrain: g.terrain[cell],
      river: g.river[cell] >= 6,
      name,
      side: [mk(att), mk(def)],
      ended: false,
      outcome: "none",
      log: [],
    };
    S.battles.push(b);
    for (const s of [att, def]) {
      S.battle[s] = b.id;
      S.flags[s] |= ARMY_FLAG.inBattle;
      this.alertFor(s, "battleStarted", "battle", day, `${S.names[s]} trava batalha`, `${name}: a ${s === att ? "nossa hoste avança" : "nossa hoste é atacada"}.`, b.id);
    }
  }

  private joinBattle(b: BattleRec, side: number, s: number): void {
    const S = this.S;
    const sd = b.side[side];
    if (!sd.polities.includes(S.polity[s])) sd.polities.push(S.polity[s]);
    sd.armies.push(S.id[s]);
    sd.menStart += S.men[s];
    S.battle[s] = b.id;
    S.flags[s] |= ARMY_FLAG.inBattle;
    this.clearRoute(s);
    this.alertFor(s, "battleStarted", "battle", b.startDay + b.days, `${S.names[s]} entra na batalha`, `${b.name}: reforços chegam ao campo.`, b.id);
  }

  private sideQuality(sd: SideRec): number {
    const S = this.S;
    let q = 0;
    let n = 0;
    for (const id of sd.armies) {
      const s = this.slot(id);
      if (s < 0) continue;
      const hb = this.lumeHooks ? this.lumeHooks.heroBonus(id) : null;
      q += S.quality[s] * (hb ? 1 + hb.quality : 1) * S.men[s];
      n += S.men[s];
    }
    return n > 0 ? q / n : 1;
  }

  /** Largest army of a side (posture / embarked checks). */
  private leadOf(sd: SideRec): number {
    const S = this.S;
    let best = -1;
    for (const id of sd.armies) {
      const s = this.slot(id);
      if (s >= 0 && (best < 0 || S.men[s] > S.men[best])) best = s;
    }
    return best;
  }

  private terrainDefence(t: number): number {
    return t === TERRAIN.hills ? 1.25 : t === TERRAIN.forest ? 1.15 : t === TERRAIN.marsh ? 1.1 : t === TERRAIN.mountain ? 1.5 : 1;
  }

  private applyLoss(sd: SideRec, loss: number): void {
    const S = this.S;
    const total = this.sideMen(sd);
    if (total <= 0 || loss <= 0) return;
    for (const id of sd.armies) {
      const s = this.slot(id);
      if (s >= 0) S.men[s] = Math.max(0, S.men[s] - (loss * S.men[s]) / total);
    }
    sd.losses += loss;
    if (sd.reserves > this.sideMen(sd)) sd.reserves = this.sideMen(sd);
  }

  private battleDay(b: BattleRec, day: number): void {
    if (b.ended) return;
    const S = this.S;
    b.days++;
    const [A, D] = b.side;
    // Prune armies that died / left.
    for (const sd of b.side) sd.armies = sd.armies.filter((id) => this.slot(id) >= 0);
    const totA = this.sideMen(A);
    const totD = this.sideMen(D);
    // A side that ordered Recuar loses now (halved pursuit).
    if (A.retreating || D.retreating || totA <= 0 || totD <= 0) {
      const loser = totA <= 0 ? 0 : totD <= 0 ? 1 : A.retreating ? 0 : 1;
      this.logDay(b, day, 0, 0);
      this.endBattle(b, loser === 0 ? "defender" : "attacker", day, b.side[loser].retreating);
      return;
    }
    const fightA = Math.max(0, totA - A.reserves);
    const fightD = Math.max(0, totD - D.reserves);
    const rng = (k: number) => createRng(mixSeed(this.seed, "battle", b.id, day, k));
    const jA = 0.9 + 0.2 * rng(0).next();
    const jD = 0.9 + 0.2 * rng(1).next();
    const pA = fightA * this.sideQuality(A) * A.morale * jA;
    const pD = fightD * this.sideQuality(D) * D.morale * jD;
    const la = this.leadOf(A);
    const ld = this.leadOf(D);
    let defA = 1;
    let defD = this.terrainDefence(b.terrain) * (b.river ? 1.25 : 1);
    if (la >= 0 && S.posture[la] === POSTURE_CODE.defender) defA *= 1.2;
    if (ld >= 0 && S.posture[ld] === POSTURE_CODE.defender) defD *= 1.2;
    if (la >= 0 && S.flags[la] & ARMY_FLAG.embarked) defA *= EMBARKED_DEFENSE;
    if (ld >= 0 && S.flags[ld] & ARMY_FLAG.embarked) defD *= EMBARKED_DEFENSE;
    const storm = b.stormUntil !== undefined && day <= b.stormUntil ? b.stormSide! : -1;
    const lossA = Math.min(0.25 * fightA, ((0.05 * pD) / defA) * (storm === 0 ? 1.5 : 1));
    const lossD = Math.min(0.25 * fightD, ((0.05 * pA) / defD) * (storm === 1 ? 1.5 : 1));
    this.applyLoss(A, lossA);
    this.applyLoss(D, lossD);
    // Morale: −2 × the day's loss share − 0.03 of fatigue. Two equal fresh hosts (~5 % a day) reach
    // the 0.3 break inside BATTLE_MAX_DAYS (6), so a battle usually decides instead of drawing.
    A.morale = clamp(A.morale - (2 * lossA) / Math.max(1, fightA) - 0.03, 0, 1);
    D.morale = clamp(D.morale - (2 * lossD) / Math.max(1, fightD) - 0.03, 0, 1);
    this.logDay(b, day, lossA, lossD);
    const brokeA = A.morale < 0.3 || this.sideMen(A) < 0.4 * A.menStart;
    const brokeD = D.morale < 0.3 || this.sideMen(D) < 0.4 * D.menStart;
    if (brokeA || brokeD) {
      let outcome: BattleOutcome;
      if (brokeA && brokeD) outcome = A.morale < D.morale ? "defender" : D.morale < A.morale ? "attacker" : "draw";
      else outcome = brokeA ? "defender" : "attacker";
      this.endBattle(b, outcome, day, false);
      return;
    }
    if (b.days >= BATTLE_MAX_DAYS) {
      // Time is up: a clear edge in morale carries the field; only an even fight is a draw.
      const gap = A.morale - D.morale;
      this.endBattle(b, gap >= DECIDE_MORALE_GAP ? "attacker" : gap <= -DECIDE_MORALE_GAP ? "defender" : "draw", day, false);
    }
  }

  private logDay(b: BattleRec, day: number, lossA: number, lossD: number): void {
    const [A, D] = b.side;
    b.log.push({
      day,
      men: [Math.round(Math.max(0, this.sideMen(A) - A.reserves)), Math.round(Math.max(0, this.sideMen(D) - D.reserves))],
      losses: [Math.round(lossA), Math.round(lossD)],
      morale: [Math.round(A.morale * 1000) / 1000, Math.round(D.morale * 1000) / 1000],
    });
    if (b.log.length > BATTLE_MAX_DAYS + 1) b.log.shift();
  }

  private endBattle(b: BattleRec, outcome: BattleOutcome, day: number, retreatOrdered: boolean): void {
    const S = this.S;
    b.ended = true;
    b.outcome = outcome;
    const [A, D] = b.side;
    const bridge = this.bridge;
    if (outcome !== "draw") {
      const w = outcome === "attacker" ? A : D;
      const l = outcome === "attacker" ? D : A;
      const wm = this.sideMen(w);
      const lFight = Math.max(0, this.sideMen(l) - (l.committed ? 0 : l.reserves));
      const ratio = clamp(wm / Math.max(1, this.sideMen(l)), 0.5, 2);
      const pursuit = 0.1 * lFight * ratio * (retreatOrdered || l.retreating ? 0.5 : 1);
      this.applyLoss(l, pursuit);
      for (const p of w.polities) bridge?.addLegitimacy(p, 2);
      for (const p of l.polities) bridge?.addLegitimacy(p, -3);
      for (const id of w.armies) {
        const s = this.slot(id);
        if (s >= 0) S.morale[s] = Math.min(1, w.morale + 0.05);
      }
      // Decisive: the loser broke, routed (Recuar) or lost DECISIVE_LOSS of the men it brought.
      const decisive = l.retreating || l.morale < 0.3 || l.losses >= DECISIVE_LOSS * l.menStart || this.sideMen(l) < 0.4 * l.menStart;
      const foe = w.polities[0];
      for (const id of l.armies) {
        const s = this.slot(id);
        if (s >= 0) {
          S.morale[s] = Math.max(0.15, l.morale);
          // A host beaten again on a field it already fought over this season goes all the way home
          // (no grinding a narrow loser at one ford, battle after battle).
          this.rout(s, day, decisive || this.foughtHere(id, foe, b.lon, b.lat, day), foe, b);
        }
      }
      this.tallyBattle(b, w, l);
      if (this.lumeHooks) {
        const lMen = l.menStart;
        for (const id of w.armies) {
          const s = this.slot(id);
          if (s >= 0) this.lumeHooks.recordBattleWon(id, S.polity[s], S.men[s], lMen, day, b.lon, b.lat, b.name);
        }
      }
    } else {
      // A draw: the side with clearly lower morale steps back home; the other (or both, when even)
      // holds the field in Defender. Neither re-engages on its own: a new contact needs a new order
      // (Marcha + move / Seguir), so two hosts never grind each other in a loop of draws.
      const dm = A.morale - D.morale;
      const weaker = dm < -DRAW_RETREAT_MORALE ? 0 : dm > DRAW_RETREAT_MORALE ? 1 : -1;
      for (let k = 0; k < 2; k++) {
        const sd = b.side[k];
        for (const id of sd.armies) {
          const s = this.slot(id);
          if (s < 0) continue;
          S.morale[s] = sd.morale;
          const hadRoute = S.routes[s] !== null || S.queue.some((q) => q.slot === s);
          for (let q = S.queue.length - 1; q >= 0; q--) if (S.queue[q].slot === s) S.queue.splice(q, 1);
          if (k === weaker) {
            this.retreat(s, day, RETREAT_DAYS);
            S.regroupUntil[s] = Math.max(S.regroupUntil[s], day + REGROUP_SHORT_DAYS);
            this.alertFor(s, "armyArrived", "armyArrived", day, `${S.names[s]} recua`, `${b.name} terminou sem vencedor e a hoste, abatida, recua para casa. A marcha anterior foi cancelada.`, b.id);
            continue;
          }
          S.retreatUntil[s] = day + DRAW_DISENGAGE_DAYS;
          this.clearRoute(s);
          S.posture[s] = POSTURE_CODE.defender;
          S.targetArmy[s] = 0;
          if (hadRoute) this.alertFor(s, "armyArrived", "armyArrived", day, `${S.names[s]} segura o campo`, `${b.name} terminou sem vencedor. A marcha foi suspensa e a hoste se mantém em Defender: dê nova ordem para avançar.`, b.id);
        }
      }
    }
    if (outcome === "draw") this.tallyBattle(b, null, null);
    for (const sd of b.side) {
      for (const id of sd.armies) {
        const s = this.slot(id);
        if (s < 0) continue;
        S.battle[s] = 0;
        S.flags[s] &= ~ARMY_FLAG.inBattle;
      }
    }
    // Clash memory (cap per (realm, enemy host) and site): every host, keyed by the other side's lead realm.
    for (const id of A.armies) S.clashes.push({ p: D.polities[0], x: id, lon: b.lon, lat: b.lat, day });
    for (const id of D.armies) S.clashes.push({ p: A.polities[0], x: id, lon: b.lon, lat: b.lat, day });
    S.ended.push({ day, info: this.battleInfo(b) });
    this.chronicleBattle(b, day);
  }

  /**
   * Nearest own settlements of slot s's polity (by grid km, ties by id), at most `k`, into `out`.
   * Returns the count.
   */
  private nearestOwn(s: number, k: number, out: number[]): number {
    const S = this.S;
    const b = this.bridge!;
    const grid = this.ctx.world.grid;
    out.length = 0;
    const km: number[] = [];
    for (const id of b.settlementsOf(S.polity[s])) {
      const st = b.raw(id);
      if (!st) continue;
      const d = grid.distKm(S.cell[s], st.cell);
      let i = out.length;
      while (i > 0 && (km[i - 1] > d || (km[i - 1] === d && out[i - 1] > id))) i--;
      if (i >= k) continue;
      out.splice(i, 0, id);
      km.splice(i, 0, d);
      if (out.length > k) {
        out.length = k;
        km.length = k;
      }
    }
    return out.length;
  }

  private homeScratch: number[] = [];

  /**
   * Send slot s home: a route to the nearest own settlement it can reach (tries the 3 nearest;
   * planned at once, not charged to the AI budget: routs are rare). Returns the ETA in days (0 = it
   * already stands at home), or −1 when no own settlement is reachable.
   */
  private sendHome(s: number, day: number): number {
    const S = this.S;
    const b = this.bridge;
    if (!b) return -1;
    const n = this.nearestOwn(s, 3, this.homeScratch);
    for (let i = 0; i < n; i++) {
      const st = b.raw(this.homeScratch[i]);
      if (!st) continue;
      if (this.ctx.world.grid.distKm(S.cell[s], st.cell) < 5) return 0;
      const r = this.planFor(s, st.lon, st.lat, day, false);
      if (typeof r === "string") continue;
      this.setRoute(s, r, day);
      return Math.max(1, r.plan.etaDays);
    }
    return -1;
  }

  /** Loser routes toward its nearest own settlement (ignores ZOC, cannot be engaged). */
  private retreat(s: number, day: number, days: number): void {
    const S = this.S;
    S.retreatUntil[s] = day + days;
    S.flags[s] |= ARMY_FLAG.retreating;
    S.posture[s] = POSTURE_CODE.marcha;
    S.targetArmy[s] = 0;
    for (let q = S.queue.length - 1; q >= 0; q--) if (S.queue[q].slot === s) S.queue.splice(q, 1);
    this.clearRoute(s);
    this.sendHome(s, day);
  }

  /**
   * A beaten host. Narrow defeat: steps back (RETREAT_DAYS) and regroups briefly. Decisive defeat:
   * marches all the way home (cannot be engaged on the way, at most RETREAT_MAX_DAYS) and regroups
   * REGROUP_DAYS there; a host that cannot reach any own settlement disperses if it stands in
   * foreign land.
   */
  private rout(s: number, day: number, decisive: boolean, foe: number, b: BattleRec): void {
    const S = this.S;
    void foe;
    S.battle[s] = 0;
    S.flags[s] &= ~ARMY_FLAG.inBattle;
    if (!decisive) {
      this.retreat(s, day, RETREAT_DAYS);
      S.regroupUntil[s] = Math.max(S.regroupUntil[s], day + RETREAT_DAYS + REGROUP_SHORT_DAYS);
      return;
    }
    S.flags[s] |= ARMY_FLAG.retreating;
    S.posture[s] = POSTURE_CODE.marcha;
    S.targetArmy[s] = 0;
    for (let q = S.queue.length - 1; q >= 0; q--) if (S.queue[q].slot === s) S.queue.splice(q, 1);
    this.clearRoute(s);
    const eta = this.sendHome(s, day);
    if (eta === 0 && S.men[s] < this.minHost(S.polity[s]) && !this.isPlayerDriven(s) && this.disband(S.polity[s], S.id[s], day).ok) return;
    if (eta < 0 && this.ctx.field.owner[S.cell[s]] !== S.polity[s]) {
      this.disperse(s, day, `${b.name} desbaratou a hoste longe de casa e sem caminho de volta: os sobreviventes se dispersaram.`);
      return;
    }
    const until = day + Math.min(RETREAT_MAX_DAYS, Math.max(RETREAT_DAYS, eta + 1));
    S.retreatUntil[s] = until;
    S.regroupUntil[s] = Math.max(S.regroupUntil[s], until + REGROUP_DAYS);
    this.alertFor(s, "armyArrived", "armyArrived", day, `${S.names[s]} bate em retirada`, `Derrotada ${emPlace(battlePlace(b.name))}, a hoste foge para terra amiga e precisará se reagrupar antes de voltar ao combate.`, b.id);
  }

  /** The host breaks up where it stands: a quarter of the men find their way back to the levy pool. */
  private disperse(s: number, day: number, why: string): void {
    const S = this.S;
    this.alertFor(s, "armyArrived", "armyArrived", day, `${S.names[s]} se dispersa`, why);
    const r = this.S.econ.get(S.polity[s]);
    if (r) r.mao = Math.min(Math.max(r.maoMax, r.mao), r.mao + 0.25 * S.men[s]);
    this.kill(s);
  }

  /**
   * Did the attacker's realm already fight the defending host CLASH_CAP times around here this season
   * (or the defender's realm the attacking host)? Keyed by (realm, host), so a realm taking turns with
   * several hosts against one enemy host is capped too. A player order to the ATTACKING host since then
   * (re-commit) lifts the cap.
   */
  private clashCapped(x: number, y: number, day: number): boolean {
    const S = this.S;
    const cl = S.clashes;
    if (!cl.length) return false;
    const px = S.polity[x];
    const py = S.polity[y];
    const ix = S.id[x];
    const iy = S.id[y];
    const lon = S.lon[x] + wrapDLon(S.lon[y] - S.lon[x]) * 0.5;
    const lat = (S.lat[x] + S.lat[y]) * 0.5;
    const commit = S.commitDay[x];
    let nx = 0;
    let ny = 0;
    for (let i = 0; i < cl.length; i++) {
      const c = cl[i];
      if (day - c.day > CLASH_SEASON_DAYS || commit > c.day) continue;
      const vsY = c.p === px && c.x === iy;
      const vsX = c.p === py && c.x === ix;
      if (!vsY && !vsX) continue;
      if (kmBetween(lon, lat, c.lon, c.lat) > CLASH_SITE_KM) continue;
      if (vsY) ny++;
      if (vsX) nx++;
    }
    return Math.max(nx, ny) >= CLASH_CAP;
  }

  /** Did host `id` already fight realm `foe` within CLASH_SITE_KM of (lon, lat) this season? */
  private foughtHere(id: number, foe: number, lon: number, lat: number, day: number): boolean {
    const cl = this.S.clashes;
    for (let i = cl.length - 1; i >= 0; i--) {
      const c = cl[i];
      if (day - c.day > CLASH_SEASON_DAYS) break;
      if (c.x === id && c.p === foe && kmBetween(lon, lat, c.lon, c.lat) <= CLASH_SITE_KM) return true;
    }
    return false;
  }

  /** Slot s stands at one of its own settlements (within SHELTER_KM, on own land). */
  private atOwnTown(s: number): boolean {
    const S = this.S;
    if (this.ctx.field.owner[S.cell[s]] !== S.polity[s] || !this.bridge) return false;
    if (this.nearestOwn(s, 1, this.homeScratch) === 0) return false;
    const st = this.bridge.raw(this.homeScratch[0]);
    return !!st && kmBetween(S.lon[s], S.lat[s], st.lon, st.lat) <= SHELTER_KM;
  }

  /** A ward of realm p covering (lon, lat) today, or −1. */
  private wardAt(p: number, lon: number, lat: number, day: number): number {
    const w = this.S.wards;
    for (let i = 0; i < w.length; i++) if (w[i].p === p && w[i].until > day && kmBetween(lon, lat, w[i].lon, w[i].lat) <= WARD_KM) return i;
    return -1;
  }

  /**
   * Would AI host att leave def alone? def shelters at one of its own towns (no storming before
   * sieges), or stands in a site att's realm is warded off.
   */
  private spared(att: number, def: number, day: number): boolean {
    const S = this.S;
    // With sieges in (M2a-2) a host sheltered at its own town is no longer out of reach: the attacker
    // gives battle at the walls (the clash cap and the siege decide what follows).
    return this.wardAt(S.polity[att], S.lon[def], S.lat[def], day) >= 0;
  }

  /**
   * AI host att breaks off from def (sheltered / warded): its realm is warded off def's site for
   * WARD_DAYS (other AI hosts of the realm marching into it turn back too) and att goes home.
   */
  private breakOff(att: number, def: number, day: number): void {
    const S = this.S;
    const p = S.polity[att];
    if (this.wardAt(p, S.lon[def], S.lat[def], day) < 0) {
      S.wards.push({ p, x: S.id[def], lon: S.lon[def], lat: S.lat[def], until: day + WARD_DAYS });
      this.alertFor(def, "armyArrived", "armyArrived", day, `${S.names[def]} resiste`, "A hoste inimiga não ousou atacar a nossa hoste abrigada na cidade e se retira. Por meses aquele reino não voltará a atacar aqui.");
      // Other AI hosts of the realm already marching into the site turn back as well.
      for (const o of S.order) {
        if (o === att || S.polity[o] !== p || S.kind[o] !== 0 || S.battle[o] || this.isPlayerDriven(o) || S.retreatUntil[o] > day) continue;
        const r = S.routes[o];
        let into = !!r && kmBetween(wrapLon(r.destLon), r.destLat, S.lon[def], S.lat[def]) <= WARD_KM;
        for (let q = 0; !into && q < S.queue.length; q++) if (S.queue[q].slot === o && kmBetween(S.queue[q].toLon, S.queue[q].toLat, S.lon[def], S.lat[def]) <= WARD_KM) into = true;
        if (into) this.resupply(o, day, true);
      }
    }
    this.retreat(att, day, RETREAT_DAYS);
    S.regroupUntil[att] = Math.max(S.regroupUntil[att], day + RETREAT_DAYS + REGROUP_SHORT_DAYS);
  }

  /**
   * An AI host goes home to its nearest own settlement (resupply / turn back), holding the
   * `retreating` flag until RESUPPLY_DAYS after its ETA so the war AI does not send it straight back.
   * Without any way home it disperses when `orDisperse` (starving in foreign land).
   */
  private resupply(s: number, day: number, keepIfStuck: boolean): void {
    const S = this.S;
    for (let q = S.queue.length - 1; q >= 0; q--) if (S.queue[q].slot === s) S.queue.splice(q, 1);
    this.clearRoute(s);
    S.posture[s] = POSTURE_CODE.marcha;
    S.targetArmy[s] = 0;
    const eta = this.sendHome(s, day);
    if (eta < 0) {
      if (!keepIfStuck && this.ctx.field.owner[S.cell[s]] !== S.polity[s]) this.disperse(s, day, "Sem víveres e sem caminho de volta, a hoste se desfez em terra inimiga.");
      return;
    }
    S.flags[s] |= ARMY_FLAG.retreating;
    S.regroupUntil[s] = Math.max(S.regroupUntil[s], day + eta + RESUPPLY_DAYS);
  }

  /**
   * The cap fired: the weaker host (power = men × quality × morale; ties → higher id) pulls back home.
   * A weaker host already standing at its own town has nowhere to go: then the other one breaks off
   * instead (no storming of towns before sieges). Returns false when neither can withdraw (they fight).
   */
  private withdrawWeaker(x: number, y: number, day: number): boolean {
    const S = this.S;
    const px = S.men[x] * S.quality[x] * S.morale[x];
    const py = S.men[y] * S.quality[y] * S.morale[y];
    const weak = px < py || (px === py && S.id[x] > S.id[y]) ? x : y;
    for (const s of weak === x ? [x, y] : [y, x]) {
      if (this.nearestOwn(s, 1, this.homeScratch) === 0) continue;
      const st = this.bridge!.raw(this.homeScratch[0]);
      if (!st || this.ctx.world.grid.distKm(S.cell[s], st.cell) < 5) continue;
      if (s !== weak && !this.isPlayerDriven(s)) {
        // The stronger AI host breaks off at the weaker host's own town: ward the site (no return visits).
        const o = s === x ? y : x;
        if (this.wardAt(S.polity[s], S.lon[o], S.lat[o], day) < 0) S.wards.push({ p: S.polity[s], x: S.id[o], lon: S.lon[o], lat: S.lat[o], until: day + WARD_DAYS });
      }
      this.retreat(s, day, RETREAT_DAYS);
      S.regroupUntil[s] = Math.max(S.regroupUntil[s], day + RETREAT_DAYS + REGROUP_SHORT_DAYS);
      this.alertFor(
        s,
        "armyArrived",
        "armyArrived",
        day,
        `${S.names[s]} recua`,
        s === weak
          ? "Depois de batalhas seguidas no mesmo campo, a hoste mais fraca se retira para não ser destruída. Dê nova ordem para voltar a combater."
          : "Depois de batalhas seguidas no mesmo campo, a hoste rompe o contato e volta para casa. Dê nova ordem para voltar a combater.",
      );
      return true;
    }
    return false;
  }

  /** Battle tallies for the war score (winner/loser null = a draw). */
  private tallyBattle(b: BattleRec, w: SideRec | null, l: SideRec | null): void {
    const S = this.S;
    if (!b.warId) return;
    let t = S.tally.get(b.warId);
    if (!t) {
      t = { battles: 0, by: new Map() };
      S.tally.set(b.warId, t);
    }
    t.battles++;
    const rec = (p: number) => {
      let r = t!.by.get(p);
      if (!r) {
        r = [0, 0, 0, 0];
        t!.by.set(p, r);
      }
      return r;
    };
    const [A, D] = b.side;
    // Men lost / killed go to each side's lead polity (a side is one camp of the war).
    rec(A.polities[0])[2] += A.losses;
    rec(A.polities[0])[3] += D.losses;
    rec(D.polities[0])[2] += D.losses;
    rec(D.polities[0])[3] += A.losses;
    if (w && l) {
      for (const p of w.polities) rec(p)[0]++;
      for (const p of l.polities) rec(p)[1]++;
    }
  }

  private chronicleBattle(b: BattleRec, day: number): void {
    const bridge = this.bridge;
    if (!bridge) return;
    const [A, D] = b.side;
    const dip = this.ctx.diplomacy;
    const total = A.menStart + D.menStart;
    const player = dip.playerPolity;
    const involved = player !== 0 && (A.polities.includes(player) || D.polities.includes(player));
    const lineages: number[] = [];
    for (const sd of b.side) for (const p of sd.polities) {
      const l = bridge.lineageOf(p);
      if (!lineages.includes(l)) lineages.push(l);
    }
    const nameOf = (sd: SideRec) => bridge.shortName(sd.polities[0]) || "Sem-Nome";
    const place = battlePlace(b.name);
    const y = yearPhrase(yearASOf(day));
    let text: string;
    let actors: number[];
    if (b.outcome === "draw") {
      actors = [A.polities[0], D.polities[0]];
      text = `${y}, as hostes de ${nameOf(A)} e de ${nameOf(D)} bateram-se por ${b.days} dias ${emPlace(place)} e recuaram sem vencedor, deixando ${menPt(A.losses + D.losses)} mortos no campo.`;
    } else {
      const w = b.outcome === "attacker" ? A : D;
      const l = b.outcome === "attacker" ? D : A;
      actors = [w.polities[0], l.polities[0]];
      const how = l.retreating ? "fizeram recuar" : l.morale < 0.3 ? "quebraram" : "desbarataram";
      text = `${y}, as hostes de ${nameOf(w)} ${how} as de ${nameOf(l)} ${emPlace(place)}, ao fim de ${b.days === 1 ? "um dia" : `${b.days} dias`} de luta; ${menPt(l.losses)} dos vencidos ficaram no campo.`;
    }
    const ev: Omit<ChronicleEvent, "id"> = {
      day,
      yearAS: yearASOf(day),
      type: "battle",
      actors,
      actorNames: actors.map((p) => bridge.shortName(p)),
      lineages,
      place: { lon: b.lon, lat: b.lat, name: place },
      causes: [{ kind: "war", text: "a guerra", weight: 1 }],
      title: b.name,
      text,
      importance: total >= 20000 || involved ? 2 : 1,
      category: "battle",
    };
    bridge.emitEvent(ev);
  }

  private battleInfo(b: BattleRec): BattleInfo {
    const S = this.S;
    const side = (sd: SideRec): BattleSide => {
      const tot = this.sideMen(sd);
      return {
        polityIds: sd.polities.slice(),
        armyIds: sd.armies.slice(),
        men: Math.round(Math.max(0, tot - (sd.committed ? 0 : sd.reserves))),
        menStart: Math.round(sd.menStart),
        reserves: Math.round(sd.committed ? 0 : sd.reserves),
        morale: Math.round(sd.morale * 1000) / 1000,
        losses: Math.round(sd.losses),
        committed: sd.committed,
        retreating: sd.retreating,
        prodigy: b.prod ? b.prod[b.side.indexOf(sd)] : null,
      };
    };
    void S;
    const days = b.days;
    const act: 1 | 2 | 3 = b.ended || days >= 4 ? 3 : days >= 2 ? 2 : 1;
    return {
      id: b.id,
      name: b.name,
      warId: b.warId,
      lon: b.lon,
      lat: b.lat,
      radiusKm: b.radiusKm,
      startDay: b.startDay,
      days,
      act,
      terrain: b.terrain as TerrainClass,
      river: b.river,
      attacker: side(b.side[0]),
      defender: side(b.side[1]),
      state: b.ended ? "ended" : "fighting",
      outcome: b.outcome,
      log: b.log.map((l) => ({ day: l.day, men: [l.men[0], l.men[1]], losses: [l.losses[0], l.losses[1]], morale: [l.morale[0], l.morale[1]] })),
    };
  }

  // ===========================================================================================
  // Sieges (docs/M2-SPEC.md §2.7, M2a-2)
  // ===========================================================================================

  private siegeById(id: number): SiegeRec | null {
    for (const sg of this.S.sieges) if (sg.id === id) return sg;
    return null;
  }

  private siegeOfArmy(armyId: number): number {
    for (const sg of this.S.sieges) if (!sg.ended && sg.armies.includes(armyId)) return sg.id;
    return 0;
  }

  /** Is the cell already held (occupied) by `pol` or one of its allies? */
  private heldBy(pol: number, cell: number): boolean {
    const o = this.occupation[cell];
    return o !== 0 && (o === pol || !this.hostile(o, pol));
  }

  /** Player/AI `siege` order: invest at once when on the spot, else march there (the siege starts on arrival). */
  private siegeOrder(polity: number, armyId: number, sid: number, day: number): Result {
    const s = this.mine(polity, armyId);
    if (typeof s === "string") return { ok: false, reason: s };
    const S = this.S;
    if (S.kind[s] !== 0) return { ok: false, reason: "invalid" };
    if (S.battle[s] || S.retreatUntil[s] > day) return { ok: false, reason: "busy" };
    const st = this.bridge!.raw(sid);
    if (!st || st.mobile) return { ok: false, reason: "invalid" };
    if (!this.hostile(polity, st.polity)) return { ok: false, reason: "notAtWar" };
    if (this.heldBy(polity, st.cell)) return { ok: false, reason: "invalid" };
    this.commit(s, day);
    S.targetSettlement[s] = sid;
    if (kmBetween(S.lon[s], S.lat[s], st.lon, st.lat) <= SIEGE_KM) {
      this.clearRoute(s);
      this.joinSiege(s, st, day);
      return { ok: true };
    }
    const why = this.requestMove(s, st.lon, st.lat, day);
    if (why) {
      S.targetSettlement[s] = 0;
      return { ok: false, reason: why };
    }
    return { ok: true };
  }

  /** Slot s invests settlement st (joins the running siege of its realm there, or starts one). */
  private joinSiege(s: number, st: TownView, day: number): void {
    const S = this.S;
    const pol = S.polity[s];
    S.targetSettlement[s] = st.id;
    for (const sg of S.sieges) {
      if (sg.ended || sg.sid !== st.id) continue;
      if (!sg.armies.includes(S.id[s]) && this.hostile(pol, sg.att)) continue;
      if (!sg.armies.includes(S.id[s])) sg.armies.push(S.id[s]);
      return;
    }
    const b = this.bridge!;
    const stage = st.stage;
    const capital = b.capitalOf(st.polity) === st.id;
    const wallMax = WALL_HP[stage] + (capital && stage >= 2 ? 30 : 0);
    const garMax = Math.max(50, Math.min(0.1 * st.pop, GARRISON_CAP[stage]));
    const sg: SiegeRec = {
      id: S.nextSiegeId++,
      warId: this.ctx.diplomacy.warBetween(pol, st.polity),
      sid: st.id,
      cell: st.cell,
      lon: st.lon,
      lat: st.lat,
      stage,
      name: st.name,
      att: pol,
      def: st.polity,
      armies: [S.id[s]],
      startDay: day,
      wallHp: wallMax,
      wallMax,
      garrison: garMax,
      garMax,
      food: SIEGE_FOOD[stage],
      state: "investing",
      lastAssault: day,
      ended: false,
    };
    S.sieges.push(sg);
    this.clearRoute(s);
    this.siegeAlert(
      sg,
      "siegeStarted",
      day,
      `Cerco a ${st.name}`,
      wallMax > 0
        ? `${S.names[s]} cerca ${st.name}. As muralhas cederão aos poucos; a fome fará o resto, ou ordene o assalto.`
        : `${S.names[s]} cerca ${st.name}, sem muralhas: o lugar cairá se ninguém o defender.`,
    );
    this.siegeChronicle(sg, "siegeBegan", day, `${yearPhrase(yearASOf(day))}, as hostes de ${b.shortName(pol) || "Sem-Nome"} puseram cerco a ${st.name}, de ${b.shortName(st.polity) || "Sem-Nome"}.`, 1);
  }

  /** Daily: auto-investment (a host standing still at an enemy town), then each siege's day. */
  private siegeStep(day: number): void {
    const S = this.S;
    if (!this.bridge) return;
    for (const s of S.order) {
      if (S.kind[s] !== 0 || S.battle[s] || S.routes[s] || S.retreatUntil[s] > day || S.regroupUntil[s] > day) continue;
      if (S.men[s] < this.minHost(S.polity[s]) || this.foe[S.polity[s]] !== 1 || S.posture[s] === POSTURE_CODE.defender) continue;
      if (this.siegeOfArmy(S.id[s]) || this.queued(s)) continue;
      const st = this.enemyTownAt(s, 1, SIEGE_KM);
      if (st) this.joinSiege(s, st, day);
      else {
        S.targetSettlement[s] = 0;
        // An idle AI host marches on the nearest enemy town in reach (it invests it on arrival): a
        // host in the field does not just stand there. Checked weekly (path requests cost).
        if (this.isPlayerDriven(s) || (day + S.id[s]) % 7 !== 0) continue;
        const far = this.enemyTownAt(s, SEEK_CELLS, SEEK_KM);
        if (far) this.siegeOrder(S.polity[s], S.id[s], far.id, day);
      }
    }
    for (const sg of S.sieges) if (!sg.ended) this.siegeDay(sg, day);
    if (S.sieges.length) S.sieges = S.sieges.filter((x) => !x.ended);
  }

  /** Nearest settlement of a realm slot s is at real war with, within SIEGE_KM, not already held. */
  private enemyTownAt(s: number, rc: number, maxKm: number): TownView | null {
    const S = this.S;
    const b = this.bridge!;
    const pol = S.polity[s];
    const c0 = S.cell[s];
    const cx = c0 % SIM_W;
    const cy = (c0 / SIM_W) | 0;
    let best: TownView | null = null;
    let bestKm = maxKm;
    for (let dy = -rc; dy <= rc; dy++) {
      const y = cy + dy;
      if (y < 0 || y >= SIM_H) continue;
      for (let dx = -rc; dx <= rc; dx++) {
        const sid = b.settlementAt(y * SIM_W + ((cx + dx + SIM_W) % SIM_W));
        if (!sid) continue;
        const st = b.raw(sid);
        if (!st || st.mobile || !this.hostile(pol, st.polity) || this.heldBy(pol, st.cell)) continue;
        const km = kmBetween(S.lon[s], S.lat[s], st.lon, st.lat);
        if (km <= bestKm) {
          bestKm = km;
          best = st;
        }
      }
    }
    return best;
  }

  private siegeDay(sg: SiegeRec, day: number): void {
    const S = this.S;
    const b = this.bridge!;
    const st = b.raw(sg.sid);
    if (!st || st.polity !== sg.def) {
      this.endSiege(sg, st && st.polity === sg.att ? "fallen" : "lifted", day, true);
      return;
    }
    if (!this.hostile(sg.att, sg.def)) {
      this.endSiege(sg, "lifted", day, true);
      return;
    }
    // Besiegers still on the spot (not routed); those in a battle hold the ring but do no work.
    sg.armies = sg.armies.filter((id) => {
      const s = this.slot(id);
      return s >= 0 && S.retreatUntil[s] <= day && !S.routes[s] && kmBetween(S.lon[s], S.lat[s], sg.lon, sg.lat) <= SIEGE_KM * 1.5;
    });
    if (!sg.armies.length) {
      this.endSiege(sg, "lifted", day);
      return;
    }
    let men = 0;
    for (const id of sg.armies) {
      const s = this.slot(id);
      if (!S.battle[s]) men += S.men[s];
    }
    // A defending host at the walls: no siege work while it stands (the field battle decides).
    let relief = 0;
    this.near(sg.lon, sg.lat, SIEGE_KM, (o) => {
      if (S.kind[o] === 0 && S.retreatUntil[o] <= day && this.hostile(S.polity[o], sg.att) && kmBetween(sg.lon, sg.lat, S.lon[o], S.lat[o]) <= SIEGE_KM) relief += S.men[o];
      return false;
    });
    if (men <= 0 || relief >= 0.5 * men) return;
    if (sg.wallMax <= 0) {
      // Unwalled aldeia/camp: taken after a day of an enemy host on it with no defender.
      if (day - sg.startDay >= 1) this.endSiege(sg, "fallen", day);
      return;
    }
    if (men >= sg.garrison) {
      sg.food = Math.max(0, sg.food - 1);
      if (sg.food <= 0) {
        const loss = sg.garrison * 0.03;
        sg.garrison -= loss;
        b.addPop(sg.sid, -loss);
        if (sg.state === "investing") {
          sg.state = "starving";
          this.siegeAlert(sg, "starving", day, `Fome em ${sg.name}`, `Os víveres de ${sg.name} acabaram: a guarnição definha a cada dia.`);
        }
      }
    }
    // Siege engines and sappers: walls of a vila give way in weeks to a couple of months, a cidade's in a season.
    sg.wallHp = Math.max(0, sg.wallHp - Math.max(0.2, men / 2500));
    if (sg.wallHp <= 0 && sg.state !== "breached") {
      sg.state = "breached";
      this.siegeAlert(sg, "besieged", day, `Brecha em ${sg.name}`, `As muralhas de ${sg.name} ruíram. A cidade está aberta ao assalto.`);
    }
    if (sg.garrison < 0.05 * sg.garMax) {
      this.endSiege(sg, "fallen", day);
      return;
    }
    // AI besiegers storm a breached town (or one far outnumbered) every week; the player decides.
    const lead = this.slot(sg.armies[0]);
    if (lead >= 0 && !this.isPlayerDriven(lead) && day - sg.lastAssault >= 7) {
      const ratio = this.siegePower(sg) / Math.max(1, sg.garrison * (1 + sg.wallHp / 40));
      if (sg.wallHp <= 0 ? ratio >= 1.1 : ratio >= 2.5) this.assault(sg, day);
    }
  }

  private siegePower(sg: SiegeRec): number {
    const S = this.S;
    let p = 0;
    for (const id of sg.armies) {
      const s = this.slot(id);
      if (s >= 0 && !S.battle[s]) p += S.men[s] * S.quality[s] * S.morale[s];
    }
    return p;
  }

  /** Assault: one day of battle at the walls (defence × (1 + wallHp / 40)); the city falls if the garrison breaks. */
  private assault(sg: SiegeRec, day: number): void {
    const S = this.S;
    sg.lastAssault = day;
    const att = this.siegePower(sg);
    const defP = Math.max(1, sg.garrison * (1 + sg.wallHp / 40));
    const j = 0.85 + 0.3 * createRng(mixSeed(this.seed, "assault", sg.id, day)).next();
    const ratio = (att * j) / defP;
    const garLoss = Math.min(sg.garrison, 0.25 * sg.garrison * Math.min(2, ratio));
    const attLoss = (0.15 * defP) / Math.max(0.5, ratio);
    sg.garrison -= garLoss;
    this.bridge!.addPop(sg.sid, -garLoss);
    let tot = 0;
    for (const id of sg.armies) {
      const s = this.slot(id);
      if (s >= 0) tot += S.men[s];
    }
    for (const id of sg.armies) {
      const s = this.slot(id);
      if (s < 0 || tot <= 0) continue;
      S.men[s] = Math.max(0, S.men[s] - (attLoss * S.men[s]) / tot);
      S.morale[s] = clamp(S.morale[s] + (ratio >= 1.5 ? 0.05 : -0.1), 0, 1);
    }
    if (ratio >= 1.5 || sg.garrison < 0.05 * sg.garMax) this.endSiege(sg, "fallen", day);
    else this.siegeAlert(sg, "besieged", day, `O assalto a ${sg.name} foi repelido`, `As muralhas resistiram: ${menPt(Math.round(attLoss))} caíram ao pé delas.`);
  }

  private endSiege(sg: SiegeRec, state: "fallen" | "lifted", day: number, quiet = false): void {
    const S = this.S;
    const b = this.bridge!;
    const starved = sg.food <= 0;
    sg.ended = true;
    sg.state = state;
    for (const id of sg.armies) {
      const s = this.slot(id);
      if (s >= 0 && S.targetSettlement[s] === sg.sid) S.targetSettlement[s] = 0;
    }
    if (state === "fallen") {
      const st = b.raw(sg.sid);
      if (st && st.polity === sg.def) {
        // GDD §6f: the town falls with its whole territory (the occupier uses its land and nodes
        // until the peace). Before city territories existed (first month): the 2-cell basin.
        this.occupyCity(sg.sid, sg.def, sg.att, sg.cell);
        b.addLoyalty(sg.sid, -20);
        if (this.lumeHooks) {
          for (const id of sg.armies) {
            const s = this.slot(id);
            if (s >= 0 && S.polity[s] === sg.att) this.lumeHooks.recordDeed(id, sg.att, "siege", day, sg.lon, sg.lat, sg.name);
          }
        }
        b.pushTransfer({ kind: "stamp", day, polityId: sg.att, fromIds: [sg.def], lon: sg.lon, lat: sg.lat, radiusKm: 60, eventId: 0 });
      }
      if (!quiet) {
        this.siegeAlert(sg, "besieged", day, `${sg.name} caiu`, `${sg.name} abriu as portas às hostes de ${b.shortName(sg.att) || "Sem-Nome"}. A cidade fica ocupada até a paz.`);
        this.siegeChronicle(sg, "siegeFell", day, `${yearPhrase(yearASOf(day))}, ${sg.name} caiu diante das hostes de ${b.shortName(sg.att) || "Sem-Nome"}${starved ? ", vencida pela fome" : ""}.`, 2);
      }
    } else if (!quiet) {
      this.siegeAlert(sg, "besieged", day, `Cerco a ${sg.name} levantado`, `As hostes deixaram os muros de ${sg.name}.`);
      this.siegeChronicle(sg, "siegeLifted", day, `${yearPhrase(yearASOf(day))}, o cerco a ${sg.name} foi levantado.`, 1);
    }
    S.siegeEnded.push({ day, info: this.siegeInfo(sg) });
  }

  private siegeAlert(sg: SiegeRec, kind: WarAlert["kind"], day: number, title: string, body: string): void {
    const p = this.ctx.diplomacy.playerPolity;
    if (!p || (p !== sg.att && p !== sg.def)) return;
    this.alerts.push({ kind, category: "siege", day, title, body, lon: sg.lon, lat: sg.lat, armyId: sg.armies[0] ?? 0, battleId: 0, siegeId: sg.id });
  }

  private siegeChronicle(sg: SiegeRec, type: "siegeBegan" | "siegeFell" | "siegeLifted", day: number, text: string, importance: number): void {
    const b = this.bridge;
    if (!b) return;
    const p = this.ctx.diplomacy.playerPolity;
    const involved = p !== 0 && (p === sg.att || p === sg.def);
    const actors = [sg.att, sg.def];
    const lineages: number[] = [];
    for (const a of actors) {
      const l = b.lineageOf(a);
      if (!lineages.includes(l)) lineages.push(l);
    }
    const ev = {
      day,
      yearAS: yearASOf(day),
      type,
      actors,
      actorNames: actors.map((a) => b.shortName(a)),
      lineages,
      place: { lon: sg.lon, lat: sg.lat, name: sg.name },
      causes: [{ kind: "siege", text: "o cerco", weight: 1 }],
      title: type === "siegeBegan" ? `Cerco a ${sg.name}` : type === "siegeFell" ? `Queda de ${sg.name}` : `Fim do cerco a ${sg.name}`,
      text,
      importance: involved ? Math.max(2, importance) : importance,
      category: "siege",
    } as Omit<ChronicleEvent, "id">;
    b.emitEvent(ev);
  }

  private siegeInfo(sg: SiegeRec): SiegeInfo {
    const wallPart = sg.wallMax > 0 ? 1 - sg.wallHp / sg.wallMax : 1;
    const garPart = 1 - sg.garrison / Math.max(1, sg.garMax);
    return {
      id: sg.id,
      warId: sg.warId,
      settlementId: sg.sid,
      settlementName: sg.name,
      lon: sg.lon,
      lat: sg.lat,
      stage: sg.stage as SettlementStage,
      besiegerPolity: sg.att,
      defenderPolity: sg.def,
      armyIds: sg.armies.slice(),
      startDay: sg.startDay,
      wallHp: Math.round(sg.wallHp * 10) / 10,
      wallHpMax: sg.wallMax,
      garrison: Math.round(sg.garrison),
      garrisonMax: Math.round(sg.garMax),
      foodDays: Math.round(sg.food),
      state: sg.state,
      progress: sg.state === "fallen" ? 1 : Math.round(clamp(0.5 * wallPart + 0.5 * garPart, 0, 1) * 1000) / 1000,
    };
  }

  sieges(): SiegeInfo[] {
    const S = this.S;
    if (!S.sieges.length && !S.siegeEnded.length) return EMPTY_SIEGES;
    const out: SiegeInfo[] = [];
    for (const sg of S.sieges) if (!sg.ended) out.push(this.siegeInfo(sg));
    for (const e of S.siegeEnded) out.push(e.info);
    return out;
  }

  // ===========================================================================================
  // Occupation (docs/M2-SPEC.md §2.8, M2a-2)
  // ===========================================================================================

  /**
   * Occupied cells in ascending order (same order as a full scan of the overlay). Derived from a
   * push-only list (perf: no 512K-cell scans per tick); rebuilt by a full scan whenever its count
   * disagrees with occCount (fresh engine, restored checkpoint).
   */
  private occCells(): number[] {
    const occ = this.occupation;
    const want = this.S.occCount;
    let list = this.occList;
    if (this.occListDirty) {
      const seen = this.occSeen;
      const out: number[] = [];
      for (const c of list) if (occ[c] && !seen.has(c)) {
        seen.add(c);
        out.push(c);
      }
      seen.clear();
      out.sort((a, b) => a - b);
      list = this.occList = out;
      this.occListDirty = false;
    }
    if (list.length !== want) {
      list = this.occList = [];
      for (let c = 0; c < occ.length; c++) if (occ[c]) list.push(c);
    }
    return list;
  }
  private occList: number[] = [];
  private occListDirty = false;
  private occSeen = new Set<number>();

  private occupyCell(c: number, p: number): void {
    const occ = this.occupation;
    if (occ[c] === p) return;
    if (!occ[c]) {
      this.S.occCount++;
      this.occList.push(c);
    }
    this.occListDirty = true;
    occ[c] = p;
    this.ctx.field.flags[c] |= FIELD_FLAG.occupied;
    this.ctx.field.touch?.(c);
    this.S.occupationRev++;
  }

  /** A town falls (siege): every cell of its territory still the defender's comes under `att`. */
  private occupyCity(sid: number, def: number, att: number, townCell: number): void {
    const owner = this.ctx.field.owner;
    const cells = this.bridge?.territoryCells?.(sid) ?? [];
    if (cells.length) {
      for (const c of cells) if (owner[c] === def) this.occupyCell(c, att);
    } else {
      const cx = townCell % SIM_W;
      const cy = (townCell / SIM_W) | 0;
      for (let dy = -2; dy <= 2; dy++) {
        const y = cy + dy;
        if (y < 0 || y >= SIM_H) continue;
        for (let dx = -2; dx <= 2; dx++) {
          const c = y * SIM_W + ((cx + dx + SIM_W) % SIM_W);
          if (owner[c] === def) this.occupyCell(c, att);
        }
      }
    }
    this.occupyCell(townCell, att);
  }

  /** The town is retaken: the cells of its territory held by `occupier` are freed. */
  private liberateCity(sid: number, townCell: number, occupier: number): void {
    const occ = this.occupation;
    const cells = this.bridge?.territoryCells?.(sid) ?? [];
    for (const c of cells) if (occ[c] === occupier) this.freeCell(c);
    if (occ[townCell] === occupier) this.freeCell(townCell);
  }

  private freeCell(c: number): void {
    const occ = this.occupation;
    if (!occ[c]) return;
    occ[c] = 0;
    this.S.occCount--;
    this.occListDirty = true;
    this.ctx.field.flags[c] &= ~FIELD_FLAG.occupied;
    this.ctx.field.touch?.(c);
    this.S.occupationRev++;
  }

  /** Every influence tick: hosts occupy/liberate the land in their ZOC; stale occupation is dropped. */
  private occupationStep(day: number): void {
    const S = this.S;
    const owner = this.ctx.field.owner;
    const occ = this.occupation;
    if (S.occCount) {
      for (const c of this.occCells().slice()) {
        const o = occ[c];
        if (o && (owner[c] === o || !owner[c] || !this.hostile(o, owner[c]))) this.freeCell(c);
      }
    }
    // GDD §6f: hosts no longer turn cells (only towns are conquered, by siege). A host of the owner
    // (or of a realm not at war with it) standing on an occupied town of its side, uncontested,
    // retakes it with its whole territory.
    if (!S.occCount || !S.order.length) return;
    const b = this.bridge!;
    for (const s of S.order) {
      if (S.kind[s] !== 0 || S.men[s] < this.minHost(S.polity[s]) || S.retreatUntil[s] > day || S.battle[s] || this.foe[S.polity[s]] !== 1) continue;
      const pol = S.polity[s];
      const c0 = S.cell[s];
      const sid = b.settlementAt(c0);
      if (!sid) continue;
      const st = b.raw(sid);
      if (!st || st.mobile) continue;
      const o = occ[st.cell];
      if (!o || !this.hostile(o, pol) || owner[st.cell] !== st.polity) continue;
      if (st.polity !== pol && this.hostile(st.polity, pol)) continue;
      if (kmBetween(S.lon[s], S.lat[s], st.lon, st.lat) > SHELTER_KM * 2) continue;
      if (this.contested(s, day)) continue;
      this.liberateCity(sid, st.cell, o);
    }
  }

  /** A hostile host of ≥ 50 % this one's strength stands inside its ZOC. */
  private contested(s: number, day: number): boolean {
    const S = this.S;
    const pol = S.polity[s];
    const lon = S.lon[s];
    const lat = S.lat[s];
    const z = zocKm(S.men[s]);
    let hit = false;
    this.near(lon, lat, z, (o) => {
      if (o === s || S.kind[o] !== 0 || S.retreatUntil[o] > day || !this.hostile(pol, S.polity[o])) return false;
      if (S.men[o] >= 0.5 * S.men[s] && kmBetween(lon, lat, S.lon[o], S.lat[o]) <= z) {
        hit = true;
        return true;
      }
      return false;
    });
    return hit;
  }

  /** Peace: the occupation of this war ends (after a cession moved what it moves). */
  private clearWarOccupation(war: number): void {
    if (!this.S.occCount) return;
    const occ = this.occupation;
    const owner = this.ctx.field.owner;
    const dip = this.ctx.diplomacy;
    for (const c of this.occCells().slice()) {
      const o = occ[c];
      if (o && (owner[c] === o || !owner[c] || dip.warBetween(o, owner[c]) === war)) this.freeCell(c);
    }
  }

  // ===========================================================================================
  // Postures Guardar área / Saquear (GDD §7, M2a-3)
  // ===========================================================================================

  private guardStep(day: number): void {
    const S = this.S;
    for (const s of S.order) {
      if (S.kind[s] !== 0 || S.posture[s] !== POSTURE_CODE.guardar || S.battle[s] || S.retreatUntil[s] > day) continue;
      if (day - S.lastPlan[s] < 3 || this.queued(s)) continue;
      const pol = S.polity[s];
      const reach = 2 * zocKm(S.men[s]);
      let tgt = -1;
      let tKm = 1e9;
      this.near(S.guardLon[s], S.guardLat[s], reach, (o) => {
        if (o === s || !this.hostile(pol, S.polity[o]) || S.retreatUntil[o] > day) return false;
        const km = kmBetween(S.guardLon[s], S.guardLat[s], S.lon[o], S.lat[o]);
        if (km <= reach && (km < tKm || (km === tKm && S.id[o] < S.id[tgt]))) {
          tKm = km;
          tgt = o;
        }
        return false;
      });
      if (tgt >= 0) {
        if (kmBetween(S.lon[s], S.lat[s], S.lon[tgt], S.lat[tgt]) > 10 && !this.requestMove(s, S.lon[tgt], S.lat[tgt], day)) S.lastPlan[s] = day;
      } else if (!S.routes[s] && kmBetween(S.lon[s], S.lat[s], S.guardLon[s], S.guardLat[s]) > 10) {
        if (!this.requestMove(s, S.guardLon[s], S.guardLat[s], day)) S.lastPlan[s] = day;
      }
    }
  }

  /** Monthly Saquear: Riqueza from the enemy settlements in the ZOC, loyalty −3 there, the land ravaged 5 years. */
  private plunderMonth(day: number): void {
    const S = this.S;
    const b = this.bridge;
    if (!b || !S.order.length) return;
    const owner = this.ctx.field.owner;
    const flags = this.ctx.field.flags;
    const g = this.ctx.world.grid;
    for (const s of S.order) {
      if (S.kind[s] !== 0 || S.posture[s] !== POSTURE_CODE.saquear || S.battle[s] || S.retreatUntil[s] > day) continue;
      const pol = S.polity[s];
      const o0 = owner[S.cell[s]];
      if (!o0 || !this.hostile(pol, o0)) continue;
      const z = zocKm(S.men[s]);
      const c0 = S.cell[s];
      const cx = c0 % SIM_W;
      const cy = (c0 / SIM_W) | 0;
      const ry = Math.min(3, Math.ceil(z / g.cellKmY));
      const rx = Math.min(8, Math.ceil(z / Math.max(1, g.cellKmX[cy])));
      let loot = 1;
      for (let dy = -ry; dy <= ry; dy++) {
        const y = cy + dy;
        if (y < 0 || y >= SIM_H) continue;
        for (let dx = -rx; dx <= rx; dx++) {
          const c = y * SIM_W + ((cx + dx + SIM_W) % SIM_W);
          const o = owner[c];
          if (!o || o === pol || !this.hostile(pol, o)) continue;
          if (kmBetween(S.lon[s], S.lat[s], simLonOf(c), simLatOf(c)) > z) continue;
          if (!(flags[c] & FIELD_FLAG.ravaged)) {
            flags[c] |= FIELD_FLAG.ravaged;
            this.ctx.field.touch?.(c);
          }
          S.ravaged.set(c, day + 5 * DAYS_PER_YEAR);
          const sid = b.settlementAt(c);
          if (!sid) continue;
          const st = b.raw(sid);
          if (st && st.polity === o) {
            loot += (st.pop / 1000) * 1.5;
            b.addLoyalty(sid, -3);
          }
        }
      }
      this.econOf(pol).riqueza += loot;
      this.econHooks?.book?.(pol, "saque", loot);
      S.morale[s] = Math.min(1, S.morale[s] + 0.02);
      this.alertFor(s, "armyArrived", "armyArrived", day, `${S.names[s]} saqueia`, `A hoste pilhou a terra inimiga: +${Math.round(loot)} de Riqueza. A terra saqueada fica esgotada por anos.`);
    }
  }

  // ===========================================================================================
  // Colonists (docs/M2-SPEC.md §2.9, M2a-2)
  // ===========================================================================================

  private sendColonists(polity: number, sid: number, toLon: number, toLat: number, day: number): Result {
    const b = this.bridge!;
    const st = b.raw(sid);
    if (!st) return { ok: false, reason: "invalid" };
    if (st.polity !== polity) return { ok: false, reason: "notYours" };
    if (st.mobile || st.stage < 2 || st.pop < 3000) return { ok: false, reason: "invalid" };
    if (!Number.isFinite(toLon) || !Number.isFinite(toLat)) return { ok: false, reason: "invalid" };
    if (this.armiesOf(polity, 1) >= MAX_COLONISTS_PER_REALM || this.S.order.length >= MAX) return { ok: false, reason: "limit" };
    const r = this.econOf(polity);
    if (r.riqueza < ORDER_COST.colonistsRiqueza) return { ok: false, reason: "noWealth" };
    if (r.autoridade < ORDER_COST.colonistsAutoridade) return { ok: false, reason: "noAuthority" };
    const g = this.ctx.world.grid;
    const c = simCellOf(wrapLon(toLon), toLat);
    if (!g.playable[c]) return { ok: false, reason: g.land[c] < 128 ? "openSea" : "unreachable" };
    // Ermo / Rascunho guard: the society's own founding verdict (same mask the Colonizar check uses).
    const chk = b.checkFound?.(polity, wrapLon(toLon), toLat);
    if (chk && (chk.reason === "ermo" || chk.reason === "rascunho")) return { ok: false, reason: FOUND_REJECT[chk.reason] };
    if (!chk && g.ermo[c]) return { ok: false, reason: "foundErmo" };
    const s = this.spawn(1, polity, COLONIST_MEN, st.cell, st.lon, st.lat, day, sid, 1, colonistsName(b.shortName(polity) || "Sem-Nome"), 0);
    if (s < 0) return { ok: false, reason: "limit" };
    const why = this.requestMove(s, toLon, toLat, day);
    if (why) {
      this.kill(s);
      return { ok: false, reason: why };
    }
    r.riqueza -= ORDER_COST.colonistsRiqueza;
    this.econHooks?.book?.(polity, "ordem", ORDER_COST.colonistsRiqueza);
    r.autoridade -= ORDER_COST.colonistsAutoridade;
    b.addPop(sid, -COLONIST_MEN);
    this.S.drawn[s] = COLONIST_MEN;
    return { ok: true, createdId: this.S.id[s] };
  }

  /**
   * GDD §6f founding at the column's exact point (no snapping): 100 km from every town, ~10 km off
   * the resource nodes, free or own land. AI columns nudge a little around the point. Returns the
   * new town id, or the refusal reason.
   */
  private foundHere(s: number, pop: number, day: number): { sid: number; reason: OrderRejectReason; text: string } {
    const S = this.S;
    const b = this.bridge!;
    const pol = S.polity[s];
    const ai = pol !== this.ctx.diplomacy.playerPolity;
    if (!b.foundCity) {
      const sid = b.foundSettlement(pol, S.cell[s], pop, day);
      return { sid, reason: "invalid", text: "" };
    }
    const sid = b.foundCity(pol, S.lon[s], S.lat[s], pop, day, ai);
    if (sid) return { sid, reason: "invalid", text: "" };
    const chk = b.checkFound?.(pol, S.lon[s], S.lat[s]);
    const r = chk?.reason ?? "land";
    const reason = FOUND_REJECT[r];
    const text = chk ? foundRefusalText(chk) || ORDER_REJECT_TEXT[reason] : ORDER_REJECT_TEXT[reason];
    return { sid: 0, reason, text };
  }

  /** The column reached its goal: found an aldeia there when the land allows it, else wait for a new order. */
  private colonistsArrive(s: number, day: number): OrderRejectReason | null {
    const S = this.S;
    const b = this.bridge!;
    const pol = S.polity[s];
    const f = this.foundHere(s, Math.round(S.men[s]), day);
    const sid = f.sid;
    if (!sid) {
      this.alertFor(s, "colonistsArrived", "armyArrived", day, `${S.names[s]} não podem assentar aqui`, `${f.text || "A terra não permite uma cidade aqui."} Mova os colonos e tente de novo.`);
      return f.reason;
    }
    const st = b.raw(sid);
    const name = st ? st.name : "uma aldeia";
    if (this.lumeHooks) this.lumeHooks.recordDeed(S.id[s], pol, "city", day, S.lon[s], S.lat[s], name);
    const ev = {
      day,
      yearAS: yearASOf(day),
      type: "colonyFounded",
      actors: [pol],
      actorNames: [b.shortName(pol)],
      lineages: [b.lineageOf(pol)],
      place: { lon: S.lon[s], lat: S.lat[s], name },
      causes: [{ kind: "growth", text: "os colonos", weight: 1 }],
      title: `Fundação de ${name}`,
      text: `${yearPhrase(yearASOf(day))}, colonos de ${b.shortName(pol) || "Sem-Nome"} fundaram ${name} em terra nova.`,
      importance: pol === this.ctx.diplomacy.playerPolity ? 2 : 1,
      category: "civBirth",
    } as Omit<ChronicleEvent, "id">;
    b.emitEvent(ev);
    b.pushTransfer({ kind: "stamp", day, polityId: pol, fromIds: [], lon: S.lon[s], lat: S.lat[s], radiusKm: 40, eventId: 0 });
    this.alertFor(s, "colonistsArrived", "armyArrived", day, `Nasce ${name}`, `${S.names[s]} fundaram ${name}. O reino cresce.`);
    this.kill(s);
    return null;
  }

  /** Colonists inside the ZOC of a hostile host are captured (the column is lost). */
  private captureColonists(day: number): void {
    const S = this.S;
    for (let i = S.order.length - 1; i >= 0; i--) {
      const s = S.order[i];
      if (S.kind[s] !== 1) continue;
      const pol = S.polity[s];
      let caught = false;
      this.near(S.lon[s], S.lat[s], ZOC_REACH, (o) => {
        if (S.kind[o] !== 0 || S.retreatUntil[o] > day || !this.hostile(pol, S.polity[o])) return false;
        if (kmBetween(S.lon[s], S.lat[s], S.lon[o], S.lat[o]) <= zocKm(S.men[o])) caught = true;
        return caught;
      });
      if (!caught) continue;
      this.alertFor(s, "colonistsArrived", "armyArrived", day, `${S.names[s]} foram capturados`, "Uma hoste inimiga alcançou a coluna de colonos. Ninguém voltou.");
      this.kill(s);
    }
  }

  // ===========================================================================================
  // Prodígios: Tormenta and Tremor (docs/M2-SPEC.md §2.6, M2a-3)
  // ===========================================================================================

  private prodigy(polity: number, kind: ProdigyKind, battleId: number, siegeId: number, day: number): Result {
    const S = this.S;
    const b = this.bridge!;
    if (kind !== "tormenta" && kind !== "tremor") return { ok: false, reason: "invalid" };
    const bt = battleId ? this.battleById(battleId) : null;
    const sg = !bt && siegeId ? this.siegeById(siegeId) : null;
    if ((!bt || bt.ended) && (!sg || sg.ended)) return { ok: false, reason: "ended" };
    let side = -1;
    if (bt && !bt.ended) side = bt.side[0].polities.includes(polity) ? 0 : bt.side[1].polities.includes(polity) ? 1 : -1;
    else if (sg) side = sg.att === polity ? 0 : sg.def === polity || this.hostile(polity, sg.att) ? 1 : -1;
    if (side < 0) return { ok: false, reason: "notYours" };
    if ((S.prodReady.get(polity) ?? 0) > day) return { ok: false, reason: "cooldown" };
    const lon = bt ? bt.lon : sg!.lon;
    const lat = bt ? bt.lat : sg!.lat;
    if (!this.inLumeReach(polity, lon, lat)) return { ok: false, reason: "outOfReach" };
    const cost = kind === "tormenta" ? ORDER_COST.tormentaLume : ORDER_COST.tremorLume;
    if (!b.spendLume(polity, cost)) return { ok: false, reason: "noLume" };
    S.prodReady.set(polity, day + ORDER_COST.prodigyCooldownDays);
    let turned = false;
    if (bt) {
      if (!bt.prod) bt.prod = [null, null];
      bt.prod[side] = kind;
      if (kind === "tormenta") {
        turned = createRng(mixSeed(this.seed, "tormenta", bt.id, day)).next() < 0.2;
        const hit = turned ? side : 1 - side;
        bt.side[hit].morale = Math.max(0, bt.side[hit].morale - 0.25);
        bt.stormSide = hit;
        bt.stormUntil = day + 2;
      } else {
        for (const sd of bt.side) this.applyLoss(sd, 0.05 * this.sideMen(sd));
        this.quake(lon, lat);
      }
    } else if (sg) {
      if (kind === "tremor") {
        sg.wallHp = 0;
        if (sg.wallMax > 0) sg.state = "breached";
        this.quake(lon, lat);
      } else {
        turned = createRng(mixSeed(this.seed, "tormenta", 1000000 + sg.id, day)).next() < 0.2;
        const hitInside = (side === 0) !== turned;
        if (hitInside) {
          const loss = 0.1 * sg.garrison;
          sg.garrison -= loss;
          sg.food = Math.max(0, sg.food - 10);
          b.addPop(sg.sid, -loss);
        } else {
          for (const id of sg.armies) {
            const s = this.slot(id);
            if (s < 0) continue;
            S.men[s] *= 0.95;
            S.morale[s] = Math.max(0, S.morale[s] - 0.25);
          }
        }
      }
    }
    const name = kind === "tormenta" ? "Tormenta" : "Tremor";
    const place = bt ? battlePlace(bt.name) : sg!.name;
    const who = b.shortName(polity) || "Sem-Nome";
    const text =
      kind === "tormenta"
        ? `${yearPhrase(yearASOf(day))}, ${who} chamou a Tormenta sobre ${place}${turned ? "; mas o vento virou e desabou sobre as próprias hostes" : ""}.`
        : `${yearPhrase(yearASOf(day))}, ${who} fez a terra tremer em ${place}: muralhas e casas ruíram em volta, inclusive as suas.`;
    const ev = {
      day,
      yearAS: yearASOf(day),
      type: "prodigy",
      actors: [polity],
      actorNames: [b.shortName(polity)],
      lineages: [b.lineageOf(polity)],
      place: { lon, lat, name: place },
      causes: [{ kind: "lume", text: "o Lume", weight: 1 }],
      title: `${name} ${emPlace(place)}`,
      text,
      importance: 2,
      category: "omen",
    } as Omit<ChronicleEvent, "id">;
    b.emitEvent(ev);
    return { ok: true };
  }

  /** Within 300 km of a Nascente the realm holds, or on a Veio cell of its own land. */
  private inLumeReach(polity: number, lon: number, lat: number): boolean {
    const g = this.ctx.world.grid;
    const owner = this.ctx.field.owner;
    const c = simCellOf(wrapLon(lon), lat);
    if (g.veio[c] > 0 && owner[c] === polity) return true;
    for (let i = 0; i < g.nascenteCell.length; i++) {
      const n = g.nascenteCell[i];
      if (n >= 0 && owner[n] === polity && g.distKm(n, c) <= 300) return true;
    }
    return false;
  }

  /** Tremor: every settlement within 60 km loses 5 % of its people (any side). */
  private quake(lon: number, lat: number): void {
    const b = this.bridge!;
    const c0 = simCellOf(wrapLon(lon), lat);
    const cx = c0 % SIM_W;
    const cy = (c0 / SIM_W) | 0;
    for (let dy = -2; dy <= 2; dy++) {
      const y = cy + dy;
      if (y < 0 || y >= SIM_H) continue;
      for (let dx = -3; dx <= 3; dx++) {
        const sid = b.settlementAt(y * SIM_W + ((cx + dx + SIM_W) % SIM_W));
        if (!sid) continue;
        const st = b.raw(sid);
        if (st && kmBetween(lon, lat, st.lon, st.lat) <= 60) b.addPop(sid, -0.05 * st.pop);
      }
    }
  }

  // ===========================================================================================
  // Alerts (player only)
  // ===========================================================================================

  private alertFor(s: number, kind: WarAlert["kind"], category: WarAlert["category"], day: number, title: string, body: string, battleId = 0): void {
    const S = this.S;
    if (S.polity[s] !== this.ctx.diplomacy.playerPolity || !this.ctx.diplomacy.playerPolity) return;
    this.alerts.push({ kind, category, day, title, body, lon: S.lon[s], lat: S.lat[s], armyId: S.id[s], battleId, siegeId: 0 });
  }

  drainAlerts(): WarAlert[] {
    if (!this.alerts.length) return EMPTY_ALERTS;
    const a = this.alerts;
    this.alerts = [];
    return a;
  }

  // ===========================================================================================
  // Influence / monthly / yearly
  // ===========================================================================================

  afterInfluence(day: number): void {
    if (!this.S.active || !this.bridge) return;
    this.occupationStep(day);
  }

  /**
   * The monthly books of every realm, spread over the month (docs/M2-SPEC.md §2.12: monthly p95 ≤ 0.3
   * ms). Each day closes the books of the next 1/ECON_DAYS of the society's polity list for the coming
   * month boundary; the boundary itself (final) closes the rest — the player's realm always there, so
   * its TopBar moves on the first of the month — and drops the books of realms that are gone.
   * A realm's record carries the cycle it was closed for (`month`), so a list compaction mid-month
   * never closes a realm twice nor skips one.
   */
  private econStep(final: boolean): void {
    const S = this.S;
    const b = this.bridge!;
    const list = b.polityList();
    if (!list.length) return;
    const cycle = S.month + 1;
    let from = 0;
    let to = list.length;
    if (!final) {
      from = S.econCursor;
      if (from >= list.length) return;
      to = Math.min(list.length, from + Math.ceil(list.length / ECON_DAYS));
      S.econCursor = to;
    }
    // Realms of today's slice that still close their books this cycle (marked in eMark).
    const player = this.ctx.diplomacy.playerPolity;
    const econ = S.econ;
    const mark = this.eMark;
    const todo = this.eTodo;
    todo.length = 0;
    for (let i = from; i < to; i++) {
      const p = list[i];
      if (p.died || (!final && p.id === player)) continue;
      const r = econ.get(p.id);
      if (r && r.month === cycle) continue;
      todo.push(p);
      mark[p.id] = 1;
    }
    if (todo.length) {
      // Army upkeep of the marked realms only (raw sum into the scratch array, zeroed after use).
      // M5: colonos and exploradores cost a little too; the army budget scales the soldo (once per realm).
      const up = this.eInc;
      for (const s of S.order) {
        const p = S.polity[s];
        if (mark[p]) up[p] += S.kind[s] === 0 ? upkeepOf(S.men[s]) : 0.5 * upkeepOf(S.men[s]);
      }
      const wm = this.econHooks?.budgetWageMul;
      for (const p of todo) {
        const raw = up[p.id];
        up[p.id] = 0;
        mark[p.id] = 0;
        this.closeBooks(p, econ.get(p.id), cycle, wm && raw ? raw * wm.call(this.econHooks, p.id, "army") : raw);
      }
      todo.length = 0;
    }
    // Bankrupt AI realms disband their largest idle host (after the scratch is clean: kill edits S.order).
    if (this.bankrupt.length) {
      const list = this.bankrupt;
      this.bankrupt = [];
      for (const pol of list) {
        let best = -1;
        for (const s of S.order) {
          if (S.polity[s] !== pol || S.kind[s] !== 0 || S.battle[s] || S.routes[s] || S.targetSettlement[s]) continue;
          if (this.ctx.field.owner[S.cell[s]] !== pol) continue;
          if (best < 0 || S.men[s] > S.men[best]) best = s;
        }
        if (best >= 0) this.disband(pol, S.id[best], this.lastDay);
      }
    }
  }

  /** AI realms that hit the Riqueza floor this cycle (disband queue; drained in econStep, never saved across days). */
  private bankrupt: number[] = [];
  /** econStep scratch: realms closing today (never saved). */
  private eMark = new Uint8Array(65536);
  private eTodo: Readonly<Polity>[] = [];

  /**
   * One realm's month (GDD §6): income over its own settlements (direct fields), Grão, Recrutar
   * share, hungry towns (loyalty −1), Riqueza − upkeep ("sem pagamento" below 0), Autoridade, levy.
   */
  private closeBooks(p: Readonly<Polity>, rec: EconRec | undefined, cycle: number, upkeep: number): void {
    const S = this.S;
    const b = this.bridge!;
    const flags = this.ctx.field.flags;
    const hasFocus = S.focus.size > 0;
    const sl = p.settlements;
    const id = p.id;
    let inc = 0;
    let com = 0;
    let recruit = 0;
    let any = false;
    for (let i = 0; i < sl.length; i++) {
      const st = sl[i];
      if (!st.alive) continue;
      any = true;
      let f = 0;
      if (hasFocus) {
        const v = S.focus.get(st.id);
        if (v !== undefined && focusOwner(v) === id) f = focusCode(v);
      }
      inc += settlementIncome(st.pop, st.stage, flags[st.cell], f);
      com += st.cap - st.pop;
      if (f === FOCUS_CODE.recrutar) recruit += st.pop;
      if (st.cap < st.pop && !st.mobile) b.addLoyalty(st.id, -1);
    }
    if (!any) return;
    let r = rec;
    if (!r) {
      r = newEconRec(id);
      S.econ.set(id, r);
    }
    r.month = cycle;
    r.income = inc;
    r.comida = com;
    r.upkeep = upkeep;
    r.pop = p.pop;
    r.recruitShare = r.pop > 0 ? Math.min(1, recruit / r.pop) : 0;
    r.riquezaNet = r.income - r.upkeep;
    r.riqueza += r.riquezaNet;
    if (r.riqueza < 0) {
      // "Sem pagamento": the hosts lose heart, the towns grumble.
      if (upkeep > 0) for (const s of S.order) if (S.polity[s] === id) S.morale[s] = Math.max(0, S.morale[s] - 0.05);
      for (let i = 0; i < sl.length; i++) if (sl[i].alive) b.addLoyalty(sl[i].id, -2);
    }
    if (r.riqueza < RIQUEZA_FLOOR) {
      // Bankruptcy: upkeep never digs below the floor. The unpaid hosts lose more heart; an AI realm
      // sends its largest idle host home, the player is told (and chooses which host to disband).
      r.riqueza = RIQUEZA_FLOOR;
      let big = -1;
      for (const s of S.order) {
        if (S.polity[s] !== id || S.kind[s] !== 0) continue;
        S.morale[s] = Math.max(0, S.morale[s] - 0.05);
        if (big < 0 || S.men[s] > S.men[big]) big = s;
      }
      if (id === this.ctx.diplomacy.playerPolity) {
        if (big >= 0) this.alertFor(big, "starving", "armyArrived", this.lastDay, "O tesouro está vazio", "A Riqueza chegou ao fundo: as hostes servem sem pagamento e perdem o ânimo a cada mês. Dissolva uma hoste ou firme a paz.");
      } else if (big >= 0) this.bankrupt.push(id);
    }
    r.autoridadeNet = 0.6 + (0.8 * p.legitimacy) / 100 - 0.4 * this.ctx.diplomacy.warsOf(id) - 2 * p.overext;
    r.autoridade = clamp(r.autoridade + r.autoridadeNet, 0, 100);
    refillMonth(r);
  }

  /**
   * M3 Rascunhos ATIVOS: each living Rascunho (not slain nor tamed) has a small seeded chance per
   * month to strike the nearest settlement within RASCUNHO_REACH_KM of its lair: the Serpe sinks a
   * colony, the Vurme burns the crops (cells ravaged 3 years), the Colosso wakes with a Tremor, the
   * Lobos-Tormenta raid. Hosts inside the blow's radius bleed too. Chronicle + player alert.
   */
  private rascunhoStep(day: number): void {
    const S = this.S;
    const b = this.bridge;
    if (!b) return;
    if (!this.rascList) this.rascList = this.ctx.society.staticInfo().rascunhos;
    const lh = this.lumeHooks as { rascunhoBlocks?: (id: number) => boolean } | null;
    for (const r of this.rascList) {
      const def = RASCUNHO_ACTS[r.kind];
      if (!def) continue;
      if (createRng(mixSeed(this.seed, "rasc", r.id, S.month)).next() >= RASCUNHO_EVENT_CHANCE) continue;
      if (lh && lh.rascunhoBlocks && !lh.rascunhoBlocks(r.id)) continue;
      // Target: the nearest settlement of a realm within reach (id order breaks ties).
      let best = 0;
      let bestKm = RASCUNHO_REACH_KM;
      b.forEachSettlement((st) => {
        if (!st.polity) return;
        const km = kmBetween(r.lon, r.lat, st.lon, st.lat);
        if (km < bestKm || (km === bestKm && st.id < best)) {
          bestKm = km;
          best = st.id;
        }
      });
      if (!best) continue;
      const st = b.raw(best);
      if (!st) continue;
      const pol = st.polity;
      const lon = st.lon;
      const lat = st.lat;
      const place = st.name;
      const lost = Math.round(st.pop * def.popLoss);
      if (lost > 0) b.addPop(best, -lost);
      b.addLoyalty(best, def.loyalty);
      for (const s of S.order) {
        if (kmBetween(lon, lat, S.lon[s], S.lat[s]) <= def.radiusKm) S.men[s] -= S.men[s] * def.hostLoss;
      }
      if (def.ravage) {
        const flags = this.ctx.field.flags;
        const cy = Math.floor(((90 - lat) / 180) * SIM_H);
        const cx = Math.floor((((lon + 180) % 360 + 360) % 360 / 360) * SIM_W);
        const ry = Math.ceil((def.radiusKm / KM_PER_DEG / 180) * SIM_H) + 1;
        const rx = Math.min(SIM_W >> 1, Math.ceil(ry / Math.max(0.2, dcosDeg(lat))));
        for (let dy = -ry; dy <= ry; dy++) {
          const y = cy + dy;
          if (y < 0 || y >= SIM_H) continue;
          for (let dx = -rx; dx <= rx; dx++) {
            const c = y * SIM_W + ((cx + dx + SIM_W) % SIM_W);
            if (!this.ctx.field.owner[c]) continue;
            if (kmBetween(lon, lat, simLonOf(c), simLatOf(c)) > def.radiusKm) continue;
            if (!(flags[c] & FIELD_FLAG.ravaged)) {
              flags[c] |= FIELD_FLAG.ravaged;
              this.ctx.field.touch?.(c);
            }
            S.ravaged.set(c, day + 3 * DAYS_PER_YEAR);
          }
        }
      }
      S.rascEvents = (S.rascEvents ?? 0) + 1;
      const player = this.ctx.diplomacy.playerPolity;
      const mine = !!player && pol === player;
      const who = r.name.charAt(0).toUpperCase() + r.name.slice(1);
      const ev = {
        day,
        yearAS: yearASOf(day),
        type: "prodigy",
        actors: [pol],
        actorNames: [b.shortName(pol)],
        lineages: [b.lineageOf(pol)],
        place: { lon, lat, name: place },
        causes: [{ kind: "fate", text: r.name, weight: 1 }],
        title: `${def.title} ${place}`,
        text: `${yearPhrase(yearASOf(day))}, ${r.name} ${def.verb} ${place}${lost > 0 ? `: ${menPt(lost)} almas perdidas` : ""}.`,
        importance: mine ? 2 : 1,
        category: "omen",
      } as unknown as Omit<ChronicleEvent, "id">;
      b.emitEvent(ev);
      if (mine) this.alerts.push({ kind: "besieged", category: "omen", day, title: `${def.title} ${place}`, body: `${who} ${def.verb} ${place}. Os Rascunhos não dormem para sempre: mantenha hostes longe dos Ermos ou vá caçá-lo.`, lon, lat, armyId: 0, battleId: 0, siegeId: 0 });
    }
  }

  private rascList: readonly { id: number; kind: import("../types").RascunhoKind; name: string; lon: number; lat: number }[] | null = null;

  monthly(day: number): void {
    void day;
    if (!this.checkActive() || !this.bridge) return;
    const S = this.S;
    const b = this.bridge;
    this.econStep(true);
    S.month++;
    S.econCursor = 0;
    this.rascunhoStep(day);
    const month = S.month;
    const econ = S.econ;
    // Realms gone (or left without settlements) drop their books.
    for (const [id, r] of econ) if (r.month !== month) econ.delete(id);
    // A focus belongs to the realm that chose it: a settlement lost (ceded, seceded, conquered) or
    // gone drops it, so the new owner never inherits Crescer/Recrutar.
    if (S.focus.size) for (const [sid, v] of S.focus) {
      const st = b.raw(sid);
      if (!st || st.polity !== focusOwner(v)) S.focus.delete(sid);
    }
    if (S.order.length) this.sweepIdle(day);
    this.unitsMonth(day);
    if (S.navy.fleets.length) this.navy.monthly(day);
    this.plunderMonth(day);
    if (S.ravaged.size) for (const [c, until] of S.ravaged) if (until <= day) {
      S.ravaged.delete(c);
      this.ctx.field.flags[c] &= ~FIELD_FLAG.ravaged;
      this.ctx.field.touch?.(c);
    }
  }

  /**
   * Monthly, AI hosts only (never the player's own): a remnant below MIN_ARMY_MEN standing at home
   * is disbanded (frees the realm's host slot); a host of a realm at peace idling in foreign land
   * marches home, or disperses when no own settlement can be reached. No host stays parked in a
   * former enemy's land.
   */
  private sweepIdle(day: number): void {
    const S = this.S;
    const dip = this.ctx.diplomacy;
    const owner = this.ctx.field.owner;
    for (let i = S.order.length - 1; i >= 0; i--) {
      const s = S.order[i];
      if (S.kind[s] !== 0 || S.battle[s] || S.retreatUntil[s] > day || S.routes[s] || this.isPlayerDriven(s)) continue;
      let queued = false;
      for (let q = 0; q < S.queue.length; q++) if (S.queue[q].slot === s) queued = true;
      if (queued) continue;
      const p = S.polity[s];
      if (owner[S.cell[s]] === p) {
        // A small garrison raised by aiUnits (two bands of Guerreiros) stays while its town is restless
        // (melting it each month wasted every recruit); any other small host is a remnant.
        if (S.men[s] < this.minHost(p) && !this.smallGarrison(s, p)) this.disband(p, S.id[s], day);
        continue;
      }
      if (dip.warsOf(p) > 0) continue;
      if (this.sendHome(s, day) < 0) this.disperse(s, day, "Sem guerra e sem caminho de volta, a hoste se desfez em terra alheia.");
    }
  }

  /** Fresh host (50+ men: the first of two bands) at its own home town, still restless (revolt ≥ REVOLT_CRIT − 20): a garrison. */
  private smallGarrison(s: number, p: number): boolean {
    const S = this.S;
    if (S.men[s] < 50 || S.men[s] < 0.9 * S.menMax[s]) return false;
    const st = this.bridge?.raw(S.home[s]);
    return !!st && st.alive && st.polity === p && 100 - st.loyalty >= REVOLT_CRIT - 20 && kmBetween(S.lon[s], S.lat[s], st.lon, st.lat) <= GARRISON_KM;
  }

  /** Monthly upkeep scratch, indexed by polity id (zeroed after each use; never saved). */
  private eInc = new Float64Array(65536);

  yearly(day: number): void {
    void day;
  }

  // ===========================================================================================
  // Orders
  // ===========================================================================================

  /** Smallest host that counts (melts home below it): small for bands/tribes (Guerreiros). */
  private minHost(polity: number): number {
    return minHostMen(this.bridge?.stageOf(polity), MIN_ARMY_MEN);
  }

  private econOf(polity: number): EconRec {
    let r = this.S.econ.get(polity);
    if (!r) {
      r = newEconRec(polity);
      const b = this.bridge;
      if (b) {
        r.pop = b.polityPop(polity);
        refillMonth(r);
      }
      this.S.econ.set(polity, r);
    }
    return r;
  }

  applyOrder(order: Order, day: number): Result {
    if (!this.bridge) return { ok: false, reason: "notImplemented" };
    if (!this.checkActive()) {
      // An order reached the war module: M2 mode from here on (normally a dynasty already rules).
      this.S.active = true;
      this.installHooks();
    }
    switch (order.kind) {
      case "raiseArmy":
        return this.raise(order.polityId, order.settlementId, order.men, day);
      case "disband":
        return this.disband(order.polityId, order.armyId, day);
      case "move":
        return this.move(order.polityId, order.armyId, order.toLon, order.toLat, day);
      case "stop": {
        const s = this.mine(order.polityId, order.armyId);
        if (typeof s === "string") return { ok: false, reason: s };
        if (this.S.battle[s]) return { ok: false, reason: "busy" };
        this.clearRoute(s);
        for (let k = this.S.queue.length - 1; k >= 0; k--) if (this.S.queue[k].slot === s) this.S.queue.splice(k, 1);
        if (this.S.posture[s] === POSTURE_CODE.seguir) {
          this.S.posture[s] = POSTURE_CODE.marcha;
          this.S.targetArmy[s] = 0;
        }
        return { ok: true };
      }
      case "setPosture":
        return this.setPosture(order.polityId, order.armyId, order.posture, order.targetArmyId ?? 0, day);
      case "setDelegated": {
        const s = this.mine(order.polityId, order.armyId);
        if (typeof s === "string") return { ok: false, reason: s };
        if (order.delegated) this.S.flags[s] |= ARMY_FLAG.delegated;
        else this.S.flags[s] &= ~ARMY_FLAG.delegated;
        return { ok: true };
      }
      case "setExploring": {
        const s = this.mine(order.polityId, order.armyId);
        if (typeof s === "string") return { ok: false, reason: s };
        if (this.S.kind[s] !== 2) return { ok: false, reason: "invalid" };
        if (order.on) {
          this.S.flags[s] |= ARMY_FLAG.exploring;
          if (!this.S.routes[s]) this.exploreNext(s, day);
        } else this.S.flags[s] &= ~ARMY_FLAG.exploring;
        return { ok: true };
      }
      case "merge":
        return this.merge(order.polityId, order.armyId, order.intoArmyId);
      case "commitReserves":
      case "retreat": {
        const b = this.battleById(order.battleId);
        if (!b || b.ended) return { ok: false, reason: "ended" };
        const side = b.side[0].polities.includes(order.polityId) ? 0 : b.side[1].polities.includes(order.polityId) ? 1 : -1;
        if (side < 0) return { ok: false, reason: "notYours" };
        const sd = b.side[side];
        if (order.kind === "retreat") {
          if (sd.retreating) return { ok: false, reason: "busy" };
          sd.retreating = true;
          return { ok: true };
        }
        if (sd.committed || b.days >= 4) return { ok: false, reason: sd.committed ? "busy" : "cooldown" };
        sd.committed = true;
        sd.reserves = 0;
        sd.morale = Math.min(1, sd.morale + 0.1);
        return { ok: true };
      }
      case "declareWar": {
        // The crown validated the war itself; the war module charges the Autoridade (GDD §6).
        const r = this.econOf(order.polityId);
        if (r.autoridade < ORDER_COST.declareWarAutoridade) return { ok: false, reason: "noAuthority" };
        r.autoridade -= ORDER_COST.declareWarAutoridade;
        return { ok: true };
      }
      case "setFocus": {
        const st = this.bridge.raw(order.settlementId);
        if (!st) return { ok: false, reason: "invalid" };
        if (st.polity !== order.polityId) return { ok: false, reason: "notYours" };
        if (!FOCUS_LABEL[order.focus]) return { ok: false, reason: "invalid" };
        this.S.focus.set(order.settlementId, order.polityId * 8 + FOCUS_CODE[order.focus]);
        return { ok: true };
      }
      case "moveCamp": {
        const st = this.bridge.raw(order.settlementId);
        if (!st) return { ok: false, reason: "invalid" };
        if (st.polity !== order.polityId) return { ok: false, reason: "notYours" };
        if (!st.mobile) return { ok: false, reason: "invalid" };
        const c = simCellOf(order.toLon, order.toLat);
        const g = this.ctx.world.grid;
        if (!g.playable[c]) return { ok: false, reason: g.land[c] < 128 ? "openSea" : "unreachable" };
        if (g.distKm(st.cell, c) > 400) return { ok: false, reason: "outOfReach" };
        this.bridge.setCampTarget(order.settlementId, order.toLon, order.toLat);
        return { ok: true };
      }
      case "siege":
        return this.siegeOrder(order.polityId, order.armyId, order.settlementId, day);
      case "assault": {
        const sg = this.siegeById(order.siegeId);
        if (!sg || sg.ended) return { ok: false, reason: "ended" };
        if (sg.att !== order.polityId) return { ok: false, reason: "notYours" };
        if (day - sg.lastAssault < 3) return { ok: false, reason: "cooldown" };
        this.assault(sg, day);
        return { ok: true };
      }
      case "liftSiege": {
        const sg = this.siegeById(order.siegeId);
        if (!sg || sg.ended) return { ok: false, reason: "ended" };
        if (sg.att !== order.polityId) return { ok: false, reason: "notYours" };
        this.endSiege(sg, "lifted", day);
        return { ok: true };
      }
      case "buildUnit":
      case "cancelBuild":
      case "splitArmy":
      case "mergeArmies":
      case "disbandUnit":
      case "colonize":
        return this.unitOrder(order, day);
      case "buildShip":
      case "cancelShip":
      case "moveFleet":
      case "stopFleet":
      case "mergeFleets":
      case "splitFleet":
      case "disbandShip":
      case "embark":
      case "disembark":
      case "fleetStock":
        return this.navy.applyOrder(order as NavyOrder, day) as Result;
      case "sendColonists":
        return this.sendColonists(order.polityId, order.settlementId, order.toLon, order.toLat, day);
      case "prodigy":
        return this.prodigy(order.polityId, order.prodigy, order.battleId ?? 0, order.siegeId ?? 0, day);
      default:
        return { ok: false, reason: "notImplemented" };
    }
  }

  private mine(polity: number, armyId: number): number | OrderRejectReason {
    const s = this.slot(armyId);
    if (s < 0) return "noSuchUnit";
    if (this.S.polity[s] !== polity) return "notYours";
    return s;
  }

  private raise(polity: number, sid: number, menReq: number, day: number): Result {
    const b = this.bridge!;
    const st = b.raw(sid);
    if (!st) return { ok: false, reason: "invalid" };
    if (st.polity !== polity) return { ok: false, reason: "notYours" };
    const stage = b.stageOf(polity);
    if (!stage) return { ok: false, reason: "invalid" };
    // Bands and tribes have no levy order: they recruit Guerreiros like the player does (GDD §6c 2026-12-02).
    if (stage === "band" || stage === "tribe") return { ok: false, reason: "stageLow" };
    const limit = MAX_ARMIES_BY_STAGE[stage];
    if (limit <= 0 || st.mobile) return { ok: false, reason: "invalid" };
    if (this.armiesOf(polity, 0) >= limit || this.S.order.length >= MAX) return { ok: false, reason: "limit" };
    const men = Math.floor(menReq);
    if (!(men >= MIN_ARMY_MEN)) return { ok: false, reason: "invalid" };
    const r = this.econOf(polity);
    if (men > r.mao) return { ok: false, reason: "noManpower" };
    const cost = raiseCost(men);
    if (r.riqueza < cost) return { ok: false, reason: "noWealth" };
    if (r.autoridade < ORDER_COST.raiseAutoridade) return { ok: false, reason: "noAuthority" };
    r.riqueza -= cost;
    this.econHooks?.book?.(polity, "ordem", cost);
    r.autoridade -= ORDER_COST.raiseAutoridade;
    r.mao -= men;
    // The town gives up to 30 % of its people; the rest comes from the countryside (rural pop).
    const drawn = Math.min(men, 0.3 * st.pop);
    b.addPop(sid, -drawn);
    let q = 0.8 + 0.1 * st.stage;
    if (this.holdsNascente(polity)) q += 0.2;
    if (this.econHooks) {
      q *= this.econHooks.qualityMul(polity); // M4: equipped hosts fight better
      this.econHooks.onRecruit(polity, men);
    }
    const ord = this.nextOrdinal(polity);
    const s = this.spawn(0, polity, men, st.cell, st.lon, st.lat, day, sid, q, hostName(b.shortName(polity) || "Sem-Nome", ord), ord);
    if (s < 0) return { ok: false, reason: "limit" };
    this.S.drawn[s] = drawn;
    return { ok: true, createdId: this.S.id[s] };
  }

  private holdsNascente(polity: number): boolean {
    const g = this.ctx.world.grid;
    const owner = this.ctx.field.owner;
    for (let i = 0; i < g.nascenteCell.length; i++) {
      const c = g.nascenteCell[i];
      if (c >= 0 && owner[c] === polity) return true;
    }
    return false;
  }

  private disband(polity: number, armyId: number, day: number): Result {
    void day;
    const s = this.mine(polity, armyId);
    if (typeof s === "string") return { ok: false, reason: s };
    const S = this.S;
    if (S.battle[s]) return { ok: false, reason: "busy" };
    if (this.ctx.field.owner[S.cell[s]] !== polity) return { ok: false, reason: "invalid" };
    const b = this.bridge!;
    const home = b.raw(S.home[s]);
    const back = home && home.polity === polity ? S.home[s] : b.capitalOf(polity);
    if (back) b.addPop(back, 0.8 * Math.min(S.men[s], S.drawn[s]));
    const r = this.econOf(polity);
    r.mao = Math.min(Math.max(r.maoMax, r.mao), r.mao + 0.5 * S.men[s]);
    this.kill(s);
    return { ok: true };
  }

  private move(polity: number, armyId: number, toLon: number, toLat: number, day: number): Result {
    const s = this.mine(polity, armyId);
    if (typeof s === "string") return { ok: false, reason: s };
    const S = this.S;
    if (!Number.isFinite(toLon) || !Number.isFinite(toLat)) return { ok: false, reason: "invalid" };
    if (S.battle[s] || S.retreatUntil[s] > day) return { ok: false, reason: "busy" };
    if (!this.mayEnter(polity, toLon, toLat)) return { ok: false, reason: "closedBorder" };
    // AI-driven hosts do not march back into a site their realm is warded off (own land excepted).
    if (S.wards.length && !this.isPlayerDriven(s) && this.wardAt(polity, toLon, toLat, day) >= 0 && this.ctx.field.owner[simCellOf(wrapLon(toLon), toLat)] !== polity)
      return { ok: false, reason: "cooldown" };
    const why = this.requestMove(s, toLon, toLat, day);
    if (why) return { ok: false, reason: why };
    this.commit(s, day);
    return { ok: true };
  }

  private setPosture(polity: number, armyId: number, posture: Posture, target: number, day: number): Result {
    const s = this.mine(polity, armyId);
    if (typeof s === "string") return { ok: false, reason: s };
    const S = this.S;
    if (!POSTURES.includes(posture)) return { ok: false, reason: "invalid" };
    if (posture === "guardar" || posture === "saquear") {
      if (S.kind[s] !== 0) return { ok: false, reason: "invalid" };
      S.posture[s] = POSTURE_CODE[posture];
      S.targetArmy[s] = 0;
      S.guardLon[s] = S.lon[s];
      S.guardLat[s] = S.lat[s];
      this.commit(s, day);
      return { ok: true };
    }
    if (posture === "seguir") {
      const t = this.slot(target);
      if (t < 0 || t === s) return { ok: false, reason: "noSuchUnit" };
      S.targetArmy[s] = target;
      S.posture[s] = POSTURE_CODE.seguir;
      this.commit(s, day);
      if (!S.battle[s] && S.retreatUntil[s] <= day) {
        const why = this.requestMove(s, S.lon[t], S.lat[t], day);
        if (why) return { ok: false, reason: why };
      }
      return { ok: true };
    }
    S.posture[s] = POSTURE_CODE[posture];
    S.targetArmy[s] = 0;
    if (posture === "marcha") this.commit(s, day);
    return { ok: true };
  }

  /**
   * A player order re-commits the host: it lifts the clash cap for its pairs and ends a regroup at
   * once (the player decides; only AI hosts are held back by the regroup).
   */
  private commit(s: number, day: number): void {
    const S = this.S;
    if (!this.isPlayerDriven(s)) return;
    S.commitDay[s] = day;
    if (S.regroupUntil[s] > day && S.retreatUntil[s] <= day) {
      S.regroupUntil[s] = 0;
      S.flags[s] &= ~ARMY_FLAG.retreating;
    }
  }

  private merge(polity: number, armyId: number, into: number): Result {
    const a = this.mine(polity, armyId);
    if (typeof a === "string") return { ok: false, reason: a };
    const t = this.mine(polity, into);
    if (typeof t === "string") return { ok: false, reason: t };
    const S = this.S;
    if (a === t || S.kind[a] !== 0 || S.kind[t] !== 0) return { ok: false, reason: "invalid" };
    if (S.battle[a] || S.battle[t]) return { ok: false, reason: "busy" };
    if (kmBetween(S.lon[a], S.lat[a], S.lon[t], S.lat[t]) > 40) return { ok: false, reason: "outOfReach" };
    const n = S.men[a] + S.men[t];
    S.morale[t] = (S.morale[t] * S.men[t] + S.morale[a] * S.men[a]) / n;
    S.quality[t] = (S.quality[t] * S.men[t] + S.quality[a] * S.men[a]) / n;
    S.food[t] = Math.min(S.food[t], S.food[a]);
    S.men[t] = n;
    S.menMax[t] += S.menMax[a];
    const ua = S.units.get(S.id[a]);
    const ut = S.units.get(S.id[t]);
    if (ua && ut) for (const u of ua) ut.push(u);
    this.kill(a);
    return { ok: true };
  }

  /** Route preview (pure: never changes state, planner cache untouched). */
  plan(q: RouteQuery, day: number): RoutePlan {
    const fail = (reason: string): RoutePlan => ({ ok: false, reason, points: [], pointKm: [], segments: [], totalKm: 0, etaDays: -1, arriveDay: -1 });
    if (!this.bridge || !this.planner.built) return fail("Ainda não é possível.");
    const s = this.slot(q.armyId);
    if (s < 0) return fail("Essa hoste não existe mais.");
    if (!this.mayEnter(this.S.polity[s], q.toLon, q.toLat)) return fail("Fronteira fechada: é preciso guerra, aliança ou fronteiras abertas.");
    const r = this.planFor(s, q.toLon, q.toLat, day, false);
    if (typeof r === "string")
      return fail(r === "openSea" ? "Mar aberto exige navegação" : r === "closedBorder" ? "Fronteira fechada no caminho e sem volta por fora: guerra, aliança ou fronteiras abertas" : "Sem caminho por terra: para atravessar o mar, embarque numa frota");
    return r.plan;
  }

  endWar(war: number, terms: PeaceTerms, winners: readonly PolityId[], day: number): void {
    const S = this.S;
    // Battles of this war stop where they stand (draw).
    for (const b of S.battles) if (b.warId === war && !b.ended) this.endBattle(b, "draw", day, false);
    for (let i = S.battles.length - 1; i >= 0; i--) if (S.battles[i].ended) S.battles.splice(i, 1);
    S.tally.delete(war);
    if (!this.bridge) return;
    for (const sg of S.sieges) if (sg.warId === war && !sg.ended) this.endSiege(sg, "lifted", day, true);
    S.sieges = S.sieges.filter((x) => !x.ended);
    if (terms === "cede") this.cede(war, winners, day);
    this.clearWarOccupation(war);
    this.sendHomeAfterPeace(war, day);
  }

  /**
   * After a peace, every host of the war that stands outside its own land marches home (nearest own
   * settlement), so former enemies never stay stacked on one spot. Player hosts get a notice.
   */
  private sendHomeAfterPeace(war: number, day: number): void {
    const S = this.S;
    const b = this.bridge!;
    const dip = this.ctx.diplomacy;
    const owner = this.ctx.field.owner;
    const grid = this.ctx.world.grid;
    const go: number[] = [];
    for (const s of S.order) {
      if (S.kind[s] !== 0 || S.battle[s] || S.retreatUntil[s] > day) continue;
      const pol = S.polity[s];
      const o = owner[S.cell[s]];
      if (o === pol) continue;
      let inWar = o !== 0 && dip.warBetween(pol, o) === war;
      if (!inWar) {
        const lon = S.lon[s];
        const lat = S.lat[s];
        const reach = 2 * zocKm(S.men[s]);
        for (const t of S.order) {
          if (t === s || S.kind[t] !== 0 || dip.warBetween(pol, S.polity[t]) !== war) continue;
          if (kmBetween(lon, lat, S.lon[t], S.lat[t]) <= Math.max(reach, 2 * zocKm(S.men[t]))) {
            inWar = true;
            break;
          }
        }
      }
      if (inWar) go.push(s);
    }
    for (const s of go) {
      let best = 0;
      let bestKm = 1e9;
      for (const id of b.settlementsOf(S.polity[s])) {
        const st = b.raw(id);
        if (!st) continue;
        const km = grid.distKm(S.cell[s], st.cell);
        if (km < bestKm || (km === bestKm && id < best)) {
          bestKm = km;
          best = id;
        }
      }
      const st = best ? b.raw(best) : null;
      if (!st) continue;
      if (S.posture[s] === POSTURE_CODE.seguir) S.targetArmy[s] = 0;
      S.posture[s] = POSTURE_CODE.marcha;
      if (bestKm < 5) continue;
      const why = this.requestMove(s, st.lon, st.lat, day);
      if (!why) this.alertFor(s, "armyArrived", "armyArrived", day, `${S.names[s]} volta para casa`, `Com a paz selada, a hoste deixa a terra alheia e marcha de volta a ${st.name}.`);
    }
  }

  /**
   * M2a-1 cession (occupation proper is M2a-2): the enemy settlements a winner army HOLDS (forHeld:
   * inside its ZOC, uncontested) change hands, with their basin.
   */
  private cede(war: number, winnersIn: readonly PolityId[], day: number): void {
    const S = this.S;
    const b = this.bridge!;
    // A band has no land to rule: it takes tribute at the table, never towns (GDD §6c 2026-12-02).
    const winners = winnersIn.filter((p) => b.stageOf(p) !== "band");
    if (!winners.length) return;
    const dip = this.ctx.diplomacy;
    const taken: { sid: number; to: number }[] = [];
    for (const s of S.order) {
      const p = S.polity[s];
      if (!winners.includes(p)) continue;
      this.forHeld(s, day, (st) => {
        if (winners.includes(st.polity) || dip.warBetween(p, st.polity) !== war) return;
        if (!taken.some((x) => x.sid === st.id)) taken.push({ sid: st.id, to: p });
      });
    }
    // Settlements standing in the occupation overlay of a winner (sieges that fell, occupied land).
    const occ = this.occupation;
    if (S.occCount) for (const p of winners) for (const pq of b.polityList()) {
      if (pq.died || dip.warBetween(p, pq.id) !== war) continue;
      for (const sid of b.settlementsOf(pq.id)) {
        const st = b.raw(sid);
        if (!st || st.mobile) continue;
        const o = occ[st.cell];
        if (o && winners.includes(o) && !taken.some((x) => x.sid === sid)) taken.push({ sid, to: o });
      }
    }
    // GDD §6f (replaces the §6e cell cession): only towns change hands; each carries its whole
    // territory (society moveSettlement), so no loose occupied cells are ceded.
    for (const t of taken) {
      const st = b.raw(t.sid);
      if (!st) continue;
      const lon = st.lon;
      const lat = st.lat;
      const from = st.polity;
      b.transferSettlement(t.sid, t.to, day, "peace", true);
      b.pushTransfer({ kind: "stamp", day, polityId: t.to, fromIds: [from], lon, lat, radiusKm: 90, eventId: 0 });
    }
  }

  /**
   * Enemy settlements held by slot s (docs/M2-SPEC.md §2.8, M2a-1 form until occupation lands): an
   * army of ≥ MIN_ARMY_MEN, not routed, with a settlement of a polity it is at war with inside its
   * ZOC and no hostile army of ≥ 50 % its strength inside that ZOC. Calls fn(settlement) per hit.
   */
  private forHeld(s: number, day: number, fn: (st: { id: number; polity: number; pop: number }) => void): void {
    const S = this.S;
    const b = this.bridge;
    if (!b || S.kind[s] !== 0 || S.men[s] < this.minHost(S.polity[s]) || S.retreatUntil[s] > day || S.battle[s]) return;
    const pol = S.polity[s];
    const lon = S.lon[s];
    const lat = S.lat[s];
    const z = zocKm(S.men[s]);
    let contested = false;
    this.near(lon, lat, z, (o) => {
      if (o === s || S.kind[o] !== 0 || S.retreatUntil[o] > day || !this.hostile(pol, S.polity[o])) return false;
      if (S.men[o] >= 0.5 * S.men[s] && kmBetween(lon, lat, S.lon[o], S.lat[o]) <= z) {
        contested = true;
        return true;
      }
      return false;
    });
    if (contested) return;
    const c0 = S.cell[s];
    const cx = c0 % SIM_W;
    const cy = (c0 / SIM_W) | 0;
    const g = this.ctx.world.grid;
    const ry = Math.min(4, Math.ceil(z / g.cellKmY));
    const rx = Math.min(12, Math.ceil(z / Math.max(1, g.cellKmX[cy])));
    for (let dy = -ry; dy <= ry; dy++) {
      const y = cy + dy;
      if (y < 0 || y >= SIM_H) continue;
      for (let dx = -rx; dx <= rx; dx++) {
        const x = (cx + dx + SIM_W) % SIM_W;
        const sid = b.settlementAt(y * SIM_W + x);
        if (!sid) continue;
        const st = b.raw(sid);
        if (!st || st.mobile || st.polity === pol || !this.hostile(pol, st.polity)) continue;
        if (kmBetween(lon, lat, st.lon, st.lat) > z) continue;
        fn(st);
      }
    }
  }

  /**
   * War score inputs per camp (attackers = index 0): battles, battles won, men lost, held enemy
   * settlements and their people, occupied cells (M2a-2 overlay), camp population, enemy capital held.
   * Pure read (no state change). Exposed to the crown as `war.warStats` (contract request).
   */
  warStats(war: number, attackers: readonly PolityId[], defenders: readonly PolityId[], day = -1, cells = true): WarStats {
    const S = this.S;
    const out: WarStats = { battles: 0, won: [0, 0], menLost: [0, 0], occSettlements: [0, 0], occPop: [0, 0], occCells: [0, 0], pop: [0, 0], capitalHeld: [false, false] };
    const camp = (p: number): number => (attackers.includes(p) ? 0 : defenders.includes(p) ? 1 : -1);
    const t = S.tally.get(war);
    if (t) {
      out.battles = t.battles;
      for (const [p, r] of t.by) {
        const c = camp(p);
        if (c < 0) continue;
        out.won[c] += r[0];
        out.menLost[c] += r[2];
      }
    }
    const b = this.bridge;
    if (!b) return out;
    for (const p of attackers) out.pop[0] += b.polityPop(p);
    for (const p of defenders) out.pop[1] += b.polityPop(p);
    const d = day >= 0 ? day : this.lastDay;
    const caps: [number, number] = [b.capitalOf(defenders[0] ?? 0), b.capitalOf(attackers[0] ?? 0)];
    const seen = this.heldSeen;
    seen.clear();
    for (const s of S.order) {
      const c = camp(S.polity[s]);
      if (c < 0) continue;
      this.forHeld(s, d, (st) => {
        if (camp(st.polity) !== 1 - c || seen.has(st.id)) return;
        seen.add(st.id);
        out.occSettlements[c]++;
        out.occPop[c] += st.pop;
        if (st.id === caps[c]) out.capitalHeld[c] = true;
      });
    }
    if (S.occCount) {
      // Settlements standing in the enemy's occupation overlay (fallen sieges, occupied aldeias).
      const occ = this.occupation;
      for (let c = 0; c < 2; c++) {
        for (const p of c === 0 ? defenders : attackers) {
          for (const sid of b.settlementsOf(p)) {
            if (seen.has(sid)) continue;
            const st = b.raw(sid);
            if (!st || st.mobile) continue;
            const o = occ[st.cell];
            if (!o || camp(o) !== c) continue;
            seen.add(sid);
            out.occSettlements[c]++;
            out.occPop[c] += st.pop;
            if (sid === caps[c]) out.capitalHeld[c] = true;
          }
        }
      }
    }
    if (cells && S.occCount) {
      const occ = this.occupation;
      const owner = this.ctx.field.owner;
      for (const i of this.occCells()) {
        const c = camp(occ[i]);
        if (c >= 0 && camp(owner[i]) === 1 - c) out.occCells[c]++;
      }
    }
    return out;
  }

  /** Battles fought in a war so far (the crown's Wars sheet counter; cheap read of the tally). */
  warBattles(war: number): number {
    return this.S.tally.get(war)?.battles ?? 0;
  }

  private heldSeen = new Set<number>();
  /** Last simulated day seen by daily() (warScore is called from crown.monthly, after war.daily). */
  /** Last sim day the war saw (saved in the state: Lume views / hooks read it identically after a resume). */
  private get lastDay(): number {
    return this.S.lastDay ?? 0;
  }
  private set lastDay(d: number) {
    this.S.lastDay = d;
  }

  /**
   * −100..100, attackers positive (docs/M2-SPEC.md §2.8, sim-war tuning for M2a-1):
   * 70 × (held people of the defenders / their people − the reverse) + 30 × battle balance
   * + 20 × casualty balance ((enemy men lost − own) / both) + 25 while the enemy capital is held.
   */
  warScore(war: number, attackers: readonly PolityId[], defenders: readonly PolityId[]): number {
    const w = this.warStats(war, attackers, defenders, -1, false); // occCells is not a score input
    const occ = w.occPop[0] / Math.max(1, w.pop[1]) - w.occPop[1] / Math.max(1, w.pop[0]);
    const bat = (w.won[0] - w.won[1]) / Math.max(1, w.battles);
    const lost = w.menLost[0] + w.menLost[1];
    const cas = lost > 0 ? (w.menLost[1] - w.menLost[0]) / lost : 0;
    const score = 70 * occ + 30 * bat + 20 * cas + (w.capitalHeld[0] ? 25 : 0) - (w.capitalHeld[1] ? 25 : 0);
    return Math.round(clamp(score, -100, 100) * 100) / 100;
  }

  // ===========================================================================================
  // Read side
  // ===========================================================================================

  private refreshSeen(viewer: number, day: number): void {
    // View state only (never read by the sim): a 15-day refresh is plenty for "seen" under the fog
    // and keeps the 512K-cell owner scan off most snapshots (perf).
    if (viewer === this.seenViewer && day - this.seenDay < 15 && day >= this.seenDay) return;
    this.seenViewer = viewer;
    this.seenDay = day;
    const mask = this.seenMask;
    if (!viewer || !this.bridge) {
      mask.fill(0);
      this.seenKey = "";
      return;
    }
    const vp = this.viewerPol;
    vp.fill(0);
    const mark = (this.ctx.society as { markLineage?: (l: number, out: Uint8Array) => void }).markLineage;
    if (mark) mark(viewer, vp);
    else for (const p of this.ctx.society.polities()) if (p.lineageId === viewer) vp[p.id] = 1;
    // Same owners and same viewer realms as the last scan: the mask is unchanged (skip the 512K scan).
    const rev = this.ctx.field.ownerRev?.();
    let key = "";
    if (rev !== undefined) {
      key = `${viewer}:${rev}:`;
      for (let p = 0; p < vp.length; p++) if (vp[p]) key += p + ",";
      if (key === this.seenKey) return;
    }
    this.seenKey = key;
    mask.fill(0);
    // GDD §6f: a settled realm's land is the sum of its towns' territories, so mark the blocks of those
    // cells (a few thousand) instead of scanning the grid. Bands keep the full scan (roaming land).
    const b = this.bridge;
    if (b.territoryCells) {
      const pols: number[] = [];
      let settled = true;
      for (let p = 0; p < vp.length && settled; p++)
        if (vp[p]) {
          const st = b.stageOf(p);
          if (st === null || st === "band") settled = false;
          else pols.push(p);
        }
      if (settled) {
        for (const p of pols)
          for (const sid of b.settlementsOf(p)) {
            for (const c of b.territoryCells(sid)) {
              const x = c % SIM_W;
              mask[((((c - x) / SIM_W) / VB) | 0) * VW + ((x / VB) | 0)] = 1;
            }
          }
        return;
      }
    }
    const owner = this.ctx.field.owner;
    // Block by block: a block already marked (by an earlier row of its block row) is skipped.
    for (let y = 0; y < SIM_H; y++) {
      const row = ((y / VB) | 0) * VW;
      const base = y * SIM_W;
      for (let bx = 0, x0 = 0; x0 < SIM_W; bx++, x0 += VB) {
        if (mask[row + bx]) continue;
        const x1 = Math.min(SIM_W, x0 + VB);
        for (let c = base + x0, ce = base + x1; c < ce; c++) {
          const o = owner[c];
          if (o && vp[o]) {
            mask[row + bx] = 1;
            break;
          }
        }
      }
    }
  }

  private seenBy(s: number, viewer: number): boolean {
    const S = this.S;
    if (!viewer) return false;
    if (this.viewerPol[S.polity[s]]) return true;
    const c = S.cell[s];
    const x = c % SIM_W;
    const y = (c - x) / SIM_W;
    const g = this.ctx.world.grid;
    const ry = Math.ceil(SEEN_KM / (VB * g.cellKmY));
    const rx = Math.min(VW >> 1, Math.ceil(SEEN_KM / (VB * Math.max(1, g.cellKmX[y]))));
    const by = (y / VB) | 0;
    const bx = (x / VB) | 0;
    for (let dy = -ry; dy <= ry; dy++) {
      const yy = by + dy;
      if (yy < 0 || yy >= VH) continue;
      for (let dx = -rx; dx <= rx; dx++) if (this.seenMask[yy * VW + ((((bx + dx) % VW) + VW) % VW)]) return true;
    }
    for (const o of S.order) {
      if (o !== s && this.viewerPol[S.polity[o]] && kmBetween(S.lon[s], S.lat[s], S.lon[o], S.lat[o]) <= SEEN_KM) return true;
    }
    return false;
  }

  /**
   * Light army list for the AI (no supply/route/seen fields, no view-delta side effects: unlike
   * armies(), it never touches the sent-name bookkeeping). `viewer` is accepted for symmetry and
   * ignored (the AI sees every host). Rows are pooled: valid until the next call.
   */
  armiesLite(viewer: number): ReadonlyArray<ArmyLite> {
    void viewer;
    const S = this.S;
    const rows = this.liteRows;
    const n = S.order.length;
    while (rows.length < n) rows.push({ id: 0, polity: 0, lon: 0, lat: 0, men: 0, busy: false });
    rows.length = n;
    const day = this.lastDay;
    let besieging: Set<number> | null = null;
    for (const sg of S.sieges) if (!sg.ended) for (const a of sg.armies) (besieging ??= new Set()).add(a);
    for (let i = 0; i < n; i++) {
      const s = S.order[i];
      const r = rows[i];
      r.id = S.id[s];
      r.polity = S.polity[s];
      r.lon = S.lon[s];
      r.lat = S.lat[s];
      r.men = Math.round(S.men[s]);
      r.busy = S.battle[s] !== 0 || S.retreatUntil[s] > day || (besieging !== null && besieging.has(S.id[s]));
    }
    return rows;
  }
  private liteRows: ArmyLite[] = [];

  armies(viewer: LineageId): ArmyInfo[] {
    const S = this.S;
    if (!S.order.length) return [];
    const day = Math.max(0, this.ctx.world.day);
    if (viewer) this.refreshSeen(viewer, day);
    const out: ArmyInfo[] = [];
    for (const s of S.order) {
      const r = S.routes[s];
      const name = S.names[s];
      const newId = this.sentId[s] !== S.id[s];
      const sendName = newId || this.sentName[s] !== name;
      this.sentId[s] = S.id[s];
      this.sentName[s] = name;
      let heading = 0;
      if (r && r.seg < r.px.length - 1) {
        const dx = (r.px[r.seg + 1] - r.px[r.seg]) * dcosDeg(S.lat[s]);
        const dy = r.py[r.seg + 1] - r.py[r.seg];
        heading = ((Math.atan2(dx, dy) * 180) / Math.PI + 360) % 360;
      }
      out.push({
        id: S.id[s],
        kind: S.kind[s] === 1 ? "colonists" : S.kind[s] === 2 ? "scout" : "army",
        polityId: S.polity[s],
        lineageId: this.bridge ? this.bridge.lineageOf(S.polity[s]) : 0,
        name: sendName ? name : "",
        lon: S.lon[s],
        lat: S.lat[s],
        headingDeg: heading,
        men: Math.round(S.men[s]),
        menMax: Math.round(S.menMax[s]),
        morale: Math.round(S.morale[s] * 1000) / 1000,
        quality: Math.round(S.quality[s] * 100) / 100,
        foodDays: Math.round(S.food[s]),
        posture: POSTURES[S.posture[s]],
        targetArmyId: S.targetArmy[s],
        targetSettlementId: S.targetSettlement[s],
        flags: S.flags[s],
        zocKm: Math.round(zocKm(S.men[s]) * 10) / 10,
        destLon: r ? wrapLon(r.destLon) : NaN,
        destLat: r ? r.destLat : NaN,
        etaDays: r ? Math.max(0, Math.ceil(S.arriveDay[s] - day)) : -1,
        routeRev: r ? S.routeRev[s] : 0,
        routeKm: S.routeKm[s],
        speedKmDay: S.speed[s],
        battleId: S.battle[s],
        siegeId: this.siegeOfArmy(S.id[s]),
        raisedDay: S.raised[s],
        homeSettlementId: S.home[s],
        seen: this.seenBy(s, viewer),
        ...this.supplyView(s, day),
        units: this.unitsView(s),
        attrition: this.attritionView(s),
        ...(S.kind[s] === 1 ? { coastal: this.coastalAt(S.cell[s]) } : null),
      });
    }
    return out;
  }

  /**
   * M3 supply / season / attrition for the UI (read-only: the cached supply verdict, never a fresh
   * evaluation, so building a snapshot cannot change sim state). Mirrors upkeepDay's loss rules.
   */
  private supplyView(s: number, day: number): { supply: ArmySupply; season: ArmySeason; attritionDay: number } {
    const S = this.S;
    const own = this.ctx.field.owner[S.cell[s]] === S.polity[s];
    const supplied = !own && !!S.supplyOk && S.supplyOk[s] === 1;
    const se = seasonAt(S.lat[s], day);
    let loss = 0;
    if (!own && !S.battle[s]) {
      loss = seasonAttrition(se, supplied) + (supplied || S.kind[s] !== 0 ? 0 : UNSUPPLIED_LOSS_PER_DAY);
      const tr = this.ctx.world.grid.terrain[S.cell[s]];
      if (tr === TERRAIN.mountain || tr === TERRAIN.glacier) loss += MOUNTAIN_LOSS_PER_DAY;
      if (!supplied && S.food[s] <= 0) loss += STARVING_LOSS_PER_DAY;
    }
    return {
      supply: own ? "home" : supplied ? "supplied" : "cut",
      season: SEASON_NAMES[se] ?? "none",
      attritionDay: Math.round(loss * 1e5) / 1e5,
    };
  }

  drainRoutes(all: boolean): ArmyRoute[] {
    const S = this.S;
    if (!S.order.length) return EMPTY_ROUTES;
    let out: ArmyRoute[] | null = null;
    for (const s of S.order) {
      const r = S.routes[s];
      if (!r) {
        this.sentRev[s] = S.routeRev[s];
        continue;
      }
      if (!all && this.sentRev[s] === S.routeRev[s]) continue;
      this.sentRev[s] = S.routeRev[s];
      (out ??= []).push({ armyId: S.id[s], rev: S.routeRev[s], plan: r.plan });
    }
    return out ?? EMPTY_ROUTES;
  }

  battles(): BattleInfo[] {
    const S = this.S;
    if (!S.battles.length && !S.ended.length) return EMPTY_BATTLES;
    const out: BattleInfo[] = [];
    for (const b of S.battles) if (!b.ended) out.push(this.battleInfo(b));
    for (const e of S.ended) out.push(e.info);
    return out;
  }

  // ---- Lume hooks (M2b, sim-lume deps; deterministic, called from orders / the day loop) ----

  /** Spend Riqueza (false and nothing spent when the realm has less). */
  spendRiqueza(polity: PolityId, amount: number): boolean {
    if (!(amount >= 0)) return false;
    const r = this.econOf(polity);
    if (r.riqueza < amount) return false;
    r.riqueza -= amount;
    this.econHooks?.book?.(polity, "ordem", amount);
    return true;
  }

  addRiqueza(polity: PolityId, amount: number): void {
    if (!Number.isFinite(amount)) return;
    const r = this.econOf(polity);
    r.riqueza = Math.max(RIQUEZA_FLOOR, r.riqueza + amount);
  }

  spendAutoridade(polity: PolityId, amount: number): boolean {
    if (!(amount >= 0)) return false;
    const r = this.econOf(polity);
    if (r.autoridade < amount) return false;
    r.autoridade -= amount;
    return true;
  }

  /** Army view for the Lume (busy = in battle, besieging, retreating or embarked). Hosts only. */
  armyView(id: number): { id: number; polityId: number; men: number; quality: number; morale: number; lon: number; lat: number; busy: boolean } | null {
    const s = this.slot(id);
    if (s < 0) return null;
    const S = this.S;
    if (S.kind[s] !== 0) return null;
    const embarked = this.ctx.world.grid.land[S.cell[s]] < 128;
    const busy = !!S.battle[s] || !!S.targetSettlement[s] || S.retreatUntil[s] > this.lastDay || embarked;
    return { id, polityId: S.polity[s], men: S.men[s], quality: S.quality[s], morale: S.morale[s], lon: S.lon[s], lat: S.lat[s], busy };
  }

  /** Hunt losses / failed taming: men × (1 − lossFrac), morale capped at `morale`. A host left below deadMen() is gone. */
  damageArmy(id: number, lossFrac: number, morale: number, day: number): void {
    const s = this.slot(id);
    if (s < 0) return;
    const S = this.S;
    S.men[s] = Math.max(0, S.men[s] * (1 - clamp(lossFrac, 0, 1)));
    S.morale[s] = Math.min(S.morale[s], clamp(morale, 0, 1));
    this.lastDay = Math.max(this.lastDay, day);
    if (S.kind[s] === 0 && S.men[s] < this.deadMen(s) && !S.battle[s]) this.kill(s);
  }

  /** A tamed Rascunho joins the realm as a unique host: few "men", very high quality. Returns its id (0 = no slot). */
  spawnTamedUnit(polity: PolityId, kind: string, lon: number, lat: number, day: number): number {
    const b = this.bridge;
    if (!b || this.S.order.length >= MAX) return 0;
    if (!this.checkActive()) return 0;
    const c = simCellOf(wrapLon(lon), lat);
    const home = b.capitalOf(polity);
    const label = TAMED_LABEL[kind] ?? "a Fera";
    const s = this.spawn(0, polity, TAMED_MEN, c, wrapLon(lon), lat, day, home, TAMED_QUALITY, label, 0);
    if (s < 0) return 0;
    this.S.drawn[s] = 0;
    return this.S.id[s];
  }

  economy(polity: PolityId): RealmEconomy | null {
    const b = this.bridge;
    if (!b || !b.isAlive(polity)) return null;
    if (!this.S.active && !(this.ctx.diplomacy.playerPolity || this.ctx.diplomacy.playerLineage)) return null;
    const r = this.S.econ.get(polity);
    const stage = b.stageOf(polity);
    const pop = b.polityPop(polity);
    let armies = 0;
    let colonists = 0;
    let upkeep = 0;
    for (const s of this.S.order) {
      if (this.S.polity[s] !== polity) continue;
      if (this.S.kind[s] === 0) {
        armies++;
        upkeep += upkeepOf(this.S.men[s]);
      } else colonists++;
    }
    void MAX_COLONISTS_PER_REALM;
    // Before the realm's first monthly scan (a new dynasty, a realm met this month) the record has no
    // Grão/income yet: estimate them from its settlements now (read-only), so the TopBar never shows
    // "Grão 0" (famine) for a healthy realm.
    let comida = r ? r.comida : 0;
    let net = r ? r.riquezaNet : 0;
    const scanned = !!r && r.month > 0;
    const field = this.ctx.field;
    const focus: { settlementId: number; focus: SettlementFocus }[] = [];
    if (!scanned || this.S.focus.size) {
      let inc = 0;
      let com = 0;
      for (const sid of b.settlementsOf(polity)) {
        const st = b.raw(sid);
        if (!st) continue;
        const v = this.S.focus.get(sid);
        const f = v !== undefined && focusOwner(v) === polity ? focusCode(v) : 0;
        const name = FOCUS_OF_CODE[f];
        if (name) focus.push({ settlementId: sid, focus: name });
        inc += settlementIncome(st.pop, st.stage, field.flags[st.cell], f);
        com += st.cap - st.pop;
      }
      if (!scanned) {
        comida = com;
        net = inc - upkeep;
      }
    }
    const maxMan = r && r.maoMax > 0 ? r.maoMax : MANPOWER_SHARE * pop;
    return {
      polityId: polity,
      riqueza: Math.round(r ? r.riqueza : 100),
      riquezaNet: Math.round(net * 10) / 10,
      comida: Math.round(comida),
      focus,
      maoDeObra: Math.round(r && r.mao >= 0 ? r.mao : maxMan),
      maoDeObraMax: Math.round(maxMan),
      autoridade: Math.round((r ? r.autoridade : 50) * 10) / 10,
      autoridadeNet: Math.round((r ? r.autoridadeNet : 0) * 100) / 100,
      lume: Math.round(b.lume(polity)),
      lumeIncome: Math.round(b.lumeIncome(polity)),
      upkeep: Math.round(upkeep * 10) / 10,
      armies,
      armyLimit: stage ? MAX_ARMIES_BY_STAGE[stage] : 0,
      colonists,
      weariness: this.ctx.diplomacy.weariness(polity),
      prodigyReadyDay: this.S.prodReady.get(polity) ?? 0,
    };
  }

  // ===========================================================================================
  // Checksum + codec
  // ===========================================================================================

  // ===========================================================================================
  // M5 "Unidades e suprimento" (sim-units; docs/M5-SPEC.md). Units ride on the host slots: a host's
  // healthy men (S.men) always equal the sum of its units' men; losses taken elsewhere (battles,
  // M3 attrition) are spread over the units each day, half of them as wounded.
  // ===========================================================================================

  private newUnit(kind: UnitTypeId, men: number, home: number): UnitRec {
    const def = UNIT_DEFS[kind];
    return { id: this.S.nextUnitId++, k: UNIT_CODE[kind], men, wounded: 0, maxMen: Math.max(def.men, men), home };
  }

  /** Units of a host created outside buildUnit (AI raiseArmy, colonists, tamed Rascunhos, splits). */
  private defaultUnits(kind: number, men: number, home: number): UnitRec[] {
    if (kind === 1) return [this.newUnit("colono", men, home)];
    if (kind === 2) return [this.newUnit("explorador", men, home)];
    let n = Math.max(1, Math.round(men / UNIT_DEFS.lanceiros.men));
    if (n > MAX_UNITS_PER_ARMY) n = MAX_UNITS_PER_ARMY;
    const out: UnitRec[] = [];
    for (let i = 0; i < n; i++) out.push(this.newUnit("lanceiros", men / n, home));
    return out;
  }

  private coastalAt(cell: number): boolean {
    const k = this.ctx.world.grid.coastKm[cell];
    return k >= 0 && k <= 15;
  }

  /** Borders (GDD §6c): a host may not march into a realm that does not let it in. */
  private mayEnter(polity: number, lon: number, lat: number): boolean {
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) return true;
    const o = this.ctx.field.owner[simCellOf(wrapLon(lon), lat)];
    if (!o || o === polity) return true;
    if (this.hostile(polity, o)) return true;
    return this.unitHooks.canEnter(polity, o);
  }

  private unlocked(polity: number, kind: UnitTypeId): boolean {
    const f = this.unitHooks.unitUnlocked;
    return f ? f.call(this.unitHooks, polity, kind) : true;
  }

  private buildsAt(sid: number): number {
    let n = 0;
    for (const b of this.S.builds) if (b.sid === sid) n++;
    return n;
  }

  private unitOrder(order: UnitOrder, day: number): Result {
    switch (order.kind) {
      case "buildUnit":
        return this.buildUnit(order.polityId, order.settlementId, order.unitKind, day);
      case "cancelBuild":
        return this.cancelBuild(order.polityId, order.settlementId, order.index);
      case "splitArmy":
        return this.splitArmy(order.polityId, order.armyId, order.unitIds, day);
      case "mergeArmies":
        return this.mergeArmies(order.polityId, order.armyId, order.intoArmyId);
      case "disbandUnit":
        return this.disbandUnit(order.polityId, order.unitId, day);
      case "colonize":
        return this.colonizeOrder(order.polityId, order.armyId ?? 0, order.unitId ?? 0, day);
      default:
        return { ok: false, reason: "notImplemented" };
    }
  }

  private buildUnit(polity: number, sid: number, kind: UnitTypeId, day: number): Result {
    const b = this.bridge!;
    const def = unitDef(kind);
    if (!def || def.domain !== "land") return { ok: false, reason: "invalid" };
    const st = b.raw(sid);
    if (!st) return { ok: false, reason: "invalid" };
    if (st.polity !== polity) return { ok: false, reason: "notYours" };
    if ((st.mobile && !def.allowMobile) || st.stage < def.minStage) return { ok: false, reason: "stageLow" };
    if (!this.unlocked(polity, def.kind)) return { ok: false, reason: "unitLocked" };
    if (this.buildsAt(sid) >= MAX_BUILDS_PER_CITY) return { ok: false, reason: "limit" };
    const r = this.econOf(polity);
    if (r.riqueza < def.riqueza) return { ok: false, reason: "noWealth" };
    if (def.mao > r.mao) return { ok: false, reason: "noManpower" };
    if (def.popCost && st.pop < def.popCost + 1000) return { ok: false, reason: "noManpower" };
    r.riqueza -= def.riqueza;
    this.econHooks?.book?.(polity, "ordem", def.riqueza);
    r.mao -= def.mao;
    if (def.popCost) b.addPop(sid, -def.popCost);
    let start = day;
    for (const q of this.S.builds) if (q.sid === sid && q.done > start) start = q.done;
    this.S.builds.push({ sid, polity, k: UNIT_CODE[def.kind], start, done: start + def.days });
    return { ok: true };
  }

  private cancelBuild(polity: number, sid: number, index: number): Result {
    const S = this.S;
    let n = 0;
    for (let i = 0; i < S.builds.length; i++) {
      const q = S.builds[i];
      if (q.sid !== sid) continue;
      if (n++ !== index) continue;
      if (q.polity !== polity) return { ok: false, reason: "notYours" };
      const def = UNIT_DEFS[UNIT_OF_CODE[q.k]];
      const r = this.econOf(polity);
      r.riqueza += def.riqueza * 0.5;
      r.mao += def.mao;
      if (def.popCost && this.bridge!.raw(sid)?.polity === polity) this.bridge!.addPop(sid, def.popCost);
      S.builds.splice(i, 1);
      // Later builds of this city move up.
      let t = q.start;
      for (const o of S.builds)
        if (o.sid === sid && o.start >= q.start) {
          const d = o.done - o.start;
          o.start = Math.max(t, o.start - (q.done - q.start));
          o.done = o.start + d;
          t = o.done;
        }
      return { ok: true };
    }
    return { ok: false, reason: "invalid" };
  }

  private buildStep(day: number): void {
    const S = this.S;
    for (let i = 0; i < S.builds.length; i++) {
      const q = S.builds[i];
      if (q.done > day) continue;
      S.builds.splice(i--, 1);
      this.completeBuild(q, day);
    }
  }

  private completeBuild(q: BuildRec, day: number): void {
    const S = this.S;
    const b = this.bridge;
    if (!b) return;
    const st = b.raw(q.sid);
    if (!st || st.polity !== q.polity) return; // the town was lost: the unit never musters
    const kind = UNIT_OF_CODE[q.k];
    const def = UNIT_DEFS[kind];
    const short = b.shortName(q.polity) || "Sem-Nome";
    if (kind === "colono" || kind === "explorador") {
      const sk = kind === "colono" ? 1 : 2;
      const name = kind === "colono" ? colonistsName(short) : `Exploradores de ${short}`;
      const s = this.spawn(sk, q.polity, def.men, st.cell, st.lon, st.lat, day, q.sid, kind === "colono" ? 1 : def.quality, name, 0);
      if (s < 0) return;
      if (kind === "colono") S.drawn[s] = def.popCost;
      if (kind === "explorador" && !this.isPlayerDriven(s)) {
        S.flags[s] |= ARMY_FLAG.exploring;
        this.exploreNext(s, day);
        return;
      }
      this.alertFor(s, "armyArrived", "armyArrived", day, `${name} prontos em ${st.name}`, kind === "colono" ? "A coluna de colonos espera ordens: leve-a a terra livre e mande Colonizar." : "Os batedores partem quando você mandar: enxergam longe, mas se desgastam fora do reino.");
      return;
    }
    let q0 = (0.8 + 0.1 * st.stage) * def.quality;
    if (this.econHooks) {
      q0 *= this.econHooks.qualityMul(q.polity);
      this.econHooks.onRecruit(q.polity, def.men);
    }
    // Joins an idle host of the realm standing in the town, else musters a new one.
    let host = -1;
    for (const s of S.order)
      if (S.polity[s] === q.polity && S.kind[s] === 0 && !S.battle[s] && !S.routes[s] && kmBetween(S.lon[s], S.lat[s], st.lon, st.lat) <= SHELTER_KM) {
        const us = S.units.get(S.id[s]);
        if (us && us.length < MAX_UNITS_PER_ARMY) {
          host = s;
          break;
        }
      }
    const unit = this.newUnit(kind, def.men, q.sid);
    if (host >= 0) {
      const n = S.men[host] + def.men;
      S.quality[host] = (S.quality[host] * S.men[host] + q0 * def.men) / n;
      S.men[host] = n;
      S.menMax[host] += def.men;
      S.units.get(S.id[host])!.push(unit);
      this.alertFor(host, "armyArrived", "armyArrived", day, `${def.label} prontos em ${st.name}`, `A unidade se juntou à ${S.names[host]}.`);
      return;
    }
    const ord = this.nextOrdinal(q.polity);
    const s = this.spawn(0, q.polity, def.men, st.cell, st.lon, st.lat, day, q.sid, q0, hostName(short, ord), ord);
    if (s < 0) return;
    S.units.set(S.id[s], [unit]);
    this.alertFor(s, "armyArrived", "armyArrived", day, `${def.label} prontos em ${st.name}`, `Nasce a ${S.names[s]}. Ela pode marchar, juntar-se a outras hostes ou guardar a cidade.`);
  }

  /** Kind of a host from its units: all colonos → 1, all exploradores → 2, else soldiers. */
  private kindOfUnits(us: readonly UnitRec[]): number {
    let col = 0;
    let exp = 0;
    for (const u of us) {
      if (u.k === UNIT_CODE.colono) col++;
      else if (u.k === UNIT_CODE.explorador) exp++;
    }
    return col === us.length ? 1 : exp === us.length ? 2 : 0;
  }

  private splitArmy(polity: number, armyId: number, unitIds: readonly number[], day: number): Result {
    const s = this.mine(polity, armyId);
    if (typeof s === "string") return { ok: false, reason: s };
    const S = this.S;
    if (S.battle[s] || S.retreatUntil[s] > day) return { ok: false, reason: "busy" };
    const us = S.units.get(armyId);
    if (!us || !Array.isArray(unitIds) || !unitIds.length) return { ok: false, reason: "invalid" };
    const moved = us.filter((u) => unitIds.includes(u.id));
    if (!moved.length || moved.length === us.length) return { ok: false, reason: "invalid" };
    let men = 0;
    let max = 0;
    for (const u of moved) {
      men += u.men;
      max += u.maxMen;
    }
    const kind = this.kindOfUnits(moved);
    const short = this.bridge!.shortName(polity) || "Sem-Nome";
    const ord = kind === 0 ? this.nextOrdinal(polity) : 0;
    const name = kind === 1 ? colonistsName(short) : kind === 2 ? `Exploradores de ${short}` : hostName(short, ord);
    const t = this.spawn(kind, polity, men, S.cell[s], S.lon[s], S.lat[s], day, S.home[s], S.quality[s], name, ord);
    if (t < 0) return { ok: false, reason: "limit" };
    S.units.set(S.id[t], moved);
    S.units.set(armyId, us.filter((u) => !unitIds.includes(u.id)));
    S.menMax[t] = max;
    S.morale[t] = S.morale[s];
    S.food[t] = S.food[s];
    S.posture[t] = S.kind[t] === 0 ? S.posture[s] : POSTURE_CODE.marcha;
    S.men[s] = Math.max(0, S.men[s] - men);
    S.menMax[s] = Math.max(S.men[s], S.menMax[s] - max);
    S.drawn[t] = Math.min(S.drawn[s], men);
    S.drawn[s] -= S.drawn[t];
    const rest = S.units.get(armyId)!;
    const k2 = this.kindOfUnits(rest);
    if (k2 !== S.kind[s]) S.kind[s] = k2;
    return { ok: true, createdId: S.id[t] };
  }

  private mergeArmies(polity: number, armyId: number, into: number): Result {
    const a = this.mine(polity, armyId);
    if (typeof a === "string") return { ok: false, reason: a };
    const t = this.mine(polity, into);
    if (typeof t === "string") return { ok: false, reason: t };
    const S = this.S;
    if (S.kind[a] === 0 && S.kind[t] === 0) return this.merge(polity, armyId, into);
    if (a === t) return { ok: false, reason: "invalid" };
    if (S.battle[a] || S.battle[t]) return { ok: false, reason: "busy" };
    if (kmBetween(S.lon[a], S.lat[a], S.lon[t], S.lat[t]) > 40) return { ok: false, reason: "outOfReach" };
    const ua = S.units.get(S.id[a]) ?? [];
    const ut = S.units.get(S.id[t]) ?? [];
    if (ua.length + ut.length > MAX_UNITS_PER_ARMY) return { ok: false, reason: "limit" };
    for (const u of ua) ut.push(u);
    S.units.set(S.id[t], ut);
    const n = S.men[a] + S.men[t];
    if (n > 0) S.quality[t] = (S.quality[t] * S.men[t] + S.quality[a] * S.men[a]) / n;
    S.men[t] = n;
    S.menMax[t] += S.menMax[a];
    S.drawn[t] += S.drawn[a];
    S.food[t] = Math.min(S.food[t], S.food[a]);
    const k = this.kindOfUnits(ut);
    if (k !== S.kind[t]) {
      S.kind[t] = k;
      if (k === 0 && !S.ordinal[t]) {
        S.ordinal[t] = this.nextOrdinal(polity);
        S.names[t] = hostName(this.bridge!.shortName(polity) || "Sem-Nome", S.ordinal[t]);
      }
    }
    this.kill(a);
    return { ok: true };
  }

  private findUnit(unitId: number): { s: number; i: number } | null {
    const S = this.S;
    for (const s of S.order) {
      const us = S.units.get(S.id[s]);
      if (!us) continue;
      for (let i = 0; i < us.length; i++) if (us[i].id === unitId) return { s, i };
    }
    return null;
  }

  private disbandUnit(polity: number, unitId: number, day: number): Result {
    const f = this.findUnit(unitId);
    if (!f) return { ok: false, reason: "noSuchUnit" };
    const S = this.S;
    const s = f.s;
    if (S.polity[s] !== polity) return { ok: false, reason: "notYours" };
    if (S.battle[s]) return { ok: false, reason: "busy" };
    const us = S.units.get(S.id[s])!;
    if (us.length === 1) {
      if (S.kind[s] !== 0) {
        // Colonos / exploradores melt back home (no own-land rule for them).
        const b = this.bridge!;
        const u = us[0];
        const home = b.raw(u.home);
        const back = home && home.polity === polity ? u.home : b.capitalOf(polity);
        if (back && u.k === UNIT_CODE.colono) b.addPop(back, 0.8 * u.men);
        this.kill(s);
        return { ok: true };
      }
      return this.disband(polity, S.id[s], day);
    }
    const u = us[f.i];
    us.splice(f.i, 1);
    S.men[s] = Math.max(0, S.men[s] - u.men);
    S.menMax[s] = Math.max(S.men[s], S.menMax[s] - u.maxMen);
    const b = this.bridge!;
    const home = b.raw(u.home);
    const back = home && home.polity === polity ? u.home : b.capitalOf(polity);
    const share = Math.min(u.men, S.drawn[s]);
    S.drawn[s] -= share;
    if (back) b.addPop(back, 0.8 * share);
    if (MILITARY_KINDS.includes(UNIT_OF_CODE[u.k])) {
      const r = this.econOf(polity);
      r.mao = Math.min(Math.max(r.maoMax, r.mao), r.mao + 0.5 * u.men);
    }
    const k = this.kindOfUnits(us);
    if (k !== S.kind[s]) S.kind[s] = k;
    return { ok: true };
  }

  private colonizeOrder(polity: number, armyId: number, unitId: number, day: number): Result {
    const S = this.S;
    let s = -1;
    let i = -1;
    if (unitId) {
      const f = this.findUnit(unitId);
      if (!f) return { ok: false, reason: "noSuchUnit" };
      s = f.s;
      i = f.i;
    } else {
      const m = this.mine(polity, armyId);
      if (typeof m === "string") return { ok: false, reason: m };
      s = m;
    }
    if (S.polity[s] !== polity) return { ok: false, reason: "notYours" };
    if (S.battle[s]) return { ok: false, reason: "busy" };
    const us = S.units.get(S.id[s]) ?? [];
    if (i < 0) i = us.findIndex((u) => u.k === UNIT_CODE.colono);
    if (i < 0 || us[i].k !== UNIT_CODE.colono) return { ok: false, reason: "invalid" };
    if (S.kind[s] === 1 && us.length === 1) {
      const before = S.used[s] ? S.id[s] : 0;
      this.clearRoute(s);
      const why = this.colonistsArrive(s, day);
      return S.used[s] && S.id[s] === before ? { ok: false, reason: why ?? "invalid" } : { ok: true };
    }
    // A colono marching inside a host: found the village where the host stands (exact point).
    const u = us[i];
    const f = this.foundHere(s, Math.round(u.men), day);
    const sid = f.sid;
    if (!sid) return { ok: false, reason: f.reason };
    us.splice(i, 1);
    S.men[s] = Math.max(0, S.men[s] - u.men);
    S.menMax[s] = Math.max(S.men[s], S.menMax[s] - u.maxMen);
    const st = this.bridge!.raw(sid);
    this.alertFor(s, "colonistsArrived", "armyArrived", day, `Nasce ${st ? st.name : "uma aldeia"}`, "Os colonos que marchavam com a hoste fundaram uma aldeia.");
    if (!us.length) this.kill(s);
    else {
      const k = this.kindOfUnits(us);
      if (k !== S.kind[s]) S.kind[s] = k;
    }
    return { ok: true, createdId: sid };
  }

  /** Budget tier per polity, cached for the day (the hook may be costly). */
  private btDay = new Int32Array(65536).fill(-1);
  private btCache = new Uint8Array(65536);
  private budgetRank(polity: number, day: number): number {
    if (this.btDay[polity] === day) return this.btCache[polity];
    const t = this.unitHooks.budgetTier(polity, "army");
    const v = t === "red" ? 2 : t === "yellow" ? 1 : 0;
    this.btDay[polity] = day;
    this.btCache[polity] = v;
    return v;
  }

  private computeAttrition(s: number, day: number): void {
    const S = this.S;
    const pol = S.polity[s];
    const o = this.ctx.field.owner[S.cell[s]];
    const own = o === pol;
    let why = 0;
    let tier = 0;
    if (!own) {
      // canEnter is true at war, so a closed border is never a hostile realm's (no hostile() call).
      if (o && !this.unitHooks.canEnter(pol, o)) {
        why |= ATTRITION_REASON_BIT.closedTerritory;
        tier = 2;
      } else if (!(S.supplyOk && S.supplyOk[s] === 1)) {
        why |= ATTRITION_REASON_BIT.farFromCities;
        tier = 2;
      }
      if (S.food[s] <= 0) {
        why |= ATTRITION_REASON_BIT.starving;
        tier = 2;
      }
    }
    if (S.kind[s] !== 1) {
      if (S.kind[s] === 0) {
        const cap = S.cap.get(pol);
        if (cap && cap[0] > cap[1]) {
          why |= ATTRITION_REASON_BIT.overSupply;
          tier = Math.max(tier, cap[0] > cap[1] * 1.5 + 1 ? 2 : 1);
        }
      }
      const bt = this.budgetRank(pol, day);
      if (bt === 2) why |= ATTRITION_REASON_BIT.budgetCut;
      else if (bt === 1) why |= ATTRITION_REASON_BIT.budgetLow;
      tier = Math.max(tier, bt);
    }
    S.attTier[s] = tier;
    S.attWhy[s] = why;
  }

  private unitsDay(day: number): void {
    const S = this.S;
    const H = this.unitHooks;
    const redLoss = ATTRITION_REASON_BIT.overSupply | ATTRITION_REASON_BIT.budgetCut | ATTRITION_REASON_BIT.closedTerritory;
    const owner = this.ctx.field.owner;
    const qMen = this.quietMen;
    const qLen = this.quietLen;
    const qVis = this.quietVis;
    for (let i = S.order.length - 1; i >= 0; i--) {
      const s = S.order[i];
      const id = S.id[s];
      let us = S.units.get(id);
      // Quiet fast path (pure skip of no-op work, same results): a soldier host at home, out of
      // battle, whose men and units did not change since a full pass that found nothing to
      // reconcile, no wounded to heal and a green tier. Only its tier inputs (supply cap, budget)
      // are re-read; any change falls through to the full pass. Cache never saved (NaN = unknown).
      if (us && S.kind[s] === 0 && S.men[s] === qMen[s] && us.length === qLen[s] && !S.battle[s] && owner[S.cell[s]] === S.polity[s]) {
        const pol = S.polity[s];
        const cap = S.cap.get(pol);
        if (!(cap && cap[0] > cap[1]) && this.budgetRank(pol, day) === 0) {
          S.attTier[s] = 0;
          S.attWhy[s] = 0;
          if (S.speed[s] > 0 || (day + id) % 10 === 0) H.revealAround(pol, S.lon[s], S.lat[s], qVis[s]);
          continue;
        }
      }
      qMen[s] = NaN;
      if (!us || !us.length) {
        us = this.defaultUnits(S.kind[s], S.men[s], S.home[s]);
        S.units.set(id, us);
      }
      // 1. Reconcile with the host's healthy men (battles and M3 attrition change S.men).
      let sum = 0;
      for (const u of us) sum += u.men;
      const men = S.men[s];
      if (sum > 0 && men < sum - 0.5) {
        const f = (sum - men) / sum;
        for (const u of us) {
          const l = u.men * f;
          u.men -= l;
          u.wounded = Math.min(u.maxMen - u.men, u.wounded + l * WOUNDED_SHARE);
        }
      } else if (men > sum + 0.5) {
        const gain = men - sum;
        for (const u of us) {
          u.men += sum > 0 ? (gain * u.men) / sum : gain / us.length;
          if (u.men + u.wounded > u.maxMen) u.maxMen = u.men + u.wounded;
        }
      }
      // 2. Attrition tier and its effect.
      this.computeAttrition(s, day);
      const tier = S.attTier[s];
      const why = S.attWhy[s];
      if (tier === 2) {
        const bleed = (why & redLoss) !== 0 || (S.kind[s] === 2 && (why & ATTRITION_REASON_BIT.farFromCities) !== 0);
        let moved = 0;
        for (const u of us) {
          if (bleed) {
            const w = u.men * RED_WOUND_PER_DAY;
            u.men -= w;
            u.wounded += w;
            moved += w;
          }
          u.wounded -= u.wounded * RED_DIE_PER_DAY;
        }
        if (moved) S.men[s] = Math.max(0, S.men[s] - moved);
      } else if (tier === 0 && !S.battle[s]) {
        let healed = 0;
        for (const u of us) {
          if (u.wounded < 0.5) continue;
          const h = u.wounded * GREEN_HEAL_PER_DAY;
          u.wounded -= h;
          u.men += h;
          healed += h;
        }
        if (healed) S.men[s] += healed;
      }
      // 3. Vision (fog): every day while moving, else every 10 days.
      if (S.speed[s] > 0 || (day + id) % 10 === 0) {
        let km = 0;
        for (const u of us) {
          const v = UNIT_DEFS[UNIT_OF_CODE[u.k]].visionKm;
          if (v > km) km = v;
        }
        H.revealAround(S.polity[s], S.lon[s], S.lat[s], km);
      }
      if (S.kind[s] === 0 && tier === 0 && S.attTier[s] === 0) {
        let quiet = true;
        let sum2 = 0;
        let km = 0;
        for (const u of us) {
          sum2 += u.men;
          if (u.wounded >= 0.5) quiet = false;
          const v = UNIT_DEFS[UNIT_OF_CODE[u.k]].visionKm;
          if (v > km) km = v;
        }
        const m = S.men[s];
        if (quiet && !(m < sum2 - 0.5) && !(m > sum2 + 0.5)) {
          qMen[s] = m;
          qLen[s] = us.length;
          qVis[s] = km;
        }
      }
      // 4. Scouts worn down to nothing are gone.
      if (S.kind[s] === 2 && S.men[s] < 5) {
        if (!this.isPlayerDriven(s)) this.scoutStats.lost++;
        this.alertFor(s, "starving", "armyArrived", day, `${S.names[s]} se perderam`, "Longe demais das cidades, os batedores não voltaram.");
        this.kill(s);
      }
    }
  }

  /** unitsDay quiet cache per slot (never saved; NaN = do the full pass). */
  private quietMen = new Float64Array(MAX).fill(NaN);
  /** Harness only (never read by the sim, not saved): AI exploradores ordered, gone (any cause), back home. */
  readonly scoutStats = { ordered: 0, gone: 0, home: 0, lost: 0, legsLand: 0, legsTown: 0 };
  private quietLen = new Int32Array(MAX);
  private quietVis = new Float64Array(MAX);
  /** aiUnits scratch: over-limit realm → its host that sends a unit home. */
  private overPick = new Map<number, number>();

  private unitsMonth(day: number): void {
    const S = this.S;
    const b = this.bridge;
    if (!b) return;
    // Supply limit per realm = what its towns sustain; used = military units in its hosts.
    // Only realms whose limit is read this month: with soldier hosts (attrition), at war (aiUnits)
    // or the player (unit panel). Others keep no entry (supplyOf reads 0/0 for them).
    const cap = S.cap;
    cap.clear();
    const need = this.eMark;
    const dip = this.ctx.diplomacy;
    const player = dip.playerPolity;
    for (const s of S.order) {
      if (S.kind[s] !== 0) continue;
      const us = S.units.get(S.id[s]);
      if (!us) continue;
      let n = 0;
      for (const u of us) if (UNIT_DEFS[UNIT_OF_CODE[u.k]].military) n++;
      need[S.polity[s]] = 1;
      const c = cap.get(S.polity[s]);
      if (c) c[0] += n;
      else cap.set(S.polity[s], [n, 0]);
    }
    for (const p of b.polityList()) {
      if (p.died) continue;
      const id = p.id;
      if (!need[id] && id !== player && dip.warsOf(id) <= 0) continue;
      const sl = p.settlements;
      let lim = 0;
      for (let i = 0; i < sl.length; i++) {
        const st = sl[i];
        if (!st.alive || st.polity !== id) continue;
        lim += settlementSupply(st.pop, st.stage);
      }
      if (!lim) continue;
      const c = cap.get(id);
      if (c) c[1] += lim;
      else cap.set(id, [0, lim]);
    }
    for (const s of S.order) need[S.polity[s]] = 0;
    // Soldo: the monthly upkeep (econStep/closeBooks) is charged per man and scaled by the army budget.
    this.aiUnits(day);
    this.aiScouts(day);
  }

  /**
   * AI realms explore (GDD §6h.1): once a year (staggered) a tribe, chiefdom, kingdom or empire with
   * peoples it has not met within AI_SCOUT_REACH_KM of its capital orders an explorador there, up to
   * one party in the field (two for kingdoms and empires); it hunts those peoples on its own and
   * melts home when none is left. At most AI_SCOUTS_MAX AI parties in the world at once (perf: each
   * 150-350 km leg is a path search).
   */
  private aiScouts(day: number): void {
    const S = this.S;
    const b = this.bridge!;
    const player = this.ctx.diplomacy.playerPolity;
    const has = this.eMark;
    let live = 0;
    for (const s of S.order)
      if (S.kind[s] === 2) {
        if (has[S.polity[s]] < 255) has[S.polity[s]]++;
        if (S.polity[s] !== player) live++;
      }
    for (const q of S.builds)
      if (q.k === UNIT_CODE.explorador) {
        if (has[q.polity] < 255) has[q.polity]++;
        if (q.polity !== player) live++;
      }
    for (const p of b.polityList()) {
      const id = p.id;
      if (live >= AI_SCOUTS_MAX) break;
      if (p.died || id === player || (id * 7 + S.month) % 12 !== 0) continue;
      const stg = b.stageOf(id);
      if (stg !== "tribe" && stg !== "chiefdom" && stg !== "kingdom" && stg !== "empire") continue;
      if (has[id] >= (stg === "kingdom" || stg === "empire" ? 2 : 1)) continue;
      const capSid = b.capitalOf(id);
      if (!capSid || this.buildsAt(capSid) > 0) continue;
      const cap = b.raw(capSid);
      if (!cap || !this.scoutTarget(id, cap.lon, cap.lat, cap.lon, cap.lat, null, day)) continue;
      const r = this.econOf(id);
      const def = UNIT_DEFS.explorador;
      if (r.riqueza < def.riqueza * 3 || r.mao < def.mao * 2) continue;
      if (this.buildUnit(id, capSid, "explorador", day).ok) {
        this.scoutStats.ordered++;
        live++;
      }
    }
    for (const s of S.order) has[S.polity[s]] = 0;
    for (const q of S.builds) has[q.polity] = 0;
  }

  /** Realms with a hostile (REAL-mode) war this month: realWar[p] = 1 (aiUnits; cleared after use). */
  private realWar = new Uint8Array(65536);
  /** aiUnits scratch: military units per realm and role (line, missile, shock), id*3 + role. */
  private roleCount = new Uint16Array(65536 * 3);
  /** aiUnits scratch: critical towns of AI realms this month (polity, settlement id), flat pairs. */
  private critBuf: number[] = [];

  /** The AI's pick for a role: the best unit its Ideas unlock, at this town's stage, it can pay twice. */
  private aiRolePick(p: number, role: number, stage: number, mobile: boolean): UnitTypeId | null {
    const r = this.econOf(p);
    for (const k of AI_ROLE_UNITS[role]) {
      const def = UNIT_DEFS[k];
      if (stage < def.minStage || (mobile && !def.allowMobile) || !this.unlocked(p, k)) continue;
      if (r.riqueza < def.riqueza * 2 || r.mao < def.mao * 1.5) continue;
      return k;
    }
    return null;
  }

  /**
   * AI realms build units too (GDD §6c "a IA usa o mesmo sistema"; §6h.1 "Exército da IA"): in a REAL
   * war and under their supply limit, one unit a month in the capital, keeping a role mix (line 50 %,
   * missile 30 %, shock 20 %; the most lacking role first) with the best unit its Ideas unlock per
   * role. Abstract wars raise nothing. At peace a critical town (REVOLT_CRIT for 6+ months) with no
   * host recruits one cheap unit itself (budget permitting). Realms out of real wars send idle hosts
   * home when over the supply limit or the treasury bleeds. Staggered by polity id.
   */
  private aiUnits(day: number): void {
    const S = this.S;
    const b = this.bridge!;
    const dip = this.ctx.diplomacy;
    const player = dip.playerPolity;
    // Which realms fight a real war (hostile = at war in "real" mode): pairs among realms at war.
    const real = this.realWar;
    const warring: number[] = [];
    for (const p of b.polityList()) if (!p.died && dip.warsOf(p.id) > 0) warring.push(p.id);
    for (let i = 0; i < warring.length; i++)
      for (let j = i + 1; j < warring.length; j++)
        if (this.hostile(warring[i], warring[j])) {
          real[warring[i]] = 1;
          real[warring[j]] = 1;
        }
    // Units by role per realm (hosts + queued builds).
    const rc = this.roleCount;
    for (const s of S.order) {
      if (S.kind[s] !== 0 || !real[S.polity[s]]) continue;
      const us = S.units.get(S.id[s]);
      if (us) for (const u of us) if (AI_ROLE_OF[u.k] >= 0) rc[S.polity[s] * 3 + AI_ROLE_OF[u.k]]++;
    }
    for (const q of S.builds) if (real[q.polity] && AI_ROLE_OF[q.k] >= 0) rc[q.polity * 3 + AI_ROLE_OF[q.k]]++;
    for (const [p, c] of S.cap) {
      if (p === player || !real[p] || c[0] >= c[1]) continue;
      // A realm at real war with no host at all (no unit, none queued, no levy) musters at once, every
      // month, two units (a whole host): defenders were overrun before their first band (GDD §6h.1).
      const none = rc[p * 3] + rc[p * 3 + 1] + rc[p * 3 + 2] === 0 && !this.hasHost(p);
      if (!none && ((p + S.month) & 1) !== 0) continue;
      const capSid = b.capitalOf(p);
      if (!capSid || this.buildsAt(capSid) > 0) continue;
      const st = b.raw(capSid);
      if (!st || st.polity !== p) continue;
      for (let k = none ? 2 : 1; k > 0; k--) {
        // Most lacking role (count / share), shock only from a Cidade's stage up; fall back down the list.
        const n0 = rc[p * 3];
        const n1 = rc[p * 3 + 1];
        const n2 = rc[p * 3 + 2];
        const order = [0, 1, 2].sort((x, y) => [n0, n1, n2][x] / AI_ROLE_SHARE[x] - [n0, n1, n2][y] / AI_ROLE_SHARE[y] || x - y);
        let pick: UnitTypeId | null = null;
        for (const role of order) if ((pick = this.aiRolePick(p, role, st.stage, st.mobile))) break;
        if (!pick || !this.buildUnit(p, capSid, pick, day).ok) break;
        rc[p * 3 + AI_ROLE_OF[UNIT_CODE[pick]]]++;
      }
    }
    for (const s of S.order) {
      const p = S.polity[s];
      rc[p * 3] = rc[p * 3 + 1] = rc[p * 3 + 2] = 0;
    }
    for (const q of S.builds) rc[q.polity * 3] = rc[q.polity * 3 + 1] = rc[q.polity * 3 + 2] = 0;
    // Garrisons at peace: a critical town of an AI realm with no host of its own recruits one cheap
    // unit (two bands of Guerreiros below a Vila: a garrison counts from 100 men).
    const crit = this.critBuf;
    crit.length = 0;
    for (const p of b.polityList()) {
      if (p.died || p.id === player || real[p.id]) continue;
      for (const st of p.settlements)
        if (st.alive && !st.mobile && st.polity === p.id && st.lowMonths >= AI_GARRISON_MONTHS && 100 - st.loyalty >= REVOLT_CRIT) crit.push(p.id, st.id);
    }
    let last = 0;
    for (let i = 0; i < crit.length; i += 2) {
      const p = crit[i];
      const sid = crit[i + 1];
      if (p === last || ((p + S.month) & 1) !== 0) continue;
      const st = b.raw(sid);
      if (!st || this.buildsAt(sid) > 0) continue;
      // Guarded: a host of p stands there, or is marching / queued to march there (rising.ts aiGarrison).
      let guarded = false;
      for (const s of S.order) {
        if (S.polity[s] !== p || S.kind[s] !== 0) continue;
        const r = S.routes[s];
        if (kmBetween(S.lon[s], S.lat[s], st.lon, st.lat) <= GARRISON_KM || (r && kmBetween(wrapLon(r.destLon), r.destLat, st.lon, st.lat) <= GARRISON_KM)) {
          guarded = true;
          break;
        }
      }
      for (let q = 0; !guarded && q < S.queue.length; q++) {
        const o = S.queue[q].slot;
        if (S.polity[o] === p && S.kind[o] === 0 && kmBetween(S.queue[q].toLon, S.queue[q].toLat, st.lon, st.lat) <= GARRISON_KM) guarded = true;
      }
      if (guarded) continue;
      last = p; // one town per realm per month
      const r = this.econOf(p);
      const kind: UnitTypeId = st.stage < 2 ? "guerreiros" : "lanceiros";
      const def = UNIT_DEFS[kind];
      const n = st.stage < 2 ? 2 : 1;
      if (r.riqueza < def.riqueza * n * 3 || r.mao < def.mao * n * 2 || r.riquezaNet < def.upkeepMonth * n) continue;
      const c = S.cap.get(p);
      if (c && c[0] >= c[1]) continue;
      for (let k = 0; k < n; k++) if (this.buildUnit(p, sid, kind, day).ok) this.garrisonStats.ordered++;
    }
    // Over the supply limit: an idle host at home sends one unit back to the fields (keeps the
    // realm's hosts inside what its towns sustain instead of bleeding in red). A realm out of real
    // wars that is bleeding coins sends a whole idle host home (never a garrison standing at one of its
    // critical towns); over the limit only, it still sends one unit per month.
    // One pass over the hosts finds each such realm's first eligible host.
    // over bits: 1 over the supply limit, 2 bleeding (out of real wars), 4 has a critical town.
    const owner = this.ctx.field.owner;
    const over = this.eMark;
    let any = false;
    for (const [p, c] of S.cap) {
      if (p === player) continue;
      if (c[0] > c[1]) over[p] = 1;
      if (!real[p]) {
        const r = this.econOf(p);
        if (r.riquezaNet < 0 && r.riqueza < AI_DISBAND_RIQUEZA) over[p] |= 2;
      }
      if (over[p]) any = true;
    }
    if (any) {
      for (let i = 0; i < crit.length; i += 2) if (over[crit[i]]) over[crit[i]] |= 4;
      const pick = this.overPick;
      pick.clear();
      for (const s of S.order) {
        const p = S.polity[s];
        if (!over[p] || pick.has(p)) continue;
        if (S.kind[s] !== 0 || S.battle[s] || S.routes[s] || S.targetSettlement[s] || owner[S.cell[s]] !== p) continue;
        const us = S.units.get(S.id[s]);
        if (!us || (real[p] && us.length < 2)) continue;
        if (over[p] & 4 && this.atCritTown(p, s)) continue;
        pick.set(p, s);
      }
      for (const [p, c] of S.cap) {
        if (!over[p]) continue;
        const bleed = (over[p] & 2) !== 0;
        over[p] = 0;
        const s = pick.get(p);
        if (s === undefined) continue;
        const us = S.units.get(S.id[s])!;
        if (!bleed) {
          if (this.disbandUnit(p, us[us.length - 1].id, day).ok) c[0]--;
        } else {
          let m = 0;
          for (const u of us) if (UNIT_DEFS[UNIT_OF_CODE[u.k]].military) m++;
          if (this.disband(p, S.id[s], day).ok) {
            c[0] -= m;
            this.garrisonStats.disbanded++;
          }
        }
      }
    }
    for (let i = 0; i < warring.length; i++) real[warring[i]] = 0;
  }

  /** Realm p has a soldier host in the field (aiUnits). */
  private hasHost(p: number): boolean {
    const S = this.S;
    for (const s of S.order) if (S.polity[s] === p && S.kind[s] === 0) return true;
    return false;
  }

  /** Host slot s of realm p stands at one of p's critical towns (aiUnits disband guard). */
  private atCritTown(p: number, s: number): boolean {
    const S = this.S;
    const b = this.bridge!;
    const crit = this.critBuf;
    for (let i = 0; i < crit.length; i += 2) {
      if (crit[i] !== p) continue;
      const st = b.raw(crit[i + 1]);
      if (st && kmBetween(S.lon[s], S.lat[s], st.lon, st.lat) <= GARRISON_KM) return true;
    }
    return false;
  }

  /** Harness only (never read by the sim, not saved): AI garrison recruits ordered, idle hosts sent home. */
  readonly garrisonStats = { ordered: 0, disbanded: 0 };

  /**
   * AI move pre-check (tactics; GDD §6h.1): `polity` may march to (lon, lat) today — the border lets
   * it in and its realm is not warded off the site (the same checks `move` refuses with
   * closedBorder / cooldown). Pure.
   */
  aiMayMove(polity: number, lon: number, lat: number, day: number): boolean {
    if (!this.mayEnter(polity, lon, lat)) return false;
    return !this.S.wards.length || this.wardAt(polity, lon, lat, day) < 0 || this.ctx.field.owner[simCellOf(wrapLon(lon), lat)] === polity;
  }

  /**
   * AI reach pre-check (tactics/strategy; GDD §6h.1): (aLon, aLat) and (bLon, bLat) lie on the same
   * walkable land (landComp: the exploradores' connected land of the planner grid). A point on an
   * impassable cell (a coastal town, a host at the shore) takes the land of the nearest walkable cell
   * within 2 cells; a host out at sea (aboard) → true. Pure: static grid, never saved.
   */
  aiSameLand(aLon: number, aLat: number, bLon: number, bLat: number): boolean {
    const a = this.landNear(simCellOf(wrapLon(aLon), aLat));
    const b = this.landNear(simCellOf(wrapLon(bLon), bLat));
    return a === 0 || (b !== 0 && a === b);
  }

  /** Land component of `cell`, else of the first walkable cell in the 3×3 then 5×5 ring (0 = none). */
  private landNear(cell: number): number {
    const comp = this.landComp();
    if (comp[cell]) return comp[cell];
    const x = cell % SIM_W;
    const y = (cell - x) / SIM_W;
    for (let r = 1; r <= 2; r++)
      for (let dy = -r; dy <= r; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= SIM_H) continue;
        for (let dx = -r; dx <= r; dx++) {
          const c = comp[yy * SIM_W + ((x + dx + SIM_W) % SIM_W)];
          if (c) return c;
        }
      }
    return 0;
  }

  // ---- read side (view only) ----

  private unitsView(s: number): UnitInfo[] {
    const S = this.S;
    const us = S.units.get(S.id[s]);
    if (!us) return [];
    const coastal = S.kind[s] !== 0 || us.some((u) => u.k === UNIT_CODE.colono) ? this.coastalAt(S.cell[s]) : false;
    return us.map((u) => {
      const kind = UNIT_OF_CODE[u.k];
      const def = UNIT_DEFS[kind];
      const row: UnitInfo = { id: u.id, kind, domain: def.domain, label: def.label, men: Math.round(u.men), wounded: Math.round(u.wounded), maxMen: Math.round(u.maxMen), home: u.home, armyId: S.id[s] };
      if (kind === "colono") row.coastal = coastal;
      return row;
    });
  }

  private attritionView(s: number): AttritionInfo {
    const S = this.S;
    const why = S.attWhy[s];
    const cap = S.cap.get(S.polity[s]);
    return {
      tier: ATTRITION_TIERS[S.attTier[s]] ?? "green",
      reasons: ATTRITION_REASONS.filter((r) => (why & ATTRITION_REASON_BIT[r]) !== 0),
      supplyUsed: cap ? cap[0] : 0,
      supplyLimit: cap ? cap[1] : 0,
    };
  }

  /** Unit panel + city windows: queued builds of a realm. */
  unitBuilds(polity: number): UnitBuildInfo[] {
    const out: UnitBuildInfo[] = [];
    for (const q of this.S.builds) if (q.polity === polity) out.push({ settlementId: q.sid, kind: UNIT_OF_CODE[q.k], startDay: q.start, doneDay: q.done });
    return out;
  }

  /** Unit panel: every unit of a realm (flat list, host order). */
  unitList(polity: number): UnitInfo[] {
    const S = this.S;
    const out: UnitInfo[] = [];
    for (const s of S.order) if (S.polity[s] === polity) for (const u of this.unitsView(s)) out.push(u);
    return out;
  }

  // ===========================================================================================
  // M5 Passada B navy-core: the war services the fleets (./naval) call.
  // ===========================================================================================

  private makeNavy(): NavyEngine {
    const n = new NavyEngine(this.navyHost());
    n.S = this.S.navy;
    return n;
  }

  private navyHost(): NavyHost {
    const grid = () => this.ctx.world.grid;
    const seedOf = () => this.seed;
    return {
      get seed() {
        return seedOf();
      },
      coastKmAt: (lon, lat) => grid().coastKm[simCellOf(wrapLon(lon), lat)],
      isWater: (lon, lat) => grid().land[simCellOf(wrapLon(lon), lat)] < 128,
      hostile: (a, b) => this.hostile(a, b),
      atWar: (p) => this.ctx.diplomacy.warsOf(p) > 0,
      budgetTier: (p) => this.unitHooks.budgetTier(p, "navy"),
      budgetLevel: (p) => {
        const h = this.econHooks as { budgetLevel?(p: number, sector: string): number } | null;
        return h?.budgetLevel ? h.budgetLevel(p, "navy") : 0.6;
      },
      unitUnlocked: (p, kind) => this.unlocked(p, kind as UnitTypeId),
      spendRiqueza: (p, amount) => {
        const r = this.econOf(p);
        if (r.riqueza < amount) return false;
        r.riqueza -= amount;
        return true;
      },
      spendManpower: (p, sid, men) => {
        void sid;
        const r = this.econOf(p);
        if (r.mao < men) return false;
        r.mao -= men;
        return true;
      },
      book: (p, kind, amount) => this.unitHooks.book?.(p, kind, amount),
      town: (sid) => {
        const st = this.bridge?.raw(sid);
        return st ? { id: st.id, polity: st.polity, lon: st.lon, lat: st.lat, cell: st.cell, stage: st.stage, name: st.name } : null;
      },
      townsOf: (p) => (this.bridge ? this.bridge.settlementsOf(p) : []),
      townPos: (sid) => this.bridge?.raw(sid) ?? null,
      townObjsOf: (p) => (this.bridge ? this.bridge.settlementObjsOf(p) : []),
      townNear: (lon, lat, km, ok, among) => {
        // Perf (M5 B): `ok` is asked once per realm (it only reads the owner), then only the towns of
        // the realms that pass are measured (was: every settlement of the world). `among` narrows the
        // realms to a known list (the fleet's port partners).
        let best = 0;
        let bestKm = km;
        const b = this.bridge;
        if (!b) return 0;
        if (among) {
          for (const p of among) {
            if (!ok(p)) continue;
            for (const sid of b.settlementsOf(p)) {
              const st = b.raw(sid);
              if (!st || st.mobile || st.polity !== p) continue;
              if (Math.abs(st.lat - lat) > 1) continue;
              const d = kmBetween(lon, lat, st.lon, st.lat);
              if (d <= bestKm) {
                bestKm = d;
                best = st.id;
              }
            }
          }
          return best;
        }
        for (const p of b.polityList()) {
          if (!p.settlements.length || !ok(p.id)) continue;
          for (const st of p.settlements) {
            if (!st.alive || st.mobile || st.polity !== p.id) continue;
            if (Math.abs(st.lat - lat) > 1) continue;
            const d = kmBetween(lon, lat, st.lon, st.lat);
            if (d <= bestKm) {
              bestKm = d;
              best = st.id;
            }
          }
        }
        return best;
      },
      shortName: (p) => this.bridge?.shortName(p) ?? "",
      takeFromHost: (p, armyId, room, lon, lat, km) => this.navyTake(p, armyId, room, lon, lat, km),
      hostBoardable: (p, armyId, room) => {
        const s = this.slot(armyId);
        if (s < 0 || this.S.polity[s] !== p) return null;
        const us = this.S.units.get(armyId) ?? [];
        let board = 0;
        let all = 0;
        for (const u of us) {
          const m = u.men + u.wounded;
          all += m;
          if (board + m <= room) board += m;
        }
        return { board: Math.round(board), stay: Math.round(all - board) };
      },
      landHost: (p, c, lon, lat, day) => this.navyLand(p, c, lon, lat, day),
      mayLand: (p, lon, lat) => this.mayEnter(p, lon, lat),
      forHostsNear: (lon, lat, km, fn) => {
        const S = this.S;
        for (const s of S.order) if (S.kind[s] === 0 && Math.abs(S.lat[s] - lat) < 1 && kmBetween(lon, lat, S.lon[s], S.lat[s]) <= km) fn(S.polity[s], S.men[s]);
      },
      alert: (p, title, body, lon, lat, day) => {
        if (!p || p !== this.ctx.diplomacy.playerPolity) return;
        this.alerts.push({ kind: "armyArrived", category: "armyArrived", day, title, body, lon, lat, armyId: 0, battleId: 0, siegeId: 0 });
      },
      revealAround: (p, lon, lat, km) => this.unitHooks.revealAround(p, lon, lat, km),
    };
  }

  /** Embark whole units of a host (≤ room men) onto a fleet; the host shrinks or leaves the map. */
  private navyTake(polity: number, armyId: number, room: number, lon: number, lat: number, km: number): CargoRec | null {
    const S = this.S;
    const s = this.slot(armyId);
    if (s < 0 || S.polity[s] !== polity) return null;
    if (S.battle[s] || S.targetSettlement[s]) return null;
    if (kmBetween(lon, lat, S.lon[s], S.lat[s]) > km) return null;
    const us = S.units.get(armyId) ?? [];
    const go: UnitRec[] = [];
    const stay: UnitRec[] = [];
    let used = 0;
    for (const u of us) {
      const m = u.men + u.wounded;
      if (used + m <= room) {
        go.push(u);
        used += m;
      } else stay.push(u);
    }
    if (!go.length) return null;
    const c: CargoRec = { units: go, quality: S.quality[s], name: S.names[s], kind: S.kind[s] };
    if (!stay.length) {
      this.kill(s);
      return c;
    }
    let men = 0;
    let max = 0;
    for (const u of go) {
      men += u.men;
      max += u.maxMen;
    }
    S.units.set(armyId, stay);
    S.men[s] = Math.max(0, S.men[s] - men);
    S.menMax[s] = Math.max(S.men[s], S.menMax[s] - max);
    const k2 = this.kindOfUnits(stay);
    if (k2 !== S.kind[s]) S.kind[s] = k2;
    return c;
  }

  /** A host steps ashore from a fleet. */
  private navyLand(polity: number, c: CargoRec, lon: number, lat: number, day: number): boolean {
    const S = this.S;
    let men = 0;
    let max = 0;
    for (const u of c.units) {
      men += u.men;
      max += u.maxMen;
    }
    if (men < 1) return true; // nothing left to land
    const kind = this.kindOfUnits(c.units);
    const cell = simCellOf(wrapLon(lon), lat);
    const ord = kind === 0 ? this.nextOrdinal(polity) : 0;
    const home = c.units[0]?.home ?? 0;
    const t = this.spawn(kind, polity, men, cell, lon, lat, day, home, c.quality, c.name, ord);
    if (t < 0) return false;
    S.units.set(S.id[t], c.units);
    S.menMax[t] = Math.max(men, max);
    return true;
  }

  /** M5 Passada B: snapshot of every fleet. */
  fleetList(): import("./naval").FleetInfo[] {
    return this.navy.fleetList(this.lastDay);
  }

  /** Supply of a realm: [military units, limit]. */
  supplyOf(polity: number): { used: number; limit: number } {
    const c = this.S.cap.get(polity);
    return { used: c ? c[0] : 0, limit: c ? c[1] : 0 };
  }

  checksum(h0: number): number {
    const S = this.S;
    if (!S.active) return h0;
    let h = fnv(h0, S.nextArmyId);
    h = fnv(h, S.nextBattleId);
    h = fnv(h, Math.round(S.budget));
    for (const s of S.order) {
      h = fnv(h, S.id[s]);
      h = fnv(h, S.cell[s]);
      h = fnv(h, Math.round(S.men[s]));
      h = fnv(h, Math.round(S.morale[s] * 1000));
      h = fnv(h, Math.round(S.food[s]));
      h = fnv(h, S.posture[s]);
      h = fnv(h, S.flags[s] & ~0);
      h = fnv(h, Math.round(S.routeKm[s]));
      h = fnv(h, S.retreatUntil[s]);
      h = fnv(h, S.regroupUntil[s]);
    }
    h = fnv(h, S.clashes.length);
    h = fnv(h, S.wards.length);
    for (const b of S.battles) {
      h = fnv(h, b.id);
      h = fnv(h, b.days);
      h = fnv(h, Math.round(b.side[0].morale * 1000));
      h = fnv(h, Math.round(b.side[1].morale * 1000));
    }
    for (const r of S.econ.values()) h = foldEcon(h, r);
    h = fnv(h, S.focus.size);
    h = fnv(h, S.nextSiegeId);
    for (const sg of S.sieges) {
      h = fnv(h, sg.id);
      h = fnv(h, Math.round(sg.wallHp * 10));
      h = fnv(h, Math.round(sg.garrison));
      h = fnv(h, Math.round(sg.food));
    }
    h = fnv(h, S.occCount);
    h = fnv(h, S.ravaged.size);
    h = fnv(h, S.prodReady.size);
    // M3: supply cache + Rascunho events.
    if (S.supplyOk) for (const s of S.order) h = fnv(h, S.supplyOk[s] | (S.supplyAt![s] & 0xffff) << 1);
    h = fnv(h, S.rascEvents ?? 0);
    // M5 units.
    h = fnv(h, S.nextUnitId);
    h = fnv(h, S.builds.length);
    for (const s of S.order) {
      h = fnv(h, S.attTier[s] | (S.attWhy[s] << 2));
      const us = S.units.get(S.id[s]);
      if (us) for (const u of us) h = fnv(h, u.id * 31 + Math.round(u.men) * 7 + Math.round(u.wounded));
    }
    // M5 Passada B navy (folded only once a ship exists: older runs keep their checksums).
    if (S.navy.fleets.length || S.navy.builds.length || S.navy.nextShipId > 1) h = this.navy.checksum(h);
    return h >>> 0;
  }

  readonly codec: StateCodec = {
    version: 4,
    save: (w: StateWriter) => {
      this.S.pathCache = this.planner.cache;
      this.S.occ = this.occupation;
      GraphWriter.write(w, this.S);
    },
    load: (r: StateReader) => {
      const S = GraphReader.read(r) as WarState;
      if (!S.battleSites) S.battleSites = new Map();
      // Saves from before the round-2 retreat/regroup and per-camp tallies (same codec version).
      if (!S.regroupUntil) S.regroupUntil = new Int32Array(MAX);
      if (!S.commitDay) S.commitDay = new Int32Array(MAX).fill(-99999);
      // Clash records before the (realm, host) key ({a, b, …}) are dropped; wards came with them.
      if (!S.clashes || (S.clashes.length && (S.clashes[0] as { p?: number }).p === undefined)) S.clashes = [];
      if (!S.wards) S.wards = [];
      if (S.econCursor === undefined) S.econCursor = 0;
      for (const [k, v] of S.tally) if (Array.isArray(v)) S.tally.delete(k);
      // Saves from before M2a-2 (sieges, occupation, colonists, Prodígios).
      if (S.nextSiegeId === undefined) S.nextSiegeId = 1;
      if (!S.sieges) S.sieges = [];
      if (!S.siegeEnded) S.siegeEnded = [];
      if (!S.guardLon) S.guardLon = new Float64Array(MAX);
      if (!S.guardLat) S.guardLat = new Float64Array(MAX);
      if (!S.ravaged) S.ravaged = new Map();
      if (!S.prodReady) S.prodReady = new Map();
      // Saves from before M3 (supply cache, Rascunho events).
      if (!S.supplyOk) S.supplyOk = new Uint8Array(MAX);
      if (!S.supplyAt) S.supplyAt = new Int32Array(MAX).fill(-99999);
      if (S.rascEvents === undefined) S.rascEvents = 0;
      // Saves from before M5 (units, builds, attrition).
      if (!S.units) S.units = new Map();
      if (S.nextUnitId === undefined) S.nextUnitId = 1;
      if (!S.builds) S.builds = [];
      if (!S.attTier) S.attTier = new Uint8Array(MAX);
      if (!S.attWhy) S.attWhy = new Int32Array(MAX);
      if (!S.cap) S.cap = new Map();
      // Saves from before M5 Passada B (navy).
      if (!S.navy) S.navy = newNavyState();
      for (const f of S.navy.fleets) {
        if (f.fport === undefined) f.fport = 0;
        if (f.port === undefined) f.port = 0;
      }
      this.occupation.fill(0);
      this.occList = []; // derived list: rebuilt from the restored overlay on first use
      this.occListDirty = false;
      if (S.occ && S.occ.length === this.occupation.length) this.occupation.set(S.occ);
      S.occ = null;
      let n = 0;
      for (let c = 0; c < this.occupation.length; c++) if (this.occupation[c]) n++;
      S.occCount = n;
      this.S = S;
      this.navy.S = S.navy;
      this.planner.cache = S.pathCache;
      this.slotOf.clear();
      for (const s of S.order) this.slotOf.set(S.id[s], s);
      this.sentRev.fill(0);
      this.sentId.fill(0);
      this.sentName.fill("");
      this.alerts = [];
      this.seenDay = -999;
      this.seenKey = "";
      this.hUsedN = 0;
      this.hHead.fill(-1);
      this.rebuildHash();
      if (S.active) this.installHooks();
      else if (this.bridge) {
        this.bridge.setWarTerms(null);
        this.bridge.setCapFocus(null);
      }
    },
  };

  get occupationRev(): number {
    return this.S.occupationRev;
  }

  /** Harness/debug counters. */
  stats() {
    const S = this.S;
    let scouts = 0;
    for (const s of S.order) if (S.kind[s] === 2 && !this.isPlayerDriven(s)) scouts++;
    return { scouts, scoutOrdered: this.scoutStats.ordered, scoutGone: this.scoutStats.gone, scoutHome: this.scoutStats.home, scoutLost: this.scoutStats.lost, scoutLegsLand: this.scoutStats.legsLand, scoutLegsTown: this.scoutStats.legsTown, units: S.order.length, battles: S.battles.length, queue: S.queue.length, budget: S.budget, nodes: this.planner.nodes, edges: this.planner.edges, planWork: this.prof.planWork, cacheHits: this.planner.cacheHits };
  }
}
