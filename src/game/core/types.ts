/** Shared contracts between time, render, audio and UI modules. Change only with care: every module depends on these. */

/** 0 = paused is represented by `paused`, speeds are 1..5. */
export type Speed = 1 | 2 | 3 | 4 | 5;

/** Game days per real second for each speed (see GDD §2). */
export const SPEED_DAYS_PER_SECOND: Record<Speed, number> = {
  1: 1,
  2: 7,
  3: 30,
  4: 91.25,
  5: 365,
};

export const DAYS_PER_YEAR = 365;
/** The game starts at 4000 a.S. (antes do Silêncio). Year 0 is the Silêncio. */
export const START_YEAR_AS = 4000;

export interface TimeState {
  /** Days elapsed since the start (4000 a.S., day 0). Fractional while running. */
  day: number;
  speed: Speed;
  paused: boolean;
  /** Year counted down: 4000 at start, 0 at the Silêncio. */
  yearAS: number;
  /** 0..364, day 0 = northern vernal equinox. */
  dayOfYear: number;
  /** 0..1 position within the year (dayOfYear / 365). */
  yearFrac: number;
  /** Real-time multiplier actually achieved (may be < speed's nominal if the sim lags). */
  effectiveDaysPerSecond: number;
}

export type ZoomBand = "atlas" | "campanha" | "campo";

export interface CameraState {
  /** Map center longitude in degrees, wrapped to [-180, 180). */
  lon: number;
  /** Map center latitude in degrees. */
  lat: number;
  /** Visible map width in km at the center latitude (≈40000 whole world … ≈150 close). */
  widthKm: number;
  band: ZoomBand;
  /** 0..1 blend toward the next closer band (for crossfades). */
  bandBlend: number;
}

export interface SceneStats {
  camera: CameraState;
  /** 0..1 fraction of the visible map that is water. */
  seaFraction: number;
  /** 0..1 fraction of the visible map on the night side. */
  nightFraction: number;
  /** 0..1 fraction of the visible map that is mountains (elevation > ~1500 m). */
  mountainFraction: number;
  fps: number;
}

/** Notice categories map to Leis do Tempo (GDD §2). */
export type NoticeCategory =
  | "decision"
  | "war"
  | "battle"
  | "siege"
  | "revolt"
  | "succession"
  | "omen"
  | "civBirth"
  | "armyArrived"
  | "idea"
  | "distant";

export type TimeLawAction = "pause" | "slow" | "notify" | "silence";
export type TimeLaws = Record<NoticeCategory, TimeLawAction>;

export interface NoticeInput {
  category: NoticeCategory;
  title: string;
  body?: string;
  /** Optional map location for tap-to-fly. */
  lon?: number;
  lat?: number;
  /** Stable key for anti-spam (same category + source does not re-pause for 90 game days). */
  sourceKey?: string;
}

export interface Notice extends NoticeInput {
  id: number;
  /** Game day when it happened. */
  day: number;
  /** The action actually applied by the laws. */
  action: TimeLawAction;
  /** True if this notice paused the game. */
  paused: boolean;
}

export type PauseReason = "user" | "auto" | "visibility" | "orientation" | "menu";

export type SfxName =
  | "pause"
  | "resume"
  | "speed"
  | "notice"
  | "seal"
  | "rustle"
  | "tick"
  | "awaken"
  | "open"
  | "close"
  | "flyTo";

export type NascenteType = "fornalha" | "encontro" | "agulha" | "fenda" | "veu" | "cicatriz";

export interface Nascente {
  id: number;
  type: NascenteType;
  lon: number;
  lat: number;
  /** 0..1 relative strength. */
  power: number;
}
