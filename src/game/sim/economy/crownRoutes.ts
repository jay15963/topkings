/**
 * M5 Teia de Comércio — Rotas da Coroa (GDD §6d; docs/M5-TEIA-SPEC.md §5). Owner: SIM-ROUTES.
 *
 * Internal routes of a realm between two of its own Feiras: good, units/month, origin and destination
 * (seat settlement ids, stable across web rebuilds). Each route runs once per cycle on slot (id % 30),
 * BEFORE the Feira net's day: moves min(qty, origin surplus above ROUTE_KEEP_MONTHS, what the Tesouro can
 * pay freight for) along the web path, pays freightCost(moved, pathKm) from the Tesouro ("fretes"), counts
 * the units on the web edges (net.noteRouteFlow). No path / war on the path / no surplus / no Tesouro →
 * the route idles with a reason (event on the transition, player only in the Chronicle).
 * AI (tier ≥ 1 realms with ≥ 2 own Feiras) plans routes in its monthly tick (aiPlan).
 *
 * Plain records (few per realm), saved as JSON in the ROTA tail of the economy codec (saveTail.ts).
 * Every loop runs in list order (creation order = id order): deterministic.
 */
import type { OrderRejectReason, PolityId, SettlementId, StateReader, StateWriter } from "../types";
import { fnvWord } from "../world/math";
import { freightPerUnit } from "./freight";
import { ECON_CYCLE_DAYS, GOOD, GOOD_COUNT, type CrownRouteReason, type CrownRouteView, type EconEvent, type EconOrder, type GoodId } from "./types";

/** Max Rotas da Coroa per realm (player and AI). */
export const MAX_CROWN_ROUTES = 12;
/** The origin keeps this many months of its own use of the good. */
export const ROUTE_KEEP_MONTHS = 1;
/** AI: at most this many routes, planned at most once per 6 months. */
export const AI_MAX_ROUTES = 4;
/** Below this a run moved nothing (status noSurplus / noWealth). */
const MIN_MOVE = 0.05;
/** AI: goods it routes between its own Feiras (GDD §6d). */
const AI_GOODS: readonly GoodId[] = [GOOD.grao, GOOD.madeira, GOOD.pedra, GOOD.ferramentas, GOOD.sal, GOOD.armas, GOOD.tecidos];
/** AI: freight per unit at most this share of the good's price. */
const AI_MAX_FREIGHT_SHARE = 0.8;
/** AI: the origin must hold this many times the destination's monthly use (audit 2026-12-05: was 2). */
const AI_SRC_SURPLUS = 1.25;
/** AI: cancel its routes after this many runs in a row without moving. */
const AI_CANCEL_AFTER = 3;

export interface CrownRoute {
  id: number;
  polityId: PolityId;
  good: GoodId;
  qty: number;
  fromFeira: SettlementId;
  toFeira: SettlementId;
  paused: boolean;
  status: CrownRouteReason;
  lastMoved: number;
  lastFreight: number;
  createdDay: number;
  ai: boolean;
  /** Runs in a row that moved nothing (AI cancels at AI_CANCEL_AFTER). Absent in older tails = 0. */
  fails?: number;
}

/** What the routes need from the economy and the Feira net (index.ts builds it). */
export interface CrownRouteHost {
  atWar(a: PolityId, b: PolityId): boolean;
  treasury(p: PolityId): number;
  /** Spend from the Tesouro and book it on the realm's "fretes" line. */
  payFreight(p: PolityId, moedas: number): void;
  /** Own Feira id whose seat is `sid` (0 = not a Feira of p any more). */
  feiraBySeat(p: PolityId, sid: SettlementId): number;
  /** The realm is in at least one war (an empty path then reads "war", else "noPath"). Optional. */
  atWarAny?(p: PolityId): boolean;
  /** Monthly use of good g by the towns of p's Feira f (AI planning). Optional: absent = the AI plans nothing. */
  feiraUse?(p: PolityId, f: number, g: GoodId): number;
  /** Realm price of a good (AI freight gate). */
  price?(p: PolityId, g: GoodId): number;
  /** Name / position of a settlement (views of routes whose Feira is gone). */
  settlementPos?(sid: SettlementId): { lon: number; lat: number; name: string } | null;
  /** The net (market.ts) Teia contract. */
  net: {
    nameOf(f: number): string;
    lonOf(f: number): number;
    latOf(f: number): number;
    ownerOf(f: number): PolityId;
    seatOf(f: number): SettlementId;
    pathKm(a: number, b: number): number;
    pathNodes(a: number, b: number, out: number[]): number[];
    nodeSurplus(f: number, p: PolityId, g: number, keepMonths: number): number;
    nodeTake(f: number, p: PolityId, g: number, qty: number): number;
    nodeGive(f: number, p: PolityId, g: number, qty: number): void;
    noteRouteFlow(a: number, b: number, qty: number): void;
    feirasOfRealm(p: PolityId, out: number[]): number[];
  };
  /** Chronicle events (index.ts reassigns its array on drain: always push through this). */
  pushEvent(e: EconEvent): void;
}

export function createCrownRoutes(host: CrownRouteHost) {
  let list: CrownRoute[] = [];
  let nextId = 1;
  const pathScratch: number[] = [];
  const ownScratch: number[] = [];
  const net = host.net;

  function find(id: number): CrownRoute | null {
    for (const r of list) if (r.id === id) return r;
    return null;
  }
  function countOf(p: PolityId): number {
    let n = 0;
    for (const r of list) if (r.polityId === p) n++;
    return n;
  }
  function setStatus(r: CrownRoute, s: CrownRouteReason, day: number, lon: number, lat: number): void {
    const was = r.status === "ok";
    const now = s === "ok";
    r.status = s;
    if (was === now) return;
    const a = host.feiraBySeat(r.polityId, r.fromFeira);
    const b = host.feiraBySeat(r.polityId, r.toFeira);
    host.pushEvent({
      type: "crownRoute",
      polityId: r.polityId,
      routeId: r.id,
      state: now ? "resumed" : "paused",
      reason: s,
      day,
      lon,
      lat,
      good: r.good,
      fromName: a ? net.nameOf(a) : "",
      toName: b ? net.nameOf(b) : "",
    });
  }

  /** One run of a route (its slot day). */
  function run(r: CrownRoute, day: number): void {
    const p = r.polityId;
    const a = host.feiraBySeat(p, r.fromFeira);
    const b = host.feiraBySeat(p, r.toFeira);
    const lon = a ? net.lonOf(a) : 0;
    const lat = a ? net.latOf(a) : 0;
    r.lastMoved = 0;
    r.lastFreight = 0;
    if (!a || !b || a === b) {
      r.fails = (r.fails ?? 0) + 1;
      return setStatus(r, "gone", day, lon, lat);
    }
    const path = net.pathNodes(a, b, pathScratch);
    const km = path.length > 0 ? net.pathKm(a, b) : -1;
    if (path.length === 0 || km < 0) {
      r.fails = (r.fails ?? 0) + 1;
      return setStatus(r, host.atWarAny && host.atWarAny(p) ? "war" : "noPath", day, lon, lat);
    }
    const g = r.good;
    const sur = net.nodeSurplus(a, p, g, ROUTE_KEEP_MONTHS);
    let move = r.qty < sur ? r.qty : sur > 0 ? sur : 0;
    const fpu = freightPerUnit(km);
    if (fpu > 0 && move > 0) {
      const t = host.treasury(p);
      const room = t > 0 ? t / fpu : 0;
      if (room < move) move = room;
    }
    if (!(move >= MIN_MOVE)) {
      r.fails = (r.fails ?? 0) + 1;
      return setStatus(r, sur < MIN_MOVE ? "noSurplus" : "noWealth", day, lon, lat);
    }
    const got = net.nodeTake(a, p, g, move);
    if (!(got >= MIN_MOVE)) {
      // Nothing left to take after all (store changed under the surplus estimate): give back what moved.
      if (got > 0) net.nodeGive(a, p, g, got);
      r.fails = (r.fails ?? 0) + 1;
      return setStatus(r, "noSurplus", day, lon, lat);
    }
    net.nodeGive(b, p, g, got);
    net.noteRouteFlow(a, b, got);
    const fr = got * fpu;
    if (fr > 0) host.payFreight(p, fr);
    r.lastMoved = got;
    r.lastFreight = fr;
    r.fails = 0;
    setStatus(r, "ok", day, lon, lat);
  }

  const round1 = (v: number) => Math.round(v * 10) / 10;

  const api = {
    /** Route orders only (createCrownRoute / editCrownRoute / cancelCrownRoute); other kinds → "invalid". */
    applyOrder(o: EconOrder, day: number, source: "player" | "ai"): OrderRejectReason | null {
      if (o.kind === "createCrownRoute") {
        const p = o.polityId;
        const g = o.good;
        if (!(g >= 0 && g < GOOD_COUNT) || (g | 0) !== g) return "invalid";
        if (!Number.isFinite(o.qty) || !(o.qty >= 0.1 && o.qty <= 10000)) return "invalid";
        if (o.fromFeira === o.toFeira) return "invalid";
        const a = host.feiraBySeat(p, o.fromFeira);
        const b = host.feiraBySeat(p, o.toFeira);
        if (!a || !b || a === b) return "invalid";
        if (countOf(p) >= MAX_CROWN_ROUTES) return "routeLimit";
        if (net.pathNodes(a, b, pathScratch).length === 0 || net.pathKm(a, b) < 0) return "unreachable";
        list.push({
          id: nextId++,
          polityId: p,
          good: g,
          qty: o.qty,
          fromFeira: o.fromFeira,
          toFeira: o.toFeira,
          paused: false,
          status: "ok",
          lastMoved: 0,
          lastFreight: 0,
          createdDay: day,
          ai: source === "ai",
          fails: 0,
        });
        return null;
      }
      if (o.kind === "editCrownRoute") {
        const r = find(o.routeId);
        if (!r) return "invalid";
        if (r.polityId !== o.polityId) return "notYours";
        if (o.qty === undefined && o.paused === undefined) return "invalid";
        if (o.qty !== undefined && (!Number.isFinite(o.qty) || !(o.qty > 0 && o.qty <= 10000))) return "invalid";
        if (o.qty !== undefined) r.qty = o.qty;
        if (o.paused !== undefined && o.paused !== r.paused) {
          r.paused = !!o.paused;
          // A manual pause is no event (the player did it); resuming waits for the next run's verdict.
          r.status = r.paused ? "paused" : "ok";
          r.fails = 0;
        }
        return null;
      }
      if (o.kind === "cancelCrownRoute") {
        const r = find(o.routeId);
        if (!r) return "invalid";
        if (r.polityId !== o.polityId) return "notYours";
        list = list.filter((x) => x !== r);
        return null;
      }
      return "invalid";
    },
    /** Routes on this slot (id % 30). Call before net.daily(day). */
    daily(day: number): void {
      if (list.length === 0) return;
      const slot = day % ECON_CYCLE_DAYS;
      for (let k = 0; k < list.length; k++) {
        const r = list[k];
        if (r.paused || r.id % ECON_CYCLE_DAYS !== slot) continue;
        run(r, day);
      }
    },
    /**
     * AI planning for realm p (call from its monthly tick; full-detail realms only). Every 6 months
     * (month % 6 === p % 6): drops its routes idle for AI_CANCEL_AFTER runs, then adds at most one route
     * for a good a Feira of its own lacks (< 1 month of use) and another has in surplus (≥ 2 months of
     * the destination's use), when the freight per unit is ≤ 60 % of the price.
     */
    aiPlan(p: PolityId, day: number): void {
      const month = Math.floor(day / ECON_CYCLE_DAYS);
      if (month % 6 !== ((p % 6) + 6) % 6) return;
      let mine = 0;
      let dropped = false;
      for (const r of list)
        if (r.polityId === p) {
          if (r.ai && (r.fails ?? 0) >= AI_CANCEL_AFTER) dropped = true;
          else mine++;
        }
      if (dropped) list = list.filter((r) => !(r.polityId === p && r.ai && (r.fails ?? 0) >= AI_CANCEL_AFTER));
      if (mine >= AI_MAX_ROUTES || !host.feiraUse) return;
      const own = net.feirasOfRealm(p, ownScratch);
      if (own.length < 2) return;
      for (const g of AI_GOODS) {
        const price = host.price ? host.price(p, g) : 1;
        for (let di = 0; di < own.length; di++) {
          const dst = own[di];
          const use = host.feiraUse(p, dst, g);
          if (!(use > 0.1)) continue;
          if (net.nodeSurplus(dst, p, g, 0) >= use) continue;
          const dstSeat = seatOfOwn(p, dst);
          if (dstSeat < 0) continue;
          let dup = false;
          for (const r of list) if (r.polityId === p && r.good === g && r.toFeira === dstSeat) dup = true;
          if (dup) continue;
          let best = 0;
          let bestSur = 0;
          for (let oi = 0; oi < own.length; oi++) {
            const src = own[oi];
            if (src === dst) continue;
            const sur = net.nodeSurplus(src, p, g, ROUTE_KEEP_MONTHS);
            if (sur < AI_SRC_SURPLUS * use || sur <= bestSur) continue;
            // Never route a good back along a route of its own that already feeds src from dst (ping-pong).
            const srcSeat0 = net.seatOf(src);
            let back = false;
            for (const r of list) if (r.polityId === p && r.good === g && r.fromFeira === dstSeat && r.toFeira === srcSeat0) back = true;
            if (back) continue;
            const km = net.pathKm(src, dst);
            if (km < 0 || freightPerUnit(km) > AI_MAX_FREIGHT_SHARE * price) continue;
            best = src;
            bestSur = sur;
          }
          if (!best) continue;
          const qty = round1(Math.min(bestSur / 4, use));
          const srcSeat = seatOfOwn(p, best);
          if (!(qty >= 0.1) || srcSeat < 0) continue;
          if (api.applyOrder({ kind: "createCrownRoute", polityId: p, good: g, qty, fromFeira: srcSeat, toFeira: dstSeat }, day, "ai") === null) return;
        }
      }
    },
    countOf,
    /** Routes of every realm (harness). */
    total: () => list.length,
    /** The viewer's routes (UI and map mode Teia). */
    views(viewer: PolityId): CrownRouteView[] {
      const out: CrownRouteView[] = [];
      for (const r of list) {
        if (r.polityId !== viewer) continue;
        const a = host.feiraBySeat(viewer, r.fromFeira);
        const b = host.feiraBySeat(viewer, r.toFeira);
        const path = a && b ? net.pathNodes(a, b, []).slice() : [];
        const km = a && b && path.length > 0 ? net.pathKm(a, b) : -1;
        const pa = a ? null : host.settlementPos ? host.settlementPos(r.fromFeira) : null;
        const pb = b ? null : host.settlementPos ? host.settlementPos(r.toFeira) : null;
        out.push({
          id: r.id,
          polityId: r.polityId,
          good: r.good,
          qty: r.qty,
          fromFeira: r.fromFeira,
          toFeira: r.toFeira,
          fromName: a ? net.nameOf(a) : pa ? `Feira de ${pa.name}` : "Feira perdida",
          toName: b ? net.nameOf(b) : pb ? `Feira de ${pb.name}` : "Feira perdida",
          fromLon: a ? net.lonOf(a) : pa ? pa.lon : 0,
          fromLat: a ? net.latOf(a) : pa ? pa.lat : 0,
          toLon: b ? net.lonOf(b) : pb ? pb.lon : 0,
          toLat: b ? net.latOf(b) : pb ? pb.lat : 0,
          lastMoved: r.lastMoved,
          lastFreight: r.lastFreight,
          km,
          path,
          paused: r.paused,
          status: r.paused ? "paused" : r.status,
          createdDay: r.createdDay,
          ai: r.ai,
        });
      }
      return out;
    },
    /** GDD §6f: an active (not paused, running) route of p joins Feira seats a and b, either way. */
    linksSeats(p: PolityId, a: SettlementId, b: SettlementId): boolean {
      if (a < 0 || b < 0) return false;
      for (const r of list)
        if (r.polityId === p && !r.paused && r.status === "ok" && ((r.fromFeira === a && r.toFeira === b) || (r.fromFeira === b && r.toFeira === a))) return true;
      return false;
    },
    /** Yearly: drop routes of dead realms (deterministic order kept). */
    compact(alive: (p: PolityId) => boolean): void {
      list = list.filter((r) => alive(r.polityId));
    },
    checksum(h: number): number {
      h = fnvWord(h, nextId);
      for (const r of list) {
        h = fnvWord(h, r.id);
        h = fnvWord(h, Math.round(r.lastMoved * 100) | 0);
        h = fnvWord(h, Math.round(r.qty * 10) | 0);
        h = fnvWord(h, (r.paused ? 1 : 0) + (r.status === "ok" ? 2 : 0) + ((r.fails ?? 0) << 2));
      }
      return h;
    },
    save(w: StateWriter): void {
      w.i32(nextId);
      w.str(JSON.stringify(list));
    },
    load(r: StateReader): void {
      nextId = r.i32();
      const raw = JSON.parse(r.str()) as CrownRoute[];
      list = Array.isArray(raw) ? raw.map((x) => ({ ...x, fails: x.fails ?? 0 })) : [];
    },
    /** Old saves (no ROTA tail). */
    reset(): void {
      list = [];
      nextId = 1;
    },
  };
  /** Seat settlement id of p's own Feira f (−1 = none). */
  function seatOfOwn(p: PolityId, f: number): SettlementId {
    const sid = net.seatOf(f);
    return sid >= 0 && host.feiraBySeat(p, sid) === f ? sid : -1;
  }
  return api;
}
export type CrownRoutes = ReturnType<typeof createCrownRoutes>;
