/**
 * M1 "Atlas Vivo" simulation contracts (docs/M1-SPEC.md §4). Owned by the architect.
 * Pure types + small constant tables: no DOM, no three.js, no runtime side effects. Imported by the
 * worker, the Node harness, the renderer and the HUD alike.
 *
 * Fields may be ADDED (optional first, then required once every producer fills them); never renamed
 * or removed during M1. Units: lon/lat degrees, days = game days since 4000 a.S. day 0, km, people.
 */
import type { NoticeCategory } from "../core/types";
import type { RascunhoKind } from "../core/names";

export type { RascunhoKind };

// M2a "A Coroa" contracts live in ./crownTypes (docs/M2-SPEC.md §4); import them from here.
export * from "./crownTypes";
import type {
  ArmyInfo,
  ArmyRoute,
  BattleInfo,
  DynastyInfo,
  OrderRecord,
  PeaceOffer,
  RealmEconomy,
  RoutePlan,
  RouteQuery,
  SiegeInfo,
  SocietyBridge,
  StateCodec,
  WarAlert,
  WarInfo,
} from "./crownTypes";

// ---------------------------------------------------------------------------------------------
// Grid
// ---------------------------------------------------------------------------------------------

/** Simulation grid: equirectangular, pixel-is-area, row 0 = north (lat 90), column 0 = lon −180. */
export const SIM_W = 1024;
export const SIM_H = 512;
export const SIM_CELLS = SIM_W * SIM_H;
/** Degrees per cell (both axes). */
export const SIM_CELL_DEG = 360 / SIM_W;
/** North–south size of a cell, km (R = 6371 km). East–west size = SIM_CELL_KM_Y · cos(lat) (see cellKmX). */
export const SIM_CELL_KM_Y = (Math.PI * 6371) / SIM_H;
/** Rows outside the playable crop (80°N–58°S) are inert (never owned, never settled). */
export const SIM_LAT_NORTH = 80;
export const SIM_LAT_SOUTH = -58;

/** Cell index of a lon/lat (lon wraps). Pure helper shared by every module. */
export function simCellOf(lon: number, lat: number): number {
  let x = Math.floor(((lon + 180) / 360) * SIM_W) % SIM_W;
  if (x < 0) x += SIM_W;
  const y = Math.min(SIM_H - 1, Math.max(0, Math.floor(((90 - lat) / 180) * SIM_H)));
  return y * SIM_W + x;
}
/** Centre lon of a cell. */
export function simLonOf(cell: number): number {
  return -180 + ((cell % SIM_W) + 0.5) * SIM_CELL_DEG;
}
/** Centre lat of a cell. */
export function simLatOf(cell: number): number {
  return 90 - (Math.floor(cell / SIM_W) + 0.5) * SIM_CELL_DEG;
}

/** Terrain classes of the influence cost table (GDD §3 "Fronteiras de tinta viva"). */
export const TERRAIN = {
  sea: 0,
  lake: 1,
  plain: 2,
  forest: 3,
  hills: 4,
  marsh: 5,
  desert: 6,
  mountain: 7,
  glacier: 8,
  tundra: 9,
} as const;
export type TerrainClass = (typeof TERRAIN)[keyof typeof TERRAIN];

/** Entry cost by terrain class (base 10). Sea/lake 255 = impassable on foot (shallow coast 20 needs navigation: M2). */
export const TERRAIN_COST: Record<TerrainClass, number> = {
  0: 255,
  1: 255,
  2: 10,
  3: 16,
  4: 22,
  5: 25,
  6: 30,
  7: 45,
  8: 90,
  9: 18,
};
/** Cost multipliers / additions (GDD §3). */
export const COST_ALONG_RIVER = 0.6;
export const COST_CROSS_RIVER = 15;
export const COST_ROAD = 0.4;
/** Veios are the magic roads of the era (GDD §8): influence and travel are faster on them. */
export const COST_ALONG_VEIO = 0.7;

// ---------------------------------------------------------------------------------------------
// Time cadence (GDD §2)
// ---------------------------------------------------------------------------------------------

/** 1 tick = 1 day. Influence field every 5 days; economy/loyalty monthly; demography/identity yearly. */
export const INFLUENCE_EVERY_DAYS = 5;
/** Last simulated day: Year 0 (the Silêncio) begins at this day. */
export const SILENCE_DAY = 4000 * 365;
/** The Minguante: the Lacuna appears and Nascentes start to fade (GDD §8). */
export const MINGUANTE_YEAR_AS = 500;

// ---------------------------------------------------------------------------------------------
// Ids
// ---------------------------------------------------------------------------------------------

/** 1..65535, never reused in a run; 0 = none. Fits the Uint16 owner field. */
export type PolityId = number;
export type SettlementId = number;
export type CultureId = number;
export type LanguageId = number;
export type NumeId = number;
/** The polity id of the root band of a lineage (the band and every polity that descends from it). */
export type LineageId = number;
export const NO_POLITY = 0;
export const MAX_POLITY_ID = 65535;

// ---------------------------------------------------------------------------------------------
// Polities (GDD §4 "Estágios")
// ---------------------------------------------------------------------------------------------

export type PolityStage = "band" | "tribe" | "chiefdom" | "kingdom" | "empire";
export const POLITY_STAGES: readonly PolityStage[] = ["band", "tribe", "chiefdom", "kingdom", "empire"];
export const POLITY_STAGE_INDEX: Record<PolityStage, number> = { band: 0, tribe: 1, chiefdom: 2, kingdom: 3, empire: 4 };
export const POLITY_STAGE_LABEL: Record<PolityStage, string> = {
  band: "Bando",
  tribe: "Tribo",
  chiefdom: "Chefia",
  kingdom: "Reino",
  empire: "Império",
};
/** Authority reach in travel days per stage (GDD §3 "Autoridade"); bands roam (reach 3). */
export const STAGE_REACH_DAYS: Record<PolityStage, number> = { band: 3, tribe: 6, chiefdom: 10, kingdom: 18, empire: 35 };

/** How a polity came to be. M1 "must" kinds first; the rest are reserved for M2/M3. */
export type BirthKind =
  | "seed" // one of the ~150 bands of 4000 a.S.
  | "exodus" // overpopulated band splits off 150–600 km away
  | "tribalUnion" // 3+ tribes of one culture → stamp
  | "secession" // loyalty < 25 for 5 years → crack
  | "collapse" // legitimacy < 20 and size > 1.5× capacity → 3–8 successors
  | "colony" // AI colonization of empty fertile land
  | "arrival" // GDD §4 "Povos que chegam": a wandering people that founded its own band outside a civ
  | "federation"
  | "personalUnion"
  | "independence"
  | "succession"
  | "steppe"
  | "warlord"
  | "prophet";

/** Birth kinds that count toward the M1 exit criterion (≥ 30 civ births). */
export const CIV_BIRTH_KINDS: readonly BirthKind[] = ["exodus", "tribalUnion", "secession", "collapse", "colony", "arrival"];

/** sRGB 0..255. */
export type RGB = [number, number, number];

/** OKLCH: L 0..1, C 0..~0.37, h degrees 0..360. */
export interface Oklch {
  l: number;
  c: number;
  h: number;
}

/**
 * Curved label along a polity's spine (GDD §3 "rótulos curvos"). Points are a smooth spine through the
 * territory (2..5 points, lon UNWRAPPED so the path never jumps at ±180), drawn as a Catmull-Rom curve.
 * Letters are laid in world space (fixed km height `sizeKm`), so the label grows with the territory.
 */
export interface LabelSpec {
  points: [number, number][];
  /** Cap height of the letters, km. */
  sizeKm: number;
  /** Text shown (upper case short name, e.g. "TORUMA"). */
  text: string;
}

export interface PolityInfo {
  id: PolityId;
  /** Polity it split from / was founded by (0 for seed bands). */
  parentId: PolityId;
  lineageId: LineageId;
  cultureId: CultureId;
  languageId: LanguageId;
  /** The civ's Nume (0 = none yet). */
  numeId: NumeId;
  stage: PolityStage;
  birth: BirthKind;
  bornDay: number;
  /** Root in the civ's language, e.g. "Toruma". */
  root: string;
  /** Full pt-BR name with descriptor: "Reino de Toruma", "Liga Livre de Vessa", "Nova Karum". */
  name: string;
  /** Short label text: "Toruma". */
  shortName: string;
  /** Final display colour, sRGB (render uses this). */
  color: RGB;
  colorOklch: Oklch;
  flag: FlagSpec;
  capitalId: SettlementId;
  capitalLon: number;
  capitalLat: number;
  pop: number;
  /** Owned cells. */
  area: number;
  settlements: number;
  /** Lume stock (abstract units) and yearly income from captured Nascentes. */
  lume: number;
  lumeIncome: number;
  /** 0..100. */
  legitimacy: number;
  /** 0..100. */
  cohesion: number;
  /** 0..1 mean loyalty deficit of its settlements: drives the "fermentando" glow (prenúncio). */
  unrest: number;
  /** null when too small for a label (bands, 1-cell tribes). */
  label: LabelSpec | null;
}

// ---------------------------------------------------------------------------------------------
// Settlements (GDD §6; render stages GDD §9 "Cidades")
// ---------------------------------------------------------------------------------------------

/** 0 acampamento (200) · 1 aldeia (1k) · 2 vila (5k) · 3 cidade (20k) · 4 grande cidade / capital (80k). */
export type SettlementStage = 0 | 1 | 2 | 3 | 4;
export const SETTLEMENT_STAGE_POP: readonly number[] = [200, 1000, 5000, 20000, 80000];
export const SETTLEMENT_STAGE_LABEL: readonly string[] = ["Acampamento", "Aldeia", "Vila", "Cidade", "Grande Cidade"];

/** Settlement flags (bit set in SettlementBlock.flags). */
export const SETTLEMENT_FLAG = {
  capital: 1,
  /** Moving band camp (stage 0 only). */
  mobile: 2,
  coastal: 4,
  river: 8,
  /** Has a temple of the civ's Nume. */
  temple: 16,
  /** Grew a stage within the last year (render plays the growth animation). */
  grew: 32,
  /** Near a captured Nascente. */
  lume: 64,
} as const;

/** Building style the city miniatures use (GDD §9: adobe, timber, stilts, stone…). */
export type SettlementStyle = "adobe" | "timber" | "stilts" | "stone" | "hide" | "reed";
export const SETTLEMENT_STYLES: readonly SettlementStyle[] = ["adobe", "timber", "stilts", "stone", "hide", "reed"];

/**
 * Settlements as structure-of-arrays (transferable). Entry i is valid for i < count.
 * Sorted by id ascending (stable order for render instancing).
 */
export interface SettlementBlock {
  count: number;
  id: Uint32Array;
  lon: Float32Array;
  lat: Float32Array;
  stage: Uint8Array;
  pop: Float32Array;
  polityId: Uint16Array;
  cultureId: Uint16Array;
  /** Index into SETTLEMENT_STYLES. */
  style: Uint8Array;
  /** SETTLEMENT_FLAG bits. */
  flags: Uint8Array;
  /** Day it was founded (for the founding animation and the Chronicle). */
  foundedDay: Float64Array;
}

/** Names are not in the hot SoA block: they come with `settlementNames` deltas. */
export interface SettlementName {
  id: SettlementId;
  name: string;
}

// ---------------------------------------------------------------------------------------------
// Identity: cultures, languages, flags, Numes (GDD §4 "Identidade procedural", §8)
// ---------------------------------------------------------------------------------------------

export interface CultureInfo {
  id: CultureId;
  parentId: CultureId;
  languageId: LanguageId;
  /** pt-BR people name, e.g. "os toruma". */
  name: string;
  /** Adjective, e.g. "torumano". */
  adjective: string;
  color: RGB;
  hearthLon: number;
  hearthLat: number;
  bornDay: number;
}

export interface LanguageInfo {
  id: LanguageId;
  parentId: LanguageId;
  /** pt-BR name of the language: "torumês". */
  name: string;
  /** Seed of the phonology (names.ts Language). */
  seed: number;
  /** Sound changes applied at the split, human-readable ("p→f", "queda da vogal final"). */
  soundChanges: string[];
  /** A few sample words (root → daughter forms in the Civ card). */
  sample: string[];
}

/** Heraldic division (no crosses: avoids real national/religious flags; see FLAG rules in M1-SPEC). */
export type FlagDivision =
  | "plain"
  | "perPale"
  | "perFess"
  | "perBend"
  | "perBendSinister"
  | "perChevron"
  | "perSaltire"
  | "quarterly"
  | "tiercedPale"
  | "tiercedFess"
  | "chief"
  | "base"
  | "bordure"
  | "gyronny"
  | "wavy";
export const FLAG_DIVISIONS: readonly FlagDivision[] = [
  "plain",
  "perPale",
  "perFess",
  "perBend",
  "perBendSinister",
  "perChevron",
  "perSaltire",
  "quarterly",
  "tiercedPale",
  "tiercedFess",
  "chief",
  "base",
  "bordure",
  "gyronny",
  "wavy",
];

/** Tinctures (sRGB) of the illuminated palette; FlagSpec stores indices. */
export const FLAG_TINCTURES: readonly { id: string; label: string; rgb: RGB; metal: boolean }[] = [
  { id: "ouro", label: "ouro", rgb: [226, 178, 64], metal: true },
  { id: "prata", label: "prata", rgb: [236, 232, 220], metal: true },
  { id: "vermelhao", label: "vermelhão", rgb: [196, 52, 38], metal: false },
  { id: "lapis", label: "lápis-lazúli", rgb: [38, 70, 158], metal: false },
  { id: "malaquita", label: "malaquita", rgb: [36, 128, 82], metal: false },
  { id: "purpura", label: "púrpura", rgb: [112, 44, 120], metal: false },
  { id: "ferrugem", label: "ferrugem", rgb: [150, 78, 36], metal: false },
  { id: "negro", label: "negro", rgb: [34, 30, 34], metal: false },
  { id: "turquesa", label: "turquesa", rgb: [32, 150, 160], metal: false },
  { id: "ocre", label: "ocre", rgb: [196, 140, 58], metal: false },
];

/**
 * ~40 vector charges (glyphs). ui-audio draws each as SVG; sim-society picks them.
 * Deliberately excluded (hate/real-symbol filter, GDD §4): any cross or hooked cross, double lightning
 * runes, crescent+star together, six-pointed star, hammer+sickle, real religious emblems.
 */
export type FlagGlyph =
  | "sol"
  | "solRaiado"
  | "crescente"
  | "estrelaOito"
  | "olho"
  | "onda"
  | "ondas"
  | "montanha"
  | "picos"
  | "arvore"
  | "pinheiro"
  | "espiga"
  | "folha"
  | "flor"
  | "lotus"
  | "concha"
  | "peixe"
  | "serpente"
  | "cervo"
  | "touro"
  | "cavalo"
  | "lobo"
  | "urso"
  | "falcao"
  | "coruja"
  | "garca"
  | "escaravelho"
  | "torre"
  | "portal"
  | "coroa"
  | "lanca"
  | "arco"
  | "machado"
  | "roda"
  | "chama"
  | "gota"
  | "chave"
  | "anel"
  | "nascente"
  | "veio";
export const FLAG_GLYPHS: readonly FlagGlyph[] = [
  "sol",
  "solRaiado",
  "crescente",
  "estrelaOito",
  "olho",
  "onda",
  "ondas",
  "montanha",
  "picos",
  "arvore",
  "pinheiro",
  "espiga",
  "folha",
  "flor",
  "lotus",
  "concha",
  "peixe",
  "serpente",
  "cervo",
  "touro",
  "cavalo",
  "lobo",
  "urso",
  "falcao",
  "coruja",
  "garca",
  "escaravelho",
  "torre",
  "portal",
  "coroa",
  "lanca",
  "arco",
  "machado",
  "roda",
  "chama",
  "gota",
  "chave",
  "anel",
  "nascente",
  "veio",
];

export interface FlagCharge {
  glyph: FlagGlyph;
  /** Index into FLAG_TINCTURES. */
  tincture: number;
  position: "center" | "canton" | "chief" | "fly" | "hoist";
  count: 1 | 2 | 3;
  /** M5: procedural symbol id (src/ui/hud/flags/symbols.ts, 500+); `glyph` stays as the legacy look-alike. */
  sym?: number;
}

/**
 * Hereditary flag (GDD §4). Rebels invert tinctures, unions quarter (division "quarterly" with the
 * parents in `quarters`), colonies carry the mother in the canton. Before ~1500 a.S. flags are
 * totemic standards (`totemic`: drawn as a pole with a pennant and the charge as a carved emblem).
 */
export interface FlagSpec {
  division: FlagDivision;
  /** 2–3 indices into FLAG_TINCTURES (field colours in division order). */
  tinctures: number[];
  charge: FlagCharge | null;
  /** Colony: the mother's flag in the canton (depth ≤ 1: a canton never has a canton). */
  canton?: FlagSpec;
  /** Union: up to 4 parent flags quartered (depth ≤ 1). */
  quarters?: FlagSpec[];
  totemic: boolean;
  /** M5 flag generator extras (all optional: older saves render as before). */
  v?: number;
  ordinary?: FlagOrdinary;
  border?: FlagBorder;
  arms?: FlagArms;
}

/** M5: band over the field (pale, fess, bend…) with a line style. */
export interface FlagOrdinary {
  kind: "pale" | "fess" | "bend" | "bendSinister" | "chevron" | "twoBars" | "twoPales" | "orle" | "pile";
  line: "straight" | "wavy" | "indented" | "embattled";
  tincture: number;
}
/** M5: edge border around the flag. */
export interface FlagBorder {
  kind: "plain" | "indented" | "compony" | "bezants" | "engrailed";
  tincture: number;
  /** Second tincture (compony squares / bezants). */
  tincture2: number;
}
/** M5: coat of arms (escutcheon) centred on the flag, optionally crowned; holds the charge. */
export interface FlagArms {
  shield: "heater" | "round" | "iberian" | "kite" | "oval" | "lozenge" | "french";
  /** Escutcheon field tincture (the charge sits on it). */
  field: number;
  /** Optional second field tincture (escutcheon divided per pale/fess/chief). */
  field2?: number;
  div?: "perPale" | "perFess" | "chief";
  /** Crown symbol id (symbols.ts "coroa" family) or -1. */
  crown: number;
  crownTincture: number;
  /** Laurel/wreath behind the shield. */
  wreath?: boolean;
}

export type NumeState = "vivo" | "apagado";
export interface NumeInfo {
  id: NumeId;
  parentId: NumeId;
  /** Name in the people's language: "Ormah". */
  name: string;
  /** pt-BR epithet from the Nascente's domain: "Senhora das Marés". */
  epithet: string;
  /** "Ormah, Senhora das Marés". */
  fullName: string;
  nascenteId: number;
  cultureId: CultureId;
  /** Polities that worship it (the civ that holds it first, then daughters). */
  polityIds: PolityId[];
  bornDay: number;
  /** 0..1. */
  vigor: number;
  /** Seed for the constellation shape (atmosphere/sky draw it). */
  constellationSeed: number;
  state: NumeState;
}

// ---------------------------------------------------------------------------------------------
// Lume (GDD §8)
// ---------------------------------------------------------------------------------------------

export type NascenteLiveState = "plena" | "capturada" | "esgotando" | "apagada";
/** Live state of a real Nascente (ids from public/data/nascentes.json). */
export interface NascenteLive {
  id: number;
  /** Current power 0..1 relative to its baked `power` (1 = full, 0 = dark). */
  live: number;
  /** Polity whose territory holds it (0 = free). */
  holder: PolityId;
  state: NascenteLiveState;
  /** Day it will relight (apagada), or 0. */
  relightDay: number;
}

// ---------------------------------------------------------------------------------------------
// Ermos and Rascunhos (GDD §8)
// ---------------------------------------------------------------------------------------------

export interface ErmoInfo {
  id: number;
  /** Procedural pt-BR name ("Ermo de Vathu"). */
  name: string;
  lon: number;
  lat: number;
  cells: number;
}

export interface RascunhoInfo {
  id: number;
  kind: RascunhoKind;
  /** "a Serpe-Abissal de Ithra". */
  name: string;
  lon: number;
  lat: number;
  ermoId: number;
  /** Heading of the sculpture, degrees (fixed). */
  headingDeg: number;
  /** Fixed world size: footprint km (render draws exactly this). */
  sizeKm: number;
}

// ---------------------------------------------------------------------------------------------
// Chronicle (GDD §4 "Crônica")
// ---------------------------------------------------------------------------------------------

export type ChronicleEventType =
  | "exodus"
  | "tribalUnion"
  | "secession"
  | "collapse"
  | "colony"
  /** GDD §4 "Povos que chegam": a new people appears and starts migrating ("Chegam os X às margens de Y"). */
  | "arrivalComing"
  /** The arrivals settled on the border strip of a civ (minority patch): "Os X se assentam na fronteira de Y". */
  | "arrivalSettled"
  /** The arrivals founded their own independent band: "Os X fundam um povo novo". */
  | "arrivalFounded"
  | "stageUp"
  | "stageDown"
  | "polityEnd"
  | "cityFounded"
  | "cityGrew"
  | "capitalMoved"
  | "unrest"
  | "cultureSplit"
  | "languageSplit"
  | "numeBorn"
  | "numeSplit"
  | "numeFaded"
  | "nascenteCaptured"
  | "nascenteDepleted"
  | "nascenteRelit"
  | "lacuna"
  | "minguante"
  | "silence"
  // ---- M2a "A Coroa" (docs/M2-SPEC.md §4.6) ----
  /** The player's dynasty is founded (ceremony "Nasce um povo"). */
  | "dynastyFounded"
  /** The ruler of the player's house died (Leis do Tempo: succession). */
  | "rulerDied"
  /** The heir takes the throne. */
  | "rulerCrowned"
  /** The dynasty follows its heir into another polity of the lineage (realm split / fell). */
  | "heirFollowed"
  /** No polity of the lineage is left: the house ends (GDD §5 "Fim só quando a linhagem se extingue"). */
  | "lineageExtinct"
  | "warDeclared"
  | "peace"
  /** A battle ended (named landmark: "Batalha do Vau Cinzento"). */
  | "battle"
  | "siegeBegan"
  | "siegeFell"
  | "siegeLifted"
  /** Colonists founded an aldeia for their realm. */
  | "colonyFounded"
  /** A Prodígio was worked (Tormenta, Tremor). */
  | "prodigy"
  // ---- M2b "o Lume" (sim-lume) ----
  /** A Profecia was spoken (the vision's own category: war / omen / succession…). */
  | "prophecy"
  /** A hero rose from an army's deeds. */
  | "heroBorn"
  /** A hero died (a Semideus leaves a tomb). */
  | "heroDied"
  /** A Rascunho was hunted or tamed (or the attempt failed). */
  | "rascunhoHunt"
  /** A Relicário was raised in a cidade. */
  | "reliquaryBuilt"
  // ---- M2b crown (sim-crown) ----
  /** A ruler proclaimed himself Rei-Nume. */
  | "reiNume"
  /** The Mandato at a succession: granted, sought at the Nascente, renounced or lost. */
  | "mandato"
  /** The Juramento do Silêncio (Year 0). */
  | "oath"
  // ---- M3 "Profundidade" (sim-crown, crown/realm.ts) ----
  /** A pretender split the realm on a weak succession (Guerra de Sucessão). */
  | "civilWar"
  /** Two houses married (no war between them while it lasts). */
  | "marriage"
  /** A married line died without heir: the other house inherits its realm. */
  | "personalUnion"
  /** Small realms of one culture leagued against a giant. */
  | "federation"
  /** Distant colonies broke away (or were granted freedom) into a new realm. */
  | "independence"
  // ---- M3 eras (sim-eras) ----
  /** Saara Verde drying milestones. */
  | "saara"
  /** A world-era omen (stored Lume starts to evaporate in the Minguante). */
  | "eraOmen"
  /** The Elipse (~300 a.S.). */
  | "elipse"
  /** The Século Calado begins (100 a.S.). */
  | "seculoCalado"
  /** An oracle falls silent (one per decade of the Século Calado). */
  | "oracleSilenced"
  // ---- M4 "O Mercado" (economy events, see economy/types.ts EconEvent) ----
  /** Hunger: survival basket unmet for a whole month in a settlement. */
  | "famineEcon"
  | "priceSpike"
  | "routeClosed"
  /** First arrival of a good in a realm. */
  | "goodArrived"
  | "depositExhausted"
  | "tradeTreaty"
  // ---- M5 diplomacy (sim-diplo, crown/relations.ts + events.ts) ----
  /** A diplomatic treaty signed or broken (mapShare, openBorders, alliance, portShare). */
  | "diploTreaty"
  /** An ally answered (or refused) a call to arms. */
  | "allianceCall"
  /** A decision event the realm answered. */
  | "decision"
  /** M5 research: the player's realm finished an Idea ("Pesquisa concluída"). */
  | "researchDone";

export type CauseKind =
  | "overpopulation"
  | "distance"
  | "culture"
  | "overextension"
  | "legitimacy"
  | "externalThreat"
  | "dominantLeader"
  | "fertileLand"
  | "lume"
  | "famine"
  | "tribute"
  | "growth"
  | "faith"
  | "fate"
  // ---- M2a ----
  | "war"
  | "siege"
  | "treaty"
  | "succession"
  // ---- M4 ----
  | "market";

export interface ChronicleCause {
  kind: CauseKind;
  /** pt-BR clause used by the template, e.g. "cansadas do tributo de Karum". */
  text: string;
  /** 0..1 relative weight (UI sorts causes by it). */
  weight: number;
}

export interface ChronicleEvent {
  /** Monotonic per run. */
  id: number;
  day: number;
  yearAS: number;
  type: ChronicleEventType;
  /** Main actors, polity ids (first = protagonist: the newborn, the rebel, the founder). */
  actors: PolityId[];
  /** Names of the actors AT THE TIME (polities get renamed/die later). */
  actorNames: string[];
  /** Lineages touched (to decide whether it concerns the followed band). */
  lineages: LineageId[];
  place: { lon: number; lat: number; name: string };
  causes: ChronicleCause[];
  /** Short pt-BR title for notices: "Nasce o Reino de Toruma". */
  title: string;
  /** Full pt-BR sentence (GDD §4 example style). */
  text: string;
  /** 0 trivia · 1 minor · 2 notable · 3 major. Notices and auto-pauses only for ≥ 2 (see M1-SPEC). */
  importance: 0 | 1 | 2 | 3;
  /** Suggested Leis do Tempo category when it concerns the followed lineage (else "distant"). */
  category: NoticeCategory;
}

/** Chronicle event types that are civ births (notices + stamp/crack/horn sounds). */
export const BIRTH_EVENT_TYPES: readonly ChronicleEventType[] = ["exodus", "tribalUnion", "secession", "collapse", "colony", "arrivalFounded"];
/** GDD §4 "Povos que chegam" event types (UI/audio may style them as one family). */
export const ARRIVAL_EVENT_TYPES: readonly ChronicleEventType[] = ["arrivalComing", "arrivalSettled", "arrivalFounded"];

/**
 * A people on the move (GDD §4 "Povos que chegam"): render a moving camp at (lon, lat) and a dotted
 * trail from (fromLon, fromLat) through it toward (toLon, toLat). Listed while migrating only.
 */
export interface ArrivalInfo {
  /** The wandering band's own polity (alive while it migrates). */
  polityId: PolityId;
  /** Its camp settlement (also in SettlementBlock as a stage-0 camp). */
  settlementId: number;
  /** pt-BR people name, e.g. "os Toruma". */
  people: string;
  cultureId: number;
  color: RGB;
  lon: number;
  lat: number;
  fromLon: number;
  fromLat: number;
  toLon: number;
  toLat: number;
  /** 0..1 along the trek (distance covered / total). */
  progress: number;
  startDay: number;
  /** Civ whose border they head for (0 = empty land far from everyone). */
  hostId: PolityId;
  /** "join": will settle on the host's border strip; "found": will found a new independent people. */
  intent: "join" | "found";
}

// ---------------------------------------------------------------------------------------------
// Influence field texture (render-political input)
// ---------------------------------------------------------------------------------------------

/**
 * The field texture, RGBA8 SIM_W×SIM_H (row 0 = north), uploaded NEAREST, no colour conversion:
 *  R = owner polity id low byte, G = owner high byte (owner = R + 256·G, 0 = unowned),
 *  B = control strength 0..255 (ctrl / FIELD_CTRL_SCALE, saturating),
 *  A = FIELD_FLAG bits.
 */
export const FIELD_CTRL_SCALE = 1;
export const FIELD_FLAG = {
  /** A challenger is within ±20% (GDD: drawn hatched, half income). */
  contested: 1,
  /** ctrl ≥ 100: núcleo. */
  core: 2,
  /** ctrl < 25: fronteira. */
  frontier: 4,
  /** Owner changed since the previous snapshot (render starts the wet-edge glow). */
  flipped: 8,
  /** Owner changed by an instant political transfer (secession → crack, union → stamp). */
  transfer: 16,
  /** M2a: occupied by an enemy at war (occupier id in SimSnapshot.occupation), set/cleared by sim-war. */
  occupied: 32,
  /** Restless: the settlement owning this basin is fermenting (prenúncio glow). */
  unrest: 64,
  /** M2a: plundered land ("terra saqueada fica esgotada", GDD §7), set/cleared by sim-war. */
  ravaged: 128,
} as const;

/** Map modes (GDD §2 keyboard M; HUD toggle). */
// M4 (render-econ): + recursos / feiras / prosperidade / instrucao (render/economy)
// M5 Teia (docs/M5-TEIA-SPEC.md §11): + teia (the web of Feiras, tolls and Rotas da Coroa)
// GDD §6f: + revolta (every city territory painted green → red by its revolt %, render/territory)
export type MapMode = "reinos" | "culturas" | "lume" | "fe" | "recursos" | "feiras" | "teia" | "prosperidade" | "instrucao" | "revolta";
export const MAP_MODES: readonly MapMode[] = ["reinos", "culturas", "lume", "fe", "recursos", "feiras", "teia", "prosperidade", "instrucao", "revolta"];
export const MAP_MODE_LABEL: Record<MapMode, string> = {
  reinos: "Reinos",
  culturas: "Culturas",
  lume: "Lume",
  fe: "Fé",
  recursos: "Recursos",
  feiras: "Feiras",
  teia: "Teia",
  prosperidade: "Prosperidade",
  instrucao: "Instrução",
  revolta: "Revolta",
};

// ---------------------------------------------------------------------------------------------
// Political transfers (stamp / crack animations)
// ---------------------------------------------------------------------------------------------

/** An instant transfer of land (GDD §3: "reatribui instantaneamente a bacia… com animação"). */
export interface TransferFx {
  kind: "stamp" | "crack";
  day: number;
  /** New polity (union / rebel). */
  polityId: PolityId;
  /** Previous owners (union: the merged tribes; crack: the mother). */
  fromIds: PolityId[];
  /** Centre of the effect (capital of the newborn). */
  lon: number;
  lat: number;
  /** Approximate radius of the transferred basin, km. */
  radiusKm: number;
  /** Chronicle event that caused it. */
  eventId: number;
}

// ---------------------------------------------------------------------------------------------
// Legado (GDD §6, §8 "Fim do protótipo")
// ---------------------------------------------------------------------------------------------

export interface LegacyScore {
  lineageId: LineageId;
  /** Name of the lineage's largest/longest polity, for the screen title. */
  name: string;
  total: number;
  /** Sangue: people-years governed by the lineage. */
  sangue: number;
  /** Terra: area-years held. */
  terra: number;
  /** Filhas: daughter civs (+200 each + 5% of theirs). */
  filhas: number;
  /** Memória: cities founded (+50, ×3 if alive at the end), Numes born, Chronicle entries. */
  memoria: number;
  /** Fratura Resistida: secessions weathered, centuries of cohesion. */
  fratura: number;
  /** pt-BR lines for the screen ("Fundou 14 cidades; 6 ainda de pé no Silêncio"). */
  lines: string[];
}

// ---------------------------------------------------------------------------------------------
// Snapshot (worker → main)
// ---------------------------------------------------------------------------------------------

/** World-level clocks of the Lume timeline (GDD §8). */
export interface WorldClock {
  /** 0 before 500 a.S. → 1 at Year 0: radius/strength of the Lacuna in the sky. */
  lacuna: number;
  /** Total live Lume of the world 0..1 (sum of live Nascente power / baked). */
  lumeTotal: number;
  /** 0 until the Silêncio day is reached, then 1 (main-side director animates the sweep). */
  silenced: number;
}

/**
 * One snapshot of the simulation (protocol message "snapshot"). Buffers are transferred: after the
 * main thread has uploaded/consumed them it MUST return them with a "release" message (pool).
 * Fields marked "null = unchanged" are only sent when they changed since the previous snapshot.
 */
export interface SimSnapshot {
  /** Snapshot sequence number (1, 2, …). */
  seq: number;
  /** Whole simulated day this snapshot shows (the worker's clock). */
  day: number;
  yearAS: number;
  /** RGBA8 SIM_W×SIM_H influence field (see FIELD_FLAG). Always present. */
  field: Uint8Array;
  /** Union of rows/cols changed since the previous snapshot [x0, y0, x1, y1] inclusive, or null if none. */
  dirty: [number, number, number, number] | null;
  /** Culture id per cell (Uint16, SIM_W×SIM_H) — null = unchanged (sent at most yearly). */
  culture: Uint16Array | null;
  /** Explored mask of the followed lineage, Uint8 SIM_W×SIM_H (0 unexplored … 255 explored) — null = unchanged. */
  fog: Uint8Array | null;
  /** M5 sim-explore: polities the player's realm has discovered, sorted by id (unset = no player realm). */
  known?: PolityId[];
  /** Every alive polity, sorted by id. */
  polities: PolityInfo[];
  settlements: SettlementBlock;
  /** New or renamed settlements since the previous snapshot. */
  settlementNames: SettlementName[];
  /** Cultures / languages / Numes — null = unchanged. */
  cultures: CultureInfo[] | null;
  languages: LanguageInfo[] | null;
  numes: NumeInfo[] | null;
  /** All 135 Nascentes, id order. */
  nascentes: NascenteLive[];
  clock: WorldClock;
  /** Chronicle events since the previous snapshot (oldest first). */
  events: ChronicleEvent[];
  /** Stamp/crack animations triggered since the previous snapshot. */
  transfers: TransferFx[];
  /** Peoples migrating right now (GDD §4 "Povos que chegam"); always sent by the worker, may be absent in fakes. */
  arrivals?: ArrivalInfo[];
  /** The followed band/lineage as the worker knows it (0 = none chosen). */
  follow: { polityId: PolityId; lineageId: LineageId };
  /** Perf: mean worker ms per simulated day over the last second, and backlog in days. */
  perf: { msPerDay: number; msPerInfluenceTick: number; lagDays: number };

  // ---- M2a "A Coroa" (docs/M2-SPEC.md §3.2). Optional: fakes and stand-ins may omit them. ----
  /** Every live unit (armies + colonist columns), sorted by id. ArmyInfo.seen (view only) marks what the player sees. */
  armies?: ArmyInfo[];
  /** M5 sim-units: the player's queued unit builds (city window) — see war/units.ts. */
  unitBuilds?: import("./war/units").UnitBuildInfo[];
  /** M5 sim-units: the player's military units vs what its towns sustain (unit panel). */
  unitSupply?: { used: number; limit: number };
  /** M5 Passada B navy-core: every fleet (war/naval.ts FleetInfo) and the player's queued ship builds. */
  fleets?: import("./war/naval").FleetInfo[];
  shipBuilds?: import("./war/naval").ShipBuildInfo[];
  /** Routes whose rev changed since the previous snapshot (all of them in the first snapshot). */
  armyRoutes?: ArmyRoute[];
  /** Active battles (and ones that ended since the previous snapshot, state "ended", once). */
  battles?: BattleInfo[];
  /** Active sieges (fallen/lifted ones once). */
  sieges?: SiegeInfo[];
  wars?: WarInfo[];
  /** Player alerts since the previous snapshot (battle started, army arrived…), oldest first. One-shot. */
  alerts?: WarAlert[];
  /** Offers waiting for the player's answer (decision). */
  peaceOffers?: PeaceOffer[];
  /** Occupier polity per cell, Uint16 SIM_W×SIM_H (transferred, pooled) — null = unchanged. */
  occupation?: Uint16Array | null;
  /**
   * GDD §6f city territories: the town (settlement id) owning each cell, Int32 SIM_W×SIM_H (0 = no
   * town: unowned, band or stale) — null/absent = unchanged since the previous send. Sent when a
   * territory changed, at most every CITY_LAYER_MIN_DAYS sim days (the first snapshot always).
   */
  cityTerritory?: Int32Array | null;
  /** Cells per town (parallel arrays, ascending id), sent with cityTerritory. */
  cityTerritoryCells?: { ids: number[]; cells: number[] } | null;
  /** Revision of the city layer that was sent (changes with every territory change). */
  cityTerritoryRev?: number;
  /**
   * GDD §6f Revolta: every settled town's revolt %, REVOLT_FLAG bits and critical months (plate icons,
   * "Revolta" map mode). Null/absent = unchanged since the previous send (keep the last one); sent
   * after each monthly pass, a rising or a relief order (at most every REVOLT_LAYER_MIN_DAYS, the first
   * snapshot always). Structured-cloned, never pooled.
   */
  cityRevolt?: import("./society/revolt").CityRevoltBlock | null;
  /** The player's realm economy (null before a dynasty). */
  realm?: RealmEconomy | null;
  /** The player's dynasty (null = M1 spectator mode / not chosen). */
  dynasty?: DynastyInfo | null;
  /** M2b "o Lume" (sim-lume): heroes, tombs, Relicários, Rascunho fates, the player's visions. Null before a dynasty. */
  lume?: import("./lume/types").LumeSnapshot | null;
  /** M2b: Lume events since the previous snapshot (vision / hunt / heroBorn / heroDied / reliquaryBuilt). */
  lumeEvents?: import("./lume").LumeEvent[];
  /** M3 (sim-eras): the world era (label, Saara greenness, Elipse, descent cone, oracles, tint). */
  era?: import("./eras").EraView;
  /** M3 sim-faith: Fé field (RGBA8 128×64 texture + palette) and pantheons; null/absent = unchanged. */
  faith?: import("./faith").FaithSnapshot | null;
  /** M3 sim-ideas: player's adopted Ideas + glowing fronts / per-realm masks (fronts/realms null = unchanged). */
  ideas?: import("./ideas").IdeasSnapshot | null;
  /** M3 sim-crown: AI letters waiting for the player's `answerProposal` (HUD m3View ProposalView). */
  proposals?: { id: number; kind: "marriage" | "federation"; fromName: string; terms: string; expiresDay: number }[];
  /** M3 sim-crown: a pretender's ultimatum waiting for the player's `civilWar` order (null = none). */
  civilWar?: { id: number; pretender: string; support: number; expiresDay: number } | null;
  /** M4 "O Mercado" (economy/types.ts EconSnapshot): viewer realm economy, Feiras, flows, history. */
  economy?: import("./economy/types").EconSnapshot | null;
  /** M5 sim-diplo: the player's relations, treaties, envoy and allies (null before a dynasty). */
  diplo?: import("./crown/relations").DiploSnapshot | null;
  /** M5 sim-diplo: ranking of powers (monthly; `known` false = show "?" / "Desconhecida"). */
  ranking?: import("./crown/ranking").RankEntry[];
  myRank?: import("./crown/ranking").RankEntry | null;
  /** M5 sim-diplo: decision event waiting for `answerEvent` (the game pauses when it arrives). */
  pendingEvent?: import("./crown/events").PendingEventView | null;
}

/** Static world info sent once with "ready". */
export interface SimStatic {
  seed: string;
  /** Number of seed bands / cultures actually placed (≈150 / ≈40). */
  bands: number;
  cultures: number;
  ermos: ErmoInfo[];
  rascunhos: RascunhoInfo[];
  /** First day the worker will simulate (0 normally). */
  startDay: number;
  /** The candidate bands for "Escolha um bando para acompanhar" ("Escolher por mim" = first, most fertile). */
  followCandidates: { polityId: PolityId; lon: number; lat: number; name: string; fertility: number }[];
  /** No-found cells (SocietyTerritoryApi.noFoundMask): 0 open, 1 Ermo, 2 a Rascunho's guard; null without a territory API. */
  noFound?: Uint8Array | null;
  /** Land food per cell (SocietyTerritoryApi.landFoodMask): 0 not playable, else 1 + round(food3 × 28). */
  landFood?: Uint8Array | null;
  /**
   * Campos potential (0..255) an aldeia founded on each cell would get (economy areaPotentials, stage 1,
   * Saara Verde at the time the static was built): the founding wash and cursor hint read it so they
   * never call green a land whose town gets Campos 0. 0 where landFood is 0. Absent on old builds.
   */
  landCampos?: Uint8Array | null;
}

// ---------------------------------------------------------------------------------------------
// Queries (main → worker → main)
// ---------------------------------------------------------------------------------------------

export type SimQuery =
  | { kind: "at"; lon: number; lat: number }
  | { kind: "polity"; id: PolityId }
  | { kind: "lineage"; lineageId: LineageId }
  | { kind: "legacy"; lineageId: LineageId }
  | { kind: "stats" }
  /** M3 ui-silence: per-century ownership frames for the Livro do Silêncio timelapse. */
  | { kind: "timelapse" }
  // ---- M2a ----
  /** Route preview for a unit (tap destination → curve + ETA + coloured segments). Pure. */
  | ({ kind: "route" } & RouteQuery)
  /** Route preview for a fleet (same shape as a host's; same two-tap confirm in the UI). Pure. */
  | { kind: "fleetRoute"; polityId: PolityId; fleetId: number; toLon: number; toLat: number }
  /** Economy of any realm (civ card). */
  | { kind: "realm"; id: PolityId }
  /** Every player order so far (replay export, dev). */
  | { kind: "orderLog" }
  /**
   * GDD §6f, view only: what founding a town of `polityId` at exactly (lon, lat) with `pop` people
   * (default 1 000) would do — allowed + reason, its cells, own towns losing cells / nodes.
   */
  | { kind: "foundPreview"; polityId: PolityId; lon: number; lat: number; pop?: number }
  /** GDD §6f, view only ("Ver área"): a town's cells, safety radius and the nodes that serve it. */
  | { kind: "cityArea"; settlementId: SettlementId }
  /** GDD §6f: the open city's revolt % with every cause and its weight (view only). */
  | { kind: "revolt"; settlementId: SettlementId };

/** What is at a map point (tap → civ card / follow a band). */
export interface SimHit {
  cell: number;
  lon: number;
  lat: number;
  owner: PolityId;
  cultureId: CultureId;
  /** Nearest settlement within ~1.5 cells, or 0. */
  settlementId: SettlementId;
  settlementName: string;
  /** Nearest band camp within ~3 cells (for the follow onboarding), or 0. */
  bandId: PolityId;
  terrain: TerrainClass;
}

export interface PolityDetail {
  polity: PolityInfo;
  culture: CultureInfo | null;
  language: LanguageInfo | null;
  nume: NumeInfo | null;
  /** Parent chain up to the lineage root (ids + names at birth). */
  ancestry: { id: PolityId; name: string }[];
  /** Direct daughters (alive or dead). */
  daughters: { id: PolityId; name: string; alive: boolean }[];
  /** Largest settlements, up to 8. */
  cities: { id: SettlementId; name: string; stage: SettlementStage; pop: number }[];
  /** Chronicle event ids about it, newest first, up to 20. */
  eventIds: number[];
}

export interface LineageDetail {
  lineageId: LineageId;
  /** Tree of every polity of the lineage (Árvore das Nações seed): id, parent, name, born, died (0 = alive). */
  nodes: { id: PolityId; parentId: PolityId; name: string; bornDay: number; diedDay: number; stage: PolityStage }[];
}

export interface SimStats {
  day: number;
  polities: Record<PolityStage, number>;
  births: Partial<Record<BirthKind, number>>;
  settlements: number[];
  pop: number;
  checksum: number;
}

export type SimQueryResult =
  | { kind: "at"; hit: SimHit }
  | { kind: "polity"; detail: PolityDetail | null }
  | { kind: "lineage"; detail: LineageDetail | null }
  | { kind: "legacy"; score: LegacyScore | null }
  | { kind: "stats"; stats: SimStats }
  | { kind: "timelapse"; frames: import("@/ui/hud/silence/timelapse").TimelapseFrame[] }
  | { kind: "route"; plan: RoutePlan }
  | { kind: "realm"; economy: RealmEconomy | null }
  | { kind: "orderLog"; log: OrderRecord[] }
  | { kind: "foundPreview"; preview: import("./society/territory").FoundPreview | null }
  | { kind: "cityArea"; area: import("./society/territory").CityAreaView | null }
  | { kind: "revolt"; view: import("./society/revolt").RevoltView | null };

// =============================================================================================
// Worker-internal contracts: sim-world ↔ sim-society (docs/M1-SPEC.md §2.6). Same TS in the
// Worker and in the Node harness. Typed arrays indexed by cell = y·SIM_W + x unless noted.
// =============================================================================================

/** Static grids derived at worker start from public/data/sim/grid.bin + nascentes/veios/rivers (sim-world). */
export interface SimGrid {
  readonly w: number;
  readonly h: number;
  /** East–west km of a cell per row (length h). */
  readonly cellKmX: Float32Array;
  /** North–south km of a cell (constant). */
  readonly cellKmY: number;
  /** Dry-land fraction 0..255 (lakes are water). */
  readonly land: Uint8Array;
  /** Mean elevation, metres (sea floor negative). */
  readonly elevM: Int16Array;
  /** Mean slope, degrees × 4 (0..255 → 0..63.75°). */
  readonly slope: Uint8Array;
  /** TerrainClass per cell. */
  readonly terrain: Uint8Array;
  /** Köppen class 0..30 (manifest koppenLegend). */
  readonly koppen: Uint8Array;
  /** Annual mean temperature, °C (rounded). */
  readonly tempC: Int8Array;
  /** Moisture 0 (hyper-arid) … 255 (very wet). */
  readonly moisture: Uint8Array;
  /** Largest river through the cell: 0 none, 1 (brook) … 12 (largest). */
  readonly river: Uint8Array;
  /** Signed distance to the ocean coast, km (+ inland), clamped ±150. */
  readonly coastKm: Int16Array;
  /** Glacier/ice cover 0..255. */
  readonly ice: Uint8Array;
  /** 1 = settleable land inside the crop (80°N–58°S), not ice. */
  readonly playable: Uint8Array;
  /** Entry cost (TERRAIN_COST with river/veio modifiers folded in; 255 = impassable). */
  readonly cost: Uint8Array;
  /** Veio strength through the cell 0..255. */
  readonly veio: Uint8Array;
  /** Ermo region id (ErmoInfo.id) or 0. */
  readonly ermo: Uint8Array;
  /** 0..1 fertility (GDD §4: climate × river proximity × coast × (1 − slope)). */
  readonly fertility: Float32Array;
  /** Nascentes of public/data/nascentes.json (id = index) and their cells. */
  readonly nascentes: readonly { id: number; type: string; lon: number; lat: number; power: number }[];
  readonly nascenteCell: Int32Array;
  /** Fill `out` with the 8 neighbours of `cell` (E–W wrap; none past the poles). Returns the count. */
  neighbours(cell: number, out: Int32Array): number;
  /** Great-circle-ish distance between two cell centres, km. */
  distKm(a: number, b: number): number;
}

/** Society → field: influence emitters for one tick (GDD §3 values: camp 25, village 45, town 80, city 130, capital +30). */
export interface EmitterSink {
  push(cell: number, polity: PolityId, power: number): void;
}

/** The influence field ("tinta viva"), sim-world. ctrl in GDD units (0 … ~300; core ≥ 100, frontier < 25). */
export interface InfluenceField {
  readonly owner: Uint16Array;
  readonly ctrl: Float32Array;
  /** FIELD_FLAG bits (flipped/transfer are cleared by the snapshot writer). */
  readonly flags: Uint8Array;
  /** Owned cells per polity id (length MAX_POLITY_ID + 1). */
  readonly area: Uint32Array;
  /** One influence tick (every INFLUENCE_EVERY_DAYS) with this tick's emitters. Sparse over active cells. */
  step(day: number): void;
  /**
   * Instant political transfer (secession/union/colony founding): cells → polity, ctrl at least `ctrl`,
   * challenge counters reset, FIELD_FLAG.transfer set.
   */
  assign(cells: ArrayLike<number>, count: number, polity: PolityId, ctrl?: number): void;
  /** Polity died: its cells become unowned (ctrl decays naturally). */
  release(polity: PolityId): void;
  /** GDD §6f: these cells become unowned at once (a city's territory released; journaled as flips). */
  unassign?(cells: ArrayLike<number>, count: number): void;
  /** View helper: a counter that changes whenever any cell's owner changes (caches of owner scans). */
  ownerRev?(): number;
  /**
   * Cells of `polity` reachable from `seed` within `maxDays` of travel (the "bacia" of a settlement).
   * Writes into outCells, returns the count.
   */
  basin(seed: number, polity: PolityId, maxDays: number, outCells: Int32Array): number;
  /**
   * Travel days from `from` over the polity's cells (+1-cell margin), Dijkstra bounded by maxDays.
   * Writes visited cells and their days; returns the count. March speed 15 km/day × terrain cost.
   */
  travelDays(polity: PolityId, from: number, maxDays: number, outCells: Int32Array, outDays: Float32Array): number;
  /**
   * Same Dijkstra as travelDays, but only the days of `targets[0..nTargets)` are wanted: writes
   * outDays[i] (−1 = not reached within maxDays or within `visitCap` visited cells) and stops as soon
   * as every target is finalized. Returns the number of cells visited.
   */
  travelDaysTo(polity: PolityId, from: number, maxDays: number, targets: Int32Array, nTargets: number, outDays: Float32Array, visitCap: number): number;
  /** Ownership changes since the last drain, in cell order. */
  drainFlips(fn: (cell: number, from: PolityId, to: PolityId) => void): void;
  /**
   * M2a: a cell's FIELD_FLAG bits were changed outside the field (occupied/ravaged by sim-war): include
   * it in the next texture write (instead of waiting for the 1/8 rolling stripe). Optional until sim-crown adds it.
   */
  touch?(cell: number): void;
}

/** GDD §6f: the society's city-territory accessors used by the snapshot writer and queries. */
export interface SocietyTerritoryApi {
  /** Bumps whenever any town's cells change (snapshot resend key). */
  rev(): number;
  /** Clean copy of the town-per-cell plane into `out` (SIM_CELLS) + cells per town (ascending id). */
  writeLayer(out: Int32Array): { ids: number[]; cells: number[] };
  foundPreview(polity: PolityId, lon: number, lat: number, pop: number): import("./society/territory").FoundPreview;
  /** The founding rules only (cheap): allowed + reason. */
  check(polity: PolityId, lon: number, lat: number): import("./society/territory").FoundCheck;
  cityArea(id: SettlementId): import("./society/territory").CityAreaView | null;
  /** No-found cells (SIM_CELLS copy): 0 open, 1 Ermo, 2 a Rascunho's guard. */
  noFoundMask(): Uint8Array;
  /** Land food per cell (SIM_CELLS copy): 0 not playable, else 1 + round(food3 × 28). */
  landFoodMask(): Uint8Array;
}

/** What sim-world gives sim-society. */
export interface SimWorldApi {
  readonly grid: SimGrid;
  readonly field: InfluenceField;
  /** Master seed (number) and the shareable string. */
  readonly seed: number;
  readonly seedText: string;
  /** Current whole day being simulated. */
  readonly day: number;
  /** M5 sim-explore: who knows whom + cloud reveals (src/game/sim/world/fog.ts). */
  readonly fog?: import("./world/fog").FogApi;
}

/**
 * What sim-society implements (createSociety in src/game/sim/society/index.ts). Simulation (sim-world)
 * calls, per day d (in this order, deterministic):
 *   daily(d);
 *   if d % INFLUENCE_EVERY_DAYS == 0: fillEmitters(sink) → field.step(d) → afterInfluence(d)
 *   if month boundary: monthly(d)
 *   if dayOfYear == 0: yearly(d) → checksum
 */
export interface SocietyApi {
  /** Place ~40 cultures / ~150 bands, Rascunhos, Ermos names. Called once before day 0. */
  init(): void;
  daily(day: number): void;
  fillEmitters(sink: EmitterSink): void;
  /** After the field step: consume field.drainFlips(), update areas, captures, contacts. */
  afterInfluence(day: number): void;
  monthly(day: number): void;
  yearly(day: number): void;
  /** Fold all society state into a 32-bit FNV hash (determinism check). */
  checksum(h: number): number;
  /** True once the Silêncio day has been processed. */
  readonly ended: boolean;
  /** GDD §6f city territories (absent in stub societies). View-side accessors; never mutate. */
  readonly territory?: SocietyTerritoryApi;
  /** GDD §6f Revolta: snapshot layer and the tooltip query. */
  readonly revolt?: {
    rev(): number;
    write(day: number): import("./society/revolt").CityRevoltBlock;
    view(id: SettlementId, day: number): import("./society/revolt").RevoltView | null;
  };

  // ---- read side (snapshot writer, queries, fog) ----
  polities(): PolityInfo[];
  /** Settlements into a block (reuse its arrays when capacity allows; grow otherwise). */
  writeSettlements(into: SettlementBlock | null): SettlementBlock;
  settlementNamesSince(seq: number): SettlementName[];
  /** Culture id per cell (owned by society; updated yearly). */
  readonly cultureField: Uint16Array;
  /** Revision counters: bump when the list changes (snapshot sends it then). */
  readonly culturesRev: number;
  cultures(): CultureInfo[];
  languages(): LanguageInfo[];
  numes(): NumeInfo[];
  nascentes(): NascenteLive[];
  clock(): WorldClock;
  /** Events / transfers since the last drain. */
  drainEvents(): ChronicleEvent[];
  drainTransfers(): TransferFx[];
  /** Peoples migrating right now (optional for stand-in societies). */
  arrivals?(): ArrivalInfo[];
  lineageOf(polity: PolityId): LineageId;
  staticInfo(): Pick<SimStatic, "bands" | "cultures" | "ermos" | "rascunhos" | "followCandidates">;
  polityDetail(id: PolityId): PolityDetail | null;
  lineageDetail(id: LineageId): LineageDetail | null;
  legacy(lineage: LineageId): LegacyScore | null;
  stats(): Omit<SimStats, "checksum">;
  /** M2a hooks for war/crown (docs/M2-SPEC.md §2.2); absent in stand-in societies. */
  readonly bridge?: SocietyBridge;
  /** Save/resume (docs/M2-SPEC.md §2.15): society/codec.ts. Optional for stand-in societies. */
  readonly codec?: StateCodec;
}
