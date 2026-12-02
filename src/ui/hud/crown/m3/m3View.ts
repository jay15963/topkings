/**
 * M3 "Profundidade" view model (ui-audio). Reads the M3 snapshot fields other agents add — Ideias,
 * Fé, eras, diplomacy proposals, civil war, colonial independence, army supply — loosely (every field
 * optional, unknown shapes ignored), so the HUD compiles and runs before and after they land.
 * `?m3fake=1` feeds a small staged stand-in (dev only, view code: not simulation).
 *
 * Expected snapshot fields (integration note): `m3?: M3Snapshot` on SimSnapshot, or the same keys at the
 * top level (`ideas`, `faith`, `era`, `proposals`, `civilWar`, `independence`, `supply`).
 */
import { useSyncExternalStore } from "react";
import type { Bus } from "@/game/core/bus";
import type { SimSnapshot } from "@/game/sim/types";
import { IDEAS } from "@/game/sim/ideas/catalog";

export type EraKind = "saaraVerde" | "minguante" | "elipse" | "seculoCalado";

export interface IdeaView {
  id: string;
  name: string;
  /** Front: "escolas" | "engenho" | "maos" (Escolas × Engenho × Mãos Nuas). */
  front: string;
  /** 0..1 progress toward adoption; 1 = adopted. */
  progress: number;
  adopted: boolean;
  effect?: string;
}

export interface FaithView {
  /** Pantheon / Nume name the realm follows. */
  pantheon: string;
  /** 0..1 fervour. */
  fervour: number;
  /** "unida" | "cisma" | "sincretica" | "apagada". */
  state?: string;
  numes?: string[];
}

export interface EraView {
  kind: EraKind;
  /** Day the era started; ends at endDay (0 = open). */
  startDay: number;
  endDay?: number;
}

export type ProposalKind = "marriage" | "personalUnion" | "federation";
export interface ProposalView {
  id: number;
  kind: ProposalKind;
  fromName: string;
  /** Short pt-BR terms line from the sim ("Aela, filha do rei, para o seu herdeiro"). */
  terms?: string;
  expiresDay: number;
}

export interface CivilWarView {
  id: number;
  pretender: string;
  /** Share of the realm behind the pretender, 0..1. */
  support: number;
  expiresDay: number;
}

export interface IndependenceView {
  id: number;
  colony: string;
  day: number;
}

export interface SupplyView {
  armyId: number;
  /** 0..1 supply level at the host's cell. */
  supply: number;
  /** Men lost per month to attrition. */
  attrition: number;
  /** "verão" | "outono" | "inverno" | "primavera" | "chuvas" | "seca". */
  season?: string;
}

export interface M3Snapshot {
  ideas?: IdeaView[];
  faith?: FaithView | null;
  era?: EraView | null;
  proposals?: ProposalView[];
  civilWar?: CivilWarView | null;
  independence?: IndependenceView[];
  supply?: SupplyView[];
  /** Real sim pantheons (see readM3). */
  pantheons?: PantheonLite[];
}

export const ERA_TEXT: Record<
  EraKind,
  { title: string; line: string; tone: string }
> = {
  saaraVerde: {
    title: "Saara Verde",
    line: "As chuvas voltam ao grande deserto; rios e lagos renascem.",
    tone: "#5fa86a",
  },
  minguante: {
    title: "O Minguante",
    line: "As Nascentes enfraquecem; o Lume escorre devagar do mundo.",
    tone: "#8c7bc4",
  },
  elipse: {
    title: "A Elipse",
    line: "O sol se apaga ao meio-dia; os Numes falam mais alto.",
    tone: "#d9a441",
  },
  seculoCalado: {
    title: "O Século Calado",
    line: "Cem anos de pouca voz: os Veios silenciam, as crônicas rareiam.",
    tone: "#6f8aa8",
  },
};

export const FRONT_TEXT: Record<string, string> = {
  comuns: "Ideias",
  escolas: "Escolas",
  engenho: "Engenho",
  maos: "Mãos Nuas",
};

export const PROPOSAL_TEXT: Record<
  ProposalKind,
  { title: string; ribbon: string }
> = {
  marriage: { title: "Proposta de casamento", ribbon: "Aliança de sangue" },
  personalUnion: { title: "União pessoal", ribbon: "Duas coroas, uma cabeça" },
  federation: { title: "Federação", ribbon: "Pacto entre povos" },
};

function fakeRequested(): boolean {
  if (typeof window === "undefined" || process.env.NODE_ENV === "production") return false;
  const v = new URLSearchParams(window.location.search).get("m3fake");
  return v !== null && v !== "0";
}

function fake(day: number): M3Snapshot {
  return {
    ideas: [
      {
        id: "escrita",
        name: "Escrita em tabuinhas",
        front: "escolas",
        progress: 1,
        adopted: true,
        effect: "+10% Autoridade",
      },
      {
        id: "astros",
        name: "Mapa dos astros",
        front: "escolas",
        progress: 0.55,
        adopted: false,
        effect: "Mar aberto",
      },
      {
        id: "bronze",
        name: "Fundição de bronze",
        front: "engenho",
        progress: 1,
        adopted: true,
        effect: "+15% força",
      },
      {
        id: "rodas",
        name: "Rodas raiadas",
        front: "engenho",
        progress: 0.3,
        adopted: false,
        effect: "Marcha +2 km/dia",
      },
      {
        id: "jejum",
        name: "Jejum das Nascentes",
        front: "maos",
        progress: 0.8,
        adopted: false,
        effect: "Prodígios −20% Lume",
      },
    ],
    faith: {
      pantheon: "Panteão das Águas Altas",
      fervour: 0.62,
      state: "sincretica",
      numes: ["Nume do Vau", "Nume das Cinzas"],
    },
    era: { kind: "saaraVerde", startDay: day - 40, endDay: 0 },
    proposals: [
      {
        id: 1,
        kind: "marriage",
        fromName: "Reino de Ossaru",
        terms: "Uma filha da casa para o seu herdeiro",
        expiresDay: day + 60,
      },
    ],
    civilWar: null,
    independence: [],
    supply: [],
  };
}

const ERA_OF_KEY: Record<string, EraKind | undefined> = {
  auge: "saaraVerde",
  minguante: "minguante",
  elipse: "elipse",
  seculoCalado: "seculoCalado",
};

/** Real sim pantheons (sim-faith), kept across snapshots (`faith` is sent only when it changed). */
export interface PantheonLite {
  id: number;
  name: string;
  rootCulture: number;
  foundingCulture: number;
  numeIds: number[];
  parentId: number;
  merged: number[];
  state: string;
  cells: number;
}

/** Pick the M3 fields off a snapshot (nested `m3` first, then top level; real sim shapes adapted). */
export function readM3(s: SimSnapshot, prev: M3Snapshot): M3Snapshot | null {
  const any = s as unknown as Record<string, unknown> & {
    m3?: M3Snapshot | null;
  };
  if (any.m3) return any.m3;
  const out: M3Snapshot = { ...prev, independence: undefined };
  let hit = false;
  for (const k of [
    "ideas",
    "proposals",
    "civilWar",
    "independence",
    "supply",
  ] as const) {
    if (any[k] !== undefined) {
      (out as Record<string, unknown>)[k] = any[k];
      hit = true;
    }
  }
  // sim-ideas IdeasSnapshot { realm: { adopted, held, maosNuas, effects } } -> IdeaView[].
  const ideasRaw = any.ideas as
    | { realm?: { adopted: number; held: number; maosNuas: number } | null }
    | IdeaView[]
    | null
    | undefined;
  if (ideasRaw && !Array.isArray(ideasRaw)) {
    const r = ideasRaw.realm;
    out.ideas = r
      ? IDEAS.filter((d) => r.held & (1 << d.index)).map((d) => {
          const adopted = (r.adopted & (1 << d.index)) !== 0;
          const front =
            d.kind === "escola" ? "escolas" : d.kind === "engenho" ? (r.maosNuas > 0 ? "maos" : "engenho") : "comuns";
          return { id: d.key, name: d.name, front, progress: adopted ? 1 : 0.5, adopted };
        })
      : [];
  }
  // sim-eras EraView { key, label, eclipse, ... }.
  const era = any.era as { key?: string; kind?: EraKind } | undefined;
  if (era) {
    hit = true;
    const kind = era.kind ?? ERA_OF_KEY[era.key ?? ""];
    out.era = kind
      ? { kind, startDay: prev.era?.kind === kind ? prev.era.startDay : s.day }
      : null;
  }
  // sim-faith FaithSnapshot { pantheons } (null = unchanged): keep the list.
  const faith = any.faith as
    { pantheons?: PantheonLite[]; pantheon?: string } | null | undefined;
  if (faith && Array.isArray(faith.pantheons)) {
    hit = true;
    out.pantheons = faith.pantheons;
  } else if (faith && typeof faith.pantheon === "string") {
    hit = true;
    out.faith = faith as unknown as FaithView;
  }
  return hit ? out : null;
}

export class M3Store {
  data: M3Snapshot = {};
  day = 0;
  /** Proposal / civil-war ids the player answered (hidden until the sim drops them). */
  readonly answered = new Set<string>();
  private version = 0;
  private listeners = new Set<() => void>();
  private last = 0;
  private readonly useFake = fakeRequested();

  constructor(bus: Bus) {
    bus.on("simSnapshot", (s) => {
      this.day = s.day;
      const next = this.useFake ? fake(s.day) : readM3(s, this.data);
      if (!next) return;
      const now = typeof performance !== "undefined" ? performance.now() : 0;
      // Notify at ≤ 4 Hz (snapshots may arrive every frame).
      const eraChanged = next.era?.kind !== this.data.era?.kind;
      this.data =
        this.useFake && this.data.era
          ? {
              ...next,
              era: this.data.era,
              proposals: this.data.proposals ?? next.proposals,
            }
          : next;
      if (eraChanged || now - this.last > 250) {
        this.last = now;
        this.bump();
      }
    });
  }

  /** Fé of a realm: the explicit view, else the live pantheon founded by its culture (largest first). */
  faithOf(cultureId: number): FaithView | null {
    if (this.data.faith) return this.data.faith;
    const list = (this.data.pantheons ?? []).filter(
      (p) =>
        p.state !== "apagado" &&
        (p.foundingCulture === cultureId || p.rootCulture === cultureId),
    );
    if (!list.length) return null;
    const best = list.reduce((a, b) => (b.cells > a.cells ? b : a));
    const all =
      (this.data.pantheons ?? []).reduce((n, p) => n + p.cells, 0) || 1;
    const state = best.parentId
      ? "cisma"
      : best.merged.length
        ? "sincretica"
        : "unida";
    return {
      pantheon: best.name,
      fervour: Math.min(1, (best.cells / all) * 4),
      state,
    };
  }

  supplyOf(armyId: number): SupplyView | undefined {
    return this.data.supply?.find((x) => x.armyId === armyId);
  }

  answer(key: string): void {
    this.answered.add(key);
    if (this.useFake && key.startsWith("p"))
      this.data = { ...this.data, proposals: [] };
    this.bump();
  }

  bump(): void {
    this.version++;
    for (const l of this.listeners) l();
  }
  subscribe = (l: () => void): (() => void) => {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  };
  getVersion = (): number => this.version;
}

const stores = new WeakMap<Bus, M3Store>();
export function attachM3(bus: Bus): M3Store {
  let s = stores.get(bus);
  if (!s) {
    s = new M3Store(bus);
    stores.set(bus, s);
  }
  return s;
}

export function useM3(store: M3Store): number {
  return useSyncExternalStore(
    store.subscribe,
    store.getVersion,
    store.getVersion,
  );
}
