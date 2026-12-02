/**
 * Flag acceptability (GDD §4 "Filtro contra símbolos de ódio"). Owned by ui-audio; pure TS (no React,
 * no DOM, relative imports only), also imported by sim-society's flag generator so rejected specs are
 * never produced — the same function runs in the Worker, in Node and in the HUD.
 *
 * The glyph and division sets already exclude every cross, hooked cross, six-pointed star,
 * hammer+sickle and real religious emblem by design (src/game/sim/types.ts). On top of that this
 * filter rejects combinations that would read as a real symbol or a real national flag:
 *  1. structure: known division/glyph, 1–3 valid tinctures, canton/quarters only one level deep;
 *  2. readability: neighbouring field tinctures differ, a charge never vanishes into its field;
 *  3. crescent together with any star anywhere on the flag (incl. canton/quarters);
 *  4. doubled angular glyphs that read as runes (two or three Veios / lances side by side);
 *  5. "sun wheel" look-alikes: a sun, rayed sun or wheel in black, or black on a red field;
 *  6. real-flag look-alikes: plain/bicolour/tricolour stripes with no charge, or with a single
 *     centred sun / star / crescent (the classic national pattern).
 * Deterministic and allocation-light: safe to call thousands of times while generating flags.
 */
import { FLAG_DIVISIONS, FLAG_GLYPHS, FLAG_TINCTURES, type FlagCharge, type FlagDivision, type FlagGlyph, type FlagSpec } from "../../../game/sim/types";
import { SYMBOL_COUNT, symbolInfo } from "./symbols";

/** Tincture indices used by the rules (see FLAG_TINCTURES). */
const T_PRATA = 1;
const T_VERMELHAO = 2;
const T_NEGRO = 7;

const ORDINARIES = ["pale", "fess", "bend", "bendSinister", "chevron", "twoBars", "twoPales", "orle", "pile"];
const LINES = ["straight", "wavy", "indented", "embattled"];
const BORDERS = ["plain", "indented", "compony", "bezants", "engrailed"];
const SHIELDS = ["heater", "round", "iberian", "kite", "oval", "lozenge", "french"];

function validT(t: unknown): boolean {
  return Number.isInteger(t) && (t as number) >= 0 && (t as number) < FLAG_TINCTURES.length;
}

/** Star / crescent / wheel / simple traits of a charge (procedural symbol when present, else the legacy glyph). */
function traits(c: FlagCharge): { star: boolean; crescent: boolean; wheel: boolean; simple: boolean; rune: boolean } {
  const info = c.sym !== undefined ? symbolInfo(c.sym) : null;
  if (info)
    return { star: !!info.star, crescent: !!info.crescent, wheel: !!info.wheel, simple: !!info.simple, rune: info.legacy === "veio" || info.legacy === "lanca" };
  return {
    star: STAR_GLYPHS.includes(c.glyph),
    crescent: c.glyph === "crescente",
    wheel: WHEEL_GLYPHS.includes(c.glyph),
    simple: NATIONAL_CHARGES.includes(c.glyph),
    rune: RUNE_GLYPHS.includes(c.glyph),
  };
}

/** Plain stripe layouts that look like modern national flags when left bare. */
const STRIPES: readonly FlagDivision[] = ["plain", "perPale", "perFess", "tiercedPale", "tiercedFess"];
/** Charges that, single and centred on stripes, recreate the commonest national pattern. */
const NATIONAL_CHARGES: readonly FlagGlyph[] = ["sol", "solRaiado", "estrelaOito", "crescente"];
const STAR_GLYPHS: readonly FlagGlyph[] = ["estrelaOito", "solRaiado"];
const RUNE_GLYPHS: readonly FlagGlyph[] = ["veio", "lanca"];
const WHEEL_GLYPHS: readonly FlagGlyph[] = ["sol", "solRaiado", "roda"];

/** Number of field areas each division paints (tinctures beyond it are ignored by the renderer). */
export function flagFieldCount(division: FlagDivision): number {
  switch (division) {
    case "plain":
      return 1;
    case "tiercedPale":
    case "tiercedFess":
      return 3;
    default:
      return 2;
  }
}

function collectCharges(spec: FlagSpec, out: FlagCharge[]): void {
  if (spec.charge) out.push(spec.charge);
  if (spec.canton) collectCharges(spec.canton, out);
  if (spec.quarters) for (const q of spec.quarters) collectCharges(q, out);
}

function structurallyValid(spec: FlagSpec, depth: number): boolean {
  if (!spec || typeof spec !== "object") return false;
  if (!FLAG_DIVISIONS.includes(spec.division)) return false;
  if (!Array.isArray(spec.tinctures) || spec.tinctures.length < 1 || spec.tinctures.length > 3) return false;
  for (const t of spec.tinctures) if (!Number.isInteger(t) || t < 0 || t >= FLAG_TINCTURES.length) return false;
  if (spec.charge) {
    const c = spec.charge;
    if (!FLAG_GLYPHS.includes(c.glyph)) return false;
    if (!Number.isInteger(c.tincture) || c.tincture < 0 || c.tincture >= FLAG_TINCTURES.length) return false;
    if (c.count !== 1 && c.count !== 2 && c.count !== 3) return false;
    if (c.sym !== undefined && (!Number.isInteger(c.sym) || c.sym < 0 || c.sym >= SYMBOL_COUNT)) return false;
  }
  if (spec.ordinary && (!ORDINARIES.includes(spec.ordinary.kind) || !LINES.includes(spec.ordinary.line) || !validT(spec.ordinary.tincture))) return false;
  if (spec.border && (!BORDERS.includes(spec.border.kind) || !validT(spec.border.tincture) || !validT(spec.border.tincture2))) return false;
  if (spec.arms) {
    const a = spec.arms;
    if (!SHIELDS.includes(a.shield) || !validT(a.field) || !validT(a.crownTincture)) return false;
    if (a.field2 !== undefined && !validT(a.field2)) return false;
    if (a.crown !== -1 && symbolInfo(a.crown)?.family !== "coroa") return false;
  }
  if (depth > 0 && (spec.canton || spec.quarters)) return false;
  if (spec.canton && !structurallyValid(spec.canton, depth + 1)) return false;
  if (spec.quarters) {
    if (spec.quarters.length < 2 || spec.quarters.length > 4) return false;
    for (const q of spec.quarters) if (!structurallyValid(q, depth + 1)) return false;
  }
  return true;
}

/** The tincture of field area i (the renderer repeats the last one when fewer are given). */
function fieldTincture(spec: FlagSpec, i: number): number {
  return spec.tinctures[Math.min(i, spec.tinctures.length - 1)];
}

function readable(spec: FlagSpec): boolean {
  const n = flagFieldCount(spec.division);
  for (let i = 1; i < n; i++) if (fieldTincture(spec, i) === fieldTincture(spec, i - 1)) return false;
  if (spec.charge) {
    // The charge must stand out from at least one field it sits on (all of them for a plain field).
    let differs = false;
    for (let i = 0; i < n; i++) if (fieldTincture(spec, i) !== spec.charge.tincture) differs = true;
    if (!differs) return false;
  }
  if (spec.ordinary) {
    // An ordinary must stand out from the field it crosses.
    let differs = 0;
    for (let i = 0; i < n; i++) if (fieldTincture(spec, i) !== spec.ordinary.tincture) differs++;
    if (differs < n) return false;
  }
  if (spec.border && (spec.border.tincture === spec.border.tincture2 || spec.border.tincture === fieldTincture(spec, 0) || spec.division === "bordure")) return false;
  if (spec.arms) {
    const a = spec.arms;
    if (a.field2 !== undefined && a.field2 === a.field) return false;
    if (spec.charge && (spec.charge.tincture === a.field || (a.field2 !== undefined && spec.charge.tincture === a.field2 && a.div !== "chief"))) return false;
    // The escutcheon must not vanish into the field behind it.
    if (n === 1 && fieldTincture(spec, 0) === a.field) return false;
  }
  if (spec.canton && !readable(spec.canton)) return false;
  if (spec.quarters) for (const q of spec.quarters) if (!readable(q)) return false;
  return true;
}

function symbolSafe(spec: FlagSpec): boolean {
  const charges: FlagCharge[] = [];
  collectCharges(spec, charges);
  // 3. crescent + star anywhere.
  const tr = charges.map(traits);
  if (tr.some((t) => t.crescent) && tr.some((t) => t.star)) return false;
  if (tr.some((t) => t.crescent && t.star)) return false;
  const check = (s: FlagSpec): boolean => {
    const c = s.charge;
    if (c) {
      // 4. doubled angular runes.
      const t = traits(c);
      if (c.count > 1 && t.rune) return false;
      // 5. black sun wheels, and black wheels on red.
      if (t.wheel && c.tincture === T_NEGRO) return false;
      if (c.tincture === T_NEGRO && s.tinctures.includes(T_VERMELHAO) && (c.position === "center" || s.arms)) return false;
      // 7. red rayed sun on silver ("rising sun" look) and red/silver rays around a disc.
      if (t.wheel && c.tincture === T_VERMELHAO && s.tinctures.includes(T_PRATA)) return false;
      if (s.division === "gyronny" && s.tinctures.includes(T_VERMELHAO) && s.tinctures.includes(T_PRATA) && (t.simple || t.wheel)) return false;
      // 8. a black emblem on a white disc/oval shield on red (the classic hate-banner layout).
      if (s.arms && (s.arms.shield === "round" || s.arms.shield === "oval") && s.tinctures.includes(T_VERMELHAO) && (c.tincture === T_NEGRO || s.arms.field === T_NEGRO)) return false;
    }
    if (s.canton && !check(s.canton)) return false;
    if (s.quarters) for (const q of s.quarters) if (!check(q)) return false;
    return true;
  };
  return check(spec);
}

function notNational(spec: FlagSpec): boolean {
  // Totemic standards (pole + pennant + carved emblem) never read as a modern flag.
  if (spec.totemic) return true;
  if (!STRIPES.includes(spec.division)) return true;
  if (spec.canton || spec.quarters) return true;
  const c = spec.charge;
  if (!c) return false;
  if (spec.arms) return true;
  if (c.count === 1 && c.position === "center" && NATIONAL_CHARGES.includes(c.glyph)) return false;
  // v1 specs (M1–M4 saves) keep the rules they were generated under, so old flags still render.
  if ((spec.v ?? 1) < 2) return true;
  const t = traits(c);
  // Simple emblems (stars, suns, discs, crescents, leaves) on bare stripes are the national pattern.
  if (t.simple || (c.count === 1 && c.position === "center" && NATIONAL_CHARGES.includes(c.glyph))) return false;
  // Tricolour / bicolour with one centred charge and nothing else reads as a national flag too.
  if (c.count === 1 && c.position === "center" && spec.division !== "plain" && !spec.border && !spec.ordinary) return false;
  return true;
}

/** True when the spec may be shown (GDD §4). Unacceptable specs are drawn as a plain neutral standard. */
export function isFlagAcceptable(spec: FlagSpec, depth = 0): boolean {
  if (!structurallyValid(spec, depth)) return false;
  if (!readable(spec)) return false;
  if (!symbolSafe(spec)) return false;
  if (depth === 0 && !notNational(spec)) return false;
  return true;
}
