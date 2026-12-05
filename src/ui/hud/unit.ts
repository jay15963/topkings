/**
 * One control model for every unit the player moves (user request 2026-12-05): a host on land and a
 * fleet at sea are both a `Unit`. They share the same order flow:
 *
 *  - tap the map with the unit selected → route preview (the same quill stroke, colours and ETA
 *    pennant for both, drawn from the sim's RoutePlan);
 *  - tap again on the destination (or OK / Enter) → the move order;
 *  - tap the selected unit again → cancels its destination (the preview, or the march / voyage it is
 *    on); on a touch screen with nothing to cancel it lets the unit go;
 *  - right click on the map → lets the unit go (and drops its preview).
 *
 * Subclasses only say how to ask the sim for the route and which orders move / stop them.
 */
import type { ArmyInfo, Order, PolityId, SimQuery } from "@/game/sim/types";
import { ARMY_FLAG } from "@/game/sim/types";

export type UnitDomain = "land" | "sea";

export abstract class Unit {
  abstract readonly domain: UnitDomain;
  constructor(
    readonly id: number,
    readonly polityId: PolityId,
    readonly lon: number,
    readonly lat: number,
    /** On a march / voyage right now. */
    readonly moving: boolean,
  ) {}
  /** The sim query that answers with `{ kind: "route", plan }` for a destination. Pure. */
  abstract routeQuery(toLon: number, toLat: number): SimQuery;
  abstract moveOrder(player: PolityId, toLon: number, toLat: number): Order;
  abstract stopOrder(player: PolityId): Order;
  sameAs(o: Unit | null | undefined): boolean {
    return !!o && o.domain === this.domain && o.id === this.id;
  }
}

/** A host (army, colonists, explorers): ArmyInfo from the crown snapshot. */
export class LandUnit extends Unit {
  readonly domain = "land" as const;
  constructor(a: ArmyInfo) {
    super(a.id, a.polityId, a.lon, a.lat, (a.flags & ARMY_FLAG.moving) !== 0);
  }
  routeQuery(toLon: number, toLat: number): SimQuery {
    return { kind: "route", armyId: this.id, toLon, toLat };
  }
  moveOrder(player: PolityId, toLon: number, toLat: number): Order {
    return { kind: "move", polityId: player, armyId: this.id, toLon, toLat };
  }
  stopOrder(player: PolityId): Order {
    return { kind: "stop", polityId: player, armyId: this.id };
  }
}

/** A fleet (navy snapshot). */
export class NavalUnit extends Unit {
  readonly domain = "sea" as const;
  constructor(f: { id: number; polityId: PolityId; lon: number; lat: number; moving: boolean }) {
    super(f.id, f.polityId, f.lon, f.lat, f.moving);
  }
  routeQuery(toLon: number, toLat: number): SimQuery {
    return { kind: "fleetRoute", polityId: this.polityId, fleetId: this.id, toLon, toLat };
  }
  moveOrder(player: PolityId, toLon: number, toLat: number): Order {
    return { kind: "moveFleet", polityId: player, fleetId: this.id, toLon, toLat } as unknown as Order;
  }
  stopOrder(player: PolityId): Order {
    return { kind: "stopFleet", polityId: player, fleetId: this.id } as unknown as Order;
  }
}

/** Touch screens have no right click: there a tap on the idle selected unit still lets it go. */
export function coarsePointer(): boolean {
  return typeof window !== "undefined" && !!window.matchMedia && window.matchMedia("(pointer: coarse)").matches;
}
