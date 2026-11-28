/**
 * The a.S. calendar (GDD §2, §8; M0-SPEC "Calendar").
 *
 * - 365-day year; day 0 of each year = northern vernal equinox.
 * - Northern seasons: 0–91 primavera, 91–183 verão, 183–274 outono, 274–365 inverno.
 *   The southern hemisphere is offset by half a year (its spring starts on day 183).
 * - Twelve "luas" (moons) of 30/31 days, three per season, aligned to season boundaries.
 *   Moon names describe the season, so they are hemisphere-aware: the southern
 *   hemisphere uses the name of the moon six months away (same day numbers).
 *
 * Pure functions, no DOM: safe to import anywhere (sim, Node harness, UI).
 */
import { DAYS_PER_YEAR, START_YEAR_AS, type Speed, type TimeState } from "../core/types";

export type Season = "primavera" | "verao" | "outono" | "inverno";

export const SEASONS: readonly Season[] = ["primavera", "verao", "outono", "inverno"];

export const SEASON_LABEL: Record<Season, string> = {
  primavera: "Primavera",
  verao: "Verão",
  outono: "Outono",
  inverno: "Inverno",
};

/** First day of each northern season. */
export const SEASON_START_DAY: Record<Season, number> = {
  primavera: 0,
  verao: 91,
  outono: 183,
  inverno: 274,
};

/** First day of each of the 12 luas (3 per season, aligned to the season boundaries). */
export const MONTH_START_DAY: readonly number[] = [0, 30, 60, 91, 122, 152, 183, 213, 243, 274, 304, 334];

/**
 * Names of the luas, northern-hemisphere order starting at the vernal equinox.
 * Index 0 = first moon of spring. They are seasonal on purpose (see header).
 */
export const MOON_NAMES: readonly string[] = [
  "Lua do Degelo",
  "Lua das Flores",
  "Lua do Mel",
  "Lua do Sol Alto",
  "Lua das Espigas",
  "Lua da Colheita",
  "Lua das Vindimas",
  "Lua das Folhas Rubras",
  "Lua das Névoas",
  "Lua da Longa Noite",
  "Lua da Geada",
  "Lua dos Lobos",
];

/** Southern hemisphere starts at the equator exclusive; lat 0 counts as north. */
export function isSouthern(lat: number): boolean {
  return lat < 0;
}

export function wrapDayOfYear(dayOfYear: number): number {
  const d = Math.floor(dayOfYear) % DAYS_PER_YEAR;
  return d < 0 ? d + DAYS_PER_YEAR : d;
}

export function northernSeason(dayOfYear: number): Season {
  const d = wrapDayOfYear(dayOfYear);
  if (d < 91) return "primavera";
  if (d < 183) return "verao";
  if (d < 274) return "outono";
  return "inverno";
}

const OPPOSITE: Record<Season, Season> = {
  primavera: "outono",
  verao: "inverno",
  outono: "primavera",
  inverno: "verao",
};

/** Season at a latitude (hemisphere-aware). */
export function seasonAt(dayOfYear: number, lat: number): Season {
  const n = northernSeason(dayOfYear);
  return isSouthern(lat) ? OPPOSITE[n] : n;
}

/** 0..1 progress through the current season (same in both hemispheres). */
export function seasonProgress(dayOfYear: number): number {
  const d = wrapDayOfYear(dayOfYear);
  const s = northernSeason(d);
  const start = SEASON_START_DAY[s];
  const end = s === "inverno" ? DAYS_PER_YEAR : SEASON_START_DAY[SEASONS[SEASONS.indexOf(s) + 1]];
  return (d - start) / (end - start);
}

export interface MoonDate {
  /** 0..11 index into MOON_NAMES (already hemisphere-adjusted). */
  index: number;
  name: string;
  /** 1-based day within the lua. */
  day: number;
}

export function moonOf(dayOfYear: number, lat = 30): MoonDate {
  const d = wrapDayOfYear(dayOfYear);
  let m = 11;
  for (let i = 1; i < MONTH_START_DAY.length; i++) {
    if (d < MONTH_START_DAY[i]) {
      m = i - 1;
      break;
    }
  }
  const index = isSouthern(lat) ? (m + 6) % 12 : m;
  return { index, name: MOON_NAMES[index], day: d - MONTH_START_DAY[m] + 1 };
}

/** Sun declination in degrees (GDD §9): 23.44° · sin(2π · dayOfYear / 365). */
export function sunDeclination(dayOfYear: number): number {
  return 23.44 * Math.sin((2 * Math.PI * dayOfYear) / DAYS_PER_YEAR);
}

export function yearASFromDay(day: number): number {
  return START_YEAR_AS - Math.floor(Math.floor(day) / DAYS_PER_YEAR);
}

/** "3987 a.S." (years after the Silêncio, should the game ever get there, are "d.S."). */
export function formatYear(yearAS: number): string {
  if (yearAS > 0) return `${yearAS} a.S.`;
  if (yearAS === 0) return "Ano 0";
  return `${-yearAS} d.S.`;
}

/** Name of the era for a year (GDD §8 "O arco completo"). The prototype lives in the first one. */
export function eraName(yearAS: number): string {
  if (yearAS > 0) return "Era do Lume";
  if (yearAS === 0) return "O Silêncio";
  return "Era das Ideias";
}

/** Day + lua are only legible (and useful) at the slow speeds 1–2. */
export function showsDayAndMoon(speed: Speed): boolean {
  return speed <= 2;
}

export interface DatePlate {
  year: string;
  season: Season;
  seasonLabel: string;
  era: string;
  /** "12 da Lua do Degelo" — only at speeds 1–2, otherwise null. */
  dayMoon: string | null;
}

export function formatDayMoon(dayOfYear: number, lat: number): string {
  const m = moonOf(dayOfYear, lat);
  return `${m.day} da ${m.name}`;
}

/** Everything the top date plate shows, for a time state and the latitude at the camera centre. */
export function datePlate(state: Pick<TimeState, "yearAS" | "dayOfYear" | "speed">, lat: number): DatePlate {
  const season = seasonAt(state.dayOfYear, lat);
  return {
    year: formatYear(state.yearAS),
    season,
    seasonLabel: SEASON_LABEL[season],
    era: eraName(state.yearAS),
    dayMoon: showsDayAndMoon(state.speed) ? formatDayMoon(state.dayOfYear, lat) : null,
  };
}

/** Short date for a notice: "Inverno de 3987 a.S." (season at the notice's latitude when known). */
export function formatNoticeDate(day: number, lat?: number): string {
  const whole = Math.floor(day);
  const doy = wrapDayOfYear(whole);
  const year = formatYear(yearASFromDay(whole));
  const season = SEASON_LABEL[seasonAt(doy, lat ?? 30)];
  return `${season} de ${year}`;
}

/** True while the northern hemisphere is in winter (auroras of the Véu, GDD §8). */
export function isNorthernWinter(dayOfYear: number): boolean {
  return northernSeason(dayOfYear) === "inverno";
}
