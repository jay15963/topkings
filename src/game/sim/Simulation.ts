/**
 * The whole simulation in one object (docs/M1-SPEC.md §2): grid + influence field (sim-world) +
 * society (sim-society), the fixed per-day order, yearly checksums and snapshot building. Owned by
 * sim-world. Runs unchanged in the Worker (worker.ts) and headless in Node (scripts/sim/run.ts).
 *
 * Wall time is passed in (`now`) and only decides how many days fit in a slice — never what happens
 * in them (determinism). Fog/labels/snapshots are view state and never feed back into the sim.
 */
import { DAYS_PER_YEAR, START_YEAR_AS } from "../core/types";
import { mixSeed } from "../core/names";
import {
  BIRTH_EVENT_TYPES,
  INFLUENCE_EVERY_DAYS,
  SILENCE_DAY,
  SIM_CELLS,
  SIM_W,
  SETTLEMENT_FLAG,
  simCellOf,
  simLatOf,
  simLonOf,
  type BreakpointCategories,
  type ChronicleEvent,
  type CrownApi,
  type WarMode,
  type LineageId,
  type OrderEnvelope,
  type OrderRecord,
  type OrderResult,
  type PolityId,
  type PolityInfo,
  type SettlementBlock,
  type SimGrid,
  type SimQuery,
  type SimQueryResult,
  type SimSnapshot,
  type SimStatic,
  type SimWorldApi,
  type SocietyApi,
  type TerrainClass,
  type TransferFx,
  type WarAlert,
  type WarApi,
} from "./types";
import {
  createFogTracker,
  createInfluenceField,
  createLabelWriter,
  loadSimGrid,
  type FogTracker,
  type InfluenceFieldImpl,
  type LabelWriter,
  type SimDataSource,
} from "./world";
import { FNV_OFFSET } from "./world/math";
import { createSociety } from "./society";
import { createWar } from "./war";
import { createCrown } from "./crown";

/** Month start days of the year (GDD calendar; mirrors src/game/time/calendar.ts MONTH_START_DAY). */
const MONTH_START = new Uint8Array(DAYS_PER_YEAR);
for (const d of [0, 30, 60, 91, 122, 152, 183, 213, 243, 274, 304, 334]) MONTH_START[d] = 1;

/** Turn the shareable seed text into the master seed ("a7f3" ≡ "A7F3"). */
export function worldSeedOf(seedText: string): number {
  return mixSeed("topkings-mundo", seedText.trim().toUpperCase());
}

export interface SimulationOptions {
  /** Shareable seed text ("A7F3"). */
  seed: string;
  source: SimDataSource;
  /** Fast-forward to this day before the first snapshot (dev). */
  startDay?: number;
  /** Build the society (default: sim-society's createSociety). The harness may inject another. */
  societyFactory?: (world: SimWorldApi) => SocietyApi;
  /** Collect per-phase timings (harness). */
  profile?: boolean;
  /** M2a: player orders to re-apply, each right before its `beforeDay` (deterministic replay). */
  replay?: OrderRecord[];
}

/** Buffers the snapshot writer may reuse (returned by the main thread through "release"). */
export interface SnapshotPool {
  /** A buffer of exactly `bytes`, or null when the pool for that size is empty. */
  take(bytes: number): ArrayBuffer | null;
  give(buf: ArrayBuffer): void;
  /** A recycled settlements block (or null). */
  takeSettlements?(): SettlementBlock | null;
}

export interface SnapshotOptions {
  /** Fold the territory into the fog mask (worker: ≤ 2 Hz). Default true. */
  fog?: boolean;
  /** Recompute curved labels if anything changed (default true). */
  labels?: boolean;
}

/** Per-phase timings collected when `profile` is on (ms). */
export interface SimProfile {
  influence: number[];
  /** M2a: war.daily + crown.daily per day (ms). */
  war: number[];
  yearly: number[];
  monthly: number[];
  snapshot: number[];
  daysTimed: number;
  msTotal: number;
}

export class Simulation {
  /** Last fully simulated day (−1 before day 0 ran). */
  day = -1;
  followPolity: PolityId = 0;
  followLineage: LineageId = 0;
  reveal = false;
  wantCulture = false;
  /** Called after each simulated year with its checksum. */
  onYear: ((yearAS: number, checksum: number) => void) | null = null;
  /** Last yearly checksum. */
  lastChecksum = 0;
  readonly seedText: string;
  readonly seed: number;
  readonly society: SocietyApi;
  readonly grid: SimGrid;
  readonly field: InfluenceFieldImpl;
  readonly startDay: number;
  readonly profile: SimProfile | null;
  /** M2a: the military + economy machine (sim-war) and the will (sim-orders). */
  readonly war: WarApi;
  readonly crown: CrownApi;

  /** Events / transfers drained from the society since the last snapshot. */
  private pendingEvents: ChronicleEvent[] = [];
  private pendingTransfers: TransferFx[] = [];
  private urgent = false;
  private seq = 0;
  private ticksSinceSnapshot = 0;
  private yearsSinceSnapshot = 0;
  private yearsSinceCulture = 1;
  private labelsDirty = true;
  private sentCulturesRev = -1;
  private sentNumesKey = "";
  private lastCulture: Uint16Array | null = null;
  private fog: FogTracker;
  private fogDirty = true;
  private fogPending = false;
  private fogMode: "none" | "reveal" | "lineage" | "" = "";
  private labels: LabelWriter;
  private isLineage = new Uint8Array(65536);
  private settleCache: SettlementBlock | null = null;
  /** Settlement names as sent in snapshots (for "at" queries; never consumes the society's deltas). */
  private names = new Map<number, string>();
  private settleCacheDay = -2;
  // Perf (wall time; view only).
  private perfMsPerDay = 0;
  private perfMsPerTick = 0;
  private now: () => number = () => 0;
  private worldDay = 0;
  // ---- M2a: orders, breakpoints (docs/M2-SPEC.md §3) ----
  /** Replay records not applied yet, sorted by (beforeDay, seq). */
  private replay: OrderRecord[] = [];
  private replayAt = 0;
  private breakpoints = new Set<string>();
  /** Day after which a breakpoint fired (-1 = none): advance() stops there until clearHalt(). */
  private haltDay = -1;
  private haltEvents: number[] = [];
  private pendingAlerts: WarAlert[] = [];
  private sentRoutesOnce = false;
  private sentOccupationRev = -1;

  private constructor(opts: SimulationOptions, grid: SimGrid, field: InfluenceFieldImpl) {
    this.seedText = opts.seed.trim().toUpperCase() || "A7F3";
    this.seed = worldSeedOf(this.seedText);
    this.grid = grid;
    this.field = field;
    this.startDay = Math.max(0, Math.floor(opts.startDay ?? 0));
    this.profile = opts.profile ? { influence: [], war: [], yearly: [], monthly: [], snapshot: [], daysTimed: 0, msTotal: 0 } : null;
    const dayOf = () => this.worldDay;
    const world: SimWorldApi = {
      grid,
      field,
      seed: this.seed,
      seedText: this.seedText,
      get day() {
        return dayOf();
      },
    };
    this.society = (opts.societyFactory ?? createSociety)(world);
    const bridge = this.society.bridge ?? null;
    // The war module reads diplomacy through the crown, which is created right after it.
    let crownRef: CrownApi | null = null;
    const diplomacy = {
      atWar: (a: PolityId, b: PolityId) => crownRef?.atWar(a, b) ?? false,
      warBetween: (a: PolityId, b: PolityId) => crownRef?.warBetween(a, b) ?? 0,
      warsOf: (p: PolityId) => crownRef?.warsOf(p) ?? 0,
      weariness: (p: PolityId) => crownRef?.weariness(p) ?? 0,
      warMode: (w: number): WarMode => crownRef?.warMode(w) ?? "abstract",
      get playerPolity() {
        return crownRef?.playerPolity ?? 0;
      },
      get playerLineage() {
        return crownRef?.playerLineage ?? 0;
      },
    };
    this.war = createWar({ world, field, society: this.society, bridge, diplomacy });
    this.crown = createCrown({ world, field, society: this.society, bridge, war: this.war });
    crownRef = this.crown;
    if (opts.replay?.length) this.replay = opts.replay.slice().sort((a, b) => a.beforeDay - b.beforeDay || a.seq - b.seq);
    this.fog = createFogTracker(grid);
    this.labels = createLabelWriter();
  }

  static async create(opts: SimulationOptions): Promise<Simulation> {
    const grid = await loadSimGrid(opts.source);
    const field = createInfluenceField(grid);
    const sim = new Simulation(opts, grid, field);
    sim.society.init();
    sim.war.init();
    sim.crown.init();
    if (sim.startDay > 0) {
      // Silent fast-forward (dev ?day=): history happens, notices are dropped.
      while (sim.day < sim.startDay - 1 && !sim.ended) sim.stepDay(sim.day + 1);
      sim.pendingEvents.length = 0;
      sim.pendingTransfers.length = 0;
      sim.urgent = false;
    }
    return sim;
  }

  get ended(): boolean {
    return this.society.ended || this.day >= SILENCE_DAY;
  }

  /** True when a civ birth / transfer is waiting to be shown (snapshot soon). */
  get hasUrgent(): boolean {
    return this.urgent;
  }

  /** Influence ticks since the last snapshot. */
  get ticksPending(): number {
    return this.ticksSinceSnapshot;
  }

  get perf(): { msPerDay: number; msPerInfluenceTick: number } {
    return { msPerDay: this.perfMsPerDay, msPerInfluenceTick: this.perfMsPerTick };
  }

  /**
   * Simulate whole days up to floor(toDay) while now() − start < budgetMs. Returns the number of days
   * simulated. Never simulates past the Silêncio.
   */
  advance(toDay: number, budgetMs: number, now: () => number): number {
    this.now = now;
    const target = Math.min(Math.floor(toDay), SILENCE_DAY);
    const t0 = now();
    let n = 0;
    while (this.day < target && !this.ended && this.haltDay < 0) {
      this.stepDay(this.day + 1);
      n++;
      if ((n & 3) === 0 && now() - t0 >= budgetMs) break;
    }
    if (n > 0) {
      const ms = (now() - t0) / n;
      this.perfMsPerDay = this.perfMsPerDay ? this.perfMsPerDay * 0.9 + ms * 0.1 : ms;
    }
    return n;
  }

  /** One day in the fixed order of docs/M1-SPEC.md §2.3 + docs/M2-SPEC.md §2.3. */
  stepDay(d: number): void {
    const s = this.society;
    const prof = this.profile;
    this.worldDay = d;
    // 0. M2a: replayed player orders recorded before this day (live orders were applied on arrival).
    while (this.replayAt < this.replay.length && this.replay[this.replayAt].beforeDay <= d) {
      const r = this.replay[this.replayAt++];
      this.crown.submit({ seq: r.seq, order: r.order }, r.beforeDay);
    }
    s.daily(d);
    {
      const t0 = prof ? this.now() : 0;
      this.war.daily(d);
      this.crown.daily(d);
      if (prof) prof.war.push(this.now() - t0);
    }
    if (d % INFLUENCE_EVERY_DAYS === 0) {
      const t0 = this.now();
      s.fillEmitters(this.field.sink());
      this.field.step(d);
      s.afterInfluence(d);
      this.war.afterInfluence(d);
      const ms = this.now() - t0;
      this.perfMsPerTick = this.perfMsPerTick ? this.perfMsPerTick * 0.95 + ms * 0.05 : ms;
      if (prof) prof.influence.push(ms);
      this.ticksSinceSnapshot++;
      this.drainSociety(d);
    } else if (this.breakpoints.size) this.drainSociety(d); // M2a: exact halts need the same day's events
    const doy = d % DAYS_PER_YEAR;
    if (MONTH_START[doy]) {
      const t0 = prof ? this.now() : 0;
      s.monthly(d);
      this.war.monthly(d);
      this.crown.monthly(d);
      if (prof) prof.monthly.push(this.now() - t0);
    }
    if (doy === 0) {
      const t0 = prof ? this.now() : 0;
      s.yearly(d);
      this.war.yearly(d);
      this.crown.yearly(d);
      // M2a modules fold after the society (the no-op stubs return h unchanged: M1 checksums hold).
      const h = this.crown.checksum(this.war.checksum(s.checksum(this.field.checksum(FNV_OFFSET)))) >>> 0;
      this.lastChecksum = h;
      if (prof) prof.yearly.push(this.now() - t0);
      this.yearsSinceSnapshot++;
      this.yearsSinceCulture++;
      this.labelsDirty = true;
      this.drainSociety(d);
      this.day = d;
      this.onYear?.(START_YEAR_AS - d / DAYS_PER_YEAR, h);
    }
    this.day = d;
  }

  private drainSociety(day: number): void {
    const ev = this.society.drainEvents();
    const bp = this.breakpoints;
    const lineage = this.crown.playerLineage || this.followLineage;
    if (ev.length) {
      for (const e of ev) {
        this.pendingEvents.push(e);
        if (BIRTH_EVENT_TYPES.includes(e.type)) this.urgent = true;
        if (bp.size && lineage && bp.has(e.category) && e.lineages.includes(lineage)) this.halt(day, e.id);
      }
    }
    const al = this.war.drainAlerts();
    if (al.length) {
      for (const a of al) {
        this.pendingAlerts.push(a);
        this.urgent = true;
        if (bp.has(a.category)) this.halt(day, 0);
      }
    }
    const tr = this.society.drainTransfers();
    if (tr.length) {
      for (const t of tr) this.pendingTransfers.push(t);
      this.urgent = true;
      this.labelsDirty = true;
    }
  }

  private halt(day: number, eventId: number): void {
    if (this.haltDay < 0) this.haltDay = day;
    if (eventId) this.haltEvents.push(eventId);
    this.urgent = true;
  }

  // ---- M2a: orders and breakpoints (docs/M2-SPEC.md §3) ----

  /**
   * A player order arrives between two days (the worker handles messages only between slices, so the
   * sim sits on a whole day): it takes effect before day `day + 1` and is recorded for replays.
   */
  submitOrder(env: OrderEnvelope): OrderResult {
    if (this.ended) return { seq: env.seq, ok: false, reason: "ended", beforeDay: this.day + 1 };
    const r = this.crown.submit(env, this.day + 1);
    if (r.ok) this.urgent = true; // show the effect right away (even while paused)
    return r;
  }

  /** Leis do Tempo categories that pause (from the main thread). View state: never changes WHAT happens. */
  setBreakpoints(categories: BreakpointCategories): void {
    this.breakpoints = new Set(categories);
  }

  /** The day a breakpoint fired and the events that fired it (null = running freely). */
  get halted(): { day: number; eventIds: number[] } | null {
    return this.haltDay < 0 ? null : { day: this.haltDay, eventIds: this.haltEvents };
  }

  /** The main thread handled the halt: days may run again. */
  clearHalt(): void {
    this.haltDay = -1;
    this.haltEvents = [];
  }

  setFollow(polityId: PolityId): void {
    this.followPolity = polityId;
    this.followLineage = polityId ? this.society.lineageOf(polityId) : 0;
    this.fogDirty = true;
  }

  setReveal(reveal: boolean): void {
    if (reveal === this.reveal) return;
    this.reveal = reveal;
    this.fogDirty = true;
  }

  staticInfo(): SimStatic {
    return { seed: this.seedText, startDay: this.startDay, ...this.society.staticInfo() };
  }

  private ownerChanges = new Int32Array(4096);
  /** Drain the field's owner journal into `ownerChanges`; returns the count. */
  private collectOwnerChanges(): number {
    let n = 0;
    this.field.drainOwnerChanges((c) => {
      if (n === this.ownerChanges.length) {
        const b = new Int32Array(n * 2);
        b.set(this.ownerChanges);
        this.ownerChanges = b;
      }
      this.ownerChanges[n++] = c;
    });
    return n;
  }

  /** Fog mask for the next snapshot, or null when unchanged (writes into `buf`). */
  private writeFog(buf: () => Uint8Array | null, fold: boolean): Uint8Array | null {
    const mode = this.reveal || !this.followLineage ? (this.reveal ? "reveal" : "none") : "lineage";
    if (mode !== "lineage") {
      if (fold) this.collectOwnerChanges();
      if (this.fogMode === mode && !this.fogDirty) return null;
      const out = buf();
      if (!out) return null;
      this.fogMode = mode;
      this.fogDirty = false;
      out.fill(255);
      return out;
    }
    let full = this.fogMode !== "lineage" || this.fogDirty;
    let changed = full || this.fogPending;
    if (this.fog.lineage !== this.followLineage) {
      this.fog.setLineage(this.followLineage);
      changed = full = true;
    }
    if (fold || changed) {
      const lin = this.isLineage;
      lin.fill(0);
      for (const p of this.society.polities()) if (this.society.lineageOf(p.id) === this.followLineage) lin[p.id] = 1;
      const n = this.collectOwnerChanges();
      if (full ? this.fog.update(this.field.owner, lin) : this.fog.update(this.field.owner, lin, this.ownerChanges, n)) changed = true;
    }
    if (!changed) return null;
    const out = buf();
    if (!out) {
      // No fog buffer free: send it with a later snapshot.
      this.fogPending = true;
      return null;
    }
    this.fogPending = false;
    this.fogMode = "lineage";
    this.fogDirty = false;
    out.set(this.fog.seen);
    return out;
  }

  /** True when curved labels are stale (a year passed or land was transferred). */
  get labelsStale(): boolean {
    return this.labelsDirty;
  }

  /** Recompute curved labels (~2 ms); the worker calls it between snapshots so they stay cheap. */
  refreshLabels(polities: PolityInfo[] = this.society.polities()): void {
    this.labels.compute(this.field.owner, polities);
    this.labelsDirty = false;
  }

  /**
   * Culture cells travel only while the Culturas mode wants them (M1-SPEC §3 setView). Turning it on
   * forces a full resend on the next snapshot. Returns true when a snapshot should follow.
   */
  setWantCulture(want: boolean): boolean {
    if (want === this.wantCulture) return false;
    this.wantCulture = want;
    if (want) {
      this.lastCulture = null;
      this.yearsSinceCulture = 1;
    }
    return want;
  }

  /** Build a snapshot of the current state (buffers from the pool when available). */
  buildSnapshot(pool: SnapshotPool | null, opts: SnapshotOptions = {}): SimSnapshot {
    const t0 = this.profile ? this.now() : 0;
    const take = (bytes: number) => pool?.take(bytes) ?? (pool ? null : new ArrayBuffer(bytes));
    const fieldBuf = take(SIM_CELLS * 4) ?? new ArrayBuffer(SIM_CELLS * 4);
    const field = new Uint8Array(fieldBuf);
    const dirty = this.field.writeTexture(field);
    const day = Math.max(0, this.day);
    const s = this.society;

    // Fog (view state).
    const fog = this.writeFog(() => {
      const b = take(SIM_CELLS);
      return b ? new Uint8Array(b) : null;
    }, opts.fog !== false);

    // Culture cells: only in Culturas mode, when changed, at most once per simulated year (the
    // first snapshot always carries them so the renderer has a baseline).
    let culture: Uint16Array | null = null;
    if (this.yearsSinceCulture > 0 && (this.wantCulture || !this.lastCulture)) {
      const cf = s.cultureField;
      const last = this.lastCulture;
      let differs = !last;
      if (last) {
        for (let i = 0; i < SIM_CELLS; i++)
          if (last[i] !== cf[i]) {
            differs = true;
            break;
          }
      }
      if (differs) {
        const b = take(SIM_CELLS * 2);
        if (b) {
          culture = new Uint16Array(b);
          culture.set(cf);
          if (!this.lastCulture) this.lastCulture = new Uint16Array(SIM_CELLS);
          this.lastCulture.set(cf);
          this.yearsSinceCulture = 0;
        }
      } else this.yearsSinceCulture = 0;
    }

    // Polities + curved labels.
    const raw = s.polities();
    if (this.labelsDirty && opts.labels !== false) this.refreshLabels(raw);
    const polities: PolityInfo[] = raw.map((p) => ({ ...p, label: this.labels.get(p.id) }));

    // Identity lists only when they changed.
    const rev = s.culturesRev;
    const sendCultures = rev !== this.sentCulturesRev;
    this.sentCulturesRev = rev;
    let numes = null;
    if (sendCultures || this.yearsSinceSnapshot > 0) {
      const list = s.numes();
      let key = `${list.length}`;
      for (const n of list) key += `|${n.id}:${n.state}:${Math.round(n.vigor * 20)}:${n.polityIds.length}`;
      if (key !== this.sentNumesKey) {
        this.sentNumesKey = key;
        numes = list;
      }
    }

    const prevSeq = this.seq;
    const settlements = s.writeSettlements(pool?.takeSettlements?.() ?? null);
    const settlementNames = s.settlementNamesSince(prevSeq);
    for (const n of settlementNames) this.names.set(n.id, n.name);
    const snap: SimSnapshot = {
      seq: ++this.seq,
      day,
      yearAS: START_YEAR_AS - Math.floor(day / DAYS_PER_YEAR),
      field,
      dirty,
      culture,
      fog,
      polities,
      settlements,
      settlementNames,
      cultures: sendCultures ? s.cultures() : null,
      languages: sendCultures ? s.languages() : null,
      numes,
      nascentes: s.nascentes(),
      clock: s.clock(),
      events: this.pendingEvents,
      transfers: this.pendingTransfers,
      arrivals: s.arrivals ? s.arrivals() : [],
      follow: { polityId: this.followPolity, lineageId: this.followLineage },
      perf: { msPerDay: this.perfMsPerDay, msPerInfluenceTick: this.perfMsPerTick, lagDays: 0 },
      ...this.crownSnapshot(take),
    };
    this.pendingEvents = [];
    this.pendingAlerts = [];
    this.pendingTransfers = [];
    this.urgent = false;
    this.ticksSinceSnapshot = 0;
    this.yearsSinceSnapshot = 0;
    if (this.profile) this.profile.snapshot.push(this.now() - t0);
    return snap;
  }

  /**
   * M2a snapshot fields (docs/M2-SPEC.md §3.2). The occupation plane travels only when it changed
   * (and never while the stub's rev stays 0 after the first one is skipped: no dead 1 MB per snapshot).
   */
  private crownSnapshot(take: (bytes: number) => ArrayBuffer | null): Partial<SimSnapshot> {
    const war = this.war;
    const crown = this.crown;
    let occupation: Uint16Array | null = null;
    if (war.occupationRev !== 0 && war.occupationRev !== this.sentOccupationRev) {
      const b = take(SIM_CELLS * 2);
      if (b) {
        occupation = new Uint16Array(b);
        occupation.set(war.occupation);
        this.sentOccupationRev = war.occupationRev;
      }
    }
    const routes = war.drainRoutes(!this.sentRoutesOnce);
    this.sentRoutesOnce = true;
    const player = crown.playerPolity;
    return {
      armies: war.armies(crown.playerLineage || this.followLineage),
      armyRoutes: routes,
      battles: war.battles(),
      sieges: war.sieges(),
      wars: crown.wars(),
      alerts: this.pendingAlerts,
      peaceOffers: crown.peaceOffers(),
      occupation,
      realm: player ? war.economy(player) : null,
      dynasty: crown.dynasty(),
    };
  }

  /** Settlements for queries (cached per day; never the transferred block). */
  private querySettlements(): SettlementBlock {
    if (this.settleCacheDay !== this.day || !this.settleCache) {
      this.settleCache = this.society.writeSettlements(this.settleCache);
      this.settleCacheDay = this.day;
    }
    return this.settleCache;
  }

  query(q: SimQuery): SimQueryResult {
    switch (q.kind) {
      case "at": {
        const cell = simCellOf(q.lon, q.lat);
        const st = this.querySettlements();
        const cx = cell % SIM_W;
        const cy = (cell - cx) / SIM_W;
        let best = 0;
        let bestD = 1.5 * 1.5;
        let band = 0;
        let bandD = 3 * 3;
        for (let i = 0; i < st.count; i++) {
          const sc = simCellOf(st.lon[i], st.lat[i]);
          const sx = sc % SIM_W;
          const sy = (sc - sx) / SIM_W;
          let dx = Math.abs(sx - cx);
          if (dx > SIM_W / 2) dx = SIM_W - dx;
          const d2 = dx * dx + (sy - cy) * (sy - cy);
          if (d2 <= bestD) {
            bestD = d2;
            best = st.id[i];
          }
          if (st.flags[i] & SETTLEMENT_FLAG.mobile && d2 <= bandD) {
            bandD = d2;
            band = st.polityId[i];
          }
        }
        const name = best ? (this.names.get(best) ?? "") : "";
        return {
          kind: "at",
          hit: {
            cell,
            lon: simLonOf(cell),
            lat: simLatOf(cell),
            owner: this.field.owner[cell],
            cultureId: this.society.cultureField[cell],
            settlementId: best,
            settlementName: name,
            bandId: band,
            terrain: this.grid.terrain[cell] as TerrainClass,
          },
        };
      }
      case "polity":
        return { kind: "polity", detail: this.society.polityDetail(q.id) };
      case "lineage":
        return { kind: "lineage", detail: this.society.lineageDetail(q.lineageId) };
      case "legacy":
        return { kind: "legacy", score: this.society.legacy(q.lineageId) };
      case "stats":
        return { kind: "stats", stats: { ...this.society.stats(), checksum: this.lastChecksum } };
      case "route":
        return { kind: "route", plan: this.war.plan({ armyId: q.armyId, toLon: q.toLon, toLat: q.toLat }, Math.max(0, this.day)) };
      case "realm":
        return { kind: "realm", economy: this.war.economy(q.id) };
      case "orderLog":
        return { kind: "orderLog", log: this.crown.orderLog().slice() };
    }
  }
}
