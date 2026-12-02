/**
 * M5 Passada B "Criar civilização" (create-civ, docs/M5-SPEC.md): validation of the player's custom
 * identity before the society applies it. Pure and deterministic (the order is logged and replayed).
 * Names: letters (with accents), spaces, apostrophes and hyphens, 2–22 chars, capitalised, through
 * the shared name filter; flags through the shared flag filter. Anything invalid becomes "keep".
 */
import { isAcceptableName } from "../../core/names";
import { isFlagAcceptable } from "../../../ui/hud/flags/filter";
import { FLAG_DIVISIONS, FLAG_TINCTURES } from "../types";
import type { CustomCivSpec } from "../crownTypes";

const NAME_RE = /^[A-Za-zÀ-ÖØ-öø-ÿ' -]{2,22}$/;

export function cleanCivName(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const t = raw.replace(/\s+/g, " ").trim();
  if (!NAME_RE.test(t) || !/[A-Za-zÀ-ÖØ-öø-ÿ]{2}/.test(t)) return "";
  const n = t.charAt(0).toLocaleUpperCase("pt-BR") + t.slice(1);
  return isAcceptableName(n) ? n : "";
}

function validTincture(t: unknown): boolean {
  return typeof t === "number" && Number.isInteger(t) && t >= 0 && t < FLAG_TINCTURES.length;
}

/** A sanitised copy of the spec (never throws). */
export function sanitizeCustomCiv(c: CustomCivSpec | null | undefined): CustomCivSpec | null {
  if (!c || typeof c !== "object") return null;
  const hue = typeof c.hue === "number" && Number.isFinite(c.hue) && c.hue >= 0 && c.hue <= 360 ? Math.round(c.hue) : -1;
  let flag = c.flag ?? null;
  if (flag) {
    const ok =
      FLAG_DIVISIONS.includes(flag.division) &&
      Array.isArray(flag.tinctures) &&
      flag.tinctures.length >= 1 &&
      flag.tinctures.every(validTincture) &&
      (!flag.charge || validTincture(flag.charge.tincture)) &&
      !flag.canton &&
      !flag.quarters &&
      isFlagAcceptable(flag);
    flag = ok ? (JSON.parse(JSON.stringify(flag)) as CustomCivSpec["flag"]) : null;
  }
  const out: CustomCivSpec = {
    realmName: cleanCivName(c.realmName),
    houseName: cleanCivName(c.houseName),
    cultureName: cleanCivName(c.cultureName),
    hue,
    flag,
  };
  return out;
}
