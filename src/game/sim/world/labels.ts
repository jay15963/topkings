/**
 * Curved polity labels (GDD §3 "rótulos curvos", docs/M1-SPEC.md §7): cell moments + PCA per polity
 * give the principal axis; the mean perpendicular offset in 3–5 bins along it bends the spine.
 * View-only output (never feeds the sim), so plain Math is fine here.
 */
import { SIM_CELL_DEG, SIM_CELL_KM_Y, SIM_CELLS, SIM_W, type LabelSpec, type PolityInfo } from "../types";

/** Smallest territory (cells) that gets a label. */
export const LABEL_MIN_CELLS = 8;

export interface LabelWriter {
  /** Recompute labels for the given polities from the owner grid. */
  compute(owner: Uint16Array, polities: readonly PolityInfo[]): void;
  get(id: number): LabelSpec | null;
}

export function createLabelWriter(): LabelWriter {
  const M = 65536;
  const refX = new Int32Array(M);
  const want = new Uint8Array(M);
  const n = new Float64Array(M);
  const sx = new Float64Array(M);
  const sy = new Float64Array(M);
  const sxx = new Float64Array(M);
  const syy = new Float64Array(M);
  const sxy = new Float64Array(M);
  const BINS = 5;
  const binS = new Float64Array(M * BINS);
  const binN = new Float64Array(M * BINS);
  const axis = new Float64Array(M * 6); // mx, my, ux, uy, sigma1, sigma2
  const labels = new Map<number, LabelSpec>();

  return {
    compute(owner, polities) {
      const prev = new Map(labels);
      labels.clear();
      const ids: number[] = [];
      for (const p of polities) {
        if (p.stage === "band") continue;
        if (p.area < LABEL_MIN_CELLS) continue;
        want[p.id] = 1;
        refX[p.id] = Math.floor(((p.capitalLon + 180) / 360) * SIM_W);
        n[p.id] = sx[p.id] = sy[p.id] = sxx[p.id] = syy[p.id] = sxy[p.id] = 0;
        binS.fill(0, p.id * BINS, p.id * BINS + BINS);
        binN.fill(0, p.id * BINS, p.id * BINS + BINS);
        ids.push(p.id);
      }
      if (!ids.length) return;
      const half = SIM_W / 2;
      // Pass 1: moments (x unwrapped around the capital column).
      // Stride-2 sampling: 4× cheaper, plenty for a label spine.
      for (let c = 0; c < SIM_CELLS; c += c % SIM_W === SIM_W - 2 ? SIM_W + 2 : 2) {
        const o = owner[c];
        if (!o || !want[o]) continue;
        const x0 = c % SIM_W;
        const y = (c - x0) / SIM_W;
        let dx = x0 - refX[o];
        if (dx >= half) dx -= SIM_W;
        else if (dx < -half) dx += SIM_W;
        n[o]++;
        sx[o] += dx;
        sy[o] += y;
        sxx[o] += dx * dx;
        syy[o] += y * y;
        sxy[o] += dx * y;
      }
      for (const id of ids) {
        const k = n[id];
        if (k < 2) continue;
        const mx = sx[id] / k;
        const my = sy[id] / k;
        const cxx = sxx[id] / k - mx * mx;
        const cyy = syy[id] / k - my * my;
        const cxy = sxy[id] / k - mx * my;
        const tr = cxx + cyy;
        const det = cxx * cyy - cxy * cxy;
        const disc = Math.sqrt(Math.max(0, (tr * tr) / 4 - det));
        const l1 = tr / 2 + disc;
        let ux = cxy;
        let uy = l1 - cxx;
        if (Math.abs(ux) + Math.abs(uy) < 1e-9) {
          ux = cxx >= cyy ? 1 : 0;
          uy = cxx >= cyy ? 0 : 1;
        }
        const len = Math.hypot(ux, uy);
        ux /= len;
        uy /= len;
        // Prefer reading west → east.
        if (ux < 0) {
          ux = -ux;
          uy = -uy;
        }
        const o5 = id * 6;
        axis[o5] = mx;
        axis[o5 + 1] = my;
        axis[o5 + 2] = ux;
        axis[o5 + 3] = uy;
        axis[o5 + 4] = Math.sqrt(Math.max(l1, 0.25));
        axis[o5 + 5] = Math.sqrt(Math.max(tr / 2 - disc, 0.25));
      }
      // Pass 2: perpendicular offsets per bin along the axis.
      // Stride-2 sampling: 4× cheaper, plenty for a label spine.
      for (let c = 0; c < SIM_CELLS; c += c % SIM_W === SIM_W - 2 ? SIM_W + 2 : 2) {
        const o = owner[c];
        if (!o || !want[o] || n[o] < 2) continue;
        const x0 = c % SIM_W;
        const y = (c - x0) / SIM_W;
        let dx = x0 - refX[o];
        if (dx >= half) dx -= SIM_W;
        else if (dx < -half) dx += SIM_W;
        const o5 = o * 6;
        const px = dx - axis[o5];
        const py = y - axis[o5 + 1];
        const t = px * axis[o5 + 2] + py * axis[o5 + 3];
        const s = -px * axis[o5 + 3] + py * axis[o5 + 2];
        let b = Math.floor(((t / (1.7 * axis[o5 + 4]) + 1) / 2) * BINS);
        if (b < 0) b = 0;
        else if (b >= BINS) b = BINS - 1;
        binS[o * BINS + b] += s;
        binN[o * BINS + b]++;
      }
      const byId = new Map(polities.map((p) => [p.id, p]));
      for (const id of ids) {
        want[id] = 0;
        const k = n[id];
        if (k < 2) continue;
        const p = byId.get(id);
        if (!p) continue;
        const o5 = id * 6;
        const mx = axis[o5];
        const my = axis[o5 + 1];
        const ux = axis[o5 + 2];
        const uy = axis[o5 + 3];
        const s1 = axis[o5 + 4];
        const s2 = axis[o5 + 5];
        const count = p.area >= 60 ? 5 : 3;
        const span = 1.45 * s1;
        const pts: [number, number][] = [];
        for (let i = 0; i < count; i++) {
          const f = (i / (count - 1)) * 2 - 1;
          const t = f * span;
          // Map t to its bin and take the mean perpendicular offset (damped).
          let b = Math.floor(((t / (1.7 * s1) + 1) / 2) * BINS);
          if (b < 0) b = 0;
          else if (b >= BINS) b = BINS - 1;
          const bn = binN[id * BINS + b];
          const off = bn > 0 ? (binS[id * BINS + b] / bn) * 0.6 : 0;
          const X = mx + t * ux - off * uy;
          const Y = my + t * uy + off * ux;
          const lon = -180 + (refX[id] + X + 0.5) * SIM_CELL_DEG;
          const lat = 90 - (Y + 0.5) * SIM_CELL_DEG;
          pts.push([round3(lon), round3(lat)]);
        }
        // Thickness from the minor axis; length from the spine.
        const latMid = 90 - (my + 0.5) * SIM_CELL_DEG;
        const kmX = SIM_CELL_KM_Y * Math.cos((latMid * Math.PI) / 180);
        const kmPerCellAxis = Math.hypot(ux * kmX, uy * SIM_CELL_KM_Y);
        const lengthKm = 2 * span * kmPerCellAxis;
        const text = p.shortName.toUpperCase();
        const letters = Math.max(3, text.length);
        const thickKm = 2 * s2 * SIM_CELL_KM_Y;
        const sizeKm = clampN(Math.min(thickKm * 0.9, lengthKm / (letters * 0.85)), 18, 420);
        // Keep the old object when nothing moved: the worker sends polity identity by reference.
        const old = prev.get(id);
        const size = Math.round(sizeKm);
        labels.set(id, old && old.text === text && old.sizeKm === size && sameSpine(old.points, pts) ? old : { points: pts, sizeKm: size, text });
      }
    },
    get(id) {
      return labels.get(id) ?? null;
    },
  };
}

function clampN(v: number, a: number, b: number): number {
  return v < a ? a : v > b ? b : v;
}
function sameSpine(a: readonly [number, number][], b: readonly [number, number][]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i][0] !== b[i][0] || a[i][1] !== b[i][1]) return false;
  return true;
}
function round3(v: number): number {
  return Math.round(v * 1000) / 1000;
}
