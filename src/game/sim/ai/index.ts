/**
 * War AI (docs/M2-SPEC.md §6): every AI realm plays with the SAME Order objects as the player, through
 * the same validation (crown dispatcher → war.applyOrder). Owned by sim-crown.
 *
 * - Strategy (monthly, sharded `id % 12`): war intents held ≥ 365 days, declarations, raising,
 *   peace offers/answers, disbanding (ai/strategy.ts).
 * - Tactics (daily, sharded `armyId % 5`, only for armies of REAL wars): defend / attack / siege /
 *   occupy, battle decisions (ai/tactics.ts).
 * - The headless bot (`--crown bot`) runs the same code for the player's realm through the logged path.
 * In spectator mode (no dynasty) nothing runs: M1 history stays bit-identical.
 */
import type { Order, OrderResult, StateReader, StateWriter } from "../types";
import type { AiHost } from "./host";
import { Strategy } from "./strategy";
import { Tactics } from "./tactics";
import { NavyAi } from "./navy";

/** How the AI hands its orders to the crown dispatcher (same path as the player's, minus the log). */
export type SubmitAiOrder = (order: Order, day: number) => Omit<OrderResult, "seq" | "beforeDay">;

export interface WarAiApi {
  /** Tactics: idle/arrived/threatened armies get new orders (sharded, cheap). After war.daily. */
  daily(day: number): void;
  /** Strategy: declare war, offer/answer peace, raise/disband, colonists, focus. After war.monthly. */
  monthly(day: number): void;
  checksum(h: number): number;
  /**
   * M5 Passada B (navy-ai): `a` has a fleet and `b`'s capital lies across the water within reach.
   * The crown's declareWar may accept such a pair as neighbours (then set AiHost.seaWars = true).
   */
  seaReach(a: number, b: number, day: number): boolean;
  /** A war just started: both sides think at the next monthly whatever their shard. */
  wake(polities: readonly number[]): void;
  /** Current war intents (M2b Profecia; harness metrics). */
  intents(): ReadonlyMap<number, { target: number; day: number; mode: string }>;
  save(w: StateWriter): void;
  load(r: StateReader): void;
}

export type { AiHost } from "./host";

export function createWarAi(host: AiHost): WarAiApi {
  const strategy = new Strategy(host);
  const tactics = new Tactics(host);
  // M5 Passada B (navy-ai): fleets, overseas strikes and sea colonies; shares the strategy's save.
  const navy = new NavyAi(host);
  strategy.navy = navy;
  tactics.navy = navy;
  return {
    daily(day) {
      tactics.daily(day);
      navy.daily(day);
    },
    monthly(day) {
      if (!host.warsEnabled) return;
      strategy.monthly(day);
      navy.monthly(day, host.sh.politiesToday(day));
      tactics.prune(day);
    },
    wake(polities) {
      for (const p of polities) strategy.urgent.add(p);
    },
    intents: () => strategy.intents,
    seaReach: (a, b, day) => navy.seaReach(a, b, day),
    checksum(h) {
      return navy.checksum(tactics.checksum(strategy.checksum(h)));
    },
    save(w) {
      strategy.save(w);
      tactics.save(w);
    },
    load(r) {
      strategy.load(r);
      tactics.load(r);
    },
  };
}
