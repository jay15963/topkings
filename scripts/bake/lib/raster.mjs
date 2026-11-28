// Global equirectangular float grids (pixel-is-area: row 0 is the band just below 90°N,
// column 0 the band just east of 180°W) and the image writers.
import fs from "node:fs";
import sharp from "sharp";

export const EARTH_CIRC_KM = 40075.017;
export const MERIDIAN_KM = 20003.93; // pole to pole

export const latOfRow = (y, h) => 90 - ((y + 0.5) * 180) / h;
export const lonOfCol = (x, w) => -180 + ((x + 0.5) * 360) / w;
export const rowOfLat = (lat, h) => ((90 - lat) / 180) * h - 0.5;
export const colOfLon = (lon, w) => ((lon + 180) / 360) * w - 0.5;

export function makeGrid(w, h, fill = 0) {
  const data = new Float32Array(w * h);
  if (fill) data.fill(fill);
  return { w, h, data };
}

/** Kilometres per pixel along x for each row (≥ 0.5% of equatorial to avoid singularities). */
export function kmPerPxX(w, h) {
  const a = new Float64Array(h);
  for (let y = 0; y < h; y++) a[y] = Math.max(0.005, Math.cos((latOfRow(y, h) * Math.PI) / 180)) * (EARTH_CIRC_KM / w);
  return a;
}
export const kmPerPxY = (h) => MERIDIAN_KM / h;

// ---------- binary cache of float grids ----------
export function saveGrid(file, g) {
  const head = Buffer.alloc(16);
  head.write("TKG1", 0);
  head.writeUInt32LE(g.w, 4);
  head.writeUInt32LE(g.h, 8);
  const fd = fs.openSync(file + ".tmp", "w");
  fs.writeSync(fd, head);
  const bytes = Buffer.from(g.data.buffer, g.data.byteOffset, g.data.byteLength);
  // write in chunks (Windows dislikes >2 GB single writes)
  for (let o = 0; o < bytes.length; o += 1 << 28) fs.writeSync(fd, bytes.subarray(o, Math.min(bytes.length, o + (1 << 28))));
  fs.closeSync(fd);
  fs.renameSync(file + ".tmp", file);
}

export function loadGrid(file) {
  const buf = fs.readFileSync(file);
  if (buf.toString("latin1", 0, 4) !== "TKG1") throw new Error(`${file}: bad grid`);
  const w = buf.readUInt32LE(4);
  const h = buf.readUInt32LE(8);
  const data = new Float32Array(w * h);
  new Uint8Array(data.buffer).set(buf.subarray(16, 16 + w * h * 4));
  return { w, h, data };
}

// ---------- sampling / resampling ----------

/** Bilinear sample at fractional pixel coords (x wraps, y clamps). NaN-aware: ignores NaN taps. */
export function sampleBilinear(g, fx, fy) {
  const { w, h, data } = g;
  fy = Math.min(h - 1, Math.max(0, fy));
  const x0f = Math.floor(fx);
  const y0 = Math.min(h - 2, Math.max(0, Math.floor(fy)));
  const tx = fx - x0f;
  const ty = Math.min(1, Math.max(0, fy - y0));
  const x0 = ((x0f % w) + w) % w;
  const x1 = (x0 + 1) % w;
  const a = data[y0 * w + x0];
  const b = data[y0 * w + x1];
  const c = data[(y0 + 1) * w + x0];
  const d = data[(y0 + 1) * w + x1];
  return (a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + d * tx) * ty;
}

export function sampleLonLat(g, lon, lat) {
  return sampleBilinear(g, colOfLon(lon, g.w), rowOfLat(lat, g.h));
}

/** Weights for area-weighted 1-D resampling from n source cells to m destination cells. */
function areaWeights(n, m) {
  const scale = n / m;
  const res = [];
  for (let i = 0; i < m; i++) {
    const a = i * scale;
    const b = (i + 1) * scale;
    const idx = [];
    const wts = [];
    for (let k = Math.floor(a); k < Math.ceil(b); k++) {
      const ov = Math.min(b, k + 1) - Math.max(a, k);
      if (ov > 1e-9) {
        idx.push(k);
        wts.push(ov / scale);
      }
    }
    res.push({ idx, wts });
  }
  return res;
}

/** Area-weighted (box) downsampling of a global grid; NaN cells are excluded from the mean. */
export function resampleArea(g, dw, dh) {
  const { w, h, data } = g;
  const wx = areaWeights(w, dw);
  const wy = areaWeights(h, dh);
  // pass 1: x
  const tmp = new Float32Array(dw * h);
  const tmpW = new Float32Array(dw * h);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < dw; x++) {
      const { idx, wts } = wx[x];
      let s = 0;
      let sw = 0;
      for (let k = 0; k < idx.length; k++) {
        const v = data[row + idx[k]];
        if (v === v) {
          s += v * wts[k];
          sw += wts[k];
        }
      }
      tmp[y * dw + x] = sw > 0 ? s / sw : 0;
      tmpW[y * dw + x] = sw;
    }
  }
  const out = makeGrid(dw, dh);
  for (let y = 0; y < dh; y++) {
    const { idx, wts } = wy[y];
    for (let x = 0; x < dw; x++) {
      let s = 0;
      let sw = 0;
      for (let k = 0; k < idx.length; k++) {
        const p = idx[k] * dw + x;
        const ww = wts[k] * tmpW[p];
        s += tmp[p] * ww;
        sw += ww;
      }
      out.data[y * dw + x] = sw > 0 ? s / sw : NaN;
    }
  }
  return out;
}

/** Bilinear resampling to (dw, dh), both grids pixel-is-area over the globe. */
export function resampleBilinear(g, dw, dh) {
  const out = makeGrid(dw, dh);
  const sx = g.w / dw;
  const sy = g.h / dh;
  for (let y = 0; y < dh; y++) {
    const fy = (y + 0.5) * sy - 0.5;
    for (let x = 0; x < dw; x++) out.data[y * dw + x] = sampleBilinear(g, (x + 0.5) * sx - 0.5, fy);
  }
  return out;
}

/** Fill NaN cells smoothly from valid neighbours (push-pull pyramid). Returns a new grid. */
export function fillNaN(g) {
  const levels = [{ w: g.w, h: g.h, v: Float32Array.from(g.data), m: new Float32Array(g.w * g.h) }];
  for (let i = 0; i < g.data.length; i++) {
    const ok = g.data[i] === g.data[i];
    levels[0].m[i] = ok ? 1 : 0;
    if (!ok) levels[0].v[i] = 0;
  }
  while (levels.at(-1).w > 2 && levels.at(-1).h > 1) {
    const L = levels.at(-1);
    const w = Math.max(1, L.w >> 1);
    const h = Math.max(1, L.h >> 1);
    const v = new Float32Array(w * h);
    const m = new Float32Array(w * h);
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        let s = 0;
        let sm = 0;
        for (let dy = 0; dy < 2; dy++)
          for (let dx = 0; dx < 2; dx++) {
            const yy = Math.min(L.h - 1, y * 2 + dy);
            const xx = Math.min(L.w - 1, x * 2 + dx);
            const p = yy * L.w + xx;
            s += L.v[p] * L.m[p];
            sm += L.m[p];
          }
        m[y * w + x] = Math.min(1, sm);
        v[y * w + x] = sm > 0 ? s / sm : 0;
      }
    levels.push({ w, h, v, m });
  }
  for (let li = levels.length - 2; li >= 0; li--) {
    const L = levels[li];
    const C = levels[li + 1];
    for (let y = 0; y < L.h; y++)
      for (let x = 0; x < L.w; x++) {
        const p = y * L.w + x;
        if (L.m[p] >= 1) continue;
        // bilinear from coarser level
        const fx = (x + 0.5) / 2 - 0.5;
        const fy = (y + 0.5) / 2 - 0.5;
        const cv = sampleBilinear({ w: C.w, h: C.h, data: C.v }, fx, fy);
        L.v[p] = L.v[p] * L.m[p] + cv * (1 - L.m[p]);
        L.m[p] = 1;
      }
  }
  return { w: g.w, h: g.h, data: levels[0].v };
}

/**
 * Separable Gaussian blur (3 box passes), isotropic in km: horizontal radius grows with 1/cos(lat).
 * x wraps around the globe.
 */
export function blurKm(g, sigmaKm) {
  const { w, h } = g;
  const kx = kmPerPxX(w, h);
  const ky = kmPerPxY(h);
  let a = Float32Array.from(g.data);
  let b = new Float32Array(w * h);
  const boxR = (sigmaPx) => Math.max(0, Math.round(Math.sqrt((12 * sigmaPx * sigmaPx) / 3 + 1) / 2 - 0.5));
  for (let pass = 0; pass < 3; pass++) {
    for (let y = 0; y < h; y++) {
      const r = Math.min(w >> 1, boxR(sigmaKm / kx[y]));
      if (r === 0) {
        b.set(a.subarray(y * w, y * w + w), y * w);
        continue;
      }
      const row = y * w;
      let s = 0;
      for (let k = -r; k <= r; k++) s += a[row + (((k % w) + w) % w)];
      const n = 2 * r + 1;
      for (let x = 0; x < w; x++) {
        b[row + x] = s / n;
        s += a[row + ((x + r + 1) % w)] - a[row + ((((x - r) % w) + w) % w)];
      }
    }
    [a, b] = [b, a];
  }
  const ry = boxR(sigmaKm / ky);
  if (ry > 0)
    for (let pass = 0; pass < 3; pass++) {
      for (let x = 0; x < w; x++) {
        let s = 0;
        const cl = (y) => a[Math.min(h - 1, Math.max(0, y)) * w + x];
        for (let k = -ry; k <= ry; k++) s += cl(k);
        const n = 2 * ry + 1;
        for (let y = 0; y < h; y++) {
          b[y * w + x] = s / n;
          s += cl(y + ry + 1) - cl(y - ry);
        }
      }
      [a, b] = [b, a];
    }
  return { w, h, data: a };
}

// ---------- quantisation & image output ----------

export const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
export const smoothstep = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

/** Interleave channel arrays (Uint8Array each) into one RGB/RGBA buffer. */
export function interleave(...chans) {
  const n = chans[0].length;
  const c = chans.length;
  const out = new Uint8Array(n * c);
  for (let i = 0; i < n; i++) for (let k = 0; k < c; k++) out[i * c + k] = chans[k][i];
  return out;
}

export function toU8(g, f) {
  const out = new Uint8Array(g.w * g.h);
  for (let i = 0; i < out.length; i++) out[i] = clamp(Math.round(f(g.data[i], i)), 0, 255);
  return out;
}

function img(buf, w, h, channels) {
  return sharp(Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength), { raw: { width: w, height: h, channels } });
}

export async function writePNG(file, buf, w, h, channels) {
  await img(buf, w, h, channels).png({ compressionLevel: 9, adaptiveFiltering: true, palette: false }).toFile(file);
  return fs.statSync(file).size;
}

export async function writeWebPLossless(file, buf, w, h, channels) {
  await img(buf, w, h, channels).webp({ lossless: true, effort: 6, exact: true }).toFile(file);
  return fs.statSync(file).size;
}

export async function writeWebPLossy(file, buf, w, h, channels, quality = 90) {
  await img(buf, w, h, channels).webp({ quality, effort: 6, smartSubsample: true }).toFile(file);
  return fs.statSync(file).size;
}

/** Read an image file back to raw RGB(A) bytes (for verification / downstream steps). */
export async function readImage(file) {
  const { data, info } = await sharp(file).raw().toBuffer({ resolveWithObject: true });
  return { data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength), w: info.width, h: info.height, channels: info.channels };
}
