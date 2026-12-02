/**
 * Faith (M3 "Profundidade", GDD §8 Numes): pantheons, Cisma, sincretismo, Numes Apagados and the
 * coarse Fé field. Owned by sim-faith. Types only (no runtime imports).
 */
import type { NumeId, PolityId, RGB } from "../types";

/** Coarse Fé grid: 8×8 sim cells per faith cell (SIM_W×SIM_H = 1024×512 → 128×64). */
export const FAITH_SCALE = 8;
export const FAITH_W = 128;
export const FAITH_H = 64;
export const FAITH_CELLS = FAITH_W * FAITH_H;

/** Years a pantheon must hold before a Cisma can split it. */
export const SCHISM_MIN_YEARS = 150;
/** Yearly chance of a Cisma once divergent cultures worship in one pantheon. */
export const SCHISM_CHANCE = 0.06;
/** Years of shared border (faith contact) before sincretismo can merge two pantheons. */
export const SYNCRETISM_CONTACT_YEARS = 60;
export const SYNCRETISM_CHANCE = 0.15;
/** Monthly border contacts a pair must accumulate in a year for that year to count as contact. */
export const CONTACT_PER_YEAR = 36;
/** A pantheon with no faith land for this many years is absorbed by its conqueror's pantheon. */
export const CONQUEST_ABSORB_YEARS = 5;
/** Loyalty per year in settlements of same / different faith (intensity ≥ FAITH_EFFECT_MIN). */
export const FAITH_LOYALTY_SAME = 2;
export const FAITH_LOYALTY_OTHER = -3;
export const FAITH_EFFECT_MIN = 96;

export type PantheonState = "vivo" | "apagado";

export interface PantheonInfo {
  id: number;
  /** Palette slot 1..255 in the Fé texture (R channel). */
  slot: number;
  /** pt-BR: "Panteão de Ormah", "Panteão de Tarvu-Isel". */
  name: string;
  /** Pantheon it split from in a Cisma (0 = none). */
  parentId: number;
  /** Root culture of the family that founded it. */
  rootCulture: number;
  /** Culture of its founding Nume (Cisma: Numes of other cultures diverge). */
  foundingCulture: number;
  bornDay: number;
  /** Last Cisma / merge day (schisms wait SCHISM_MIN_YEARS after it). */
  changedDay: number;
  numeIds: NumeId[];
  /** Pantheons absorbed into this one (sincretismo / conquest). */
  merged: number[];
  /** Numes taken in by sincretismo / conquest (never the cause of a Cisma). */
  adopted?: number[];
  color: RGB;
  state: PantheonState;
  /** Faith cells it dominates (last monthly pass). */
  cells: number;
}

/** Snapshot payload (view state; sent only when `rev` changed). GPU-ready. */
export interface FaithSnapshot {
  rev: number;
  w: number;
  h: number;
  /**
   * RGBA8 FAITH_W×FAITH_H: R = pantheon palette slot (0 none), G = intensity 0..255,
   * B = haunt of a Nume Apagado 0..255, A = 255 on a faith border (contested), else 0.
   */
  texture: Uint8Array;
  /** RGBA8 256×1 palette: slot → pantheon colour (slot 0 transparent). */
  palette: Uint8Array;
  pantheons: PantheonInfo[];
  /** Numes Apagados (society's faded ones + the forgotten). */
  darkNumes: NumeId[];
}

export interface FaithApi {
  monthly(day: number): void;
  yearly(day: number): void;
  checksum(h: number): number;
  /** Pantheon of a polity (0 = none). */
  pantheonOf(polity: PolityId): number;
  /** Fé at a sim cell: dominant pantheon id and intensity 0..255. */
  faithAt(cell: number): { pantheon: number; intensity: number };
  /** Snapshot when changed since the last call (null = unchanged); `force` always returns one. */
  drainSnapshot(force?: boolean): FaithSnapshot | null;
  readonly codec: import("../types").StateCodec;
}
