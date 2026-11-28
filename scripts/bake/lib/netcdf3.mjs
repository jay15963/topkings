// Minimal NetCDF-3 (classic CDF-1 and 64-bit-offset CDF-2) reader. Big-endian, record vars supported.
import fs from "node:fs";

const TYPES = { 1: ["i8", 1], 2: ["char", 1], 3: ["i16", 2], 4: ["i32", 4], 5: ["f32", 4], 6: ["f64", 8] };

class Reader {
  constructor(buf) {
    this.b = buf;
    this.dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    this.o = 0;
  }
  u32() {
    const v = this.dv.getUint32(this.o);
    this.o += 4;
    return v;
  }
  i32() {
    const v = this.dv.getInt32(this.o);
    this.o += 4;
    return v;
  }
  u64() {
    const hi = this.dv.getUint32(this.o);
    const lo = this.dv.getUint32(this.o + 4);
    this.o += 8;
    return hi * 2 ** 32 + lo;
  }
  pad() {
    this.o = (this.o + 3) & ~3;
  }
  name() {
    const n = this.u32();
    const s = this.b.subarray(this.o, this.o + n).toString("utf8");
    this.o += n;
    this.pad();
    return s;
  }
  values(type, n) {
    const [t, sz] = TYPES[type];
    let out;
    if (t === "char") out = this.b.subarray(this.o, this.o + n).toString("latin1").replace(/\0+$/, "");
    else {
      out = [];
      for (let i = 0; i < n; i++) {
        const p = this.o + i * sz;
        out.push(
          t === "i8"
            ? this.dv.getInt8(p)
            : t === "i16"
              ? this.dv.getInt16(p)
              : t === "i32"
                ? this.dv.getInt32(p)
                : t === "f32"
                  ? this.dv.getFloat32(p)
                  : this.dv.getFloat64(p),
        );
      }
      if (out.length === 1) out = out[0];
    }
    this.o += n * sz;
    this.pad();
    return out;
  }
  attrs() {
    const tag = this.u32();
    const n = this.u32();
    const a = {};
    if (tag === 0 && n === 0) return a;
    for (let i = 0; i < n; i++) {
      const name = this.name();
      const type = this.u32();
      const cnt = this.u32();
      a[name] = this.values(type, cnt);
    }
    return a;
  }
}

/** Parse the header; returns {dims, attrs, vars, numrecs, recsize, buf}. */
export function openNetcdf3(file) {
  const buf = fs.readFileSync(file);
  if (buf.subarray(0, 3).toString() !== "CDF") throw new Error(`${file}: not a NetCDF-3 file`);
  const version = buf[3];
  const r = new Reader(buf);
  r.o = 4;
  const numrecs = r.u32();
  // dims
  const dims = [];
  {
    const tag = r.u32();
    const n = r.u32();
    if (!(tag === 0 && n === 0))
      for (let i = 0; i < n; i++) {
        const name = r.name();
        const len = r.u32();
        dims.push({ name, len, record: len === 0 });
      }
  }
  const attrs = r.attrs();
  const vars = {};
  {
    const tag = r.u32();
    const n = r.u32();
    if (!(tag === 0 && n === 0))
      for (let i = 0; i < n; i++) {
        const name = r.name();
        const nd = r.u32();
        const dimids = [];
        for (let k = 0; k < nd; k++) dimids.push(r.u32());
        const vattrs = r.attrs();
        const type = r.u32();
        const vsize = r.u32();
        const begin = version === 2 ? r.u64() : r.u32();
        vars[name] = { name, dimids, attrs: vattrs, type, vsize, begin, record: nd > 0 && dims[dimids[0]].record };
      }
  }
  const recVars = Object.values(vars).filter((v) => v.record);
  let recsize = recVars.reduce((s, v) => s + v.vsize, 0);
  if (recVars.length === 1) {
    // Special case: a single record variable is not padded.
    const v = recVars[0];
    const per = v.dimids.slice(1).reduce((s, d) => s * dims[d].len, 1) * TYPES[v.type][1];
    recsize = per;
    v.vsize = per;
  }
  return { file, buf, dims, attrs, vars, numrecs, recsize, version };
}

/** Expected total byte length of a complete file (for download validation). */
export function expectedSize(nc) {
  let end = 0;
  for (const v of Object.values(nc.vars)) {
    if (v.record) end = Math.max(end, v.begin + nc.recsize * nc.numrecs);
    else end = Math.max(end, v.begin + v.vsize);
  }
  return end;
}

/** Shape of a variable (record dim resolved to numrecs). */
export function shapeOf(nc, name) {
  const v = nc.vars[name];
  return v.dimids.map((d, i) => (i === 0 && v.record ? nc.numrecs : nc.dims[d].len));
}

/**
 * Read a variable as Float32Array, applying scale_factor/add_offset and mapping
 * _FillValue/missing_value to NaN.
 */
export function readVar(nc, name) {
  const v = nc.vars[name];
  if (!v) throw new Error(`${nc.file}: no variable ${name}; have ${Object.keys(nc.vars).join(",")}`);
  const shape = shapeOf(nc, name);
  const total = shape.reduce((a, b) => a * b, 1);
  const [t, sz] = TYPES[v.type];
  const out = new Float32Array(total);
  const dv = new DataView(nc.buf.buffer, nc.buf.byteOffset, nc.buf.byteLength);
  const scale = typeof v.attrs.scale_factor === "number" ? v.attrs.scale_factor : 1;
  const offset = typeof v.attrs.add_offset === "number" ? v.attrs.add_offset : 0;
  const fills = [v.attrs._FillValue, v.attrs.missing_value].flat().filter((x) => typeof x === "number");
  const perRec = v.record ? total / shape[0] : total;
  const nrec = v.record ? shape[0] : 1;
  let k = 0;
  for (let rec = 0; rec < nrec; rec++) {
    const base = v.begin + (v.record ? rec * nc.recsize : 0);
    for (let i = 0; i < perRec; i++, k++) {
      const p = base + i * sz;
      let x;
      switch (t) {
        case "i8":
          x = dv.getInt8(p);
          break;
        case "i16":
          x = dv.getInt16(p);
          break;
        case "i32":
          x = dv.getInt32(p);
          break;
        case "f32":
          x = dv.getFloat32(p);
          break;
        default:
          x = dv.getFloat64(p);
      }
      if (fills.length && fills.some((f) => f === x || (Number.isNaN(f) && Number.isNaN(x)))) out[k] = NaN;
      else out[k] = x * scale + offset;
    }
  }
  return { data: out, shape, attrs: v.attrs };
}

export function validateNetcdf3(file) {
  const nc = openNetcdf3(file);
  const exp = expectedSize(nc);
  if (nc.buf.length < exp) throw new Error(`incomplete NetCDF: ${nc.buf.length} < ${exp}`);
}
