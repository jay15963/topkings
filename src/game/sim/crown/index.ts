/**
 * The crown (docs/M2-SPEC.md §2, §6, §7): order dispatch + validation + replay log, diplomacy (wars,
 * peace offers), the player's dynasty, and the war AI host. Owned by sim-orders.
 *
 * ARCHITECT STUB: records every player order in the log and rejects it ("notImplemented"); no wars,
 * no dynasty. Folds nothing into the checksum (M1 history stays bit-identical). Replace the body,
 * keep the export.
 */
import type { CrownApi, CrownContext, OrderEnvelope, OrderRecord, OrderResult } from "../types";
import { createWarAi } from "../ai";

export function createCrown(ctx: CrownContext): CrownApi {
  const log: OrderRecord[] = [];
  const crown: CrownApi = {
    playerPolity: 0,
    playerLineage: 0,
    atWar: () => false,
    warBetween: () => 0,
    warsOf: () => 0,
    weariness: () => 0,
    warMode: () => "abstract",
    init() {},
    submit(env: OrderEnvelope, beforeDay: number): OrderResult {
      log.push({ beforeDay, seq: env.seq, order: env.order });
      return { seq: env.seq, ok: false, reason: "notImplemented", beforeDay };
    },
    daily(day) {
      ai.daily(day);
    },
    monthly(day) {
      ai.monthly(day);
    },
    yearly() {},
    wars: () => [],
    peaceOffers: () => [],
    dynasty: () => null,
    orderLog: () => log,
    checksum: (h) => ai.checksum(h),
  };
  const ai = createWarAi(ctx, crown, (order, day) => ctx.war.applyOrder(order, day));
  return crown;
}
