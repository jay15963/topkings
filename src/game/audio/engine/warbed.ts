/**
 * The war bed (docs/M2-SPEC.md §10, GDD §10 "guerra adensa percussão"): what the realm's wars and
 * battles add under the score. AudioScene.war (0..1) brings in a low, slowly breathing drone a fifth
 * deep (the frame drums themselves are thickened by Music); AudioScene.battle (0..1, the player's
 * battle in progress / the card open) adds a distant battle: a crowd rumble, clusters of far metal
 * clashes and, now and then, a far horn. Lives on the ambience bus (the pause muffle and the
 * Silêncio fade apply). Built lazily, torn down after a while of silence.
 */
import type { InstrumentBank } from "./bank";
import type { Mixer } from "./mixer";
import type { Rng } from "./rng";
import { kBiquad, kOsc } from "./nodes";
import { mtof, type Key } from "./theory";
import { clamp01, type AudioScene } from "./types";
import { hornSwell, playBuffer } from "./voices";

const DRONE_PEAK = 0.05;
const RUMBLE_PEAK = 0.08;
const IDLE_RELEASE_S = 20;

export class WarBed {
  private readonly out: GainNode;
  private drone: { level: GainNode; nodes: AudioNode[]; srcs: AudioScheduledSourceNode[] } | null = null;
  private rumble: { level: GainNode; nodes: AudioNode[]; src: AudioBufferSourceNode } | null = null;
  private war = 0;
  private battle = 0;
  private paused = false;
  private nextClash = Infinity;
  private nextHorn = Infinity;
  private zeroSince = -1;
  private disposed = false;

  constructor(
    private readonly ctx: BaseAudioContext,
    mixer: Mixer,
    private readonly bank: InstrumentBank,
    private readonly rng: Rng,
    private readonly key: () => Key,
  ) {
    this.out = mixer.layer("ambience", 0.5, 1);
  }

  setScene(s: AudioScene, t: number): void {
    if (this.disposed) return;
    const silence = s.silence !== undefined && s.silence >= 0;
    this.war = silence ? 0 : clamp01(s.war ?? 0);
    this.battle = silence ? 0 : clamp01(s.battle ?? 0);
    this.paused = s.paused;
    const droneTarget = DRONE_PEAK * Math.pow(this.war, 0.8) * (s.paused ? 0.5 : 1);
    const rumbleTarget = RUMBLE_PEAK * this.battle * (s.paused ? 0.4 : 1);
    if (droneTarget > 0.001 && !this.drone) this.buildDrone(t);
    if (rumbleTarget > 0.001 && !this.rumble) this.buildRumble(t);
    if (this.drone) this.drone.level.gain.setTargetAtTime(droneTarget, t, droneTarget > this.drone.level.gain.value ? 3 : 2);
    if (this.rumble) this.rumble.level.gain.setTargetAtTime(rumbleTarget, t, 1.2);
    if (this.battle > 0.05 && this.nextClash === Infinity) {
      this.nextClash = t + 0.4;
      this.nextHorn = t + this.rng.range(3, 6);
    }
    if (this.battle <= 0.05) {
      this.nextClash = Infinity;
      this.nextHorn = Infinity;
    }
    if (droneTarget <= 0.001 && rumbleTarget <= 0.001) {
      if (this.zeroSince < 0) this.zeroSince = t;
      else if (t - this.zeroSince > IDLE_RELEASE_S) this.release(t);
    } else this.zeroSince = -1;
  }

  /** Schedule the battle's far clashes and horns due before `horizon`. */
  pump(horizon: number): void {
    if (this.disposed) return;
    for (let guard = 0; guard < 64 && this.nextClash <= horizon; guard++) {
      const t = this.nextClash;
      if (!this.paused) this.clash(t);
      this.nextClash = t + this.rng.range(0.45, 1.3) / Math.max(0.4, this.battle);
    }
    if (this.nextHorn <= horizon) {
      const t = this.nextHorn;
      if (!this.paused) this.farHorn(t);
      this.nextHorn = t + this.rng.range(6, 11);
    }
  }

  /** Dev readout: the scene levels it follows and the live gain of its two layers. */
  debug(): { war: number; battle: number; drone: number; rumble: number } {
    return {
      war: this.war,
      battle: this.battle,
      drone: this.drone ? this.drone.level.gain.value : 0,
      rumble: this.rumble ? this.rumble.level.gain.value : 0,
    };
  }

  dispose(): void {
    this.disposed = true;
    this.release(this.ctx.currentTime);
  }

  // ------------------------------------------------------------------ voices

  /** Low drone: two detuned saws on the tonic and its fifth below, through a breathing low-pass. */
  private buildDrone(t: number): void {
    const ctx = this.ctx;
    const level = ctx.createGain();
    level.gain.value = 0;
    level.connect(this.out);
    const lp = kBiquad(ctx);
    lp.type = "lowpass";
    lp.frequency.value = 260;
    lp.Q.value = 0.9;
    lp.connect(level);
    const lfo = kOsc(ctx);
    lfo.frequency.value = 0.07;
    const lg = ctx.createGain();
    lg.gain.value = 90;
    lfo.connect(lg).connect(lp.frequency);
    const root = this.key().root - 12;
    const srcs: AudioScheduledSourceNode[] = [lfo];
    const nodes: AudioNode[] = [level, lp, lg];
    for (const [m, det] of [
      [root, -6],
      [root, 7],
      [root - 5, 0],
    ] as [number, number][]) {
      const o = kOsc(ctx);
      o.type = "sawtooth";
      o.frequency.value = mtof(m);
      o.detune.value = det;
      const g = ctx.createGain();
      g.gain.value = 0.33;
      o.connect(g).connect(lp);
      o.start(t);
      srcs.push(o);
      nodes.push(g);
    }
    lfo.start(t);
    this.drone = { level, nodes, srcs };
  }

  /** Crowd rumble: brown noise, low-passed, looping. */
  private buildRumble(t: number): void {
    const noise = this.bank.noise;
    if (!noise) return;
    const ctx = this.ctx;
    const level = ctx.createGain();
    level.gain.value = 0;
    level.connect(this.out);
    const lp = kBiquad(ctx);
    lp.type = "lowpass";
    lp.frequency.value = 420;
    lp.connect(level);
    const src = ctx.createBufferSource();
    src.buffer = noise.brown;
    src.loop = true;
    src.connect(lp);
    src.start(t, this.rng.range(0, 2));
    this.rumble = { level, nodes: [level, lp], src };
  }

  /** A cluster of far metal clashes (filtered, wet). */
  private clash(t: number): void {
    const noise = this.bank.noise;
    if (!noise) return;
    const ctx = this.ctx;
    const n = 2 + Math.floor(this.rng.range(0, 4));
    const pan = this.rng.range(-0.7, 0.7);
    for (let i = 0; i < n; i++) {
      const at = t + i * this.rng.range(0.04, 0.11);
      const src = ctx.createBufferSource();
      src.buffer = noise.white;
      const bp = kBiquad(ctx);
      bp.type = "bandpass";
      bp.frequency.value = this.rng.range(2600, 4800);
      bp.Q.value = 8;
      const lp = kBiquad(ctx);
      lp.type = "lowpass";
      lp.frequency.value = 3000;
      const env = ctx.createGain();
      const lvl = this.rng.range(0.03, 0.08) * this.battle;
      env.gain.setValueAtTime(0, at);
      env.gain.linearRampToValueAtTime(lvl, at + 0.002);
      env.gain.setTargetAtTime(0, at + 0.004, 0.02);
      const p = ctx.createStereoPanner();
      p.pan.value = pan;
      src.connect(bp).connect(lp).connect(env).connect(p).connect(this.out);
      src.start(at, this.rng.range(0, 2), 0.2);
      src.onended = () => {
        for (const x of [src, bp, lp, env, p]) x.disconnect();
      };
    }
    const dum = this.bank.drums.dum;
    if (dum.length && this.rng.range(0, 1) < 0.4) playBuffer(ctx, this.rng.pick(dum), this.out, t, { gain: 0.08 * this.battle, rate: 0.8, pan });
  }

  private farHorn(t: number): void {
    const ctx = this.ctx;
    const far = kBiquad(ctx);
    far.type = "lowpass";
    far.frequency.value = 900;
    far.connect(this.out);
    const root = this.key().root + 12;
    hornSwell(ctx, far, [root + (this.rng.range(0, 1) < 0.5 ? 7 : 3)], t, { attack: 0.5, hold: 0.6, release: 0.9, level: 0.045 * this.battle }, this.rng);
    setTimeout(() => far.disconnect(), 6000);
  }

  private release(t: number): void {
    const d = this.drone;
    if (d) {
      d.level.gain.setTargetAtTime(0, t, 0.3);
      for (const s of d.srcs) s.stop(t + 1.5);
      setTimeout(() => d.nodes.forEach((n) => n.disconnect()), 2000);
      this.drone = null;
    }
    const r = this.rumble;
    if (r) {
      r.level.gain.setTargetAtTime(0, t, 0.3);
      r.src.stop(t + 1.5);
      setTimeout(() => r.nodes.forEach((n) => n.disconnect()), 2000);
      this.rumble = null;
    }
    this.zeroSince = -1;
  }
}
