/**
 * M4 "O Mercado" — organic trade between Feiras (docs/M4-SPEC.md §6). Owner: econ-market.
 *
 * Routes = pairs of Feiras whose hubs are close enough by land/river (≤ 900 km) or sea (≤ 2500 km,
 * both with a Porto; > 600 km needs the Vela Idea). ≤ 6 shortest routes per Feira, rebuilt with the
 * Feiras. Each route runs once per cycle on slot (index % 30): goods flow from the cheap Feira to the
 * dear one while the price gap beats the friction (distance + tariff), limited by the route capacity
 * and by the exporter's surplus (above 2 months of use). War between the two realms, a siege at a hub
 * or an active Rascunho near the road closes / halves it. Merchants' margin goes to the exporter
 * hub's artesãos (savings → organic investment); the importer realm collects its tariff.
 */
import type { StateReader, StateWriter } from "../types";
import { fnvWord } from "../world/math";
import { ECON_CYCLE_DAYS, GOOD_COUNT, type EconEvent, type TradeFlowView } from "./types";
import { ideaIndex, kmBetween, type Market, type MarketHost } from "./market";
import type { Fiscal } from "./fiscal";

const G = GOOD_COUNT;
const LAND_ROUTE_KM = 900;
const SEA_ROUTE_KM = 2500;
const SEA_NO_SAIL_KM = 600;
const MAX_ROUTES_PER_FEIRA = 6;
const MODE_MUL: readonly number[] = [1, 1.5, 2.5];
export const ROUTE_MODE_KIND: readonly TradeFlowView["kind"][] = ["terra", "rio", "mar"];
/** Base caravan capacity of a hub without Mercado/Porto (units/month). */
const HUB_BASE_COMMERCE = 40;
/** Share of the remaining capacity one good may take per pass. */
const GOOD_SHARE = 0.35;
/** Exporter keeps this many months of its own use. */
const KEEP_MONTHS = 2;
const RASCUNHO_KM = 80;
/** Gap passes (descending thresholds: the widest gaps fill first, no sort). */
const PASSES: readonly number[] = [0.6, 0.25, 0.02];
const MAX_FLOW_VIEWS = 200;

export function createTrade(host: MarketHost, market: Market, fiscal: Fiscal, events: EconEvent[]) {
  let n = 0;
  let rA = new Int32Array(0);
  let rB = new Int32Array(0);
  let rKm = new Float32Array(0);
  let rMode = new Uint8Array(0);
  let rCap = new Float32Array(0);
  let rBlocked = new Uint8Array(0);
  let rClosedSent = new Uint8Array(0);
  /** Signed flow last cycle per good (+ = A→B), units/month. */
  let rFlow = new Float32Array(0);
  /** Goods seen per realm (bit g) and whether the realm was scanned once (arrival events). */
  let seen = new Uint32Array(0);
  let primed = new Uint8Array(0);
  /** Moedas moved last month (all routes, for the harness). */
  let volumeCur = 0;
  let volumeLast = 0;
  const gap = new Float32Array(G);
  const done = new Uint8Array(G);
  const velaIdx = ideaIndex("vela");

  function ensureRealm(p: number): void {
    if (p < seen.length) return;
    let nc = Math.max(64, seen.length);
    while (nc <= p) nc *= 2;
    const s = new Uint32Array(nc);
    s.set(seen);
    seen = s;
    const q = new Uint8Array(nc);
    q.set(primed);
    primed = q;
  }

  function hasVela(p: number): boolean {
    return velaIdx >= 0 && p > 0 && (host.deps.ideasMask(p) & (1 << velaIdx)) !== 0;
  }

  function rebuildRoutes(): void {
    const F = market.count;
    const deps = host.deps;
    const grid = deps.grid;
    const hubCell = new Int32Array(F + 1);
    const hubPort = new Uint8Array(F + 1);
    const hubRiver = new Int32Array(F + 1);
    for (let f = 1; f <= F; f++) {
      const v = deps.settlement(market.hubSid(f));
      const hs = market.hubSlot(f);
      hubCell[f] = v ? v.cell : 0;
      // A Feira is a sea port when any member has a working Porto on the coast.
      let port = 0;
      for (let k = market.memberStart(f); k < market.memberEnd(f) && !port; k++) {
        const ms = market.member(k);
        const mv = deps.settlement(host.slotSettlement()[ms]);
        if (mv && host.hasPort(ms) && grid.coastKm[mv.cell] <= 15) port = 1;
      }
      hubPort[f] = port;
      void hs;
      hubRiver[f] = v ? market.riverOfCell(v.cell) : 0;
    }
    // Candidates per Feira (sorted by km, ties by id), then union of each Feira's 6 shortest.
    const keyA: number[] = [];
    const keyB: number[] = [];
    const kms: number[] = [];
    const modes: number[] = [];
    const seenPair = new Set<number>();
    const cand: { g: number; km: number; mode: number }[] = [];
    for (let f = 1; f <= F; f++) {
      cand.length = 0;
      const lf = market.lon(f);
      const af = market.lat(f);
      for (let g = 1; g <= F; g++) {
        if (g === f) continue;
        if (Math.abs(market.lat(g) - af) > SEA_ROUTE_KM / 110.57) continue;
        const km = kmBetween(lf, af, market.lon(g), market.lat(g));
        let mode = -1;
        if (km <= LAND_ROUTE_KM) mode = hubRiver[f] !== 0 && hubRiver[f] === hubRiver[g] ? 1 : 0;
        if (hubPort[f] && hubPort[g] && km <= SEA_ROUTE_KM) {
          const sail = hasVela(market.polityOf(f)) || hasVela(market.polityOf(g));
          if (km <= SEA_NO_SAIL_KM || sail) {
            if (mode === -1 || (sail && mode === 0)) mode = 2;
          }
        }
        if (mode >= 0) cand.push({ g, km, mode });
      }
      cand.sort((x, y) => x.km - y.km || x.g - y.g);
      for (let k = 0; k < cand.length && k < MAX_ROUTES_PER_FEIRA; k++) {
        const a = Math.min(f, cand[k].g);
        const b = Math.max(f, cand[k].g);
        const key = a * 65536 + b;
        if (seenPair.has(key)) continue;
        seenPair.add(key);
        keyA.push(a);
        keyB.push(b);
        kms.push(cand[k].km);
        modes.push(cand[k].mode);
      }
    }
    // Stable order: by (a, b).
    const idx = keyA.map((_, i) => i).sort((x, y) => keyA[x] - keyA[y] || keyB[x] - keyB[y]);
    // Keep old flows / closed flags for routes that survive.
    const oldKey = new Map<number, number>();
    for (let r = 0; r < n; r++) oldKey.set(rA[r] * 65536 + rB[r], r);
    const oFlow = rFlow;
    const oClosed = rClosedSent;
    const oBlocked = rBlocked;
    n = idx.length;
    rA = new Int32Array(n);
    rB = new Int32Array(n);
    rKm = new Float32Array(n);
    rMode = new Uint8Array(n);
    rCap = new Float32Array(n);
    rBlocked = new Uint8Array(n);
    rClosedSent = new Uint8Array(n);
    rFlow = new Float32Array(n * G);
    for (let r = 0; r < n; r++) {
      const i = idx[r];
      rA[r] = keyA[i];
      rB[r] = keyB[i];
      rKm[r] = kms[i];
      rMode[r] = modes[i];
      const o = oldKey.get(keyA[i] * 65536 + keyB[i]);
      if (o !== undefined) {
        rClosedSent[r] = oClosed[o];
        rBlocked[r] = oBlocked[o];
        for (let g = 0; g < G; g++) rFlow[r * G + g] = oFlow[o * G + g];
      }
    }
  }

  function hubCommerce(f: number): number {
    const hs = market.hubSlot(f);
    if (hs < 0) return HUB_BASE_COMMERCE;
    const v = host.deps.settlement(market.hubSid(f));
    const road = v ? host.deps.roadFactor(v.cell) : 1;
    return HUB_BASE_COMMERCE + host.commerce(hs) + 30 * (road > 1 ? road - 1 : 0);
  }

  /** Scan a Feira's stock into its realm's seen-goods mask. */
  function scanSeen(f: number): void {
    const p = market.polityOf(f);
    if (p <= 0) return;
    ensureRealm(p);
    let m = seen[p];
    for (let g = 0; g < G; g++) if (market.stockOf(f, g) > 0.01) m |= 1 << g;
    seen[p] = m >>> 0;
    primed[p] = 1;
  }

  function stepRoute(r: number, day: number): void {
    const a = rA[r];
    const b = rB[r];
    if (a > market.count || b > market.count) return;
    const deps = host.deps;
    const pa = market.polityOf(a);
    const pb = market.polityOf(b);
    let blocked = pa !== pb && pa > 0 && pb > 0 && deps.atWar(pa, pb);
    if (!blocked && host.besieged) blocked = host.besieged(market.hubSid(a)) || host.besieged(market.hubSid(b));
    const o = r * G;
    if (blocked) {
      for (let g = 0; g < G; g++) rFlow[o + g] = 0;
      rBlocked[r] = 1;
      if (!rClosedSent[r]) {
        rClosedSent[r] = 1;
        events.push({ type: "routeClosed", a: pa, b: pb, day, lon: (market.lon(a) + market.lon(b)) * 0.5, lat: (market.lat(a) + market.lat(b)) * 0.5 });
      }
      return;
    }
    rBlocked[r] = 0;
    rClosedSent[r] = 0;
    const km = rKm[r];
    let capMul = MODE_MUL[rMode[r]] * (600 / (km > 600 ? km : 600));
    if (host.rascunhoNear && host.rascunhoNear((market.lon(a) + market.lon(b)) * 0.5, (market.lat(a) + market.lat(b)) * 0.5, RASCUNHO_KM)) capMul *= 0.5;
    const cap = (120 * (hubCommerce(a) + hubCommerce(b))) / 100 * capMul;
    rCap[r] = cap;
    const baseFric = 0.1 + km / 3000;
    const fricAB = baseFric + (pa !== pb ? fiscal.tariffPct(pb) / 100 : 0);
    const fricBA = baseFric + (pa !== pb ? fiscal.tariffPct(pa) / 100 : 0);
    for (let g = 0; g < G; g++) {
      const pA = market.price(a, g);
      const pB = market.price(b, g);
      const gab = (pB - pA * (1 + fricAB)) / pA;
      const gba = (pA - pB * (1 + fricBA)) / pB;
      gap[g] = gab > 0 ? gab : gba > 0 ? -gba : 0;
      done[g] = 0;
      rFlow[o + g] = 0;
    }
    let left = cap;
    for (let pass = 0; pass < PASSES.length && left > 0.01; pass++) {
      const th = PASSES[pass];
      for (let g = 0; g < G && left > 0.01; g++) {
        if (done[g]) continue;
        const gg = gap[g];
        const mag = gg > 0 ? gg : -gg;
        if (mag < th) continue;
        done[g] = 1;
        const fx = gg > 0 ? a : b;
        const fy = gg > 0 ? b : a;
        const want = left * (mag >= 0.6 ? 1 : mag / 0.6) * GOOD_SHARE;
        const surplus = market.stockOf(fx, g) - KEEP_MONTHS * market.useOf(fx, g);
        if (surplus <= 0.01) continue;
        const got = market.takeSurplus(fx, g, want < surplus ? want : surplus, KEEP_MONTHS);
        if (got <= 0) continue;
        market.deliver(fy, g, got);
        market.noteDemand(fx, g, got);
        market.noteSupply(fy, g, got);
        left -= got;
        rFlow[o + g] = gg > 0 ? got : -got;
        const px = market.price(fx, g);
        const py = market.price(fy, g);
        const px2 = market.polityOf(fx);
        const py2 = market.polityOf(fy);
        const value = got * py;
        volumeCur += value;
        const tar = px2 !== py2 ? fiscal.tariff(py2, value) : 0;
        const margin = got * (py - px * (1 + baseFric)) - tar;
        if (margin > 0) {
          const hs = market.hubSlot(fx);
          if (hs >= 0) host.addSavings(hs, 1, margin);
        }
        // First arrival of a good in a realm.
        if (py2 > 0) {
          ensureRealm(py2);
          if (primed[py2] && (seen[py2] & (1 << g)) === 0) {
            events.push({ type: "goodArrived", polityId: py2, good: g, day, lon: market.lon(fy), lat: market.lat(fy) });
          }
          seen[py2] = (seen[py2] | (1 << g)) >>> 0;
        }
      }
    }
  }

  const flowPool: TradeFlowView[] = [];

  const api = {
    get routeCount() {
      return n;
    },
    rebuildRoutes,
    daily(day: number): void {
      const slot = day % ECON_CYCLE_DAYS;
      if (slot === 0) {
        volumeLast = volumeCur;
        volumeCur = 0;
      }
      for (let f = slot === 0 ? ECON_CYCLE_DAYS : slot; f <= market.count; f += ECON_CYCLE_DAYS) scanSeen(f);
      for (let r = slot; r < n; r += ECON_CYCLE_DAYS) stepRoute(r, day);
    },
    /** Moedas traded on all routes last month. */
    volume(): number {
      return volumeLast;
    },
    routeA(r: number): number {
      return rA[r];
    },
    routeB(r: number): number {
      return rB[r];
    },
    routeKm(r: number): number {
      return rKm[r];
    },
    routeMode(r: number): number {
      return rMode[r];
    },
    routeCap(r: number): number {
      return rCap[r];
    },
    routeBlocked(r: number): boolean {
      return rBlocked[r] === 1;
    },
    flow(r: number, g: number): number {
      return rFlow[r * G + g];
    },
    /** Net imports (+) / exports (−) of a Feira for a good last cycle. */
    feiraNet(f: number, g: number): number {
      let s = 0;
      for (let r = 0; r < n; r++) {
        if (rA[r] === f) s -= rFlow[r * G + g];
        else if (rB[r] === f) s += rFlow[r * G + g];
      }
      return s;
    },
    /**
     * The strongest flows for the map (≤ 200; blocked routes listed once with qty 0). Pooled views; the
     * returned array is reused between calls.
     */
    flows(out: TradeFlowView[]): TradeFlowView[] {
      out.length = 0;
      let k = 0;
      const take = (): TradeFlowView => {
        let v = flowPool[k];
        if (!v) flowPool[k] = v = { fromLon: 0, fromLat: 0, toLon: 0, toLat: 0, good: 0, qty: 0, kind: "terra", blocked: false };
        k++;
        return v;
      };
      for (let r = 0; r < n; r++) {
        const a = rA[r];
        const b = rB[r];
        if (a > market.count || b > market.count) continue;
        if (rBlocked[r]) {
          const v = take();
          v.fromLon = market.lon(a);
          v.fromLat = market.lat(a);
          v.toLon = market.lon(b);
          v.toLat = market.lat(b);
          v.good = 0;
          v.qty = 0;
          v.kind = ROUTE_MODE_KIND[rMode[r]];
          v.blocked = true;
          out.push(v);
          continue;
        }
        for (let g = 0; g < G; g++) {
          const q = rFlow[r * G + g];
          if (q > -0.5 && q < 0.5) continue;
          const v = take();
          const fwd = q > 0;
          v.fromLon = market.lon(fwd ? a : b);
          v.fromLat = market.lat(fwd ? a : b);
          v.toLon = market.lon(fwd ? b : a);
          v.toLat = market.lat(fwd ? b : a);
          v.good = g;
          v.qty = fwd ? q : -q;
          v.kind = ROUTE_MODE_KIND[rMode[r]];
          v.blocked = false;
          out.push(v);
        }
      }
      if (out.length > MAX_FLOW_VIEWS) {
        out.sort((x, y) => (y.blocked ? 1e9 : y.qty) - (x.blocked ? 1e9 : x.qty));
        out.length = MAX_FLOW_VIEWS;
      }
      return out;
    },
    checksum(h: number): number {
      h = fnvWord(h, n);
      for (let r = 0; r < n; r++) {
        h = fnvWord(h, (rA[r] << 16) ^ rB[r] ^ (rBlocked[r] << 31));
        for (let g = 0; g < G; g++) {
          const q = rFlow[r * G + g];
          if (q !== 0) h = fnvWord(h, Math.round(q * 100) | 0);
        }
      }
      return h;
    },
    save(w: StateWriter): void {
      w.i32(n);
      w.array(rA);
      w.array(rB);
      w.array(rKm);
      w.array(rMode);
      w.array(rCap);
      w.array(rBlocked);
      w.array(rClosedSent);
      w.array(rFlow);
      w.i32(seen.length);
      w.array(seen);
      w.array(primed);
      w.f64(volumeCur);
      w.f64(volumeLast);
    },
    load(r: StateReader): void {
      n = r.i32();
      rA = new Int32Array(n);
      rB = new Int32Array(n);
      rKm = new Float32Array(n);
      rMode = new Uint8Array(n);
      rCap = new Float32Array(n);
      rBlocked = new Uint8Array(n);
      rClosedSent = new Uint8Array(n);
      rFlow = new Float32Array(n * G);
      r.arrayInto(rA);
      r.arrayInto(rB);
      r.arrayInto(rKm);
      r.arrayInto(rMode);
      r.arrayInto(rCap);
      r.arrayInto(rBlocked);
      r.arrayInto(rClosedSent);
      r.arrayInto(rFlow);
      const sl = r.i32();
      seen = new Uint32Array(sl);
      primed = new Uint8Array(sl);
      r.arrayInto(seen);
      r.arrayInto(primed);
      volumeCur = r.f64();
      volumeLast = r.f64();
    },
  };
  return api;
}
export type Trade = ReturnType<typeof createTrade>;
