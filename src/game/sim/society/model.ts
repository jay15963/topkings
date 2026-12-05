/**
 * sim-society internal state (never sent as-is: the API maps it to the contract types).
 */
import type {
  BirthKind,
  CultureInfo,
  FlagSpec,
  NascenteLiveState,
  NumeInfo,
  Oklch,
  PolityInfo,
  PolityStage,
  RGB,
  SettlementStage,
} from "../types";
import type { LangRec } from "./lang";
import type { NameStyle } from "./naming";

export interface Settlement {
  id: number;
  cell: number;
  lon: number;
  lat: number;
  stage: SettlementStage;
  pop: number;
  /** Carrying capacity (yearly). */
  cap: number;
  polity: number;
  culture: number;
  /** Index into SETTLEMENT_STYLES. */
  style: number;
  flags: number;
  founded: number;
  name: string;
  loyalty: number;
  lowMonths: number;
  /** Travel days to the capital (yearly). */
  days: number;
  /** Great-circle km to its polity's capital, cached for the capital settlement id capKmOf. */
  capKm: number;
  capKmOf: number;
  /** Band camp that roams (stage 0). */
  mobile: boolean;
  homeLon: number;
  homeLat: number;
  tLon: number;
  tLat: number;
  /** Exodus trek in progress: speed km/day (0 = roaming). */
  trek: number;
  /** Day the next roam target is chosen. */
  nextRoam: number;
  /** Year it last gained a stage (render growth flag). */
  grewYear: number;
  alive: boolean;
  /** Lineage of the polity that founded it (Legado "Memória"). */
  foundLineage: number;
  // ---- GDD §6f Revolta (optional: absent in saves from before it) ----
  /** Day until which the town stays calm after a crushed rising (loyalty floor, no critical months). */
  calmUntil?: number;
  /** Alívio de imposto ordered by its crown (cleared when the town changes hands). */
  relief?: boolean;
  /**
   * Loyalty pushes by cause (view breakdown only): [0..2] this month's sums of standard of living +
   * institutions, taxes, everything else (faith, events, sieges…); [3..5] their smoothed monthly values.
   */
  push?: number[];
  /** Rising (levante) the town took part in, while it is unresolved (0 = none). */
  rising?: number;
}

export interface Polity {
  id: number;
  parentId: number;
  lineage: number;
  culture: number;
  nume: number;
  stage: PolityStage;
  birth: BirthKind;
  born: number;
  died: number;
  root: string;
  style: NameStyle;
  variant: number;
  ordinal: number;
  name: string;
  article: string;
  color: Oklch;
  rgb: RGB;
  flag: FlagSpec;
  capital: Settlement | null;
  settlements: Settlement[];
  /** Total = urban + rural. */
  pop: number;
  urban: number;
  rural: number;
  area: number;
  /** Σ fertility of owned cells (yearly). */
  fert: number;
  lume: number;
  lumeIncome: number;
  lumeYear: number;
  legitimacy: number;
  cohesion: number;
  unrest: number;
  capacity: number;
  overext: number;
  /** Distinct cultures among settlements (pop share ≥ 5 %). */
  cultures: number;
  literate: boolean;
  /** Capital id × 4096 + settlement count at the last travel-days pass. */
  travelKey: number;
  /** Day the ruling house took the throne (dynastic fatigue clock). */
  dynastyDay: number;
  /** Owned cells whose culture is not the crown's (yearly). */
  foreignCells: number;
  lastExodus: number;
  lastColony: number;
  /** Day of the last conquest made (cooldown). */
  lastConquest: number;
  lastSplit: number;
  /** Nascente id → consecutive years held. */
  hold: Map<number, number>;
  /** Unrest event already announced for the current fermenting group. */
  unrestAnnounced: boolean;
  unrestDay: number;
  /** Day of the last stage change (hysteresis). */
  stageDay: number;
  /** Day the people fell below DEMOTE_FRAC of its stage threshold (0/undefined = not below). */
  lowSince?: number;
  secessionsWeathered: number;
  /** Expansion drive (×emitter power, yearly): legitimacy, people, Lume, a slow seeded ambition cycle. */
  vigor: number;
  /** Area / settlement count when the realm last changed shape (stagnation breaker). */
  refArea: number;
  refSettlements: number;
  /** Day the realm last changed shape noticeably. */
  shapeDay: number;
  events: number[];
  daughters: number[];
  info: PolityInfo;
  /** GDD §6f: the rising (levante) this rebel realm was born of (0/absent = none). */
  risingOf?: number;
}

export interface Culture {
  id: number;
  parentId: number;
  lang: LangRec;
  color: Oklch;
  rgb: RGB;
  hearthLon: number;
  hearthLat: number;
  born: number;
  info: CultureInfo;
}

export interface NascenteRec {
  id: number;
  idx: number;
  cell: number;
  type: string;
  lon: number;
  lat: number;
  power: number;
  live: number;
  holder: number;
  state: NascenteLiveState;
  relightDay: number;
  /** a.S. year its Minguante fade begins (≤ 500). */
  fadeYear: number;
  fading: boolean;
  /** Lume extracted since 100 a.S. (Marco Zero). */
  recent: number;
  name: string;
  /** Last capture announced in the Chronicle (anti-spam at flickering frontiers). */
  announced: number;
  announcedDay: number;
}

export interface Nume extends NumeInfo {
  rootWord: string;
}

export interface LineageStats {
  sangue: number;
  terra: number;
  daughters: number;
  cities: number;
  numes: number;
  events: number;
  secessionsWeathered: number;
  cohesionYears: number;
  bestId: number;
  bestScore: number;
  /** Life story of the lineage for the Year-0 folio (chronological, capped). */
  milestones: LineageMilestone[];
  /** Milestone counts per event type (anti-repetition). */
  milestoneTypes: Map<string, number>;
}

export interface LineageMilestone {
  day: number;
  importance: number;
  text: string;
}
