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
  /** M1: the Chronicle event this notice comes from (sim ChronicleEvent.id). */
  eventId?: number;
  /** M1: what to draw as the gold-leaf symbol (ChronicleEventType or "omen"); HUD falls back to the category. */
  kind?: string;
  /** M1: polity the notice is about (tap opens its civ card after the fly-to). */
  polityId?: number;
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
  | "flyTo"
  // ---- M1 (Atlas Vivo) — GDD §10 "Momentos" ----
  /** "Nasce um povo": horn fanfare + wax stamp (tribal union, exodus founding, chosen band). */
  | "stamp"
  /** Secession / collapse: a crack running through the maquete. */
  | "crack"
  /** AI colony founded: distant horn. */
  | "colony"
  /** A city reached a new stage: little bell + hammer taps. */
  | "cityGrow"
  /** Land revealed under the névoa de gesso: wet brush wash. */
  | "reveal"
  /** A Nascente captured / depleted: gold shimmer up / down. */
  | "lumeGain"
  | "lumeFade"
  /** A Nume is born / splits: choir swell. */
  | "numeBorn"
  /** The band to follow was chosen. */
  | "follow"
  /** The Lacuna first appears in the sky (500 a.S.). */
  | "lacuna"
  /** Year 0: the choir stops mid-note, silence, a quill scratch. */
  | "silence"
  // ---- M2a (A Coroa) — docs/M2-SPEC.md §10. Silent until ui-audio voices them in audio/engine/sfx.ts. ----
  /** Ceremony "Nasce um povo" for the player's house: horn fanfare + wax stamp, fuller than stamp. */
  | "dynasty"
  /** War declared (by or against the player): war drums + low horn. */
  | "warDeclared"
  /** Peace signed: bells opening + choir breath. */
  | "peace"
  /** A unit selected: leather and metal clink, tiny drum tap. */
  | "armySelect"
  /** Order confirmed (move/siege/posture): quill stroke + marching drum roll. */
  | "orderGiven"
  /** Order refused: dry quill scratch, soft. */
  | "orderRejected"
  /** Route preview drawn: quick ink stroke. */
  | "routeDraw"
  /** An army raised: drums gathering, many feet. */
  | "armyRaised"
  /** Army reached its destination: short horn call. */
  | "armyArrived"
  /** Battle begins (card opens): clash swell + war horns. */
  | "battleStart"
  /** Reserves committed: rising horns + drums double. */
  | "battleCommit"
  /** Retreat sounded: descending horn. */
  | "battleRetreat"
  /** Battle won: triumphant brass + bells. */
  | "battleWon"
  /** Battle lost: low choir, muffled drum. */
  | "battleLost"
  /** Siege begins: hammers, tent ropes, a distant horn. */
  | "siegeBegin"
  /** Walls fall: stone crumbling + horn. */
  | "siegeFell"
  /** Colonists depart: cart wheels, oxen, a hopeful flute. */
  | "colonists"
  /** Prodígio Tormenta: thunder roll + rain hiss + gold shimmer. */
  | "tormenta"
  /** Prodígio Tremor: deep rumble + cracking ground. */
  | "tremor"
  /** The ruler died: a single deep bell toll. */
  | "rulerDied";

export type NascenteType = "fornalha" | "encontro" | "agulha" | "fenda" | "veu" | "cicatriz";

export interface Nascente {
  id: number;
  type: NascenteType;
  lon: number;
  lat: number;
  /** 0..1 relative strength. */
  power: number;
}
