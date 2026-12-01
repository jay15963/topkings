/**
 * The M2a "A Coroa" sounds (docs/M2-SPEC.md §10): the dynasty, war and peace, orders, marches,
 * battles, sieges, colonists, the Prodígios and the ruler's death. Like the M1 Momentos they are
 * built from the shared instrument bank (harp, chimes, carillon, gong, drums, paper, noise) plus
 * native-node voices (horns, choir, flute, rumble), and every pitched note is tuned to the score's
 * current key. Sfx (sfx.ts) owns rate limits and levels and calls in here.
 *
 *  dynasty        five-note horn fanfare over gathering drums, the wax seal lands, gong, peal.
 *  warDeclared    war drums (three heavy strokes, then an ostinato) and a long low horn; a sour bell.
 *  peace          bells opening from a muffled toll into a bright peal, a choir breath, a harp.
 *  armySelect     leather creak and a metal clink, a tiny drum tap.
 *  orderGiven     quill stroke, then a short marching drum roll.
 *  orderRejected  a dry, short quill scratch and a dull wooden tap.
 *  routeDraw      a quick ink stroke (rising), a faint harp glint where it ends.
 *  armyRaised     drums gathering, many feet, a horn call over them.
 *  armyArrived    a horn call (fifth falling to the tonic), a drum tap.
 *  battleStart    clash swell (riser + metal) and war horns in minor thirds, a boom.
 *  battleCommit   horns rising by step, drums doubling.
 *  battleRetreat  a descending horn, a muffled drum.
 *  battleWon      brass triad fanfare and a bell peal.
 *  battleLost     a low choir on a minor chord, two muffled drums.
 *  siegeBegin     hammers on wood, a rope creak, a distant horn.
 *  siegeFell      stone crumbling (falling grains, boom) and a horn.
 *  colonists      cart wheels and creaks, an ox lowing, a hopeful flute.
 *  tormenta       thunder roll, rain hiss, a gold shimmer.
 *  tremor         a deep rumble and cracking ground.
 *  rulerDied      a single deep bell toll in a long hall.
 */
import type { InstrumentBank } from "./bank";
import type { Rng } from "./rng";
import type { Sfx } from "./sfx";
import { degreeAtOrAbove, degreeToMidi, mtof, type Key } from "./theory";
import { ChoirSection, hornSwell, playBuffer, type Vowel } from "./voices";
import { kBiquad, kOsc } from "./nodes";

export class CrownSounds {
  constructor(
    private readonly ctx: BaseAudioContext,
    private readonly kit: Sfx,
    private readonly bank: InstrumentBank,
    private readonly rng: Rng,
  ) {}

  // ------------------------------------------------------------------ the dynasty

  dynasty(t: number, key: Key, g: number): void {
    const k = this.kit;
    // Drums gathering under the fanfare.
    for (let i = 0; i < 6; i++) this.drum("dum", t + i * 0.13, (0.12 + i * 0.04) * g, -0.3 + i * 0.12, 0.95 + i * 0.02, k.room);
    const base = degreeAtOrAbove(key, 55);
    // Fanfare: tonic, tonic, third, fifth… octave (held), with a second horn a third below.
    const call: [number, number, number, number][] = [
      [0, 0.0, 0.07, 0.1],
      [0, 0.18, 0.07, 0.1],
      [2, 0.36, 0.08, 0.14],
      [4, 0.58, 0.09, 0.16],
      [7, 0.84, 0.16, 1.1],
    ];
    for (const [d, at, attack, hold] of call) {
      const m = degreeToMidi(key, base + d);
      hornSwell(this.ctx, k.room, [m, m - 12], t + at, { attack, hold, release: 0.6, level: 0.1 * g }, this.rng);
    }
    hornSwell(this.ctx, k.hall, [degreeToMidi(key, base + 5), degreeToMidi(key, base + 2)], t + 0.86, { attack: 0.3, hold: 1, release: 0.9, level: 0.06 * g }, this.rng);
    // The seal lands on the held note.
    const hit = t + 0.86;
    k.airSwell(t + 0.3, 0.56, 300, 3600, 0.08 * g, k.room);
    const seal = this.bank.paper.seal;
    if (seal.length) playBuffer(this.ctx, this.rng.pick(seal), k.room, hit, { gain: 1.1 * g, rate: 0.88 });
    this.drum("boom", hit, 0.75 * g, 0, 0.9, k.room);
    k.gong(key, hit + 0.02, 0.32 * g, k.hall);
    // Choir breath and a peal of bells and chimes.
    this.choirChord(key, hit + 0.05, "a", 0.05 * g, 0.5, 1.6, [12, 19, 24, degreeToMidi(key, 16) - key.root]);
    const top = degreeAtOrAbove(key, 72);
    [7, 4, 2, 0, 4, 7].forEach((d, i) => k.bell(degreeToMidi(key, top + d), hit + 0.18 + i * 0.15, (0.26 - i * 0.025) * g, -0.5 + i * 0.2, k.hall));
    const high = degreeAtOrAbove(key, 84);
    [0, 4, 7, 11].forEach((d, i) => k.chime(degreeToMidi(key, high + d), hit + 0.3 + i * 0.1, (0.15 - i * 0.02) * g, 0.4 - i * 0.25, k.hall));
  }

  // ------------------------------------------------------------------ war and peace

  warDeclared(t: number, key: Key, g: number): void {
    const k = this.kit;
    // Three heavy strokes, slowing, then an ostinato (dum . dum dum . dum).
    [0, 0.42, 0.9].forEach((at, i) => {
      this.drum("boom", t + at, (0.6 + i * 0.12) * g, -0.15 + i * 0.15, 0.86 - i * 0.03, k.room);
      this.drum("dum", t + at + 0.01, 0.3 * g, 0, 0.8, k.room);
    });
    const os = [0, 0.3, 0.45, 0.75, 1.05, 1.2, 1.5];
    os.forEach((at, i) => this.drum(i % 3 === 2 ? "tek" : "dum", t + 1.45 + at, (0.16 + 0.03 * (i % 2)) * g, i % 2 ? 0.35 : -0.35, 1, k.room));
    // The low horn, rising out of the strokes.
    const low = degreeToMidi(key, degreeAtOrAbove(key, 43));
    hornSwell(this.ctx, k.hall, [low, low + 7], t + 0.9, { attack: 0.9, hold: 1.6, release: 1.4, level: 0.11 * g }, this.rng);
    // A sour bell (minor second over the tonic): something will be lost.
    k.bell(key.root + 25, t + 1.0, 0.12 * g, -0.3, k.hall);
    k.gong(key, t + 0.9, 0.22 * g, k.hall, -1);
  }

  peace(t: number, key: Key, g: number): void {
    const k = this.kit;
    const car = this.bank.carillon;
    // Bells opening: a muffled toll that blooms into the bright peal (filter sweep).
    if (car) {
      const lp = kBiquad(this.ctx);
      lp.type = "lowpass";
      lp.Q.value = 0.7;
      lp.frequency.setValueAtTime(380, t);
      lp.frequency.exponentialRampToValueAtTime(12000, t + 1.4);
      lp.connect(k.hall);
      const top = degreeAtOrAbove(key, 67);
      [0, 2, 4, 7, 4, 9, 7].forEach((d, i) =>
        playBuffer(this.ctx, car.buffer, lp, t + i * 0.22, { rate: k.rateFor(car.midi, degreeToMidi(key, top + d)), gain: (0.34 - i * 0.02) * g, pan: -0.5 + (i % 3) * 0.5 }),
      );
      setTimeout(() => lp.disconnect(), 9000);
    }
    // A choir breath, "o" opening to "a".
    this.choirChord(key, t + 0.5, "o", 0.06 * g, 1, 2.8, [12, 16 + (key.mode === "dorian" ? -1 : 0), 19, 24], "a");
    const harp = degreeAtOrAbove(key, 60);
    [0, 2, 4, 7, 9, 11].forEach((d, i) => k.harp(degreeToMidi(key, harp + d), t + 1.6 + i * 0.09, (0.22 - i * 0.02) * g, -0.4 + i * 0.16, k.room));
    k.airSwell(t + 0.2, 1.2, 400, 3000, 0.04 * g, k.hall);
  }

  // ------------------------------------------------------------------ orders

  armySelect(t: number, key: Key, g: number): void {
    const k = this.kit;
    const noise = this.bank.noise;
    if (noise) {
      // Leather creak: a short, low band of noise bending down.
      this.sweep(noise.pink, t, 0.12, 900, 500, 0.12 * g, -0.1, k.dry, 3);
      // Metal clink: two bright grains a hair apart.
      this.grain(noise.white, t + 0.05, 0.02, 5200, 0.16 * g, 0.25, k.room, 9);
      this.grain(noise.white, t + 0.085, 0.015, 6800, 0.1 * g, 0.3, k.room, 9);
    }
    this.drum("tek", t + 0.02, 0.12 * g, 0, 1.5, k.dry);
    k.chime(degreeToMidi(key, degreeAtOrAbove(key, 91)), t + 0.07, 0.04 * g, 0.3, k.hall);
  }

  orderGiven(t: number, key: Key, g: number): void {
    const k = this.kit;
    this.quill(t, 0.22, 3400, 5600, 0.42 * g, k.dry);
    // A short marching roll: four taps quickening, the last one accented.
    [0.2, 0.31, 0.4, 0.48, 0.58].forEach((at, i) => this.drum(i === 4 ? "dum" : "tek", t + at, (i === 4 ? 0.3 : 0.1 + i * 0.03) * g, -0.15 + i * 0.07, i === 4 ? 1.05 : 1.6, k.room));
    k.harp(degreeToMidi(key, degreeAtOrAbove(key, 67)), t + 0.58, 0.12 * g, 0.2, k.room);
  }

  orderRejected(t: number, key: Key, g: number): void {
    const k = this.kit;
    this.quill(t, 0.09, 2600, 1900, 0.32 * g, k.dry);
    this.quill(t + 0.12, 0.06, 2200, 1600, 0.24 * g, k.dry);
    this.thunk(t + 0.2, 140, 0.16 * g, 0, k.room);
    // A muted low harp note a semitone flat of the tonic: "not that".
    k.harp(key.root + 23, t + 0.2, 0.07 * g, -0.2, k.room);
  }

  routeDraw(t: number, key: Key, g: number): void {
    const k = this.kit;
    const noise = this.bank.noise;
    if (noise) this.sweep(noise.white, t, 0.38, 1800, 5200, 0.16 * g, -0.4, k.dry, 1.4, 0.4);
    k.harp(degreeToMidi(key, degreeAtOrAbove(key, 79)), t + 0.36, 0.06 * g, 0.4, k.hall);
  }

  armyRaised(t: number, key: Key, g: number): void {
    const k = this.kit;
    // Drums gathering: a slow pulse that fills in.
    const hits = [0, 0.4, 0.7, 0.9, 1.05, 1.2, 1.3, 1.4, 1.5, 1.6];
    hits.forEach((at, i) => this.drum(i % 4 === 0 ? "boom" : "dum", t + at, (0.12 + i * 0.03) * g, (i % 2 ? 0.3 : -0.3) * (1 - i / 12), 1, k.room));
    // Many feet: soft pink grains, denser and louder as the host forms.
    const noise = this.bank.noise;
    if (noise)
      for (let i = 0; i < 26; i++) {
        const p = i / 25;
        this.grain(noise.pink, t + 0.2 + p * 1.5 + this.rng.range(-0.03, 0.03), 0.05, this.rng.range(500, 1100), (0.03 + 0.08 * p) * g, this.rng.range(-0.7, 0.7), k.dry, 1);
      }
    const base = degreeAtOrAbove(key, 55);
    hornSwell(this.ctx, k.room, [degreeToMidi(key, base), degreeToMidi(key, base) - 12], t + 1.55, { attack: 0.12, hold: 0.25, release: 0.4, level: 0.09 * g }, this.rng);
    hornSwell(this.ctx, k.room, [degreeToMidi(key, base + 4)], t + 1.95, { attack: 0.15, hold: 0.7, release: 0.8, level: 0.1 * g }, this.rng);
  }

  armyArrived(t: number, key: Key, g: number): void {
    const k = this.kit;
    const base = degreeAtOrAbove(key, 55);
    hornSwell(this.ctx, k.room, [degreeToMidi(key, base + 4)], t, { attack: 0.14, hold: 0.22, release: 0.3, level: 0.09 * g }, this.rng);
    hornSwell(this.ctx, k.room, [degreeToMidi(key, base), degreeToMidi(key, base) - 12], t + 0.42, { attack: 0.16, hold: 0.6, release: 0.9, level: 0.1 * g }, this.rng);
    this.drum("dum", t + 0.42, 0.22 * g, 0, 1, k.room);
    k.airSwell(t + 0.3, 0.8, 300, 900, 0.025 * g, k.hall);
  }

  // ------------------------------------------------------------------ battles

  battleStart(t: number, key: Key, g: number): void {
    const k = this.kit;
    const hit = t + 0.9;
    k.airSwell(t, 0.9, 200, 3800, 0.16 * g, k.room);
    const noise = this.bank.noise;
    if (noise)
      for (let i = 0; i < 16; i++) {
        const at = hit + this.rng.range(0, 0.9) * (i / 16 + 0.2);
        this.grain(noise.white, at, 0.012 + this.rng.range(0, 0.02), this.rng.range(3200, 7600), this.rng.range(0.08, 0.2) * g, this.rng.range(-0.8, 0.8), k.room, 7);
      }
    this.drum("boom", hit, 0.8 * g, 0, 0.85, k.room);
    this.drum("boom", hit + 0.6, 0.5 * g, 0.2, 0.9, k.room);
    const low = degreeToMidi(key, degreeAtOrAbove(key, 50));
    // War horns, a minor third apart, answering each other.
    hornSwell(this.ctx, k.hall, [low, low - 12], t + 0.2, { attack: 0.5, hold: 0.8, release: 0.8, level: 0.11 * g }, this.rng);
    hornSwell(this.ctx, k.hall, [low + 3], hit + 0.2, { attack: 0.3, hold: 1, release: 1, level: 0.1 * g }, this.rng);
    k.gong(key, hit, 0.28 * g, k.hall, -1);
  }

  battleCommit(t: number, key: Key, g: number): void {
    const k = this.kit;
    const base = degreeAtOrAbove(key, 52);
    [0, 1, 2, 4].forEach((d, i) => {
      const m = degreeToMidi(key, base + d);
      hornSwell(this.ctx, k.room, [m, m + 7], t + i * 0.28, { attack: 0.1, hold: i === 3 ? 0.9 : 0.16, release: 0.4, level: (0.07 + i * 0.012) * g }, this.rng);
    });
    // Drums doubling: eighths, then sixteenths.
    for (let i = 0; i < 8; i++) this.drum("dum", t + i * 0.16, (0.14 + i * 0.015) * g, i % 2 ? 0.3 : -0.3, 1.05, k.room);
    for (let i = 0; i < 8; i++) this.drum(i % 2 ? "tek" : "dum", t + 1.28 + i * 0.08, (0.2 + i * 0.01) * g, i % 2 ? 0.25 : -0.25, 1.1, k.room);
    this.drum("boom", t + 1.92, 0.55 * g, 0, 0.9, k.room);
  }

  battleRetreat(t: number, key: Key, g: number): void {
    const k = this.kit;
    const base = degreeAtOrAbove(key, 55);
    [4, 2, 0, -3].forEach((d, i) => {
      const m = degreeToMidi(key, base + d);
      hornSwell(this.ctx, k.hall, [m], t + i * 0.42, { attack: 0.18, hold: i === 3 ? 0.9 : 0.24, release: 0.6, level: (0.1 - i * 0.012) * g }, this.rng);
    });
    this.muffledDrum(t + 1.3, 0.4 * g);
  }

  battleWon(t: number, key: Key, g: number): void {
    const k = this.kit;
    const base = degreeAtOrAbove(key, 55);
    const triad = [0, 2, 4].map((d) => degreeToMidi(key, base + d));
    [0, 0.16, 0.32].forEach((at, i) => hornSwell(this.ctx, k.room, [triad[i]], t + at, { attack: 0.06, hold: 0.1, release: 0.3, level: 0.09 * g }, this.rng));
    hornSwell(this.ctx, k.room, [...triad, triad[0] + 12], t + 0.55, { attack: 0.14, hold: 1.1, release: 1, level: 0.075 * g }, this.rng);
    this.drum("boom", t + 0.55, 0.6 * g, 0, 0.95, k.room);
    k.gong(key, t + 0.56, 0.2 * g, k.hall);
    const top = degreeAtOrAbove(key, 72);
    [0, 2, 4, 7, 4, 7, 9].forEach((d, i) => k.bell(degreeToMidi(key, top + d), t + 0.7 + i * 0.13, (0.26 - i * 0.025) * g, -0.6 + i * 0.2, k.hall));
  }

  battleLost(t: number, key: Key, g: number): void {
    // A minor chord whatever the mode: root, minor third, fifth, low.
    this.choirChord(key, t, "u", 0.075 * g, 0.9, 2.6, [0, 3, 7, 12]);
    this.muffledDrum(t + 0.1, 0.5 * g);
    this.muffledDrum(t + 1.1, 0.36 * g);
    this.kit.gong(key, t + 0.1, 0.16 * g, this.kit.hall, -1);
  }

  // ------------------------------------------------------------------ sieges

  siegeBegin(t: number, key: Key, g: number): void {
    const k = this.kit;
    // Hammers on wood (stakes, towers), irregular.
    [0, 0.21, 0.36, 0.7, 0.86, 1.02].forEach((at, i) => {
      this.thunk(t + at + this.rng.range(-0.02, 0.02), this.rng.range(150, 210), (0.2 - i * 0.015) * g, i % 2 ? 0.4 : -0.3, k.room);
      const n = this.bank.noise;
      if (n) this.grain(n.white, t + at, 0.01, 2800, 0.12 * g, i % 2 ? 0.4 : -0.3, k.dry, 1.4);
    });
    // A rope creak: a slow, nasal glide.
    this.creak(t + 0.45, 0.6, 210, 150, 0.05 * g, 0.2);
    // The distant horn.
    const far = kBiquad(this.ctx);
    far.type = "lowpass";
    far.frequency.value = 1200;
    far.connect(k.hall);
    const base = degreeAtOrAbove(key, 50);
    hornSwell(this.ctx, far, [degreeToMidi(key, base)], t + 1.2, { attack: 0.5, hold: 0.7, release: 1.2, level: 0.08 * g }, this.rng);
    setTimeout(() => far.disconnect(), 8000);
  }

  siegeFell(t: number, key: Key, g: number): void {
    const k = this.kit;
    const noise = this.bank.noise;
    // Stone crumbling: a cascade of low grains slowing like falling rubble.
    if (noise) {
      let at = t;
      for (let i = 0; i < 26; i++) {
        const p = i / 25;
        this.grain(noise.brown, at, 0.05 + this.rng.range(0, 0.06), this.rng.range(180, 520), (0.35 - 0.2 * p) * g, this.rng.range(-0.6, 0.6), k.room, 1.2);
        this.grain(noise.white, at, 0.01, this.rng.range(1500, 3500), (0.12 - 0.08 * p) * g, this.rng.range(-0.6, 0.6), k.dry, 2);
        at += 0.03 + 0.07 * p;
      }
    }
    this.drum("boom", t + 0.05, 0.75 * g, 0, 0.7, k.room);
    this.rumble(t, 1.6, 0.18 * g);
    const base = degreeAtOrAbove(key, 55);
    hornSwell(this.ctx, k.hall, [degreeToMidi(key, base), degreeToMidi(key, base + 4)], t + 1.4, { attack: 0.3, hold: 1, release: 1.2, level: 0.09 * g }, this.rng);
  }

  // ------------------------------------------------------------------ colonists

  colonists(t: number, key: Key, g: number): void {
    const k = this.kit;
    // Cart wheels: a soft periodic knock with a creak every turn.
    for (let i = 0; i < 7; i++) {
      this.thunk(t + i * 0.32, 120, 0.1 * g, -0.4 + i * 0.1, k.room);
      if (i % 2 === 0) this.creak(t + i * 0.32 + 0.05, 0.22, 330, 280, 0.02 * g, -0.3 + i * 0.1);
    }
    // An ox lowing (low formant voice).
    this.low(t + 0.5, 1.1, mtof(key.root + 7), 0.05 * g);
    // The hopeful flute: a rising phrase in the mode.
    const base = degreeAtOrAbove(key, 74);
    const phrase: [number, number, number][] = [
      [0, 0, 0.28],
      [2, 0.3, 0.18],
      [4, 0.5, 0.38],
      [3, 0.92, 0.16],
      [4, 1.1, 0.16],
      [7, 1.3, 0.9],
    ];
    for (const [d, at, dur] of phrase) this.flute(degreeToMidi(key, base + d), t + 0.8 + at, dur, 0.07 * g, 0.25);
  }

  // ------------------------------------------------------------------ Prodígios (GDD §8)

  tormenta(t: number, key: Key, g: number): void {
    const k = this.kit;
    const noise = this.bank.noise;
    // Thunder: a crack, then a long rolling rumble.
    if (noise) {
      this.grain(noise.white, t + 0.1, 0.08, 2200, 0.5 * g, 0.2, k.room, 0.7);
      this.sweep(noise.brown, t + 0.12, 2.6, 700, 90, 0.55 * g, 0, k.hall, 0.8, 0.02);
      // Rain hiss swelling in and staying a while.
      this.sweep(noise.white, t + 0.4, 3.4, 5200, 4200, 0.07 * g, 0, k.room, 0.5, 1.2);
    }
    this.rumble(t + 0.1, 2.4, 0.22 * g);
    // The gold shimmer of the Lume worked.
    const high = degreeAtOrAbove(key, 84);
    [0, 2, 4, 7, 9].forEach((d, i) => k.chime(degreeToMidi(key, high + d), t + 1.6 + i * 0.08, (0.12 - i * 0.015) * g, -0.4 + i * 0.2, k.hall));
  }

  tremor(t: number, key: Key, g: number): void {
    const k = this.kit;
    this.rumble(t, 2.8, 0.32 * g);
    const noise = this.bank.noise;
    if (noise) {
      let at = t + 0.4;
      for (let i = 0; i < 18; i++) {
        this.grain(noise.white, at, 0.006 + this.rng.range(0, 0.01), this.rng.range(1600, 4200), (0.14 + 0.1 * (i / 18)) * g, -0.8 + 1.6 * (i / 17), k.dry, 1.4);
        at += 0.1 * (1 - i / 24);
      }
    }
    this.drum("boom", t + 1.9, 0.7 * g, 0, 0.6, k.room);
    k.gong(key, t + 1.9, 0.2 * g, k.hall, -1);
  }

  // ------------------------------------------------------------------ succession

  rulerDied(t: number, key: Key, g: number): void {
    const k = this.kit;
    const low = degreeToMidi(key, degreeAtOrAbove(key, 50));
    const src = k.bell(low, t, 0.55 * g, 0, k.hall);
    if (src) src.playbackRate.setTargetAtTime(src.playbackRate.value * 0.995, t + 1, 3);
    k.bell(low - 12, t, 0.28 * g, 0, k.hall);
    k.gong(key, t + 0.01, 0.22 * g, k.hall, -1);
    k.airSwell(t + 0.5, 3, 900, 200, 0.03 * g, k.hall);
  }

  // ------------------------------------------------------------------ voices

  private drum(kind: "dum" | "tek" | "boom", t: number, gain: number, pan: number, rate: number, dest: AudioNode): void {
    const list = this.bank.drums[kind];
    const buf = list.length ? this.rng.pick(list) : null;
    if (buf) playBuffer(this.ctx, buf, dest, t, { gain, pan, rate: rate * this.rng.range(0.97, 1.03) });
    else this.thunk(t, kind === "boom" ? 60 : kind === "dum" ? 110 : 320, gain, pan, dest);
  }

  /** A low drum through a closed low-pass (cloth over the skin). */
  private muffledDrum(t: number, gain: number): void {
    const lp = kBiquad(this.ctx);
    lp.type = "lowpass";
    lp.frequency.value = 260;
    lp.connect(this.kit.room);
    this.drum("boom", t, gain, 0, 0.75, lp);
    setTimeout(() => lp.disconnect(), 4000);
  }

  private choirChord(key: Key, t: number, vowel: Vowel, level: number, attack: number, hold: number, rel: number[], toVowel?: Vowel): void {
    const choir = new ChoirSection(this.ctx, this.kit.hall, this.rng, vowel, t);
    if (toVowel) choir.bank.setVowel(toVowel, t + attack, hold * 0.6);
    rel.forEach((r, i) => choir.sing(key.root + 12 + r, t + i * 0.06, level, attack));
    choir.releaseAll(t + attack + hold, 1.4);
    choir.stop(t + attack + hold + 5);
  }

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

  /** Band-passed noise whose centre glides f0 → f1 over `dur` (strokes, creaks, thunder, rain). */
  private sweep(buffer: AudioBuffer, t: number, dur: number, f0: number, f1: number, level: number, pan: number, dest: AudioNode, q = 1.2, attack = 0.03): void {
    const ctx = this.ctx;
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    const bp = kBiquad(ctx);
    bp.type = "bandpass";
    bp.Q.value = q;
    bp.frequency.setValueAtTime(f0, t);
    bp.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + dur);
    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, t);
    env.gain.linearRampToValueAtTime(level, t + Math.min(attack, dur * 0.8));
    env.gain.setTargetAtTime(0, t + dur * 0.75, dur / 6 + 0.02);
    const p = ctx.createStereoPanner();
    p.pan.setValueAtTime(pan, t);
    p.pan.linearRampToValueAtTime(-pan * 0.5, t + dur);
    src.connect(bp).connect(env).connect(p).connect(dest);
    src.start(t, this.rng.range(0, 3), dur + 0.6);
    src.onended = () => {
      for (const n of [src, bp, env, p]) n.disconnect();
    };
  }

  /** The quill: one nib stroke on vellum (jittered amplitude). */
  private quill(t: number, len: number, f0: number, f1: number, level: number, dest: AudioNode): void {
    const noise = this.bank.noise;
    if (!noise) return;
    const ctx = this.ctx;
    const src = ctx.createBufferSource();
    src.buffer = noise.white;
    const hp = kBiquad(ctx);
    hp.type = "highpass";
    hp.frequency.value = 1300;
    const bp = kBiquad(ctx);
    bp.type = "bandpass";
    bp.Q.value = 1.6;
    bp.frequency.setValueAtTime(f0, t);
    bp.frequency.linearRampToValueAtTime(f1, t + len);
    const env = ctx.createGain();
    env.gain.setValueAtTime(0, t);
    const steps = Math.max(4, Math.floor(len / 0.011));
    for (let i = 0; i <= steps; i++) env.gain.linearRampToValueAtTime(level * Math.sin((i / steps) * Math.PI) * this.rng.range(0.35, 1), t + (i / steps) * len);
    env.gain.linearRampToValueAtTime(0, t + len + 0.02);
    src.connect(hp).connect(bp).connect(env).connect(dest);
    src.start(t, this.rng.range(0, 3), len + 0.1);
    src.onended = () => {
      for (const n of [src, hp, bp, env]) n.disconnect();
    };
  }

  private thunk(t: number, f: number, level: number, pan: number, dest: AudioNode): void {
    const ctx = this.ctx;
    const o = ctx.createOscillator();
    o.type = "sine";
    o.frequency.setValueAtTime(f * 1.8, t);
    o.frequency.exponentialRampToValueAtTime(f, t + 0.03);
    const env = ctx.createGain();
    env.gain.setValueAtTime(0, t);
    env.gain.linearRampToValueAtTime(level, t + 0.002);
    env.gain.setTargetAtTime(0, t + 0.004, 0.035);
    const p = ctx.createStereoPanner();
    p.pan.value = pan;
    o.connect(env).connect(p).connect(dest);
    o.start(t);
    o.stop(t + 0.3);
    o.onended = () => {
      for (const n of [o, env, p]) n.disconnect();
    };
  }

  /** A wooden creak: a nasal sawtooth glide through a resonant band. */
  private creak(t: number, dur: number, f0: number, f1: number, level: number, pan: number): void {
    const ctx = this.ctx;
    const o = kOsc(ctx);
    o.type = "sawtooth";
    o.frequency.setValueAtTime(f0, t);
    o.frequency.exponentialRampToValueAtTime(f1, t + dur);
    const bp = kBiquad(ctx);
    bp.type = "bandpass";
    bp.frequency.value = 1400;
    bp.Q.value = 6;
    const env = ctx.createGain();
    env.gain.setValueAtTime(0, t);
    env.gain.linearRampToValueAtTime(level, t + dur * 0.3);
    env.gain.setTargetAtTime(0, t + dur * 0.7, dur / 5);
    const p = ctx.createStereoPanner();
    p.pan.value = pan;
    o.connect(bp).connect(env).connect(p).connect(this.kit.room);
    o.start(t);
    o.stop(t + dur + 0.4);
    o.onended = () => {
      for (const n of [o, bp, env, p]) n.disconnect();
    };
  }

  /** A low animal voice (ox): a sawtooth through two "oo" formants, pitch sagging. */
  private low(t: number, dur: number, f: number, level: number): void {
    const ctx = this.ctx;
    const o = kOsc(ctx);
    o.type = "sawtooth";
    o.frequency.setValueAtTime(f * 0.5, t);
    o.frequency.linearRampToValueAtTime(f * 0.56, t + dur * 0.35);
    o.frequency.linearRampToValueAtTime(f * 0.45, t + dur);
    const f1 = kBiquad(ctx);
    f1.type = "bandpass";
    f1.frequency.value = 320;
    f1.Q.value = 5;
    const f2 = kBiquad(ctx);
    f2.type = "bandpass";
    f2.frequency.value = 760;
    f2.Q.value = 6;
    const env = ctx.createGain();
    env.gain.setValueAtTime(0, t);
    env.gain.linearRampToValueAtTime(level, t + dur * 0.25);
    env.gain.setTargetAtTime(0, t + dur * 0.75, dur / 6);
    o.connect(f1).connect(env);
    o.connect(f2).connect(env);
    env.connect(this.kit.hall);
    o.start(t);
    o.stop(t + dur + 0.5);
    o.onended = () => {
      for (const n of [o, f1, f2, env]) n.disconnect();
    };
  }

  /** A wooden flute note: sine + soft triangle, delayed vibrato, a breath at the onset. */
  private flute(midi: number, t: number, dur: number, level: number, pan: number): void {
    const ctx = this.ctx;
    const f = mtof(midi);
    const env = ctx.createGain();
    env.gain.setValueAtTime(0, t);
    env.gain.linearRampToValueAtTime(level, t + 0.06);
    env.gain.setTargetAtTime(level * 0.8, t + 0.08, 0.2);
    env.gain.setTargetAtTime(0, t + dur, 0.08);
    const p = ctx.createStereoPanner();
    p.pan.value = pan;
    env.connect(p).connect(this.kit.room);
    const vib = kOsc(ctx);
    vib.frequency.value = 5.2;
    const vg = ctx.createGain();
    vg.gain.setValueAtTime(0, t);
    vg.gain.linearRampToValueAtTime(dur > 0.3 ? 12 : 3, t + Math.min(0.35, dur));
    vib.connect(vg);
    const end = t + dur + 0.5;
    for (const [type, mult, gl] of [
      ["sine", 1, 1],
      ["triangle", 2, 0.12],
    ] as [OscillatorType, number, number][]) {
      const o = kOsc(ctx);
      o.type = type;
      o.frequency.value = f * mult;
      vg.connect(o.detune);
      const og = ctx.createGain();
      og.gain.value = gl;
      o.connect(og).connect(env);
      o.start(t);
      o.stop(end);
      o.onended = () => {
        o.disconnect();
        og.disconnect();
      };
    }
    vib.start(t);
    vib.stop(end);
    vib.onended = () => {
      for (const n of [vib, vg, env, p]) n.disconnect();
    };
    const noise = this.bank.noise;
    if (noise) this.grain(noise.white, t, 0.05, f * 2, level * 0.6, pan, this.kit.room, 2);
  }

  /** Sub rumble: two low sines beating, swelling and fading (earth, thunder, falling stone). */
  private rumble(t: number, dur: number, level: number): void {
    const ctx = this.ctx;
    const env = ctx.createGain();
    env.gain.setValueAtTime(0, t);
    env.gain.linearRampToValueAtTime(level, t + dur * 0.25);
    env.gain.setTargetAtTime(0, t + dur * 0.6, dur / 4);
    const lp = kBiquad(ctx);
    lp.type = "lowpass";
    lp.frequency.value = 140;
    lp.connect(env).connect(this.kit.room);
    const end = t + dur + 1.5;
    for (const fr of [38, 41.5, 57]) {
      const o = kOsc(ctx);
      o.type = fr > 50 ? "triangle" : "sine";
      o.frequency.setValueAtTime(fr * 1.15, t);
      o.frequency.exponentialRampToValueAtTime(fr, t + dur);
      const og = ctx.createGain();
      og.gain.value = fr > 50 ? 0.4 : 1;
      o.connect(og).connect(lp);
      o.start(t);
      o.stop(end);
      o.onended = () => {
        o.disconnect();
        og.disconnect();
      };
    }
    setTimeout(() => {
      lp.disconnect();
      env.disconnect();
    }, (dur + 2) * 1000);
  }
}
