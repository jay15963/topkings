/**
 * Offline measurements for the audio lab: render SFX and music/ambience excerpts through the real
 * mix graph in an OfflineAudioContext and report peak, RMS, K-weighted loudness (BS.1770-style),
 * spectral centroid and tail length — so levels can be balanced without ears.
 */
import type { SfxName } from "../../core/types";
import { InstrumentBank } from "../engine/bank";
import { AudioCore } from "../engine/core";
import { DEFAULT_VOLUMES, type AudioScene, type AudioVolumes } from "../engine/types";

const SR = 48000;

export interface Metrics {
  name: string;
  seconds: number;
  peakDb: number;
  rmsDb: number;
  /** Max momentary loudness (400 ms), LUFS. */
  lufsMax: number;
  /** Gated integrated loudness, LUFS. */
  lufsInt: number;
  centroidHz: number;
  /** Time until the signal stays below -60 dBFS. */
  tailSec: number;
  clipped: number;
  dc: number;
  nan: boolean;
  renderMs: number;
  /** Rendered seconds per wall-clock second. */
  realtimeX: number;
  /** Short-term loudness per window (music excerpts). */
  windows?: number[];
  centroids?: number[];
  notes?: string;
}

let bank48: InstrumentBank | null = null;

export async function labBank(): Promise<InstrumentBank> {
  if (!bank48) bank48 = InstrumentBank.create(SR, { lowPower: false, mode: "worker" });
  await bank48.finished();
  return bank48;
}

export async function renderOffline(
  seconds: number,
  setup: (core: AudioCore, ctx: OfflineAudioContext) => void | Promise<void>,
  opts: { volumes?: AudioVolumes; seed?: number } = {},
): Promise<{ buffer: AudioBuffer; renderMs: number }> {
  const ctx = new OfflineAudioContext({ numberOfChannels: 2, length: Math.ceil(seconds * SR), sampleRate: SR });
  const bank = await labBank();
  const core = new AudioCore(ctx, bank, { seed: opts.seed ?? 20261128 });
  core.setVolumes(opts.volumes ?? DEFAULT_VOLUMES, false, true);
  await setup(core, ctx);
  const t0 = performance.now();
  const buffer = await ctx.startRendering();
  const renderMs = performance.now() - t0;
  core.dispose();
  return { buffer, renderMs };
}

/** Schedule an offline render in small steps (everything created up front). */
export function pumpAll(core: AudioCore, seconds: number, from = 0): void {
  for (let t = from; t <= seconds + 0.5; t += 0.5) core.pump(t);
}

/**
 * Schedule like the live engine: suspend the offline render every second and pump only 0.6 s ahead,
 * so the graph holds the same number of pending nodes as in real time (honest CPU figures).
 */
export function pumpLive(core: AudioCore, ctx: OfflineAudioContext, seconds: number): void {
  core.pump(0.6);
  for (let t = 1; t < seconds; t += 1) {
    void ctx.suspend(t).then(() => {
      core.pump(t + 0.6);
      void ctx.resume();
    });
  }
}

// ------------------------------------------------------------------ analysis

class KFilter {
  // BS.1770 K-weighting at 48 kHz: high shelf + RLB high-pass.
  private s = [0, 0, 0, 0];
  private h = [0, 0, 0, 0];
  run(x: number): number {
    const b0 = 1.53512485958697,
      b1 = -2.69169618940638,
      b2 = 1.19839281085285,
      a1 = -1.69065929318241,
      a2 = 0.73248077421585;
    const y = b0 * x + b1 * this.s[0] + b2 * this.s[1] - a1 * this.s[2] - a2 * this.s[3];
    this.s[1] = this.s[0];
    this.s[0] = x;
    this.s[3] = this.s[2];
    this.s[2] = y;
    const c1 = -1.99004745483398,
      c2 = 0.99007225036621;
    const z = y - 2 * this.h[0] + this.h[1] - c1 * this.h[2] - c2 * this.h[3];
    this.h[1] = this.h[0];
    this.h[0] = y;
    this.h[3] = this.h[2];
    this.h[2] = z;
    return z;
  }
}

function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1,
        ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const ar = re[i + k + len / 2] * cr - im[i + k + len / 2] * ci;
        const ai = re[i + k + len / 2] * ci + im[i + k + len / 2] * cr;
        re[i + k + len / 2] = re[i + k] - ar;
        im[i + k + len / 2] = im[i + k] - ai;
        re[i + k] += ar;
        im[i + k] += ai;
        const ncr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = ncr;
      }
    }
  }
}

const db = (x: number) => (x > 1e-12 ? 20 * Math.log10(x) : -240);
const lufs = (ms: number) => (ms > 1e-15 ? -0.691 + 10 * Math.log10(ms) : -240);
const round = (x: number, d = 1) => Math.round(x * 10 ** d) / 10 ** d;

/** Centroid of the mono mix between two sample indices (energy-weighted over frames). */
function centroid(L: Float32Array, R: Float32Array, from: number, to: number, sr: number): number {
  const N = 2048;
  const hop = 2048;
  const re = new Float64Array(N);
  const im = new Float64Array(N);
  let num = 0;
  let den = 0;
  for (let s = from; s + N <= to; s += hop) {
    for (let i = 0; i < N; i++) {
      const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (N - 1));
      re[i] = ((L[s + i] + R[s + i]) / 2) * w;
      im[i] = 0;
    }
    fft(re, im);
    let fnum = 0;
    let fden = 0;
    for (let k = 1; k < N / 2; k++) {
      const m = Math.hypot(re[k], im[k]);
      fnum += m * ((k * sr) / N);
      fden += m;
    }
    if (fden > 1e-9) {
      num += (fnum / fden) * fden;
      den += fden;
    }
  }
  return den > 0 ? num / den : 0;
}

export function analyse(
  name: string,
  buf: AudioBuffer,
  renderMs: number,
  opts: { from?: number; to?: number; windowSec?: number; notes?: string } = {},
): Metrics {
  const sr = buf.sampleRate;
  const L = buf.getChannelData(0);
  const R = buf.numberOfChannels > 1 ? buf.getChannelData(1) : L;
  const from = Math.floor((opts.from ?? 0) * sr);
  const to = Math.min(L.length, Math.floor((opts.to ?? buf.duration) * sr));
  let peak = 0;
  let sum = 0;
  let dcSum = 0;
  let clipped = 0;
  let nan = false;
  let lastLoud = 0;
  const kl = new KFilter();
  const kr = new KFilter();
  const kSq = new Float64Array(to - from);
  for (let i = from; i < to; i++) {
    const a = L[i];
    const b = R[i];
    if (!Number.isFinite(a) || !Number.isFinite(b)) {
      nan = true;
      continue;
    }
    const m = Math.max(Math.abs(a), Math.abs(b));
    if (m > peak) peak = m;
    if (m > 0.989) clipped++;
    if (m > 0.001) lastLoud = i;
    sum += (a * a + b * b) / 2;
    dcSum += (a + b) / 2;
    const x = kl.run(a);
    const y = kr.run(b);
    kSq[i - from] = x * x + y * y;
  }
  const n = Math.max(1, to - from);
  // Momentary (400 ms, 100 ms hop) and gated integrated loudness.
  const blk = Math.floor(0.4 * sr);
  const hop = Math.floor(0.1 * sr);
  const blocks: number[] = [];
  let acc = 0;
  for (let i = 0; i < Math.min(blk, kSq.length); i++) acc += kSq[i];
  for (let s = 0; s + blk <= kSq.length; s += hop) {
    blocks.push(acc / blk);
    for (let i = 0; i < hop && s + blk + i < kSq.length; i++) acc += kSq[s + blk + i] - kSq[s + i];
  }
  const momentary = blocks.map(lufs);
  const lufsMax = momentary.length ? Math.max(...momentary) : -240;
  const abs = blocks.filter((ms) => lufs(ms) > -70);
  const ungated = abs.length ? abs.reduce((a, b) => a + b, 0) / abs.length : 0;
  const rel = lufs(ungated) - 10;
  const gated = abs.filter((ms) => lufs(ms) > rel);
  const lufsInt = gated.length ? lufs(gated.reduce((a, b) => a + b, 0) / gated.length) : -240;

  let windows: number[] | undefined;
  let centroids: number[] | undefined;
  if (opts.windowSec) {
    windows = [];
    centroids = [];
    const w = Math.floor(opts.windowSec * sr);
    for (let s = 0; s + w <= kSq.length; s += w) {
      let a2 = 0;
      for (let i = s; i < s + w; i++) a2 += kSq[i];
      windows.push(round(lufs(a2 / w)));
      centroids.push(Math.round(centroid(L, R, from + s, from + s + w, sr)));
    }
  }
  return {
    name,
    seconds: round((to - from) / sr, 2),
    peakDb: round(db(peak)),
    rmsDb: round(db(Math.sqrt(sum / n))),
    lufsMax: round(lufsMax),
    lufsInt: round(lufsInt),
    centroidHz: Math.round(centroid(L, R, from, to, sr)),
    tailSec: round((lastLoud - from) / sr, 2),
    clipped,
    dc: round(dcSum / n, 5),
    nan,
    renderMs: Math.round(renderMs),
    realtimeX: round(buf.duration / Math.max(0.001, renderMs / 1000), 1),
    windows,
    centroids,
    notes: opts.notes,
  };
}

// ------------------------------------------------------------------ suites

export const SFX_CASES: { name: SfxName; speed?: number; amount?: number; seconds: number }[] = [
  { name: "tick", seconds: 1.5 },
  { name: "rustle", seconds: 3 },
  { name: "open", seconds: 3 },
  { name: "close", seconds: 3 },
  { name: "flyTo", seconds: 4.5 },
  { name: "notice", seconds: 6 },
  { name: "speed", speed: 1, seconds: 5 },
  { name: "speed", speed: 3, seconds: 5 },
  { name: "speed", speed: 5, seconds: 5.5 },
  { name: "resume", seconds: 7 },
  { name: "pause", seconds: 10 },
  { name: "seal", seconds: 8 },
  { name: "awaken", seconds: 14 },
  // M1 Momentos
  { name: "stamp", seconds: 8 },
  { name: "follow", seconds: 8 },
  { name: "crack", seconds: 7 },
  { name: "colony", seconds: 9 },
  { name: "cityGrow", seconds: 5 },
  { name: "reveal", amount: 0.15, seconds: 6 },
  { name: "reveal", amount: 1, seconds: 7 },
  { name: "lumeGain", seconds: 6 },
  { name: "lumeFade", seconds: 7 },
  { name: "numeBorn", seconds: 10 },
  { name: "lacuna", seconds: 12 },
  { name: "silence", seconds: 38 },
  // M2a "A Coroa"
  { name: "dynasty", seconds: 9 },
  { name: "warDeclared", seconds: 9 },
  { name: "peace", seconds: 10 },
  { name: "armySelect", seconds: 2 },
  { name: "orderGiven", seconds: 3 },
  { name: "orderRejected", seconds: 2.5 },
  { name: "routeDraw", seconds: 2.5 },
  { name: "armyRaised", seconds: 6 },
  { name: "armyArrived", seconds: 5 },
  { name: "battleStart", seconds: 7 },
  { name: "battleCommit", seconds: 5 },
  { name: "battleRetreat", seconds: 6 },
  { name: "battleWon", seconds: 7 },
  { name: "battleLost", seconds: 8 },
  { name: "siegeBegin", seconds: 7 },
  { name: "siegeFell", seconds: 7 },
  { name: "colonists", seconds: 7 },
  { name: "tormenta", seconds: 8 },
  { name: "tremor", seconds: 8 },
  { name: "rulerDied", seconds: 10 },
];

export async function measureSfx(volumes: AudioVolumes = DEFAULT_VOLUMES): Promise<Metrics[]> {
  const out: Metrics[] = [];
  for (const c of SFX_CASES) {
    const { buffer, renderMs } = await renderOffline(c.seconds, (core) => void core.play(c.name, { speed: c.speed, amount: c.amount }, 0.05), { volumes });
    out.push(analyse(c.speed ? `${c.name} ${c.speed}` : c.amount !== undefined ? `${c.name} ${c.amount}` : c.name, buffer, renderMs));
  }
  return out;
}

export const WORLD_CASES: { name: string; scene: AudioScene; seconds: number }[] = [
  {
    name: "atlas · vel 3",
    seconds: 50,
    scene: { paused: false, speed: 3, band: "atlas", widthKm: 36000, seaFraction: 0.68, nightFraction: 0.45, mountainFraction: 0.06 },
  },
  {
    name: "atlas · vel 5",
    seconds: 50,
    scene: { paused: false, speed: 5, band: "atlas", widthKm: 36000, seaFraction: 0.68, nightFraction: 0.45, mountainFraction: 0.06 },
  },
  {
    name: "atlas · pausado",
    seconds: 40,
    scene: { paused: true, speed: 3, band: "atlas", widthKm: 36000, seaFraction: 0.68, nightFraction: 0.45, mountainFraction: 0.06 },
  },
  {
    name: "campo · terra · dia · vel 1",
    seconds: 40,
    scene: { paused: false, speed: 1, band: "campo", widthKm: 600, seaFraction: 0.08, nightFraction: 0, mountainFraction: 0.1 },
  },
  {
    name: "campo · terra · noite",
    seconds: 40,
    scene: { paused: false, speed: 2, band: "campo", widthKm: 600, seaFraction: 0.08, nightFraction: 1, mountainFraction: 0.1 },
  },
  {
    name: "campanha · mar aberto",
    seconds: 40,
    scene: { paused: false, speed: 3, band: "campanha", widthKm: 3000, seaFraction: 0.97, nightFraction: 0.2, mountainFraction: 0 },
  },
  {
    name: "campanha · montanhas",
    seconds: 40,
    scene: { paused: false, speed: 3, band: "campanha", widthKm: 2500, seaFraction: 0.05, nightFraction: 0.2, mountainFraction: 0.75 },
  },
  {
    name: "atlas · noite · Lacuna (200 a.S.)",
    seconds: 40,
    scene: { paused: false, speed: 3, band: "atlas", widthKm: 36000, seaFraction: 0.68, nightFraction: 1, mountainFraction: 0.06, lacuna: 0.6 },
  },
];

/** Render music + ambience for a scene; metrics are taken after the 12 s fade-in. */
export async function measureWorld(
  which: "both" | "music" | "ambience" = "both",
  cases = WORLD_CASES,
  seed?: number,
): Promise<Metrics[]> {
  const out: Metrics[] = [];
  const volumes: AudioVolumes = {
    ...DEFAULT_VOLUMES,
    music: which === "ambience" ? 0 : DEFAULT_VOLUMES.music,
    ambience: which === "music" ? 0 : DEFAULT_VOLUMES.ambience,
  };
  for (const c of cases) {
    const { buffer, renderMs } = await renderOffline(
      c.seconds,
      (core, ctx) => {
        core.setScene(c.scene);
        core.startWorld(0.05);
        pumpLive(core, ctx, c.seconds);
      },
      { volumes, seed },
    );
    out.push(analyse(`${which}: ${c.name}`, buffer, renderMs, { from: 12, windowSec: 4 }));
  }
  return out;
}

/** Pause/resume mid-render: the centroid must drop while paused (low-pass sweep) and recover. */
export async function measurePauseSweep(): Promise<Metrics> {
  const scene = WORLD_CASES[0].scene;
  const { buffer, renderMs } = await renderOffline(30, async (core, ctx) => {
    core.setScene(scene);
    core.startWorld(0.05);
    pumpAll(core, 30);
    void ctx.suspend(14).then(() => {
      core.play("pause", {}, 14);
      core.setScene({ ...scene, paused: true });
      void ctx.resume();
    });
    void ctx.suspend(22).then(() => {
      core.play("resume", {}, 22);
      core.setScene({ ...scene, paused: false });
      void ctx.resume();
    });
  });
  return analyse("pause sweep (pausa 14 s → 22 s)", buffer, renderMs, {
    from: 10,
    windowSec: 2,
    notes: "janelas de 2 s a partir de 10 s: 10–14 tocando, 14–22 pausado, 22–30 retomado",
  });
}

/** Long render to check variety and CPU: returns metrics with 30 s windows plus the music trace. */
export async function measureLong(seconds = 300, scene: AudioScene = WORLD_CASES[0].scene): Promise<{ metrics: Metrics; trace: string[] }> {
  let trace: string[] = [];
  const { buffer, renderMs } = await renderOffline(seconds, (core, ctx) => {
    core.music.trace = [];
    core.setScene(scene);
    core.startWorld(0.05);
    pumpLive(core, ctx, seconds);
    trace = core.music.trace;
  });
  return { metrics: analyse(`longo ${seconds}s`, buffer, renderMs, { from: 12, windowSec: 30 }), trace };
}
