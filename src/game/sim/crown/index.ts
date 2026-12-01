/**
 * The crown (docs/M2-SPEC.md §2, §3.1, §6): order dispatch + validation + replay log, diplomacy
 * (wars real/abstract, peace offers, truces, weariness), the player's dynasty, and the war AI host.
 * Owned by sim-crown.
 *
 * One validator for everyone: player orders (logged) and AI orders (not logged) go through the same
 * checks; unit/economy orders end in `war.applyOrder`. Spectator mode (no dynasty): nothing runs and
 * nothing is folded into the checksum, so the M1 history stays bit-identical.
 */
import {
  MAX_WARS_WORLD,
  SETTLEMENT_FLAG,
  SIM_CELLS,
  SIM_W,
  type ArmyInfo,
  type BattleInfo,
  type CrownApi,
  type CrownContext,
  type Order,
  type OrderEnvelope,
  type OrderRecord,
  type OrderRejectReason,
  type OrderResult,
  type PolityId,
  type StateCodec,
} from "../types";
import { createWarAi, type AiHost, type WarAiApi } from "../ai";
import { fnvWord } from "../world/math";
import { readJson, writeJson } from "../save/codec";
import { CrownShared } from "./shared";
import { Diplomacy, winnersOf, type WarRec } from "./diplomacy";
import { Dynasty } from "./dynasty";

type Res = Omit<OrderResult, "seq" | "beforeDay">;
const rej = (reason: OrderRejectReason): Res => ({ ok: false, reason });
const OK: Res = { ok: true };

/** Headless-bot order sequence numbers live far from the client's (1, 2, …). */
const BOT_SEQ0 = 1_000_000_000;
/** The bot moves its band camp every this many years (band → tribe needs good land). */
const BOT_CAMP_YEARS = 2;

/** Harness metrics (not sim state that matters: never folded; saved so a resumed run keeps counting). */
export interface CrownStats {
  warsReal: number;
  warsAbstract: number;
  peaces: Record<string, number>;
  /** Day the dynasty's realm first reached tribe (−1 = not yet). */
  bandToTribeDay: number;
}

/** The crown with the worker/harness-side extras (Simulation types it this way). */
export interface CrownImpl extends CrownApi {
  readonly codec: StateCodec;
  readonly ai: WarAiApi;
  /** Headless bot: the war AI plays the player's realm (orders queued, applied logged before the next day). */
  setBot(on: boolean): void;
  readonly bot: boolean;
  /** Apply the bot's queued orders before `beforeDay` (Simulation, end of each day). */
  flushBot(beforeDay: number): void;
  /** A decision for the player appeared since the last call (exact halt; fixed pause). */
  takeDecisionHalt(): boolean;
  /** Restore the order log of a checkpoint (save/resume). */
  restoreLog(log: readonly OrderRecord[]): void;
  /**
   * View deltas the AI consumed while reading the war module (war.armies() sends a unit's name only
   * once; war.battles() hands out an ended battle only once): the snapshot writer merges them back.
   */
  takeViewDeltas(): { names: Map<number, string>; ended: BattleInfo[] };
  stats(): CrownStats;
}

export function createCrown(ctx: CrownContext): CrownImpl {
  const sh = new CrownShared(ctx);
  const dip = new Diplomacy(sh);
  const dyn = new Dynasty(sh);
  let log: OrderRecord[] = [];
  let bot = false;
  let botQueue: Order[] = [];
  let botSeq = BOT_SEQ0;
  let borderSet = new Set<number>();
  /** Rolling scan: 1/12 of the rows per month into borderAcc; swapped in every 12 months. */
  let borderAcc = new Set<number>();
  let borderPart = 0;
  let borderDay = -1;
  let armiesDay = -1;
  let armiesList: ArmyInfo[] = [];
  let viewNames = new Map<number, string>();
  let viewEnded: BattleInfo[] = [];
  let lastCamp = -1e9;
  const stats: CrownStats = { warsReal: 0, warsAbstract: 0, peaces: {}, bandToTribeDay: -1 };
  const nbScratch = new Set<number>();

  const playerPolity = () => dyn.polityId;
  /**
   * A band's camp. SettlementView.flags may lack the mobile bit (the society adds it only when writing
   * snapshot blocks), so a settlement of a band realm counts as its camp too.
   */
  const isCamp = (flags: number, polity: PolityId) => (flags & SETTLEMENT_FLAG.mobile) !== 0 || ctx.bridge?.stageOf(polity) === "band";
  const warsEnabled = () => !!dyn.rec && dyn.rec.status !== "extinct" && !!ctx.bridge;

  const host: AiHost = {
    sh,
    dip,
    dyn,
    get warsEnabled() {
      return warsEnabled();
    },
    get bot() {
      return bot;
    },
    get playerPolity() {
      return playerPolity();
    },
    submit: (order, day, forPlayer) => applyAi(order, day, !!forPlayer),
    submitBot: (order) => {
      botQueue.push(order);
    },
    armiesToday(day) {
      if (day !== armiesDay) {
        armiesList = ctx.war.armies(0);
        armiesDay = day;
        for (const a of armiesList) if (a.name) viewNames.set(a.id, a.name);
      }
      return armiesList;
    },
    battles() {
      const list = ctx.war.battles();
      for (const b of list) if (b.state === "ended") viewEnded.push(b);
      return list;
    },
    borders() {
      // Built by borderMonth (a full scan on the first month wars are enabled, then the rolling
      // scan): never lazily here, so its schedule does not depend on who asks first.
      return borderSet;
    },
  };
  const ai = createWarAi(host);
  dip.onWarStarted = (w) => {
    if (w.mode === "real") stats.warsReal++;
    else stats.warsAbstract++;
    ai.wake([...w.attackers, ...w.defenders]);
  };
  dip.onWarEnded = (_w, cause) => {
    stats.peaces[cause] = (stats.peaces[cause] ?? 0) + 1;
  };

  // ---------------------------------------------------------------------------------------------
  // Validation + dispatch (one validator: player and AI)
  // ---------------------------------------------------------------------------------------------

  function applyPlayer(order: Order, day: number): Res {
    if (order.kind === "foundDynasty") return foundDynasty(order.polityId, day);
    const r = dyn.rec;
    if (!r || r.status === "extinct") return rej("noDynasty");
    if (order.polityId !== r.polityId) return rej("notYours");
    if (!sh.isAlive(order.polityId)) return rej("invalid");
    return apply(order, day, true);
  }

  function applyAi(order: Order, day: number, forPlayer: boolean): Res {
    if (order.kind === "foundDynasty" || order.kind === "nameHouse" || order.kind === "followHeir") return rej("notYours");
    const p = playerPolity();
    if (p && order.polityId === p && !forPlayer) return rej("notYours");
    if (!sh.isAlive(order.polityId)) return rej("invalid");
    return apply(order, day, false);
  }

  function apply(order: Order, day: number, byPlayer: boolean): Res {
    switch (order.kind) {
      case "foundDynasty":
        return rej("invalid");
      case "nameHouse": {
        const r = dyn.rec;
        if (!r || r.status !== "choosing") return rej("invalid");
        if (!(order.index >= 0 && order.index < r.candidates.length) || (order.index | 0) !== order.index) return rej("invalid");
        dyn.nameHouse(order.index, day);
        return OK;
      }
      case "followHeir": {
        const r = dyn.rec;
        if (!r || !r.heirChoices.includes(order.toPolityId) || order.toPolityId === r.polityId) return rej("invalid");
        if (!sh.isAlive(order.toPolityId)) return rej("ended");
        dyn.moveTo(order.toPolityId, day, r.polityId, true);
        return OK;
      }
      case "moveCamp": {
        const b = ctx.bridge;
        if (!b) return rej("notImplemented");
        const s = b.settlement(order.settlementId);
        if (!s || s.polityId !== order.polityId || !isCamp(s.flags, s.polityId)) return rej("invalid");
        if (!Number.isFinite(order.toLon) || !Number.isFinite(order.toLat)) return rej("invalid");
        // sim-war owns the terrain checks (open sea, unplayable cell, ≤ 400 km) and sets the target.
        return ctx.war.applyOrder(order, day);
      }
      case "declareWar":
        return declareWar(order.polityId, order.targetId, day, byPlayer, order);
      case "offerPeace": {
        const w = dip.war(order.warId);
        if (!w) return rej("notAtWar");
        const side = w.attackers.includes(order.polityId) ? 0 : w.defenders.includes(order.polityId) ? 1 : -1;
        if (side < 0) return rej("notAtWar");
        if (order.terms !== "white" && order.terms !== "cede") return rej("invalid");
        if (dip.offers.some((o) => o.warId === w.id && o.from === order.polityId)) return rej("busy");
        const to = side === 0 ? w.defenders[0] : w.attackers[0];
        const o = dip.offer(w.id, order.polityId, to, order.terms, day, to === playerPolity());
        return { ok: true, createdId: o.id };
      }
      case "answerPeace": {
        const o = dip.offers.find((x) => x.id === order.offerId);
        if (!o) return rej("ended");
        if (o.to !== order.polityId) return rej("notYours");
        dip.offers.splice(dip.offers.indexOf(o), 1);
        const w = dip.war(o.warId);
        if (!w) return rej("ended");
        if (order.accept) endWar(w, o.terms === "white" ? "white" : "cede", o.terms === "cede" ? winnersOf(dip, w) : [], day, byPlayer);
        return OK;
      }
      default: {
        // Bands do not make war (Decision 4): no units for a band realm.
        const r = ctx.war.applyOrder(order, day);
        return r;
      }
    }
  }

  function foundDynasty(polityId: PolityId, day: number): Res {
    if (dyn.rec) return rej("invalid");
    if (!sh.isAlive(polityId)) return rej("invalid");
    dyn.found(polityId, day);
    return OK;
  }

  function declareWar(att: PolityId, def: PolityId, day: number, byPlayer: boolean, order: Order): Res {
    if (!def || att === def || !sh.isAlive(def)) return rej("invalid");
    const a = sh.polity(att, day);
    const d = sh.polity(def, day);
    if (!a || !d) return rej("invalid");
    // Bands do not make war and are not attacked (Decision 4; M1 conquest skips mobile realms too).
    if (a.stage === "band" || d.stage === "band") return rej("invalid");
    if (dip.atWar(att, def)) return rej("alreadyAtWar");
    if (dip.hasTruce(att, def, day)) return rej("cooldown");
    if (!byPlayer && dip.wars.length >= MAX_WARS_WORLD) return rej("limit");
    // Shared border: exact scan for the player (rare, the UI waits on it); the AI reads the rolling
    // adjacency (≤ 1 year old, same for every run: deterministic) to keep declarations cheap.
    const borders = byPlayer ? sh.neighboursOf(att, nbScratch) : null;
    if (borders ? !borders.has(def) : !host.borders(day).has(att < def ? att * 65536 + def : def * 65536 + att)) return rej("notNeighbour");
    // Autoridade (economy is sim-war's): pre-check here, the war module charges it in applyOrder.
    const eco = ctx.war.economy(att);
    if (eco && eco.autoridade < 25) return rej("noAuthority");
    const charge = ctx.war.applyOrder(order, day);
    if (!charge.ok && (charge.reason === "noAuthority" || charge.reason === "noWealth")) return charge;
    const mode = dip.lodMode(att, def, playerPolity(), day);
    const w = dip.declare(att, def, day, mode, playerPolity());
    if (a.cultureId === d.cultureId) ctx.bridge?.addLegitimacy(att, -5);
    sh.dirtyPolities();
    return { ok: true, createdId: w.id };
  }

  function endWar(w: WarRec, cause: "white" | "cede", winners: readonly PolityId[], day: number, byPlayer: boolean): void {
    dip.end(w, cause, winners, day, playerPolity(), byPlayer);
    sh.dirtyPolities();
  }

  // ---------------------------------------------------------------------------------------------
  // Periodic
  // ---------------------------------------------------------------------------------------------

  /** One month of the rolling border scan (≈ 43 rows, ~0.05 ms): the AI adjacency is ≤ 1 year old. */
  function borderMonth(day: number): void {
    if (borderDay < 0) {
      borderSet = new Set(sh.allBorders());
      borderDay = day;
      return;
    }
    const rows = ctx.world.grid.h;
    const y0 = Math.floor((borderPart * rows) / 12);
    const y1 = Math.floor(((borderPart + 1) * rows) / 12);
    sh.scanBorders(y0, y1, borderAcc);
    borderPart++;
    if (borderPart === 12) {
      borderSet = borderAcc;
      borderAcc = new Set();
      borderPart = 0;
      borderDay = day;
    }
  }

  /** Abstract → real when the war's front reaches the player's border (monthly, from the adjacency; §2.14). */
  function lodUpgrade(day: number): void {
    const p = playerPolity();
    if (!p || !dip.wars.some((w) => w.mode === "abstract")) return;
    const nb = host.borders(day);
    const touches = (x: PolityId) => nb.has(x < p ? x * 65536 + p : p * 65536 + x);
    for (const w of dip.wars) {
      if (w.mode !== "abstract") continue;
      if (w.attackers.some(touches) || w.defenders.some(touches)) {
        w.mode = "real";
        stats.warsReal++;
        ai.wake([...w.attackers, ...w.defenders]);
      }
    }
  }

  /** The bot's band moves its camp toward the most fertile land nearby (band → tribe). */
  function botCamp(day: number): void {
    const b = ctx.bridge;
    const p = playerPolity();
    if (!b || !p || b.stageOf(p) !== "band" || day - lastCamp < BOT_CAMP_YEARS * 365) return;
    const grid = ctx.world.grid;
    for (const sid of b.settlementsOf(p)) {
      const s = b.settlement(sid);
      if (!s || !isCamp(s.flags, p)) continue;
      const cx = s.cell % SIM_W;
      const cy = (s.cell - cx) / SIM_W;
      let best = s.cell;
      let bestF = grid.fertility[s.cell];
      for (let dy = -4; dy <= 4; dy++)
        for (let dx = -4; dx <= 4; dx++) {
          const y = cy + dy;
          if (y < 0 || y >= grid.h) continue;
          const c = y * SIM_W + ((cx + dx + SIM_W) % SIM_W);
          if (c < 0 || c >= SIM_CELLS || !grid.playable[c] || !grid.land[c]) continue;
          const own = ctx.field.owner[c];
          if (own && own !== p) continue;
          if (grid.fertility[c] > bestF) {
            bestF = grid.fertility[c];
            best = c;
          }
        }
      lastCamp = day;
      if (best !== s.cell) {
        const lon = -180 + ((best % SIM_W) + 0.5) * (360 / SIM_W);
        const lat = 90 - (Math.floor(best / SIM_W) + 0.5) * (360 / SIM_W);
        botQueue.push({ kind: "moveCamp", polityId: p, settlementId: sid, toLon: lon, toLat: lat });
      }
      return;
    }
  }

  // ---------------------------------------------------------------------------------------------
  // The API
  // ---------------------------------------------------------------------------------------------

  const CROWN_CODEC_VERSION = 1;

  const crown: CrownImpl = {
    get playerPolity() {
      return playerPolity();
    },
    get playerLineage() {
      return dyn.lineageId;
    },
    atWar: (a, b) => dip.atWar(a, b),
    warBetween: (a, b) => dip.warBetween(a, b),
    warsOf: (p) => dip.warsOf(p),
    weariness: (p) => dip.weariness(p),
    warMode: (w) => dip.warMode(w),
    init() {},

    submit(env: OrderEnvelope, beforeDay: number): OrderResult {
      log.push({ beforeDay, seq: env.seq, order: env.order });
      let r: Res;
      try {
        r = applyPlayer(env.order, beforeDay);
      } catch (err) {
        // A malformed order must never kill the worker (it is logged; replays reject it the same way).
        void err;
        r = rej("invalid");
      }
      return { seq: env.seq, beforeDay, ...r };
    },

    daily(day) {
      if (!dyn.rec) return;
      dyn.checkRealm(day);
      const p = playerPolity();
      if (p && stats.bandToTribeDay < 0 && ctx.bridge && ctx.bridge.stageOf(p) !== "band" && ctx.bridge.stageOf(p) !== null)
        stats.bandToTribeDay = day;
      if (bot) {
        const r = dyn.rec;
        if (r && r.status === "choosing") botQueue.push({ kind: "nameHouse", polityId: r.polityId, index: 0 });
        for (const o of dip.offers) if (o.to === p && o.day < day) botQueue.push({ kind: "answerPeace", polityId: p, offerId: o.id, accept: dip.aiAccepts(o, day) });
      }
      ai.daily(day);
    },

    monthly(day) {
      if (!dyn.rec) return;
      dip.monthly(day, playerPolity(), ctx.bridge?.abstractConquest ? (a, d, dd) => ctx.bridge?.abstractConquest?.(a, d, dd) ?? false : null);
      if (warsEnabled()) borderMonth(day);
      lodUpgrade(day);
      ai.monthly(day);
    },

    yearly(day) {
      if (!dyn.rec) return;
      dyn.yearly(day);
      dyn.checkSplit(day);
      if (bot) botCamp(day);
      if (dyn.rec.status === "extinct" && ctx.bridge) ctx.bridge.setWarsEnabled(false);
    },

    wars: () => dip.info(),
    peaceOffers: () => {
      const p = playerPolity();
      return p ? dip.offers.filter((o) => o.to === p || o.from === p).map((o) => ({ ...o })) : [];
    },
    dynasty: () => dyn.info(),
    orderLog: () => log,

    checksum(h) {
      if (!dyn.rec && dip.empty) return h;
      h = dyn.checksum(h);
      h = dip.checksum(h);
      h = fnvWord(h, borderDay | 0);
      h = fnvWord(h, borderPart);
      return ai.checksum(h);
    },

    codec: {
      version: CROWN_CODEC_VERSION,
      save(w) {
        dyn.save(w);
        dip.save(w);
        ai.save(w);
        writeJson(w, {
          borderDay,
          borderPart,
          borderAcc: [...borderAcc].sort((a, b) => a - b),
          borders: [...borderSet].sort((a, b) => a - b),
          lastCamp,
          botSeq,
          stats,
        });
      },
      load(r) {
        dyn.load(r);
        dip.load(r);
        ai.load(r);
        const s = readJson<{ borderDay: number; borderPart: number; borderAcc: number[]; borders: number[]; lastCamp: number; botSeq: number; stats: CrownStats }>(r);
        borderDay = s.borderDay;
        borderPart = s.borderPart;
        borderAcc = new Set(s.borderAcc);
        borderSet = new Set(s.borders);
        lastCamp = s.lastCamp;
        botSeq = s.botSeq;
        Object.assign(stats, s.stats);
        armiesDay = -1;
        sh.dirtyPolities();
        botQueue = [];
      },
    },
    ai,
    setBot(on) {
      bot = on;
    },
    get bot() {
      return bot;
    },
    flushBot(beforeDay) {
      if (!botQueue.length) return;
      const q = botQueue;
      botQueue = [];
      for (const order of q) crown.submit({ seq: botSeq++, order }, beforeDay);
    },
    takeDecisionHalt() {
      const any = dip.decisionPending || dyn.decisionPending;
      dip.decisionPending = false;
      dyn.decisionPending = false;
      return any;
    },
    restoreLog(l) {
      log = l.slice();
    },
    takeViewDeltas() {
      const out = { names: viewNames, ended: viewEnded };
      if (viewNames.size) viewNames = new Map();
      if (viewEnded.length) viewEnded = [];
      return out;
    },
    stats: () => stats,
  };
  return crown;
}
