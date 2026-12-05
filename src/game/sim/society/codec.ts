/**
 * Save/resume codecs (docs/M2-SPEC.md §2.15), owned by sim-war: the society codec and a small
 * object-graph writer/reader shared with the war module.
 *
 * The graph codec walks plain JS state (objects, arrays, Map, Set, typed arrays, primitives) in a
 * fixed order (insertion order of keys / Map entries) and keeps shared references (a Polity in
 * `alive`, `pol` and an ArrivalRec; a Settlement in `setl`, `setlById` and `p.capital`), so the
 * restored graph is the same graph. Restored Map/Set insertion order = saved order, hence every
 * later iteration (and so every checksum) is identical.
 *
 * Society: every own field of SocietyEngine except the world handle, hooks, static grids recomputed
 * by init() (density, ruggedness, food, nascente proximity, playable list, blocked cells) and pure
 * per-call scratch. The lazily refreshed caches (emitter replay, mobile list, region-class counts)
 * ARE saved with their dirty flags: a cache that is legitimately stale in the running game must
 * stay exactly as stale after a resume, or the history drifts. Language word
 * caches are saved (they also hold split ethnonyms that word() cannot rebuild). The RNG has no state to save: the society derives a fresh
 * stream per (purpose, ids, day) from the world seed.
 */
import type { StateCodec, StateReader, StateWriter } from "../types";
import type { SocietyEngine } from "./engine";

const T_UNDEF = 0;
const T_NULL = 1;
const T_FALSE = 2;
const T_TRUE = 3;
const T_I32 = 4;
const T_F64 = 5;
const T_STR = 6;
const T_ARR = 7;
/** 8 (T_OBJ, keys inline) is retired: every object travels with a shape. */
const T_MAP = 9;
const T_SET = 10;
const T_REF = 11;
const T_TYPED = 12;
/** A string seen for the first time (gets the next string id) / a repeated string. */
const T_STR_NEW = 13;
const T_STR_REF = 14;
/** A plain object whose key list (shape) is new / already known (keys written once per shape). */
const T_OBJ_NEW_SHAPE = 15;
const T_OBJ_SHAPE = 16;

type Typed = Uint8Array | Uint16Array | Int32Array | Uint32Array | Float32Array | Float64Array | Int16Array | Int8Array;

function typedKind(v: Typed): number {
  if (v instanceof Uint8Array) return 1;
  if (v instanceof Uint16Array) return 2;
  if (v instanceof Int32Array) return 3;
  if (v instanceof Uint32Array) return 4;
  if (v instanceof Float32Array) return 5;
  if (v instanceof Float64Array) return 6;
  if (v instanceof Int16Array) return 7;
  return 8;
}
function makeTyped(kind: number, n: number): Typed {
  switch (kind) {
    case 1:
      return new Uint8Array(n);
    case 2:
      return new Uint16Array(n);
    case 3:
      return new Int32Array(n);
    case 4:
      return new Uint32Array(n);
    case 5:
      return new Float32Array(n);
    case 6:
      return new Float64Array(n);
    case 7:
      return new Int16Array(n);
    default:
      return new Int8Array(n);
  }
}

/**
 * Growable little-endian byte buffer of the graph codec. The graph is encoded here first (no call per
 * value through the StateWriter interface) and handed to the StateWriter as ONE byte array.
 */
class Enc {
  buf = new Uint8Array(1 << 20);
  dv = new DataView(this.buf.buffer);
  n = 0;
  room(k: number): void {
    if (this.n + k <= this.buf.length) return;
    let size = this.buf.length * 2;
    while (size < this.n + k) size *= 2;
    const nb = new Uint8Array(size);
    nb.set(this.buf.subarray(0, this.n));
    this.buf = nb;
    this.dv = new DataView(nb.buffer);
  }
  u8(v: number): void {
    if (this.n + 1 > this.buf.length) this.room(1);
    this.buf[this.n++] = v;
  }
  i32(v: number): void {
    if (this.n + 4 > this.buf.length) this.room(4);
    this.dv.setInt32(this.n, v, true);
    this.n += 4;
  }
  f64(v: number): void {
    if (this.n + 8 > this.buf.length) this.room(8);
    this.dv.setFloat64(this.n, v, true);
    this.n += 8;
  }
  /** UTF-8, byte-length prefixed (ASCII fast path; strings are interned, each written once). */
  str(v: string): void {
    const len = v.length;
    this.room(4 + len * 3);
    const b = this.buf;
    const at = this.n;
    let n = at + 4;
    for (let i = 0; i < len; i++) {
      let c = v.charCodeAt(i);
      if (c < 0x80) b[n++] = c;
      else if (c < 0x800) {
        b[n++] = 0xc0 | (c >> 6);
        b[n++] = 0x80 | (c & 63);
      } else {
        if (c >= 0xd800 && c < 0xdc00 && i + 1 < len) {
          const d = v.charCodeAt(i + 1);
          if (d >= 0xdc00 && d < 0xe000) {
            c = 0x10000 + ((c - 0xd800) << 10) + (d - 0xdc00);
            i++;
            b[n++] = 0xf0 | (c >> 18);
            b[n++] = 0x80 | ((c >> 12) & 63);
            b[n++] = 0x80 | ((c >> 6) & 63);
            b[n++] = 0x80 | (c & 63);
            continue;
          }
        }
        b[n++] = 0xe0 | (c >> 12);
        b[n++] = 0x80 | ((c >> 6) & 63);
        b[n++] = 0x80 | (c & 63);
      }
    }
    this.dv.setInt32(at, n - at - 4, true);
    this.n = n;
  }
  bytes(src: Uint8Array): void {
    this.room(src.length);
    this.buf.set(src, this.n);
    this.n += src.length;
  }
  /** Hand the encoded bytes to the StateWriter (length-prefixed). */
  flush(w: StateWriter): void {
    w.i32(this.n);
    w.array(this.buf.subarray(0, this.n));
  }
}

const utf8 = new TextDecoder();

class Dec {
  buf: Uint8Array;
  dv: DataView;
  p = 0;
  constructor(r: StateReader) {
    const n = r.i32();
    this.buf = new Uint8Array(n);
    r.arrayInto(this.buf);
    this.dv = new DataView(this.buf.buffer);
  }
  u8(): number {
    return this.buf[this.p++];
  }
  i32(): number {
    const v = this.dv.getInt32(this.p, true);
    this.p += 4;
    return v;
  }
  f64(): number {
    const v = this.dv.getFloat64(this.p, true);
    this.p += 8;
    return v;
  }
  str(): string {
    const len = this.i32();
    const p0 = this.p;
    this.p += len;
    const b = this.buf;
    // Short ASCII strings (most names/keys) without the TextDecoder call overhead.
    if (len <= 24) {
      let out = "";
      for (let i = p0; i < p0 + len; i++) {
        const c = b[i];
        if (c >= 0x80) return utf8.decode(b.subarray(p0, p0 + len));
        out += String.fromCharCode(c);
      }
      return out;
    }
    return utf8.decode(b.subarray(p0, p0 + len));
  }
  bytesInto(dst: Uint8Array): void {
    dst.set(this.buf.subarray(this.p, this.p + dst.length));
    this.p += dst.length;
  }
}

/** Small non-negative integer (0..255): tag + 1 byte. */
const T_U8 = 17;

/**
 * Object graph writer. Shapes (key lists) are matched by comparing key arrays (interned property
 * names → pointer compares), bucketed by the first key: no string building per object.
 */
export class GraphWriter {
  private ids = new Map<object, number>();
  private strs = new Map<string, number>();
  private shapeList: string[][] = [];
  private shapeByFirst = new Map<string, number[]>();
  readonly enc = new Enc();

  /** Encode a whole value graph and write it to `w` as one length-prefixed byte array. */
  static write(w: StateWriter, v: unknown): void {
    const g = new GraphWriter();
    g.value(v);
    g.enc.flush(w);
  }

  private shapeOf(keys: string[]): number {
    const first = keys.length ? keys[0] : "";
    let bucket = this.shapeByFirst.get(first);
    if (bucket) {
      outer: for (let b = 0; b < bucket.length; b++) {
        const sk = this.shapeList[bucket[b]];
        if (sk.length !== keys.length) continue;
        for (let i = 1; i < sk.length; i++) if (sk[i] !== keys[i]) continue outer;
        return bucket[b];
      }
    } else {
      bucket = [];
      this.shapeByFirst.set(first, bucket);
    }
    return -1 - bucket.length;
  }

  /** Byte mark of the last slice boundary (valueSliced). */
  private mark = 0;

  /**
   * Exactly the bytes of value(v), but as a generator that yields between the elements of containers
   * (Array / Map / Set / plain object) down to `depth` levels, once at least `chunk` bytes were written
   * since the previous yield. Nothing may mutate the graph between the first and the last step.
   */
  *valueSliced(v: unknown, depth: number, chunk: number): Generator<void, void, void> {
    if (!this.sliceable(v, depth)) {
      this.value(v);
      if (this.enc.n - this.mark >= chunk) {
        this.mark = this.enc.n;
        yield;
      }
      return;
    }
    const w = this.enc;
    const obj = v as object;
    this.ids.set(obj, this.ids.size);
    const d = depth - 1;
    // Children: containers worth slicing recurse (one generator each); everything else is written
    // inline with the chunk check (no generator per leaf).
    if (Array.isArray(obj)) {
      w.u8(T_ARR);
      w.i32(obj.length);
      for (let i = 0; i < obj.length; i++) {
        const x = obj[i];
        if (this.sliceable(x, d)) yield* this.valueSliced(x, d, chunk);
        else {
          this.value(x);
          if (w.n - this.mark >= chunk) {
            this.mark = w.n;
            yield;
          }
        }
      }
      return;
    }
    if (obj instanceof Map) {
      w.u8(T_MAP);
      w.i32(obj.size);
      for (const [k, x] of obj) {
        this.value(k);
        if (this.sliceable(x, d)) yield* this.valueSliced(x, d, chunk);
        else {
          this.value(x);
          if (w.n - this.mark >= chunk) {
            this.mark = w.n;
            yield;
          }
        }
      }
      return;
    }
    if (obj instanceof Set) {
      w.u8(T_SET);
      w.i32(obj.size);
      for (const x of obj) {
        if (this.sliceable(x, d)) yield* this.valueSliced(x, d, chunk);
        else {
          this.value(x);
          if (w.n - this.mark >= chunk) {
            this.mark = w.n;
            yield;
          }
        }
      }
      return;
    }
    const keys = Object.keys(obj);
    this.writeShape(keys);
    const o = obj as Record<string, unknown>;
    for (let i = 0; i < keys.length; i++) {
      const x = o[keys[i]];
      if (this.sliceable(x, d)) yield* this.valueSliced(x, d, chunk);
      else {
        this.value(x);
        if (w.n - this.mark >= chunk) {
          this.mark = w.n;
          yield;
        }
      }
    }
  }

  /** A container not yet written, big enough to be worth slicing into (≥ 64 entries), above depth 0. */
  private sliceable(v: unknown, depth: number): boolean {
    if (depth <= 0 || v === null || typeof v !== "object" || ArrayBuffer.isView(v) || this.ids.has(v)) return false;
    if (Array.isArray(v)) return v.length >= 64;
    if (v instanceof Map || v instanceof Set) return v.size >= 64;
    return depth >= 2;
  }

  private writeShape(keys: string[]): void {
    const w = this.enc;
    const shape = this.shapeOf(keys);
    if (shape >= 0) {
      w.u8(T_OBJ_SHAPE);
      w.i32(shape);
    } else {
      w.u8(T_OBJ_NEW_SHAPE);
      w.i32(keys.length);
      for (const k of keys) w.str(k);
      const id = this.shapeList.length;
      this.shapeList.push(keys);
      this.shapeByFirst.get(keys.length ? keys[0] : "")!.push(id);
    }
  }

  value(v: unknown): void {
    const w = this.enc;
    if (v === undefined || typeof v === "function") return w.u8(T_UNDEF);
    if (v === null) return w.u8(T_NULL);
    if (v === false) return w.u8(T_FALSE);
    if (v === true) return w.u8(T_TRUE);
    if (typeof v === "number") {
      if (Number.isInteger(v) && v >= -2147483648 && v <= 2147483647 && !(v === 0 && 1 / v < 0)) {
        if (v >= 0 && v <= 255) {
          w.u8(T_U8);
          w.u8(v);
        } else {
          w.u8(T_I32);
          w.i32(v);
        }
      } else {
        w.u8(T_F64);
        w.f64(v);
      }
      return;
    }
    if (typeof v === "string") {
      const sid = this.strs.get(v);
      if (sid !== undefined) {
        w.u8(T_STR_REF);
        w.i32(sid);
      } else {
        w.u8(T_STR_NEW);
        w.str(v);
        this.strs.set(v, this.strs.size);
      }
      return;
    }
    if (typeof v !== "object") throw new Error(`graph codec: unsupported ${typeof v}`);
    const seen = this.ids.get(v);
    if (seen !== undefined) {
      w.u8(T_REF);
      w.i32(seen);
      return;
    }
    this.ids.set(v, this.ids.size);
    if (ArrayBuffer.isView(v)) {
      const t = v as Typed;
      w.u8(T_TYPED);
      w.u8(typedKind(t));
      w.i32(t.length);
      w.bytes(new Uint8Array(t.buffer, t.byteOffset, t.byteLength));
      return;
    }
    if (Array.isArray(v)) {
      w.u8(T_ARR);
      w.i32(v.length);
      for (let i = 0; i < v.length; i++) this.value(v[i]);
      return;
    }
    if (v instanceof Map) {
      w.u8(T_MAP);
      w.i32(v.size);
      for (const [k, x] of v) {
        this.value(k);
        this.value(x);
      }
      return;
    }
    if (v instanceof Set) {
      w.u8(T_SET);
      w.i32(v.size);
      for (const x of v) this.value(x);
      return;
    }
    const keys = Object.keys(v);
    this.writeShape(keys);
    const o = v as Record<string, unknown>;
    for (let i = 0; i < keys.length; i++) this.value(o[keys[i]]);
  }
}

export class GraphReader {
  private objs: unknown[] = [];
  private strs: string[] = [];
  private shapes: string[][] = [];
  /**
   * One FAST template object per shape (JSON.parse builds fast-mode objects). Every object of the
   * shape is a spread clone of it, so all share one hidden class with in-object slots. Building them
   * as `{}` + keyed stores put every object of > ~16 keys (polities, settlements, infos) in
   * DICTIONARY mode: a restored world ran 2.3x slower (sim-crown probe, scripts/sim/probeResumePerf.ts).
   */
  private tpls: object[] = [];
  private r: Dec;
  constructor(r: StateReader) {
    this.r = new Dec(r);
  }

  /** Read a graph written by GraphWriter.write. */
  static read(r: StateReader): unknown {
    return new GraphReader(r).value();
  }

  value(): unknown {
    const r = this.r;
    const t = r.u8();
    switch (t) {
      case T_UNDEF:
        return undefined;
      case T_NULL:
        return null;
      case T_FALSE:
        return false;
      case T_TRUE:
        return true;
      case T_U8:
        return r.u8();
      case T_I32:
        return r.i32();
      case T_F64:
        return r.f64();
      case T_STR:
        return r.str();
      case T_STR_NEW: {
        const v = r.str();
        this.strs.push(v);
        return v;
      }
      case T_STR_REF:
        return this.strs[r.i32()];
      case T_OBJ_NEW_SHAPE:
      case T_OBJ_SHAPE: {
        let si: number;
        if (t === T_OBJ_SHAPE) si = r.i32();
        else {
          const n = r.i32();
          const ks: string[] = [];
          for (let i = 0; i < n; i++) ks.push(r.str());
          si = this.shapes.length;
          this.shapes.push(ks);
          this.tpls.push(JSON.parse(JSON.stringify(Object.fromEntries(ks.map((k) => [k, null])))) as object);
        }
        const keys = this.shapes[si];
        const o: Record<string, unknown> = { ...this.tpls[si] };
        this.objs.push(o);
        for (let i = 0; i < keys.length; i++) o[keys[i]] = this.value();
        return o;
      }
      case T_REF:
        return this.objs[r.i32()];
      case T_TYPED: {
        const kind = r.u8();
        const n = r.i32();
        const a = makeTyped(kind, n);
        this.objs.push(a);
        r.bytesInto(new Uint8Array(a.buffer, a.byteOffset, a.byteLength));
        return a;
      }
      case T_ARR: {
        const n = r.i32();
        // push, not `new Array(n)` + a[i]: PACKED elements (HOLEY arrays slow every engine loop).
        const a: unknown[] = [];
        this.objs.push(a);
        for (let i = 0; i < n; i++) a.push(this.value());
        return a;
      }
      case T_MAP: {
        const n = r.i32();
        const m = new Map<unknown, unknown>();
        this.objs.push(m);
        for (let i = 0; i < n; i++) {
          const k = this.value();
          m.set(k, this.value());
        }
        return m;
      }
      case T_SET: {
        const n = r.i32();
        const s = new Set<unknown>();
        this.objs.push(s);
        for (let i = 0; i < n; i++) s.add(this.value());
        return s;
      }
      default:
        throw new Error(`graph codec: bad tag ${t}`);
    }
  }
}

/** Engine fields never saved: the world handle, hooks, static grids (init) and scratch. */
const SOCIETY_SKIP = new Set([
  "world",
  "base",
  "loreSeed",
  "warTerms",
  "capFocus",
  "capFed",
  "density",
  "rugged",
  "food3",
  "nearNascente",
  "playable",
  "blocked",
  "fertAcc",
  "foreignAcc",
  "tdTargets",
  "tdOut",
  "nb",
  "arrFront",
  "arrPick",
  "arrPickK",
  "terr",
  "terrFix",
  "revoltHooks",
  "govSeats",
  "termScratch",
  "garrMonth",
  "revoltTop",
]);

/** Large SIM_CELLS planes: written raw and read into the existing arrays. */
const SOCIETY_PLANES = new Set(["cultureField", "occ", "polCulture", "polFrag", "cityOf"]);

export const SOCIETY_CODEC_VERSION = 2;

/**
 * Run-length encoding of an integer plane: [value, count, value, count, …]. One pass, and one copy
 * of the loop per array type (a shared loop over Uint16Array | Int32Array goes megamorphic and was
 * the slowest part of the save).
 */
function rle(a: Uint16Array | Int32Array): Int32Array {
  return a instanceof Uint16Array ? rle16(a) : rle32(a);
}
function rle16(a: Uint16Array): Int32Array {
  let out: Int32Array = new Int32Array(8192);
  let k = 0;
  let prev = a[0];
  let cnt = 1;
  for (let i = 1; i < a.length; i++) {
    const v = a[i];
    if (v === prev) {
      cnt++;
      continue;
    }
    if (k + 2 > out.length) out = grow(out);
    out[k++] = prev;
    out[k++] = cnt;
    prev = v;
    cnt = 1;
  }
  if (k + 2 > out.length) out = grow(out);
  out[k++] = prev;
  out[k++] = cnt;
  return out.subarray(0, k);
}
function rle32(a: Int32Array): Int32Array {
  let out: Int32Array = new Int32Array(8192);
  let k = 0;
  let prev = a[0];
  let cnt = 1;
  for (let i = 1; i < a.length; i++) {
    const v = a[i];
    if (v === prev) {
      cnt++;
      continue;
    }
    if (k + 2 > out.length) out = grow(out);
    out[k++] = prev;
    out[k++] = cnt;
    prev = v;
    cnt = 1;
  }
  if (k + 2 > out.length) out = grow(out);
  out[k++] = prev;
  out[k++] = cnt;
  return out.subarray(0, k);
}
function grow(a: Int32Array): Int32Array {
  const b = new Int32Array(a.length * 2);
  b.set(a);
  return b;
}
function unrle(runs: Int32Array, into: Uint16Array | Int32Array): void {
  let p = 0;
  for (let k = 0; k < runs.length; k += 2) {
    into.fill(runs[k], p, p + runs[k + 1]);
    p += runs[k + 1];
  }
  if (p !== into.length) throw new Error(`society codec: plane length ${p}/${into.length}`);
}

/** Bytes of graph output between two slices of the society save (≈ 1 ms of work on desktop). */
const SAVE_CHUNK_BYTES = 16 << 10;

export function createSocietyCodec(e: SocietyEngine): StateCodec & { saveSlices(w: StateWriter): Generator<void, void, void> } {
  const self = e as unknown as Record<string, unknown>;
  const fields = () => Object.keys(self).filter((k) => !SOCIETY_SKIP.has(k) && typeof self[k] !== "function");
  /**
   * The save as steps (docs/M2-SPEC.md §2.12: no worker step > 10 ms): yields after each raw plane
   * and every SAVE_CHUNK_BYTES of graph output. `sliced` = false runs the same code without yields
   * (save()); both write the same bytes.
   */
  function* steps(w: StateWriter, sliced: boolean): Generator<void, void, void> {
    const keys = fields();
    // Key list + raw planes through the StateWriter; every other field goes into ONE graph blob
    // (shared references across fields keep working: one writer for all of them).
    const g = new GraphWriter();
    w.i32(keys.length);
    for (const k of keys) {
      w.str(k);
      const v = self[k];
      if (SOCIETY_PLANES.has(k)) {
        const plane = v as Uint16Array | Int32Array | Float32Array;
        if (plane instanceof Float32Array) {
          w.u8(1);
          w.array(plane);
        } else {
          const runs = rle(plane);
          w.u8(2);
          w.i32(runs.length);
          w.array(runs);
        }
        if (sliced) yield;
      } else {
        w.u8(0);
        if (sliced) yield* g.valueSliced(v, 3, SAVE_CHUNK_BYTES);
        else g.value(v);
      }
    }
    g.enc.flush(w);
  }
  return {
    version: SOCIETY_CODEC_VERSION,
    save(w: StateWriter) {
      const it = steps(w, false);
      while (!it.next().done);
    },
    saveSlices(w: StateWriter) {
      return steps(w, true);
    },
    load(r: StateReader) {
      const n = r.i32();
      const graphKeys: string[] = [];
      for (let i = 0; i < n; i++) {
        const k = r.str();
        const raw = r.u8();
        if (raw === 1) {
          r.arrayInto(self[k] as Uint16Array | Int32Array | Float32Array);
          continue;
        }
        if (raw === 2) {
          const runs = new Int32Array(r.i32());
          r.arrayInto(runs);
          unrle(runs, self[k] as Uint16Array | Int32Array);
          continue;
        }
        graphKeys.push(k);
      }
      const g = new GraphReader(r);
      for (const k of graphKeys) {
        const v = g.value();
        const cur = self[k];
        if (ArrayBuffer.isView(cur) && ArrayBuffer.isView(v) && (cur as Typed).length === (v as Typed).length) (cur as Typed).set(v as Typed);
        else self[k] = v;
      }
      // The no-found mask is not saved: rebuild it from the LOADED Rascunhos (same as init for the same state).
      e.rebuildBlocked();
    },
  };
}
