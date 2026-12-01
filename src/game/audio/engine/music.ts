/**
 * Generative score for the Era do Lume: a modal drone, a formant choir and harp/lyre phrases that
 * breathe, with lume chimes, a frame-drum heartbeat at high speeds and the occasional horn swell.
 *
 * Structure: sections of ~70–130 s, each with a key (root + mode, rotating dorian / phrygian
 * dominant / mixolydian) and an arrangement. Inside a section a Markov chord walk drives the choir;
 * the harp improvises phrases (arpeggios, melodies with motif development, ostinati, strums) over the
 * current chord. Everything is scheduled ahead on the audio clock by `pump(horizon)`.
 */
import type { InstrumentBank } from "./bank";
import type { Mixer } from "./mixer";
import { Rng } from "./rng";
import {
  CHORD_MOVES,
  MODE_LABEL,
  chordDegrees,
  degreeAtOrAbove,
  degreeToMidi,
  noteName,
  voiceChord,
  type ChordShape,
  type Key,
  type ModeName,
} from "./theory";
import type { AudioScene } from "./types";
import { clamp, clamp01, lerp, smoothstep, zoomFactor } from "./types";
import { ChoirSection, DroneVoice, hornSwell, playBuffer, type Vowel } from "./voices";
import { kOsc } from "./nodes";

interface Section {
  key: Key;
  start: number;
  end: number;
  choir: boolean;
  horn: boolean;
  harpLo: number;
  harpHi: number;
  density: number;
  vowels: Vowel[];
  index: number;
}

interface Chord {
  degree: number;
  degrees: number[];
  voicing: number[];
}

interface Note {
  deg: number;
  /** Duration in beats until the next note. */
  dur: number;
  vel: number;
}

interface Motif {
  steps: number[];
  rhythm: number[];
}

/** Layer gains (relative mix inside the music bus) and reverb sends. */
const MIX = {
  drone: { gain: 0.065, send: 0.4 },
  choir: { gain: 0.38, send: 0.85 },
  harp: { gain: 0.52, send: 0.5 },
  bells: { gain: 0.4, send: 0.95 },
  drum: { gain: 0.45, send: 0.28 },
  horn: { gain: 0.1, send: 0.65 },
};

const CHOIR_NOTE = 0.11;
const VOWEL_SETS: Vowel[][] = [
  ["a", "o"],
  ["o", "u"],
  ["a", "o", "u"],
  ["a", "e", "o"],
];
const RHYTHM_CELLS: { cell: number[]; minI: number }[] = [
  { cell: [1], minI: 0 },
  { cell: [0.5, 0.5], minI: 0 },
  { cell: [1.5, 0.5], minI: 0 },
  { cell: [2], minI: 0 },
  { cell: [0.75, 0.25], minI: 0.2 },
  { cell: [0.5, 0.5, 0.5, 0.5], minI: 0.35 },
  { cell: [0.25, 0.25, 0.5], minI: 0.6 },
  { cell: [0.25, 0.25, 0.25, 0.25], minI: 0.75 },
];

export interface MusicDebug {
  started: boolean;
  key: string;
  mode: string;
  section: number;
  sectionLeft: number;
  chord: string;
  intensity: number;
  bpm: number;
  choir: boolean;
  drums: number;
}

export class Music {
  private readonly harmonyRng: Rng;
  private readonly harpRng: Rng;
  private readonly bellRng: Rng;
  private readonly drumRng: Rng;
  private readonly choirRng: Rng;

  private readonly droneOut: GainNode;
  private readonly choirOut: GainNode;
  private readonly harpOut: GainNode;
  private readonly bellOut: GainNode;
  private readonly drumOut: GainNode;
  private readonly hornOut: GainNode;

  private readonly droneFilterLfo: OscillatorNode;
  private readonly droneFilterDepth: GainNode;
  private readonly droneAmpLfo: OscillatorNode;
  private readonly droneAmpDepth: GainNode;

  private choir: ChoirSection | null = null;
  private drones: DroneVoice[] = [];
  private section: Section | null = null;
  private chord: Chord | null = null;
  private motif: Motif | null = null;
  private initialKey: Key;
  private recentModes: ModeName[] = [];

  private started = false;
  private startAt = Infinity;
  private nextChordAt = Infinity;
  private nextHarpAt = Infinity;
  private nextBellAt = Infinity;
  private nextBarAt = Infinity;
  private barIndex = 0;
  private barStart = 0;
  private barBpm = 60;

  private intensity = 0.5;
  private intensityTarget = 0.5;
  /** M2a: the player's war (0..1) and battle (0..1) from the scene: drums thicken, tempo lifts. */
  private war = 0;
  private battle = 0;
  private zoomT = 1;
  private lastSceneT = -1;
  private paused = false;
  private disposed = false;
  /** Optional event log (lab): sections, chords and phrase types with their times. */
  trace: string[] | null = null;

  constructor(
    private readonly ctx: BaseAudioContext,
    private readonly mixer: Mixer,
    private readonly bank: InstrumentBank,
    rng: Rng,
  ) {
    this.harmonyRng = rng.fork();
    this.harpRng = rng.fork();
    this.bellRng = rng.fork();
    this.drumRng = rng.fork();
    this.choirRng = rng.fork();
    this.droneOut = mixer.layer("music", MIX.drone.send, MIX.drone.gain);
    this.choirOut = mixer.layer("music", MIX.choir.send, MIX.choir.gain);
    this.harpOut = mixer.layer("music", MIX.harp.send, MIX.harp.gain);
    this.bellOut = mixer.layer("music", MIX.bells.send, MIX.bells.gain);
    this.drumOut = mixer.layer("music", MIX.drum.send, MIX.drum.gain);
    this.hornOut = mixer.layer("music", MIX.horn.send, MIX.horn.gain);

    const t = ctx.currentTime;
    this.droneFilterLfo = kOsc(ctx);
    this.droneFilterLfo.frequency.value = 0.061;
    this.droneFilterDepth = ctx.createGain();
    this.droneFilterDepth.gain.value = 520;
    this.droneFilterLfo.connect(this.droneFilterDepth);
    this.droneAmpLfo = kOsc(ctx);
    this.droneAmpLfo.frequency.value = 0.037;
    this.droneAmpDepth = ctx.createGain();
    this.droneAmpDepth.gain.value = 0.22;
    this.droneAmpLfo.connect(this.droneAmpDepth);
    this.droneFilterLfo.start(t);
    this.droneAmpLfo.start(t);

    const mode = this.harmonyRng.weighted<ModeName>([
      ["dorian", 3],
      ["mixolydian", 1.5],
      ["phrygianDominant", 1],
    ]);
    this.initialKey = { root: this.harmonyRng.pick([38, 40, 45, 43]), mode };
  }

  /** Key in force (or about to be): SFX tune themselves to it. */
  get key(): Key {
    return this.section?.key ?? this.initialKey;
  }

  /** Current chord degrees (relative to the key), tonic triad before the first chord. */
  get chordDegrees(): number[] {
    return this.chord?.degrees ?? [0, 2, 4];
  }

  isStarted(): boolean {
    return this.started;
  }

  /** Begin the score at audio time `t` (can be called again before it starts to postpone). */
  start(t: number): void {
    if (this.started) return;
    this.startAt = t;
  }

  setScene(s: AudioScene, t: number): void {
    this.war = clamp01(s.war ?? 0);
    this.battle = clamp01(s.battle ?? 0);
    const target = s.paused ? 0.12 : clamp01((clamp(s.speed, 1, 5) - 1) / 4);
    this.intensityTarget = target;
    if (this.lastSceneT < 0 || t <= this.lastSceneT) {
      if (this.lastSceneT < 0) this.intensity = target;
    } else {
      const dt = t - this.lastSceneT;
      // Rise over ~6 s, settle back down over ~10 s: music follows the game gently.
      const tau = target > this.intensity ? 6 : 10;
      this.intensity += (target - this.intensity) * (1 - Math.exp(-dt / tau));
    }
    this.lastSceneT = t;
    const z = zoomFactor(s.widthKm);
    this.zoomT = z;
    this.mixer.setMusicZoom(lerp(0.6, 1, Math.pow(z, 0.8)), t);
  }

  /** Pause: the choir is cut (the gong does the rest); resume: it comes back with the next chord. */
  setPaused(paused: boolean, t: number): void {
    if (paused === this.paused) return;
    this.paused = paused;
    if (paused) {
      this.choir?.releaseAll(t, 0.16);
    } else if (this.started) {
      this.nextChordAt = Math.min(this.nextChordAt, t + 0.7);
    }
  }

  pump(horizon: number): void {
    if (this.disposed) return;
    if (!this.started) {
      if (horizon < this.startAt) return;
      this.started = true;
      this.barStart = this.startAt;
      this.nextBarAt = this.startAt;
      this.beginSection(this.startAt, true);
    }
    for (let guard = 0; guard < 512; guard++) {
      const s = this.section!;
      const next = Math.min(s.end, this.nextChordAt, this.nextHarpAt, this.nextBellAt, this.nextBarAt);
      if (next > horizon) break;
      if (next === s.end) this.beginSection(s.end, false);
      else if (next === this.nextBarAt) this.nextBarAt = this.drumBar(next);
      else if (next === this.nextChordAt) this.stepChord(next);
      else if (next === this.nextHarpAt) this.nextHarpAt = this.phrase(next);
      else this.nextBellAt = this.bells(next);
    }
  }

  debug(): MusicDebug {
    const s = this.section;
    const k = this.key;
    return {
      started: this.started,
      key: noteName(k.root),
      mode: MODE_LABEL[k.mode],
      section: s?.index ?? -1,
      sectionLeft: s ? Math.max(0, s.end - this.ctx.currentTime) : 0,
      chord: this.chord ? this.chord.voicing.map(noteName).join(" ") : "—",
      intensity: Math.round(this.intensity * 100) / 100,
      bpm: Math.round(this.barBpm),
      choir: !!s?.choir && !this.paused,
      drums: Math.round(this.drumAmount() * 100) / 100,
    };
  }

  dispose(): void {
    this.disposed = true;
    const t = this.ctx.currentTime;
    for (const d of this.drones) d.release(t, 0.1);
    this.choir?.stop(t);
    try {
      this.droneFilterLfo.stop(t + 0.5);
      this.droneAmpLfo.stop(t + 0.5);
    } catch {
      /* not started */
    }
  }

  // ------------------------------------------------------------ structure

  private bpm(): number {
    return 56 + 22 * this.intensity + 8 * this.battle;
  }

  private nextKey(prev: Key): Key {
    const r = this.harmonyRng;
    const modes: ModeName[] = ["dorian", "phrygianDominant", "mixolydian"];
    const stale = this.recentModes.length >= 2 && this.recentModes.slice(-2).every((m) => m === prev.mode);
    const move = stale ? "mode" : r.weighted([["mode", 0.45], ["fifth", 0.35], ["step", 0.2]] as const);
    let { root, mode } = prev;
    if (move === "mode") {
      const options = modes.filter((m) => m !== prev.mode);
      // Prefer the mode heard least recently.
      options.sort((a, b) => this.recentModes.lastIndexOf(a) - this.recentModes.lastIndexOf(b));
      mode = r.chance(0.7) ? options[0] : options[1];
      if (r.chance(0.3)) root += r.pick([7, -5]);
    } else if (move === "fifth") {
      root += r.chance(0.5) ? 7 : -5;
    } else {
      root += r.pick([-2, 2, 3, -3]);
    }
    // Keep the tonic in the drone octave C2..B2.
    root = 36 + ((((root - 36) % 12) + 12) % 12);
    if (root === prev.root && mode === prev.mode) {
      mode = modes.filter((m) => m !== prev.mode)[r.int(0, 1)];
    }
    return { root, mode };
  }

  private beginSection(t: number, first: boolean): void {
    const r = this.harmonyRng;
    const key = first ? this.initialKey : this.nextKey(this.section!.key);
    this.recentModes.push(key.mode);
    if (this.recentModes.length > 6) this.recentModes.shift();
    const index = (this.section?.index ?? -1) + 1;
    const registerShift = r.int(-2, 3);
    this.section = {
      key,
      start: t,
      end: t + r.range(70, 130),
      choir: first || r.chance(0.82),
      horn: !first && r.chance(0.3 + 0.3 * this.intensity),
      harpLo: 57 + registerShift,
      harpHi: 84 + registerShift,
      density: r.range(0.75, 1.3),
      vowels: r.pick(VOWEL_SETS),
      index,
    };
    const fade = first ? 7 : 9;
    this.trace?.push(
      `${t.toFixed(1)} seção ${index}: ${noteName(key.root)} ${MODE_LABEL[key.mode]} · ${Math.round(this.section.end - t)}s · coro ${this.section.choir ? "sim" : "não"} · trompa ${this.section.horn ? "sim" : "não"} · vogais ${this.section.vowels.join("")}`,
    );

    // Drone crossfade to the new tonic.
    for (const d of this.drones) d.release(t, fade);
    const mod = { filter: this.droneFilterDepth, amp: this.droneAmpDepth };
    const noise = this.bank.lowPower ? null : (this.bank.noise?.pink ?? null);
    const dr = this.harmonyRng.fork();
    this.drones = [
      new DroneVoice(this.ctx, this.droneOut, key.root, t, 1, fade, mod, noise, dr),
      new DroneVoice(this.ctx, this.droneOut, key.root + 7, t + 0.8, 0.5, fade, mod, null, dr),
      new DroneVoice(this.ctx, this.droneOut, key.root + 12, t + 1.6, 0.28, fade, mod, null, dr),
    ];

    // Fresh choir section per musical section (new vowel colour, new vibrato seeds).
    const oldChoir = this.choir;
    if (oldChoir) {
      oldChoir.releaseAll(t, 3);
      oldChoir.stop(t + 7);
    }
    this.choir = new ChoirSection(this.ctx, this.choirOut, this.choirRng, this.section.vowels[0], t, this.bank.lowPower ? 2 : 3);

    this.chord = null;
    this.nextChordAt = t + (first ? 2.4 : 0.4);
    this.nextHarpAt = first ? t + 5.5 : Math.max(this.nextHarpAt, t + 2.2);
    if (first) this.nextBellAt = t + 9;
    if (this.section.horn) {
      hornSwell(this.ctx, this.hornOut, [key.root + 12, key.root + 19], t + 0.6, { attack: 3.2, hold: 2.5, release: 3.5, level: 0.5 }, r);
    }
    if (!first && r.chance(0.55)) this.peal(t + 0.25);
  }

  // ------------------------------------------------------------ harmony + choir

  private stepChord(t: number): void {
    const s = this.section!;
    const key = s.key;
    const r = this.harmonyRng;
    const prev = this.chord?.degree ?? -1;
    const moves = CHORD_MOVES[key.mode][prev] ?? [[0, 1]];
    const degree = prev < 0 ? 0 : r.weighted(moves);
    const shape = r.weighted<ChordShape>([
      ["triad", 2],
      ["sus2", 1.4],
      ["add9", 1.4],
      ["sus4", 0.7],
      ["open5", 1],
    ]);
    const degrees = chordDegrees(degree, shape);
    const voicing = voiceChord(key, degrees, 52, 76, this.chord?.voicing ?? null);
    this.chord = { degree, degrees, voicing };
    this.trace?.push(`${t.toFixed(1)}   acorde ${degree + 1} ${shape} [${voicing.map(noteName).join(" ")}]`);

    const beat = 60 / this.bpm();
    const bars = r.pick([2, 2, 3, 3, 4]);
    const dur = bars * 4 * beat;
    this.nextChordAt = Math.min(t + dur, s.end);

    const choir = this.choir;
    if (!choir) return;
    choir.releaseAll(t, r.range(2.2, 3.4));
    const breathe = r.chance(0.16);
    if (!s.choir || this.paused || breathe) return;
    if (r.chance(0.5)) choir.bank.setVowel(r.pick(s.vowels), t, r.range(2, 4));
    const attack = r.range(2.2, 4.2);
    const level = (CHOIR_NOTE * (0.72 + 0.4 * this.intensity)) / Math.sqrt(voicing.length / 3);
    for (const m of voicing) {
      const note = choir.sing(m, t + r.range(0, 0.4), level * r.range(0.85, 1.1), attack);
      // Breathe inside the chord: bloom, then ease back.
      note.swell(level * r.range(0.55, 0.75), t + dur * r.range(0.45, 0.65), dur * 0.2);
    }
    // A low voice on the chord root now and then, for depth.
    if (r.chance(0.45)) {
      const low = degreeToMidi(key, degree) + 12 * Math.round((48 - degreeToMidi(key, degree)) / 12);
      choir.sing(clamp(low, 43, 55), t + 0.3, level * 0.8, attack * 1.2);
    }
  }

  // ------------------------------------------------------------ harp

  private chordTones(lo: number, hi: number): number[] {
    const key = this.key;
    const pcs = new Set(this.chordDegrees.map((d) => ((d % 7) + 7) % 7));
    const out: number[] = [];
    for (let d = degreeAtOrAbove(key, lo); degreeToMidi(key, d) <= hi; d++) if (pcs.has(((d % 7) + 7) % 7)) out.push(d);
    return out;
  }

  private rhythm(n: number, I: number): number[] {
    const r = this.harpRng;
    const cells = RHYTHM_CELLS.filter((c) => c.minI <= I + 0.05);
    const out: number[] = [];
    while (out.length < n) out.push(...r.pick(cells).cell);
    out.length = n;
    out[n - 1] = Math.max(out[n - 1], r.pick([1.5, 2, 3]));
    return out;
  }

  private melody(I: number): Note[] {
    const r = this.harpRng;
    const s = this.section!;
    const key = s.key;
    const lo = degreeAtOrAbove(key, s.harpLo + 3);
    const hi = degreeAtOrAbove(key, s.harpHi - 2);
    const tones = this.chordTones(s.harpLo + 5, s.harpHi - 6);
    let steps: number[];
    let rhythm: number[];
    if (this.motif && r.chance(0.5)) {
      // Develop the last motif: transpose, invert, augment or ornament.
      const m = this.motif;
      steps = [...m.steps];
      rhythm = [...m.rhythm];
      const v = r.weighted([["same", 1], ["invert", 1], ["augment", 0.7], ["ornament", 1], ["extend", 1]] as const);
      if (v === "invert") steps = steps.map((x) => -x);
      if (v === "augment") rhythm = rhythm.map((x) => Math.min(3, x * 1.5));
      if (v === "ornament" && steps.length > 2) {
        const at = r.int(1, steps.length - 1);
        steps.splice(at, 0, steps[at - 1] + r.sign());
        rhythm.splice(at, 0, 0.5);
        rhythm[at - 1] = Math.max(0.5, rhythm[at - 1] - 0.5);
      }
      if (v === "extend") {
        const last = steps[steps.length - 1];
        steps.push(last + r.pick([-1, 1, -2]), last + r.pick([-1, 0, -3]));
        rhythm.splice(rhythm.length - 1, 0, 0.5, 1);
      }
    } else {
      const n = r.int(4, 6 + Math.round(3 * I));
      steps = [0];
      const arch = r.chance(0.6);
      for (let i = 1; i < n; i++) {
        const u = i / (n - 1);
        const up = arch ? (u < 0.55 ? 0.65 : 0.3) : 0.4;
        const step = r.weighted([
          [1, 0.34],
          [2, 0.13],
          [3, 0.06],
          [4, 0.05],
          [0, 0.04],
        ]);
        steps.push(steps[i - 1] + (r.chance(up) ? step : -step));
      }
      rhythm = this.rhythm(n, I);
      this.motif = { steps, rhythm };
    }
    // Start on a chord tone so the line grows out of the harmony.
    const start = tones.length ? r.pick(tones) : lo + 4;
    const notes: Note[] = [];
    const n = steps.length;
    for (let i = 0; i < n; i++) {
      let deg = start + steps[i];
      while (deg > hi) deg -= 7;
      while (deg < lo) deg += 7;
      const u = n > 1 ? i / (n - 1) : 0;
      notes.push({ deg, dur: rhythm[i] ?? 1, vel: 0.5 + 0.3 * Math.sin(Math.PI * u) + r.range(-0.06, 0.06) });
    }
    // Land on a chord tone.
    const last = notes[n - 1];
    if (tones.length) last.deg = tones.reduce((b, d) => (Math.abs(d - last.deg) < Math.abs(b - last.deg) ? d : b), tones[0]);
    return notes;
  }

  private arpeggio(I: number): Note[] {
    const r = this.harpRng;
    const s = this.section!;
    const tones = this.chordTones(s.harpLo - 7, s.harpHi);
    if (tones.length < 3) return this.melody(I);
    const count = r.int(5, Math.min(tones.length, 8 + Math.round(4 * I)));
    const startIdx = r.int(0, Math.max(0, tones.length - count));
    const up = tones.slice(startIdx, startIdx + count);
    const seq = r.chance(0.5) ? [...up, ...up.slice(0, -1).reverse().slice(0, r.int(1, up.length - 1))] : up;
    const unit = I > 0.55 && r.chance(0.5) ? 1 / 3 : 0.5;
    return seq.map((deg, i) => {
      const u = seq.length > 1 ? i / (seq.length - 1) : 0;
      const isLast = i === seq.length - 1;
      return { deg, dur: isLast ? 2 : unit, vel: 0.38 + 0.32 * Math.sin(Math.PI * u) + r.range(-0.05, 0.05) };
    });
  }

  private ostinato(I: number): Note[] {
    const r = this.harpRng;
    const s = this.section!;
    const tones = this.chordTones(s.harpLo, s.harpLo + 16);
    if (tones.length < 3) return this.melody(I);
    const base = r.int(0, tones.length - 3);
    const cell = r.pick([
      [tones[base], tones[base + 2], tones[base + 1]],
      [tones[base], tones[base + 1], tones[base + 2], tones[base + 1]],
      [tones[base + 2], tones[base], tones[base + 1]],
    ]);
    const reps = r.int(2, 4);
    const unit = I > 0.75 ? 0.25 : 0.5;
    const notes: Note[] = [];
    for (let k = 0; k < reps; k++) {
      cell.forEach((deg, i) => {
        const lift = k === reps - 1 && i === cell.length - 1 ? r.pick([1, 2, 0]) : 0;
        notes.push({ deg: deg + lift, dur: unit, vel: (i === 0 ? 0.58 : 0.42) + r.range(-0.05, 0.05) });
      });
    }
    notes[notes.length - 1].dur = 2;
    return notes;
  }

  private strum(): Note[] {
    const r = this.harpRng;
    const s = this.section!;
    const tones = this.chordTones(s.harpLo - 5, s.harpHi - 4);
    if (tones.length < 3) return this.melody(0.3);
    const count = Math.min(tones.length, r.int(4, 6));
    const from = r.int(0, tones.length - count);
    const roll = tones.slice(from, from + count);
    const spacing = r.range(0.06, 0.11);
    const notes: Note[] = roll.map((deg, i) => ({ deg, dur: spacing, vel: 0.36 + i * 0.05 }));
    notes[notes.length - 1].dur = 1;
    const top = roll[roll.length - 1];
    notes.push({ deg: top + r.pick([1, -1, 2]), dur: 1, vel: 0.5 });
    notes.push({ deg: top, dur: 2, vel: 0.45 });
    return notes;
  }

  private phrase(t: number): number {
    const s = this.section!;
    const r = this.harpRng;
    if (!this.bank.harp.length) return t + 1;
    if (t > s.end - 2) return s.end + r.range(2, 4);
    const I = this.intensity;
    const grid = this.drumAmount() > 0.05;
    const beat = 60 / this.bpm();
    // With the drum pulse running, phrases lock to the beat grid; otherwise they float (rubato).
    let start = t;
    if (grid) {
      const b = 60 / this.barBpm;
      start = this.barStart + Math.ceil((t - this.barStart) / b - 1e-6) * b;
    }
    const type = r.weighted([
      ["arp", 0.28 + 0.1 * I],
      ["melody", 0.45],
      ["ostinato", 0.04 + 0.32 * I],
      ["strum", 0.14],
    ] as const);
    const notes = type === "arp" ? this.arpeggio(I) : type === "ostinato" ? this.ostinato(I) : type === "strum" ? this.strum() : this.melody(I);
    this.trace?.push(`${start.toFixed(1)}     harpa ${type} (${notes.length}) ${notes.map((n) => n.deg).join(",")}`);
    const key = s.key;
    let time = start;
    const total = notes.length;
    const counter = I > 0.6 && type !== "strum" && r.chance(0.35 + I * 0.4);
    for (let i = 0; i < total; i++) {
      const n = notes[i];
      const u = total > 1 ? i / (total - 1) : 0;
      const rubato = grid ? 1 : 1 + 0.12 * Math.cos(2 * Math.PI * u);
      const when = time + (grid ? r.range(-0.004, 0.004) : r.range(-0.012, 0.012));
      if (when > s.end - 0.4) break;
      const midi = degreeToMidi(key, n.deg);
      this.harpNote(midi, when, n.vel);
      if (counter && i % 2 === 1) this.harpNote(degreeToMidi(key, n.deg + 7), when + beat * 0.5, n.vel * 0.45);
      time += n.dur * beat * rubato;
    }
    const restBeats = (lerp(7, 1.5, I) * r.range(0.6, 1.5) * (this.paused ? 2.2 : 1) * lerp(1.35, 1, this.zoomT)) / s.density;
    return time + restBeats * beat;
  }

  private harpNote(midi: number, when: number, vel: number): void {
    const h = this.bank.harpFor(clamp(midi, 40, 98));
    if (!h) return;
    const reg = clamp01((midi - 48) / 40);
    const gain = clamp(vel, 0.05, 1) * lerp(1.05, 0.72, reg);
    const pan = lerp(-0.35, 0.4, reg) + this.harpRng.range(-0.1, 0.1);
    playBuffer(this.ctx, h.buffer, this.harpOut, when, { rate: h.rate, gain, pan });
  }

  // ------------------------------------------------------------ chimes, peals

  private bells(t: number): number {
    const r = this.bellRng;
    const s = this.section!;
    const chime = this.bank.chime;
    if (chime && this.chord && t < s.end - 2) {
      const tones = this.chordTones(84, 98);
      const count = r.weighted([
        [1, 3],
        [2, 2],
        [3, 1],
      ]);
      let when = t;
      for (let k = 0; k < count && tones.length; k++) {
        const midi = degreeToMidi(s.key, r.pick(tones));
        playBuffer(this.ctx, chime.buffer, this.bellOut, when, {
          rate: Math.pow(2, (midi - chime.midi) / 12),
          gain: 0.4 * r.range(0.55, 1),
          pan: r.range(-0.75, 0.75),
        });
        when += r.range(0.3, 0.9);
      }
    }
    return t + r.range(9, 28) / (0.7 + 0.6 * this.intensity);
  }

  /** A soft carillon peal marking a new section. */
  private peal(t: number): void {
    const car = this.bank.carillon;
    if (!car) return;
    const r = this.bellRng;
    const key = this.section!.key;
    const top = degreeAtOrAbove(key, 74);
    const seq = r.pick([
      [7, 4, 2, 0],
      [4, 2, 0],
      [0, 2, 4, 7],
      [7, 6, 4, 0],
    ]);
    seq.forEach((d, i) => {
      const midi = degreeToMidi(key, top + d - 7);
      playBuffer(this.ctx, car.buffer, this.bellOut, t + i * r.range(0.42, 0.55), {
        rate: Math.pow(2, (midi - car.midi) / 12),
        gain: 0.3 * (1 - i * 0.08),
        pan: r.range(-0.4, 0.4),
      });
    });
  }

  // ------------------------------------------------------------ frame drum

  private drumAmount(): number {
    if (this.paused) return 0;
    // M2a: at war the frame drums never fall silent; in a battle they play full.
    return Math.max(smoothstep(0.45, 0.95, this.intensity), 0.85 * smoothstep(0.05, 0.8, this.war), this.battle);
  }

  private drumBar(t: number): number {
    this.barBpm = this.bpm();
    this.barStart = t;
    const beat = 60 / this.barBpm;
    const amt = this.drumAmount();
    const drums = this.bank.drums;
    if (amt > 0.03 && drums.dum.length && drums.tek.length) {
      const r = this.drumRng;
      const phrasePos = this.barIndex % 4;
      // [eighth-note slot, kind, velocity]
      const basic: [number, "dum" | "tek", number][] = [
        [0, "dum", 1],
        [3, "tek", 0.45],
        [4, "dum", 0.6],
        [6, "tek", 0.4],
      ];
      const busy: [number, "dum" | "tek", number][] = [
        [0, "dum", 1],
        [2, "tek", 0.35],
        [3, "tek", 0.5],
        [4, "dum", 0.65],
        [6, "tek", 0.45],
        [7, "tek", 0.3],
      ];
      let pattern = this.intensity > 0.8 || this.battle > 0.5 ? busy : basic;
      if (phrasePos === 3 && this.intensity > 0.7) {
        pattern = [...pattern, [5, "tek", 0.35], [6.5, "tek", 0.4], [7, "dum", 0.5], [7.5, "tek", 0.45]];
      }
      for (const [slot, kind, vel] of pattern) {
        if (vel < 0.4 && r.chance(0.25)) continue;
        const buf = r.pick(drums[kind]);
        playBuffer(this.ctx, buf, this.drumOut, t + slot * beat * 0.5 + r.range(-0.006, 0.006), {
          gain: vel * amt * r.range(0.85, 1.1),
          rate: r.range(0.98, 1.02),
          pan: kind === "tek" ? 0.15 : -0.05,
        });
      }
    }
    this.barIndex++;
    return t + 4 * beat;
  }
}
