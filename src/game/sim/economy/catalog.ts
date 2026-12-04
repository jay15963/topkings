/**
 * M4 "O Mercado" — static economy catalog (docs/M4-SPEC.md §1, §3, §4). Owned by econ-data.
 *
 * Pure data + tiny lookup helpers: 30 goods, the needs and the 3 strata baskets, 32 buildings with
 * their production methods (each method gated by an M3 Idea key), Idea output boosts, the army
 * ration and the default build costs. Safe in the worker, the renderer and the UI (no window, no
 * three.js, no randomness). Ids are array indexes and NEVER renumber (saves depend on them).
 */
import { IDEAS } from "../ideas/catalog";
import {
  GOOD,
  GOOD_COUNT,
  type BuildingDef,
  type BuildingKind,
  type GoodDef,
  type GoodId,
  type GoodKey,
  type IdeaBoost,
  type MethodDef,
  type NeedDef,
  type StratumDef,
} from "./types";

const G = GOOD;
/** Sentinel output good: "the deposit's good" (MethodDef.outputs). */
export const DEPOSIT_GOOD = -1;

// ---------------------------------------------------------------------------------------------
// Goods (§1)
// ---------------------------------------------------------------------------------------------

type GoodRow = Omit<GoodDef, "id" | "key"> & { key: GoodKey };

const GOOD_ROWS: GoodRow[] = [
  { key: "grao", name: "Grão", group: "sustento", basePrice: 1.0, spoil: 0.06, spoilStored: 0.01, color: 0xe3c35a, glyph: "grain", sinks: ["cesta", "exercito", "producao"] },
  { key: "peixe", name: "Peixe", group: "sustento", basePrice: 1.2, spoil: 0.25, spoilStored: 0.05, color: 0x6fa6c8, glyph: "fish", sinks: ["cesta"] },
  { key: "gado", name: "Gado e carne", group: "sustento", basePrice: 2.0, spoil: 0.15, spoilStored: 0.04, color: 0xa8563c, glyph: "ox", sinks: ["cesta", "exercito"] },
  { key: "frutas", name: "Frutas", group: "sustento", basePrice: 1.4, spoil: 0.3, spoilStored: 0.08, color: 0xd9663f, glyph: "fruit", sinks: ["cesta", "producao"] },
  { key: "sal", name: "Sal", group: "sustento", basePrice: 3.0, spoil: 0, spoilStored: 0, color: 0xf1ede2, glyph: "salt", sinks: ["cesta", "exercito", "producao"] },
  { key: "madeira", name: "Madeira", group: "materiais", basePrice: 1.0, spoil: 0.01, spoilStored: 0, color: 0x8a5a32, glyph: "log", sinks: ["obras", "producao"] },
  { key: "pedra", name: "Pedra", group: "materiais", basePrice: 1.2, spoil: 0, spoilStored: 0, color: 0x9d9a90, glyph: "stone", sinks: ["obras", "producao"] },
  { key: "argila", name: "Argila", group: "materiais", basePrice: 0.6, spoil: 0, spoilStored: 0, color: 0xb86f45, glyph: "clay", sinks: ["producao"] },
  { key: "la", name: "Lã", group: "materiais", basePrice: 2.0, spoil: 0.02, spoilStored: 0, color: 0xeadfc8, glyph: "wool", sinks: ["producao", "cesta"] },
  { key: "linho", name: "Linho", group: "materiais", basePrice: 1.8, spoil: 0.02, spoilStored: 0, color: 0xc8c39a, glyph: "flax", sinks: ["producao", "cesta"] },
  { key: "cobre", name: "Cobre", group: "metais", basePrice: 4.0, spoil: 0, spoilStored: 0, color: 0xc8733a, glyph: "copper", sinks: ["producao"] },
  { key: "estanho", name: "Estanho", group: "metais", basePrice: 12.0, spoil: 0, spoilStored: 0, color: 0xb9c4c9, glyph: "tin", sinks: ["producao"] },
  { key: "ferro", name: "Ferro", group: "metais", basePrice: 5.0, spoil: 0, spoilStored: 0, color: 0x5e5f66, glyph: "iron", sinks: ["producao", "exercito"] },
  { key: "ouro", name: "Ouro e prata", group: "metais", basePrice: 25.0, spoil: 0, spoilStored: 0, color: 0xf2c94c, glyph: "gold", sinks: ["producao", "tesouro"] },
  { key: "cavalos", name: "Cavalos", group: "estrategicos", basePrice: 15.0, spoil: 0.02, spoilStored: 0.01, color: 0x7a5232, glyph: "horse", sinks: ["exercito", "producao", "cesta"] },
  { key: "piche", name: "Carvão e piche", group: "estrategicos", basePrice: 2.5, spoil: 0, spoilStored: 0, color: 0x2e2a28, glyph: "pitch", sinks: ["producao"] },
  { key: "bronze", name: "Bronze", group: "oficina", basePrice: 10.0, spoil: 0, spoilStored: 0, color: 0xb5853a, glyph: "bronze", sinks: ["producao"] },
  { key: "ferramentas", name: "Ferramentas", group: "oficina", basePrice: 6.0, spoil: 0.01, spoilStored: 0, color: 0x6d7f8c, glyph: "tools", sinks: ["producao", "obras"] },
  { key: "armas", name: "Armas", group: "oficina", basePrice: 9.0, spoil: 0.01, spoilStored: 0, color: 0x8c3b3b, glyph: "sword", sinks: ["exercito"] },
  { key: "moveis", name: "Móveis", group: "oficina", basePrice: 7.0, spoil: 0.01, spoilStored: 0, color: 0x9c6a3c, glyph: "chair", sinks: ["cesta"] },
  { key: "tecidos", name: "Tecidos", group: "oficina", basePrice: 4.0, spoil: 0.01, spoilStored: 0, color: 0x5d7fa3, glyph: "cloth", sinks: ["cesta", "exercito"] },
  { key: "ceramica", name: "Cerâmica", group: "oficina", basePrice: 2.0, spoil: 0, spoilStored: 0, color: 0xc9804a, glyph: "pot", sinks: ["cesta", "templo", "producao"] },
  { key: "pao", name: "Pão", group: "oficina", basePrice: 1.6, spoil: 0.3, spoilStored: 0.1, color: 0xd8a660, glyph: "bread", sinks: ["cesta"] },
  { key: "vinho", name: "Vinho e cerveja", group: "oficina", basePrice: 3.0, spoil: 0.04, spoilStored: 0.01, color: 0x7d2d4a, glyph: "amphora", sinks: ["cesta", "templo"] },
  { key: "papel", name: "Papel", group: "oficina", basePrice: 6.0, spoil: 0.01, spoilStored: 0, color: 0xf0ead6, glyph: "scroll", sinks: ["producao", "cesta"] },
  { key: "incenso", name: "Incenso", group: "luxo", basePrice: 18.0, spoil: 0, spoilStored: 0, color: 0xc9b07a, glyph: "incense", sinks: ["templo", "cesta"] },
  { key: "seda", name: "Seda", group: "luxo", basePrice: 30.0, spoil: 0, spoilStored: 0, color: 0xe7b7c8, glyph: "silk", sinks: ["cesta"] },
  { key: "tinturas", name: "Tinturas", group: "luxo", basePrice: 14.0, spoil: 0, spoilStored: 0, color: 0x7b3fa0, glyph: "dye", sinks: ["producao", "cesta"] },
  { key: "joias", name: "Joias", group: "luxo", basePrice: 40.0, spoil: 0, spoilStored: 0, color: 0x4fc3b0, glyph: "jewel", sinks: ["cesta", "templo"] },
  { key: "especiarias", name: "Especiarias", group: "luxo", basePrice: 22.0, spoil: 0.01, spoilStored: 0, color: 0xc8502a, glyph: "spice", sinks: ["cesta"] },
];

export const GOODS: readonly GoodDef[] = GOOD_ROWS.map((r) => ({ ...r, id: G[r.key] }));
/** Base price per good (typed, for hot loops). */
export const BASE_PRICE: Float32Array = Float32Array.from(GOODS, (g) => g.basePrice);
export const SPOIL: Float32Array = Float32Array.from(GOODS, (g) => g.spoil);
export const SPOIL_STORED: Float32Array = Float32Array.from(GOODS, (g) => g.spoilStored);

export function goodByKey(key: string): GoodDef | null {
  return key in G ? GOODS[G[key as GoodKey]] : null;
}
export function goodName(id: GoodId): string {
  return GOODS[id]?.name ?? "?";
}

// ---------------------------------------------------------------------------------------------
// Needs and strata (§4 "Camadas")
// ---------------------------------------------------------------------------------------------

export const NEEDS: readonly NeedDef[] = [
  { key: "comida", name: "Comida", goods: [{ good: G.grao, factor: 1 }, { good: G.pao, factor: 1.3 }, { good: G.peixe, factor: 1.1 }, { good: G.gado, factor: 1.5 }, { good: G.frutas, factor: 0.8 }] },
  { key: "carne", name: "Carne", goods: [{ good: G.gado, factor: 1 }, { good: G.peixe, factor: 0.6 }] },
  { key: "sal", name: "Sal", goods: [{ good: G.sal, factor: 1 }, { good: G.especiarias, factor: 0.5 }] },
  { key: "roupa", name: "Roupa", goods: [{ good: G.tecidos, factor: 1 }, { good: G.la, factor: 0.4 }, { good: G.linho, factor: 0.4 }] },
  { key: "utensilios", name: "Utensílios", goods: [{ good: G.ceramica, factor: 1 }, { good: G.moveis, factor: 1.5 }] },
  { key: "bebida", name: "Bebida", goods: [{ good: G.vinho, factor: 1 }, { good: G.frutas, factor: 0.3 }] },
  { key: "devocao", name: "Devoção", goods: [{ good: G.incenso, factor: 1 }, { good: G.joias, factor: 0.5 }] },
  { key: "leitura", name: "Leitura", goods: [{ good: G.papel, factor: 1 }] },
  { key: "adorno", name: "Adorno", goods: [{ good: G.joias, factor: 1 }, { good: G.seda, factor: 1 }, { good: G.tinturas, factor: 0.6 }, { good: G.moveis, factor: 0.5 }] },
  { key: "sabor", name: "Sabor", goods: [{ good: G.especiarias, factor: 1 }, { good: G.sal, factor: 0.3 }, { good: G.vinho, factor: 0.4 }] },
  { key: "montaria", name: "Montaria", goods: [{ good: G.cavalos, factor: 1 }] },
];
export const NEED_INDEX: Readonly<Record<string, number>> = Object.fromEntries(NEEDS.map((n, i) => [n.key, i]));

export const STRATA: readonly StratumDef[] = [
  {
    id: 0,
    key: "campones",
    name: "Camponeses",
    wageFloor: 1.0,
    expectedSol: 4,
    saveRate: 0.02,
    baskets: {
      sobrevivencia: [{ need: "comida", qty: 3 }, { need: "sal", qty: 0.1 }, { need: "roupa", qty: 0.1 }],
      // "comida +0.6 (gado)" of the spec = the dedicated "carne" need (gado, peixe as weaker substitute).
      conforto: [{ need: "utensilios", qty: 0.1 }, { need: "bebida", qty: 0.2 }, { need: "carne", qty: 0.6 }],
      luxo: [{ need: "adorno", qty: 0.02 }, { need: "sabor", qty: 0.02 }],
    },
  },
  {
    id: 1,
    key: "artesao",
    name: "Artesãos",
    wageFloor: 1.6,
    expectedSol: 5.5,
    saveRate: 0.1,
    baskets: {
      sobrevivencia: [{ need: "comida", qty: 3 }, { need: "sal", qty: 0.15 }, { need: "roupa", qty: 0.2 }],
      conforto: [{ need: "utensilios", qty: 0.3 }, { need: "bebida", qty: 0.4 }, { need: "leitura", qty: 0.02 }, { need: "carne", qty: 0.3 }],
      luxo: [{ need: "adorno", qty: 0.1 }, { need: "sabor", qty: 0.08 }, { need: "montaria", qty: 0.01 }],
    },
  },
  {
    id: 2,
    key: "letrado",
    name: "Letrados",
    wageFloor: 3.0,
    expectedSol: 7,
    saveRate: 0.2,
    baskets: {
      sobrevivencia: [{ need: "comida", qty: 3.2 }, { need: "sal", qty: 0.2 }, { need: "roupa", qty: 0.4 }],
      conforto: [{ need: "utensilios", qty: 0.5 }, { need: "bebida", qty: 0.6 }, { need: "leitura", qty: 0.3 }, { need: "devocao", qty: 0.1 }, { need: "carne", qty: 0.4 }],
      luxo: [{ need: "adorno", qty: 0.4 }, { need: "sabor", qty: 0.3 }, { need: "montaria", qty: 0.05 }],
    },
  },
];

/** Survival-basket cost per 1000 people at base prices (cheapest substitute), per stratum. */
export const SURVIVAL_COST_BASE: readonly number[] = STRATA.map((s) =>
  s.baskets.sobrevivencia.reduce((sum, line) => {
    const need = NEEDS[NEED_INDEX[line.need]];
    let best = Infinity;
    for (const o of need.goods) best = Math.min(best, BASE_PRICE[o.good] / o.factor);
    return sum + best * line.qty;
  }, 0),
);

// ---------------------------------------------------------------------------------------------
// Army ration (§ army consumption) — per 1000 men per month; weight = share of armySupply.
// ---------------------------------------------------------------------------------------------

export const ARMY_RATION: readonly { good: GoodId; qty: number; weight: number; perCavalry?: boolean }[] = [
  { good: G.grao, qty: 3, weight: 0.35 },
  { good: G.armas, qty: 0.15, weight: 0.3 },
  { good: G.cavalos, qty: 0.3, weight: 0.15, perCavalry: true },
  { good: G.tecidos, qty: 0.1, weight: 0.1 },
  { good: G.sal, qty: 0.1, weight: 0.05 },
  { good: G.ferro, qty: 0.05, weight: 0.05 },
  { good: G.gado, qty: 0.2, weight: 0 },
];
/** One-off recruit cost per 1000 men. */
export const RECRUIT_COST: readonly { good: GoodId; qty: number }[] = [
  { good: G.armas, qty: 1 },
  { good: G.tecidos, qty: 0.5 },
];

// ---------------------------------------------------------------------------------------------
// Buildings (§3)
// ---------------------------------------------------------------------------------------------

export const DEFAULT_COST: Record<BuildingKind, BuildingDef["cost"]> = {
  extracao: { goods: [{ good: G.madeira, qty: 20 }, { good: G.ferramentas, qty: 5 }], obra: 40 },
  oficina: { goods: [{ good: G.madeira, qty: 30 }, { good: G.pedra, qty: 20 }, { good: G.ferramentas, qty: 10 }], obra: 80 },
  instituicao: { goods: [{ good: G.pedra, qty: 60 }, { good: G.madeira, qty: 30 }, { good: G.ferramentas, qty: 15 }], obra: 120 },
};

/** First level of a primitive building (see BuildingDef.cost1): labour and a little money, no goods. */
const BARE_HANDS: NonNullable<BuildingDef["cost1"]> = { goods: [], obra: 40, riqueza: 10 };
/** First level of the stone-age workshops (Ferraria "Pedra e osso", Olaria "Fogueira"): a knapping
 *  floor or an open fire, no goods, so tools always have a source (no wood/stone/tools dead end). */
const FIRST_WORKSHOP: NonNullable<BuildingDef["cost1"]> = { goods: [], obra: 60, riqueza: 15 };
/** Extraction buildings whose level 1 is BARE_HANDS (no Ideia needed, wood/stone/clay/food/basics). */
const BARE_HANDS_KEYS = new Set(["fazenda", "pomar", "pastagem", "pesqueiro", "linhal", "lenhadores", "pedreira", "barreiro", "salina", "carvoaria", "incensal", "especiaria", "corantes"]);
const FIRST_WORKSHOP_KEYS = new Set(["ferraria", "olaria"]);
/** Starting goods of a new town's granary (GDD §6c 2026-12-03): wood, stone and village stone tools. */
export const START_MADEIRA = 20;
export const START_PEDRA = 10;
export const START_FERRAMENTAS = 3;

/** Cost of raising `def` to `level` (1 = the first build). */
export function costAt(def: BuildingDef, level: number): { goods: readonly { good: GoodId; qty: number }[]; obra: number; riqueza: number } {
  if (level <= 1 && def.cost1) return def.cost1;
  return { goods: def.cost.goods, obra: def.cost.obra, riqueza: 0 };
}

type In = MethodDef["inputs"][number];
type Out = MethodDef["outputs"][number];
const i = (good: GoodId, qty: number, alt?: GoodId[]): In => (alt ? { good, qty, alt } : { good, qty });
const o = (good: GoodId, qty: number): Out => ({ good, qty });
function m(
  key: string,
  name: string,
  idea: string | null,
  inputs: In[],
  outputs: Out[],
  workers: [number, number, number],
  tools: number,
  blurb: string,
  extra: Partial<Pick<MethodDef, "minInstrucao" | "institution" | "needsRiver" | "preSilence">> = {},
): MethodDef {
  return { key, name, idea, inputs, outputs, workers, tools, minInstrucao: extra.minInstrucao ?? 0, blurb, ...extra };
}

type BRow = Omit<BuildingDef, "id" | "cost" | "maxLevel"> & { cost?: BuildingDef["cost"]; maxLevel?: number };
const D = DEPOSIT_GOOD;

const BUILDING_ROWS: BRow[] = [
  // ---- Extração (16) ------------------------------------------------------------------------
  {
    key: "fazenda", name: "Fazenda", kind: "extracao", source: { type: "area", potential: "campos" }, idea: null, minStage: 0, model: "farm", color: 0xd9b84a,
    methods: [
      m("roca", "Roça", null, [], [o(G.grao, 12)], [400, 0, 0], 0, "Enxada e queimada: o campo dá o que pode."),
      m("arado", "Arado", "alavanca", [], [o(G.grao, 18)], [400, 0, 0], 1, "A alavanca vira arado: sulcos fundos, mais grão."),
      m("irrigada", "Campos irrigados", "irrigacao", [i(G.madeira, 1)], [o(G.grao, 26)], [450, 20, 0], 1, "Canais e comportas levam o rio às espigas."),
    ],
  },
  {
    key: "pomar", name: "Pomar", kind: "extracao", source: { type: "area", potential: "pomar" }, idea: null, minStage: 0, model: "orchard", color: 0xd9663f,
    methods: [
      m("colheita", "Colheita", null, [], [o(G.frutas, 8)], [300, 0, 0], 0, "Árvores velhas, cestos cheios no fim do verão."),
      m("irrigado", "Pomar irrigado", "irrigacao", [], [o(G.frutas, 13)], [300, 20, 0], 1, "Regas certas: frutos maiores e mais doces."),
    ],
  },
  {
    key: "pastagem", name: "Pastagem", kind: "extracao", source: { type: "area", potential: "pasto" }, idea: null, minStage: 0, model: "pasture", color: 0x9cb86a,
    methods: [
      m("rebanho", "Rebanho", null, [], [o(G.gado, 5)], [250, 0, 0], 0, "Gado solto no capim."),
      m("tosquia", "Tosquia", "tecelagem", [], [o(G.gado, 4), o(G.la, 4)], [250, 20, 0], 0.5, "Ovelhas tosquiadas: a lã vira riqueza."),
      m("salgado", "Rebanho salgado", "moeda", [i(G.sal, 0.5)], [o(G.gado, 7), o(G.la, 2)], [250, 30, 0], 0.5, "Carne salgada viaja longe e vende caro."),
    ],
  },
  {
    key: "pesqueiro", name: "Pesqueiro", kind: "extracao", source: { type: "area", potential: "pesca" }, idea: null, minStage: 0, model: "fishery", color: 0x6fa6c8,
    methods: [
      m("redes", "Redes", null, [], [o(G.peixe, 8)], [250, 0, 0], 0, "Redes lançadas da margem."),
      m("velas", "Barcos à vela", "vela", [i(G.madeira, 0.5)], [o(G.peixe, 13)], [250, 30, 0], 0.5, "O vento leva os barcos aos cardumes."),
    ],
  },
  {
    key: "linhal", name: "Linhal", kind: "extracao", source: { type: "area", potential: "campos" }, idea: null, minStage: 0, model: "flax", color: 0xc8c39a,
    methods: [
      m("varzea", "Linho de várzea", null, [], [o(G.linho, 5)], [300, 0, 0], 0, "Linho nas margens úmidas."),
      m("irrigado", "Linho irrigado", "irrigacao", [], [o(G.linho, 8)], [300, 20, 0], 0.5, "Fibra longa em canteiros regados."),
    ],
  },
  {
    key: "lenhadores", name: "Lenhadores", kind: "extracao", source: { type: "area", potential: "mata" }, idea: null, minStage: 0, model: "lumber", color: 0x8a5a32,
    methods: [
      m("pedra", "Machado de pedra", null, [], [o(G.madeira, 10)], [250, 0, 0], 0, "Pedra lascada contra o tronco."),
      m("metal", "Machado de metal", "cobre", [], [o(G.madeira, 16)], [250, 0, 0], 1, "Gume de metal: a mata recua depressa."),
    ],
  },
  {
    key: "pedreira", name: "Pedreira", kind: "extracao", source: { type: "area", potential: "rocha" }, idea: null, minStage: 0, model: "quarry", color: 0x9d9a90,
    methods: [
      m("lascar", "Lascar", null, [], [o(G.pedra, 6)], [300, 0, 0], 0, "Blocos arrancados à força."),
      m("cunhas", "Cunhas e alavancas", "alavanca", [], [o(G.pedra, 11)], [300, 20, 0], 1, "Cunhas de madeira molhada partem a rocha."),
      m("talhada", "Pedra talhada", "geomancia", [], [o(G.pedra, 15)], [250, 20, 5], 0.5, "Os geomantes pedem e a pedra se abre nos Veios.", { preSilence: true }),
    ],
  },
  {
    key: "barreiro", name: "Barreiro", kind: "extracao", source: { type: "area", potential: "barro" }, idea: null, minStage: 0, model: "claypit", color: 0xb86f45,
    methods: [m("barro", "Barro do rio", null, [], [o(G.argila, 10)], [200, 0, 0], 0, "Argila tirada das margens.")],
  },
  {
    key: "mina", name: "Mina", kind: "extracao", source: { type: "deposit", goods: [G.cobre, G.estanho, G.ferro, G.ouro] }, idea: "cobre", minStage: 0, model: "mine", color: 0x7d6f63,
    methods: [
      m("picareta", "Picareta", "cobre", [], [o(D, 3)], [400, 10, 0], 1, "Veios rasos cavados a picareta."),
      m("galerias", "Galerias escoradas", "metalurgia", [i(G.madeira, 1)], [o(D, 5)], [400, 40, 0], 1.5, "Escoras de madeira levam os mineiros fundo."),
      m("bombas", "Bombas d'água", "matematica", [i(G.madeira, 1), i(G.piche, 0.5)], [o(D, 7)], [400, 60, 5], 2, "Rodas e bombas secam as galerias alagadas."),
    ],
  },
  {
    key: "salina", name: "Salina", kind: "extracao", source: { type: "deposit", goods: [G.sal] }, idea: null, minStage: 0, model: "saltpan", color: 0xf1ede2,
    methods: [
      m("evaporacao", "Evaporação", null, [], [o(G.sal, 3)], [200, 0, 0], 0, "O sol seca a água e deixa o sal."),
      m("tanques", "Tanques de barro", "ceramica", [i(G.argila, 1)], [o(G.sal, 5)], [200, 20, 0], 0.5, "Tanques forrados de barro: sal mais limpo."),
    ],
  },
  {
    key: "haras", name: "Haras", kind: "extracao", source: { type: "deposit", goods: [G.cavalos] }, idea: "cavalo", minStage: 0, model: "stud", color: 0x7a5232,
    methods: [
      m("manada", "Manada solta", "cavalo", [i(G.grao, 2)], [o(G.cavalos, 1)], [150, 20, 0], 0, "Cavalos meio selvagens, domados no laço."),
      m("seletiva", "Criação seletiva", "arcoMontado", [i(G.grao, 3), i(G.sal, 0.2)], [o(G.cavalos, 2)], [150, 40, 0], 0.5, "Linhagens escolhidas para a guerra."),
    ],
  },
  {
    key: "carvoaria", name: "Carvoaria", kind: "extracao", source: { type: "deposit", goods: [G.piche] }, idea: null, minStage: 0, model: "charcoal", color: 0x2e2a28,
    methods: [
      m("fossa", "Fossa de carvão", null, [i(G.madeira, 4)], [o(G.piche, 3)], [200, 10, 0], 0, "Lenha abafada na terra vira carvão."),
      m("destilacao", "Destilação de piche", "metalurgia", [i(G.madeira, 3)], [o(G.piche, 5)], [200, 40, 0], 1, "Retortas de barro: piche negro e carvão duro."),
    ],
  },
  {
    key: "incensal", name: "Bosque de incenso", kind: "extracao", source: { type: "deposit", goods: [G.incenso] }, idea: null, minStage: 0, model: "incense", color: 0xc9b07a,
    methods: [
      m("sangria", "Sangria das árvores", null, [], [o(G.incenso, 1)], [200, 10, 0], 0, "A resina escorre e endurece ao sol."),
      m("sagrado", "Bosque sagrado", "astromancia", [], [o(G.incenso, 1.6)], [200, 10, 5], 0, "Colheita nas noites certas, lidas nas estrelas."),
    ],
  },
  {
    key: "sericultura", name: "Sericultura", kind: "extracao", source: { type: "deposit", goods: [G.seda] }, idea: "tecelagem", minStage: 1, model: "silk", color: 0xe7b7c8,
    methods: [
      m("bicho", "Bicho-da-seda", "tecelagem", [i(G.frutas, 2)], [o(G.seda, 0.6)], [200, 60, 0], 0, "Folhas de amoreira e casulos fervidos."),
      m("fina", "Fiação fina", "matematica", [i(G.frutas, 2)], [o(G.seda, 1)], [200, 80, 5], 0.5, "Fios contados: seda leve como névoa."),
    ],
  },
  {
    key: "especiaria", name: "Plantação de especiarias", kind: "extracao", source: { type: "deposit", goods: [G.especiarias] }, idea: null, minStage: 0, model: "spice", color: 0xc8502a,
    methods: [
      m("colheita", "Colheita", null, [], [o(G.especiarias, 0.8)], [250, 0, 0], 0, "Cascas, sementes e flores colhidas à mão."),
      m("secagem", "Secagem e salga", "vela", [i(G.sal, 0.2)], [o(G.especiarias, 1.3)], [250, 30, 0], 0, "Secas e salgadas para a viagem por mar."),
    ],
  },
  {
    key: "corantes", name: "Coleta de corantes", kind: "extracao", source: { type: "deposit", goods: [G.tinturas] }, idea: null, minStage: 0, model: "dye", color: 0x7b3fa0,
    methods: [
      m("murex", "Múrex e índigo", null, [i(G.sal, 0.2)], [o(G.tinturas, 0.6)], [150, 40, 0], 0, "Conchas e folhas maceradas em salmoura."),
      m("cubas", "Cubas", "ceramica", [i(G.sal, 0.2), i(G.ceramica, 0.3)], [o(G.tinturas, 1)], [150, 60, 0], 0.5, "Cubas de barro fermentam a cor."),
    ],
  },

  // ---- Oficinas (10) ------------------------------------------------------------------------
  {
    key: "fundicao", name: "Fundição", kind: "oficina", idea: "bronze", minStage: 1, model: "smelter", color: 0xb5853a,
    methods: [
      m("cadinho", "Bronze ao cadinho", "bronze", [i(G.cobre, 2), i(G.estanho, 0.4)], [o(G.bronze, 2)], [100, 100, 0], 0.5, "Cobre e estanho no cadinho: a liga dourada."),
      m("fole", "Fole", "metalurgia", [i(G.cobre, 2), i(G.estanho, 0.3), i(G.piche, 1)], [o(G.bronze, 3)], [100, 120, 0], 1, "Foles de couro: fogo mais quente, menos estanho."),
    ],
  },
  {
    key: "ferraria", name: "Ferraria", kind: "oficina", idea: null, minStage: 0, model: "forge", color: 0x6d7f8c,
    methods: [
      m("pedra", "Pedra e osso", null, [i(G.pedra, 2), i(G.madeira, 1, [G.gado])], [o(G.ferramentas, 1)], [50, 80, 0], 0, "Lâminas lascadas presas em cabos de madeira ou de osso."),
      m("cobre", "Cobre batido", "cobre", [i(G.cobre, 1), i(G.madeira, 1)], [o(G.ferramentas, 2)], [50, 100, 0], 0, "Cobre martelado a frio."),
      m("bronze", "Bronze", "bronze", [i(G.bronze, 1), i(G.madeira, 1)], [o(G.ferramentas, 3)], [50, 120, 0], 0.5, "Moldes de bronze: ferramentas iguais e duras."),
      m("ferro", "Ferro", "ferro", [i(G.ferro, 1), i(G.piche, 1)], [o(G.ferramentas, 4)], [50, 140, 0], 0.5, "Ferro batido no carvão: barato e para todos."),
    ],
  },
  {
    key: "armeiro", name: "Armeiro", kind: "oficina", idea: null, minStage: 1, model: "armory", color: 0x8c3b3b,
    methods: [
      m("pedra", "Lanças de pedra", null, [i(G.pedra, 2), i(G.madeira, 2)], [o(G.armas, 1)], [50, 80, 0], 0, "Pontas de pedra em hastes retas."),
      m("bronze", "Lâminas de bronze", "bronze", [i(G.bronze, 1), i(G.madeira, 1)], [o(G.armas, 2)], [50, 120, 0], 0.5, "Espadas que não dobram."),
      m("ferro", "Lâminas de ferro", "ferro", [i(G.ferro, 1), i(G.piche, 0.5), i(G.madeira, 1)], [o(G.armas, 3)], [50, 140, 0], 0.5, "Ferro temperado: lanças para muitos."),
    ],
  },
  {
    key: "marcenaria", name: "Marcenaria", kind: "oficina", idea: null, minStage: 1, model: "carpentry", color: 0x9c6a3c,
    methods: [
      m("talha", "Talha", null, [i(G.madeira, 3)], [o(G.moveis, 1)], [0, 80, 0], 0.5, "Bancos e arcas talhados a enxó."),
      m("torno", "Torno e encaixe", "alavanca", [i(G.madeira, 3)], [o(G.moveis, 2)], [0, 100, 0], 1, "Encaixes sem pregos, pernas torneadas."),
      m("marchetaria", "Marchetaria", "matematica", [i(G.madeira, 3), i(G.joias, 0.1)], [o(G.moveis, 2.5)], [0, 110, 10], 1, "Madeiras e pedras em desenhos medidos.", { minInstrucao: 0.2 }),
    ],
  },
  {
    key: "tecelaria", name: "Tecelaria", kind: "oficina", idea: null, minStage: 1, model: "weaver", color: 0x5d7fa3,
    methods: [
      m("fuso", "Fuso de mão", null, [i(G.la, 2, [G.linho])], [o(G.tecidos, 1)], [100, 60, 0], 0, "Fio a fio, no fuso, à beira do fogo."),
      m("tear", "Tear", "tecelagem", [i(G.la, 2, [G.linho])], [o(G.tecidos, 2)], [60, 100, 0], 0.5, "O tear dobra o pano de cada mão."),
      m("tingidos", "Tecidos tingidos", "moeda", [i(G.la, 2, [G.linho]), i(G.tinturas, 0.2)], [o(G.tecidos, 2.5)], [60, 120, 0], 0.5, "Panos coloridos que valem moeda."),
    ],
  },
  {
    key: "olaria", name: "Olaria", kind: "oficina", idea: null, minStage: 0, model: "pottery", color: 0xc9804a,
    methods: [
      m("fogueira", "Fogueira", null, [i(G.argila, 3), i(G.madeira, 1)], [o(G.ceramica, 2)], [60, 40, 0], 0, "Potes cozidos na fogueira aberta."),
      m("forno", "Forno", "ceramica", [i(G.argila, 3), i(G.madeira, 1)], [o(G.ceramica, 4)], [40, 80, 0], 0.5, "Forno fechado: louça que não racha."),
      m("torno", "Torno de oleiro", "matematica", [i(G.argila, 3), i(G.piche, 0.5)], [o(G.ceramica, 5)], [40, 100, 0], 1, "A roda gira e os potes saem iguais."),
    ],
  },
  {
    key: "moinho", name: "Moinho e forno", kind: "oficina", idea: null, minStage: 1, model: "mill", color: 0xd8a660,
    methods: [
      m("pilao", "Pilão", null, [i(G.grao, 3), i(G.madeira, 0.5)], [o(G.pao, 3)], [100, 20, 0], 0, "Grão socado e assado na pedra."),
      m("mo", "Mó de pedra", "alavanca", [i(G.grao, 3), i(G.madeira, 0.3)], [o(G.pao, 4)], [60, 40, 0], 0.5, "A mó gira e a farinha sai fina."),
      m("roda", "Roda d'água", "matematica", [i(G.grao, 3)], [o(G.pao, 4.5)], [40, 50, 0], 1, "O rio move a mó dia e noite.", { needsRiver: true }),
    ],
  },
  {
    key: "adega", name: "Adega e cervejaria", kind: "oficina", idea: null, minStage: 1, model: "winery", color: 0x7d2d4a,
    methods: [
      m("cerveja", "Cerveja", null, [i(G.grao, 3)], [o(G.vinho, 2)], [60, 40, 0], 0, "Grão fermentado em potes."),
      m("anforas", "Vinho em ânforas", "ceramica", [i(G.frutas, 3), i(G.ceramica, 0.5)], [o(G.vinho, 3)], [60, 60, 0], 0.5, "Uvas pisadas, vinho selado em ânforas."),
    ],
  },
  {
    key: "papelaria", name: "Papelaria", kind: "oficina", idea: "escrita", minStage: 2, model: "paper", color: 0xf0ead6,
    methods: [
      m("folhas", "Folhas de linho", "escrita", [i(G.linho, 2)], [o(G.papel, 1)], [20, 60, 10], 0.5, "Fibras batidas e secas em folhas."),
      m("prensadas", "Folhas prensadas", "alfabeto", [i(G.linho, 2), i(G.argila, 0.2)], [o(G.papel, 2)], [20, 80, 10], 1, "Prensas e caulim: papel liso para muitos leitores.", { minInstrucao: 0.2 }),
    ],
  },
  {
    key: "ourivesaria", name: "Ourivesaria", kind: "oficina", idea: "cobre", minStage: 2, model: "goldsmith", color: 0xf2c94c,
    methods: [
      m("ourives", "Ourives", "cobre", [i(G.ouro, 1)], [o(G.joias, 1.2)], [0, 60, 5], 0.3, "Ouro batido em folhas e anéis."),
      m("lapidacao", "Lapidação", "moeda", [i(G.ouro, 1), i(G.tinturas, 0.2)], [o(G.joias, 2)], [0, 80, 10], 0.5, "Pedras lapidadas, esmaltes coloridos.", { minInstrucao: 0.2 }),
    ],
  },

  // ---- Instituições (6) ---------------------------------------------------------------------
  {
    key: "escola", name: "Escola", kind: "instituicao", idea: "escrita", minStage: 2, model: "school", color: 0x3c3a5a,
    methods: [
      m("escribas", "Casa de escribas", "escrita", [i(G.papel, 1), i(G.ceramica, 0.5)], [], [0, 10, 40], 0, "Poucos aprendem as marcas, mas aprendem bem.", { institution: { instrucao: 0.02 } }),
      m("alfabeto", "Escola do alfabeto", "alfabeto", [i(G.papel, 1.5)], [], [0, 10, 60], 0, "Poucas letras: filhos de artesãos aprendem a ler.", { institution: { instrucao: 0.04 } }),
      m("academia", "Academia", "filosofia", [i(G.papel, 2), i(G.incenso, 0.2)], [], [0, 20, 100], 0, "Mestres e discípulos discutem os Numes e os homens.", { institution: { instrucao: 0.07, lealdade: 0.1 } }),
    ],
  },
  {
    key: "templo", name: "Templo", kind: "instituicao", idea: null, minStage: 1, model: "temple", color: 0xc9b07a,
    methods: [
      m("altar", "Altar", null, [i(G.incenso, 0.3), i(G.ceramica, 0.5)], [], [20, 0, 20], 0, "Fumaça e oferendas aos Numes.", { institution: { fe: 1, lealdade: 0.2 } }),
      m("pedra", "Templo de pedra", "matematica", [i(G.incenso, 0.6), i(G.vinho, 0.5), i(G.joias, 0.2)], [], [20, 20, 40], 0, "Colunas medidas, ouro nos altares.", { institution: { fe: 2, lealdade: 0.4 } }),
      m("oraculo", "Oráculo", "astromancia", [i(G.incenso, 1)], [], [0, 0, 60], 0, "Os astromantes leem o Lume nas estrelas.", { institution: { fe: 2.5, lume: 0.5 }, preSilence: true }),
    ],
  },
  {
    key: "armazem", name: "Armazém", kind: "instituicao", idea: null, minStage: 1, model: "granary", color: 0xa88a5c,
    cost: { goods: [{ good: G.madeira, qty: 40 }, { good: G.pedra, qty: 20 }, { good: G.ferramentas, qty: 5 }], obra: 60 },
    methods: [
      m("celeiro", "Celeiro", null, [i(G.madeira, 0.5)], [], [20, 10, 0], 0, "Grão seco, longe dos ratos.", { institution: { armazem: 1 } }),
      m("silos", "Silos selados", "ceramica", [i(G.ceramica, 0.3)], [], [20, 10, 0], 0, "Jarras seladas guardam a colheita por anos.", { institution: { armazem: 2 } }),
    ],
  },
  {
    key: "mercado", name: "Mercado", kind: "instituicao", idea: null, minStage: 2, model: "market", color: 0xe0b23c,
    methods: [
      m("praca", "Praça", null, [i(G.madeira, 0.5)], [], [0, 40, 0], 0, "Barracas na praça em dia de feira.", { institution: { comercio: 150 } }),
      m("caravanas", "Caravanas", "cavalo", [i(G.cavalos, 0.2), i(G.grao, 1)], [], [20, 60, 0], 0, "Caravanas levam a Feira às cidades distantes.", { institution: { comercio: 400 } }),
      m("moeda", "Casa da moeda", "moeda", [i(G.ouro, 0.2)], [], [0, 60, 20], 0, "Moeda cunhada: o Tesouro ganha em cada troca.", { institution: { comercio: 500 } }),
    ],
  },
  {
    key: "porto", name: "Porto", kind: "instituicao", idea: null, minStage: 1, coastal: true, model: "harbor", color: 0x4f7fa8,
    methods: [
      m("cais", "Cais", null, [i(G.madeira, 1)], [], [40, 40, 0], 0, "Barcos atracam e descarregam.", { institution: { comercio: 300 } }),
      m("estaleiro", "Docas calafetadas", "vela", [i(G.madeira, 1), i(G.piche, 0.5)], [], [60, 80, 0], 0.5, "Cascos calafetados com piche: rotas de mar longas.", { institution: { comercio: 800 } }),
    ],
  },
  {
    key: "estrada", name: "Estrada", kind: "instituicao", idea: null, minStage: 1, model: "road", color: 0xb09878,
    cost: { goods: [{ good: G.pedra, qty: 30 }, { good: G.madeira, qty: 10 }, { good: G.ferramentas, qty: 5 }], obra: 60 },
    methods: [
      m("trilha", "Trilha batida", null, [i(G.madeira, 0.3)], [], [40, 0, 0], 0, "Caminhos limpos entre as aldeias.", { institution: { comercio: 100, obras: 20 } }),
      m("calcada", "Estrada calçada", "estradas", [i(G.pedra, 0.5)], [], [40, 10, 0], 0, "Pedra assentada: carroças correm em qualquer estação.", { institution: { comercio: 250, obras: 20 } }),
    ],
  },
  // ---- M5 Passada B (appended: building ids never renumber) ----------------------------------
  {
    // Shipyard (GDD §6c): coastal Instituição lot; Galé, Galé Grande and Nau need one in the port city
    // (war/naval.ts asks econ.hasBuilding(settlement, "estaleiro")).
    key: "estaleiro", name: "Estaleiro", kind: "instituicao", idea: "barcoRemo", minStage: 2, coastal: true, model: "harbor", color: 0x7a5a3a,
    cost: { goods: [{ good: G.madeira, qty: 80 }, { good: G.pedra, qty: 20 }, { good: G.ferramentas, qty: 10 }], obra: 120 },
    maxLevel: 3,
    methods: [
      m("rampa", "Rampa de troncos", "barcoRemo", [i(G.madeira, 0.6)], [], [30, 20, 0], 0.3, "Troncos rolados até a água: cascos simples, remos de freixo.", { institution: { obras: 10, comercio: 50 } }),
      m("calafeto", "Cascos calafetados", "gale", [i(G.madeira, 0.8), i(G.piche, 0.3)], [], [40, 40, 0], 0.5, "Piche quente nas juntas: galés longas e estanques.", { institution: { obras: 20, comercio: 120 } }),
      m("velame", "Velame e cordoaria", "vela", [i(G.madeira, 1), i(G.piche, 0.4), i(G.linho, 0.3)], [], [40, 60, 10], 0.6, "Velas de linho e cordas trançadas: naus para o mar aberto.", { institution: { obras: 25, comercio: 200 } }),
    ],
  },
  // ---- GDD §6f Revolta (appended: building ids never renumber) --------------------------------
  {
    // Casa do Governador (Vila or larger, no Ideia): the town and its neighbours within ~200 km count
    // their distance to the crown from here (society revoltTerms → govDays); one per town.
    key: "casaGovernador", name: "Casa do Governador", kind: "instituicao", idea: null, minStage: 2, model: "governor", color: 0x8a3b2e,
    cost: { goods: [{ good: G.pedra, qty: 80 }, { good: G.madeira, qty: 40 }, { good: G.ferramentas, qty: 15 }], obra: 150 },
    maxLevel: 1,
    methods: [
      m("paco", "Paço do governador", null, [i(G.madeira, 0.3)], [], [10, 20, 10], 0, "Um governador fala pela coroa: as cidades até ~200 km contam a distância a partir daqui.", { institution: { governo: 1, lealdade: 0.1 } }),
    ],
  },
];

export const BUILDINGS: readonly BuildingDef[] = BUILDING_ROWS.map((r, id) => ({
  ...r,
  id,
  cost: r.cost ?? DEFAULT_COST[r.kind],
  ...(BARE_HANDS_KEYS.has(r.key) ? { cost1: BARE_HANDS } : FIRST_WORKSHOP_KEYS.has(r.key) ? { cost1: FIRST_WORKSHOP } : {}),
  maxLevel: r.maxLevel ?? 5,
}));
export const BUILDING_COUNT = BUILDINGS.length; // 34 (M5: + estaleiro; §6f: + casaGovernador)
const BUILDING_BY_KEY = new Map(BUILDINGS.map((b) => [b.key, b] as const));
export function buildingByKey(key: string): BuildingDef | null {
  return BUILDING_BY_KEY.get(key) ?? null;
}

/** Road multiplier the Estrada method gives in its radius (spec §3), by method index. */
export const ROAD_FACTOR_BY_METHOD: readonly number[] = [1.2, 1.6];
/** Casa da moeda: moedas per 1000 inhabitants per month to the Tesouro (Mercado method 2). */
export const MINT_PER_1000 = 0.1;

/** Deposit yield multiplier per good for a Mina (ouro ×0.25, estanho ×0.5; others 1). */
export const DEPOSIT_YIELD_MUL: Float32Array = (() => {
  const a = new Float32Array(GOOD_COUNT).fill(1);
  a[G.ouro] = 0.25;
  a[G.estanho] = 0.5;
  return a;
})();

/** Max levels of an area extraction (potential 0..255): ceil(p/255 × 5). */
export function maxLevelForArea(potential: number): number {
  return Math.max(0, Math.min(5, Math.ceil((potential / 255) * 5)));
}
/** Max levels of a deposit extraction: ceil(richness × 2.5), 1..5. */
export function maxLevelForDeposit(richness: number): number {
  return Math.max(1, Math.min(5, Math.ceil(richness * 2.5)));
}

// ---------------------------------------------------------------------------------------------
// Ideas → methods and boosts
// ---------------------------------------------------------------------------------------------

const IDEA_INDEX = new Map(IDEAS.map((d) => [d.key, d.index] as const));
/** Idea key → bit index (−1 unknown). */
export function ideaBit(key: string | null): number {
  if (key == null) return -1;
  return IDEA_INDEX.get(key) ?? -1;
}
/** Magic-school Ideas (kind "escola") lose their effect after the Silêncio. */
const MAGIC_IDEAS = new Set(IDEAS.filter((d) => d.kind === "escola").map((d) => d.key));

/** Precomputed: per building, per method, the Idea bit (−1 = always). */
export const METHOD_IDEA_BIT: readonly (readonly number[])[] = BUILDINGS.map((b) => b.methods.map((mm) => ideaBit(mm.idea)));
const BUILDING_IDEA_BIT: readonly number[] = BUILDINGS.map((b) => ideaBit(b.idea));

/**
 * Bit i = method i of `building` is available with the realm's Ideas. `silenced` drops pre-Silence
 * (magic) methods. River requirements are checked by production (settlement-specific).
 */
export function methodsMaskFor(building: number | BuildingDef, ideasMask: number, silenced = false): number {
  const b = typeof building === "number" ? BUILDINGS[building] : building;
  if (!b) return 0;
  const bits = METHOD_IDEA_BIT[b.id];
  let mask = 0;
  for (let k = 0; k < bits.length; k++) {
    const bit = bits[k];
    if (silenced && b.methods[k].preSilence) continue;
    if (bit < 0 || ((ideasMask >>> bit) & 1) === 1) mask |= 1 << k;
  }
  return mask;
}
/** The realm may build it at all (its Idea adopted). */
export function buildingUnlocked(building: number | BuildingDef, ideasMask: number): boolean {
  const b = typeof building === "number" ? BUILDINGS[building] : building;
  if (!b) return false;
  const bit = BUILDING_IDEA_BIT[b.id];
  return bit < 0 || ((ideasMask >>> bit) & 1) === 1;
}
/** Highest-index unlocked method (methods are ordered worst → best). −1 = none. */
export function bestMethod(building: number | BuildingDef, ideasMask: number, silenced = false): number {
  const mask = methodsMaskFor(building, ideasMask, silenced);
  return mask === 0 ? -1 : 31 - Math.clz32(mask);
}

export const IDEA_BOOSTS: readonly IdeaBoost[] = [
  { idea: "matematica", kind: "oficina", bonus: 0.05 },
  { idea: "metalurgia", building: "mina", bonus: 0.1 },
  { idea: "metalurgia", building: "fundicao", bonus: 0.1 },
  { idea: "metalurgia", building: "ferraria", bonus: 0.1 },
  { idea: "metalurgia", building: "armeiro", bonus: 0.1 },
  { idea: "irrigacao", building: "fazenda", bonus: 0.05 },
  { idea: "irrigacao", building: "pomar", bonus: 0.05 },
  { idea: "irrigacao", building: "linhal", bonus: 0.05 },
  { idea: "calendario", building: "fazenda", bonus: 0.05 },
  { idea: "alavanca", kind: "extracao", bonus: 0.05 },
  { idea: "moeda", building: "mercado", bonus: 0.05 },
  { idea: "moeda", building: "porto", bonus: 0.05 },
  { idea: "estradas", building: "estrada", bonus: 0.1 },
  { idea: "hidromancia", building: "moinho", bonus: 0.1 },
  { idea: "hidromancia", building: "fazenda", bonus: 0.1 },
  { idea: "geomancia", building: "pedreira", bonus: 0.1 },
  { idea: "geomancia", building: "mina", bonus: 0.1 },
  { idea: "escritaViva", building: "escola", bonus: 0.15 },
  { idea: "tecelagem", building: "tecelaria", bonus: 0.05 },
  { idea: "ceramica", building: "olaria", bonus: 0.05 },
];

/** Per building: the boosts that apply as [ideaBit, bonus, magic(1/0)] triples (flat array). */
const BOOSTS_BY_BUILDING: readonly Float32Array[] = BUILDINGS.map((b) => {
  const rows: number[] = [];
  for (const bo of IDEA_BOOSTS) {
    if (bo.building ? bo.building !== b.key : bo.kind !== b.kind) continue;
    const bit = ideaBit(bo.idea);
    if (bit < 0) continue;
    rows.push(bit, bo.bonus, MAGIC_IDEAS.has(bo.idea) ? 1 : 0);
  }
  return Float32Array.from(rows);
});

/** ideaMul − 1 = Σ applicable Idea boosts (magic schools only before the Silêncio). Allocation-free. */
export function ideaBonusFor(building: number, ideasMask: number, silenced = false): number {
  const rows = BOOSTS_BY_BUILDING[building];
  if (!rows) return 0;
  let s = 0;
  for (let k = 0; k < rows.length; k += 3) {
    if (silenced && rows[k + 2] === 1) continue;
    if (((ideasMask >>> rows[k]) & 1) === 1) s += rows[k + 1];
  }
  return s;
}

/** pt-BR label of the Idea that unlocks a method ("Metalurgia"), or "" if always available. */
export function methodIdeaName(building: number, method: number): string {
  const key = BUILDINGS[building]?.methods[method]?.idea;
  if (!key) return "";
  const b = IDEA_INDEX.get(key);
  return b === undefined ? key : IDEAS[b].name;
}

/** For each Idea bit, the (building, method) pairs it unlocks (UI: "Metalurgia libera…"). */
export const UNLOCKS_BY_IDEA: readonly { building: number; method: number }[][] = IDEAS.map((d) => {
  const out: { building: number; method: number }[] = [];
  for (const b of BUILDINGS) b.methods.forEach((mm, k) => mm.idea === d.key && out.push({ building: b.id, method: k }));
  return out;
});
