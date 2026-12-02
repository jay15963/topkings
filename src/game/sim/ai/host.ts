/**
 * What the war AI sees of the crown (docs/M2-SPEC.md §6). Owned by sim-crown.
 * The AI never mutates war/society state: every action is an Order through `submit` (AI realms,
 * delegated player armies) or `submitBot` (the headless bot playing the player's realm: those
 * orders are queued and applied at the next day boundary through the LOGGED player path, so a replay
 * of the order log with the bot switched off reproduces the game exactly).
 */
import type { ArmyInfo, BattleInfo, Order, OrderResult, PolityId } from "../types";
import type { CrownShared } from "../crown/shared";
import type { Diplomacy } from "../crown/diplomacy";
import type { Dynasty } from "../crown/dynasty";
import type { MarchReach } from "../crown/reach";

/**
 * What the crown/AI read of a unit each day: a subset of ArmyInfo filled from war.armiesLite (no
 * names, supply, seen or siege lookups). Rows may be pooled: valid for the day they were read.
 */
export type AiArmy = Pick<ArmyInfo, "id" | "kind" | "polityId" | "lon" | "lat" | "men" | "menMax" | "morale" | "quality" | "flags" | "posture" | "zocKm" | "destLon" | "destLat" | "etaDays">;

export type AiResult = Omit<OrderResult, "seq" | "beforeDay">;

export interface AiHost {
  readonly sh: CrownShared;
  readonly dip: Diplomacy;
  readonly dyn: Dynasty;
  /** Society stopped its own M1 conquest (a dynasty rules): the crown drives every war. */
  readonly warsEnabled: boolean;
  /** The headless bot plays the player's realm with this same AI. */
  readonly bot: boolean;
  /**
   * "Delegar o reino" (M2a-3): the player's realm is run by this AI through the UNLOGGED AI path
   * (`submit(order, day, true)`); the toggle itself is a logged order, so replays reproduce it.
   * False while the headless bot plays (the bot path wins).
   */
  readonly realmDelegated: boolean;
  /** AI path: validated exactly like a player order (minus the log). `forPlayer`: a delegated player army. */
  submit(order: Order, day: number, forPlayer?: boolean): AiResult;
  /** Bot path: queued, applied before the next day through the logged player path. */
  submitBot(order: Order): void;
  /** Every live unit today (cached per day; pooled rows from war.armiesLite: do not keep across days). */
  armiesToday(day: number): readonly AiArmy[];
  /** Battles now (war.battles() drains the ended ones: the host hands those to the next snapshot). */
  battles(): readonly BattleInfo[];
  /** Adjacency (pairKey set; ≤ 1 year old, rolling scan) while wars are enabled. */
  borders(day: number): ReadonlySet<number>;
  /** March-neighbours of the player's realm (option (b), §12): realm → days of march, ≤ 1 year old. */
  readonly reach: MarchReach;
  readonly playerPolity: PolityId;
  /** declareWar would refuse att → def today for a "cooldown" reason (married, the dynasty's breathing truce). */
  warBlocked(att: PolityId, def: PolityId, day: number): boolean;
  /**
   * M5 Passada B (navy-ai): the crown's declareWar accepts a target across the water when
   * `seaNeighbour(att, def, day)` (NavyAi.seaReach) holds. Unset → the AI never picks sea targets.
   */
  readonly seaWars?: boolean;
}
