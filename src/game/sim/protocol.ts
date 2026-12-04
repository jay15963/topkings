/**
 * Worker protocol (docs/M1-SPEC.md §3). Owned by the architect. Types + constants only.
 *
 * Main thread = SimClient (src/game/sim/SimClient.ts); worker = src/game/sim/worker.ts. Plain
 * structured-clone messages; big buffers are TRANSFERRED (never SharedArrayBuffer: GitHub Pages has
 * no COOP/COEP). Every message has a `type` discriminant. Additive changes only during M1.
 */
import type {
  BreakpointCategories,
  LineageId,
  OrderEnvelope,
  OrderRecord,
  OrderResult,
  PolityId,
  SimCheckpoint,
  SimQuery,
  SimQueryResult,
  SimSnapshot,
  SimStatic,
  SimStats,
} from "./types";

/** 2 = M2a (orders, breakpoints, occupation buffer). Worker and client ship together. */
export const SIM_PROTOCOL_VERSION = 2;

/** The main thread lets the clock run at most this many days ahead of the worker (TimeThrottle). */
export const MAX_LEAD_DAYS = 20;
/**
 * M2a lead caps (docs/M2-SPEC.md §3.5; SimClient.setLeadCap, chosen by GameRoot every frame): while a
 * player unit is selected or an order mode is open the clock leads by ≤ 2 days (an order lands where
 * the player sees the unit); while any player army carries ARMY_FLAG.nearHostile, ≤ 4 days (contact and
 * its auto-pause land almost exactly; the rewind of Decision 15 shrinks to ≤ 4 days).
 */
export const MAX_LEAD_DAYS_FOCUS = 2;
export const MAX_LEAD_DAYS_CONTACT = 4;
/** Worker slice budget: simulate for at most this many ms before yielding to messages. */
export const WORKER_SLICE_MS = 12;
/** Snapshots: at most one per this many ms of wall time (≈10 Hz)… */
export const SNAPSHOT_MIN_INTERVAL_MS = 100;
/** …and immediately (≤ 20 Hz) when a civ birth / transfer happened. */
export const SNAPSHOT_URGENT_INTERVAL_MS = 50;
/** Snapshot buffer pool size (field + optional fog/culture buffers). If empty, the worker waits. */
export const SNAPSHOT_POOL = 3;

// ---------------------------------------------------------------------------------------------
// main → worker
// ---------------------------------------------------------------------------------------------

export interface InitMsg {
  type: "init";
  protocol: number;
  /** Shareable world seed, e.g. "A7F3" (shown as "mundo#A7F3"). */
  seed: string;
  /** Deploy base path ("" or "/<repo>"); the worker fetches `${basePath}/data/...` itself. */
  basePath: string;
  /** Start at this day (dev ?day=; the worker fast-forwards silently). Default 0. */
  startDay?: number;
  /** M2a: player orders to re-apply (deterministic replay; each before its `beforeDay`). */
  replay?: OrderRecord[];
  /**
   * M2a save/resume (§2.15): start from this checkpoint instead of day 0 (its `state` buffer is
   * transferred). The worker checks seed/protocol/versions; on mismatch it posts `error {fatal:false}`
   * and starts a fresh world. `replay` then holds only records with beforeDay > restore.day.
   */
  restore?: SimCheckpoint;
}

/** Simulate up to (and including) whole day floor(toDay). Never goes back; idempotent. */
export interface AdvanceMsg {
  type: "advance";
  toDay: number;
}

/** Follow a band (onboarding) — its lineage drives the névoa de gesso. 0 = stop following. */
export interface SetFollowMsg {
  type: "setFollow";
  polityId: PolityId;
}

/** "Revelar o mundo": the fog mask is all 255 while true (view only, never affects the sim). */
export interface SetRevealMsg {
  type: "setReveal";
  reveal: boolean;
}

/** Ask for culture cells in the next snapshots (map mode "culturas"); off = yearly only. */
export interface SetViewMsg {
  type: "setView";
  wantCulture: boolean;
}

export interface QueryMsg {
  type: "query";
  /** Echoed in the reply. */
  qid: number;
  query: SimQuery;
}

/** Return snapshot buffers to the worker pool after upload. */
export interface ReleaseMsg {
  type: "release";
  buffers: ArrayBuffer[];
}

// ---- M2a (docs/M2-SPEC.md §3) ----

/** A player order. Applied at the worker's next day boundary, recorded, answered with "orderResult". */
export interface OrderMsg {
  type: "order";
  env: OrderEnvelope;
}

/** Leis do Tempo categories that pause (exact auto-pause: the worker halts on that day). [] = never halt. */
export interface SetBreakpointsMsg {
  type: "setBreakpoints";
  categories: BreakpointCategories;
}

/** The main thread handled a "halted" message (paused and/or rewound its clock): the worker may go on. */
export interface HaltAckMsg {
  type: "haltAck";
}

/** Ask for a checkpoint at the current day boundary (autosave every 60 s, on pause/hide/portrait). */
export interface CheckpointRequestMsg {
  type: "checkpoint";
  /** Echoed back so the client can match the answer. */
  rid: number;
}

/**
 * DEV ONLY (stripped/ignored in production builds; docs/M2-SPEC.md §12 "scripted real-seed scenarios"):
 * force a rare dynasty moment on the real seed so its sheets can be exercised and screenshotted.
 * The worker turns it into a logged record at its next day boundary (so --orders replays and resumes
 * reproduce it) and answers with the usual events / snapshot fields:
 * - "rulerDeath": the ruler dies today (heir crowned → "rulerDied" + "rulerCrowned").
 * - "realmSplit": the player's realm secedes (largest province group breaks off) → heir sheet
 *   "Seguir o herdeiro?" (`DynastyInfo.heirChoices`).
 * - "realmFall": the player's realm is destroyed; with no other polity of the lineage → "Fim da linhagem".
 * - "aiPeace": an AI enemy at war with the player offers peace (`terms`, default "white") → letter
 *   Aceitar/Recusar. `targetId` picks the enemy (default: the first war's first enemy).
 */
export interface DevScenarioMsg {
  type: "devScenario";
  /** M2a-2/3 (sim-crown): "siege" | "occupation" | "battle" | "colonists" (crown/devScenario.ts). */
  scenario: "rulerDeath" | "realmSplit" | "realmFall" | "aiPeace" | "siege" | "occupation" | "battle" | "colonists"
    // M2b (sim-crown)
    | "lume" | "prophecy" | "divine" | "mandato" | "hero" | "semideus" | "hunt" | "tame" | "reliquary" | "oath";
  targetId?: number;
  terms?: "white" | "cede";
}

export type MainToWorker =
  | DevScenarioMsg
  | InitMsg
  | AdvanceMsg
  | SetFollowMsg
  | SetRevealMsg
  | SetViewMsg
  | QueryMsg
  | ReleaseMsg
  | OrderMsg
  | SetBreakpointsMsg
  | HaltAckMsg
  | CheckpointRequestMsg;

// ---------------------------------------------------------------------------------------------
// worker → main
// ---------------------------------------------------------------------------------------------

export interface ReadyMsg {
  type: "ready";
  protocol: number;
  static: SimStatic;
  /** First snapshot (day = startDay). */
  snapshot: SimSnapshot;
}

/** Sent after every worker slice (cheap, ≤ 60 Hz): drives the TimeThrottle. */
export interface ProgressMsg {
  type: "progress";
  simDay: number;
}

export interface SnapshotMsg {
  type: "snapshot";
  snapshot: SimSnapshot;
}

export interface QueryResultMsg {
  type: "queryResult";
  qid: number;
  result: SimQueryResult;
}

/** Determinism check: one per simulated year (FNV over all sim state), also printed by the harness. */
export interface ChecksumMsg {
  type: "checksum";
  yearAS: number;
  checksum: number;
}

/** The Silêncio day was simulated: the worker stops. Carries the Legado for the followed lineage. */
export interface EndedMsg {
  type: "ended";
  day: number;
  followLineage: LineageId;
  stats: SimStats;
}

export interface ErrorMsg {
  type: "error";
  message: string;
  fatal: boolean;
}

/** Answer to an "order" (also sent when a queued order is applied). */
export interface OrderResultMsg {
  type: "orderResult";
  result: OrderResult;
}

/**
 * The worker stopped after day `day` because of a breakpoint (events `eventIds` of the player's lineage
 * in a pausing category, or a battle of a player army). Sent right after the snapshot carrying those
 * events. Advance targets are ignored until "haltAck".
 */
export interface HaltedMsg {
  type: "halted";
  day: number;
  eventIds: number[];
}

/** Answer to "checkpoint" (`checkpoint.state` transferred). Serialization budget ≤ 40 ms on a phone. */
export interface CheckpointMsg {
  type: "checkpoint";
  rid: number;
  /** null = the worker could not save now (`reason` says why: a module without codec, a halt…). */
  checkpoint: SimCheckpoint | null;
  reason?: string;
}

/** `init.restore` did not match this build (seed, protocol, codec versions, checksum): a fresh world started. */
export interface RestoreFailedMsg {
  type: "restoreFailed";
  reason: string;
}

export type WorkerToMain =
  | ReadyMsg
  | ProgressMsg
  | SnapshotMsg
  | QueryResultMsg
  | ChecksumMsg
  | EndedMsg
  | ErrorMsg
  | OrderResultMsg
  | HaltedMsg
  | CheckpointMsg
  | RestoreFailedMsg;

/** Transfer list helper for a snapshot (every distinct ArrayBuffer it references). */
export function snapshotTransferables(s: SimSnapshot): ArrayBuffer[] {
  const out: ArrayBuffer[] = [];
  const add = (v: ArrayBufferView | null | undefined) => {
    const b = v?.buffer;
    if (b instanceof ArrayBuffer && !out.includes(b)) out.push(b);
  };
  add(s.field);
  add(s.culture);
  add(s.fog);
  // M2a: occupier plane (same byte size as culture → same pool class).
  add(s.occupation);
  // GDD §6f: the city plane (s.cityTerritory) is deliberately NOT transferred: it is structured-
  // cloned (2 MB at most every few sim days), so the main thread may keep it after release().
  const st = s.settlements;
  add(st.id);
  add(st.lon);
  add(st.lat);
  add(st.stage);
  add(st.pop);
  add(st.polityId);
  add(st.cultureId);
  add(st.style);
  add(st.flags);
  add(st.foundedDay);
  return out;
}
