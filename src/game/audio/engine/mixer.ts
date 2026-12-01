/**
 * Mix graph:
 *
 *   layer ─┬─ dry ─► bus vol ─► pause LP ─► duck ─┐
 *          └─ send ► bus vol ─► pause LP ─────────┼─► reverb (cathedral IR) ─┐
 *                                                 ▼                           ▼
 *                                              master ─► glue compressor ─► limiter ─► soft clip ─► out
 *
 * Music and ambience go through the pause low-pass (the "abafado" of a paused world); SFX stay clear.
 */
import type { AudioVolumes } from "./types";
import { clamp01 } from "./types";
import { kBiquad } from "./nodes";

export type BusName = "music" | "ambience" | "sfx";

interface Chain {
  dryIn: GainNode;
  wetIn: GainNode;
  volD: GainNode;
  volW: GainNode;
  lpD: BiquadFilterNode | null;
  lpW: BiquadFilterNode | null;
  duck: GainNode;
  /** World fade (the Silêncio): before the user volume, dry and wet together. */
  fadeD: GainNode;
  fadeW: GainNode;
}

/** Fixed trims that set the relative balance of the buses at equal user volume. */
const BUS_TRIM: Record<BusName, number> = { music: 1, ambience: 1, sfx: 1 };

/** Paused: how far each bus's low-pass falls (cents below ~20 kHz) and how much it ducks. */
const PAUSE = {
  music: { detune: -5300, duck: 0.42 },
  ambience: { detune: -4300, duck: 0.62 },
};

function volumeCurve(v: number): number {
  const x = clamp01(v);
  return x * x;
}

export class Mixer {
  readonly ctx: BaseAudioContext;
  readonly master: GainNode;
  readonly reverbIn: GainNode;
  private readonly nodes: AudioNode[] = [];
  private readonly chains: Record<BusName, Chain>;
  private readonly musicZoom: GainNode;
  private paused = false;

  constructor(ctx: BaseAudioContext, impulse: AudioBuffer) {
    this.ctx = ctx;
    const n = <T extends AudioNode>(node: T): T => {
      this.nodes.push(node);
      return node;
    };

    // Master: glue compressor → brick-ish limiter → soft clipper (safety; transparent below ~-2 dBFS).
    this.master = n(ctx.createGain());
    const comp = n(ctx.createDynamicsCompressor());
    comp.threshold.value = -20;
    comp.knee.value = 14;
    comp.ratio.value = 2.4;
    comp.attack.value = 0.015;
    comp.release.value = 0.35;
    const limiter = n(ctx.createDynamicsCompressor());
    limiter.threshold.value = -5;
    limiter.knee.value = 1.5;
    limiter.ratio.value = 20;
    limiter.attack.value = 0.002;
    limiter.release.value = 0.12;
    const clip = n(ctx.createWaveShaper());
    clip.curve = softClipCurve();
    clip.oversample = "none";
    this.master.connect(comp).connect(limiter).connect(clip).connect(ctx.destination);

    // Reverb: darkened, de-mudded send into a synthesised cathedral.
    this.reverbIn = n(ctx.createGain());
    const preLp = n(kBiquad(ctx));
    preLp.type = "lowpass";
    preLp.frequency.value = 7200;
    preLp.Q.value = 0.5;
    const preHp = n(kBiquad(ctx));
    preHp.type = "highpass";
    preHp.frequency.value = 170;
    preHp.Q.value = 0.6;
    const conv = n(ctx.createConvolver());
    conv.normalize = true;
    conv.buffer = impulse;
    const ret = n(ctx.createGain());
    ret.gain.value = 0.9;
    this.reverbIn.connect(preLp).connect(preHp).connect(conv).connect(ret).connect(this.master);

    const top = Math.min(20000, ctx.sampleRate * 0.45);
    const makeChain = (bus: BusName, filtered: boolean): Chain => {
      const dryIn = n(ctx.createGain());
      const wetIn = n(ctx.createGain());
      const volD = n(ctx.createGain());
      const volW = n(ctx.createGain());
      const duck = n(ctx.createGain());
      const fadeD = n(ctx.createGain());
      const fadeW = n(ctx.createGain());
      let lpD: BiquadFilterNode | null = null;
      let lpW: BiquadFilterNode | null = null;
      dryIn.connect(fadeD).connect(volD);
      wetIn.connect(fadeW).connect(volW);
      if (filtered) {
        lpD = n(kBiquad(ctx));
        lpW = n(kBiquad(ctx));
        for (const lp of [lpD, lpW]) {
          lp.type = "lowpass";
          lp.frequency.value = top;
          lp.Q.value = 0.707;
        }
        volD.connect(lpD).connect(duck);
        volW.connect(lpW).connect(this.reverbIn);
      } else {
        volD.connect(duck);
        volW.connect(this.reverbIn);
      }
      void bus;
      return { dryIn, wetIn, volD, volW, lpD, lpW, duck, fadeD, fadeW };
    };
    this.chains = {
      music: makeChain("music", true),
      ambience: makeChain("ambience", true),
      sfx: makeChain("sfx", false),
    };
    this.musicZoom = n(ctx.createGain());
    this.chains.music.duck.connect(this.musicZoom).connect(this.master);
    this.chains.ambience.duck.connect(this.master);
    this.chains.sfx.duck.connect(this.master);
  }

  private meters: Record<BusName | "master", AnalyserNode> | null = null;
  private meterBuf: Float32Array<ArrayBuffer> | null = null;

  /**
   * Dev readout: RMS level (dBFS, −120 = silence) of each bus after its fader and of the master.
   * The analysers are built on first call (passive taps: they do not change the mix).
   */
  meter(): Record<BusName | "master", number> {
    if (!this.meters) {
      const tap = (node: AudioNode): AnalyserNode => {
        const a = this.ctx.createAnalyser();
        a.fftSize = 2048;
        node.connect(a);
        this.nodes.push(a);
        return a;
      };
      this.meters = {
        music: tap(this.chains.music.duck),
        ambience: tap(this.chains.ambience.duck),
        sfx: tap(this.chains.sfx.duck),
        master: tap(this.master),
      };
      this.meterBuf = new Float32Array(2048);
    }
    const buf = this.meterBuf!;
    const out = {} as Record<BusName | "master", number>;
    for (const k of ["music", "ambience", "sfx", "master"] as const) {
      this.meters[k].getFloatTimeDomainData(buf);
      let sum = 0;
      for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
      const rms = Math.sqrt(sum / buf.length);
      out[k] = rms > 1e-6 ? Math.round(20 * Math.log10(rms) * 10) / 10 : -120;
    }
    return out;
  }

  /** A sub-mix input on a bus: its output is split into the dry path and a reverb send. */
  layer(bus: BusName, send: number, gain = 1): GainNode {
    const g = this.ctx.createGain();
    g.gain.value = gain;
    const c = this.chains[bus];
    g.connect(c.dryIn);
    if (send > 0) {
      const s = this.ctx.createGain();
      s.gain.value = send;
      g.connect(s).connect(c.wetIn);
      this.nodes.push(s);
    }
    this.nodes.push(g);
    return g;
  }

  setVolumes(v: AudioVolumes, muted: boolean, t: number, snap = false): void {
    const tc = snap ? 0.001 : 0.06;
    const m = muted ? 0 : volumeCurve(v.master);
    this.master.gain.cancelScheduledValues(t);
    this.master.gain.setTargetAtTime(m, t, tc);
    for (const bus of ["music", "ambience", "sfx"] as const) {
      const g = volumeCurve(v[bus]) * BUS_TRIM[bus];
      const c = this.chains[bus];
      for (const p of [c.volD.gain, c.volW.gain]) {
        p.cancelScheduledValues(t);
        p.setTargetAtTime(g, t, tc);
      }
    }
  }

  /** ~300 ms low-pass sweep + duck for the paused world; restored on resume. */
  setPaused(paused: boolean, t: number): void {
    if (paused === this.paused) return;
    this.paused = paused;
    for (const bus of ["music", "ambience"] as const) {
      const c = this.chains[bus];
      const spec = PAUSE[bus];
      const tc = paused ? 0.09 : 0.12;
      for (const lp of [c.lpD, c.lpW]) {
        if (!lp) continue;
        lp.detune.cancelScheduledValues(t);
        lp.detune.setTargetAtTime(paused ? spec.detune : 0, t, tc);
      }
      c.duck.gain.cancelScheduledValues(t);
      c.duck.gain.setTargetAtTime(paused ? spec.duck : 1, t, tc);
    }
  }

  isPaused(): boolean {
    return this.paused;
  }

  /**
   * The world's own sound (music + ambience) fading toward `level` with time constant `tc`:
   * the Silêncio drains it over its 30 s sweep. SFX are never faded here.
   */
  setWorldFade(level: number, t: number, tc: number): void {
    const v = clamp01(level);
    for (const bus of ["music", "ambience"] as const) {
      const c = this.chains[bus];
      for (const p of [c.fadeD.gain, c.fadeW.gain]) {
        p.cancelScheduledValues(t);
        p.setTargetAtTime(v, t, Math.max(0.005, tc));
      }
    }
  }

  /** Music sits back when the camera is close to the ground. */
  setMusicZoom(gain: number, t: number, tc = 1.5): void {
    this.musicZoom.gain.cancelScheduledValues(t);
    this.musicZoom.gain.setTargetAtTime(gain, t, tc);
  }

  dispose(): void {
    for (const node of this.nodes) {
      try {
        node.disconnect();
      } catch {
        /* already disconnected */
      }
    }
    this.nodes.length = 0;
  }
}

function softClipCurve(): Float32Array<ArrayBuffer> {
  const n = 4097;
  const curve = new Float32Array(n);
  const knee = 0.8;
  const ceil = 0.985;
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1;
    const a = Math.abs(x);
    let y = a;
    if (a > knee) {
      const over = (a - knee) / (ceil - knee);
      y = knee + (ceil - knee) * Math.tanh(over);
    }
    curve[i] = Math.sign(x) * y;
  }
  return curve;
}
