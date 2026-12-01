/** pt-BR number and date phrasing for the crown HUD (TopBar realm line, strips, cards). */
import { SEASON_LABEL, seasonAt, wrapDayOfYear } from "@/game/time/calendar";
import { DAYS_PER_YEAR } from "@/game/core/types";

/** 320 → "320", 1140 → "1,1k", 12400 → "12k", 1.2e6 → "1,2 mi". Compact for the TopBar and plates. */
export function fmtK(n: number): string {
  const a = Math.abs(n);
  const sign = n < 0 ? "−" : "";
  if (a >= 1e6) return `${sign}${(a / 1e6).toFixed(a >= 1e7 ? 0 : 1).replace(".", ",")} mi`;
  if (a >= 1e4) return `${sign}${Math.round(a / 1e3)}k`;
  if (a >= 1e3) return `${sign}${(a / 1e3).toFixed(1).replace(".", ",")}k`;
  return `${sign}${Math.round(a)}`;
}

/** "+12" / "−3" / "±0" for monthly deltas. */
export function fmtDelta(n: number, digits = 0): string {
  const v = Number(n.toFixed(digits));
  if (v === 0) return "±0";
  return `${v > 0 ? "+" : "−"}${Math.abs(v).toFixed(digits).replace(".", ",")}`;
}

/** "14 dias · chega no outono" (season at the destination latitude). */
export function etaText(etaDays: number, arriveDay: number, lat: number): string {
  const d = Math.max(0, Math.round(etaDays));
  const days = d === 0 ? "hoje" : d === 1 ? "1 dia" : `${d} dias`;
  const season = seasonAt(wrapDayOfYear(arriveDay % DAYS_PER_YEAR), lat);
  const article = season === "verao" || season === "outono" || season === "inverno" ? "no" : "na";
  return `${days} · chega ${article} ${SEASON_LABEL[season].toLowerCase()}`;
}

/** Age in whole years from a birth day. */
export function ageYears(bornDay: number, day: number): number {
  return Math.max(0, Math.floor((day - bornDay) / DAYS_PER_YEAR));
}

const ROMAN = ["", "I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X", "XI", "XII", "XIII", "XIV", "XV"];

/** "Ithra II" (ordinal 1 shows no numeral). */
export function rulerTitle(name: string, ordinal: number): string {
  return ordinal > 1 ? `${name} ${ROMAN[ordinal] ?? ordinal}` : name;
}
