/** Real-time voices built from native nodes only (no per-sample JS): sampler, choir, drone, horn. */
import type { Rng } from "./rng";
import { mtof } from "./theory";
import { dbToGain } from "./types";
import { kBiquad, kOsc } from "./nodes";

/** One-shot buffer playback; nodes are released when it ends. */
export function playBuffer(
  ctx: BaseAudioContext,
  buffer: AudioBuffer,
  dest: AudioNode,
  when: number,
  opts: { rate?: number; gain?: number; pan?: number; duration?: number; offset?: number } = {},
): { src: AudioBufferSourceNode; gain: GainNode } {
  const src = ctx.createBufferSource();
  src.buffer = buffer;
  src.playbackRate.value = opts.rate ?? 1;
  const g = ctx.createGain();
  g.gain.value = opts.gain ?? 1;
  src.connect(g);
  let p: StereoPannerNode | null = null;
  if (opts.pan) {
    p = ctx.createStereoPanner();
    p.pan.value = Math.max(-1, Math.min(1, opts.pan));
    g.connect(p).connect(dest);
  } else {
    g.connect(dest);
  }
  const t = Math.max(when, ctx.currentTime);
  if (opts.duration !== undefined) src.start(t, opts.offset ?? 0, opts.duration);
  else src.start(t, opts.offset ?? 0);
  src.onended = () => {
    src.disconnect();
    g.disconnect();
    p?.disconnect();
  };
  return { src, gain: g };
}

// ------------------------------------------------------------------ choir

export type Vowel = "a" | "e" | "i" | "o" | "u";

/** Alto-ish ensemble formants: centre Hz, level dB, bandwidth Hz. */
const FORMANTS: Record<Vowel, { f: number[]; db: number[]; bw: number[] }> = {
  a: { f: [800, 1150, 2800, 3500], db: [0, -4, -20, -36], bw: [80, 90, 120, 130] },
  e: { f: [400, 1600, 2700, 3300], db: [0, -24, -30, -35], bw: [60, 80, 120, 150] },
  i: { f: [350, 1700, 2700, 3700], db: [0, -20, -30, -36], bw: [50, 100, 120, 150] },
  o: { f: [450, 800, 2830, 3500], db: [0, -9, -16, -28], bw: [70, 80, 100, 130] },
  u: { f: [325, 700, 2530, 3500], db: [0, -12, -30, -40], bw: [50, 60, 170, 180] },
};
/** An ensemble smears formants: widen the bands for a softer, less "talk-box" timbre. */
const BW_SPREAD = 1.9;

export class FormantBank {
  readonly input: GainNode;
  readonly output: GainNode;
  private readonly filters: BiquadFilterNode[] = [];
  private readonly gains: GainNode[] = [];
  private readonly extra: AudioNode[] = [];

  constructor(ctx: BaseAudioContext, vowel: Vowel) {
    this.input = ctx.createGain();
    this.output = ctx.createGain();
    const F = FORMANTS[vowel];
    const sum = ctx.createGain();
    for (let i = 0; i < 4; i++) {
      const bp = kBiquad(ctx);
      bp.type = "bandpass";
      bp.frequency.value = F.f[i];
      bp.Q.value = F.f[i] / (F.bw[i] * BW_SPREAD);
      const g = ctx.createGain();
      g.gain.value = dbToGain(F.db[i]) * (i === 0 ? 1 : 1.25);
      this.input.connect(bp).connect(g).connect(sum);
      this.filters.push(bp);
      this.gains.push(g);
    }
    // Chest warmth under the formants.
    const body = kBiquad(ctx);
    body.type = "lowpass";
    body.frequency.value = 420;
    body.Q.value = 0.6;
    const bodyGain = ctx.createGain();
    bodyGain.gain.value = 0.22;
    this.input.connect(body).connect(bodyGain).connect(sum);
    const air = kBiquad(ctx);
    air.type = "lowpass";
    air.frequency.value = 5600;
    air.Q.value = 0.5;
    sum.connect(air).connect(this.output);
    this.extra.push(sum, body, bodyGain, air);
  }

  setVowel(v: Vowel, t: number, glide: number): void {
    const F = FORMANTS[v];
    const tc = Math.max(0.01, glide / 3);
    for (let i = 0; i < 4; i++) {
      this.filters[i].frequency.setTargetAtTime(F.f[i], t, tc);
      this.filters[i].Q.setTargetAtTime(F.f[i] / (F.bw[i] * BW_SPREAD), t, tc);
      this.gains[i].gain.setTargetAtTime(dbToGain(F.db[i]) * (i === 0 ? 1 : 1.25), t, tc);
    }
  }

  disconnect(): void {
    for (const n of [this.input, this.output, ...this.filters, ...this.gains, ...this.extra]) n.disconnect();
  }
}

/** Slow stereo chorus: two modulated delay taps panned apart. */
export class Chorus {
  readonly input: GainNode;
  readonly output: GainNode;
  private readonly lfos: OscillatorNode[] = [];
  private readonly nodes: AudioNode[] = [];

  constructor(ctx: BaseAudioContext, t: number) {
    this.input = ctx.createGain();
    this.output = ctx.createGain();
    const dry = ctx.createGain();
    dry.gain.value = 0.72;
    this.input.connect(dry).connect(this.output);
    this.nodes.push(dry);
    const taps: [number, number, number, number][] = [
      // base delay s, depth s, rate Hz, pan
      [0.014, 0.0028, 0.21, -0.65],
      [0.021, 0.0036, 0.13, 0.65],
    ];
    for (const [base, depth, rate, pan] of taps) {
      const d = ctx.createDelay(0.05);
      d.delayTime.value = base;
      const lfo = kOsc(ctx);
      lfo.frequency.value = rate;
      const lg = ctx.createGain();
      lg.gain.value = depth;
      lfo.connect(lg).connect(d.delayTime);
      const g = ctx.createGain();
      g.gain.value = 0.5;
      const p = ctx.createStereoPanner();
      p.pan.value = pan;
      this.input.connect(d).connect(g).connect(p).connect(this.output);
      lfo.start(t);
      this.lfos.push(lfo);
      this.nodes.push(d, lg, g, p);
    }
  }

  stop(t: number): void {
    for (const l of this.lfos) l.stop(t);
  }

  disconnect(): void {
    for (const n of [this.input, this.output, ...this.lfos, ...this.nodes]) n.disconnect();
  }
}

export class ChoirNote {
  readonly env: GainNode;
  private readonly oscs: OscillatorNode[] = [];
  private released = false;

  constructor(
    ctx: BaseAudioContext,
    dest: AudioNode,
    readonly midi: number,
    t: number,
    level: number,
    attack: number,
    vibrato: AudioNode[],
    rng: Rng,
    voices = 3,
  ) {
    this.env = ctx.createGain();
    this.env.gain.value = 0;
    this.env.gain.setValueAtTime(0, t);
    this.env.gain.setTargetAtTime(level, t, Math.max(0.01, attack / 3));
    this.env.connect(dest);
    const spread = voices >= 3 ? [-9, 1, 10] : [-7, 7];
    for (let k = 0; k < spread.length; k++) {
      const o = kOsc(ctx);
      o.type = "sawtooth";
      o.frequency.value = mtof(midi);
      const base = spread[k] + rng.range(-3, 3);
      // Singers scoop up into the note.
      o.detune.setValueAtTime(base - rng.range(25, 45), t);
      o.detune.setTargetAtTime(base, t, 0.14);
      vibrato[k % vibrato.length].connect(o.detune);
      o.connect(this.env);
      o.start(t);
      this.oscs.push(o);
    }
  }

  /** Shape the held note (slow crescendo/decrescendo while it sings). */
  swell(level: number, t: number, tc: number): void {
    if (this.released) return;
    this.env.gain.setTargetAtTime(level, t, tc);
  }

  release(t: number, time: number): void {
    if (this.released) return;
    this.released = true;
    const tc = Math.max(0.008, time / 3);
    this.env.gain.cancelScheduledValues(t);
    this.env.gain.setTargetAtTime(0, t, tc);
    const end = t + tc * 6.5;
    for (const o of this.oscs) {
      o.stop(end);
      o.onended = () => o.disconnect();
    }
    this.oscs[0].addEventListener("ended", () => this.env.disconnect());
  }
}

/** Formant choir: notes → formant bank → chorus → out. Vibrato LFOs are shared per section. */
export class ChoirSection {
  readonly bank: FormantBank;
  readonly chorus: Chorus;
  readonly out: GainNode;
  private readonly lfos: OscillatorNode[] = [];
  /** One summed vibrato+drift control per voice layer (connects to oscillator detune). */
  private readonly vib: GainNode[] = [];
  private readonly vibNodes: GainNode[] = [];
  private notes = new Set<ChoirNote>();

  constructor(
    private readonly ctx: BaseAudioContext,
    dest: AudioNode,
    private readonly rng: Rng,
    vowel: Vowel,
    t: number,
    private readonly voices = 3,
  ) {
    this.bank = new FormantBank(ctx, vowel);
    this.chorus = new Chorus(ctx, t);
    this.out = ctx.createGain();
    this.bank.output.connect(this.chorus.input);
    this.chorus.output.connect(this.out).connect(dest);
    const rates = [4.8, 5.25, 5.7];
    for (const rate of rates) {
      const sum = ctx.createGain();
      const lfo = kOsc(ctx);
      lfo.frequency.value = rate * rng.range(0.96, 1.04);
      const g = ctx.createGain();
      g.gain.value = rng.range(11, 16);
      lfo.connect(g).connect(sum);
      // Slow drift on top of vibrato (cents), so the ensemble never locks.
      const drift = kOsc(ctx);
      drift.frequency.value = rng.range(0.07, 0.16);
      const dg = ctx.createGain();
      dg.gain.value = rng.range(4, 7);
      drift.connect(dg).connect(sum);
      lfo.start(t);
      drift.start(t);
      this.lfos.push(lfo, drift);
      this.vib.push(sum);
      this.vibNodes.push(sum, g, dg);
    }
  }

  sing(midi: number, t: number, level: number, attack: number): ChoirNote {
    const note = new ChoirNote(this.ctx, this.bank.input, midi, t, level * (this.voices >= 3 ? 1 : 1.2), attack, this.vib, this.rng, this.voices);
    this.notes.add(note);
    return note;
  }

  active(): ChoirNote[] {
    return [...this.notes];
  }

  releaseAll(t: number, time: number): void {
    for (const n of this.notes) n.release(t, time);
    this.notes.clear();
  }

  /** Stop LFOs and free the graph after `t`. */
  stop(t: number): void {
    this.releaseAll(t, 0.05);
    for (const l of this.lfos) l.stop(t + 0.5);
    this.chorus.stop(t + 0.5);
    this.lfos[0].onended = () => {
      this.bank.disconnect();
      this.chorus.disconnect();
      this.out.disconnect();
      for (const v of this.vibNodes) v.disconnect();
    };
  }
}

// ------------------------------------------------------------------ drone

/** Bowed drone voice: detuned saws through a breathing low-pass, a hair of bow noise. */
export class DroneVoice {
  private readonly env: GainNode;
  private readonly srcs: AudioScheduledSourceNode[] = [];
  private readonly nodes: AudioNode[] = [];

  constructor(
    ctx: BaseAudioContext,
    dest: AudioNode,
    midi: number,
    t: number,
    level: number,
    fadeIn: number,
    mod: { filter: AudioNode; amp: AudioNode },
    noise: AudioBuffer | null,
    rng: Rng,
  ) {
    const f = mtof(midi);
    this.env = ctx.createGain();
    this.env.gain.setValueAtTime(0, t);
    this.env.gain.setTargetAtTime(level, t, fadeIn / 3);
    const breath = ctx.createGain();
    breath.gain.value = 1;
    mod.amp.connect(breath.gain);
    const lp = kBiquad(ctx);
    lp.type = "lowpass";
    lp.frequency.value = Math.min(1100, f * 3.4);
    lp.Q.value = 0.9;
    mod.filter.connect(lp.detune);
    lp.connect(breath).connect(this.env).connect(dest);
    const shapes: [OscillatorType, number, number][] = [
      ["sawtooth", -6 + rng.range(-2, 2), 0.5],
      ["sawtooth", 7 + rng.range(-2, 2), 0.5],
      ["triangle", 0, 0.7],
    ];
    for (const [type, detune, g] of shapes) {
      const o = kOsc(ctx);
      o.type = type;
      o.frequency.value = f;
      o.detune.value = detune;
      const og = ctx.createGain();
      og.gain.value = g;
      o.connect(og).connect(lp);
      o.start(t);
      this.srcs.push(o);
      this.nodes.push(og);
    }
    if (noise) {
      // Rosin on the string: narrow noise band at the 2nd/3rd harmonic.
      const ns = ctx.createBufferSource();
      ns.buffer = noise;
      ns.loop = true;
      const bp = kBiquad(ctx);
      bp.type = "bandpass";
      bp.frequency.value = f * 2.5;
      bp.Q.value = 9;
      const ng = ctx.createGain();
      ng.gain.value = 0.35;
      ns.connect(bp).connect(ng).connect(breath);
      ns.start(t, rng.range(0, 3));
      this.srcs.push(ns);
      this.nodes.push(bp, ng);
    }
    this.nodes.push(breath, lp);
  }

  release(t: number, time: number): void {
    this.env.gain.cancelScheduledValues(t);
    this.env.gain.setTargetAtTime(0, t, time / 3);
    const end = t + time * 2.2;
    for (const s of this.srcs) s.stop(end);
    this.srcs[0].onended = () => {
      for (const s of this.srcs) s.disconnect();
      for (const n of this.nodes) n.disconnect();
      this.env.disconnect();
    };
  }
}

// ------------------------------------------------------------------ horn

/** Horn-like swell (brass: brighter as it gets louder). */
export function hornSwell(
  ctx: BaseAudioContext,
  dest: AudioNode,
  midis: number[],
  t: number,
  opts: { attack: number; hold: number; release: number; level: number },
  rng: Rng,
): void {
  const { attack, hold, release, level } = opts;
  const end = t + attack + hold + release * 3;
  for (const midi of midis) {
    const f = mtof(midi);
    const env = ctx.createGain();
    env.gain.setValueAtTime(0, t);
    env.gain.linearRampToValueAtTime(level, t + attack);
    env.gain.setTargetAtTime(0, t + attack + hold, release / 3);
    const lp = kBiquad(ctx);
    lp.type = "lowpass";
    lp.Q.value = 1.3;
    lp.frequency.setValueAtTime(f * 1.3, t);
    lp.frequency.exponentialRampToValueAtTime(Math.min(f * 6, 3800), t + attack);
    lp.frequency.setTargetAtTime(f * 1.4, t + attack + hold, release / 2.5);
    lp.connect(env).connect(dest);
    const vib = kOsc(ctx);
    vib.frequency.value = rng.range(4.6, 5.4);
    const vg = ctx.createGain();
    vg.gain.setValueAtTime(0, t);
    vg.gain.linearRampToValueAtTime(7, t + attack * 1.2);
    vib.connect(vg);
    const oscs: OscillatorNode[] = [];
    for (const [type, det, g] of [
      ["sawtooth", -5, 0.5],
      ["sawtooth", 6, 0.5],
      ["square", 0, 0.12],
    ] as [OscillatorType, number, number][]) {
      const o = kOsc(ctx);
      o.type = type;
      o.frequency.value = f;
      o.detune.value = det + rng.range(-2, 2);
      vg.connect(o.detune);
      const og = ctx.createGain();
      og.gain.value = g;
      o.connect(og).connect(lp);
      o.start(t);
      o.stop(end);
      oscs.push(o);
      o.onended = () => {
        o.disconnect();
        og.disconnect();
      };
    }
    vib.start(t);
    vib.stop(end);
    vib.onended = () => {
      vib.disconnect();
      vg.disconnect();
      lp.disconnect();
      env.disconnect();
    };
  }
}
