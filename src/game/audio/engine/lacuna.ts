/**
 * The Lacuna's drone (GDD §8, §10): from 500 a.S. a void opens in the night sky and it has a sound —
 * a very low, slowly beating minor second with a faint tritone above, sinking a few cents over
 * minutes, and a dark "void wind" breathing underneath. It is heard only when the Lacuna is visible:
 * at night, from the Atlas zoom (level = lacuna × night × atlas). Built lazily, torn down after a
 * while of silence. Lives on the ambience bus, so the pause muffle and the Silêncio fade apply.
 */
import type { InstrumentBank } from "./bank";
import type { Mixer } from "./mixer";
import type { Rng } from "./rng";
import { kBiquad, kOsc } from "./nodes";
import { mtof } from "./theory";
import { clamp01, smoothstep, type AudioScene } from "./types";

/** Peak gain of the whole drone at lacuna = 1, full night, whole world in view. */
const PEAK = 0.11;
/** Seconds of zero level before the graph is released. */
const IDLE_RELEASE_S = 20;

export class LacunaDrone {
  private readonly out: GainNode;
  private level: GainNode | null = null;
  private srcs: AudioScheduledSourceNode[] = [];
  private nodes: AudioNode[] = [];
  private target = 0;
  private zeroSince = -1;
  private disposed = false;

  constructor(
    private readonly ctx: BaseAudioContext,
    mixer: Mixer,
    private readonly bank: InstrumentBank,
    private readonly rng: Rng,
    private readonly rootMidi: () => number,
  ) {
    this.out = mixer.layer("ambience", 0.55, 1);
  }

  setScene(s: AudioScene, t: number): void {
    if (this.disposed) return;
    const lac = clamp01(s.lacuna ?? 0);
    const night = clamp01(s.nightFraction);
    const atlas = smoothstep(5000, 16000, s.widthKm);
    const silence = s.silence !== undefined && s.silence >= 0 ? 1 - smoothstep(0.55, 0.98, s.silence) : 1;
    const target = PEAK * Math.pow(lac, 0.8) * Math.pow(night, 0.7) * atlas * silence * (s.paused ? 0.65 : 1);
    if (target > 0.0015 && !this.level) this.build(t);
    if (!this.level) return;
    if (Math.abs(target - this.target) > 0.0005) {
      this.level.gain.cancelScheduledValues(t);
      // Swells in slowly (a void does not pop), leaves a bit faster when the day comes.
      this.level.gain.setTargetAtTime(target, t, target > this.target ? 2.4 : 1.4);
      this.target = target;
    }
    if (target <= 0.0015) {
      if (this.zeroSince < 0) this.zeroSince = t;
      else if (t - this.zeroSince > IDLE_RELEASE_S) this.release(t);
    } else this.zeroSince = -1;
  }

  /** The first sight of the Lacuna (sfx "lacuna") makes the drone bloom for a moment. */
  bloom(t: number): void {
    if (!this.level) this.build(t);
    const g = this.level!;
    const base = Math.max(this.target, 0.02);
    g.gain.cancelScheduledValues(t);
    g.gain.setTargetAtTime(Math.min(PEAK, base + 0.09), t, 1.2);
    g.gain.setTargetAtTime(base, t + 6, 3);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.release(this.ctx.currentTime, 0.3);
    try {
      this.out.disconnect();
    } catch {
      /* already gone */
    }
  }

  private build(t: number): void {
    const ctx = this.ctx;
    const level = ctx.createGain();
    level.gain.value = 0;
    level.connect(this.out);
    this.level = level;
    this.target = 0;
    this.zeroSince = -1;
    const root = this.rootMidi();
    // Low register: one octave under the drone tonic, clamped to 30..62 Hz.
    let m = root - 12;
    while (mtof(m) < 30) m += 12;
    while (mtof(m) > 62) m -= 12;

    // A slow sinking of a few cents (over minutes) on everything.
    const sink = kOsc(ctx);
    sink.type = "sine";
    sink.frequency.value = 1 / 140;
    const sinkG = ctx.createGain();
    sinkG.gain.value = 22;
    sink.connect(sinkG);

    const lp = kBiquad(ctx);
    lp.type = "lowpass";
    lp.frequency.value = 260;
    lp.Q.value = 2.4;
    // The filter breathes, so the void seems to open and close.
    const breath = kOsc(ctx);
    breath.frequency.value = 0.045 + this.rng.range(-0.008, 0.008);
    const breathG = ctx.createGain();
    breathG.gain.value = 900;
    breath.connect(breathG).connect(lp.detune);
    lp.connect(level);

    const voices: [number, OscillatorType, number, number][] = [
      [m, "sawtooth", 0, 0.5],
      [m + 1, "sawtooth", -38, 0.42], // minor second, pulled flat: a slow beat against the root
      [m + 12, "triangle", 4, 0.35],
      [m + 18, "sine", -6, 0.16], // tritone above the octave, barely there
    ];
    for (const [midi, type, cents, g] of voices) {
      const o = kOsc(ctx);
      o.type = type;
      o.frequency.value = mtof(midi);
      o.detune.value = cents + this.rng.range(-3, 3);
      sinkG.connect(o.detune);
      const og = ctx.createGain();
      og.gain.value = g;
      o.connect(og).connect(lp);
      o.start(t);
      this.srcs.push(o);
      this.nodes.push(og);
    }

    // Void wind: brown noise in a low band, slowly swelling.
    const noise = this.bank.noise;
    if (noise) {
      const ns = ctx.createBufferSource();
      ns.buffer = noise.brown;
      ns.loop = true;
      const bp = kBiquad(ctx);
      bp.type = "bandpass";
      bp.frequency.value = 150;
      bp.Q.value = 0.8;
      const ng = ctx.createGain();
      ng.gain.value = 0.55;
      const swell = kOsc(ctx);
      swell.frequency.value = 0.07;
      const swellG = ctx.createGain();
      swellG.gain.value = 0.35;
      swell.connect(swellG).connect(ng.gain);
      ns.connect(bp).connect(ng).connect(level);
      ns.start(t, this.rng.range(0, 2));
      swell.start(t);
      this.srcs.push(ns, swell);
      this.nodes.push(bp, ng, swellG);
    }
    sink.start(t);
    breath.start(t);
    this.srcs.push(sink, breath);
    this.nodes.push(sinkG, breathG, lp);
  }

  private release(t: number, tc = 1.5): void {
    const level = this.level;
    if (!level) return;
    this.level = null;
    level.gain.cancelScheduledValues(t);
    level.gain.setTargetAtTime(0, t, tc);
    const end = t + tc * 6;
    const srcs = this.srcs;
    const nodes = this.nodes;
    this.srcs = [];
    this.nodes = [];
    for (const s of srcs) s.stop(end);
    if (srcs[0])
      srcs[0].onended = () => {
        for (const s of srcs) s.disconnect();
        for (const n of nodes) n.disconnect();
        level.disconnect();
      };
  }
}
