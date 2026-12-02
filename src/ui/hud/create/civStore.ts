/**
 * M5 Passada B "Criar civilização" (create-civ): the identity built on the title screen, waiting for
 * the onboarding ("Escolha seu povo") to pick the band. FollowOnboarding sends it as the `customCiv`
 * order right after `followBand` (the sim applies it at the ceremony, logged: replays match).
 * Module state: one game per page.
 */
import type { CustomCivSpec } from "@/game/sim/crownTypes";

export type StartPlace = "map" | "random";

export interface PendingCiv {
  civ: CustomCivSpec;
  place: StartPlace;
}

let pending: PendingCiv | null = null;
/** "Casa X" made by the player (the ceremony marks that seal); "" = none. */
let madeHouse = "";

export function setPendingCiv(p: PendingCiv | null): void {
  pending = p;
}

export function pendingCiv(): PendingCiv | null {
  return pending;
}

/** Taken once (the order is sent a single time). */
export function takePendingCiv(): PendingCiv | null {
  const p = pending;
  pending = null;
  madeHouse = p?.civ.houseName ? `Casa ${p.civ.houseName}` : "";
  return p;
}

/** The house name the player created ("Casa Ardena"), for the ceremony; "" when none. */
export function createdHouse(): string {
  return madeHouse;
}
