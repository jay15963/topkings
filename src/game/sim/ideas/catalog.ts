/**
 * The Ideas of TopKings (24 since M3, + unit Ideas in M5 "Pesquisa") (GDD §6 "Ideias em vez de árvore", §8 Escolas × Engenho × Mãos Nuas).
 * Owned by sim-ideas. Pure data: safe to import from the UI / renderer (no window, no three.js).
 *
 * kind:
 *  - "comum"   ordinary Ideas (Cobre, Escrita, Ferro…)
 *  - "escola"  schools of magic (need Lume where they are born; weaken nothing after the Silêncio here)
 *  - "engenho" Ideas without Lume, spread mostly by the heretic cult of the Mãos Nuas
 */
export type IdeaKind = "comum" | "escola" | "engenho";

/** Effect a realm gets once it has adopted the Idea (additive per Idea; see effects()). */
export interface IdeaEffect {
  /** Settlement growth: extra people per year as a share of the free room (capacity − pop). */
  growth?: number;
  /** Army quality bonus (sim-war may add it to unit quality). */
  quality?: number;
  /** Loyalty points per year to every settlement (clamped by society). */
  loyalty?: number;
  /** Lume income multiplier bonus (0.1 = +10%). */
  lume?: number;
  /** March speed multiplier bonus. */
  march?: number;
  /** Diffusion: this Idea in the source makes every contact more likely. */
  reach?: number;
}

export interface IdeaDef {
  index: number;
  key: string;
  /** pt-BR name. */
  name: string;
  kind: IdeaKind;
  /** Earliest year (a.S.) it may be invented. */
  fromYearAS: number;
  /** Minimum realm stage index (0 band … 4 empire) of the inventing settlement. */
  minStage: number;
  /** Indexes of Ideas the place must already hold. */
  needs: number[];
  /** |lat| band the invention needs (degrees). */
  latMin: number;
  latMax: number;
  /** Per-year invention chance once the conditions exist somewhere. */
  rate: number;
  effect: IdeaEffect;
  /** Front tint (sRGB hex) for the map mode. */
  color: number;
  /** pt-BR one-liner for the UI. */
  blurb: string;
  /** M5: unit types this Idea unlocks (sim-units asks `unitUnlocked(polity, kind)`). */
  unlocks?: readonly UnitUnlock[];
}

/** M5 (Pesquisa): a unit type gated by an Idea. `kind` is the sim-units unit kind key. */
export interface UnitUnlock {
  kind: string;
  /** pt-BR name of the unit. */
  name: string;
  domain: "land" | "sea";
}

type Raw = Omit<IdeaDef, "index">;

const RAW: Raw[] = [
  { key: "ceramica", name: "Cerâmica", kind: "comum", fromYearAS: 4000, minStage: 0, needs: [], latMin: 0, latMax: 60, rate: 0.08, effect: { growth: 0.02 }, color: 0xc9804a, blurb: "Potes guardam a colheita: aldeias crescem." },
  { key: "tecelagem", name: "Tecelagem", kind: "comum", fromYearAS: 4000, minStage: 0, needs: [], latMin: 0, latMax: 65, rate: 0.07, effect: { loyalty: 0.3 }, color: 0xd9b36a, blurb: "Panos e tramas: o povo veste a mesma cor." },
  { key: "cobre", name: "Cobre", kind: "comum", fromYearAS: 4000, minStage: 1, needs: [], latMin: 10, latMax: 55, rate: 0.05, effect: { quality: 0.03 }, color: 0xd07a3c, blurb: "O primeiro metal: lâminas que brilham." },
  { key: "cavalo", name: "Domar o Cavalo", kind: "comum", fromYearAS: 3900, minStage: 0, needs: [], latMin: 35, latMax: 58, rate: 0.03, effect: { march: 0.08 }, color: 0xa88a5c, blurb: "A estepe se encurta no lombo do cavalo." },
  { key: "calendario", name: "Calendário", kind: "engenho", fromYearAS: 3900, minStage: 1, needs: [], latMin: 0, latMax: 50, rate: 0.03, effect: { growth: 0.02 }, color: 0x8fb3a8, blurb: "Contar os dias sem estrelas falantes: o plantio acerta a hora." },
  { key: "irrigacao", name: "Irrigação", kind: "engenho", fromYearAS: 3800, minStage: 1, needs: [4], latMin: 10, latMax: 40, rate: 0.04, effect: { growth: 0.05 }, color: 0x5fa8c9, blurb: "Canais sem Lume levam o rio ao campo seco." },
  { key: "alavanca", name: "Alavanca", kind: "engenho", fromYearAS: 3700, minStage: 1, needs: [], latMin: 0, latMax: 60, rate: 0.025, effect: { growth: 0.01, quality: 0.01 }, color: 0x9a9a86, blurb: "Mãos nuas erguem a pedra que antes pedia um Nume." },
  { key: "escrita", name: "Escrita", kind: "comum", fromYearAS: 3600, minStage: 2, needs: [0], latMin: 10, latMax: 45, rate: 0.03, effect: { loyalty: 0.5 }, color: 0x3c3a5a, blurb: "Marcas no barro: leis e dívidas que não se esquecem." },
  { key: "hidromancia", name: "Hidromancia", kind: "escola", fromYearAS: 3800, minStage: 1, needs: [], latMin: 0, latMax: 50, rate: 0.03, effect: { growth: 0.03, lume: 0.08 }, color: 0x4fd0e8, blurb: "Escola de magia: as Nascentes ensinam a água a obedecer." },
  { key: "geomancia", name: "Geomancia", kind: "escola", fromYearAS: 3700, minStage: 1, needs: [], latMin: 15, latMax: 60, rate: 0.025, effect: { quality: 0.03, lume: 0.08 }, color: 0xb98ae0, blurb: "Escola de magia: a pedra ouve os Veios do Lume." },
  { key: "astromancia", name: "Astromancia", kind: "escola", fromYearAS: 3500, minStage: 2, needs: [4], latMin: 0, latMax: 45, rate: 0.02, effect: { loyalty: 0.4, lume: 0.1 }, color: 0x8ea8ff, blurb: "Escola de magia: as estrelas lidas à luz do Lume." },
  { key: "bronze", name: "Bronze", kind: "comum", fromYearAS: 3400, minStage: 2, needs: [2], latMin: 15, latMax: 50, rate: 0.03, effect: { quality: 0.06 }, color: 0xb5853a, blurb: "Cobre e estanho: armas que não dobram." },
  { key: "metalurgia", name: "Metalurgia", kind: "engenho", fromYearAS: 3300, minStage: 2, needs: [2, 6], latMin: 10, latMax: 55, rate: 0.02, effect: { quality: 0.04, growth: 0.01 }, color: 0x7d6f63, blurb: "Fornos e foles: o fogo sem Lume vence o minério." },
  { key: "escritaViva", name: "Escrita Viva", kind: "escola", fromYearAS: 3200, minStage: 2, needs: [7], latMin: 0, latMax: 50, rate: 0.02, effect: { loyalty: 0.6, lume: 0.12 }, color: 0xf2c94c, blurb: "Escola de magia: palavras que se movem e lembram." },
  { key: "carro", name: "Carro de Guerra", kind: "comum", fromYearAS: 3000, minStage: 2, needs: [11, 3], latMin: 20, latMax: 50, rate: 0.03, effect: { quality: 0.05, march: 0.05 }, color: 0x9c5b3a, blurb: "Rodas e cavalos: o trovão da planície.", unlocks: [{ kind: "carroDeGuerra", name: "Carros de Guerra", domain: "land" }] },
  { key: "vela", name: "Vela", kind: "comum", fromYearAS: 3000, minStage: 1, needs: [], latMin: 0, latMax: 50, rate: 0.02, effect: { reach: 0.25 }, color: 0xe8e2d0, blurb: "O vento empurra barcos: as Ideias viajam mais longe.", unlocks: [{ kind: "nauVela", name: "Naus Mercantes à Vela", domain: "sea" }] },
  { key: "matematica", name: "Matemática", kind: "comum", fromYearAS: 2800, minStage: 3, needs: [7], latMin: 10, latMax: 45, rate: 0.02, effect: { growth: 0.02, loyalty: 0.2 }, color: 0x5d7fa3, blurb: "Números que constroem celeiros e templos." },
  { key: "moeda", name: "Moeda", kind: "comum", fromYearAS: 2400, minStage: 3, needs: [11], latMin: 15, latMax: 50, rate: 0.02, effect: { loyalty: 0.3, reach: 0.15 }, color: 0xe0b23c, blurb: "Riqueza que cabe na mão: o comércio corre." },
  { key: "estradas", name: "Estradas", kind: "comum", fromYearAS: 2400, minStage: 3, needs: [6], latMin: 0, latMax: 60, rate: 0.02, effect: { march: 0.12, reach: 0.2 }, color: 0xb09878, blurb: "Pedra assentada: exércitos e notícias andam depressa." },
  { key: "alfabeto", name: "Alfabeto", kind: "comum", fromYearAS: 2200, minStage: 2, needs: [7], latMin: 20, latMax: 45, rate: 0.02, effect: { loyalty: 0.4, reach: 0.1 }, color: 0x2f2f45, blurb: "Poucas letras, muitos leitores." },
  { key: "ferro", name: "Ferro", kind: "comum", fromYearAS: 2000, minStage: 2, needs: [11, 12], latMin: 10, latMax: 60, rate: 0.02, effect: { quality: 0.08 }, color: 0x5a5e66, blurb: "O metal de todos: lanças para muitos.", unlocks: [{ kind: "galeGrande", name: "Galés Grandes", domain: "sea" }] },
  { key: "falange", name: "Falange", kind: "comum", fromYearAS: 1800, minStage: 3, needs: [11], latMin: 20, latMax: 50, rate: 0.02, effect: { quality: 0.06 }, color: 0xa04040, blurb: "Escudos unidos: uma muralha que marcha.", unlocks: [{ kind: "falange", name: "Falange", domain: "land" }] },
  { key: "arcoMontado", name: "Arco Montado", kind: "comum", fromYearAS: 1600, minStage: 1, needs: [3], latMin: 35, latMax: 58, rate: 0.025, effect: { quality: 0.05, march: 0.06 }, color: 0x7a8c4a, blurb: "Flechas a galope: o terror da estepe.", unlocks: [{ kind: "arqueirosMontados", name: "Arqueiros Montados", domain: "land" }] },
  { key: "filosofia", name: "Filosofia", kind: "comum", fromYearAS: 1500, minStage: 3, needs: [19], latMin: 20, latMax: 50, rate: 0.015, effect: { loyalty: 0.8 }, color: 0xf0ead6, blurb: "Perguntas sobre os Numes e sobre os homens." },
  // ---- M5 (Pesquisa): unit Ideas; naval ones unlock pass-B ships (placeholders until the fleet lands) ----
  { key: "arcoComposto", name: "Arco Composto", kind: "comum", fromYearAS: 3400, minStage: 1, needs: [6], latMin: 20, latMax: 55, rate: 0, effect: { quality: 0.03 }, color: 0x8a6a3a, blurb: "Chifre, tendão e madeira colados: flechas que voam o dobro.", unlocks: [{ kind: "arqueirosCompostos", name: "Arqueiros de Arco Composto", domain: "land" }] },
  { key: "cavalariaPesada", name: "Cavalaria Pesada", kind: "comum", fromYearAS: 1900, minStage: 3, needs: [3, 20], latMin: 20, latMax: 60, rate: 0, effect: { quality: 0.05 }, color: 0x4a4f5e, blurb: "Cavalos grandes e homens de ferro: a carga que quebra linhas.", unlocks: [{ kind: "cavalariaPesada", name: "Cavalaria Pesada", domain: "land" }] },
  { key: "barcoRemo", name: "Barco a Remo", kind: "comum", fromYearAS: 3900, minStage: 0, needs: [], latMin: 0, latMax: 65, rate: 0, effect: { reach: 0.05 }, color: 0x6f8fa0, blurb: "Troncos escavados e remos: o rio e a costa viram estrada.", unlocks: [{ kind: "barcoRemo", name: "Barcos a Remo", domain: "sea" }] },
  { key: "gale", name: "Galé", kind: "comum", fromYearAS: 2600, minStage: 2, needs: [26, 15, 11], latMin: 0, latMax: 55, rate: 0, effect: { reach: 0.1 }, color: 0x3f6b8a, blurb: "Remos em fileiras e uma vela: navios de guerra costeiros.", unlocks: [{ kind: "gale", name: "Galés", domain: "sea" }] },
];

export const IDEAS: readonly IdeaDef[] = RAW.map((r, index) => ({ ...r, index }));
export const IDEA_COUNT = IDEAS.length; // 28 (M5: 24 + 4 unit Ideas; masks are 32-bit, keep ≤ 31)

export const IDEA_KIND_LABEL: Record<IdeaKind, string> = {
  comum: "Ideia",
  escola: "Escola de magia",
  engenho: "Engenho",
};

/** Names of the Ideas set in a mask (catalog order). */
export function ideaNames(mask: number): string[] {
  const out: string[] = [];
  for (const d of IDEAS) if (mask & (1 << d.index)) out.push(d.name);
  return out;
}

export const KIND_MASK: Record<IdeaKind, number> = (() => {
  const m: Record<IdeaKind, number> = { comum: 0, escola: 0, engenho: 0 };
  for (const d of IDEAS) m[d.kind] |= 1 << d.index;
  return m;
})();

export const NEEDS_MASK: readonly number[] = IDEAS.map((d) => d.needs.reduce((a, i) => a | (1 << i), 0));
