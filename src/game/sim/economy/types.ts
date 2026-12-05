/**
 * M4 "O Mercado" — shared contracts of the economy (docs/M4-SPEC.md). Owned by the architect; every
 * builder (econ-data, econ-core, econ-market, econ-integration, render-econ, ui-econ) codes against it.
 * Pure types + tiny constant tables: safe to import from the worker, the renderer and the UI (no
 * window, no three.js). Additive edits only after M4 starts (append, never renumber).
 *
 * Units: goods are counted in abstract "units" (1 unit ≈ what 1000 people eat of grain in ~10 days);
 * money is the realm's Riqueza ("moedas"), 1 moeda = 1 Riqueza. Rates are per ECONOMIC MONTH
 * (ECON_CYCLE_DAYS = 30 simulated days; slot = day % 30).
 */
import type { OrderRejectReason, PolityId, SettlementId, StateCodec } from "../types";

// ---------------------------------------------------------------------------------------------
// Cadence and sizes
// ---------------------------------------------------------------------------------------------

/** Every settlement / Feira / route / realm is processed once per cycle, on slot (id % 30). */
export const ECON_CYCLE_DAYS = 30;
/** Lots of the biggest settlement (Grande Cidade). LOTS_BY_STAGE gives the count per stage. */
export const MAX_LOTS = 12;
/** Lots per settlement stage (0 Acampamento, 1 Aldeia, 2 Vila, 3 Cidade, 4 Grande Cidade). */
export const LOTS_BY_STAGE: readonly number[] = [2, 4, 6, 9, 12];
/** Max level of one building (each level = 1× the method's inputs/outputs/workers). */
export const MAX_BUILDING_LEVEL = 5;
export const STRATA_COUNT = 3;
/** Monthly history samples kept per series (10 years). */
export const HISTORY_MONTHS = 120;
/** Per-good tax/subsidy bounds, percent (negative = subsidy paid by the Tesouro to the producer). */
export const GOOD_TAX_MIN = -500;
export const GOOD_TAX_MAX = 500;
/** Price clamp around the base price and demand/supply elasticity (price = base × clamp((D/S)^e)). */
export const PRICE_MIN_MUL = 0.2;
export const PRICE_MAX_MUL = 5;
export const PRICE_ELASTICITY = 0.75;

// ---------------------------------------------------------------------------------------------
// Goods (30) — ids are array indexes, NEVER renumber (saves and typed-array layouts depend on them)
// ---------------------------------------------------------------------------------------------

export const GOOD = {
  // Sustento
  grao: 0,
  peixe: 1,
  gado: 2,
  frutas: 3,
  sal: 4,
  // Materiais
  madeira: 5,
  pedra: 6,
  argila: 7,
  la: 8,
  linho: 9,
  // Metais
  cobre: 10,
  estanho: 11,
  ferro: 12,
  ouro: 13,
  // Estratégicos
  cavalos: 14,
  piche: 15,
  // Oficina
  bronze: 16,
  ferramentas: 17,
  armas: 18,
  moveis: 19,
  tecidos: 20,
  ceramica: 21,
  pao: 22,
  vinho: 23,
  papel: 24,
  // Luxo
  incenso: 25,
  seda: 26,
  tinturas: 27,
  joias: 28,
  especiarias: 29,
} as const;
export type GoodKey = keyof typeof GOOD;
/** 0..GOOD_COUNT-1. */
export type GoodId = number;
export const GOOD_COUNT = 30;

/** What a band can sell by treaty (herds, hunt, gathering, wood; GDD §6c 2026-12-02). */
export const BAND_GOODS: readonly number[] = [1, 2, 3, 5, 8, 14]; // peixe, gado, frutas, madeira, lã, cavalos
/** Units a band offers per month of one of its goods: 1 per 200 people. */
export function bandOffer(pop: number, g: number): number {
  return BAND_GOODS.includes(g) ? Math.max(0, pop) / 200 : 0;
}

export type GoodGroup = "sustento" | "materiais" | "metais" | "estrategicos" | "oficina" | "luxo";
export const GOOD_GROUP_LABEL: Record<GoodGroup, string> = {
  sustento: "Sustento",
  materiais: "Materiais",
  metais: "Metais",
  estrategicos: "Estratégicos",
  oficina: "Oficina",
  luxo: "Luxo",
};

export interface GoodDef {
  id: GoodId;
  key: GoodKey;
  /** pt-BR name ("Grão", "Ouro e prata"). */
  name: string;
  group: GoodGroup;
  /** Base price, moedas per unit. */
  basePrice: number;
  /** Share of a settlement's stock lost per month without an Armazém (0 = keeps forever). */
  spoil: number;
  /** Stock lost per month WITH an Armazém (level 1; higher levels divide it further). */
  spoilStored: number;
  /** Map / chart tint (sRGB hex). */
  color: number;
  /** Glyph key for the UI icon set (ui-econ draws them; one per good). */
  glyph: string;
  /** Mandatory sinks (documentation + harness check "every good has a destination"). */
  sinks: GoodSink[];
}
export type GoodSink = "exercito" | "producao" | "obras" | "cesta" | "templo" | "tesouro";

// ---------------------------------------------------------------------------------------------
// Strata
// ---------------------------------------------------------------------------------------------

export const STRATUM = { campones: 0, artesao: 1, letrado: 2 } as const;
export type StratumKey = keyof typeof STRATUM;
/** 0 camponês, 1 artesão, 2 letrado. */
export type StratumId = 0 | 1 | 2;
export const STRATUM_LABEL: readonly string[] = ["Camponeses", "Artesãos", "Letrados"];

/** A need is filled by any of its goods; `factor` = how much need 1 unit fills (substitution). */
export interface NeedDef {
  key: string;
  /** pt-BR ("Comida", "Roupa", "Devoção"…). */
  name: string;
  goods: { good: GoodId; factor: number }[];
}

export type BasketTier = "sobrevivencia" | "conforto" | "luxo";
export const BASKET_TIERS: readonly BasketTier[] = ["sobrevivencia", "conforto", "luxo"];
/** Max standard-of-living points each tier gives when fully met (sum = 10). */
export const BASKET_TIER_SOL: Record<BasketTier, number> = { sobrevivencia: 4, conforto: 4, luxo: 2 };

export interface BasketLine {
  need: string;
  /** Units of need per 1000 people of the stratum per month. */
  qty: number;
}
export interface StratumDef {
  id: StratumId;
  key: StratumKey;
  name: string;
  /** Minimum wage multiplier over the cost of the survival basket. */
  wageFloor: number;
  /** Expected standard of living (loyalty is neutral at this SoL). */
  expectedSol: number;
  /** Share of income saved (feeds organic investment). */
  saveRate: number;
  baskets: Record<BasketTier, BasketLine[]>;
}

// ---------------------------------------------------------------------------------------------
// Buildings and production methods
// ---------------------------------------------------------------------------------------------

export type BuildingKind = "extracao" | "oficina" | "instituicao";

/** Where an extraction building may stand. */
export type ExtractionSource =
  /** Area potential of the settlement (grid cells within its radius): fertility, forest, hills… */
  | { type: "area"; potential: AreaPotentialKey }
  /** A point deposit (Deposit.good === good) within DEPOSIT_REACH_KM of the settlement. */
  | { type: "deposit"; goods: GoodId[] };

/** Per-settlement area potentials (0..255 each), computed from the grid on founding / yearly. */
export const AREA_POTENTIAL = {
  campos: 0, // fertility → grão, linho
  pasto: 1, // steppe / grassland / hills → gado, lã
  pomar: 2, // warm, watered → frutas
  pesca: 3, // coast / big river → peixe
  mata: 4, // forest share → madeira, piche
  rocha: 5, // hills / mountain share → pedra
  barro: 6, // river banks / marsh → argila
} as const;
export type AreaPotentialKey = keyof typeof AREA_POTENTIAL;
export const AREA_POTENTIAL_COUNT = 7;
/**
 * Max distance from a settlement to a deposit it may exploit, km: the town's 100 km safety radius
 * (GDD §6f). A deposit serves it only while its cell is the town's realm land (or, occupied, the
 * occupier's): economy deps cellOwner.
 */
export const DEPOSIT_REACH_KM = 100;

/** Non-good outputs of institutions (per level per month at full efficiency). */
export interface InstitutionOutput {
  /** Instrução points (settlement instruction rises toward the cap they buy). */
  instrucao?: number;
  /** Fé pressure for the faith field (sim-faith hook). */
  fe?: number;
  /** Loyalty points per month to the settlement. */
  lealdade?: number;
  /** GDD §6f Casa do Governador: the town is a seat of government (towns within ~200 km count their distance from it). */
  governo?: number;
  /** Extra trade capacity (units/month) on routes touching the settlement. */
  comercio?: number;
  /** Storage: divides spoilage, raises the stock cap. */
  armazem?: number;
  /** Construction capacity (obra points/month). */
  obras?: number;
  /** Lume per year (magic schools before the Silêncio). */
  lume?: number;
}

export interface MethodDef {
  /** Stable key within the building ("roca", "arado", "irrigada"). */
  key: string;
  name: string;
  /** Idea key (src/game/sim/ideas/catalog.ts) the REALM must have adopted; null = always. */
  idea: string | null;
  /**
   * Inputs per level per month at full staffing. `alt` = substitutes accepted 1:1 for this input
   * (e.g. Tecelaria: lã with alt [linho]); production.ts buys the cheapest at the Feira.
   */
  inputs: { good: GoodId; qty: number; alt?: GoodId[] }[];
  /** Building requires a river (level ≥ 2) at the settlement cell (Roda d'água). */
  needsRiver?: boolean;
  /** Only before the Silêncio (magic schools). */
  preSilence?: boolean;
  /**
   * Outputs per level per month at efficiency 1. For extraction buildings bound to a deposit, the
   * sentinel good -1 means "the deposit's good".
   */
  outputs: { good: GoodId; qty: number }[];
  /** Workers per level, per stratum [camponês, artesão, letrado] (people, not thousands). */
  workers: [number, number, number];
  /** Ferramentas consumed per level per month for the tools bonus (0 = no tools slot). */
  tools: number;
  /** Minimum settlement instruction (0..1) for full efficiency. */
  minInstrucao: number;
  institution?: InstitutionOutput;
  /** pt-BR one-liner for the UI. */
  blurb: string;
}

export interface BuildingDef {
  /** 0..BUILDING_COUNT-1, array index; never renumber. */
  id: number;
  key: string;
  name: string;
  kind: BuildingKind;
  /** Extraction only. */
  source?: ExtractionSource;
  /** Idea key to build it at all (null = always). */
  idea: string | null;
  /** Min settlement stage (0..4). */
  minStage: number;
  /** Coastal only (coastKm ≤ 15) — Porto, Pesqueiro de mar. */
  coastal?: boolean;
  /** Build cost per level: goods + obra points (construction capacity spent). */
  cost: { goods: { good: GoodId; qty: number }[]; obra: number };
  /**
   * Cost of the FIRST level when it differs (GDD §6c 2026-12-03: bare hands and stone tools, so any
   * new town can start wood, stone, clay, fields and a tool workshop); `riqueza` is extra money from
   * the Tesouro / the investors' savings. Levels 2+ pay `cost`. Use costAt().
   */
  cost1?: { goods: { good: GoodId; qty: number }[]; obra: number; riqueza: number };
  /** Max levels allowed per settlement (also capped by area potential / deposit richness). */
  maxLevel: number;
  methods: MethodDef[];
  /** Miniature key for render-econ (one model per building family). */
  model: string;
  color: number;
}

/** Per-Idea output multiplier bonus by building kind / building key (efficiency × (1 + Σ)). */
export interface IdeaBoost {
  idea: string;
  kind?: BuildingKind;
  building?: string;
  /** e.g. 0.1 = +10%. */
  bonus: number;
}

// ---------------------------------------------------------------------------------------------
// Deposits (point resources on the real map)
// ---------------------------------------------------------------------------------------------

export interface Deposit {
  /** Index in the deposits array (stable for the world). */
  id: number;
  good: GoodId;
  cell: number;
  lon: number;
  lat: number;
  /** 0.5..2 output multiplier; also the max level of the building bound to it (ceil(richness × 2.5)). */
  richness: number;
  /** Units left for mines (−1 = renewable: herds, groves, salt pans). */
  reserve: number;
  /** Idea key that reveals it (null = visible from the start). */
  revealIdea: string | null;
  /** Saara Verde deposits vanish when the green fades below this (0 = never). */
  needsGreen: number;
}

// ---------------------------------------------------------------------------------------------
// Per-settlement state layout (SoA, owned by econ-core; documented here for every builder)
// ---------------------------------------------------------------------------------------------

/**
 * Dense slots: settlement id → slot via `slotOf` (Int32Array grown by doubling; −1 = none). Freed
 * slots are reused (free list, ascending). All arrays are typed and allocated once per growth step.
 *
 *   stock        Float32 [slot × GOOD_COUNT]     units in the settlement's celeiro/armazém
 *   produced     Float32 [slot × GOOD_COUNT]     last month's output (UI / history)
 *   consumed     Float32 [slot × GOOD_COUNT]     last month's use (baskets + inputs + army + obras)
 *   area         Uint8   [slot × AREA_POTENTIAL_COUNT]
 *   lotBuilding  Int8    [slot × MAX_LOTS]       building id, −1 empty
 *   lotLevel     Uint8   [slot × MAX_LOTS]
 *   lotMethod    Uint8   [slot × MAX_LOTS]       index into BuildingDef.methods
 *   lotDeposit   Int32   [slot × MAX_LOTS]       deposit id or −1
 *   lotStaff     Float32 [slot × MAX_LOTS]       0..1 staffing last month
 *   lotEff       Float32 [slot × MAX_LOTS]       efficiency last month
 *   lotProfit    Float32 [slot × MAX_LOTS]       moedas/month last month (after wages, taxes)
 *   lotBuild     Float32 [slot × MAX_LOTS]       obra points left to finish (0 = done)
 *   lotOwner     Uint8   [slot × MAX_LOTS]       0 crown (player/AI), 1 artesãos, 2 letrados (organic)
 *   strataShare  Float32 [slot × 3]              share of pop per stratum (sums to 1)
 *   sol          Float32 [slot × 3]              standard of living 0..10
 *   wage         Float32 [slot × 3]              moedas per 1000 workers per month
 *   savings      Float32 [slot × 3]              moedas
 *   employed     Float32 [slot × 3]              share employed
 *   instrucao    Float32 [slot]                  0..1
 *   obraCap      Float32 [slot]                  obra points/month
 *   feira        Uint16  [slot]                  Feira id (0 = none)
 *   lastSlotDay  Int32   [slot]                  last processed day (catch-up guard)
 */
export interface EconSlotLayout {
  readonly goods: number; // GOOD_COUNT
  readonly lots: number; // MAX_LOTS
  readonly strata: number; // 3
}

// ---------------------------------------------------------------------------------------------
// Orders (members of the global Order union in crownTypes.ts, kind-prefixed for routing)
// ---------------------------------------------------------------------------------------------

export type EconOrder =
  /** Start a building (or +1 level when `buildingKey` is already in the lot). Pays goods from the settlement's stock / Tesouro. */
  | {
      kind: "buildInLot";
      polityId: PolityId;
      settlementId: SettlementId;
      lot: number;
      buildingKey: string;
      depositId?: number;
      /**
       * M5 Teia (docs/M5-TEIA-SPEC.md §7): crown builds take missing goods from the town's celeiro, then
       * from the other towns of its Feira (free); with `national` also from own towns of OTHER Feiras,
       * paying nationalFreight (freight.ts) per line. Absent = false (old orders / replays).
       */
      national?: boolean;
    }
  | { kind: "demolish"; polityId: PolityId; settlementId: SettlementId; lot: number }
  | { kind: "setMethod"; polityId: PolityId; settlementId: SettlementId; lot: number; method: number }
  /** −500..+500 (%), applied on market sales of the good inside the realm. */
  | { kind: "setGoodTax"; polityId: PolityId; good: GoodId; rate: number }
  /** Head tax per stratum: 0..4 (Nenhum, Leve, Normal, Pesado, Extorsivo). */
  | { kind: "setStratumTax"; polityId: PolityId; stratum: StratumId; level: number }
  /** Tolls/tariffs on trade crossing the realm's border, 0..50 (%); production tax 0..50 (%). */
  | { kind: "setTradeTax"; polityId: PolityId; tariff: number; production: number }
  | { kind: "proposeTreaty"; polityId: PolityId; targetId: PolityId; terms: TreatyTerms }
  | { kind: "answerTreaty"; polityId: PolityId; treatyId: number; accept: boolean }
  | { kind: "cancelTreaty"; polityId: PolityId; treatyId: number }
  /** Move moedas between the Tesouro Real and a settlement's coffers (+ fund, − collect). */
  | { kind: "fundTreasury"; polityId: PolityId; settlementId: SettlementId; amount: number }
  /** M5 Orçamento por setor: level 0..1 (0–100 %) of one state sector. */
  | { kind: "setBudget"; polityId: PolityId; sector: BudgetSector; level: number }
  // ---- M5 Teia de Comércio (docs/M5-TEIA-SPEC.md §5): Rotas da Coroa between the realm's own Feiras ----
  /** `fromFeira` / `toFeira` = seat settlement ids of two own Feiras (FeiraView.hubSettlementId). */
  | { kind: "createCrownRoute"; polityId: PolityId; good: GoodId; qty: number; fromFeira: SettlementId; toFeira: SettlementId }
  /** New monthly quantity (> 0), or pause / resume. */
  | { kind: "editCrownRoute"; polityId: PolityId; routeId: number; qty?: number; paused?: boolean }
  | { kind: "cancelCrownRoute"; polityId: PolityId; routeId: number };
export type EconOrderKind = EconOrder["kind"];
export const ECON_ORDER_KINDS: readonly EconOrderKind[] = [
  "buildInLot",
  "demolish",
  "setMethod",
  "setGoodTax",
  "setStratumTax",
  "setTradeTax",
  "proposeTreaty",
  "answerTreaty",
  "cancelTreaty",
  "fundTreasury",
  "setBudget",
  // M5 Teia (append only)
  "createCrownRoute",
  "editCrownRoute",
  "cancelCrownRoute",
];

// ---------------------------------------------------------------------------------------------
// M5 Orçamento por setor (GDD §6c): state sectors with a spending level 0..1 (default 0.6)
// ---------------------------------------------------------------------------------------------

export type BudgetSector = "army" | "navy" | "construction" | "education" | "court";
/** Fixed order (codec, UI rows). */
export const BUDGET_SECTORS: readonly BudgetSector[] = ["army", "navy", "construction", "education", "court"];
export const BUDGET_DEFAULT = 0.6;
export type BudgetTier = "red" | "yellow" | "green";
/** < 0.35 red, < 0.7 yellow, else green (M5-SPEC). */
export function budgetTierOf(level: number): BudgetTier {
  return level < 0.3 ? "red" : level < 0.5 ? "yellow" : "green"; // default 60% is green (M5 integration)
}
/** pt-BR labels of the sectors. */
export const BUDGET_SECTOR_NAME: Readonly<Record<BudgetSector, string>> = {
  army: "Exército",
  navy: "Marinha",
  construction: "Construção",
  education: "Educação",
  court: "Corte",
};
/** One row of the Orçamento's sector controls (snapshot). */
export interface BudgetSectorView {
  sector: BudgetSector;
  /** 0..1 */
  level: number;
  tier: BudgetTier;
  /** Moedas spent by the sector last month (the matching budget lines). */
  spend: number;
  /** Multiplier the level applies to the sector's effect (1 at the default 60 %): pace, Instrução, pomp, wages. */
  effect: number;
}

export interface TreatyTerms {
  good: GoodId;
  /** Units per month, from `fromId` to `toId`. */
  qty: number;
  /** Moedas per unit paid by the receiver. */
  price: number;
  /** Months. */
  months: number;
  /** Who ships: "send" = proposer exports, "receive" = proposer imports. */
  direction: "send" | "receive";
  /**
   * M5 Teia (docs/M5-TEIA-SPEC.md §6): seat settlement id of the EXPORTER's Feira the goods leave from
   * and of the IMPORTER's Feira they arrive at (by role, not by proposer). Absent / no longer a Feira of
   * that realm = the realm's capital Feira (old treaties). Bands: ignored (they ship from the camp).
   */
  exportFeira?: SettlementId;
  importFeira?: SettlementId;
}

// ---------------------------------------------------------------------------------------------
// Sim-side API (econ-integration wires it into Simulation; others implement the parts)
// ---------------------------------------------------------------------------------------------

/** Narrow live view of a settlement the economy reads (society/model Settlement satisfies it). */
export interface EconSettlementView {
  readonly id: number;
  readonly cell: number;
  readonly lon: number;
  readonly lat: number;
  readonly pop: number;
  readonly cap: number;
  readonly polity: number;
  /** 0..4. */
  readonly stage: number;
  /** GDD §6f Alívio de imposto (society settlement field; absent = off). */
  readonly relief?: boolean;
}

/** GDD §6f: a town under Alívio de imposto pays this share of its head and production taxes. */
export const TAX_RELIEF_MUL = 0.4;

export interface EconomyDeps {
  seed: number;
  grid: import("../types").SimGrid;
  forEachSettlement(fn: (s: EconSettlementView) => void): void;
  settlement(id: SettlementId): EconSettlementView | null;
  /** Changes when a settlement is founded or a band settles (optional: absent = monthly scan only). */
  settlementRev?(): number;
  /** Bit i = Idea i adopted by the realm (ideas/index.ts). */
  ideasMask(polity: PolityId): number;
  atWar(a: PolityId, b: PolityId): boolean;
  capitalOf(polity: PolityId): SettlementId;
  /** Realm Tesouro (the existing Riqueza): read and add (negative = spend). */
  treasury(polity: PolityId): number;
  addTreasury(polity: PolityId, delta: number): void;
  addPop(id: SettlementId, delta: number): void;
  /** `cause` files the push under the revolt tooltip's causes (GDD §6f): "sol" (standard of living, institutions), "tax". */
  addLoyalty(id: SettlementId, delta: number, cause?: "sol" | "tax"): void;
  /** Men under arms per realm (armies + garrisons), and the cavalry share 0..1. */
  armyMen(polity: PolityId): number;
  /** Saara Verde greenness 0..1 (eras). */
  saharaGreen(): number;
  /** Player realm (0 = spectator). */
  playerPolity(): PolityId;
  /** Road multiplier at a cell (desire roads / Estradas), 1 = none. */
  roadFactor(cell: number): number;
  /** Owner of a sim cell (influence field). A deposit only works inside its town's realm (GDD §6c 2026-12-02). */
  cellOwner?(cell: number): PolityId;
}

export interface EconomyApi {
  readonly codec: StateCodec;
  /** Once after the world loads (deposits, slots for existing settlements). */
  init(deps: EconomyDeps): void;
  /** Every simulated day, AFTER society/war: processes the slot (day % 30). Must not allocate. */
  daily(day: number): void;
  /** Day 200 of each year: Feiras rebuild, LOD tiers, depletion, area potentials of the Saara band. */
  yearly(yearAS: number, day: number): void;
  onSettlementFounded(id: SettlementId): void;
  /** Give new settlements (founded / settled since the last call) their slot now, not at the monthly scan. */
  syncSettlements(): void;
  onSettlementRemoved(id: SettlementId): void;
  onSettlementTransferred(id: SettlementId, from: PolityId, to: PolityId): void;
  /** Validates and applies; null = accepted. */
  applyOrder(order: EconOrder, day: number, source: "player" | "ai"): OrderRejectReason | null;
  /** 0..1 how equipped the realm's men were last month (armas, cavalos, grão, sal, tecidos). */
  armySupply(polity: PolityId): number;
  /** Army quality multiplier from equipment: 0.7 + 0.3 × armySupply. */
  armyQualityMul(polity: PolityId): number;
  /** Fé pressure per settlement from temples (faith hook), 0 if none. */
  templeFe(id: SettlementId): number;
  snapshot(viewer: PolityId, day: number): EconSnapshot | null;
  drainEvents(): EconEvent[];
  checksum(): number;
  /** Harness: worker ms spent in daily() over the last 360 days, per day. */
  perfMsPerDay(): number;
  // ---- M5 Passada B: naval economy (econ-navy) ----
  /** Finished building `key` (level ≥ 1) in the settlement's lots, e.g. "estaleiro". */
  hasBuilding(id: SettlementId, key: string): boolean;
  /** Charges goods (ship construction / naval upkeep); returns the value share delivered 0..1. */
  chargeGoods(polity: PolityId, goods: readonly { good: GoodId; qty: number }[], opts?: NavalChargeOpts): number;
  /** Celeiro ⇄ fleet stock. */
  celeiroStock(id: SettlementId, good: GoodId): number;
  celeiroTake(id: SettlementId, good: GoodId, amount: number): number;
  celeiroPut(id: SettlementId, good: GoodId, amount: number): number;
}

/**
 * Options of EconomyApi.chargeGoods: `settlementId` = celeiro drawn first (the port/shipyard town);
 * `buy` = buy any shortfall at 1.5× the realm price from the Tesouro and book it on that Orçamento line.
 */
export interface NavalChargeOpts {
  settlementId?: SettlementId;
  buy?: "manutencao" | "ordem" | false;
}

// ---------------------------------------------------------------------------------------------
// Events → Chronicle (econ-integration maps them to ChronicleEvent; types added in sim/types.ts)
// ---------------------------------------------------------------------------------------------

export type EconEvent =
  | { type: "famine"; polityId: PolityId; settlementId: SettlementId; day: number; lon: number; lat: number }
  | { type: "priceSpike"; polityId: PolityId; feira: number; good: GoodId; mul: number; day: number; lon: number; lat: number }
  | { type: "routeClosed"; a: PolityId; b: PolityId; day: number; lon: number; lat: number }
  | { type: "goodArrived"; polityId: PolityId; good: GoodId; day: number; lon: number; lat: number }
  | { type: "depositExhausted"; polityId: PolityId; depositId: number; good: GoodId; day: number; lon: number; lat: number }
  | { type: "buildingDone"; polityId: PolityId; settlementId: SettlementId; building: number; level: number; organic: boolean; day: number; lon: number; lat: number }
  | { type: "workshopClosed"; polityId: PolityId; settlementId: SettlementId; building: number; day: number; lon: number; lat: number }
  | { type: "treaty"; polityId: PolityId; otherId: PolityId; treatyId: number; state: TreatyState; day: number }
  | { type: "methodUnlocked"; polityId: PolityId; building: number; method: number; day: number }
  // ---- M5 Teia (docs/M5-TEIA-SPEC.md §9) ----
  /** A Rota da Coroa paused (no surplus / no path / no Tesouro for the freight / war) or resumed. */
  | { type: "crownRoute"; polityId: PolityId; routeId: number; state: "paused" | "resumed"; reason: CrownRouteReason; day: number; lon: number; lat: number; good?: GoodId; fromName?: string; toName?: string }
  /** A Feira rose to a regional (1) or world (2) trade hub. */
  | { type: "feiraHub"; polityId: PolityId; feira: number; hubTier: 1 | 2; day: number; lon: number; lat: number; name?: string };

// ---------------------------------------------------------------------------------------------
// Snapshot (worker → main): SimSnapshot.economy
// ---------------------------------------------------------------------------------------------

export type TreatyState = "proposed" | "active" | "refused" | "broken" | "expired" | "cancelled";

export interface TreatyView {
  id: number;
  fromId: PolityId;
  fromName: string;
  toId: PolityId;
  toName: string;
  terms: TreatyTerms;
  state: TreatyState;
  startDay: number;
  /** Months already delivered and units shipped last month. */
  monthsDone: number;
  lastShipped: number;
  /** Proposed by an AI to the player and waiting for answerTreaty. */
  awaitingPlayer: boolean;
  expiresDay: number;
  /** M5 Teia: names of the exporter's / importer's Feira (resolved defaults included). */
  exportFeiraName?: string;
  importFeiraName?: string;
  /** M5 Teia: web km (effective, freight.ts) between the two Feiras; −1 = no path (straight-line fallback used). */
  freightKm?: number;
  /** M5 Teia: freight paid last month by the importer (moedas), and the estimate at full qty. */
  freightLast?: number;
  freightPerMonth?: number;
}

export interface FeiraView {
  id: number;
  /** pt-BR name: "Feira de <hub>". */
  name: string;
  hubSettlementId: SettlementId;
  lon: number;
  lat: number;
  polityId: PolityId;
  members: number;
  color: number;
  /** Per good (GOOD_COUNT each): price (moedas), supply and demand last month (units). */
  price: Float32Array;
  supply: Float32Array;
  demand: Float32Array;
  // ---- M5 Teia (docs/M5-TEIA-SPEC.md §8); all optional: absent on old/fake data ----
  /** "capital" = a realm's capital Feira, "sede" = another own Feira of a full-detail realm, "regiao" = a cluster of far realms. */
  seat?: "capital" | "sede" | "regiao";
  /** Realms trading in this Feira (cluster members; one for capital/sede). */
  memberPolities?: PolityId[];
  /** GOOD_COUNT: the Feira's store (seat celeiro or member ledgers) and what may leave it (store − keep). */
  stock?: Float32Array;
  surplus?: Float32Array;
  /** Last full month: units passing THROUGH (transit), leaving (origin), arriving (destination). */
  throughput?: number;
  originVol?: number;
  destVol?: number;
  /** Last full month: tolls and transit taxes the owner collected here (moedas). */
  tollIncome?: number;
  /** Feira ids joined by an open edge. */
  links?: number[];
  /** 0 none, 1 regional hub, 2 world hub. */
  hubTier?: 0 | 1 | 2;
  /** Distinct goods in stock above the minimum (variety) and the merchants' monthly capacity (units). */
  variety?: number;
  merchantCap?: number;
}

/** Why a Rota da Coroa is not moving goods (or "ok"). */
export type CrownRouteReason = "ok" | "paused" | "noSurplus" | "noPath" | "noWealth" | "war" | "gone";

/** M5 Teia (docs/M5-TEIA-SPEC.md §5): one Rota da Coroa (internal route between two own Feiras). */
export interface CrownRouteView {
  id: number;
  polityId: PolityId;
  good: GoodId;
  /** Units/month asked. */
  qty: number;
  fromFeira: SettlementId;
  toFeira: SettlementId;
  fromName: string;
  toName: string;
  fromLon: number;
  fromLat: number;
  toLon: number;
  toLat: number;
  /** Units moved / freight paid last run. */
  lastMoved: number;
  lastFreight: number;
  /** Effective web km of the current path (−1 = none). */
  km: number;
  /** Feira ids of the path, origin first (map mode Teia). */
  path: number[];
  paused: boolean;
  status: CrownRouteReason;
  createdDay: number;
  /** Created by the AI (its own realm only; the player never sees foreign routes). */
  ai: boolean;
}

/** M5 Teia: a node of the web (every Feira of the world). */
export interface TeiaNodeView {
  id: number;
  seatSettlementId: SettlementId;
  name: string;
  lon: number;
  lat: number;
  polityId: PolityId;
  color: number;
  seat: "capital" | "sede" | "regiao";
  hubTier: 0 | 1 | 2;
  throughput: number;
  /** origin + destination + transit units, last full month. */
  volume: number;
  tollIncome: number;
  memberPolities: PolityId[];
}

/** M5 Teia: an edge of the web. */
export interface TeiaEdgeView {
  a: number;
  b: number;
  mode: "terra" | "rio" | "mar";
  km: number;
  /** Units/month the edge carries before congestion. */
  cap: number;
  /** Units carried last full month (organic + Rotas da Coroa). */
  volume: number;
  open: boolean;
}

/** M5 Teia: the whole web for the map mode Teia and the UI previews (null in the snapshot = unchanged). */
export interface TeiaView {
  /** Bumped whenever nodes, edges, open flags or monthly volumes change. */
  version: number;
  nodes: TeiaNodeView[];
  edges: TeiaEdgeView[];
  /** Viewer's own Feira ids (capital first), and rows of effective web km own → every node: km[i × nodes.length + j] for ownIds[i] → nodes[j] (−1 = no path). */
  ownIds: number[];
  ownKm: Float32Array;
}

export interface TradeFlowView {
  /** Endpoints (hub positions). */
  fromLon: number;
  fromLat: number;
  toLon: number;
  toLat: number;
  good: GoodId;
  /** Units/month. */
  qty: number;
  kind: "terra" | "rio" | "mar" | "tratado";
  blocked: boolean;
}

export interface LotView {
  lot: number;
  /** −1 empty. */
  building: number;
  level: number;
  method: number;
  depositId: number;
  staff: number;
  eff: number;
  profit: number;
  /** 0..1 construction progress (1 = working). */
  progress: number;
  /** GDD §6h: obra points still to spend on the level being built (0 = working). */
  obraLeft?: number;
  owner: 0 | 1 | 2;
  /** Methods the realm may pick now (bit i = method i unlocked). */
  methodsMask: number;
}

export interface CityEconView {
  settlementId: SettlementId;
  name: string;
  feira: number;
  lots: LotView[];
  lotsMax: number;
  /** GOOD_COUNT each. */
  stock: Float32Array;
  produced: Float32Array;
  consumed: Float32Array;
  /** [camponês, artesão, letrado]. */
  strataPop: [number, number, number];
  sol: [number, number, number];
  wage: [number, number, number];
  employed: [number, number, number];
  instrucao: number;
  obraCap: number;
  /** Area potentials 0..1 (AREA_POTENTIAL order). */
  area: number[];
  /** Deposits within reach (ids). */
  deposits: number[];
  /**
   * Per deposit (same order), the sim's build verdict: "ok", "freeLand", "otherRealm", "noReserve",
   * "hidden" (needs an Idea), "inactive" (Saara Verde gone) or "otherTown:<name>" (worked by that town).
   */
  depositWhy?: string[];
  /** M5 Teia: id and name of the Feira this town belongs to (web node; 0 = none yet → capital Feira). */
  feiraNode?: number;
  feiraName?: string;
}

export interface BudgetView {
  /** Moedas last month. */
  income: { capitacao: number; comercio: number; producao: number; bens: number; tratados: number; terra: number };
  expense: {
    subsidios: number;
    /** Army upkeep (war module) + unit wages booked as "soldo" (M5). */
    exercito: number;
    obras: number;
    tratados: number;
    corte: number;
    /** M5: unit/ship upkeep booked as "manutencao". */
    manutencao?: number;
    /** M5: education sector spending (schools, masters, scribes). */
    educacao?: number;
    /** M5 Teia: freight of Rotas da Coroa and of treaties this realm imports (freight.ts). National-stock build freight goes to "obras". */
    fretes?: number;
  };
  /**
   * Tesouro moves outside the lines above, last month (moedas/month). Kept apart so the line maps stay
   * stable; `net` includes them, so net = the Tesouro's real change over the month.
   * - coroa (≥ 0): profit of the crown's own workshops and institutions ("Oficinas da Coroa");
   * - saques (≥ 0): conquest loot of town stores and war plunder ("Tributos e saques");
   * - ordens (≥ 0 spent, < 0 taken back): the realm's own orders paid from the Tesouro (raising hosts,
   *   colonists, reliquaries, coffers of a town) ("Ordens do reino");
   * - outras (signed): whatever else moved the Tesouro (the rest of the real change; + income, − expense).
   */
  extra?: { coroa: number; saques: number; ordens: number; outras: number };
  treasury: number;
  net: number;
}

export interface TaxView {
  /** GOOD_COUNT, −500..+500. */
  goodRate: Int16Array;
  /** Head-tax level 0..4 per stratum. */
  stratum: [number, number, number];
  tariff: number;
  production: number;
  /**
   * GOOD_COUNT: value (moedas/month, capital Feira price) of each good bought/used in the realm last
   * month (pops' baskets, workshop inputs and tools, building materials, army goods): the sales-tax base.
   */
  soldValue: Float32Array;
  /** Share of the asked-for producer subsidies actually paid last month (1 = full, < 1 = cut, Tesouro empty). */
  incentivePaid: number;
}

/** Monthly series, oldest first, length n ≤ HISTORY_MONTHS (per-good arrays are n × GOOD_COUNT row-major). */
export interface EconHistory {
  n: number;
  /** Day each sample was taken. */
  day: Int32Array;
  treasury: Float32Array;
  income: Float32Array;
  expense: Float32Array;
  /** n × 3. */
  strataPop: Float32Array;
  sol: Float32Array;
  instrucao: Float32Array;
  armySupply: Float32Array;
  /** n × GOOD_COUNT: capital Feira price, realm production, consumption, stock. */
  price: Float32Array;
  produced: Float32Array;
  consumed: Float32Array;
  stock: Float32Array;
}

/** Per-settlement scalars for the map modes Prosperidade / Instrução / Feiras (all visible settlements). */
export interface EconMapScalars {
  /** Settlement ids, ascending. */
  ids: Uint32Array;
  /** Mean SoL 0..10 (pop-weighted). */
  sol: Float32Array;
  instrucao: Float32Array;
  feira: Uint16Array;
  /** Feira colors by Feira id (index = id). */
  feiraColor: Uint32Array;
}

export interface DepositView {
  id: number;
  good: GoodId;
  lon: number;
  lat: number;
  richness: number;
  /** 0..1 left (1 for renewable). */
  left: number;
  exploited: boolean;
  exhausted: boolean;
}

export interface EconSnapshot {
  /** Viewer realm (0 = spectator: only map-level data). */
  polityId: PolityId;
  /** Economic month index (floor(day / 30)). */
  month: number;
  treasury: number;
  budget: BudgetView | null;
  /** Live forecast: last month re-taxed at today's rates/levels (null = unchanged since the close). */
  forecast?: BudgetView | null;
  taxes: TaxView | null;
  /** Realm totals, GOOD_COUNT each. */
  stock: Float32Array;
  produced: Float32Array;
  consumed: Float32Array;
  /** Realm pop per stratum and mean SoL / instruction. */
  strataPop: [number, number, number];
  sol: [number, number, number];
  instrucao: number;
  armySupply: number;
  /** Viewer's Feiras + neighbouring ones it trades with. */
  feiras: FeiraView[];
  /** Player-realm cities (null = unchanged since the previous snapshot). */
  cities: CityEconView[] | null;
  /** Revealed deposits (null = unchanged). */
  deposits: DepositView[] | null;
  /** Strongest flows for the map (≤ 200). */
  flows: TradeFlowView[];
  treaties: TreatyView[];
  /** Null = unchanged (new sample once per economic month). */
  history: EconHistory | null;
  /** Null = unchanged (refreshed once per economic month). */
  map: EconMapScalars | null;
  /** Ideas-unlocked methods since the previous snapshot (UI toast). */
  unlocked: { building: number; method: number }[];
  /** Worker perf of the economy (ms per day, mean). */
  msPerDay: number;
  /** M5 Orçamento por setor (BUDGET_SECTORS order); null for a spectator. */
  sectors?: BudgetSectorView[] | null;
  /** M5 Teia: the web of Feiras (null / absent = unchanged since the previous snapshot). */
  teia?: TeiaView | null;
  /** M5 Teia: the viewer's Rotas da Coroa (every snapshot; few). */
  crownRoutes?: CrownRouteView[];
}
