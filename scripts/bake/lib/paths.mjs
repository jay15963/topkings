// Filesystem layout of the bake pipeline.
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(here, "..", "..", "..");
export const RAW = path.join(ROOT, "data", "raw");
export const CACHE = path.join(ROOT, "data", "cache");
export const PREVIEWS = path.join(CACHE, "previews");
export const OUT = path.join(ROOT, "public", "data");
export const BAKE_DIR = path.resolve(here, "..");

for (const d of [RAW, CACHE, PREVIEWS, OUT]) fs.mkdirSync(d, { recursive: true });

export const raw = (...p) => path.join(RAW, ...p);
export const cache = (...p) => path.join(CACHE, ...p);
export const out = (...p) => path.join(OUT, ...p);
export const preview = (...p) => path.join(PREVIEWS, ...p);

/** mtime in ms, or 0 if missing. */
export function mtime(p) {
  try {
    return fs.statSync(p).mtimeMs;
  } catch {
    return 0;
  }
}

/**
 * True if every output exists and is newer than every input (inputs may include
 * source files of the step itself, so editing a step re-runs it).
 */
export function upToDate(outputs, inputs) {
  const outTimes = outputs.map(mtime);
  if (outTimes.some((t) => t === 0)) return false;
  const newestIn = Math.max(0, ...inputs.map(mtime));
  return Math.min(...outTimes) >= newestIn;
}
