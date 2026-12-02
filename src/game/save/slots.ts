/**
 * M3 named save slots (GDD §0 M3 "save/load com múltiplos slots"), on top of the autosave
 * (src/game/save/autosave.ts). Same IndexedDB database/store; a named slot lives under the key
 * `named:<name>` and holds an ordinary SaveRecord (format 1, slot "manual", `name` set), so a slot
 * is exactly as complete as the autosave: whole sim checkpoint + order log + view + Chronicle.
 *
 * API for the in-game menu:
 *   listSlots()            → summaries, newest first
 *   saveTo(name)           → snapshot the running game into the slot (overwrites a same-name slot)
 *   loadFrom(name)         → the record (the menu then calls `resumeSlot(name)` to restart on it)
 *   deleteSlot(name)
 *   resumeSlot(name)       → promote the slot to the autosave (old autosave kept as "previous")
 *                            and reload into it (`?skip=1&resume=1`, the tested resume path)
 *
 * Client-only, fails soft like autosave.ts: without IndexedDB every call resolves to an empty
 * list / false / null.
 */
import { currentAutosaver, keepAsPrevious, readSave, saveDb, SAVE_STORE, writeSave, type SaveRecord, type SaveSummary } from "./autosave";

const PREFIX = "named:";
/** Most named slots kept (a mobile device's storage is finite; a checkpoint can be a few MB). */
export const MAX_SLOTS = 12;
/** Longest slot name. */
export const MAX_SLOT_NAME = 32;

export interface SlotInfo {
  /** The player's name for the slot ("Antes da guerra"). */
  name: string;
  summary: SaveSummary;
}

/** Trim, collapse spaces, cap the length; "" when nothing printable is left. */
export function normalizeSlotName(name: string): string {
  return name.replace(/\s+/g, " ").trim().slice(0, MAX_SLOT_NAME);
}

function isRecord(v: unknown): v is SaveRecord {
  const r = v as SaveRecord | null;
  return !!r && r.format === 1 && !!r.summary && !!r.checkpoint && r.checkpoint.state instanceof ArrayBuffer;
}

function request<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T | null> {
  return saveDb().then(
    (db) =>
      new Promise<T | null>((resolve) => {
        if (!db) return resolve(null);
        try {
          const t = db.transaction(SAVE_STORE, mode);
          const req = run(t.objectStore(SAVE_STORE));
          t.oncomplete = () => resolve(req.result ?? null);
          t.onerror = () => resolve(null);
          t.onabort = () => resolve(null);
        } catch {
          resolve(null);
        }
      }),
  );
}

/** Every named slot (summary only; the checkpoint bytes are not kept), newest first. */
export async function listSlots(): Promise<SlotInfo[]> {
  const range = typeof IDBKeyRange === "undefined" ? undefined : IDBKeyRange.bound(PREFIX, PREFIX + "￿");
  const all = await request<unknown[]>("readonly", (s) => s.getAll(range));
  if (!all) return [];
  const out: SlotInfo[] = [];
  for (const v of all) if (isRecord(v) && v.name) out.push({ name: v.name, summary: v.summary });
  out.sort((a, b) => b.summary.savedAt - a.summary.savedAt);
  return out;
}

export async function loadFrom(name: string): Promise<SaveRecord | null> {
  const key = normalizeSlotName(name);
  if (!key) return null;
  const v = await request<unknown>("readonly", (s) => s.get(PREFIX + key));
  return isRecord(v) ? v : null;
}

export type SaveToResult = "ok" | "no-name" | "full" | "not-now" | "failed";

/**
 * Snapshot the running game into `name`. "not-now" when the game cannot be saved at this moment
 * (no people chosen yet, a halt pending, the Silêncio); "full" when MAX_SLOTS other slots exist.
 */
export async function saveTo(name: string): Promise<SaveToResult> {
  const key = normalizeSlotName(name);
  if (!key) return "no-name";
  const saver = currentAutosaver();
  if (!saver) return "not-now";
  const existing = await listSlots();
  if (existing.length >= MAX_SLOTS && !existing.some((s) => s.name === key)) return "full";
  const rec = await saver.snapshot();
  if (!rec) return "not-now";
  const named: SaveRecord = { ...rec, name: key };
  const ok = await request<IDBValidKey>("readwrite", (s) => s.put(named, PREFIX + key));
  return ok !== null ? "ok" : "failed";
}

export async function deleteSlot(name: string): Promise<boolean> {
  const key = normalizeSlotName(name);
  if (!key) return false;
  const r = await request<undefined>("readwrite", (s) => s.delete(PREFIX + key));
  // delete resolves `undefined` on success; `request` maps that to null, so check the slot is gone.
  void r;
  return (await loadFrom(key)) === null;
}

/**
 * Make slot `name` the game to resume: the current autosave goes to "previous" (never silently
 * lost), the slot is written as the autosave, the live autosaver is silenced so it cannot overwrite
 * it, and (unless `reload` is false) the page reloads straight into it. The sim restores from the
 * checkpoint exactly as a "Continuar", so determinism and the order log carry over.
 */
export async function resumeSlot(name: string, reload = true): Promise<boolean> {
  const rec = await loadFrom(name);
  if (!rec) return false;
  currentAutosaver()?.dispose();
  const cur = await readSave("autosave");
  if (cur) await keepAsPrevious(cur);
  const ok = await writeSave({ ...rec, slot: "autosave", name: undefined });
  if (!ok) return false;
  if (reload && typeof window !== "undefined") {
    const url = new URL(window.location.href);
    url.searchParams.set("skip", "1");
    url.searchParams.set("resume", "1");
    url.searchParams.delete("day");
    // The world is built from the seed before the checkpoint is applied: keep them the same world.
    if (rec.summary.seed) url.searchParams.set("seed", rec.summary.seed);
    window.location.assign(url.toString());
  }
  return true;
}
