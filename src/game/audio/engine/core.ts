/**
 * AudioCore: the whole sound world for one BaseAudioContext (a live AudioContext in the game, an
 * OfflineAudioContext in the lab's measurements). Time is always the context's clock.
 */
import type { SfxName } from "../../core/types";
import { Ambience } from "./ambience";
import { LacunaDrone } from "./lacuna";
import { WarBed } from "./warbed";
import { SILENCE_SWEEP_S } from "./moments";
import type { InstrumentBank } from "./bank";
import { Mixer } from "./mixer";
import { Music, type MusicDebug } from "./music";
import { Rng } from "./rng";
import { Sfx, type ExtraSfxName, type SfxOpts } from "./sfx";
import type { AudioScene, AudioVolumes } from "./types";

export interface CoreOptions {
  seed: number;
}

export class AudioCore {
  readonly mixer: Mixer;
  readonly music: Music;
  readonly ambience: Ambience;
  readonly sfx: Sfx;
  readonly lacuna: LacunaDrone;
  readonly warBed: WarBed;
  private paused = false;
  /** Year 0 reached: the world's music and ambience are drained and stay silent. */
  private silenced = false;
  private worldAt = Infinity;
  private worldStarted = false;
  private disposed = false;

  constructor(
    readonly ctx: BaseAudioContext,
    readonly bank: InstrumentBank,
    opts: CoreOptions,
  ) {
    const rng = new Rng(opts.seed);
    this.mixer = new Mixer(ctx, bank.impulseFor(ctx.sampleRate));
    this.music = new Music(ctx, this.mixer, bank, rng.fork());
    this.ambience = new Ambience(ctx, this.mixer, bank, rng.fork());
    this.sfx = new Sfx(ctx, this.mixer, bank, this.music, rng.fork());
    this.lacuna = new LacunaDrone(ctx, this.mixer, bank, rng.fork(), () => this.music.key.root);
    this.warBed = new WarBed(ctx, this.mixer, bank, rng.fork(), () => this.music.key);
  }

  /** Music and ambience enter at `t` (may be postponed until they actually start). */
  startWorld(t: number): void {
    if (this.worldStarted) return;
    this.worldAt = t;
    this.music.start(t);
    this.ambience.start(t);
  }

  setScene(scene: AudioScene): void {
    if (this.disposed) return;
    const t = this.ctx.currentTime;
    this.setPaused(scene.paused, t);
    this.music.setScene(scene, t);
    this.ambience.setScene(scene, t);
    this.lacuna.setScene(scene, t);
    this.warBed.setScene(scene, t);
  }

  setVolumes(v: AudioVolumes, muted: boolean, snap = false): void {
    this.mixer.setVolumes(v, muted, this.ctx.currentTime, snap);
  }

  setPaused(paused: boolean, t = this.ctx.currentTime): void {
    if (paused === this.paused) return;
    this.paused = paused;
    this.mixer.setPaused(paused, t);
    this.music.setPaused(paused, t);
  }

  play(name: SfxName, opts: SfxOpts = {}, at?: number): boolean {
    if (this.disposed) return false;
    const t = (at ?? this.ctx.currentTime) + 0.005;
    if (name === "pause" || name === "seal") this.setPaused(true, t);
    if (name === "resume") this.setPaused(false, t);
    if (name === "awaken" && !this.worldStarted && !this.music.isStarted()) {
      // Let the awakening bloom first; the score enters out of its tail.
      this.startWorld(Math.max(this.worldAt, t + 2.4));
    }
    const played = this.sfx.play(name, t, opts);
    if (!played) return false;
    if (name === "lacuna") this.lacuna.bloom(t);
    if (name === "silence" && !this.silenced) {
      // The Silêncio: the score and the world drain away under the choir over the sweep.
      this.silenced = true;
      this.mixer.setWorldFade(0, t, SILENCE_SWEEP_S / 4.5);
    }
    return true;
  }

  playExtra(name: ExtraSfxName, at?: number): void {
    if (this.disposed) return;
    this.sfx.playExtra(name, (at ?? this.ctx.currentTime) + 0.005);
  }

  /** Schedule everything due before `horizon` (audio-clock seconds). */
  pump(horizon: number): void {
    if (this.disposed) return;
    if (!this.worldStarted && horizon >= this.worldAt) this.worldStarted = true;
    this.music.pump(horizon);
    this.ambience.pump(horizon);
    this.warBed.pump(horizon);
  }

  debug(): MusicDebug & { paused: boolean } {
    return { ...this.music.debug(), paused: this.paused };
  }

  /** Dev readout: bus levels (dBFS) and the war bed. */
  levels(): { buses: ReturnType<Mixer["meter"]>; warBed: ReturnType<WarBed["debug"]> } {
    return { buses: this.mixer.meter(), warBed: this.warBed.debug() };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.music.dispose();
    this.ambience.dispose();
    this.lacuna.dispose();
    this.warBed.dispose();
    // Let releases ring for a moment before tearing the graph down.
    if (this.ctx instanceof AudioContext) setTimeout(() => this.mixer.dispose(), 300);
    else this.mixer.dispose();
  }
}
