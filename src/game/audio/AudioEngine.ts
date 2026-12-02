/**
 * AudioEngine — procedural Web Audio for TopKings (Era do Lume).
 *
 * Public API (contract with GameRoot / HUD): unlock(), play(name, {speed, amount}), setScene(AudioScene),
 * setVolumes, setMuted, suspend, resume, dispose; fields `volumes`, `muted`.
 *
 * Everything is synthesised: instruments are rendered into AudioBuffers in a Web Worker while the
 * title screen loads (no AudioContext needed for that), the AudioContext is created on the first user
 * gesture, and a
 * lookahead timer schedules the generative score and ambience on the audio clock. All calls are safe
 * no-ops before unlock and after dispose.
 */
import type { SfxName } from "../core/types";
import { InstrumentBank } from "./engine/bank";
import { AudioCore } from "./engine/core";
import type { ExtraSfxName } from "./engine/sfx";
import type { MusicDebug } from "./engine/music";
import { DEFAULT_VOLUMES, clamp01, type AudioScene, type AudioVolumes } from "./engine/types";

export type { AudioScene, AudioVolumes } from "./engine/types";
export type { ExtraSfxName } from "./engine/sfx";
import { isExtraSfx } from "./engine/sfx";

const STORAGE_KEY = "topkings.audio.v1";
/** Most devices run at 48 kHz; buffers at another rate are resampled by the browser on playback. */
const PREFERRED_RATE = 48000;
const LOOKAHEAD = 0.6;
const TICK_MS = 50;

type SuspendReason = "hidden" | "muted";

let sharedBank: InstrumentBank | null = null;

function isLowPower(): boolean {
  if (typeof navigator === "undefined") return false;
  const cores = navigator.hardwareConcurrency ?? 8;
  const mem = (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 8;
  return cores <= 4 || mem <= 3;
}

/** One bank per page, started as early as possible and shared by every engine instance. */
function getBank(): InstrumentBank | null {
  if (typeof window === "undefined" || typeof AudioBuffer === "undefined") return null;
  if (!sharedBank) sharedBank = InstrumentBank.create(PREFERRED_RATE, { lowPower: isLowPower(), mode: "worker" });
  return sharedBank;
}

export interface AudioEngineOptions {
  /** Seed for the generative score (default: a fresh one per session). */
  seed?: number;
  /** Persist volumes/mute in localStorage (default true). */
  persist?: boolean;
}

/** One sfx request as the engine saw it (dev trigger log). */
export interface SfxTrigger {
  /** performance.now() of the request. */
  at: number;
  name: string;
  /** "played" · "gap" (rate-limited by its MIN_GAP) · "locked" (no AudioContext yet) · "muted" · "suspended" · "error". */
  result: "played" | "gap" | "locked" | "muted" | "suspended" | "error";
}

const TRIGGER_LOG = 200;

export class AudioEngine {
  volumes: AudioVolumes = { ...DEFAULT_VOLUMES };
  muted = false;
  /**
   * Dev: every sfx request with what became of it (ring of the last TRIGGER_LOG). Read it from
   * `window.__topkingsAudio.triggers` (dev builds only) to check that the game's moments are voiced.
   */
  readonly triggers: SfxTrigger[] = [];

  private ctx: AudioContext | null = null;
  private core: AudioCore | null = null;
  private unlocking: Promise<void> | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private scene: AudioScene | null = null;
  private reasons = new Set<SuspendReason>();
  private muteTimer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;
  private readonly seed: number;
  private readonly persist: boolean;
  private onGesture = () => this.recover();

  constructor(opts: AudioEngineOptions = {}) {
    this.seed = (opts.seed ?? Math.floor(Math.random() * 4294967296)) >>> 0;
    this.persist = opts.persist ?? true;
    this.load();
    this.claimDevHandle();
    // Start synthesising instruments (in a worker) while the title screen loads.
    if (typeof window !== "undefined") {
      const kick = () => void getBank();
      if (typeof requestIdleCallback !== "undefined") requestIdleCallback(kick, { timeout: 1500 });
      else setTimeout(kick, 300);
    }
  }

  /** Must be called from a user gesture (click/tap). Safe to call repeatedly. */
  async unlock(): Promise<void> {
    if (this.disposed || typeof window === "undefined") return;
    if (this.ctx) {
      // Already created: a later gesture may be needed to resume after an interruption (iOS).
      this.recover();
      return this.unlocking ?? undefined;
    }
    const Ctor: typeof AudioContext | undefined =
      window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return;
    let ctx: AudioContext;
    try {
      // Low-power devices trade a few ms of latency for fewer audio-thread wakeups.
      ctx = new Ctor({ latencyHint: isLowPower() ? "balanced" : "interactive" });
    } catch {
      return;
    }
    this.ctx = ctx;
    // Inside the gesture: resume and push one silent frame (iOS needs a sound started in-gesture).
    const resumed = ctx.resume().catch(() => {});
    try {
      const silent = ctx.createBuffer(1, 1, ctx.sampleRate);
      const s = ctx.createBufferSource();
      s.buffer = silent;
      s.connect(ctx.destination);
      s.start(0);
    } catch {
      /* ignore */
    }
    window.addEventListener("pointerdown", this.onGesture, { passive: true });
    window.addEventListener("keydown", this.onGesture);

    this.unlocking = (async () => {
      const bank = getBank();
      if (!bank) return;
      bank.hurry();
      await bank.ready();
      // Make sure the clock is running before the first sound (awaken) is scheduled.
      await Promise.race([resumed, new Promise((r) => setTimeout(r, 400))]);
      if (this.disposed || !this.ctx) return;
      const core = new AudioCore(ctx, bank, { seed: this.seed });
      core.setVolumes(this.volumes, this.muted, true);
      if (this.scene) core.setScene(this.scene);
      core.startWorld(ctx.currentTime + 0.9);
      this.core = core;
      if (this.muted) this.scheduleMuteSuspend();
      this.applySuspension();
    })();
    return this.unlocking;
  }

  /** Arrival one-shots (GDD §4 "Povos que chegam"); not in the shared SfxName union yet. */
  playExtra(name: ExtraSfxName): void {
    const gate = this.gate();
    if (gate) return this.log(name, gate);
    try {
      this.core!.playExtra(name);
      this.log(name, "played");
    } catch (e) {
      this.log(name, "error");
      if (process.env.NODE_ENV !== "production") console.warn("[audio] playExtra failed", name, e);
    }
  }

  play(name: SfxName, opts?: { speed?: number; amount?: number }): void {
    this.claimDevHandle();
    // M3 one-shots ride the same bus "sfx" channel (see src/ui/hud/crown/m3/m3Sfx.ts).
    if (isExtraSfx(name)) return this.playExtra(name);
    const gate = this.gate();
    if (gate) return this.log(name, gate);
    try {
      this.log(name, this.core!.play(name, opts ?? {}) ? "played" : "gap");
    } catch (e) {
      this.log(name, "error");
      if (process.env.NODE_ENV !== "production") console.warn("[audio] play failed", name, e);
    }
  }

  /** Why a one-shot cannot sound right now (null = it can). */
  private gate(): SfxTrigger["result"] | null {
    if (!this.core || !this.ctx) return "locked";
    if (this.muted) return "muted";
    if (this.reasons.size > 0) return "suspended";
    return null;
  }

  private log(name: string, result: SfxTrigger["result"]): void {
    const t = this.triggers;
    t.push({ at: typeof performance !== "undefined" ? performance.now() : 0, name, result });
    if (t.length > TRIGGER_LOG) t.splice(0, t.length - TRIGGER_LOG);
  }

  /**
   * Dev readout for live checks: context state, bus levels (RMS dBFS after each fader, and the master),
   * the war bed, and how the last sfx requests fared. Null before the first gesture unlocks audio.
   */
  levels(): {
    state: string;
    buses: Record<"music" | "ambience" | "sfx" | "master", number>;
    warBed: { war: number; battle: number; drone: number; rumble: number };
  } | null {
    if (!this.core || !this.ctx) return null;
    return { state: this.ctx.state, ...this.core.levels() };
  }

  /**
   * Dev handle for live checks (trigger log, bus meters): window.__topkingsAudio, never in production.
   * Claimed again by the engine the game actually drives (StrictMode may construct a spare one).
   */
  private claimDevHandle(): void {
    if (typeof window === "undefined" || process.env.NODE_ENV === "production" || this.disposed) return;
    const w = window as unknown as { __topkingsAudio?: AudioEngine };
    if (w.__topkingsAudio !== this) w.__topkingsAudio = this;
  }

  /** Called ~10× per second with the current scene. */
  setScene(scene: AudioScene): void {
    this.claimDevHandle();
    this.scene = scene;
    if (!this.core) return;
    try {
      this.core.setScene(scene);
    } catch (e) {
      if (process.env.NODE_ENV !== "production") console.warn("[audio] setScene failed", e);
    }
  }

  setVolumes(v: Partial<AudioVolumes>): void {
    const next = { ...this.volumes };
    for (const k of ["master", "music", "sfx", "ambience"] as const) {
      const x = v[k];
      if (typeof x === "number" && Number.isFinite(x)) next[k] = clamp01(x);
    }
    this.volumes = next;
    this.core?.setVolumes(this.volumes, this.muted);
    this.save();
  }

  setMuted(m: boolean): void {
    this.muted = m;
    this.save();
    if (!this.core) return;
    if (m) {
      this.core.setVolumes(this.volumes, true);
      this.scheduleMuteSuspend();
    } else {
      if (this.muteTimer) clearTimeout(this.muteTimer);
      this.muteTimer = null;
      this.reasons.delete("muted");
      this.applySuspension();
      this.core.setVolumes(this.volumes, false);
    }
  }

  /** Tab hidden / app backgrounded: stop the audio clock (saves battery). */
  suspend(): void {
    this.reasons.add("hidden");
    this.applySuspension();
  }

  resume(): void {
    this.reasons.delete("hidden");
    this.applySuspension();
  }

  /** Dev/lab introspection: what the score is doing right now. */
  debug(): (MusicDebug & { paused: boolean; state: string; time: number; seed: number }) | null {
    if (!this.core || !this.ctx) return null;
    return { ...this.core.debug(), state: this.ctx.state, time: this.ctx.currentTime, seed: this.seed };
  }

  /** The live context (lab only: analysers, measurements). */
  get context(): AudioContext | null {
    return this.ctx;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.stopTimer();
    if (this.muteTimer) clearTimeout(this.muteTimer);
    if (typeof window !== "undefined") {
      window.removeEventListener("pointerdown", this.onGesture);
      window.removeEventListener("keydown", this.onGesture);
    }
    this.core?.dispose();
    this.core = null;
    const ctx = this.ctx;
    this.ctx = null;
    if (ctx) setTimeout(() => void ctx.close().catch(() => {}), 350);
  }

  // ------------------------------------------------------------ internals

  private tick = (): void => {
    const ctx = this.ctx;
    const core = this.core;
    if (!ctx || !core || ctx.state !== "running") return;
    try {
      core.pump(ctx.currentTime + LOOKAHEAD);
    } catch (e) {
      if (process.env.NODE_ENV !== "production") console.warn("[audio] scheduler error", e);
    }
  };

  private startTimer(): void {
    if (this.timer || !this.core) return;
    this.tick();
    this.timer = setInterval(this.tick, TICK_MS);
  }

  private stopTimer(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private scheduleMuteSuspend(): void {
    if (this.muteTimer) clearTimeout(this.muteTimer);
    // After the fade-out, stop the clock entirely while muted (no CPU spent on silence).
    this.muteTimer = setTimeout(() => {
      this.muteTimer = null;
      if (!this.muted) return;
      this.reasons.add("muted");
      this.applySuspension();
    }, 400);
  }

  private applySuspension(): void {
    const ctx = this.ctx;
    if (!ctx || this.disposed) return;
    if (this.reasons.size > 0) {
      this.stopTimer();
      if (ctx.state === "running") void ctx.suspend().catch(() => {});
    } else {
      if (ctx.state !== "running") void ctx.resume().catch(() => {});
      this.startTimer();
    }
  }

  /** On any gesture: if the browser interrupted the context (iOS calls, Bluetooth…), resume it. */
  private recover(): void {
    const ctx = this.ctx;
    if (!ctx || this.disposed || this.reasons.size > 0) return;
    if (ctx.state !== "running") void ctx.resume().catch(() => {});
    if (this.core) this.startTimer();
  }

  private load(): void {
    if (!this.persist || typeof localStorage === "undefined") return;
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const data = JSON.parse(raw) as { volumes?: Partial<AudioVolumes>; muted?: boolean };
      if (data.volumes) {
        for (const k of ["master", "music", "sfx", "ambience"] as const) {
          const x = data.volumes[k];
          if (typeof x === "number" && Number.isFinite(x)) this.volumes[k] = clamp01(x);
        }
      }
      if (typeof data.muted === "boolean") this.muted = data.muted;
    } catch {
      /* corrupted or blocked storage */
    }
  }

  private save(): void {
    if (!this.persist || typeof localStorage === "undefined") return;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ volumes: this.volumes, muted: this.muted }));
    } catch {
      /* private mode / quota */
    }
  }
}
