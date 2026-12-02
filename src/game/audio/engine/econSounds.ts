/**
 * M4 "O Mercado" one-shots (ui-econ): the ledger opening (heavy book + paper + a warm chord), coins
 * (a purse of tuned metal clinks), a building finished (hammer taps + little bell), a treaty sealed
 * (wax stamp + two bells a fifth apart), famine (low hollow drone + a falling choir breath), a trade
 * letter arriving (paper unfold + a rising two-note horn-like harp call) and a detail folio opening
 * (a light page flick + one soft harp note).
 * Procedural, in the score's key, on the shared Sfx sub-mixes.
 */
import type { InstrumentBank } from "./bank";
import type { Rng } from "./rng";
import type { Sfx } from "./sfx";
import { degreeAtOrAbove, degreeToMidi, type Key } from "./theory";
import { ChoirSection, playBuffer } from "./voices";
import { kBiquad } from "./nodes";

export type EconSfxName = "ledger" | "coins" | "buildDone" | "treatySeal" | "famine" | "letter" | "folio";
export const ECON_SFX: readonly EconSfxName[] = ["ledger", "coins", "buildDone", "treatySeal", "famine", "letter", "folio"];
export const ECON_MIN_GAP: Record<EconSfxName, number> = { ledger: 0.4, coins: 2.5, buildDone: 1.5, treatySeal: 2, famine: 8, letter: 3, folio: 0.15 };

export class EconSounds {
  constructor(
    private readonly ctx: BaseAudioContext,
    private readonly kit: Sfx,
    private readonly bank: InstrumentBank,
    private readonly rng: Rng,
  ) {}

  play(name: EconSfxName, t: number, key: Key): void {
    this[name](t, key, 1);
  }

  /** One metallic clink: two inharmonic partials with a fast decay. */
  private clink(t: number, f: number, g: number, pan: number): void {
    const ctx = this.ctx;
    const out = ctx.createGain();
    out.gain.setValueAtTime(0.0001, t);
    out.gain.exponentialRampToValueAtTime(g, t + 0.003);
    out.gain.exponentialRampToValueAtTime(0.0001, t + 0.28);
    const p = ctx.createStereoPanner();
    p.pan.value = pan;
    out.connect(p).connect(this.kit.room);
    const oscs = [1, 2.76, 5.4].map((m, i) => {
      const o = ctx.createOscillator();
      o.type = "sine";
      o.frequency.value = f * m;
      const og = ctx.createGain();
      og.gain.value = [1, 0.5, 0.22][i];
      o.connect(og).connect(out);
      o.start(t);
      o.stop(t + 0.32);
      return [o, og] as const;
    });
    oscs[0][0].onended = () => {
      for (const [o, og] of oscs) {
        o.disconnect();
        og.disconnect();
      }
      out.disconnect();
      p.disconnect();
    };
  }

  /** A short noise thud (book cover, hammer). */
  private thud(t: number, freq: number, g: number, dur: number, dest: AudioNode): void {
    const noise = this.bank.noise;
    if (!noise) return;
    const ctx = this.ctx;
    const src = ctx.createBufferSource();
    src.buffer = noise.brown;
    const lp = kBiquad(ctx);
    lp.type = "lowpass";
    lp.frequency.value = freq;
    const env = ctx.createGain();
    env.gain.setValueAtTime(g, t);
    env.gain.setTargetAtTime(0, t + 0.01, dur);
    src.connect(lp).connect(env).connect(dest);
    src.start(t, this.rng.range(0, 2), dur * 6);
    src.onended = () => {
      for (const n of [src, lp, env]) n.disconnect();
    };
  }

  ledger(t: number, key: Key, g: number): void {
    const k = this.kit;
    this.thud(t, 260, 0.5 * g, 0.05, k.room);
    k.paper(this.bank.paper.unfold, t + 0.06, 0.5 * g, -0.2, 1, k.dry);
    k.paper(this.bank.paper.rustle, t + 0.22, 0.25 * g, 0.3, 1.1, k.dry);
    const base = degreeAtOrAbove(key, 60);
    [0, 2, 4].forEach((d, i) => k.harp(degreeToMidi(key, base + d), t + 0.12 + i * 0.07, 0.12 * g, -0.3 + i * 0.3, k.hall));
  }

  coins(t: number, key: Key, g: number): void {
    const n = 5 + Math.floor(this.rng.range(0, 4));
    const root = 440 * Math.pow(2, (degreeToMidi(key, degreeAtOrAbove(key, 84)) - 69) / 12);
    for (let i = 0; i < n; i++) {
      const dt = i * 0.055 + this.rng.range(0, 0.03) + (i > n / 2 ? 0.04 : 0);
      this.clink(t + dt, root * this.rng.range(0.92, 1.35), (0.07 - i * 0.005) * g, this.rng.range(-0.5, 0.5));
    }
    this.kit.chime(degreeToMidi(key, degreeAtOrAbove(key, 88)), t + n * 0.06, 0.05 * g, 0.3, this.kit.hall);
  }

  buildDone(t: number, key: Key, g: number): void {
    const k = this.kit;
    [0, 0.21, 0.42].forEach((d, i) => {
      this.thud(t + d, 1800, (0.35 - i * 0.05) * g, 0.02, k.room);
      this.clink(t + d, 1250 + i * 40, 0.05 * g, -0.2);
    });
    const top = degreeAtOrAbove(key, 72);
    k.bell(degreeToMidi(key, top), t + 0.7, 0.16 * g, 0.2, k.hall);
    k.bell(degreeToMidi(key, top + 4), t + 0.86, 0.12 * g, 0.4, k.hall);
  }

  treatySeal(t: number, key: Key, g: number): void {
    const k = this.kit;
    const seal = this.bank.paper.seal;
    if (seal.length) playBuffer(this.ctx, this.rng.pick(seal), k.room, t, { gain: 0.9 * g, rate: this.rng.range(0.95, 1.02) });
    const b = degreeAtOrAbove(key, 60);
    k.bell(degreeToMidi(key, b), t + 0.12, 0.16 * g, -0.35, k.hall);
    k.bell(degreeToMidi(key, b + 4), t + 0.34, 0.14 * g, 0.35, k.hall);
    this.coins(t + 0.5, key, 0.6 * g);
  }

  famine(t: number, key: Key, g: number): void {
    const k = this.kit;
    k.gong(key, t, 0.2 * g, k.hall, -1);
    const choir = new ChoirSection(this.ctx, k.hall, this.rng, "u", t);
    const notes = [key.root, key.root + 3, key.root + 7];
    notes.forEach((m, i) => choir.sing(m + 12, t + 0.1 + i * 0.12, 0.045 * g, 1.2));
    choir.releaseAll(t + 2.2, 1.4);
    choir.stop(t + 5);
    k.airSwell(t + 0.3, 1.8, 900, 220, 0.05 * g, k.hall);
  }

  /** An AI trade letter arrives: the envelope unfolds and a short rising call asks for an answer. */
  letter(t: number, key: Key, g: number): void {
    const k = this.kit;
    k.paper(this.bank.paper.unfold, t, 0.45 * g, 0.25, 1.05, k.dry);
    const b = degreeAtOrAbove(key, 67);
    k.harp(degreeToMidi(key, b), t + 0.18, 0.13 * g, -0.2, k.hall);
    k.harp(degreeToMidi(key, b + 2), t + 0.34, 0.12 * g, 0.1, k.hall);
    k.chime(degreeToMidi(key, b + 4), t + 0.52, 0.06 * g, 0.3, k.hall);
  }

  /** A detail window (good, building, Feira) opens: a light page flick and one soft harp note. */
  folio(t: number, key: Key, g: number): void {
    const k = this.kit;
    k.paper(this.bank.paper.rustle, t, 0.22 * g, this.rng.range(-0.3, 0.3), this.rng.range(1.15, 1.3), k.dry);
    k.harp(degreeToMidi(key, degreeAtOrAbove(key, 72) + Math.floor(this.rng.range(0, 3)) * 2), t + 0.05, 0.07 * g, 0.15, k.hall);
  }
}
