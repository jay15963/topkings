// Euclidean distance transform on the sphere-ish: vector propagation (8SSEDT-style raster passes)
// storing the nearest seed per pixel and comparing candidates with a latitude-aware km metric.
// x wraps around the globe; y is clamped at the poles.
import { kmPerPxX, kmPerPxY } from "./raster.mjs";

/**
 * For every pixel, the distance in km to the nearest pixel centre whose mask value equals `target`.
 * @param {Uint8Array} mask  0/1 values, w×h
 * @returns {Float32Array} distances in km (0 on target pixels)
 */
export function distanceToKm(mask, w, h, target) {
  const n = w * h;
  const sx = new Int16Array(n).fill(-1);
  const sy = new Int16Array(n).fill(-1);
  const d2 = new Float32Array(n).fill(Infinity);
  const cosx = kmPerPxX(w, h); // km per px along x at each row
  const ky = kmPerPxY(h);
  for (let i = 0; i < n; i++)
    if (mask[i] === target) {
      sx[i] = i % w;
      sy[i] = (i / w) | 0;
      d2[i] = 0;
    }
  const half = w >> 1;
  const test = (x, y, nx, ny) => {
    const q = ny * w + nx;
    const qx = sx[q];
    if (qx < 0) return;
    const qy = sy[q];
    const p = y * w + x;
    let dx = x - qx;
    if (dx > half) dx -= w;
    else if (dx < -half) dx += w;
    const cx = 0.5 * (cosx[y] + cosx[qy]);
    const dy = y - qy;
    const dd = dx * cx * (dx * cx) + dy * ky * (dy * ky);
    if (dd < d2[p]) {
      d2[p] = dd;
      sx[p] = qx;
      sy[p] = qy;
    }
  };
  for (let iter = 0; iter < 2; iter++) {
    // top → bottom
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const xl = x === 0 ? w - 1 : x - 1;
        const xr = x === w - 1 ? 0 : x + 1;
        test(x, y, xl, y);
        if (y > 0) {
          test(x, y, xl, y - 1);
          test(x, y, x, y - 1);
          test(x, y, xr, y - 1);
        }
      }
      for (let x = w - 1; x >= 0; x--) test(x, y, x === w - 1 ? 0 : x + 1, y);
    }
    // bottom → top
    for (let y = h - 1; y >= 0; y--) {
      for (let x = w - 1; x >= 0; x--) {
        const xl = x === 0 ? w - 1 : x - 1;
        const xr = x === w - 1 ? 0 : x + 1;
        test(x, y, xr, y);
        if (y < h - 1) {
          test(x, y, xr, y + 1);
          test(x, y, x, y + 1);
          test(x, y, xl, y + 1);
        }
      }
      for (let x = 0; x < w; x++) test(x, y, x === 0 ? w - 1 : x - 1, y);
    }
  }
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = Math.sqrt(d2[i]);
  return { dist: out, sx, sy };
}

/**
 * Signed distance (km) to the boundary of a binary mask: positive inside (mask = 1), negative outside.
 * The half-pixel between the two nearest opposite centres is subtracted so the zero level sits on the edge.
 */
export function signedDistanceKm(mask, w, h) {
  const toOut = distanceToKm(mask, w, h, 0); // for inside pixels
  const toIn = distanceToKm(mask, w, h, 1); // for outside pixels
  const kx = kmPerPxX(w, h);
  const ky = kmPerPxY(h);
  const sd = new Float32Array(w * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const inside = mask[i] === 1;
      const r = inside ? toOut : toIn;
      const d = r.dist[i];
      if (!Number.isFinite(d)) {
        sd[i] = inside ? 1e6 : -1e6;
        continue;
      }
      // half a pixel along the direction to the seed
      let dx = x - r.sx[i];
      if (dx > w / 2) dx -= w;
      else if (dx < -w / 2) dx += w;
      const dy = y - r.sy[i];
      const ax = Math.abs(dx * kx[y]);
      const ay = Math.abs(dy * ky);
      const len = Math.hypot(ax, ay) || 1;
      const halfPx = 0.5 * ((ax / len) * kx[y] + (ay / len) * ky);
      const e = Math.max(0, d - halfPx);
      sd[i] = inside ? e : -e;
    }
  return sd;
}
