/**
 * M5 "Pesquisa" (GDD §6c): pure helpers of the research tree over the Ideas. Owned by sim-research.
 * Safe to import from the UI (no window / three.js): costs, unit unlocks, the research order shape.
 *
 * - Every Idea is a node; its `needs` are the prerequisites. A realm researches any Idea whose needs it
 *   knows (+ its stage, Lume for the Escolas, a lean not too Escolas-bound for the Engenho).
 * - Points per month = (stage base + √letrados / 16) × (1 + 1.5 × Instrução) × education budget.
 * - The diffusion fronts only give a bonus on that Idea: up to +75% points while it arrives from neighbours.
 */
import type { PolityStage } from "../types";
import { IDEAS, type IdeaDef } from "./catalog";

/** Player / AI order: research `idea` now (`queue: true` → as the next one; idea −1 + queue clears it). */
export type ResearchOrder = { kind: "research"; polityId: number; idea: number; queue?: boolean };
export const RESEARCH_ORDER_KINDS = ["research"] as const;
export function isResearchOrder(o: { kind: string }): o is ResearchOrder {
  return o.kind === "research";
}

/** Highest diffusion bonus on one Idea (GDD §6c: "até ~+75%"). */
export const MAX_SPREAD_BONUS = 0.75;

/** Era of an Idea (0 … 25): how far its historical date sits after the start (4000 a.S.). */
export function ideaEra(d: IdeaDef): number {
  return Math.max(0, (4000 - d.fromYearAS) / 100);
}

/** Research cost in points (deterministic, fixed per Idea). */
export const IDEA_COST: readonly number[] = IDEAS.map((d) => Math.round((150 * (1 + ideaEra(d) * 0.45) + 40 * d.needs.length) / 10) * 10);

const STAGE_BASE: Record<PolityStage, number> = { band: 0.35, tribe: 0.6, chiefdom: 0.9, kingdom: 1.3, empire: 1.7 };

/** Research points a realm makes per month. */
export function researchPoints(stage: PolityStage | null, letrados: number, instrucao: number, education: number): number {
  if (!stage) return 0;
  const base = STAGE_BASE[stage] + Math.sqrt(Math.max(0, letrados)) / 16;
  const instr = 1 + 1.5 * Math.max(0, Math.min(1, instrucao));
  const edu = 0.5 + 0.85 * Math.max(0, Math.min(1, education));
  return Math.round(base * instr * edu * 1000) / 1000;
}

/** Unit kind → Idea index that unlocks it (kinds not listed are always available). */
export const UNIT_IDEA: ReadonlyMap<string, number> = (() => {
  const m = new Map<string, number>();
  for (const d of IDEAS) for (const u of d.unlocks ?? []) m.set(u.kind, d.index);
  return m;
})();

/** Every gated unit (UI lists / Enciclopédia). */
export const UNIT_UNLOCKS = IDEAS.flatMap((d) => (d.unlocks ?? []).map((u) => ({ ...u, idea: d.index })));

/** True when the known-Ideas mask allows `unitKind` (unknown kinds: always). */
export function unitAllowed(knownMask: number, unitKind: string): boolean {
  const i = UNIT_IDEA.get(unitKind);
  return i === undefined || (knownMask & (1 << i)) !== 0;
}
