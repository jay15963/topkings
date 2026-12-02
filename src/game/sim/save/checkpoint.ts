/**
 * Checkpoint assembly (docs/M2-SPEC.md §2.15): the whole sim state at a day boundary, module blobs in
 * the fixed order field → society → war → crown, each framed (magic, version, byte length) so a
 * mismatch is detected instead of mis-read. Owned by sim-crown.
 *
 * Every stateful module owns its codec; a missing codec makes the checkpoint UNSUPPORTED (an honest
 * failure instead of a save that would resume into a different world).
 */
import type { SimCheckpoint, StateCodec, StateWriter } from "../types";
import { BufferReader, BufferWriter } from "./codec";

/** "TKSV" little-endian. */
const MAGIC = 0x56534b54;
export const CHECKPOINT_FORMAT = 1 as const;

export const CHECKPOINT_MODULES = ["field", "society", "war", "crown", "lume", "timelapse", "eras", "faith", "ideas", "economy", "fog"] as const;
/** Modules appended after a checkpoint format shipped: an older checkpoint without them loads (fresh state). */
const LATE_MODULES: readonly string[] = ["lume", "timelapse", "eras", "faith", "ideas", "economy", "fog"];
const absentIn = (cp: SimCheckpoint, i: number): boolean => i >= cp.versions.length && LATE_MODULES.includes(CHECKPOINT_MODULES[i]);
export type CheckpointModule = (typeof CHECKPOINT_MODULES)[number];

/** A checkpoint could not be written or read (version/seed mismatch, missing codec, truncated). */
export class CheckpointError extends Error {
  readonly code: "unsupported" | "mismatch" | "corrupt";
  constructor(code: "unsupported" | "mismatch" | "corrupt", message: string) {
    super(message);
    this.code = code;
  }
}

export interface CheckpointParts {
  seed: string;
  protocol: number;
  day: number;
  checksum: number;
  /** Simulation-level scalars (day bookkeeping), written in the header. */
  header: { lastChecksum: number };
  codecs: Record<CheckpointModule, StateCodec | null | undefined>;
}

/** Missing codecs (empty = a checkpoint can be written). */
export function missingCodecs(codecs: CheckpointParts["codecs"]): CheckpointModule[] {
  return CHECKPOINT_MODULES.filter((m) => !codecs[m]);
}

/** Per-module timings of the last write/read (ms; diagnostics only, never read by the sim). */
export const checkpointTimings: { save: Record<string, number>; load: Record<string, number>; bytes: Record<string, number> } = { save: {}, load: {}, bytes: {} };
const clock = () => (typeof performance !== "undefined" ? performance.now() : 0);

/**
 * A codec may expose its save as SLICES (a generator that yields between chunks of work), so the
 * worker can spread one checkpoint over several steps of ≤ CHECKPOINT_STEP_MS each (§2.12: no single
 * worker step > 10 ms). Optional; codecs without it are saved in one chunk. Same bytes either way.
 */
export interface SlicedCodec extends StateCodec {
  saveSlices?(w: StateWriter): Generator<void, void, void>;
}

/** Soft budget of one checkpoint step in the worker (ms). */
export const CHECKPOINT_STEP_MS = 4;

/**
 * The checkpoint as a generator: yields between the chunks of sliced codecs and `true` between modules.
 * Nothing may change the sim state between the first and the last step (the worker holds the days and
 * defers orders while a checkpoint is in flight).
 */
export function* checkpointSteps(parts: CheckpointParts, log: readonly SimCheckpoint["log"][number][]): Generator<boolean | void, SimCheckpoint, void> {
  const miss = missingCodecs(parts.codecs);
  if (miss.length) throw new CheckpointError("unsupported", `checkpoint: no codec for ${miss.join(", ")} yet`);
  const w = new BufferWriter(4 << 20);
  w.i32(MAGIC);
  w.i32(CHECKPOINT_FORMAT);
  w.str(parts.seed);
  w.i32(parts.day);
  w.f64(parts.header.lastChecksum);
  const versions: number[] = [];
  for (const m of CHECKPOINT_MODULES) {
    const c = parts.codecs[m] as SlicedCodec;
    versions.push(c.version);
    let ms = 0;
    let t0 = clock();
    const sub = new BufferWriter(1 << 16);
    if (typeof c.saveSlices === "function") {
      const it = c.saveSlices(sub);
      while (!it.next().done) {
        ms += clock() - t0;
        yield;
        t0 = clock();
      }
    } else c.save(sub);
    const blob = new Uint8Array(sub.finish());
    checkpointTimings.save[m] = ms + clock() - t0;
    checkpointTimings.bytes[m] = blob.length;
    w.str(m);
    w.i32(c.version);
    w.array(blob);
    // `true` = a module boundary: the next chunk is a new kind of work (cold JIT on the first save of
    // a session), so a stepper should end its step here rather than predict it from the last chunks.
    yield true;
  }
  w.i32(MAGIC);
  return {
    format: CHECKPOINT_FORMAT,
    protocol: parts.protocol,
    seed: parts.seed,
    day: parts.day,
    checksum: parts.checksum >>> 0,
    versions,
    state: w.finish(),
    log: log.slice(),
    savedAt: 0,
  };
}

/** The whole checkpoint at once (harness, tests). */
export function writeCheckpoint(parts: CheckpointParts, log: readonly SimCheckpoint["log"][number][]): SimCheckpoint {
  const it = checkpointSteps(parts, log);
  for (;;) {
    const r = it.next();
    if (r.done) return r.value;
  }
}

/** Validate the envelope against this build before touching any module (no partial loads). */
export function checkCheckpoint(cp: SimCheckpoint, seed: string, protocol: number, codecs: CheckpointParts["codecs"]): void {
  if (!cp || cp.format !== CHECKPOINT_FORMAT) throw new CheckpointError("mismatch", "checkpoint: unknown format");
  if (cp.protocol !== protocol) throw new CheckpointError("mismatch", `checkpoint: protocol ${cp.protocol} ≠ ${protocol}`);
  if (cp.seed.trim().toUpperCase() !== seed) throw new CheckpointError("mismatch", `checkpoint: seed ${cp.seed} ≠ ${seed}`);
  const miss = missingCodecs(codecs);
  if (miss.length) throw new CheckpointError("unsupported", `checkpoint: no codec for ${miss.join(", ")} yet`);
  CHECKPOINT_MODULES.forEach((m, i) => {
    if (absentIn(cp, i)) return;
    const v = (codecs[m] as StateCodec).version;
    if (cp.versions[i] !== v) throw new CheckpointError("mismatch", `checkpoint: ${m} codec v${cp.versions[i]} ≠ v${v}`);
  });
}

/** Read the modules back in order. Returns the header scalars. Throws CheckpointError on any mismatch. */
export function readCheckpoint(cp: SimCheckpoint, codecs: CheckpointParts["codecs"]): { day: number; lastChecksum: number } {
  const r = new BufferReader(cp.state);
  try {
    if (r.i32() !== MAGIC || r.i32() !== CHECKPOINT_FORMAT) throw new CheckpointError("corrupt", "checkpoint: bad header");
    r.str();
    const day = r.i32();
    const lastChecksum = r.f64();
    for (let i = 0; i < CHECKPOINT_MODULES.length; i++) {
      const m = CHECKPOINT_MODULES[i];
      if (absentIn(cp, i)) continue;
      const name = r.str();
      const v = r.i32();
      const c = codecs[m] as StateCodec;
      if (name !== m || v !== c.version) throw new CheckpointError("mismatch", `checkpoint: expected ${m} v${c.version}, found ${name} v${v}`);
      const blob = new Uint8Array(r.peekArrayLength());
      r.arrayInto(blob);
      const sub = new BufferReader(blob.buffer);
      const t0 = clock();
      c.load(sub);
      checkpointTimings.load[m] = clock() - t0;
      if (sub.remaining !== 0) throw new CheckpointError("corrupt", `checkpoint: ${m} left ${sub.remaining} bytes unread`);
    }
    if (r.i32() !== MAGIC) throw new CheckpointError("corrupt", "checkpoint: bad trailer");
    return { day, lastChecksum };
  } catch (err) {
    if (err instanceof CheckpointError) throw err;
    throw new CheckpointError("corrupt", err instanceof Error ? err.message : String(err));
  }
}
