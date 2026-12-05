/**
 * GDD §6f "Revolta": shared types of the per-city revolt %, its breakdown by cause, the risings
 * (levantes) and the administration hooks (Orçamento da Corte, Casa do Governador, guarnição, Rotas da
 * Coroa). The equation itself lives in SocietyEngine.revoltTerms (society/engine.ts). Pure types and
 * constants: no DOM, no three.js.
 *
 * Revolt % = 100 − loyalty. Loyalty relaxes every month toward LOYALTY_EQ_BASE + LOYALTY_EQ_GAIN ×
 * (d − 1.5), d = Σ terms below; one-off pushes (standard of living, taxes, faith, events…) add to the
 * loyalty directly and are worth push / LOYALTY_RATE points at steady state.
 */
import type { PolityId, SettlementId } from "../types";

/** Equation terms, in loyalty-equation units (× LOYALTY_EQ_GAIN = loyalty points). Order = UI order. */
export const REVOLT_TERM = {
  distance: 0,
  court: 1,
  governor: 2,
  culture: 3,
  legitimacy: 4,
  overext: 5,
  frag: 6,
  link: 7,
  war: 8,
  garrison: 9,
  relief: 10,
} as const;
export const REVOLT_TERMS = 11;
export type RevoltTermKey = keyof typeof REVOLT_TERM;

/** Pushes recorded per town (see Settlement.push). */
export const PUSH = { sol: 0, tax: 1, other: 2 } as const;
export type PushCause = "sol" | "tax" | "other";

/** Flags of SimSnapshot.cityRevolt (per town). */
export const REVOLT_FLAG = {
  /** Yellow plate icon: revolt ≥ REVOLT_RISK. */
  risk: 1,
  /** Red plate icon: revolt ≥ REVOLT_CRIT (critical months counting toward the rising). */
  imminent: 2,
  /** The town rose (or joined a rising) and its war of independence is still on. */
  risen: 4,
  /** Calm after a crushed rising (calmUntil). */
  calm: 8,
  /** An own host stands in the town (garrison). */
  garrison: 16,
  /** Alívio de imposto on. */
  relief: 32,
  /** Seat of a Casa do Governador. */
  governor: 64,
  /** Capital (loyalty pinned: never rises). */
  capital: 128,
} as const;

/**
 * Per-town revolt layer of the snapshot (GDD §6f plate icons and the "Revolta" map mode). Parallel
 * arrays over every settled town (no band camps), ascending id. Sent when it changed (monthly pass,
 * a rising, a relief order), structured-cloned (never pooled / transferred).
 */
export interface CityRevoltBlock {
  rev: number;
  ids: Int32Array;
  /** 0..100. */
  revolt: Uint8Array;
  /** REVOLT_FLAG bits. */
  flags: Uint8Array;
  /** Critical months so far (0..255), for "levante em ~N meses". */
  months: Uint8Array;
  /**
   * The two biggest causes raising each town's revolt (plate tooltip): 2 bytes per town, REVOLT_TOP
   * codes, 255 = none. Filled by the monthly pass (empty right after loading a save).
   */
  top?: Uint8Array;
}

/** CityRevoltBlock.top codes → factor key (the 11 equation terms, then the three pushes). */
export const REVOLT_TOP: readonly RevoltFactor["key"][] = [
  "distance",
  "court",
  "governor",
  "culture",
  "legitimacy",
  "overext",
  "frag",
  "link",
  "war",
  "garrison",
  "relief",
  "sol",
  "tax",
  "other",
];

/** One line of the revolt tooltip. `pts` = revolt points (positive = more revolt). */
export interface RevoltFactor {
  key: RevoltTermKey | "base" | "sol" | "tax" | "other";
  label: string;
  pts: number;
  /** pt-BR detail ("a 14 dias da capital; alcance 10 dias"). */
  note?: string;
}

/** Query {kind:"revolt", settlementId} → the open city's revolt and every cause with its weight. */
export interface RevoltView {
  settlementId: SettlementId;
  polityId: PolityId;
  name: string;
  /** Current revolt % (0..100) and where it is heading (equilibrium of the equation + pushes). */
  revolt: number;
  target: number;
  tier: "calm" | "risk" | "imminent" | "risen";
  /** Months critical so far / months until it rises (RISE_MONTHS). */
  months: number;
  riseMonths: number;
  isCapital: boolean;
  factors: RevoltFactor[];
  /** Travel days to the capital, to the nearest Casa do Governador (−1 = none in reach), crown reach. */
  days: number;
  govDays: number;
  govName: string;
  reachDays: number;
  /** Orçamento da Corte reach multiplier (0.7..1.3). */
  courtMul: number;
  garrisonMen: number;
  relief: boolean;
  /** Day the post-rising calm ends (0 = not calm). */
  calmUntil: number;
  /** Rising the town is part of (0 = none) and its rebel realm. */
  risingId: number;
  rebelId: PolityId;
}

/** A rising (levante): who rose, who joined and why; resolved by the war of independence. */
export interface RisingRec {
  id: number;
  rebel: PolityId;
  parent: PolityId;
  day: number;
  /** The town that rose first (the rebels' capital). */
  origin: SettlementId;
  /** Every town that rose or joined (ascending join order). */
  towns: SettlementId[];
  /** Why each joiner joined (pt-BR), parallel to towns (origin: its own causes). */
  why: string[];
  /** Rebel host size and, flattened, [town, men drawn, town, men drawn…]. */
  men: number;
  draws: number[];
  /** 0 waiting for its war, 1 at war, 2 won (independent), 3 crushed. */
  state: 0 | 1 | 2 | 3;
  warId: number;
}

/** Administration / war inputs of the equation, installed by the Simulation and the war module. */
export interface RevoltHooks {
  /** Orçamento da Corte level 0..1 (BUDGET_DEFAULT 0.6 = reach × 1). */
  courtLevel?(polity: PolityId): number;
  /** The town has a finished Casa do Governador. */
  governorSeat?(id: SettlementId): boolean;
  /** An active Rota da Coroa links the town's Feira to the capital's. */
  routeLinked?(id: SettlementId): boolean;
  /** Men of the polity's own soldier hosts standing in the town (no route, no battle, ≤ GARRISON_KM). */
  garrison?(polity: PolityId, lon: number, lat: number): number;
}

export const REVOLT_LABEL: Record<RevoltFactor["key"], string> = {
  base: "Base do reino",
  distance: "Distância à capital",
  court: "Orçamento da Corte",
  governor: "Casa do Governador",
  culture: "Cultura diferente",
  legitimacy: "Legitimidade da coroa",
  overext: "Reino grande demais",
  frag: "Costa recortada, ilhas e serras",
  link: "Ligação por rio, Veio ou Rota da Coroa",
  war: "Guerra",
  garrison: "Guarnição",
  relief: "Alívio de imposto",
  sol: "Padrão de vida e instituições",
  tax: "Impostos",
  other: "Fé, eventos e cercos",
};
