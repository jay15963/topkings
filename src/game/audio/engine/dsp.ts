/**
 * Offline DSP helpers used only while synthesising instrument buffers at init.
 * Nothing here runs per-sample during playback.
 */

/** RBJ cookbook biquad, direct form I. */
export class Biquad {
  private b0 = 1;
  private b1 = 0;
  private b2 = 0;
  private a1 = 0;
  private a2 = 0;
  private x1 = 0;
  private x2 = 0;
  private y1 = 0;
  private y2 = 0;

  private set(b0: number, b1: number, b2: number, a0: number, a1: number, a2: number): this {
    this.b0 = b0 / a0;
    this.b1 = b1 / a0;
    this.b2 = b2 / a0;
    this.a1 = a1 / a0;
    this.a2 = a2 / a0;
    return this;
  }

  static lowpass(sr: number, f: number, q = 0.707): Biquad {
    const w = (2 * Math.PI * Math.min(f, sr * 0.49)) / sr;
    const c = Math.cos(w);
    const alpha = Math.sin(w) / (2 * q);
    return new Biquad().set((1 - c) / 2, 1 - c, (1 - c) / 2, 1 + alpha, -2 * c, 1 - alpha);
  }

  static highpass(sr: number, f: number, q = 0.707): Biquad {
    const w = (2 * Math.PI * Math.min(f, sr * 0.49)) / sr;
    const c = Math.cos(w);
    const alpha = Math.sin(w) / (2 * q);
    return new Biquad().set((1 + c) / 2, -(1 + c), (1 + c) / 2, 1 + alpha, -2 * c, 1 - alpha);
  }

  /** Band-pass with 0 dB peak gain. */
  static bandpass(sr: number, f: number, q = 1): Biquad {
    const w = (2 * Math.PI * Math.min(f, sr * 0.49)) / sr;
    const c = Math.cos(w);
    const alpha = Math.sin(w) / (2 * q);
    return new Biquad().set(alpha, 0, -alpha, 1 + alpha, -2 * c, 1 - alpha);
  }

  static peaking(sr: number, f: number, q: number, gainDb: number): Biquad {
    const A = Math.pow(10, gainDb / 40);
    const w = (2 * Math.PI * Math.min(f, sr * 0.49)) / sr;
    const c = Math.cos(w);
    const alpha = Math.sin(w) / (2 * q);
    return new Biquad().set(1 + alpha * A, -2 * c, 1 - alpha * A, 1 + alpha / A, -2 * c, 1 - alpha / A);
  }

  static highshelf(sr: number, f: number, gainDb: number): Biquad {
    const A = Math.pow(10, gainDb / 40);
    const w = (2 * Math.PI * Math.min(f, sr * 0.49)) / sr;
    const c = Math.cos(w);
    const alpha = (Math.sin(w) / 2) * Math.SQRT2;
    const sq = 2 * Math.sqrt(A) * alpha;
    return new Biquad().set(
      A * (A + 1 + (A - 1) * c + sq),
      -2 * A * (A - 1 + (A + 1) * c),
      A * (A + 1 + (A - 1) * c - sq),
      A + 1 - (A - 1) * c + sq,
      2 * (A - 1 - (A + 1) * c),
      A + 1 - (A - 1) * c - sq,
    );
  }

  /** Retune as a band-pass in place, keeping filter state (for sweeps). */
  retuneBandpass(sr: number, f: number, q: number): void {
    const w = (2 * Math.PI * Math.min(f, sr * 0.49)) / sr;
    const c = Math.cos(w);
    const alpha = Math.sin(w) / (2 * q);
    this.set(alpha, 0, -alpha, 1 + alpha, -2 * c, 1 - alpha);
  }

  process(x: number): number {
    const y = this.b0 * x + this.b1 * this.x1 + this.b2 * this.x2 - this.a1 * this.y1 - this.a2 * this.y2;
    this.x2 = this.x1;
    this.x1 = x;
    this.y2 = this.y1;
    this.y1 = y;
    return y;
  }

  run(data: Float32Array, from = 0, to = data.length): void {
    for (let i = from; i < to; i++) data[i] = this.process(data[i]);
  }
}

export function peakOf(data: Float32Array): number {
  let p = 0;
  for (let i = 0; i < data.length; i++) {
    const a = Math.abs(data[i]);
    if (a > p) p = a;
  }
  return p;
}

export function normalizePeak(data: Float32Array, target: number): void {
  const p = peakOf(data);
  if (p < 1e-9) return;
  const g = target / p;
  for (let i = 0; i < data.length; i++) data[i] *= g;
}

export function normalizeRms(data: Float32Array, target: number): void {
  let s = 0;
  for (let i = 0; i < data.length; i++) s += data[i] * data[i];
  const rms = Math.sqrt(s / Math.max(1, data.length));
  if (rms < 1e-9) return;
  const g = target / rms;
  for (let i = 0; i < data.length; i++) data[i] *= g;
}

export function fadeIn(data: Float32Array, samples: number): void {
  const n = Math.min(samples, data.length);
  for (let i = 0; i < n; i++) data[i] *= i / n;
}

export function fadeOut(data: Float32Array, samples: number): void {
  const n = Math.min(samples, data.length);
  const start = data.length - n;
  for (let i = 0; i < n; i++) {
    const g = 1 - i / n;
    data[start + i] *= g * g;
  }
}

export function removeDc(data: Float32Array): void {
  let s = 0;
  for (let i = 0; i < data.length; i++) s += data[i];
  const m = s / Math.max(1, data.length);
  for (let i = 0; i < data.length; i++) data[i] -= m;
}

/** Make a noise loop seamless by crossfading its tail into its head (equal power). */
export function makeLoopSeamless(src: Float32Array, fade: number): Float32Array {
  const len = src.length - fade;
  const out = new Float32Array(len);
  out.set(src.subarray(0, len));
  for (let i = 0; i < fade; i++) {
    const t = i / fade;
    const a = Math.cos((t * Math.PI) / 2);
    const b = Math.sin((t * Math.PI) / 2);
    out[i] = src[len + i] * a + src[i] * b;
  }
  return out;
}

/**
 * Quadrature (rotor) sine partial with exponential decay, accumulated into `out`.
 * Cheap: four multiplies per sample, no Math.sin in the loop.
 */
export function addPartial(
  out: Float32Array,
  sr: number,
  freq: number,
  amp: number,
  t60: number,
  opts: { start?: number; attack?: number; bloom?: number; glide?: number; glideTime?: number; phase?: number } = {},
): void {
  const start = Math.floor((opts.start ?? 0) * sr);
  if (freq <= 0 || freq >= sr * 0.48 || amp === 0) return;
  const n = out.length - start;
  if (n <= 0) return;
  const decay = Math.exp(-6.907755 / (t60 * sr));
  const attackS = Math.max(1, (opts.attack ?? 0.002) * sr);
  const bloomS = (opts.bloom ?? 0) * sr;
  const glide = opts.glide ?? 0;
  const glideS = Math.max(1, (opts.glideTime ?? 1) * sr);
  let x = Math.cos(opts.phase ?? 0);
  let y = Math.sin(opts.phase ?? 0);
  let c = 1;
  let s = 0;
  let env = amp;
  // Bloom: amplitude rises as (1 - b) where b decays from 1 (delayed swell of high gong partials).
  let b = bloomS > 0 ? 1 : 0;
  const bloomDecay = bloomS > 0 ? Math.exp(-1 / bloomS) : 0;
  const block = 64;
  const floor = 1e-4 * Math.abs(amp);
  for (let i = 0; i < n; i++) {
    if (i % block === 0) {
      const f = glide !== 0 ? freq * (1 + glide * Math.exp(-i / glideS)) : freq;
      const w = (2 * Math.PI * f) / sr;
      c = Math.cos(w);
      s = Math.sin(w);
      // Renormalise to kill numeric drift.
      const r = 1 / Math.sqrt(x * x + y * y);
      x *= r;
      y *= r;
      if (Math.abs(env) < floor && i > attackS + bloomS * 4) break;
    }
    const nx = x * c - y * s;
    y = x * s + y * c;
    x = nx;
    let a = env;
    if (i < attackS) a *= i / attackS;
    if (bloomS > 0) {
      a *= 1 - b;
      b *= bloomDecay;
    }
    out[start + i] += y * a;
    env *= decay;
  }
}

/** Exponentially decaying filtered noise burst added into `out` (used for strikes, crinkles, clicks). */
export function addNoiseBurst(
  out: Float32Array,
  sr: number,
  rand: () => number,
  start: number,
  amp: number,
  decaySec: number,
  filter: Biquad | null,
  maxSec = decaySec * 7,
): void {
  const s0 = Math.floor(start * sr);
  const n = Math.min(out.length - s0, Math.floor(maxSec * sr));
  const d = Math.exp(-1 / (decaySec * sr));
  let env = amp;
  for (let i = 0; i < n; i++) {
    const v = rand() * 2 - 1;
    out[s0 + i] += (filter ? filter.process(v) : v) * env;
    env *= d;
  }
}
