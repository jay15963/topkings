/**
 * M4 "O Mercado" — Feiras (market regions) and prices (docs/M4-SPEC.md §4 Mercado, §5, §10, §11).
 * Owner: econ-market. Also hosts the façade `createMarketLayer` that bundles market + trade + fiscal +
 * treaties for econ-integration (index.ts): one daily(day), one yearly(), one codec, one checksum.
 *
 * Perf rules: typed arrays only in the hot path, each Feira / route / realm processed once per
 * 30-day cycle on its slot (id % 30), no allocation per day (rebuilds are yearly / on transfer).
 */
import type { OrderRejectReason, PolityId, SettlementId, StateReader, StateWriter, StateCodec } from "../types";
import { cosDeg, fnvWord, FNV_OFFSET } from "../world/math";
import { IDEAS } from "../ideas/catalog";
import { BASE_PRICE } from "./catalog";
import { buildingIndex, slotOfId, type EconCore, type EconFiscalPort, type EconMarketPort } from "./production";
import { createTrade, type Trade } from "./trade";
import { createFiscal, HEAD_TAX_RATE, type Fiscal } from "./fiscal";
import { createTreaties, type Treaties } from "./treaties";
import {
  ECON_CYCLE_DAYS,
  GOOD_COUNT,
  MAX_LOTS,
  PRICE_ELASTICITY,
  PRICE_MAX_MUL,
  PRICE_MIN_MUL,
  type EconEvent,
  type EconOrder,
  type EconomyDeps,
  type FeiraView,
  type TradeFlowView,
} from "./types";

const G = GOOD_COUNT;

/** Base prices come from the catalog (spec §1); re-exported for trade/treaties/UI. */
export { BASE_PRICE };

/** Price smoothing per Feira cycle (spec §4: p ← p + 0.35 × (target − p)). */
const PRICE_SMOOTH = 0.35;
/** Months of use a city keeps before the rest counts as market supply. */
const SURPLUS_MONTHS = 3;
/** Feira graph (spec §5). */
const LAND_EDGE_KM = 220;
const RIVER_EDGE_KM = 600;
const SEA_EDGE_KM = 500;
const MAX_FEIRA_MEMBERS = 40;
const LONE_FEIRA_POP = 1000;
const RIVER_MIN = 4;
/** Spike hysteresis: emit at ≥ 3× base, re-arm below 2.4×. */
const SPIKE_ON = 3;
const SPIKE_OFF = 2.4;

/** 16 painted tones for Feira washes (ochre, teal, madder, indigo…). */
export const FEIRA_PALETTE: readonly number[] = [
  0xc8843c, 0x4f8f86, 0xa8473d, 0x4a5d8f, 0x9a8a3a, 0x7d4f7a, 0x3f7a4a, 0xc0a062, 0x5c88b0, 0xb0603a, 0x6b7f3c, 0x8c5a8a,
  0x2f6f78, 0xc77d6a, 0x7a6a4a, 0x50709a,
];

/**
 * What the market needs from the rest of the economy. econ-integration implements it on top of the
 * econ-core SoA (getters, because econ-core may grow/reallocate its arrays).
 */
export interface MarketHost {
  readonly deps: EconomyDeps;
  /** High-water slot count (slots 0..n-1 may be free: slotSettlement = −1). */
  slotCount(): number;
  /** slot → settlement id, −1 = free slot. */
  slotSettlement(): Int32Array;
  /** settlement id → slot, −1 = none. */
  slotOf(id: SettlementId): number;
  /** [slot × GOOD_COUNT] units in the celeiro (econ-core `stock`). */
  stock(): Float32Array;
  /** [slot × GOOD_COUNT] last month's use (econ-core `consumed`). */
  consumed(): Float32Array;
  /** [slot] Feira id (econ-core `feira`, written by the market on rebuild). */
  feiraOf(): Uint16Array;
  /** Σ institution `comercio` of the settlement's lots (Mercado/Porto/Estrada), units/month. */
  commerce(slot: number): number;
  /** Has a working Porto lot. */
  hasPort(slot: number): boolean;
  /** Merchant profits go to a stratum's savings (organic investment). */
  addSavings(slot: number, stratum: number, amount: number): void;
  settlementName(id: SettlementId): string;
  polityName(id: PolityId): string;
  /** Optional hooks (siege / active Rascunho near a route midpoint). */
  besieged?(id: SettlementId): boolean;
  rascunhoNear?(lon: number, lat: number, km: number): boolean;
}

/** Deterministic km between two lon/lat points (equirectangular at the mean latitude; E–W wrap). */
export function kmBetween(lon1: number, lat1: number, lon2: number, lat2: number): number {
  let dl = lon2 - lon1;
  if (dl > 180) dl -= 360;
  else if (dl < -180) dl += 360;
  const x = dl * 111.32 * cosDeg((lat1 + lat2) * 0.5);
  const y = (lat2 - lat1) * 110.57;
  return Math.sqrt(x * x + y * y);
}

/** x^0.75 with sqrt only (deterministic across engines). */
function pow075(x: number): number {
  const s = Math.sqrt(x);
  return s * Math.sqrt(s);
}
// The spec freezes the elasticity at 0.75; keep the import honest.
if (PRICE_ELASTICITY !== 0.75) throw new Error("market: PRICE_ELASTICITY changed, update pow075");

export function ideaIndex(key: string): number {
  for (const d of IDEAS) if (d.key === key) return d.index;
  return -1;
}

export function createMarket(host: MarketHost, events: EconEvent[]) {
  let cap = 0;
  /** Feira ids 1..count (0 = none). */
  let count = 0;
  let price = new Float32Array(0);
  let supCur = new Float32Array(0);
  let supPrev = new Float32Array(0);
  let demCur = new Float32Array(0);
  let demPrev = new Float32Array(0);
  /** Aggregated member stock / use, refreshed on the Feira's slot (stale ≤ 1 month). */
  let fStock = new Float32Array(0);
  let fUse = new Float32Array(0);
  let hubSid = new Int32Array(0);
  let fPolity = new Int32Array(0);
  let fLon = new Float32Array(0);
  let fLat = new Float32Array(0);
  let fColor = new Uint32Array(0);
  let spikeMask = new Uint32Array(0);
  /** CSR members (slot indexes, ascending settlement id) — memStart length cap+2. */
  let memStart = new Int32Array(2);
  let members = new Int32Array(0);
  let names: string[] = [""];
  let dirty = true;
  let lastRebuildDay = -1e9;
  let rebuiltToday = false;
  /** River components (cells with river ≥ 4, 8-connected), lazily labelled once. */
  let riverComp: Int32Array | null = null;
  const scratchNb = new Int32Array(8);

  function alloc(n: number): void {
    if (n <= cap) return;
    let nc = Math.max(16, cap);
    while (nc < n) nc *= 2;
    const grow = <T extends Float32Array | Int32Array | Uint32Array>(a: T, per: number): T => {
      const b = new (a.constructor as { new (n: number): T })(nc * per);
      b.set(a);
      return b;
    };
    price = grow(price, G);
    supCur = grow(supCur, G);
    supPrev = grow(supPrev, G);
    demCur = grow(demCur, G);
    demPrev = grow(demPrev, G);
    fStock = grow(fStock, G);
    fUse = grow(fUse, G);
    hubSid = grow(hubSid, 1);
    fPolity = grow(fPolity, 1);
    fLon = grow(fLon, 1);
    fLat = grow(fLat, 1);
    fColor = grow(fColor, 1);
    spikeMask = grow(spikeMask, 1);
    const ms = new Int32Array(nc + 2);
    ms.set(memStart.subarray(0, Math.min(memStart.length, nc + 2)));
    memStart = ms;
    cap = nc;
  }

  function labelRivers(): Int32Array {
    const grid = host.deps.grid;
    const n = grid.w * grid.h;
    const comp = new Int32Array(n);
    const queue = new Int32Array(n);
    const nb = new Int32Array(8);
    let next = 0;
    for (let c = 0; c < n; c++) {
      if (comp[c] !== 0 || grid.river[c] < RIVER_MIN) continue;
      next++;
      let qh = 0;
      let qt = 0;
      queue[qt++] = c;
      comp[c] = next;
      while (qh < qt) {
        const k = queue[qh++];
        const m = grid.neighbours(k, nb);
        for (let i = 0; i < m; i++) {
          const o = nb[i];
          if (comp[o] === 0 && grid.river[o] >= RIVER_MIN) {
            comp[o] = next;
            queue[qt++] = o;
          }
        }
      }
    }
    return comp;
  }

  /** River component a settlement cell touches (own cell or a neighbour), 0 = none. */
  function riverOf(cell: number, nb: Int32Array): number {
    const rc = riverComp!;
    if (rc[cell] !== 0) return rc[cell];
    const m = host.deps.grid.neighbours(cell, nb);
    for (let i = 0; i < m; i++) if (rc[nb[i]] !== 0) return rc[nb[i]];
    return 0;
  }

  /**
   * Rebuilds the Feiras (spec §5): components of same-realm settlements linked by road/river/sea
   * edges; > 40 members split by hubs; ids reused ascending; prices carried by hub.
   */
  function rebuild(): void {
    if (!riverComp) riverComp = labelRivers();
    const deps = host.deps;
    const grid = deps.grid;
    const n = host.slotCount();
    const sidOf = host.slotSettlement();
    // Gather live slots.
    const slots: number[] = [];
    for (let s = 0; s < n; s++) if (sidOf[s] >= 0 && deps.settlement(sidOf[s])) slots.push(s);
    const m = slots.length;
    const lon = new Float32Array(m);
    const lat = new Float32Array(m);
    const pol = new Int32Array(m);
    const pop = new Float32Array(m);
    const sid = new Int32Array(m);
    const rf = new Float32Array(m);
    const riv = new Int32Array(m);
    const port = new Uint8Array(m);
    const nb = new Int32Array(8);
    for (let i = 0; i < m; i++) {
      const v = deps.settlement(sidOf[slots[i]])!;
      lon[i] = v.lon;
      lat[i] = v.lat;
      pol[i] = v.polity;
      pop[i] = v.pop;
      sid[i] = v.id;
      rf[i] = deps.roadFactor(v.cell);
      riv[i] = riverOf(v.cell, nb);
      port[i] = host.hasPort(slots[i]) && grid.coastKm[v.cell] <= 15 ? 1 : 0;
    }
    const cl = new Float32Array(m);
    for (let i = 0; i < m; i++) cl[i] = cosDeg(lat[i]) * 0.999;
    // Union-find over a latitude sweep.
    const parent = new Int32Array(m);
    for (let i = 0; i < m; i++) parent[i] = i;
    const find = (x: number): number => {
      while (parent[x] !== x) {
        parent[x] = parent[parent[x]];
        x = parent[x];
      }
      return x;
    };
    // Edges only join same-realm settlements: sweep (realm, latitude) so each realm scans only itself.
    // Components (roots = min index) do not depend on edge order, so the result is unchanged.
    const byLat = Array.from({ length: m }, (_, i) => i).sort((a, b) => pol[a] - pol[b] || lat[a] - lat[b] || sid[a] - sid[b]);
    const maxLatDeg = RIVER_EDGE_KM / 110.57 + 0.01;
    for (let ii = 0; ii < m; ii++) {
      const i = byLat[ii];
      if (pol[i] === 0) continue;
      for (let jj = ii + 1; jj < m; jj++) {
        const j = byLat[jj];
        if (pol[j] !== pol[i] || lat[j] - lat[i] > maxLatDeg) break;
        // Cheap exact-safe reject: cos(mid-lat) ≥ min(cos lat_i, cos lat_j), so this is a lower bound of the E–W km.
        let dl = lon[j] - lon[i];
        if (dl < 0) dl = -dl;
        if (dl > 180) dl = 360 - dl;
        if (dl * 111.32 * (cl[i] < cl[j] ? cl[i] : cl[j]) > RIVER_EDGE_KM + 1) continue;
        const d = kmBetween(lon[i], lat[i], lon[j], lat[j]);
        if (d > RIVER_EDGE_KM) continue;
        const land = d <= LAND_EDGE_KM * 0.5 * (rf[i] + rf[j]);
        const river = riv[i] !== 0 && riv[i] === riv[j];
        const sea = port[i] === 1 && port[j] === 1 && d <= SEA_EDGE_KM;
        if (land || river || sea) {
          const a = find(i);
          const b = find(j);
          if (a !== b) parent[a < b ? b : a] = a < b ? a : b;
        }
      }
    }
    // Components → groups (each group: list of local indexes).
    const groupsByRoot = new Map<number, number[]>();
    for (let i = 0; i < m; i++) {
      const r = find(i);
      let g = groupsByRoot.get(r);
      if (!g) groupsByRoot.set(r, (g = []));
      g.push(i);
    }
    const groups: number[][] = [];
    for (const g of groupsByRoot.values()) {
      if (g.length <= MAX_FEIRA_MEMBERS) {
        groups.push(g);
        continue;
      }
      // Split by the k biggest hubs; each member joins the nearest hub.
      const k = Math.ceil(g.length / MAX_FEIRA_MEMBERS);
      const hubs = g.slice().sort((a, b) => pop[b] - pop[a] || sid[a] - sid[b]).slice(0, k);
      const parts: number[][] = hubs.map(() => []);
      for (const i of g) {
        let best = 0;
        let bd = Infinity;
        for (let h = 0; h < k; h++) {
          const d = kmBetween(lon[i], lat[i], lon[hubs[h]], lat[hubs[h]]);
          if (d < bd) {
            bd = d;
            best = h;
          }
        }
        parts[best].push(i);
      }
      for (const p of parts) if (p.length) groups.push(p);
    }
    // Hub per group; drop lone small settlements (feira 0).
    const hubOfGroup: number[] = [];
    const kept: number[][] = [];
    for (const g of groups) {
      let h = g[0];
      for (const i of g) if (pop[i] > pop[h] || (pop[i] === pop[h] && sid[i] < sid[h])) h = i;
      if (g.length === 1 && pop[h] < LONE_FEIRA_POP) continue;
      g.sort((a, b) => sid[a] - sid[b]);
      kept.push(g);
      hubOfGroup.push(h);
    }
    const order = kept.map((_, i) => i).sort((a, b) => sid[hubOfGroup[a]] - sid[hubOfGroup[b]]);
    // Old prices by hub id and by settlement (to carry history across rebuilds).
    const oldByHub = new Map<number, number>();
    for (let f = 1; f <= count; f++) oldByHub.set(hubSid[f], f);
    const oldFeiraOf = host.feiraOf();
    const oldF = oldFeiraOf.slice(0, n);
    const oldCount = count;
    const oldPrice = price.slice(0, (count + 1) * G);
    const oldPrev = supPrev.slice(0, (count + 1) * G);
    const oldDemPrev = demPrev.slice(0, (count + 1) * G);
    const oldSpike = spikeMask.slice(0, count + 1);
    const newCount = kept.length;
    alloc(newCount + 1);
    const feiraOf = oldFeiraOf;
    for (let s = 0; s < n; s++) feiraOf[s] = 0;
    members = new Int32Array(m);
    names = new Array<string>(newCount + 1).fill("");
    let w = 0;
    memStart[0] = 0;
    memStart[1] = 0;
    for (let k = 0; k < newCount; k++) {
      const f = k + 1;
      const g = kept[order[k]];
      const h = hubOfGroup[order[k]];
      memStart[f] = w;
      for (const i of g) {
        members[w++] = slots[i];
        feiraOf[slots[i]] = f;
      }
      memStart[f + 1] = w;
      hubSid[f] = sid[h];
      fPolity[f] = pol[h];
      fLon[f] = lon[h];
      fLat[f] = lat[h];
      fColor[f] = FEIRA_PALETTE[fnvWord(FNV_OFFSET, sid[h]) % FEIRA_PALETTE.length];
      names[f] = `Feira de ${host.settlementName(sid[h])}`;
      // Carry prices: same hub → its old Feira, else the old Feira of the first member that had one.
      let src = oldByHub.get(sid[h]) ?? 0;
      for (let q = 0; src === 0 && q < g.length; q++) {
        const of = oldF[slots[g[q]]];
        if (of > 0 && of <= oldCount) src = of;
      }
      const o = f * G;
      if (src > 0) {
        for (let gd = 0; gd < G; gd++) {
          price[o + gd] = oldPrice[src * G + gd];
          supPrev[o + gd] = oldPrev[src * G + gd];
          demPrev[o + gd] = oldDemPrev[src * G + gd];
        }
        spikeMask[f] = oldSpike[src];
      } else {
        for (let gd = 0; gd < G; gd++) {
          price[o + gd] = BASE_PRICE[gd];
          supPrev[o + gd] = 0;
          demPrev[o + gd] = 0;
        }
        spikeMask[f] = 0;
      }
      for (let gd = 0; gd < G; gd++) {
        supCur[o + gd] = 0;
        demCur[o + gd] = 0;
      }
    }
    count = newCount;
    refreshAggregates();
    dirty = false;
  }

  function refreshAggregate(f: number, st: Float32Array, use: Float32Array): void {
    const o = f * G;
    for (let g = 0; g < G; g++) {
      fStock[o + g] = 0;
      fUse[o + g] = 0;
    }
    for (let k = memStart[f]; k < memStart[f + 1]; k++) {
      const so = members[k] * G;
      for (let g = 0; g < G; g++) {
        fStock[o + g] += st[so + g];
        fUse[o + g] += use[so + g];
      }
    }
  }
  function refreshAggregates(): void {
    const st = host.stock();
    const use = host.consumed();
    for (let f = 1; f <= count; f++) refreshAggregate(f, st, use);
  }

  /** Feira cycle (spec §10): aggregate, surplus supply, prev ← cur, price toward target, spikes. */
  function stepFeira(f: number, day: number): void {
    const st = host.stock();
    const use = host.consumed();
    refreshAggregate(f, st, use);
    const o = f * G;
    let mask = spikeMask[f];
    for (let g = 0; g < G; g++) {
      const surplus = fStock[o + g] - SURPLUS_MONTHS * fUse[o + g];
      if (surplus > 0) supCur[o + g] += surplus * 0.25; // a quarter of the idle surplus reaches the stalls each month
      supPrev[o + g] = supCur[o + g];
      demPrev[o + g] = demCur[o + g];
      supCur[o + g] = 0;
      demCur[o + g] = 0;
      let r = (demPrev[o + g] + 1) / (supPrev[o + g] + 1);
      r = pow075(r);
      if (r < PRICE_MIN_MUL) r = PRICE_MIN_MUL;
      else if (r > PRICE_MAX_MUL) r = PRICE_MAX_MUL;
      const base = BASE_PRICE[g];
      const p = price[o + g] + PRICE_SMOOTH * (base * r - price[o + g]);
      price[o + g] = p;
      const bit = 1 << g;
      const mul = p / base;
      if (mul >= SPIKE_ON && (mask & bit) === 0) {
        mask |= bit;
        events.push({ type: "priceSpike", polityId: fPolity[f], feira: f, good: g, mul, day, lon: fLon[f], lat: fLat[f] });
      } else if (mul < SPIKE_OFF && (mask & bit) !== 0) mask &= ~bit;
    }
    spikeMask[f] = mask >>> 0;
  }

  const api = {
    get count() {
      return count;
    },
    get dirty() {
      return dirty;
    },
    /** True when daily() rebuilt the Feiras this call (routes must follow). */
    get rebuiltToday() {
      return rebuiltToday;
    },
    markDirty(): void {
      dirty = true;
    },
    rebuild,
    /** River component (river ≥ 4) a cell touches, 0 = none. */
    riverOfCell(cell: number): number {
      if (!riverComp) riverComp = labelRivers();
      return riverOf(cell, scratchNb);
    },
    /** Daily: rebuild if dirty, then the Feiras on this slot. */
    daily(day: number): void {
      // Dirty rebuilds (founding / conquest) at most once per cycle; the yearly one is unconditional.
      if (dirty && day - lastRebuildDay >= ECON_CYCLE_DAYS) {
        rebuild();
        lastRebuildDay = day;
        rebuiltToday = true;
      } else rebuiltToday = false;
      const slot = day % ECON_CYCLE_DAYS;
      for (let f = slot === 0 ? ECON_CYCLE_DAYS : slot; f <= count; f += ECON_CYCLE_DAYS) stepFeira(f, day);
    },
    // --- accessors (hot path, no allocation) ---
    price(f: number, g: number): number {
      return f > 0 && f <= count ? price[f * G + g] : BASE_PRICE[g];
    },
    /** Price of a good where a settlement trades (its Feira, base if none). */
    priceAtSlot(slot: number, g: number): number {
      const f = host.feiraOf()[slot];
      return f > 0 && f <= count ? price[f * G + g] : BASE_PRICE[g];
    },
    /** Aggregated stock of the Feira (stale ≤ 1 month) — for availability checks. */
    stockOf(f: number, g: number): number {
      return f > 0 && f <= count ? fStock[f * G + g] : 0;
    },
    /** Units asked for last month (met or not). */
    demandOf(f: number, g: number): number {
      return f > 0 && f <= count ? demPrev[f * G + g] : 0;
    },
    supplyOf(f: number, g: number): number {
      return f > 0 && f <= count ? supPrev[f * G + g] : 0;
    },
    useOf(f: number, g: number): number {
      return f > 0 && f <= count ? fUse[f * G + g] : 0;
    },
    polityOf(f: number): number {
      return f > 0 && f <= count ? fPolity[f] : 0;
    },
    hubSlot(f: number): number {
      return host.slotOf(hubSid[f]);
    },
    hubSid(f: number): number {
      return hubSid[f];
    },
    lon(f: number): number {
      return fLon[f];
    },
    lat(f: number): number {
      return fLat[f];
    },
    color(f: number): number {
      return fColor[f];
    },
    name(f: number): string {
      return names[f] ?? "";
    },
    memberStart(f: number): number {
      return memStart[f];
    },
    memberEnd(f: number): number {
      return memStart[f + 1];
    },
    member(k: number): number {
      return members[k];
    },
    noteSupply(f: number, g: number, qty: number): void {
      if (f > 0 && f <= count) supCur[f * G + g] += qty;
    },
    noteDemand(f: number, g: number, qty: number): void {
      if (f > 0 && f <= count) demCur[f * G + g] += qty;
    },
    /**
     * A settlement sells `qty` of a good it produced: lands in its own stock and counts as supply.
     * Returns the gross value at the Feira price (the caller pays wages/taxes from it).
     */
    sell(slot: number, g: number, qty: number): number {
      if (qty <= 0) return 0;
      host.stock()[slot * G + g] += qty;
      const f = host.feiraOf()[slot];
      if (f > 0 && f <= count) {
        supCur[f * G + g] += qty;
        fStock[f * G + g] += qty;
        return qty * price[f * G + g];
      }
      return qty * BASE_PRICE[g];
    },
    /**
     * A settlement buys `qty` of a good (spec §4): its own celeiro first, then other members of its Feira
     * in ascending id order. The full request counts as demand (unmet demand still lifts the price).
     * Returns the units obtained.
     */
    buy(slot: number, g: number, qty: number): number {
      if (qty <= 0) return 0;
      const st = host.stock();
      let need = qty;
      const own = slot * G + g;
      const a = st[own] < need ? st[own] : need;
      st[own] -= a;
      need -= a;
      const f = host.feiraOf()[slot];
      if (f > 0 && f <= count) {
        const o = f * G + g;
        demCur[o] += qty;
        for (let k = memStart[f]; k < memStart[f + 1] && need > 1e-6; k++) {
          const ms = members[k];
          if (ms === slot) continue;
          const i = ms * G + g;
          const t = st[i] < need ? st[i] : need;
          if (t > 0) {
            st[i] -= t;
            need -= t;
          }
        }
        fStock[o] -= qty - need;
        if (fStock[o] < 0) fStock[o] = 0;
      }
      return qty - need;
    },
    /**
     * Takes up to `qty` units from a Feira's members that hold more than `keepMonths` of their own use
     * (hub first, then ascending id). Returns units taken (used by trade and treaties).
     */
    takeSurplus(f: number, g: number, qty: number, keepMonths: number): number {
      if (f <= 0 || f > count || qty <= 0) return 0;
      const st = host.stock();
      const use = host.consumed();
      let need = qty;
      const hs = host.slotOf(hubSid[f]);
      for (let pass = 0; pass < 2 && need > 1e-6; pass++) {
        for (let k = memStart[f]; k < memStart[f + 1] && need > 1e-6; k++) {
          const ms = members[k];
          if ((pass === 0) !== (ms === hs)) continue;
          const i = ms * G + g;
          const spare = st[i] - keepMonths * use[i];
          if (spare <= 0) continue;
          const t = spare < need ? spare : need;
          st[i] -= t;
          need -= t;
        }
      }
      const got = qty - need;
      fStock[f * G + g] -= got;
      if (fStock[f * G + g] < 0) fStock[f * G + g] = 0;
      return got;
    },
    /** Puts units into the hub's celeiro (imports). */
    deliver(f: number, g: number, qty: number): void {
      if (f <= 0 || f > count || qty <= 0) return;
      const hs = host.slotOf(hubSid[f]);
      if (hs < 0) return;
      host.stock()[hs * G + g] += qty;
      fStock[f * G + g] += qty;
    },
    /** Realm's Feiras (capital's first) into `out`; returns the count. */
    realmFeiras(polity: number, out: Int32Array): number {
      let k = 0;
      const cs = host.slotOf(host.deps.capitalOf(polity));
      const cf = cs >= 0 ? host.feiraOf()[cs] : 0;
      if (cf > 0 && cf <= count && fPolity[cf] === polity) out[k++] = cf;
      for (let f = 1; f <= count && k < out.length; f++) if (fPolity[f] === polity && f !== cf) out[k++] = f;
      return k;
    },
    /** Snapshot view of one Feira (pooled object per id: the arrays are reused). */
    view(f: number, pool: (FeiraView | undefined)[]): FeiraView {
      let v = pool[f];
      if (!v) {
        v = {
          id: f,
          name: "",
          hubSettlementId: 0,
          lon: 0,
          lat: 0,
          polityId: 0,
          members: 0,
          color: 0,
          price: new Float32Array(G),
          supply: new Float32Array(G),
          demand: new Float32Array(G),
        };
        pool[f] = v;
      }
      v.name = names[f];
      v.hubSettlementId = hubSid[f];
      v.lon = fLon[f];
      v.lat = fLat[f];
      v.polityId = fPolity[f];
      v.members = memStart[f + 1] - memStart[f];
      v.color = fColor[f];
      v.price.set(price.subarray(f * G, f * G + G));
      v.supply.set(supPrev.subarray(f * G, f * G + G));
      v.demand.set(demPrev.subarray(f * G, f * G + G));
      return v;
    },
    /** Feira colors by id (map mode). */
    colors(out: Uint32Array): Uint32Array {
      const o = out.length >= count + 1 ? out : new Uint32Array(count + 1);
      o[0] = 0;
      for (let f = 1; f <= count; f++) o[f] = fColor[f];
      return o;
    },
    checksum(h: number): number {
      h = fnvWord(h, count);
      for (let i = G; i < (count + 1) * G; i++) {
        h = fnvWord(h, Math.round(price[i] * 1000) | 0);
        h = fnvWord(h, Math.round(supCur[i] * 10) | 0);
        h = fnvWord(h, Math.round(demCur[i] * 10) | 0);
      }
      for (let f = 1; f <= count; f++) h = fnvWord(h, hubSid[f]);
      return h;
    },
    save(w: StateWriter): void {
      w.i32(count);
      w.u8(dirty ? 1 : 0);
      const n = (count + 1) * G;
      w.array(price.slice(0, n));
      w.array(supCur.slice(0, n));
      w.array(supPrev.slice(0, n));
      w.array(demCur.slice(0, n));
      w.array(demPrev.slice(0, n));
      w.array(fStock.slice(0, n));
      w.array(fUse.slice(0, n));
      w.array(hubSid.slice(0, count + 1));
      w.array(fPolity.slice(0, count + 1));
      w.array(fLon.slice(0, count + 1));
      w.array(fLat.slice(0, count + 1));
      w.array(fColor.slice(0, count + 1));
      w.array(spikeMask.slice(0, count + 1));
      w.array(memStart.slice(0, count + 2));
      w.i32(members.length);
      w.array(members);
      for (let f = 1; f <= count; f++) w.str(names[f]);
    },
    load(r: StateReader): void {
      const c = r.i32();
      dirty = r.u8() === 1;
      alloc(c + 1);
      count = c;
      const n = (c + 1) * G;
      const rd = <T extends Float32Array | Int32Array | Uint32Array>(dst: T, len: number) => {
        const tmp = new (dst.constructor as { new (n: number): T })(len);
        r.arrayInto(tmp);
        dst.set(tmp);
      };
      rd(price, n);
      rd(supCur, n);
      rd(supPrev, n);
      rd(demCur, n);
      rd(demPrev, n);
      rd(fStock, n);
      rd(fUse, n);
      rd(hubSid, c + 1);
      rd(fPolity, c + 1);
      rd(fLon, c + 1);
      rd(fLat, c + 1);
      rd(fColor, c + 1);
      rd(spikeMask, c + 1);
      rd(memStart, c + 2);
      members = new Int32Array(r.i32());
      r.arrayInto(members);
      names = [""];
      for (let f = 1; f <= c; f++) names.push(r.str());
    },
  };
  return api;
}
export type Market = ReturnType<typeof createMarket>;

// ---------------------------------------------------------------------------------------------
// Façade for econ-integration: market + trade + fiscal + treaties behind one object.
// ---------------------------------------------------------------------------------------------


export interface MarketLayer {
  readonly market: Market;
  readonly trade: Trade;
  readonly fiscal: Fiscal;
  readonly treaties: Treaties;
  /** Call every day AFTER econ-core's settlement slot (Feiras, routes, treaties, realm books on slot day % 30). */
  daily(day: number): void;
  /** Day 200: Feiras + routes rebuild. */
  yearly(day: number): void;
  /** A settlement changed owner / was founded or removed: Feiras rebuilt on the next day. */
  markDirty(): void;
  /** Handles setGoodTax/setStratumTax/setTradeTax/proposeTreaty/answerTreaty/cancelTreaty; undefined = not mine. */
  applyOrder(order: EconOrder, day: number, source: "player" | "ai"): OrderRejectReason | null | undefined;
  readonly codec: StateCodec;
  checksum(h?: number): number;
  /** econ-core ports (production.ts EconMarketPort / EconFiscalPort) backed by the real Feiras and taxes. */
  readonly marketPort: EconMarketPort;
  readonly fiscalPort: EconFiscalPort;
}

export function createMarketLayer(host: MarketHost, events: EconEvent[]): MarketLayer {
  const market = createMarket(host, events);
  const fiscal = createFiscal(host);
  const trade = createTrade(host, market, fiscal, events);
  const treaties = createTreaties(host, market, fiscal, events);
  treaties.setRoutes({ count: () => trade.routeCount, a: (r) => trade.routeA(r), b: (r) => trade.routeB(r) });
  return {
    market,
    trade,
    fiscal,
    treaties,
    daily(day: number): void {
      market.daily(day);
      if (market.rebuiltToday) trade.rebuildRoutes();
      trade.daily(day);
      treaties.daily(day);
      fiscal.daily(day);
    },
    yearly(): void {
      market.rebuild();
      trade.rebuildRoutes();
    },
    markDirty(): void {
      market.markDirty();
    },
    applyOrder(order, day, source) {
      switch (order.kind) {
        case "setGoodTax":
        case "setStratumTax":
        case "setTradeTax":
          return fiscal.applyOrder(order);
        case "proposeTreaty":
        case "answerTreaty":
        case "cancelTreaty":
          return treaties.applyOrder(order, day, source);
        default:
          return undefined;
      }
    },
    codec: {
      version: 1,
      save(w: StateWriter): void {
        market.save(w);
        trade.save(w);
        fiscal.save(w);
        treaties.save(w);
      },
      load(r: StateReader): void {
        market.load(r);
        trade.load(r);
        fiscal.load(r);
        treaties.load(r);
      },
    },
    marketPort: {
      price(slot: number, feira: number, g: number): number {
        return feira > 0 ? market.price(feira, g) : market.priceAtSlot(slot, g);
      },
      take(slot: number, _feira: number, g: number, qty: number): number {
        return market.buy(slot, g, qty);
      },
      offer(slot: number, _feira: number, g: number, qty: number): void {
        const f = host.feiraOf()[slot];
        market.noteSupply(f, g, qty);
      },
    },
    fiscalPort: {
      headTaxRate(p: number, stratum: number): number {
        return HEAD_TAX_RATE[fiscal.stratumLevel(p, stratum)];
      },
      productionTaxRate(p: number): number {
        return fiscal.productionPct(p) / 100;
      },
      goodRate(p: number, g: number): number {
        return fiscal.goodRate(p, g) / 100;
      },
      collect(p: number, line: "capitacao" | "producao" | "bens" | "coroa", amount: number): void {
        if (p <= 0 || !(amount > 0)) return;
        host.deps.addTreasury(p, amount);
        // Crown workshops' profit is booked with production (BudgetView has no separate line).
        fiscal.recordIncome(p, line === "coroa" ? "producao" : line, amount);
      },
      pay(p: number, line: "subsidios" | "obras" | "corte", amount: number): number {
        if (p <= 0 || !(amount > 0)) return 0;
        const t = host.deps.treasury(p);
        let paid = t > 0 ? (amount < t ? amount : t) : 0;
        if (line === "subsidios") paid *= fiscal.subsidyShare(p);
        if (paid <= 0) return 0;
        host.deps.addTreasury(p, -paid);
        fiscal.recordExpense(p, line, paid);
        return paid;
      },
    },
    checksum(h = FNV_OFFSET): number {
      h = market.checksum(h);
      h = trade.checksum(h);
      h = fiscal.checksum(h);
      return treaties.checksum(h);
    },
  };
}

/**
 * MarketHost over the econ-core SoA (production.ts EconCore). `names` resolves settlement / realm names
 * (only used on Feira rebuild and treaty views); `hooks` adds the optional siege / Rascunho checks.
 */
export function marketHostFromCore(
  st: EconCore,
  deps: EconomyDeps,
  names: { settlement(id: SettlementId): string; polity(id: PolityId): string },
  hooks?: { besieged?(id: SettlementId): boolean; rascunhoNear?(lon: number, lat: number, km: number): boolean },
): MarketHost {
  const porto = buildingIndex("porto");
  const L = MAX_LOTS;
  return {
    deps,
    slotCount: () => st.count,
    slotSettlement: () => st.slotId,
    slotOf: (id) => slotOfId(st, id),
    stock: () => st.stock,
    consumed: () => st.consumed,
    feiraOf: () => st.feira,
    commerce: (slot) => st.comercio[slot] ?? 0,
    hasPort(slot) {
      if (porto < 0) return false;
      for (let l = 0; l < L; l++) {
        const i = slot * L + l;
        if (st.lotBuilding[i] === porto && st.lotLevel[i] > 0 && st.lotBuild[i] <= 0) return true;
      }
      return false;
    },
    addSavings(slot, stratum, amount) {
      st.savings[slot * 3 + stratum] += amount;
    },
    settlementName: (id) => names.settlement(id),
    polityName: (id) => names.polity(id),
    besieged: hooks?.besieged,
    rascunhoNear: hooks?.rascunhoNear,
  };
}

// ---------------------------------------------------------------------------------------------
// Feira network over the realm ledgers (M4 wave C, market wiring).
//
// The per-settlement layer above needs econ-core slots for every town; far realms run aggregated
// (baseline.ts), so the live game builds its Feiras on the realm ledgers instead: a Feira is a market
// region of neighbouring realms (greedy hubs by population: every realm whose capital lies within
// NET_HUB_KM of a bigger hub's capital joins it). One price per good per Feira from the summed supply
// and demand of all member realms (full-detail towns and aggregated realms alike). Routes join Feiras
// whose hubs are within NET_ROUTE_KM; every month each route moves goods down the price gradient
// (capacity by population, friction by distance + importer tariff), closed by war between the hubs'
// realms. Cost: Feira and route months on their 30-day slot; rebuild yearly or when marked dirty.
// ---------------------------------------------------------------------------------------------

export interface NetRealm {
  readonly id: PolityId;
  price: Float32Array;
  sup: Float32Array;
  dem: Float32Array;
  cons: Float32Array;
  tariff: number;
  pop: number;
  /** Feira id of the realm (0 = none), written by the net. */
  feira: number;
  /** Trade tariffs collected since the realm's last month (index.ts books them). */
  comCur: number;
}

export interface FeiraNetHost {
  /** Live realm ledgers in a deterministic order. */
  realms(): readonly NetRealm[];
  capital(p: PolityId): { id: SettlementId; lon: number; lat: number } | null;
  settlementName(id: SettlementId): string;
  atWar(a: PolityId, b: PolityId): boolean;
  /** Goods a realm can ship now (its store). */
  available(p: PolityId, g: number): number;
  /** Move goods in (+) or out (−) of a realm's store. */
  move(p: PolityId, g: number, dq: number): void;
  /**
   * Optional direct view of the same store: `arr[off + g]`, valid until the next store change outside
   * the Feira net (one route month). `core`: available = max(0, value) (else the raw value).
   */
  storeRef?(p: PolityId, out: StoreRef): void;
}

export interface StoreRef {
  arr: Float32Array | Float64Array | null;
  off: number;
  core: boolean;
}

const NET_HUB_KM = 850;
const NET_ROUTE_KM = 1500;
const NET_LAND_KM = 900;
const NET_MAX_ROUTES = 5;
const NET_SHARE = 0.35;
const NET_KEEP_MONTHS = 2;
const NET_PICKS = 3;
const NET_MAX_VIEWS = 200;

export function createFeiraNet(host: FeiraNetHost, events: { push(e: EconEvent): unknown }) {
  let count = 0;
  let hubP = new Int32Array(1);
  let hubSid = new Int32Array(1);
  let fLon = new Float32Array(1);
  let fLat = new Float32Array(1);
  let fPop = new Float64Array(1);
  let names: string[] = [""];
  let memStart = new Int32Array(2);
  let mem = new Int32Array(0);
  /** Realm objects of `mem` (same lookup byId gave at rebuild/load time; no Map get per member). */
  let memR: (NetRealm | undefined)[] = [];
  let price = new Float32Array(G);
  let supV = new Float32Array(G);
  let demV = new Float32Array(G);
  let impCur = new Float32Array(G);
  let expCur = new Float32Array(G);
  let nRoutes = 0;
  let rA = new Int32Array(0);
  let rB = new Int32Array(0);
  let rKm = new Float32Array(0);
  let rGood = new Int32Array(0);
  let rQty = new Float32Array(0);
  let rDir = new Int32Array(0);
  let rBlocked = new Uint8Array(0);
  let rFlows = new Uint8Array(0);
  let dirty = true;
  const byId = new Map<number, NetRealm>();
  const gap = new Float32Array(G);
  const stats = { flowsMonth: 0, volumeMonth: 0, tariffMonth: 0, routes: 0, blocked: 0 };

  function realmsById(): Map<number, NetRealm> {
    byId.clear();
    for (const r of host.realms()) byId.set(r.id, r);
    return byId;
  }

  let relinkDue = false;
  /**
   * Re-resolve realm objects from the live list exactly as load() does (feira links, byId, memR).
   * Without this a live run keeps dead realms in memR until the next rebuild while a resumed run
   * drops them at load, so the two diverge (RESUME). Called after the yearly compaction and when a
   * realm is (re)created.
   */
  function relink(realms: readonly NetRealm[]): void {
    for (const x of realms) x.feira = 0;
    byId.clear();
    for (const x of realms) byId.set(x.id, x);
    for (let f = 1; f <= count; f++)
      for (let k = memStart[f]; k < memStart[f + 1]; k++) {
        const x = byId.get(mem[k]);
        if (x) x.feira = f;
      }
    memR = new Array<NetRealm | undefined>(mem.length);
    for (let k = 0; k < mem.length; k++) memR[k] = byId.get(mem[k]);
    relinkDue = false;
  }

  function rebuild(): void {
    const list: { r: NetRealm; lon: number; lat: number; sid: number }[] = [];
    for (const r of host.realms()) {
      const c = r.pop > 0 ? host.capital(r.id) : null;
      if (c) list.push({ r, lon: c.lon, lat: c.lat, sid: c.id });
      else r.feira = 0;
    }
    list.sort((a, b) => b.r.pop - a.r.pop || a.r.id - b.r.id);
    const m = list.length;
    const owner = new Int32Array(m).fill(-1);
    const hubs: number[] = [];
    for (let i = 0; i < m; i++) {
      if (owner[i] >= 0) continue;
      owner[i] = hubs.length;
      for (let j = i + 1; j < m; j++)
        if (owner[j] < 0 && Math.abs(list[j].lat - list[i].lat) * 110.57 <= NET_HUB_KM && kmBetween(list[i].lon, list[i].lat, list[j].lon, list[j].lat) <= NET_HUB_KM) owner[j] = hubs.length;
      hubs.push(i);
    }
    const n = hubs.length;
    const oldPrice = price;
    const oldHub = new Map<number, number>();
    for (let f = 1; f <= count; f++) oldHub.set(hubP[f], f);
    hubP = new Int32Array(n + 1);
    hubSid = new Int32Array(n + 1);
    fLon = new Float32Array(n + 1);
    fLat = new Float32Array(n + 1);
    fPop = new Float64Array(n + 1);
    names = new Array<string>(n + 1).fill("");
    price = new Float32Array((n + 1) * G);
    supV = new Float32Array((n + 1) * G);
    demV = new Float32Array((n + 1) * G);
    impCur = new Float32Array((n + 1) * G);
    expCur = new Float32Array((n + 1) * G);
    memStart = new Int32Array(n + 2);
    mem = new Int32Array(m);
    let w = 0;
    for (let k = 0; k < n; k++) {
      const f = k + 1;
      const h = list[hubs[k]];
      hubP[f] = h.r.id;
      hubSid[f] = h.sid;
      fLon[f] = h.lon;
      fLat[f] = h.lat;
      names[f] = `Feira de ${host.settlementName(h.sid)}`;
      memStart[f] = w;
      const o = f * G;
      const src = oldHub.get(h.r.id) ?? 0;
      let popSum = 0;
      for (let i = 0; i < m; i++) {
        if (owner[i] !== k) continue;
        const r = list[i].r;
        mem[w++] = r.id;
        r.feira = f;
        popSum += r.pop;
        if (src === 0) for (let g = 0; g < G; g++) price[o + g] += r.price[g] * r.pop;
      }
      fPop[f] = popSum;
      if (src > 0) for (let g = 0; g < G; g++) price[o + g] = oldPrice[src * G + g];
      else for (let g = 0; g < G; g++) price[o + g] = popSum > 0 ? price[o + g] / popSum : BASE_PRICE[g];
      memStart[f + 1] = w;
    }
    count = n;
    // Routes: nearest hubs within NET_ROUTE_KM (≤ NET_MAX_ROUTES per Feira, union of both sides).
    const pairs = new Set<number>();
    const ra: number[] = [];
    const rb: number[] = [];
    const rk: number[] = [];
    const near: { b: number; d: number }[] = [];
    // |Δlat| × km/deg is a lower bound of kmBetween (dy alone): skips the (software-cos) distance of far pairs.
    const latMax = NET_ROUTE_KM / 110.57 + 1e-6;
    for (let a = 1; a <= n; a++) {
      near.length = 0;
      const la = fLat[a];
      for (let b = 1; b <= n; b++) {
        if (b === a) continue;
        const dl = fLat[b] - la;
        if (dl > latMax || dl < -latMax) continue;
        const d = kmBetween(fLon[a], la, fLon[b], fLat[b]);
        if (d <= NET_ROUTE_KM) near.push({ b, d });
      }
      near.sort((x, y) => x.d - y.d || x.b - y.b);
      for (let i = 0; i < near.length && i < NET_MAX_ROUTES; i++) {
        const lo = a < near[i].b ? a : near[i].b;
        const hi = a < near[i].b ? near[i].b : a;
        const key = lo * 65536 + hi;
        if (pairs.has(key)) continue;
        pairs.add(key);
        ra.push(lo);
        rb.push(hi);
        rk.push(near[i].d);
      }
    }
    nRoutes = ra.length;
    rA = Int32Array.from(ra);
    rB = Int32Array.from(rb);
    rKm = Float32Array.from(rk);
    rGood = new Int32Array(nRoutes).fill(-1);
    rQty = new Float32Array(nRoutes);
    rDir = new Int32Array(nRoutes);
    rBlocked = new Uint8Array(nRoutes);
    rFlows = new Uint8Array(nRoutes);
    dirty = false;
    realmsById();
    memR = new Array<NetRealm | undefined>(mem.length);
    for (let k = 0; k < mem.length; k++) memR[k] = byId.get(mem[k]);
  }

  function feiraMonth(f: number, rs: Map<number, NetRealm>): void {
    const o = f * G;
    let pop = 0;
    for (let g = 0; g < G; g++) {
      supV[o + g] = impCur[o + g];
      demV[o + g] = expCur[o + g];
      impCur[o + g] = 0;
      expCur[o + g] = 0;
    }
    for (let k = memStart[f]; k < memStart[f + 1]; k++) {
      const r = memR[k];
      if (!r || r.feira !== f) continue;
      pop += r.pop;
      for (let g = 0; g < G; g++) {
        supV[o + g] += r.sup[g];
        demV[o + g] += r.dem[g];
      }
    }
    fPop[f] = pop;
    for (let g = 0; g < G; g++) {
      let ratio = (demV[o + g] + 1) / (supV[o + g] + 1);
      if (ratio < 1e-3) ratio = 1e-3;
      let mul = pow075(ratio);
      if (mul < PRICE_MIN_MUL) mul = PRICE_MIN_MUL;
      else if (mul > PRICE_MAX_MUL) mul = PRICE_MAX_MUL;
      price[o + g] += PRICE_SMOOTH * (BASE_PRICE[g] * mul - price[o + g]);
    }
    const pf = price.subarray(o, o + G);
    for (let k = memStart[f]; k < memStart[f + 1]; k++) {
      const r = memR[k];
      if (r && r.feira === f) {
        r.price.set(pf);
      }
    }
  }

  // Per-member store views of the Feiras the day's routes touch (resolved once per Feira per day,
  // not once per member per pick): refArr[k], refOff[k], refCore[k] by member index k.
  const refArr: (Float32Array | Float64Array | null)[] = [];
  let refOff = new Int32Array(64);
  let refCore = new Uint8Array(64);
  const refOut: StoreRef = { arr: null, off: 0, core: false };
  let refStamp = 0;
  let refAt = new Int32Array(64);
  function ensureRefs(f: number): void {
    if (!host.storeRef) return;
    if (f >= refAt.length) {
      const n = new Int32Array(Math.max(f + 1, refAt.length * 2));
      n.set(refAt);
      refAt = n;
    }
    if (refAt[f] === refStamp) return;
    refAt[f] = refStamp;
    resolveRefs(f);
  }
  function resolveRefs(f: number): void {
    const k0 = memStart[f];
    const k1 = memStart[f + 1];
    if (refOff.length < k1) {
      // Keep the views already resolved this route month (the other Feira of the route).
      const n = Math.max(k1, refOff.length * 2);
      const o = new Int32Array(n);
      o.set(refOff);
      refOff = o;
      const c = new Uint8Array(n);
      c.set(refCore);
      refCore = c;
    }
    if (refArr.length < k1) refArr.length = k1;
    for (let k = k0; k < k1; k++) {
      const r = memR[k];
      if (!r || r.feira !== f) {
        refArr[k] = null;
        continue;
      }
      host.storeRef!(r.id, refOut);
      refArr[k] = refOut.arr;
      refOff[k] = refOut.off;
      refCore[k] = refOut.core ? 1 : 0;
    }
  }
  function availK(k: number, r: NetRealm, g: number): number {
    if (!host.storeRef) return host.available(r.id, g);
    const a = refArr[k];
    if (!a) return 0;
    const v = a[refOff[k] + g];
    return refCore[k] && v < 0 ? 0 : v;
  }
  function moveK(k: number, r: NetRealm, g: number, dq: number): void {
    if (!host.storeRef) return host.move(r.id, g, dq);
    const a = refArr[k];
    if (!a) return;
    const i = refOff[k] + g;
    const v = a[i] + dq;
    a[i] = v > 0 ? v : 0;
  }

  /** Goods Feira `e` can export (members' store above NET_KEEP_MONTHS of their own use). */
  /** Per-member exportable amount of the last surplus(e, g) call (ship reuses it: same e, g, no move between). */
  let surV = new Float64Array(64);
  function surplus(e: number, g: number, rs: Map<number, NetRealm>): number {
    let s = 0;
    ensureRefs(e);
    const k0 = memStart[e];
    const k1 = memStart[e + 1];
    if (k1 - k0 > surV.length) surV = new Float64Array(Math.max(k1 - k0, surV.length * 2));
    for (let k = k0; k < k1; k++) {
      const r = memR[k];
      let v = 0;
      if (r && r.feira === e) {
        v = availK(k, r, g) - NET_KEEP_MONTHS * r.cons[g];
        if (v > 0) s += v;
      }
      surV[k - k0] = v;
    }
    return s;
  }

  function ship(e: number, i: number, g: number, q: number, rs: Map<number, NetRealm>): number {
    let left = q;
    const k0 = memStart[e];
    for (let k = k0; k < memStart[e + 1] && left > 1e-6; k++) {
      const r = memR[k];
      if (!r || r.feira !== e) continue;
      // Members' stores do not change between surplus() and here (exports leave Feira e, imports land in i ≠ e).
      const v = surV[k - k0];
      if (v <= 0) continue;
      const t = v < left ? v : left;
      moveK(k, r, g, -t);
      left -= t;
    }
    const sent = q - left;
    if (sent <= 0) return 0;
    ensureRefs(i);
    // Spread over the importing Feira by population (hub gets the rest).
    let given = 0;
    const tot = fPop[i];
    for (let k = memStart[i]; k < memStart[i + 1]; k++) {
      const r = memR[k];
      if (!r || r.feira !== i || r.id === hubP[i] || tot <= 0) continue;
      const share = (sent * r.pop) / tot;
      moveK(k, r, g, share);
      given += share;
    }
    host.move(hubP[i], g, sent - given);
    return sent;
  }

  function routeMonth(k: number, day: number, rs: Map<number, NetRealm>): void {
    const a = rA[k];
    const b = rB[k];
    rQty[k] = 0;
    rGood[k] = -1;
    rFlows[k] = 0;
    const war = host.atWar(hubP[a], hubP[b]);
    if (war) {
      if (!rBlocked[k]) {
        rBlocked[k] = 1;
        events.push({ type: "routeClosed", a: hubP[a], b: hubP[b], day, lon: (fLon[a] + fLon[b]) * 0.5, lat: (fLat[a] + fLat[b]) * 0.5 });
      }
      return;
    }
    rBlocked[k] = 0;
    const popMin = fPop[a] < fPop[b] ? fPop[a] : fPop[b];
    let capLeft = 15 + popMin * 0.003;
    const fr0 = 0.1 + rKm[k] / 3000;
    let best = 0;
    for (let dir = 0; dir < 2; dir++) {
      const e = dir === 0 ? a : b;
      const i = dir === 0 ? b : a;
      const imp = rs.get(hubP[i]);
      const cross = hubP[e] !== hubP[i];
      const tariff = cross && imp ? imp.tariff / 100 : 0;
      const eo = e * G;
      const io = i * G;
      for (let g = 0; g < G; g++) {
        const pe = price[eo + g];
        gap[g] = pe > 0 ? (price[io + g] - pe * (1 + fr0 + tariff)) / pe : 0;
      }
      for (let pass = 0; pass < NET_PICKS && capLeft > 0.05; pass++) {
        let g = -1;
        let gv = 0;
        for (let x = 0; x < G; x++)
          if (gap[x] > gv) {
            gv = gap[x];
            g = x;
          }
        if (g < 0) break;
        gap[g] = 0;
        let q = capLeft * (gv < 0.6 ? gv / 0.6 : 1) * NET_SHARE;
        // q only shrinks below: a pick too small already skips the members' scan.
        if (q < 0.05) continue;
        const s = surplus(e, g, rs);
        if (q > s) q = s;
        if (q < 0.05) continue;
        const sent = ship(e, i, g, q, rs);
        if (sent <= 0) continue;
        capLeft -= sent;
        impCur[io + g] += sent;
        expCur[eo + g] += sent;
        stats.flowsMonth++;
        stats.volumeMonth += sent;
        rFlows[k]++;
        rQty[k] += sent;
        if (sent > best) {
          best = sent;
          rGood[k] = g;
          rDir[k] = dir === 0 ? 1 : -1;
        }
        if (tariff > 0 && imp) {
          const t = sent * price[eo + g] * tariff;
          imp.comCur += t;
          stats.tariffMonth += t;
        }
      }
    }
  }

  let accFlows = 0;
  let accVol = 0;
  let accTar = 0;
  const api = {
    stats,
    get count() {
      return count;
    },
    markDirty() {
      dirty = true;
    },
    /** The realm list gained or lost entries: re-resolve member links before the next Feira month. */
    realmsChanged() {
      relinkDue = true;
    },
    yearly() {
      dirty = true;
      relink(host.realms());
    },
    daily(day: number) {
      if (relinkDue) relink(host.realms());
      const slot = day % ECON_CYCLE_DAYS;
      if (dirty && slot === 0) rebuild();
      if (count === 0) return;
      const rs = byId;
      for (let f = 1 + ((slot + ECON_CYCLE_DAYS - 1) % ECON_CYCLE_DAYS); f <= count; f += ECON_CYCLE_DAYS) feiraMonth(f, rs);
      // Store views resolve lazily (first pick that reads a Feira) and stay valid for the whole day's
      // routes: nothing outside the net changes a store's tier, capital or backing array between them.
      refStamp++;
      for (let k = slot; k < nRoutes; k += ECON_CYCLE_DAYS) routeMonth(k, day, rs);
      if (slot === ECON_CYCLE_DAYS - 1) {
        let fl = 0;
        let bl = 0;
        for (let k = 0; k < nRoutes; k++) {
          fl += rFlows[k];
          bl += rBlocked[k];
        }
        accFlows = fl;
        accVol = stats.volumeMonth;
        accTar = stats.tariffMonth;
        stats.volumeMonth = 0;
        stats.tariffMonth = 0;
        stats.flowsMonth = 0;
        stats.routes = nRoutes;
        stats.blocked = bl;
      }
    },
    /** Last full month: flows, volume (units), tariffs collected. */
    lastMonth: () => ({ flows: accFlows, volume: accVol, tariffs: accTar, routes: nRoutes, blocked: stats.blocked }),
    feiraOfRealm: (r: NetRealm) => r.feira,
    hubOf: (f: number) => hubP[f],
    color: (f: number) => FEIRA_PALETTE[fnvWord(FNV_OFFSET, hubSid[f] >>> 0) % FEIRA_PALETTE.length],
    view(f: number): FeiraView | null {
      if (f <= 0 || f > count) return null;
      const o = f * G;
      return {
        id: f,
        name: names[f],
        hubSettlementId: hubSid[f],
        lon: fLon[f],
        lat: fLat[f],
        polityId: hubP[f],
        members: memStart[f + 1] - memStart[f],
        color: FEIRA_PALETTE[fnvWord(FNV_OFFSET, hubSid[f] >>> 0) % FEIRA_PALETTE.length],
        price: price.slice(o, o + G),
        supply: supV.slice(o, o + G),
        demand: demV.slice(o, o + G),
      };
    },
    /** Feiras whose hubs are joined by a route to `f`. */
    neighbours(f: number, out: number[]): number[] {
      out.length = 0;
      for (let k = 0; k < nRoutes; k++) {
        if (rA[k] === f) out.push(rB[k]);
        else if (rB[k] === f) out.push(rA[k]);
      }
      return out;
    },
    flows(): TradeFlowView[] {
      const idx: number[] = [];
      for (let k = 0; k < nRoutes; k++) if (rQty[k] > 0 || rBlocked[k]) idx.push(k);
      idx.sort((x, y) => rQty[y] - rQty[x] || x - y);
      const out: TradeFlowView[] = [];
      for (let j = 0; j < idx.length && out.length < NET_MAX_VIEWS; j++) {
        const k = idx[j];
        const fwd = rDir[k] >= 0;
        const e = fwd ? rA[k] : rB[k];
        const i = fwd ? rB[k] : rA[k];
        out.push({ fromLon: fLon[e], fromLat: fLat[e], toLon: fLon[i], toLat: fLat[i], good: rGood[k] < 0 ? 0 : rGood[k], qty: rQty[k], kind: rKm[k] > NET_LAND_KM ? "mar" : "terra", blocked: rBlocked[k] === 1 });
      }
      return out;
    },
    save(w: StateWriter): void {
      w.i32(count);
      w.u8(dirty ? 1 : 0);
      w.array(hubP);
      w.array(hubSid);
      w.array(fLon);
      w.array(fLat);
      w.array(fPop);
      for (let f = 1; f <= count; f++) w.str(names[f]);
      w.array(memStart);
      w.i32(mem.length);
      w.array(mem);
      for (const a of [price, supV, demV, impCur, expCur]) w.array(a);
      w.i32(nRoutes);
      for (const a of [rA, rB, rKm, rGood, rQty, rDir, rBlocked, rFlows]) w.array(a);
      w.i32(accFlows);
      w.f64(accVol);
      w.f64(accTar);
      w.f64(stats.volumeMonth);
      w.f64(stats.tariffMonth);
      w.i32(stats.blocked);
    },
    load(r: StateReader, realms: readonly NetRealm[]): void {
      count = r.i32();
      dirty = r.u8() === 1;
      const n1 = count + 1;
      hubP = new Int32Array(n1);
      hubSid = new Int32Array(n1);
      fLon = new Float32Array(n1);
      fLat = new Float32Array(n1);
      fPop = new Float64Array(n1);
      for (const a of [hubP, hubSid, fLon, fLat, fPop]) r.arrayInto(a);
      names = [""];
      for (let f = 1; f <= count; f++) names.push(r.str());
      memStart = new Int32Array(count + 2);
      r.arrayInto(memStart);
      mem = new Int32Array(r.i32());
      r.arrayInto(mem);
      price = new Float32Array(n1 * G);
      supV = new Float32Array(n1 * G);
      demV = new Float32Array(n1 * G);
      impCur = new Float32Array(n1 * G);
      expCur = new Float32Array(n1 * G);
      for (const a of [price, supV, demV, impCur, expCur]) r.arrayInto(a);
      nRoutes = r.i32();
      rA = new Int32Array(nRoutes);
      rB = new Int32Array(nRoutes);
      rKm = new Float32Array(nRoutes);
      rGood = new Int32Array(nRoutes);
      rQty = new Float32Array(nRoutes);
      rDir = new Int32Array(nRoutes);
      rBlocked = new Uint8Array(nRoutes);
      rFlows = new Uint8Array(nRoutes);
      for (const a of [rA, rB, rKm, rGood, rQty, rDir, rBlocked, rFlows]) r.arrayInto(a);
      accFlows = r.i32();
      accVol = r.f64();
      accTar = r.f64();
      stats.volumeMonth = r.f64();
      stats.tariffMonth = r.f64();
      stats.blocked = r.i32();
      stats.routes = nRoutes;
      // Realm → Feira links are derived from the member lists.
      relink(realms);
    },
    checksum(h: number): number {
      h = fnvWord(h, count);
      h = fnvWord(h, nRoutes);
      for (let f = 1; f <= count; f++) {
        let s = 0;
        for (let g = 0; g < G; g++) s += price[f * G + g] * (g + 1);
        h = fnvWord(h, Math.round(s * 64) >>> 0);
        h = fnvWord(h, hubP[f] >>> 0);
      }
      for (let k = 0; k < nRoutes; k++) h = fnvWord(h, (Math.round(rQty[k] * 16) + rBlocked[k] * 7919) >>> 0);
      return h >>> 0;
    },
  };
  return api;
}
export type FeiraNet = ReturnType<typeof createFeiraNet>;
