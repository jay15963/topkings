/**
 * Simulation Web Worker host (docs/M1-SPEC.md §3). Owned by sim-world. Loaded by SimClient with
 * `new Worker(new URL("./worker.ts", import.meta.url), { type: "module" })`.
 *
 * Runs the Simulation in slices of ≤ WORKER_SLICE_MS, yielding through a MessageChannel so messages
 * (advance, release, query…) are handled between slices. Snapshots are built from a fixed buffer
 * pool (SNAPSHOT_POOL per buffer size) and transferred; the main thread returns them with "release".
 * If the pool is empty the worker waits for a release (never allocates beyond the pool).
 */
import {
  SIM_PROTOCOL_VERSION,
  SNAPSHOT_MIN_INTERVAL_MS,
  SNAPSHOT_POOL,
  SNAPSHOT_URGENT_INTERVAL_MS,
  WORKER_SLICE_MS,
  snapshotTransferables,
  type MainToWorker,
  type WorkerToMain,
} from "./protocol";
import { Simulation, type SnapshotPool } from "./Simulation";
import { CHECKPOINT_STEP_MS, CheckpointError } from "./save/checkpoint";
import { SIM_CELLS, type PolityInfo, type SettlementBlock, type SimCheckpoint, type SimSnapshot } from "./types";
import { fetchDataSource } from "./world";

const ctx = self as unknown as {
  postMessage(msg: WorkerToMain, transfer?: Transferable[]): void;
  onmessage: ((e: MessageEvent<MainToWorker>) => void) | null;
};

const now = () => performance.now();
/** Fog folds at most this often (wall ms). */
const FOG_INTERVAL_MS = 500;
/** Progress messages at most this often (wall ms). */
const PROGRESS_INTERVAL_MS = 16;

let sim: Simulation | null = null;
let target = 0;
let running = false;
let lastSnapAt = -1e9;
let lastFogAt = -1e9;
let lastProgressAt = -1e9;
let lastProgressDay = -2;
let snapshotOwed = false;
let endedSent = false;
/** M2a breakpoints: a halt was posted; advance targets are ignored until "haltAck". */
let haltPosted = false;
const pendingQueries: Extract<MainToWorker, { type: "query" }>[] = [];
/** M2a save/resume: checkpoint requests, answered between slices (the sim sits on a day boundary). */
const pendingCheckpoints: number[] = [];
/**
 * The checkpoint in flight (§2.12: no single worker step > 10 ms): it runs in steps of ≤
 * CHECKPOINT_STEP_MS across slices; meanwhile NO day is simulated and orders / dev scenarios wait in
 * `deferred` (the state must not change between its first and last step). Requests that arrive
 * meanwhile get the same checkpoint.
 */
let ckptJob: { rids: number[]; job: ReturnType<Simulation["beginCheckpoint"]> } | null = null;
const deferred: MainToWorker[] = [];

/**
 * Advance the checkpoint in flight by one step; post it when done. The protocol has no failure reply
 * yet, so an unsupported/failed save is reported as a NON-fatal error whose message starts with
 * `checkpoint:<rid>:` (SimClient resolves that request with null).
 */
function stepCheckpoint(s: Simulation): void {
  if (!ckptJob && pendingCheckpoints.length) {
    try {
      ckptJob = { rids: pendingCheckpoints.splice(0), job: s.beginCheckpoint() };
    } catch (err) {
      failCheckpoints(pendingCheckpoints.splice(0), err);
      return;
    }
  }
  const cur = ckptJob;
  if (!cur) return;
  let checkpoint: SimCheckpoint | null = null;
  try {
    checkpoint = cur.job.step(CHECKPOINT_STEP_MS, now);
  } catch (err) {
    ckptJob = null;
    failCheckpoints(cur.rids, err);
    flushDeferred();
    return;
  }
  if (!checkpoint) return;
  ckptJob = null;
  // Late requests (arrived while it was being written) share it: same day, same state.
  cur.rids.push(...pendingCheckpoints.splice(0));
  checkpoint.savedAt = Date.now(); // UI "salvo há 2 min" only; never read by the sim
  cur.rids.forEach((rid, i) => {
    const cp = i === cur.rids.length - 1 ? checkpoint : { ...checkpoint, state: checkpoint.state.slice(0), log: checkpoint.log.slice() };
    post({ type: "checkpoint", rid, checkpoint: cp }, [cp.state]);
  });
  flushDeferred();
}

function failCheckpoints(rids: number[], err: unknown): void {
  const why = err instanceof Error ? err.message : String(err);
  for (const rid of rids) post({ type: "error", message: `checkpoint:${rid}: ${why}`, fatal: false });
}

/** Orders / dev scenarios that waited for a checkpoint, in arrival order. */
function flushDeferred(): void {
  const list = deferred.splice(0);
  for (const m of list) handle(m);
}

// ---- buffer pool: SNAPSHOT_POOL buffers per size class; settlements blocks recycled ----
const FIELD_BYTES = SIM_CELLS * 4;
const FOG_BYTES = SIM_CELLS;
const CULTURE_BYTES = SIM_CELLS * 2;
const free = new Map<number, ArrayBuffer[]>();
const created = new Map<number, number>();
const freeSettlements: SettlementBlock[] = [];

const pool: SnapshotPool = {
  take(bytes) {
    const list = free.get(bytes);
    if (list && list.length) return list.pop() ?? null;
    const n = created.get(bytes) ?? 0;
    if (n >= SNAPSHOT_POOL) return null;
    created.set(bytes, n + 1);
    return new ArrayBuffer(bytes);
  },
  give(buf) {
    const b = buf.byteLength;
    if (b !== FIELD_BYTES && b !== FOG_BYTES && b !== CULTURE_BYTES) return;
    let list = free.get(b);
    if (!list) free.set(b, (list = []));
    if (list.length < SNAPSHOT_POOL) list.push(buf);
  },
  takeSettlements() {
    return freeSettlements.pop() ?? null;
  },
};

/** Can we build a snapshot now (the field buffer is the one that must be available)? */
function poolHasField(): boolean {
  const list = free.get(FIELD_BYTES);
  return (list?.length ?? 0) > 0 || (created.get(FIELD_BYTES) ?? 0) < SNAPSHOT_POOL;
}

/**
 * Release messages carry snapshotTransferables() order: field, culture?, fog?, then the 10
 * settlement arrays (id, lon, lat, stage, pop, polityId, cultureId, style, flags, foundedDay).
 */
function onRelease(buffers: ArrayBuffer[]): void {
  let head = buffers.length;
  if (buffers.length >= 10) {
    const s = buffers.slice(buffers.length - 10);
    const cap = s[0].byteLength / 4;
    const ok =
      Number.isInteger(cap) &&
      s[1].byteLength === cap * 4 &&
      s[2].byteLength === cap * 4 &&
      s[3].byteLength === cap &&
      s[4].byteLength === cap * 4 &&
      s[5].byteLength === cap * 2 &&
      s[6].byteLength === cap * 2 &&
      s[7].byteLength === cap &&
      s[8].byteLength === cap &&
      s[9].byteLength === cap * 8;
    if (ok) {
      head -= 10;
      if (freeSettlements.length < SNAPSHOT_POOL)
        freeSettlements.push({
          count: 0,
          id: new Uint32Array(s[0]),
          lon: new Float32Array(s[1]),
          lat: new Float32Array(s[2]),
          stage: new Uint8Array(s[3]),
          pop: new Float32Array(s[4]),
          polityId: new Uint16Array(s[5]),
          cultureId: new Uint16Array(s[6]),
          style: new Uint8Array(s[7]),
          flags: new Uint8Array(s[8]),
          foundedDay: new Float64Array(s[9]),
        });
    }
  }
  for (let i = 0; i < head; i++) pool.give(buffers[i]);
  if (snapshotOwed) schedule();
}

// ---- polity identity deltas on the wire (decoded by SimClient.decodePolities) ----
/**
 * Identity fields that rarely change. A polity whose identity equals the last one sent travels as a
 * compact entry (id + the changing numbers + `dyn: 1`); SimClient restores the full PolityInfo from
 * its cache. Worker messages are ordered and never dropped, so both caches stay in step.
 * Objects (flag, colours, label) compare by identity: the society/label writer reuse them until they change.
 */
const IDENTITY_KEYS = [
  "parentId", "lineageId", "cultureId", "languageId", "numeId", "stage", "birth", "bornDay", "root", "name",
  "shortName", "color", "colorOklch", "flag", "capitalId", "capitalLon", "capitalLat", "label",
] as const satisfies readonly (keyof PolityInfo)[];
type Identity = unknown[];
let sentIdentity = new Map<number, Identity>();

function encodePolities(list: PolityInfo[]): PolityInfo[] {
  const next = new Map<number, Identity>();
  const out: PolityInfo[] = new Array(list.length);
  for (let i = 0; i < list.length; i++) {
    const p = list[i];
    const prev = sentIdentity.get(p.id);
    const key: Identity = new Array(IDENTITY_KEYS.length);
    let same = !!prev;
    for (let k = 0; k < IDENTITY_KEYS.length; k++) {
      key[k] = p[IDENTITY_KEYS[k]];
      if (same && prev && prev[k] !== key[k]) same = false;
    }
    next.set(p.id, key);
    out[i] = same
      ? ({
          id: p.id,
          dyn: 1,
          pop: p.pop,
          area: p.area,
          settlements: p.settlements,
          lume: p.lume,
          lumeIncome: p.lumeIncome,
          legitimacy: p.legitimacy,
          cohesion: p.cohesion,
          unrest: p.unrest,
        } as unknown as PolityInfo)
      : p;
  }
  sentIdentity = next;
  return out;
}

function post(msg: WorkerToMain, transfer?: Transferable[]): void {
  ctx.postMessage(msg, transfer);
}

function sendSnapshot(s: Simulation, t: number): boolean {
  if (!poolHasField()) {
    snapshotOwed = true;
    return false;
  }
  const doFog = t - lastFogAt >= FOG_INTERVAL_MS;
  if (doFog) lastFogAt = t;
  const snap: SimSnapshot = s.buildSnapshot(pool, { fog: doFog, labels: false });
  snap.perf.lagDays = Math.max(0, target - s.day);
  snap.polities = encodePolities(snap.polities);
  lastSnapAt = t;
  snapshotOwed = false;
  post({ type: "snapshot", snapshot: snap }, snapshotTransferables(snap));
  return true;
}

// ---- the slice loop (MessageChannel yields to the event loop without the 4 ms setTimeout clamp) ----
const channel = typeof MessageChannel !== "undefined" ? new MessageChannel() : null;
if (channel) channel.port1.onmessage = () => slice();
let scheduled = false;
function schedule(): void {
  if (scheduled) return;
  scheduled = true;
  if (channel) channel.port2.postMessage(0);
  else setTimeout(slice, 0);
}

function slice(): void {
  scheduled = false;
  const s = sim;
  if (!s) return;
  // Queries first: they are cheap and the UI waits on them.
  while (pendingQueries.length) {
    const q = pendingQueries.shift();
    if (q) post({ type: "queryResult", qid: q.qid, result: s.query(q.query) });
  }
  // Checkpoints next: between slices the sim sits on a whole day (§2.15). In flight → no days run.
  if (ckptJob || pendingCheckpoints.length) {
    stepCheckpoint(s);
    if (ckptJob) {
      schedule();
      return;
    }
  }
  // Labels are recomputed between snapshots (keeps snapshot builds within budget).
  if (s.labelsStale) s.refreshLabels();
  let simulated = 0;
  if (s.day < target && !s.ended) {
    running = true;
    try {
      simulated = s.advance(target, WORKER_SLICE_MS, now);
    } catch (err) {
      running = false;
      post({ type: "error", message: err instanceof Error ? `${err.message}\n${err.stack ?? ""}` : String(err), fatal: true });
      return;
    }
  }
  const t = now();
  // M2a exact auto-pause (docs/M2-SPEC.md §3.3): stop on the breakpoint day, show it, wait for the ack.
  const h = s.halted;
  if (h && !haltPosted) {
    haltPosted = true;
    target = s.day;
    post({ type: "progress", simDay: s.day });
    lastProgressAt = t;
    lastProgressDay = s.day;
    if (!sendSnapshot(s, t)) snapshotOwed = true;
    post({ type: "halted", day: h.day, eventIds: h.eventIds.slice() });
  }
  if (simulated > 0 && (t - lastProgressAt >= PROGRESS_INTERVAL_MS || s.day >= target)) {
    lastProgressAt = t;
    lastProgressDay = s.day;
    post({ type: "progress", simDay: s.day });
  }
  // Snapshot cadence (§3): ≤ 10 Hz with ≥ 1 influence tick (or, once a dynasty rules, ≥ 1 new day,
  // §3.2: the battle card must see every battle day); ≤ 20 Hz when urgent; once when caught up.
  const caughtUp = s.day >= target || s.ended;
  const since = t - lastSnapAt;
  const worthy = s.ticksPending > 0 || s.daysPending > 0;
  if (
    (s.hasUrgent && since >= SNAPSHOT_URGENT_INTERVAL_MS) ||
    (worthy && since >= SNAPSHOT_MIN_INTERVAL_MS) ||
    (caughtUp && (worthy || s.hasUrgent || snapshotOwed) && since >= SNAPSHOT_URGENT_INTERVAL_MS)
  ) {
    sendSnapshot(s, t);
  } else if (caughtUp && (worthy || s.hasUrgent)) snapshotOwed = true;

  if (s.ended && !endedSent) {
    endedSent = true;
    if (lastProgressDay !== s.day) post({ type: "progress", simDay: s.day });
    sendSnapshot(s, t);
    const stats = s.query({ kind: "stats" });
    post({
      type: "ended",
      day: s.day,
      // The Legado is the dynasty's once one rules (M2), else the followed band's (M1).
      followLineage: s.crown.playerLineage || s.followLineage,
      stats: stats.kind === "stats" ? stats.stats : { day: s.day, polities: { band: 0, tribe: 0, chiefdom: 0, kingdom: 0, empire: 0 }, births: {}, settlements: [], pop: 0, checksum: 0 },
    });
  }
  running = !caughtUp;
  if (running) schedule();
  else if (snapshotOwed) setTimeout(() => schedule(), SNAPSHOT_URGENT_INTERVAL_MS);
}

/**
 * Build the Simulation: from the checkpoint when `init.restore` is given (§2.15), else from day 0
 * (with the dev fast-forward). A checkpoint that does not match this build (seed, protocol, codec
 * versions, a module without codec yet, corrupt bytes) is reported as a non-fatal error and the
 * world starts fresh.
 */
async function createSim(msg: Extract<MainToWorker, { type: "init" }>): Promise<Simulation> {
  const base = { seed: msg.seed, source: fetchDataSource(msg.basePath), replay: msg.replay };
  const cp: SimCheckpoint | undefined = msg.restore;
  if (cp) {
    try {
      return await Simulation.create({ ...base, restore: cp });
    } catch (err) {
      if (!(err instanceof CheckpointError)) throw err;
      post({ type: "error", message: `restore: ${err.message} — starting a new world`, fatal: false });
      return Simulation.create({ ...base, replay: undefined, startDay: msg.startDay });
    }
  }
  return Simulation.create({ ...base, startDay: msg.startDay });
}

ctx.onmessage = (e) => handle(e.data);

/** DEV ONLY scenarios (never in production builds: the bundler folds NODE_ENV). */
const DEV = process.env.NODE_ENV !== "production";

function handle(msg: MainToWorker): void {
  // While a checkpoint is being written the state must not change: orders wait for it.
  if (ckptJob && (msg.type === "order" || msg.type === "devScenario")) {
    deferred.push(msg);
    return;
  }
  switch (msg.type) {
    case "init":
      if (sim) return;
      void createSim(msg)
        .then((s) => {
          sim = s;
          s.onYear = (yearAS, checksum) => post({ type: "checksum", yearAS, checksum });
          target = Math.max(target, s.day);
          lastFogAt = now();
          const snapshot = s.buildSnapshot(pool, { fog: true });
          sentIdentity = new Map();
          snapshot.polities = encodePolities(snapshot.polities);
          lastSnapAt = now();
          post({ type: "ready", protocol: SIM_PROTOCOL_VERSION, static: s.staticInfo(), snapshot }, snapshotTransferables(snapshot));
          schedule();
        })
        .catch((err: unknown) => {
          post({ type: "error", message: err instanceof Error ? `${err.message}\n${err.stack ?? ""}` : String(err), fatal: true });
        });
      break;
    case "advance":
      if (haltPosted) break; // in flight before the main thread saw the halt: its clock is rewound
      if (msg.toDay > target) target = Math.floor(msg.toDay);
      if (sim && !running) schedule();
      break;
    // ---- M2a (docs/M2-SPEC.md §3) ----
    case "order":
      if (!sim) {
        post({ type: "orderResult", result: { seq: msg.env.seq, ok: false, reason: "invalid", beforeDay: 0 } });
        break;
      }
      // Messages are handled between slices: the sim sits on a whole day boundary here.
      post({ type: "orderResult", result: sim.submitOrder(msg.env) });
      snapshotOwed = true;
      schedule();
      break;
    case "checkpoint":
      pendingCheckpoints.push(msg.rid);
      if (sim) schedule();
      break;
    case "devScenario": {
      if (!DEV || !sim) break;
      const r = sim.devScenario(msg.scenario, { targetId: msg.targetId, terms: msg.terms });
      console.info(`[sim] dev scenario ${msg.scenario} on day ${sim.day + 1}: ${r.ok ? "ok" : `rejected (${r.reason})`}`);
      snapshotOwed = true;
      schedule();
      break;
    }
    case "setBreakpoints":
      sim?.setBreakpoints(msg.categories);
      break;
    case "haltAck":
      if (sim) sim.clearHalt();
      haltPosted = false;
      schedule();
      break;
    case "setFollow":
      sim?.setFollow(msg.polityId);
      lastFogAt = -1e9;
      snapshotOwed = true;
      schedule();
      break;
    case "setReveal":
      sim?.setReveal(msg.reveal);
      snapshotOwed = true;
      schedule();
      break;
    case "setView":
      if (sim && sim.setWantCulture(msg.wantCulture)) {
        snapshotOwed = true;
        schedule();
      }
      break;
    case "query":
      pendingQueries.push(msg);
      schedule();
      break;
    case "release":
      onRelease(msg.buffers);
      break;
  }
}
