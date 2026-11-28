// Anti-aliased polygon rasterisation (equirectangular) with @napi-rs/canvas.
import { createCanvas } from "@napi-rs/canvas";

/**
 * Rasterise polygons (iterable of {rings}) to a coverage array (Float32, 0..1) of size w×h.
 * Each polygon is filled with the even-odd rule so holes are respected. Canvas anti-aliasing
 * gives fractional edge coverage.
 */
export function rasterizePolygons(polys, w, h) {
  const canvas = createCanvas(w, h);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#000";
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = "#fff";
  ctx.imageSmoothingEnabled = true;
  const sx = w / 360;
  const sy = h / 180;
  let count = 0;
  for (const { rings } of polys) {
    ctx.beginPath();
    for (const ring of rings) {
      for (let i = 0; i < ring.length; i++) {
        const x = (ring[i][0] + 180) * sx;
        const y = (90 - ring[i][1]) * sy;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.closePath();
    }
    ctx.fill("evenodd");
    count++;
  }
  const img = ctx.getImageData(0, 0, w, h).data;
  const out = new Float32Array(w * h);
  for (let i = 0; i < out.length; i++) out[i] = img[i * 4] / 255;
  return { w, h, data: out, count };
}

/** 2×2 box downsample of a coverage grid. */
export function halve(g) {
  const w = g.w >> 1;
  const h = g.h >> 1;
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const p = 2 * y * g.w + 2 * x;
      out[y * w + x] = 0.25 * (g.data[p] + g.data[p + 1] + g.data[p + g.w] + g.data[p + g.w + 1]);
    }
  return { w, h, data: out };
}
