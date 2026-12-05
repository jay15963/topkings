/**
 * Ideas as fronts (GDD §6, §8; M3 "Profundidade") and, since M5, as a RESEARCH TREE (GDD §6c
 * "Pesquisa"). Owned by sim-research.
 *
 * M5: a realm KNOWS an Idea only by researching it (monthly points from letrados, Instrução and the
 * education budget; see research.ts). Known Ideas are seeded into the realm's settlements and keep
 * spreading along contact as the glowing fronts; a realm that sees an Idea arrive in its settlements
 * gets up to +75% points on it. The first realm to research an Idea is its inventor (Legado). The AI
 * picks its research itself; the player sends `{ kind: "research" }`. The M3 notes below describe the
 * fronts (spontaneous invention and adoption-by-a-third were replaced by research).
 *
 * 24 Ideas (catalog.ts) are invented where the conditions exist (stage, latitude, prerequisites,
 * Lume for the schools) and spread settlement by settlement along contact (nearby places, faster
 * inside a realm, farther with Vela / Moeda / Estradas). Each realm leans between the Escolas
 * (magic, fed by Lume) and the Engenho (no Lume); where the Engenho wins, the heretic cult of the
 * Mãos Nuas carries it twice as fast. A realm ADOPTS an Idea once a third of its settlements hold it
 * and then gets its small effect (growth, loyalty applied here; quality / Lume / march exported).
 *
 * Deterministic (§2.13): once a year (months 6–8 in three slices, see `yearSlice`), iteration by ascending settlement id, every roll from a
 * stateless stream derived from the world seed + year (nothing to save but the state below).
 */
import { createRng, mixSeed } from "../../core/names";
import { DAYS_PER_YEAR, START_YEAR_AS } from "../../core/types";
import { readJson, writeJson } from "../save/codec";
import { fnvWord } from "../world/math";
import type { PolityId, PolityStage, SettlementId, StateCodec, StateReader, StateWriter } from "../types";
import { IDEAS, IDEA_COUNT, KIND_MASK, NEEDS_MASK, type IdeaEffect } from "./catalog";
import { IDEA_COST, MAX_SPREAD_BONUS, researchPoints, unitAllowed, type ResearchOrder } from "./research";
import type { OrderRejectReason } from "../types";

export * from "./catalog";
export * from "./research";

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
  // ---- M5 research inputs (optional: tests / tools run without them) ----
  /** Letrados of the realm (people; economy realm strataPop[2]). */
  letrados?(polity: PolityId): number;
  /** Realm Instrução 0..1. */
  instrucao?(polity: PolityId): number;
  /** Education budget level 0..1 (econ.budgetLevel(p, "education"); default 0.6). */
  education?(polity: PolityId): number;
  /** True for the player's realm (the AI does not pick research for it). */
  isPlayer?(polity: PolityId): boolean;
}

/** Research view for the player (`SimSnapshot.ideas.research`). */
export interface ResearchSnapshot {
  /** Idea being researched (−1 none). */
  current: number;
  /** Queued next Idea (−1 none). */
  next: number;
  /** Points put into `current`. */
  progress: number;
  /** Cost of `current` (0 when none). */
  cost: number;
  /** Points per month before the diffusion bonus. */
  perMonth: number;
  /** Points banked while nothing is being researched (spent on the next choice). */
  banked: number;
  known: number[];
  /** Ideas whose prerequisites are met and not yet known. */
  available: number[];
  /** Idea → diffusion bonus 0..0.75 (fronts arriving through neighbours). */
  spreadBonus: Record<number, number>;
  /** Idea → points already put into it (switching keeps them). */
  partial: Record<number, number>;
  /** Cost of every Idea (catalog order). */
  costs: readonly number[];
  /** Why an Idea is locked beyond its prerequisites: idea → "stage" | "lume" | "lean". */
  blocked: Record<number, "stage" | "lume" | "lean">;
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
  /** M5: the viewer's research (absent in spectator mode). */
  research?: ResearchSnapshot;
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
  // ---- M5 research ----
  /** Known (researched) Ideas mask; same as adopted(). */
  known(polity: PolityId): number;
  /** Research points per month (before the diffusion bonus), as of the last monthly tick. */
  points(polity: PolityId): number;
  /** sim-units: may this realm build `unitKind`? (unknown kinds: true). */
  unitUnlocked(polity: PolityId, unitKind: string): boolean;
  /** M5 integration: the AI's pick for an idle realm (-1 when it is researching or nothing is open). Pure. */
  suggestResearch(polity: PolityId): number;
  /** `{ kind: "research" }` order (player or AI): null when applied, else the reject reason. */
  applyOrder(order: ResearchOrder): OrderRejectReason | null;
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
  /** M5: research per realm, ascending polity. */
  research: ResearchRec[];
  /** M5: flat [polity, idea, bonus×1000] diffusion bonuses (from the last yearly step). */
  spread: number[];
}

interface ResearchRec {
  p: number;
  cur: number;
  next: number;
  /** Banked points (idle realm; overflow of a finished Idea). */
  bank: number;
  /** Points per month at the last tick. */
  ppm: number;
  /** Flat [idea, progress] of started Ideas. */
  prog: number[];
}

const FRONT_YEARS = 3;
const MAX_FRONTS = 3000;
const BUCKET_DEG = 3;
const BW = 360 / BUCKET_DEG;
const BH = 180 / BUCKET_DEG;
const CONTACT_KM = 420;
const BASE_SPREAD = 0.2;
const LEGADO_FIRST = 300;
/** A realm seen for the first time inherits the Ideas held by this share of its settlements. */
const INHERIT_SHARE = 2 / 3;
/** Yearly chance a settlement of a knowing realm takes one of its known Ideas (seeds the fronts). */
const SEED_CHANCE = 0.3;
/**
 * Perf (M5 Passada B): the year's step can run in slices, one per listed month start (e.g. [183, 213, 243]
 * = months 6–8). Measured (A7F3, 300 y, bot): each slice pays the O(settlements) rebuild again, so 2–3
 * slices raised faith+ideas p95 (1.47 → 2.1–2.2 ms) while one slice with the flat buckets stays at the
 * M5 level; one slice for now, the machinery stays for bigger worlds.
 */
const YEAR_SLICE_DOYS: readonly number[] = [183];
const YEAR_SLICES = YEAR_SLICE_DOYS.length;
/** Idle banking cap, in months of points. */
const BANK_MONTHS = 24;
/** Perf (M5): AI realms research every RESEARCH_STRIDE months (with that many months of points). */
const RESEARCH_STRIDE = 3;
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
    research: [],
    spread: [],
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
  let recMap = new Map<number, ResearchRec>();
  let spreadMap = new Map<number, Map<number, number>>();

  const rebuild = () => {
    maskMap = new Map(s.masks);
    leanMap = new Map(s.lean);
    adoptedMap = new Map(s.adopted);
    legadoMap = new Map(s.legado);
    recMap = new Map(s.research.map((r) => [r.p, r]));
    rebuildSpread();
  };
  const sortedPairs = (m: Map<number, number>): [number, number][] => [...m.entries()].sort((a, b) => a[0] - b[0]);

  /** The whole year's step at once (api.step: tests, tools). */
  function yearly(day: number): void {
    for (let k = 0; k < YEAR_SLICES; k++) yearSlice(day, k);
  }

  /**
   * One slice of the year's step (Perf, M5 Passada B: the step is amortised over YEAR_SLICES months).
   * Every slice rebuilds the live list from saved state (nothing carried between months, so a save
   * between two slices resumes identically). Slice 0 moves the lean; slice k seeds and spreads from the
   * settlements with id % YEAR_SLICES === k (own stream per slice) and commits its gains at once; the
   * last slice applies the research bonus, the growth/loyalty effects and closes the year (lastYear).
   */
  function yearSlice(day: number, slice: number): void {
    const year = Math.floor(day / DAYS_PER_YEAR);
    if (year === s.lastYear) return;
    const last = slice === YEAR_SLICES - 1;
    if (last) s.lastYear = year;
    const mine = (id: number) => id % YEAR_SLICES === slice;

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

    // ---- 2. lean of each realm: Escolas vs Engenho held + its Lume stock (slice 0) ----
    if (slice === 0) {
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
    }
    const leanOf = (p: number) => leanMap.get(p) ?? 0;
    // Perf (M5): per-settlement lean / Lume flags (the diffusion reads them per contact).
    const leanArr = new Float64Array(n);
    const lumeOk = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      const p = list[i].polity;
      leanArr[i] = leanOf(p);
      lumeOk[i] = (lumeCache.get(p) ?? 0) > 0 ? 1 : 0;
    }

    const fresh: number[] = [];
    const markFront = (i: number, idea: number) => {
      fresh.push(list[i].lon, list[i].lat, idea, year);
    };

    // ---- 3. M5: known (researched) Ideas take root in the realm's settlements (seed the fronts) ----
    {
      const rng = createRng(mixSeed(deps.seed, "ideas", "seed", year, slice));
      for (let i = 0; i < n; i++) {
        if (!mine(list[i].id)) continue;
        const k = adoptedMap.get(list[i].polity) ?? 0;
        let miss = k & ~masks[i];
        const u = rng.next();
        if (!miss || u >= SEED_CHANCE) continue;
        // one Idea per settlement and year (lowest missing whose needs the place holds; else the lowest)
        let pick = -1;
        while (miss) {
          const bb = 31 - Math.clz32(miss & -miss);
          miss &= ~(1 << bb);
          if ((masks[i] & NEEDS_MASK[bb]) === NEEDS_MASK[bb]) {
            pick = bb;
            break;
          }
          if (pick < 0) pick = bb;
        }
        if (pick < 0) continue;
        masks[i] |= 1 << pick;
        markFront(i, pick);
      }
    }

    // ---- 4. diffusion along contact ----
    // Perf (M5 Passada B): buckets as one flat index (counting sort: bStart[b]..bStart[b+1] in items,
    // ascending settlement order inside a bucket), no Map of arrays per slice.
    const NB = BW * BH;
    const bOf = new Int32Array(n);
    const bStart = new Int32Array(NB + 1);
    for (let i = 0; i < n; i++) {
      const bx = Math.min(BW - 1, Math.max(0, Math.floor((list[i].lon + 180) / BUCKET_DEG)));
      const by = Math.min(BH - 1, Math.max(0, Math.floor((list[i].lat + 90) / BUCKET_DEG)));
      const b = by * BW + bx;
      bOf[i] = b;
      bStart[b + 1]++;
    }
    for (let b = 0; b < NB; b++) bStart[b + 1] += bStart[b];
    const items = new Int32Array(n);
    {
      const fill = bStart.slice(0, NB);
      for (let i = 0; i < n; i++) items[fill[bOf[i]]++] = i;
    }
    const adoptedPrev = adoptedMap;
    const reachOf = new Map<number, number>();
    const reach = (p: number) => {
      let r = reachOf.get(p);
      if (r === undefined) reachOf.set(p, (r = sumEffects(adoptedPrev.get(p) ?? 0).reach ?? 0));
      return r;
    };
    const gain = new Int32Array(n);
    const near9Cache = new Map<number, { lists: number[]; total: number }>();
    const rng = createRng(mixSeed(deps.seed, "ideas", "spread", year, slice));
    const cults = new Map<number, number>();
    for (let i = 0; i < n; i++) {
      const src = masks[i];
      const x = list[i];
      const isMine = mine(x.id);
      if (!last && (!src || !isMine)) continue;
      const cult = popcount(src & KIND_MASK.engenho) >= 2 && leanArr[i] < 0;
      if (cult && last) cults.set(x.polity, (cults.get(x.polity) ?? 0) + 1);
      if (!src || !isMine) continue;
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
        const lists: number[] = [];
        let tot = 0;
        for (let dy = -1; dy <= 1; dy++) {
          const cy = by + dy;
          if (cy < 0 || cy >= BH) continue;
          for (let dx = -1; dx <= 1; dx++) {
            const b = cy * BW + ((((bx + dx) % BW) + BW) % BW);
            const len = bStart[b + 1] - bStart[b];
            if (len) {
              lists.push(b);
              tot += len;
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
        for (const b of near9) {
          const b0 = bStart[b];
          const len = bStart[b + 1] - b0;
          if (pick < len) {
            j = items[b0 + pick];
            break;
          }
          pick -= len;
        }
        if (j < 0) continue;
        if (j === i) continue;
        const y = list[j];
        let dLon = Math.abs(y.lon - x.lon);
        if (dLon > 180) dLon = 360 - dLon;
        const ex = dLon * cosLat;
        const ey = y.lat - x.lat;
        const km = Math.sqrt(ex * ex + ey * ey) * KM_PER_DEG;
        if (km > maxKm) continue;
        const dst = masks[j] | gain[j];
        let cand = src & ~dst;
        if (!cand) continue;
        const ld = leanArr[j];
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
          if (d.kind === "escola") f = (1 + 0.8 * ld) * (lumeOk[j] ? 1 : 0.3);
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
    if (last) cultCount = cults;

    // ---- 7a. commit this slice's masks and fronts ----
    const m2 = new Map<number, number>();
    for (let i = 0; i < n; i++) if (masks[i]) m2.set(list[i].id, masks[i]);
    maskMap = m2;
    const kept: number[] = [];
    for (let i = 0; i < s.fronts.length; i += 4) if (year - s.fronts[i + 3] < FRONT_YEARS) kept.push(s.fronts[i], s.fronts[i + 1], s.fronts[i + 2], s.fronts[i + 3]);
    for (const v of fresh) kept.push(v);
    s.fronts = kept.length > MAX_FRONTS * 4 ? kept.slice(kept.length - MAX_FRONTS * 4) : kept;
    // saved arrays (masks, lean, legado) are rebuilt lazily by sync() (checksum / save)
    commitResearch();
    if (!last) return;

    // ---- 5. M5: held-but-unknown Ideas give a research bonus (fronts arriving through neighbours) ----
    const count = new Map<number, number>();
    const holders = new Map<number, Int32Array>();
    const held = new Map<number, number>();
    for (let i = 0; i < n; i++) {
      const p = list[i].polity;
      count.set(p, (count.get(p) ?? 0) + 1);
      held.set(p, (held.get(p) ?? 0) | masks[i]);
      const m0 = masks[i] & ~(adoptedMap.get(p) ?? 0);
      if (!m0) continue;
      let h = holders.get(p);
      if (!h) holders.set(p, (h = new Int32Array(IDEA_COUNT)));
      let m = m0;
      while (m) {
        const b = 31 - Math.clz32(m);
        m &= ~(1 << b);
        h[b]++;
      }
    }
    heldMap = held;
    const spread: number[] = [];
    for (const p of [...holders.keys()].sort((a, b) => a - b)) {
      const h = holders.get(p)!;
      const c = count.get(p)!;
      for (let b = 0; b < IDEA_COUNT; b++) {
        if (!h[b]) continue;
        const bonus = Math.min(MAX_SPREAD_BONUS, 0.25 + (1.5 * h[b]) / c);
        spread.push(p, b, Math.round(bonus * 1000));
      }
    }
    s.spread = spread;
    rebuildSpread();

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

    commitResearch();
  }

  // ---------------------------------------------------------------------------------------------
  // M5 research (monthly)
  // ---------------------------------------------------------------------------------------------
  function rebuildSpread(): void {
    spreadMap = new Map();
    const sp = s.spread;
    for (let i = 0; i < sp.length; i += 3) {
      let m = spreadMap.get(sp[i]);
      if (!m) spreadMap.set(sp[i], (m = new Map()));
      m.set(sp[i + 1], sp[i + 2] / 1000);
    }
  }
  const bonusOf = (p: number, idea: number) => spreadMap.get(p)?.get(idea) ?? 0;
  const progOf = (r: ResearchRec, idea: number) => {
    for (let i = 0; i < r.prog.length; i += 2) if (r.prog[i] === idea) return r.prog[i + 1];
    return 0;
  };
  const setProg = (r: ResearchRec, idea: number, v: number) => {
    for (let i = 0; i < r.prog.length; i += 2)
      if (r.prog[i] === idea) {
        if (v > 0) r.prog[i + 1] = v;
        else r.prog.splice(i, 2);
        return;
      }
    if (v > 0) r.prog.push(idea, v);
  };
  const recOf = (p: number): ResearchRec => {
    let r = recMap.get(p);
    if (!r) {
      r = { p, cur: -1, next: -1, bank: 0, ppm: 0, prog: [] };
      recMap.set(p, r);
    }
    return r;
  };
  /** Why `idea` (needs met or not) is closed to the realm beyond its prerequisites (null = open). */
  function gate(p: number, idea: number, stIdx: number, lumeStock: number): "stage" | "lume" | "lean" | null {
    const d = IDEAS[idea];
    if (stIdx < d.minStage) return "stage";
    if (d.kind === "escola" && lumeStock <= 0) return "lume";
    if (d.kind === "engenho" && (leanMap.get(p) ?? 0) > 0.3) return "lean";
    return null;
  }
  function availableMask(p: number, known: number, stIdx: number, lumeStock: number): number {
    let m = 0;
    for (let b = 0; b < IDEA_COUNT; b++) {
      const bit = 1 << b;
      if (known & bit || (known & NEEDS_MASK[b]) !== NEEDS_MASK[b]) continue;
      if (gate(p, b, stIdx, lumeStock)) continue;
      m |= bit;
    }
    return m;
  }
  const stageIdx = (p: number) => {
    const st = deps.stageOf(p);
    return st ? STAGE_IDX[st] : 0;
  };
  const IDX_ESCRITA = IDEAS.findIndex((d) => d.key === "escrita");
  const AI_NEED_MUL = IDEAS.map((d) => (d.key === "escrita" ? 0.7 : d.key === "cobre" || d.key === "bronze" || d.key === "ferro" ? 0.85 : 1));
  /** AI choice: the cheapest remaining Idea after its diffusion bonus, with a stable per-realm taste. */
  function aiPick(r: ResearchRec, avail: number, stIdx: number): number {
    let best = -1;
    let bestScore = Infinity;
    for (let b = 0; b < IDEA_COUNT; b++) {
      if (!(avail & (1 << b))) continue;
      const left = Math.max(1, IDEA_COST[b] - progOf(r, b));
      const taste = 0.75 + ((fnvWord(fnvWord(0x811c9dc5, r.p), b) >>> 0) % 1000) / 2000;
      let score = (left / (1 + bonusOf(r.p, b))) * taste;
      if (IDEAS[b].unlocks && stIdx >= 2) score *= 0.85;
      // Audit 2026-12-05: needs weigh in — writing (Escola, papel) for a chiefdom+, the metals that
      // arm and tool every realm. Coastal / at-war needs are queued by the navy AI (ai/navy.ts researchNeed).
      score *= AI_NEED_MUL[b] < 1 && stIdx >= (b === IDX_ESCRITA ? 2 : 1) ? AI_NEED_MUL[b] : 1;
      if (score < bestScore) {
        bestScore = score;
        best = b;
      }
    }
    return best;
  }

  function researchMonthly(day: number): void {
    // live realms: settlement count, capital (largest pop; ties → lowest id), inherited Ideas
    // Perf (M5): per-polity scratch arrays indexed by polity id instead of Maps (one pass over ~4k towns).
    const sc = scratch;
    const touched = sc.touched;
    touched.length = 0;
    for (const p of recMap.keys()) markKnown(p);
    for (const p of adoptedMap.keys()) markKnown(p);
    const holdCount = new Map<number, Int32Array>();
    deps.forEachSettlement((x) => {
      const p = x.polity;
      grow(p);
      const c0 = sc.cnt[p];
      sc.cnt[p] = c0 + 1;
      if (c0 === 0) {
        touched.push(p);
        sc.cap[p] = x;
      } else {
        const c = sc.cap[p]!;
        if (x.pop > c.pop || (x.pop === c.pop && x.id < c.id)) sc.cap[p] = x;
      }
      if (sc.known[p]) return;
      const m0 = maskMap.get(x.id) ?? 0;
      if (!m0) return;
      let h = holdCount.get(p);
      if (!h) holdCount.set(p, (h = new Int32Array(IDEA_COUNT)));
      for (let m = m0; m; ) {
        const b = 31 - Math.clz32(m);
        m &= ~(1 << b);
        h[b]++;
      }
    });
    const alive = (p: number) => p < sc.cnt.length && sc.cnt[p] > 0;
    // realms gone: drop their research (and knowledge)
    for (const p of [...recMap.keys()]) if (!alive(p)) recMap.delete(p);
    for (const p of [...adoptedMap.keys()]) if (!alive(p)) adoptedMap.delete(p);
    const ps = touched.slice().sort((a, b) => a - b);
    const cnt = { get: (p: number) => sc.cnt[p] };
    const cap = { get: (p: number) => sc.cap[p] };
    try {
      researchRealms(day, ps, cnt, cap, holdCount);
    } finally {
      // reset the scratch for the next month (only the touched / flagged slots)
      for (const p of touched) {
        sc.cnt[p] = 0;
        sc.cap[p] = null;
      }
      for (const p of sc.knownList) sc.known[p] = 0;
      sc.knownList.length = 0;
    }
    // Nobody may drain the events (they are optional for the Chronicle): keep the buffer bounded.
    if (events.length > 512) events = events.slice(events.length - 256);
    commitResearch();
  }
  const scratch = {
    cnt: new Int32Array(1024),
    cap: [] as (IdeaSettlement | null)[],
    known: new Uint8Array(1024),
    knownList: [] as number[],
    touched: [] as number[],
  };
  function grow(p: number): void {
    if (p < scratch.cnt.length) return;
    let n = scratch.cnt.length;
    while (n <= p) n *= 2;
    const c = new Int32Array(n);
    c.set(scratch.cnt);
    scratch.cnt = c;
    const k = new Uint8Array(n);
    k.set(scratch.known);
    scratch.known = k;
  }
  function markKnown(p: number): void {
    grow(p);
    if (scratch.known[p]) return;
    scratch.known[p] = 1;
    scratch.knownList.push(p);
  }
  function researchRealms(
    day: number,
    ps: number[],
    cnt: { get(p: number): number },
    cap: { get(p: number): IdeaSettlement | null | undefined },
    holdCount: Map<number, Int32Array>,
  ): void {
    const mi = Math.round((day * 12) / DAYS_PER_YEAR); // month index (month starts only)
    for (const p of ps) {
      let known = adoptedMap.get(p) ?? 0;
      if (!recMap.has(p)) {
        // a new realm (split, colony) keeps what most of its places already knew
        const h = holdCount.get(p);
        if (h && !known) {
          const c = cnt.get(p)!;
          for (let b = 0; b < IDEA_COUNT; b++) if (h[b] >= c * INHERIT_SHARE) known |= 1 << b;
          if (known) adoptedMap.set(p, known);
        }
      }
      // Perf (M5): an AI realm researches every third month with three months of points (staggered by
      // id); the player's realm (and a new record) every month.
      const player = deps.isPlayer?.(p) ?? false;
      let mult = 1;
      if (!player && recMap.has(p)) {
        if ((p + mi) % RESEARCH_STRIDE !== 0) continue;
        mult = RESEARCH_STRIDE;
      }
      const r = recOf(p);
      const st = deps.stageOf(p);
      const stIdx = st ? STAGE_IDX[st] : 0;
      const lumeStock = deps.lume(p);
      r.ppm = researchPoints(st, deps.letrados?.(p) ?? 0, deps.instrucao?.(p) ?? 0, deps.education?.(p) ?? 0.6);
      const avail = availableMask(p, known, stIdx, lumeStock);
      const ok = (i: number) => i >= 0 && (avail & (1 << i)) !== 0;
      if (!ok(r.cur)) r.cur = -1;
      if (r.next >= 0 && (known & (1 << r.next))) r.next = -1;
      if (r.cur < 0 && ok(r.next)) {
        r.cur = r.next;
        r.next = -1;
      }
      if (r.cur < 0 && !player) r.cur = aiPick(r, avail, stIdx);
      // The player's idle points are never lost (a forgotten pick just banks them); AI banks are capped.
      const bankCap = player ? Infinity : r.ppm * BANK_MONTHS;
      if (r.cur < 0) {
        r.bank = q3(Math.min(r.bank + r.ppm * mult, bankCap));
        continue;
      }
      const cost = IDEA_COST[r.cur];
      const v = progOf(r, r.cur) + r.ppm * mult * (1 + bonusOf(p, r.cur)) + r.bank;
      r.bank = 0;
      if (v < cost) {
        setProg(r, r.cur, q3(v));
        continue;
      }
      // ---- researched ----
      const idea = r.cur;
      setProg(r, idea, 0);
      r.bank = q3(Math.min(v - cost, bankCap));
      r.cur = -1;
      known |= 1 << idea;
      adoptedMap.set(p, known);
      const first = s.inventions[idea] === 0;
      s.inventions[idea] = Math.min(1e6, s.inventions[idea] + 1);
      const c = cap.get(p)!;
      const bit = 1 << idea;
      const m0 = maskMap.get(c.id) ?? 0;
      if (!(m0 & bit)) {
        maskMap.set(c.id, m0 | bit);
        s.fronts.push(c.lon, c.lat, idea, Math.max(0, s.lastYear));
        sentYear = -2; // the HUD / map get the new front with the next snapshot
      }
      if (first) {
        s.firstBy[idea] = p;
        legadoMap.set(p, (legadoMap.get(p) ?? 0) + LEGADO_FIRST);
        events.push({ type: "invented", idea, polityId: p, settlementId: c.id, lon: c.lon, lat: c.lat, day, first: true });
      } else events.push({ type: "adopted", idea, polityId: p, day });
    }
  }
  /** Research changed the maps: the saved arrays are rebuilt lazily (checksum / save), not every month. */
  let dirty = false;
  function commitResearch(): void {
    dirty = true;
  }
  function sync(): void {
    if (!dirty) return;
    dirty = false;
    s.research = [...recMap.values()].sort((a, b) => a.p - b.p);
    s.adopted = sortedPairs(adoptedMap);
    s.masks = sortedPairs(maskMap);
    s.legado = sortedPairs(legadoMap);
    s.lean = sortedPairs(leanMap).filter((p) => p[1] !== 0);
  }

  function applyResearch(o: ResearchOrder): OrderRejectReason | null {
    const p = o.polityId;
    const idea = o.idea;
    if (!Number.isInteger(idea) || idea < -1 || idea >= IDEA_COUNT) return "invalid";
    const r = recOf(p);
    const known = adoptedMap.get(p) ?? 0;
    if (idea === -1) {
      if (o.queue) r.next = -1;
      else r.cur = -1;
      commitResearch();
      return null;
    }
    if (known & (1 << idea)) return "invalid";
    const stIdx = stageIdx(p);
    const lumeStock = deps.lume(p);
    if (o.queue) {
      // the next one may need the current one
      const base = known | (r.cur >= 0 ? 1 << r.cur : 0);
      if ((base & NEEDS_MASK[idea]) !== NEEDS_MASK[idea] || gate(p, idea, stIdx, lumeStock)) return "invalid";
      r.next = idea === r.cur ? -1 : idea;
    } else {
      if (!(availableMask(p, known, stIdx, lumeStock) & (1 << idea))) return "invalid";
      if (r.cur !== idea) {
        if (r.next === idea) r.next = -1;
        r.cur = idea;
      }
    }
    commitResearch();
    return null;
  }

  const isEmpty = () => s.lastYear < 0 && !s.research.length;

  function researchView(p: number): ResearchSnapshot {
    const r = recMap.get(p);
    const known = adoptedMap.get(p) ?? 0;
    const stIdx = stageIdx(p);
    const lumeStock = deps.lume(p);
    const avail = availableMask(p, known, stIdx, lumeStock);
    const knownL: number[] = [];
    const availL: number[] = [];
    const blocked: Record<number, "stage" | "lume" | "lean"> = {};
    for (let b = 0; b < IDEA_COUNT; b++) {
      if (known & (1 << b)) knownL.push(b);
      else if (avail & (1 << b)) availL.push(b);
      else {
        const g = gate(p, b, stIdx, lumeStock);
        if (g) blocked[b] = g;
      }
    }
    const spreadBonus: Record<number, number> = {};
    const sm = spreadMap.get(p);
    if (sm) for (const [i, v] of sm) if (!(known & (1 << i))) spreadBonus[i] = v;
    const partial: Record<number, number> = {};
    if (r) for (let i = 0; i < r.prog.length; i += 2) partial[r.prog[i]] = r.prog[i + 1];
    const cur = r?.cur ?? -1;
    return {
      current: cur,
      next: r?.next ?? -1,
      progress: cur >= 0 && r ? progOf(r, cur) : 0,
      cost: cur >= 0 ? IDEA_COST[cur] : 0,
      perMonth: r?.ppm ?? 0,
      banked: r?.bank ?? 0,
      known: knownL,
      available: availL,
      spreadBonus,
      partial,
      costs: IDEA_COST,
      blocked,
    };
  }

  const api: IdeasApi = {
    yearly: () => {},
    monthly: (day) => {
      researchMonthly(day);
      const k = YEAR_SLICE_DOYS.indexOf(day % DAYS_PER_YEAR);
      if (k >= 0) yearSlice(day, k);
    },
    step: yearly,
    adopted: (p) => adoptedMap.get(p) ?? 0,
    effects: (p) => sumEffects(adoptedMap.get(p) ?? 0),
    lean: (p) => leanMap.get(p) ?? 0,
    legado: (p) => legadoMap.get(p) ?? 0,
    known: (p) => adoptedMap.get(p) ?? 0,
    points: (p) => recMap.get(p)?.ppm ?? 0,
    unitUnlocked: (p, kind) => unitAllowed(adoptedMap.get(p) ?? 0, kind),
    suggestResearch: (p) => {
      // read-only: never create a record here (the bot calls this; replay runs without it)
      const r = recMap.get(p) ?? { p, cur: -1, next: -1, bank: 0, ppm: 0, prog: [] };
      if (r.cur >= 0 || r.next >= 0) return -1;
      const stIdx = stageIdx(p);
      return aiPick(r, availableMask(p, adoptedMap.get(p) ?? 0, stIdx, deps.lume(p)), stIdx);
    },
    applyOrder: (o) => applyResearch(o),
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
        research: viewer ? researchView(viewer) : undefined,
      };
    },
    checksum(h) {
      sync();
      if (isEmpty()) return h;
      h = fnvWord(h, s.lastYear);
      for (const [id, m] of s.masks) h = fnvWord(fnvWord(h, id), m);
      for (const [p, v] of s.lean) h = fnvWord(fnvWord(h, p), Math.round(v * 1000));
      for (const [p, m] of s.adopted) h = fnvWord(fnvWord(h, p), m);
      for (let i = 0; i < IDEA_COUNT; i++) h = fnvWord(fnvWord(h, s.inventions[i]), s.firstBy[i]);
      for (const [p, v] of s.legado) h = fnvWord(fnvWord(h, p), v);
      h = fnvWord(h, s.fronts.length);
      for (const r of s.research) {
        h = fnvWord(fnvWord(fnvWord(fnvWord(h, r.p), r.cur + 1), r.next + 1), Math.round(r.bank * 1000));
        for (let i = 0; i < r.prog.length; i += 2) h = fnvWord(fnvWord(h, r.prog[i]), Math.round(r.prog[i + 1] * 1000));
      }
      for (const v of s.spread) h = fnvWord(h, v);
      return h;
    },
    codec: {
      version: 2, // M5: research + spread (Passada B year slices: same state shape)
      save(w: StateWriter) {
        sync();
        writeJson(w, s);
      },
      load(r: StateReader) {
        s = readJson<IdeasState>(r);
        s.research ??= [];
        s.spread ??= [];
        dirty = false;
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
