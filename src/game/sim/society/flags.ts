/**
 * Hereditary flags (GDD §4): division + 2–3 tinctures + 1 of 40 glyphs. Rebels invert the tinctures,
 * unions quarter the parents, colonies carry the mother in the canton, standards are totemic before
 * ~1500 a.S. Every spec passes ui-audio's `isFlagAcceptable` (hate/real-symbol filter) plus the local
 * rules below; a rejected spec is re-rolled, never produced.
 */
import type { Rng } from "../../core/names";
import { isFlagAcceptable } from "../../../ui/hud/flags/filter";
import { FLAG_DIVISIONS, FLAG_GLYPHS, FLAG_TINCTURES, type FlagCharge, type FlagDivision, type FlagGlyph, type FlagSpec } from "../types";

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

const GLYPHS_BY_ENV: Record<FlagEnv, FlagGlyph[]> = {
  coast: ["onda", "concha", "peixe", "garca", "ondas"],
  river: ["ondas", "garca", "peixe", "lotus", "gota", "serpente"],
  mountain: ["montanha", "picos", "urso", "falcao", "torre", "machado"],
  forest: ["arvore", "pinheiro", "cervo", "folha", "coruja", "lobo"],
  steppe: ["cavalo", "lobo", "arco", "lanca", "touro", "falcao"],
  desert: ["escaravelho", "sol", "solRaiado", "serpente", "olho", "estrelaOito"],
  cold: ["urso", "lobo", "pinheiro", "estrelaOito", "crescente", "cervo"],
  lume: ["nascente", "veio", "chama", "olho", "sol", "anel"],
  plain: ["espiga", "flor", "touro", "roda", "sol", "chave", "coroa", "portal", "anel"],
};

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

function pickCharge(rng: Rng, env: FlagEnv, field: readonly number[], prefer?: FlagGlyph): FlagCharge {
  const glyph = prefer ?? (rng.chance(0.75) ? rng.pick(GLYPHS_BY_ENV[env]) : rng.pick(FLAG_GLYPHS));
  const count = rng.weighted([1, 2, 3] as const, [0.75, 0.12, 0.13]);
  const position = rng.weighted(["center", "chief", "hoist", "fly", "canton"] as const, [0.6, 0.12, 0.12, 0.08, 0.08]);
  return { glyph, tincture: chargeTincture(rng, field), position, count };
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

/** Strip nested canton/quarters (depth ≤ 1). */
export function flatFlag(f: FlagSpec): FlagSpec {
  return { division: f.division, tinctures: f.tinctures.slice(), charge: f.charge ? { ...f.charge } : null, totemic: f.totemic };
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
      return { division, tinctures, charge: pickCharge(r, env, tinctures), totemic };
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
      const charge = pickCharge(r, env, tinctures, keepGlyph && parent.charge ? parent.charge.glyph : undefined);
      return { division, tinctures, charge, totemic };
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
      const glyph = mother.charge && attempt < 4 ? mother.charge.glyph : undefined;
      const charge = pickCharge(r, env, tinctures, glyph);
      if (mother.charge) charge.tincture = mother.tinctures[0] !== tinctures[0] ? mother.tinctures[0] : charge.tincture;
      return { division, tinctures, charge, totemic };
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
    () => ({ division: "quarterly", tinctures: base.tinctures.slice(0, 2), charge: null, quarters, totemic }),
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
      return { division, tinctures, charge, canton: flatFlag(mother), totemic };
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
  if (f.canton) h = h * 3 + 1;
  if (f.quarters) h = h * 5 + f.quarters.length;
  return h | 0;
}
