/**
 * Civ names = invented root + pt-BR descriptor (GDD §4): "Reino de Toruma", "Liga Livre de Vessa",
 * "Nova Karum", "Reino Unido de Tavar-Ithra", "Segundo Império de Oru".
 */
import type { PolityStage } from "../types";

/** How the polity was born decides its descriptor family. */
export type NameStyle = "plain" | "free" | "union" | "colony" | "successor";

export type Gender = "m" | "f" | "mp" | "fp" | "none";

interface Descriptor {
  text: string;
  gender: Gender;
}

const D = (text: string, gender: Gender): Descriptor => ({ text, gender });

const TABLE: Record<NameStyle, Record<PolityStage, Descriptor[]>> = {
  plain: {
    band: [D("Bando", "m")],
    tribe: [D("Tribo", "f"), D("Povo", "m")],
    chiefdom: [D("Chefia", "f"), D("Senhorio", "m")],
    kingdom: [D("Reino", "m")],
    empire: [D("Império", "m")],
  },
  free: {
    band: [D("Bando Livre", "m")],
    tribe: [D("Liga Livre", "f")],
    chiefdom: [D("Liga Livre", "f")],
    kingdom: [D("Reino Livre", "m")],
    empire: [D("Império", "m")],
  },
  union: {
    band: [D("Bando", "m")],
    tribe: [D("Tribos Unidas", "fp")],
    chiefdom: [D("União", "f")],
    kingdom: [D("Reino Unido", "m")],
    empire: [D("Império Unido", "m")],
  },
  colony: {
    band: [D("", "none")],
    tribe: [D("", "none")],
    chiefdom: [D("", "none")],
    kingdom: [D("Reino", "m")],
    empire: [D("Império", "m")],
  },
  successor: {
    band: [D("Bando", "m")],
    tribe: [D("Marca", "f"), D("Senhorio", "m")],
    chiefdom: [D("Marca", "f"), D("Senhorio", "m")],
    kingdom: [D("Reino", "m")],
    empire: [D("Império", "m")],
  },
};

const ORD_M = ["", "", "Segundo", "Terceiro", "Quarto", "Quinto", "Sexto", "Sétimo", "Oitavo", "Nono", "Décimo"];
const ORD_F = ["", "", "Segunda", "Terceira", "Quarta", "Quinta", "Sexta", "Sétima", "Oitava", "Nona", "Décima"];

export interface ComposedName {
  name: string;
  /** Definite article for titles ("o", "a", "as", "" for "Nova X"). */
  article: string;
  gender: Gender;
}

/**
 * Compose the full name. `variant` picks between equivalent descriptors (stable per polity),
 * `ordinal` ≥ 2 prefixes "Segundo/Segunda…".
 */
export function composeName(root: string, stage: PolityStage, style: NameStyle, variant: number, ordinal: number): ComposedName {
  const list = TABLE[style][stage];
  const d = list[variant % list.length];
  if (style === "colony") {
    const colonyRoot = root.startsWith("Nova ") ? root : `Nova ${root}`;
    if (!d.text) return { name: colonyRoot, article: "", gender: "none" };
    return { name: `${d.text} de ${colonyRoot}`, article: "o", gender: "m" };
  }
  const fem = d.gender === "f" || d.gender === "fp";
  const ord = ordinal >= 2 ? `${(fem ? ORD_F : ORD_M)[Math.min(10, ordinal)]} ` : "";
  const article = d.gender === "m" ? "o" : d.gender === "f" ? "a" : d.gender === "mp" ? "os" : d.gender === "fp" ? "as" : "";
  return { name: `${ord}${d.text} de ${root}`, article, gender: d.gender };
}

/** "o Reino de X" / "a Liga Livre de Y" / "Nova Karum" (lower-case article, mid-sentence). */
export function withArticle(n: ComposedName): string {
  return n.article ? `${n.article} ${n.name}` : n.name;
}

/** "do Reino de X" / "da Liga…" / "de Nova Karum". */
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

/** "pelo Reino de X" / "pela Liga…" / "por Nova Karum". */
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
