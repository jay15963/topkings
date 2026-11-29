/**
 * Worker protocol (docs/M1-SPEC.md §3). Owned by the architect. Types + constants only.
 *
 * Main thread = SimClient (src/game/sim/SimClient.ts); worker = src/game/sim/worker.ts. Plain
 * structured-clone messages; big buffers are TRANSFERRED (never SharedArrayBuffer: GitHub Pages has
 * no COOP/COEP). Every message has a `type` discriminant. Additive changes only during M1.
 */
import type {
  LineageId,
  PolityId,
  SimQuery,
  SimQueryResult,
  SimSnapshot,
  SimStatic,
  SimStats,
} from "./types";

export const SIM_PROTOCOL_VERSION = 1;

/** The main thread lets the clock run at most this many days ahead of the worker (TimeThrottle). */
export const MAX_LEAD_DAYS = 20;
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

export type MainToWorker = InitMsg | AdvanceMsg | SetFollowMsg | SetRevealMsg | SetViewMsg | QueryMsg | ReleaseMsg;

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

export type WorkerToMain = ReadyMsg | ProgressMsg | SnapshotMsg | QueryResultMsg | ChecksumMsg | EndedMsg | ErrorMsg;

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
