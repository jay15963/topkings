/** Modal music theory for the Era do Lume score. Pitches are MIDI numbers; degrees index the 7-note mode. */

export type ModeName = "dorian" | "phrygianDominant" | "mixolydian";

export const MODES: Record<ModeName, readonly number[]> = {
  dorian: [0, 2, 3, 5, 7, 9, 10],
  phrygianDominant: [0, 1, 4, 5, 7, 8, 10],
  mixolydian: [0, 2, 4, 5, 7, 9, 10],
};

export const MODE_LABEL: Record<ModeName, string> = {
  dorian: "dórico",
  phrygianDominant: "frígio dominante",
  mixolydian: "mixolídio",
};

const NOTE_NAMES = ["Dó", "Dó♯", "Ré", "Mi♭", "Mi", "Fá", "Fá♯", "Sol", "Lá♭", "Lá", "Si♭", "Si"];

export interface Key {
  /** MIDI number of the tonic in the drone register (≈ 36..45). */
  root: number;
  mode: ModeName;
}

export function mtof(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

export function noteName(midi: number): string {
  return NOTE_NAMES[((Math.round(midi) % 12) + 12) % 12];
}

function mod(n: number, m: number): number {
  return ((n % m) + m) % m;
}

/** MIDI pitch of a scale degree (any integer; 7 = one octave above the tonic). */
export function degreeToMidi(key: Key, degree: number): number {
  const steps = MODES[key.mode];
  return key.root + 12 * Math.floor(degree / 7) + steps[mod(degree, 7)];
}

/** Lowest degree whose pitch is >= midi. */
export function degreeAtOrAbove(key: Key, midi: number): number {
  let d = Math.floor(((midi - key.root) / 12) * 7) - 2;
  while (degreeToMidi(key, d) < midi) d++;
  return d;
}

/** Degrees (relative to tonic) for a chord built on `base`, in one of a few open modal shapes. */
export type ChordShape = "triad" | "sus2" | "sus4" | "add9" | "open5";

export function chordDegrees(base: number, shape: ChordShape): number[] {
  switch (shape) {
    case "triad":
      return [base, base + 2, base + 4];
    case "sus2":
      return [base, base + 1, base + 4];
    case "sus4":
      return [base, base + 3, base + 4];
    case "add9":
      return [base, base + 2, base + 4, base + 8];
    case "open5":
      return [base, base + 4, base + 7];
  }
}

/** Chord roots (degrees) and Markov weights per mode: modal colour comes from these moves. */
export const CHORD_MOVES: Record<ModeName, Record<number, readonly (readonly [number, number])[]>> = {
  // i – IV – VII – v – III – i
  dorian: {
    0: [[3, 4], [6, 3], [4, 2], [2, 1.5], [1, 1]],
    1: [[0, 3], [4, 2], [6, 1]],
    2: [[3, 3], [6, 2], [0, 2]],
    3: [[0, 5], [6, 2], [4, 1]],
    4: [[0, 4], [3, 2], [2, 1]],
    6: [[0, 5], [3, 2], [2, 1]],
  },
  // I – bII – iv – bvii – bVI – I
  phrygianDominant: {
    0: [[1, 4], [3, 3], [6, 2], [5, 1.5]],
    1: [[0, 6], [3, 1]],
    3: [[0, 3], [1, 2], [6, 2]],
    5: [[1, 3], [0, 2]],
    6: [[0, 4], [1, 2]],
  },
  // I – bVII – IV – I – v – ii
  mixolydian: {
    0: [[6, 4], [3, 3], [4, 1.5], [1, 1]],
    1: [[0, 2], [6, 2], [4, 1]],
    3: [[0, 4], [6, 2], [1, 1]],
    4: [[0, 3], [3, 2], [6, 1]],
    6: [[3, 3], [0, 4], [4, 1]],
  },
};

/** Pick voicing octaves for chord degrees close to the previous voicing (smooth voice leading). */
export function voiceChord(key: Key, degrees: number[], lo: number, hi: number, previous: number[] | null): number[] {
  const center = previous && previous.length ? previous.reduce((a, b) => a + b, 0) / previous.length : (lo + hi) / 2;
  const out: number[] = [];
  for (const d of degrees) {
    let best = 0;
    let bestDist = Infinity;
    for (let oct = -3; oct <= 4; oct++) {
      const m = degreeToMidi(key, d + oct * 7);
      if (m < lo || m > hi) continue;
      const dist = Math.abs(m - center) + (out.includes(m) ? 24 : 0);
      if (dist < bestDist) {
        bestDist = dist;
        best = m;
      }
    }
    if (bestDist < Infinity) out.push(best);
  }
  return out.sort((a, b) => a - b);
}
