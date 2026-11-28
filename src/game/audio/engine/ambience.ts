/**
 * World ambience driven by what the camera sees (setScene ~10×/s):
 *  - ocean: brown-noise swell with scheduled waves (rise, crest hiss of foam, recede) by seaFraction;
 *  - wind: band-passed gusts by zoom (high altitude) and mountainFraction, whistle over peaks;
 *  - land life at the closer bands only: birds by day, crickets by night, leaves in the breeze.
 * Every level glides (setTargetAtTime) so layers crossfade as the camera moves.
 */
import type { InstrumentBank } from "./bank";
import type { Mixer } from "./mixer";
import type { Rng } from "./rng";
import type { AudioScene } from "./types";
import { clamp01, lerp, smoothstep, zoomFactor } from "./types";
import { playBuffer } from "./voices";
import { kBiquad, kOsc } from "./nodes";

const MIX = {
  bed: { gain: 1, send: 0.12 },
  wild: { gain: 1, send: 0.42 },
  ocean: 0.38,
  foam: 0.3,
  wind: 0.7,
  whistle: 1.0,
  leaves: 0.4,
  bird: 0.08,
  cricket: 0.1,
};

interface Species {
  kind: "whistle" | "trill" | "chirps" | "warble";
  f: number;
  len: number;
}

interface Levels {
  ocean: number;
  oceanTone: number;
  foam: number;
  calm: number;
  wind: number;
  whistle: number;
  leaves: number;
  birds: number;
  crickets: number;
}

export class Ambience {
  private readonly bed: GainNode;
  private readonly wild: GainNode;
  private readonly srcs: AudioBufferSourceNode[] = [];
  private readonly nodes: AudioNode[] = [];

  private oceanLevel!: GainNode;
  private oceanSwell!: GainNode;
  private oceanLp!: BiquadFilterNode;
  private foamEnv!: GainNode;
  private windLevel!: GainNode;
  private windGust!: GainNode;
  private windBp!: BiquadFilterNode;
  private windPan!: StereoPannerNode;
  private whistleLevel!: GainNode;
  private whistleBp!: BiquadFilterNode;
  private whistleGust!: GainNode;
  private leavesLevel!: GainNode;
  private leafGust!: GainNode;

  private started = false;
  private startAt = Infinity;
  private firstScene = true;
  private levels: Levels = { ocean: 0, oceanTone: 0, foam: 0, calm: 1, wind: 0, whistle: 0, leaves: 0, birds: 0, crickets: 0 };
  private nextWaveAt = Infinity;
  private nextGustAt = Infinity;
  private nextBirdAt = Infinity;
  private nextCricketAt = Infinity;
  private species: Species[];
  private disposed = false;

  constructor(
    private readonly ctx: BaseAudioContext,
    mixer: Mixer,
    private readonly bank: InstrumentBank,
    private readonly rng: Rng,
  ) {
    this.bed = mixer.layer("ambience", MIX.bed.send, MIX.bed.gain);
    this.wild = mixer.layer("ambience", MIX.wild.send, MIX.wild.gain);
    const kinds: Species["kind"][] = ["whistle", "trill", "chirps", "warble"];
    this.species = kinds.map((kind) => ({
      kind,
      f: rng.range(2300, 4200),
      len: rng.range(0.35, 0.9),
    }));
    this.species.push({ kind: rng.pick(kinds), f: rng.range(1800, 2600), len: rng.range(0.4, 0.8) });
  }

  start(t: number): void {
    if (this.started) return;
    this.startAt = t;
  }

  setScene(s: AudioScene, t: number): void {
    const w = s.widthKm;
    const zoomT = zoomFactor(w);
    const life = smoothstep(9000, 2600, w);
    const sea = clamp01(s.seaFraction);
    const land = 1 - sea;
    const night = clamp01(s.nightFraction);
    const mtn = clamp01(s.mountainFraction);
    const L = this.levels;
    L.ocean = Math.pow(sea, 0.75) * lerp(1, 0.55, zoomT * 0.8);
    L.oceanTone = lerp(-1000, 0, life);
    L.foam = lerp(0.22, 1, life);
    L.calm = lerp(1, 0.6, life);
    L.wind = 0.07 + 0.25 * zoomT + 0.62 * Math.pow(mtn, 0.7) * (0.45 + 0.55 * life);
    L.whistle = Math.pow(mtn, 1.3) * (0.25 + 0.75 * life);
    L.leaves = land * life * (1 - 0.6 * night);
    L.birds = Math.pow(land, 1.2) * life * (1 - night);
    L.crickets = Math.pow(land, 1.2) * life * night;
    if (!this.started) return;
    this.applyLevels(t, this.firstScene ? 2.5 : 1.1);
    this.firstScene = false;
  }

  pump(horizon: number): void {
    if (this.disposed) return;
    if (!this.started) {
      if (horizon < this.startAt || !this.bank.noise) return;
      this.build(this.startAt);
    }
    for (let guard = 0; guard < 512; guard++) {
      const next = Math.min(this.nextWaveAt, this.nextGustAt, this.nextBirdAt, this.nextCricketAt);
      if (next > horizon) break;
      if (next === this.nextWaveAt) this.nextWaveAt = this.wave(next);
      else if (next === this.nextGustAt) this.nextGustAt = this.gust(next);
      else if (next === this.nextBirdAt) this.nextBirdAt = this.bird(next);
      else this.nextCricketAt = this.cricket(next);
    }
  }

  dispose(): void {
    this.disposed = true;
    const t = this.ctx.currentTime;
    for (const s of this.srcs) {
      try {
        s.stop(t + 0.05);
      } catch {
        /* not started */
      }
    }
    for (const n of this.nodes) n.disconnect();
  }

  // ------------------------------------------------------------ graph

  private loop(buffer: AudioBuffer, t: number, offset: number): AudioBufferSourceNode {
    const s = this.ctx.createBufferSource();
    s.buffer = buffer;
    s.loop = true;
    s.start(t, offset % buffer.duration);
    this.srcs.push(s);
    return s;
  }

  private gain(v: number): GainNode {
    const g = this.ctx.createGain();
    g.gain.value = v;
    this.nodes.push(g);
    return g;
  }

  private filter(type: BiquadFilterType, f: number, q: number): BiquadFilterNode {
    const b = kBiquad(this.ctx);
    b.type = type;
    b.frequency.value = f;
    b.Q.value = q;
    this.nodes.push(b);
    return b;
  }

  private stereo(a: AudioNode, b: AudioNode): ChannelMergerNode {
    const m = this.ctx.createChannelMerger(2);
    a.connect(m, 0, 0);
    b.connect(m, 0, 1);
    this.nodes.push(m);
    return m;
  }

  private build(t: number): void {
    const noise = this.bank.noise!;
    this.started = true;
    const r = this.rng;

    // Ocean: decorrelated brown noise pair → breathing low-pass → swell → level.
    const brown = this.stereo(this.loop(noise.brown, t, r.range(0, 4)), this.loop(noise.brown, t, r.range(0, 4)));
    this.oceanLp = this.filter("lowpass", 460, 0.55);
    this.oceanSwell = this.gain(0.4);
    this.oceanLevel = this.gain(0);
    brown.connect(this.oceanLp).connect(this.oceanSwell).connect(this.oceanLevel).connect(this.bed);
    // Foam hiss at each crest.
    const pink = this.stereo(this.loop(noise.pink, t, r.range(0, 4)), this.loop(noise.pink, t, r.range(0, 4)));
    const foamBp = this.filter("bandpass", 2300, 0.45);
    const foamHp = this.filter("highpass", 700, 0.6);
    this.foamEnv = this.gain(0);
    pink.connect(foamBp).connect(foamHp).connect(this.foamEnv).connect(this.oceanLevel);

    // Wind: pink noise band-pass with gusts and a slow stereo drift, plus a wider low body.
    const windSrc = this.loop(noise.pink, t, r.range(0, 4));
    this.windBp = this.filter("bandpass", 520, 0.85);
    this.windGust = this.gain(0.5);
    this.windPan = this.ctx.createStereoPanner();
    this.nodes.push(this.windPan);
    this.windLevel = this.gain(0);
    windSrc.connect(this.windBp).connect(this.windGust);
    const windSrc2 = this.loop(noise.pink, t, r.range(0, 4));
    const windLp = this.filter("lowpass", 900, 0.5);
    const windBody = this.gain(0.35);
    windSrc2.connect(windLp).connect(windBody).connect(this.windGust);
    this.windGust.connect(this.windPan).connect(this.windLevel).connect(this.bed);

    // Whistle over the peaks: narrow resonant band on white noise.
    const whiteSrc = this.loop(noise.white, t, r.range(0, 4));
    this.whistleBp = this.filter("bandpass", 1600, 11);
    this.whistleGust = this.gain(0.5);
    this.whistleLevel = this.gain(0);
    const whistlePan = this.ctx.createStereoPanner();
    whistlePan.pan.value = -0.25;
    this.nodes.push(whistlePan);
    whiteSrc.connect(this.whistleBp).connect(this.whistleGust).connect(this.whistleLevel).connect(whistlePan).connect(this.bed);

    // Leaves: soft rustle in the breeze (land, close zoom), breathing with the gusts.
    const leafSrc = this.loop(noise.pink, t, r.range(0, 4));
    const leafBp = this.filter("bandpass", 2400, 0.7);
    const leafLp = this.filter("lowpass", 5200, 0.5);
    this.leafGust = this.gain(0.5);
    this.leavesLevel = this.gain(0);
    const leafPan = this.ctx.createStereoPanner();
    leafPan.pan.value = 0.3;
    this.nodes.push(leafPan);
    leafSrc.connect(leafBp).connect(leafLp).connect(this.leafGust).connect(this.leavesLevel).connect(leafPan).connect(this.bed);

    this.nextWaveAt = t + 0.5;
    this.nextGustAt = t + 0.2;
    this.nextBirdAt = t + r.range(2, 5);
    this.nextCricketAt = t + r.range(1, 3);
    this.applyLevels(t, 2.5);
    this.firstScene = false;
  }

  private applyLevels(t: number, tc: number): void {
    const L = this.levels;
    const set = (p: AudioParam, v: number) => {
      p.cancelScheduledValues(t);
      p.setTargetAtTime(v, t, tc);
    };
    set(this.oceanLevel.gain, L.ocean * MIX.ocean);
    set(this.oceanLp.detune, L.oceanTone);
    set(this.windLevel.gain, L.wind * MIX.wind);
    set(this.whistleLevel.gain, L.whistle * MIX.whistle);
    set(this.leavesLevel.gain, L.leaves * MIX.leaves);
  }

  // ------------------------------------------------------------ events

  /** One wave: rise, crest (foam hiss), recede. Closer zooms = more detailed, foamier surf. */
  private wave(t: number): number {
    const r = this.rng;
    const L = this.levels;
    const calmT = clamp01((L.calm - 0.6) / 0.4);
    const period = r.range(6, 11) * lerp(1, 1.3, calmT);
    const rise = period * r.range(0.38, 0.5);
    const crest = t + rise;
    const peak = r.range(0.7, 1);
    const trough = r.range(0.22, 0.38) * lerp(1, 1.5, calmT);
    const swell = this.oceanSwell.gain;
    swell.setTargetAtTime(peak, t, rise / 3);
    swell.setTargetAtTime(trough, crest, (period - rise) / 3);
    const lp = this.oceanLp.frequency;
    lp.setTargetAtTime(460 * r.range(1.8, 2.6), t, rise / 3);
    lp.setTargetAtTime(380, crest, (period - rise) / 2.5);
    const foam = this.foamEnv.gain;
    const fp = MIX.foam * L.foam * r.range(0.55, 1);
    foam.setTargetAtTime(fp, crest - 0.25, 0.18);
    foam.setTargetAtTime(0, crest + 0.35, r.range(0.7, 1.2));
    return t + period;
  }

  private gust(t: number): number {
    const r = this.rng;
    const dur = r.range(2.5, 7);
    const tc = dur / 3;
    this.windGust.gain.setTargetAtTime(r.range(0.35, 1), t, tc);
    this.windBp.frequency.setTargetAtTime(r.range(330, 950), t, tc);
    this.windPan.pan.setTargetAtTime(r.range(-0.55, 0.55), t, dur / 2);
    this.whistleBp.frequency.setTargetAtTime(r.range(1050, 2300), t, tc);
    this.whistleGust.gain.setTargetAtTime(r.range(0.15, 1), t, tc);
    this.leafGust.gain.setTargetAtTime(Math.pow(r.next(), 1.5), t, tc * 0.7);
    return t + dur;
  }

  private bird(t: number): number {
    const r = this.rng;
    const lvl = this.levels.birds;
    if (lvl > 0.03) {
      const sp = r.pick(this.species);
      const calls = r.weighted([
        [1, 3],
        [2, 2],
        [3, 1],
      ]);
      const pan = r.range(-0.85, 0.85);
      const gain = MIX.bird * lvl * r.range(0.25, 1);
      let when = t;
      for (let k = 0; k < calls; k++) {
        this.birdCall(sp, when, pan, gain * (1 - k * 0.12));
        when += sp.len + r.range(0.12, 0.5);
      }
    }
    return t + r.range(0.8, 3.2) / (0.25 + 1.2 * lvl);
  }

  private birdCall(sp: Species, t: number, pan: number, gain: number): void {
    const ctx = this.ctx;
    const r = this.rng;
    const len = sp.len * r.range(0.85, 1.15);
    const pts = Math.max(16, Math.floor(len * 400));
    const freq = new Float32Array(pts);
    const amp = new Float32Array(pts);
    const f = sp.f * r.range(0.93, 1.07);
    for (let i = 0; i < pts; i++) {
      const u = i / (pts - 1);
      let fr = f;
      let a = 0;
      switch (sp.kind) {
        case "whistle": {
          const notes = 2;
          const seg = (u * notes) % 1;
          const which = Math.floor(u * notes);
          fr = f * (which === 0 ? 1.12 : 0.9) * (1 - 0.1 * seg);
          a = Math.sin(Math.PI * seg) * (seg < 0.85 ? 1 : 0.3);
          break;
        }
        case "trill": {
          fr = f * (1 + 0.08 * Math.sign(Math.sin(2 * Math.PI * 22 * u * len)));
          a = Math.pow(Math.sin(Math.PI * u), 0.6) * (0.6 + 0.4 * Math.abs(Math.sin(2 * Math.PI * 22 * u * len)));
          break;
        }
        case "chirps": {
          const n = 4;
          const seg = (u * n) % 1;
          fr = f * (0.8 + 0.5 * seg);
          a = seg < 0.45 ? Math.sin((Math.PI * seg) / 0.45) : 0;
          break;
        }
        case "warble": {
          fr = f * (1 + 0.18 * Math.sin(2 * Math.PI * 7 * u * len) + 0.1 * Math.sin(2 * Math.PI * 2.3 * u));
          a = Math.pow(Math.sin(Math.PI * u), 0.7) * (0.7 + 0.3 * Math.sin(2 * Math.PI * 13 * u * len));
          break;
        }
      }
      freq[i] = fr;
      amp[i] = Math.max(0, a) * gain;
    }
    amp[0] = 0;
    amp[pts - 1] = 0;
    const o = kOsc(ctx);
    o.frequency.setValueCurveAtTime(freq, t, len);
    const g = ctx.createGain();
    g.gain.value = 0;
    g.gain.setValueCurveAtTime(amp, t, len);
    const p = ctx.createStereoPanner();
    p.pan.value = pan;
    o.connect(g).connect(p).connect(this.wild);
    o.start(t);
    o.stop(t + len + 0.05);
    o.onended = () => {
      o.disconnect();
      g.disconnect();
      p.disconnect();
    };
  }

  private cricket(t: number): number {
    const r = this.rng;
    const lvl = this.levels.crickets;
    if (lvl > 0.03 && this.bank.cricket.length) {
      const buf = r.pick(this.bank.cricket);
      const pan = r.range(-0.9, 0.9);
      const rate = r.range(0.94, 1.06);
      const gain = MIX.cricket * lvl * r.range(0.3, 1);
      // Each cricket chirps in a short regular run.
      const reps = r.int(2, 5);
      const gap = r.range(0.28, 0.45);
      for (let k = 0; k < reps; k++) playBuffer(this.ctx, buf, this.wild, t + k * gap, { rate, gain, pan });
    }
    return t + r.range(0.15, 0.6) / (0.2 + lvl);
  }
}
