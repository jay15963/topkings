// STUB — replaced by the audio module. Keep the public API.
import type { SfxName, ZoomBand } from "../core/types";

export interface AudioScene {
  paused: boolean;
  speed: number;
  band: ZoomBand;
  /** Visible map width in km. */
  widthKm: number;
  seaFraction: number;
  nightFraction: number;
  mountainFraction: number;
}

export interface AudioVolumes {
  master: number;
  music: number;
  sfx: number;
  ambience: number;
}

export class AudioEngine {
  volumes: AudioVolumes = { master: 0.8, music: 0.7, sfx: 0.8, ambience: 0.7 };
  muted = false;

  /** Must be called from a user gesture (click/tap). */
  async unlock(): Promise<void> {}
  play(_name: SfxName, _opts?: { speed?: number }): void {}
  /** Called ~10x per second with the current scene. */
  setScene(_scene: AudioScene): void {}
  setVolumes(v: Partial<AudioVolumes>): void {
    this.volumes = { ...this.volumes, ...v };
  }
  setMuted(m: boolean): void {
    this.muted = m;
  }
  suspend(): void {}
  resume(): void {}
  dispose(): void {}
}
