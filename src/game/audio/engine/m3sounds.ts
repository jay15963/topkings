/**
 * M3 "Profundidade" one-shots (ui-audio): Cisma, Elipse, era change, a diplomatic letter, and the
 * Lume moments (hero born, prophecy, Rei-Nume, Mandato). All procedural, tuned to the score's key.
 */
import type { InstrumentBank } from "./bank";
import type { Rng } from "./rng";
import type { Sfx } from "./sfx";
import { degreeAtOrAbove, degreeToMidi, type Key } from "./theory";
import { ChoirSection, hornSwell, playBuffer } from "./voices";
import { kBiquad } from "./nodes";

export type M3SfxName = "cisma" | "elipse" | "era" | "letter" | "heroBorn" | "prophecy" | "reiNume" | "mandato";

export const M3_SFX: readonly M3SfxName[] = ["cisma", "elipse", "era", "letter", "heroBorn", "prophecy", "reiNume", "mandato"];

export const M3_MIN_GAP: Record<M3SfxName, number> = {
  cisma: 4,
  elipse: 6,
  era: 6,
  letter: 1.5,
  heroBorn: 3,
  prophecy: 3,
  reiNume: 4,
  mandato: 3,
};

export class M3Sounds {
  constructor(
    private readonly ctx: BaseAudioContext,
    private readonly kit: Sfx,
    private readonly bank: InstrumentBank,
    private readonly rng: Rng,
  ) {}

  play(name: M3SfxName, t: number, key: Key): void {
    this[name](t, key, 1);
  }

  /** Cisma: one choir chord tears into two that drift apart (a tritone rub), then a dry crack. */
  cisma(t: number, key: Key, g: number): void {
    const k = this.kit;
    const left = new ChoirSection(this.ctx, k.hall, this.rng, "o", t);
    const right = new ChoirSection(this.ctx, k.hall, this.rng, "a", t + 0.9);
    const chord = [key.root + 12, key.root + 19, key.root + 24];
    chord.forEach((m, i) => left.sing(m, t + i * 0.08, 0.06 * g, 0.9));
    // The second half answers a semitone and a tritone away: the same prayer, no longer in tune.
    [key.root + 13, key.root + 18, key.root + 25].forEach((m, i) => right.sing(m, t + 1 + i * 0.1, 0.05 * g, 0.8));
    left.releaseAll(t + 2.4, 1.6);
    right.releaseAll(t + 2.6, 1.4);
    left.stop(t + 6);
    right.stop(t + 6.5);
    const crack = t + 1.05;
    const noise = this.bank.noise;
    if (noise)
      [0, 0.05, 0.13].forEach((d, i) => {
        const src = playBuffer(this.ctx, noise.white, k.room, crack + d, { gain: 0.0001, pan: -0.4 + i * 0.4, duration: 0.06 });
        src.gain.gain.setValueAtTime((0.22 - i * 0.05) * g, crack + d);
        src.gain.gain.setTargetAtTime(0, crack + d + 0.002, 0.012);
      });
    const boom = this.bank.drums.boom[0];
    if (boom) playBuffer(this.ctx, boom, k.hall, crack, { gain: 0.32 * g, rate: 0.7 });
    k.bell(degreeToMidi(key, degreeAtOrAbove(key, 60)) + 6, crack + 0.2, 0.1 * g, 0.5, k.hall);
    k.bell(degreeToMidi(key, degreeAtOrAbove(key, 60)), crack + 0.2, 0.1 * g, -0.5, k.hall);
  }

  /** Elipse: the light drains (falling air + low gong), stars glint in the dark, the sun returns. */
  elipse(t: number, key: Key, g: number): void {
    const k = this.kit;
    k.airSwell(t, 2.2, 3600, 180, 0.06 * g, k.hall);
    k.gong(key, t + 1.6, 0.3 * g, k.hall, -1);
    const boom = this.bank.drums.boom[0];
    if (boom) playBuffer(this.ctx, boom, k.hall, t + 1.6, { gain: 0.24 * g, rate: 0.55 });
    const choir = new ChoirSection(this.ctx, k.hall, this.rng, "u", t + 1.6);
    choir.bank.setVowel("a", t + 4.4, 1.2);
    [key.root + 12, key.root + 19, degreeToMidi(key, 16)].forEach((m, i) => {
      const n = choir.sing(m, t + 1.7 + i * 0.25, 0.03 * g, 1.4);
      n.swell(0.07 * g, t + 4.6, 0.5);
    });
    choir.releaseAll(t + 5.6, 1.8);
    choir.stop(t + 9);
    const c = this.bank.chime;
    if (c) {
      const top = degreeAtOrAbove(key, 88);
      [0, 4, 1, 7, 2, 9].forEach((d, i) =>
        playBuffer(this.ctx, c.buffer, k.hall, t + 2.3 + i * 0.33 + this.rng.range(-0.04, 0.04), {
          rate: k.rateFor(c.midi, degreeToMidi(key, top + d)),
          gain: (0.06 + 0.012 * i) * g,
          pan: this.rng.range(-0.8, 0.8),
        }),
      );
    }
    // The sun comes back: a rising bright riser and a bell.
    k.airSwell(t + 3.8, 0.9, 400, 5200, 0.06 * g, k.hall);
    k.bell(degreeToMidi(key, degreeAtOrAbove(key, 67)), t + 4.7, 0.13 * g, 0, k.hall);
  }

  /** A new era: a slow horn call over a held drone, the page of the chronicle turning, a gold bell. */
  era(t: number, key: Key, g: number): void {
    const k = this.kit;
    const base = degreeAtOrAbove(key, 48);
    hornSwell(this.ctx, k.hall, [degreeToMidi(key, base), degreeToMidi(key, base) - 12], t, { attack: 1.1, hold: 1.6, release: 1.6, level: 0.05 * g }, this.rng);
    const call: [number, number, number][] = [
      [4, 0.5, 0.5],
      [7, 1.15, 0.45],
      [11, 1.75, 1.2],
    ];
    for (const [d, at, hold] of call)
      hornSwell(this.ctx, k.room, [degreeToMidi(key, base + d)], t + at, { attack: 0.16, hold, release: 0.7, level: 0.085 * g }, this.rng);
    const unfold = this.bank.paper.unfold.length ? this.bank.paper.unfold : this.bank.paper.rustle;
    k.paper(unfold, t + 0.15, 0.4 * g, 0.2, 0.85, k.room);
    k.airSwell(t + 1.2, 0.6, 500, 3800, 0.05 * g, k.hall);
    const top = degreeAtOrAbove(key, 76);
    k.bell(degreeToMidi(key, top), t + 1.8, 0.14 * g, 0, k.hall);
    [0, 2, 4, 7].forEach((d, i) => k.harp(degreeToMidi(key, top + d), t + 1.9 + i * 0.11, (0.15 - i * 0.02) * g, -0.4 + i * 0.27, k.hall));
  }

  /** A sealed letter arrives: hoofbeats stop, the parchment unfolds, the wax breaks, a harp flourish. */
  letter(t: number, key: Key, g: number): void {
    const k = this.kit;
    const dum = this.bank.drums.dum;
    for (let i = 0; i < 4; i++) {
      const buf = dum.length ? this.rng.pick(dum) : null;
      if (buf) playBuffer(this.ctx, buf, k.room, t + i * 0.13, { gain: (0.08 + i * 0.03) * g, rate: this.rng.range(1.6, 1.8), pan: 0.6 - i * 0.2 });
    }
    const seal = this.bank.paper.seal;
    if (seal.length) playBuffer(this.ctx, this.rng.pick(seal), k.room, t + 0.62, { gain: 0.55 * g, rate: 1.25 });
    const unfold = this.bank.paper.unfold.length ? this.bank.paper.unfold : this.bank.paper.rustle;
    k.paper(unfold, t + 0.72, 0.55 * g, 0, 1, k.room);
    const top = degreeAtOrAbove(key, 72);
    [0, 2, 4, 6, 7].forEach((d, i) => k.harp(degreeToMidi(key, top + d), t + 0.9 + i * 0.075, (0.17 - i * 0.015) * g, -0.5 + i * 0.25, k.hall));
    k.chime(degreeToMidi(key, top + 14), t + 1.3, 0.08 * g, 0.3, k.hall);
  }

  /** A hero rises: a war-horn call with drums, then a single heroic fifth on the choir. */
  heroBorn(t: number, key: Key, g: number): void {
    const k = this.kit;
    const boom = this.bank.drums.boom[0];
    [0, 0.24, 0.42].forEach((d, i) => boom && playBuffer(this.ctx, boom, k.room, t + d, { gain: (0.28 + i * 0.06) * g, rate: 1 }));
    const base = degreeAtOrAbove(key, 55);
    hornSwell(this.ctx, k.room, [degreeToMidi(key, base), degreeToMidi(key, base) - 12], t + 0.42, { attack: 0.08, hold: 0.22, release: 0.3, level: 0.1 * g }, this.rng);
    hornSwell(this.ctx, k.room, [degreeToMidi(key, base + 4), degreeToMidi(key, base + 4) - 12], t + 0.75, { attack: 0.1, hold: 1.1, release: 0.8, level: 0.11 * g }, this.rng);
    const choir = new ChoirSection(this.ctx, k.hall, this.rng, "a", t + 0.75);
    [key.root + 12, key.root + 19].forEach((m) => choir.sing(m, t + 0.78, 0.06 * g, 0.4));
    choir.releaseAll(t + 2.2, 1.2);
    choir.stop(t + 5);
    k.airSwell(t + 0.3, 0.45, 500, 4200, 0.06 * g, k.room);
    const top = degreeAtOrAbove(key, 79);
    [0, 4, 7].forEach((d, i) => k.chime(degreeToMidi(key, top + d), t + 0.8 + i * 0.08, 0.12 * g, -0.3 + i * 0.3, k.hall));
  }

  /** A prophecy: whispered air, a slow glass-harmonica arpeggio that climbs out of key and resolves. */
  prophecy(t: number, key: Key, g: number): void {
    const k = this.kit;
    k.airSwell(t, 1.4, 200, 2600, 0.05 * g, k.hall);
    const c = this.bank.chime;
    const top = degreeAtOrAbove(key, 76);
    const steps: [number, number][] = [
      [0, 0],
      [4, 0],
      [7, 0],
      [10, 1], // one step outside the key: the vision
      [11, 0],
      [14, 0],
    ];
    steps.forEach(([d, out], i) => {
      const m = degreeToMidi(key, top + d) + (out ? 1 : 0);
      if (c) playBuffer(this.ctx, c.buffer, k.hall, t + 0.5 + i * 0.22, { rate: k.rateFor(c.midi, m), gain: (0.09 + i * 0.01) * g, pan: Math.sin(i * 1.3) * 0.7 });
    });
    const choir = new ChoirSection(this.ctx, k.hall, this.rng, "u", t + 0.4);
    choir.bank.setVowel("o", t + 2, 1);
    const n = choir.sing(key.root + 24, t + 0.4, 0.02 * g, 1.2);
    n.swell(0.05 * g, t + 1.8, 0.6);
    choir.releaseAll(t + 2.6, 1.6);
    choir.stop(t + 6);
    k.bell(degreeToMidi(key, top - 7), t + 2, 0.1 * g, 0, k.hall);
  }

  /** Rei-Nume: a deep gong, a full choir in major that blooms, carillon peal and a gold shimmer. */
  reiNume(t: number, key: Key, g: number): void {
    const k = this.kit;
    k.gong(key, t, 0.36 * g, k.hall, -1);
    const choir = new ChoirSection(this.ctx, k.hall, this.rng, "o", t);
    choir.bank.setVowel("a", t + 1.4, 1);
    [key.root, key.root + 12, key.root + 16, key.root + 19, key.root + 24, key.root + 28].forEach((m, i) => {
      const n = choir.sing(m, t + i * 0.1, 0.035 * g, 1.2);
      n.swell(0.07 * g, t + 1.6, 0.5);
    });
    choir.releaseAll(t + 3.4, 2.4);
    choir.stop(t + 7.5);
    const top = degreeAtOrAbove(key, 67);
    [0, 2, 4, 7, 4, 7].forEach((d, i) => k.bell(degreeToMidi(key, top + d), t + 1.5 + i * 0.26, (0.12 - i * 0.012) * g, -0.6 + i * 0.24, k.hall));
    k.airSwell(t + 0.8, 0.8, 700, 7000, 0.06 * g, k.hall);
    const hi = degreeAtOrAbove(key, 86);
    [0, 2, 4, 7, 9].forEach((d, i) => k.chime(degreeToMidi(key, hi + d), t + 1.6 + i * 0.06, 0.08 * g, 0.6 - i * 0.3, k.hall));
  }

  /** Mandato: a solemn low drone, then a pure octave choir sustained over a bowed bell — the Nume consents. */
  mandato(t: number, key: Key, g: number): void {
    const k = this.kit;
    const drone = kBiquad(this.ctx);
    drone.type = "lowpass";
    drone.frequency.value = 900;
    drone.connect(k.hall);
    hornSwell(this.ctx, drone, [key.root - 12, key.root - 5], t, { attack: 0.9, hold: 1.5, release: 1.4, level: 0.07 * g }, this.rng);
    setTimeout(() => drone.disconnect(), 9000);
    const choir = new ChoirSection(this.ctx, k.hall, this.rng, "u", t + 0.5);
    choir.bank.setVowel("o", t + 1.6, 1);
    [key.root + 12, key.root + 24].forEach((m) => {
      const n = choir.sing(m, t + 0.6, 0.03 * g, 1);
      n.swell(0.07 * g, t + 1.7, 0.4);
    });
    choir.releaseAll(t + 3.2, 1.8);
    choir.stop(t + 7);
    const top = degreeAtOrAbove(key, 72);
    k.bell(degreeToMidi(key, top), t + 1.7, 0.14 * g, 0, k.hall);
    k.harp(degreeToMidi(key, top + 4), t + 1.9, 0.12 * g, -0.3, k.hall);
    k.harp(degreeToMidi(key, top + 7), t + 2.05, 0.12 * g, 0.3, k.hall);
    const seal = this.bank.paper.seal;
    if (seal.length) playBuffer(this.ctx, this.rng.pick(seal), k.room, t + 2.4, { gain: 0.6 * g, rate: 0.9 });
  }
}
