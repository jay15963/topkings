/**
 * The M1 "Momentos" (GDD §10): one-shot designs for the living atlas, tuned to the score's key like
 * every other SFX. Built from the shared instrument bank (harp, chimes, carillon, gong, drums, paper)
 * plus a few native-node voices (horns, choir, noise grains). Sfx (sfx.ts) owns rate limits and
 * levels and calls in here.
 *
 *  stamp     "Nasce um povo": a three-note horn fanfare, then the wax stamp lands (boom + gong).
 *  follow    the chosen band: a harp rising into a warm horn and a small seal.
 *  crack     secession / collapse: stone crackle racing across, a groan, a snap, a sour bell.
 *  colony    a far horn call over the water, a chime where it lands.
 *  cityGrow  hammer taps, then a little bell.
 *  arrive    a band arrives: approaching hoof falls, dust, a far horn.  settle: tent stakes, cloth, harp.
 *  reveal    the cloud sea parting: wind splitting to both sides, paper lifting, a far harp glint.
 *  lumeGain  gold shimmer rising.  lumeFade: gold shimmer falling and dimming.
 *  numeBorn  a choir swell from "o" to "a", chimes at its crest.
 *  lacuna    the first sight of the void: a sunken gong, slowed chimes, the drone blooms.
 *  silence   Year 0: a 30 s choir crescendo cut dead mid-note, silence, then a quill scratch.
 */
import type { InstrumentBank } from "./bank";
import type { Rng } from "./rng";
import type { Sfx } from "./sfx";
import { degreeAtOrAbove, degreeToMidi, mtof, type Key } from "./theory";
import { ChoirSection, hornSwell, playBuffer } from "./voices";
import { kBiquad } from "./nodes";

/** Length of the Silêncio sweep (GameRoot's director, GDD §8: ~30 s). */
export const SILENCE_SWEEP_S = 30;
/** Silence after the choir is cut, before the quill writes the last line. */
const SILENCE_GAP_S = 2.3;

export class Moments {
  constructor(
    private readonly ctx: BaseAudioContext,
    private readonly kit: Sfx,
    private readonly bank: InstrumentBank,
    private readonly rng: Rng,
  ) {}

  // ------------------------------------------------------------------ births

  stamp(t: number, key: Key, g: number): void {
    const k = this.kit;
    const base = degreeAtOrAbove(key, 55);
    // Fanfare: tonic — third — fifth (held), a second horn a third under the last note.
    const call: [number, number, number, number][] = [
      [0, 0, 0.09, 0.16],
      [2, 0.2, 0.09, 0.14],
      [4, 0.4, 0.14, 0.78],
    ];
    for (const [d, at, attack, hold] of call) {
      const m = degreeToMidi(key, base + d);
      hornSwell(this.ctx, k.room, [m, m - 12], t + at, { attack, hold, release: 0.5, level: 0.1 * g }, this.rng);
    }
    hornSwell(this.ctx, k.hall, [degreeToMidi(key, base + 2)], t + 0.42, { attack: 0.18, hold: 0.7, release: 0.6, level: 0.06 * g }, this.rng);
    // The stamp comes down on the last note.
    const hit = t + 0.62;
    k.airSwell(t + 0.1, 0.52, 400, 3200, 0.07 * g, k.room);
    const seal = this.bank.paper.seal;
    if (seal.length) playBuffer(this.ctx, this.rng.pick(seal), k.room, hit, { gain: 1.05 * g, rate: this.rng.range(0.9, 0.96) });
    const boom = this.bank.drums.boom[0];
    if (boom) playBuffer(this.ctx, boom, k.room, hit, { gain: 0.5 * g, rate: 0.95 });
    k.gong(key, hit + 0.02, 0.24 * g, k.hall);
    const top = degreeAtOrAbove(key, 79);
    [0, 2, 4].forEach((d, i) => k.chime(degreeToMidi(key, top + d), hit + 0.12 + i * 0.09, (0.16 - i * 0.03) * g, -0.3 + i * 0.3, k.hall));
  }

  follow(t: number, key: Key, g: number): void {
    const k = this.kit;
    const base = degreeAtOrAbove(key, 57);
    [0, 2, 4, 7, 9].forEach((d, i) => k.harp(degreeToMidi(key, base + d), t + i * 0.085, (0.3 + i * 0.05) * g, -0.4 + i * 0.2, k.room));
    const land = t + 0.5;
    hornSwell(this.ctx, k.hall, [degreeToMidi(key, base), degreeToMidi(key, base + 4)], land, { attack: 0.5, hold: 0.8, release: 1.2, level: 0.07 * g }, this.rng);
    const seal = this.bank.paper.seal;
    if (seal.length) playBuffer(this.ctx, this.rng.pick(seal), k.room, land, { gain: 0.5 * g, rate: 1.08 });
    k.chime(degreeToMidi(key, degreeAtOrAbove(key, 84) + 4), land + 0.1, 0.16 * g, 0.3, k.hall);
    k.bell(degreeToMidi(key, base), land, 0.14 * g, 0, k.hall);
  }

  crack(t: number, key: Key, g: number): void {
    const k = this.kit;
    const ctx = this.ctx;
    const noise = this.bank.noise;
    // Crackle: grains racing across the maquete, faster and faster.
    if (noise) {
      let at = t;
      const n = 15;
      for (let i = 0; i < n; i++) {
        const p = i / (n - 1);
        this.grain(noise.white, at, 0.006 + this.rng.range(0, 0.012), this.rng.range(1800, 5200), (0.22 + 0.25 * p) * g, -0.75 + 1.5 * p, k.dry);
        at += 0.07 * (1 - p * 0.75) + this.rng.range(0, 0.02);
      }
    }
    // Groan of stone under strain.
    const o = ctx.createOscillator();
    o.type = "sawtooth";
    o.frequency.setValueAtTime(mtof(key.root) * 1.02, t);
    o.frequency.exponentialRampToValueAtTime(mtof(key.root) * 0.7, t + 1.1);
    const lp = kBiquad(ctx);
    lp.type = "lowpass";
    lp.Q.value = 4;
    lp.frequency.setValueAtTime(320, t);
    lp.frequency.exponentialRampToValueAtTime(110, t + 1.1);
    const env = ctx.createGain();
    env.gain.setValueAtTime(0, t);
    env.gain.linearRampToValueAtTime(0.11 * g, t + 0.35);
    env.gain.setTargetAtTime(0, t + 0.8, 0.12);
    o.connect(lp).connect(env).connect(k.room);
    o.start(t);
    o.stop(t + 1.6);
    o.onended = () => {
      o.disconnect();
      lp.disconnect();
      env.disconnect();
    };
    // The snap: the piece breaks free.
    const snap = t + 0.74;
    if (noise) this.grain(noise.white, snap, 0.05, 2600, 0.55 * g, 0.2, k.room, 0.8);
    const tek = this.bank.drums.tek[0];
    if (tek) playBuffer(ctx, tek, k.room, snap, { gain: 0.5 * g, rate: 0.75 });
    const boom = this.bank.drums.boom[0];
    if (boom) playBuffer(ctx, boom, k.room, snap + 0.01, { gain: 0.42 * g, rate: 0.82 });
    // A sour bell (minor ninth) and a tritone on the harp: something came apart.
    k.bell(key.root + 25, snap + 0.05, 0.16 * g, -0.2, k.hall);
    k.harp(key.root + 18, snap + 0.12, 0.2 * g, 0.3, k.hall);
    k.paper(this.bank.paper.rustle, snap + 0.02, 0.2 * g, 0.4, 0.7, k.dry);
  }

  colony(t: number, key: Key, g: number): void {
    const k = this.kit;
    const ctx = this.ctx;
    // Distance: the horn reaches us through a closed low-pass and mostly through the hall.
    const far = kBiquad(ctx);
    far.type = "lowpass";
    far.frequency.value = 1500;
    far.Q.value = 0.6;
    const send = ctx.createGain();
    send.gain.value = 1;
    far.connect(send).connect(k.hall);
    const base = degreeAtOrAbove(key, 55);
    hornSwell(ctx, far, [degreeToMidi(key, base + 4)], t, { attack: 0.45, hold: 0.35, release: 0.5, level: 0.11 * g }, this.rng);
    hornSwell(ctx, far, [degreeToMidi(key, base + 7), degreeToMidi(key, base)], t + 0.85, { attack: 0.5, hold: 0.9, release: 1.4, level: 0.1 * g }, this.rng);
    // The horns free themselves when they end; the shared filter goes a little later.
    setTimeout(() => {
      far.disconnect();
      send.disconnect();
    }, 8000);
    k.airSwell(t + 0.6, 1.2, 300, 900, 0.035 * g, k.hall);
    k.chime(degreeToMidi(key, degreeAtOrAbove(key, 84)), t + 1.9, 0.12 * g, 0.4, k.hall);
  }

  // ------------------------------------------------------------ arrivals (GDD §4 "Povos que chegam")

  /**
   * A band arrives from the empty lands: soft hoof/foot falls approaching from one side (muffled drum
   * taps in a trotting rhythm, swelling as they near), dust grains under them, and a far horn call.
   */
  arrive(t: number, key: Key, g: number): void {
    const k = this.kit;
    const ctx = this.ctx;
    const side = this.rng.range(0, 1) < 0.5 ? -1 : 1;
    const dum = this.bank.drums.dum;
    const tek = this.bank.drums.tek;
    const noise = this.bank.noise;
    // Hooves: pairs of taps (da-dum) every ~0.29 s, approaching (louder, toward centre).
    const n = 9;
    for (let i = 0; i < n; i++) {
      const p = i / (n - 1);
      const near = Math.sin(Math.min(1, p * 1.25) * Math.PI * 0.5) * (1 - 0.35 * Math.max(0, p - 0.8) / 0.2);
      const at = t + i * 0.29 + this.rng.range(-0.012, 0.012);
      const pan = side * (0.75 - 0.6 * p);
      const lvl = (0.05 + 0.13 * near) * g;
      for (const [off, gm] of [[0, 1], [0.085, 0.7]] as const) {
        const buf = dum.length ? this.rng.pick(dum) : null;
        if (buf) playBuffer(ctx, buf, k.room, at + off, { gain: lvl * gm, rate: this.rng.range(1.5, 1.8), pan });
        else this.thunk(at + off, this.rng.range(150, 190), lvl * gm, pan, k.room);
      }
      if (tek.length && i % 3 === 1) playBuffer(ctx, this.rng.pick(tek), k.dry, at + 0.04, { gain: 0.05 * near * g, rate: 1.9, pan });
      if (noise) this.grain(noise.pink, at + 0.02, 0.05, this.rng.range(700, 1400), 0.05 * near * g, pan, k.dry, 0.8);
    }
    // The distant horn, through a closed low-pass and the hall.
    const far = kBiquad(ctx);
    far.type = "lowpass";
    far.frequency.value = 1100;
    far.Q.value = 0.5;
    far.connect(k.hall);
    const base = degreeAtOrAbove(key, 52);
    hornSwell(ctx, far, [degreeToMidi(key, base)], t + 0.5, { attack: 0.6, hold: 0.4, release: 0.7, level: 0.07 * g }, this.rng);
    hornSwell(ctx, far, [degreeToMidi(key, base + 4)], t + 1.55, { attack: 0.5, hold: 0.7, release: 1.3, level: 0.06 * g }, this.rng);
    setTimeout(() => far.disconnect(), 8000);
    k.airSwell(t, 2.6, 250, 900, 0.03 * g, k.hall);
  }

  /** A band settles: two tent stakes driven in, cloth unfolding, a warm open harp fifth and a low bell. */
  settle(t: number, key: Key, g: number): void {
    const k = this.kit;
    const noise = this.bank.noise;
    [0, 0.22].forEach((at, i) => {
      const tt = t + at + this.rng.range(-0.01, 0.01);
      this.thunk(tt, this.rng.range(120, 150), (0.24 - i * 0.04) * g, -0.25 + i * 0.4, k.room);
      if (noise) this.grain(noise.white, tt, 0.01, 2400, 0.12 * g, -0.25 + i * 0.4, k.dry);
    });
    const unfold = this.bank.paper.unfold.length ? this.bank.paper.unfold : this.bank.paper.rustle;
    k.paper(unfold, t + 0.42, 0.22 * g, 0.1, 0.7, k.room);
    const base = degreeAtOrAbove(key, 50);
    [0, 4, 7].forEach((d, i) => k.harp(degreeToMidi(key, base + d), t + 0.7 + i * 0.11, (0.26 - i * 0.04) * g, -0.3 + i * 0.3, k.room));
    k.bell(degreeToMidi(key, base), t + 0.72, 0.08 * g, 0, k.hall);
  }

  cityGrow(t: number, key: Key, g: number): void {
    const k = this.kit;
    const noise = this.bank.noise;
    const taps = [0, 0.17, 0.32];
    taps.forEach((at, i) => {
      const tt = t + at + this.rng.range(-0.015, 0.015);
      this.thunk(tt, this.rng.range(180, 240), (0.22 - i * 0.03) * g, -0.2 + i * 0.15, k.room);
      if (noise) this.grain(noise.white, tt, 0.012, 3400, 0.18 * g, -0.2 + i * 0.15, k.dry);
    });
    const ring = t + 0.58;
    k.chime(degreeToMidi(key, degreeAtOrAbove(key, 81)), ring, 0.2 * g, 0.2, k.hall);
    k.bell(degreeToMidi(key, degreeAtOrAbove(key, 69)), ring, 0.12 * g, 0.1, k.hall);
  }

  /**
   * The cloud sea parting (GDD §9 "Desconhecido": "com som de vento e papel"): a soft gust that
   * splits and drifts outward to both sides (the clouds unravelling sideways), sheets of paper
   * lifting in it, fibre crinkles, and — only for a big opening — one airy harp glint.
   * `amount` 0..1 scales length, width and loudness (a sliver is a breath, a continent a gust).
   */
  reveal(t: number, key: Key, g: number, amount = 0.5): void {
    const k = this.kit;
    const a = Math.max(0, Math.min(1, amount));
    const dur = 1.9 + 1.6 * a;
    const lvl = g * (0.55 + 0.45 * a);
    const noise = this.bank.noise;
    if (noise) {
      // Wind: two decorrelated pink-noise gusts, one drifting left and one right.
      for (const side of [-1, 1]) this.gust(noise.pink, t + (side > 0 ? 0.06 : 0), dur, side, 0.34 * lvl, 0.35 + 0.5 * a);
      // A low body under the gust (brown noise), very soft: the breath of the whole sea moving.
      this.gust(noise.brown, t + 0.1, dur * 1.1, 0, 0.3 * lvl, 0, 320);
      // Paper fibres crinkling as the cloud tears: sparse high grains riding the gust's crest.
      const n = 5 + Math.round(9 * a);
      for (let i = 0; i < n; i++) {
        const p = i / Math.max(1, n - 1);
        const at = t + 0.25 + p * dur * 0.7 + this.rng.range(-0.05, 0.05);
        const crest = Math.sin(Math.min(1, p * 1.1) * Math.PI);
        const pan = (i % 2 ? 1 : -1) * (0.2 + 0.6 * p);
        this.grain(noise.white, at, 0.004 + this.rng.range(0, 0.01), this.rng.range(2600, 6200), (0.035 + 0.05 * crest) * lvl, pan, k.dry, 1.1);
      }
    }
    // Paper sheets lifting in the wind: slowed rustles, spread wide.
    const rustle = this.bank.paper.rustle;
    if (rustle.length) {
      playBuffer(this.ctx, this.rng.pick(rustle), k.room, t + 0.32, { gain: 0.2 * lvl, pan: -0.45, rate: this.rng.range(0.62, 0.72) });
      playBuffer(this.ctx, this.rng.pick(rustle), k.room, t + 0.32 + dur * 0.35, { gain: 0.16 * lvl, pan: 0.5, rate: this.rng.range(0.7, 0.8) });
      if (a > 0.5) playBuffer(this.ctx, this.rng.pick(rustle), k.hall, t + dur * 0.7, { gain: 0.1 * lvl, pan: 0, rate: 0.58 });
    }
    // A big opening earns one quiet harp glint, high and far, like light on the newly seen land.
    if (a > 0.35) {
      const top = degreeAtOrAbove(key, 79);
      k.harp(degreeToMidi(key, top + 4), t + dur * 0.55, 0.07 * g * a, -0.3, k.hall);
      k.harp(degreeToMidi(key, top), t + dur * 0.55 + 0.21, 0.06 * g * a, 0.3, k.hall);
    }
  }

  /**
   * One wind gust: band-passed noise that swells and recedes over `dur`, its centre frequency
   * breathing (gusty flutter), panned from the centre toward `side` (-1 left, 1 right, 0 centre).
   */
  private gust(buffer: AudioBuffer, t: number, dur: number, side: number, level: number, width: number, centreHz = 0): void {
    const ctx = this.ctx;
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    const bp = kBiquad(ctx);
    bp.type = centreHz ? "lowpass" : "bandpass";
    bp.Q.value = centreHz ? 0.5 : 0.9;
    const f0 = centreHz || this.rng.range(520, 700);
    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, t);
    bp.frequency.setValueAtTime(f0, t);
    // Flutter: the gust's level and colour wobble a few times as it passes.
    const steps = 6;
    for (let i = 1; i <= steps; i++) {
      const p = i / steps;
      const tt = t + p * dur;
      const shape = Math.pow(Math.sin(Math.min(1, p * 1.15) * Math.PI), 1.4);
      env.gain.linearRampToValueAtTime(Math.max(0.0001, level * shape * this.rng.range(0.7, 1)), tt);
      bp.frequency.linearRampToValueAtTime(f0 * (centreHz ? 1 : 1 + 1.4 * shape) * this.rng.range(0.85, 1.15), tt);
    }
    env.gain.setTargetAtTime(0, t + dur, 0.2);
    const pan = ctx.createStereoPanner();
    pan.pan.setValueAtTime(side * 0.1, t);
    pan.pan.linearRampToValueAtTime(Math.max(-1, Math.min(1, side * width)), t + dur);
    src.connect(bp).connect(env).connect(pan).connect(this.kit.room);
    src.start(t, this.rng.range(0, 3), dur + 1.2);
    src.onended = () => {
      for (const n of [src, bp, env, pan]) n.disconnect();
    };
  }

  lumeGain(t: number, key: Key, g: number): void {
    const k = this.kit;
    const top = degreeAtOrAbove(key, 79);
    [0, 2, 4, 7, 9, 11].forEach((d, i) => k.chime(degreeToMidi(key, top + d), t + i * 0.075, (0.13 + i * 0.012) * g, -0.5 + i * 0.2, k.hall));
    k.airSwell(t, 0.55, 900, 6400, 0.06 * g, k.hall);
    k.bell(degreeToMidi(key, top - 7), t + 0.45, 0.12 * g, 0, k.hall);
  }

  lumeFade(t: number, key: Key, g: number): void {
    const k = this.kit;
    const c = this.bank.chime;
    const top = degreeAtOrAbove(key, 86);
    [0, -2, -3, -5, -7].forEach((d, i) => {
      // Each step a little flatter and duller, like gold going cold.
      if (c)
        playBuffer(this.ctx, c.buffer, k.hall, t + i * 0.16, {
          rate: k.rateFor(c.midi, degreeToMidi(key, top + d)) * (1 - i * 0.008),
          gain: (0.16 - i * 0.022) * g,
          pan: 0.5 - i * 0.25,
        });
    });
    k.airSwell(t, 0.9, 4200, 500, 0.05 * g, k.hall);
    k.gong(key, t + 0.7, 0.1 * g, k.hall, -1);
  }

  numeBorn(t: number, key: Key, g: number): void {
    const k = this.kit;
    const choir = new ChoirSection(this.ctx, k.hall, this.rng, "o", t);
    choir.bank.setVowel("a", t + 1.2, 1);
    const chord = [key.root + 12, key.root + 19, key.root + 24, degreeToMidi(key, 16)];
    chord.forEach((m, i) => {
      const n = choir.sing(m, t + i * 0.12, 0.05 * g, 1.6);
      n.swell(0.075 * g, t + 1.4, 0.6);
    });
    choir.releaseAll(t + 3, 2.4);
    choir.stop(t + 7);
    const crest = t + 1.6;
    const high = degreeAtOrAbove(key, 84);
    [0, 4, 7, 11].forEach((d, i) => k.chime(degreeToMidi(key, high + d), crest + i * 0.12, (0.14 - i * 0.02) * g, 0.5 - i * 0.3, k.hall));
    k.bell(degreeToMidi(key, degreeAtOrAbove(key, 64)), crest, 0.12 * g, 0, k.hall);
  }

  lacuna(t: number, key: Key, g: number): void {
    const k = this.kit;
    k.gong(key, t, 0.32 * g, k.hall, -1);
    const boom = this.bank.drums.boom[0];
    if (boom) playBuffer(this.ctx, boom, k.hall, t, { gain: 0.3 * g, rate: 0.6 });
    // Chimes slowed to half speed: the stars near the rim being drawn in.
    const c = this.bank.chime;
    if (c) {
      const top = degreeAtOrAbove(key, 84);
      [0, -1, -3, -6].forEach((d, i) =>
        playBuffer(this.ctx, c.buffer, k.hall, t + 0.6 + i * 0.42, {
          rate: k.rateFor(c.midi, degreeToMidi(key, top + d) - 12),
          gain: (0.13 - i * 0.02) * g,
          pan: -0.6 + i * 0.4,
        }),
      );
    }
    k.airSwell(t + 0.3, 2.6, 2400, 160, 0.05 * g, k.hall);
  }

  /**
   * Year 0. The choir gathers for the whole sweep (voices enter one by one, the vowel opens), is cut
   * dead mid-note when the light has crossed the globe, and after a held silence a quill scratches
   * the last line of the Crônica.
   */
  silence(t: number, key: Key, g: number): void {
    const k = this.kit;
    const cut = t + SILENCE_SWEEP_S;
    // Mostly dry, so the cut is a cut (the cathedral would otherwise keep singing).
    const choir = new ChoirSection(this.ctx, k.room, this.rng, "u", t);
    choir.bank.setVowel("o", t + SILENCE_SWEEP_S * 0.35, 6);
    choir.bank.setVowel("a", t + SILENCE_SWEEP_S * 0.7, 5);
    const voices: [number, number][] = [
      [key.root + 12, 0],
      [key.root + 19, 3.5],
      [key.root + 24, 8],
      [degreeToMidi(key, 16), 13],
      [key.root + 31, 19],
      [degreeToMidi(key, 23), 24],
    ];
    for (const [m, at] of voices) {
      const n = choir.sing(m, t + at, 0.03 * g, 3.5);
      // Crescendo toward the cut: the world holds its breath.
      n.swell(0.085 * g, t + at + 2, (SILENCE_SWEEP_S - at) / 2.6);
    }
    choir.releaseAll(cut, 0.02);
    choir.stop(cut + 0.4);
    // A breath of air before the cut, then nothing.
    k.airSwell(cut - 3, 3, 300, 2600, 0.05 * g, k.room);
    this.quill(cut + SILENCE_GAP_S, g);
  }

  // ------------------------------------------------------------------ voices

  /** A short band-passed noise grain (cracks, clicks, scratches). */
  private grain(buffer: AudioBuffer, t: number, dur: number, freq: number, level: number, pan: number, dest: AudioNode, q = 1.4): void {
    const ctx = this.ctx;
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    const bp = kBiquad(ctx);
    bp.type = "bandpass";
    bp.frequency.value = freq;
    bp.Q.value = q;
    const env = ctx.createGain();
    env.gain.setValueAtTime(0, t);
    env.gain.linearRampToValueAtTime(level, t + 0.0015);
    env.gain.setTargetAtTime(0, t + 0.002, dur / 2.5);
    const p = ctx.createStereoPanner();
    p.pan.value = Math.max(-1, Math.min(1, pan));
    src.connect(bp).connect(env).connect(p).connect(dest);
    src.start(t, this.rng.range(0, 2), dur * 4 + 0.02);
    src.onended = () => {
      for (const n of [src, bp, env, p]) n.disconnect();
    };
  }

  /** A hammer on wood: a falling sine thump. */
  private thunk(t: number, f: number, level: number, pan: number, dest: AudioNode): void {
    const ctx = this.ctx;
    const o = ctx.createOscillator();
    o.type = "sine";
    o.frequency.setValueAtTime(f * 1.8, t);
    o.frequency.exponentialRampToValueAtTime(f, t + 0.03);
    const env = ctx.createGain();
    env.gain.setValueAtTime(0, t);
    env.gain.linearRampToValueAtTime(level, t + 0.002);
    env.gain.setTargetAtTime(0, t + 0.004, 0.03);
    const p = ctx.createStereoPanner();
    p.pan.value = pan;
    o.connect(env).connect(p).connect(dest);
    o.start(t);
    o.stop(t + 0.25);
    o.onended = () => {
      for (const n of [o, env, p]) n.disconnect();
    };
  }

  /** The quill: three strokes and a dot, nib grain jittering on vellum. */
  private quill(t: number, g: number): void {
    const noise = this.bank.noise;
    if (!noise) return;
    const ctx = this.ctx;
    const k = this.kit;
    const strokes: [number, number, number, number][] = [
      // start, length, nib freq from → to
      [0, 0.34, 3600, 5200],
      [0.46, 0.24, 4800, 3900],
      [0.82, 0.52, 3300, 5600],
    ];
    for (const [at, len, f0, f1] of strokes) {
      const s = t + at;
      const src = ctx.createBufferSource();
      src.buffer = noise.white;
      const hp = kBiquad(ctx);
      hp.type = "highpass";
      hp.frequency.value = 1400;
      const bp = kBiquad(ctx);
      bp.type = "bandpass";
      bp.Q.value = 1.6;
      bp.frequency.setValueAtTime(f0, s);
      bp.frequency.linearRampToValueAtTime(f1, s + len);
      const env = ctx.createGain();
      env.gain.setValueAtTime(0, s);
      // The nib catches and releases the fibres: jittered amplitude every ~11 ms.
      const steps = Math.max(4, Math.floor(len / 0.011));
      for (let i = 0; i <= steps; i++) {
        const tt = s + (i / steps) * len;
        const shape = Math.sin((i / steps) * Math.PI);
        env.gain.linearRampToValueAtTime(0.55 * g * shape * this.rng.range(0.35, 1), tt);
      }
      env.gain.linearRampToValueAtTime(0, s + len + 0.02);
      const p = ctx.createStereoPanner();
      p.pan.setValueAtTime(-0.25 + at * 0.3, s);
      p.pan.linearRampToValueAtTime(0.1 + at * 0.3, s + len);
      src.connect(hp).connect(bp).connect(env).connect(p).connect(k.dry);
      src.start(s, this.rng.range(0, 3), len + 0.1);
      src.onended = () => {
        for (const n of [src, hp, bp, env, p]) n.disconnect();
      };
    }
    // The final dot.
    this.grain(noise.white, t + 1.5, 0.018, 4200, 0.5 * g, 0.35, k.dry);
  }
}
