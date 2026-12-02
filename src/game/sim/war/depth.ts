/**
 * M3 "Profundidade" (GDD §0 row M3): supply, seasons and attrition, plus the Rascunhos ATIVOS
 * events. Pure helpers (no state): the engine owns the cached supply state and folds it in the
 * checksum/codec. Deterministic: integer day arithmetic and comparisons only.
 */
import type { RascunhoKind } from "../../core/names";

const DAYS_PER_YEAR = 365;

/** A host draws supply within this many km of a friendly settlement (own or occupied land). */
export const SUPPLY_KM = 220;
/** Supply is re-evaluated every this many days per host (cached in state). */
export const SUPPLY_EVERY_DAYS = 8;
/** Food a supplied host draws per day abroad (vs −1 carried food unsupplied). */
export const SUPPLY_FOOD_PER_DAY = 2;

/** Season codes (the snapshot / UI may read them later). */
export const SEASON = { none: 0, winter: 1, monsoon: 2, harshWinter: 3 } as const;

/**
 * Season at a latitude on a sim day (day 0 = start of a year, roughly January). Winter: Dec–Feb in
 * the north above 42°, Jun–Aug in the south below −42° (harsh above 55°). Monsoon: Jun–Sep between
 * 5° and 26° N, Dec–Mar between −5° and −22°.
 */
export function seasonAt(lat: number, day: number): number {
  const doy = ((day % DAYS_PER_YEAR) + DAYS_PER_YEAR) % DAYS_PER_YEAR;
  const northWinter = doy >= 335 || doy < 59;
  const southWinter = doy >= 152 && doy < 243;
  if (lat >= 42 && northWinter) return lat >= 55 ? SEASON.harshWinter : SEASON.winter;
  if (lat <= -42 && southWinter) return lat <= -55 ? SEASON.harshWinter : SEASON.winter;
  if (lat >= 5 && lat <= 26 && doy >= 152 && doy < 273) return SEASON.monsoon;
  if (lat <= -5 && lat >= -22 && (doy >= 335 || doy < 90)) return SEASON.monsoon;
  return SEASON.none;
}

/** March speed multiplier (days of route budget per sim day). */
export function seasonMarch(season: number): number {
  return season === SEASON.harshWinter ? 0.6 : season === SEASON.winter ? 0.75 : season === SEASON.monsoon ? 0.8 : 1;
}

/** Extra daily loss fraction for a host in the field (outside its own land, not in battle). */
export function seasonAttrition(season: number, supplied: boolean): number {
  const base = season === SEASON.harshWinter ? 0.004 : season === SEASON.winter ? 0.0018 : season === SEASON.monsoon ? 0.001 : 0;
  return supplied ? base * 0.35 : base;
}

/** Out-of-supply attrition (on top of the food rules): men lost per day once supply is cut. */
export const UNSUPPLIED_LOSS_PER_DAY = 0.0015;

// ---------------------------------------------------------------------------------------------
// Rascunhos ATIVOS
// ---------------------------------------------------------------------------------------------

/** Chance per Rascunho per month of an event (≈ one every 30 years each). */
export const RASCUNHO_EVENT_CHANCE = 1 / 360;
/** Reach of a Rascunho's event from its lair (km). */
export const RASCUNHO_REACH_KM = 320;

export interface RascunhoActDef {
  /** Radius of the blow around the struck point (km). */
  radiusKm: number;
  /** Fraction of the struck settlement's people lost. */
  popLoss: number;
  /** Loyalty hit on the struck settlement. */
  loyalty: number;
  /** Men lost by hosts inside the radius. */
  hostLoss: number;
  /** Cells around the struck point are ravaged (crops burnt). */
  ravage: boolean;
  /** pt-BR verb phrase: "{name} {verb} {place}". */
  verb: string;
  title: string;
}

export const RASCUNHO_ACTS: Record<RascunhoKind, RascunhoActDef | null> = {
  serpe: { radiusKm: 40, popLoss: 0.3, loyalty: -8, hostLoss: 0.2, ravage: false, verb: "ergueu-se do mar e afundou", title: "A Serpe afunda" },
  vurme: { radiusKm: 70, popLoss: 0.08, loyalty: -6, hostLoss: 0.05, ravage: true, verb: "rastejou pelos campos e queimou as colheitas de", title: "O Vurme queima as colheitas" },
  colosso: { radiusKm: 60, popLoss: 0.12, loyalty: -5, hostLoss: 0.15, ravage: false, verb: "despertou com um Tremor que sacudiu", title: "O Colosso desperta" },
  lobos: { radiusKm: 120, popLoss: 0.05, loyalty: -4, hostLoss: 0.08, ravage: false, verb: "desceram em matilha sobre", title: "Os Lobos-Tormenta atacam" },
  ilhamar: null,
};
