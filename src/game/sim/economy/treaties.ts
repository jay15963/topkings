/**
 * M4 "O Mercado" — trade treaties between realms (docs/M4-SPEC.md §7). Owner: econ-market.
 *
 * Lifecycle: proposed → active → expired | broken | cancelled | refused. Each treaty runs once per
 * cycle on slot (id % 30): the exporter ships from its realm's surplus (capital Feira first) up to
 * qty; the importer pays qty_shipped × price Tesouro → Tesouro (no tariffs). < 50% delivered for 3
 * months, or war between the parties → broken (−10 loyalty at both capitals). AI→player proposals are
 * letters (`awaitingPlayer`, 60 days). AI accepts when the price beats its Feira by 10% and it has the
 * surplus / shortage; AI proposes (≤ 1 per realm per year) when short of a survival or strategic good
 * and a realm at peace on one of its trade routes has surplus. ≤ 8 active treaties per realm.
 * Treaties are rare: plain records (allocated only on proposal), iterated by index.
 */
import type { OrderRejectReason, PolityId, StateReader, StateWriter } from "../types";
import { fnvWord } from "../world/math";
import { ECON_CYCLE_DAYS, GOOD, GOOD_COUNT, type EconEvent, type EconOrder, type TradeFlowView, type TreatyState, type TreatyView } from "./types";
import type { Market, MarketHost } from "./market";
import type { Fiscal } from "./fiscal";

const G = GOOD_COUNT;
const STATES: readonly TreatyState[] = ["proposed", "active", "refused", "broken", "expired", "cancelled"];
const ST_PROPOSED = 0;
const ST_ACTIVE = 1;
const ST_REFUSED = 2;
const ST_BROKEN = 3;
const ST_EXPIRED = 4;
const ST_CANCELLED = 5;
const LETTER_DAYS = 60;
/** A letter to the player waits longer: at high speed it may reach the screen weeks late. */
const PLAYER_LETTER_DAYS = 180;
const MAX_ACTIVE = 8;
const LOW_DELIVERY = 0.5;
const LOW_MONTHS_BREAK = 3;
const BREAK_LOYALTY = -10;
/** Finished treaties stay listed this long (days) before being dropped. */
const KEEP_FINISHED_DAYS = 720;
const AI_SELL_MUL = 1.1;
const AI_BUY_MUL = 0.9;
/** Goods an AI asks for when short (survival + strategic). */
const AI_WANTS: readonly number[] = [GOOD.grao, GOOD.sal, GOOD.armas, GOOD.cavalos, GOOD.estanho, GOOD.ferro, GOOD.tecidos];
const MAX_TREATY_MONTHS = 240;
/** AI letters to the player: at most one waiting, and ≥ this many days between two (any sender). */
const PLAYER_LETTER_GAP_DAYS = 240;

interface TreatyRec {
  id: number;
  proposer: number;
  exporter: number;
  importer: number;
  good: number;
  qty: number;
  price: number;
  months: number;
  state: number;
  proposedDay: number;
  startDay: number;
  monthsDone: number;
  lastShipped: number;
  lowMonths: number;
  awaitingPlayer: boolean;
  expiresDay: number;
  endDay: number;
}

export function createTreaties(host: MarketHost, market: Market, fiscal: Fiscal, events: EconEvent[]) {
  const list: TreatyRec[] = [];
  let nextId = 1;
  /** Last AI proposal year per realm (index polity). */
  let lastAiYear = new Int32Array(0);
  const feirasScratch = new Int32Array(64);

  function deps() {
    return host.deps;
  }
  function isPlayer(p: number): boolean {
    const pl = host.deps.playerPolity();
    return pl > 0 && p === pl;
  }
  function find(id: number): TreatyRec | null {
    for (let i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
    return null;
  }
  function activeCount(p: number): number {
    let c = 0;
    for (let i = 0; i < list.length; i++) {
      const t = list[i];
      if (t.state === ST_ACTIVE && (t.exporter === p || t.importer === p)) c++;
    }
    return c;
  }
  /** Realm stock / monthly use of a good (Σ its Feiras, stale ≤ 1 month). */
  function realmStock(p: number, g: number): number {
    const k = market.realmFeiras(p, feirasScratch);
    let s = 0;
    for (let i = 0; i < k; i++) s += market.stockOf(feirasScratch[i], g);
    return s;
  }
  function realmUse(p: number, g: number): number {
    const k = market.realmFeiras(p, feirasScratch);
    let s = 0;
    for (let i = 0; i < k; i++) s += market.useOf(feirasScratch[i], g);
    return s;
  }
  /** Price of a good at the realm's capital Feira (base if none). */
  function realmPrice(p: number, g: number): number {
    const k = market.realmFeiras(p, feirasScratch);
    return k > 0 ? market.price(feirasScratch[0], g) : market.price(0, g);
  }
  /** May an AI send the player a letter today? Derived from the saved list (no extra state). */
  function playerLetterOk(day: number): boolean {
    const pl = host.deps.playerPolity();
    if (pl <= 0) return true;
    for (let i = 0; i < list.length; i++) {
      const t = list[i];
      if (t.proposer === pl) continue;
      if (t.exporter !== pl && t.importer !== pl) continue;
      if (t.awaitingPlayer || day - t.proposedDay < PLAYER_LETTER_GAP_DAYS) return false;
    }
    return true;
  }
  function emit(t: TreatyRec, day: number): void {
    events.push({ type: "treaty", polityId: t.proposer, otherId: t.proposer === t.exporter ? t.importer : t.exporter, treatyId: t.id, state: STATES[t.state], day });
  }
  function finish(t: TreatyRec, state: number, day: number): void {
    t.state = state;
    t.endDay = day;
    t.awaitingPlayer = false;
    emit(t, day);
    if (state === ST_BROKEN) {
      const d = deps();
      const ca = d.capitalOf(t.exporter);
      const cb = d.capitalOf(t.importer);
      if (ca > 0) d.addLoyalty(ca, BREAK_LOYALTY);
      if (cb > 0) d.addLoyalty(cb, BREAK_LOYALTY);
    }
  }

  /** Would this realm (AI) accept being the given side of the treaty? */
  function aiAccepts(t: TreatyRec, side: number): boolean {
    if (activeCount(side) >= MAX_ACTIVE) return false;
    const fp = realmPrice(side, t.good);
    if (side === t.exporter) {
      const surplus = realmStock(side, t.good) - 3 * realmUse(side, t.good);
      return t.price >= fp * AI_SELL_MUL && surplus >= t.qty * 2;
    }
    const short = realmStock(side, t.good) < 2 * realmUse(side, t.good) + t.qty;
    return t.price <= fp * AI_BUY_MUL * (short ? 1.35 : 1) && deps().treasury(side) >= t.qty * t.price * 3;
  }

  function activate(t: TreatyRec, day: number): void {
    t.state = ST_ACTIVE;
    t.startDay = day;
    t.awaitingPlayer = false;
    emit(t, day);
  }

  function propose(from: number, to: number, good: number, qty: number, price: number, months: number, direction: "send" | "receive", day: number): TreatyRec {
    const t: TreatyRec = {
      id: nextId++,
      proposer: from,
      exporter: direction === "send" ? from : to,
      importer: direction === "send" ? to : from,
      good,
      qty,
      price,
      months,
      state: ST_PROPOSED,
      proposedDay: day,
      startDay: -1,
      monthsDone: 0,
      lastShipped: 0,
      lowMonths: 0,
      awaitingPlayer: isPlayer(to),
      expiresDay: day + (isPlayer(to) ? PLAYER_LETTER_DAYS : LETTER_DAYS),
      endDay: -1,
    };
    list.push(t);
    emit(t, day);
    return t;
  }

  function stepTreaty(t: TreatyRec, day: number): void {
    const d = deps();
    if (t.state === ST_PROPOSED) {
      if (day >= t.expiresDay) {
        finish(t, ST_REFUSED, day);
        return;
      }
      // An AI target answers on its slot.
      const target = t.proposer === t.exporter ? t.importer : t.exporter;
      if (!isPlayer(target)) {
        if (!d.atWar(t.exporter, t.importer) && aiAccepts(t, target)) activate(t, day);
        else finish(t, ST_REFUSED, day);
      }
      return;
    }
    if (t.state !== ST_ACTIVE) return;
    if (d.atWar(t.exporter, t.importer)) {
      finish(t, ST_BROKEN, day);
      return;
    }
    // Ship from the exporter's Feiras (capital first), keep 1 month of own use.
    const k = market.realmFeiras(t.exporter, feirasScratch);
    let need = t.qty;
    for (let i = 0; i < k && need > 1e-4; i++) {
      const got = market.takeSurplus(feirasScratch[i], t.good, need, 1);
      if (got > 0) market.noteDemand(feirasScratch[i], t.good, got);
      need -= got;
    }
    const shipped = t.qty - need;
    const ki = market.realmFeiras(t.importer, feirasScratch);
    if (ki > 0 && shipped > 0) {
      market.deliver(feirasScratch[0], t.good, shipped);
      market.noteSupply(feirasScratch[0], t.good, shipped);
    }
    // Payment Tesouro → Tesouro (what the importer can afford).
    let pay = shipped * t.price;
    const tr = d.treasury(t.importer);
    if (pay > tr) pay = tr > 0 ? tr : 0;
    if (pay > 0) {
      d.addTreasury(t.importer, -pay);
      d.addTreasury(t.exporter, pay);
      fiscal.recordExpense(t.importer, "tratados", pay);
      fiscal.recordIncome(t.exporter, "tratados", pay);
    }
    t.lastShipped = shipped;
    t.monthsDone++;
    const paidShare = shipped > 0 ? pay / (shipped * t.price) : 1;
    if (shipped < t.qty * LOW_DELIVERY || paidShare < LOW_DELIVERY) t.lowMonths++;
    else t.lowMonths = 0;
    if (t.lowMonths >= LOW_MONTHS_BREAK) finish(t, ST_BROKEN, day);
    else if (t.monthsDone >= t.months) finish(t, ST_EXPIRED, day);
  }

  /** AI proposal for realm p (called on its slot, once a year by the gate). */
  function aiPropose(p: number, day: number): void {
    if (isPlayer(p) || activeCount(p) >= MAX_ACTIVE) return;
    // One look per realm per year: the month matching the realm id.
    if (Math.floor(day / ECON_CYCLE_DAYS) % 12 !== p % 12) return;
    const year = Math.floor(day / 360);
    if (p >= lastAiYear.length) {
      let nc = Math.max(64, lastAiYear.length);
      while (nc <= p) nc *= 2;
      const b = new Int32Array(nc).fill(-1);
      b.set(lastAiYear);
      lastAiYear = b;
    }
    if (lastAiYear[p] === year) return;
    const k = market.realmFeiras(p, feirasScratch);
    if (k === 0) return;
    const home = feirasScratch[0];
    // Most urgent shortage.
    let want = -1;
    let worst = 1;
    for (let i = 0; i < AI_WANTS.length; i++) {
      const g = AI_WANTS[i];
      const use = Math.max(market.useOf(home, g), market.demandOf(home, g));
      if (use <= 0.5) continue;
      const cover = market.stockOf(home, g) / use;
      if (cover < worst) {
        worst = cover;
        want = g;
      }
    }
    if (want < 0) return;
    // Partner: a realm at peace on one of the home Feira's routes, with surplus; largest surplus wins.
    const d = deps();
    let bestP = 0;
    let bestS = 0;
    let bestF = 0;
    for (let r = 0; r < tradeRoutes.count(); r++) {
      const a = tradeRoutes.a(r);
      const b = tradeRoutes.b(r);
      const other = a === home ? b : b === home ? a : 0;
      if (other === 0) continue;
      const op = market.polityOf(other);
      if (op <= 0 || op === p || d.atWar(op, p) || activeCount(op) >= MAX_ACTIVE) continue;
      const s = market.stockOf(other, want) - 3 * market.useOf(other, want);
      if (s > bestS || (s === bestS && op < bestP)) {
        bestS = s;
        bestP = op;
        bestF = other;
      }
    }
    const use = Math.max(market.useOf(home, want), market.demandOf(home, want));
    if (bestP === 0 || bestS < use * 0.25) return;
    if (isPlayer(bestP) && !playerLetterOk(day)) return;
    lastAiYear[p] = year;
    const qty = Math.max(0.5, Math.min(bestS / 6, use * 0.5));
    const price = market.price(bestF, want) * (isPlayer(bestP) ? 1.15 : 1.12);
    const t = propose(p, bestP, want, round2(qty), round2(price), 12, "receive", day);
    if (!t.awaitingPlayer && t.state === ST_PROPOSED) {
      // AI↔AI: answered on the treaty's own slot.
    }
  }

  /** Route accessors injected by the façade (trade owns routes). */
  let tradeRoutes = { count: () => 0, a: (_r: number) => 0, b: (_r: number) => 0 };

  const tFlowPool: TradeFlowView[] = [];

  const api = {
    setRoutes(r: { count: () => number; a: (r: number) => number; b: (r: number) => number }): void {
      tradeRoutes = r;
    },
    daily(day: number): void {
      const slot = day % ECON_CYCLE_DAYS;
      for (let i = 0; i < list.length; i++) {
        const t = list[i];
        if (t.id % ECON_CYCLE_DAYS === slot) stepTreaty(t, day);
      }
      // AI proposals: realms whose capital Feira is on this slot, once a year each.
      for (let f = slot === 0 ? ECON_CYCLE_DAYS : slot; f <= market.count; f += ECON_CYCLE_DAYS) {
        const p = market.polityOf(f);
        if (p > 0) aiPropose(p, day);
      }
      // Drop long-finished treaties (rare; splice is fine).
      if (slot === 29) {
        for (let i = list.length - 1; i >= 0; i--) {
          const t = list[i];
          if (t.state !== ST_ACTIVE && t.state !== ST_PROPOSED && day - t.endDay > KEEP_FINISHED_DAYS) list.splice(i, 1);
        }
      }
    },
    applyOrder(o: EconOrder, day: number, _source: "player" | "ai"): OrderRejectReason | null {
      const d = deps();
      switch (o.kind) {
        case "proposeTreaty": {
          const tm = o.terms;
          if (!tm || !(tm.good >= 0 && tm.good < G) || !(tm.qty > 0) || !(tm.price >= 0) || !(tm.months >= 1 && tm.months <= MAX_TREATY_MONTHS)) return "invalid";
          if (o.targetId <= 0 || o.targetId === o.polityId) return "invalid";
          if (d.capitalOf(o.targetId) <= 0) return "invalid";
          if (d.atWar(o.polityId, o.targetId)) return "alreadyAtWar";
          if (activeCount(o.polityId) >= MAX_ACTIVE || activeCount(o.targetId) >= MAX_ACTIVE) return "limit";
          propose(o.polityId, o.targetId, tm.good, tm.qty, tm.price, Math.round(tm.months), tm.direction, day);
          return null;
        }
        case "answerTreaty": {
          const t = find(o.treatyId);
          if (!t || t.state !== ST_PROPOSED) return "noTreaty";
          const target = t.proposer === t.exporter ? t.importer : t.exporter;
          if (target !== o.polityId) return "notYours";
          if (o.accept) {
            if (d.atWar(t.exporter, t.importer)) return "alreadyAtWar";
            if (activeCount(o.polityId) >= MAX_ACTIVE) return "limit";
            activate(t, day);
          } else finish(t, ST_REFUSED, day);
          return null;
        }
        case "cancelTreaty": {
          const t = find(o.treatyId);
          if (!t || (t.state !== ST_ACTIVE && t.state !== ST_PROPOSED)) return "noTreaty";
          if (t.exporter !== o.polityId && t.importer !== o.polityId) return "notYours";
          finish(t, ST_CANCELLED, day);
          return null;
        }
        default:
          return "invalid";
      }
    },
    /** Treaties involving the viewer (all when viewer = 0), newest first. */
    views(viewer: PolityId): TreatyView[] {
      const out: TreatyView[] = [];
      for (let i = list.length - 1; i >= 0; i--) {
        const t = list[i];
        if (viewer > 0 && t.exporter !== viewer && t.importer !== viewer) continue;
        const other = t.proposer === t.exporter ? t.importer : t.exporter;
        out.push({
          id: t.id,
          fromId: t.proposer,
          fromName: host.polityName(t.proposer),
          toId: other,
          toName: host.polityName(other),
          terms: { good: t.good, qty: t.qty, price: t.price, months: t.months, direction: t.proposer === t.exporter ? "send" : "receive" },
          state: STATES[t.state],
          startDay: t.startDay,
          monthsDone: t.monthsDone,
          lastShipped: t.lastShipped,
          awaitingPlayer: t.awaitingPlayer && t.state === ST_PROPOSED,
          expiresDay: t.state === ST_PROPOSED ? t.expiresDay : t.startDay >= 0 ? t.startDay + t.months * ECON_CYCLE_DAYS : t.expiresDay,
        });
      }
      return out;
    },
    /** Active treaties as golden map flows (capital Feira hubs). */
    flows(out: TradeFlowView[]): TradeFlowView[] {
      let k = 0;
      for (let i = 0; i < list.length; i++) {
        const t = list[i];
        if (t.state !== ST_ACTIVE) continue;
        const ne = market.realmFeiras(t.exporter, feirasScratch);
        if (ne === 0) continue;
        const fa = feirasScratch[0];
        const ni = market.realmFeiras(t.importer, feirasScratch);
        if (ni === 0) continue;
        const fb = feirasScratch[0];
        let v = tFlowPool[k];
        if (!v) tFlowPool[k] = v = { fromLon: 0, fromLat: 0, toLon: 0, toLat: 0, good: 0, qty: 0, kind: "tratado", blocked: false };
        k++;
        v.fromLon = market.lon(fa);
        v.fromLat = market.lat(fa);
        v.toLon = market.lon(fb);
        v.toLat = market.lat(fb);
        v.good = t.good;
        v.qty = t.lastShipped;
        v.kind = "tratado";
        v.blocked = false;
        out.push(v);
      }
      return out;
    },
    activeCount,
    checksum(h: number): number {
      h = fnvWord(h, nextId);
      for (let i = 0; i < list.length; i++) {
        const t = list[i];
        h = fnvWord(h, t.id);
        h = fnvWord(h, (t.state << 24) ^ (t.good << 16) ^ t.monthsDone);
        h = fnvWord(h, Math.round(t.lastShipped * 100) | 0);
        h = fnvWord(h, Math.round(t.qty * 100) | 0);
      }
      return h;
    },
    save(w: StateWriter): void {
      w.i32(nextId);
      w.i32(list.length);
      for (const t of list) {
        w.i32(t.id);
        w.i32(t.proposer);
        w.i32(t.exporter);
        w.i32(t.importer);
        w.u8(t.good);
        w.f64(t.qty);
        w.f64(t.price);
        w.i32(t.months);
        w.u8(t.state);
        w.i32(t.proposedDay);
        w.i32(t.startDay);
        w.i32(t.monthsDone);
        w.f64(t.lastShipped);
        w.u8(t.lowMonths);
        w.u8(t.awaitingPlayer ? 1 : 0);
        w.i32(t.expiresDay);
        w.i32(t.endDay);
      }
      w.i32(lastAiYear.length);
      w.array(lastAiYear);
    },
    load(r: StateReader): void {
      nextId = r.i32();
      list.length = 0;
      const n = r.i32();
      for (let i = 0; i < n; i++) {
        list.push({
          id: r.i32(),
          proposer: r.i32(),
          exporter: r.i32(),
          importer: r.i32(),
          good: r.u8(),
          qty: r.f64(),
          price: r.f64(),
          months: r.i32(),
          state: r.u8(),
          proposedDay: r.i32(),
          startDay: r.i32(),
          monthsDone: r.i32(),
          lastShipped: r.f64(),
          lowMonths: r.u8(),
          awaitingPlayer: r.u8() === 1,
          expiresDay: r.i32(),
          endDay: r.i32(),
        });
      }
      lastAiYear = new Int32Array(r.i32());
      r.arrayInto(lastAiYear);
    },
  };
  return api;
}
export type Treaties = ReturnType<typeof createTreaties>;

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}
