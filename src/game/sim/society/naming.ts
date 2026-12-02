/**
 * Civ names = invented root + pt-BR title (GDD §4, §6c): "Reino de Toruma", "Liga Livre de Vessa",
 * "Porto Karum", "Principado de Karum do Sul", "República de Torumel", "Segundo Império de Oru".
 * Titles are generic Portuguese words, varied by how the polity was born, its stage and the era it
 * was founded in (archaic realms are Reinos and Ligas; Repúblicas, Principados and Grão-Ducados
 * appear later). Colonies no longer default to "Nova X": see `colonyRoot`.
 */
import { hashString, isAcceptableName } from "../../core/names";
import type { PolityStage } from "../types";

/** How the polity was born decides its title family. */
export type NameStyle = "plain" | "free" | "union" | "colony" | "successor";

export type Gender = "m" | "f" | "mp" | "fp" | "none";

/** Era a title becomes available in (by founding year a.S.; the clock counts down from 4000). */
type Era = 0 | 1 | 2;

interface Descriptor {
  text: string;
  gender: Gender;
  /** Earliest era it may be picked in (0 = always). */
  era: Era;
}

const D = (text: string, gender: Gender, era: Era = 0): Descriptor => ({ text, gender, era });

/** Founded after 3500 a.S. = era 1 (classic), after 2900 a.S. = era 2 (late); before: archaic. */
function eraOf(bornYearAS: number): Era {
  return bornYearAS <= 2900 ? 2 : bornYearAS <= 3500 ? 1 : 0;
}

const TABLE: Record<NameStyle, Record<PolityStage, Descriptor[]>> = {
  plain: {
    band: [D("Bando", "m")],
    tribe: [D("Tribo", "f"), D("Povo", "m"), D("Clã", "m")],
    chiefdom: [D("Chefia", "f"), D("Senhorio", "m"), D("Condado", "m", 1), D("Principado", "m", 2)],
    kingdom: [D("Reino", "m"), D("Reino", "m"), D("Principado", "m", 1), D("Grão-Ducado", "m", 2)],
    empire: [D("Império", "m"), D("Império", "m"), D("Domínio", "m", 1), D("Alto Reino", "m", 1)],
  },
  free: {
    band: [D("Bando Livre", "m")],
    tribe: [D("Liga Livre", "f"), D("Liga Livre", "f"), D("Conselho", "m"), D("Povo Livre", "m")],
    chiefdom: [D("Liga Livre", "f"), D("Confederação", "f"), D("Conselho Livre", "m")],
    kingdom: [D("Liga", "f"), D("Confederação", "f"), D("República", "f", 1), D("República Livre", "f", 2)],
    empire: [D("Grande Liga", "f"), D("Império", "m"), D("República", "f", 1), D("Grande República", "f", 2)],
  },
  union: {
    band: [D("Bando", "m")],
    tribe: [D("Tribos Unidas", "fp"), D("Povos Unidos", "mp")],
    chiefdom: [D("União", "f"), D("Confederação", "f")],
    kingdom: [D("Reino Unido", "m"), D("Confederação", "f"), D("Reinos Unidos", "mp", 1), D("Liga", "f")],
    empire: [D("Império Unido", "m"), D("Confederação", "f"), D("Domínio Unido", "m", 1)],
  },
  colony: {
    band: [D("", "none")],
    tribe: [D("", "none")],
    chiefdom: [D("", "none"), D("Colônia", "f"), D("Senhorio", "m")],
    kingdom: [D("Reino", "m"), D("Domínio", "m"), D("Principado", "m", 1), D("República", "f", 2)],
    empire: [D("Império", "m"), D("Domínio", "m")],
  },
  successor: {
    band: [D("Bando", "m")],
    tribe: [D("Marca", "f"), D("Senhorio", "m")],
    chiefdom: [D("Marca", "f"), D("Senhorio", "m"), D("Condado", "m", 1)],
    kingdom: [D("Reino", "m"), D("Principado", "m"), D("Grão-Ducado", "m", 1), D("Domínio", "m", 2)],
    empire: [D("Império", "m"), D("Alto Reino", "m")],
  },
};

const ORD_M = ["", "", "Segundo", "Terceiro", "Quarto", "Quinto", "Sexto", "Sétimo", "Oitavo", "Nono", "Décimo"];
const ORD_F = ["", "", "Segunda", "Terceira", "Quarta", "Quinta", "Sexta", "Sétima", "Oitava", "Nona", "Décima"];

export interface ComposedName {
  name: string;
  /** Definite article for titles ("o", "a", "as", "" for a bare colony name). */
  article: string;
  gender: Gender;
}

/**
 * Compose the full name. `variant` picks between equivalent descriptors (stable per polity),
 * `ordinal` ≥ 2 prefixes "Segundo/Segunda…", `bornYearAS` (founding year, fixed per polity) gates
 * the later titles so an archaic realm is never a "República".
 */
export function composeName(
  root: string,
  stage: PolityStage,
  style: NameStyle,
  variant: number,
  ordinal: number,
  bornYearAS = 4000,
): ComposedName {
  const era = eraOf(bornYearAS);
  const all = TABLE[style][stage];
  const list = all.filter((d) => d.era <= era);
  const d = list[(variant + (hashString(root) & 7)) % list.length] ?? all[0];
  if (!d.text) return { name: root, article: "", gender: "none" };
  const fem = d.gender === "f" || d.gender === "fp";
  const ord = ordinal >= 2 ? `${(fem ? ORD_F : ORD_M)[Math.min(10, ordinal)]} ` : "";
  const article = d.gender === "m" ? "o" : d.gender === "f" ? "a" : d.gender === "mp" ? "os" : d.gender === "fp" ? "as" : "";
  return { name: `${ord}${d.text} de ${root}`, article, gender: d.gender };
}

// ---------------------------------------------------------------------------------------------
// Colony roots (GDD §6c "nomes melhores")
// ---------------------------------------------------------------------------------------------

/** What the colony site looks like (filled by the engine from the grid). */
export interface ColonySite {
  coastal: boolean;
  river: boolean;
  highland: boolean;
  marsh: boolean;
  arid: boolean;
  forest: boolean;
  cold: boolean;
  /** Reached over the sea (far from the mother). */
  overSea: boolean;
  /** Colony position relative to the mother's capital (degrees). */
  dLat: number;
  dLon: number;
}

/** Words that are epithets, not roots (stripped when a colony derives from a composed name). */
const EPITHET_WORDS = new Set([
  "nova", "novo", "porto", "alto", "alta", "baixo", "baixa", "foz", "do", "da", "dos", "das", "de",
  "rio", "mar", "costa", "serra", "juncos", "brejo", "areias", "mata", "neves", "norte", "sul", "leste",
  "oeste", "aguas", "águas", "vale", "campos", "pedras", "ilhas",
]);

/** The bare invented root of a (possibly composed) name: "Porto Karum do Sul" → "Karum". */
export function coreRoot(name: string): string {
  const parts = name.split(/\s+/).filter((w) => w && !EPITHET_WORDS.has(w.toLowerCase()));
  return parts.sort((a, b) => b.length - a.length)[0] ?? name;
}

const VOWELS = "aeiouyáéíóúâêôãõ";
const SUFFIXES = ["el", "ena", "ir", "ara", "an", "ura", "esh", "ith", "ade", "ela", "um", "orin", "aya", "et"];

/** Mother-root derivation: "Toruma" → "Torumel" / "Torumara"; keeps the family sound. */
export function deriveRoot(mother: string, h: number): string {
  const core = coreRoot(mother);
  let stem = core;
  while (stem.length > 3 && VOWELS.includes(stem[stem.length - 1].toLowerCase())) stem = stem.slice(0, -1);
  if (stem.length > 7) stem = stem.slice(0, 7);
  for (let k = 0; k < SUFFIXES.length; k++) {
    const suf = SUFFIXES[(h + k) % SUFFIXES.length];
    // Avoid doubled letters at the joint ("Karum" + "um").
    const joint = stem[stem.length - 1].toLowerCase() === suf[0] ? stem.slice(0, -1) : stem;
    const w = joint + suf;
    if (w.toLowerCase() !== core.toLowerCase() && w.length >= 4 && acceptableRoot(w)) return w;
  }
  return core;
}

/**
 * Everyday English/Portuguese words the invented languages can stumble on ("Life", "Seven", "Rosa"):
 * a root must read as a foreign name, not as a word the player knows.
 */
const COMMON_WORDS = new Set(
  (
    "a an and are air all art bad bar bat bed bee big bin bit boy bus but can car cat cow cry cup cut dad day die dog dot " +
    "ear eat egg end eye fan far fat few fig fin fir fit fly for fox fun gas get god gun hat hen her him hit hot " +
    "ice ill ink its jam jar job joy key kid kin kit lab law lay leg let lid lie lip log lot low mad man map mat may " +
    "men mix mob mom mud mug net new nor not now nut oak odd off oil old one our out owl own pan pen pet pie pig pin " +
    "pit pot put rat raw red rib rid rim rot row rub run sad saw sea see set sew she shy sin sip sit six ski sky son " +
    "sun tab tan tap tar tea ten the tie tin tip toe ton top toy try tub two use van vet war was wax way web wet who " +
    "why win wit yes yet you zoo life love live time home hope fire hand head king lord kill dead dark evil hell " +
    "seven eight nine five four three twelve nike apple google sony tesla rome roma love lima kiev " +
    "rosa casa mesa vida mar sol lua rio pai mae mãe filho amor dor medo bola gato rato pato vaca sapo boca mão " +
    "pele osso sal mel pão fogo água terra ceu céu noite dia tia tio avó avô bebe bebê nada tudo todo toda mais " +
    "menos sim não nao bom boa mau ruim rei deus diabo rua lado vale pena pena sete oito nove dez cinco quatro tres três"
  ).split(/\s+/),
);

/** A generated root that passes the profanity/real-name filter and is not an everyday word. */
export function acceptableRoot(name: string): boolean {
  if (!isAcceptableName(name)) return false;
  for (const w of name.split(/[\s-]+/)) if (!EPITHET_WORDS.has(w.toLowerCase()) && COMMON_WORDS.has(w.toLowerCase())) return false;
  return true;
}

const pick = <T>(xs: readonly T[], h: number): T => xs[h % xs.length];

/** Geographic epithets for a root, in the order the site suggests them. */
function epithets(site: ColonySite, root: string): string[] {
  const out: string[] = [];
  if (site.coastal) out.push(`Porto ${root}`, `${root} da Costa`);
  if (site.river) out.push(`${root} do Rio`, `Foz ${root}`);
  if (site.highland) out.push(`Alto ${root}`, `${root} da Serra`);
  if (site.marsh) out.push(`${root} dos Juncos`, `Baixa ${root}`);
  if (site.arid) out.push(`${root} das Areias`);
  if (site.forest) out.push(`${root} da Mata`);
  if (site.cold) out.push(`${root} das Neves`);
  const ns = Math.abs(site.dLat) >= Math.abs(site.dLon) * 0.8;
  out.push(ns ? (site.dLat > 0 ? `${root} do Norte` : `${root} do Sul`) : site.dLon > 0 ? `${root} do Leste` : `${root} do Oeste`);
  return out;
}

/**
 * A colony's root (its short name). Mix: ~35 % a derivation of the mother's root ("Torumel"),
 * ~25 % a fresh word of the culture's language, ~33 % a geographic epithet on the mother's or a
 * derived root ("Porto Karum", "Karum do Sul", "Alto Torumel"), and "Nova X" only rarely, for a
 * colony across the sea. Deterministic in `h` (a hash of the colony's id/seed); no rng draws.
 */
export function colonyRoot(mother: string, fresh: () => string, site: ColonySite, h: number): string {
  const core = coreRoot(mother);
  const r = h % 100;
  const h2 = (h >>> 7) ^ (h >>> 19);
  let out: string;
  if (site.overSea && r < 7) out = `Nova ${core}`;
  else if (r < 42) out = deriveRoot(core, h2);
  else if (r < 67) {
    out = fresh();
    if (!acceptableRoot(out)) out = deriveRoot(core, h2 + 2);
  }
  else {
    const base = (h2 & 3) === 0 ? deriveRoot(core, h2 >>> 3) : core;
    const eps = epithets(site, base);
    // The site's strongest trait comes first; a little variety among the first three.
    out = pick(eps.slice(0, Math.min(3, eps.length)), h2 >>> 5);
  }
  return out.length <= 22 && acceptableRoot(out) ? out : deriveRoot(core, h2 + 1);
}

/** "o Reino de X" / "a Liga Livre de Y" / "Porto Karum" (lower-case article, mid-sentence). */
export function withArticle(n: ComposedName): string {
  return n.article ? `${n.article} ${n.name}` : n.name;
}

/** "do Reino de X" / "da Liga…" / "de Porto Karum". */
export function deName(n: ComposedName): string {
  switch (n.article) {
    case "o":
      return `do ${n.name}`;
    case "a":
      return `da ${n.name}`;
    case "os":
      return `dos ${n.name}`;
    case "as":
      return `das ${n.name}`;
    default:
      return `de ${n.name}`;
  }
}

/** "pelo Reino de X" / "pela Liga…" / "por Porto Karum". */
export function porName(n: ComposedName): string {
  switch (n.article) {
    case "o":
      return `pelo ${n.name}`;
    case "a":
      return `pela ${n.name}`;
    case "os":
      return `pelos ${n.name}`;
    case "as":
      return `pelas ${n.name}`;
    default:
      return `por ${n.name}`;
  }
}

/** Pick the singular or plural verb form for a polity subject. */
export function vb(n: ComposedName, singular: string, pluralForm: string): string {
  return n.gender === "mp" || n.gender === "fp" ? pluralForm : singular;
}

/** Verb agreement: "Nasce" / "Nascem". */
export function plural(n: ComposedName): boolean {
  return n.gender === "mp" || n.gender === "fp";
}

/** Capitalise the first letter of a sentence. */
export function cap(s: string): string {
  return s ? s[0].toUpperCase() + s.slice(1) : s;
}

/** Keep a notice title ≤ 40 chars: try candidates in order, else hard-trim. */
export function fitTitle(...candidates: string[]): string {
  for (const c of candidates) if (c.length <= 40) return c;
  const last = candidates[candidates.length - 1];
  return last.length <= 40 ? last : `${last.slice(0, 39)}…`;
}

/** "Em 2311 a.S." / "No Ano 0". */
export function yearPhrase(yearAS: number): string {
  return yearAS <= 0 ? "No Ano 0" : `Em ${yearAS} a.S.`;
}

/** Join names in pt-BR: "A, B e C". */
export function joinPt(items: readonly string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  return `${items.slice(0, -1).join(", ")} e ${items[items.length - 1]}`;
}

/** Number in pt-BR words for small counts (texts read better). */
export function countPt(n: number, fem = false): string {
  const m = ["zero", "um", "dois", "três", "quatro", "cinco", "seis", "sete", "oito", "nove", "dez"];
  const f = ["zero", "uma", "duas", "três", "quatro", "cinco", "seis", "sete", "oito", "nove", "dez"];
  return n >= 0 && n <= 10 ? (fem ? f : m)[n] : String(n);
}

/** "12 mil" / "1,2 milhão" / "800" — readable populations. */
export function popPt(n: number): string {
  if (n >= 1_000_000) {
    const v = Math.round(n / 100_000) / 10;
    return `${String(v).replace(".", ",")} ${v >= 2 ? "milhões" : "milhão"}`;
  }
  if (n >= 10_000) return `${Math.round(n / 1000)} mil`;
  if (n >= 1000) return `${String(Math.round(n / 100) / 10).replace(".", ",")} mil`;
  return String(Math.round(n / 10) * 10);
}
