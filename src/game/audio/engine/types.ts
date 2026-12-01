import type { ZoomBand } from "../../core/types";

export interface AudioScene {
  paused: boolean;
  speed: number;
  band: ZoomBand;
  /** Visible map width in km. */
  widthKm: number;
  seaFraction: number;
  nightFraction: number;
  mountainFraction: number;
  /**
   * M1: strength of the Lacuna in the night sky, 0 (none, before 500 a.S.) .. 1 (Year 0); from the
   * sim snapshot's clock.lacuna. The low drone also follows nightFraction and the Atlas zoom.
   */
  lacuna?: number;
  /** M1: the Silêncio sweep, 0..1 while it runs (GameRoot's director); undefined/−1 = not begun. */
  silence?: number;
  /**
   * M2a: 0 (peace) .. 1 (the player's realm in a hard war): GDD §10 "guerra adensa percussão".
   * GameRoot derives it from the snapshot's wars/weariness.
   */
  war?: number;
  /** M2a: 0..1 a battle of the player is being fought (battle card open): drums, clash bed. */
  battle?: number;
}

export interface AudioVolumes {
  master: number;
  music: number;
  sfx: number;
  ambience: number;
}

export const DEFAULT_VOLUMES: AudioVolumes = { master: 0.8, music: 0.7, sfx: 0.8, ambience: 0.7 };

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : Number.isFinite(v) ? v : 0;
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/** Hermite smoothstep; works for edge0 > edge1 too (inverted ramp). */
export function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

export function dbToGain(db: number): number {
  return Math.pow(10, db / 20);
}

/** Map of visible width (km) to 0 (closest, ~150 km) .. 1 (whole world, ~40 000 km). */
export function zoomFactor(widthKm: number): number {
  const w = clamp(Number.isFinite(widthKm) ? widthKm : 40000, 100, 60000);
  return clamp01(Math.log(w / 150) / Math.log(40000 / 150));
}
