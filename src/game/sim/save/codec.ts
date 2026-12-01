/**
 * Binary state codec for save/resume (docs/M2-SPEC.md §2.15). Owned by sim-crown.
 *
 * StateWriter appends little-endian values to a growable ArrayBuffer; StateReader consumes them in
 * the same order. Typed arrays are length-prefixed and copied byte-for-byte (no alignment needed:
 * the reader copies into the caller's array). Strings are UTF-8, length-prefixed. Pure TS (works
 * in the Worker and in Node), no allocation beyond the buffer growth.
 */
import type { StateReader, StateWriter } from "../types";

type CodecArray = Uint8Array | Uint16Array | Int32Array | Uint32Array | Float32Array | Float64Array;

/** Tag per typed-array kind (written before the length so a mismatched read fails loudly). */
function arrayTag(v: CodecArray): number {
  if (v instanceof Uint8Array) return 1;
  if (v instanceof Uint16Array) return 2;
  if (v instanceof Int32Array) return 3;
  if (v instanceof Uint32Array) return 4;
  if (v instanceof Float32Array) return 5;
  return 6;
}

const enc = typeof TextEncoder !== "undefined" ? new TextEncoder() : null;
const dec = typeof TextDecoder !== "undefined" ? new TextDecoder() : null;

export class BufferWriter implements StateWriter {
  private buf: ArrayBuffer;
  private view: DataView;
  private bytes: Uint8Array;
  private n = 0;

  constructor(initialBytes = 1 << 20) {
    this.buf = new ArrayBuffer(initialBytes);
    this.view = new DataView(this.buf);
    this.bytes = new Uint8Array(this.buf);
  }

  /** Bytes written so far. */
  get length(): number {
    return this.n;
  }

  private room(k: number): void {
    if (this.n + k <= this.buf.byteLength) return;
    let size = this.buf.byteLength * 2;
    while (size < this.n + k) size *= 2;
    const nb = new ArrayBuffer(size);
    new Uint8Array(nb).set(this.bytes.subarray(0, this.n));
    this.buf = nb;
    this.view = new DataView(nb);
    this.bytes = new Uint8Array(nb);
  }

  u8(v: number): void {
    this.room(1);
    this.view.setUint8(this.n, v);
    this.n += 1;
  }
  u16(v: number): void {
    this.room(2);
    this.view.setUint16(this.n, v, true);
    this.n += 2;
  }
  i32(v: number): void {
    this.room(4);
    this.view.setInt32(this.n, v, true);
    this.n += 4;
  }
  f32(v: number): void {
    this.room(4);
    this.view.setFloat32(this.n, v, true);
    this.n += 4;
  }
  f64(v: number): void {
    this.room(8);
    this.view.setFloat64(this.n, v, true);
    this.n += 8;
  }
  str(v: string): void {
    const b = enc ? enc.encode(v) : utf8Encode(v);
    this.i32(b.length);
    this.room(b.length);
    this.bytes.set(b, this.n);
    this.n += b.length;
  }
  array(v: CodecArray): void {
    this.u8(arrayTag(v));
    this.i32(v.length);
    const src = new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
    this.room(src.length);
    this.bytes.set(src, this.n);
    this.n += src.length;
  }

  /** A tight copy of what was written (the checkpoint's `state`, transferable). */
  finish(): ArrayBuffer {
    return this.buf.slice(0, this.n);
  }
}

export class BufferReader implements StateReader {
  private view: DataView;
  private bytes: Uint8Array;
  private n = 0;

  constructor(buf: ArrayBuffer) {
    this.view = new DataView(buf);
    this.bytes = new Uint8Array(buf);
  }

  get offset(): number {
    return this.n;
  }
  get remaining(): number {
    return this.bytes.length - this.n;
  }

  private need(k: number): void {
    if (this.n + k > this.bytes.length) throw new Error(`checkpoint truncated at byte ${this.n} (+${k})`);
  }

  u8(): number {
    this.need(1);
    return this.view.getUint8(this.n++);
  }
  u16(): number {
    this.need(2);
    const v = this.view.getUint16(this.n, true);
    this.n += 2;
    return v;
  }
  i32(): number {
    this.need(4);
    const v = this.view.getInt32(this.n, true);
    this.n += 4;
    return v;
  }
  f32(): number {
    this.need(4);
    const v = this.view.getFloat32(this.n, true);
    this.n += 4;
    return v;
  }
  f64(): number {
    this.need(8);
    const v = this.view.getFloat64(this.n, true);
    this.n += 8;
    return v;
  }
  str(): string {
    const len = this.i32();
    this.need(len);
    const b = this.bytes.subarray(this.n, this.n + len);
    this.n += len;
    return dec ? dec.decode(b) : utf8Decode(b);
  }
  arrayInto(into: CodecArray): void {
    const tag = this.u8();
    const len = this.i32();
    if (tag !== arrayTag(into) || len !== into.length) {
      throw new Error(`checkpoint array mismatch at byte ${this.n}: tag ${tag}/${arrayTag(into)}, length ${len}/${into.length}`);
    }
    const k = into.byteLength;
    this.need(k);
    new Uint8Array(into.buffer, into.byteOffset, k).set(this.bytes.subarray(this.n, this.n + k));
    this.n += k;
  }
  /** Length of the typed array that comes next (without consuming it): lets a module size its buffer first. */
  peekArrayLength(): number {
    this.need(5);
    return this.view.getInt32(this.n + 1, true);
  }
}

// Fallbacks for runtimes without TextEncoder (never hit in browsers / Node ≥ 11).
function utf8Encode(s: string): Uint8Array {
  const out: number[] = [];
  for (const ch of s) {
    const c = ch.codePointAt(0) ?? 0;
    if (c < 0x80) out.push(c);
    else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
    else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    else {
      out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    }
  }
  return Uint8Array.from(out);
}
function utf8Decode(b: Uint8Array): string {
  let s = "";
  for (let i = 0; i < b.length; ) {
    const c = b[i++];
    if (c < 0x80) s += String.fromCodePoint(c);
    else if (c < 0xe0) s += String.fromCodePoint(((c & 31) << 6) | (b[i++] & 63));
    else if (c < 0xf0) s += String.fromCodePoint(((c & 15) << 12) | ((b[i++] & 63) << 6) | (b[i++] & 63));
    else s += String.fromCodePoint(((c & 7) << 18) | ((b[i++] & 63) << 12) | ((b[i++] & 63) << 6) | (b[i++] & 63));
  }
  return s;
}

// ---- small helpers for module codecs ----

/** Write a JSON-able value (rare, small structures only: never hot data). */
export function writeJson(w: StateWriter, v: unknown): void {
  w.str(JSON.stringify(v));
}
export function readJson<T>(r: StateReader): T {
  return JSON.parse(r.str()) as T;
}
