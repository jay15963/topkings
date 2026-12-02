/**
 * One-shot sounds. Every pitched SFX is tuned to the score's current key, so UI sounds always
 * harmonise with the music.
 */
import type { SfxName } from "../../core/types";
import type { InstrumentBank } from "./bank";
import type { Mixer } from "./mixer";
import type { Music } from "./music";
import type { Rng } from "./rng";
import { degreeAtOrAbove, degreeToMidi, type Key } from "./theory";
import { clamp } from "./types";
import { ChoirSection, hornSwell, playBuffer } from "./voices";
import { kBiquad } from "./nodes";
import { Moments } from "./moments";
import { CrownSounds } from "./crown";
import { M3_MIN_GAP, M3_SFX, M3Sounds, type M3SfxName } from "./m3sounds";
import { ECON_MIN_GAP, ECON_SFX, EconSounds, type EconSfxName } from "./econSounds";

/** Minimum seconds between two plays of the same sound (anti-spam, protects the mix). */
const MIN_GAP: Record<SfxName, number> = {
  pause: 0.12,
  resume: 0.12,
  speed: 0.05,
  notice: 0.25,
  seal: 0.3,
  rustle: 0.18,
  tick: 0.035,
  awaken: 2.5,
  open: 0.08,
  close: 0.08,
  flyTo: 0.25,
  // M1 Momentos (moments.ts).
  stamp: 0.6,
  crack: 0.6,
  colony: 0.8,
  cityGrow: 0.3,
  reveal: 1.6,
  lumeGain: 0.5,
  lumeFade: 0.5,
  numeBorn: 1.2,
  follow: 1,
  lacuna: 3,
  silence: 5,
  // M2a (A Coroa), docs/M2-SPEC.md §10: voiced in crown.ts.
  dynasty: 2,
  warDeclared: 1.5,
  peace: 1.5,
  armySelect: 0.12,
  orderGiven: 0.2,
  orderRejected: 0.3,
  routeDraw: 0.15,
  armyRaised: 0.8,
  armyArrived: 0.8,
  battleStart: 1,
  battleCommit: 0.6,
  battleRetreat: 0.6,
  battleWon: 1.2,
  battleLost: 1.2,
  siegeBegin: 1,
  siegeFell: 1.2,
  colonists: 0.8,
  tormenta: 2,
  tremor: 2,
  rulerDied: 2,
};

/** Extra one-shots outside SfxName (arrivals are frequent: long gaps keep them a texture, not a din). */
export type ExtraSfxName = "arrive" | "settle" | M3SfxName | EconSfxName;
const EXTRA_MIN_GAP: Record<ExtraSfxName, number> = { arrive: 6, settle: 4, ...M3_MIN_GAP, ...ECON_MIN_GAP };

/** True for the extra (non-SfxName) one-shots, so the bus "sfx" channel can carry them too. */
export function isExtraSfx(name: string): name is ExtraSfxName {
  return name === "arrive" || name === "settle" || (M3_SFX as readonly string[]).includes(name) || (ECON_SFX as readonly string[]).includes(name);
}

/** Per-sound loudness trims (tuned by measurement in /lab/audio). */
const LEVEL: Record<SfxName, number> = {
  pause: 1,
  resume: 0.8,
  speed: 0.8,
  notice: 0.65,
  seal: 1.2,
  rustle: 0.8,
  tick: 2,
  awaken: 1,
  open: 0.85,
  close: 0.6,
  flyTo: 0.85,
  stamp: 0.85,
  crack: 1.1,
  colony: 1.3,
  cityGrow: 1,
  reveal: 1.1,
  lumeGain: 0.6,
  lumeFade: 1,
  numeBorn: 1.1,
  follow: 0.9,
  lacuna: 0.9,
  silence: 1,
  dynasty: 0.85,
  warDeclared: 1,
  peace: 1,
  armySelect: 1.6,
  orderGiven: 0.9,
  orderRejected: 0.8,
  routeDraw: 1.4,
  armyRaised: 1,
  armyArrived: 1.4,
  battleStart: 1.1,
  battleCommit: 1,
  battleRetreat: 1,
  battleWon: 1,
  battleLost: 1,
  siegeBegin: 1.5,
  siegeFell: 1.1,
  colonists: 1.6,
  tormenta: 1.1,
  tremor: 1.1,
  rulerDied: 1,
};

/** Per-play options: `speed` for the speed tick, `amount` 0..1 for scalable sounds (reveal). */
export interface SfxOpts {
  speed?: number;
  amount?: number;
}

export class Sfx {
  /** Close, slightly roomy, and cathedral-wet sub-mixes on the SFX bus. */
  readonly dry: GainNode;
  readonly room: GainNode;
  readonly hall: GainNode;
  private readonly last = new Map<SfxName, number>();
  private readonly lastExtra = new Map<ExtraSfxName, number>();
  private lastSpeed = 0;
  private awakenAt = -Infinity;
  private readonly moments: Moments;
  private readonly crown: CrownSounds;
  private readonly m3: M3Sounds;
  private readonly econ: EconSounds;

  constructor(
    private readonly ctx: BaseAudioContext,
    mixer: Mixer,
    private readonly bank: InstrumentBank,
    private readonly music: Music,
    private readonly rng: Rng,
  ) {
    this.dry = mixer.layer("sfx", 0.08, 1);
    this.room = mixer.layer("sfx", 0.3, 1);
    this.hall = mixer.layer("sfx", 0.75, 1);
    this.moments = new Moments(ctx, this, bank, rng.fork());
    this.crown = new CrownSounds(ctx, this, bank, rng.fork());
    this.m3 = new M3Sounds(ctx, this, bank, rng.fork());
    this.econ = new EconSounds(ctx, this, bank, rng.fork());
  }

  /** Returns false when rate-limited or not ready. */
  play(name: SfxName, t: number, opts: SfxOpts = {}): boolean {
    const prev = this.last.get(name) ?? -Infinity;
    if (t - prev < MIN_GAP[name]) return false;
    this.last.set(name, t);
    const g = LEVEL[name];
    const key = this.music.key;
    switch (name) {
      case "pause":
        this.pause(t, key, g);
        break;
      case "resume":
        // The awakening already blooms with bells; don't stack a second bloom on top of it.
        if (t - this.awakenAt < 3.5) return true;
        this.resume(t, key, g);
        break;
      case "speed":
        this.speed(t, key, clamp(Math.round(opts.speed ?? 3), 1, 5), g * (t - this.awakenAt < 3 ? 0.6 : 1));
        break;
      case "notice":
        this.notice(t, key, g);
        break;
      case "seal":
        this.seal(t, key, g);
        break;
      case "rustle":
        this.paper(this.bank.paper.rustle, t, 0.5 * g, this.rng.range(-0.3, 0.3), this.rng.range(0.9, 1.1), this.dry);
        break;
      case "tick":
        this.paper(this.bank.paper.tick, t, 0.32 * g, this.rng.range(-0.15, 0.15), this.rng.range(0.88, 1.15), this.dry);
        break;
      case "open":
        this.paper(this.bank.paper.unfold, t, 0.55 * g, 0.1, this.rng.range(0.95, 1.05), this.room);
        break;
      case "close":
        this.paper(this.bank.paper.fold, t, 0.55 * g, -0.1, this.rng.range(0.95, 1.05), this.room);
        break;
      case "flyTo":
        this.flyTo(t, key, g);
        break;
      case "awaken":
        this.awakenAt = t;
        this.awaken(t, key, g);
        break;
      // ---- M1 Momentos (GDD §10) ----
      case "stamp":
        this.moments.stamp(t, key, g);
        break;
      case "follow":
        this.moments.follow(t, key, g);
        break;
      case "crack":
        this.moments.crack(t, key, g);
        break;
      case "colony":
        this.moments.colony(t, key, g);
        break;
      case "cityGrow":
        this.moments.cityGrow(t, key, g);
        break;
      case "reveal":
        this.moments.reveal(t, key, g, opts.amount ?? 0.5);
        break;
      case "lumeGain":
        this.moments.lumeGain(t, key, g);
        break;
      case "lumeFade":
        this.moments.lumeFade(t, key, g);
        break;
      case "numeBorn":
        this.moments.numeBorn(t, key, g);
        break;
      case "lacuna":
        this.moments.lacuna(t, key, g);
        break;
      case "silence":
        this.moments.silence(t, key, g);
        break;
      // ---- M2a "A Coroa" (docs/M2-SPEC.md §10) ----
      case "dynasty":
      case "warDeclared":
      case "peace":
      case "armySelect":
      case "orderGiven":
      case "orderRejected":
      case "routeDraw":
      case "armyRaised":
      case "armyArrived":
      case "battleStart":
      case "battleCommit":
      case "battleRetreat":
      case "battleWon":
      case "battleLost":
      case "siegeBegin":
      case "siegeFell":
      case "colonists":
      case "tormenta":
      case "tremor":
      case "rulerDied":
        this.crown[name](t, key, g);
        break;
    }
    return true;
  }

  /**
   * Sounds the shared SfxName union does not list yet (owned by core): GDD §4 "Povos que chegam".
   * Same rate-limit idea as play(); returns false when rate-limited.
   */
  playExtra(name: ExtraSfxName, t: number): boolean {
    const prev = this.lastExtra.get(name) ?? -Infinity;
    if (t - prev < EXTRA_MIN_GAP[name]) return false;
    this.lastExtra.set(name, t);
    const key = this.music.key;
    if (name === "arrive") this.moments.arrive(t, key, 1);
    else if (name === "settle") this.moments.settle(t, key, 1);
    else if ((ECON_SFX as readonly string[]).includes(name)) this.econ.play(name as EconSfxName, t, key);
    else this.m3.play(name as M3SfxName, t, key);
    return true;
  }

  // ------------------------------------------------------------ helpers

  rateFor(sampleMidi: number, midi: number): number {
    return Math.pow(2, (midi - sampleMidi) / 12);
  }

  paper(list: AudioBuffer[], t: number, gain: number, pan: number, rate: number, dest: AudioNode): void {
    if (!list.length) return;
    playBuffer(this.ctx, this.rng.pick(list), dest, t, { gain, pan, rate });
  }

  harp(midi: number, t: number, gain: number, pan: number, dest: AudioNode): void {
    const h = this.bank.harpFor(midi);
    if (h) {
      playBuffer(this.ctx, h.buffer, dest, t, { rate: h.rate, gain, pan });
      return;
    }
    // Harp still synthesising (first seconds): fall back to the glass chime, an octave up.
    const c = this.bank.chime;
    if (c) playBuffer(this.ctx, c.buffer, dest, t, { rate: this.rateFor(c.midi, midi + 12), gain: gain * 0.5, pan });
  }

  chime(midi: number, t: number, gain: number, pan: number, dest: AudioNode): void {
    const c = this.bank.chime;
    if (c) playBuffer(this.ctx, c.buffer, dest, t, { rate: this.rateFor(c.midi, midi), gain, pan });
  }

  bell(midi: number, t: number, gain: number, pan: number, dest: AudioNode): AudioBufferSourceNode | null {
    const c = this.bank.carillon;
    if (!c) return null;
    return playBuffer(this.ctx, c.buffer, dest, t, { rate: this.rateFor(c.midi, midi), gain, pan }).src;
  }

  /** Gong tuned to the nearest tonic around its natural pitch. */
  gong(key: Key, t: number, gain: number, dest: AudioNode, octave = 0): void {
    const g = this.bank.gong;
    if (!g) return;
    let target = key.root;
    while (target - g.midi > 6) target -= 12;
    while (g.midi - target > 6) target += 12;
    playBuffer(this.ctx, g.buffer, dest, t, { rate: this.rateFor(g.midi, target + octave * 12), gain });
  }

  /** A short choir chord that is cut dead: the cathedral keeps the echo. */
  private choirCut(key: Key, t: number, level: number, hold: number): void {
    const choir = new ChoirSection(this.ctx, this.hall, this.rng, "a", t);
    const notes = [key.root + 12, key.root + 19, key.root + 24, degreeToMidi(key, 16)];
    for (const m of notes) choir.sing(m, t, level, 0.12);
    choir.releaseAll(t + hold, 0.07);
    choir.stop(t + hold + 0.6);
  }

  // ------------------------------------------------------------ designs

  /** Deep gong + the choir cut off mid-breath. */
  private pause(t: number, key: Key, g: number): void {
    this.gong(key, t, 0.62 * g, this.hall);
    this.choirCut(key, t - 0.01, 0.09 * g, 0.32);
    const boom = this.bank.drums.boom[0];
    if (boom) playBuffer(this.ctx, boom, this.room, t, { gain: 0.28 * g, rate: 0.9 });
  }

  /** A bell that opens (filter bloom) with a shimmer of chimes rising out of it. */
  private resume(t: number, key: Key, g: number): void {
    const car = this.bank.carillon;
    if (car) {
      const lp = kBiquad(this.ctx);
      lp.type = "lowpass";
      lp.Q.value = 0.8;
      lp.frequency.setValueAtTime(420, t);
      lp.frequency.exponentialRampToValueAtTime(14000, t + 0.55);
      lp.connect(this.hall);
      const midi = degreeToMidi(key, degreeAtOrAbove(key, 62));
      const src = playBuffer(this.ctx, car.buffer, lp, t, { rate: this.rateFor(car.midi, midi), gain: 0.55 * g }).src;
      src.addEventListener("ended", () => lp.disconnect());
    }
    // Shimmer: chimes fading *in* (a bloom), fifth and octave above.
    const c = this.bank.chime;
    if (c) {
      const top = degreeAtOrAbove(key, 79);
      for (const [d, delay, pan] of [
        [top, 0.06, -0.4],
        [top + 4, 0.14, 0.4],
        [top + 7, 0.24, 0],
      ] as [number, number, number][]) {
        const { gain } = playBuffer(this.ctx, c.buffer, this.hall, t + delay, {
          rate: this.rateFor(c.midi, degreeToMidi(key, d)),
          gain: 0,
          pan,
        });
        gain.gain.setValueAtTime(0, t + delay);
        gain.gain.linearRampToValueAtTime(0.16 * g, t + delay + 0.5);
        gain.gain.setTargetAtTime(0, t + delay + 0.9, 0.9);
      }
    }
    // Air rising with the opening.
    this.airSwell(t, 0.55, 500, 3600, 0.1 * g, this.hall);
  }

  /** Harp notes stepping up (or down) in thirds: one more per moon. */
  private speed(t: number, key: Key, speed: number, g: number): void {
    const prev = this.lastSpeed || speed - 1;
    this.lastSpeed = speed;
    const base = degreeAtOrAbove(key, 60);
    const target = base + (speed - 1) * 2;
    const degs: number[] = [];
    if (speed >= prev) {
      for (let i = speed - 1; i >= 0; i--) degs.push(target - i * 2);
    } else {
      const from = base + (prev - 1) * 2;
      for (let d = from; d >= target; d -= 2) degs.push(d);
    }
    const n = degs.length;
    // More moons = more notes, but only slightly louder overall.
    const taper = 1 - 0.07 * (n - 1);
    degs.forEach((d, i) => {
      const isLast = i === n - 1;
      const midi = degreeToMidi(key, d);
      this.harp(midi, t + i * 0.055, (isLast ? 0.85 : 0.26 + 0.04 * i) * taper * g, -0.2 + (0.4 * i) / Math.max(1, n - 1), this.room);
    });
    if (speed === 5 && speed >= prev) {
      this.chime(degreeToMidi(key, target + 7), t + (n - 1) * 0.055 + 0.03, 0.14 * g, 0.3, this.hall);
    }
  }

  /** A small carillon figure, high and gentle. */
  private notice(t: number, key: Key, g: number): void {
    const base = degreeAtOrAbove(key, 79);
    const pattern = this.rng.pick([
      [4, 2, 0],
      [0, 2, 4],
      [7, 4],
      [2, 4, 7],
      [4, 0],
    ]);
    pattern.forEach((d, i) => {
      this.chime(degreeToMidi(key, base + d), t + i * this.rng.range(0.1, 0.13), (0.34 - i * 0.05) * g, -0.35 + i * 0.3, this.hall);
    });
    this.bell(degreeToMidi(key, base - 7), t, 0.1 * g, 0, this.hall);
  }

  /** Wax-seal stamp for the auto-pause, with a far, low bell for the weight of an omen. */
  private seal(t: number, key: Key, g: number): void {
    const list = this.bank.paper.seal;
    if (list.length) playBuffer(this.ctx, this.rng.pick(list), this.room, t, { gain: 0.95 * g, rate: this.rng.range(0.97, 1.03) });
    this.gong(key, t + 0.04, 0.22 * g, this.hall, 0);
    this.choirCut(key, t + 0.03, 0.05 * g, 0.28);
  }

  /** The brush-stroke whoosh of the camera flying to a place. */
  private flyTo(t: number, key: Key, g: number): void {
    const noise = this.bank.noise;
    if (!noise) return;
    const ctx = this.ctx;
    const dur = 1.25;
    const src = ctx.createBufferSource();
    src.buffer = noise.pink;
    const bp = kBiquad(ctx);
    bp.type = "bandpass";
    bp.Q.value = 0.9;
    bp.frequency.setValueAtTime(320, t);
    bp.frequency.exponentialRampToValueAtTime(2600, t + 0.45);
    bp.frequency.exponentialRampToValueAtTime(650, t + dur);
    const hp = kBiquad(ctx);
    hp.type = "highpass";
    hp.frequency.value = 180;
    const env = ctx.createGain();
    env.gain.setValueAtTime(0, t);
    env.gain.linearRampToValueAtTime(0.62 * g, t + 0.38);
    env.gain.setTargetAtTime(0, t + 0.48, 0.22);
    const pan = ctx.createStereoPanner();
    pan.pan.setValueAtTime(-0.55, t);
    pan.pan.linearRampToValueAtTime(0.55, t + dur);
    src.connect(bp).connect(hp).connect(env).connect(pan).connect(this.room);
    src.start(t, this.rng.range(0, 3), dur + 0.1);
    src.onended = () => {
      for (const n of [src, bp, hp, env, pan]) n.disconnect();
    };
    // Bristles on the paper, and a glint of gold where the brush lands.
    this.paper(this.bank.paper.rustle, t + 0.12, 0.12 * g, 0, 1.35, this.dry);
    this.chime(degreeToMidi(key, degreeAtOrAbove(key, 86)), t + 0.5, 0.06 * g, 0.45, this.hall);
  }

  /** Rising band-passed air (riser) peaking at t + dur. */
  airSwell(t: number, dur: number, f0: number, f1: number, level: number, dest: AudioNode): void {
    const noise = this.bank.noise;
    if (!noise) return;
    const ctx = this.ctx;
    const src = ctx.createBufferSource();
    src.buffer = noise.pink;
    const bp = kBiquad(ctx);
    bp.type = "bandpass";
    bp.Q.value = 1.1;
    bp.frequency.setValueAtTime(f0, t);
    bp.frequency.exponentialRampToValueAtTime(f1, t + dur);
    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, t);
    env.gain.exponentialRampToValueAtTime(level, t + dur);
    env.gain.setTargetAtTime(0, t + dur, 0.09);
    src.connect(bp).connect(env).connect(dest);
    src.start(t, this.rng.range(0, 3), dur + 0.8);
    src.onended = () => {
      for (const n of [src, bp, env]) n.disconnect();
    };
  }

  /**
   * "O mundo desperta": a riser and a choir crescendo opening from "u" to "a", horns beneath,
   * then the impact — deep drum, gong, and a peal of carillon and lume chimes.
   */
  private awaken(t: number, key: Key, g: number): void {
    const hit = t + 1.45;
    this.airSwell(t, 1.45, 240, 5200, 0.2 * g, this.hall);

    const choir = new ChoirSection(this.ctx, this.hall, this.rng, "u", t);
    choir.bank.setVowel("o", t + 0.5, 0.8);
    choir.bank.setVowel("a", t + 1.2, 0.6);
    const chord = [key.root + 12, key.root + 19, key.root + 24, degreeToMidi(key, 15), key.root + 31, degreeToMidi(key, 23)];
    chord.forEach((m, i) => {
      const n = choir.sing(m, t + i * 0.05, 0.085 * g, 1.6);
      n.swell(0.06 * g, hit + 1.2, 1.2);
    });
    choir.releaseAll(hit + 3.2, 3.6);
    choir.stop(hit + 12);

    hornSwell(this.ctx, this.room, [key.root + 12, key.root + 19], t + 0.15, { attack: 1.3, hold: 1.8, release: 2.2, level: 0.13 * g }, this.rng);

    const boom = this.bank.drums.boom[0];
    if (boom) playBuffer(this.ctx, boom, this.room, hit, { gain: 0.85 * g });
    this.gong(key, hit, 0.4 * g, this.hall);

    // Peal: carillon descending through the mode, chimes sparkling above.
    const top = degreeAtOrAbove(key, 72);
    [7, 4, 2, 0, 4].forEach((d, i) => {
      this.bell(degreeToMidi(key, top + d), hit + 0.05 + i * 0.16, (0.34 - i * 0.03) * g, -0.5 + i * 0.25, this.hall);
    });
    const high = degreeAtOrAbove(key, 84);
    [0, 4, 7, 9, 11, 14].forEach((d, i) => {
      this.chime(degreeToMidi(key, high + d), hit + 0.12 + i * 0.11, (0.2 - i * 0.02) * g, 0.6 - i * 0.22, this.hall);
    });
  }
}
