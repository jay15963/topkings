/**
 * Hereditary flags (GDD §4, M5 §6c): division + 2–3 tinctures + one of 600+ procedural symbols
 * (src/ui/hud/flags/symbols.ts), with optional ordinary, border and crowned coat of arms (v2 specs;
 * v1 specs from older saves still render through the legacy glyph). Rebels invert the tinctures,
 * unions quarter the parents, colonies carry the mother in the canton, standards are totemic before
 * ~1500 a.S. Every spec passes ui-audio's `isFlagAcceptable` (hate/real-symbol filter) plus the local
 * rules below; a rejected spec is re-rolled, never produced.
 */
import type { Rng } from "../../core/names";
import { isFlagAcceptable } from "../../../ui/hud/flags/filter";
import { allSymbols, crownSymbols, symbolInfo, symbolsForEnv, symbolsOfFamily, SYMBOL_COUNT } from "../../../ui/hud/flags/symbols";
import { FLAG_DIVISIONS, FLAG_GLYPHS, FLAG_TINCTURES, type FlagArms, type FlagBorder, type FlagCharge, type FlagDivision, type FlagGlyph, type FlagOrdinary, type FlagSpec } from "../types";

/** Current FlagSpec version written by this generator (v1 = M1–M4 glyph flags). */
export const FLAG_SPEC_VERSION = 2;

const METALS = FLAG_TINCTURES.map((t, i) => (t.metal ? i : -1)).filter((i) => i >= 0);
const COLOURS = FLAG_TINCTURES.map((t, i) => (t.metal ? -1 : i)).filter((i) => i >= 0);

const DIVISION_WEIGHT: Record<FlagDivision, number> = {
  plain: 5,
  perPale: 6,
  perFess: 6,
  perBend: 6,
  perBendSinister: 4,
  perChevron: 5,
  perSaltire: 3,
  quarterly: 2,
  tiercedPale: 3,
  tiercedFess: 3,
  chief: 5,
  base: 4,
  bordure: 4,
  gyronny: 2,
  wavy: 5,
};

/** Environment hint for the charge (the land shapes the emblem). */
export type FlagEnv = "coast" | "river" | "mountain" | "forest" | "steppe" | "desert" | "cold" | "lume" | "plain";


function pickDivision(rng: Rng, exclude?: FlagDivision): FlagDivision {
  const items = FLAG_DIVISIONS.filter((d) => d !== exclude);
  return rng.weighted(
    items,
    items.map((d) => DIVISION_WEIGHT[d]),
  );
}

function fieldCount(d: FlagDivision): number {
  switch (d) {
    case "plain":
      return 1;
    case "tiercedPale":
    case "tiercedFess":
      return 3;
    default:
      return 2;
  }
}

/** Field tinctures alternating metal/colour (rule of tincture) so every division reads clearly. */
function pickTinctures(rng: Rng, n: number, keep?: number): number[] {
  const out: number[] = [];
  let metalFirst = rng.chance(0.4);
  if (keep !== undefined) {
    out.push(keep);
    metalFirst = FLAG_TINCTURES[keep].metal;
  }
  while (out.length < Math.max(2, n)) {
    const wantMetal = out.length % 2 === 0 ? metalFirst : !metalFirst;
    const pool = (wantMetal ? METALS : COLOURS).filter((t) => !out.includes(t));
    out.push(pool.length ? rng.pick(pool) : rng.pick(COLOURS.filter((t) => !out.includes(t))));
  }
  return out;
}

function chargeTincture(rng: Rng, field: readonly number[]): number {
  // Metal on colour or colour on metal, never the same as the main field.
  const main = field[0];
  const pool = (FLAG_TINCTURES[main].metal ? COLOURS : METALS).filter((t) => !field.includes(t) || field.length < 2);
  const p = pool.length ? pool : FLAG_TINCTURES[main].metal ? COLOURS : METALS;
  return rng.pick(p);
}

/** Families that read best alone (one big charge); simpler ones may be repeated. */
const SINGLE_FAMILIES = new Set(["fera", "ave", "cena", "edificio", "arvore", "montanha", "onda", "no"]);

/** A procedural symbol for an environment (75%) or from the whole catalogue. */
function pickSym(rng: Rng, env: FlagEnv): number {
  const local = symbolsForEnv(env);
  if (local.length && rng.chance(0.72)) return rng.pick(local);
  return rng.int(0, SYMBOL_COUNT - 1);
}

/** A symbol whose legacy look matches an old glyph (keeps lineage across the v1 → v2 change). */
function symForGlyph(rng: Rng, glyph: FlagGlyph): number {
  const ids = allSymbols().filter((s) => s.legacy === glyph);
  return ids.length ? rng.pick(ids).id : rng.int(0, SYMBOL_COUNT - 1);
}

/** Another symbol of the same family (rebels keep the emblem's kind but change it). */
function siblingSym(rng: Rng, sym: number): number {
  const info = symbolInfo(sym);
  if (!info) return rng.int(0, SYMBOL_COUNT - 1);
  return rng.pick(symbolsOfFamily(info.family));
}

function pickCharge(rng: Rng, env: FlagEnv, field: readonly number[], prefer?: FlagGlyph, preferSym?: number): FlagCharge {
  const sym = preferSym ?? (prefer ? symForGlyph(rng, prefer) : pickSym(rng, env));
  const info = symbolInfo(sym);
  const glyph: FlagGlyph = info?.legacy ?? prefer ?? rng.pick(FLAG_GLYPHS);
  const single = info ? SINGLE_FAMILIES.has(info.family) : false;
  const count = single ? rng.weighted([1, 2, 3] as const, [0.92, 0.03, 0.05]) : rng.weighted([1, 2, 3] as const, [0.72, 0.12, 0.16]);
  const position = rng.weighted(["center", "chief", "hoist", "fly", "canton"] as const, [0.6, 0.12, 0.12, 0.08, 0.08]);
  return { glyph, sym, tincture: chargeTincture(rng, field), position, count };
}

/** Contrasting tincture for something laid on `under` (metal on colour, colour on metal). */
function onTop(rng: Rng, under: readonly number[]): number {
  const metal = FLAG_TINCTURES[under[0]]?.metal;
  const pool = (metal ? COLOURS : METALS).filter((t) => !under.includes(t));
  return pool.length ? rng.pick(pool) : rng.pick(metal ? COLOURS : METALS);
}

const ORDINARY_KINDS: FlagOrdinary["kind"][] = ["pale", "fess", "bend", "bendSinister", "chevron", "twoBars", "twoPales", "orle", "pile"];
const ORDINARY_OK = new Set<FlagDivision>(["plain", "perPale", "perFess", "perBend", "chief", "base"]);

function pickOrdinary(rng: Rng, division: FlagDivision, field: readonly number[]): FlagOrdinary | undefined {
  if (!ORDINARY_OK.has(division) || !rng.chance(0.3)) return undefined;
  let kind = rng.pick(ORDINARY_KINDS);
  // Bands along the division line would merge into it.
  if ((division === "perPale" && (kind === "pale" || kind === "twoPales")) || (division === "perFess" && (kind === "fess" || kind === "twoBars"))) kind = "bend";
  if (division === "perBend" && kind === "bend") kind = "bendSinister";
  const line = rng.weighted(["straight", "wavy", "indented", "embattled"] as const, [0.55, 0.2, 0.15, 0.1]);
  const n = division === "plain" ? 1 : 2;
  const fieldTs = field.slice(0, n);
  return { kind, line: kind === "chevron" || kind === "pile" || kind === "orle" ? "straight" : line, tincture: onTop(rng, fieldTs) };
}

function pickBorder(rng: Rng, division: FlagDivision, field: readonly number[]): FlagBorder | undefined {
  if (division === "bordure" || !rng.chance(0.16)) return undefined;
  const kind = rng.weighted(["plain", "indented", "compony", "bezants", "engrailed"] as const, [0.3, 0.2, 0.2, 0.15, 0.15]);
  const tincture = onTop(rng, [field[0]]);
  let tincture2 = onTop(rng, [tincture]);
  if (tincture2 === tincture) tincture2 = FLAG_TINCTURES[tincture].metal ? 7 : 0;
  return { kind, tincture, tincture2 };
}

const SHIELDS: FlagArms["shield"][] = ["heater", "round", "iberian", "kite", "oval", "lozenge", "french"];

/** Coat of arms holding the charge (more common for larger, later realms: the caller decides `p`). */
function pickArms(rng: Rng, field: readonly number[], charge: FlagCharge, p: number): FlagArms | undefined {
  if (!rng.chance(p)) return undefined;
  const shield = rng.weighted(SHIELDS, [0.3, 0.1, 0.15, 0.1, 0.12, 0.06, 0.17]);
  // The escutcheon contrasts with the flag field; the charge contrasts with the escutcheon.
  const fieldT = onTop(rng, [field[0]]);
  const arms: FlagArms = { shield, field: fieldT, crown: -1, crownTincture: 0 };
  if (rng.chance(0.3)) {
    arms.div = rng.pick(["perPale", "perFess", "chief"] as const);
    const f2 = onTop(rng, [fieldT]);
    // keep metal/colour alternation readable: second half shares the metal class of nothing in field
    arms.field2 = f2 === fieldT ? (fieldT === 0 ? 1 : 0) : f2;
  }
  charge.tincture = onTop(rng, arms.field2 !== undefined && arms.div !== "chief" ? [fieldT, arms.field2] : [fieldT]);
  if (arms.field2 !== undefined && arms.div !== "chief" && FLAG_TINCTURES[fieldT].metal !== FLAG_TINCTURES[arms.field2].metal) {
    // halves of both classes: the charge needs a third tincture that differs from both
    const pool = FLAG_TINCTURES.map((_, i) => i).filter((i) => i !== fieldT && i !== arms.field2);
    charge.tincture = rng.pick(pool);
  }
  charge.position = "center";
  if (rng.chance(0.55)) {
    arms.crown = rng.pick(crownSymbols());
    arms.crownTincture = rng.chance(0.75) ? 0 : 1;
    if (field.includes(arms.crownTincture)) arms.crownTincture = arms.crownTincture === 0 ? 1 : 0;
  }
  arms.wreath = rng.chance(0.25);
  return arms;
}

/** Adds the M5 extras (ordinary, border, arms) to a base spec. */
function dress(rng: Rng, f: FlagSpec, armsP: number): FlagSpec {
  f.v = FLAG_SPEC_VERSION;
  if (f.totemic || !f.charge) return f;
  const ord = pickOrdinary(rng, f.division, f.tinctures);
  if (ord) f.ordinary = ord;
  const b = pickBorder(rng, f.division, f.tinctures);
  if (b) f.border = b;
  if (!f.canton && !f.quarters) {
    const a = pickArms(rng, f.tinctures, f.charge, armsP);
    if (a) f.arms = a;
  }
  if (f.ordinary && f.charge && !f.arms && f.charge.tincture === f.ordinary.tincture) f.charge.tincture = onTop(rng, [f.ordinary.tincture]);
  return f;
}

/** Local extra rules on top of isFlagAcceptable (look-alikes the shared filter does not know about). */
function locallyAcceptable(f: FlagSpec): boolean {
  // A plain single field with a single central sun/star reads like a real emblem flag.
  if (f.division === "plain" && f.charge && f.charge.count === 1 && f.charge.position === "center") {
    if (f.charge.glyph === "sol" || f.charge.glyph === "solRaiado" || f.charge.glyph === "estrelaOito") return false;
  }
  // Crescent with a star-like companion is excluded by GDD (no crescent+star).
  if (f.charge?.glyph === "crescente" && f.charge.count > 1) return false;
  // Two lightning-like repeated sharp charges side by side (runic look) — avoid double lances/spears.
  if (f.charge && f.charge.count === 2 && (f.charge.glyph === "lanca" || f.charge.glyph === "veio")) return false;
  // Tricolour bands of two colours + metal mirror real national tricolours too closely: force a charge.
  if ((f.division === "tiercedPale" || f.division === "tiercedFess") && !f.charge) return false;
  // Plain bicolour halves without a charge also look national.
  if ((f.division === "perPale" || f.division === "perFess") && !f.charge && !f.canton && !f.quarters) return false;
  return true;
}

function accept(f: FlagSpec): boolean {
  return isFlagAcceptable(f) && locallyAcceptable(f);
}

/** Strip nested canton/quarters/border/arms (depth ≤ 1); an armed charge is re-tinted for the bare field. */
export function flatFlag(f: FlagSpec): FlagSpec {
  const out: FlagSpec = { division: f.division, tinctures: f.tinctures.slice(), charge: f.charge ? { ...f.charge } : null, totemic: f.totemic };
  if (f.v !== undefined) out.v = f.v;
  if (f.ordinary) out.ordinary = { ...f.ordinary };
  if (out.charge && (f.arms || out.tinctures.slice(0, f.division === "plain" ? 1 : 3).every((t) => t === out.charge!.tincture) || out.tinctures[0] === out.charge.tincture)) {
    const metal = FLAG_TINCTURES[out.tinctures[0]]?.metal;
    const pool = (metal ? COLOURS : METALS).filter((t) => !out.tinctures.includes(t) && t !== out.ordinary?.tincture);
    out.charge.tincture = pool[0] ?? (metal ? 7 : 0);
    out.charge.position = "center";
  }
  return out;
}

function retry(rng: Rng, make: (r: Rng, attempt: number) => FlagSpec, fallback: () => FlagSpec): FlagSpec {
  for (let i = 0; i < 24; i++) {
    const f = make(rng, i);
    if (accept(f)) return f;
  }
  const fb = fallback();
  return accept(fb) ? fb : { division: "bordure", tinctures: [2, 0], charge: { glyph: "espiga", tincture: 0, position: "center", count: 1 }, totemic: fb.totemic };
}

/** A brand-new flag (seed band). */
export function newFlag(rng: Rng, env: FlagEnv, totemic: boolean): FlagSpec {
  return retry(
    rng,
    (r) => {
      const division = pickDivision(r);
      const tinctures = pickTinctures(r, fieldCount(division));
      return dress(r, { division, tinctures, charge: pickCharge(r, env, tinctures), totemic }, 0.2);
    },
    () => ({ division: "chief", tinctures: [3, 0], charge: { glyph: "espiga", tincture: 0, position: "center", count: 1 }, totemic }),
  );
}

/** Kin flag (exodus / collapse successor): keeps one tincture or the glyph, changes the rest. */
export function kinFlag(rng: Rng, parent: FlagSpec, env: FlagEnv, totemic: boolean): FlagSpec {
  return retry(
    rng,
    (r, attempt) => {
      const keepGlyph = r.chance(0.55) && attempt < 12;
      const division = r.chance(0.6) ? pickDivision(r, parent.division) : parent.division;
      const tinctures = pickTinctures(r, fieldCount(division), parent.tinctures[0]);
      if (!keepGlyph) {
        // Keep the glyph would make the flags too similar: swap the main tincture for variety.
        tinctures.reverse();
      }
      const keep = keepGlyph && parent.charge ? parent.charge : null;
      const charge = pickCharge(r, env, tinctures, keep && keep.sym === undefined ? keep.glyph : undefined, keep?.sym);
      const f = dress(r, { division, tinctures, charge, totemic }, parent.arms ? 0.6 : 0.2);
      // Kin often keep the parent's shield shape and crown.
      if (f.arms && parent.arms && r.chance(0.6)) {
        f.arms.shield = parent.arms.shield;
        if (parent.arms.crown >= 0) f.arms.crown = parent.arms.crown;
      }
      return f;
    },
    () => ({ ...flatFlag(parent), totemic }),
  );
}

/** Rebel flag: the mother's tinctures inverted (field ↔ charge), same glyph family. */
export function rebelFlag(rng: Rng, mother: FlagSpec, env: FlagEnv, totemic: boolean): FlagSpec {
  return retry(
    rng,
    (r, attempt) => {
      const division = attempt < 8 ? mother.division : pickDivision(r, mother.division);
      let tinctures = mother.tinctures.slice().reverse();
      if (mother.charge && !tinctures.includes(mother.charge.tincture)) tinctures[0] = mother.charge.tincture;
      if (tinctures.length < fieldCount(division)) tinctures = pickTinctures(r, fieldCount(division), tinctures[0]);
      tinctures = tinctures.slice(0, Math.max(2, fieldCount(division)));
      const mc = mother.charge;
      const glyph = mc && attempt < 4 && mc.sym === undefined ? mc.glyph : undefined;
      // Rebels keep the emblem's family but take another of its kind (or the very emblem, early tries).
      const sym = mc && mc.sym !== undefined && attempt < 6 ? (r.chance(0.4) ? mc.sym : siblingSym(r, mc.sym)) : undefined;
      const charge = pickCharge(r, env, tinctures, glyph, sym);
      // Inverted colours: the mother's field becomes the charge, when it keeps the metal/colour contrast.
      if (mc && mother.tinctures[0] !== tinctures[0] && FLAG_TINCTURES[mother.tinctures[0]].metal !== FLAG_TINCTURES[tinctures[0]].metal) charge.tincture = mother.tinctures[0];
      const f = dress(r, { division, tinctures, charge, totemic }, mother.arms ? 0.15 : 0.1);
      // An inverted border: the mother's colours swapped.
      if (mother.border && !f.border && division !== "bordure") f.border = { ...mother.border, tincture: mother.border.tincture2, tincture2: mother.border.tincture };
      return f;
    },
    () => ({ ...flatFlag(mother), tinctures: mother.tinctures.slice().reverse(), totemic }),
  );
}

/** Union flag: the parents quartered (≤ 4). */
export function unionFlag(rng: Rng, parents: readonly FlagSpec[], totemic: boolean): FlagSpec {
  const quarters = parents.slice(0, 4).map(flatFlag);
  while (quarters.length < 4) quarters.push(flatFlag(quarters[quarters.length % Math.max(1, parents.length)]));
  const base = quarters[0];
  return retry(
    rng,
    () => ({ v: FLAG_SPEC_VERSION, division: "quarterly", tinctures: base.tinctures.slice(0, 2), charge: null, quarters, totemic }),
    () => ({ division: "quarterly", tinctures: [0, 2], charge: null, quarters, totemic }),
  );
}

/** Colony flag: new field + charge, the mother in the canton. */
export function colonyFlag(rng: Rng, mother: FlagSpec, env: FlagEnv, totemic: boolean): FlagSpec {
  return retry(
    rng,
    (r) => {
      const division = r.chance(0.5) ? "plain" : r.pick(["perFess", "base", "bordure", "wavy"] as const);
      const tinctures = pickTinctures(r, fieldCount(division), mother.tinctures[1] ?? mother.tinctures[0]);
      const charge = pickCharge(r, env, tinctures);
      charge.position = r.chance(0.5) ? "fly" : "center";
      return dress(r, { division, tinctures, charge, canton: flatFlag(mother), totemic }, 0);
    },
    () => ({ division: "plain", tinctures: [3, 0], charge: null, canton: flatFlag(mother), totemic }),
  );
}

/** Same flag with the totemic flag set/cleared (standards become banners around 1500 a.S.). */
export function withTotemic(f: FlagSpec, totemic: boolean): FlagSpec {
  const out: FlagSpec = { ...f, totemic };
  if (f.canton) out.canton = { ...f.canton, totemic };
  if (f.quarters) out.quarters = f.quarters.map((q) => ({ ...q, totemic }));
  return out;
}

/** Hash of a flag for checksums. */
export function flagHash(f: FlagSpec): number {
  let h = FLAG_DIVISIONS.indexOf(f.division) + 1;
  for (const t of f.tinctures) h = h * 11 + t;
  if (f.charge) h = h * 41 + FLAG_GLYPHS.indexOf(f.charge.glyph);
  if (f.charge?.sym !== undefined) h = (h * 31 + f.charge.sym) | 0;
  if (f.ordinary) h = (h * 13 + f.ordinary.kind.length * 7 + f.ordinary.tincture) | 0;
  if (f.border) h = (h * 17 + f.border.kind.length * 5 + f.border.tincture) | 0;
  if (f.arms) h = (h * 19 + f.arms.shield.length * 11 + f.arms.field * 3 + f.arms.crown) | 0;
  if (f.canton) h = h * 3 + 1;
  if (f.quarters) h = h * 5 + f.quarters.length;
  return h | 0;
}
