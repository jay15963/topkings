/**
 * M2a "A Coroa — guerra e economia" contracts (docs/M2-SPEC.md §4). Owned by the architect/lead.
 * Pure types + small constant tables: no DOM, no three.js, no runtime side effects. Re-exported from
 * ./types (import from there). Same rules as M1 contracts: fields may be ADDED (optional first),
 * never renamed or removed during M2a. Erasable TS only (no enums/namespaces): the sim runs under
 * `node --experimental-strip-types` too.
 *
 * Units: lon/lat degrees, days = game days since 4000 a.S. day 0, km, people (men).
 * Values marked PROPOSED are architect defaults waiting for the user's OK (M2-SPEC "Decisões").
 */
import type { NoticeCategory } from "../core/types";
import type {
  ChronicleEvent,
  CultureId,
  InfluenceField,
  LineageId,
  PolityId,
  PolityStage,
  SettlementId,
  SettlementStage,
  SimWorldApi,
  SocietyApi,
  TerrainClass,
  TransferFx,
} from "./types";

// ---------------------------------------------------------------------------------------------
// Ids
// ---------------------------------------------------------------------------------------------

/** Armies AND colonist columns share one id space: 1.., never reused in a run; 0 = none. */
export type ArmyId = number;
export type BattleId = number;
export type SiegeId = number;
export type WarId = number;
export type PeaceOfferId = number;

// ---------------------------------------------------------------------------------------------
// Military constants (GDD §7). PROPOSED values are marked.
// ---------------------------------------------------------------------------------------------

/** GDD §7 "limite de exércitos (2 + 1 por era)": the prototype has one era (Lume) → 3. Per stage (PROPOSED). */
export const MAX_ARMIES_BY_STAGE: Record<PolityStage, number> = { band: 0, tribe: 1, chiefdom: 2, kingdom: 3, empire: 3 };
/** Colonist columns alive at once per realm (PROPOSED). */
export const MAX_COLONISTS_PER_REALM = 1;
/** Hard world cap of units alive (perf guard; AI stops raising past it). */
export const MAX_UNITS_WORLD = 256;
/** Concurrent wars in the whole world (perf guard; AI does not declare past it). PROPOSED. */
export const MAX_WARS_WORLD = 24;

/** GDD §7 "Marcha: 15 km/dia (Aurora) → 25 km/dia": linear ramp by date (no Ideas until M3). PROPOSED. */
export const MARCH_KM_DAY_START = 15;
export const MARCH_KM_DAY_END = 25;
/** The ramp reaches MARCH_KM_DAY_END at this a.S. year (PROPOSED). */
export const MARCH_RAMP_END_YEAR_AS = 1000;
/** Base march speed (km/day on cost-10 ground) at a given a.S. year. Pure (+ − × ÷ only). */
export function marchKmPerDay(yearAS: number): number {
  const t = (4000 - yearAS) / (4000 - MARCH_RAMP_END_YEAR_AS);
  const k = t <= 0 ? 0 : t >= 1 ? 1 : t;
  return MARCH_KM_DAY_START + (MARCH_KM_DAY_END - MARCH_KM_DAY_START) * k;
}

/** GDD §7 "Zona de controle 20 km + 5 km/10k homens (máx. 60)". */
export const ZOC_BASE_KM = 20;
export const ZOC_KM_PER_10K = 5;
export const ZOC_MAX_KM = 60;
export function zocKm(men: number): number {
  const z = ZOC_BASE_KM + (ZOC_KM_PER_10K * men) / 10000;
  return z > ZOC_MAX_KM ? ZOC_MAX_KM : z;
}

/** GDD §7 "Embarque na costa (2 dias, defesa ×0,5); mar aberto exige Ideia": coastal sea only in M2. */
export const EMBARK_DAYS = 2;
export const EMBARKED_DEFENSE = 0.5;
/** Sea cells farther than this from the coast are open sea (forbidden until Ideas, M3). PROPOSED. */
export const COASTAL_SEA_MAX_KM = 80;
/** Crossing a large river (rank ≥ RIVER_FORD_RANK) outside a ford costs extra days (amber segment). PROPOSED. */
export const RIVER_FORD_RANK = 8;
export const RIVER_CROSS_DAYS = 2;

/** GDD §7 "30 dias de comida, depois forragem". */
export const ARMY_FOOD_DAYS = 30;
/** Losses per day once food is gone and the land gives no forage (simple attrition; real supply is M3). PROPOSED. */
export const STARVING_LOSS_PER_DAY = 0.01;

/** GDD §7 "Bolha de batalha (1–6 dias de jogo, reforços entram)". */
export const BATTLE_MAX_DAYS = 6;
/** Bubble radius = this × the larger ZOC of the founding armies; armies inside join as reinforcements. */
export const BATTLE_BUBBLE_ZOC = 1.5;
/** HPA* cluster size in sim cells (GDD §7 "clusters 32×32"). */
export const HPA_CLUSTER = 32;

/**
 * Route planning is budgeted by WORK, not by count (docs/M2-SPEC.md §2.4, §2.12). AI plans spend from
 * a per-day budget (unused budget carries over up to PLAN_BUDGET_CARRY); a plan that does not fit waits
 * in the queue (FIFO by request day, then army id). Player plans never wait: they are measured
 * (SimProfile.war) but not charged. Work = A* node expansions incl. refinement — a deterministic count,
 * never wall time, so the queue order never depends on the machine (≈ PLAN_WORK_PER_MS per desktop ms).
 */
export const PLAN_WORK_PER_MS = 4000;
/** ≈ 0.375 ms/day mean of AI planning (M2a-1 decision: 120 starved the queue; one AI plan ≈ 2700 units). */
export const PLAN_BUDGET_PER_DAY = 1500;
/** Budget can accumulate up to ≈ 3 ms (one full uncached cross-continent plan). */
export const PLAN_BUDGET_CARRY = 12000;
/** An AI army is re-planned at most once per this many days (Seguir re-plans from its cached corridor). */
export const AI_REPLAN_MIN_DAYS = 4;

/**
 * War LOD (docs/M2-SPEC.md §2.14, PROPOSED Decision 2): a war is "real" (armies, battles, sieges,
 * occupation) when the player's realm is a belligerent or a belligerent's capital is within
 * WAR_LOD_DAYS of march of the player's territory at declaration; otherwise "abstract" (resolved like
 * M1 conquest(), same Chronicle events). The mode is fixed at declaration, except abstract → real when
 * the player's realm joins it. No dynasty (spectator) = every war abstract = M1 history bit-identical.
 */
export type WarMode = "real" | "abstract";
export const WAR_LOD_DAYS = 45;

/** AI war intents are kept at least this long before declareWar (M2b Profecia reveals ≥ 1 year ahead). */
export const AI_WAR_INTENT_MIN_DAYS = 365;

/** Recruits a realm can raise: share of its population (PROPOSED). */
export const MANPOWER_SHARE = 0.08;
/** Months for an empty manpower pool to refill (PROPOSED). */
export const MANPOWER_REFILL_MONTHS = 60;
/** Smallest army that can be raised / smallest colonist column. */
export const MIN_ARMY_MEN = 500;
export const COLONIST_MEN = 1000;

/** Unit orders cost (PROPOSED; sim-war tunes and reports). Riqueza in abstract coins, Autoridade in points 0..100. */
export const ORDER_COST = {
  /** Riqueza per 1000 men raised. */
  raisePer1000: 10,
  /** Riqueza upkeep per 1000 men per month. */
  upkeepPer1000Month: 2,
  raiseAutoridade: 5,
  declareWarAutoridade: 25,
  colonistsAutoridade: 10,
  colonistsRiqueza: 50,
  /** Prodígios (GDD §8: "custam Lume + Fé"; Fé is M3, so Lume only in M2a). */
  tormentaLume: 20,
  tremorLume: 30,
  prodigyCooldownDays: 180,
} as const;

// ---------------------------------------------------------------------------------------------
// Units
// ---------------------------------------------------------------------------------------------

/** "army" = soldiers; "colonists" = a column that founds an aldeia where it stops (GDD §0 M2 "colonos"). */
export type UnitKind = "army" | "colonists" | "scout";

/** GDD §7 "Posturas: Marcha, Defender, Guardar área, Saquear, Seguir". */
export type Posture = "marcha" | "defender" | "guardar" | "saquear" | "seguir";
export const POSTURES: readonly Posture[] = ["marcha", "defender", "guardar", "saquear", "seguir"];
export const POSTURE_LABEL: Record<Posture, string> = {
  marcha: "Marcha",
  defender: "Defender",
  guardar: "Guardar área",
  saquear: "Saquear",
  seguir: "Seguir",
};

/** ArmyInfo.flags bits. */
export const ARMY_FLAG = {
  moving: 1,
  inBattle: 2,
  besieging: 4,
  embarked: 8,
  /** Routed / retreating after a lost battle (cannot be ordered until it reaches its refuge). */
  retreating: 16,
  /** Anti-APM "delegação a generais": the war AI drives this army with the same orders (player only). */
  delegated: 32,
  /** Food exhausted and no forage: attrition. */
  starving: 64,
  /** Inside a hostile army's zone of control (cannot march through; GDD §7). */
  inEnemyZoc: 128,
  /**
   * Within 2× ZOC of a hostile army (sim state, folded in the checksum). The main thread lowers the clock
   * lead (MAX_LEAD_DAYS_CONTACT) while any player army carries it, so contact never lands far behind.
   */
  nearHostile: 256,
  /** Exploradores on their own (user request 2026-12-04): on arrival they pick the next unknown land. */
  exploring: 512,
} as const;

/** One unit as sent in snapshots (structured clone, ≤ MAX_UNITS_WORLD entries, sorted by id). */
export interface ArmyInfo {
  id: ArmyId;
  kind: UnitKind;
  polityId: PolityId;
  lineageId: LineageId;
  /** pt-BR name: "Hoste de Toruma", "Segunda Hoste de Vessa", "Colonos de Karum". */
  name: string;
  lon: number;
  lat: number;
  /** Heading of the march, degrees (0 = north, 90 = east). */
  headingDeg: number;
  men: number;
  /** Men when raised (+ reinforcements): the strength plate shows men / menMax. */
  menMax: number;
  /** 0..1. */
  morale: number;
  /** 0.5..2: training/stage/Lume multiplier (no unit types before Ideas, M3). */
  quality: number;
  /** Days of food carried (0..ARMY_FOOD_DAYS). */
  foodDays: number;
  posture: Posture;
  /** Seguir target (0 = none). */
  targetArmyId: ArmyId;
  /** Siege / colonize target (0 = none). */
  targetSettlementId: SettlementId;
  /** ARMY_FLAG bits. */
  flags: number;
  zocKm: number;
  /** Current destination (NaN = none) and ETA in days (−1 = not moving). */
  destLon: number;
  destLat: number;
  etaDays: number;
  /** Route revision: when it changes, the new route comes in SimSnapshot.armyRoutes. 0 = no route. */
  routeRev: number;
  /** km already covered along the current route (render extrapolates with speedKmDay between snapshots). */
  routeKm: number;
  /** Current speed, km/day (terrain-adjusted; 0 when halted). */
  speedKmDay: number;
  battleId: BattleId;
  siegeId: SiegeId;
  raisedDay: number;
  /** Settlement it was raised in (disbanded men return there). */
  homeSettlementId: SettlementId;
  /**
   * VIEW ONLY: visible to the player's (else followed) lineage — inside its explored mask and within
   * 300 km of its territory/units. Set on this copy at snapshot build (sim-war's `armies(viewer)`), never
   * stored in the worker's SoA and never folded into any checksum.
   */
  seen: boolean;
  /**
   * M3 supply (view only, from the last cached evaluation): "home" on its own realm's land,
   * "supplied" abroad within reach of a friendly settlement / occupied land, "cut" out of supply.
   */
  supply?: ArmySupply;
  /** M3 season where the host stands today. */
  season?: ArmySeason;
  /** M3 expected share of men lost per day out here (season + cut supply + bare pass + hunger), e.g. 0.0035. */
  attritionDay?: number;
  /** M5 sim-units: the units of this host (land; sea in Passada B). */
  units?: import("./war/units").UnitInfo[];
  /** M5 sim-units: attrition bar (worst of supply and army budget) with reasons. */
  attrition?: import("./war/units").AttritionInfo;
  /** M5 sim-units: colono column standing on a coast (village would reach the sea). */
  coastal?: boolean;
  /**
   * VIEW ONLY (player's hosts carrying a colono): the 7 area potentials 0..1 (AREA_POTENTIAL order)
   * the village founded here would get ("Terra ao redor" preview). Set at snapshot build, never stored.
   */
  areaHere?: number[];
  /**
   * VIEW ONLY (player's hosts carrying a colono), GDD §6f: may a town be founded exactly where the
   * host stands? `text` is the pt-BR refusal ("" when ok); `nearId` the town closer than 100 km.
   * Set at snapshot build (cached per position), never stored. Full preview: SimQuery foundPreview.
   */
  foundHere?: { ok: boolean; reason: import("./society/territory").FoundRefusal | null; text: string; nearId: number; nearName: string; nearKm: number };
}

export type ArmySupply = "home" | "supplied" | "cut";
export type ArmySeason = "none" | "winter" | "harshWinter" | "monsoon";

/** Route segment kinds (GDD §7 preview: "atrito vermelho, embarque azul, travessia de rio âmbar"). */
export type RouteSegmentKind = "march" | "attrition" | "embark" | "sea" | "ford" | "enemyZoc";
export interface RouteSegment {
  /** km from the start of the route. */
  fromKm: number;
  toKm: number;
  kind: RouteSegmentKind;
}

/**
 * A route as the sim plans it: HPA* over the cost grid, then string-pulled waypoints (render draws a
 * Catmull-Rom spline through them). lon UNWRAPPED along the path (never jumps at ±180).
 */
export interface RoutePlan {
  ok: boolean;
  /** pt-BR reason when !ok ("Mar aberto exige navegação", "Sem caminho por terra"). */
  reason?: string;
  /** Waypoints [lon, lat], first = the unit's position, last = the destination. ≤ 64 points. */
  points: [number, number][];
  /** km of each waypoint from the start (same length as points). */
  pointKm: number[];
  segments: RouteSegment[];
  totalKm: number;
  etaDays: number;
  /** Absolute game day of arrival if it left now. */
  arriveDay: number;
}

/** A unit's committed route (delta: sent when ArmyInfo.routeRev changes; render keeps a cache by armyId). */
export interface ArmyRoute {
  armyId: ArmyId;
  rev: number;
  plan: RoutePlan;
}

// ---------------------------------------------------------------------------------------------
// Battles and sieges (GDD §7)
// ---------------------------------------------------------------------------------------------

/** Prodígios usable from the battle/siege card (GDD §7/§8). */
export type ProdigyKind = "tormenta" | "tremor";
export const PRODIGY_LABEL: Record<ProdigyKind, string> = { tormenta: "Tormenta", tremor: "Tremor" };

export interface BattleSide {
  polityIds: PolityId[];
  armyIds: ArmyId[];
  /** Men fighting now (reserves excluded). */
  men: number;
  menStart: number;
  /** Men held back until "Comprometer reservas" (or the AI commits). */
  reserves: number;
  /** 0..1 (breaks below ~0.3). */
  morale: number;
  losses: number;
  committed: boolean;
  retreating: boolean;
  /** Prodígio used by this side, if any. */
  prodigy: ProdigyKind | null;
}

/** One simulated battle day (the card animates them as the 3 acts). */
export interface BattleDay {
  day: number;
  /** [attacker, defender]. */
  men: [number, number];
  losses: [number, number];
  morale: [number, number];
}

export type BattleState = "fighting" | "ended";
export type BattleOutcome = "none" | "attacker" | "defender" | "draw";

export interface BattleInfo {
  id: BattleId;
  /** "Batalha do Vau Cinzento" (procedural, from the place; becomes a landmark). */
  name: string;
  warId: WarId;
  lon: number;
  lat: number;
  radiusKm: number;
  startDay: number;
  /** Days fought so far (1..BATTLE_MAX_DAYS). */
  days: number;
  /** Card act 1 (opening: day 1) · 2 (clash: days 2–3, decisions open) · 3 (outcome: day ≥ 4 or a break). */
  act: 1 | 2 | 3;
  terrain: TerrainClass;
  /** Attackers cross a river (defence bonus). */
  river: boolean;
  attacker: BattleSide;
  defender: BattleSide;
  state: BattleState;
  outcome: BattleOutcome;
  log: BattleDay[];
}

export type SiegeState = "investing" | "starving" | "breached" | "fallen" | "lifted";

export interface SiegeInfo {
  id: SiegeId;
  warId: WarId;
  settlementId: SettlementId;
  settlementName: string;
  lon: number;
  lat: number;
  stage: SettlementStage;
  besiegerPolity: PolityId;
  defenderPolity: PolityId;
  armyIds: ArmyId[];
  startDay: number;
  /** Wall HP (0 = breached). */
  wallHp: number;
  wallHpMax: number;
  garrison: number;
  garrisonMax: number;
  /** Days of food left inside (fome). */
  foodDays: number;
  state: SiegeState;
  /** 0..1 toward the fall (render: tent ring tightening). */
  progress: number;
  /** Prodígio cast on this siege (render-armies: Tremor ripple/cracks over the town). Optional, additive. */
  prodigy?: ProdigyKind | null;
}

/**
 * Player-facing military moments that are not Chronicle entries (one-shot, snapshot `alerts`): they
 * become notices through the Leis do Tempo and may be breakpoints. Only for the player's units/realm.
 */
export type WarAlertKind = "battleStarted" | "armyArrived" | "siegeStarted" | "besieged" | "starving" | "colonistsArrived";
export interface WarAlert {
  kind: WarAlertKind;
  /** Leis do Tempo category: battle (Pausar + card), siege, armyArrived (Frear)… */
  category: NoticeCategory;
  day: number;
  /** pt-BR notice title ("A Hoste de Toruma trava batalha"). */
  title: string;
  body: string;
  lon: number;
  lat: number;
  armyId: ArmyId;
  battleId: BattleId;
  siegeId: SiegeId;
}

// ---------------------------------------------------------------------------------------------
// Wars and peace (GDD §2 Leis do Tempo, §7)
// ---------------------------------------------------------------------------------------------

/** Peace terms (PROPOSED): white = status quo; cede = every occupied settlement/cell goes to its occupier. */
export type PeaceTerms = "white" | "cede";
export const PEACE_TERMS_LABEL: Record<PeaceTerms, string> = { white: "Paz branca", cede: "Ceder o ocupado" };

export interface WarInfo {
  id: WarId;
  /** "Guerra de Toruma contra Vessa". */
  name: string;
  attackers: PolityId[];
  defenders: PolityId[];
  startDay: number;
  /** −100..100, positive = attackers winning (occupied population + battles). */
  score: number;
  /** 0..1 war weariness [attackers, defenders]. */
  weariness: [number, number];
  battles: number;
  /** Population occupied by each side [by attackers, by defenders]. */
  occupiedPop: [number, number];
  /** War LOD (§2.14): "abstract" wars have no units, battles, sieges or occupation. */
  mode: WarMode;
  /** GDD §6f: a Guerra de Independência of a rising (rebels attack, the crown defends). */
  rising?: { rebelId: PolityId; parentId: PolityId };
}

export interface PeaceOffer {
  id: PeaceOfferId;
  warId: WarId;
  from: PolityId;
  to: PolityId;
  terms: PeaceTerms;
  day: number;
  /** The offer lapses after this day. */
  expiresDay: number;
}

// ---------------------------------------------------------------------------------------------
// Economy (GDD §6: Comida, Riqueza, Mão de obra, Autoridade + Lume)
// ---------------------------------------------------------------------------------------------

/** GDD §6 "Um foco por cidade (Crescer/Construir/Recrutar)". */
export type SettlementFocus = "crescer" | "construir" | "recrutar";
export const FOCUS_LABEL: Record<SettlementFocus, string> = { crescer: "Crescer", construir: "Construir", recrutar: "Recrutar" };

/** A realm's economy (every polity has one; snapshots carry the player's, queries any). Monthly. */
export interface RealmEconomy {
  polityId: PolityId;
  /** Round 3 (§12 option b): realms whose nearest settlement is within warReachDays of march (player realm only). */
  marchNeighbours?: { polityId: PolityId; days: number }[];
  warReachDays?: number;
  /** Coins. */
  riqueza: number;
  /** Net per month (income − upkeep). */
  riquezaNet: number;
  /** Σ local food surplus of the settlements (people-months; < 0 = hunger). "Grão" in the TopBar. */
  comida: number;
  maoDeObra: number;
  maoDeObraMax: number;
  /** Capital político 0..100 (TopBar shows %). */
  autoridade: number;
  autoridadeNet: number;
  /** Lume stock / yearly income (mirrors PolityInfo). */
  lume: number;
  lumeIncome: number;
  /** Monthly army upkeep (coins). */
  upkeep: number;
  armies: number;
  armyLimit: number;
  colonists: number;
  /** 0..1 aggregated war weariness. */
  weariness: number;
  /** Day the next prodigy is available (0 = now). */
  prodigyReadyDay: number;
  /**
   * City focus chosen per settlement (GDD §6), only the ones set away from the default; lets the realm
   * card show the focus after a reload. Optional until sim-war fills it.
   */
  focus?: { settlementId: SettlementId; focus: SettlementFocus }[];
}

// ---------------------------------------------------------------------------------------------
// The Dynasty (GDD §5)
// ---------------------------------------------------------------------------------------------

export interface RulerInfo {
  /** "Ithra Venn". */
  name: string;
  /** 1, 2, 3… (shown as "Ithra II"). */
  ordinal: number;
  /** Optional pt-BR epithet earned ("a Construtora"). */
  epithet: string;
  bornDay: number;
  reignDay: number;
}

export type DynastyStatus = "choosing" | "ruling" | "exile" | "extinct";

export interface DynastyInfo {
  lineageId: LineageId;
  /** M3: houses married to the player's realm. */
  marriages?: { polityId: PolityId; name: string; sinceDay: number }[];
  /** M3: the league the player's realm belongs to. */
  federation?: { id: number; name: string; members: PolityId[]; threatId: PolityId; threatName: string } | null;
  /** M3: the realm has colonies far enough to free (grantIndependence is valid). */
  canGrantIndependence?: boolean;
  /** Round 3: march-neighbours of the dynasty's realm (same shape as RealmEconomy.marchNeighbours). */
  marchNeighbours?: { polityId: PolityId; days: number }[];
  /** The realm the player governs now (0 while choosing/extinct). */
  polityId: PolityId;
  /** "Casa Vessar" (empty while choosing). */
  houseName: string;
  /** Candidates shown by the "Nasce um povo" ceremony (only while status = "choosing"). */
  houseCandidates: string[];
  foundedDay: number;
  ruler: RulerInfo | null;
  heirName: string;
  /** Rulers so far (including the current one). */
  rulers: number;
  status: DynastyStatus;
  /**
   * "Seguir o herdeiro?" (GDD §5): the daughter realms the player may follow after a split (empty /
   * absent = no decision open). The offer lapses after `heirUntil` (game day; default: stay).
   */
  heirChoices?: PolityId[];
  heirUntil?: number;
  /** M2a-3 "Delegar o reino": the AI runs the realm (toggle via the `delegateRealm` order). */
  realmDelegated?: boolean;
  /** M2b Rei-Nume (GDD §8): the realm's rulers are proclaimed divine (`proclaimDivine`). Additive (ui-audio). */
  divine?: boolean;
  /**
   * M2b Mandato crisis (M2-SPEC §13.2): the new heir lacks the Mandato. Open until `until` (game day);
   * `seeking` once "Buscar o Mandato" was chosen (the ruler's army must reach the Nascente). Additive (ui-audio).
   */
  mandateCrisis?: { until: number; seeking: boolean; numeName: string; nascenteLon: number; nascenteLat: number } | null;
  /** M2b Juramento do Silêncio (Year-0 sequence), once sworn. Additive (ui-audio). */
  oath?: OathChoice | null;
}

/** M2b Juramento do Silêncio (M2-SPEC §13.6): Lembrar / Aceitar / Amaldiçoar. */
export type OathChoice = "lembrar" | "aceitar" | "amaldicoar";

// ---------------------------------------------------------------------------------------------
// Orders (main → worker AND war AI): ONE vocabulary (GDD §0 "IA de guerra com as mesmas ordens")
// ---------------------------------------------------------------------------------------------

/**
 * Every order names the acting polity (`polityId`): the player may only act for the dynasty's realm;
 * the AI for its own. Validation is identical for both. Orders are applied on a day boundary (before
 * the next simulated day) and recorded (OrderRecord) so a replay is deterministic.
 */
export type Order =
  // ---- dynasty (GDD §5) ----
  /** The chosen band's lineage becomes the player's dynasty (onboarding "Escolha seu povo"). */
  | { kind: "foundDynasty"; polityId: PolityId }
  /** Pick one of DynastyInfo.houseCandidates (ceremony "Nasce um povo"). */
  | { kind: "nameHouse"; polityId: PolityId; index: number }
  /** M5 Passada B "Criar civilização": the player's custom identity, applied at the ceremony (polityId ignored: the dynasty's realm). */
  | { kind: "customCiv"; polityId: PolityId; civ: CustomCivSpec }
  /** The realm split / fell: follow the heir into another polity of the lineage (GDD §5 "segue o herdeiro"). */
  | { kind: "followHeir"; polityId: PolityId; toPolityId: PolityId }
  // ---- band (GDD §2 layout "Mover|Acampar|OK" for the camp before there is an army) ----
  | { kind: "moveCamp"; polityId: PolityId; settlementId: SettlementId; toLon: number; toLat: number }
  // ---- units ----
  | { kind: "raiseArmy"; polityId: PolityId; settlementId: SettlementId; men: number }
  | { kind: "sendColonists"; polityId: PolityId; settlementId: SettlementId; toLon: number; toLat: number }
  | { kind: "disband"; polityId: PolityId; armyId: ArmyId }
  | { kind: "move"; polityId: PolityId; armyId: ArmyId; toLon: number; toLat: number }
  | { kind: "stop"; polityId: PolityId; armyId: ArmyId }
  | { kind: "setPosture"; polityId: PolityId; armyId: ArmyId; posture: Posture; targetArmyId?: ArmyId }
  | { kind: "setDelegated"; polityId: PolityId; armyId: ArmyId; delegated: boolean }
  | { kind: "setExploring"; polityId: PolityId; armyId: ArmyId; on: boolean }
  | { kind: "merge"; polityId: PolityId; armyId: ArmyId; intoArmyId: ArmyId }
  // ---- battles / sieges ----
  | { kind: "siege"; polityId: PolityId; armyId: ArmyId; settlementId: SettlementId }
  | { kind: "assault"; polityId: PolityId; siegeId: SiegeId }
  | { kind: "liftSiege"; polityId: PolityId; siegeId: SiegeId }
  | { kind: "commitReserves"; polityId: PolityId; battleId: BattleId }
  | { kind: "retreat"; polityId: PolityId; battleId: BattleId }
  | { kind: "prodigy"; polityId: PolityId; prodigy: ProdigyKind; battleId?: BattleId; siegeId?: SiegeId }
  // ---- diplomacy ----
  | { kind: "declareWar"; polityId: PolityId; targetId: PolityId }
  | { kind: "offerPeace"; polityId: PolityId; warId: WarId; terms: PeaceTerms }
  | { kind: "answerPeace"; polityId: PolityId; offerId: PeaceOfferId; accept: boolean }
  // ---- economy ----
  | { kind: "setFocus"; polityId: PolityId; settlementId: SettlementId; focus: SettlementFocus }
  /** GDD §6f Alívio de imposto: the town pays RELIEF_TAX_MUL of its head/production taxes and its revolt drops. */
  | { kind: "setTaxRelief"; polityId: PolityId; settlementId: SettlementId; on: boolean }
  // ---- M2a-3 "Delegar o reino": the war AI runs the whole realm (strategy, hosts, letters) while the player watches ----
  | { kind: "delegateRealm"; polityId: PolityId; delegated: boolean }
  // ---- M2b "o Lume" (sim-lume, src/game/sim/lume; same shapes as lume/types.ts LumeOrder) ----
  /** Profecia: 40 Lume, once per 5 years; result arrives as a "vision" (snapshot.lume.visions + notice). */
  | { kind: "prophecy"; polityId: PolityId }
  /** Caçar a Rascunho: the army must be idle within 80 km of it. Instant roll; losses on the army. */
  | { kind: "hunt"; polityId: PolityId; armyId: ArmyId; rascunhoId: number }
  /** Domar a Rascunho: 40 Lume, same reach; Lobos/Colosso become a unique unit, others the Ermo's guardian. */
  | { kind: "tame"; polityId: PolityId; armyId: ArmyId; rascunhoId: number }
  /** Relicário in a cidade (stage ≥ 3): 200 Riqueza + 30 Lume. */
  | { kind: "buildReliquary"; polityId: PolityId; settlementId: SettlementId }
  /** Move Lume from the realm's stock into a Relicário (cap 100). */
  | { kind: "storeLume"; polityId: PolityId; settlementId: SettlementId; amount: number }
  /** Attach a living hero of the realm to one of its armies. */
  | { kind: "assignHero"; polityId: PolityId; heroId: number; armyId: ArmyId }
  // ---- M2b crown (sim-crown; additive, ui-audio): Rei-Nume, Mandato crisis, Juramento do Silêncio ----
  /** Rei-Nume: needs a Nume, legitimacy ≥ 60, Lume 50 + Autoridade 40. */
  | { kind: "proclaimDivine"; polityId: PolityId }
  /** Mandato crisis "Buscar o Mandato": Lume 30; the ruler's army must reach the Nume's Nascente within 1 year. */
  | { kind: "seekMandate"; polityId: PolityId }
  /** Mandato crisis "Renunciar à divindade". */
  | { kind: "renounceDivine"; polityId: PolityId }
  /** Juramento do Silêncio (Year-0 sequence, before the Legado). */
  | { kind: "swearOath"; polityId: PolityId; oath: OathChoice }
  // ---- M3 "Profundidade" (sim-crown, crown/realm.ts) ----
  /** Propose a marriage between houses (answered at once; married realms cannot war on each other). */
  | { kind: "proposeMarriage"; polityId: PolityId; targetId: PolityId }
  /** Gather the small realms of your culture within 1500 km of `threatId` (>= 2.5x your people) into a league. */
  | { kind: "formFederation"; polityId: PolityId; threatId: PolityId }
  /** Grant freedom to the realm's distant colonies (>= 1600 km from the capital): a new realm + 20-year truce. */
  | { kind: "grantIndependence"; polityId: PolityId }
  /** Answer an AI realm's letter (snapshot `proposals`: marriage / federation). */
  | { kind: "answerProposal"; polityId: PolityId; proposalId: number; accept: boolean }
  /** Answer a pretender's ultimatum (snapshot `civilWar`): fight now or cede the far provinces. */
  | { kind: "civilWar"; polityId: PolityId; civilWarId: number; choice: "fight" | "concede" }
  // ---- M4 "O Mercado" (econ-integration routes these to economy/index.ts; shapes in economy/types.ts) ----
  | import("./economy/types").EconOrder
  // ---- M5 sim-units (war/units.ts) ----
  | import("./war/units").UnitOrder
  // ---- M5 sim-research (ideas/research.ts; routed to ideas.applyOrder) ----
  | import("./ideas/research").ResearchOrder
  // ---- M5 sim-diplo (crown/relations.ts: relations, treaties, alliances, decision events) ----
  | import("./crown/relations").DiploOrder;

export type OrderKind = Order["kind"];

/** Player orders travel wrapped with a client sequence number (echoed in the OrderResult). */
export interface OrderEnvelope {
  /** Monotonic per SimClient (1, 2, …). */
  seq: number;
  order: Order;
}

/** What the replay log stores: the order applied right BEFORE simulating day `beforeDay`. */
export interface OrderRecord {
  beforeDay: number;
  seq: number;
  order: Order;
}

export type OrderRejectReason =
  | "notImplemented"
  | "invalid"
  | "notYours"
  | "noDynasty"
  | "noSuchUnit"
  | "busy"
  | "limit"
  | "noManpower"
  | "noWealth"
  | "noAuthority"
  | "noLume"
  | "unreachable"
  | "openSea"
  | "notAtWar"
  | "alreadyAtWar"
  | "notNeighbour"
  | "outOfReach"
  | "cooldown"
  | "blockedByRascunho"
  | "ended"
  // ---- M4 "O Mercado" ----
  | "noLot"
  | "noDeposit"
  | "methodLocked"
  | "noGoods"
  | "noTreaty"
  // ---- M5 sim-units ----
  | "closedBorder"
  | "unitLocked"
  // ---- M5 sim-diplo ----
  | "refused"
  | "unknownRealm"
  | "noAllies"
  // ---- M5 Passada B navy-core ----
  | "closedSea"
  | "noPort"
  | "noShipyard"
  | "tooFar"
  | "noCapacity"
  | "notCoastal"
  | "stageLow"
  | "bandWar"
  | "targetBand"
  | "selfBand"
  // ---- M5 Teia de Comércio ----
  | "routeLimit"
  // ---- GDD §6f city territories (Colonizar) ----
  | "foundNearCity"
  | "foundOnNode"
  | "foundForeign"
  | "foundLand"
  | "foundErmo"
  | "foundRascunho";

/** pt-BR text for each rejection (UI shows it as a small ink note under the order bar). */
export const ORDER_REJECT_TEXT: Record<OrderRejectReason, string> = {
  notImplemented: "Ainda não é possível.",
  invalid: "Ordem inválida.",
  notYours: "Isso não está sob o seu comando.",
  noDynasty: "Escolha seu povo primeiro.",
  noSuchUnit: "Essa hoste não existe mais.",
  busy: "A hoste está ocupada.",
  limit: "Limite de hostes alcançado.",
  noManpower: "Não há gente para recrutar.",
  noWealth: "Riqueza insuficiente.",
  noAuthority: "Autoridade insuficiente.",
  noLume: "Lume insuficiente.",
  unreachable: "Sem caminho até lá.",
  openSea: "Mar aberto exige navegação.",
  notAtWar: "Vocês não estão em guerra.",
  alreadyAtWar: "Já estão em guerra.",
  notNeighbour: "Esse reino não faz fronteira com o seu.",
  outOfReach: "Fora do alcance das suas Nascentes e Veios.",
  cooldown: "Ainda não está pronto.",
  blockedByRascunho: "Um Rascunho guarda essa terra.",
  ended: "O mundo silenciou.",
  noLot: "Não há lote livre para essa obra.",
  noDeposit: "Não há jazida ao alcance desta cidade.",
  methodLocked: "Seu reino ainda não conhece a Ideia desse método.",
  noGoods: "Faltam bens no celeiro para essa obra.",
  noTreaty: "Essa carta expirou antes da resposta (ou o tratado já terminou).",
  closedBorder: "Fronteira fechada: é preciso guerra, aliança ou fronteiras abertas.",
  unitLocked: "Seu reino ainda não sabe formar essa unidade.",
  refused: "Eles recusaram a proposta.",
  unknownRealm: "Vocês ainda não conhecem esse reino.",
  noAllies: "Nenhum aliado pode ser chamado.",
  closedSea: "Mar fechado: é preciso guerra, aliança, fronteiras abertas ou portos compartilhados.",
  noPort: "Essa cidade não tem porto para esse navio.",
  noShipyard: "Esse navio exige um Estaleiro na cidade.",
  tooFar: "Longe demais: aproxime a hoste da frota (até 30 km).",
  noCapacity: "Não há lugar a bordo.",
  notCoastal: "É preciso estar na costa.",
  bandWar: "Bandos só entram em guerra com o seu povo.",
  stageLow: "O assentamento ainda é pequeno demais para isso: veja o porte exigido.",
  routeLimit: "Limite de 12 Rotas da Coroa alcançado: cancele uma para criar outra.",
  targetBand: "Bandos nômades não fazem diplomacia: só reinos assentados (com aldeia ou cidade).",
  selfBand: "Seu povo ainda é um bando nômade: assente uma aldeia para fazer diplomacia.",
  // The founding refusals (society/territory.ts FOUND_REFUSAL_TEXT reads these: no import back, types ↔ territory cycle).
  foundNearCity: "Perto demais de outra cidade (menos de 100 km).",
  foundOnNode: "Em cima de uma jazida: funde um pouco mais longe.",
  foundForeign: "Terra de outro reino: só se funda em terra livre ou do próprio reino.",
  foundLand: "Essa terra não comporta uma cidade: é água ou gelo.",
  foundErmo: "Terra de um Ermo: a selva, a taiga ou o deserto bravo não sustentam cidade. No deserto, a faixa de uns 70 km ao longo de um rio fica fora do Ermo.",
  foundRascunho: "Guarda de um Rascunho (260 km): ninguém funda cidade perto dele. Só a margem de um grande rio, a mais de 120 km dele, fica fora da guarda.",
};

export interface OrderResult {
  /** Echo of OrderEnvelope.seq (0 for AI orders). */
  seq: number;
  ok: boolean;
  reason?: OrderRejectReason;
  /** Id created by the order (raiseArmy / sendColonists → ArmyId; declareWar → WarId; offerPeace → offer id). */
  createdId?: number;
  /** The order took effect before this day. */
  beforeDay: number;
}

// ---------------------------------------------------------------------------------------------
// Queries added in M2a (see SimQuery in ./types)
// ---------------------------------------------------------------------------------------------

/** Route preview (tap destination): no side effects; the committed route is re-planned on apply. */
export interface RouteQuery {
  armyId: ArmyId;
  toLon: number;
  toLat: number;
}

// =============================================================================================
// Worker-internal contracts (docs/M2-SPEC.md §2). Same TS in the Worker and in the Node harness.
// =============================================================================================

/** Read-only view of a live settlement for the war/crown modules (society-owned data). */
export interface SettlementView {
  id: SettlementId;
  cell: number;
  lon: number;
  lat: number;
  stage: SettlementStage;
  pop: number;
  polityId: PolityId;
  cultureId: CultureId;
  /** SETTLEMENT_FLAG bits. */
  flags: number;
  name: string;
  /** 0..100. */
  loyalty: number;
  /** Carrying capacity (people) from the food in its radius (Comida = capacity − pop). */
  capacity: number;
}

/**
 * Society hooks for M2 (implemented by sim-war inside src/game/sim/society/**, exposed as
 * SocietyApi.bridge). Every mutation keeps the society consistent (aggregates, Chronicle, lineage
 * milestones). Deterministic; never allocates per day.
 */
export interface SocietyBridge {
  settlement(id: SettlementId): SettlementView | null;
  /** Alive settlement ids of a polity, ascending. */
  settlementsOf(polity: PolityId): readonly SettlementId[];
  /** Settlement whose cell this is (0 = none). */
  settlementAt(cell: number): SettlementId;
  capitalOf(polity: PolityId): SettlementId;
  isAlive(polity: PolityId): boolean;
  stageOf(polity: PolityId): PolityStage | null;
  /** Siege fell / peace cession: the settlement (and, if `withBasin`, its basin cells) change hands. */
  transferSettlement(id: SettlementId, to: PolityId, day: number, cause: "siege" | "peace", withBasin: boolean): void;
  /** Population change (raising, casualties drawn from home, disband return, colonists). */
  addPop(id: SettlementId, delta: number): void;
  /** `cause` files the push under the revolt tooltip's causes (GDD §6f; absent = "other"). */
  addLoyalty(id: SettlementId, delta: number, cause?: "sol" | "tax" | "other"): void;
  addLegitimacy(polity: PolityId, delta: number): void;
  /** Spend Lume from a realm's stock (Prodígios). False (and nothing spent) if it has less. */
  spendLume(polity: PolityId, amount: number): boolean;
  /** Colonists arriving: found an aldeia of `polity` at `cell` (0 if the land does not allow it). */
  foundSettlement(polity: PolityId, cell: number, pop: number, day: number): SettlementId;
  /**
   * GDD §6f: found a town at exactly (lon, lat) (no snapping). Refused (0) within 100 km of another
   * town, ~10 km of a resource node, or on another realm's land; `nudge` (AI) tries fixed rings
   * around the point first. See checkFound for the reason.
   */
  foundCity?(polity: PolityId, lon: number, lat: number, pop: number, day: number, nudge?: boolean): SettlementId;
  /** GDD §6f: may `polity` found a town at (lon, lat)? (reason + the town that is too close). */
  checkFound?(polity: PolityId, lon: number, lat: number): import("./society/territory").FoundCheck;
  /** GDD §6f: the town whose territory holds `cell` (0 = none). */
  cityAt?(cell: number): SettlementId;
  /** GDD §6f: the cells of a town's territory (fixed order). */
  territoryCells?(id: SettlementId): number[];
  /** moveCamp order: the band camp walks there (player bands no longer roam on their own). */
  setCampTarget(id: SettlementId, lon: number, lat: number): void;
  /** The player governs this polity: society stops INITIATING conquest/colony/absorption for it (it can still suffer them). */
  setPlayerControlled(polity: PolityId, on: boolean): void;
  /** M2 wars replace the M1 instant `conquest()` stamp (absorption/vassalage stays). */
  setWarsEnabled(on: boolean): void;
  /**
   * War LOD (§2.14): one M1 `conquest()` roll of `attacker` against `defender` (same odds, transfers,
   * stamp fx and events as M1). Returns true if land changed hands. Optional until sim-war lands it.
   */
  abstractConquest?(attacker: PolityId, defender: PolityId, day: number): boolean;
  /**
   * Decision 4 (revised): the "Nasce um povo" ceremony makes the player's band a tribe (its camps
   * settle as aldeias, stage tribe, renamed). Returns false if `polity` is not a band. Logged with
   * the `nameHouse` order, so replays match.
   */
  promoteToTribe?(polity: PolityId, day: number): boolean;
  /** Start as a kingdom (2026-12-04): settle, found 3 aldeias, claim the land, kingdom stage. */
  promoteToKingdom?(polity: PolityId, day: number): boolean;
  /** Add a Chronicle event (id allocated by society, recorded in polity/lineage history). Returns the id. */
  emitEvent(e: Omit<ChronicleEvent, "id">): number;
  pushTransfer(fx: TransferFx): void;
  /** Local pt-BR-flavoured place name for battles/landmarks ("Vau Cinzento", "Passo de Ithra"). */
  placeName(cell: number): string;
  /** A procedural word in the polity's language (house names, rulers, hosts). Deterministic in `seed`. */
  word(polity: PolityId, seed: number): string;
}

/** War state as the war module sees it (crown/diplomacy owns it). */
export interface DiplomacyView {
  atWar(a: PolityId, b: PolityId): boolean;
  /** The war between a and b (0 = none). */
  warBetween(a: PolityId, b: PolityId): WarId;
  /** The player's realm (0 = no dynasty yet). */
  readonly playerPolity: PolityId;
  readonly playerLineage: LineageId;
  /** Concurrent wars a polity is in (economy: Autoridade − 0.4 × wars). */
  warsOf(polity: PolityId): number;
  /** 0..1 war weariness of a polity (loyalty term, AI). crown/diplomacy keeps it. */
  weariness(polity: PolityId): number;
  /** War LOD of a war (§2.14); "abstract" for 0. The war module spawns units only for "real" wars. */
  warMode(war: WarId): WarMode;
  /** M5 sim-diplo: units of `a` may enter `b`'s land (own, war, open borders, alliance). Absent = true. */
  canEnter?(a: PolityId, b: PolityId): boolean;
  /** M5 sim-diplo: allied realms (supply, blue city plates). */
  isAlly?(a: PolityId, b: PolityId): boolean;
  /** M5 Passada B (perf2): fleets of `a` may repair/resupply in `b`'s ports (own, alliance, portShare). Absent = own only. */
  canUsePort?(a: PolityId, b: PolityId): boolean;
}

export interface WarContext {
  world: SimWorldApi;
  field: InfluenceField;
  society: SocietyApi;
  /** null with stand-in societies (harness probe): war then stays idle. */
  bridge: SocietyBridge | null;
  diplomacy: DiplomacyView;
}

/**
 * The military + economy machine (sim-war, src/game/sim/war/**). Simulation calls, per day d, in the
 * fixed order of docs/M2-SPEC.md §2.3. No-op stub: createWar in src/game/sim/war/index.ts.
 */
export interface WarApi {
  /** Build the HPA* abstract graph (≤ 300 ms desktop). Called once after society.init(). */
  init(): void;
  /** Movement, ZOC contacts, battles (one Lanchester day), sieges, food. */
  daily(day: number): void;
  /** Every INFLUENCE_EVERY_DAYS after the field step: occupation + FIELD_FLAG.occupied bits. */
  afterInfluence(day: number): void;
  /** Economy: income, upkeep, manpower, autoridade, plunder. */
  monthly(day: number): void;
  yearly(day: number): void;
  /** Apply a unit/economy order (validated here). Called by the crown dispatcher. */
  /**
   * `source` = who gave it: "player" plans are not charged to the AI work budget, "ai" plans are
   * (docs/M2-SPEC.md §2.4). Default "player".
   */
  applyOrder(order: Order, day: number, source?: "player" | "ai"): Omit<OrderResult, "seq" | "beforeDay">;
  /** Route preview (query "route"): pure. */
  plan(q: RouteQuery, day: number): RoutePlan;
  /** Peace signed: free/cede occupation and settle the battlefields of this war. */
  endWar(war: WarId, terms: PeaceTerms, winners: readonly PolityId[], day: number): void;
  /** −100..100 (positive = attackers winning), for the crown's peace logic and WarInfo.score. */
  warScore(war: WarId, attackers: readonly PolityId[], defenders: readonly PolityId[]): number;
  /** The inputs of `warScore` per camp ([attackers, defenders]); the crown's peace AI reads them. */
  warStats?(war: WarId, attackers: readonly PolityId[], defenders: readonly PolityId[]): WarStats;
  // ---- read side ----
  /** Snapshot copies; `viewer` = player lineage, else followed (0 = none): sets ArmyInfo.seen (view only). */
  armies(viewer: LineageId): ArmyInfo[];
  /** Routes whose rev changed since the previous call (snapshot delta). `all` = every live route. */
  drainRoutes(all: boolean): ArmyRoute[];
  battles(): BattleInfo[];
  sieges(): SiegeInfo[];
  /** Occupier polity per cell (0 = not occupied), SIM_W×SIM_H. */
  readonly occupation: Uint16Array;
  /** Bumps when `occupation` changed (the snapshot sends it then, ≤ 2 Hz). */
  readonly occupationRev: number;
  economy(polity: PolityId): RealmEconomy | null;
  /** Player alerts since the previous call (one-shot; see WarAlert). */
  drainAlerts(): WarAlert[];
  checksum(h: number): number;
  /** Save/resume (§2.15): units, battles, sieges, occupation, economy. Optional until implemented. */
  codec?: StateCodec;
}

/**
 * The will (sim-orders, src/game/sim/crown/** + src/game/sim/ai/**): order dispatch + validation,
 * replay log, diplomacy (wars, peace), the dynasty, and the war AI that issues the SAME Order objects.
 * No-op stub: createCrown in src/game/sim/crown/index.ts.
 */
export interface CrownApi extends DiplomacyView {
  init(): void;
  /**
   * A player order arriving at a day boundary (the sim has finished `beforeDay − 1`): validate, apply,
   * record in the log. Also used by the replay (records re-applied in seq order before their day).
   */
  submit(env: OrderEnvelope, beforeDay: number): OrderResult;
  /** AI tactics (units) — cheap; sharded by army id. After war.daily. */
  daily(day: number): void;
  /** AI strategy (war/peace/raise), diplomacy bookkeeping, peace offers expiry. After war.monthly. */
  monthly(day: number): void;
  /** Dynasty: ruler aging/death, heir; lineage extinction. After war.yearly. */
  yearly(day: number): void;
  wars(): WarInfo[];
  peaceOffers(): PeaceOffer[];
  dynasty(): DynastyInfo | null;
  /** Every player order received so far (replay export). */
  orderLog(): readonly OrderRecord[];
  checksum(h: number): number;
  /** Save/resume (§2.15): wars, offers, truces, dynasty, AI intents/queues, order log. Optional until implemented. */
  codec?: StateCodec;
}

export interface CrownContext extends Omit<WarContext, "diplomacy"> {
  war: WarApi;
}

// ---------------------------------------------------------------------------------------------
// Breakpoints (exact auto-pause; docs/M2-SPEC.md §3.3)
// ---------------------------------------------------------------------------------------------

/**
 * Categories whose Leis do Tempo action is "pause", sent by the main thread. The worker stops after a
 * day that produced an event of the player's/followed lineage in one of them and waits for "haltAck".
 * A battle of a player army ALWAYS halts once a dynasty rules, whatever the laws say, so the speed cap
 * of 1 lands on battle day 1 (GameRoot then pauses only if the law says Pausar). View state: halting
 * changes WHEN days run, never WHAT happens.
 */
export type BreakpointCategories = NoticeCategory[];

// ---------------------------------------------------------------------------------------------
// Save / resume (docs/M2-SPEC.md §2.15)
// ---------------------------------------------------------------------------------------------

type CodecArray = Uint8Array | Uint16Array | Int32Array | Uint32Array | Float32Array | Float64Array;

/**
 * Sequential binary writer/reader (implemented by sim-crown in src/game/sim/save/codec.ts). Modules
 * write their state in a FIXED order; reading must consume exactly what was written. Strings only for
 * names (UTF-8, length-prefixed).
 */
export interface StateWriter {
  u8(v: number): void;
  u16(v: number): void;
  i32(v: number): void;
  f32(v: number): void;
  f64(v: number): void;
  str(v: string): void;
  /** A whole typed array (length-prefixed, copied). */
  array(v: CodecArray): void;
}
export interface StateReader {
  u8(): number;
  u16(): number;
  i32(): number;
  f32(): number;
  f64(): number;
  str(): string;
  /** Reads a typed array written by StateWriter.array INTO `into` (lengths must match). */
  arrayInto(into: CodecArray): void;
}
/** Every stateful sim module exposes one. load(save(x)) must reproduce the same checksums. */
export interface StateCodec {
  /** Bump when the layout changes; a checkpoint with another version is discarded (new world). */
  readonly version: number;
  save(w: StateWriter): void;
  /**
   * Optional sliced save: writes exactly the bytes of `save(w)`, yielding between bounded chunks so a
   * checkpoint never takes one long worker step (§2.12: no step > 10 ms). Yield `true` at a natural
   * boundary (the stepper may end the step there).
   */
  saveSlices?(w: StateWriter): Generator<boolean | void, void, void>;
  load(r: StateReader): void;
}

/** War score inputs per camp, index 0 = attackers, 1 = defenders (sim-war `warStats`). */
export interface WarStats {
  battles: number;
  won: [number, number];
  menLost: [number, number];
  /** Enemy settlements held (an own army ≥ 500 men, not routed, has them in its ZOC, undefended). */
  occSettlements: [number, number];
  occPop: [number, number];
  /** Enemy cells in the occupation overlay (M2a-2; 0 until occupation lands). */
  occCells: [number, number];
  /** Live population of each camp. */
  pop: [number, number];
  capitalHeld: [boolean, boolean];
}

/**
 * A resumable game (IndexedDB "topkings-save": one "autosave" slot + one manual slot). `state` is the
 * concatenated module blobs at the END of day `day`; `log` is the whole order log so far (replays and
 * desync checks keep working after a resume). `checksum` = the sim checksum at that day boundary.
 */
export interface SimCheckpoint {
  format: 1;
  protocol: number;
  seed: string;
  day: number;
  checksum: number;
  /** Per-module codec versions, in write order: field, society, war, crown. */
  versions: number[];
  state: ArrayBuffer;
  log: OrderRecord[];
  /** Wall-clock ms when written (UI "salvo há 2 min" only; never read by the sim). */
  savedAt: number;
}

/** M5 Passada B "Criar civilização" (create-civ): names, colour hue and flag chosen on the title screen. */
export interface CustomCivSpec {
  /** Realm root ("Valdora"): stage titles compose around it ("Reino de Valdora"). Empty = keep. */
  realmName: string;
  /** House name without "Casa " ("Ardena"). Empty = keep the candidates. */
  houseName: string;
  /** Ethnonym of the people/language ("Toruma" -> torumês, torumano, os toruma). Empty = keep. */
  cultureName: string;
  /** Realm colour hue in degrees (OKLCH), -1 = keep. */
  hue: number;
  /** Flag (validated by isFlagAcceptable), null = keep. */
  flag: import("./types").FlagSpec | null;
}
