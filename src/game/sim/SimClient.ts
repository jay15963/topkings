/**
 * Main-thread side of the simulation (docs/M1-SPEC.md §3). Owned by sim-world.
 * Starts the Worker, forwards the clock (advanceTo), exposes the TimeThrottle that keeps the clock at
 * most MAX_LEAD_DAYS ahead of the worker, delivers snapshots and returns their buffers to the pool.
 * Client-only: construct it inside effects (never at module top level).
 *
 * Lag signal: `lagDays` / `throttling` and `onLag(fn)` (fires when the worker falls MAX_LEAD_DAYS
 * behind and the clock is being held, and again when it catches up) — GameRoot maps it to bus simLag.
 */
import type { TimeThrottle } from "../time/TimeController";
import {
  MAX_LEAD_DAYS,
  SIM_PROTOCOL_VERSION,
  type MainToWorker,
  type ReadyMsg,
  type EndedMsg,
  type WorkerToMain,
} from "./protocol";
import type {
  BreakpointCategories,
  Order,
  OrderRecord,
  OrderResult,
  PolityId,
  PolityInfo,
  SimQuery,
  SimQueryResult,
  SimSnapshot,
  SimStatic,
} from "./types";
import { snapshotTransferables } from "./protocol";

export interface SimClientOptions {
  /** Shareable seed text ("A7F3"). */
  seed: string;
  /** Deploy base path (NEXT_PUBLIC_BASE_PATH). */
  basePath: string;
  startDay?: number;
  /** M2a: player orders to replay (deterministic; dev `?replay=`). */
  replay?: OrderRecord[];
}

type Fn<T> = (v: T) => void;

export class SimClient {
  readonly seed: string;
  /** Static world info once ready. */
  static: SimStatic | null = null;
  /** Latest snapshot (owned by the renderer feed until released). */
  latest: SimSnapshot | null = null;
  /** Last whole day the worker has fully simulated (−1 before ready). */
  simDay = -1;
  ended: EndedMsg | null = null;

  private worker: Worker | null = null;
  private readyFns = new Set<Fn<ReadyMsg>>();
  private snapFns = new Set<Fn<SimSnapshot>>();
  private endFns = new Set<Fn<EndedMsg>>();
  private checksumFns = new Set<Fn<{ yearAS: number; checksum: number }>>();
  private lagFns = new Set<Fn<{ lagging: boolean; lagDays: number }>>();
  private lagging = false;
  /** Fatal worker error message, if any (the game keeps running without a sim). */
  fatal: string | null = null;
  /** Resolvers of in-flight queries; `null` settles with the query's fallback result. */
  private pending = new Map<number, (r: SimQueryResult | null) => void>();
  private nextQid = 1;
  private lastSent = -1;
  /** Last full PolityInfo per id (the worker sends unchanged identities as compact deltas). */
  private polityCache = new Map<number, PolityInfo>();
  // ---- M2a: orders and breakpoints ----
  private nextSeq = 1;
  private orderWaiters = new Map<number, (r: OrderResult) => void>();
  private orderFns = new Set<Fn<OrderResult>>();
  private haltFns = new Set<Fn<{ day: number; eventIds: number[] }>>();
  private breakpoints: BreakpointCategories = [];

  constructor(private readonly opts: SimClientOptions) {
    this.seed = opts.seed;
  }

  get ready(): boolean {
    return this.static !== null;
  }

  /**
   * Start the worker (idempotent while running). After dispose() it can start again with a fresh
   * worker (React strict mode runs effects twice in dev). Failure is logged; the game runs without a sim.
   */
  start(): void {
    if (this.worker || typeof Worker === "undefined") return;
    this.static = null;
    this.latest = null;
    this.simDay = -1;
    this.lastSent = -1;
    this.ended = null;
    this.fatal = null;
    this.polityCache.clear();
    try {
      this.worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module", name: "topkings-sim" });
    } catch (err) {
      console.error("[sim] worker failed to start", err);
      return;
    }
    this.worker.onmessage = (e: MessageEvent<WorkerToMain>) => this.onMessage(e.data);
    this.worker.onerror = (e) => {
      console.error("[sim] worker error", e.message);
      // A worker that dies before its first snapshot must not hold the clock (GameRoot waits for ready).
      if (!this.ready) this.fatal = e.message || "worker failed to start";
    };
    this.post({
      type: "init",
      protocol: SIM_PROTOCOL_VERSION,
      seed: this.opts.seed,
      basePath: this.opts.basePath,
      startDay: this.opts.startDay,
      replay: this.opts.replay,
    });
    if (this.breakpoints.length) this.post({ type: "setBreakpoints", categories: this.breakpoints });
  }

  /** Forward the clock (call every frame with time.state.day). Cheap: only posts when the whole day changed. */
  advanceTo(day: number): void {
    const d = Math.floor(day);
    if (!this.worker || !this.ready || d <= this.lastSent) return;
    this.lastSent = d;
    this.post({ type: "advance", toDay: d });
  }

  /**
   * TimeController throttle: the clock may run at most MAX_LEAD_DAYS ahead of the worker (never
   * skips days; the Astrolábio shows the real rhythm). Before the worker is ready the clock is free.
   */
  readonly throttle: TimeThrottle = (requested) => {
    if (!this.worker || !this.ready || this.ended) return requested;
    const clockDay = Math.max(this.lastSent, this.simDay);
    const room = this.simDay + MAX_LEAD_DAYS - clockDay;
    const allowed = Math.max(0, Math.min(requested, room));
    this.setLagging(requested > 0 && allowed < requested * 0.999);
    return allowed;
  };

  /** Days the clock is ahead of the worker (0 when caught up). */
  get lagDays(): number {
    return this.ready ? Math.max(0, this.lastSent - this.simDay) : 0;
  }

  /** True while the clock is held back because the worker is MAX_LEAD_DAYS behind. */
  get throttling(): boolean {
    return this.lagging;
  }

  setFollow(polityId: PolityId): void {
    this.post({ type: "setFollow", polityId });
  }

  setReveal(reveal: boolean): void {
    this.post({ type: "setReveal", reveal });
  }

  setView(v: { wantCulture: boolean }): void {
    this.post({ type: "setView", wantCulture: v.wantCulture });
  }

  // ---- M2a (docs/M2-SPEC.md §3) ----

  /**
   * Send a player order. It takes effect at the worker's next day boundary (also while paused) and
   * is recorded for replays. Resolves with the validation result (ok / reason pt-BR via ORDER_REJECT_TEXT).
   */
  order(order: Order): Promise<OrderResult> {
    const seq = this.nextSeq++;
    return new Promise((resolve) => {
      if (!this.worker || !this.ready) return resolve({ seq, ok: false, reason: "invalid", beforeDay: 0 });
      this.orderWaiters.set(seq, resolve);
      this.post({ type: "order", env: { seq, order } });
    });
  }

  /** Every order result (UI feedback, audio). */
  onOrderResult(fn: Fn<OrderResult>): () => void {
    this.orderFns.add(fn);
    return () => this.orderFns.delete(fn);
  }

  /** Leis do Tempo categories that pause: the worker halts exactly on the day such an event happens. */
  setBreakpoints(categories: BreakpointCategories): void {
    const same = categories.length === this.breakpoints.length && categories.every((c) => this.breakpoints.includes(c));
    if (same) return;
    this.breakpoints = categories.slice();
    this.post({ type: "setBreakpoints", categories: this.breakpoints });
  }

  /** The worker stopped on a breakpoint day. The handler pauses/rewinds the clock, then calls haltAck(). */
  onHalted(fn: Fn<{ day: number; eventIds: number[] }>): () => void {
    this.haltFns.add(fn);
    return () => this.haltFns.delete(fn);
  }

  /** The halt was handled (clock paused and set to `day + 1`, or left running): the worker may go on. */
  haltAck(day: number): void {
    this.lastSent = Math.min(this.lastSent, day);
    this.post({ type: "haltAck" });
  }

  query(query: SimQuery): Promise<SimQueryResult> {
    return new Promise((resolve) => {
      if (!this.worker) return resolve(fallbackResult(query));
      const qid = this.nextQid++;
      this.pending.set(qid, (r) => resolve(r ?? fallbackResult(query)));
      this.post({ type: "query", qid, query });
    });
  }

  /** Return a consumed snapshot's buffers to the worker pool (WorldRenderer.onSnapshotRelease). */
  release(snapshot: SimSnapshot): void {
    if (!this.worker) return;
    const buffers = snapshotTransferables(snapshot);
    if (buffers.length) this.worker.postMessage({ type: "release", buffers } satisfies MainToWorker, buffers);
  }

  onReady(fn: Fn<ReadyMsg>): () => void {
    this.readyFns.add(fn);
    return () => this.readyFns.delete(fn);
  }
  onSnapshot(fn: Fn<SimSnapshot>): () => void {
    this.snapFns.add(fn);
    return () => this.snapFns.delete(fn);
  }
  onEnded(fn: Fn<EndedMsg>): () => void {
    this.endFns.add(fn);
    return () => this.endFns.delete(fn);
  }
  onLag(fn: Fn<{ lagging: boolean; lagDays: number }>): () => void {
    this.lagFns.add(fn);
    return () => this.lagFns.delete(fn);
  }
  onChecksum(fn: Fn<{ yearAS: number; checksum: number }>): () => void {
    this.checksumFns.add(fn);
    return () => this.checksumFns.delete(fn);
  }

  /** Stop the worker and drop every listener. In-flight queries settle with their fallback result. */
  dispose(): void {
    for (const settle of this.pending.values()) settle(null);
    for (const [seq, settle] of this.orderWaiters) settle({ seq, ok: false, reason: "invalid", beforeDay: 0 });
    this.orderWaiters.clear();
    this.orderFns.clear();
    this.haltFns.clear();
    this.worker?.terminate();
    this.worker = null;
    this.readyFns.clear();
    this.snapFns.clear();
    this.endFns.clear();
    this.checksumFns.clear();
    this.lagFns.clear();
    this.pending.clear();
    this.lagging = false;
  }

  /** Restore full PolityInfo objects from the worker's identity deltas (worker.ts encodePolities). */
  private decodePolities(list: PolityInfo[]): PolityInfo[] {
    const next = new Map<number, PolityInfo>();
    const out: PolityInfo[] = [];
    for (const w of list) {
      let p = w;
      if ((w as unknown as { dyn?: number }).dyn) {
        const base = this.polityCache.get(w.id);
        if (!base) continue; // cannot happen on the ordered, lossless channel; never show a husk
        p = {
          ...base,
          pop: w.pop,
          area: w.area,
          settlements: w.settlements,
          lume: w.lume,
          lumeIncome: w.lumeIncome,
          legitimacy: w.legitimacy,
          cohesion: w.cohesion,
          unrest: w.unrest,
        };
      }
      next.set(p.id, p);
      out.push(p);
    }
    this.polityCache = next;
    return out;
  }

  private setLagging(v: boolean): void {
    if (v === this.lagging) return;
    this.lagging = v;
    const ev = { lagging: v, lagDays: this.lagDays };
    for (const fn of this.lagFns) fn(ev);
  }

  private post(msg: MainToWorker): void {
    this.worker?.postMessage(msg);
  }

  private onMessage(msg: WorkerToMain): void {
    switch (msg.type) {
      case "ready":
        this.polityCache.clear();
        msg.snapshot.polities = this.decodePolities(msg.snapshot.polities);
        this.static = msg.static;
        this.simDay = msg.snapshot.day - 1;
        this.latest = msg.snapshot;
        for (const fn of this.readyFns) fn(msg);
        for (const fn of this.snapFns) fn(msg.snapshot);
        break;
      case "progress":
        this.simDay = msg.simDay;
        if (this.lagging && this.lastSent - this.simDay < MAX_LEAD_DAYS / 2) this.setLagging(false);
        break;
      case "snapshot":
        msg.snapshot.polities = this.decodePolities(msg.snapshot.polities);
        this.simDay = Math.max(this.simDay, msg.snapshot.day);
        this.latest = msg.snapshot;
        for (const fn of this.snapFns) fn(msg.snapshot);
        break;
      case "queryResult": {
        const r = this.pending.get(msg.qid);
        this.pending.delete(msg.qid);
        r?.(msg.result);
        break;
      }
      case "checksum":
        for (const fn of this.checksumFns) fn(msg);
        break;
      case "ended":
        this.ended = msg;
        for (const fn of this.endFns) fn(msg);
        break;
      case "orderResult": {
        const w = this.orderWaiters.get(msg.result.seq);
        this.orderWaiters.delete(msg.result.seq);
        w?.(msg.result);
        for (const fn of this.orderFns) fn(msg.result);
        break;
      }
      case "halted":
        this.simDay = Math.max(this.simDay, msg.day);
        for (const fn of this.haltFns) fn(msg);
        break;
      case "error":
        if (msg.fatal) this.fatal = msg.message;
        console.error(`[sim] worker ${msg.fatal ? "fatal " : ""}error: ${msg.message}`);
        break;
    }
  }
}

function fallbackResult(q: SimQuery): SimQueryResult {
  switch (q.kind) {
    case "at":
      return { kind: "at", hit: { cell: 0, lon: q.lon, lat: q.lat, owner: 0, cultureId: 0, settlementId: 0, settlementName: "", bandId: 0, terrain: 0 } };
    case "polity":
      return { kind: "polity", detail: null };
    case "lineage":
      return { kind: "lineage", detail: null };
    case "legacy":
      return { kind: "legacy", score: null };
    case "stats":
      return {
        kind: "stats",
        stats: { day: 0, polities: { band: 0, tribe: 0, chiefdom: 0, kingdom: 0, empire: 0 }, births: {}, settlements: [], pop: 0, checksum: 0 },
      };
    case "route":
      return { kind: "route", plan: { ok: false, points: [], pointKm: [], segments: [], totalKm: 0, etaDays: -1, arriveDay: -1 } };
    case "realm":
      return { kind: "realm", economy: null };
    case "orderLog":
      return { kind: "orderLog", log: [] };
  }
}
