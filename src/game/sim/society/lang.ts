/**
 * Procedural languages (GDD §4 "Identidade procedural"). A root language is a core/names Language
 * (phonology + ~90 morphemes). A daughter language is its parent plus 2–4 sound changes applied at a
 * cultural split ("Kerasu" → "Hersu"), so related peoples keep recognisably related names.
 */
import { Language, createRng, isAcceptableName, mixSeed, type Rng } from "../../core/names";

export interface SoundChange {
  id: string;
  /** pt-BR, human-readable. */
  label: string;
  apply(w: string): string;
}

const V = "aeiouy";
const isV = (ch: string | undefined) => !!ch && V.includes(ch);

function mapLetters(w: string, fn: (ch: string, i: number, s: string) => string): string {
  let out = "";
  for (let i = 0; i < w.length; i++) out += fn(w[i], i, w);
  return out;
}

export const SOUND_CHANGES: readonly SoundChange[] = [
  { id: "p-f", label: "p → f", apply: (w) => w.replace(/p(?!h)/g, "f") },
  { id: "k-h", label: "k → h antes de vogal", apply: (w) => w.replace(/k(?=[aeiouy])/g, "h") },
  {
    id: "final-v",
    label: "queda da vogal final",
    apply: (w) => (w.length >= 5 && isV(w[w.length - 1]) && /[nrlsmtk]/.test(w[w.length - 2]) ? w.slice(0, -1) : w),
  },
  { id: "a-o", label: "a → o", apply: (w) => w.replace(/a(?![iu])/g, "o") },
  {
    id: "syncope",
    label: "síncope da vogal medial",
    apply: (w) => {
      if (w.length < 6) return w;
      // Drop the first vowel that sits between two single consonants after the first syllable.
      for (let i = 2; i < w.length - 2; i++) {
        if (isV(w[i]) && !isV(w[i - 1]) && !isV(w[i + 1]) && isV(w[i - 2]) && isV(w[i + 2])) return w.slice(0, i) + w.slice(i + 1);
      }
      return w;
    },
  },
  { id: "t-d", label: "t → d entre vogais", apply: (w) => mapLetters(w, (c, i, s) => (c === "t" && isV(s[i - 1]) && isV(s[i + 1]) ? "d" : c)) },
  { id: "s-h", label: "s inicial → h", apply: (w) => (w[0] === "s" && w[1] !== "h" ? "h" + w.slice(1) : w) },
  { id: "e-i", label: "e → i", apply: (w) => w.replace(/e(?![iu])/g, "i") },
  { id: "u-o", label: "u → o", apply: (w) => mapLetters(w, (c, i, s) => (c === "u" && !"aeo".includes(s[i - 1] ?? "") ? "o" : c)) },
  { id: "r-l", label: "r → l", apply: (w) => w.replace(/r/g, "l") },
  { id: "th-t", label: "th → t", apply: (w) => w.replace(/th/g, "t") },
  { id: "v-b", label: "v → b", apply: (w) => w.replace(/v/g, "b") },
  { id: "ai-e", label: "ai → e, au → o", apply: (w) => w.replace(/ai/g, "e").replace(/au/g, "o") },
  { id: "g-k", label: "g → k", apply: (w) => w.replace(/g/g, "k") },
  { id: "d-z", label: "d → z entre vogais", apply: (w) => mapLetters(w, (c, i, s) => (c === "d" && isV(s[i - 1]) && isV(s[i + 1]) ? "z" : c)) },
  { id: "o-u", label: "o → u", apply: (w) => w.replace(/o(?![iu])/g, "u") },
  { id: "i-e-final", label: "i final → e", apply: (w) => (w.endsWith("i") ? w.slice(0, -1) + "e" : w) },
  { id: "n-final", label: "nasal final", apply: (w) => (w.length >= 4 && isV(w[w.length - 1]) ? w + "n" : w) },
  { id: "sh-s", label: "sh → s", apply: (w) => w.replace(/sh/g, "s") },
  { id: "y-i", label: "y → i", apply: (w) => w.replace(/y/g, "i") },
];

const CHANGE_BY_ID = new Map(SOUND_CHANGES.map((c) => [c.id, c]));

/** pt-BR label of a sound change id. */
export function soundChangeLabel(id: string): string {
  return CHANGE_BY_ID.get(id)?.label ?? id;
}

function plain(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase();
}

function wellFormed(w: string): boolean {
  if (w.length < 3 || w.length > 12) return false;
  if (!/[aeiouy]/.test(w)) return false;
  if (/(.)\1\1/.test(w)) return false;
  const squashed = w.replace(/th|sh|kh|zh/g, "C");
  if (/[^aeiouy]{3}/.test(squashed)) return false;
  if (/[aeiouy]{3}/.test(w)) return false;
  if (/(hh|yy|ii|uu|j$|v$|b$|g$|p$|f$|z$|d$)/.test(w)) return false;
  if (/h$/.test(w) && !/(th|sh)$/.test(w)) return false;
  return true;
}

export function capitalize(w: string): string {
  return w ? w[0].toUpperCase() + w.slice(1) : w;
}

/** Apply a chain of sound changes; if a step produces an unusable word, that step is skipped. */
export function applyChanges(word: string, chain: readonly string[]): string {
  const accentless = plain(word);
  let w = accentless;
  for (const id of chain) {
    const ch = CHANGE_BY_ID.get(id);
    if (!ch) continue;
    const next = ch.apply(w);
    if (next !== w && wellFormed(next) && isAcceptableName(next)) w = next;
  }
  // Keep the original spelling (accents) when nothing changed.
  return w === accentless ? word : capitalize(w);
}

const rootCache = new Map<number, Language>();
function rootLanguage(seed: number): Language {
  let l = rootCache.get(seed);
  if (!l) {
    l = new Language(seed);
    rootCache.set(seed, l);
  }
  return l;
}

export interface LangRec {
  id: number;
  parentId: number;
  /** Seed of the root phonology (shared by the whole family). */
  rootSeed: number;
  /** Cumulative sound-change chain from the root. */
  chain: string[];
  /** Changes added at this language's own split. */
  own: string[];
  name: string;
  adjective: string;
  people: string;
  bornDay: number;
  sample: string[];
  cache: Map<string, string>;
}

/** A word of language `L` for a stable key (same key → same word, sound-changed down the family). */
export function word(L: LangRec, key: string): string {
  const hit = L.cache.get(key);
  if (hit) return hit;
  const base = rootLanguage(L.rootSeed).name(key);
  const w = L.chain.length ? applyChanges(base, L.chain) : base;
  L.cache.set(key, w);
  return w;
}

/** Same key in the parent language vs this one (for samples / Nume splits). */
export function parentWord(base: string, chain: readonly string[]): string {
  return applyChanges(base, chain);
}

/** pt-BR language name / adjective / people from an ethnonym ("Toruma" → torumês, torumano, os toruma). */
export function ethnicForms(ethnonym: string): { language: string; adjective: string; people: string } {
  const w = plain(ethnonym);
  const stem = isV(w[w.length - 1]) && w.length > 3 ? w.slice(0, -1) : w;
  return { language: `${stem}ês`, adjective: stem.endsWith("n") ? `${stem}ense` : `${stem}ano`, people: `os ${w}` };
}

const SAMPLE_KEYS = ["agua", "fogo", "rio", "ceu", "pao", "mae"];

export function createRootLanguage(id: number, seed: number, bornDay: number): LangRec {
  const L: LangRec = {
    id,
    parentId: 0,
    rootSeed: seed,
    chain: [],
    own: [],
    name: "",
    adjective: "",
    people: "",
    bornDay,
    sample: [],
    cache: new Map(),
  };
  nameLanguage(L);
  L.sample = SAMPLE_KEYS.slice(0, 4).map((k) => word(L, `w:${k}`));
  return L;
}

function nameLanguage(L: LangRec): void {
  const eth = word(L, "ethnonym");
  const f = ethnicForms(eth);
  L.name = f.language;
  L.adjective = f.adjective;
  L.people = f.people;
}

/** Daughter language with 2–4 new sound changes that actually change some words. */
export function splitLanguage(parent: LangRec, id: number, rng: Rng, bornDay: number): LangRec {
  const want = rng.int(2, 4);
  const own: string[] = [];
  const probeWords = SAMPLE_KEYS.map((k) => word(parent, `w:${k}`)).concat([word(parent, "ethnonym")]);
  const pool = SOUND_CHANGES.filter((c) => !parent.chain.includes(c.id));
  for (let tries = 0; tries < 40 && own.length < want && pool.length; tries++) {
    const c = pool[rng.int(0, pool.length - 1)];
    if (own.includes(c.id)) continue;
    const effective = probeWords.some((w) => applyChanges(w, [...own, c.id]) !== applyChanges(w, own));
    if (effective || tries > 30) own.push(c.id);
  }
  const L: LangRec = {
    id,
    parentId: parent.id,
    rootSeed: parent.rootSeed,
    chain: [...parent.chain, ...own],
    own,
    name: "",
    adjective: "",
    people: "",
    bornDay,
    sample: [],
    cache: new Map(),
  };
  nameLanguage(L);
  // Guarantee the daughter's own name differs from the mother's (otherwise the split is invisible).
  if (L.name === parent.name) {
    const eth = word(L, `ethnonym:${id}`);
    L.cache.set("ethnonym", eth);
    nameLanguage(L);
  }
  L.sample = SAMPLE_KEYS.slice(0, 4).map((k) => `${word(parent, `w:${k}`)} → ${word(L, `w:${k}`)}`);
  return L;
}

/** Person name: given name + house ("Ithra Venn"). */
export function personName(L: LangRec, key: string | number): string {
  return `${word(L, `n:${key}`)} ${word(L, `h:${key}`)}`;
}

/** A fresh independent root seed for a cradle culture. */
export function rootSeedFor(worldSeed: number, culture: number): number {
  return mixSeed(worldSeed, "culture-language", culture);
}

export { createRng };
