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
import { FLAG_DIVISIONS, FLAG_GLYPHS, FLAG_TINCTURES, type FlagDivision, type FlagGlyph, type FlagSpec } from "../../../game/sim/types";

/** Tincture indices used by the rules (see FLAG_TINCTURES). */
const T_VERMELHAO = 2;
const T_NEGRO = 7;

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

function collectGlyphs(spec: FlagSpec, out: FlagGlyph[]): void {
  if (spec.charge) out.push(spec.charge.glyph);
  if (spec.canton) collectGlyphs(spec.canton, out);
  if (spec.quarters) for (const q of spec.quarters) collectGlyphs(q, out);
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
  if (spec.canton && !readable(spec.canton)) return false;
  if (spec.quarters) for (const q of spec.quarters) if (!readable(q)) return false;
  return true;
}

function symbolSafe(spec: FlagSpec): boolean {
  const glyphs: FlagGlyph[] = [];
  collectGlyphs(spec, glyphs);
  // 3. crescent + star anywhere.
  if (glyphs.includes("crescente") && glyphs.some((g) => STAR_GLYPHS.includes(g))) return false;
  const check = (s: FlagSpec): boolean => {
    const c = s.charge;
    if (c) {
      // 4. doubled angular runes.
      if (c.count > 1 && RUNE_GLYPHS.includes(c.glyph)) return false;
      // 5. black sun wheels, and black wheels on red.
      if (WHEEL_GLYPHS.includes(c.glyph) && c.tincture === T_NEGRO) return false;
      if (c.tincture === T_NEGRO && s.tinctures.includes(T_VERMELHAO) && c.position === "center") return false;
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
  if (c.count === 1 && c.position === "center" && NATIONAL_CHARGES.includes(c.glyph)) return false;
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
