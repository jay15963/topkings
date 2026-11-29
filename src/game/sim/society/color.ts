/**
 * OKLCH polity colours with lineage (GDD §3: daughters inherit the hue ±20–40°, neighbours
 * ΔE_OK ≥ 0.10, colour-blind check). Deterministic math only (dmath).
 */
import type { Oklch, RGB } from "../types";
import { clamp, dcbrt, dcosDeg, dpow, dsinDeg } from "./dmath";
import type { Rng } from "../../core/names";

export interface Lab {
  L: number;
  a: number;
  b: number;
}

export function oklchToLab(c: Oklch): Lab {
  return { L: c.l, a: c.c * dcosDeg(c.h), b: c.c * dsinDeg(c.h) };
}

/** OKLab → linear sRGB (Ottosson). */
export function labToLinear(lab: Lab): [number, number, number] {
  const l_ = lab.L + 0.3963377774 * lab.a + 0.2158037573 * lab.b;
  const m_ = lab.L - 0.1055613458 * lab.a - 0.0638541728 * lab.b;
  const s_ = lab.L - 0.0894841775 * lab.a - 1.291485548 * lab.b;
  const l = l_ * l_ * l_;
  const m = m_ * m_ * m_;
  const s = s_ * s_ * s_;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}

export function linearToLab(r: number, g: number, b: number): Lab {
  const l = dcbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = dcbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = dcbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return {
    L: 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    a: 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    b: 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  };
}

function inGamut(rgb: [number, number, number]): boolean {
  const e = 0.0005;
  return rgb[0] >= -e && rgb[0] <= 1 + e && rgb[1] >= -e && rgb[1] <= 1 + e && rgb[2] >= -e && rgb[2] <= 1 + e;
}

/** Reduce chroma until the colour fits sRGB. */
export function fitGamut(c: Oklch): Oklch {
  let cc = c.c;
  for (let i = 0; i < 24 && cc > 0.005; i++) {
    if (inGamut(labToLinear(oklchToLab({ l: c.l, c: cc, h: c.h })))) break;
    cc *= 0.9;
  }
  return { l: c.l, c: cc, h: c.h };
}

function gammaEncode(x: number): number {
  const v = clamp(x, 0, 1);
  return v <= 0.0031308 ? 12.92 * v : 1.055 * dpow(v, 1 / 2.4) - 0.055;
}

export function oklchToRgb(c: Oklch): RGB {
  const lin = labToLinear(oklchToLab(c));
  return [
    Math.round(gammaEncode(lin[0]) * 255),
    Math.round(gammaEncode(lin[1]) * 255),
    Math.round(gammaEncode(lin[2]) * 255),
  ];
}

export function deltaE(a: Lab, b: Lab): number {
  const dl = a.L - b.L;
  const da = a.a - b.a;
  const db = a.b - b.b;
  return Math.sqrt(dl * dl + da * da + db * db);
}

// Machado et al. 2009, severity 1.0, applied in linear RGB.
const PROTAN = [0.152286, 1.052583, -0.204868, 0.114503, 0.786281, 0.099216, -0.003882, -0.048116, 1.051998];
const DEUTAN = [0.367322, 0.860646, -0.227968, 0.280085, 0.672501, 0.047413, -0.01182, 0.04294, 0.968881];

function simulate(m: number[], rgb: [number, number, number]): Lab {
  const r = clamp(m[0] * rgb[0] + m[1] * rgb[1] + m[2] * rgb[2], 0, 1);
  const g = clamp(m[3] * rgb[0] + m[4] * rgb[1] + m[5] * rgb[2], 0, 1);
  const b = clamp(m[6] * rgb[0] + m[7] * rgb[1] + m[8] * rgb[2], 0, 1);
  return linearToLab(r, g, b);
}

export interface ColorProbe {
  lab: Lab;
  protan: Lab;
  deutan: Lab;
}

export function probe(c: Oklch): ColorProbe {
  const lab = oklchToLab(c);
  const lin = labToLinear(lab);
  const cl: [number, number, number] = [clamp(lin[0], 0, 1), clamp(lin[1], 0, 1), clamp(lin[2], 0, 1)];
  return { lab, protan: simulate(PROTAN, cl), deutan: simulate(DEUTAN, cl) };
}

/** Normal-vision ΔE and the worse of the two colour-blind ΔE. */
export function separation(a: ColorProbe, b: ColorProbe): { normal: number; cvd: number } {
  return { normal: deltaE(a.lab, b.lab), cvd: Math.min(deltaE(a.protan, b.protan), deltaE(a.deutan, b.deutan)) };
}

/** Watercolour-friendly ranges (pigmented, never neon, readable under ink). */
export const COLOR_L = [0.56, 0.8] as const;
export const COLOR_C = [0.08, 0.15] as const;
export const NEIGHBOUR_DE = 0.13;
export const NEIGHBOUR_DE_CVD = 0.045;

function wrapHue(h: number): number {
  let x = h % 360;
  if (x < 0) x += 360;
  return x;
}

/**
 * Choose a colour near `base` (hue offset range in degrees, sign random) that keeps ΔE_OK ≥ 0.10 to
 * every neighbour and a colour-blind margin; falls back to the best max-min candidate.
 */
export function pickColor(
  rng: Rng,
  base: Oklch | null,
  hueMin: number,
  hueMax: number,
  neighbours: readonly Oklch[],
): Oklch {
  const nprobes = neighbours.map(probe);
  let best: Oklch | null = null;
  let bestScore = -1;
  for (let attempt = 0; attempt < 28; attempt++) {
    let h: number;
    if (base) {
      const off = hueMin + rng.next() * (hueMax - hueMin) * (1 + (attempt > 14 ? 1 : 0));
      h = wrapHue(base.h + (rng.chance(0.5) ? off : -off));
    } else h = rng.next() * 360;
    const l = clamp((base ? base.l : 0.68) + rng.range(-0.12, 0.12), COLOR_L[0], COLOR_L[1]);
    const c = clamp((base ? base.c : 0.12) + rng.range(-0.03, 0.03), COLOR_C[0], COLOR_C[1]);
    const cand = fitGamut({ l, c, h });
    const p = probe(cand);
    let minN = 9;
    let minC = 9;
    for (const q of nprobes) {
      const s = separation(p, q);
      if (s.normal < minN) minN = s.normal;
      if (s.cvd < minC) minC = s.cvd;
    }
    if (minN >= NEIGHBOUR_DE && minC >= NEIGHBOUR_DE_CVD) return cand;
    const score = Math.min(minN / NEIGHBOUR_DE, minC / NEIGHBOUR_DE_CVD);
    if (score > bestScore) {
      bestScore = score;
      best = cand;
    }
  }
  return best ?? fitGamut({ l: 0.68, c: 0.12, h: 0 });
}
