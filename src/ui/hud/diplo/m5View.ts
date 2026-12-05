/**
 * M5 "Janelas" view state (ui-windows): which M5 window is open (diplomacy card of a realm, research
 * tree) and tolerant readers of the M5 snapshot parts written by other owners (research, ranking,
 * known realms, relations/treaties, budget sectors, unit catalog). The readers accept the shapes of
 * docs/M5-SPEC.md and a few close variants, so the UI keeps working while the sim side lands.
 *
 * Openers for ui-shell: `openDiplomacy(polityId)`, `openResearch()`, `closeM5Windows()`.
 */
import { useSyncExternalStore } from "react";
import type { Bus } from "@/game/core/bus";
import type { Order, PolityId, SimSnapshot } from "@/game/sim/types";
import { IDEAS } from "@/game/sim/ideas/catalog";
import { UNIT_DEFS, UNIT_KINDS } from "@/game/sim/war/units";

// ------------------------------------------------------------------ M5 shapes (as read by the UI)

export type Tier = "red" | "yellow" | "green";
export type TreatyKind = "mapShare" | "openBorders" | "alliance" | "portShare";
export type BudgetSector = "army" | "navy" | "construction" | "education" | "court";

export interface ResearchView {
  current: number;
  progress: number;
  cost: number;
  perMonth: number;
  /** Points banked while nothing is being researched (spent on the next pick). */
  banked?: number;
  known: number[];
  available: number[];
  spreadBonus: Record<number, number>;
  next?: number;
  /** Why an Idea is closed beyond its prerequisites (stage too low, no Lume, realm leans to the Escolas). */
  blocked?: Record<number, "stage" | "lume" | "lean">;
}

export interface RankRow {
  id: PolityId;
  score: number;
  rank: number;
  tier: "gold" | "silver" | "bronze";
  known: boolean;
}

export interface RelationView {
  value: number;
  treaties: TreatyKind[];
  atWar: boolean;
  /** AI willingness hint per treaty (relation + interest − threshold), if the sim sends it. */
  willing?: Partial<Record<TreatyKind, number>>;
  ally?: boolean;
  canEnter?: boolean;
  /** Short pt-BR reasons for the relation ("Vizinhos (−5)"). */
  reasons?: string[];
}

export interface UnitCost {
  kind: string;
  label: string;
  riqueza: number;
  maoDeObra: number;
  goods: { good: number; qty: number }[];
  days: number;
  /** Colono: people taken from the city and food per month until it settles. */
  pop?: number;
  foodPerMonth?: number;
  idea?: number;
  unlocked: boolean;
  blurb: string;
  upkeep?: number;
  minStage?: number;
}

export const TREATY_LABEL: Record<TreatyKind, string> = {
  mapShare: "Compartilhar mapas",
  openBorders: "Fronteiras abertas",
  alliance: "Aliança",
  portShare: "Portos compartilhados",
};

export const TREATY_BLURB: Record<TreatyKind, string> = {
  mapShare: "Os dois povos juntam os mapas: cada um passa a conhecer as terras que o outro já descobriu (na assinatura e de novo uma vez por ano). Vale mais para quem conhece pouco.",
  openBorders: "Exércitos dos dois lados podem cruzar e se abastecer nas cidades.",
  alliance: "Cada um é chamado às guerras do outro, defensivas e ofensivas, e precisa aceitar; recusar custa relação.",
  portShare: "Frotas reparam nos portos do outro (marinha chega na próxima passada).",
};

export const SECTOR_LABEL: Record<BudgetSector, string> = {
  army: "Exército",
  navy: "Marinha",
  construction: "Construção",
  education: "Educação",
  court: "Corte",
};

export const SECTOR_EFFECT: Record<BudgetSector, string> = {
  army: "Soldo e bens das unidades de terra. Corte → barra vermelha (perdas lentas); pouco → amarela; bom → verde, cura feridos.",
  navy: "Manutenção da frota (navios chegam na próxima passada). Mesma regra de cores do exército.",
  construction: "Ritmo das obras em todos os lotes do reino.",
  education: "Instrução das cidades e pontos de pesquisa por mês.",
  court: "Gastos da corte: Autoridade e lealdade dos letrados.",
};

export const UNIT_GLYPH: Record<string, string> = {
  falange: "M-7 8 L-7 -4 L-3 -8 L-3 8 M-1 8 L-1 -4 L3 -8 L3 8 M5 8 L5 -4 L8 -7",
  carroDeGuerra: "M-8 2 L4 2 L6 -3 M-5 6 a3 3 0 1 0 0.1 0 M3 6 a3 3 0 1 0 0.1 0 M6 -3 L9 -6",
  cavalariaPesada: "M-7 6 L-5 -1 L2 -2 L5 -7 L7 -5 L5 0 L6 6 M-2 -2 L-2 -8 L1 -8",
  arqueirosCompostos: "M-5 -8 C1 -6 -1 -2 3 0 C-1 2 1 6 -5 8 M-5 -8 L-5 8 M-7 0 L7 0",
  arqueirosMontados: "M-7 7 L-5 1 L2 0 L5 -4 L7 -3 L5 2 L6 7 M-4 -8 C0 -6 0 -2 -4 0",
  guerreiros: "M-7 8 L3 -6 M1 -8 L5 -4 M2 8 C6 4 8 0 6 -3 C4 0 2 1 0 1 M-3 8 L1 8",
  lanceiros: "M-6 8 L6 -8 M3 -8 L6 -8 L6 -5 M-2 8 L2 8",
  arqueiros: "M-5 -8 C3 -4 3 4 -5 8 M-5 -8 L-5 8 M-7 0 L7 0 M4 -2 L7 0 L4 2",
  cavaleiros: "M-7 6 L-5 -1 L2 -2 L5 -7 L7 -5 L5 0 L6 6 M-5 -1 L-7 -4",
  explorador: "M0 -8 L2 -2 L8 0 L2 2 L0 8 L-2 2 L-8 0 L-2 -2 Z",
  colono: "M-9 4 L5 4 L7 -2 L-7 -2 Z M-5 -2 C-4 -7 3 -7 4 -2 M-5 7 a2 2 0 1 0 0.1 0 M3 7 a2 2 0 1 0 0.1 0",
};
export const UNIT_DEFAULT_GLYPH = "M-6 -6 L6 -6 L6 6 L-6 6 Z";

// ------------------------------------------------------------------ tolerant readers

type Loose = Record<string, unknown>;
const obj = (v: unknown): Loose | null => (v && typeof v === "object" ? (v as Loose) : null);
const num = (v: unknown, d = 0): number => (typeof v === "number" && Number.isFinite(v) ? v : d);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

function readResearch(s: Loose): ResearchView | null {
  const r = obj(obj(s.ideas)?.research) ?? obj(s.research) ?? obj(obj(s.realm)?.research);
  if (!r) return null;
  const sb: Record<number, number> = {};
  const rawSb = r.spreadBonus;
  if (Array.isArray(rawSb)) rawSb.forEach((v, i) => typeof v === "number" && v > 0 && (sb[i] = v));
  else if (obj(rawSb)) for (const [k, v] of Object.entries(rawSb as Loose)) if (typeof v === "number") sb[Number(k)] = v;
  return {
    current: num(r.current, -1),
    progress: num(r.progress),
    cost: Math.max(1, num(r.cost, 1)),
    perMonth: num(r.perMonth),
    banked: num(r.banked),
    blocked: obj(r.blocked)
      ? Object.fromEntries(Object.entries(r.blocked as Loose).filter(([, v]) => v === "stage" || v === "lume" || v === "lean")) as Record<number, "stage" | "lume" | "lean">
      : undefined,
    known: arr(r.known).filter((x): x is number => typeof x === "number"),
    available: arr(r.available).filter((x): x is number => typeof x === "number"),
    spreadBonus: sb,
    next: typeof r.next === "number" && r.next >= 0 ? r.next : undefined,
  };
}

function readRanking(s: Loose): RankRow[] {
  return arr(s.ranking)
    .map((x) => obj(x))
    .filter((x): x is Loose => !!x)
    .map((x) => {
      const rank = num(x.rank, 999);
      const t = x.tier;
      return {
        id: num(x.id ?? x.polityId),
        score: num(x.score),
        rank,
        tier: t === "gold" || t === "silver" || t === "bronze" ? t : rank <= 10 ? "gold" : rank <= 32 ? "silver" : "bronze",
        known: x.known !== false,
      };
    });
}

const TREATIES: TreatyKind[] = ["mapShare", "openBorders", "alliance", "portShare"];
const isTreaty = (v: unknown): v is TreatyKind => typeof v === "string" && (TREATIES as string[]).includes(v);

/** Relations of the player with every realm: s.diplomacy.relations / s.relations (record or list). */
function readRelations(s: Loose, me: PolityId): Map<PolityId, RelationView> {
  const out = new Map<PolityId, RelationView>();
  const dv = obj(s.diplo);
  if (dv && Array.isArray(dv.realms)) {
    for (const x of dv.realms) {
      const o = obj(x);
      if (!o) continue;
      out.set(num(o.id), {
        value: num(o.rel),
        treaties: arr(o.treaties).filter(isTreaty),
        atWar: o.atWar === true,
        willing: (obj(o.margin) ?? undefined) as RelationView["willing"],
        ally: o.ally === true,
        canEnter: o.canEnter !== false,
        reasons: arr(o.reasons).map(String),
      });
    }
    return out;
  }
  const d = obj(s.diplomacy) ?? s;
  const get = (id: PolityId) => {
    let r = out.get(id);
    if (!r) out.set(id, (r = { value: 0, treaties: [], atWar: false }));
    return r;
  };
  const rel = d.relations ?? s.relations;
  if (Array.isArray(rel)) {
    for (const x of rel) {
      const o = obj(x);
      if (!o) continue;
      const a = num(o.a ?? o.from, me);
      const b = num(o.b ?? o.id ?? o.polityId ?? o.with ?? o.targetId);
      const other = a === me ? b : b === me ? a : b;
      if (!other || other === me) continue;
      const r = get(other);
      r.value = num(o.value ?? o.relation ?? o.score);
      if (Array.isArray(o.treaties)) r.treaties = o.treaties.filter(isTreaty);
      if (obj(o.willing)) r.willing = o.willing as RelationView["willing"];
      if (o.atWar === true) r.atWar = true;
    }
  } else if (obj(rel)) {
    for (const [k, v] of Object.entries(rel as Loose)) {
      const o = obj(v);
      const r = get(Number(k));
      r.value = typeof v === "number" ? v : num(o?.value ?? o?.relation);
      if (o && Array.isArray(o.treaties)) r.treaties = o.treaties.filter(isTreaty);
      if (o && obj(o.willing)) r.willing = o.willing as RelationView["willing"];
    }
  }
  for (const x of arr(d.treaties ?? s.diploTreaties)) {
    const o = obj(x);
    if (!o) continue;
    const kind = o.treaty ?? o.kind;
    if (!isTreaty(kind)) continue;
    const a = num(o.a ?? o.from, me);
    const b = num(o.b ?? o.targetId ?? o.with ?? o.polityId);
    const other = a === me ? b : b === me ? a : 0;
    if (!other) continue;
    const r = get(other);
    if (!r.treaties.includes(kind)) r.treaties.push(kind);
  }
  return out;
}

/** The sim's unit table; `known` = Ideas of the realm (a unit listed in some Idea's `unlocks` needs it). */
export function unitCatalogFromDefs(known: number[] | null): UnitCost[] {
  const unlockIdea = new Map<string, number>();
  for (const d of IDEAS) for (const u of d.unlocks ?? []) if (!unlockIdea.has(u.kind)) unlockIdea.set(u.kind, d.index);
  const knownSet = new Set(known ?? []);
  return UNIT_KINDS.map((k) => {
    const d = UNIT_DEFS[k];
    const idea = unlockIdea.get(k);
    return {
      kind: k,
      label: d.label,
      riqueza: d.riqueza,
      maoDeObra: d.mao,
      goods: [],
      days: d.days,
      pop: d.popCost > 0 ? d.popCost : undefined,
      foodPerMonth: d.popCost > 0 ? d.foodMonth : undefined,
      upkeep: d.upkeepMonth,
      minStage: d.minStage,
      idea,
      unlocked: idea === undefined || !known || knownSet.has(idea),
      blurb: d.blurb,
    };
  });
}

function readUnitCatalog(s: Loose): UnitCost[] | null {
  const raw = arr(s.unitCatalog ?? obj(s.realm)?.unitCatalog ?? obj(s.units)?.catalog);
  if (!raw.length) return null;
  return raw
    .map((x) => obj(x))
    .filter((x): x is Loose => !!x)
    .map((o) => {
      const kind = String(o.kind ?? "");
      const fb = unitCatalogFromDefs(null).find((u) => u.kind === kind);
      return {
        kind,
        label: String(o.label ?? o.name ?? fb?.label ?? kind),
        riqueza: num(o.riqueza ?? obj(o.cost)?.riqueza, fb?.riqueza ?? 0),
        maoDeObra: num(o.maoDeObra ?? obj(o.cost)?.maoDeObra, fb?.maoDeObra ?? 0),
        goods: arr(o.goods ?? obj(o.cost)?.goods)
          .map((g) => obj(g))
          .filter((g): g is Loose => !!g)
          .map((g) => ({ good: num(g.good), qty: num(g.qty) })),
        days: num(o.days ?? o.buildDays, fb?.days ?? 30),
        pop: typeof o.pop === "number" ? o.pop : fb?.pop,
        foodPerMonth: typeof o.foodPerMonth === "number" ? o.foodPerMonth : fb?.foodPerMonth,
        idea: typeof o.idea === "number" ? o.idea : undefined,
        unlocked: o.unlocked !== false,
        blurb: String(o.blurb ?? fb?.blurb ?? ""),
      };
    });
}

// ------------------------------------------------------------------ store

export class M5Store {
  /** Window state. */
  diploId: PolityId = 0;
  researchOpen = false;
  /** Data. */
  research: ResearchView | null = null;
  ranking: RankRow[] = [];
  myRank = 0;
  known: Set<PolityId> | null = null;
  relations = new Map<PolityId, RelationView>();
  sectors: Partial<Record<BudgetSector, number>> | null = null;
  units: UnitCost[] | null = null;
  /** City → queued unit builds, if the sim sends them ({ kind, progress }). */
  queues = new Map<number, { kind: string; progress: number; daysLeft?: number }[]>();
  player: PolityId = 0;
  private version = 0;
  private fns = new Set<() => void>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private off: () => void;

  constructor(readonly bus: Bus) {
    this.off = bus.on("simSnapshot", (s) => this.ingest(s));
    if (typeof window !== "undefined" && new URLSearchParams(window.location.search).has("m5fake")) this.fake = true;
  }
  /** `?m5fake=1`: sample research / relations for screenshots before the sim side lands. */
  private fake = false;

  private fakeFill(me: PolityId, others: PolityId[]): void {
    if (!this.research) this.research = { current: 7, progress: 38, cost: 120, perMonth: 6.5, known: [0, 1, 2, 3, 6], available: [4, 7, 11, 15, 22, 24, 26], spreadBonus: { 7: 0.5, 11: 0.25 } };
    if (!this.relations.size)
      others.slice(0, 8).forEach((id, i) => this.relations.set(id, { value: [62, -35, 12, 80, -70, 5, 30, -10][i], treaties: i === 0 ? ["mapShare", "openBorders"] : i === 3 ? ["alliance"] : [], atWar: false, willing: { mapShare: 10 - i * 6, openBorders: -12 + i, alliance: -30 + i * 5 } }));
    if (!this.ranking.length) this.ranking = [me, ...others].slice(0, 40).map((id, i) => ({ id, score: 1000 - i * 20, rank: i + 1, tier: i < 10 ? "gold" : i < 32 ? "silver" : "bronze", known: i % 5 !== 4 }));
    if (!this.known) this.known = new Set(others.filter((_, i) => i % 5 !== 4));
  }

  private ingest(snap: SimSnapshot): void {
    const s = snap as unknown as Loose;
    const dy = obj(s.dynasty);
    if (dy) this.player = dy.status === "ruling" ? num(dy.polityId) : 0;
    const me = this.player;
    const r = readResearch(s);
    if (r || s.research === null) this.research = r;
    if (Array.isArray(s.ranking)) this.ranking = readRanking(s);
    if (typeof s.myRank === "number") this.myRank = s.myRank;
    if (Array.isArray(s.known)) this.known = new Set(s.known as number[]);
    if (s.diplo !== undefined || s.diplomacy !== undefined || s.relations !== undefined) this.relations = readRelations(s, me);
    const dv = obj(s.diplo);
    if (dv) {
      this.allyIds = arr(dv.allies).map((x) => num(x));
      this.envoy = (obj(dv.envoy) as M5Store["envoy"]) ?? null;
    } else if (s.diplo === null) this.allyIds = null;
    const econ = obj(s.economy);
    const sec = obj(obj(econ?.budget)?.sectors) ?? obj(econ?.sectors);
    if (sec) this.sectors = readSectors(sec);
    const cat = readUnitCatalog(s);
    if (cat) this.units = cat;
    if (this.fake && me) this.fakeFill(me, arr(s.polities).map((p) => num(obj(p)?.id)).filter((id) => id && id !== me));
    const sup = obj(s.unitSupply);
    if (sup) this.supply = { used: num(sup.used), limit: num(sup.limit) };
    if (Array.isArray(s.unitBuilds)) {
      this.queues.clear();
      const day = num(s.day);
      for (const b of s.unitBuilds) {
        const o = obj(b);
        if (!o) continue;
        const sid = num(o.settlementId);
        const span = Math.max(1, num(o.doneDay) - num(o.startDay));
        const list = this.queues.get(sid) ?? [];
        list.push({ kind: String(o.kind), progress: Math.max(0, Math.min(1, (day - num(o.startDay)) / span)), daysLeft: Math.max(0, Math.ceil(num(o.doneDay) - day)) });
        this.queues.set(sid, list);
      }
    }
    const q = s.unitQueues ?? obj(s.realm)?.unitQueues;
    if (q && typeof q === "object") {
      this.queues.clear();
      for (const [k, v] of Object.entries(q as Loose)) this.queues.set(Number(k), arr(v).map((x) => ({ kind: String(obj(x)?.kind ?? obj(x)?.unitKind ?? ""), progress: num(obj(x)?.progress) })));
    }
    this.schedule();
  }

  // ---- reads
  knows(id: PolityId): boolean {
    if (id === this.player) return true;
    return this.known ? this.known.has(id) : true;
  }
  relation(id: PolityId): RelationView {
    return this.relations.get(id) ?? { value: 0, treaties: [], atWar: false };
  }
  rankOf(id: PolityId): RankRow | undefined {
    return this.ranking.find((r) => r.id === id);
  }
  unitCatalog(): UnitCost[] {
    return this.units ?? unitCatalogFromDefs(this.research?.known ?? null);
  }
  get catalogIsEstimate(): boolean {
    return false;
  }
  /** The player's allies (diplo.allies) — falls back to alliance treaties. */
  allies(): PolityId[] {
    if (this.allyIds) return this.allyIds;
    return [...this.relations.entries()].filter(([, r]) => r.ally || r.treaties.includes("alliance")).map(([k]) => k);
  }
  allyIds: PolityId[] | null = null;
  /** Military units of the realm vs what its towns sustain (SimSnapshot.unitSupply). */
  supply: { used: number; limit: number } | null = null;
  envoy: { targetId: PolityId; untilDay: number } | null = null;

  // ---- window state
  openDiplomacy(id: PolityId): void {
    if (!id || id === this.player) return;
    if (this.diploId !== id) this.bus.emit("sfx", { name: "open" });
    this.diploId = id;
    this.bump();
  }
  openResearch(on = true): void {
    if (on === this.researchOpen) return;
    this.researchOpen = on;
    this.bus.emit("sfx", { name: on ? "open" : "close" });
    this.bump();
  }
  closeDiplomacy(): void {
    if (!this.diploId) return;
    this.diploId = 0;
    this.bus.emit("sfx", { name: "close" });
    this.bump();
  }
  /** Esc: research tree, then the diplomacy card. */
  escape(): boolean {
    if (this.researchOpen) this.openResearch(false);
    else if (this.diploId) this.closeDiplomacy();
    else return false;
    return true;
  }

  /** M5 orders are typed by the sim owners; the UI sends them loosely (the sim validates). */
  static order(o: Record<string, unknown>): Order {
    return o as unknown as Order;
  }

  // ---- subscription
  private schedule(): void {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.bump();
    }, 250);
  }
  bump(): void {
    this.version++;
    for (const f of this.fns) f();
  }
  subscribe = (fn: () => void): (() => void) => {
    this.fns.add(fn);
    return () => this.fns.delete(fn);
  };
  getVersion = (): number => this.version;
  dispose(): void {
    this.off();
  }
}

function readSectors(sec: Loose): Partial<Record<BudgetSector, number>> {
  const out: Partial<Record<BudgetSector, number>> = {};
  if (Array.isArray(sec)) {
    for (const x of sec) {
      const o = obj(x);
      if (o && typeof o.sector === "string") out[o.sector as BudgetSector] = num(o.level, 0.6);
    }
    return out;
  }
  for (const k of Object.keys(SECTOR_LABEL) as BudgetSector[]) {
    const v = sec[k];
    if (typeof v === "number") out[k] = v > 1 ? v / 100 : v;
    else if (obj(v)) out[k] = num(obj(v)!.level, 0.6);
  }
  return out;
}

const stores = new WeakMap<Bus, M5Store>();
let current: M5Store | null = null;

export function attachM5(bus: Bus): M5Store {
  let s = stores.get(bus);
  if (!s) {
    s = new M5Store(bus);
    stores.set(bus, s);
  }
  current = s;
  return s;
}

export function useM5(store: M5Store): number {
  return useSyncExternalStore(store.subscribe, store.getVersion, store.getVersion);
}

/** Open the diplomacy card of a realm (ui-shell: ranking rows, realm card, map clicks). */
export function openDiplomacy(polityId: PolityId, bus?: Bus): void {
  (bus ? attachM5(bus) : current)?.openDiplomacy(polityId);
}

/** Open (or toggle with `on`) the research tree. */
export function openResearch(on = true, bus?: Bus): void {
  (bus ? attachM5(bus) : current)?.openResearch(on);
}

export function closeM5Windows(): void {
  current?.closeDiplomacy();
  current?.openResearch(false);
}
