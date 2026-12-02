/**
 * Seeded pt-BR hero names and epithets (sim-lume). Same procedural style as the rest of Iomar
 * ("Ithra Venn"): the personal name comes from the realm's language when the bridge offers one,
 * else from neutral syllables; the epithet is earned from the founding deed.
 */
import type { Rng } from "../../core/names";
import type { DeedKind, HeroTrait } from "./types";

const ONSET = ["th", "v", "k", "s", "m", "n", "r", "l", "d", "t", "y", "h", "z", "dr", "kh", "br"];
const VOWEL = ["a", "e", "i", "o", "u", "ae", "ei", "ia", "ou"];
const CODA = ["", "", "n", "r", "s", "l", "th", "m"];

function cap(s: string): string {
  return s.length === 0 ? s : s[0].toUpperCase() + s.slice(1);
}

/** 2–3 syllable word from the stream. */
export function syllables(rng: Rng): string {
  const n = rng.int(2, 3);
  let w = "";
  for (let i = 0; i < n; i++) w += rng.pick(ONSET) + rng.pick(VOWEL) + (i === n - 1 ? rng.pick(CODA) : "");
  return cap(w.length > 9 ? w.slice(0, 9) : w);
}

/** Epithets by founding deed: [masculine, feminine]. */
const EPITHETS: Record<DeedKind, [string, string][]> = {
  battle: [
    ["o Indomável", "a Indomável"],
    ["Quebra-Escudos", "Quebra-Escudos"],
    ["o Que Não Recua", "a Que Não Recua"],
    ["Lança do Vau", "Lança do Vau"],
    ["o Muitos-Contra-Um", "a Muitos-Contra-Um"],
  ],
  siege: [
    ["Rompe-Muralhas", "Rompe-Muralhas"],
    ["o Paciente", "a Paciente"],
    ["Senhor dos Portões", "Senhora dos Portões"],
  ],
  city: [
    ["o Fundador", "a Fundadora"],
    ["Pedra Primeira", "Pedra Primeira"],
    ["o Que Ergueu Muros", "a Que Ergueu Muros"],
  ],
  rascunho: [
    ["Caçador de Rascunhos", "Caçadora de Rascunhos"],
    ["o Que Viu o Ermo", "a Que Viu o Ermo"],
    ["Mata-Serpes", "Mata-Serpes"],
    ["Domador do Ermo", "Domadora do Ermo"],
  ],
};

export function heroEpithet(rng: Rng, deed: DeedKind, female: boolean): string {
  const e = rng.pick(EPITHETS[deed]);
  return female ? e[1] : e[0];
}

const TRAITS: readonly HeroTrait[] = ["bravo", "astuto", "incansavel", "devoto", "cacador"];
export function heroTraits(rng: Rng, deed: DeedKind): HeroTrait[] {
  const first: HeroTrait = deed === "rascunho" ? "cacador" : deed === "siege" ? "astuto" : deed === "city" ? "incansavel" : "bravo";
  const out: HeroTrait[] = [first];
  if (rng.chance(0.6)) {
    const t = rng.pick(TRAITS);
    if (t !== first) out.push(t);
  }
  return out;
}
