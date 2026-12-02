/**
 * Ideas as fronts (GDD §6, §8; M3 "Profundidade"). Owned by sim-ideas.
 *
 * 24 Ideas (catalog.ts) are invented where the conditions exist (stage, latitude, prerequisites,
 * Lume for the schools) and spread settlement by settlement along contact (nearby places, faster
 * inside a realm, farther with Vela / Moeda / Estradas). Each realm leans between the Escolas
 * (magic, fed by Lume) and the Engenho (no Lume); where the Engenho wins, the heretic cult of the
 * Mãos Nuas carries it twice as fast. A realm ADOPTS an Idea once a third of its settlements hold it
 * and then gets its small effect (growth, loyalty applied here; quality / Lume / march exported).
 *
 * Deterministic (§2.13): once a year (month 6, see `monthly`), iteration by ascending settlement id, every roll from a
 * stateless stream derived from the world seed + year (nothing to save but the state below).
 */
import { createRng, mixSeed } from "../../core/names";
import { DAYS_PER_YEAR, START_YEAR_AS } from "../../core/types";
import { readJson, writeJson } from "../save/codec";
import { fnvWord } from "../world/math";
import type { PolityId, PolityStage, SettlementId, StateCodec, StateReader, StateWriter } from "../types";
import { IDEAS, IDEA_COUNT, KIND_MASK, NEEDS_MASK, type IdeaEffect } from "./catalog";

export * from "./catalog";

/** Narrow view of a live settlement (society/model Settlement satisfies it). */
export interface IdeaSettlement {
  readonly id: number;
  readonly cell: number;
  readonly lon: number;
  readonly lat: number;
  readonly pop: number;
  readonly cap: number;
  readonly polity: number;
}

export interface IdeasDeps {
  seed: number;
  forEachSettlement(fn: (s: IdeaSettlement) => void): void;
  stageOf(polity: PolityId): PolityStage | null;
  lume(polity: PolityId): number;
  addLoyalty(id: SettlementId, delta: number): void;
  addPop(id: SettlementId, delta: number): void;
}

export type IdeaEvent =
  | { type: "invented"; idea: number; polityId: PolityId; settlementId: SettlementId; lon: number; lat: number; day: number; first: boolean }
  | { type: "adopted"; idea: number; polityId: PolityId; day: number };

/** Snapshot for the HUD / map mode (`SimSnapshot.ideas`). */
export interface IdeasSnapshot {
  /** Viewer realm (null in spectator mode). */
  realm: {
    /** Bit i = Idea i adopted. */
    adopted: number;
    /** Bit i = Idea i held by at least one of its settlements. */
    held: number;
    /** −1 (Engenho) … +1 (Escolas). */
    lean: number;
    /** Settlements of the realm where the Mãos Nuas preach. */
    maosNuas: number;
    legado: number;
    effects: IdeaEffect;
  } | null;
  /** Year the fronts below were computed (they change once a year; null = unchanged since last snapshot). */
  frontsYearAS: number;
  /** Flat [lon, lat, idea, ageYears, …]: settlements that took an Idea in the last 3 years (the glowing fronts). */
  fronts: number[] | null;
  /** Flat [polity, adoptedMask, lean×100, …] for every realm (map mode tint), same cadence as fronts. */
  realms: number[] | null;
  /** First inventor polity per Idea (0 = not yet invented), catalog order. */
  firstBy: number[];
}

export interface IdeasApi {
  /**
   * Called once a year (doy 0). Perf (M3): a no-op now; the year's step runs in `monthly` at month
   * slot 6 (doy 183) so it stays off the year boundary. Kept so the fixed call order is unchanged.
   */
  yearly(day: number): void;
  /** Call at each month start (after the society's monthly step): runs the year's step in month 6. */
  monthly(day: number): void;
  /** The year's full step right now (tests / tools); guarded to once per year. */
  step(day: number): void;
  adopted(polity: PolityId): number;
  /** Summed effect of the realm's adopted Ideas (sim-war: quality / march; economy: lume). */
  effects(polity: PolityId): IdeaEffect;
  /** −1 Engenho … +1 Escolas. */
  lean(polity: PolityId): number;
  /** Legado from Ideas invented first (+300 each, GDD §6). */
  legado(polity: PolityId): number;
  drainEvents(): IdeaEvent[];
  snapshot(viewer: PolityId): IdeasSnapshot;
  checksum(h: number): number;
  codec: StateCodec;
}

interface IdeasState {
  /** [settlementId, mask] ascending by id. */
  masks: [number, number][];
  /** [polity, lean] ascending. */
  lean: [number, number][];
  /** [polity, adoptedMask] ascending. */
  adopted: [number, number][];
  inventions: number[];
  firstBy: number[];
  legado: [number, number][];
  /** Flat [lon, lat, idea, yearIndex]. */
  fronts: number[];
  lastYear: number;
}

const MAX_ORIGINS = 3;
const FRONT_YEARS = 3;
const MAX_FRONTS = 3000;
const BUCKET_DEG = 3;
const BW = 360 / BUCKET_DEG;
const BH = 180 / BUCKET_DEG;
const CONTACT_KM = 420;
const BASE_SPREAD = 0.2;
const LEGADO_FIRST = 300;
const KM_PER_DEG = 111.2;

const popcount = (x: number) => {
  x = x - ((x >>> 1) & 0x55555555);
  x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
  return (((x + (x >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
};
const q3 = (x: number) => Math.round(x * 1000) / 1000;
const STAGE_IDX: Record<PolityStage, number> = { band: 0, tribe: 1, chiefdom: 2, kingdom: 3, empire: 4 };

function emptyState(): IdeasState {
  return {
    masks: [],
    lean: [],
    adopted: [],
    inventions: new Array(IDEA_COUNT).fill(0),
    firstBy: new Array(IDEA_COUNT).fill(0),
    legado: [],
    fronts: [],
    lastYear: -1,
  };
}

const effectCache = new Map<number, IdeaEffect>();
/** Effects of a mask (pure; memoised per mask: callers treat the result as read-only). */
function sumEffects(mask: number): IdeaEffect {
  let c = effectCache.get(mask);
  if (!c) effectCache.set(mask, (c = computeEffects(mask)));
  return c;
}
function computeEffects(mask: number): IdeaEffect {
  const e: Required<IdeaEffect> = { growth: 0, quality: 0, loyalty: 0, lume: 0, march: 0, reach: 0 };
  if (!mask) return e;
  for (const d of IDEAS) {
    if (!(mask & (1 << d.index))) continue;
    const f = d.effect;
    e.growth += f.growth ?? 0;
    e.quality += f.quality ?? 0;
    e.loyalty += f.loyalty ?? 0;
    e.lume += f.lume ?? 0;
    e.march += f.march ?? 0;
    e.reach += f.reach ?? 0;
  }
  for (const k of Object.keys(e) as (keyof IdeaEffect)[]) e[k] = q3(e[k]!);
  return e;
}

export function createIdeas(deps: IdeasDeps): IdeasApi {
  let s = emptyState();
  let events: IdeaEvent[] = [];
  // Derived caches (rebuilt from state; never saved).
  let maskMap = new Map<number, number>();
  let leanMap = new Map<number, number>();
  let adoptedMap = new Map<number, number>();
  let legadoMap = new Map<number, number>();
  let cultCount = new Map<number, number>();
  let heldMap = new Map<number, number>();
  let sentYear = -2;

  const rebuild = () => {
    maskMap = new Map(s.masks);
    leanMap = new Map(s.lean);
    adoptedMap = new Map(s.adopted);
    legadoMap = new Map(s.legado);
  };
  const sortedPairs = (m: Map<number, number>): [number, number][] => [...m.entries()].sort((a, b) => a[0] - b[0]);

  function yearly(day: number): void {
    const year = Math.floor(day / DAYS_PER_YEAR);
    if (year === s.lastYear) return;
    s.lastYear = year;
    const yearAS = START_YEAR_AS - year;

    // ---- 1. live settlements (ascending id) ----
    const list: IdeaSettlement[] = [];
    deps.forEachSettlement((x) => list.push(x));
    list.sort((a, b) => a.id - b.id);
    const n = list.length;
    const masks = new Int32Array(n);
    const stage = new Int8Array(n);
    const stageCache = new Map<number, number>();
    const lumeCache = new Map<number, number>();
    for (let i = 0; i < n; i++) {
      const x = list[i];
      masks[i] = maskMap.get(x.id) ?? 0;
      let st = stageCache.get(x.polity);
      if (st === undefined) {
        const ps = deps.stageOf(x.polity);
        st = ps ? STAGE_IDX[ps] : 0;
        stageCache.set(x.polity, st);
        lumeCache.set(x.polity, deps.lume(x.polity));
      }
      stage[i] = st;
    }

    // ---- 2. lean of each realm: Escolas vs Engenho held + its Lume stock ----
    const esc = new Map<number, number>();
    const eng = new Map<number, number>();
    for (let i = 0; i < n; i++) {
      const p = list[i].polity;
      esc.set(p, (esc.get(p) ?? 0) + popcount(masks[i] & KIND_MASK.escola));
      eng.set(p, (eng.get(p) ?? 0) + popcount(masks[i] & KIND_MASK.engenho));
    }
    const newLean = new Map<number, number>();
    for (const p of [...stageCache.keys()].sort((a, b) => a - b)) {
      const e1 = esc.get(p) ?? 0;
      const e2 = eng.get(p) ?? 0;
      const lumeStock = lumeCache.get(p) ?? 0;
      const target = Math.max(-1, Math.min(1, (e1 - e2) / (e1 + e2 + 2) + (lumeStock > 20 ? 0.25 : -0.15)));
      const prev = leanMap.get(p) ?? 0;
      newLean.set(p, q3(prev + (target - prev) * 0.25));
    }
    leanMap = newLean;
    const leanOf = (p: number) => leanMap.get(p) ?? 0;

    const fresh: number[] = [];
    const markFront = (i: number, idea: number) => {
      fresh.push(list[i].lon, list[i].lat, idea, year);
    };

    // ---- 3. invention where the conditions exist ----
    let weights: Float64Array | null = null; // one buffer reused by every Idea rolled this year
    for (const d of IDEAS) {
      if (s.inventions[d.index] >= MAX_ORIGINS || yearAS > d.fromYearAS) continue;
      const rng = createRng(mixSeed(deps.seed, "ideas", "inv", d.index, year));
      if (rng.next() >= d.rate) continue;
      const bit = 1 << d.index;
      const need = NEEDS_MASK[d.index];
      let total = 0;
      if (!weights) weights = new Float64Array(n);
      else weights.fill(0);
      for (let i = 0; i < n; i++) {
        const x = list[i];
        if (masks[i] & bit || (masks[i] & need) !== need || stage[i] < d.minStage) continue;
        const al = Math.abs(x.lat);
        if (al < d.latMin || al > d.latMax) continue;
        if (d.kind === "escola" && (lumeCache.get(x.polity) ?? 0) <= 0) continue;
        if (d.kind === "engenho" && leanOf(x.polity) > 0.3) continue;
        const w = Math.sqrt(Math.max(1, x.pop));
        weights[i] = w;
        total += w;
      }
      if (total <= 0) continue;
      let pick = rng.next() * total;
      let at = -1;
      for (let i = 0; i < n; i++) {
        if (!weights[i]) continue;
        pick -= weights[i];
        if (pick <= 0) {
          at = i;
          break;
        }
      }
      if (at < 0) continue;
      masks[at] |= bit;
      const first = s.inventions[d.index] === 0;
      s.inventions[d.index]++;
      const x = list[at];
      if (first) {
        s.firstBy[d.index] = x.polity;
        legadoMap.set(x.polity, (legadoMap.get(x.polity) ?? 0) + LEGADO_FIRST);
      }
      markFront(at, d.index);
      events.push({ type: "invented", idea: d.index, polityId: x.polity, settlementId: x.id, lon: x.lon, lat: x.lat, day, first });
    }

    // ---- 4. diffusion along contact ----
    const buckets = new Map<number, number[]>();
    const bucketOf = (lon: number, lat: number) => {
      const bx = Math.min(BW - 1, Math.max(0, Math.floor((lon + 180) / BUCKET_DEG)));
      const by = Math.min(BH - 1, Math.max(0, Math.floor((lat + 90) / BUCKET_DEG)));
      return by * BW + bx;
    };
    for (let i = 0; i < n; i++) {
      const b = bucketOf(list[i].lon, list[i].lat);
      let arr = buckets.get(b);
      if (!arr) buckets.set(b, (arr = []));
      arr.push(i);
    }
    const adoptedPrev = adoptedMap;
    const reachOf = new Map<number, number>();
    const reach = (p: number) => {
      let r = reachOf.get(p);
      if (r === undefined) reachOf.set(p, (r = sumEffects(adoptedPrev.get(p) ?? 0).reach ?? 0));
      return r;
    };
    const gain = new Int32Array(n);
    const near9Cache = new Map<number, { lists: number[][]; total: number }>();
    const rng = createRng(mixSeed(deps.seed, "ideas", "spread", year));
    const cults = new Map<number, number>();
    for (let i = 0; i < n; i++) {
      const src = masks[i];
      const x = list[i];
      const cult = popcount(src & KIND_MASK.engenho) >= 2 && leanOf(x.polity) < 0;
      if (cult) cults.set(x.polity, (cults.get(x.polity) ?? 0) + 1);
      if (!src) continue;
      const r = reach(x.polity);
      const contacts = 2 + (r >= 0.2 ? 1 : 0);
      const maxKm = CONTACT_KM * (1 + r);
      const bx = Math.floor((x.lon + 180) / BUCKET_DEG);
      const by = Math.floor((x.lat + 90) / BUCKET_DEG);
      const cosLat = Math.cos((x.lat * Math.PI) / 180);
      // The 3×3 bucket neighbourhood (wrapping in longitude) as one list to sample contacts from
      // (built once per bucket per year: settlements of a bucket share it).
      const nkey = by * (BW + 2) + bx;
      let nb = near9Cache.get(nkey);
      if (!nb) {
        const lists: number[][] = [];
        let tot = 0;
        for (let dy = -1; dy <= 1; dy++) {
          const cy = by + dy;
          if (cy < 0 || cy >= BH) continue;
          for (let dx = -1; dx <= 1; dx++) {
            const arr = buckets.get(cy * BW + ((((bx + dx) % BW) + BW) % BW));
            if (arr) {
              lists.push(arr);
              tot += arr.length;
            }
          }
        }
        near9Cache.set(nkey, (nb = { lists, total: tot }));
      }
      const near9 = nb.lists;
      const total9 = nb.total;
      for (let k = 0; k < contacts; k++) {
        let pick = Math.floor(rng.next() * total9);
        const rollU = rng.next();
        let j = -1;
        for (const arr of near9) {
          if (pick < arr.length) {
            j = arr[pick];
            break;
          }
          pick -= arr.length;
        }
        if (j < 0) continue;
        if (j === i) continue;
        const y = list[j];
        let dLon = Math.abs(y.lon - x.lon);
        if (dLon > 180) dLon = 360 - dLon;
        const km = Math.hypot(dLon * cosLat, y.lat - x.lat) * KM_PER_DEG;
        if (km > maxKm) continue;
        const dst = masks[j] | gain[j];
        let cand = src & ~dst;
        if (!cand) continue;
        const ld = leanOf(y.polity);
        const same = y.polity === x.polity ? 2 : 1;
        const near = 1 - (0.5 * km) / maxKm;
        // One roll per contact, carried across the candidate Ideas (cheap and stable).
        let roll = rollU;
        while (cand) {
          const b = 31 - Math.clz32(cand);
          cand &= ~(1 << b);
          const d = IDEAS[b];
          if ((dst & NEEDS_MASK[b]) !== NEEDS_MASK[b] || stage[j] < d.minStage - 1) continue;
          let f = 1;
          if (d.kind === "escola") f = (1 + 0.8 * ld) * ((lumeCache.get(y.polity) ?? 0) > 0 ? 1 : 0.3);
          else if (d.kind === "engenho") f = (1 - 0.8 * ld) * (cult ? 2 : 1);
          const p = BASE_SPREAD * same * near * f;
          if (roll < p) {
            gain[j] |= 1 << b;
            roll = roll / Math.max(p, 1e-6); // re-use the remaining entropy
          } else roll = (roll - p) / Math.max(1 - p, 1e-6);
        }
      }
    }
    for (let j = 0; j < n; j++) {
      const g = gain[j] & ~masks[j];
      if (!g) continue;
      masks[j] |= g;
      let m = g;
      while (m) {
        const b = 31 - Math.clz32(m);
        m &= ~(1 << b);
        markFront(j, b);
      }
    }
    cultCount = cults;

    // ---- 5. adoption by realm (a third of its settlements) ----
    const count = new Map<number, number>();
    const holders = new Map<number, Int32Array>();
    const held = new Map<number, number>();
    for (let i = 0; i < n; i++) {
      const p = list[i].polity;
      count.set(p, (count.get(p) ?? 0) + 1);
      held.set(p, (held.get(p) ?? 0) | masks[i]);
      if (!masks[i]) continue;
      let h = holders.get(p);
      if (!h) holders.set(p, (h = new Int32Array(IDEA_COUNT)));
      let m = masks[i];
      while (m) {
        const b = 31 - Math.clz32(m);
        m &= ~(1 << b);
        h[b]++;
      }
    }
    heldMap = held;
    const newAdopted = new Map<number, number>();
    for (const p of [...count.keys()].sort((a, b) => a - b)) {
      const h = holders.get(p);
      if (!h) continue;
      const c = count.get(p)!;
      let mask = 0;
      for (let b = 0; b < IDEA_COUNT; b++) if (h[b] * 3 >= c) mask |= 1 << b;
      if (!mask) continue;
      newAdopted.set(p, mask);
      const gained = mask & ~(adoptedPrev.get(p) ?? 0);
      let m = gained;
      while (m) {
        const b = 31 - Math.clz32(m);
        m &= ~(1 << b);
        events.push({ type: "adopted", idea: b, polityId: p, day });
      }
    }
    adoptedMap = newAdopted;

    // ---- 6. effects applied here: growth and loyalty ----
    const eff = new Map<number, IdeaEffect>();
    for (let i = 0; i < n; i++) {
      const x = list[i];
      const a = adoptedMap.get(x.polity);
      if (!a) continue;
      let e = eff.get(x.polity);
      if (!e) eff.set(x.polity, (e = sumEffects(a)));
      if (e.loyalty) deps.addLoyalty(x.id, e.loyalty);
      const room = x.cap - x.pop;
      if (e.growth && room > 0) {
        const add = Math.floor(room * e.growth * 0.5);
        if (add > 0) deps.addPop(x.id, add);
      }
    }

    // ---- 7. commit ----
    const m2 = new Map<number, number>();
    for (let i = 0; i < n; i++) if (masks[i]) m2.set(list[i].id, masks[i]);
    maskMap = m2;
    const kept: number[] = [];
    for (let i = 0; i < s.fronts.length; i += 4) if (year - s.fronts[i + 3] < FRONT_YEARS) kept.push(s.fronts[i], s.fronts[i + 1], s.fronts[i + 2], s.fronts[i + 3]);
    for (const v of fresh) kept.push(v);
    s.fronts = kept.length > MAX_FRONTS * 4 ? kept.slice(kept.length - MAX_FRONTS * 4) : kept;
    s.masks = sortedPairs(maskMap);
    s.lean = sortedPairs(leanMap).filter((p) => p[1] !== 0);
    s.adopted = sortedPairs(adoptedMap);
    s.legado = sortedPairs(legadoMap);
  }

  const isEmpty = () => s.lastYear < 0;

  const IDEAS_MONTH_DOY = 183; // month slot 6
  const api: IdeasApi = {
    yearly: () => {},
    monthly: (day) => {
      if (day % DAYS_PER_YEAR === IDEAS_MONTH_DOY) yearly(day);
    },
    step: yearly,
    adopted: (p) => adoptedMap.get(p) ?? 0,
    effects: (p) => sumEffects(adoptedMap.get(p) ?? 0),
    lean: (p) => leanMap.get(p) ?? 0,
    legado: (p) => legadoMap.get(p) ?? 0,
    drainEvents() {
      const e = events;
      events = [];
      return e;
    },
    snapshot(viewer) {
      const changed = sentYear !== s.lastYear;
      sentYear = s.lastYear;
      let realms: number[] | null = null;
      if (changed) {
        realms = [];
        for (const [p, m] of s.adopted) realms.push(p, m, Math.round((leanMap.get(p) ?? 0) * 100));
      }
      return {
        realm: viewer
          ? {
              adopted: adoptedMap.get(viewer) ?? 0,
              held: heldMap.get(viewer) ?? 0,
              lean: leanMap.get(viewer) ?? 0,
              maosNuas: cultCount.get(viewer) ?? 0,
              legado: legadoMap.get(viewer) ?? 0,
              effects: sumEffects(adoptedMap.get(viewer) ?? 0),
            }
          : null,
        frontsYearAS: START_YEAR_AS - Math.max(0, s.lastYear),
        fronts: changed ? s.fronts.map((v, i) => (i % 4 === 3 ? s.lastYear - v : v)) : null,
        realms,
        firstBy: s.firstBy.slice(),
      };
    },
    checksum(h) {
      if (isEmpty()) return h;
      h = fnvWord(h, s.lastYear);
      for (const [id, m] of s.masks) h = fnvWord(fnvWord(h, id), m);
      for (const [p, v] of s.lean) h = fnvWord(fnvWord(h, p), Math.round(v * 1000));
      for (const [p, m] of s.adopted) h = fnvWord(fnvWord(h, p), m);
      for (let i = 0; i < IDEA_COUNT; i++) h = fnvWord(fnvWord(h, s.inventions[i]), s.firstBy[i]);
      for (const [p, v] of s.legado) h = fnvWord(fnvWord(h, p), v);
      h = fnvWord(h, s.fronts.length);
      return h;
    },
    codec: {
      version: 1,
      save(w: StateWriter) {
        writeJson(w, s);
      },
      load(r: StateReader) {
        s = readJson<IdeasState>(r);
        events = [];
        sentYear = -2;
        rebuild();
        // cultCount / heldMap are view caches: refilled at the next yearly step.
        cultCount = new Map();
        heldMap = new Map();
      },
    },
  };
  return api;
}
