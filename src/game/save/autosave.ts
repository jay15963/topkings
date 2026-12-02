/**
 * Save / resume on the main thread (docs/M2-SPEC.md §2.15, GDD §2 "Sair do app, trocar de aba ou virar
 * para retrato pausa e salva", Decision 22). Owned by the lead.
 *
 * - IndexedDB database `topkings-save`, object store `slots`, keys `autosave`, `manual` and `previous`
 *   (the autosave a confirmed "Novo mundo" replaced, kept until the next confirmed new world — a
 *   mis-tap on the title can never silently destroy the only dynasty).
 * - A record = the worker's SimCheckpoint (whole sim state + order log) + a small summary for the
 *   title screen ("Continuar · 2731 a.S. · Casa Vessar · salvo há 2 min") + the camera view.
 * - `Autosaver` asks the worker for a checkpoint every 60 s of unpaused play, shortly after a pause,
 *   when the page is hidden and on portrait; never while a halt is pending, never before the player
 *   chose a people, never after the Silêncio. One request at a time.
 *
 * Client-only: every function checks for `indexedDB` and fails soft (a private window without
 * storage simply has no "Continuar").
 */
import type { ChronicleEvent, SimCheckpoint } from "../sim/types";
import { yearASFromDay } from "../time/calendar";

export type SaveSlot = "autosave" | "manual" | "previous";

/** What the title screen shows (and GameRoot needs before starting the worker). */
export interface SaveSummary {
  /** Calendar year of the saved day (negative = a.S.). */
  yearAS: number;
  /** "Casa Vessar"; "" for a spectator game (no dynasty). */
  houseName: string;
  /** Wall-clock ms when written (UI "salvo há 2 min" only). */
  savedAt: number;
  day: number;
  seed: string;
}

/** Camera to put back on resume (view only). */
export interface SaveView {
  lon: number;
  lat: number;
  widthKm: number;
  /** The followed band/realm (view state, not in the sim checkpoint): a spectator game follows it again. */
  followPolity?: number;
}

export interface SaveRecord {
  format: 1;
  slot: SaveSlot;
  summary: SaveSummary;
  view: SaveView | null;
  checkpoint: SimCheckpoint;
  /**
   * The recent Chronicle (view state, oldest first, ≤ SAVE_CHRONICLE_MAX): the sim does not keep
   * past events, so a resumed game re-feeds these to the HUD instead of opening on an empty Crônica.
   */
  chronicle?: ChronicleEvent[];
  /** M3: the player's name for a named slot (src/game/save/slots.ts); absent on autosave/manual/previous. */
  name?: string;
}

/** Chronicle events kept in a save record. */
export const SAVE_CHRONICLE_MAX = 400;

const DB_NAME = "topkings-save";
const DB_VERSION = 1;
const STORE = "slots";
/** Seconds of unpaused play between two autosaves (Decision 22 "a cada minuto"). */
export const AUTOSAVE_EVERY_S = 60;
/** A pause saves this many ms later (lets an exact-pause halt be acknowledged first). */
const PAUSE_SAVE_DELAY_MS = 1200;
/** Two saves never closer than this (a pause right after a periodic save is skipped). */
const MIN_GAP_MS = 4000;

let dbPromise: Promise<IDBDatabase | null> | null = null;

function openDb(): Promise<IDBDatabase | null> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    if (typeof indexedDB === "undefined") return resolve(null);
    let req: IDBOpenDBRequest;
    try {
      req = indexedDB.open(DB_NAME, DB_VERSION);
    } catch {
      return resolve(null);
    }
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => resolve(null);
    req.onblocked = () => resolve(null);
  });
  return dbPromise;
}

/** M3: shared with the named-slot module (same database and store, keys `named:<name>`). */
export function saveDb(): Promise<IDBDatabase | null> {
  return openDb();
}
export const SAVE_STORE = STORE;

/** M3: the live autosaver (named slots ask it for a fresh record; loading a slot silences it). */
let activeAutosaver: Autosaver | null = null;
export function currentAutosaver(): Autosaver | null {
  return activeAutosaver;
}

function tx<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T | null> {
  return openDb().then(
    (db) =>
      new Promise<T | null>((resolve) => {
        if (!db) return resolve(null);
        try {
          const t = db.transaction(STORE, mode);
          const req = run(t.objectStore(STORE));
          t.oncomplete = () => resolve(req.result ?? null);
          t.onerror = () => resolve(null);
          t.onabort = () => resolve(null);
        } catch {
          resolve(null);
        }
      }),
  );
}

function isRecord(v: unknown): v is SaveRecord {
  const r = v as SaveRecord | null;
  return !!r && r.format === 1 && !!r.summary && !!r.checkpoint && r.checkpoint.state instanceof ArrayBuffer;
}

/** The record in a slot, or null (none, unreadable, or an older format). */
export async function readSave(slot: SaveSlot = "autosave"): Promise<SaveRecord | null> {
  const v = await tx<unknown>("readonly", (s) => s.get(slot));
  return isRecord(v) ? v : null;
}

export async function writeSave(record: SaveRecord): Promise<boolean> {
  const r = await tx<IDBValidKey>("readwrite", (s) => s.put(record, record.slot));
  return r !== null;
}

/** Keep `rec` (normally the current autosave) in the `previous` slot before a new world overwrites it. */
export async function keepAsPrevious(rec: SaveRecord): Promise<boolean> {
  return writeSave({ ...rec, slot: "previous" });
}

export async function clearSave(slot: SaveSlot = "autosave"): Promise<void> {
  await tx<undefined>("readwrite", (s) => s.delete(slot));
}

/** Build a record from a fresh checkpoint. */
export function makeRecord(
  slot: SaveSlot,
  checkpoint: SimCheckpoint,
  houseName: string,
  view: SaveView | null,
  chronicle?: ChronicleEvent[],
): SaveRecord {
  return {
    format: 1,
    slot,
    summary: {
      yearAS: yearASFromDay(checkpoint.day),
      houseName,
      savedAt: checkpoint.savedAt || Date.now(),
      day: checkpoint.day,
      seed: checkpoint.seed,
    },
    view,
    checkpoint,
    // Only events up to the checkpoint's day (the main thread may have seen a later snapshot).
    chronicle: chronicle?.filter((e) => e.day <= checkpoint.day).slice(-SAVE_CHRONICLE_MAX),
  };
}

export type SaveTrigger = "periodic" | "pause" | "hidden" | "portrait" | "manual";

export interface AutosaverHost {
  /** Ask the worker for a checkpoint (SimClient.checkpoint). */
  checkpoint(): Promise<SimCheckpoint | null>;
  /** May we save now? (playing, worker ready and not ended, a people chosen, no halt pending). */
  canSave(): boolean;
  /** "Casa Vessar" or "" (spectator). */
  houseName(): string;
  view(): SaveView | null;
  /** The recent Chronicle events (oldest first) to keep with the save. */
  chronicle?(): ChronicleEvent[];
  /** Called after every successful write (dev overlay, logs). */
  onSaved?(record: SaveRecord, trigger: SaveTrigger, ms: number): void;
}

/**
 * Drives the autosave slot. Call `tick(dtRealSeconds, paused)` every frame; `trigger(reason)` from the
 * pause / visibility / orientation handlers. Saves are serialized (one in flight).
 */
export class Autosaver {
  private playS = 0;
  private busy = false;
  private lastAt = 0;
  private lastDay = -1;
  private pauseTimer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;
  /** Clock paused as of the last `tick` (a skipped pause save is retried only while still paused). */
  private paused = false;
  /** Last summary written (Continuar on a later title screen; dev). */
  last: SaveSummary | null = null;

  constructor(private readonly host: AutosaverHost) {
    // eslint-disable-next-line @typescript-eslint/no-this-alias -- module-level registry of the live autosaver
    activeAutosaver = this;
  }

  /**
   * M3: a fresh record of the running game without writing it (named slots). Null when saving is not
   * allowed right now (no people chosen, halt pending, game over) or the worker did not answer.
   */
  async snapshot(): Promise<SaveRecord | null> {
    if (this.disposed || !this.host.canSave()) return null;
    const cp = await this.host.checkpoint();
    if (!cp || this.disposed) return null;
    return makeRecord("manual", cp, this.host.houseName(), this.host.view(), this.host.chronicle?.());
  }

  tick(dt: number, paused: boolean): void {
    this.paused = paused;
    if (paused || !this.host.canSave()) return;
    this.playS += dt;
    if (this.playS >= AUTOSAVE_EVERY_S) void this.save("periodic");
  }

  /** A pause / hide / portrait happened: save soon (a pause waits a moment for a halt to settle). */
  trigger(reason: SaveTrigger): void {
    if (reason === "pause") {
      if (this.pauseTimer) clearTimeout(this.pauseTimer);
      this.armPauseSave(PAUSE_SAVE_DELAY_MS);
      return;
    }
    void this.save(reason);
  }

  /**
   * Save the pause after `delayMs`. A pause save dropped by MIN_GAP_MS (a pause right after a periodic
   * save) or by a save in flight is re-armed for when the gap expires, as long as the clock is still
   * paused; otherwise "Continuar" would resume before the day the player paused on.
   */
  private armPauseSave(delayMs: number): void {
    if (this.pauseTimer) clearTimeout(this.pauseTimer);
    this.pauseTimer = setTimeout(() => {
      this.pauseTimer = null;
      if (this.disposed) return;
      const wait = this.busy ? 500 : MIN_GAP_MS - (performance.now() - this.lastAt);
      if (wait > 0) {
        if (this.paused) this.armPauseSave(wait + 50);
        return;
      }
      void this.save("pause");
    }, delayMs);
  }

  async save(trigger: SaveTrigger): Promise<boolean> {
    if (this.disposed || this.busy || !this.host.canSave()) return false;
    const now = performance.now();
    if (trigger !== "manual" && trigger !== "hidden" && now - this.lastAt < MIN_GAP_MS) return false;
    this.busy = true;
    this.playS = 0;
    try {
      const t0 = performance.now();
      const cp = await this.host.checkpoint();
      if (!cp || this.disposed) return false;
      // Paused on the same day as the last save: nothing new (pause → resume → pause).
      if (trigger === "pause" && cp.day === this.lastDay) return false;
      const rec = makeRecord(trigger === "manual" ? "manual" : "autosave", cp, this.host.houseName(), this.host.view(), this.host.chronicle?.());
      const ok = await writeSave(rec);
      if (!ok) return false;
      this.lastAt = performance.now();
      this.lastDay = cp.day;
      this.last = rec.summary;
      this.host.onSaved?.(rec, trigger, performance.now() - t0);
      return true;
    } finally {
      this.busy = false;
    }
  }

  dispose(): void {
    this.disposed = true;
    if (activeAutosaver === this) activeAutosaver = null;
    if (this.pauseTimer) clearTimeout(this.pauseTimer);
    this.pauseTimer = null;
  }
}
