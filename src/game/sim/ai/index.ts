/**
 * War AI (docs/M2-SPEC.md §6): every AI realm plays with the SAME Order objects as the player, through
 * the same validation (crown dispatcher → war.applyOrder). Owned by sim-orders.
 *
 * ARCHITECT STUB: thinks nothing, orders nothing. Replace the body, keep the exports.
 */
import type { CrownContext, DiplomacyView, Order, OrderResult } from "../types";

/** How the AI hands its orders to the crown dispatcher (same path as the player's, minus the log). */
export type SubmitAiOrder = (order: Order, day: number) => Omit<OrderResult, "seq" | "beforeDay">;

export interface WarAiApi {
  /** Tactics: idle/arrived/threatened armies get new orders (sharded, cheap). After war.daily. */
  daily(day: number): void;
  /** Strategy: declare war, offer/answer peace, raise/disband, colonists, focus. After war.monthly. */
  monthly(day: number): void;
  checksum(h: number): number;
}

export function createWarAi(ctx: CrownContext, diplomacy: DiplomacyView, submit: SubmitAiOrder): WarAiApi {
  void ctx;
  void diplomacy;
  void submit;
  return {
    daily() {},
    monthly() {},
    checksum: (h) => h,
  };
}
