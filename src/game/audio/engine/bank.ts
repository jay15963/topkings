/**
 * InstrumentBank: every sampled instrument of the Era do Lume, synthesised once at startup.
 *
 * Synthesis (synth.ts) runs in a Web Worker while the title screen loads, so the main thread never
 * stutters; if a worker is unavailable it falls back to idle-time chunks on the main thread. Results
 * become context-free AudioBuffers, playable by whichever AudioContext unlocks later.
 */
import { ESSENTIAL_TASKS, HARP_TASKS, runSynthTask, type Part, type Raw } from "./synth";

export interface PitchedSample {
  buffer: AudioBuffer;
  /** MIDI pitch heard at playbackRate 1 (may be fractional). */
  midi: number;
}

export interface NoiseSet {
  white: AudioBuffer;
  pink: AudioBuffer;
  brown: AudioBuffer;
}

export interface PaperSet {
  rustle: AudioBuffer[];
  unfold: AudioBuffer[];
  fold: AudioBuffer[];
  tick: AudioBuffer[];
  seal: AudioBuffer[];
}

export interface DrumSet {
  dum: AudioBuffer[];
  tek: AudioBuffer[];
  boom: AudioBuffer[];
}

/** worker: off-thread (default); idle: main thread in idle time; fast: main thread, no waiting. */
export type BuildMode = "worker" | "idle" | "fast";

/** Yield to the event loop without timer clamping (setTimeout is throttled in hidden tabs). */
function macrotask(fn: () => void): void {
  if (typeof MessageChannel === "undefined") {
    setTimeout(fn, 0);
    return;
  }
  const ch = new MessageChannel();
  ch.port1.onmessage = () => {
    ch.port1.close();
    fn();
  };
  ch.port2.postMessage(0);
}

function toBuffer(raw: Raw): AudioBuffer {
  const b = new AudioBuffer({ numberOfChannels: raw.channels.length, length: raw.channels[0].length, sampleRate: raw.sr });
  raw.channels.forEach((d, i) => b.getChannelData(i).set(d));
  return b;
}

interface WorkerReply {
  id: number;
  task: string;
  parts?: Part[];
  ms?: number;
  error?: string;
}

export class InstrumentBank {
  readonly sr: number;
  readonly lowPower: boolean;
  noise: NoiseSet | null = null;
  carillon: PitchedSample | null = null;
  chime: PitchedSample | null = null;
  gong: PitchedSample | null = null;
  drums: DrumSet = { dum: [], tek: [], boom: [] };
  paper: PaperSet = { rustle: [], unfold: [], fold: [], tick: [], seal: [] };
  cricket: AudioBuffer[] = [];
  harp: PitchedSample[] = [];
  essentialsReady = false;
  complete = false;
  /** Lab diagnostics: where synthesis ran and how long each task took (ms). */
  via: "worker" | "main" = "main";
  buildMs = 0;
  taskMs: number[] = [];

  private readonly impulses = new Map<number, AudioBuffer>();
  private readonly noiseParts: Partial<Record<"white" | "pink" | "brown", AudioBuffer>> = {};
  private readonly pendingEss = new Set<string>(ESSENTIAL_TASKS);
  private readonly pendingAll = new Set<string>([...ESSENTIAL_TASKS, ...HARP_TASKS]);
  private readonly essentials: Promise<void>;
  private readonly all: Promise<void>;
  private resolveEss: () => void = () => {};
  private resolveAll: () => void = () => {};
  private worker: Worker | null = null;
  private watchdog: ReturnType<typeof setTimeout> | null = null;
  private local = false;
  private hurried = false;
  private wake: (() => void) | null = null;

  private constructor(sr: number, lowPower: boolean, mode: BuildMode) {
    this.sr = sr;
    this.lowPower = lowPower;
    this.essentials = new Promise((r) => (this.resolveEss = r));
    this.all = new Promise((r) => (this.resolveAll = r));
    this.hurried = mode === "fast";
    if (mode === "worker" && this.startWorker()) return;
    this.runLocal();
  }

  static create(sr: number, opts: { lowPower: boolean; mode: BuildMode }): InstrumentBank {
    return new InstrumentBank(sr, opts.lowPower, opts.mode);
  }

  /** Resolves when everything the SFX and the first bars need is ready. */
  ready(): Promise<void> {
    return this.essentials;
  }

  /** Resolves when the harp is also ready. */
  finished(): Promise<void> {
    return this.all;
  }

  /** The player is here: stop waiting for idle time (main-thread fallback only). */
  hurry(): void {
    this.hurried = true;
    const w = this.wake;
    this.wake = null;
    w?.();
  }

  /** Cathedral IR at the context's own rate (ConvolverNode requires a matching rate). */
  impulseFor(sr: number): AudioBuffer {
    const cached = this.impulses.get(sr);
    if (cached) return cached;
    const part = runSynthTask("impulse", sr, this.lowPower)[0];
    const b = toBuffer(part.raw);
    this.impulses.set(sr, b);
    return b;
  }

  /** Nearest harp sample and the playback rate that reaches `midi`. */
  harpFor(midi: number): { buffer: AudioBuffer; rate: number } | null {
    if (!this.harp.length) return null;
    let best = this.harp[0];
    for (const h of this.harp) if (Math.abs(h.midi - midi) < Math.abs(best.midi - midi)) best = h;
    return { buffer: best.buffer, rate: Math.pow(2, (midi - best.midi) / 12) };
  }

  // ------------------------------------------------------------ build

  private startWorker(): boolean {
    if (typeof Worker === "undefined") return false;
    try {
      const w = new Worker(new URL("./synth.worker.ts", import.meta.url), { type: "module" });
      this.worker = w;
      this.via = "worker";
      w.onmessage = (e: MessageEvent<WorkerReply>) => {
        const d = e.data;
        if (d.error || !d.parts) {
          this.fallBack();
          return;
        }
        this.accept(d.task, d.parts, d.ms ?? 0);
      };
      w.onerror = (e) => {
        e.preventDefault();
        this.fallBack();
      };
      let id = 0;
      for (const task of [...ESSENTIAL_TASKS, ...HARP_TASKS]) w.postMessage({ id: id++, task, sr: this.sr, lowPower: this.lowPower });
      // A worker that never answers (blocked, CSP…) must not leave the game mute.
      this.watchdog = setTimeout(() => {
        if (this.pendingEss.size) this.fallBack();
      }, 8000);
      return true;
    } catch {
      this.worker = null;
      return false;
    }
  }

  private fallBack(): void {
    if (this.local) return;
    this.worker?.terminate();
    this.worker = null;
    this.via = "main";
    this.runLocal();
  }

  private async runLocal(): Promise<void> {
    if (this.local) return;
    this.local = true;
    const order = [...ESSENTIAL_TASKS, ...HARP_TASKS];
    for (const task of order) {
      if (!this.pendingAll.has(task)) continue;
      await this.yieldNow();
      if (!this.pendingAll.has(task)) continue;
      const t0 = performance.now();
      const parts = runSynthTask(task, this.sr, this.lowPower);
      this.accept(task, parts, performance.now() - t0);
    }
  }

  private yieldNow(): Promise<void> {
    return new Promise<void>((resolve) => {
      if (this.hurried || typeof requestIdleCallback === "undefined") {
        macrotask(resolve);
        return;
      }
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        this.wake = null;
        resolve();
      };
      this.wake = finish;
      requestIdleCallback(finish, { timeout: 600 });
    });
  }

  private accept(task: string, parts: Part[], ms: number): void {
    if (!this.pendingAll.has(task)) return;
    for (const p of parts) this.place(p);
    this.pendingAll.delete(task);
    this.buildMs += ms;
    this.taskMs.push(Math.round(ms * 10) / 10);
    if (this.pendingEss.delete(task) && this.pendingEss.size === 0) {
      this.essentialsReady = true;
      if (this.watchdog) clearTimeout(this.watchdog);
      this.resolveEss();
    }
    if (this.pendingAll.size === 0) {
      this.complete = true;
      this.worker?.terminate();
      this.worker = null;
      this.resolveAll();
    }
  }

  private place(p: Part): void {
    const b = toBuffer(p.raw);
    const pitched = (): PitchedSample => ({ buffer: b, midi: p.raw.midi ?? 69 });
    switch (p.slot) {
      case "noise.white":
      case "noise.pink":
      case "noise.brown": {
        const k = p.slot.slice(6) as "white" | "pink" | "brown";
        this.noiseParts[k] = b;
        const { white, pink, brown } = this.noiseParts;
        if (white && pink && brown) this.noise = { white, pink, brown };
        break;
      }
      case "impulse":
        this.impulses.set(p.raw.sr, b);
        break;
      case "chime":
        this.chime = pitched();
        break;
      case "carillon":
        this.carillon = pitched();
        break;
      case "gong":
        this.gong = pitched();
        break;
      case "drums.dum":
        this.drums.dum.push(b);
        break;
      case "drums.tek":
        this.drums.tek.push(b);
        break;
      case "drums.boom":
        this.drums.boom.push(b);
        break;
      case "paper.rustle":
        this.paper.rustle.push(b);
        break;
      case "paper.unfold":
        this.paper.unfold.push(b);
        break;
      case "paper.fold":
        this.paper.fold.push(b);
        break;
      case "paper.tick":
        this.paper.tick.push(b);
        break;
      case "paper.seal":
        this.paper.seal.push(b);
        break;
      case "cricket":
        this.cricket.push(b);
        break;
      case "harp":
        this.harp.push(pitched());
        break;
    }
  }
}
