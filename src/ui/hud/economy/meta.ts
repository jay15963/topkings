/**
 * M4 "O Mercado" UI-side reference tables (ui-econ). Names, groups, base prices and tints of the 30
 * goods and a compact view of the 32 buildings with their production methods (docs/M4-SPEC.md §1, §3).
 * The sim catalog (src/game/sim/economy/catalog.ts, econ-data) is the source of truth for the numbers;
 * this file only carries what the ledger needs to label things, so the UI works before data flows.
 */
import { GOOD_COUNT, type BuildingDef, type BuildingKind, type GoodGroup, type GoodId } from "@/game/sim/economy/types";
import { IDEAS } from "@/game/sim/ideas/catalog";

export interface GoodMeta {
  id: GoodId;
  key: string;
  name: string;
  group: GoodGroup;
  basePrice: number;
  color: string;
}

const G: [string, string, GoodGroup, number, string][] = [
  ["grao", "Grão", "sustento", 1.0, "#e2c15a"],
  ["peixe", "Peixe", "sustento", 1.2, "#6fb1c8"],
  ["gado", "Gado e carne", "sustento", 2.0, "#b0644a"],
  ["frutas", "Frutas", "sustento", 1.4, "#e07a5a"],
  ["sal", "Sal", "sustento", 3.0, "#e8e4da"],
  ["madeira", "Madeira", "materiais", 1.0, "#8b5e34"],
  ["pedra", "Pedra", "materiais", 1.2, "#9c968a"],
  ["argila", "Argila", "materiais", 0.6, "#c0703c"],
  ["la", "Lã", "materiais", 2.0, "#efe3c4"],
  ["linho", "Linho", "materiais", 1.8, "#c9c08a"],
  ["cobre", "Cobre", "metais", 4.0, "#d07a3c"],
  ["estanho", "Estanho", "metais", 12.0, "#a9b4bc"],
  ["ferro", "Ferro", "metais", 5.0, "#5f646c"],
  ["ouro", "Ouro e prata", "metais", 25.0, "#f2c94c"],
  ["cavalos", "Cavalos", "estrategicos", 15.0, "#7a5636"],
  ["piche", "Carvão e piche", "estrategicos", 2.5, "#3a3330"],
  ["bronze", "Bronze", "oficina", 10.0, "#b5853a"],
  ["ferramentas", "Ferramentas", "oficina", 6.0, "#8a8f96"],
  ["armas", "Armas", "oficina", 9.0, "#a04040"],
  ["moveis", "Móveis", "oficina", 7.0, "#9a6a3e"],
  ["tecidos", "Tecidos", "oficina", 4.0, "#5d7fa3"],
  ["ceramica", "Cerâmica", "oficina", 2.0, "#c9804a"],
  ["pao", "Pão", "oficina", 1.6, "#d9a05b"],
  ["vinho", "Vinho e cerveja", "oficina", 3.0, "#8a2a4a"],
  ["papel", "Papel", "oficina", 6.0, "#f0ead6"],
  ["incenso", "Incenso", "luxo", 18.0, "#c8a6d8"],
  ["seda", "Seda", "luxo", 30.0, "#e6b8c8"],
  ["tinturas", "Tinturas", "luxo", 14.0, "#7a3ab0"],
  ["joias", "Joias", "luxo", 40.0, "#4fd0b8"],
  ["especiarias", "Especiarias", "luxo", 22.0, "#d9662a"],
];

export const GOODS_UI: readonly GoodMeta[] = G.map(([key, name, group, basePrice, color], id) => ({ id, key, name, group, basePrice, color }));
if (GOODS_UI.length !== GOOD_COUNT) throw new Error("GOODS_UI length");

export const GROUP_ORDER: readonly GoodGroup[] = ["sustento", "materiais", "metais", "estrategicos", "oficina", "luxo"];

export interface MethodMeta {
  name: string;
  /** Idea key or null (always available). */
  idea: string | null;
  /** Inputs / outputs per level per month (good id; −1 = the deposit's good). */
  inputs: [GoodId, number][];
  outputs: [GoodId, number][];
  workers: [number, number, number];
  /** Institution effect, pt-BR ("instrução +0,04"). */
  effect?: string;
}
export interface BuildingMeta {
  id: number;
  key: string;
  name: string;
  kind: BuildingKind;
  /** "área campos", "jazida cobre/ferro"… */
  source: string;
  methods: MethodMeta[];
}

const m = (
  name: string,
  idea: string | null,
  inputs: [GoodId, number][],
  outputs: [GoodId, number][],
  workers: [number, number, number],
  effect?: string,
): MethodMeta => ({ name, idea, inputs, outputs, workers, effect });

/* Good ids (see GOOD in sim/economy/types.ts). */
const gr = 0, px = 1, ga = 2, fr = 3, sa = 4, ma = 5, pe = 6, ar = 7, la = 8, li = 9;
const co = 10, es = 11, fe = 12, ou = 13, ca = 14, pi = 15, br = 16, fm = 17, aa = 18, mo = 19;
const te = 20, ce = 21, pa = 22, vi = 23, pp = 24, inc = 25, se = 26, ti = 27, jo = 28, ep = 29;

export const BUILDINGS_UI: readonly BuildingMeta[] = (
  [
    ["fazenda", "Fazenda", "extracao", "área: campos", [m("Roça", null, [], [[gr, 12]], [400, 0, 0]), m("Arado", "alavanca", [], [[gr, 18]], [400, 0, 0]), m("Campos irrigados", "irrigacao", [[ma, 1]], [[gr, 26]], [450, 20, 0])]],
    ["pomar", "Pomar", "extracao", "área: pomar", [m("Colheita", null, [], [[fr, 8]], [300, 0, 0]), m("Pomar irrigado", "irrigacao", [], [[fr, 13]], [300, 20, 0])]],
    ["pastagem", "Pastagem", "extracao", "área: pasto", [m("Rebanho", null, [], [[ga, 5]], [250, 0, 0]), m("Tosquia", "tecelagem", [], [[ga, 4], [la, 4]], [250, 20, 0]), m("Rebanho salgado", "moeda", [[sa, 0.5]], [[ga, 7], [la, 2]], [250, 30, 0])]],
    ["pesqueiro", "Pesqueiro", "extracao", "área: pesca", [m("Redes", null, [], [[px, 8]], [250, 0, 0]), m("Barcos à vela", "vela", [[ma, 0.5]], [[px, 13]], [250, 30, 0])]],
    ["linhal", "Linhal", "extracao", "área: campos", [m("Linho de várzea", null, [], [[li, 5]], [300, 0, 0]), m("Linho irrigado", "irrigacao", [], [[li, 8]], [300, 20, 0])]],
    ["lenhadores", "Lenhadores", "extracao", "área: mata", [m("Machado de pedra", null, [], [[ma, 10]], [250, 0, 0]), m("Machado de metal", "cobre", [], [[ma, 16]], [250, 0, 0])]],
    ["pedreira", "Pedreira", "extracao", "área: rocha", [m("Lascar", null, [], [[pe, 6]], [300, 0, 0]), m("Cunhas e alavancas", "alavanca", [], [[pe, 11]], [300, 20, 0]), m("Pedra talhada", "geomancia", [], [[pe, 15]], [250, 20, 5])]],
    ["barreiro", "Barreiro", "extracao", "área: barro", [m("Barro do rio", null, [], [[ar, 10]], [200, 0, 0])]],
    ["mina", "Mina", "extracao", "jazida: cobre, estanho, ferro, ouro", [m("Picareta", "cobre", [], [[-1, 3]], [400, 10, 0]), m("Galerias escoradas", "metalurgia", [[ma, 1]], [[-1, 5]], [400, 40, 0]), m("Bombas d'água", "matematica", [[ma, 1], [pi, 0.5]], [[-1, 7]], [400, 60, 5])]],
    ["salina", "Salina", "extracao", "jazida: sal", [m("Evaporação", null, [], [[sa, 3]], [200, 0, 0]), m("Tanques de barro", "ceramica", [[ar, 1]], [[sa, 5]], [200, 20, 0])]],
    ["haras", "Haras", "extracao", "jazida: cavalos", [m("Manada solta", "cavalo", [[gr, 2]], [[ca, 1]], [150, 20, 0]), m("Criação seletiva", "arcoMontado", [[gr, 3], [sa, 0.2]], [[ca, 2]], [150, 40, 0])]],
    ["carvoaria", "Carvoaria", "extracao", "jazida: piche", [m("Fossa de carvão", null, [[ma, 4]], [[pi, 3]], [200, 10, 0]), m("Destilação de piche", "metalurgia", [[ma, 3]], [[pi, 5]], [200, 40, 0])]],
    ["incensal", "Bosque de incenso", "extracao", "jazida: incenso", [m("Sangria das árvores", null, [], [[inc, 1]], [200, 10, 0]), m("Bosque sagrado", "astromancia", [], [[inc, 1.6]], [200, 10, 5])]],
    ["sericultura", "Sericultura", "extracao", "jazida: seda", [m("Bicho-da-seda", "tecelagem", [[fr, 2]], [[se, 0.6]], [200, 60, 0]), m("Fiação fina", "matematica", [[fr, 2]], [[se, 1]], [200, 80, 5])]],
    ["especiaria", "Plantação de especiarias", "extracao", "jazida: especiarias", [m("Colheita", null, [], [[ep, 0.8]], [250, 0, 0]), m("Secagem e salga", "vela", [[sa, 0.2]], [[ep, 1.3]], [250, 30, 0])]],
    ["corantes", "Coleta de corantes", "extracao", "jazida: tinturas", [m("Múrex e índigo", null, [[sa, 0.2]], [[ti, 0.6]], [150, 40, 0]), m("Cubas", "ceramica", [[sa, 0.2], [ce, 0.3]], [[ti, 1]], [150, 60, 0])]],
    ["fundicao", "Fundição", "oficina", "oficina", [m("Bronze ao cadinho", "bronze", [[co, 2], [es, 0.4]], [[br, 2]], [100, 100, 0]), m("Fole", "metalurgia", [[co, 2], [es, 0.3], [pi, 1]], [[br, 3]], [100, 120, 0])]],
    ["ferraria", "Ferraria", "oficina", "oficina", [m("Pedra e osso", null, [[pe, 2], [ma, 1]], [[fm, 1]], [50, 80, 0]), m("Cobre batido", "cobre", [[co, 1], [ma, 1]], [[fm, 2]], [50, 100, 0]), m("Bronze", "bronze", [[br, 1], [ma, 1]], [[fm, 3]], [50, 120, 0]), m("Ferro", "ferro", [[fe, 1], [pi, 1]], [[fm, 4]], [50, 140, 0])]],
    ["armeiro", "Armeiro", "oficina", "oficina", [m("Lanças de pedra", null, [[pe, 2], [ma, 2]], [[aa, 1]], [50, 80, 0]), m("Lâminas de bronze", "bronze", [[br, 1], [ma, 1]], [[aa, 2]], [50, 120, 0]), m("Lâminas de ferro", "ferro", [[fe, 1], [pi, 0.5], [ma, 1]], [[aa, 3]], [50, 140, 0])]],
    ["marcenaria", "Marcenaria", "oficina", "oficina", [m("Talha", null, [[ma, 3]], [[mo, 1]], [0, 80, 0]), m("Torno e encaixe", "alavanca", [[ma, 3]], [[mo, 2]], [0, 100, 0]), m("Marchetaria", "matematica", [[ma, 3], [jo, 0.1]], [[mo, 2.5]], [0, 110, 10])]],
    ["tecelaria", "Tecelaria", "oficina", "oficina", [m("Fuso de mão", null, [[la, 2]], [[te, 1]], [100, 60, 0]), m("Tear", "tecelagem", [[la, 2]], [[te, 2]], [60, 100, 0]), m("Tecidos tingidos", "moeda", [[la, 2], [ti, 0.2]], [[te, 2.5]], [60, 120, 0])]],
    ["olaria", "Olaria", "oficina", "oficina", [m("Fogueira", null, [[ar, 3], [ma, 1]], [[ce, 2]], [60, 40, 0]), m("Forno", "ceramica", [[ar, 3], [ma, 1]], [[ce, 4]], [40, 80, 0]), m("Torno de oleiro", "matematica", [[ar, 3], [pi, 0.5]], [[ce, 5]], [40, 100, 0])]],
    ["moinho", "Moinho e forno", "oficina", "oficina", [m("Pilão", null, [[gr, 3], [ma, 0.5]], [[pa, 3]], [100, 20, 0]), m("Mó de pedra", "alavanca", [[gr, 3], [ma, 0.3]], [[pa, 4]], [60, 40, 0]), m("Roda d'água", "matematica", [[gr, 3]], [[pa, 4.5]], [40, 50, 0])]],
    ["adega", "Adega e cervejaria", "oficina", "oficina", [m("Cerveja", null, [[gr, 3]], [[vi, 2]], [60, 40, 0]), m("Vinho em ânforas", "ceramica", [[fr, 3], [ce, 0.5]], [[vi, 3]], [60, 60, 0])]],
    ["papelaria", "Papelaria", "oficina", "oficina", [m("Folhas de linho", "escrita", [[li, 2]], [[pp, 1]], [20, 60, 10]), m("Folhas prensadas", "alfabeto", [[li, 2], [ar, 0.2]], [[pp, 2]], [20, 80, 10])]],
    ["ourivesaria", "Ourivesaria", "oficina", "oficina", [m("Ourives", "cobre", [[ou, 1]], [[jo, 1.2]], [0, 60, 5]), m("Lapidação", "moeda", [[ou, 1], [ti, 0.2]], [[jo, 2]], [0, 80, 10])]],
    ["escola", "Escola", "instituicao", "instituição", [m("Casa de escribas", "escrita", [[pp, 1], [ce, 0.5]], [], [0, 10, 40], "instrução +0,02"), m("Escola do alfabeto", "alfabeto", [[pp, 1.5]], [], [0, 10, 60], "instrução +0,04"), m("Academia", "filosofia", [[pp, 2], [inc, 0.2]], [], [0, 20, 100], "instrução +0,07 · lealdade +0,1")]],
    ["templo", "Templo", "instituicao", "instituição", [m("Altar", null, [[inc, 0.3], [ce, 0.5]], [], [20, 0, 20], "Fé +1 · lealdade +0,2"), m("Templo de pedra", "matematica", [[inc, 0.6], [vi, 0.5], [jo, 0.2]], [], [20, 20, 40], "Fé +2 · lealdade +0,4"), m("Oráculo", "astromancia", [[inc, 1]], [], [0, 0, 60], "Fé +2,5 · Lume +0,5/ano")]],
    ["armazem", "Armazém", "instituicao", "instituição", [m("Celeiro", null, [[ma, 0.5]], [], [20, 10, 0], "estoque protegido ×1"), m("Silos selados", "ceramica", [[ce, 0.3]], [], [20, 10, 0], "estoque protegido ×2")]],
    ["mercado", "Mercado", "instituicao", "instituição", [m("Praça", null, [[ma, 0.5]], [], [0, 40, 0], "comércio +150"), m("Caravanas", "cavalo", [[ca, 0.2], [gr, 1]], [], [20, 60, 0], "comércio +400"), m("Casa da moeda", "moeda", [[ou, 0.2]], [], [0, 60, 20], "comércio +500 · cunhagem")]],
    ["porto", "Porto", "instituicao", "costeiro", [m("Cais", null, [[ma, 1]], [], [40, 40, 0], "comércio marítimo +300"), m("Estaleiro", "vela", [[ma, 1], [pi, 0.5]], [], [60, 80, 0], "comércio marítimo +800")]],
    ["estrada", "Estrada", "instituicao", "instituição", [m("Trilha batida", null, [[ma, 0.3]], [], [40, 0, 0], "comércio +100 · estradas ×1,2"), m("Estrada calçada", "estradas", [[pe, 0.5]], [], [40, 10, 0], "comércio +250 · estradas ×1,6")]],
  ] as [string, string, BuildingKind, string, MethodMeta[]][]
).map(([key, name, kind, source, methods], id) => ({ id, key, name, kind, source, methods }));

export const KIND_LABEL: Record<BuildingKind, string> = { extracao: "Extração", oficina: "Oficina", instituicao: "Instituição" };
export const KIND_COLOR: Record<BuildingKind, string> = { extracao: "#7fa35a", oficina: "#c9804a", instituicao: "#5d7fa3" };

/** "20 madeira + 5 ferramentas + 40 de obra" for a cost line (goods, obra, extra Riqueza). */
function costText(c: { goods: readonly { good: GoodId; qty: number }[]; obra: number; riqueza?: number }): string {
  const parts = c.goods.map((x) => `${x.qty} ${GOODS_UI[x.good].name.toLowerCase()}`);
  parts.push(`${c.obra} de obra`);
  if (c.riqueza) parts.push(`${c.riqueza} de Riqueza`);
  return parts.join(" + ");
}
/** Build cost of a building for tooltips/cards: the bare-hands first level (cost1) and the levels after it. */
export function buildCostLabel(b: BuildingDef): string {
  if (!b.cost1) return `por nível: ${costText(b.cost)}`;
  return `1º nível: ${costText(b.cost1)} · depois, por nível: ${costText(b.cost)}`;
}

export function ideaLabel(key: string | null): { name: string; color: string } | null {
  if (!key) return null;
  const d = IDEAS.find((i) => i.key === key);
  if (!d) return { name: key, color: "#9a8a6a" };
  return { name: d.name, color: `#${d.color.toString(16).padStart(6, "0")}` };
}

export function ideaIndex(key: string | null): number {
  if (!key) return -1;
  return IDEAS.findIndex((i) => i.key === key);
}

export const TAX_LEVEL_LABEL: readonly string[] = ["Nenhum", "Leve", "Normal", "Pesado", "Extorsivo"];

/** "1.234" pt-BR, or "1,2" for small numbers. */
export function fmtNum(n: number, digits = 0): string {
  if (!Number.isFinite(n)) return "—";
  return n.toLocaleString("pt-BR", { minimumFractionDigits: digits, maximumFractionDigits: digits });
}
export function fmtMoney(n: number): string {
  const a = Math.abs(n);
  const s = n < 0 ? "−" : "";
  if (a >= 1e6) return `${s}${(a / 1e6).toFixed(1).replace(".", ",")} mi`;
  if (a >= 1e4) return `${s}${Math.round(a / 1e3)}k`;
  return `${s}${fmtNum(a, a < 10 ? 1 : 0)}`;
}
