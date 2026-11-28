/**
 * Seeded procedural names (GDD §4 "Identidade procedural", §8).
 *
 * phonology → syllables → morphemes → names. Fully deterministic (xoshiro128** seeded via
 * splitmix32 — never Math.random), so the same world seed always yields the same names in the
 * browser, in a Worker and in the Node tuning harness.
 *
 * Every generated name passes `isAcceptableName`: offensive words (pt/en/es), real nations,
 * real religions/mythologies and names from other franchises are rejected.
 */
import type { Nascente, NascenteType } from "./types";

// ---------------------------------------------------------------------------------------------
// RNG
// ---------------------------------------------------------------------------------------------

/** 32-bit FNV-1a with a murmur3 finaliser. Stable across platforms. */
export function hashString(s: string, seed = 0x811c9dc5): number {
  let h = seed >>> 0;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

/** Combine numbers/strings into one 32-bit seed. */
export function mixSeed(...parts: Array<string | number>): number {
  let h = 0x9e3779b9;
  for (const p of parts) h = hashString(typeof p === "number" ? `#${p}` : p, h);
  return h >>> 0;
}

export interface Rng {
  readonly seed: number;
  /** Uniform float in [0, 1). */
  next(): number;
  /** Uniform integer in [min, max] (inclusive). */
  int(min: number, max: number): number;
  /** Uniform float in [min, max). */
  range(min: number, max: number): number;
  chance(p: number): boolean;
  pick<T>(items: readonly T[]): T;
  weighted<T>(items: readonly T[], weights: readonly number[]): T;
  /** Independent stream derived from this seed and a label. */
  fork(label: string | number): Rng;
}

export function createRng(seed: number | string): Rng {
  const s0 = typeof seed === "string" ? hashString(seed) : seed >>> 0;
  // splitmix32 to fill the xoshiro128** state.
  let sm = s0;
  const split = () => {
    sm = (sm + 0x9e3779b9) >>> 0;
    let z = sm;
    z = Math.imul(z ^ (z >>> 16), 0x85ebca6b);
    z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35);
    return (z ^ (z >>> 16)) >>> 0;
  };
  let a = split();
  let b = split();
  let c = split();
  let d = split();
  if ((a | b | c | d) === 0) a = 1;

  const nextU32 = () => {
    const result = Math.imul(rotl(Math.imul(b, 5), 7), 9) >>> 0;
    const t = b << 9;
    c ^= a;
    d ^= b;
    b ^= c;
    a ^= d;
    c ^= t;
    d = rotl(d, 11);
    return result;
  };

  const rng: Rng = {
    seed: s0,
    next: () => nextU32() / 4294967296,
    int: (min, max) => min + Math.floor((nextU32() / 4294967296) * (max - min + 1)),
    range: (min, max) => min + (nextU32() / 4294967296) * (max - min),
    chance: (p) => nextU32() / 4294967296 < p,
    pick: (items) => items[Math.floor((nextU32() / 4294967296) * items.length)],
    weighted: (items, weights) => {
      let total = 0;
      for (const w of weights) total += w;
      let r = (nextU32() / 4294967296) * total;
      for (let i = 0; i < items.length; i++) {
        r -= weights[i];
        if (r < 0) return items[i];
      }
      return items[items.length - 1];
    },
    fork: (label) => createRng(mixSeed(s0, label)),
  };
  return rng;
}

function rotl(x: number, k: number): number {
  return ((x << k) | (x >>> (32 - k))) >>> 0;
}

// ---------------------------------------------------------------------------------------------
// Offensive / real-world filter
// ---------------------------------------------------------------------------------------------

/** Lower-case, strip diacritics. */
export function normalizeName(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z]/g, "");
}

/** Spelling-insensitive variant so "Kulo" or "Phuk" are caught too. */
function soundAlike(s: string): string {
  return s
    .replace(/ph/g, "f")
    .replace(/ck/g, "k")
    .replace(/[kq]/g, "c")
    .replace(/y/g, "i")
    .replace(/w/g, "u")
    .replace(/z/g, "s")
    .replace(/(.)\1+/g, "$1");
}

// Stems matched anywhere in the name (≥ 4 letters, specific enough not to hit ordinary syllables).
const BANNED_SUBSTRINGS = [
  // en
  "fuck", "fuc", "shit", "cunt", "dick", "cock", "piss", "slut", "whore", "bitch", "nigg", "nigr", "negr", "fagg",
  "rape", "porn", "penis", "vagin", "anus", "tits", "boob", "wank", "twat", "spic", "chink", "kike", "retard",
  // pt
  "porra", "caralh", "carai", "buceta", "boceta", "puta", "puto", "merda", "bosta", "foder", "fodi", "fode",
  "piroc", "xoxot", "xerec", "cacet", "punhet", "corno", "viado", "bicha", "cusao", "rabud", "baban", "otari",
  "pica", "trepa", "tesao", "safad",
  // es
  "mierd", "joder", "jodi", "polla", "verga", "pendej", "cabron", "maric", "chinga", "pinch", "culer", "mamon",
  "cojon", "coño", "cono", "zorra", "sorra", "putit", "follar", "culo",
  // hate
  "nazi", "hitler", "fuhrer", "reich", "heil", "kkk", "jihad",
];

// Whole names only (short words, real places, real faiths and myths, other franchises).
const BANNED_WHOLE = new Set(
  [
    // short obscenities
    "cu", "cus", "ku", "ass", "tit", "teta", "fag", "cum", "sex", "sexo", "xxx", "ss", "sa", "pau", "rola", "cona",
    "caca", "coco", "pija", "pito", "pene", "ano", "anal", "gay", "bunda", "nabo", "pinto", "mama", "peido",
    // real nations / famous places (no real nations, GDD §8)
    "peru", "chad", "mali", "oman", "cuba", "togo", "laos", "fiji", "iran", "iraq", "irak", "niger", "chile",
    "china", "japao", "japan", "india", "italia", "italy", "kenia", "kenya", "benin", "gabon", "ghana", "nepal",
    "qatar", "samoa", "tonga", "yemen", "iemen", "sudan", "sudao", "congo", "libia", "libya", "siria", "syria",
    "egito", "egypt", "roma", "rome", "israel", "tibet", "haiti", "malta", "corea", "korea", "tuvalu", "nauru",
    "palau", "angola", "bali", "java", "aruba", "sparta", "esparta", "troia", "troy", "persia", "babel", "babilonia",
    "judea", "gaza", "siao", "sion", "zion", "russia", "rusia", "franca", "france", "grecia", "greece", "espanha",
    "spain", "brasil", "brazil", "mexico", "canada", "suecia", "sweden", "norway", "noruega", "polonia", "poland",
    "turquia", "turkey", "ucrania", "ukraine", "iugoslavia", "uganda", "ruanda", "rwanda", "zambia", "somalia",
    "eritreia", "eritrea", "liberia", "nigeria", "guine", "guinea", "bolivia", "colombia", "venezuela", "uruguai",
    "paraguai", "panama", "belize", "honduras", "nicaragua", "jamaica", "bahamas", "barbados", "granada", "tunisia",
    "argelia", "marrocos", "morocco", "jordan", "jordania", "libano", "lebanon", "armenia", "georgia", "bosnia",
    "serbia", "servia", "croacia", "albania", "romenia", "hungria", "austria", "suica", "belgica", "holanda", "irlanda",
    "escocia", "gales", "islandia", "dinamarca", "finlandia", "estonia", "letonia", "lituania", "moldavia", "kosovo",
    "mongolia", "coreia", "taiwan", "vietna", "vietnam", "camboja", "tailandia", "birmania", "myanmar", "malasia",
    "indonesia", "filipinas", "brunei", "timor", "papua", "kiribati", "vanuatu", "lesoto", "lesotho", "botsuana",
    "namibia", "malawi", "mocambique", "madagascar", "mauricio", "comores", "seicheles", "djibuti", "etiopia",
    "senegal", "gambia", "gana", "camaroes", "tchade", "dubai", "abudabi", "kuwait", "bahrein", "catar", "atenas",
    "athens", "cartago", "carthage", "tebas", "thebes", "ur", "uruk", "assur", "nineve", "akkad", "sumer", "inca",
    "maia", "maya", "asteca", "aztec", "olmeca", "hitita", "fenicia", "mesopotamia", "atlantida", "atlantis",
    // real faiths, figures, scriptures
    "jesus", "cristo", "christ", "allah", "ala", "ala", "buda", "buddha", "krishna", "shiva", "siva", "vishnu",
    "jave", "jahve", "yahweh", "jeova", "jehovah", "moises", "maome", "muhammad", "mohamed", "deus", "dios", "god",
    "satan", "satanas", "lucifer", "diabo", "demonio", "torah", "tora", "biblia", "corao", "quran", "veda", "papa",
    "rabi", "imam", "lama", "dalai", "brahma", "kali", "ganesha", "rama", "orixa", "oxala", "iemanja", "xango",
    "oxum", "exu", "tupa", "jaci", "guaraci",
    // mythologies
    "zeus", "hera", "odin", "thor", "loki", "freya", "freyja", "frigg", "tyr", "isis", "osiris", "anubis", "horus",
    "seth", "set", "ra", "re", "amon", "amun", "aton", "ptah", "apolo", "apollo", "ares", "marte", "mars", "hades",
    "hermes", "atena", "athena", "afrodite", "venus", "jupiter", "saturno", "netuno", "neptune", "poseidon", "kronos",
    "cronos", "gaia", "urano", "baal", "marduk", "ishtar", "inanna", "tiamat", "enki", "enlil", "quetzal", "tlaloc",
    "kukulkan", "pele", "maui", "izanagi", "amaterasu", "susanoo", "atlas", "titan", "olimpo", "olympus", "valhalla",
    "asgard", "midgard", "ragnarok", "yggdrasil", "avalon", "camelot", "merlin", "arthur",
    // other franchises
    "sauron", "gandalf", "frodo", "mordor", "gondor", "rohan", "shire", "narnia", "aslan", "hogwarts", "westeros",
    "essos", "tamriel", "skyrim", "azeroth", "hyrule", "zelda", "ganon", "pikachu", "jedi", "sith", "vader", "yoda",
    "arrakis", "dune", "klingon", "vulcan", "vulcano", "hobbit", "elrond", "aragorn", "sauron", "khorne", "warhammer",
    "cthulhu", "dagon", "rlyeh", "eldar", "aeldari", "terran", "zerg", "protoss", "elden", "lothric", "anor",
  ].map(normalizeName),
);

const BANNED_SOUNDALIKE = BANNED_SUBSTRINGS.map((w) => soundAlike(normalizeName(w))).filter((w) => w.length >= 4);
const BANNED_SUB_NORMAL = BANNED_SUBSTRINGS.map(normalizeName);
const BANNED_WHOLE_SOUNDALIKE = new Set([...BANNED_WHOLE].map(soundAlike));

/** True if a name is safe to show: no slurs/obscenities (pt/en/es), real nations, faiths or franchise names. */
export function isAcceptableName(name: string): boolean {
  const parts = name.split(/[\s\-']+/).filter(Boolean);
  const whole = normalizeName(name);
  if (!whole) return false;
  const sa = soundAlike(whole);
  for (const w of BANNED_SUB_NORMAL) if (w.length >= 3 && whole.includes(w)) return false;
  for (const w of BANNED_SOUNDALIKE) if (sa.includes(w)) return false;
  for (const p of [whole, ...parts.map(normalizeName)]) {
    if (BANNED_WHOLE.has(p) || BANNED_WHOLE_SOUNDALIKE.has(soundAlike(p))) return false;
  }
  return true;
}

// ---------------------------------------------------------------------------------------------
// Phonology
// ---------------------------------------------------------------------------------------------

const ONSET_POOL: Array<[string, number]> = [
  ["t", 10], ["k", 9], ["r", 9], ["n", 9], ["m", 8], ["s", 8], ["l", 8], ["v", 6], ["d", 6], ["b", 5],
  ["h", 4], ["th", 4], ["g", 4], ["p", 4], ["z", 3], ["sh", 3], ["f", 3], ["j", 2], ["y", 2], ["x", 2],
];
const VOWEL_POOL: Array<[string, number]> = [
  ["a", 12], ["e", 9], ["i", 9], ["o", 8], ["u", 6], ["ae", 1], ["ai", 2], ["au", 1.5], ["ei", 1.5], ["ia", 1.5],
  ["io", 1], ["ou", 1], ["y", 1],
];
const CODA_POOL = ["n", "r", "l", "s", "m", "th", "k", "sh"];
const CLUSTER_POOL = ["kr", "tr", "dr", "br", "gr", "pr", "vr", "thr", "st", "sk", "sv", "kh", "fr", "gl", "zh"];
const ACCENT: Record<string, string> = { a: "á", e: "é", i: "í", o: "ó", u: "ú" };

export interface Phonology {
  onsets: string[];
  onsetWeights: number[];
  vowels: string[];
  vowelWeights: number[];
  codas: string[];
  clusters: string[];
  pCoda: number;
  pCluster: number;
  pVowelStart: number;
  /** Chance of marking a stressed final vowel ("Darú"). */
  pAccent: number;
  /** Preferred final rimes, giving each language a recognisable cadence. */
  endings: string[];
}

function pickSubset<T>(rng: Rng, pool: Array<[T, number]>, count: number): Array<[T, number]> {
  const left = pool.slice();
  const out: Array<[T, number]> = [];
  while (out.length < count && left.length) {
    const it = rng.weighted(
      left,
      left.map((x) => x[1]),
    );
    out.push(it);
    left.splice(left.indexOf(it), 1);
  }
  return out;
}

export function makePhonology(seed: number): Phonology {
  const rng = createRng(mixSeed(seed, "phonology"));
  // GDD: 8–22 consonants, 3–7 vowels. The pool caps consonants at 20, which is plenty.
  const onsets = pickSubset(rng, ONSET_POOL, rng.int(8, 16));
  const simpleVowels = VOWEL_POOL.slice(0, 5);
  const vowels = pickSubset(rng, simpleVowels, rng.int(3, 5));
  if (rng.chance(0.65)) vowels.push(...pickSubset(rng, VOWEL_POOL.slice(5), rng.int(1, 2)));
  const codaCount = rng.int(1, 4);
  const codas: string[] = [];
  for (const c of CODA_POOL) if (codas.length < codaCount && rng.chance(0.5)) codas.push(c);
  if (!codas.length) codas.push("n");
  const clusters: string[] = [];
  const clusterCount = rng.int(0, 4);
  for (let i = 0; i < clusterCount; i++) {
    const c = rng.pick(CLUSTER_POOL);
    if (!clusters.includes(c)) clusters.push(c);
  }
  const vowelLetters = vowels.map((v) => v[0][0]);
  const endings: string[] = [];
  const endingCount = rng.int(1, 3);
  for (let i = 0; i < endingCount; i++) {
    const v = rng.pick(vowelLetters);
    endings.push(rng.chance(0.45) ? v + rng.pick(codas) : v);
  }
  return {
    onsets: onsets.map((o) => o[0]),
    onsetWeights: onsets.map((o) => o[1]),
    vowels: vowels.map((v) => v[0]),
    vowelWeights: vowels.map((v) => v[1]),
    codas,
    clusters,
    pCoda: rng.range(0.12, 0.42),
    pCluster: clusters.length ? rng.range(0.06, 0.2) : 0,
    pVowelStart: rng.range(0.05, 0.22),
    pAccent: rng.chance(0.4) ? rng.range(0.15, 0.4) : 0,
    endings,
  };
}

interface Syllable {
  onset: string;
  nucleus: string;
  coda: string;
}

const VOWEL_RE = /[aeiouyáéíóú]/;

/** A language: a phonology plus a bank of ~60 morphemes that its names are built from. */
export class Language {
  readonly seed: number;
  readonly phonology: Phonology;
  private morphemes: Syllable[][] = [];
  private cache = new Map<string, string>();
  private taken = new Set<string>();

  constructor(seed: number) {
    this.seed = seed >>> 0;
    this.phonology = makePhonology(this.seed);
    const rng = createRng(mixSeed(this.seed, "morphemes"));
    for (let i = 0; i < 90; i++) {
      const syllables = rng.chance(0.55) ? 1 : 2;
      const m: Syllable[] = [];
      for (let s = 0; s < syllables; s++) m.push(this.syllable(rng, s === 0, m[s - 1]));
      this.morphemes.push(m);
    }
  }

  private syllable(rng: Rng, first: boolean, prev?: Syllable): Syllable {
    const p = this.phonology;
    let onset = "";
    const afterCoda = !!prev?.coda;
    if (!(first && rng.chance(p.pVowelStart))) {
      onset = !afterCoda && rng.chance(p.pCluster) ? rng.pick(p.clusters) : rng.weighted(p.onsets, p.onsetWeights);
    }
    const nucleus = rng.weighted(p.vowels, p.vowelWeights);
    const coda = rng.chance(p.pCoda) ? rng.pick(p.codas) : "";
    return { onset, nucleus, coda };
  }

  /** A fresh name from an RNG stream (2–3 syllables mostly). Always acceptable. */
  generate(rng: Rng): string {
    const p = this.phonology;
    for (let attempt = 0; attempt < 40; attempt++) {
      const parts: Syllable[] = [];
      const target = rng.weighted([1, 2, 3], [0.06, 0.58, 0.36]);
      while (parts.length < target) {
        const m = rng.pick(this.morphemes);
        for (const s of m) if (parts.length < target) parts.push({ ...s });
      }
      // Vowel play keeps names of one language related but not repetitive.
      if (rng.chance(0.35)) {
        const s = parts[rng.int(0, parts.length - 1)];
        s.nucleus = rng.weighted(p.vowels, p.vowelWeights);
      }
      // Language cadence: bias the last rime toward the preferred endings.
      if (rng.chance(0.35)) {
        const end = rng.pick(p.endings);
        const last = parts[parts.length - 1];
        const m = /^([aeiouy]+)(.*)$/.exec(end);
        if (m) {
          last.nucleus = m[1];
          last.coda = m[2];
        }
      }
      // Phonotactics: no onset clusters after a coda, internal syllables need an onset after a vowel.
      let clash = false;
      for (let i = 1; i < parts.length; i++) {
        const prev = parts[i - 1];
        const cur = parts[i];
        if (prev.coda && cur.onset.length > 1 && !["th", "sh"].includes(cur.onset)) cur.onset = cur.onset[0];
        if (!prev.coda && !cur.onset) cur.onset = rng.weighted(p.onsets, p.onsetWeights);
        // Sibilant/dental pile-ups ("shs", "sz", "thth") and stuttered syllables ("frofro") read badly.
        if (prev.coda && /^(s|sh|z|th|x|zh)$/.test(prev.coda) && /^(s|sh|z|th|x|zh)/.test(cur.onset)) clash = true;
        if (prev.coda && prev.coda === cur.onset) clash = true;
        if (prev.onset === cur.onset && prev.nucleus === cur.nucleus) clash = true;
      }
      if (clash) continue;
      let word = parts.map((s) => s.onset + s.nucleus + s.coda).join("");
      if (this.phonology.pAccent && rng.chance(this.phonology.pAccent) && /[aeiou]$/.test(word) && word.length > 3) {
        word = word.slice(0, -1) + ACCENT[word[word.length - 1]];
      }
      word = word.replace(/x(?=[^aeiouyáéíóú]|$)/g, "sh");
      if (!this.wellFormed(word)) continue;
      const name = word[0].toUpperCase() + word.slice(1);
      if (isAcceptableName(name)) return name;
    }
    return "Ithra";
  }

  private wellFormed(w: string): boolean {
    if (w.length < 3 || w.length > 10) return false;
    if (/(.)\1\1/.test(w)) return false;
    if (/(yy|hh|ii|uu|yi|iy|hr$|j$|v$|b$|d$|g$|p$|f$|z$)/.test(w)) return false;
    if (/h$/.test(w) && !/(th|sh)$/.test(w)) return false;
    // At most two consonant letters in a row, except the digraphs th/sh which count as one.
    const squashed = w.replace(/th|sh|kh|zh/g, "C");
    if (/[^aeiouyáéíóú]{3}/.test(squashed)) return false;
    // Too many vowels in a row reads as noise.
    if (/[aeiouyáéíóú]{3}/.test(w)) return false;
    return VOWEL_RE.test(w);
  }

  /**
   * Deterministic name for a stable key (same key → same name). Two keys of one language never
   * share a name: on a clash the later-requested key re-rolls (so this part depends on the order
   * keys are first asked for — stable for a given seed and event order).
   */
  name(key: string | number): string {
    const k = String(key);
    const hit = this.cache.get(k);
    if (hit) return hit;
    let n = "";
    for (let roll = 0; roll < 8; roll++) {
      n = this.generate(createRng(mixSeed(this.seed, "name", k, roll)));
      if (!this.taken.has(n)) break;
    }
    this.taken.add(n);
    this.cache.set(k, n);
    return n;
  }
}

// ---------------------------------------------------------------------------------------------
// Regional languages and canonical lore names
// ---------------------------------------------------------------------------------------------

const languageCache = new Map<number, Language>();

/**
 * Language spoken around a point. M0 has no cultures yet, so the world is divided into broad
 * regions (40° × 30° cells) that each get their own phonology: names near each other rhyme.
 */
export function regionLanguage(lon: number, lat: number, worldSeed = 1): Language {
  const cx = Math.floor((((lon + 180) % 360) + 360) % 360 / 40);
  const cy = Math.floor((Math.max(-89.9, Math.min(89.9, lat)) + 90) / 30);
  const seed = mixSeed(worldSeed, "region", cx, cy);
  let lang = languageCache.get(seed);
  if (!lang) {
    lang = new Language(seed);
    languageCache.set(seed, lang);
  }
  return lang;
}

export interface LoreName {
  /** Canonical noun, capitalised ("Fornalha"). */
  noun: string;
  /** Procedural root ("Kravu"). */
  root: string;
  /** "Fornalha de Kravu". */
  full: string;
  /** Definite article for the noun: "A" / "O". */
  article: "A" | "O";
}

const NASCENTE_NOUN: Record<NascenteType, { noun: string; article: "A" | "O" }> = {
  fornalha: { noun: "Fornalha", article: "A" },
  encontro: { noun: "Encontro", article: "O" },
  agulha: { noun: "Agulha", article: "A" },
  fenda: { noun: "Fenda", article: "A" },
  veu: { noun: "Véu", article: "O" },
  cicatriz: { noun: "Cicatriz", article: "A" },
};

/** Stable name of a Nascente ("A Fornalha de Kravu"). */
export function nascenteName(n: Pick<Nascente, "id" | "type" | "lon" | "lat">, worldSeed = 1): LoreName {
  const { noun, article } = NASCENTE_NOUN[n.type];
  const root = regionLanguage(n.lon, n.lat, worldSeed).name(`nascente:${n.id}`);
  return { noun, root, full: `${noun} de ${root}`, article };
}

export type RascunhoKind = "serpe" | "colosso" | "vurme" | "lobos" | "ilhamar";

export const RASCUNHO_LABEL: Record<RascunhoKind, { name: string; article: string }> = {
  serpe: { name: "Serpe-Abissal", article: "a" },
  colosso: { name: "Colosso de Basalto", article: "o" },
  vurme: { name: "Vurme Ígneo", article: "o" },
  lobos: { name: "Lobos-Tormenta", article: "os" },
  ilhamar: { name: "Ilhamar", article: "a" },
};

/** A Rascunho's personal name plus its kind: "Oshera, a Serpe-Abissal". */
export function rascunhoName(kind: RascunhoKind, key: string | number, lon: number, lat: number, worldSeed = 1) {
  const personal = regionLanguage(lon, lat, worldSeed).name(`rascunho:${kind}:${key}`);
  const label = RASCUNHO_LABEL[kind];
  return { personal, kind: label.name, full: `${personal}, ${label.article} ${label.name}` };
}

/** Name of a body of water near a point ("Vessamar"). */
export function seaName(lon: number, lat: number, worldSeed = 1): string {
  const cell = `${Math.round(lon / 12)}:${Math.round(lat / 12)}`;
  return regionLanguage(lon, lat, worldSeed).name(`sea:${cell}`);
}

/** Name of a land region near a point ("Toruma"). */
export function landName(lon: number, lat: number, worldSeed = 1): string {
  const cell = `${Math.round(lon / 8)}:${Math.round(lat / 8)}`;
  return regionLanguage(lon, lat, worldSeed).name(`land:${cell}`);
}
