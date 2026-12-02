/**
 * Tiny vector toolkit for the procedural heraldic charges (symbols.ts). Pure TS, no DOM: shapes are
 * lists of polygons (flat [x0,y0,x1,y1,…]) in a −10..10 box (y down) plus stroked polylines. Solid
 * polygons are normalised clockwise and holes counter-clockwise, so the union renders with the
 * "nonzero" fill rule and holes stay open.
 */

export type Pts = number[];
export interface Poly {
  p: Pts;
  hole?: boolean;
}
export interface Line {
  p: Pts;
  w: number;
  closed?: boolean;
}
export interface Shape {
  f: Poly[];
  l: Line[];
}

export const D2R = Math.PI / 180;

export function shape(f: Poly[] = [], l: Line[] = []): Shape {
  return { f, l };
}

export function U(...parts: (Shape | null | undefined | false)[]): Shape {
  const out = shape();
  for (const s of parts) {
    if (!s) continue;
    for (const p of s.f) out.f.push(p);
    for (const l of s.l) out.l.push(l);
  }
  return out;
}

/** Ellipse (or rotated ellipse) as a polygon. */
export function E(cx: number, cy: number, rx: number, ry = rx, rot = 0, n = 20, hole = false): Shape {
  const p: Pts = [];
  const c = Math.cos(rot * D2R);
  const s = Math.sin(rot * D2R);
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    const x = Math.cos(a) * rx;
    const y = Math.sin(a) * ry;
    p.push(cx + x * c - y * s, cy + x * s + y * c);
  }
  return shape([{ p, hole }]);
}

export function ring(cx: number, cy: number, r0: number, r1: number, n = 24): Shape {
  return U(E(cx, cy, r1, r1, 0, n), E(cx, cy, r0, r0, 0, n, true));
}

export function R(x: number, y: number, w: number, h: number, hole = false): Shape {
  return shape([{ p: [x, y, x + w, y, x + w, y + h, x, y + h], hole }]);
}

export function PL(...p: number[]): Shape {
  return shape([{ p }]);
}

export function hole(s: Shape): Shape {
  return shape(
    s.f.map((q) => ({ p: q.p, hole: true })),
    s.l,
  );
}

/** Tapered capsule from (x1,y1) radius r1 to (x2,y2) radius r2. */
export function CAP(x1: number, y1: number, x2: number, y2: number, r1: number, r2 = r1): Shape {
  const a = Math.atan2(y2 - y1, x2 - x1);
  const p: Pts = [];
  const seg = 5;
  for (let i = 0; i <= seg; i++) {
    const t = a + Math.PI / 2 + (i / seg) * Math.PI;
    p.push(x1 + Math.cos(t) * r1, y1 + Math.sin(t) * r1);
  }
  for (let i = 0; i <= seg; i++) {
    const t = a - Math.PI / 2 + (i / seg) * Math.PI;
    p.push(x2 + Math.cos(t) * r2, y2 + Math.sin(t) * r2);
  }
  return shape([{ p }]);
}

/** Limb from (x,y) at angle (deg, 0 = straight down, + = towards +x) and length. Returns end point too. */
export function limb(x: number, y: number, angDeg: number, len: number, r1: number, r2: number): { s: Shape; x: number; y: number } {
  const a = angDeg * D2R;
  const ex = x + Math.sin(a) * len;
  const ey = y + Math.cos(a) * len;
  return { s: CAP(x, y, ex, ey, r1, r2), x: ex, y: ey };
}

/** Quadratic/cubic bezier sampled into a polyline. */
export function bez(pts: number[], n = 12): Pts {
  const out: Pts = [];
  const k = pts.length / 2;
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    let x = 0;
    let y = 0;
    if (k === 3) {
      const u = 1 - t;
      x = u * u * pts[0] + 2 * u * t * pts[2] + t * t * pts[4];
      y = u * u * pts[1] + 2 * u * t * pts[3] + t * t * pts[5];
    } else {
      const u = 1 - t;
      x = u * u * u * pts[0] + 3 * u * u * t * pts[2] + 3 * u * t * t * pts[4] + t * t * t * pts[6];
      y = u * u * u * pts[1] + 3 * u * u * t * pts[3] + 3 * u * t * t * pts[5] + t * t * t * pts[7];
    }
    out.push(x, y);
  }
  return out;
}

export function L(p: Pts, w: number, closed = false): Shape {
  return shape([], [{ p, w, closed }]);
}

/** Thick curve as a filled polygon (variable width w0→w1). */
export function thick(p: Pts, w0: number, w1 = w0): Shape {
  const n = p.length / 2;
  const left: Pts = [];
  const right: Pts = [];
  for (let i = 0; i < n; i++) {
    const i0 = Math.max(0, i - 1);
    const i1 = Math.min(n - 1, i + 1);
    let dx = p[i1 * 2] - p[i0 * 2];
    let dy = p[i1 * 2 + 1] - p[i0 * 2 + 1];
    const d = Math.hypot(dx, dy) || 1;
    dx /= d;
    dy /= d;
    const w = (w0 + (w1 - w0) * (i / Math.max(1, n - 1))) / 2;
    left.push(p[i * 2] - dy * w, p[i * 2 + 1] + dx * w);
    right.push(p[i * 2] + dy * w, p[i * 2 + 1] - dx * w);
  }
  const out: Pts = left.slice();
  for (let i = n - 1; i >= 0; i--) out.push(right[i * 2], right[i * 2 + 1]);
  return shape([{ p: out }]);
}

/** Star polygon (n points, radii r0 outer, r1 inner). */
export function starPts(n: number, r0: number, r1: number, rot = -90, cx = 0, cy = 0): Pts {
  const p: Pts = [];
  for (let i = 0; i < n * 2; i++) {
    const r = i % 2 ? r1 : r0;
    const a = (rot + (i * 180) / n) * D2R;
    p.push(cx + Math.cos(a) * r, cy + Math.sin(a) * r);
  }
  return p;
}

export function ngon(n: number, r: number, rot = -90, cx = 0, cy = 0): Pts {
  const p: Pts = [];
  for (let i = 0; i < n; i++) {
    const a = (rot + (i * 360) / n) * D2R;
    p.push(cx + Math.cos(a) * r, cy + Math.sin(a) * r);
  }
  return p;
}

export interface Tf {
  x?: number;
  y?: number;
  s?: number;
  sx?: number;
  sy?: number;
  r?: number;
  /** Mirror horizontally (before rotation). */
  mx?: boolean;
}

export function tf(sh: Shape, t: Tf): Shape {
  const s = t.s ?? 1;
  const sx = (t.sx ?? 1) * s * (t.mx ? -1 : 1);
  const sy = (t.sy ?? 1) * s;
  const c = Math.cos((t.r ?? 0) * D2R);
  const sn = Math.sin((t.r ?? 0) * D2R);
  const tx = t.x ?? 0;
  const ty = t.y ?? 0;
  const map = (p: Pts): Pts => {
    const o: Pts = new Array(p.length);
    for (let i = 0; i < p.length; i += 2) {
      const x = p[i] * sx;
      const y = p[i + 1] * sy;
      o[i] = tx + x * c - y * sn;
      o[i + 1] = ty + x * sn + y * c;
    }
    return o;
  };
  const ws = Math.abs(s) * Math.sqrt(Math.abs((t.sx ?? 1) * (t.sy ?? 1)));
  return {
    f: sh.f.map((q) => ({ p: map(q.p), hole: q.hole })),
    l: sh.l.map((l) => ({ p: map(l.p), w: l.w * ws, closed: l.closed })),
  };
}

/** Repeat a shape n times around the origin. */
export function around(sh: Shape, n: number, rot0 = 0): Shape {
  const parts: Shape[] = [];
  for (let i = 0; i < n; i++) parts.push(tf(sh, { r: rot0 + (i * 360) / n }));
  return U(...parts);
}

function bbox(sh: Shape): [number, number, number, number] {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  const eat = (p: Pts, pad: number) => {
    for (let i = 0; i < p.length; i += 2) {
      if (p[i] - pad < x0) x0 = p[i] - pad;
      if (p[i] + pad > x1) x1 = p[i] + pad;
      if (p[i + 1] - pad < y0) y0 = p[i + 1] - pad;
      if (p[i + 1] + pad > y1) y1 = p[i + 1] + pad;
    }
  };
  for (const q of sh.f) eat(q.p, 0);
  for (const l of sh.l) eat(l.p, l.w / 2);
  if (!isFinite(x0)) return [-1, -1, 1, 1];
  return [x0, y0, x1, y1];
}

/** Centre the shape and scale it so its larger side spans `size` (default 18 of the 20-unit box). */
export function fit(sh: Shape, size = 18): Shape {
  const [x0, y0, x1, y1] = bbox(sh);
  const k = size / Math.max(x1 - x0, y1 - y0, 0.001);
  return tf(tf(sh, { x: -(x0 + x1) / 2, y: -(y0 + y1) / 2 }), { s: k });
}

function area(p: Pts): number {
  let a = 0;
  for (let i = 0; i < p.length; i += 2) {
    const j = (i + 2) % p.length;
    a += p[i] * p[j + 1] - p[j] * p[i + 1];
  }
  return a / 2;
}

function reversePts(p: Pts): Pts {
  const o: Pts = [];
  for (let i = p.length - 2; i >= 0; i -= 2) o.push(p[i], p[i + 1]);
  return o;
}

const f2 = (v: number) => (Math.round(v * 100) / 100).toString();

export interface SymbolGeo {
  /** Filled area (nonzero rule). */
  fill: string;
  /** Stroked strokes grouped by width. */
  lines: { d: string; w: number }[];
}

export function toGeo(sh: Shape): SymbolGeo {
  const parts: string[] = [];
  for (const q of sh.f) {
    if (q.p.length < 6) continue;
    const a = area(q.p);
    const p = (a < 0) !== !!q.hole ? reversePts(q.p) : q.p;
    let d = `M${f2(p[0])} ${f2(p[1])}`;
    for (let i = 2; i < p.length; i += 2) d += `L${f2(p[i])} ${f2(p[i + 1])}`;
    parts.push(d + "Z");
  }
  const byW = new Map<number, string[]>();
  for (const l of sh.l) {
    if (l.p.length < 4) continue;
    const w = Math.round(l.w * 20) / 20;
    let d = `M${f2(l.p[0])} ${f2(l.p[1])}`;
    for (let i = 2; i < l.p.length; i += 2) d += `L${f2(l.p[i])} ${f2(l.p[i + 1])}`;
    if (l.closed) d += "Z";
    const arr = byW.get(w) ?? [];
    arr.push(d);
    byW.set(w, arr);
  }
  return { fill: parts.join(""), lines: [...byW.entries()].map(([w, ds]) => ({ w, d: ds.join("") })) };
}
