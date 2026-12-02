/**
 * Named save slots for the "Salvar / Carregar" menu (ui-audio, M3). Same IndexedDB database and store
 * as the autosave (src/game/save/autosave.ts), keys `named:<name>`. Loading copies the slot into the
 * autosave slot, silences the live autosaver and reloads with `?skip=1&resume=1` (GameRoot already
 * resumes that path), so no new glue is needed.
 */
import {
  keepAsPrevious,
  currentAutosaver,
  readSave,
  saveDb,
  SAVE_STORE,
  writeSave,
  type SaveRecord,
  type SaveSlot,
  type SaveSummary,
} from "@/game/save/autosave";

export const NAMED_PREFIX = "named:";
export const MAX_SLOTS = 8;

export interface NamedSlot {
  key: string;
  name: string;
  summary: SaveSummary;
}

function req<T>(
  run: (s: IDBObjectStore) => IDBRequest<T>,
  mode: IDBTransactionMode = "readonly",
): Promise<T | null> {
  return saveDb().then(
    (db) =>
      new Promise<T | null>((resolve) => {
        if (!db) return resolve(null);
        try {
          const t = db.transaction(SAVE_STORE, mode);
          const r = run(t.objectStore(SAVE_STORE));
          t.oncomplete = () => resolve(r.result ?? null);
          t.onerror = () => resolve(null);
          t.onabort = () => resolve(null);
        } catch {
          resolve(null);
        }
      }),
  );
}

export async function listSlots(): Promise<NamedSlot[]> {
  const keys = ((await req((s) => s.getAllKeys())) ?? []).filter(
    (k): k is string => typeof k === "string" && k.startsWith(NAMED_PREFIX),
  );
  const out: NamedSlot[] = [];
  for (const key of keys) {
    const rec = await readSave(key as SaveSlot);
    if (rec)
      out.push({
        key,
        name: rec.name ?? key.slice(NAMED_PREFIX.length),
        summary: rec.summary,
      });
  }
  return out.sort((a, b) => b.summary.savedAt - a.summary.savedAt);
}

/** Save the running game under `name`. Null = not allowed now (no people yet, halt, game over). */
export async function saveNamed(name: string): Promise<boolean | null> {
  const saver = currentAutosaver();
  if (!saver) return null;
  const rec = await saver.snapshot();
  if (!rec) return null;
  const clean = name.trim().slice(0, 28) || "Sem nome";
  return writeSave({
    ...rec,
    slot: `${NAMED_PREFIX}${clean}` as SaveSlot,
    name: clean,
  });
}

export async function deleteNamed(key: string): Promise<void> {
  await req((s) => s.delete(key), "readwrite");
}

export async function loadNamed(key: string): Promise<boolean> {
  const rec: SaveRecord | null = await readSave(key as SaveSlot);
  if (!rec) return false;
  currentAutosaver()?.dispose();
  // The game being replaced goes to "previous" (never silently lost).
  const cur = await readSave("autosave");
  if (cur) await keepAsPrevious(cur);
  const ok = await writeSave({ ...rec, slot: "autosave", name: undefined });
  if (!ok) return false;
  const url = new URL(window.location.href);
  url.searchParams.set("skip", "1");
  url.searchParams.set("resume", "1");
  url.searchParams.delete("day");
  // The world is built from the seed before the checkpoint is applied: keep them the same world.
  if (rec.summary?.seed) url.searchParams.set("seed", rec.summary.seed);
  window.location.assign(url.toString());
  return true;
}
