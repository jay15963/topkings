/**
 * AudioCore: the whole sound world for one BaseAudioContext (a live AudioContext in the game, an
 * OfflineAudioContext in the lab's measurements). Time is always the context's clock.
 */
import type { SfxName } from "../../core/types";
import { Ambience } from "./ambience";
import type { InstrumentBank } from "./bank";
import { Mixer } from "./mixer";
import { Music, type MusicDebug } from "./music";
import { Rng } from "./rng";
import { Sfx } from "./sfx";
import type { AudioScene, AudioVolumes } from "./types";

export interface CoreOptions {
  seed: number;
}

export class AudioCore {
  readonly mixer: Mixer;
  readonly music: Music;
  readonly ambience: Ambience;
  readonly sfx: Sfx;
  private paused = false;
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

  play(name: SfxName, opts: { speed?: number } = {}, at?: number): void {
    if (this.disposed) return;
    const t = (at ?? this.ctx.currentTime) + 0.005;
    if (name === "pause" || name === "seal") this.setPaused(true, t);
    if (name === "resume") this.setPaused(false, t);
    if (name === "awaken" && !this.worldStarted && !this.music.isStarted()) {
      // Let the awakening bloom first; the score enters out of its tail.
      this.startWorld(Math.max(this.worldAt, t + 2.4));
    }
    this.sfx.play(name, t, opts);
  }

  /** Schedule everything due before `horizon` (audio-clock seconds). */
  pump(horizon: number): void {
    if (this.disposed) return;
    if (!this.worldStarted && horizon >= this.worldAt) this.worldStarted = true;
    this.music.pump(horizon);
    this.ambience.pump(horizon);
  }

  debug(): MusicDebug & { paused: boolean } {
    return { ...this.music.debug(), paused: this.paused };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.music.dispose();
    this.ambience.dispose();
    // Let releases ring for a moment before tearing the graph down.
    if (this.ctx instanceof AudioContext) setTimeout(() => this.mixer.dispose(), 300);
    else this.mixer.dispose();
  }
}
