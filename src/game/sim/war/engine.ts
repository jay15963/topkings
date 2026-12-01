/**
 * The war machine (docs/M2-SPEC.md §2.4–2.10), owned by sim-war: unit slot store (SoA typed arrays,
 * ids monotonic, iteration in id order), HPA* plans with a work budget for the AI, marching along
 * string-pulled waypoints, zones of control (spatial hash), postures Marcha/Defender (+ Seguir),
 * food, battles (bubble, reinforcements, daily Lanchester, acts, reserves, retreat, pursuit), the
 * realm economy, snapshots (`armies(viewer)` with view-only `seen`, route deltas, alerts), checksum
 * and save/resume.
 *
 * Spectator mode (no dynasty ever): `active` stays false, every phase returns at once and the
 * checksum folds nothing → the M1 history is bit-identical. Everything below is deterministic:
 * seeded streams per (purpose, id, day), fixed iteration order, + − × ÷ sqrt in state code (the
 * heading for the snapshot uses atan2: view only).
 */
import { createRng, mixSeed } from "../../core/names";
import {
  AI_REPLAN_MIN_DAYS,
  ARMY_FLAG,
  ARMY_FOOD_DAYS,
  BATTLE_BUBBLE_ZOC,
  BATTLE_MAX_DAYS,
  EMBARK_DAYS,
  EMBARKED_DEFENSE,
  FOCUS_LABEL,
  MAX_ARMIES_BY_STAGE,
  MAX_COLONISTS_PER_REALM,
  MAX_UNITS_WORLD,
  MANPOWER_SHARE,
  MIN_ARMY_MEN,
  ORDER_COST,
  PLAN_BUDGET_CARRY,
  PLAN_BUDGET_PER_DAY,
  POSTURES,
  RIVER_CROSS_DAYS,
  SIM_CELLS,
  SIM_H,
  SIM_W,
  STARVING_LOSS_PER_DAY,
  TERRAIN,
  marchKmPerDay,
  simCellOf,
  simLatOf,
  simLonOf,
  zocKm,
  type ArmyInfo,
  type ArmyRoute,
  type BattleInfo,
  type BattleOutcome,
  type BattleSide,
  type ChronicleEvent,
  type LineageId,
  type Order,
  type OrderRejectReason,
  type PeaceTerms,
  type PolityId,
  type Posture,
  type RealmEconomy,
  type SettlementFocus,
  type RouteQuery,
  type RoutePlan,
  type RouteSegment,
  type RouteSegmentKind,
  type StateCodec,
  type StateReader,
  type StateWriter,
  type TerrainClass,
  type WarAlert,
  type WarContext,
} from "../types";
import type { WarBridge } from "../society/bridge";
import { GraphReader, GraphWriter } from "../society/codec";
import { clamp, dcosDeg, fnv, kmBetween, KM_PER_DEG, wrapDLon } from "../society/dmath";
import { yearPhrase } from "../society/naming";
import { FOCUS_CODE, FOCUS_OF_CODE, foldEcon, newEconRec, raiseCost, refillMonth, settlementIncome, upkeepOf, type EconRec } from "./economy";
import { battleName, battlePlace, emPlace, hostName, menPt } from "./names";
import { CK_BIG_RIVER, CK_SEA, PathPlanner } from "./path";

type Result = { ok: boolean; reason?: OrderRejectReason; createdId?: number };

const DAYS_PER_YEAR = 365;
const MAX = MAX_UNITS_WORLD;
/** Movement sub-step (km): a unit re-reads its cell's speed and transitions at least this often. */
const SUB_KM = 12;
const RETREAT_DAYS = 5;
const DRAW_DISENGAGE_DAYS = 3;
/** A draw sends home the side whose morale trails by more than this. */
const DRAW_RETREAT_MORALE = 0.05;
/** At BATTLE_MAX_DAYS a side ahead in morale by at least this wins the field (else a draw). */
const DECIDE_MORALE_GAP = 0.12;
/** Units below this many men are destroyed. */
const DEAD_MEN = 100;
const SEEN_KM = 300;
/** Lazy legs: abstract hops refined per leg for AI plans. */
const LAZY_HOPS = 3;
/** Spatial hash buckets of 4×4 cells. */
const HB = 4;
const HW = SIM_W / HB;
const HH = SIM_H / HB;
/** View-only "seen" bins of 8×8 cells. */
const VB = 8;
const VW = SIM_W / VB;
const VH = SIM_H / VB;

/** City focus entries pack the owner with the code (a focus never survives a change of owner). */
function focusCode(v: number): number {
  return v & 7;
}
function focusOwner(v: number): number {
  return v >>> 3;
}

const POSTURE_CODE: Record<Posture, number> = { marcha: 0, defender: 1, guardar: 2, saquear: 3, seguir: 4 };

/** Per-unit committed route. Points lon-unwrapped (first = where the unit stood). */
interface RouteRec {
  px: number[];
  py: number[];
  pkm: number[];
  seg: number;
  segKm: number;
  /** Abstract cells still to refine (AI lazy legs). */
  pending: number[];
  destLon: number;
  destLat: number;
  plan: RoutePlan;
}

interface SideRec {
  polities: number[];
  armies: number[];
  menStart: number;
  reserves: number;
  morale: number;
  losses: number;
  committed: boolean;
  retreating: boolean;
}

interface BattleRec {
  id: number;
  warId: number;
  cell: number;
  lon: number;
  lat: number;
  radiusKm: number;
  startDay: number;
  days: number;
  terrain: number;
  river: boolean;
  name: string;
  side: SideRec[];
  ended: boolean;
  outcome: BattleOutcome;
  log: { day: number; men: [number, number]; losses: [number, number]; morale: [number, number] }[];
}

interface PlanReq {
  slot: number;
  armyId: number;
  toLon: number;
  toLat: number;
  day: number;
}

/** All mutable sim state of the war module (saved whole by the codec). */
interface WarState {
  active: boolean;
  nextArmyId: number;
  nextBattleId: number;
  budget: number;
  revCounter: number;
  used: Uint8Array;
  id: Int32Array;
  kind: Uint8Array;
  polity: Int32Array;
  men: Float64Array;
  menMax: Float64Array;
  morale: Float64Array;
  quality: Float64Array;
  food: Float64Array;
  posture: Uint8Array;
  targetArmy: Int32Array;
  targetSettlement: Int32Array;
  flags: Int32Array;
  lon: Float64Array;
  lat: Float64Array;
  cell: Int32Array;
  home: Int32Array;
  raised: Int32Array;
  battle: Int32Array;
  retreatUntil: Int32Array;
  wait: Float64Array;
  routeRev: Int32Array;
  routeKm: Float64Array;
  speed: Float64Array;
  arriveDay: Float64Array;
  ordinal: Int32Array;
  lastPlan: Int32Array;
  /** People taken from the home settlement when raised (disband gives 80 % of it back). */
  drawn: Float64Array;
  /** Slots in id order. */
  order: number[];
  names: string[];
  routes: (RouteRec | null)[];
  queue: PlanReq[];
  battles: BattleRec[];
  /**
   * Battles that ended today or yesterday (BattleInfo copies). battles() lists them by DAY, not by
   * caller, so the AI (which reads battles() too) sees the same thing whatever the snapshot cadence.
   */
  ended: { day: number; info: BattleInfo }[];
  econ: Map<number, EconRec>;
  focus: Map<number, number>;
  /** warId → [battles won by side of polity attackers…] tally: [won by first-side-polity's war attackers, other, total]. */
  tally: Map<number, number[]>;
  month: number;
  occupationRev: number;
  /** Planner LRU cache (affects AI routes: part of the state). */
  pathCache: Map<number, Int32Array>;
  /** Battles fought per place name (ordinal names: "Segunda Batalha de …"). */
  battleSites: Map<string, number>;
}

function newState(): WarState {
  return {
    active: false,
    nextArmyId: 1,
    nextBattleId: 1,
    budget: 0,
    revCounter: 0,
    used: new Uint8Array(MAX),
    id: new Int32Array(MAX),
    kind: new Uint8Array(MAX),
    polity: new Int32Array(MAX),
    men: new Float64Array(MAX),
    menMax: new Float64Array(MAX),
    morale: new Float64Array(MAX),
    quality: new Float64Array(MAX),
    food: new Float64Array(MAX),
    posture: new Uint8Array(MAX),
    targetArmy: new Int32Array(MAX),
    targetSettlement: new Int32Array(MAX),
    flags: new Int32Array(MAX),
    lon: new Float64Array(MAX),
    lat: new Float64Array(MAX),
    cell: new Int32Array(MAX),
    home: new Int32Array(MAX),
    raised: new Int32Array(MAX),
    battle: new Int32Array(MAX),
    retreatUntil: new Int32Array(MAX),
    wait: new Float64Array(MAX),
    routeRev: new Int32Array(MAX),
    routeKm: new Float64Array(MAX),
    speed: new Float64Array(MAX),
    arriveDay: new Float64Array(MAX),
    ordinal: new Int32Array(MAX),
    lastPlan: new Int32Array(MAX).fill(-99999),
    drawn: new Float64Array(MAX),
    order: [],
    names: new Array<string>(MAX).fill(""),
    routes: new Array<RouteRec | null>(MAX).fill(null),
    queue: [],
    battles: [],
    ended: [],
    econ: new Map(),
    focus: new Map(),
    tally: new Map(),
    month: 0,
    occupationRev: 0,
    pathCache: new Map(),
    battleSites: new Map(),
  };
}

const EMPTY_ALERTS: WarAlert[] = [];
const EMPTY_ROUTES: ArmyRoute[] = [];
const EMPTY_BATTLES: BattleInfo[] = [];

function yearASOf(day: number): number {
  return 4000 - Math.floor(day / DAYS_PER_YEAR);
}

/** Local km between two lon/lat points (lon may be unwrapped). */
function segKm(lonA: number, latA: number, lonB: number, latB: number): number {
  const dx = (lonB - lonA) * KM_PER_DEG * dcosDeg((latA + latB) * 0.5);
  const dy = (latB - latA) * KM_PER_DEG;
  return Math.sqrt(dx * dx + dy * dy);
}

/** Unwrapped lon of a unit along its route. */
function routeLon(r: RouteRec): number {
  const i = r.seg;
  if (i >= r.px.length - 1) return r.px[r.px.length - 1];
  const len = r.pkm[i + 1] - r.pkm[i];
  return r.px[i] + (r.px[i + 1] - r.px[i]) * (len > 0 ? r.segKm / len : 0);
}

function wrapLon(lon: number): number {
  return wrapDLon(lon);
}

/** Scratch of the movement integrator (live and dry runs share the code). */
interface MoveScratch {
  seg: number;
  segKm: number;
  routeKm: number;
  cell: number;
  wait: number;
  emb: boolean;
  lon: number;
  lat: number;
  food: number;
  days: number;
  stoppedByZoc: boolean;
  arrived: boolean;
}

export class WarEngine {
  readonly ctx: WarContext;
  readonly bridge: WarBridge | null;
  readonly planner: PathPlanner;
  S: WarState = newState();
  readonly occupation = new Uint16Array(SIM_CELLS);
  private seed: number;
  private slotOf = new Map<number, number>();
  // view-only
  private sentRev = new Int32Array(MAX);
  private sentName: string[] = new Array<string>(MAX).fill("");
  private sentId = new Int32Array(MAX);
  private alerts: WarAlert[] = [];
  private seenMask = new Uint8Array(VW * VH);
  private seenDay = -999;
  private seenViewer = -1;
  private viewerPol = new Uint8Array(65536);
  // spatial hash (rebuilt daily)
  private hHead = new Int32Array(HW * HH).fill(-1);
  private hNext = new Int32Array(MAX).fill(-1);
  private hUsed = new Int32Array(MAX);
  private hUsedN = 0;
  private mv: MoveScratch = { seg: 0, segKm: 0, routeKm: 0, cell: 0, wait: 0, emb: false, lon: 0, lat: 0, food: 0, days: 0, stoppedByZoc: false, arrived: false };
  /** Profile (harness; view only). */
  readonly prof = { playerPlanMs: [] as number[], planWork: 0 };
  now: () => number = () => 0;

  constructor(ctx: WarContext) {
    this.ctx = ctx;
    this.bridge = (ctx.bridge as WarBridge | null) ?? null;
    this.planner = new PathPlanner(ctx.world.grid);
    this.seed = mixSeed(ctx.world.seedText, ctx.world.seed, "war");
  }

  init(): void {
    if (!this.bridge) return;
    this.planner.build();
    this.S.pathCache = this.planner.cache;
  }

  // ===========================================================================================
  // Activation (first dynasty) and hooks into the society
  // ===========================================================================================

  private checkActive(): boolean {
    if (this.S.active) return true;
    const d = this.ctx.diplomacy;
    if (!this.bridge || !(d.playerPolity || d.playerLineage)) return false;
    this.S.active = true;
    this.installHooks();
    return true;
  }

  private installHooks(): void {
    const b = this.bridge;
    if (!b) return;
    const dip = this.ctx.diplomacy;
    b.setWarTerms((polity, sid, cell) => {
      void sid;
      const w = dip.weariness(polity);
      const g = this.garrisonMen(polity, cell);
      return -10 * w + 0.3 * Math.min(5, g / 1000);
    });
    b.setCapFocus((sid) => {
      const v = this.S.focus.get(sid);
      if (v === undefined || focusCode(v) !== FOCUS_CODE.crescer) return 1;
      const st = b.raw(sid);
      return st && st.polity === focusOwner(v) ? 1.1 : 1;
    });
  }

  // ===========================================================================================
  // Slot store
  // ===========================================================================================

  private alloc(): number {
    const S = this.S;
    for (let s = 0; s < MAX; s++) if (!S.used[s]) return s;
    return -1;
  }

  private spawn(kind: number, polity: number, men: number, cell: number, lon: number, lat: number, day: number, home: number, quality: number, name: string, ordinal: number): number {
    const S = this.S;
    const s = this.alloc();
    if (s < 0) return -1;
    const id = S.nextArmyId++;
    S.used[s] = 1;
    S.id[s] = id;
    S.kind[s] = kind;
    S.polity[s] = polity;
    S.men[s] = men;
    S.menMax[s] = men;
    S.morale[s] = 1;
    S.quality[s] = quality;
    S.food[s] = ARMY_FOOD_DAYS;
    S.posture[s] = POSTURE_CODE.marcha;
    S.targetArmy[s] = 0;
    S.targetSettlement[s] = 0;
    S.flags[s] = 0;
    S.lon[s] = lon;
    S.lat[s] = lat;
    S.cell[s] = cell;
    S.home[s] = home;
    S.raised[s] = day;
    S.battle[s] = 0;
    S.retreatUntil[s] = 0;
    S.wait[s] = 0;
    S.routeRev[s] = 0;
    S.routeKm[s] = 0;
    S.speed[s] = 0;
    S.arriveDay[s] = -1;
    S.ordinal[s] = ordinal;
    S.lastPlan[s] = -99999;
    S.names[s] = name;
    S.routes[s] = null;
    S.order.push(s);
    this.slotOf.set(id, s);
    this.sentRev[s] = 0;
    this.sentName[s] = "";
    this.sentId[s] = 0;
    return s;
  }

  private kill(s: number): void {
    const S = this.S;
    S.used[s] = 0;
    this.slotOf.delete(S.id[s]);
    const i = S.order.indexOf(s);
    if (i >= 0) S.order.splice(i, 1);
    S.routes[s] = null;
    for (let k = S.queue.length - 1; k >= 0; k--) if (S.queue[k].slot === s) S.queue.splice(k, 1);
  }

  private slot(armyId: number): number {
    const s = this.slotOf.get(armyId);
    return s === undefined ? -1 : s;
  }

  private armiesOf(polity: number, kind: number): number {
    const S = this.S;
    let n = 0;
    for (const s of S.order) if (S.polity[s] === polity && S.kind[s] === kind) n++;
    return n;
  }

  private nextOrdinal(polity: number): number {
    const S = this.S;
    for (let o = 1; o < 32; o++) {
      let used = false;
      for (const s of S.order) if (S.polity[s] === polity && S.kind[s] === 0 && S.ordinal[s] === o) used = true;
      if (!used) return o;
    }
    return 32;
  }

  // ===========================================================================================
  // Relations
  // ===========================================================================================

  hostile(a: number, b: number): boolean {
    if (a === b) return false;
    const d = this.ctx.diplomacy;
    if (!d.atWar(a, b)) return false;
    return d.warMode(d.warBetween(a, b)) === "real";
  }

  private isPlayerDriven(s: number): boolean {
    return this.S.polity[s] === this.ctx.diplomacy.playerPolity && !(this.S.flags[s] & ARMY_FLAG.delegated);
  }

  private march(day: number): number {
    return marchKmPerDay(yearASOf(day));
  }

  /** km/day on a cell for a unit kind (cost-10 ground = march). */
  private speedOn(cell: number, kind: number, day: number): number {
    // Lake shores are costly to PLAN through (routes go round), not slow to walk.
    const mc = this.planner.speedCost[cell];
    const k = mc >= 255 ? 10 : mc < 1 ? 1 : mc;
    return ((this.march(day) * 10) / k) * (kind === 1 ? 0.8 : 1);
  }

  // ===========================================================================================
  // Spatial hash + ZOC
  // ===========================================================================================

  private rebuildHash(): void {
    const S = this.S;
    for (let i = 0; i < this.hUsedN; i++) this.hHead[this.hUsed[i]] = -1;
    this.hUsedN = 0;
    for (const s of S.order) {
      const c = S.cell[s];
      const x = c % SIM_W;
      const y = (c - x) / SIM_W;
      const b = ((y / HB) | 0) * HW + ((x / HB) | 0);
      if (this.hHead[b] < 0) this.hUsed[this.hUsedN++] = b;
      this.hNext[s] = this.hHead[b];
      this.hHead[b] = s;
    }
  }

  /** Visit slots whose bucket may lie within `km` of (lon, lat). fn returns true to stop. */
  private near(lon: number, lat: number, km: number, fn: (s: number) => boolean | void): void {
    const c = simCellOf(lon, lat);
    const x = c % SIM_W;
    const y = (c - x) / SIM_W;
    const g = this.ctx.world.grid;
    const ry = Math.ceil(km / (HB * g.cellKmY)) + 1;
    const kx = Math.max(1, g.cellKmX[y]);
    const rx = Math.min(HW >> 1, Math.ceil(km / (HB * kx)) + 1);
    const by = (y / HB) | 0;
    const bx = (x / HB) | 0;
    for (let dy = -ry; dy <= ry; dy++) {
      const yy = by + dy;
      if (yy < 0 || yy >= HH) continue;
      for (let dx = -rx; dx <= rx; dx++) {
        const xx = (((bx + dx) % HW) + HW) % HW;
        for (let s = this.hHead[yy * HW + xx]; s >= 0; s = this.hNext[s]) if (this.S.used[s] && fn(s)) return;
      }
    }
  }

  /** Men of `polity`'s armies within ~2 cells of `cell` (loyalty "guarnição"). */
  private garrisonMen(polity: number, cell: number): number {
    const S = this.S;
    if (!S.order.length) return 0;
    let men = 0;
    const lon = simLonOf(cell);
    const lat = simLatOf(cell);
    this.near(lon, lat, 80, (s) => {
      if (S.polity[s] === polity && S.kind[s] === 0 && kmBetween(lon, lat, S.lon[s], S.lat[s]) <= 80) men += S.men[s];
    });
    return men;
  }

  /** Moving from (lon0, lat0) to (lon1, lat1) enters deeper into a hostile ZOC? */
  private zocBlock(polity: number, lon0: number, lat0: number, lon1: number, lat1: number, self: number, day: number): boolean {
    const S = this.S;
    let hit = false;
    this.near(lon1, lat1, 60, (s) => {
      if (s === self || S.kind[s] !== 0 || S.retreatUntil[s] > day) return false;
      if (!this.hostile(polity, S.polity[s])) return false;
      const d1 = kmBetween(lon1, lat1, S.lon[s], S.lat[s]);
      if (d1 < zocKm(S.men[s]) && d1 < kmBetween(lon0, lat0, S.lon[s], S.lat[s])) {
        hit = true;
        return true;
      }
      return false;
    });
    return hit;
  }

  /** Is (lon, lat) inside the ZOC of an army hostile to `polity` (not retreating, not `self`)? */
  private inHostileZoc(polity: number, lon: number, lat: number, self: number, day: number): boolean {
    const S = this.S;
    let hit = false;
    this.near(lon, lat, 60, (s) => {
      if (s === self || S.kind[s] !== 0 || S.retreatUntil[s] > day) return false;
      if (!this.hostile(polity, S.polity[s])) return false;
      if (kmBetween(lon, lat, S.lon[s], S.lat[s]) < zocKm(S.men[s])) {
        hit = true;
        return true;
      }
      return false;
    });
    return hit;
  }

  // ===========================================================================================
  // Routes
  // ===========================================================================================

  /** Build waypoints from a refined cell path (string-pulled), first = (lon0, lat0), last = (lon1, lat1). */
  private waypoints(cells: number[], lon0: number, lat0: number, lon1: number, lat1: number, closeAtGoal: boolean): { px: number[]; py: number[] } {
    const keep = this.planner.pull(cells);
    const px: number[] = [lon0];
    const py: number[] = [lat0];
    for (let i = 1; i < keep.length; i++) {
      const c = cells[keep[i]];
      const last = i === keep.length - 1;
      const lon = last && closeAtGoal ? lon1 : simLonOf(c);
      const lat = last && closeAtGoal ? lat1 : simLatOf(c);
      px.push(px[px.length - 1] + wrapDLon(lon - px[px.length - 1]));
      py.push(lat);
    }
    if (px.length === 1) {
      px.push(lon0 + wrapDLon(lon1 - lon0));
      py.push(lat1);
    }
    return { px, py };
  }

  private kmList(px: number[], py: number[]): number[] {
    const out = [0];
    for (let i = 1; i < px.length; i++) out.push(out[i - 1] + segKm(px[i - 1], py[i - 1], px[i], py[i]));
    return out;
  }

  /**
   * Integrate movement along a route for `budget` days (live: writes the unit; dry: ETA + segment
   * kinds). Returns days used.
   */
  private integrate(s: number, r: RouteRec, budget: number, day: number, live: boolean, segs: RouteSegment[] | null, polity: number, kind: number): number {
    const m = this.mv;
    const ck = this.planner.ck;
    const owner = this.ctx.field.owner;
    let used = 0;
    const S = this.S;
    const retreating = live && S.retreatUntil[s] > day;
    const pushSeg = (k: RouteSegmentKind, a: number, b: number) => {
      if (!segs || b <= a) return;
      const top = segs.length ? segs[segs.length - 1] : null;
      if (top && top.kind === k && Math.abs(top.toKm - a) < 1e-6) top.toKm = b;
      else segs.push({ fromKm: a, toKm: b, kind: k });
    };
    let flagKind: RouteSegmentKind | null = null;
    let guard = 0;
    while (budget - used > 1e-9 && guard++ < 100000) {
      if (m.wait > 0) {
        const t = Math.min(m.wait, budget - used);
        m.wait -= t;
        used += t;
        if (!live) m.days += t;
        continue;
      }
      if (m.seg >= r.px.length - 1) {
        m.arrived = true;
        break;
      }
      const len = r.pkm[m.seg + 1] - r.pkm[m.seg];
      const rem = len - m.segKm;
      if (rem <= 1e-9) {
        m.seg++;
        m.segKm = 0;
        continue;
      }
      const spd = this.speedOn(m.cell, kind, day);
      const step = Math.min(rem, SUB_KM, spd * (budget - used));
      if (step <= 1e-9) break;
      const t1 = (m.segKm + step) / len;
      const x0 = r.px[m.seg];
      const y0 = r.py[m.seg];
      const nlon = x0 + (r.px[m.seg + 1] - x0) * t1;
      const nlat = y0 + (r.py[m.seg + 1] - y0) * t1;
      // A unit cannot march through a hostile ZOC: it steps in (contact) and stops there.
      const blocked = live && !retreating && S.kind[s] === 0 && this.zocBlock(polity, wrapLon(m.lon), m.lat, wrapLon(nlon), nlat, s, day);
      const dt = step / spd;
      const fromKm = m.routeKm;
      m.segKm += step;
      m.routeKm += step;
      used += dt;
      m.lon = nlon;
      m.lat = nlat;
      const nc = simCellOf(wrapLon(nlon), nlat);
      if (!live) {
        m.days += dt;
        const own = owner[nc] === polity;
        m.food = own ? Math.min(ARMY_FOOD_DAYS, m.food + 5 * dt) : m.food - dt;
      }
      if (nc !== m.cell) {
        const ka = ck[m.cell];
        const kb = ck[nc];
        if ((ka ^ kb) & CK_SEA) {
          m.wait += EMBARK_DAYS;
          m.emb = (kb & CK_SEA) !== 0;
          flagKind = "embark";
        } else if (kb & CK_BIG_RIVER && !(ka & CK_BIG_RIVER)) {
          m.wait += RIVER_CROSS_DAYS;
          flagKind = "ford";
        }
        m.cell = nc;
      }
      if (segs) {
        let k: RouteSegmentKind = "march";
        if (flagKind) {
          k = flagKind;
          flagKind = null;
        } else if (ck[nc] & CK_SEA) k = "sea";
        else if (this.inHostileZoc(polity, wrapLon(nlon), nlat, s, day)) k = "enemyZoc";
        else if (m.food <= 0 && owner[nc] !== polity) k = "attrition";
        pushSeg(k, fromKm, m.routeKm);
      }
      if (m.segKm >= len - 1e-9) {
        m.seg++;
        m.segKm = 0;
      }
      if (blocked) {
        m.stoppedByZoc = true;
        break;
      }
    }
    return used;
  }

  /** Build a full RoutePlan (dry run) for a route record starting at slot s's state. */
  private finishPlan(s: number, r: RouteRec, day: number, polity: number, kind: number, lon0: number, lat0: number, cell0: number, food0: number, emb0: boolean): RoutePlan {
    const m = this.mv;
    m.seg = 0;
    m.segKm = 0;
    m.routeKm = 0;
    m.cell = cell0;
    m.wait = 0;
    m.emb = emb0;
    m.lon = lon0;
    m.lat = lat0;
    m.food = food0;
    m.days = 0;
    m.stoppedByZoc = false;
    m.arrived = false;
    const segs: RouteSegment[] = [];
    this.integrate(s, r, 1e9, day, false, segs, polity, kind);
    const totalKm = r.pkm[r.pkm.length - 1];
    const eta = Math.ceil(m.days);
    const points: [number, number][] = [];
    for (let i = 0; i < r.px.length; i++) points.push([r.px[i], r.py[i]]);
    return { ok: true, points, pointKm: r.pkm.slice(), segments: segs, totalKm, etaDays: eta, arriveDay: day + eta };
  }

  /** Plan for slot s to (toLon, toLat). lazy = AI (charged). Returns a route or a reject reason. */
  private planFor(s: number, toLon: number, toLat: number, day: number, lazy: boolean): RouteRec | OrderRejectReason {
    const S = this.S;
    const to = simCellOf(toLon, toLat);
    const from = S.cell[s];
    const t0 = this.now();
    const res = this.planner.plan(from, to, lazy, lazy, LAZY_HOPS);
    if (!lazy) this.prof.playerPlanMs.push(this.now() - t0);
    this.prof.planWork += res.work;
    if (lazy) S.budget -= res.work;
    if (!res.ok) return res.reason === "openSea" ? "openSea" : "unreachable";
    const full = res.pending.length === 0;
    const { px, py } = this.waypoints(res.cells, S.lon[s], S.lat[s], toLon, toLat, full);
    const r: RouteRec = { px, py, pkm: this.kmList(px, py), seg: 0, segKm: 0, pending: res.pending, destLon: toLon, destLat: toLat, plan: null as unknown as RoutePlan };
    r.plan = this.finishPlan(s, r, day, S.polity[s], S.kind[s], S.lon[s], S.lat[s], S.cell[s], S.food[s], (S.flags[s] & ARMY_FLAG.embarked) !== 0);
    if (!full) {
      // ETA of a lazy route: refined part + straight-line rest at the mean march speed.
      const last = res.pending[res.pending.length - 1];
      const restKm = this.ctx.world.grid.distKm(res.cells[res.cells.length - 1], last);
      const extra = Math.ceil(restKm / this.march(day));
      r.plan.etaDays += extra;
      r.plan.arriveDay += extra;
    }
    return r;
  }

  private setRoute(s: number, r: RouteRec, day: number): void {
    const S = this.S;
    S.routes[s] = r;
    S.routeRev[s] = ++S.revCounter;
    S.routeKm[s] = 0;
    S.arriveDay[s] = r.plan.arriveDay;
    S.flags[s] |= ARMY_FLAG.moving;
    S.lastPlan[s] = day;
  }

  private clearRoute(s: number): void {
    const S = this.S;
    if (S.routes[s]) S.routeRev[s] = ++S.revCounter;
    S.routes[s] = null;
    S.flags[s] &= ~ARMY_FLAG.moving;
    S.arriveDay[s] = -1;
    S.speed[s] = 0;
  }

  /** Lazy leg: refine the next hops when the refined part is exhausted. */
  private extendRoute(s: number, day: number): boolean {
    const S = this.S;
    const r = S.routes[s];
    if (!r || !r.pending.length) return false;
    const lastCell = simCellOf(wrapLon(r.px[r.px.length - 1]), r.py[r.py.length - 1]);
    const ext = this.planner.refine(lastCell, r.pending, LAZY_HOPS);
    if (!ext) return false;
    S.budget -= ext.work;
    this.prof.planWork += ext.work;
    const full = ext.rest.length === 0;
    const cells = [lastCell, ...ext.cells];
    const wp = this.waypoints(cells, r.px[r.px.length - 1], r.py[r.py.length - 1], r.destLon, r.destLat, full);
    for (let i = 1; i < wp.px.length; i++) {
      r.px.push(wp.px[i]);
      r.py.push(wp.py[i]);
    }
    r.pkm = this.kmList(r.px, r.py);
    r.pending = ext.rest;
    const pts: [number, number][] = [];
    for (let i = 0; i < r.px.length; i++) pts.push([r.px[i], r.py[i]]);
    r.plan = { ...r.plan, points: pts, pointKm: r.pkm.slice(), totalKm: r.pkm[r.pkm.length - 1] };
    S.routeRev[s] = ++S.revCounter;
    void day;
    return true;
  }

  // ===========================================================================================
  // Daily
  // ===========================================================================================

  daily(day: number): void {
    if (!this.checkActive()) return;
    const S = this.S;
    while (S.ended.length && S.ended[0].day < day - 1) S.ended.shift();
    if (!S.order.length && !S.queue.length && !S.battles.length) {
      S.budget = Math.min(PLAN_BUDGET_CARRY, S.budget + PLAN_BUDGET_PER_DAY);
      return;
    }
    // 0. Spatial hash of the start-of-day positions (ZOC checks of plans and marches).
    this.rebuildHash();
    // 1. AI plan queue (work budget, FIFO by request day then army id).
    S.budget = Math.min(PLAN_BUDGET_CARRY, S.budget + PLAN_BUDGET_PER_DAY);
    while (S.queue.length && S.budget > 0) {
      const q = S.queue.shift()!;
      if (!S.used[q.slot] || S.id[q.slot] !== q.armyId) continue;
      if (S.battle[q.slot] || S.retreatUntil[q.slot] > day) continue;
      const r = this.planFor(q.slot, q.toLon, q.toLat, day, true);
      if (typeof r !== "string") this.setRoute(q.slot, r, day);
    }
    // 3. Movement (id order).
    for (const s of S.order) this.moveUnit(s, day);
    this.rebuildHash();
    this.flagsNear(day);
    // 4. Contacts → battles; reinforcements; one battle day each.
    this.contacts(day);
    for (let i = 0; i < S.battles.length; i++) this.battleDay(S.battles[i], day);
    for (let i = S.battles.length - 1; i >= 0; i--) if (S.battles[i].ended) S.battles.splice(i, 1);
    // 5. Food, retreat expiry, Seguir, cleanup.
    for (let i = S.order.length - 1; i >= 0; i--) {
      const s = S.order[i];
      this.upkeepDay(s, day);
    }
    for (let i = S.order.length - 1; i >= 0; i--) {
      const s = S.order[i];
      if (S.kind[s] === 0 && S.men[s] < DEAD_MEN && !S.battle[s]) this.kill(s);
    }
  }

  private flagsNear(day: number): void {
    const S = this.S;
    for (const s of S.order) {
      S.flags[s] &= ~(ARMY_FLAG.nearHostile | ARMY_FLAG.inEnemyZoc);
      if (S.kind[s] !== 0) continue;
      const pol = S.polity[s];
      const lon = S.lon[s];
      const lat = S.lat[s];
      this.near(lon, lat, 120, (o) => {
        if (o === s || S.kind[o] !== 0 || !this.hostile(pol, S.polity[o])) return false;
        const km = kmBetween(lon, lat, S.lon[o], S.lat[o]);
        const z = zocKm(S.men[o]);
        if (km < 2 * z) S.flags[s] |= ARMY_FLAG.nearHostile;
        if (km < z && S.retreatUntil[o] <= day) S.flags[s] |= ARMY_FLAG.inEnemyZoc;
        return false;
      });
    }
  }

  private moveUnit(s: number, day: number): void {
    const S = this.S;
    S.speed[s] = 0;
    if (S.battle[s]) return;
    let r = S.routes[s];
    if (!r) return;
    if (r.seg >= r.px.length - 1 && r.pending.length) {
      if (!this.extendRoute(s, day)) {
        this.clearRoute(s);
        return;
      }
      r = S.routes[s]!;
    }
    const m = this.mv;
    m.seg = r.seg;
    m.segKm = r.segKm;
    m.routeKm = S.routeKm[s];
    m.cell = S.cell[s];
    m.wait = S.wait[s];
    m.emb = (S.flags[s] & ARMY_FLAG.embarked) !== 0;
    // The unit's lon unwrapped consistently with the route.
    m.lon = routeLon(r);
    m.lat = S.lat[s];
    m.stoppedByZoc = false;
    m.arrived = false;
    const kmBefore = m.routeKm;
    const waited = m.wait > 0;
    this.integrate(s, r, 1, day, true, null, S.polity[s], S.kind[s]);
    r.seg = m.seg;
    r.segKm = m.segKm;
    S.routeKm[s] = m.routeKm;
    S.wait[s] = m.wait;
    S.cell[s] = m.cell;
    S.lon[s] = wrapLon(m.lon);
    S.lat[s] = m.lat;
    if (m.emb) S.flags[s] |= ARMY_FLAG.embarked;
    else S.flags[s] &= ~ARMY_FLAG.embarked;
    S.speed[s] = m.wait > 0 || waited ? 0 : m.routeKm - kmBefore;
    if (m.stoppedByZoc) S.flags[s] |= ARMY_FLAG.inEnemyZoc;
    if (r.seg >= r.px.length - 1 && r.pending.length) {
      if (!this.extendRoute(s, day)) this.clearRoute(s);
      return;
    }
    if (m.arrived || r.seg >= r.px.length - 1) {
      const wasRetreat = S.retreatUntil[s] > day;
      this.clearRoute(s);
      if (S.posture[s] !== POSTURE_CODE.seguir && !wasRetreat) this.alertFor(s, "armyArrived", "armyArrived", day, `${S.names[s]} chegou`, "A hoste alcançou o destino e aguarda ordens.");
    }
  }

  private upkeepDay(s: number, day: number): void {
    const S = this.S;
    if (S.retreatUntil[s] && S.retreatUntil[s] <= day) {
      S.retreatUntil[s] = 0;
      S.flags[s] &= ~ARMY_FLAG.retreating;
    }
    // Morale recovers slowly out of battle (fed hosts only).
    if (!S.battle[s] && !(S.flags[s] & ARMY_FLAG.starving) && S.morale[s] < 1) S.morale[s] = Math.min(1, S.morale[s] + 0.01);
    // Food (GDD §7): +5/day at home, −1/day elsewhere; then forage or attrition.
    const own = this.ctx.field.owner[S.cell[s]] === S.polity[s];
    if (own) {
      S.food[s] = Math.min(ARMY_FOOD_DAYS, S.food[s] + 5);
      S.flags[s] &= ~ARMY_FLAG.starving;
    } else if (S.food[s] > 0) S.food[s] = Math.max(0, S.food[s] - 1);
    else {
      S.men[s] -= S.men[s] * STARVING_LOSS_PER_DAY;
      S.morale[s] = Math.max(0, S.morale[s] - 0.01);
      if (!(S.flags[s] & ARMY_FLAG.starving)) {
        S.flags[s] |= ARMY_FLAG.starving;
        this.alertFor(s, "starving", "armyArrived", day, `${S.names[s]} passa fome`, "Os víveres acabaram longe de casa: a hoste definha a cada dia. Sua hoste precisa de você.");
      }
    }
    // Seguir: re-plan the last leg when the target moved more than a cell.
    if (S.posture[s] === POSTURE_CODE.seguir && !S.battle[s] && S.retreatUntil[s] <= day) {
      const t = this.slot(S.targetArmy[s]);
      if (t < 0) {
        S.posture[s] = POSTURE_CODE.marcha;
        S.targetArmy[s] = 0;
      } else if (day - S.lastPlan[s] >= AI_REPLAN_MIN_DAYS) {
        const r = S.routes[s];
        const tc = S.cell[t];
        const dest = r ? simCellOf(wrapLon(r.destLon), r.destLat) : S.cell[s];
        if (dest !== tc && this.ctx.world.grid.distKm(dest, tc) > 45) this.requestMove(s, S.lon[t], S.lat[t], day);
      }
    }
  }

  /** Player: plan now (uncharged). AI/delegated: queue for the work budget. */
  private requestMove(s: number, toLon: number, toLat: number, day: number): OrderRejectReason | null {
    const S = this.S;
    if (this.isPlayerDriven(s)) {
      const r = this.planFor(s, toLon, toLat, day, false);
      if (typeof r === "string") return r;
      this.setRoute(s, r, day);
      return null;
    }
    const to = simCellOf(toLon, toLat);
    if (this.planner.mc[to] >= 255) return this.ctx.world.grid.land[to] < 128 && this.ctx.world.grid.terrain[to] === TERRAIN.sea ? "openSea" : "unreachable";
    for (let k = S.queue.length - 1; k >= 0; k--) if (S.queue[k].slot === s) S.queue.splice(k, 1);
    S.queue.push({ slot: s, armyId: S.id[s], toLon, toLat, day });
    S.lastPlan[s] = day;
    return null;
  }

  // ===========================================================================================
  // Battles (docs/M2-SPEC.md §2.6)
  // ===========================================================================================

  private aggressive(s: number): boolean {
    return this.S.posture[s] !== POSTURE_CODE.defender;
  }

  private contacts(day: number): void {
    const S = this.S;
    for (const s of S.order) {
      if (S.kind[s] !== 0 || S.battle[s] || S.retreatUntil[s] > day) continue;
      const pol = S.polity[s];
      // Join a battle in reach first (reinforcements).
      let joined = false;
      for (const b of S.battles) {
        if (b.ended || kmBetween(S.lon[s], S.lat[s], b.lon, b.lat) > b.radiusKm) continue;
        const side = this.sideFor(b, pol);
        if (side < 0) continue;
        this.joinBattle(b, side, s);
        joined = true;
        break;
      }
      if (joined) continue;
      let foe = -1;
      let foeKm = 1e9;
      this.near(S.lon[s], S.lat[s], 120, (o) => {
        if (o === s || S.kind[o] !== 0 || S.retreatUntil[o] > day || !this.hostile(pol, S.polity[o])) return false;
        const km = kmBetween(S.lon[s], S.lat[s], S.lon[o], S.lat[o]);
        const reach = Math.max(zocKm(S.men[s]), zocKm(S.men[o]));
        if (km > reach || !(this.aggressive(s) || this.aggressive(o))) return false;
        if (km < foeKm || (km === foeKm && S.id[o] < S.id[foe])) {
          foeKm = km;
          foe = o;
        }
        return false;
      });
      if (foe < 0) continue;
      if (S.battle[foe]) {
        const b = this.battleById(S.battle[foe]);
        if (b) {
          const side = this.sideFor(b, pol);
          if (side >= 0) this.joinBattle(b, side, s);
        }
        continue;
      }
      // Attacker: the aggressive one that marches; ties → lower id.
      let att = s;
      let def = foe;
      const sMoves = this.aggressive(s) && (S.flags[s] & ARMY_FLAG.moving) !== 0;
      const fMoves = this.aggressive(foe) && (S.flags[foe] & ARMY_FLAG.moving) !== 0;
      if ((!this.aggressive(s) && this.aggressive(foe)) || (fMoves && !sMoves) || (fMoves === sMoves && this.aggressive(foe) && this.aggressive(s) && S.id[foe] < S.id[s])) {
        att = foe;
        def = s;
      }
      this.startBattle(att, def, day);
    }
  }

  private battleById(id: number): BattleRec | null {
    for (const b of this.S.battles) if (b.id === id) return b;
    return null;
  }

  /** Side a polity would fight on in battle b (−1 = neither). */
  private sideFor(b: BattleRec, pol: number): number {
    if (b.side[0].polities.includes(pol)) return 0;
    if (b.side[1].polities.includes(pol)) return 1;
    const h0 = b.side[0].polities.some((p) => this.hostile(pol, p));
    const h1 = b.side[1].polities.some((p) => this.hostile(pol, p));
    if (h1 && !h0) return 0;
    if (h0 && !h1) return 1;
    return -1;
  }

  private sideMen(side: SideRec): number {
    const S = this.S;
    let n = 0;
    for (const id of side.armies) {
      const s = this.slot(id);
      if (s >= 0) n += S.men[s];
    }
    return n;
  }

  private startBattle(att: number, def: number, day: number): void {
    const S = this.S;
    const lon = S.lon[att] + wrapDLon(S.lon[def] - S.lon[att]) * 0.5;
    const lat = (S.lat[att] + S.lat[def]) * 0.5;
    const cell = simCellOf(wrapLon(lon), lat);
    const g = this.ctx.world.grid;
    const radius = BATTLE_BUBBLE_ZOC * Math.max(zocKm(S.men[att]), zocKm(S.men[def]));
    let name = "Batalha";
    if (this.bridge) {
      // A field already fought over gets an ordinal ("Segunda Batalha das Margens de …").
      const place = this.bridge.placeName(cell);
      const nth = (S.battleSites.get(place) ?? 0) + 1;
      S.battleSites.set(place, nth);
      name = battleName(place, nth);
    }
    const mk = (s: number): SideRec => ({ polities: [S.polity[s]], armies: [S.id[s]], menStart: S.men[s], reserves: 0.2 * S.men[s], morale: S.morale[s], losses: 0, committed: false, retreating: false });
    const b: BattleRec = {
      id: S.nextBattleId++,
      warId: this.ctx.diplomacy.warBetween(S.polity[att], S.polity[def]),
      cell,
      lon: wrapLon(lon),
      lat,
      radiusKm: radius,
      startDay: day,
      days: 0,
      terrain: g.terrain[cell],
      river: g.river[cell] >= 6,
      name,
      side: [mk(att), mk(def)],
      ended: false,
      outcome: "none",
      log: [],
    };
    S.battles.push(b);
    for (const s of [att, def]) {
      S.battle[s] = b.id;
      S.flags[s] |= ARMY_FLAG.inBattle;
      this.alertFor(s, "battleStarted", "battle", day, `${S.names[s]} trava batalha`, `${name}: a ${s === att ? "nossa hoste avança" : "nossa hoste é atacada"}.`, b.id);
    }
  }

  private joinBattle(b: BattleRec, side: number, s: number): void {
    const S = this.S;
    const sd = b.side[side];
    if (!sd.polities.includes(S.polity[s])) sd.polities.push(S.polity[s]);
    sd.armies.push(S.id[s]);
    sd.menStart += S.men[s];
    S.battle[s] = b.id;
    S.flags[s] |= ARMY_FLAG.inBattle;
    this.clearRoute(s);
    this.alertFor(s, "battleStarted", "battle", b.startDay + b.days, `${S.names[s]} entra na batalha`, `${b.name}: reforços chegam ao campo.`, b.id);
  }

  private sideQuality(sd: SideRec): number {
    const S = this.S;
    let q = 0;
    let n = 0;
    for (const id of sd.armies) {
      const s = this.slot(id);
      if (s < 0) continue;
      q += S.quality[s] * S.men[s];
      n += S.men[s];
    }
    return n > 0 ? q / n : 1;
  }

  /** Largest army of a side (posture / embarked checks). */
  private leadOf(sd: SideRec): number {
    const S = this.S;
    let best = -1;
    for (const id of sd.armies) {
      const s = this.slot(id);
      if (s >= 0 && (best < 0 || S.men[s] > S.men[best])) best = s;
    }
    return best;
  }

  private terrainDefence(t: number): number {
    return t === TERRAIN.hills ? 1.25 : t === TERRAIN.forest ? 1.15 : t === TERRAIN.marsh ? 1.1 : t === TERRAIN.mountain ? 1.5 : 1;
  }

  private applyLoss(sd: SideRec, loss: number): void {
    const S = this.S;
    const total = this.sideMen(sd);
    if (total <= 0 || loss <= 0) return;
    for (const id of sd.armies) {
      const s = this.slot(id);
      if (s >= 0) S.men[s] = Math.max(0, S.men[s] - (loss * S.men[s]) / total);
    }
    sd.losses += loss;
    if (sd.reserves > this.sideMen(sd)) sd.reserves = this.sideMen(sd);
  }

  private battleDay(b: BattleRec, day: number): void {
    if (b.ended) return;
    const S = this.S;
    b.days++;
    const [A, D] = b.side;
    // Prune armies that died / left.
    for (const sd of b.side) sd.armies = sd.armies.filter((id) => this.slot(id) >= 0);
    const totA = this.sideMen(A);
    const totD = this.sideMen(D);
    // A side that ordered Recuar loses now (halved pursuit).
    if (A.retreating || D.retreating || totA <= 0 || totD <= 0) {
      const loser = totA <= 0 ? 0 : totD <= 0 ? 1 : A.retreating ? 0 : 1;
      this.logDay(b, day, 0, 0);
      this.endBattle(b, loser === 0 ? "defender" : "attacker", day, b.side[loser].retreating);
      return;
    }
    const fightA = Math.max(0, totA - A.reserves);
    const fightD = Math.max(0, totD - D.reserves);
    const rng = (k: number) => createRng(mixSeed(this.seed, "battle", b.id, day, k));
    const jA = 0.9 + 0.2 * rng(0).next();
    const jD = 0.9 + 0.2 * rng(1).next();
    const pA = fightA * this.sideQuality(A) * A.morale * jA;
    const pD = fightD * this.sideQuality(D) * D.morale * jD;
    const la = this.leadOf(A);
    const ld = this.leadOf(D);
    let defA = 1;
    let defD = this.terrainDefence(b.terrain) * (b.river ? 1.25 : 1);
    if (la >= 0 && S.posture[la] === POSTURE_CODE.defender) defA *= 1.2;
    if (ld >= 0 && S.posture[ld] === POSTURE_CODE.defender) defD *= 1.2;
    if (la >= 0 && S.flags[la] & ARMY_FLAG.embarked) defA *= EMBARKED_DEFENSE;
    if (ld >= 0 && S.flags[ld] & ARMY_FLAG.embarked) defD *= EMBARKED_DEFENSE;
    const lossA = Math.min(0.25 * fightA, (0.05 * pD) / defA);
    const lossD = Math.min(0.25 * fightD, (0.05 * pA) / defD);
    this.applyLoss(A, lossA);
    this.applyLoss(D, lossD);
    // Morale: −2 × the day's loss share − 0.03 of fatigue. Two equal fresh hosts (~5 % a day) reach
    // the 0.3 break inside BATTLE_MAX_DAYS (6), so a battle usually decides instead of drawing.
    A.morale = clamp(A.morale - (2 * lossA) / Math.max(1, fightA) - 0.03, 0, 1);
    D.morale = clamp(D.morale - (2 * lossD) / Math.max(1, fightD) - 0.03, 0, 1);
    this.logDay(b, day, lossA, lossD);
    const brokeA = A.morale < 0.3 || this.sideMen(A) < 0.4 * A.menStart;
    const brokeD = D.morale < 0.3 || this.sideMen(D) < 0.4 * D.menStart;
    if (brokeA || brokeD) {
      let outcome: BattleOutcome;
      if (brokeA && brokeD) outcome = A.morale < D.morale ? "defender" : D.morale < A.morale ? "attacker" : "draw";
      else outcome = brokeA ? "defender" : "attacker";
      this.endBattle(b, outcome, day, false);
      return;
    }
    if (b.days >= BATTLE_MAX_DAYS) {
      // Time is up: a clear edge in morale carries the field; only an even fight is a draw.
      const gap = A.morale - D.morale;
      this.endBattle(b, gap >= DECIDE_MORALE_GAP ? "attacker" : gap <= -DECIDE_MORALE_GAP ? "defender" : "draw", day, false);
    }
  }

  private logDay(b: BattleRec, day: number, lossA: number, lossD: number): void {
    const [A, D] = b.side;
    b.log.push({
      day,
      men: [Math.round(Math.max(0, this.sideMen(A) - A.reserves)), Math.round(Math.max(0, this.sideMen(D) - D.reserves))],
      losses: [Math.round(lossA), Math.round(lossD)],
      morale: [Math.round(A.morale * 1000) / 1000, Math.round(D.morale * 1000) / 1000],
    });
    if (b.log.length > BATTLE_MAX_DAYS + 1) b.log.shift();
  }

  private endBattle(b: BattleRec, outcome: BattleOutcome, day: number, retreatOrdered: boolean): void {
    const S = this.S;
    b.ended = true;
    b.outcome = outcome;
    const [A, D] = b.side;
    const bridge = this.bridge;
    if (outcome !== "draw") {
      const w = outcome === "attacker" ? A : D;
      const l = outcome === "attacker" ? D : A;
      const wm = this.sideMen(w);
      const lFight = Math.max(0, this.sideMen(l) - (l.committed ? 0 : l.reserves));
      const ratio = clamp(wm / Math.max(1, this.sideMen(l)), 0.5, 2);
      const pursuit = 0.1 * lFight * ratio * (retreatOrdered || l.retreating ? 0.5 : 1);
      this.applyLoss(l, pursuit);
      for (const p of w.polities) bridge?.addLegitimacy(p, 2);
      for (const p of l.polities) bridge?.addLegitimacy(p, -3);
      for (const id of w.armies) {
        const s = this.slot(id);
        if (s >= 0) S.morale[s] = Math.min(1, w.morale + 0.05);
      }
      for (const id of l.armies) {
        const s = this.slot(id);
        if (s >= 0) {
          S.morale[s] = Math.max(0.15, l.morale);
          this.retreat(s, day, RETREAT_DAYS);
        }
      }
      const t = S.tally.get(b.warId) ?? [0, 0, 0];
      // tally[0] = battles won by side 0's lead polity's camp, tally[1] by the other; keyed by attacker polity id.
      t[outcome === "attacker" ? 0 : 1]++;
      t[2]++;
      S.tally.set(b.warId, t);
    } else {
      // A draw: the side with clearly lower morale steps back home; the other (or both, when even)
      // holds the field in Defender. Neither re-engages on its own: a new contact needs a new order
      // (Marcha + move / Seguir), so two hosts never grind each other in a loop of draws.
      const dm = A.morale - D.morale;
      const weaker = dm < -DRAW_RETREAT_MORALE ? 0 : dm > DRAW_RETREAT_MORALE ? 1 : -1;
      for (let k = 0; k < 2; k++) {
        const sd = b.side[k];
        for (const id of sd.armies) {
          const s = this.slot(id);
          if (s < 0) continue;
          S.morale[s] = sd.morale;
          const hadRoute = S.routes[s] !== null || S.queue.some((q) => q.slot === s);
          for (let q = S.queue.length - 1; q >= 0; q--) if (S.queue[q].slot === s) S.queue.splice(q, 1);
          if (k === weaker) {
            this.retreat(s, day, RETREAT_DAYS);
            this.alertFor(s, "armyArrived", "armyArrived", day, `${S.names[s]} recua`, `${b.name} terminou sem vencedor e a hoste, abatida, recua para casa. A marcha anterior foi cancelada.`, b.id);
            continue;
          }
          S.retreatUntil[s] = day + DRAW_DISENGAGE_DAYS;
          this.clearRoute(s);
          S.posture[s] = POSTURE_CODE.defender;
          S.targetArmy[s] = 0;
          if (hadRoute) this.alertFor(s, "armyArrived", "armyArrived", day, `${S.names[s]} segura o campo`, `${b.name} terminou sem vencedor. A marcha foi suspensa e a hoste se mantém em Defender: dê nova ordem para avançar.`, b.id);
        }
      }
    }
    for (const sd of b.side) {
      for (const id of sd.armies) {
        const s = this.slot(id);
        if (s < 0) continue;
        S.battle[s] = 0;
        S.flags[s] &= ~ARMY_FLAG.inBattle;
      }
    }
    S.ended.push({ day, info: this.battleInfo(b) });
    this.chronicleBattle(b, day);
  }

  /** Loser routes toward its nearest own settlement (ignores ZOC, cannot be engaged). */
  private retreat(s: number, day: number, days: number): void {
    const S = this.S;
    S.retreatUntil[s] = day + days;
    S.flags[s] |= ARMY_FLAG.retreating;
    S.posture[s] = POSTURE_CODE.marcha;
    this.clearRoute(s);
    const b = this.bridge;
    if (!b) return;
    const grid = this.ctx.world.grid;
    let best = 0;
    let bestKm = 1e9;
    for (const id of b.settlementsOf(S.polity[s])) {
      const st = b.raw(id);
      if (!st) continue;
      const km = grid.distKm(S.cell[s], st.cell);
      if (km < bestKm) {
        bestKm = km;
        best = id;
      }
    }
    const st = best ? b.raw(best) : null;
    if (!st || bestKm < 5) return;
    const r = this.planFor(s, st.lon, st.lat, day, false);
    if (typeof r !== "string") this.setRoute(s, r, day);
  }

  private chronicleBattle(b: BattleRec, day: number): void {
    const bridge = this.bridge;
    if (!bridge) return;
    const [A, D] = b.side;
    const dip = this.ctx.diplomacy;
    const total = A.menStart + D.menStart;
    const player = dip.playerPolity;
    const involved = player !== 0 && (A.polities.includes(player) || D.polities.includes(player));
    const lineages: number[] = [];
    for (const sd of b.side) for (const p of sd.polities) {
      const l = bridge.lineageOf(p);
      if (!lineages.includes(l)) lineages.push(l);
    }
    const nameOf = (sd: SideRec) => bridge.shortName(sd.polities[0]) || "Sem-Nome";
    const place = battlePlace(b.name);
    const y = yearPhrase(yearASOf(day));
    let text: string;
    let actors: number[];
    if (b.outcome === "draw") {
      actors = [A.polities[0], D.polities[0]];
      text = `${y}, as hostes de ${nameOf(A)} e de ${nameOf(D)} bateram-se por ${b.days} dias ${emPlace(place)} e recuaram sem vencedor, deixando ${menPt(A.losses + D.losses)} mortos no campo.`;
    } else {
      const w = b.outcome === "attacker" ? A : D;
      const l = b.outcome === "attacker" ? D : A;
      actors = [w.polities[0], l.polities[0]];
      const how = l.retreating ? "fizeram recuar" : l.morale < 0.3 ? "quebraram" : "desbarataram";
      text = `${y}, as hostes de ${nameOf(w)} ${how} as de ${nameOf(l)} ${emPlace(place)}, ao fim de ${b.days === 1 ? "um dia" : `${b.days} dias`} de luta; ${menPt(l.losses)} dos vencidos ficaram no campo.`;
    }
    const ev: Omit<ChronicleEvent, "id"> = {
      day,
      yearAS: yearASOf(day),
      type: "battle",
      actors,
      actorNames: actors.map((p) => bridge.shortName(p)),
      lineages,
      place: { lon: b.lon, lat: b.lat, name: place },
      causes: [{ kind: "war", text: "a guerra", weight: 1 }],
      title: b.name,
      text,
      importance: total >= 20000 || involved ? 2 : 1,
      category: "battle",
    };
    bridge.emitEvent(ev);
  }

  private battleInfo(b: BattleRec): BattleInfo {
    const S = this.S;
    const side = (sd: SideRec): BattleSide => {
      const tot = this.sideMen(sd);
      return {
        polityIds: sd.polities.slice(),
        armyIds: sd.armies.slice(),
        men: Math.round(Math.max(0, tot - (sd.committed ? 0 : sd.reserves))),
        menStart: Math.round(sd.menStart),
        reserves: Math.round(sd.committed ? 0 : sd.reserves),
        morale: Math.round(sd.morale * 1000) / 1000,
        losses: Math.round(sd.losses),
        committed: sd.committed,
        retreating: sd.retreating,
        prodigy: null,
      };
    };
    void S;
    const days = b.days;
    const act: 1 | 2 | 3 = b.ended || days >= 4 ? 3 : days >= 2 ? 2 : 1;
    return {
      id: b.id,
      name: b.name,
      warId: b.warId,
      lon: b.lon,
      lat: b.lat,
      radiusKm: b.radiusKm,
      startDay: b.startDay,
      days,
      act,
      terrain: b.terrain as TerrainClass,
      river: b.river,
      attacker: side(b.side[0]),
      defender: side(b.side[1]),
      state: b.ended ? "ended" : "fighting",
      outcome: b.outcome,
      log: b.log.map((l) => ({ day: l.day, men: [l.men[0], l.men[1]], losses: [l.losses[0], l.losses[1]], morale: [l.morale[0], l.morale[1]] })),
    };
  }

  // ===========================================================================================
  // Alerts (player only)
  // ===========================================================================================

  private alertFor(s: number, kind: WarAlert["kind"], category: WarAlert["category"], day: number, title: string, body: string, battleId = 0): void {
    const S = this.S;
    if (S.polity[s] !== this.ctx.diplomacy.playerPolity || !this.ctx.diplomacy.playerPolity) return;
    this.alerts.push({ kind, category, day, title, body, lon: S.lon[s], lat: S.lat[s], armyId: S.id[s], battleId, siegeId: 0 });
  }

  drainAlerts(): WarAlert[] {
    if (!this.alerts.length) return EMPTY_ALERTS;
    const a = this.alerts;
    this.alerts = [];
    return a;
  }

  // ===========================================================================================
  // Influence / monthly / yearly
  // ===========================================================================================

  afterInfluence(day: number): void {
    void day;
    // Occupation is M2a-2 (siege/occupation gate).
  }

  monthly(day: number): void {
    void day;
    if (!this.checkActive() || !this.bridge) return;
    const S = this.S;
    const b = this.bridge;
    const dip = this.ctx.diplomacy;
    S.month++;
    const month = S.month;
    const econ = S.econ;
    // One pass over the settlements into per-polity scratch accumulators (typed arrays indexed by
    // polity id: no Map lookups per settlement). First-touch order = settlement list order, so new
    // records enter the Map in the same order as before (deterministic).
    const n = this.scanSettlements(true);
    const touched = this.eTouched;
    for (let i = 0; i < n; i++) {
      const id = touched[i];
      let r = econ.get(id);
      if (!r) {
        r = newEconRec(id);
        econ.set(id, r);
      }
      r.month = month;
      r.income = this.eInc[id];
      r.comida = this.eCom[id];
      r.recruitShare = this.eRec[id];
      r.upkeep = 0;
    }
    for (const s of S.order) {
      const r = econ.get(S.polity[s]);
      if (r && S.kind[s] === 0) r.upkeep += upkeepOf(S.men[s]);
    }
    for (const [id, r] of econ) {
      if (r.month !== month || !b.isAlive(id)) {
        econ.delete(id);
        continue;
      }
      r.pop = b.polityPop(id);
      r.recruitShare = r.pop > 0 ? Math.min(1, r.recruitShare / r.pop) : 0;
      r.riquezaNet = r.income - r.upkeep;
      r.riqueza += r.riquezaNet;
      if (r.riqueza < 0) {
        // "Sem pagamento": the hosts lose heart, the towns grumble.
        for (const s of S.order) if (S.polity[s] === id) S.morale[s] = Math.max(0, S.morale[s] - 0.05);
        for (const sid of b.settlementsOf(id)) b.addLoyalty(sid, -2);
      }
      r.autoridadeNet = 0.6 + (0.8 * b.legitimacy(id)) / 100 - 0.4 * dip.warsOf(id) - 2 * b.overextension(id);
      r.autoridade = clamp(r.autoridade + r.autoridadeNet, 0, 100);
      refillMonth(r);
    }
    // A focus belongs to the realm that chose it: a settlement lost (ceded, seceded, conquered) or
    // gone drops it, so the new owner never inherits Crescer/Recrutar.
    if (S.focus.size) for (const [sid, v] of S.focus) {
      const st = b.raw(sid);
      if (!st || st.polity !== focusOwner(v)) S.focus.delete(sid);
    }
  }

  // Economy scan scratch (indexed by polity id; view of one pass, never saved).
  private eInc = new Float64Array(65536);
  private eCom = new Float64Array(65536);
  private eRec = new Float64Array(65536);
  private eSeen = new Uint8Array(65536);
  private eTouched = new Int32Array(65536);

  /**
   * One pass over every live settlement: income, Grão (Σ cap − pop) and Recrutar people per polity
   * into the scratch arrays; returns the number of polities touched (eTouched, first-touch order).
   * `live` = the monthly tick (hungry towns lose loyalty); false = a read-only estimate.
   */
  private scanSettlements(live: boolean): number {
    const b = this.bridge!;
    const S = this.S;
    const flags = this.ctx.field.flags;
    const inc = this.eInc;
    const com = this.eCom;
    const rec = this.eRec;
    const seen = this.eSeen;
    const touched = this.eTouched;
    let n = 0;
    const hasFocus = S.focus.size > 0;
    b.forEachSettlement((st) => {
      const p = st.polity;
      if (!seen[p]) {
        seen[p] = 1;
        inc[p] = 0;
        com[p] = 0;
        rec[p] = 0;
        touched[n++] = p;
      }
      let f = 0;
      if (hasFocus) {
        const v = S.focus.get(st.id);
        if (v !== undefined && focusOwner(v) === p) f = focusCode(v);
      }
      inc[p] += settlementIncome(st.pop, st.stage, flags[st.cell], f);
      com[p] += st.cap - st.pop;
      if (f === FOCUS_CODE.recrutar) rec[p] += st.pop;
      if (live && st.cap < st.pop && !st.mobile) b.addLoyalty(st.id, -1);
    });
    for (let i = 0; i < n; i++) seen[touched[i]] = 0;
    return n;
  }

  yearly(day: number): void {
    void day;
  }

  // ===========================================================================================
  // Orders
  // ===========================================================================================

  private econOf(polity: number): EconRec {
    let r = this.S.econ.get(polity);
    if (!r) {
      r = newEconRec(polity);
      const b = this.bridge;
      if (b) {
        r.pop = b.polityPop(polity);
        refillMonth(r);
      }
      this.S.econ.set(polity, r);
    }
    return r;
  }

  applyOrder(order: Order, day: number): Result {
    if (!this.bridge) return { ok: false, reason: "notImplemented" };
    if (!this.checkActive()) {
      // An order reached the war module: M2 mode from here on (normally a dynasty already rules).
      this.S.active = true;
      this.installHooks();
    }
    switch (order.kind) {
      case "raiseArmy":
        return this.raise(order.polityId, order.settlementId, order.men, day);
      case "disband":
        return this.disband(order.polityId, order.armyId, day);
      case "move":
        return this.move(order.polityId, order.armyId, order.toLon, order.toLat, day);
      case "stop": {
        const s = this.mine(order.polityId, order.armyId);
        if (typeof s === "string") return { ok: false, reason: s };
        if (this.S.battle[s]) return { ok: false, reason: "busy" };
        this.clearRoute(s);
        for (let k = this.S.queue.length - 1; k >= 0; k--) if (this.S.queue[k].slot === s) this.S.queue.splice(k, 1);
        if (this.S.posture[s] === POSTURE_CODE.seguir) {
          this.S.posture[s] = POSTURE_CODE.marcha;
          this.S.targetArmy[s] = 0;
        }
        return { ok: true };
      }
      case "setPosture":
        return this.setPosture(order.polityId, order.armyId, order.posture, order.targetArmyId ?? 0, day);
      case "setDelegated": {
        const s = this.mine(order.polityId, order.armyId);
        if (typeof s === "string") return { ok: false, reason: s };
        if (order.delegated) this.S.flags[s] |= ARMY_FLAG.delegated;
        else this.S.flags[s] &= ~ARMY_FLAG.delegated;
        return { ok: true };
      }
      case "merge":
        return this.merge(order.polityId, order.armyId, order.intoArmyId);
      case "commitReserves":
      case "retreat": {
        const b = this.battleById(order.battleId);
        if (!b || b.ended) return { ok: false, reason: "ended" };
        const side = b.side[0].polities.includes(order.polityId) ? 0 : b.side[1].polities.includes(order.polityId) ? 1 : -1;
        if (side < 0) return { ok: false, reason: "notYours" };
        const sd = b.side[side];
        if (order.kind === "retreat") {
          if (sd.retreating) return { ok: false, reason: "busy" };
          sd.retreating = true;
          return { ok: true };
        }
        if (sd.committed || b.days >= 4) return { ok: false, reason: sd.committed ? "busy" : "cooldown" };
        sd.committed = true;
        sd.reserves = 0;
        sd.morale = Math.min(1, sd.morale + 0.1);
        return { ok: true };
      }
      case "declareWar": {
        // The crown validated the war itself; the war module charges the Autoridade (GDD §6).
        const r = this.econOf(order.polityId);
        if (r.autoridade < ORDER_COST.declareWarAutoridade) return { ok: false, reason: "noAuthority" };
        r.autoridade -= ORDER_COST.declareWarAutoridade;
        return { ok: true };
      }
      case "setFocus": {
        const st = this.bridge.raw(order.settlementId);
        if (!st) return { ok: false, reason: "invalid" };
        if (st.polity !== order.polityId) return { ok: false, reason: "notYours" };
        if (!FOCUS_LABEL[order.focus]) return { ok: false, reason: "invalid" };
        this.S.focus.set(order.settlementId, order.polityId * 8 + FOCUS_CODE[order.focus]);
        return { ok: true };
      }
      case "moveCamp": {
        const st = this.bridge.raw(order.settlementId);
        if (!st) return { ok: false, reason: "invalid" };
        if (st.polity !== order.polityId) return { ok: false, reason: "notYours" };
        if (!st.mobile) return { ok: false, reason: "invalid" };
        const c = simCellOf(order.toLon, order.toLat);
        const g = this.ctx.world.grid;
        if (!g.playable[c]) return { ok: false, reason: g.land[c] < 128 ? "openSea" : "unreachable" };
        if (g.distKm(st.cell, c) > 400) return { ok: false, reason: "outOfReach" };
        this.bridge.setCampTarget(order.settlementId, order.toLon, order.toLat);
        return { ok: true };
      }
      default:
        return { ok: false, reason: "notImplemented" };
    }
  }

  private mine(polity: number, armyId: number): number | OrderRejectReason {
    const s = this.slot(armyId);
    if (s < 0) return "noSuchUnit";
    if (this.S.polity[s] !== polity) return "notYours";
    return s;
  }

  private raise(polity: number, sid: number, menReq: number, day: number): Result {
    const b = this.bridge!;
    const st = b.raw(sid);
    if (!st) return { ok: false, reason: "invalid" };
    if (st.polity !== polity) return { ok: false, reason: "notYours" };
    const stage = b.stageOf(polity);
    if (!stage) return { ok: false, reason: "invalid" };
    const limit = MAX_ARMIES_BY_STAGE[stage];
    if (limit <= 0 || st.stage < 1 || st.mobile) return { ok: false, reason: "invalid" };
    if (this.armiesOf(polity, 0) >= limit || this.S.order.length >= MAX) return { ok: false, reason: "limit" };
    const men = Math.floor(menReq);
    if (!(men >= MIN_ARMY_MEN)) return { ok: false, reason: "invalid" };
    const r = this.econOf(polity);
    if (men > r.mao) return { ok: false, reason: "noManpower" };
    const cost = raiseCost(men);
    if (r.riqueza < cost) return { ok: false, reason: "noWealth" };
    if (r.autoridade < ORDER_COST.raiseAutoridade) return { ok: false, reason: "noAuthority" };
    r.riqueza -= cost;
    r.autoridade -= ORDER_COST.raiseAutoridade;
    r.mao -= men;
    // The town gives up to 30 % of its people; the rest comes from the countryside (rural pop).
    const drawn = Math.min(men, 0.3 * st.pop);
    b.addPop(sid, -drawn);
    let q = 0.8 + 0.1 * st.stage;
    if (this.holdsNascente(polity)) q += 0.2;
    const ord = this.nextOrdinal(polity);
    const s = this.spawn(0, polity, men, st.cell, st.lon, st.lat, day, sid, q, hostName(b.shortName(polity) || "Sem-Nome", ord), ord);
    if (s < 0) return { ok: false, reason: "limit" };
    this.S.drawn[s] = drawn;
    return { ok: true, createdId: this.S.id[s] };
  }

  private holdsNascente(polity: number): boolean {
    const g = this.ctx.world.grid;
    const owner = this.ctx.field.owner;
    for (let i = 0; i < g.nascenteCell.length; i++) {
      const c = g.nascenteCell[i];
      if (c >= 0 && owner[c] === polity) return true;
    }
    return false;
  }

  private disband(polity: number, armyId: number, day: number): Result {
    void day;
    const s = this.mine(polity, armyId);
    if (typeof s === "string") return { ok: false, reason: s };
    const S = this.S;
    if (S.battle[s]) return { ok: false, reason: "busy" };
    if (this.ctx.field.owner[S.cell[s]] !== polity) return { ok: false, reason: "invalid" };
    const b = this.bridge!;
    const home = b.raw(S.home[s]);
    const back = home && home.polity === polity ? S.home[s] : b.capitalOf(polity);
    if (back) b.addPop(back, 0.8 * Math.min(S.men[s], S.drawn[s]));
    const r = this.econOf(polity);
    r.mao = Math.min(Math.max(r.maoMax, r.mao), r.mao + 0.5 * S.men[s]);
    this.kill(s);
    return { ok: true };
  }

  private move(polity: number, armyId: number, toLon: number, toLat: number, day: number): Result {
    const s = this.mine(polity, armyId);
    if (typeof s === "string") return { ok: false, reason: s };
    const S = this.S;
    if (!Number.isFinite(toLon) || !Number.isFinite(toLat)) return { ok: false, reason: "invalid" };
    if (S.battle[s] || S.retreatUntil[s] > day) return { ok: false, reason: "busy" };
    const why = this.requestMove(s, toLon, toLat, day);
    if (why) return { ok: false, reason: why };
    return { ok: true };
  }

  private setPosture(polity: number, armyId: number, posture: Posture, target: number, day: number): Result {
    const s = this.mine(polity, armyId);
    if (typeof s === "string") return { ok: false, reason: s };
    const S = this.S;
    if (!POSTURES.includes(posture)) return { ok: false, reason: "invalid" };
    if (posture === "guardar" || posture === "saquear") return { ok: false, reason: "notImplemented" };
    if (posture === "seguir") {
      const t = this.slot(target);
      if (t < 0 || t === s) return { ok: false, reason: "noSuchUnit" };
      S.targetArmy[s] = target;
      S.posture[s] = POSTURE_CODE.seguir;
      if (!S.battle[s] && S.retreatUntil[s] <= day) {
        const why = this.requestMove(s, S.lon[t], S.lat[t], day);
        if (why) return { ok: false, reason: why };
      }
      return { ok: true };
    }
    S.posture[s] = POSTURE_CODE[posture];
    S.targetArmy[s] = 0;
    return { ok: true };
  }

  private merge(polity: number, armyId: number, into: number): Result {
    const a = this.mine(polity, armyId);
    if (typeof a === "string") return { ok: false, reason: a };
    const t = this.mine(polity, into);
    if (typeof t === "string") return { ok: false, reason: t };
    const S = this.S;
    if (a === t || S.kind[a] !== 0 || S.kind[t] !== 0) return { ok: false, reason: "invalid" };
    if (S.battle[a] || S.battle[t]) return { ok: false, reason: "busy" };
    if (kmBetween(S.lon[a], S.lat[a], S.lon[t], S.lat[t]) > 40) return { ok: false, reason: "outOfReach" };
    const n = S.men[a] + S.men[t];
    S.morale[t] = (S.morale[t] * S.men[t] + S.morale[a] * S.men[a]) / n;
    S.quality[t] = (S.quality[t] * S.men[t] + S.quality[a] * S.men[a]) / n;
    S.food[t] = Math.min(S.food[t], S.food[a]);
    S.men[t] = n;
    S.menMax[t] += S.menMax[a];
    this.kill(a);
    return { ok: true };
  }

  /** Route preview (pure: never changes state, planner cache untouched). */
  plan(q: RouteQuery, day: number): RoutePlan {
    const fail = (reason: string): RoutePlan => ({ ok: false, reason, points: [], pointKm: [], segments: [], totalKm: 0, etaDays: -1, arriveDay: -1 });
    if (!this.bridge || !this.planner.built) return fail("Ainda não é possível.");
    const s = this.slot(q.armyId);
    if (s < 0) return fail("Essa hoste não existe mais.");
    const r = this.planFor(s, q.toLon, q.toLat, day, false);
    if (typeof r === "string") return fail(r === "openSea" ? "Mar aberto exige navegação" : "Sem caminho por terra");
    return r.plan;
  }

  endWar(war: number, terms: PeaceTerms, winners: readonly PolityId[], day: number): void {
    const S = this.S;
    // Battles of this war stop where they stand (draw).
    for (const b of S.battles) if (b.warId === war && !b.ended) this.endBattle(b, "draw", day, false);
    for (let i = S.battles.length - 1; i >= 0; i--) if (S.battles[i].ended) S.battles.splice(i, 1);
    S.tally.delete(war);
    if (!this.bridge) return;
    if (terms === "cede") this.cede(war, winners, day);
    this.sendHomeAfterPeace(war, day);
  }

  /**
   * After a peace, every host of the war that stands outside its own land marches home (nearest own
   * settlement), so former enemies never stay stacked on one spot. Player hosts get a notice.
   */
  private sendHomeAfterPeace(war: number, day: number): void {
    const S = this.S;
    const b = this.bridge!;
    const dip = this.ctx.diplomacy;
    const owner = this.ctx.field.owner;
    const grid = this.ctx.world.grid;
    const go: number[] = [];
    for (const s of S.order) {
      if (S.kind[s] !== 0 || S.battle[s] || S.retreatUntil[s] > day) continue;
      const pol = S.polity[s];
      const o = owner[S.cell[s]];
      if (o === pol) continue;
      let inWar = o !== 0 && dip.warBetween(pol, o) === war;
      if (!inWar) {
        const lon = S.lon[s];
        const lat = S.lat[s];
        const reach = 2 * zocKm(S.men[s]);
        for (const t of S.order) {
          if (t === s || S.kind[t] !== 0 || dip.warBetween(pol, S.polity[t]) !== war) continue;
          if (kmBetween(lon, lat, S.lon[t], S.lat[t]) <= Math.max(reach, 2 * zocKm(S.men[t]))) {
            inWar = true;
            break;
          }
        }
      }
      if (inWar) go.push(s);
    }
    for (const s of go) {
      let best = 0;
      let bestKm = 1e9;
      for (const id of b.settlementsOf(S.polity[s])) {
        const st = b.raw(id);
        if (!st) continue;
        const km = grid.distKm(S.cell[s], st.cell);
        if (km < bestKm || (km === bestKm && id < best)) {
          bestKm = km;
          best = id;
        }
      }
      const st = best ? b.raw(best) : null;
      if (!st) continue;
      if (S.posture[s] === POSTURE_CODE.seguir) S.targetArmy[s] = 0;
      S.posture[s] = POSTURE_CODE.marcha;
      if (bestKm < 5) continue;
      const why = this.requestMove(s, st.lon, st.lat, day);
      if (!why) this.alertFor(s, "armyArrived", "armyArrived", day, `${S.names[s]} volta para casa`, `Com a paz selada, a hoste deixa a terra alheia e marcha de volta a ${st.name}.`);
    }
  }

  /** M2a-1 cession (occupation proper is M2a-2): enemy settlements inside a winner army's ZOC change hands. */
  private cede(war: number, winners: readonly PolityId[], day: number): void {
    const S = this.S;
    const b = this.bridge!;
    const taken: { sid: number; to: number }[] = [];
    for (const s of S.order) {
      const p = S.polity[s];
      if (!winners.includes(p) || S.kind[s] !== 0) continue;
      const z = zocKm(S.men[s]);
      b.forEachSettlement((st) => {
        if (st.polity === p || st.mobile || winners.includes(st.polity)) return;
        if (this.ctx.diplomacy.warBetween(p, st.polity) !== war) return;
        if (kmBetween(S.lon[s], S.lat[s], st.lon, st.lat) > z) return;
        if (!taken.some((x) => x.sid === st.id)) taken.push({ sid: st.id, to: p });
      });
    }
    for (const t of taken) {
      const st = b.raw(t.sid);
      if (!st) continue;
      const lon = st.lon;
      const lat = st.lat;
      const from = st.polity;
      b.transferSettlement(t.sid, t.to, day, "peace", true);
      b.pushTransfer({ kind: "stamp", day, polityId: t.to, fromIds: [from], lon, lat, radiusKm: 90, eventId: 0 });
    }
  }

  warScore(war: number, attackers: readonly PolityId[], defenders: readonly PolityId[]): number {
    void defenders;
    const t = this.S.tally.get(war);
    if (!t || !t[2]) return 0;
    void attackers;
    return clamp((30 * (t[0] - t[1])) / Math.max(1, t[2]), -100, 100);
  }

  // ===========================================================================================
  // Read side
  // ===========================================================================================

  private refreshSeen(viewer: number, day: number): void {
    if (viewer === this.seenViewer && day - this.seenDay < 5) return;
    this.seenViewer = viewer;
    this.seenDay = day;
    const mask = this.seenMask;
    mask.fill(0);
    if (!viewer || !this.bridge) return;
    const vp = this.viewerPol;
    vp.fill(0);
    for (const p of this.ctx.society.polities()) if (p.lineageId === viewer) vp[p.id] = 1;
    const owner = this.ctx.field.owner;
    for (let c = 0; c < SIM_CELLS; c++) {
      const o = owner[c];
      if (o && vp[o]) {
        const x = c % SIM_W;
        const y = (c - x) / SIM_W;
        mask[((y / VB) | 0) * VW + ((x / VB) | 0)] = 1;
      }
    }
  }

  private seenBy(s: number, viewer: number): boolean {
    const S = this.S;
    if (!viewer) return false;
    if (this.viewerPol[S.polity[s]]) return true;
    const c = S.cell[s];
    const x = c % SIM_W;
    const y = (c - x) / SIM_W;
    const g = this.ctx.world.grid;
    const ry = Math.ceil(SEEN_KM / (VB * g.cellKmY));
    const rx = Math.min(VW >> 1, Math.ceil(SEEN_KM / (VB * Math.max(1, g.cellKmX[y]))));
    const by = (y / VB) | 0;
    const bx = (x / VB) | 0;
    for (let dy = -ry; dy <= ry; dy++) {
      const yy = by + dy;
      if (yy < 0 || yy >= VH) continue;
      for (let dx = -rx; dx <= rx; dx++) if (this.seenMask[yy * VW + ((((bx + dx) % VW) + VW) % VW)]) return true;
    }
    for (const o of S.order) {
      if (o !== s && this.viewerPol[S.polity[o]] && kmBetween(S.lon[s], S.lat[s], S.lon[o], S.lat[o]) <= SEEN_KM) return true;
    }
    return false;
  }

  armies(viewer: LineageId): ArmyInfo[] {
    const S = this.S;
    if (!S.order.length) return [];
    const day = Math.max(0, this.ctx.world.day);
    if (viewer) this.refreshSeen(viewer, day);
    const out: ArmyInfo[] = [];
    for (const s of S.order) {
      const r = S.routes[s];
      const name = S.names[s];
      const newId = this.sentId[s] !== S.id[s];
      const sendName = newId || this.sentName[s] !== name;
      this.sentId[s] = S.id[s];
      this.sentName[s] = name;
      let heading = 0;
      if (r && r.seg < r.px.length - 1) {
        const dx = (r.px[r.seg + 1] - r.px[r.seg]) * dcosDeg(S.lat[s]);
        const dy = r.py[r.seg + 1] - r.py[r.seg];
        heading = ((Math.atan2(dx, dy) * 180) / Math.PI + 360) % 360;
      }
      out.push({
        id: S.id[s],
        kind: S.kind[s] === 1 ? "colonists" : "army",
        polityId: S.polity[s],
        lineageId: this.bridge ? this.bridge.lineageOf(S.polity[s]) : 0,
        name: sendName ? name : "",
        lon: S.lon[s],
        lat: S.lat[s],
        headingDeg: heading,
        men: Math.round(S.men[s]),
        menMax: Math.round(S.menMax[s]),
        morale: Math.round(S.morale[s] * 1000) / 1000,
        quality: Math.round(S.quality[s] * 100) / 100,
        foodDays: Math.round(S.food[s]),
        posture: POSTURES[S.posture[s]],
        targetArmyId: S.targetArmy[s],
        targetSettlementId: S.targetSettlement[s],
        flags: S.flags[s],
        zocKm: Math.round(zocKm(S.men[s]) * 10) / 10,
        destLon: r ? wrapLon(r.destLon) : NaN,
        destLat: r ? r.destLat : NaN,
        etaDays: r ? Math.max(0, Math.ceil(S.arriveDay[s] - day)) : -1,
        routeRev: r ? S.routeRev[s] : 0,
        routeKm: S.routeKm[s],
        speedKmDay: S.speed[s],
        battleId: S.battle[s],
        siegeId: 0,
        raisedDay: S.raised[s],
        homeSettlementId: S.home[s],
        seen: this.seenBy(s, viewer),
      });
    }
    return out;
  }

  drainRoutes(all: boolean): ArmyRoute[] {
    const S = this.S;
    if (!S.order.length) return EMPTY_ROUTES;
    let out: ArmyRoute[] | null = null;
    for (const s of S.order) {
      const r = S.routes[s];
      if (!r) {
        this.sentRev[s] = S.routeRev[s];
        continue;
      }
      if (!all && this.sentRev[s] === S.routeRev[s]) continue;
      this.sentRev[s] = S.routeRev[s];
      (out ??= []).push({ armyId: S.id[s], rev: S.routeRev[s], plan: r.plan });
    }
    return out ?? EMPTY_ROUTES;
  }

  battles(): BattleInfo[] {
    const S = this.S;
    if (!S.battles.length && !S.ended.length) return EMPTY_BATTLES;
    const out: BattleInfo[] = [];
    for (const b of S.battles) if (!b.ended) out.push(this.battleInfo(b));
    for (const e of S.ended) out.push(e.info);
    return out;
  }

  economy(polity: PolityId): RealmEconomy | null {
    const b = this.bridge;
    if (!b || !b.isAlive(polity)) return null;
    if (!this.S.active && !(this.ctx.diplomacy.playerPolity || this.ctx.diplomacy.playerLineage)) return null;
    const r = this.S.econ.get(polity);
    const stage = b.stageOf(polity);
    const pop = b.polityPop(polity);
    let armies = 0;
    let colonists = 0;
    let upkeep = 0;
    for (const s of this.S.order) {
      if (this.S.polity[s] !== polity) continue;
      if (this.S.kind[s] === 0) {
        armies++;
        upkeep += upkeepOf(this.S.men[s]);
      } else colonists++;
    }
    void MAX_COLONISTS_PER_REALM;
    // Before the realm's first monthly scan (a new dynasty, a realm met this month) the record has no
    // Grão/income yet: estimate them from its settlements now (read-only), so the TopBar never shows
    // "Grão 0" (famine) for a healthy realm.
    let comida = r ? r.comida : 0;
    let net = r ? r.riquezaNet : 0;
    const scanned = !!r && r.month > 0;
    const field = this.ctx.field;
    const focus: { settlementId: number; focus: SettlementFocus }[] = [];
    if (!scanned || this.S.focus.size) {
      let inc = 0;
      let com = 0;
      for (const sid of b.settlementsOf(polity)) {
        const st = b.raw(sid);
        if (!st) continue;
        const v = this.S.focus.get(sid);
        const f = v !== undefined && focusOwner(v) === polity ? focusCode(v) : 0;
        const name = FOCUS_OF_CODE[f];
        if (name) focus.push({ settlementId: sid, focus: name });
        inc += settlementIncome(st.pop, st.stage, field.flags[st.cell], f);
        com += st.cap - st.pop;
      }
      if (!scanned) {
        comida = com;
        net = inc - upkeep;
      }
    }
    const maxMan = r && r.maoMax > 0 ? r.maoMax : MANPOWER_SHARE * pop;
    return {
      polityId: polity,
      riqueza: Math.round(r ? r.riqueza : 100),
      riquezaNet: Math.round(net * 10) / 10,
      comida: Math.round(comida),
      focus,
      maoDeObra: Math.round(r && r.mao >= 0 ? r.mao : maxMan),
      maoDeObraMax: Math.round(maxMan),
      autoridade: Math.round((r ? r.autoridade : 50) * 10) / 10,
      autoridadeNet: Math.round((r ? r.autoridadeNet : 0) * 100) / 100,
      lume: Math.round(b.lume(polity)),
      lumeIncome: Math.round(b.lumeIncome(polity)),
      upkeep: Math.round(upkeep * 10) / 10,
      armies,
      armyLimit: stage ? MAX_ARMIES_BY_STAGE[stage] : 0,
      colonists,
      weariness: this.ctx.diplomacy.weariness(polity),
      prodigyReadyDay: 0,
    };
  }

  // ===========================================================================================
  // Checksum + codec
  // ===========================================================================================

  checksum(h0: number): number {
    const S = this.S;
    if (!S.active) return h0;
    let h = fnv(h0, S.nextArmyId);
    h = fnv(h, S.nextBattleId);
    h = fnv(h, Math.round(S.budget));
    for (const s of S.order) {
      h = fnv(h, S.id[s]);
      h = fnv(h, S.cell[s]);
      h = fnv(h, Math.round(S.men[s]));
      h = fnv(h, Math.round(S.morale[s] * 1000));
      h = fnv(h, Math.round(S.food[s]));
      h = fnv(h, S.posture[s]);
      h = fnv(h, S.flags[s] & ~0);
      h = fnv(h, Math.round(S.routeKm[s]));
    }
    for (const b of S.battles) {
      h = fnv(h, b.id);
      h = fnv(h, b.days);
      h = fnv(h, Math.round(b.side[0].morale * 1000));
      h = fnv(h, Math.round(b.side[1].morale * 1000));
    }
    for (const r of S.econ.values()) h = foldEcon(h, r);
    h = fnv(h, S.focus.size);
    return h >>> 0;
  }

  readonly codec: StateCodec = {
    version: 2,
    save: (w: StateWriter) => {
      this.S.pathCache = this.planner.cache;
      GraphWriter.write(w, this.S);
    },
    load: (r: StateReader) => {
      const S = GraphReader.read(r) as WarState;
      if (!S.battleSites) S.battleSites = new Map();
      this.S = S;
      this.planner.cache = S.pathCache;
      this.slotOf.clear();
      for (const s of S.order) this.slotOf.set(S.id[s], s);
      this.sentRev.fill(0);
      this.sentId.fill(0);
      this.sentName.fill("");
      this.alerts = [];
      this.seenDay = -999;
      this.hUsedN = 0;
      this.hHead.fill(-1);
      this.rebuildHash();
      if (S.active) this.installHooks();
      else if (this.bridge) {
        this.bridge.setWarTerms(null);
        this.bridge.setCapFocus(null);
      }
    },
  };

  get occupationRev(): number {
    return this.S.occupationRev;
  }

  /** Harness/debug counters. */
  stats() {
    const S = this.S;
    return { units: S.order.length, battles: S.battles.length, queue: S.queue.length, budget: S.budget, nodes: this.planner.nodes, edges: this.planner.edges, planWork: this.prof.planWork, cacheHits: this.planner.cacheHits };
  }
}
