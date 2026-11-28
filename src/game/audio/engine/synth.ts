/**
 * Pure instrument synthesis (no Web Audio objects): every sampled instrument of the Era do Lume as
 * raw Float32Array channels. Runs in a Web Worker (synth.worker.ts) so the title screen never
 * stutters, or on the main thread as a fallback. Each task has its own seeded RNG, so results do not
 * depend on task order.
 */
import { Biquad, addNoiseBurst, addPartial, fadeIn, fadeOut, makeLoopSeamless, normalizePeak, normalizeRms, removeDc } from "./dsp";
import { Rng } from "./rng";
import { mtof } from "./theory";

export interface Raw {
  channels: Float32Array[];
  sr: number;
  /** MIDI pitch heard at playbackRate 1 (pitched instruments). */
  midi?: number;
}

/** Where a synthesised buffer goes in the bank. */
export type Slot =
  | "noise.white"
  | "noise.pink"
  | "noise.brown"
  | "impulse"
  | "chime"
  | "carillon"
  | "gong"
  | "drums.dum"
  | "drums.tek"
  | "drums.boom"
  | "paper.rustle"
  | "paper.unfold"
  | "paper.fold"
  | "paper.tick"
  | "paper.seal"
  | "cricket"
  | "harp";

export interface Part {
  slot: Slot;
  raw: Raw;
}

export const HARP_LOW = 43;
export const HARP_HIGH = 96;
export const HARP_STEP = 4;

/** Everything the SFX and the first bars need, in the order they are needed. */
export const ESSENTIAL_TASKS = ["noise", "impulse", "chime", "carillon", "drums", "paper0", "paper1", "gong", "crickets"];

export const HARP_TASKS: string[] = [];
for (let m = HARP_LOW; m <= HARP_HIGH; m += HARP_STEP) HARP_TASKS.push(`harp:${m}`);

function ftom(f: number): number {
  return 69 + 12 * Math.log2(f / 440);
}

function hash(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** Run one synthesis task; returns the buffers it produced. */
export function runSynthTask(task: string, sr: number, lowPower: boolean): Part[] {
  const s = new Synth(sr, lowPower, hash(task) ^ 0x10e5a11);
  switch (task) {
    case "noise":
      s.makeNoise();
      break;
    case "impulse":
      s.emit("impulse", s.makeImpulse(sr));
      break;
    case "chime":
      s.emit("chime", s.makeChime());
      break;
    case "carillon":
      s.emit("carillon", s.makeCarillon());
      break;
    case "gong":
      s.emit("gong", s.makeGong());
      break;
    case "drums":
      s.makeDrums();
      break;
    case "paper0":
      s.makePaper(0);
      break;
    case "paper1":
      s.makePaper(1);
      break;
    case "crickets":
      s.makeCrickets();
      break;
    default:
      if (task.startsWith("harp:")) s.emit("harp", s.makeHarp(Number(task.slice(5))));
      else throw new Error(`unknown synth task ${task}`);
  }
  return s.parts;
}

class Synth {
  readonly parts: Part[] = [];
  private readonly rng: Rng;

  constructor(
    private readonly sr: number,
    private readonly lowPower: boolean,
    seed: number,
  ) {
    this.rng = new Rng(seed);
  }

  emit(slot: Slot, raw: Raw): void {
    this.parts.push({ slot, raw });
  }

  private buf(channels: Float32Array[], sr = this.sr): Raw {
    return { channels, sr };
  }

  private rand = (): number => this.rng.next();

  // ---------------------------------------------------------------- noise

  makeNoise(): void {
    const sr = this.sr;
    const len = Math.floor(sr * 4.5);
    const fade = Math.floor(sr * 0.3);
    const total = len + fade;
    const r = this.rng;
    const white = new Float32Array(total);
    const pink = new Float32Array(total);
    const brown = new Float32Array(total);
    let b0 = 0,
      b1 = 0,
      b2 = 0,
      b3 = 0,
      b4 = 0,
      b5 = 0,
      b6 = 0,
      br = 0;
    for (let i = 0; i < total; i++) {
      const w = r.noise();
      white[i] = w;
      b0 = 0.99886 * b0 + w * 0.0555179;
      b1 = 0.99332 * b1 + w * 0.0750759;
      b2 = 0.969 * b2 + w * 0.153852;
      b3 = 0.8665 * b3 + w * 0.3104856;
      b4 = 0.55 * b4 + w * 0.5329522;
      b5 = -0.7616 * b5 - w * 0.016898;
      pink[i] = b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362;
      b6 = w * 0.115926;
      br = (br + 0.02 * r.noise()) / 1.02;
      brown[i] = br;
    }
    const finish = (d: Float32Array) => {
      removeDc(d);
      const loop = makeLoopSeamless(d, fade);
      normalizeRms(loop, 0.25);
      return this.buf([loop]);
    };
    this.emit("noise.white", finish(white));
    this.emit("noise.pink", finish(pink));
    this.emit("noise.brown", finish(brown));
  }

  // ---------------------------------------------------------------- reverb

  /**
   * Synthesised cathedral impulse response: sparse early reflections, then a diffuse tail whose
   * high frequencies die faster (air absorption). ConvolverNode needs the context's own rate.
   */
  makeImpulse(sr: number): Raw {
    const r = new Rng(0x5a1a + sr);
    // The convolver is the single most expensive node: keep the IR as short as the hall allows.
    const len = this.lowPower ? 2.8 : 4.0;
    const rt60 = this.lowPower ? 2.5 : 3.5;
    const pre = 0.024;
    const n = Math.floor(len * sr);
    const chans: Float32Array[] = [];
    for (let ch = 0; ch < 2; ch++) {
      const d = new Float32Array(n);
      for (let k = 0; k < 22; k++) {
        const t = 0.006 + Math.pow(r.next(), 1.4) * 0.11;
        const idx = Math.floor(t * sr);
        const amp = 0.42 * Math.pow(1 - t / 0.13, 1.4) * r.sign() * r.range(0.35, 1);
        for (let j = 0; j < 6 && idx + j < n; j++) d[idx + j] += amp * (1 - j / 6);
      }
      const hp = Biquad.highpass(sr, 70, 0.6);
      const pre0 = Math.floor(pre * sr);
      const dec = Math.pow(10, -3 / (rt60 * sr));
      let env = 1;
      let lp = 0;
      let a = 0.5;
      let comp = 1;
      for (let i = pre0; i < n; i++) {
        const t = (i - pre0) / sr;
        if (((i - pre0) & 31) === 0) {
          const fc = 1100 + 10500 * Math.exp(-t * 1.35);
          a = 1 - Math.exp((-2 * Math.PI * fc) / sr);
          comp = Math.sqrt((2 - a) / a) * 0.35;
        }
        lp += a * (r.noise() - lp);
        const build = t < 0.08 ? t / 0.08 : 1;
        d[i] += hp.process(lp) * env * comp * build * 0.55;
        env *= dec;
      }
      fadeOut(d, Math.floor(0.35 * sr));
      chans.push(d);
    }
    return this.buf(chans, sr);
  }

  // ---------------------------------------------------------------- bells

  /** Church-bell carillon (minor-third bell partials), stereo through slow beating partners. */
  makeCarillon(): Raw {
    const sr = this.sr;
    const ref = 67;
    const f = mtof(ref);
    const len = this.lowPower ? 4.2 : 5.5;
    const n = Math.floor(len * sr);
    const M = new Float32Array(n);
    const L = new Float32Array(n);
    const R = new Float32Array(n);
    const r = this.rng;
    // [ratio to prime, amplitude, T60 seconds]
    const partials: [number, number, number][] = [
      [0.5, 0.3, 9],
      [1.0, 0.42, 6.5],
      [1.183, 0.36, 5],
      [1.506, 0.13, 3.6],
      [2.0, 0.5, 3.4],
      [2.514, 0.18, 2.3],
      [2.662, 0.13, 2.0],
      [3.011, 0.15, 1.6],
      [4.166, 0.09, 1.1],
      [5.433, 0.05, 0.8],
      [6.796, 0.035, 0.55],
    ];
    partials.forEach(([ratio, amp, t60], i) => {
      const fr = f * ratio * (1 + r.range(-0.0015, 0.0015));
      addPartial(M, sr, fr, amp * 0.62, t60, { phase: r.range(0, 6.28), attack: 0.0012 });
      if (i < 6) {
        addPartial(L, sr, fr + r.range(0.25, 0.8), amp * 0.38, t60 * 0.92, { phase: r.range(0, 6.28), attack: 0.0012 });
        addPartial(R, sr, fr - r.range(0.25, 0.8), amp * 0.38, t60 * 0.92, { phase: r.range(0, 6.28), attack: 0.0012 });
      }
    });
    const strikeL = Biquad.highpass(sr, 2600, 0.7);
    const strikeR = Biquad.highpass(sr, 2600, 0.7);
    addNoiseBurst(L, sr, this.rand, 0, 0.16, 0.0035, strikeL);
    addNoiseBurst(R, sr, this.rand, 0, 0.16, 0.0035, strikeR);
    for (let i = 0; i < n; i++) {
      L[i] += M[i];
      R[i] += M[i];
    }
    this.finishStereo(L, R, 0.82, 0.4);
    return { ...this.buf([L, R]), midi: ref };
  }

  /** Small glassy "Lume" chime: bar-like partials, sweet and bright. */
  makeChime(): Raw {
    const sr = this.sr;
    const ref = 84;
    const f = mtof(ref);
    const len = 3.6;
    const n = Math.floor(len * sr);
    const L = new Float32Array(n);
    const R = new Float32Array(n);
    const r = this.rng;
    const partials: [number, number, number][] = [
      [1.0, 1.0, 3.4],
      [2.0, 0.14, 2.4],
      [3.93, 0.26, 1.1],
      [5.4, 0.1, 0.7],
      [9.24, 0.05, 0.35],
    ];
    for (const [ratio, amp, t60] of partials) {
      const fr = f * ratio;
      addPartial(L, sr, fr + (ratio === 1 ? 0.35 : 0), amp, t60, { phase: r.range(0, 6.28), attack: 0.0015 });
      addPartial(R, sr, fr - (ratio === 1 ? 0.35 : 0), amp, t60, { phase: r.range(0, 6.28), attack: 0.0015 });
    }
    addNoiseBurst(L, sr, this.rand, 0, 0.06, 0.0015, Biquad.bandpass(sr, 4200, 1.2));
    addNoiseBurst(R, sr, this.rand, 0, 0.06, 0.0015, Biquad.bandpass(sr, 4200, 1.2));
    this.finishStereo(L, R, 0.8, 0.3);
    return { ...this.buf([L, R]), midi: ref };
  }

  /** Deep tam-tam: inharmonic partials, high ones bloom after the strike, slight downward glide. */
  makeGong(): Raw {
    const sr = this.sr;
    const ref = 36;
    const f = mtof(ref);
    const len = this.lowPower ? 6 : 8;
    const n = Math.floor(len * sr);
    const M = new Float32Array(n);
    const L = new Float32Array(n);
    const R = new Float32Array(n);
    const r = this.rng;
    const ratios = [1, 1.47, 1.98, 2.43, 2.92, 3.51, 4.07, 4.62, 5.29, 6.03, 6.81, 7.66, 8.53, 9.61, 10.84, 12.2, 13.7, 15.4];
    const count = this.lowPower ? 13 : ratios.length;
    for (let i = 0; i < count; i++) {
      const fr = f * ratios[i] * (1 + r.range(-0.006, 0.006));
      const amp = 0.55 / Math.pow(1 + i * 0.5, 0.8);
      const t60 = 7.5 / (1 + i * 0.2);
      const bloom = i < 3 ? 0 : 0.06 * i;
      const glide = i < 6 ? 0.02 : 0.007;
      addPartial(M, sr, fr, amp * 0.6, t60, { phase: r.range(0, 6.28), attack: 0.004, bloom, glide, glideTime: 0.8 });
      if (i < 8) {
        addPartial(L, sr, fr * 1.0035, amp * 0.4, t60 * 0.9, { phase: r.range(0, 6.28), attack: 0.004, bloom: bloom * 1.3, glide });
        addPartial(R, sr, fr * 0.9965, amp * 0.4, t60 * 0.9, { phase: r.range(0, 6.28), attack: 0.004, bloom: bloom * 1.3, glide });
      }
    }
    // Felt mallet: soft low thump and a breath of noise.
    addPartial(M, sr, f * 0.72, 0.35, 0.3, { attack: 0.003, glide: 0.25, glideTime: 0.04 });
    addNoiseBurst(M, sr, this.rand, 0, 0.22, 0.018, Biquad.lowpass(sr, 420, 0.7));
    for (let i = 0; i < n; i++) {
      L[i] += M[i];
      R[i] += M[i];
    }
    this.finishStereo(L, R, 0.85, 0.6);
    return { ...this.buf([L, R]), midi: ref };
  }

  // ---------------------------------------------------------------- drums

  private makeDrum(kind: "dum" | "tek" | "boom"): Raw {
    const sr = this.sr;
    const r = this.rng;
    const spec = {
      dum: {
        f0: 74 * r.range(0.97, 1.03),
        len: 1.4,
        modes: [
          [1, 1, 0.95],
          [1.59, 0.45, 0.5],
          [2.14, 0.3, 0.32],
          [2.3, 0.22, 0.28],
          [2.65, 0.16, 0.22],
          [2.92, 0.12, 0.18],
          [3.16, 0.08, 0.15],
        ],
        glide: 0.32,
        glideTime: 0.03,
        slap: { f: 650, q: 0.9, decay: 0.018, amp: 0.35, hp: false },
      },
      tek: {
        f0: 74 * r.range(0.97, 1.03),
        len: 0.5,
        modes: [
          [2.3, 0.5, 0.14],
          [2.65, 0.45, 0.12],
          [3.6, 0.35, 0.1],
          [4.06, 0.3, 0.09],
          [5.2, 0.2, 0.07],
          [1, 0.15, 0.2],
        ],
        glide: 0.08,
        glideTime: 0.02,
        slap: { f: 2300, q: 1.2, decay: 0.012, amp: 0.6, hp: true },
      },
      boom: {
        f0: 47 * r.range(0.98, 1.02),
        len: 2.8,
        modes: [
          [1, 1, 2.2],
          [1.59, 0.35, 1.1],
          [2.14, 0.2, 0.7],
          [2.3, 0.15, 0.6],
          [2.65, 0.1, 0.5],
        ],
        glide: 0.55,
        glideTime: 0.045,
        slap: { f: 260, q: 0.7, decay: 0.04, amp: 0.5, hp: false },
      },
    }[kind];
    const n = Math.floor(spec.len * sr);
    const d = new Float32Array(n);
    for (const [ratio, amp, t60] of spec.modes) {
      addPartial(d, sr, spec.f0 * ratio, amp, t60, {
        attack: 0.0012,
        glide: spec.glide,
        glideTime: spec.glideTime,
        phase: r.range(0, 6.28),
      });
    }
    const s = spec.slap;
    addNoiseBurst(d, sr, this.rand, 0, s.amp, s.decay, kind === "boom" ? Biquad.lowpass(sr, s.f, s.q) : Biquad.bandpass(sr, s.f, s.q));
    if (s.hp) addNoiseBurst(d, sr, this.rand, 0, 0.25, 0.002, Biquad.highpass(sr, 5000, 0.7));
    removeDc(d);
    fadeIn(d, 24);
    fadeOut(d, Math.floor(0.08 * sr));
    normalizePeak(d, 0.85);
    return this.buf([d]);
  }

  makeDrums(): void {
    this.emit("drums.dum", this.makeDrum("dum"));
    this.emit("drums.dum", this.makeDrum("dum"));
    this.emit("drums.tek", this.makeDrum("tek"));
    this.emit("drums.tek", this.makeDrum("tek"));
    this.emit("drums.boom", this.makeDrum("boom"));
  }

  // ---------------------------------------------------------------- paper, quill, wax

  /** Scatter crinkle grains (tiny resonant noise bursts) following a density curve. */
  private crinkles(
    out: Float32Array,
    o: {
      start: number;
      dur: number;
      count: number;
      density: (u: number) => number;
      fc: (u: number) => number;
      spread: number;
      amp: number;
      grainMs: [number, number];
      q?: [number, number];
    },
  ): void {
    const r = this.rng;
    const sr = this.sr;
    let placed = 0;
    let guard = 0;
    while (placed < o.count && guard++ < o.count * 40) {
      const u = r.next();
      if (r.next() > o.density(u)) continue;
      placed++;
      const fc = o.fc(u) * Math.pow(2, r.gauss() * o.spread);
      const q = r.range(o.q?.[0] ?? 0.8, o.q?.[1] ?? 2.6);
      const amp = o.amp * Math.pow(r.next(), 2.2) * o.density(u);
      const decay = r.range(o.grainMs[0], o.grainMs[1]) / 1000 / 3;
      addNoiseBurst(out, sr, this.rand, o.start + u * o.dur, amp, decay, Biquad.bandpass(sr, Math.min(fc, sr * 0.45), q));
    }
  }

  /** Continuous filtered noise bed with an amplitude envelope and a swept band-pass centre. */
  private swish(
    out: Float32Array,
    start: number,
    dur: number,
    amp: number,
    env: (u: number) => number,
    fc: (u: number) => number,
    q: number,
  ): void {
    const sr = this.sr;
    const s0 = Math.floor(start * sr);
    const n = Math.min(out.length - s0, Math.floor(dur * sr));
    const bp = Biquad.bandpass(sr, fc(0), q);
    for (let i = 0; i < n; i++) {
      const u = i / n;
      if ((i & 63) === 0) bp.retuneBandpass(sr, fc(u), q);
      out[s0 + i] += bp.process(this.rng.noise()) * amp * env(u);
    }
  }

  makePaper(variant: number): void {
    const sr = this.sr;
    const r = this.rng;
    const bump = (u: number, c: number, w: number) => Math.exp(-((u - c) * (u - c)) / (2 * w * w));
    const lognFc = (lo: number, hi: number) => () => lo * Math.pow(hi / lo, r.next());

    // Rustle: two "shff" lobes, stereo with independent grains.
    for (let k = 0; k < 2; k++) {
      const len = 0.62;
      const n = Math.floor(len * sr);
      const L = new Float32Array(n);
      const R = new Float32Array(n);
      const c1 = r.range(0.18, 0.3);
      const c2 = r.range(0.55, 0.72);
      const dens = (u: number) => Math.min(1, bump(u, c1, 0.1) + 0.85 * bump(u, c2, 0.13));
      const fc = lognFc(1500, 7500);
      for (const ch of [L, R]) {
        this.crinkles(ch, { start: 0.01, dur: 0.56, count: 170, density: dens, fc, spread: 0.25, amp: 0.9, grainMs: [0.6, 3.2] });
        this.swish(ch, 0.01, 0.58, 0.09, dens, () => 3000, 0.6);
      }
      this.finishStereo(L, R, 0.75, 0.04);
      this.emit("paper.rustle", this.buf([L, R]));
    }

    // Unfold: brightening sweep, crinkles thicken, a crisp snap as the sheet opens flat.
    {
      const len = 0.58;
      const n = Math.floor(len * sr);
      const L = new Float32Array(n);
      const R = new Float32Array(n);
      const snapU = r.range(0.66, 0.76);
      const dens = (u: number) => Math.min(1, Math.pow(u, 0.7) * Math.pow(1 - u, 0.35) * 1.8);
      const fc = (u: number) => 1500 + 4500 * u * r.range(0.6, 1.3);
      for (const ch of [L, R]) {
        this.crinkles(ch, { start: 0.0, dur: 0.52, count: 140, density: dens, fc, spread: 0.3, amp: 0.7, grainMs: [0.6, 2.8] });
        this.crinkles(ch, {
          start: snapU * 0.52,
          dur: 0.03,
          count: 14,
          density: () => 1,
          fc: () => r.range(2500, 6000),
          spread: 0.2,
          amp: 1.0,
          grainMs: [0.4, 1.6],
        });
        this.swish(ch, 0, 0.55, 0.16, (u) => Math.pow(Math.sin(Math.PI * u), 1.5), (u) => 700 * Math.pow(5, u), 0.8);
        this.swish(ch, 0, 0.5, 0.06, (u) => Math.sin(Math.PI * u), () => 380, 0.7);
      }
      this.finishStereo(L, R, 0.75, 0.04);
      this.emit("paper.unfold", this.buf([L, R]));
    }

    // Fold: darkening sweep and a soft tap as the sheet lands.
    {
      const len = 0.55;
      const n = Math.floor(len * sr);
      const L = new Float32Array(n);
      const R = new Float32Array(n);
      const tapU = r.range(0.72, 0.8);
      const dens = (u: number) => Math.min(1, Math.pow(1 - u, 0.6) * Math.pow(u, 0.3) * 1.8);
      const fc = (u: number) => 1400 + 4000 * (1 - u) * r.range(0.6, 1.3);
      for (const ch of [L, R]) {
        this.crinkles(ch, { start: 0.0, dur: 0.45, count: 120, density: dens, fc, spread: 0.3, amp: 0.65, grainMs: [0.6, 2.8] });
        this.swish(ch, 0, 0.45, 0.15, (u) => Math.pow(Math.sin(Math.PI * u), 1.3), (u) => 3200 * Math.pow(0.25, u), 0.8);
      }
      const M = new Float32Array(n);
      addPartial(M, sr, 140, 0.32, 0.09, { start: tapU * 0.5, attack: 0.0015, glide: 0.4, glideTime: 0.01 });
      addNoiseBurst(M, sr, this.rand, tapU * 0.5, 0.28, 0.006, Biquad.lowpass(sr, 1100, 0.7));
      for (let i = 0; i < n; i++) {
        L[i] += M[i];
        R[i] += M[i];
      }
      this.finishStereo(L, R, 0.75, 0.04);
      this.emit("paper.fold", this.buf([L, R]));
    }

    // Quill ticks: a crisp nib click with a hair of scratch.
    for (let k = 0; k < 3; k++) {
      const len = 0.07;
      const n = Math.floor(len * sr);
      const d = new Float32Array(n);
      addNoiseBurst(d, sr, this.rand, 0.002, 0.9, 0.0005, Biquad.bandpass(sr, r.range(3200, 6200), 1.4));
      addNoiseBurst(d, sr, this.rand, 0.004, 0.22, r.range(0.005, 0.009), Biquad.bandpass(sr, r.range(5000, 7500), 0.9));
      addPartial(d, sr, r.range(900, 1500), 0.1, 0.025, { start: 0.002, attack: 0.0004 });
      removeDc(d);
      fadeOut(d, Math.floor(0.012 * sr));
      normalizePeak(d, 0.8);
      this.emit("paper.tick", this.buf([d]));
    }

    // Wax seal: paper slide, a heavy soft thump, the squelch of warm wax, then crackles cooling.
    {
      const len = 1.5;
      const n = Math.floor(len * sr);
      const L = new Float32Array(n);
      const R = new Float32Array(n);
      const M = new Float32Array(n);
      const hit = 0.045;
      for (const ch of [L, R]) {
        this.crinkles(ch, { start: 0, dur: 0.05, count: 30, density: () => 1, fc: lognFc(2000, 7000), spread: 0.2, amp: 0.25, grainMs: [0.5, 2] });
        this.crinkles(ch, {
          start: 0.08,
          dur: 0.5,
          count: 70,
          density: (u) => Math.exp(-u * 3),
          fc: lognFc(1800, 6500),
          spread: 0.2,
          amp: 0.12,
          grainMs: [0.6, 2.5],
        });
      }
      addPartial(M, sr, 86 + variant * 6, 1.0, 0.3, { start: hit, attack: 0.001, glide: 0.65, glideTime: 0.02 });
      addPartial(M, sr, 215, 0.32, 0.1, { start: hit, attack: 0.001, glide: 0.3, glideTime: 0.015 });
      addNoiseBurst(M, sr, this.rand, hit, 0.55, 0.012, Biquad.lowpass(sr, 900, 0.8));
      addNoiseBurst(M, sr, this.rand, hit + 0.008, 0.22, 0.05, Biquad.bandpass(sr, 420, 5));
      // Wax crackle: sparse clicks, thinning out as it cools.
      for (const ch of [L, R]) {
        const clicks = r.int(18, 26);
        for (let c = 0; c < clicks; c++) {
          const t = hit + 0.02 + -Math.log(1 - r.next() * 0.97) * 0.16;
          if (t > len - 0.05) continue;
          const amp = 0.5 * Math.exp(-(t - hit) / 0.35) * Math.pow(r.next(), 1.3);
          addNoiseBurst(ch, sr, this.rand, t, amp, r.range(0.0003, 0.0012), Biquad.bandpass(sr, r.range(1800, 6000), r.range(3, 6)));
        }
      }
      for (let i = 0; i < n; i++) {
        L[i] += M[i];
        R[i] += M[i];
      }
      this.finishStereo(L, R, 0.85, 0.15);
      this.emit("paper.seal", this.buf([L, R]));
    }
  }

  // ---------------------------------------------------------------- crickets

  makeCrickets(): void {
    const sr = this.sr;
    const r = this.rng;
    for (let k = 0; k < 3; k++) {
      const f = r.range(4300, 5100);
      const pulses = r.int(3, 4);
      const pulse = r.range(0.011, 0.016);
      const gap = r.range(0.007, 0.011);
      const len = pulses * (pulse + gap) + 0.02;
      const n = Math.floor(len * sr);
      const d = new Float32Array(n);
      for (let p = 0; p < pulses; p++) {
        const s0 = Math.floor(p * (pulse + gap) * sr);
        const pn = Math.floor(pulse * sr);
        for (let i = 0; i < pn && s0 + i < n; i++) {
          const u = i / pn;
          const env = Math.pow(Math.sin(Math.PI * u), 2) * (1 - 0.15 * p);
          const ph = (2 * Math.PI * f * (s0 + i)) / sr;
          d[s0 + i] += env * (Math.sin(ph) + 0.12 * Math.sin(2 * ph));
        }
      }
      normalizePeak(d, 0.8);
      this.emit("cricket", this.buf([d]));
    }
  }

  // ---------------------------------------------------------------- harp

  /**
   * Karplus–Strong gut-string harp/lyre pluck with finger-position comb, pitch-dependent loop
   * filter (keeps high strings ringing) and a small wooden body (resonant EQ).
   */
  makeHarp(midi: number): Raw {
    const sr = this.sr;
    const r = this.rng;
    const f = mtof(midi);
    const N = Math.max(4, Math.floor(sr / f - 0.3));
    const u = Math.min(1, Math.max(0, (midi - HARP_LOW) / (HARP_HIGH - HARP_LOW)));
    const S = 0.5 - 0.38 * u; // loop-filter stretch: less damping for high strings
    const actualF = sr / (N + S);
    const t60 = Math.min(7, Math.max(1.6, 6.5 * Math.pow(110 / f, 0.42)));
    const len = Math.min(this.lowPower ? 3.4 : 4.8, t60 * 0.85 + 0.4);
    const n = Math.floor(len * sr);
    const out = new Float32Array(n);

    // Excitation: soft noise burst (finger), with comb at the pluck position.
    const exc = new Float32Array(N);
    const bright = 0.22 + 0.4 * u;
    let lp = 0;
    for (let k = 0; k < N; k++) {
      lp += bright * (r.noise() - lp);
      exc[k] = lp;
    }
    const P = Math.max(1, Math.round(N * r.range(0.11, 0.17)));
    const combed = new Float32Array(N);
    for (let k = 0; k < N; k++) combed[k] = exc[k] - (k >= P ? exc[k - P] : 0) * 0.9;
    removeDc(combed);

    const rho = Math.pow(10, -3 / (f * t60));
    for (let i = 0; i < n; i++) {
      const a = i >= N ? out[i - N] : 0;
      const b = i >= N + 1 ? out[i - N - 1] : 0;
      out[i] = (i < N ? combed[i] : 0) + rho * ((1 - S) * a + S * b);
    }

    // Nail/finger transient and wooden body.
    addNoiseBurst(out, sr, this.rand, 0, 0.12, 0.0018, Biquad.bandpass(sr, 2800 + 2000 * u, 1.1));
    Biquad.peaking(sr, 196, 1.4, 4).run(out);
    Biquad.peaking(sr, 470, 2, 2.5).run(out);
    Biquad.peaking(sr, 1250, 1.2, 1.5).run(out);
    Biquad.highshelf(sr, 4600, -6.5).run(out);
    Biquad.highpass(sr, 55, 0.7).run(out);
    removeDc(out);
    fadeIn(out, 12);
    fadeOut(out, Math.floor(0.3 * sr));
    normalizePeak(out, 0.8);
    return { ...this.buf([out]), midi: ftom(actualF) };
  }

  // ---------------------------------------------------------------- utils

  private finishStereo(L: Float32Array, R: Float32Array, peak: number, fadeSec: number): void {
    removeDc(L);
    removeDc(R);
    fadeIn(L, 16);
    fadeIn(R, 16);
    fadeOut(L, Math.floor(fadeSec * this.sr));
    fadeOut(R, Math.floor(fadeSec * this.sr));
    let p = 0;
    for (let i = 0; i < L.length; i++) p = Math.max(p, Math.abs(L[i]), Math.abs(R[i]));
    if (p > 1e-9) {
      const g = peak / p;
      for (let i = 0; i < L.length; i++) {
        L[i] *= g;
        R[i] *= g;
      }
    }
  }
}
