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
  type TeiaEdgeView,
  type TeiaNodeView,
  type TeiaView,
  type TradeFlowView,
} from "./types";
import { readerRemaining, TEIA_TAIL_MAGIC } from "./saveTail";
import {
  assignHubTiers,
  buildEdges,
  gridCellAt,
  labelLandmasses,
  labelNear,
  labelRivers,
  MAX_HOPS,
  PathSearch,
  PORT_COAST_KM,
  type WebGraph,
  type WebSite,
} from "./web";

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
  /** Optional fast pre-check: false = the realm is at war with nobody (skips the pairwise lookups). */
  atWarAny?(p: PolityId): boolean;
  /** Goods a realm can ship now (its store). */
  available(p: PolityId, g: number): number;
  /** Move goods in (+) or out (−) of a realm's store. */
  move(p: PolityId, g: number, dq: number): void;
  /**
   * Optional direct view of the same store: `arr[off + g]`, valid until the next store change outside
   * the Feira net (one route month). `core`: available = max(0, value) (else the raw value).
   */
  storeRef?(p: PolityId, out: StoreRef): void;
  // ---- M5 Teia (docs/M5-TEIA-SPEC.md §2; implemented by index.ts, all optional for selftests) ----
  /** LOD tier of a realm: 0 aggregated (far), 1 full-detail neighbour, 2 the player's. */
  tierOf?(p: PolityId): number;
  /** A band (no Feira of its own, never a member of one: bands trade in kind outside the web). */
  isBand?(p: PolityId): boolean;
  /**
   * Stage of a realm's capital (0 Acampamento, 1 Aldeia, 2 Vila…). A far people whose capital reached
   * FEIRA_MIN_STAGE holds its own Feira there; absent hook = every non-band realm holds one.
   */
  capitalStage?(p: PolityId): number;
  /** Live towns of a realm in slot order (full-detail realms; called at rebuilds only). */
  forEachTown?(p: PolityId, fn: (slot: number, sid: SettlementId, lon: number, lat: number, pop: number, stage: number, cell: number) => void): void;
  /** Slot of a live settlement (−1 = none). */
  slotOf?(sid: SettlementId): number;
  /** Direct view of one town's celeiro (`core` semantics as StoreRef): the store of a full-detail Feira seat. */
  slotStoreRef?(slot: number, out: StoreRef): void;
  /** Last month's production / use of a good in a town (full-detail Feira supply / demand). */
  slotProduced?(slot: number, g: number): number;
  slotUsed?(slot: number, g: number): number;
  /** The town has a finished Porto (level ≥ 1). */
  slotHasPort?(slot: number): boolean;
  /** The town has a finished Mercado (level ≥ 1): it may seat its own Feira from MERCADO_SEAT_KM (optional). */
  slotHasMarket?(slot: number): boolean;
  /** World grid (landmass / river / coast lookups at rebuild). */
  grid?(): import("../types").SimGrid;
  /** Bit i = Idea i adopted (Vela opens long sea edges). */
  ideasMask?(p: PolityId): number;
  /** A seat town under siege closes its edges. */
  besieged?(sid: SettlementId): boolean;
  /** Book a transit toll (moedas) to the owner of a Feira (commerce income line). */
  bookToll?(p: PolityId, moedas: number): void;
  /** Book the transit goods tax of `value` moedas of good g passing a Feira of realm p (its sales-tax rate). */
  bookTransitTax?(p: PolityId, g: number, value: number): void;
  /**
   * Fraction of a transit value bookTransitTax collects for realm p on good g (goods tax × transit share),
   * so the Feira's toll ledger (tollIncome) can show it. Optional: absent = the ledger counts tolls only.
   */
  transitTaxRate?(p: PolityId, g: number): number;
}

export interface StoreRef {
  arr: Float32Array | Float64Array | null;
  off: number;
  core: boolean;
}

const NET_HUB_KM = 850;
/**
 * Capital stage from which a far people holds its own Feira (GDD §6d): 2 = Vila. Peoples still in an Aldeia
 * or Acampamento trade at the nearest one. 1 (Aldeia) gives ~30% more nodes and ~30% more Feira-net cost.
 */
const FEIRA_MIN_STAGE = 2;
/** Cycles between checks for settled peoples without a Feira (new realms, Aldeia raised): ~half a year. */
const ORPHAN_CYCLES = 6;
const NET_SHARE = 0.35;
const NET_KEEP_MONTHS = 2;
/** Organic picks per origin Feira and cycle (spec §4: NET_PICKS = 4). */
const NET_PICKS = 4;
const NET_MAX_VIEWS = 200;
/** Own Feiras of a full-detail realm (spec §2.1). */
const SEAT_KM = 250;
const MERCADO_SEAT_KM = 100;
/** An existing seat survives down to this fraction of the seat distance (hysteresis). */
const SEAT_KEEP = 0.7;
const MAX_SEATS = 6;
/** Destinations per origin (cheapest reachable) and the cached list length (spares for war skips). */
const MAX_DEST = 10;
/** Small far Feiras (a single people under this population): fewer markets known, fewer picks a cycle. */
const SMALL_FEIRA_POP = 20000;
const SMALL_MAX_DEST = 5;
const SMALL_PICKS = 2;
const CACHE_DEST = 16;
/** Transit toll per foreign Feira passed (share of the goods' value). */
export const TOLL_PCT = 0.03;
/** Merchants' monthly capacity: (base + pop × k) × variety multiplier. */
const MERCH_BASE = 9;
const MERCH_PER_POP = 0.0016;
const VARIETY_FREE = 6;
const VARIETY_STEP = 0.07;
const VARIETY_MAX = 2.2;
const VARIETY_MIN_STOCK = 3;
const VARIETY_USE_MONTHS = 0.5;
/** Edge capacity base per mode (terra, rio, mar), units/month. */
const EDGE_CAP_BASE: readonly number[] = [40, 70, 90];
const MODE_NAME = ["terra", "rio", "mar"] as const;
const SEAT_NAME = ["regiao", "capital", "sede"] as const;

/** Variety multiplier of the merchants' capacity (GDD §6d): +7 % per good beyond 6, up to ×2.2. */
export function varietyMul(v: number): number {
  const m = 1 + VARIETY_STEP * (v > VARIETY_FREE ? v - VARIETY_FREE : 0);
  return m < VARIETY_MAX ? m : VARIETY_MAX;
}

/**
 * The Feira web (M5 Teia de Comércio, docs/M5-TEIA-SPEC.md §2–§4, §8, §10). Nodes: clusters of far
 * realms ("regiao", as in M4) and the own Feiras of full-detail realms ("capital" / "sede", one per
 * seat town). Edges by land / river / sea; organic merchant trade follows the cheapest path through the
 * web (multi-hop), paying tolls to the foreign Feiras it passes; edge capacity, war and siege reroute it.
 */
export function createFeiraNet(host: FeiraNetHost, events: { push(e: EconEvent): unknown }) {
  const P = NET_PICKS;
  let count = 0;
  // ---- legacy node state (layout of the M4 codec kept) ----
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
  // ---- Teia node state (TEIA tail) ----
  /** 0 regiao (cluster), 1 capital, 2 sede. */
  let seatKind = new Uint8Array(1);
  let storeSlot = new Int32Array(1);
  /** Share of the owner's population living in this seat's towns (seat nodes). */
  let popShare = new Float32Array(1);
  let sidStart = new Int32Array(2);
  let sids = new Int32Array(0);
  let thrCur = new Float64Array(1);
  let thrLast = new Float64Array(1);
  let origCur = new Float64Array(1);
  let origLast = new Float64Array(1);
  let destCur = new Float64Array(1);
  let destLast = new Float64Array(1);
  let tollCur = new Float64Array(1);
  let tollLast = new Float64Array(1);
  let hubTier = new Uint8Array(1);
  let hubMax = new Uint8Array(1);
  let variety = new Uint8Array(1);
  let merchCap = new Float32Array(1);
  /** Last cycle's organic flows per origin (P slots): destination, good, qty, first-edge mode, hops. */
  let flD = new Int32Array(P);
  let flG = new Int32Array(P);
  let flQ = new Float32Array(P);
  let flMode = new Uint8Array(P);
  let flHops = new Uint8Array(P);
  // ---- edges (SoA) ----
  let nE = 0;
  let eA = new Int32Array(0);
  let eB = new Int32Array(0);
  let eKm = new Float32Array(0);
  let eEkm = new Float32Array(0);
  let eMode = new Uint8Array(0);
  let eCap = new Float32Array(0);
  let eOpen = new Uint8Array(0);
  let eUsed = new Float32Array(0);
  let eVolCur = new Float32Array(0);
  let eVolLast = new Float32Array(0);
  // ---- derived (never saved; rebuilt on rebuild / load) ----
  let adjStart = new Int32Array(2);
  let adjEdge = new Int32Array(0);
  const seatNode = new Map<number, number>();
  const nodeOfSid = new Map<number, number>();
  const ownNodes = new Map<number, number[]>();
  let pathEpoch = 1;
  let dirty = true;
  /** M5 Teia: web/view version (not saved: a view cache key). */
  let teiaVer = 0;
  let sentVer = -1;
  let sentViewer = -1;
  const byId = new Map<number, NetRealm>();
  const stats = {
    flowsMonth: 0,
    volumeMonth: 0,
    tariffMonth: 0,
    routes: 0,
    blocked: 0,
    multiMonth: 0,
    transitMonth: 0,
    tollsMonth: 0,
  };
  let landLab: Int32Array | null = null;
  let riverLab: Int32Array | null = null;
  const nb8 = new Int32Array(8);
  const velaBit = ideaIndex("vela");

  // ---- path cache (spec §2.6) ----
  const search = new PathSearch();
  const graph: WebGraph = {
    n: 0,
    eA,
    eB,
    eEkm,
    eOpen,
    eCap,
    eUsed,
    adjStart,
    adjEdge,
    owner: hubP,
  };
  let rowSize = -1;
  let rowEkm: (Float32Array | null)[] = [];
  let rowPrev: (Int32Array | null)[] = [];
  let rowHops: (Uint8Array | null)[] = [];
  let rowDest: (Int32Array | null)[] = [];
  let rowNDest = new Int32Array(1);
  let rowEpoch = new Int32Array(1);
  let tmpEkm = new Float32Array(1);
  let tmpPrev = new Int32Array(1);
  let tmpHops = new Uint8Array(1);
  const tmpDest = new Int32Array(1);
  let avoid = new Uint8Array(1);
  const pathE = new Int32Array(MAX_HOPS + 2);
  const pathN = new Int32Array(MAX_HOPS + 3);
  let pathLen = 0;
  // Per-cycle scratch of the origin S (feiraMonth fills, trade reads).
  const useS = new Float64Array(G);
  const stkS = new Float64Array(G);
  const sellG = new Int32Array(G);
  const cD = new Int32Array(MAX_DEST);
  const cOk = new Uint8Array(MAX_DEST);
  const gapM = new Float32Array(MAX_DEST * G);
  /** Cells of gapM that start positive, ascending: the only ones a pick can choose (cells only drop to 0). */
  const gapPos = new Int32Array(MAX_DEST * G);
  let hubScore = new Float64Array(1);
  let hubOrder = new Int32Array(1);

  function syncGraph(): void {
    graph.n = count;
    graph.eA = eA;
    graph.eB = eB;
    graph.eEkm = eEkm;
    graph.eOpen = eOpen;
    graph.eCap = eCap;
    graph.eUsed = eUsed;
    graph.adjStart = adjStart;
    graph.adjEdge = adjEdge;
    graph.owner = hubP;
  }

  function realmsById(): Map<number, NetRealm> {
    byId.clear();
    for (const r of host.realms()) byId.set(r.id, r);
    return byId;
  }

  let relinkDue = false;
  /**
   * A live people that should hold a Feira (not a band, capital ≥ FEIRA_MIN_STAGE) but owns none: linked to
   * no Feira, or still trading at a neighbour's (its capital just became a Vila).
   */
  function hasOrphanPeople(): boolean {
    for (const r of host.realms()) {
      if (r.pop <= 0) continue;
      if (r.feira > 0 && r.feira <= count && hubP[r.feira] === r.id) continue;
      if (host.isBand && host.isBand(r.id)) continue;
      if (host.capitalStage && host.capitalStage(r.id) < FEIRA_MIN_STAGE) continue;
      if (host.capital(r.id)) return true;
    }
    return false;
  }
  /**
   * Re-resolve realm objects from the live list exactly as load() does (feira links, byId, memR).
   * Without this a live run keeps dead realms in memR until the next rebuild while a resumed run
   * drops them at load, so the two diverge (RESUME). Called after the yearly compaction and when a
   * realm is (re)created. A full-detail realm's `feira` is its capital Feira (sede nodes skipped).
   */
  function relink(realms: readonly NetRealm[]): void {
    for (const x of realms) x.feira = 0;
    byId.clear();
    for (const x of realms) byId.set(x.id, x);
    for (let f = 1; f <= count; f++) {
      if (seatKind[f] === 2) continue;
      for (let k = memStart[f]; k < memStart[f + 1]; k++) {
        const x = byId.get(mem[k]);
        if (x) x.feira = f;
      }
    }
    memR = new Array<NetRealm | undefined>(mem.length);
    for (let k = 0; k < mem.length; k++) memR[k] = byId.get(mem[k]);
    relinkDue = false;
  }

  /** Size every per-node Teia array for `n` nodes (zeroed). */
  function allocNodes(n: number): void {
    const n1 = n + 1;
    seatKind = new Uint8Array(n1);
    storeSlot = new Int32Array(n1).fill(-1);
    popShare = new Float32Array(n1);
    thrCur = new Float64Array(n1);
    thrLast = new Float64Array(n1);
    origCur = new Float64Array(n1);
    origLast = new Float64Array(n1);
    destCur = new Float64Array(n1);
    destLast = new Float64Array(n1);
    tollCur = new Float64Array(n1);
    tollLast = new Float64Array(n1);
    hubTier = new Uint8Array(n1);
    hubMax = new Uint8Array(n1);
    variety = new Uint8Array(n1);
    merchCap = new Float32Array(n1);
    flD = new Int32Array(n1 * P);
    flG = new Int32Array(n1 * P);
    flQ = new Float32Array(n1 * P);
    flMode = new Uint8Array(n1 * P);
    flHops = new Uint8Array(n1 * P);
  }
  function allocEdges(m: number): void {
    nE = m;
    eA = new Int32Array(m);
    eB = new Int32Array(m);
    eKm = new Float32Array(m);
    eEkm = new Float32Array(m);
    eMode = new Uint8Array(m);
    eCap = new Float32Array(m);
    eOpen = new Uint8Array(m);
    eUsed = new Float32Array(m);
    eVolCur = new Float32Array(m);
    eVolLast = new Float32Array(m);
  }

  /** Derived lookups: adjacency, seat / town maps, own-node lists, path cache invalidation. */
  function deriveMaps(): void {
    adjStart = new Int32Array(count + 2);
    for (let e = 0; e < nE; e++) {
      adjStart[eA[e] + 1]++;
      adjStart[eB[e] + 1]++;
    }
    for (let f = 1; f <= count + 1; f++) adjStart[f] += adjStart[f - 1];
    adjEdge = new Int32Array(2 * nE);
    const fill = adjStart.slice();
    for (let e = 0; e < nE; e++) {
      adjEdge[fill[eA[e]]++] = e;
      adjEdge[fill[eB[e]]++] = e;
    }
    seatNode.clear();
    nodeOfSid.clear();
    ownNodes.clear();
    for (let f = 1; f <= count; f++) {
      if (seatKind[f] !== 0) {
        seatNode.set(hubSid[f], f);
        for (let k = sidStart[f]; k < sidStart[f + 1]; k++) nodeOfSid.set(sids[k], f);
      }
      const p = hubP[f];
      let l = ownNodes.get(p);
      if (!l) ownNodes.set(p, (l = []));
      if (seatKind[f] === 1) l.unshift(f);
      else l.push(f);
    }
    // Path cache: new arrays sized for the web; every row stale.
    const n1 = count + 1;
    rowSize = count;
    rowEkm = new Array<Float32Array | null>(n1).fill(null);
    rowPrev = new Array<Int32Array | null>(n1).fill(null);
    rowHops = new Array<Uint8Array | null>(n1).fill(null);
    rowDest = new Array<Int32Array | null>(n1).fill(null);
    rowNDest = new Int32Array(n1);
    rowEpoch = new Int32Array(n1);
    tmpEkm = new Float32Array(n1);
    tmpPrev = new Int32Array(n1);
    tmpHops = new Uint8Array(n1);
    avoid = new Uint8Array(n1);
    hubScore = new Float64Array(n1);
    hubOrder = new Int32Array(n1);
    search.ensure(count, nE);
    pathEpoch++;
    syncGraph();
  }

  /** Cached cheapest paths from S (valid until pathEpoch changes: rebuild or an edge opening/closing). */
  function ensureRow(S: number): void {
    if (rowSize !== count) deriveMaps();
    if (rowEpoch[S] === pathEpoch && rowEkm[S]) return;
    if (!rowEkm[S]) {
      rowEkm[S] = new Float32Array(count + 1);
      rowPrev[S] = new Int32Array(count + 1);
      rowHops[S] = new Uint8Array(count + 1);
      rowDest[S] = new Int32Array(CACHE_DEST);
    }
    rowNDest[S] = search.run(graph, S, rowEkm[S]!, rowPrev[S]!, rowHops[S]!, rowDest[S]!, false, null);
    rowEpoch[S] = pathEpoch;
  }

  /** Path S → D from a predecessor row into pathE (D side first) / pathN (origin first). */
  function tracePath(prev: Int32Array, S: number, D: number): boolean {
    pathLen = 0;
    if (S === D) {
      pathN[0] = S;
      return true;
    }
    let v = D;
    while (v !== S) {
      const e = prev[v];
      if (e < 0 || pathLen > MAX_HOPS) return false;
      pathE[pathLen++] = e;
      v = eA[e] === v ? eB[e] : eA[e];
    }
    v = D;
    pathN[pathLen] = D;
    for (let i = 0; i < pathLen; i++) {
      const e = pathE[i];
      v = eA[e] === v ? eB[e] : eA[e];
      pathN[pathLen - 1 - i] = v;
    }
    return true;
  }
  /** No intermediate of the traced path belongs to a realm at war with oS or oD. */
  function pathWarOk(oS: number, oD: number): boolean {
    if (host.atWarAny && !host.atWarAny(oS) && !host.atWarAny(oD)) return true;
    for (let i = 1; i < pathLen; i++) {
      const o = hubP[pathN[i]];
      if (o !== oS && host.atWar(oS, o)) return false;
      if (o !== oD && oD !== oS && host.atWar(oD, o)) return false;
    }
    return true;
  }
  /** The bottleneck of the last pathSlack() already carries goods this month (congestion, not a thin edge). */
  let slackBusy = false;
  function pathSlack(): number {
    let s = Infinity;
    slackBusy = false;
    for (let i = 0; i < pathLen; i++) {
      const e = pathE[i];
      const v = eCap[e] - eUsed[e];
      if (v < s) {
        s = v;
        slackBusy = eUsed[e] > 0;
      }
    }
    return s > 0 ? s : 0;
  }
  /** Temporary search from S (not cached): congestion weights, never through realms at war with S. */
  function computeAlt(S: number): void {
    const oS = hubP[S];
    for (let v = 1; v <= count; v++) avoid[v] = hubP[v] !== oS && host.atWar(oS, hubP[v]) ? 1 : 0;
    search.run(graph, S, tmpEkm, tmpPrev, tmpHops, tmpDest, true, avoid);
  }

  // ---- stores ----
  let seatOff = 0;
  const seatRef: StoreRef = { arr: null, off: 0, core: true };
  /** The celeiro of a seat node (sets seatOff), null when the seat town is gone. */
  function seatArr(f: number): Float32Array | Float64Array | null {
    if (!host.slotOf || !host.slotStoreRef) return null;
    // Read-only on the net's state (views call it too): storeSlot is only written at rebuilds.
    const slot = host.slotOf(hubSid[f]);
    if (slot < 0) return null;
    host.slotStoreRef(slot, seatRef);
    seatOff = seatRef.off;
    return seatRef.arr;
  }
  /** Monthly use of a node per good into `out` (cluster: Σ members' cons; seat: Σ its towns' use). */
  function nodeUseInto(f: number, out: Float64Array): void {
    out.fill(0);
    if (seatKind[f] === 0) {
      for (let k = memStart[f]; k < memStart[f + 1]; k++) {
        const r = memR[k];
        if (!r || r.feira !== f) continue;
        for (let g = 0; g < G; g++) out[g] += r.cons[g];
      }
      return;
    }
    if (!host.slotOf || !host.slotUsed) return;
    for (let k = sidStart[f]; k < sidStart[f + 1]; k++) {
      const slot = host.slotOf(sids[k]);
      if (slot < 0) continue;
      for (let g = 0; g < G; g++) out[g] += host.slotUsed(slot, g);
    }
  }

  // ---- rebuild (spec §2.1–§2.4) ----
  function rebuild(): void {
    const realms = host.realms();
    const teia = !!(host.tierOf && host.forEachTown && host.slotOf);
    const g0 = host.grid ? host.grid() : null;
    const grid = g0 && g0.w > 0 && g0.h > 0 && typeof g0.neighbours === "function" ? g0 : null;
    if (grid && !landLab) {
      landLab = labelLandmasses(grid);
      riverLab = labelRivers(grid);
    }
    type GItem = { r: NetRealm; lon: number; lat: number; sid: number; settled: boolean };
    const list: GItem[] = [];
    const seatRealms: { r: NetRealm; c: { id: SettlementId; lon: number; lat: number } }[] = [];
    for (const r of realms) {
      const c = r.pop > 0 ? host.capital(r.id) : null;
      r.feira = 0;
      if (!c) continue;
      // A band never owns nor joins a Feira (GDD §6d: bandos não têm feira; they trade in kind).
      if (host.isBand && host.isBand(r.id)) continue;
      if (teia && host.tierOf!(r.id) >= 1) seatRealms.push({ r, c });
      else list.push({ r, lon: c.lon, lat: c.lat, sid: c.id, settled: host.capitalStage ? host.capitalStage(r.id) >= FEIRA_MIN_STAGE : true });
    }
    // Far realms (GDD §6d): every people whose capital is a Vila or more holds its own Feira there; a people
    // whose capital is still an Aldeia or Acampamento trades at the nearest such Feira ≤ NET_HUB_KM, else none.
    list.sort((a, b) => b.r.pop - a.r.pop || a.r.id - b.r.id);
    const m = list.length;
    const owner = new Int32Array(m).fill(-1);
    const hubs: number[] = [];
    for (let i = 0; i < m; i++) {
      if (!list[i].settled) continue;
      owner[i] = hubs.length;
      hubs.push(i);
    }
    for (let j = 0; j < m; j++) {
      if (owner[j] >= 0) continue;
      let best = -1;
      let bd = NET_HUB_KM;
      for (let k = 0; k < hubs.length; k++) {
        const h = list[hubs[k]];
        if (Math.abs(h.lat - list[j].lat) * 110.57 > bd) continue;
        const d = kmBetween(h.lon, h.lat, list[j].lon, list[j].lat);
        if (d <= bd) {
          bd = d;
          best = k;
        }
      }
      owner[j] = best;
    }
    // Node numbers follow the seat town id (not population), so a surviving Feira keeps its place: its trade
    // day stays put and the path cache can carry over the rebuild (see carryRows).
    {
      const perm = hubs.map((_, k) => k).sort((x, y) => list[hubs[x]].sid - list[hubs[y]].sid);
      const newK = new Int32Array(hubs.length);
      for (let k = 0; k < perm.length; k++) newK[perm[k]] = k;
      const sorted = perm.map((k) => hubs[k]);
      for (let k = 0; k < hubs.length; k++) hubs[k] = sorted[k];
      for (let j = 0; j < m; j++) if (owner[j] >= 0) owner[j] = newK[owner[j]];
    }
    // Own Feiras of full-detail realms.
    type Town = { slot: number; sid: number; lon: number; lat: number; pop: number; stage: number; cell: number };
    type Seat = { r: NetRealm; town: Town; kind: number; members: Town[] };
    const seats: Seat[] = [];
    // Hysteresis: a town that already seats one of the realm's Feiras keeps it at a looser distance
    // (SEAT_KEEP of the threshold) and is considered first, so seats do not flip with small pop swings.
    const prevSeat = new Map<number, number>();
    for (let f = 1; f <= count; f++) if (seatKind[f] === 2) prevSeat.set(hubSid[f], hubP[f]);
    for (const { r, c } of seatRealms) {
      const towns: Town[] = [];
      host.forEachTown!(r.id, (slot, sid, lon, lat, pop, stage, cell) => towns.push({ slot, sid, lon, lat, pop, stage, cell }));
      let cap = towns.find((t) => t.sid === c.id);
      if (!cap) {
        cap = { slot: host.slotOf!(c.id), sid: c.id, lon: c.lon, lat: c.lat, pop: 0, stage: 0, cell: grid ? gridCellAt(grid, c.lon, c.lat) : -1 };
        towns.push(cap);
      }
      const mine: Seat[] = [{ r, town: cap, kind: 1, members: [] }];
      const wasSeat = (t: Town) => prevSeat.get(t.sid) === r.id;
      const order = towns
        .filter((t) => t !== cap)
        .sort((a, b) => Number(wasSeat(b)) - Number(wasSeat(a)) || b.pop - a.pop || a.sid - b.sid);
      for (const t of order) {
        if (mine.length >= MAX_SEATS) break;
        let dmin = Infinity;
        for (const s of mine) {
          const d = kmBetween(s.town.lon, s.town.lat, t.lon, t.lat);
          if (d < dmin) dmin = d;
        }
        const market = t.slot >= 0 && host.slotHasMarket ? host.slotHasMarket(t.slot) : false;
        const k = wasSeat(t) ? SEAT_KEEP : 1;
        if ((t.stage >= 1 && dmin > SEAT_KM * k) || (market && dmin > MERCADO_SEAT_KM * k)) mine.push({ r, town: t, kind: 2, members: [] });
      }
      for (const t of towns) {
        let best = 0;
        let bd = Infinity;
        for (let i = 0; i < mine.length; i++) {
          const d = mine[i].town === t ? -1 : kmBetween(mine[i].town.lon, mine[i].town.lat, t.lon, t.lat);
          if (d < bd) {
            bd = d;
            best = i;
          }
        }
        mine[best].members.push(t);
      }
      for (const s of mine) seats.push(s);
    }
    const ng = hubs.length;
    const n = ng + seats.length;
    // Carry state of surviving nodes (same seat town): price, monthly ledgers, hub tiers.
    const old = new Map<number, number>();
    for (let f = 1; f <= count; f++) old.set(hubSid[f], f);
    const o = {
      price,
      thrCur,
      thrLast,
      origCur,
      origLast,
      destCur,
      destLast,
      tollCur,
      tollLast,
      hubTier,
      hubMax,
      variety,
      merchCap,
    };
    const oldKeys = new Map<string, number>();
    for (let e = 0; e < nE; e++) oldKeys.set(`${hubSid[eA[e]]}:${hubSid[eB[e]]}`, e);
    const oEOpen = eOpen;
    // Old graph, to carry the path cache over the rebuild (carryRows).
    const oCount = count;
    const oHubP = hubP;
    const oHubSid = hubSid;
    const oEA = eA;
    const oEB = eB;
    const oEEkm = eEkm;
    const oEUsed = eUsed;
    const oEVolCur = eVolCur;
    const oEVolLast = eVolLast;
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
    allocNodes(n);
    sidStart = new Int32Array(n + 2);
    const memL: number[] = [];
    const sidL: number[] = [];
    const sites: WebSite[] = [];
    const site = (lon: number, lat: number, p: number, cell: number, port: boolean, kind: number): WebSite => {
      let land = 1;
      let river = 0;
      if (grid && landLab && riverLab && cell >= 0) {
        land = labelNear(grid, landLab, cell, nb8);
        river = labelNear(grid, riverLab, cell, nb8);
      }
      const vela = velaBit >= 0 && host.ideasMask ? ((host.ideasMask(p) >>> velaBit) & 1) === 1 : false;
      return { lon, lat, owner: p, land, river, port, vela, kind };
    };
    const coastal = (cell: number) => !!grid && !!grid.coastKm && cell >= 0 && grid.coastKm[cell] <= PORT_COAST_KM;
    for (let k = 0; k < ng; k++) {
      const f = k + 1;
      const h = list[hubs[k]];
      hubP[f] = h.r.id;
      hubSid[f] = h.sid;
      fLon[f] = h.lon;
      fLat[f] = h.lat;
      names[f] = `Feira de ${host.settlementName(h.sid)}`;
      memStart[f] = memL.length;
      sidStart[f] = sidL.length;
      const of = old.get(h.sid) ?? 0;
      const po = f * G;
      let popSum = 0;
      for (let i = 0; i < m; i++) {
        if (owner[i] !== k) continue;
        const r = list[i].r;
        memL.push(r.id);
        r.feira = f;
        popSum += r.pop;
        if (of === 0) for (let g = 0; g < G; g++) price[po + g] += r.price[g] * r.pop;
      }
      fPop[f] = popSum;
      if (of > 0) for (let g = 0; g < G; g++) price[po + g] = o.price[of * G + g];
      else for (let g = 0; g < G; g++) price[po + g] = popSum > 0 ? price[po + g] / popSum : BASE_PRICE[g];
      memStart[f + 1] = memL.length;
      sidStart[f + 1] = sidL.length;
      const cell = grid ? gridCellAt(grid, h.lon, h.lat) : -1;
      // A people's own Feira stands at one capital: no cluster reach (site kind 1), still node kind 0.
      sites.push(site(h.lon, h.lat, h.r.id, cell, coastal(cell), 1));
    }
    for (let k = 0; k < seats.length; k++) {
      const f = ng + k + 1;
      const s = seats[k];
      hubP[f] = s.r.id;
      hubSid[f] = s.town.sid;
      fLon[f] = s.town.lon;
      fLat[f] = s.town.lat;
      names[f] = `Feira de ${host.settlementName(s.town.sid)}`;
      seatKind[f] = s.kind;
      storeSlot[f] = s.town.slot;
      memStart[f] = memL.length;
      memL.push(s.r.id);
      memStart[f + 1] = memL.length;
      sidStart[f] = sidL.length;
      let mp = 0;
      let tot = 0;
      let port = false;
      for (const t of s.members) {
        sidL.push(t.sid);
        mp += t.pop;
        if (!port && t.slot >= 0 && host.slotHasPort && host.slotHasPort(t.slot)) port = true;
      }
      for (const x of seats) if (x.r === s.r) for (const t of x.members) tot += t.pop;
      sidStart[f + 1] = sidL.length;
      popShare[f] = tot > 0 ? mp / tot : s.kind === 1 ? 1 : 0;
      fPop[f] = s.r.pop * popShare[f];
      if (s.kind === 1) s.r.feira = f;
      const of = old.get(s.town.sid) ?? 0;
      const po = f * G;
      if (of > 0) for (let g = 0; g < G; g++) price[po + g] = o.price[of * G + g];
      else for (let g = 0; g < G; g++) price[po + g] = s.r.price[g] > 0 ? s.r.price[g] : BASE_PRICE[g];
      sites.push(site(s.town.lon, s.town.lat, s.r.id, s.town.cell, port && coastal(s.town.cell), s.kind));
    }
    mem = Int32Array.from(memL);
    sids = Int32Array.from(sidL);
    // Carried per-node ledgers.
    for (let f = 1; f <= n; f++) {
      const of = old.get(hubSid[f]) ?? 0;
      if (of === 0 || of >= o.thrCur.length) continue;
      thrCur[f] = o.thrCur[of];
      thrLast[f] = o.thrLast[of];
      origCur[f] = o.origCur[of];
      origLast[f] = o.origLast[of];
      destCur[f] = o.destCur[of];
      destLast[f] = o.destLast[of];
      tollCur[f] = o.tollCur[of];
      tollLast[f] = o.tollLast[of];
      hubTier[f] = o.hubTier[of];
      hubMax[f] = o.hubMax[of];
      variety[f] = o.variety[of];
      merchCap[f] = o.merchCap[of];
    }
    count = n;
    // Edges.
    const E = buildEdges(sites, (i, j) => kmBetween(sites[i].lon, sites[i].lat, sites[j].lon, sites[j].lat));
    allocEdges(E.a.length);
    for (let e = 0; e < nE; e++) {
      const a = E.a[e] + 1;
      const b = E.b[e] + 1;
      eA[e] = a;
      eB[e] = b;
      eKm[e] = E.km[e];
      eEkm[e] = E.ekm[e];
      eMode[e] = E.mode[e];
      eCap[e] = EDGE_CAP_BASE[E.mode[e]] + 0.5 * Math.min(merchCap[a], merchCap[b]);
      const k = oldKeys.get(`${hubSid[a]}:${hubSid[b]}`) ?? oldKeys.get(`${hubSid[b]}:${hubSid[a]}`) ?? -1;
      if (k >= 0) {
        eOpen[e] = oEOpen[k];
        eUsed[e] = oEUsed[k];
        eVolCur[e] = oEVolCur[k];
        eVolLast[e] = oEVolLast[k];
      } else eOpen[e] = 1;
    }
    dirty = false;
    teiaVer++;
    realmsById();
    memR = new Array<NetRealm | undefined>(mem.length);
    for (let k = 0; k < mem.length; k++) memR[k] = byId.get(mem[k]);
    const oRows = rowSize === oCount ? { ekm: rowEkm, prev: rowPrev, hops: rowHops, dest: rowDest, nDest: rowNDest, epoch: rowEpoch, at: pathEpoch, adjStart, adjEdge } : null;
    deriveMaps();
    if (oRows) carryRows(oRows, oCount, oHubSid, oHubP, oEA, oEB, oEEkm, oEOpen, old);
  }

  /**
   * Path cache across a rebuild. A cached row of a surviving node is still exact when its search labelled
   * no node whose web changed (gone, other owner, other links / km / open state) and the surviving nodes
   * kept their relative order (node ids break the search's ties): the search then runs the same steps on the
   * new graph. Such rows are renumbered; the others are searched again on demand.
   */
  function carryRows(
    o: { ekm: (Float32Array | null)[]; prev: (Int32Array | null)[]; hops: (Uint8Array | null)[]; dest: (Int32Array | null)[]; nDest: Int32Array; epoch: Int32Array; at: number; adjStart: Int32Array; adjEdge: Int32Array },
    oCount: number,
    oHubSid: Int32Array,
    oHubP: Int32Array,
    oEA: Int32Array,
    oEB: Int32Array,
    oEEkm: Float32Array,
    oEOpen: Uint8Array,
    oldBySid: Map<number, number>,
  ): void {
    // Survivors in new order with their old ids; keep the longest run whose old ids also ascend (a node
    // that moved out of order counts as a new one, so the kept ones break the search's ties alike).
    const sf: number[] = [];
    const so: number[] = [];
    for (let f = 1; f <= count; f++) {
      const of = oldBySid.get(hubSid[f]) ?? 0;
      if (of <= 0 || of > oCount || oHubSid[of] !== hubSid[f]) continue;
      sf.push(f);
      so.push(of);
    }
    const tailAt: number[] = [];
    const back = new Int32Array(so.length).fill(-1);
    for (let i = 0; i < so.length; i++) {
      let lo = 0;
      let hi = tailAt.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (so[tailAt[mid]] < so[i]) lo = mid + 1;
        else hi = mid;
      }
      if (lo > 0) back[i] = tailAt[lo - 1];
      tailAt[lo] = i;
    }
    const newOf = new Int32Array(oCount + 1);
    for (let i = tailAt.length > 0 ? tailAt[tailAt.length - 1] : -1; i >= 0; i = back[i]) newOf[so[i]] = sf[i];
    // Old edge → new edge (both ends survive), by renumbered ends.
    const eKey = new Map<number, number>();
    for (let e = 0; e < nE; e++) eKey.set(eA[e] * 65536 + eB[e], e);
    const edgeOf = new Int32Array(oEA.length).fill(-1);
    for (let e = 0; e < oEA.length; e++) {
      const a = newOf[oEA[e]];
      const b = newOf[oEB[e]];
      if (a > 0 && b > 0) edgeOf[e] = eKey.get(a < b ? a * 65536 + b : b * 65536 + a) ?? -1;
    }
    const changed = new Uint8Array(oCount + 1);
    for (let of = 1; of <= oCount; of++) {
      const f = newOf[of];
      if (f === 0 || hubP[f] !== oHubP[of]) {
        changed[of] = 1;
        continue;
      }
      const o0 = o.adjStart[of];
      const o1 = o.adjStart[of + 1];
      if (o1 - o0 !== adjStart[f + 1] - adjStart[f]) {
        changed[of] = 1;
        continue;
      }
      for (let x = 0; x < o1 - o0; x++) {
        const oe = o.adjEdge[o0 + x];
        const ne = adjEdge[adjStart[f] + x];
        if (edgeOf[oe] !== ne || oEEkm[oe] !== eEkm[ne] || oEOpen[oe] !== eOpen[ne]) {
          changed[of] = 1;
          break;
        }
      }
    }
    for (let S = 1; S <= oCount; S++) {
      const ek = o.ekm[S];
      const nS = newOf[S];
      if (!ek || nS === 0 || o.epoch[S] !== o.at) continue;
      let ok = true;
      for (let v = 1; v <= oCount && ok; v++) if (ek[v] >= 0 && changed[v]) ok = false;
      if (!ok) continue;
      const pv = o.prev[S]!;
      const hp = o.hops[S]!;
      const ds = o.dest[S]!;
      const nEk = new Float32Array(count + 1).fill(-1);
      const nPv = new Int32Array(count + 1).fill(-1);
      const nHp = new Uint8Array(count + 1);
      const nDs = new Int32Array(CACHE_DEST);
      for (let v = 1; v <= oCount; v++) {
        if (ek[v] < 0) continue;
        const nv = newOf[v];
        nEk[nv] = ek[v];
        nPv[nv] = pv[v] >= 0 ? edgeOf[pv[v]] : -1;
        nHp[nv] = hp[v];
      }
      const nd = o.nDest[S];
      for (let k = 0; k < nd; k++) nDs[k] = newOf[ds[k]];
      rowEkm[nS] = nEk;
      rowPrev[nS] = nPv;
      rowHops[nS] = nHp;
      rowDest[nS] = nDs;
      rowNDest[nS] = nd;
      rowEpoch[nS] = pathEpoch;
    }
  }

  /**
   * An edge a–b opened or closed: only cached rows whose search reached a or b can change (a search that
   * labels neither endpoint never looks at the edge), so only those go stale. Exact, not a heuristic:
   * every kept row equals a fresh search on the new graph.
   */
  function staleRowsAt(a: number, b: number): void {
    if (rowSize !== count) return;
    for (let S = 1; S <= count; S++) {
      const r = rowEkm[S];
      if (r && rowEpoch[S] === pathEpoch && (r[a] >= 0 || r[b] >= 0)) rowEpoch[S] = -1;
    }
  }

  /** Slot 0: open / closed by war or siege, capacity from the merchants, monthly use reset. */
  function refreshEdges(day: number): void {
    let changed = false;
    let warned: number[] | null = null;
    for (let e = 0; e < nE; e++) {
      const a = eA[e];
      const b = eB[e];
      const oa = hubP[a];
      const ob = hubP[b];
      let open = !(oa !== ob && host.atWar(oa, ob));
      if (open && host.besieged && (host.besieged(hubSid[a]) || host.besieged(hubSid[b]))) open = false;
      if ((eOpen[e] === 1) !== open) {
        changed = true;
        eOpen[e] = open ? 1 : 0;
        staleRowsAt(a, b);
        if (!open) {
          const key = oa < ob ? oa * 65536 + ob : ob * 65536 + oa;
          if (!warned) warned = [];
          if (warned.indexOf(key) < 0) {
            warned.push(key);
            events.push({ type: "routeClosed", a: oa, b: ob, day, lon: (fLon[a] + fLon[b]) * 0.5, lat: (fLat[a] + fLat[b]) * 0.5 });
          }
        }
      }
      const ca = merchCap[a];
      const cb = merchCap[b];
      eCap[e] = EDGE_CAP_BASE[eMode[e]] + 0.5 * (ca < cb ? ca : cb);
      eUsed[e] = 0;
    }
    if (changed) teiaVer++;
  }

  function feiraMonth(f: number): void {
    const o = f * G;
    for (let g = 0; g < G; g++) {
      supV[o + g] = impCur[o + g];
      demV[o + g] = expCur[o + g];
      impCur[o + g] = 0;
      expCur[o + g] = 0;
      useS[g] = 0;
      stkS[g] = 0;
    }
    if (seatKind[f] === 0) {
      let pop = 0;
      ensureRefs(f);
      for (let k = memStart[f]; k < memStart[f + 1]; k++) {
        const r = memR[k];
        if (!r || r.feira !== f) continue;
        pop += r.pop;
        for (let g = 0; g < G; g++) {
          supV[o + g] += r.sup[g];
          demV[o + g] += r.dem[g];
          useS[g] += r.cons[g];
          stkS[g] += availK(k, r, g);
        }
      }
      fPop[f] = pop;
    } else {
      if (host.slotOf && host.slotProduced && host.slotUsed)
        for (let k = sidStart[f]; k < sidStart[f + 1]; k++) {
          const slot = host.slotOf(sids[k]);
          if (slot < 0) continue;
          for (let g = 0; g < G; g++) {
            const u = host.slotUsed(slot, g);
            supV[o + g] += host.slotProduced(slot, g);
            demV[o + g] += u;
            useS[g] += u;
          }
        }
      const a = seatArr(f);
      if (a)
        for (let g = 0; g < G; g++) {
          const v = a[seatOff + g];
          stkS[g] = v > 0 ? v : 0;
        }
      const r = memR[memStart[f]];
      fPop[f] = r ? r.pop * popShare[f] : 0;
    }
    for (let g = 0; g < G; g++) {
      let ratio = (demV[o + g] + 1) / (supV[o + g] + 1);
      if (ratio < 1e-3) ratio = 1e-3;
      let mul = pow075(ratio);
      if (mul < PRICE_MIN_MUL) mul = PRICE_MIN_MUL;
      else if (mul > PRICE_MAX_MUL) mul = PRICE_MAX_MUL;
      price[o + g] += PRICE_SMOOTH * (BASE_PRICE[g] * mul - price[o + g]);
    }
    const pf = price.subarray(o, o + G);
    if (seatKind[f] === 0) {
      for (let k = memStart[f]; k < memStart[f + 1]; k++) {
        const r = memR[k];
        if (r && r.feira === f) r.price.set(pf);
      }
    } else if (seatKind[f] === 1) {
      // Only the capital Feira sets the realm price (towns keep using the realm's price).
      const r = memR[memStart[f]];
      if (r && r.feira === f) r.price.set(pf);
    }
    // Variety and the merchants' capacity (GDD §6d).
    let v = 0;
    for (let g = 0; g < G; g++) {
      const min = VARIETY_USE_MONTHS * useS[g];
      if (stkS[g] >= (min > VARIETY_MIN_STOCK ? min : VARIETY_MIN_STOCK)) v++;
    }
    variety[f] = v;
    merchCap[f] = (MERCH_BASE + fPop[f] * MERCH_PER_POP) * varietyMul(v);
  }

  // Per-member store views of the clusters the day's trade touches (resolved once per Feira per day,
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

  /** Per-member exportable amount of the last surplus(e, g) call on a cluster (shipOut reuses it). */
  let surV = new Float64Array(64);
  /** What origin e (the cycle's S: useS is its use) can export of g now. */
  function surplus(e: number, g: number): number {
    if (seatKind[e] !== 0) {
      const a = seatArr(e);
      if (!a) return 0;
      const v = a[seatOff + g] - NET_KEEP_MONTHS * useS[g];
      return v > 0 ? v : 0;
    }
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
  /** Take q of g out of origin e (right after surplus(e, g)); returns what left. */
  function shipOut(e: number, g: number, q: number): number {
    if (seatKind[e] !== 0) {
      const a = seatArr(e);
      if (!a) return 0;
      const i = seatOff + g;
      const v = a[i];
      const t = q < v ? q : v > 0 ? v : 0;
      if (t <= 0) return 0;
      a[i] = v - t;
      return t;
    }
    let left = q;
    const k0 = memStart[e];
    for (let k = k0; k < memStart[e + 1] && left > 1e-6; k++) {
      const r = memR[k];
      if (!r || r.feira !== e) continue;
      const v = surV[k - k0];
      if (v <= 0) continue;
      const t = v < left ? v : left;
      moveK(k, r, g, -t);
      left -= t;
    }
    return q - left;
  }
  /** Deliver q of g into Feira i: a seat's celeiro, or spread over a cluster by population (hub gets the rest). */
  function shipIn(i: number, g: number, q: number): void {
    if (seatKind[i] !== 0) {
      const a = seatArr(i);
      if (!a) {
        host.move(hubP[i], g, q);
        return;
      }
      const x = seatOff + g;
      const v = a[x] + q;
      a[x] = v > 0 ? v : 0;
      return;
    }
    ensureRefs(i);
    let given = 0;
    const tot = fPop[i];
    for (let k = memStart[i]; k < memStart[i + 1]; k++) {
      const r = memR[k];
      if (!r || r.feira !== i || r.id === hubP[i] || tot <= 0) continue;
      const share = (q * r.pop) / tot;
      moveK(k, r, g, share);
      given += share;
    }
    host.move(hubP[i], g, q - given);
  }

  /** Book one organic flow along the traced path (tolls, transit tax, volumes, tariff). */
  function bookFlow(S: number, D: number, g: number, sent: number, slotIdx: number): void {
    const oS = hubP[S];
    const oD = hubP[D];
    const pS = price[S * G + g];
    const value = sent * pS;
    impCur[D * G + g] += sent;
    expCur[S * G + g] += sent;
    origCur[S] += sent;
    destCur[D] += sent;
    for (let i = 0; i < pathLen; i++) {
      const e = pathE[i];
      eUsed[e] += sent;
      eVolCur[e] += sent;
    }
    for (let i = 1; i < pathLen; i++) {
      const X = pathN[i];
      const oX = hubP[X];
      thrCur[X] += sent;
      stats.transitMonth += sent;
      if (oX !== oS && oX !== oD) {
        const t = value * TOLL_PCT;
        if (host.bookToll) host.bookToll(oX, t);
        tollCur[X] += t;
        stats.tollsMonth += t;
      }
      if (host.bookTransitTax && value > 0) {
        host.bookTransitTax(oX, g, value);
        const rate = host.transitTaxRate ? host.transitTaxRate(oX, g) : 0;
        if (rate > 0) {
          tollCur[X] += value * rate;
          stats.tollsMonth += value * rate;
        }
      }
    }
    if (pathLen > 1) stats.multiMonth++;
    if (oD !== oS) {
      const imp = byId.get(oD);
      if (imp && imp.tariff > 0) {
        const t = value * (imp.tariff / 100);
        imp.comCur += t;
        stats.tariffMonth += t;
      }
    }
    stats.flowsMonth++;
    stats.volumeMonth += sent;
    const k = S * P + slotIdx;
    flD[k] = D;
    flG[k] = g;
    flQ[k] = sent;
    flMode[k] = pathLen > 0 ? eMode[pathE[pathLen - 1]] : 0;
    flHops[k] = pathLen;
  }

  /** One origin's monthly cycle (spec §4): prices, variety, then multi-hop picks down the price gaps. */
  function nodeCycle(S: number): void {
    feiraMonth(S);
    const fk = S * P;
    for (let i = 0; i < P; i++) flQ[fk + i] = 0;
    if (nE === 0 || adjStart[S + 1] === adjStart[S]) return;
    // Goods S may sell at all (a seat: above the keep; a cluster: any stock — members are checked per pick).
    let ns = 0;
    const seat = seatKind[S] !== 0;
    for (let g = 0; g < G; g++) if (seat ? stkS[g] - NET_KEEP_MONTHS * useS[g] >= 0.05 : stkS[g] >= 0.05) sellG[ns++] = g;
    if (ns === 0) return;
    ensureRow(S);
    const ekmR = rowEkm[S]!;
    const prevR = rowPrev[S]!;
    const destR = rowDest[S]!;
    const nd0 = rowNDest[S];
    const oS = hubP[S];
    const so = S * G;
    let nd = 0;
    let np = 0;
    const sWar = !host.atWarAny || host.atWarAny(oS);
    // A small far people's Feira (one people under SMALL_FEIRA_POP): its merchants know fewer markets and
    // make fewer trips a month (spec §4; keeps the cost of a Feira per settled people in budget).
    const small = seatKind[S] === 0 && fPop[S] < SMALL_FEIRA_POP && memStart[S + 1] - memStart[S] <= 1;
    const maxDest = small ? SMALL_MAX_DEST : MAX_DEST;
    const maxPicks = small ? SMALL_PICKS : P;
    for (let i = 0; i < nd0 && nd < maxDest; i++) {
      const D = destR[i];
      const oD = hubP[D];
      if (oD !== oS && sWar && host.atWar(oS, oD)) continue;
      if (!tracePath(prevR, S, D)) continue;
      let nf = 0;
      for (let j = 1; j < pathLen; j++) {
        const o = hubP[pathN[j]];
        if (o !== oS && o !== oD) nf++;
      }
      cD[nd] = D;
      cOk[nd] = pathWarOk(oS, oD) ? 1 : 0;
      const imp = oD !== oS ? byId.get(oD) : undefined;
      const fr = 0.1 + ekmR[D] / 3000 + TOLL_PCT * nf + (imp ? imp.tariff / 100 : 0);
      const dO = D * G;
      const go = nd * ns;
      for (let x = 0; x < ns; x++) {
        const g = sellG[x];
        const pS = price[so + g];
        const gap = pS > 0 ? (price[dO + g] - pS * (1 + fr)) / pS : 0;
        gapM[go + x] = gap;
        if (gapM[go + x] > 0) gapPos[np++] = go + x;
      }
      nd++;
    }
    if (nd === 0 || np === 0) return;
    let capLeft = merchCap[S];
    let picks = 0;
    let altDone = false;
    for (let it = 0; it < maxPicks * 3 && picks < maxPicks && capLeft > 0.05; it++) {
      let bi = -1;
      let bv = 0;
      for (let k = 0; k < np; k++) {
        const x = gapPos[k];
        if (gapM[x] > bv) {
          bv = gapM[x];
          bi = x;
        }
      }
      if (bi < 0) break;
      gapM[bi] = 0;
      const d = (bi / ns) | 0;
      const g = sellG[bi - d * ns];
      let q = capLeft * (bv < 0.6 ? bv / 0.6 : 1) * NET_SHARE;
      if (q < 0.05) break;
      const s = surplus(S, g);
      if (s < 0.05) {
        const col = bi - d * ns;
        for (let dd = 0; dd < nd; dd++) gapM[dd * ns + col] = 0;
        continue;
      }
      if (q > s) q = s;
      const D = cD[d];
      const oD = hubP[D];
      let usable = false;
      let slack = 0;
      if (cOk[d] && tracePath(prevR, S, D)) {
        usable = true;
        slack = pathSlack();
      }
      if (!usable || (slack < 0.5 * q && slackBusy)) {
        // Congestion or war on the cached path: one temporary search per cycle (not cached).
        if (!altDone) {
          altDone = true;
          computeAlt(S);
        }
        if (tmpEkm[D] >= 0 && tracePath(tmpPrev, S, D) && pathWarOk(oS, oD)) {
          const s2 = pathSlack();
          if (!usable || s2 > slack) {
            usable = true;
            slack = s2;
          } else tracePath(prevR, S, D);
        } else if (usable) tracePath(prevR, S, D);
      }
      if (!usable) {
        for (let x = 0; x < ns; x++) gapM[d * ns + x] = 0;
        continue;
      }
      if (q > slack) q = slack;
      if (q < 0.05) continue;
      const sent = shipOut(S, g, q);
      if (sent <= 0) continue;
      shipIn(D, g, sent);
      bookFlow(S, D, g, sent, picks);
      picks++;
      capLeft -= sent;
    }
  }

  let accFlows = 0;
  let accVol = 0;
  let accTar = 0;
  let accMulti = 0;
  let accTransit = 0;
  let accTolls = 0;
  let accHubs = 0;

  function closeMonth(day: number): void {
    for (let f = 1; f <= count; f++) {
      thrLast[f] = thrCur[f];
      origLast[f] = origCur[f];
      destLast[f] = destCur[f];
      tollLast[f] = tollCur[f];
      thrCur[f] = 0;
      origCur[f] = 0;
      destCur[f] = 0;
      tollCur[f] = 0;
      hubScore[f] = thrLast[f] + 0.5 * (origLast[f] + destLast[f]);
    }
    let closed = 0;
    for (let e = 0; e < nE; e++) {
      eVolLast[e] = eVolCur[e];
      eVolCur[e] = 0;
      if (!eOpen[e]) closed++;
    }
    assignHubTiers(count, hubScore, thrLast, hubTier, hubOrder);
    let hubs = 0;
    for (let f = 1; f <= count; f++) {
      const t = hubTier[f];
      if (t > 0) hubs++;
      if (t > hubMax[f]) {
        hubMax[f] = t;
        events.push({ type: "feiraHub", polityId: hubP[f], feira: f, hubTier: t as 1 | 2, day, lon: fLon[f], lat: fLat[f] });
      }
    }
    accFlows = stats.flowsMonth;
    accVol = stats.volumeMonth;
    accTar = stats.tariffMonth;
    accMulti = stats.multiMonth;
    accTransit = stats.transitMonth;
    accTolls = stats.tollsMonth;
    accHubs = hubs;
    stats.flowsMonth = 0;
    stats.volumeMonth = 0;
    stats.tariffMonth = 0;
    stats.multiMonth = 0;
    stats.transitMonth = 0;
    stats.tollsMonth = 0;
    stats.routes = nE;
    stats.blocked = closed;
    teiaVer++;
  }

  /** Member index of realm p in cluster f, −1 = not a member. */
  function memberIdx(f: number, p: PolityId): number {
    for (let k = memStart[f]; k < memStart[f + 1]; k++) if (mem[k] === p) return k;
    return -1;
  }
  const useTmp = new Float64Array(G);
  const valid = (f: number) => f > 0 && f <= count;

  /** pathKm / pathNodes core: traces a → b into pathE / pathN; false when there is no usable path. */
  function tracePublic(a: number, b: number): boolean {
    if (!valid(a) || !valid(b)) return false;
    if (a === b) {
      pathLen = 0;
      pathN[0] = a;
      return true;
    }
    ensureRow(a);
    const ek = rowEkm[a]!;
    if (ek[b] < 0) return false;
    if (!tracePath(rowPrev[a]!, a, b)) return false;
    return pathWarOk(hubP[a], hubP[b]);
  }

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
      // A new people or one whose capital just became a Vila (split, revolt, colony) gets its Feira within half a
      // year (this check every 6th cycle + the yearly rebuild), not only at year end. Rebuilds re-search every
      // path, so they are not run monthly. Stateless (derived from the realms): a resumed run takes the same path.
      if (slot === 0 && !dirty && ((day / ECON_CYCLE_DAYS) | 0) % ORPHAN_CYCLES === 0 && hasOrphanPeople()) dirty = true;
      if (dirty && slot === 0) rebuild();
      if (count === 0) return;
      if (rowSize !== count) deriveMaps();
      // Store views resolve lazily (first read of a cluster) and stay valid for the whole day.
      refStamp++;
      if (slot === 0) refreshEdges(day);
      for (let f = 1 + ((slot + ECON_CYCLE_DAYS - 1) % ECON_CYCLE_DAYS); f <= count; f += ECON_CYCLE_DAYS) nodeCycle(f);
      if (slot === ECON_CYCLE_DAYS - 1) closeMonth(day);
    },
    /** Last full month: flows, volume (units), tariffs; M5 Teia: nodes, edges, closed, multi-hop flows, transit units, tolls, hubs. */
    lastMonth: () => ({
      flows: accFlows,
      volume: accVol,
      tariffs: accTar,
      routes: nE,
      blocked: stats.blocked,
      nodes: count,
      edges: nE,
      closed: stats.blocked,
      multiHop: accMulti,
      transit: accTransit,
      tolls: accTolls,
      hubs: accHubs,
    }),
    feiraOfRealm: (r: NetRealm) => r.feira,
    hubOf: (f: number) => hubP[f],
    color: (f: number) => FEIRA_PALETTE[fnvWord(FNV_OFFSET, hubSid[f] >>> 0) % FEIRA_PALETTE.length],
    view(f: number): FeiraView | null {
      if (!valid(f)) return null;
      const o = f * G;
      const stock = new Float32Array(G);
      const sur = new Float32Array(G);
      nodeUseInto(f, useTmp);
      if (seatKind[f] === 0) {
        for (let k = memStart[f]; k < memStart[f + 1]; k++) {
          const r = memR[k];
          if (!r || r.feira !== f) continue;
          for (let g = 0; g < G; g++) {
            const v = host.available(r.id, g);
            stock[g] += v > 0 ? v : 0;
            const s = v - NET_KEEP_MONTHS * r.cons[g];
            if (s > 0) sur[g] += s;
          }
        }
      } else {
        const a = seatArr(f);
        if (a)
          for (let g = 0; g < G; g++) {
            const v = a[seatOff + g];
            stock[g] = v > 0 ? v : 0;
            const s = v - NET_KEEP_MONTHS * useTmp[g];
            sur[g] = s > 0 ? s : 0;
          }
      }
      const links: number[] = [];
      if (rowSize === count)
        for (let x = adjStart[f]; x < adjStart[f + 1]; x++) {
          const e = adjEdge[x];
          if (eOpen[e]) links.push(eA[e] === f ? eB[e] : eA[e]);
        }
      const polities: number[] = [];
      for (let k = memStart[f]; k < memStart[f + 1]; k++) polities.push(mem[k]);
      return {
        id: f,
        name: names[f],
        hubSettlementId: hubSid[f],
        lon: fLon[f],
        lat: fLat[f],
        polityId: hubP[f],
        members: seatKind[f] === 0 ? memStart[f + 1] - memStart[f] : sidStart[f + 1] - sidStart[f],
        color: FEIRA_PALETTE[fnvWord(FNV_OFFSET, hubSid[f] >>> 0) % FEIRA_PALETTE.length],
        price: price.slice(o, o + G),
        supply: supV.slice(o, o + G),
        demand: demV.slice(o, o + G),
        seat: SEAT_NAME[seatKind[f]] ?? "regiao",
        memberPolities: polities,
        stock,
        surplus: sur,
        throughput: thrLast[f],
        originVol: origLast[f],
        destVol: destLast[f],
        tollIncome: tollLast[f],
        links,
        hubTier: (hubTier[f] > 2 ? 2 : hubTier[f]) as 0 | 1 | 2,
        variety: variety[f],
        merchantCap: merchCap[f],
      };
    },
    // ---- M5 Teia contract (docs/M5-TEIA-SPEC.md §2.5) ----
    /** Bumped whenever nodes, edges, open flags or monthly volumes change (view cache key). */
    webVersion(): number {
      return teiaVer;
    },
    /** The realm's own Feiras (owner = p), capital Feira first. */
    feirasOfRealm(p: PolityId, out: number[]): number[] {
      out.length = 0;
      if (rowSize !== count) deriveMaps();
      const l = ownNodes.get(p);
      if (l) for (const f of l) out.push(f);
      return out;
    },
    /** The Feira a realm trades in (member; cluster Feiras of far realms included), 0 = none. */
    feiraOfPolity(p: PolityId): number {
      return byId.get(p)?.feira ?? 0;
    },
    /** Feira whose seat (hub) is this settlement, 0 = none. */
    nodeBySeat(sid: SettlementId): number {
      if (rowSize !== count) deriveMaps();
      const f = seatNode.get(sid);
      if (f) return f;
      for (let x = 1; x <= count; x++) if (hubSid[x] === sid) return x;
      return 0;
    },
    /** Feira a town belongs to (its nearest own seat for full-detail realms), 0 = unknown (use the realm's capital Feira). */
    nodeOfSettlement(sid: SettlementId): number {
      if (rowSize !== count) deriveMaps();
      return nodeOfSid.get(sid) ?? 0;
    },
    seatOf: (f: number) => (valid(f) ? hubSid[f] : -1),
    /** Realm that owns (collects the tolls of) Feira f. */
    ownerOf: (f: number) => (valid(f) ? hubP[f] : 0),
    nameOf: (f: number) => (valid(f) ? names[f] : ""),
    lonOf: (f: number) => (valid(f) ? fLon[f] : 0),
    latOf: (f: number) => (valid(f) ? fLat[f] : 0),
    /** Effective web km (freight.ts) of the cheapest open path a → b; 0 when a === b; −1 = no path (or war on it). */
    pathKm(a: number, b: number): number {
      if (!tracePublic(a, b)) return -1;
      return a === b ? 0 : rowEkm[a]![b];
    },
    /** Feira ids of that path, origin first ([] = none). */
    pathNodes(a: number, b: number, out: number[]): number[] {
      out.length = 0;
      if (!tracePublic(a, b)) return out;
      for (let i = 0; i <= pathLen; i++) out.push(pathN[i]);
      return out;
    },
    /** What realm p's store in Feira f can give of good g above `keepMonths` of its use. */
    nodeSurplus(f: number, p: PolityId, g: number, keepMonths: number): number {
      if (valid(f) && seatKind[f] !== 0) {
        if (hubP[f] !== p) return 0;
        const a = seatArr(f);
        if (!a) return 0;
        nodeUseInto(f, useTmp);
        const v = a[seatOff + g] - keepMonths * useTmp[g];
        return v > 0 ? v : 0;
      }
      if (valid(f) && memberIdx(f, p) < 0) return 0;
      const r = byId.get(p);
      const v = host.available(p, g) - keepMonths * (r ? r.cons[g] : 0);
      return v > 0 ? v : 0;
    },
    /** Take up to qty of g from realm p's store in Feira f; returns what was taken. */
    nodeTake(f: number, p: PolityId, g: number, qty: number): number {
      if (!(qty > 0)) return 0;
      if (valid(f) && seatKind[f] !== 0) {
        if (hubP[f] !== p) return 0;
        const a = seatArr(f);
        if (!a) return 0;
        const i = seatOff + g;
        const v = a[i];
        const q = qty < v ? qty : v > 0 ? v : 0;
        if (q > 0) {
          a[i] = v - q;
          expCur[f * G + g] += q;
        }
        return q;
      }
      const have = host.available(p, g);
      const q = qty < have ? qty : have > 0 ? have : 0;
      if (q > 0) {
        host.move(p, g, -q);
        if (valid(f)) expCur[f * G + g] += q;
      }
      return q;
    },
    /** Put qty of g into realm p's store in Feira f (+ the Feira's supply accounting). */
    nodeGive(f: number, p: PolityId, g: number, qty: number): void {
      if (!(qty > 0)) return;
      if (valid(f) && seatKind[f] !== 0 && hubP[f] === p) {
        const a = seatArr(f);
        if (a) {
          const i = seatOff + g;
          const v = a[i] + qty;
          a[i] = v > 0 ? v : 0;
        } else host.move(p, g, qty);
      } else host.move(p, g, qty);
      if (valid(f)) impCur[f * G + g] += qty;
    },
    /** A Rota da Coroa moved qty along a → b: edges' volume and used capacity, transit of the middle Feiras (no toll). */
    noteRouteFlow(a: number, b: number, qty: number): void {
      if (!(qty > 0) || a === b || !tracePublic(a, b)) return;
      for (let i = 0; i < pathLen; i++) {
        const e = pathE[i];
        eUsed[e] += qty;
        eVolCur[e] += qty;
      }
      for (let i = 1; i < pathLen; i++) {
        thrCur[pathN[i]] += qty;
        stats.transitMonth += qty;
      }
      origCur[a] += qty;
      destCur[b] += qty;
    },
    /** The web for the map mode Teia / UI previews, or null when unchanged for this viewer. */
    teiaView(viewer: PolityId, force = false): TeiaView | null {
      if (!force && teiaVer === sentVer && viewer === sentViewer) return null;
      if (count > 0 && rowSize !== count) deriveMaps();
      sentVer = teiaVer;
      sentViewer = viewer;
      const nodes: TeiaNodeView[] = [];
      for (let f = 1; f <= count; f++) {
        const polities: number[] = [];
        for (let k = memStart[f]; k < memStart[f + 1]; k++) polities.push(mem[k]);
        nodes.push({
          id: f,
          seatSettlementId: hubSid[f],
          name: names[f],
          lon: fLon[f],
          lat: fLat[f],
          polityId: hubP[f],
          color: FEIRA_PALETTE[fnvWord(FNV_OFFSET, hubSid[f] >>> 0) % FEIRA_PALETTE.length],
          seat: SEAT_NAME[seatKind[f]] ?? "regiao",
          hubTier: (hubTier[f] > 2 ? 2 : hubTier[f]) as 0 | 1 | 2,
          throughput: thrLast[f],
          volume: thrLast[f] + origLast[f] + destLast[f],
          tollIncome: tollLast[f],
          memberPolities: polities,
        });
      }
      const edges: TeiaEdgeView[] = [];
      for (let e = 0; e < nE; e++)
        edges.push({ a: eA[e], b: eB[e], mode: MODE_NAME[eMode[e]] ?? "terra", km: eKm[e], cap: eCap[e], volume: eVolLast[e], open: eOpen[e] === 1 });
      const ownIds = api.feirasOfRealm(viewer, []);
      const ownKm = new Float32Array(ownIds.length * count);
      for (let i = 0; i < ownIds.length; i++)
        for (let j = 1; j <= count; j++) ownKm[i * count + (j - 1)] = api.pathKm(ownIds[i], j);
      return { version: teiaVer, nodes, edges, ownIds, ownKm };
    },
    /** Feiras joined by an edge to `f`. */
    neighbours(f: number, out: number[]): number[] {
      out.length = 0;
      if (!valid(f)) return out;
      if (rowSize !== count) deriveMaps();
      for (let x = adjStart[f]; x < adjStart[f + 1]; x++) {
        const e = adjEdge[x];
        out.push(eA[e] === f ? eB[e] : eA[e]);
      }
      return out;
    },
    /** Organic flows of the last cycles, origin → destination, strongest first, then closed edges (≤ 200). */
    flows(): TradeFlowView[] {
      const idx: number[] = [];
      for (let k = P; k < (count + 1) * P; k++) if (flQ[k] > 0) idx.push(k);
      idx.sort((x, y) => flQ[y] - flQ[x] || x - y);
      const out: TradeFlowView[] = [];
      for (let j = 0; j < idx.length && out.length < NET_MAX_VIEWS; j++) {
        const k = idx[j];
        const S = (k / P) | 0;
        const D = flD[k];
        if (!valid(D)) continue;
        out.push({ fromLon: fLon[S], fromLat: fLat[S], toLon: fLon[D], toLat: fLat[D], good: flG[k], qty: flQ[k], kind: MODE_NAME[flMode[k]] ?? "terra", blocked: false });
      }
      for (let e = 0; e < nE && out.length < NET_MAX_VIEWS; e++)
        if (!eOpen[e]) out.push({ fromLon: fLon[eA[e]], fromLat: fLat[eA[e]], toLon: fLon[eB[e]], toLat: fLat[eB[e]], good: 0, qty: 0, kind: MODE_NAME[eMode[e]] ?? "terra", blocked: true });
      return out;
    },
    save(w: StateWriter): void {
      // Legacy layout (M4): nodes, members, prices; the legacy route block is written empty.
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
      w.i32(0);
      for (const a of [new Int32Array(0), new Int32Array(0), new Float32Array(0), new Int32Array(0), new Float32Array(0), new Int32Array(0), new Uint8Array(0), new Uint8Array(0)]) w.array(a);
      w.i32(accFlows);
      w.f64(accVol);
      w.f64(accTar);
      w.f64(stats.volumeMonth);
      w.f64(stats.tariffMonth);
      w.i32(stats.blocked);
      // M5 Teia tail (saveTail.ts): magic, layout version (2; same layout as 1), then the web.
      w.i32(TEIA_TAIL_MAGIC);
      // v2: every settled people owns a Feira (v1 clustered far realms: rebuilt on the next slot 0).
      w.u8(2);
      w.array(seatKind);
      w.array(storeSlot);
      w.array(popShare);
      w.array(sidStart);
      w.i32(sids.length);
      w.array(sids);
      for (const a of [thrCur, thrLast, origCur, origLast, destCur, destLast, tollCur, tollLast]) w.array(a);
      w.array(hubTier);
      w.array(hubMax);
      w.array(variety);
      w.array(merchCap);
      w.array(flD);
      w.array(flG);
      w.array(flQ);
      w.array(flMode);
      w.array(flHops);
      w.i32(nE);
      for (const a of [eA, eB, eKm, eEkm, eMode, eCap, eOpen, eUsed, eVolCur, eVolLast]) w.array(a);
      w.i32(stats.flowsMonth);
      w.i32(stats.multiMonth);
      w.f64(stats.transitMonth);
      w.f64(stats.tollsMonth);
      w.i32(accMulti);
      w.f64(accTransit);
      w.f64(accTolls);
      w.i32(accHubs);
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
      // Legacy M4 route block: read and dropped (the web replaces it).
      const nRoutes = r.i32();
      for (const a of [new Int32Array(nRoutes), new Int32Array(nRoutes), new Float32Array(nRoutes), new Int32Array(nRoutes), new Float32Array(nRoutes), new Int32Array(nRoutes), new Uint8Array(nRoutes), new Uint8Array(nRoutes)]) r.arrayInto(a);
      accFlows = r.i32();
      accVol = r.f64();
      accTar = r.f64();
      stats.volumeMonth = r.f64();
      stats.tariffMonth = r.f64();
      stats.blocked = r.i32();
      allocNodes(count);
      sidStart = new Int32Array(count + 2);
      sids = new Int32Array(0);
      allocEdges(0);
      stats.flowsMonth = 0;
      stats.multiMonth = 0;
      stats.transitMonth = 0;
      stats.tollsMonth = 0;
      accMulti = 0;
      accTransit = 0;
      accTolls = 0;
      accHubs = 0;
      // M5 Teia tail: absent (pre-Teia save), v0 (skeleton) or v1 (far realms clustered) → rebuild on the next slot 0.
      let tail = false;
      let tailVer = 0;
      if (readerRemaining(r) > 0) {
        if (r.i32() !== TEIA_TAIL_MAGIC) throw new Error("economy: bad Teia tail");
        const ver = r.u8();
        tailVer = ver;
        if (ver >= 1) {
          tail = true;
          r.arrayInto(seatKind);
          r.arrayInto(storeSlot);
          r.arrayInto(popShare);
          r.arrayInto(sidStart);
          sids = new Int32Array(r.i32());
          r.arrayInto(sids);
          for (const a of [thrCur, thrLast, origCur, origLast, destCur, destLast, tollCur, tollLast]) r.arrayInto(a);
          r.arrayInto(hubTier);
          r.arrayInto(hubMax);
          r.arrayInto(variety);
          r.arrayInto(merchCap);
          r.arrayInto(flD);
          r.arrayInto(flG);
          r.arrayInto(flQ);
          r.arrayInto(flMode);
          r.arrayInto(flHops);
          allocEdges(r.i32());
          for (const a of [eA, eB, eKm, eEkm, eMode, eCap, eOpen, eUsed, eVolCur, eVolLast]) r.arrayInto(a);
          stats.flowsMonth = r.i32();
          stats.multiMonth = r.i32();
          stats.transitMonth = r.f64();
          stats.tollsMonth = r.f64();
          accMulti = r.i32();
          accTransit = r.f64();
          accTolls = r.f64();
          accHubs = r.i32();
        }
      }
      if (!tail || tailVer < 2) dirty = true;
      stats.routes = nE;
      // Realm → Feira links are derived from the member lists; graph lookups from the edges.
      relink(realms);
      deriveMaps();
    },
    checksum(h: number): number {
      h = fnvWord(h, count);
      h = fnvWord(h, nE);
      for (let f = 1; f <= count; f++) {
        let s = 0;
        for (let g = 0; g < G; g++) s += price[f * G + g] * (g + 1);
        h = fnvWord(h, Math.round(s * 64) >>> 0);
        h = fnvWord(h, hubP[f] >>> 0);
        h = fnvWord(h, Math.round((thrCur[f] + thrLast[f]) * 16) >>> 0);
      }
      for (let e = 0; e < nE; e++) h = fnvWord(h, (Math.round((eVolCur[e] + eVolLast[e]) * 16) + eOpen[e] * 7919) >>> 0);
      return h >>> 0;
    },
  };
  return api;
}
export type FeiraNet = ReturnType<typeof createFeiraNet>;
