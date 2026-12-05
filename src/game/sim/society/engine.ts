/**
 * The society simulation (docs/M1-SPEC.md §1 items 1, 3–9, 12–14): bands and cradle cultures,
 * settlements and logistic demography, polity stages, the M1 births (exodus, tribal union, secession,
 * collapse, colony), loyalty, identity (languages, names, flags, OKLCH colours), Lume and Numes,
 * Ermos + Rascunhos, Chronicle, the Lume timeline (Minguante → Silêncio) and Legado.
 *
 * Deterministic: seeded xoshiro128** streams only (core/names createRng/mixSeed), fixed iteration
 * order (id order), dmath instead of transcendental Math, no Date / wall time.
 */
import { CITY_MIN_KM, CityTerritory, type CityAreaView, type FoundCheck, type FoundPreview, type NodeProbe } from "./territory";
import { createRng, isAcceptableName, mixSeed, nascenteName, rascunhoName, regionLanguage, RASCUNHO_LABEL, type Rng } from "../../core/names";
import type { NoticeCategory, NascenteType } from "../../core/types";
import {
  MAX_POLITY_ID,
  MINGUANTE_YEAR_AS,
  POLITY_STAGES,
  POLITY_STAGE_INDEX,
  POLITY_STAGE_LABEL,
  SETTLEMENT_FLAG,
  SETTLEMENT_STAGE_LABEL,
  SETTLEMENT_STAGE_POP,
  SILENCE_DAY,
  SIM_CELLS,
  SIM_H,
  SIM_W,
  STAGE_REACH_DAYS,
  TERRAIN,
  simCellOf,
  simLatOf,
  simLonOf,
  type ArrivalInfo,
  type BirthKind,
  type ChronicleCause,
  type ChronicleEvent,
  type ChronicleEventType,
  type CultureInfo,
  type ErmoInfo,
  type LanguageInfo,
  type LegacyScore,
  type LineageDetail,
  type NascenteLive,
  type NumeInfo,
  type Oklch,
  type PolityDetail,
  type PolityInfo,
  type PolityStage,
  type RascunhoInfo,
  type RascunhoKind,
  type SettlementBlock,
  type SettlementName,
  type SettlementStage,
  type SimStatic,
  type SimStats,
  type SimWorldApi,
  type TransferFx,
  type WorldClock,
} from "../types";
import { pickColor, oklchToRgb, fitGamut } from "./color";
import { computeDensityFields } from "./density";
import { clamp, compassPt, fnv, kmBetween, offsetKm, wrapDLon, dcosDeg, dlog, dsinDeg, KM_PER_DEG } from "./dmath";
import { colonyFlag, flagHash, kinFlag, newFlag, rebelFlag, unionFlag, withTotemic, type FlagEnv } from "./flags";
import { applyChanges, createRootLanguage, ethnicForms, personName, rootSeedFor, soundChangeLabel, splitLanguage, word, type LangRec } from "./lang";
import type { Culture, LineageStats, NascenteRec, Nume, Polity, Settlement } from "./model";
import { acceptableRoot, colonyRoot, composeName, countPt, deName, fitTitle, joinPt, plural, popPt, porName, vb, withArticle, yearPhrase, type ComposedName, type NameStyle } from "./naming";
import * as T from "./tuning";
import { riverWithin } from "../world/grid";
import { PUSH, REVOLT_FLAG, REVOLT_LABEL, REVOLT_TERM, REVOLT_TERMS, type CityRevoltBlock, type PushCause, type RevoltFactor, type RevoltHooks, type RevoltView, type RisingRec } from "./revolt";

const DAYS_PER_YEAR = 365;
/** travel(): cells one capital Dijkstra may visit before giving up (far towns fall back to distance). */
const TRAVEL_VISIT_CAP = 1 << 17;
/** Month slot (1–11) of each month-start day of the year, 0 elsewhere (Simulation's MONTH_START). */
const MONTH_SLOT = new Int8Array(DAYS_PER_YEAR);
[0, 30, 60, 91, 122, 152, 183, 213, 243, 274, 304, 334].forEach((d, i) => (MONTH_SLOT[d] = i));

type Place = { lon: number; lat: number; name: string };

function yearOf(day: number): number {
  return 4000 - Math.floor(day / DAYS_PER_YEAR);
}

/** Cheap deterministic per-(cell, year) uniform in [0,1). */
function hash01(a: number, b: number): number {
  let h = Math.imul(a ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(b + 0x632be5ab, 0xc2b2ae35);
  h ^= h >>> 15;
  h = Math.imul(h, 0x2c1b3c6d);
  h ^= h >>> 12;
  return (h >>> 0) / 4294967296;
}

const NASCENTE_EPITHETS: Record<NascenteType, { m: string[]; f: string[] }> = {
  fornalha: { m: ["Senhor da Forja", "Pai das Brasas", "Coração da Montanha"], f: ["Senhora da Forja", "Mãe das Brasas", "Coração da Montanha"] },
  encontro: { m: ["Senhor das Cheias", "Pai dos Rios", "Guardião das Margens"], f: ["Senhora das Cheias", "Mãe dos Rios", "Guardiã das Margens"] },
  agulha: { m: ["Senhor do Céu Alto", "Olho dos Picos", "Vigia das Nuvens"], f: ["Senhora do Céu Alto", "Olho dos Picos", "Vigia das Nuvens"] },
  fenda: { m: ["Voz da Fenda", "Aquele que Vê Adiante", "Senhor dos Presságios"], f: ["Voz da Fenda", "Aquela que Vê Adiante", "Senhora dos Presságios"] },
  veu: { m: ["Tecelão da Aurora", "Senhor do Inverno Claro"], f: ["Tecelã da Aurora", "Senhora do Inverno Claro"] },
  cicatriz: { m: ["Aquele que Veio de Fora", "Senhor da Estrela Caída"], f: ["Aquela que Veio de Fora", "Senhora da Estrela Caída"] },
};

interface ArrivalRec {
  p: Polity;
  s: Settlement;
  host: number;
  join: boolean;
  fromLon: number;
  fromLat: number;
  toLon: number;
  toLat: number;
  km: number;
  day: number;
}

const STYLE = { adobe: 0, timber: 1, stilts: 2, stone: 3, hide: 4, reed: 5 } as const;

export class SocietyEngine {
  readonly world: SimWorldApi;
  readonly base: number;
  readonly loreSeed: number;
  ended = false;

  // ---- state ----
  private nextPolity = 1;
  private nextSettlement = 1;
  private nextCulture = 1;
  private nextLanguage = 1;
  private nextNume = 1;
  private nextEvent = 1;
  readonly pol = new Map<number, Polity>();
  alive: Polity[] = [];
  readonly setl: Settlement[] = [];
  private readonly setlById = new Map<number, Settlement>();
  /** Bumped when a settlement is founded or a band settles (the economy rescans for new cities when it changes; the rescan is idempotent, so it is not saved). */
  setlRev = 0;
  readonly cultures: Culture[] = [];
  private readonly cultureById = new Map<number, Culture>();
  readonly langs: LangRec[] = [];
  readonly numes: Nume[] = [];
  readonly nasc: NascenteRec[] = [];
  readonly ermos: ErmoInfo[] = [];
  readonly rascunhos: RascunhoInfo[] = [];
  private followCandidates: SimStatic["followCandidates"] = [];
  private seededBands = 0;
  private seededCultures = 0;
  culturesRev = 1;
  private pendingEvents: ChronicleEvent[] = [];
  private pendingTransfers: TransferFx[] = [];
  private nameLog: SettlementName[] = [];
  readonly births: Partial<Record<BirthKind, number>> = {};
  private readonly lineage = new Map<number, LineageStats>();
  private readonly rootUses = new Map<string, number>();
  /** Short name → the lineage that first wore it (names never pass to another lineage). */
  private readonly shortLineage = new Map<string, number>();
  // Emitter cache (fillEmitters): rebuilt only when an input may have changed — every year, when a
  // band moved to another cell, when the influence step moved a town or ended a polity. Between
  // those, the same pushes are replayed from typed arrays (identical results, no object walk).
  private emitDirty = true;
  private emitN = 0;
  private emitCell = new Int32Array(1024);
  private emitPol = new Int32Array(1024);
  private emitPow = new Float64Array(1024);
  // Bands roaming (daily): the alive mobile settlements in setl order, rebuilt when setl changes.
  private mobileDirty = true;
  private mobileList: Settlement[] = [];
  private aliveDirty = false;

  // ---- grids ----
  readonly cultureField = new Uint16Array(SIM_CELLS);
  private readonly occ = new Int32Array(SIM_CELLS);
  /** GDD §6f: town owning each cell (settlement id; valid only while owner = that town's polity). */
  readonly cityOf = new Int32Array(SIM_CELLS);
  /** City-cell changes so far (snapshot revision of cityOf; folded into the checksum). */
  terrN = 0;
  /** cityOf has been built for this game (false on saves from before city territories). */
  terrBuilt = false;
  /** Territory logic over cityOf (not saved: stateless apart from scratch). */
  private readonly terr: CityTerritory;
  /** Flipped cells to reconcile with cityOf after the field journal is drained (scratch). */
  private terrFix: number[] = [];
  private readonly blocked = new Uint8Array(SIM_CELLS);
  private readonly food3 = new Float32Array(SIM_CELLS);
  private readonly nearNascente = new Int16Array(SIM_CELLS);
  private playable: Int32Array = new Int32Array(0);
  private readonly polCulture = new Uint16Array(MAX_POLITY_ID + 1);
  private readonly fertAcc = new Float64Array(MAX_POLITY_ID + 1);
  private readonly foreignAcc = new Uint32Array(MAX_POLITY_ID + 1);
  /** Old World cluster fields (society/density.ts): settlement density 0..1, ruggedness 0..1. */
  private density: Float32Array = new Float32Array(SIM_CELLS);
  private rugged: Float32Array = new Float32Array(SIM_CELLS);
  /** Geographic fragmentation of each crown's land 0..1 (yearly; 0 until its first year). */
  private readonly polFrag = new Float32Array(MAX_POLITY_ID + 1);
  /** Alive crowns per region class [dense cluster, rest] (classRoom), recounted when dirty. */
  private readonly classN: [number, number] = [0, 0];
  private classDirty = true;
  // travel(): settlement cells of one polity and their days from the capital.
  private tdTargets = new Int32Array(256);
  private tdOut = new Float32Array(256);
  private readonly nb = new Int32Array(8);
  private unrestCells: number[] = [];
  private unrestDirty = false;
  private marcoZero: Place | null = null;
  // Povos que chegam: peoples on the move (creation order) and the yearly free-front scratch.
  private arrivalRecs: ArrivalRec[] = [];
  private readonly arrFront = new Float64Array(MAX_POLITY_ID + 1);
  private readonly arrPick = new Int32Array(MAX_POLITY_ID + 1);
  private readonly arrPickK = new Float64Array(MAX_POLITY_ID + 1);
  // ---- M2 (sim-war bridge, docs/M2-SPEC.md §2.2) ----
  /** Polities governed by the player: society stops initiating conquest/colony/absorption for them. */
  readonly playerCtl = new Set<number>();
  /** M2 wars replace the M1 instant conquest() stamp once a dynasty rules. */
  warsEnabled = false;
  /** Loyalty-equation war terms (weariness, own garrison), installed by the war module. */
  warTerms: ((polity: number, settlement: number, cell: number) => number) | null = null;
  /** City focus capacity multiplier (Crescer ×1.1), installed by the war module. */
  capFocus: ((settlement: number) => number) | null = null;
  /** Economy floor for a town's capacity (detailed realms: the people its own food keeps). */
  capFed: ((settlement: number, pop: number) => number) | null = null;
  // ---- GDD §6f Revolta ----
  /** Risings (levantes), creation order; resolved ones are pruned after RISING_KEEP_YEARS. */
  risings: RisingRec[] = [];
  nextRising = 1;
  /** Rising ids waiting for the crown to declare their war of independence (drainRisings). */
  risingQueue: number[] = [];
  /** Revolt view revision: bumps on every monthly pass, rising and relief change (snapshot resend key). */
  revoltRev = 0;
  /** AI economy: towns that want a Casa do Governador (far Vila+, no seat within GOVERNOR_KM). */
  govWant = new Set<number>();
  /** Administration inputs (economy, war), merged by setRevoltHooks; never saved. */
  revoltHooks: RevoltHooks = {};
  /** Governor seats per polity this month (scratch rebuilt at the start of every monthly pass). */
  private govSeats = new Map<number, Settlement[]>();
  private readonly termScratch = new Float64Array(REVOLT_TERMS);
  /** Garrison men per town at the last equation pass (view flags only; never read by the sim). */
  private garrMonth = new Map<number, number>();
  /** Two biggest revolt causes per town at the last equation pass, as REVOLT_TOP codes (a | b << 8; view only). */
  private revoltTop = new Map<number, number>();
  /** Harness counters (not part of the contract). */
  readonly arrivalStats = { spawned: 0, inside: 0, outside: 0, far: 0, insideInterior: 0 };

  constructor(world: SimWorldApi) {
    this.world = world;
    this.base = mixSeed(world.seedText, world.seed, "society");
    this.loreSeed = world.seed || mixSeed(world.seedText);
    this.terr = new CityTerritory({
      grid: world.grid,
      field: world.field,
      cityOf: this.cityOf,
      occ: this.occ,
      blocked: this.blocked,
      rascunhoNear: (lon, lat) => {
        let best: { name: string; km: number } | null = null;
        for (const r of this.rascunhos) {
          const km = kmBetween(lon, lat, r.lon, r.lat);
          if (!best || km < best.km) best = { name: r.name, km };
        }
        return best;
      },
      settlement: (id) => this.liveSettlement(id),
      polity: (id) => this.livePolity(id),
      changed: (n) => {
        this.terrN += n;
      },
    });
  }

  // =============================================================================================
  // RNG streams
  // =============================================================================================

  private rngFor(...parts: Array<string | number>): Rng {
    return createRng(mixSeed(this.base, ...parts));
  }

  // =============================================================================================
  // Init (4000 a.S.)
  // =============================================================================================

  init(): void {
    const g = this.world.grid;
    this.precomputeGrids();
    this.initNascentes();
    this.initErmos();
    this.rebuildBlocked();
    if (!this.playable.length) return; // empty grid (stub world): nothing to seed
    const rng = this.rngFor("seed");
    const dens = this.density;
    // Seed spacing shrinks from ~250 km to ~155 km in the Old World cluster (GDD §4).
    const spacingAt = (c: number) => T.SEED_SPACING_KM - (T.SEED_SPACING_KM - T.DENSE_SPACING_KM) * dens[c];

    // Weighted Poisson-disk ~250 km (denser in the cluster) over fertility → seed bands.
    const cand: number[] = [];
    const cum: number[] = [];
    let total = 0;
    for (let i = 0; i < this.playable.length; i++) {
      const c = this.playable[i];
      const f = g.fertility[c];
      if (f < T.SEED_MIN_FERTILITY || this.blocked[c]) continue;
      total += f * f * f * (1 + T.DENSE_SEED_WEIGHT * dens[c]);
      cand.push(c);
      cum.push(total);
    }
    const sites: number[] = [];
    // Cradles first: every great flood plain (great river through fertile land; Nile-like oasis
    // valleys through dry land too) always gets its people (GDD §4 "Mundo inicial").
    const cradleK = new Float32Array(SIM_CELLS);
    const cradleList: number[] = [];
    for (let i = 0; i < this.playable.length; i++) {
      const c = this.playable[i];
      if (this.blocked[c] || g.land[c] < 140 || g.river[c] < T.CRADLE_RIVER - 1 || g.fertility[c] < T.CRADLE_FERT - 0.05) continue;
      const x = c % SIM_W;
      const row = c - x;
      const side = (g.fertility[row + ((x + 4) % SIM_W)] + g.fertility[row + ((x + SIM_W - 4) % SIM_W)] + (c >= 4 * SIM_W ? g.fertility[c - 4 * SIM_W] : 0) + (c + 4 * SIM_W < SIM_CELLS ? g.fertility[c + 4 * SIM_W] : 0)) / 4;
      const oasis = Math.max(0, g.fertility[c] - side);
      const great = g.river[c] >= T.CRADLE_RIVER && g.fertility[c] >= T.CRADLE_FERT;
      if (!great && oasis < T.CRADLE_OASIS) continue;
      cradleK[c] = g.fertility[c] * (0.6 + g.river[c] / 30) + 0.9 * oasis + rng.next() * 0.35;
      cradleList.push(c);
    }
    const farFromSites = (c: number, km: number) => {
      const lon = simLonOf(c);
      const lat = simLatOf(c);
      const k = km * (spacingAt(c) / T.SEED_SPACING_KM);
      for (const q of sites) if (kmBetween(lon, lat, simLonOf(q), simLatOf(q)) < k) return false;
      return true;
    };
    // Pass 1: one band per flood plain (cradle cells joined within 2 cells), largest plains first.
    const plainOf = new Int32Array(SIM_CELLS);
    const plains: { size: number; best: number; first: number }[] = [];
    const stack: number[] = [];
    for (const c0 of cradleList) {
      if (plainOf[c0]) continue;
      const id = plains.length + 1;
      plainOf[c0] = id;
      stack.push(c0);
      let size = 0;
      let best = c0;
      while (stack.length) {
        const q = stack.pop()!;
        size++;
        if (cradleK[q] > cradleK[best] || (cradleK[q] === cradleK[best] && q < best)) best = q;
        const qx = q % SIM_W;
        const qy = (q - qx) / SIM_W;
        for (let dy = -2; dy <= 2; dy++) {
          const yy = qy + dy;
          if (yy < 0 || yy >= SIM_H) continue;
          for (let dx = -2; dx <= 2; dx++) {
            const n = yy * SIM_W + ((qx + dx + SIM_W) % SIM_W);
            if (cradleK[n] > 0 && !plainOf[n]) {
              plainOf[n] = id;
              stack.push(n);
            }
          }
        }
      }
      plains.push({ size, best, first: c0 });
    }
    plains.sort((p, q) => q.size - p.size || p.first - q.first);
    for (const pl of plains) {
      if (pl.size < T.CRADLE_MIN_PLAIN || sites.length >= T.CRADLE_BANDS) break;
      if (farFromSites(pl.best, T.CRADLE_SPACING_KM)) sites.push(pl.best);
    }
    // Pass 2: the long plains get more cradles, Poisson-spaced along them (best cells first).
    const cradles = cradleList.map((c) => ({ c, k: cradleK[c] }));
    cradles.sort((a, b) => b.k - a.k || a.c - b.c);
    for (const o of cradles) {
      if (sites.length >= T.CRADLE_BANDS) break;
      if (farFromSites(o.c, T.CRADLE_SPACING_KM)) sites.push(o.c);
    }
    if (cand.length) {
      for (let dart = 0; dart < 30000 && sites.length < T.SEED_BANDS; dart++) {
        const r = rng.next() * total;
        let lo = 0;
        let hi = cum.length - 1;
        while (lo < hi) {
          const mid = (lo + hi) >> 1;
          if (cum[mid] < r) lo = mid + 1;
          else hi = mid;
        }
        const c = cand[lo];
        const lon = simLonOf(c);
        const lat = simLatOf(c);
        const sp = spacingAt(c);
        let ok = true;
        for (const s of sites) {
          if (kmBetween(lon, lat, simLonOf(s), simLatOf(s)) < 0.5 * (sp + spacingAt(s))) {
            ok = false;
            break;
          }
        }
        if (ok) sites.push(c);
      }
    }

    // ~40 cradle cultures: Poisson among the bands (most fertile first, jittered), nearest hearth wins.
    const order = sites
      .map((c, i) => ({ c, i, k: g.fertility[c] + 0.3 * dens[c] + rng.next() * 0.25 }))
      .sort((a, b) => b.k - a.k || a.i - b.i);
    const hearths: number[] = [];
    let spacing = T.CULTURE_SPACING_KM;
    for (let pass = 0; pass < 6 && hearths.length < T.SEED_CULTURES; pass++) {
      for (const o of order) {
        if (hearths.length >= T.SEED_CULTURES) break;
        if (hearths.includes(o.c)) continue;
        let ok = true;
        for (const h of hearths) {
          const sp = spacing * (1 - T.DENSE_CULTURE_SHRINK * 0.5 * (dens[o.c] + dens[h]));
          if (kmBetween(simLonOf(o.c), simLatOf(o.c), simLonOf(h), simLatOf(h)) < sp) {
            ok = false;
            break;
          }
        }
        if (ok) hearths.push(o.c);
      }
      spacing *= 0.85;
    }
    const hearthCulture = hearths.map((h, i) => {
      const lon = simLonOf(h);
      const lat = simLatOf(h);
      // Golden-angle hue spread so cradles start well apart; lineages inherit from here.
      const hue = (i * 137.508 + rng.range(-12, 12) + 360) % 360;
      return this.newCulture(0, null, lon, lat, 0, { l: rng.range(0.62, 0.74), c: rng.range(0.1, 0.14), h: hue }, rng);
    });
    this.seededCultures = hearthCulture.length;

    for (const c of sites) {
      const lon = simLonOf(c);
      const lat = simLatOf(c);
      let best = 0;
      let bestD = Infinity;
      for (let i = 0; i < hearths.length; i++) {
        const d = kmBetween(lon, lat, simLonOf(hearths[i]), simLatOf(hearths[i]));
        if (d < bestD) {
          bestD = d;
          best = i;
        }
      }
      const culture = hearthCulture[best];
      const jl = lon + rng.range(-0.12, 0.12);
      const jt = lat + rng.range(-0.12, 0.12);
      const p = this.createPolity({
        rng,
        day: 0,
        parent: null,
        culture: culture.id,
        stage: "band",
        birth: "seed",
        style: "plain",
        root: word(culture.lang, `p:${this.nextPolity}`),
        colorBase: culture.color,
        hue: [6, 26],
        flag: newFlag(rng, this.envAt(c), true),
      });
      const s = this.addSettlement(p, jl, jt, Math.round(rng.range(T.SEED_POP[0], T.SEED_POP[1])), 0, true, true);
      this.world.field.assign([s.cell], 1, p.id, 25);
      this.lin(p.lineage).milestones.push({
        day: 0,
        importance: 9,
        text: `${yearPhrase(4000)}, ${withArticle(this.nm(p))} ${vb(this.nm(p), "acendeu", "acenderam")} as suas primeiras fogueiras ${g.river[c] >= T.CRADLE_RIVER ? "à beira de um grande rio" : g.coastKm[c] < 40 ? "junto ao mar" : "numa terra que dava de comer"}.`,
      });
      this.followCandidates.push({ polityId: p.id, lon: s.lon, lat: s.lat, name: p.name, fertility: g.fertility[c] });
    }
    this.seededBands = sites.length;
    this.followCandidates.sort((a, b) => b.fertility - a.fertility || a.polityId - b.polityId);
    this.refreshAlive();
    // The cradle realms (user request 2026-12-04): Grécia, Egito, Mesopotâmia and Pérsia start as
    // kingdoms so the Old World is alive from the first year; the rest of the world are bands.
    const CRADLE_REALMS: readonly [number, number][] = [
      [22.5, 38.5],
      [31.2, 27.5],
      [44.4, 32.5],
      [52.5, 30.0],
    ];
    const taken = new Set<number>();
    for (const [lon, lat] of CRADLE_REALMS) {
      let best: Polity | null = null;
      let bestKm = 700;
      for (const q of this.alive) {
        const cap = q.capital;
        if (!cap || q.stage !== "band" || taken.has(q.id)) continue;
        const km = kmBetween(lon, lat, cap.lon, cap.lat);
        if (km < bestKm || (km === bestKm && best && q.id < best.id)) {
          best = q;
          bestKm = km;
        }
      }
      if (!best) continue;
      taken.add(best.id);
      this.promoteToKingdom(best.id, 0, 3);
    }
    this.refreshAlive();
  }

  private precomputeGrids(): void {
    const g = this.world.grid;
    const list: number[] = [];
    for (let c = 0; c < SIM_CELLS; c++) {
      if (g.playable[c]) list.push(c);
    }
    this.playable = Int32Array.from(list);
    const df = computeDensityFields(g);
    this.density = df.density;
    this.rugged = df.rugged;
    // 3×3 food: fertility × dry-land fraction.
    for (let y = 1; y < SIM_H - 1; y++) {
      for (let x = 0; x < SIM_W; x++) {
        const c = y * SIM_W + x;
        if (!g.playable[c]) continue;
        let f = 0;
        for (let dy = -1; dy <= 1; dy++) {
          const row = (y + dy) * SIM_W;
          for (let dx = -1; dx <= 1; dx++) {
            const cc = row + ((x + dx + SIM_W) % SIM_W);
            if (g.playable[cc]) f += g.fertility[cc] * (g.land[cc] / 255);
          }
        }
        this.food3[c] = f;
      }
    }
  }

  /**
   * No-found cells: every Ermo cell plus each Rascunho's guard. Rebuilt from the current Rascunho
   * list (init, and after a save load, whose Rascunhos replace the freshly placed ones), so both
   * paths give the same mask for the same state.
   */
  rebuildBlocked(): void {
    const g = this.world.grid;
    this.blocked.fill(0);
    for (let c = 0; c < SIM_CELLS; c++) if (g.ermo[c]) this.blocked[c] = 1;
    for (const r of this.rascunhos) this.blockAround(r.lon, r.lat, T.RASCUNHO_BLOCK_KM);
  }

  /**
   * Land food of every cell for the colonist overlay: 0 = not playable (water, ice), else
   * 1 + round(food3 × 28) (food3 = 3×3 fertility × dry land, 0…9: the town capacity input).
   */
  landFoodMask(): Uint8Array {
    const g = this.world.grid;
    const out = new Uint8Array(SIM_CELLS);
    for (let c = 0; c < SIM_CELLS; c++) if (g.playable[c] && g.land[c] >= 140) out[c] = Math.min(255, 1 + Math.round(this.food3[c] * 28));
    return out;
  }

  /** Copy of the no-found mask for the client hint: 0 open, 1 Ermo, 2 a Rascunho's guard. */
  noFoundMask(): Uint8Array {
    const g = this.world.grid;
    const out = new Uint8Array(SIM_CELLS);
    for (let c = 0; c < SIM_CELLS; c++) if (this.blocked[c]) out[c] = g.ermo[c] ? 1 : 2;
    return out;
  }

  private blockAround(lon: number, lat: number, km: number): void {
    const g = this.world.grid;
    const rCells = Math.ceil(km / 39) + 1;
    const c0 = simCellOf(lon, lat);
    const x0 = c0 % SIM_W;
    const y0 = (c0 - x0) / SIM_W;
    for (let dy = -rCells; dy <= rCells; dy++) {
      const y = y0 + dy;
      if (y < 0 || y >= SIM_H) continue;
      for (let dx = -rCells * 3; dx <= rCells * 3; dx++) {
        const c = y * SIM_W + ((x0 + dx + SIM_W * 4) % SIM_W);
        const d = kmBetween(lon, lat, simLonOf(c), simLatOf(c));
        if (d > km) continue;
        // Banks of great rivers (level 6+, within 2 cells: the raster runs 1-2 cells off the drawn river) stay open beyond RASCUNHO_BANK_KM.
        if (d > T.RASCUNHO_BANK_KM && riverWithin(g.river, c, 2, T.RASCUNHO_BANK_RIVER)) continue;
        this.blocked[c] = 1;
      }
    }
  }

  private initNascentes(): void {
    const g = this.world.grid;
    const rng = this.rngFor("minguante");
    const ids = g.nascentes.map((n, i) => i);
    // Fisher–Yates: the order in which the Nascentes go dark after 500 a.S. ("uma a uma").
    for (let i = ids.length - 1; i > 0; i--) {
      const j = rng.int(0, i);
      const t = ids[i];
      ids[i] = ids[j];
      ids[j] = t;
    }
    const fadeYear = new Array<number>(ids.length).fill(0);
    const fading = ids.filter((i) => g.nascentes[i].type !== "cicatriz");
    fading.forEach((idx, k) => {
      fadeYear[idx] = MINGUANTE_YEAR_AS - Math.round((k * 480) / Math.max(1, fading.length));
    });
    g.nascentes.forEach((n, i) => {
      const cell = g.nascenteCell[i] ?? simCellOf(n.lon, n.lat);
      this.nasc.push({
        id: n.id,
        idx: i,
        cell,
        type: n.type,
        lon: n.lon,
        lat: n.lat,
        power: n.power,
        live: 1,
        holder: 0,
        state: "plena",
        relightDay: 0,
        fadeYear: n.type === "cicatriz" ? -1 : fadeYear[i],
        fading: false,
        recent: 0,
        announced: 0,
        announcedDay: 0,
        name: nascenteName({ id: n.id, type: n.type as NascenteType, lon: n.lon, lat: n.lat }, this.loreSeed).full,
      });
      // Settlements within ~1 cell of a Nascente get the lume flag when their polity holds it.
      if (cell >= 0) {
        const x0 = cell % SIM_W;
        const y0 = (cell - x0) / SIM_W;
        for (let dy = -1; dy <= 1; dy++) {
          const y = y0 + dy;
          if (y < 0 || y >= SIM_H) continue;
          for (let dx = -1; dx <= 1; dx++) this.nearNascente[y * SIM_W + ((x0 + dx + SIM_W) % SIM_W)] = i + 1;
        }
      }
    });
  }

  private initErmos(): void {
    const g = this.world.grid;
    const acc = new Map<number, { n: number; x0: number; sx: number; sy: number; cells: number[] }>();
    for (let c = 0; c < SIM_CELLS; c++) {
      const id = g.ermo[c];
      if (!id) continue;
      const x = c % SIM_W;
      const y = (c - x) / SIM_W;
      let a = acc.get(id);
      if (!a) {
        a = { n: 0, x0: x, sx: 0, sy: 0, cells: [] };
        acc.set(id, a);
      }
      let dx = x - a.x0;
      if (dx > SIM_W / 2) dx -= SIM_W;
      if (dx < -SIM_W / 2) dx += SIM_W;
      a.n++;
      a.sx += dx;
      a.sy += y;
      if ((a.n & 3) === 0) a.cells.push(c);
    }
    const ids = [...acc.keys()].sort((a, b) => a - b);
    let rid = 1;
    const usedKinds = new Map<RascunhoKind, number>();
    for (const id of ids) {
      const a = acc.get(id)!;
      const cx = (a.x0 + a.sx / a.n + SIM_W * 2) % SIM_W;
      const cy = a.sy / a.n;
      const lon = -180 + ((cx + 0.5) * 360) / SIM_W;
      const lat = 90 - ((cy + 0.5) * 180) / SIM_H;
      const name = `Ermo de ${regionLanguage(lon, lat, this.loreSeed).name(`ermo:${id}`)}`;
      this.ermos.push({ id, name, lon, lat, cells: a.n });
      // Rascunhos fixed in the Ermo (1–3, spread ≥ 500 km apart), kind by the local land.
      const rng = this.rngFor("rascunho", id);
      const want = clamp(Math.round(a.n / 450), 1, 3);
      const placed: number[] = [];
      const placedKinds: RascunhoKind[] = [];
      for (let t = 0; t < 60 && placed.length < want && a.cells.length; t++) {
        const c = a.cells[rng.int(0, a.cells.length - 1)];
        if (placed.some((p) => kmBetween(simLonOf(p), simLatOf(p), simLonOf(c), simLatOf(c)) < 500)) continue;
        placed.push(c);
        const kind = this.rascunhoKindAt(c, rng, usedKinds, placedKinds);
        placedKinds.push(kind);
        usedKinds.set(kind, (usedKinds.get(kind) ?? 0) + 1);
        const rlon = simLonOf(c) + rng.range(-0.15, 0.15);
        const rlat = simLatOf(c) + rng.range(-0.15, 0.15);
        const nm = rascunhoName(kind, `${id}:${rid}`, rlon, rlat, this.loreSeed);
        const label = RASCUNHO_LABEL[kind];
        this.rascunhos.push({
          id: rid++,
          kind,
          name: `${label.article} ${label.name} de ${nm.personal}`,
          lon: rlon,
          lat: rlat,
          ermoId: id,
          headingDeg: Math.floor(rng.next() * 360),
          sizeKm: kind === "ilhamar" ? 70 : kind === "serpe" ? 55 : kind === "colosso" ? 42 : kind === "vurme" ? 38 : 34,
        });
      }
    }
  }

  /** Kind by the land (volcano → Vurme, heights → Colosso, coast/great river → Serpe/Ilhamar, cold → Lobos), varied. */
  private rascunhoKindAt(c: number, rng: Rng, used: Map<RascunhoKind, number>, here: readonly RascunhoKind[]): RascunhoKind {
    const g = this.world.grid;
    const lon = simLonOf(c);
    const lat = simLatOf(c);
    const score: Record<RascunhoKind, number> = { serpe: 0.4, colosso: 0.4, vurme: 0.2, lobos: 0.4, ilhamar: 0.1 };
    for (const n of g.nascentes) if (n.type === "fornalha" && kmBetween(lon, lat, n.lon, n.lat) < 600) score.vurme += 2;
    if (g.terrain[c] === TERRAIN.mountain || g.terrain[c] === TERRAIN.hills || g.slope[c] > 30) score.colosso += 1.6;
    if (g.coastKm[c] < 90) {
      score.serpe += 1.2;
      score.ilhamar += 1.1;
    }
    if (g.river[c] >= 5) score.serpe += 1;
    if (g.tempC[c] < 3 || g.terrain[c] === TERRAIN.tundra) score.lobos += 1;
    if (g.terrain[c] === TERRAIN.forest) score.colosso += 0.5;
    const kinds = ["serpe", "colosso", "vurme", "lobos", "ilhamar"] as const;
    const w = kinds.map((k) => Math.max(0.02, score[k] / (1 + 1.2 * (used.get(k) ?? 0)) * (here.includes(k) ? 0.15 : 1)));
    return rng.weighted(kinds, w);
  }

  // =============================================================================================
  // Entities
  // =============================================================================================

  private newCulture(parentId: number, lang: LangRec | null, lon: number, lat: number, day: number, color: Oklch, rng: Rng): Culture {
    const id = this.nextCulture++;
    const L = lang ?? createRootLanguage(this.nextLanguage++, rootSeedFor(this.base, id), day);
    if (!lang) this.langs.push(L);
    const col = fitGamut(color);
    const info: CultureInfo = {
      id,
      parentId,
      languageId: L.id,
      name: L.people,
      adjective: L.adjective,
      color: oklchToRgb(col),
      hearthLon: lon,
      hearthLat: lat,
      bornDay: day,
    };
    void rng;
    const c: Culture = { id, parentId, lang: L, color: col, rgb: info.color, hearthLon: lon, hearthLat: lat, born: day, info };
    this.cultures.push(c);
    this.cultureById.set(id, c);
    this.culturesRev++;
    return c;
  }

  culture(id: number): Culture | undefined {
    return this.cultureById.get(id);
  }

  private createPolity(o: {
    rng: Rng;
    day: number;
    parent: Polity | null;
    culture: number;
    stage: PolityStage;
    birth: BirthKind;
    style: NameStyle;
    root: string;
    ordinal?: number;
    colorBase: Oklch | null;
    hue: [number, number];
    flag: ReturnType<typeof newFlag>;
    near?: { lon: number; lat: number };
    /** Nume to worship (default: the parent's). */
    nume?: number;
  }): Polity {
    const id = this.nextPolity++;
    // Names stay unique on the map: a root (a colony's root is its whole short name) worn by another living
    // polity, or once worn by another lineage, is replaced by a fresh word of the culture's
    // language. Heirs (ordinal ≥ 2) keep their house's name on purpose ("Segundo Reino de …")
    // unless another living polity (not the falling mother) still wears it.
    const lineageId = o.parent ? o.parent.lineage : id;
    const heir = (o.ordinal ?? 0) >= 2;
    const lang = this.cultureById.get(o.culture)?.lang;
    if (lang && (this.nameTaken(o.root, o.style, lineageId, heir ? o.parent : null) || !acceptableRoot(o.root))) {
      o.ordinal = 0;
      for (let k = 0; k < 6; k++) {
        o.root = word(lang, `p:${id}:${k}`);
        if (!this.nameTaken(o.root, o.style, lineageId, null) && acceptableRoot(o.root)) break;
      }
    }
    const nearPt = o.near ?? (o.parent?.capital ? { lon: o.parent.capital.lon, lat: o.parent.capital.lat } : null);
    const neighbours: Oklch[] = [];
    if (nearPt) {
      for (const q of this.alive) {
        if (!q.capital || q.died) continue;
        if (kmBetween(nearPt.lon, nearPt.lat, q.capital.lon, q.capital.lat) < 1400) neighbours.push(q.color);
      }
    }
    const color = pickColor(o.rng, o.colorBase, o.hue[0], o.hue[1], neighbours);
    const variant = o.rng.int(0, 3);
    const ordinal = o.ordinal ?? 0;
    const n = composeName(o.root, o.stage, o.style, variant, ordinal, yearOf(o.day));
    const cult = this.cultureById.get(o.culture);
    const p: Polity = {
      id,
      parentId: o.parent?.id ?? 0,
      lineage: o.parent ? o.parent.lineage : id,
      culture: o.culture,
      nume: o.nume ?? o.parent?.nume ?? 0,
      stage: o.stage,
      birth: o.birth,
      born: o.day,
      died: 0,
      root: o.root,
      style: o.style,
      variant,
      ordinal,
      name: n.name,
      article: n.article,
      color,
      rgb: oklchToRgb(color),
      flag: o.flag,
      capital: null,
      settlements: [],
      pop: 0,
      urban: 0,
      rural: 0,
      area: 0,
      fert: 0,
      lume: 0,
      lumeIncome: 0,
      lumeYear: 0,
      legitimacy: o.birth === "seed" ? 55 : o.birth === "secession" ? 68 : o.birth === "tribalUnion" ? 66 : 60,
      cohesion: o.birth === "collapse" ? 55 : 70,
      unrest: 0,
      capacity: T.CAPACITY_SETTLEMENTS[POLITY_STAGE_INDEX[o.stage]],
      overext: 0,
      cultures: 1,
      literate: o.parent?.literate ?? false,
      lastExodus: o.day,
      lastColony: o.day,
      lastConquest: o.day,
      lastSplit: o.day,
      travelKey: -1,
      dynastyDay: o.day,
      foreignCells: 0,
      hold: new Map(),
      unrestAnnounced: false,
      unrestDay: -99999,
      stageDay: o.day,
      secessionsWeathered: 0,
      vigor: 1,
      refArea: 0,
      refSettlements: 0,
      shapeDay: o.day,
      events: [],
      daughters: [],
      info: null as unknown as PolityInfo,
    };
    void cult;
    p.info = {
      id,
      parentId: p.parentId,
      lineageId: p.lineage,
      cultureId: p.culture,
      languageId: cult?.lang.id ?? 0,
      numeId: p.nume,
      stage: p.stage,
      birth: p.birth,
      bornDay: p.born,
      root: p.root,
      name: p.name,
      shortName: p.root,
      color: p.rgb,
      colorOklch: p.color,
      flag: p.flag,
      capitalId: 0,
      capitalLon: 0,
      capitalLat: 0,
      pop: 0,
      area: 0,
      settlements: 0,
      lume: 0,
      lumeIncome: 0,
      legitimacy: p.legitimacy,
      cohesion: p.cohesion,
      unrest: 0,
      label: null,
    };
    if (id > MAX_POLITY_ID) throw new Error("sim-society: polity ids exhausted");
    this.pol.set(id, p);
    this.alive.push(p);
    this.classDirty = true;
    this.polCulture[id] = p.culture;
    if (o.parent) {
      o.parent.daughters.push(id);
      const ls = this.lin(p.lineage);
      ls.daughters++;
    } else this.lin(id);
    this.rootUses.set(o.root, (this.rootUses.get(o.root) ?? 0) + 1);
    const sn = short(p);
    if (!this.shortLineage.has(sn)) this.shortLineage.set(sn, p.lineage);
    if (o.birth !== "seed") this.births[o.birth] = (this.births[o.birth] ?? 0) + 1;
    if (p.nume) {
      const nu = this.numes.find((x) => x.id === p.nume);
      if (nu && !nu.polityIds.includes(id)) {
        nu.polityIds.push(id);
        this.culturesRev++;
      }
    }
    return p;
  }

  private lin(id: number): LineageStats {
    let l = this.lineage.get(id);
    if (!l) {
      l = {
        sangue: 0,
        terra: 0,
        daughters: 0,
        cities: 0,
        numes: 0,
        events: 0,
        secessionsWeathered: 0,
        cohesionYears: 0,
        bestId: id,
        bestScore: 0,
        milestones: [],
        milestoneTypes: new Map(),
      };
      this.lineage.set(id, l);
    }
    return l;
  }

  /** Would `root` (in `style`) repeat the short name of another living polity or another lineage? */
  private nameTaken(root: string, _style: NameStyle, lineage: number, except: Polity | null): boolean {
    const sn = root;
    const owner = this.shortLineage.get(sn);
    if (owner !== undefined && owner !== lineage) return true;
    for (const q of this.alive) if (!q.died && q !== except && short(q) === sn) return true;
    return false;
  }

  /** A colony's short name from its mother's root and the site (GDD §6c: no generic "Nova X"). */
  private colonyRootAt(m: Polity, cell: number, lon: number, lat: number, srcCoastal: boolean): string {
    const g = this.world.grid;
    const t = g.terrain[cell];
    const cap = m.capital ?? { lon, lat };
    const dLon = wrapDLon(lon - cap.lon);
    const dLat = lat - cap.lat;
    const lang = this.cultureById.get(m.culture)!.lang;
    const id = this.nextPolity;
    return colonyRoot(
      m.root,
      () => word(lang, `p:${id}`),
      {
        coastal: g.coastKm[cell] < 25,
        river: g.river[cell] >= 4,
        highland: t === TERRAIN.mountain || t === TERRAIN.hills || g.elevM[cell] > 1200,
        marsh: t === TERRAIN.marsh,
        arid: t === TERRAIN.desert,
        forest: t === TERRAIN.forest,
        cold: g.tempC[cell] < 2 || t === TERRAIN.tundra,
        overSea: srcCoastal && kmBetween(cap.lon, cap.lat, lon, lat) > 900,
        dLat,
        dLon,
      },
      mixSeed(this.loreSeed, "colony", id, m.id),
    );
  }

  private rename(p: Polity): ComposedName {
    const n = composeName(p.root, p.stage, p.style, p.variant, p.ordinal, yearOf(p.born));
    p.name = n.name;
    p.article = n.article;
    return n;
  }

  private nm(p: Polity): ComposedName {
    return composeName(p.root, p.stage, p.style, p.variant, p.ordinal, yearOf(p.born));
  }

  private styleAt(cell: number, mobile: boolean): number {
    if (mobile) return STYLE.hide;
    const g = this.world.grid;
    const k = g.koppen[cell];
    const t = g.terrain[cell];
    if (k >= 4 && k <= 7) return STYLE.adobe;
    if (t === TERRAIN.marsh || ((k === 1 || k === 2) && g.river[cell] >= 3)) return STYLE.stilts;
    if (t === TERRAIN.mountain || t === TERRAIN.hills || g.elevM[cell] > 1600) return STYLE.stone;
    if (g.tempC[cell] < 1 || t === TERRAIN.tundra || k >= 29) return STYLE.hide;
    if (k === 3 || (g.river[cell] >= 7 && g.coastKm[cell] < 80)) return STYLE.reed;
    return STYLE.timber;
  }

  private envAt(cell: number): FlagEnv {
    const g = this.world.grid;
    if (this.nearNascente[cell]) return "lume";
    if (g.coastKm[cell] < 40) return "coast";
    if (g.river[cell] >= 5) return "river";
    const t = g.terrain[cell];
    if (t === TERRAIN.mountain || t === TERRAIN.hills) return "mountain";
    if (t === TERRAIN.desert) return "desert";
    if (g.tempC[cell] < 3 || t === TERRAIN.tundra) return "cold";
    if (t === TERRAIN.forest) return "forest";
    const k = g.koppen[cell];
    if (k === 6 || k === 7) return "steppe";
    return "plain";
  }

  private addSettlement(p: Polity, lon: number, lat: number, pop: number, day: number, mobile: boolean, capital = false): Settlement {
    const cell = simCellOf(lon, lat);
    const id = this.nextSettlement++;
    const cult = this.cultureById.get(p.culture)!;
    const s: Settlement = {
      id,
      cell,
      lon,
      lat,
      stage: 0,
      pop,
      cap: pop,
      polity: p.id,
      culture: this.cultureField[cell] || p.culture,
      style: this.styleAt(cell, mobile),
      flags: 0,
      founded: day,
      name: word(cult.lang, `s:${id}`),
      loyalty: 70,
      lowMonths: 0,
      days: 0,
      capKm: 0,
      capKmOf: -1,
      mobile,
      homeLon: lon,
      homeLat: lat,
      tLon: lon,
      tLat: lat,
      trek: 0,
      nextRoam: day + 30 + (id % 60),
      grewYear: 99999,
      alive: true,
      foundLineage: p.lineage,
      calmUntil: 0,
      relief: false,
      push: [0, 0, 0, 0, 0, 0],
      rising: 0,
    };
    s.stage = this.stageForPop(pop, 0);
    if (mobile) s.stage = 0;
    this.setl.push(s);
    this.setlRev++;
    this.mobileDirty = true;
    this.emitDirty = true;
    this.setlById.set(id, s);
    if (!this.occ[cell]) this.occ[cell] = id;
    p.settlements.push(s);
    if (capital || !p.capital) p.capital = s;
    this.nameLog.push({ id, name: s.name });
    this.lin(p.lineage).cities++;
    return s;
  }

  private stageForPop(pop: number, cur: number): SettlementStage {
    let s = cur;
    while (s < 4 && pop >= SETTLEMENT_STAGE_POP[s + 1]) s++;
    while (s > 0 && pop < SETTLEMENT_STAGE_POP[s] * T.STAGE_DOWN_FACTOR) s--;
    return s as SettlementStage;
  }

  private moveSettlement(s: Settlement, to: Polity): void {
    // GDD §6f: a town changes hands with its whole territory (only towns are conquered).
    if (!s.mobile && this.terrBuilt && to.id !== s.polity) {
      const cells = this.terr.cellsOwnedBy(s, s.polity);
      if (!cells.includes(s.cell) && this.world.field.owner[s.cell] === s.polity) cells.push(s.cell);
      if (cells.length) this.world.field.assign(cells, cells.length, to.id, 35);
    }
    const from = this.pol.get(s.polity);
    if (from) {
      const i = from.settlements.indexOf(s);
      if (i >= 0) from.settlements.splice(i, 1);
      if (from.capital === s) from.capital = this.largest(from.settlements);
    }
    s.polity = to.id;
    s.loyalty = Math.max(s.loyalty, 60);
    s.lowMonths = 0;
    s.relief = false;
    // Keep id order inside the polity list.
    let k = to.settlements.length;
    while (k > 0 && to.settlements[k - 1].id > s.id) k--;
    to.settlements.splice(k, 0, s);
    if (!to.capital) to.capital = s;
  }

  private largest(list: readonly Settlement[]): Settlement | null {
    let best: Settlement | null = null;
    for (const s of list) if (!best || s.pop > best.pop) best = s;
    return best;
  }

  private killSettlement(s: Settlement): void {
    // GDD §6f: its cells go to the nearest own town in reach, or back to no one.
    const cells = !s.mobile && this.terrBuilt ? this.terr.cellsOf(s.id) : null;
    s.alive = false;
    if (this.occ[s.cell] === s.id) this.occ[s.cell] = 0;
    const p = this.pol.get(s.polity);
    if (p) {
      const i = p.settlements.indexOf(s);
      if (i >= 0) p.settlements.splice(i, 1);
      if (p.capital === s) p.capital = this.largest(p.settlements);
    }
    if (cells && cells.length) this.terr.fixOrphans(cells);
  }

  private killPolity(p: Polity, day: number): void {
    if (p.died) return;
    p.died = day || 1;
    this.world.field.release(p.id);
    this.aliveDirty = true;
    this.classDirty = true;
    for (const nu of this.numes) {
      const i = nu.polityIds.indexOf(p.id);
      if (i >= 0) {
        nu.polityIds.splice(i, 1);
        this.culturesRev++;
      }
    }
  }

  private refreshAlive(): void {
    if (this.aliveDirty) {
      this.alive = this.alive.filter((p) => !p.died);
      this.aliveDirty = false;
    }
    // compact settlements
    this.mobileDirty = true;
    let w = 0;
    for (let i = 0; i < this.setl.length; i++) {
      const s = this.setl[i];
      if (s.alive) this.setl[w++] = s;
      else this.setlById.delete(s.id);
    }
    this.setl.length = w;
  }

  // =============================================================================================
  // Chronicle
  // =============================================================================================

  private emit(
    day: number,
    type: ChronicleEventType,
    importance: 0 | 1 | 2 | 3,
    category: NoticeCategory,
    actors: Polity[],
    place: Place,
    causes: ChronicleCause[],
    title: string,
    text: string,
  ): ChronicleEvent {
    const lineages: number[] = [];
    for (const a of actors) if (!lineages.includes(a.lineage)) lineages.push(a.lineage);
    const e: ChronicleEvent = {
      id: this.nextEvent++,
      day,
      yearAS: yearOf(day),
      type,
      actors: actors.map((a) => a.id),
      actorNames: actors.map((a) => a.name),
      lineages,
      place,
      causes: causes.slice().sort((a, b) => b.weight - a.weight),
      title: fitTitle(title),
      text,
      importance,
      category,
    };
    this.pendingEvents.push(e);
    for (const a of actors) {
      a.events.unshift(e.id);
      if (a.events.length > 20) a.events.length = 20;
    }
    for (const l of lineages) {
      const ls = this.lin(l);
      ls.events++;
      this.milestone(ls, e);
    }
    return e;
  }

  /** Keep the lineage's life story for the Year-0 folio: firsts and great turns, never trivia. */
  private milestone(l: LineageStats, e: ChronicleEvent): void {
    const cap = MILESTONE_TYPE_CAP[e.type];
    if (cap === undefined) return;
    const used = l.milestoneTypes.get(e.type) ?? 0;
    // Importance-3 events (kingdom/empire births and falls) always make the story; the rest by quota.
    if (used >= cap && e.importance < 3) return;
    l.milestoneTypes.set(e.type, used + 1);
    l.milestones.push({ day: e.day, importance: e.importance + (used === 0 ? 1 : 0), text: e.text });
    if (l.milestones.length > MILESTONE_KEEP) {
      // Drop the least important (latest on ties) but never the first entry (the founding).
      let worst = 1;
      for (let i = 2; i < l.milestones.length; i++) if (l.milestones[i].importance <= l.milestones[worst].importance) worst = i;
      l.milestones.splice(worst, 1);
    }
  }

  private placeOf(p: Polity): Place {
    const c = p.capital;
    return c ? { lon: c.lon, lat: c.lat, name: c.name } : { lon: 0, lat: 0, name: "" };
  }

  private causeText(c: ChronicleCause[], n = 2): string {
    const top = c
      .slice()
      .sort((a, b) => b.weight - a.weight)
      .slice(0, n)
      .map((x) => x.text);
    return joinPt(top);
  }

  // =============================================================================================
  // Daily: band roaming, exodus treks, the Silêncio
  // =============================================================================================

  daily(day: number): void {
    if (this.ended) return;
    if (day >= SILENCE_DAY) {
      this.emitDirty = true;
      this.mobileDirty = true;
      this.silence(day);
      return;
    }
    const g = this.world.grid;
    if (this.mobileDirty) {
      this.mobileList = this.setl.filter((s) => s.mobile && s.alive);
      this.mobileDirty = false;
    }
    const mobiles = this.mobileList;
    for (let i = 0; i < mobiles.length; i++) {
      const s = mobiles[i];
      if (!s.mobile || !s.alive) continue;
      if (!s.trek && day >= s.nextRoam && !(this.playerCtl.size && this.playerCtl.has(s.polity))) {
        const rng = this.rngFor("roam", s.id, day);
        s.nextRoam = day + rng.int(55, 125);
        let bestF = -1;
        let bl = s.homeLon;
        let bt = s.homeLat;
        for (let t = 0; t < 6; t++) {
          const r = rng.next() * T.BAND_ROAM_KM;
          const a = rng.next() * 360;
          const [lon, lat] = offsetKm(s.homeLon, s.homeLat, r * dcosDeg(a), r * dsinDeg(a));
          const c = simCellOf(lon, lat);
          if (!g.playable[c] || this.blocked[c] || g.land[c] < 140) continue;
          const f = g.fertility[c] + rng.next() * 0.08;
          if (f > bestF) {
            bestF = f;
            bl = lon;
            bt = lat;
          }
        }
        s.tLon = bl;
        s.tLat = bt;
        const homeF = g.fertility[simCellOf(s.homeLon, s.homeLat)];
        if (bestF > homeF + 0.04 && rng.chance(0.3)) {
          s.homeLon = bl;
          s.homeLat = bt;
        }
      }
      const speed = s.trek || T.BAND_SPEED_KM_DAY;
      const cosL = Math.max(0.05, dcosDeg(s.lat));
      const dx = wrapDLon(s.tLon - s.lon) * KM_PER_DEG * cosL;
      const dy = (s.tLat - s.lat) * KM_PER_DEG;
      const d = Math.sqrt(dx * dx + dy * dy);
      if (d < 0.5) {
        if (s.trek) {
          s.trek = 0;
          s.homeLon = s.tLon;
          s.homeLat = s.tLat;
        }
        continue;
      }
      const step = Math.min(speed, d);
      s.lon = wrapDLon(s.lon + (dx / d) * step / (KM_PER_DEG * cosL));
      s.lat = s.lat + ((dy / d) * step) / KM_PER_DEG;
      const nc = simCellOf(s.lon, s.lat);
      if (nc !== s.cell && !this.occ[nc]) {
        if (this.occ[s.cell] === s.id) this.occ[s.cell] = 0;
        this.occ[nc] = s.id;
        s.cell = nc;
        this.emitDirty = true;
      }
    }
  }

  // =============================================================================================
  // Influence
  // =============================================================================================

  fillEmitters(sink: { push(cell: number, polity: number, power: number): void }): void {
    if (!this.emitDirty) {
      const cells = this.emitCell;
      const pols = this.emitPol;
      const pows = this.emitPow;
      for (let i = 0, n = this.emitN; i < n; i++) sink.push(cells[i], pols[i], pows[i]);
      return;
    }
    this.emitDirty = false;
    let n = 0;
    const alive = this.alive;
    for (let a = 0; a < alive.length; a++) {
      const p = alive[a];
      if (p.died) continue;
      const reach = this.reachOf(p);
      const list = p.settlements;
      const cap = p.capital;
      const vigor = p.vigor;
      const id = p.id;
      for (let i = 0; i < list.length; i++) {
        const s = list[i];
        const mobile = s.mobile;
        let power = mobile ? 25 : EMIT_POWER[s.stage];
        if (s === cap && !mobile) power += 30;
        // Authority: settlements far beyond reach project less (GDD §3 "Autoridade").
        const days = s.days;
        if (days > reach) power *= clamp(1.4 - (0.4 * days) / reach, 0.55, 1);
        // Vigor: strong, young, Lume-fed crowns press their borders outward; tired ones give ground.
        if (!mobile) power *= vigor;
        if (n === this.emitCell.length) this.growEmitters();
        this.emitCell[n] = s.cell;
        this.emitPol[n] = id;
        this.emitPow[n] = power;
        n++;
        sink.push(s.cell, id, power);
      }
    }
    this.emitN = n;
  }

  private growEmitters(): void {
    const c = new Int32Array(this.emitCell.length * 2);
    c.set(this.emitCell);
    this.emitCell = c;
    const p = new Int32Array(this.emitPol.length * 2);
    p.set(this.emitPol);
    this.emitPol = p;
    const w = new Float64Array(this.emitPow.length * 2);
    w.set(this.emitPow);
    this.emitPow = w;
  }

  afterInfluence(day: number): void {
    void day;
    const field = this.world.field;
    const absorbed: [Polity, Polity][] = [];
    const moves: [Settlement, Polity][] = [];
    const fix = this.terrFix;
    const cityOf = this.cityOf;
    field.drainFlips((cell, from, to) => {
      void from;
      if (to && !this.cultureField[cell]) this.cultureField[cell] = this.polCulture[to];
      // GDD §6f: an owner change the territory did not make (whole-realm transfers, a released realm,
      // band roaming) is reconciled with cityOf after the drain.
      if (cityOf[cell] || to) fix.push(cell);
      const sid = this.occ[cell];
      if (!sid || !to) return;
      const s = this.setlById.get(sid);
      if (!s || !s.alive || s.mobile || s.polity === to) return;
      const owner = this.pol.get(s.polity);
      const winner = this.pol.get(to);
      if (!winner || winner.died || !owner || owner.died || winner.stage === "band") return; // bands take no towns
      if (owner.capital === s) {
        // A small polity whose capital falls under a stronger crown is absorbed whole.
        // M2: the player's realm is never absorbed peacefully (Decision 11).
        if (!this.playerCtl.has(owner.id) && owner.settlements.length <= T.ABSORB_MAX_SETTLEMENTS && POLITY_STAGE_INDEX[winner.stage] > POLITY_STAGE_INDEX[owner.stage]) {
          absorbed.push([owner, winner]);
        }
        return;
      }
      // Deferred: moving a town re-assigns its territory, which must not write the journal being drained.
      moves.push([s, winner]);
    });
    for (const [s, winner] of moves) {
      if (!s.alive || winner.died || s.polity === winner.id) continue;
      this.moveSettlement(s, winner);
      this.emitDirty = true;
    }
    if (fix.length) {
      if (this.terrBuilt) {
        // Cells now owned by a settled realm or still carrying a town entry; band-only flips are dropped cheaply.
        const keep: number[] = [];
        const owner = field.owner;
        for (const c of fix) {
          const o = owner[c];
          if (cityOf[c] || (o && this.livePolity(o)?.stage !== "band")) keep.push(c);
        }
        if (keep.length) this.terr.fixOrphans(keep);
      }
      fix.length = 0;
    }
    if (absorbed.length) this.emitDirty = true;
    for (const [owner, winner] of absorbed) {
      if (owner.died || winner.died) continue;
      const at = this.placeOf(owner);
      for (const s of owner.settlements.slice()) this.moveSettlement(s, winner);
      this.polityEnds(owner, day, winner, at);
    }
    if (this.unrestDirty) {
      const flags = field.flags;
      for (const c of this.unrestCells) flags[c] &= ~64;
      this.unrestCells = [];
      for (const s of this.setl) {
        if (!s.alive || s.lowMonths < 1) continue;
        const x0 = s.cell % SIM_W;
        const y0 = (s.cell - x0) / SIM_W;
        for (let dy = -2; dy <= 2; dy++) {
          const y = y0 + dy;
          if (y < 0 || y >= SIM_H) continue;
          for (let dx = -2; dx <= 2; dx++) {
            const c = y * SIM_W + ((x0 + dx + SIM_W) % SIM_W);
            if (field.owner[c] === s.polity) {
              flags[c] |= 64;
              this.unrestCells.push(c);
            }
          }
        }
      }
      this.unrestDirty = false;
    }
  }

  // =============================================================================================
  // Monthly: loyalty, Lume extraction and capture
  // =============================================================================================

  monthly(day: number): void {
    if (this.ended || day >= SILENCE_DAY) return;
    this.travelMonth(day);
    this.territoryMonth(day);
    this.govMonth();
    const g = this.world.grid;
    let anyLow = false;
    this.revoltTop.clear();
    for (const p of this.alive) {
      if (p.died || !p.capital) continue;
      const reach0 = this.reachOf(p);
      const reach1 = reach0 * this.courtMul(p.id);
      const capLinked = g.river[p.capital.cell] >= 3 || g.veio[p.capital.cell] > 40;
      const ai = !this.playerCtl.has(p.id);
      let unrest = 0;
      for (const s of p.settlements) {
        // Loyalty pushes since the last pass → smoothed per cause (tooltip breakdown only).
        const pu = s.push ?? (s.push = [0, 0, 0, 0, 0, 0]);
        for (let k = 0; k < 3; k++) {
          pu[3 + k] = pu[3 + k] * 0.6 + pu[k] * 0.4;
          pu[k] = 0;
        }
        if (s === p.capital || p.settlements.length < 2) {
          s.loyalty = Math.min(100, s.loyalty + 2);
          s.lowMonths = 0;
          continue;
        }
        const d = this.revoltTerms(p, s, reach0, reach1, capLinked, this.termScratch);
        this.noteRevoltTop(s);
        const eq = T.LOYALTY_EQ_BASE + T.LOYALTY_EQ_GAIN * (d - 1.5);
        s.loyalty = clamp(s.loyalty + (eq - s.loyalty) * T.LOYALTY_RATE, 0, 100);
        if ((s.calmUntil ?? 0) > day) {
          // A crushed rising leaves the town quiet for a while (GDD §6f "revolta baixa por um tempo").
          s.loyalty = Math.max(s.loyalty, T.CALM_LOYALTY);
          s.lowMonths = 0;
        } else if (s.loyalty < T.LOYALTY_LOW) {
          s.lowMonths++;
          anyLow = true;
        } else s.lowMonths = Math.max(0, s.lowMonths - 2);
        unrest += Math.max(0, (45 - s.loyalty) / 45);
        if (ai && !s.mobile) {
          // AI administration (GDD §6f "a IA usa as mesmas ferramentas"): tax relief on a red town,
          // off again once it calmed down; a Casa do Governador wanted in far Vilas with no seat near.
          const rv = 100 - s.loyalty;
          if (!s.relief && rv >= T.RELIEF_AI_ON) s.relief = true;
          else if (s.relief && rv <= T.RELIEF_AI_OFF) s.relief = false;
          if (s.stage >= 2 && s.days > reach1 * 0.75 && this.govDays(p, s) < 0) this.govWant.add(s.id);
          else this.govWant.delete(s.id);
        }
      }
      p.unrest = p.settlements.length ? unrest / p.settlements.length : 0;
    }
    if (this.govWant.size) for (const id of this.govWant) if (!this.setlById.get(id)?.alive) this.govWant.delete(id);
    this.risingsMonth(day);
    this.revoltRev++;
    if (anyLow || this.unrestCells.length) this.unrestDirty = true;
    this.lumeMonth(day);
    this.arrivalsMonth(day);
    // Perf (M3): the yearly arrivals roll + its whole-world front scan, amortised into month 4.
    if (MONTH_SLOT[day % DAYS_PER_YEAR] === 4 && day % DAYS_PER_YEAR !== 0) {
      this.arrivalsYear(day, yearOf(day));
      this.emitDirty = true;
      this.refreshAlive();
    }
  }

  // =============================================================================================
  // Revolta (GDD §6f): the per-city equation, administration tools and the deterministic rising
  // =============================================================================================

  /** Orçamento da Corte → crown reach multiplier (BUDGET_DEFAULT 0.6 = × 1; red shrinks, generous grows). */
  private courtMul(polity: number): number {
    const f = this.revoltHooks.courtLevel;
    if (!f) return 1;
    const lv = clamp(f(polity), 0, 1);
    return lv >= 0.6 ? 1 + ((lv - 0.6) / 0.4) * (T.COURT_REACH_MAX - 1) : 1 - ((0.6 - lv) / 0.6) * (1 - T.COURT_REACH_MIN);
  }

  /** Governor seats (finished Casa do Governador, not the capital) of every realm, for this month. */
  private govMonth(): void {
    this.govSeats.clear();
    const f = this.revoltHooks.governorSeat;
    if (!f) return;
    for (const p of this.alive) {
      if (p.died || !p.capital || p.settlements.length < 2) continue;
      let list: Settlement[] | null = null;
      for (const s of p.settlements) {
        if (s === p.capital || s.mobile || s.stage < 2 || !f(s.id)) continue;
        (list ??= []).push(s);
      }
      if (list) this.govSeats.set(p.id, list);
    }
  }

  /** Travel days from the nearest own Casa do Governador within GOVERNOR_KM (−1 = none in reach). */
  private govDays(p: Polity, s: Settlement): number {
    const list = this.govSeats.get(p.id);
    if (!list) return -1;
    let best = -1;
    for (const g of list) {
      if (g.polity !== p.id || !g.alive) continue;
      const km = g === s ? 0 : kmBetween(s.lon, s.lat, g.lon, g.lat);
      if (km > T.GOVERNOR_KM) continue;
      const d = (km / 15) * 1.15;
      if (best < 0 || d < best) best = d;
    }
    return best;
  }

  /** Nearest governor seat of s within GOVERNOR_KM (view). */
  private govSeatOf(p: Polity, s: Settlement): Settlement | null {
    const list = this.govSeats.get(p.id);
    if (!list) return null;
    let best: Settlement | null = null;
    let bk = Infinity;
    for (const g of list) {
      if (g.polity !== p.id || !g.alive) continue;
      const km = g === s ? 0 : kmBetween(s.lon, s.lat, g.lon, g.lat);
      if (km <= T.GOVERNOR_KM && km < bk) {
        bk = km;
        best = g;
      }
    }
    return best;
  }

  /** Men of the polity's own hosts standing in the town (0 without a war module / player). */
  private garrisonOf(polity: number, s: Settlement): number {
    const f = this.revoltHooks.garrison;
    return f ? f(polity, s.lon, s.lat) : 0;
  }

  /**
   * The loyalty equation of a non-capital town (GDD §4 "Lealdade" + §6f administration): returns d
   * (LOYALTY_EQ_BASE + LOYALTY_EQ_GAIN × (d − 1.5) is the equilibrium); `out` gets every term.
   */
  private revoltTerms(p: Polity, s: Settlement, reach0: number, reach1: number, capLinked: boolean, out: Float64Array | null): number {
    const g = this.world.grid;
    const cap = p.capital!;
    const dc = s.days;
    const gd = this.govDays(p, s);
    const days = gd >= 0 ? Math.min(dc, gd) : dc;
    const dist0 = -1.5 * Math.max(0, dc / reach0 - 1);
    const dist1 = -1.5 * Math.max(0, dc / reach1 - 1);
    const dist2 = -1.5 * Math.max(0, days / reach1 - 1);
    const frag = this.polFrag[p.id];
    // Fragmented lands (Old World cluster): far provinces of one crown drift toward their own.
    let span = 0;
    // Poleis: a town on a rugged peninsula / island coast of the dense cluster answers to its own
    // valley first; beyond POLIS_KM from the capital it drifts toward a city-state of its own.
    // Only truly ragged ground makes a polis (2026-12-04): a straight coast (half sea around) no
    // longer counts, only capes, peninsulas, islands and ranges; a town tied to the capital by river,
    // Veio or Crown route feels half the pull.
    const river = capLinked && (g.river[s.cell] >= 3 || g.veio[s.cell] > 40);
    const routed = river || (this.revoltHooks.routeLinked ? this.revoltHooks.routeLinked(s.id) : false);
    const polis = this.ragged(s.cell) * this.density[s.cell];
    if (frag > 0.05 || polis > T.POLIS_MIN) {
      // Distance to the capital, cached per capital (both fixed unless a camp roams).
      if (s.capKmOf !== cap.id || s.mobile || cap.mobile) {
        s.capKm = kmBetween(s.lon, s.lat, cap.lon, cap.lat);
        s.capKmOf = cap.id;
      }
      span = T.FRAG_SPAN_LOYALTY * frag * Math.max(0, s.capKm / T.FRAG_SPAN_KM - 1);
      if (polis > T.POLIS_MIN) {
        const far = Math.min(2, Math.max(0, s.capKm / T.POLIS_KM - 1));
        const pull = Math.min(1, polis / T.POLIS_FULL) * (routed ? 0.5 : 1);
        // Rugged both ends (island, cape or range between them): the valley answers to itself.
        const split = this.ragged(cap.cell) > 0.3 && this.ragged(s.cell) > 0.3 ? T.POLIS_SPLIT_LOYALTY : 0;
        span += (T.POLIS_LOYALTY + split) * pull * far;
      }
    }
    const linked = routed ? T.ROUTE_LINK_LOYALTY : 0;
    const culture = -0.8 * T.CULTURE_LOYALTY_WEIGHT * this.cultDist(s.culture, p.culture);
    const legit = 0.04 * p.legitimacy;
    const over = -0.5 * p.overext;
    const war = this.warTerms ? this.warTerms(p.id, s.id, s.cell) : 0;
    const men = this.garrisonOf(p.id, s);
    if (men > 0) this.garrMonth.set(s.id, men);
    else this.garrMonth.delete(s.id);
    const gar = men >= 100 ? Math.min(T.GARRISON_MAX, T.GARRISON_BASE + (men / 1000) * T.GARRISON_PER_1000) : 0;
    const relief = s.relief ? T.RELIEF_LOYALTY : 0;
    if (out) {
      out[REVOLT_TERM.distance] = dist0;
      out[REVOLT_TERM.court] = dist1 - dist0;
      out[REVOLT_TERM.governor] = dist2 - dist1;
      out[REVOLT_TERM.culture] = culture;
      out[REVOLT_TERM.legitimacy] = legit;
      out[REVOLT_TERM.overext] = over;
      out[REVOLT_TERM.frag] = -span;
      out[REVOLT_TERM.link] = linked;
      out[REVOLT_TERM.war] = war;
      out[REVOLT_TERM.garrison] = gar;
      out[REVOLT_TERM.relief] = relief;
    }
    return dist2 + culture + legit + over - span + linked + war + gar + relief;
  }

  /**
   * View only: the two biggest causes raising a town's revolt (plate tooltip), from the terms the
   * equation pass just wrote into termScratch and the smoothed pushes. Never read by the sim.
   */
  private noteRevoltTop(s: Settlement): void {
    const tv = this.termScratch;
    const G = T.LOYALTY_EQ_GAIN;
    let a = 255;
    let av = 1.5;
    let b = 255;
    let bv = 1.5;
    const consider = (code: number, pts: number) => {
      if (pts > av) {
        b = a;
        bv = av;
        a = code;
        av = pts;
      } else if (pts > bv) {
        b = code;
        bv = pts;
      }
    };
    for (let k = 0; k < REVOLT_TERMS; k++) consider(k, -tv[k] * G);
    const pu = s.push;
    if (pu) for (let k = 0; k < 3; k++) consider(REVOLT_TERMS + k, -pu[3 + k] / T.LOYALTY_RATE);
    if (a === 255) this.revoltTop.delete(s.id);
    else this.revoltTop.set(s.id, a | (b << 8));
  }

  /** Revolt % of a live town (0 for a capital or a lone camp: never rises). */
  private revoltOf(s: Settlement): number {
    return Math.round(clamp(100 - s.loyalty, 0, 100));
  }

  /**
   * GDD §6f "Levante": a town critical for RISE_MONTHS rises (no roll), at most one rising per crown a
   * month. Fixed order (alive list, then the most months critical, the most people, the lowest id).
   */
  private risingsMonth(day: number): void {
    let list: Polity[] | null = null;
    for (const m of this.alive) {
      if (m.died || !m.capital || m.stage === "band" || m.settlements.length < 2) continue;
      for (const s of m.settlements)
        if (s !== m.capital && !s.mobile && s.lowMonths >= T.RISE_MONTHS) {
          (list ??= []).push(m);
          break;
        }
    }
    if (!list) return;
    for (const m of list) {
      if (m.died || !m.capital || m.settlements.length < 2) continue;
      if ((day - m.born) / DAYS_PER_YEAR < T.MIN_POLITY_YEARS) continue;
      let origin: Settlement | null = null;
      for (const s of m.settlements) {
        if (s === m.capital || s.mobile || s.lowMonths < T.RISE_MONTHS || (s.calmUntil ?? 0) > day) continue;
        if (!origin || s.lowMonths > origin.lowMonths || (s.lowMonths === origin.lowMonths && (s.pop > origin.pop || (s.pop === origin.pop && s.id < origin.id)))) origin = s;
      }
      if (!origin) continue;
      // No room for another realm: the town keeps simmering (months keep counting) until there is.
      if (this.alive.length >= T.MAX_ALIVE || this.roomLeft(origin.cell) <= 0) continue;
      this.rise(m, origin, day);
    }
  }

  private rise(m: Polity, origin: Settlement, day: number): void {
    const year = yearOf(day);
    const rebelCult = origin.culture || m.culture;
    const grp: Settlement[] = [origin];
    const why: string[] = [];
    const from: Settlement[] = [origin];
    const kmOf: number[] = [0];
    // Neighbours join by reason (GDD §6f): high revolt, close to a risen town, no own garrison; kin of
    // the rebels join at a lower revolt. Flood from every town that rose, in id order.
    for (let k = 0; k < grp.length; k++) {
      const a = grp[k];
      for (const s of m.settlements) {
        if (s === m.capital || s.mobile || grp.includes(s) || (s.calmUntil ?? 0) > day) continue;
        const rv = this.revoltOf(s);
        const kin = s.culture === rebelCult;
        if (rv < (kin ? T.JOIN_REVOLT_KIN : T.JOIN_REVOLT)) continue;
        const km = kmBetween(a.lon, a.lat, s.lon, s.lat);
        if (km > T.JOIN_KM) continue;
        if (this.garrisonOf(m.id, s) > 0) continue;
        if (grp.length + 1 >= m.settlements.length) break; // the crown keeps at least its capital
        grp.push(s);
        from.push(a);
        kmOf.push(km);
      }
    }
    const mn = this.nm(m);
    const causes = this.risingCauses(m, origin);
    why.push(this.causeText(causes));
    for (let i = 1; i < grp.length; i++) {
      const s = grp[i];
      const parts = [`revolta de ${this.revoltOf(s)}%`, `a ${Math.round(kmOf[i])} km de ${from[i].name}`, "sem guarnição"];
      if (s.culture === rebelCult) parts.push("a mesma gente dos rebeldes");
      why.push(parts.join(", "));
    }
    // Rebel host: 5–20 % of each risen town's people by the strength of its revolt; a garrison in the
    // town that rose first shrinks it.
    const draws: number[] = [];
    let men = 0;
    for (const s of grp) {
      const rv = this.revoltOf(s);
      const f = T.RISING_HOST_MIN + (T.RISING_HOST_MAX - T.RISING_HOST_MIN) * clamp((rv - T.REVOLT_CRIT) / (100 - T.REVOLT_CRIT), 0, 1);
      let n = s.pop * f;
      if (s === origin) n /= 1 + this.garrisonOf(m.id, s) / 1000;
      n = Math.floor(Math.min(n, 0.3 * s.pop));
      if (n <= 0) continue;
      draws.push(s.id, n);
      men += n;
    }
    if (men > T.RISING_HOST_MAX_MEN) {
      const k = T.RISING_HOST_MAX_MEN / men;
      men = 0;
      for (let i = 1; i < draws.length; i += 2) {
        draws[i] = Math.floor(draws[i] * k);
        men += draws[i];
      }
    }
    if (men < T.RISING_HOST_MIN_MEN) men = Math.min(T.RISING_HOST_MIN_MEN, Math.floor(0.3 * origin.pop));
    // The rebel realm (same identity machinery as the old secession: name, flag, culture, Nume).
    const rng = this.rngFor("rising", m.id, origin.id, day);
    const cult = this.cultureById.get(rebelCult) ?? this.cultureById.get(m.culture)!;
    const rebel = this.createPolity({
      rng,
      day,
      parent: m,
      culture: cult.id,
      stage: grp.reduce((t, g) => t + g.pop, 0) >= T.CHIEFDOM_POP / 2 ? "chiefdom" : "tribe",
      birth: "secession",
      style: "free",
      root: origin.name,
      colorBase: m.color,
      hue: [24, 44],
      flag: rebelFlag(rng, m.flag, this.envAt(origin.cell), year > T.TOTEMIC_UNTIL_YEAR_AS),
      near: { lon: origin.lon, lat: origin.lat },
      nume: cult.id !== m.culture ? 0 : m.nume,
    });
    const id = this.nextRising++;
    for (const s of grp) {
      this.moveSettlement(s, rebel);
      s.loyalty = 70;
      s.lowMonths = 0;
      s.rising = id;
    }
    rebel.capital = origin;
    rebel.risingOf = id;
    m.legitimacy = Math.max(0, m.legitimacy - 4);
    m.cohesion = Math.max(0, m.cohesion - 6);
    m.unrestAnnounced = false;
    this.aggregate(rebel);
    this.aggregate(m);
    if (m.nume && cult.id !== m.culture && cult.parentId === m.culture) this.numeFollows(rebel, m.nume, cult, day, year);
    const wars = this.warsEnabled;
    const rec: RisingRec = { id, rebel: rebel.id, parent: m.id, day, origin: origin.id, towns: grp.map((s) => s.id), why, men, draws, state: wars ? 0 : 2, warId: 0 };
    this.risings.push(rec);
    if (wars) this.risingQueue.push(id);
    const leader = personName(cult.lang, `rebel:${rebel.id}`);
    const rn = this.nm(rebel);
    const mine = this.playerCtl.has(m.id);
    const imp: 2 | 3 = mine || POLITY_STAGE_INDEX[m.stage] >= 3 ? 3 : 2;
    const joined = grp.slice(1).map((s, i) => `${s.name} (${why[i + 1]})`);
    const ev = this.emit(
      day,
      "secession",
      imp,
      "revolt",
      [rebel, m],
      { lon: origin.lon, lat: origin.lat, name: origin.name },
      causes,
      fitTitle(`Levante em ${origin.name}`, "Um levante"),
      `${yearPhrase(year)}, ${origin.name}, ${why[0]}, levantou-se sob ${leader} contra ${withArticle(mn)} e proclamou ${withArticle(rn)}.` +
        (joined.length ? ` ${joined.length > 1 ? "Aderiram" : "Aderiu"} ${joinPt(joined)}.` : " Nenhuma cidade vizinha aderiu.") +
        (wars ? ` Começa a Guerra de Independência${men > 0 ? `: a hoste rebelde reúne ${popPt(men)} homens` : ""}.` : ""),
    );
    this.pendingTransfers.push({
      kind: "crack",
      day,
      polityId: rebel.id,
      fromIds: [m.id],
      lon: origin.lon,
      lat: origin.lat,
      radiusKm: Math.round(40 + 30 * Math.sqrt(grp.length)),
      eventId: ev.id,
    });
    m.secessionsWeathered++;
    this.lin(m.lineage).secessionsWeathered++;
    this.emitDirty = true;
  }

  /** Why a town rose (Chronicle causes), from its equation terms. */
  private risingCauses(m: Polity, s: Settlement): ChronicleCause[] {
    const causes: ChronicleCause[] = [];
    const reach = this.reachOf(m) * this.courtMul(m.id);
    if (s.days > reach) causes.push({ kind: "distance", text: `a ${Math.round(s.days)} dias de viagem da capital`, weight: 0.4 + Math.min(0.6, s.days / reach / 4) });
    if (this.cultDist(s.culture, m.culture) >= 0.4) causes.push({ kind: "culture", text: "de outra fala e outros costumes", weight: 0.75 });
    if (m.overext > 0.1) causes.push({ kind: "overextension", text: `cansada do tributo de ${m.root}`, weight: 0.5 + Math.min(0.4, m.overext) });
    if (m.legitimacy < 40) causes.push({ kind: "legitimacy", text: `descrente da coroa de ${m.root}`, weight: 0.6 });
    const pu = s.push;
    if (pu && pu[3 + PUSH.tax] < -0.05) causes.push({ kind: "tribute", text: "sufocada pelos impostos", weight: 0.55 });
    if (pu && pu[3 + PUSH.sol] < -0.2) causes.push({ kind: "tribute", text: "na fome e na miséria", weight: 0.6 });
    if (!causes.length) causes.push({ kind: "tribute", text: `cansada do tributo de ${m.root}`, weight: 0.5 });
    return causes;
  }

  /** Crown: rising ids waiting for their war of independence (fixed order; empties the queue). */
  drainRisings(): number[] {
    if (!this.risingQueue.length) return [];
    const out = this.risingQueue;
    this.risingQueue = [];
    return out;
  }

  risingRec(id: number): Readonly<RisingRec> | null {
    for (const r of this.risings) if (r.id === id) return r;
    return null;
  }

  /** The crown declared the war of independence (state 1). */
  risingAtWar(id: number, warId: number): void {
    const r = this.risings.find((x) => x.id === id);
    if (!r) return;
    r.state = 1;
    r.warId = warId;
  }

  /**
   * A far (abstract) war of independence: once a month the crown may crush the rising, more likely the
   * more it outnumbers the rebels (no hosts: the M1-style roll).
   */
  risingRoll(id: number, day: number): boolean {
    const r = this.risingRec(id);
    const m = r ? this.livePolity(r.parent) : null;
    const q = r ? this.livePolity(r.rebel) : null;
    if (!r || !m || !q) return false;
    const ratio = m.pop / Math.max(1, q.pop);
    const pr = T.RISING_CRUSH_CHANCE * clamp(Math.sqrt(ratio) / 2, 0.25, 2.5) * clamp(m.cohesion / 60, 0.5, 1.5);
    return this.rngFor("risingRoll", id, day).chance(pr);
  }

  /**
   * End of a rising (GDD §6f "Fim do levante"). "crushed": every town of the rebel realm returns to the
   * crown (calm for CALM_YEARS) and the rebel realm ends. "won": the risen towns stay independent.
   */
  risingResolve(id: number, outcome: "won" | "crushed", day: number): void {
    const r = this.risings.find((x) => x.id === id);
    if (!r || r.state >= 2) return;
    const m = this.livePolity(r.parent);
    const q = this.livePolity(r.rebel);
    const year = yearOf(day);
    for (const sid of r.towns) {
      const s = this.liveSettlement(sid);
      if (s && s.rising === id) s.rising = 0;
    }
    if (outcome === "crushed" && m && m.capital) {
      r.state = 3;
      const at = q && q.capital ? this.placeOf(q) : { lon: 0, lat: 0, name: "" };
      if (q) for (const s of q.settlements.slice()) if (!s.mobile) this.moveSettlement(s, m);
      const back: string[] = [];
      for (const sid of r.towns) {
        const s = this.liveSettlement(sid);
        if (!s || s.polity !== m.id) continue;
        s.calmUntil = day + T.CALM_YEARS * DAYS_PER_YEAR;
        s.loyalty = Math.max(s.loyalty, T.CALM_LOYALTY);
        s.lowMonths = 0;
        back.push(s.name);
      }
      this.aggregate(m);
      const mn = this.nm(m);
      const rn = q ? deName(this.nm(q)) : "dos rebeldes";
      if (q && !q.died && !q.settlements.length) this.polityEnds(q, day, m, at);
      this.emit(
        day,
        "unrest",
        this.playerCtl.has(m.id) ? 3 : 1,
        "revolt",
        q ? [m, q] : [m],
        at.name ? at : this.placeOf(m),
        [{ kind: "fate", text: "o levante foi esmagado", weight: 1 }],
        fitTitle(`${short(m)} esmaga o levante`, "O levante é esmagado"),
        `${yearPhrase(year)}, ${withArticle(mn)} esmagou o levante ${rn}${back.length ? `; ${joinPt(back.slice(0, 4))} ${back.length > 1 ? "voltaram" : "voltou"} à coroa` : ""}, e por anos ninguém ousará se levantar ali.`,
      );
      this.emitDirty = true;
      this.refreshAlive();
      return;
    }
    r.state = 2;
    if (!q) return;
    // GDD §6f: only the risen towns stay free; towns of the crown the rebels took in the war (a cede
    // or capitulation in their favour) go back to the crown.
    if (m && m.capital) {
      let back = false;
      for (const s of q.settlements.slice())
        if (!s.mobile && !r.towns.includes(s.id)) {
          this.moveSettlement(s, m);
          back = true;
        }
      if (back) this.aggregate(m);
      if (q.capital && !q.settlements.includes(q.capital)) q.capital = this.largest(q.settlements);
      if (!q.settlements.length) {
        this.polityEnds(q, day, m, this.placeOf(m));
        this.refreshAlive();
        return;
      }
      this.aggregate(q);
    }
    for (const s of q.settlements) {
      s.loyalty = Math.max(s.loyalty, 70);
      s.lowMonths = 0;
    }
    this.emit(
      day,
      "independence",
      m && this.playerCtl.has(m.id) ? 3 : 2,
      "revolt",
      m ? [q, m] : [q],
      this.placeOf(q),
      [{ kind: "fate", text: "o levante resistiu", weight: 1 }],
      fitTitle(`${short(q)} conquista a independência`, "Uma independência"),
      `${yearPhrase(year)}, ${withArticle(this.nm(q))} resistiu à guerra${m ? ` contra ${withArticle(this.nm(m))}` : ""} e conquistou a independência` +
        (q.settlements.length ? `: ${joinPt(q.settlements.filter((s) => !s.mobile).slice(0, 5).map((s) => s.name))} ${q.settlements.length > 1 ? "ficam livres" : "fica livre"}.` : "."),
    );
  }

  /** Alívio de imposto of a town (order "setTaxRelief"; the AI sets it in the monthly pass). */
  setTaxRelief(id: number, polity: number, on: boolean): boolean {
    const s = this.liveSettlement(id);
    if (!s || s.polity !== polity || s.mobile) return false;
    s.relief = !!on;
    this.revoltRev++;
    return true;
  }

  /** Merge administration hooks (economy, war). */
  setRevoltHooks(h: Partial<RevoltHooks>): void {
    this.revoltHooks = { ...this.revoltHooks, ...h };
  }

  /** AI economy: the town wants a Casa do Governador. */
  governorWanted(id: number): boolean {
    return this.govWant.has(id);
  }

  /** Every settled town's revolt %, flags and critical months (snapshot layer; ascending id). */
  writeRevolt(day: number): CityRevoltBlock {
    // setl keeps creation (= id) order through compaction: no sort needed.
    let n = 0;
    for (const s of this.setl) if (s.alive && !s.mobile && this.pol.get(s.polity)?.stage !== "band") n++;
    const out: CityRevoltBlock = { rev: this.revoltRev, ids: new Int32Array(n), revolt: new Uint8Array(n), flags: new Uint8Array(n), months: new Uint8Array(n), top: new Uint8Array(n * 2).fill(255) };
    let i = 0;
    for (const s of this.setl) {
      if (!s.alive || s.mobile) continue;
      const p = this.pol.get(s.polity);
      if (!p || p.stage === "band") continue;
      const cap = p.capital === s || p.settlements.length < 2;
      const rv = cap ? 0 : this.revoltOf(s);
      let f = 0;
      if (cap) f |= REVOLT_FLAG.capital;
      else if (rv >= T.REVOLT_CRIT) f |= REVOLT_FLAG.imminent;
      else if (rv >= T.REVOLT_RISK) f |= REVOLT_FLAG.risk;
      if (s.rising) f |= REVOLT_FLAG.risen;
      if ((s.calmUntil ?? 0) > day) f |= REVOLT_FLAG.calm;
      if (s.relief) f |= REVOLT_FLAG.relief;
      if (s.stage >= 2) {
        const seats = this.govSeats.get(p.id);
        if (seats && seats.includes(s)) f |= REVOLT_FLAG.governor;
      }
      if (!cap && (this.garrMonth.get(s.id) ?? 0) >= 100) f |= REVOLT_FLAG.garrison;
      out.ids[i] = s.id;
      out.revolt[i] = rv;
      out.flags[i] = f;
      out.months[i] = Math.min(255, s.lowMonths);
      if (!cap) {
        const tp = this.revoltTop.get(s.id);
        if (tp !== undefined) {
          out.top![i * 2] = tp & 255;
          out.top![i * 2 + 1] = (tp >> 8) & 255;
        }
      }
      i++;
    }
    return out;
  }

  /** The revolt tooltip of one town (view only: never writes sim state). */
  revoltView(id: number, day: number): RevoltView | null {
    const s = this.liveSettlement(id);
    const p = s ? this.livePolity(s.polity) : null;
    if (!s || !p || !p.capital || s.mobile) return null;
    const isCap = p.capital === s || p.settlements.length < 2;
    const g = this.world.grid;
    const reach0 = this.reachOf(p);
    const cm = this.courtMul(p.id);
    const reach1 = reach0 * cm;
    const capLinked = g.river[p.capital.cell] >= 3 || g.veio[p.capital.cell] > 40;
    const tv = this.termScratch;
    tv.fill(0);
    const capKm = s.capKm;
    const capKmOf = s.capKmOf;
    const d = isCap ? 0 : this.revoltTerms(p, s, reach0, reach1, capLinked, tv);
    // revoltTerms may refresh the capital-distance cache: a view must not write sim state.
    s.capKm = capKm;
    s.capKmOf = capKmOf;
    const G = T.LOYALTY_EQ_GAIN;
    const factors: RevoltFactor[] = [];
    const push = s.push ?? [0, 0, 0, 0, 0, 0];
    let target = 0;
    if (!isCap) {
      // Base: the equation with every term at 0 (100 − (BASE − 1.5 × GAIN)).
      factors.push({ key: "base", label: REVOLT_LABEL.base, pts: Math.round(100 - (T.LOYALTY_EQ_BASE - 1.5 * G)) });
      const keys = Object.keys(REVOLT_TERM) as (keyof typeof REVOLT_TERM)[];
      for (const k of keys) {
        const v = tv[REVOLT_TERM[k]];
        if (Math.abs(v) < 1e-3) continue;
        const f: RevoltFactor = { key: k, label: REVOLT_LABEL[k], pts: Math.round(-v * G * 10) / 10 };
        if (k === "distance") f.note = `${Math.round(s.days)} dias até a capital; alcance da coroa ${Math.round(reach0)} dias`;
        else if (k === "court") f.note = `alcance × ${cm.toFixed(2)}`;
        else if (k === "governor") f.note = `a ${Math.max(0, Math.round(this.govDays(p, s)))} dias da Casa do Governador`;
        factors.push(f);
      }
      // One-off pushes, worth push / LOYALTY_RATE points at steady state.
      const pk: PushCause[] = ["sol", "tax", "other"];
      for (let k = 0; k < 3; k++) {
        const v = push[3 + k] / T.LOYALTY_RATE;
        if (Math.abs(v) < 0.5) continue;
        factors.push({ key: pk[k], label: REVOLT_LABEL[pk[k]], pts: Math.round(-v * 10) / 10 });
      }
      const eq = T.LOYALTY_EQ_BASE + G * (d - 1.5) + (push[3] + push[4] + push[5]) / T.LOYALTY_RATE;
      target = Math.round(clamp(100 - eq, 0, 100));
      if ((s.calmUntil ?? 0) > day) target = Math.min(target, 100 - T.CALM_LOYALTY);
    }
    const gov = isCap ? null : this.govSeatOf(p, s);
    const r = s.rising ? this.risingRec(s.rising) : null;
    const rv = isCap ? 0 : this.revoltOf(s);
    return {
      settlementId: s.id,
      polityId: p.id,
      name: s.name,
      revolt: rv,
      target,
      tier: s.rising ? "risen" : rv >= T.REVOLT_CRIT ? "imminent" : rv >= T.REVOLT_RISK ? "risk" : "calm",
      months: s.lowMonths,
      riseMonths: T.RISE_MONTHS,
      isCapital: isCap,
      factors,
      days: Math.round(s.days * 10) / 10,
      govDays: gov ? Math.round(this.govDays(p, s) * 10) / 10 : -1,
      govName: gov ? gov.name : "",
      reachDays: Math.round(reach1 * 10) / 10,
      courtMul: Math.round(cm * 100) / 100,
      garrisonMen: Math.round(this.garrisonOf(p.id, s)),
      relief: !!s.relief,
      calmUntil: (s.calmUntil ?? 0) > day ? s.calmUntil! : 0,
      risingId: s.rising ?? 0,
      rebelId: r ? r.rebel : 0,
    };
  }

  private cultDist(a: number, b: number): number {
    if (a === b || !a || !b) return 0;
    const ca = this.cultureById.get(a);
    const cb = this.cultureById.get(b);
    if (!ca || !cb) return 1;
    if (ca.parentId === b || cb.parentId === a || (ca.parentId && ca.parentId === cb.parentId)) return 0.4;
    if (ca.lang.rootSeed === cb.lang.rootSeed) return 0.7;
    return 1;
  }

  private lumeMonth(day: number): void {
    const field = this.world.field;
    const year = yearOf(day);
    const rng = this.rngFor("lume", day);
    for (const n of this.nasc) {
      if (n.cell < 0) continue;
      if (n.state === "apagada") {
        if (n.relightDay && day >= n.relightDay && year > n.fadeYear) {
          n.state = "plena";
          n.live = T.LUME_RELIGHT_LIVE;
          n.relightDay = 0;
          const h = this.pol.get(field.owner[n.cell]);
          this.emit(
            day,
            "nascenteRelit",
            1,
            "idea",
            h && !h.died ? [h] : [],
            { lon: n.lon, lat: n.lat, name: n.name },
            [{ kind: "lume", text: "depois de décadas de escuro", weight: 1 }],
            fitTitle(`Reacende ${this.nascArticle(n)}`, "Uma Nascente reacende"),
            `${yearPhrase(year)}, depois de décadas de escuro, ${this.nascArticle(n)} voltou a brilhar.`,
          );
        }
        continue;
      }
      // Minguante: once its turn comes the Nascente fades for good.
      if (year <= n.fadeYear && n.fadeYear >= 0) n.fading = true;
      const owner = field.owner[n.cell];
      const holder = owner ? this.pol.get(owner) : undefined;
      const h = holder && !holder.died ? holder : undefined;
      if ((h?.id ?? 0) !== n.holder) {
        n.holder = h?.id ?? 0;
        if (h && n.live > 0.2 && h.stage !== "band" && (h.id !== n.announced || day - n.announcedDay > 60 * DAYS_PER_YEAR)) {
          n.announced = h.id;
          n.announcedDay = day;
          const imp = POLITY_STAGE_INDEX[h.stage] >= 3 ? 2 : 1;
          this.emit(
            day,
            "nascenteCaptured",
            imp,
            "idea",
            [h],
            { lon: n.lon, lat: n.lat, name: n.name },
            [{ kind: "lume", text: "atraídos pelo ouro vivo", weight: 1 }],
            `${short(h)} toma ${this.nascArticle(n)}`,
            `${yearPhrase(year)}, ${withArticle(this.nm(h))} ${vb(this.nm(h), "estendeu", "estenderam")} suas terras sobre ${this.nascArticle(n)} e ${vb(this.nm(h), "passou", "passaram")} a beber do seu Lume.`,
          );
        }
      }
      if (n.fading) {
        n.live -= T.MINGUANTE_FADE_PER_MONTH * (0.6 + rng.next() * 0.8);
        if (n.live <= T.LUME_DARK_AT) {
          n.live = 0;
          n.state = "apagada";
          n.relightDay = 0;
          this.nascDark(n, day, h ?? null, true);
          continue;
        }
      } else if (h) {
        const core = (field.flags[n.cell] & 2) !== 0;
        // Extraction slows as the Nascente dims, so only long, greedy holdings bleed it dry.
        const take = Math.min(n.live, T.LUME_EXTRACT * (core ? 2 : 1) * T.LUME_STAGE_MULT[POLITY_STAGE_INDEX[h.stage]] * (0.35 + 0.65 * n.live));
        n.live -= take;
        const gain = take * n.power * T.LUME_UNITS * 12;
        h.lume += gain;
        h.lumeYear += gain;
        if (year <= 100) n.recent += gain;
        if (n.live <= T.LUME_DARK_AT) {
          n.live = 0;
          n.state = "apagada";
          const yrs = rng.int(T.LUME_RELIGHT_YEARS[0], T.LUME_RELIGHT_YEARS[1]);
          n.relightDay = day + yrs * DAYS_PER_YEAR;
          this.nascDark(n, day, h, false);
          continue;
        }
      } else n.live = Math.min(1, n.live + T.LUME_REGEN);
      n.state = n.holder && n.live >= 0.5 ? "capturada" : n.live < 0.5 ? "esgotando" : "plena";
    }
  }

  private nascFem(n: NascenteRec): boolean {
    return n.type === "fornalha" || n.type === "agulha" || n.type === "fenda" || n.type === "cicatriz";
  }

  private nascArticle(n: NascenteRec): string {
    return `${this.nascFem(n) ? "a" : "o"} ${n.name}`;
  }

  private nascDark(n: NascenteRec, day: number, h: Polity | null, minguante: boolean): void {
    const year = yearOf(day);
    const big = !!h && POLITY_STAGE_INDEX[h.stage] >= 3;
    const art = this.nascArticle(n);
    if (minguante) {
      this.emit(
        day,
        "nascenteDepleted",
        big ? 2 : 1,
        "omen",
        h ? [h] : [],
        { lon: n.lon, lat: n.lat, name: n.name },
        [{ kind: "fate", text: "no Minguante", weight: 1 }],
        fitTitle(`Apaga-se ${art}`, "Uma Nascente se apaga"),
        `${yearPhrase(year)}, no Minguante, ${art} apagou-se para sempre; ${h ? `${withArticle(this.nm(h))} viu o ouro escorrer das suas terras` : "ninguém estava lá para ver"}.`,
      );
    } else {
      this.depletedCount++;
      this.emit(
        day,
        "nascenteDepleted",
        big ? 2 : 1,
        "distant",
        h ? [h] : [],
        { lon: n.lon, lat: n.lat, name: n.name },
        [{ kind: "lume", text: this.nascFem(n) ? "sangrada além da conta" : "sangrado além da conta", weight: 1 }],
        fitTitle(`Esgota-se ${art}`, "Uma Nascente se esgota"),
        `${yearPhrase(year)}, ${this.nascFem(n) ? "sangrada" : "sangrado"} além da conta ${h ? porName(this.nm(h)) : "por seus senhores"}, ${art} se apagou; ${this.nascFem(n) ? "ficará escura" : "ficará escuro"} por décadas.`,
      );
    }
    for (const nu of this.numes) {
      if (nu.nascenteId === n.id && minguante && nu.state === "vivo") {
        nu.state = "apagado";
        nu.vigor = 0;
        this.culturesRev++;
        const actors = nu.polityIds.map((id) => this.pol.get(id)).filter((x): x is Polity => !!x && !x.died);
        this.emit(
          day,
          "numeFaded",
          2,
          "omen",
          actors,
          { lon: n.lon, lat: n.lat, name: n.name },
          [{ kind: "fate", text: "com a sua Nascente apagada", weight: 1 }],
          `${nu.name} se cala`,
          `${yearPhrase(year)}, com ${art} ${this.nascFem(n) ? "apagada" : "apagado"}, ${nu.fullName}, deixou de responder às preces.`,
        );
      }
    }
  }

  // =============================================================================================
  // Yearly
  // =============================================================================================

  yearly(day: number): void {
    this.emitDirty = true;
    this.mobileDirty = true;
    if (this.ended || day >= SILENCE_DAY) return;
    const year = yearOf(day);
    const rng = this.rngFor("year", year);
    const era = T.eraFactor(year);
    this.classDirty = true;
    this.scanTerritory(year);
    this.demography(day, year, era, rng);
    this.travel();
    this.foundSettlements(day, year, rng);
    this.governance(day, year, rng);
    this.absorption(day, year, rng);
    if (!this.warsEnabled) this.conquest(day, rng);
    this.refreshAlive();
    this.birthsExodus(day, year, rng);
    this.birthsUnion(day, year, rng);
    this.birthsSecession(day, year);
    this.pruneRisings(day);
    this.birthsCollapse(day, year, rng);
    this.birthsColony(day, year, rng);
    // arrivalsYear runs in month slot 4 (see monthly): its world scan stays off the year boundary.
    this.identity(day, year, rng);
    this.numesYear(day, year, rng);
    this.timeline(day, year);
    this.legacyYear();
    for (const p of this.alive) if (!p.died && !p.settlements.length) this.polityEnds(p, day, null);
    this.refreshAlive();
  }

  private scanTerritory(year: number): void {
    const g = this.world.grid;
    const owner = this.world.field.owner;
    const fa = this.fertAcc;
    const fo = this.foreignAcc;
    for (const p of this.alive) {
      fa[p.id] = 0;
      fo[p.id] = 0;
    }
    const cf = this.cultureField;
    for (let i = 0; i < this.playable.length; i++) {
      const c = this.playable[i];
      const o = owner[c];
      if (!o) continue;
      fa[o] += g.fertility[c];
      const pc = this.polCulture[o];
      if (!pc) continue;
      const cur = cf[c];
      if (!cur) {
        cf[c] = pc;
        continue;
      }
      if (cur === pc) continue;
      if (hash01(c, year) >= (this.occ[c] ? T.CULTURE_TOWN_CHANCE : T.CULTURE_FRONT_CHANCE)) {
        fo[o]++;
        continue;
      }
      // The culture front creeps ~1 cell / 5 years from cells that already carry the crown's culture.
      const x = c % SIM_W;
      const l = c - x + ((x + SIM_W - 1) % SIM_W);
      const r = c - x + ((x + 1) % SIM_W);
      if (cf[l] === pc || cf[r] === pc || (c >= SIM_W && cf[c - SIM_W] === pc) || (c + SIM_W < SIM_CELLS && cf[c + SIM_W] === pc)) cf[c] = pc;
      else fo[o]++;
    }
    for (const p of this.alive) {
      p.foreignCells = fo[p.id];
      p.fert = fa[p.id];
      p.area = this.world.field.area[p.id] ?? 0;
    }
  }

  private demography(day: number, year: number, era: number, rng: Rng): void {
    const g = this.world.grid;
    for (const p of this.alive) {
      if (p.died) continue;
      let urban = 0;
      const cultPop = new Map<number, number>();
      for (const s of p.settlements) {
        if (!s.alive) continue;
        s.culture = this.cultureField[s.cell] || s.culture;
        const f3 = this.food3[s.cell];
        const lumeHeld = this.nearNascente[s.cell] ? this.nasc[this.nearNascente[s.cell] - 1].holder === p.id : false;
        let capPop: number;
        let r: number;
        if (s.mobile) {
          capPop = T.BAND_CAP_BASE + f3 * T.BAND_CAP_FOOD;
          r = T.BAND_GROWTH_R;
        } else {
          // Capitals live on tribute too: the more towns, the bigger the court.
          // Capital primacy: an empire's seat draws the realm's trade, a river-mouth port both worlds'.
          let capMult = T.TOWN_CAP_MULT;
          if (s === p.capital) {
            const seat = p.stage === "empire" ? T.EMPIRE_SEAT_BONUS : 0;
            const port = g.coastKm[s.cell] < T.PORT_COAST_KM && g.river[s.cell] >= T.PORT_RIVER_MIN ? T.PORT_CAPITAL_MULT : 1;
            capMult = T.CAPITAL_CAP_MULT * (1 + Math.min(T.TRIBUTE_MAX, p.settlements.length / T.TRIBUTE_PER) + seat) * port;
          }
          capPop = Math.max(260, f3 * T.FOOD_PEOPLE * era * T.STAGE_SQRT[s.stage] * capMult * (lumeHeld ? 1.12 : 1));
          r = T.GROWTH_R;
        }
        // M2 city focus Crescer: capacity ×1.1 (GDD §6); the hook exists only once a dynasty rules.
        if (this.capFocus) capPop *= this.capFocus(s.id);
        // A town fed by its own farms and celeiro is not starved by the poor land around its cell.
        if (this.capFed && !s.mobile) {
          const fed = this.capFed(s.id, s.pop);
          if (fed > capPop) capPop = fed;
        }
        s.cap = capPop;
        let pop = s.pop + r * s.pop * (1 - s.pop / capPop);
        if (pop > capPop) pop -= (pop - capPop) * T.FAMINE_SHRINK * 4;
        pop *= 1 + rng.range(-0.012, 0.012);
        s.pop = Math.max(30, pop);
        const prev = s.stage;
        const ns = s.mobile ? 0 : this.stageForPop(s.pop, s.stage);
        s.flags &= ~SETTLEMENT_FLAG.grew;
        if (ns > prev) {
          s.grewYear = year;
          if (ns >= 3) {
            this.emit(
              day,
              "cityGrew",
              1,
              "distant",
              [p],
              { lon: s.lon, lat: s.lat, name: s.name },
              [{ kind: "growth", text: "com celeiros cheios", weight: 1 }],
              `${s.name} torna-se ${SETTLEMENT_STAGE_LABEL[ns]}`,
              `${yearPhrase(year)}, ${s.name}, ${ns === 4 ? "coração" : "joia"} ${deName(this.nm(p))}, passou de ${popPt(SETTLEMENT_STAGE_POP[ns])} almas e tornou-se ${ns === 4 ? "uma Grande Cidade" : "uma Cidade"}.`,
            );
          }
        }
        s.stage = ns;
        // Settle the band where the land is good (or when it is simply too many to keep moving).
        if (
          s.mobile &&
          !s.trek &&
          day - s.founded >= T.BAND_SETTLE_MIN_YEARS * DAYS_PER_YEAR &&
          ((s.pop >= T.BAND_SETTLE_POP && g.fertility[s.cell] >= T.BAND_SETTLE_FERT) || s.pop >= T.BAND_SETTLE_POP * 1.7) &&
          this.campMaySettle(s)
        ) {
          s.mobile = false;
          this.setlRev++;
          this.mobileDirty = true;
          s.style = this.styleAt(s.cell, false);
          s.stage = this.stageForPop(s.pop, 0);
          this.emit(
            day,
            "cityFounded",
            1,
            "idea",
            [p],
            { lon: s.lon, lat: s.lat, name: s.name },
            [{ kind: "fertileLand", text: "numa terra que dava de comer", weight: 1 }],
            `${short(p)} se assenta em ${s.name}`,
            `${yearPhrase(year)}, ${withArticle(this.nm(p))} parou de vagar e ergueu as primeiras casas de ${s.name}, numa terra que dava de comer.`,
          );
        }
        urban += s.pop;
        cultPop.set(s.culture, (cultPop.get(s.culture) ?? 0) + s.pop);
      }
      p.urban = urban;
      p.rural = p.stage === "band" ? 0 : p.fert * T.RURAL_PEOPLE * era;
      p.pop = p.urban + p.rural;
      let nc = 0;
      for (const v of cultPop.values()) if (v >= urban * 0.05) nc++;
      // Peoples under the crown: distinct settlement cultures, plus the not-yet-assimilated land.
      p.cultures = Math.max(1, nc) + (p.area > 0 && p.foreignCells / p.area >= T.FOREIGN_LAND_SHARE ? 1 : 0);
      if (p.capital && !p.capital.alive) p.capital = this.largest(p.settlements);
      p.lumeIncome = p.lumeYear;
      p.lumeYear = 0;
    }
  }

  /**
   * Travel days from the capital. At once (year boundary) when the realm has a new capital; when
   * only its number of towns changed, in month 1; and every TRAVEL_EVERY years in a month slot 1–11
   * of its own. Everything but the capital change stays out of the year-boundary chunk.
   */
  /** Reach in travel days (GDD §3 "Autoridade"), shortened in fragmented lands. */
  private reachOf(p: Polity): number {
    return STAGE_REACH_DAYS[p.stage] * (1 - T.FRAG_REACH * this.polFrag[p.id]);
  }

  /** Ragged ground 0..1 for the polis pull: ruggedness above a straight coast's (capes, islands, ranges). */
  private ragged(cell: number): number {
    const r = this.rugged[cell] - T.POLIS_STRAIGHT_COAST;
    return r > 0 ? r / (1 - T.POLIS_STRAIGHT_COAST) : 0;
  }

  /**
   * Geographic fragmentation of a crown's land 0..1 (GDD §4 "Aglomerado do Velho Mundo"): the
   * cluster density at its capital, made worse by rugged ground (peninsulas, islands, ragged coasts,
   * mountains) under its towns; rugged land alone fragments a little anywhere.
   */
  private fragOf(p: Polity): number {
    const cap = p.capital;
    if (!cap || p.stage === "band") return 0;
    let rug = 0;
    for (const s of p.settlements) rug += this.rugged[s.cell];
    rug /= Math.max(1, p.settlements.length);
    const d = this.density[cap.cell];
    return clamp(d * (0.55 + 0.6 * rug) + 0.2 * rug, 0, 1);
  }

  /**
   * Alive-polity budget of the region class of `cell` (GDD §4 "Aglomerado do Velho Mundo"): the
   * dense cluster and the rest of the world each have their own share of MAX_ALIVE, so neither
   * starves the other of births. Returns [alive polities of that class, its cap].
   */
  private classRoom(cell: number): [number, number] {
    const dense = this.density[cell] >= T.DENSE_CLASS;
    if (this.classDirty) {
      // Recounted only after a birth or death (or once per tick, for capitals that moved): the scan
      // used to run inside per-polity loops (O(alive²) with ~390 crowns).
      let nd = 0;
      let no = 0;
      for (const p of this.alive) {
        if (p.died) continue;
        const at = p.capital ?? p.settlements[0];
        if (!at) continue;
        if (this.density[at.cell] >= T.DENSE_CLASS) nd++;
        else no++;
      }
      this.classN[0] = nd;
      this.classN[1] = no;
      this.classDirty = false;
    }
    return dense ? [this.classN[0], T.DENSE_MAX_ALIVE] : [this.classN[1], T.MAX_ALIVE - T.DENSE_MAX_ALIVE];
  }

  /** Free alive-polity slots for a birth at `cell` (its class budget and the global cap). */
  private roomLeft(cell: number): number {
    const [n, cap] = this.classRoom(cell);
    return Math.min(cap - n, T.MAX_ALIVE - this.alive.length);
  }

  private travel(): void {
    for (const p of this.alive) {
      if (p.died || !p.capital) continue;
      const key = p.capital.id * 4096 + p.settlements.length;
      if (p.travelKey < 0 || Math.floor(p.travelKey / 4096) !== p.capital.id) this.travelOf(p, key);
    }
  }

  // =============================================================================================
  // City territories (GDD §6f; society/territory.ts)
  // =============================================================================================

  /**
   * Monthly: one stripe of 1/12 of the rows is checked for stale entries / orphan realm land, and a
   * third of the towns (id % 3) grow to their radius (every town each quarter). The first call of a
   * game without cityOf (new game or an old save) builds it whole.
   */
  private territoryMonth(day: number): void {
    const m = MONTH_SLOT[day % DAYS_PER_YEAR];
    if (!this.terrBuilt) {
      this.buildTerritory();
      return;
    }
    const y0 = Math.floor((m * SIM_H) / 12);
    const y1 = Math.floor(((m + 1) * SIM_H) / 12);
    this.terr.sweepRows(y0, y1);
    const setl = this.setl;
    for (let i = 0; i < setl.length; i++) {
      const s = setl[i];
      if (!s.alive || s.mobile || s.id % 3 !== m % 3) continue;
      this.terr.grow(s);
    }
  }

  /** Whole build (first month of a game, or a save from before city territories). */
  private buildTerritory(): void {
    this.terrBuilt = true;
    this.terr.sweepRows(0, SIM_H);
    // Bigger towns first (they claim the free land around them before the hamlets), then id order.
    const list = this.setl.filter((s) => s.alive && !s.mobile).sort((a, b) => b.pop - a.pop || a.id - b.id);
    for (const s of list) this.terr.grow(s);
    this.terrN++;
  }

  /** A realm became settled (band → tribe): its roaming land is handed to its towns or released. */
  private adoptTerritory(p: Polity): void {
    if (!this.terrBuilt) return;
    const cells: number[] = [];
    this.collectCells(p, cells);
    this.terr.fixOrphans(cells);
    for (const s of p.settlements) if (s.alive && !s.mobile) this.terr.grow(s);
  }

  /**
   * Snapshot copy of cityOf with stale entries cleared (`out`, SIM_CELLS), plus the cell count of
   * every town (ascending id). View only: no sim state changes.
   */
  writeCityLayer(out: Int32Array): { ids: number[]; cells: number[] } {
    const n = this.nextSettlement;
    const pol = new Int32Array(n);
    for (const s of this.setl) if (s.alive && !s.mobile && s.id < n) pol[s.id] = s.polity;
    const cnt = new Int32Array(n);
    const cityOf = this.cityOf;
    const owner = this.world.field.owner;
    // Towns only hold playable cells: scan those (about a third of the grid), zero the rest.
    out.fill(0);
    const play = this.playable;
    for (let i = 0; i < play.length; i++) {
      const c = play[i];
      const id = cityOf[c];
      if (id > 0 && id < n && pol[id] && pol[id] === owner[c]) {
        out[c] = id;
        cnt[id]++;
      }
    }
    // A town standing on a non-playable cell (old placements) still shows its own cell.
    for (const s of this.setl) {
      const c = s.cell;
      if (s.alive && !s.mobile && !out[c] && cityOf[c] === s.id && owner[c] === s.polity) {
        out[c] = s.id;
        cnt[s.id]++;
      }
    }
    const ids: number[] = [];
    const cells: number[] = [];
    for (let i = 1; i < n; i++)
      if (cnt[i]) {
        ids.push(i);
        cells.push(cnt[i]);
      }
    return { ids, cells };
  }

  /**
   * GDD §6f: a roaming camp may become a town only on free, band or own land and 100 km from every
   * other town (camps are exempt while they roam; the resource-node rule is for colonists).
   */
  private campMaySettle(s: Settlement): boolean {
    const o = this.world.field.owner[s.cell];
    if (o && o !== s.polity) {
      const q = this.pol.get(o);
      if (q && !q.died && q.stage !== "band") return false;
    }
    return !this.terr.nearestTown(s.lon, s.lat, 100, s.id);
  }

  /** The town owning a cell (0 = none). */
  cityAt(cell: number): number {
    return this.terr.cityAt(cell);
  }

  /** Cells of a town's territory. */
  territoryCells(id: number, out?: number[]): number[] {
    return this.terr.cellsOf(id, out);
  }

  /** Resource nodes (economy deposits) for the founding rules; installed by the economy wiring. */
  setNodeProbe(probe: NodeProbe | null): void {
    this.terr.nodes = probe;
  }

  /** May `polity` found a town at exactly (lon, lat)? (100 km from towns, ~10 km from nodes, own/free land.) */
  checkFound(polity: number, lon: number, lat: number): FoundCheck {
    return this.terr.check(polity, lon, lat);
  }

  /** View-only founding preview (worker query): cells it would own, towns that lose land/nodes. */
  foundPreview(polity: number, lon: number, lat: number, pop: number): FoundPreview {
    return this.terr.preview(polity, lon, lat, pop);
  }

  /** View-only area of a town ("Ver área"). */
  cityArea(id: number): CityAreaView | null {
    return this.terr.area(id);
  }

  /**
   * Found a town of `polity` at exactly (lon, lat) (GDD §6f: no snapping). `nudge` (AI) tries fixed
   * rings around the point when the point itself is refused. Returns the town id, 0 when refused.
   */
  foundCityAt(polity: number, lon: number, lat: number, pop: number, day: number, nudge = false): number {
    const p = this.livePolity(polity);
    if (!p) return 0;
    let at: { lon: number; lat: number } | null = { lon, lat };
    if (nudge) at = this.terr.nudge(polity, lon, lat);
    else if (!this.terr.check(polity, lon, lat).ok) at = null;
    if (!at) return 0;
    const s = this.settleCity(p, at.lon, at.lat, Math.max(1, pop), day);
    this.aggregate(p);
    return s.id;
  }

  /** A fixed town is born (any founding path except band camps): its cell, split and first growth. */
  private settleCity(p: Polity, lon: number, lat: number, pop: number, day: number): Settlement {
    const cells = this.terrBuilt ? this.terr.plan(p.id, lon, lat, pop) : null;
    const s = this.addSettlement(p, lon, lat, pop, day, false);
    if (cells && p.stage !== "band") this.terr.settle(s, cells);
    else this.world.field.assign([s.cell], 1, p.id, 30);
    return s;
  }

  private travelMonth(day: number): void {
    const slot = MONTH_SLOT[day % DAYS_PER_YEAR];
    if (slot <= 0) return;
    const year = yearOf(day);
    for (const p of this.alive) {
      if (p.died || !p.capital) continue;
      const key = p.capital.id * 4096 + p.settlements.length;
      const due = (p.id + year) % T.TRAVEL_EVERY === 0 && (p.id % 11) + 1 === slot;
      if (due || (slot === 1 && key !== p.travelKey)) this.travelOf(p, key);
    }
  }

  private travelOf(p: Polity, key: number): void {
    const cap0 = p.capital!;
    p.travelKey = key;
    const reach = this.reachOf(p);
    const ss = p.settlements;
    // Only the settlements' cells are wanted: the Dijkstra stops once all of them are finalized
    // (same days as the full search; the visit cap matches the old output buffer).
    if (this.tdTargets.length < ss.length) {
      this.tdTargets = new Int32Array(ss.length * 2);
      this.tdOut = new Float32Array(ss.length * 2);
    }
    let nt = 0;
    for (const s of ss) if (s !== cap0) this.tdTargets[nt++] = s.cell;
    if (nt > 0) this.world.field.travelDaysTo(p.id, cap0.cell, reach * 4, this.tdTargets, nt, this.tdOut, TRAVEL_VISIT_CAP);
    let i = 0;
    for (const s of ss) {
      if (s === cap0) {
        s.days = 0;
        continue;
      }
      const d = this.tdOut[i++];
      s.days = d >= 0 ? d : (kmBetween(s.lon, s.lat, cap0.lon, cap0.lat) / 15) * 1.15;
    }
  }

  private freeAround(cell: number, r: number): boolean {
    const x0 = cell % SIM_W;
    const y0 = (cell - x0) / SIM_W;
    for (let dy = -r; dy <= r; dy++) {
      const y = y0 + dy;
      if (y < 0 || y >= SIM_H) continue;
      for (let dx = -r; dx <= r; dx++) if (this.occ[y * SIM_W + ((x0 + dx + SIM_W) % SIM_W)]) return false;
    }
    return true;
  }

  private foundSettlements(day: number, year: number, rng: Rng): void {
    const g = this.world.grid;
    const owner = this.world.field.owner;
    let total = this.setl.length;
    if (total >= T.MAX_SETTLEMENTS * T.SETTLEMENT_TURNOVER_AT) {
      // Slot turnover near the cap: the smallest hamlets of crowded realms fade into the countryside.
      for (const s of this.setl) {
        if (!s.alive || s.mobile || s.stage > 0 || s.pop > SETTLEMENT_STAGE_POP[1] * 0.9) continue;
        const p = this.pol.get(s.polity);
        if (!p || p.capital === s || p.settlements.length < 4 || !rng.chance(T.HAMLET_FADE_CHANCE)) continue;
        this.killSettlement(s);
        total--;
      }
    }
    for (const p of this.alive) {
      if (p.died || p.stage === "band") continue;
      // A crown that cannot govern more villages stops budding them (growth then needs a higher stage).
      if (p.settlements.length >= T.CAPACITY_SETTLEMENTS[POLITY_STAGE_INDEX[p.stage]] * T.FOUND_CAPACITY_SLACK) continue;
      const list = p.settlements.slice();
      for (const s of list) {
        if (total >= T.MAX_SETTLEMENTS) return;
        if (s.mobile || s.stage < 1 || s.pop < T.FOUND_MIN_SOURCE_POP) continue;
        // Daughter villages bud off big or crowded settlements (fission of the hamlet).
        const crowd = s.pop / Math.max(1, s.cap);
        const chance = T.FOUND_CHANCE * Math.min(1.6, s.pop / T.FOUND_POP_REF) * (0.4 + Math.min(1, crowd / T.FOUND_PRESSURE));
        if (!rng.chance(chance)) continue;
        for (let t = 0; t < 8; t++) {
          const r = rng.range(T.FOUND_KM[0], T.FOUND_KM[1]);
          const a = rng.next() * 360;
          const [lon, lat] = offsetKm(s.lon, s.lat, r * dcosDeg(a), r * dsinDeg(a));
          const c = simCellOf(lon, lat);
          if (!g.playable[c] || this.blocked[c] || g.fertility[c] < T.FOUND_MIN_FERT || g.land[c] < 150) continue;
          if (owner[c] !== 0 && owner[c] !== p.id) continue;
          // GDD §6f: 100 km from every town, off the resource nodes (nudged a little when on one).
          const chk = this.terr.check(p.id, lon, lat);
          const at = chk.ok ? { lon, lat } : chk.reason === "onNode" ? this.terr.nudge(p.id, lon, lat) : null;
          if (!at) continue;
          const pop = Math.max(T.FOUND_POP, s.pop * T.FOUND_SHARE);
          s.pop -= pop;
          this.settleCity(p, at.lon, at.lat, pop, day);
          total++;
          break;
        }
      }
    }
    void year;
  }

  private governance(day: number, year: number, rng: Rng): void {
    for (const p of this.alive) {
      if (p.died || !p.capital) continue;
      const si = POLITY_STAGE_INDEX[p.stage];
      const age = (day - p.born) / DAYS_PER_YEAR;
      this.polFrag[p.id] = this.fragOf(p);
      p.capacity = T.CAPACITY_SETTLEMENTS[si] * (0.6 + p.legitimacy / 125) * (1 - T.FRAG_CAPACITY * this.polFrag[p.id]);
      p.overext = Math.max(0, p.settlements.length / Math.max(1, p.capacity) - 1);
      let famine = 0;
      let foreign = 0;
      for (const s of p.settlements) {
        if (s.pop > s.cap * 1.02) famine += s.pop;
        if (this.cultDist(s.culture, p.culture) >= 0.7) foreign += s.pop;
      }
      const famineFrac = p.urban ? famine / p.urban : 0;
      const foreignFrac = p.urban ? foreign / p.urban : 0;
      // A new house on the throne restarts the clock of dynastic fatigue (silent in M1: no dynasty play).
      if (p.legitimacy < T.RENEWAL_LEGIT && rng.chance(T.RENEWAL_CHANCE)) {
        p.dynastyDay = day;
        p.legitimacy = T.RENEWAL_TO;
      }
      // Succession crises, bad harvests, a weak heir: legitimacy can fall suddenly (silent in M1).
      // Fragmented lands (Old World cluster) see more of them: their mosaic churns.
      if (p.stage !== "band" && rng.chance(T.CRISIS_CHANCE * (1 + T.FRAG_CRISIS * this.polFrag[p.id])))
        p.legitimacy = Math.max(0, p.legitimacy - T.CRISIS_HIT);
      const reign = (day - p.dynastyDay) / DAYS_PER_YEAR;
      const fatigue = clamp((reign - T.LEGIT_FATIGUE_START) / T.LEGIT_FATIGUE_PER_YEARS, 0, T.LEGIT_FATIGUE_MAX);
      const target =
        52 +
        (p.nume ? 10 : 0) +
        Math.min(10, p.lumeIncome / 40) +
        (p.capital.stage >= 3 ? 5 : 0) -
        22 * Math.min(1, p.overext) -
        12 * famineFrac -
        fatigue;
      p.legitimacy = clamp(p.legitimacy + 0.15 * (target - p.legitimacy) + rng.range(-2.5, 2.5), 0, 100);
      const ctarget = T.COHESION_BASE - 50 * foreignFrac - 15 * Math.min(1, p.overext) + Math.min(8, age / 40) - 30 * p.unrest;
      p.cohesion = clamp(p.cohesion + 0.1 * (ctarget - p.cohesion) + rng.range(-1.5, 1.5), 0, 100);
      if (p.cohesion >= 60) this.lin(p.lineage).cohesionYears++;
      this.vigorYear(p, day, reign, rng);
      if (!p.literate) {
        for (const s of p.settlements) {
          if (s.pop >= T.KINGDOM_TOWN_POP && (day - s.founded) / DAYS_PER_YEAR >= T.KINGDOM_WRITING_YEARS) {
            p.literate = true;
            break;
          }
        }
        if (age >= T.KINGDOM_WRITING_YEARS && this.largest(p.settlements)!.pop >= T.KINGDOM_TOWN_POP) p.literate = true;
      }
      // Stage changes (GDD §4 thresholds, simplified).
      const n = p.settlements.length;
      const big = this.largest(p.settlements)!.pop;
      const anyMobile = p.settlements.some((s) => s.mobile);
      let next = p.stage;
      if (p.stage === "band" && !anyMobile && p.pop >= T.TRIBE_POP && big >= SETTLEMENT_STAGE_POP[1]) next = "tribe";
      else if (p.stage === "tribe" && p.pop >= T.CHIEFDOM_POP && p.legitimacy >= T.CHIEFDOM_LEGITIMACY) next = "chiefdom";
      else if (
        p.stage === "chiefdom" &&
        p.pop >= T.KINGDOM_POP &&
        big >= T.KINGDOM_TOWN_POP &&
        p.literate &&
        p.legitimacy >= T.KINGDOM_LEGITIMACY &&
        (age >= T.KINGDOM_MIN_AGE_YEARS || (p.parentId !== 0 && POLITY_STAGE_INDEX[this.pol.get(p.parentId)?.stage ?? "band"] >= 3))
      )
        next = "kingdom";
      else if (p.stage === "kingdom" && p.pop >= T.EMPIRE_POP && (p.cultures >= T.EMPIRE_CULTURES || n >= T.EMPIRE_SUBJECT_SETTLEMENTS)) next = "empire";
      else if (p.stage === "empire" && p.pop < T.EMPIRE_POP * 0.55) next = "kingdom";
      // GDD §6g: a kingdom or chiefdom falls back only after 25 years in a row below 70% of its
      // population threshold (a bad decade does not undo a realm).
      // The starting kingdoms (and the player's people) are born kingdoms well below the threshold:
      // they fall back only when left with a single town.
      const start = p.stage === "kingdom" && this.startKingdoms.has(p.id);
      const floor = start ? 0 : p.stage === "kingdom" ? T.KINGDOM_POP : p.stage === "chiefdom" ? T.CHIEFDOM_POP : 0;
      const low = floor > 0 && p.pop < T.DEMOTE_FRAC * floor;
      if (start && n < 2) next = "chiefdom";
      if (!low) p.lowSince = 0;
      else if (!p.lowSince) p.lowSince = day || 1;
      if (next === p.stage && low && (day - p.lowSince!) / DAYS_PER_YEAR >= T.STAGE_MIN_YEARS)
        next = p.stage === "kingdom" ? "chiefdom" : "tribe";
      if (next !== p.stage && (day - p.stageDay) / DAYS_PER_YEAR >= T.STAGE_MIN_YEARS) this.changeStage(p, next, day, year);
    }
  }

  /**
   * Expansion drive (x emitter power): legitimacy, people, Lume income and a slow seeded ambition cycle
   * per crown, minus overextension and unrest. Also the stagnation breaker: a realm whose shape has not
   * changed for centuries grows brittle (rising odds of a great crisis that opens it to collapse,
   * secession or conquest).
   */
  private vigorYear(p: Polity, day: number, reign: number, rng: Rng): void {
    if (p.stage === "band") {
      p.vigor = 1;
      return;
    }
    const period = T.AMBITION_PERIOD[0] + hash01(p.id, 7) * (T.AMBITION_PERIOD[1] - T.AMBITION_PERIOD[0]);
    const age = (day - p.born) / DAYS_PER_YEAR;
    const ambition = 1 + T.AMBITION_AMP * dsinDeg((360 * age) / period + hash01(p.id, 13) * 360);
    const legit = 0.7 + p.legitimacy / 165;
    const people = clamp(1 + 0.1 * (dlog(Math.max(1, p.pop) / 200_000) / 2.302585093), 0.8, 1.25);
    const lume = 1 + Math.min(0.2, p.lumeIncome / 300);
    const young = reign < T.YOUNG_REIGN_YEARS ? 1 + T.YOUNG_REIGN_BONUS : 1;
    const strain = (1 - 0.3 * Math.min(1, p.overext)) * (1 - 0.3 * Math.min(1, p.unrest));
    const raw = clamp(ambition * legit * people * lume * young * strain, T.VIGOR_MIN, T.VIGOR_MAX);
    // Quantized with hysteresis: every emitter change wakes the influence field around it, so the
    // drive moves in rare steps (once every decade or two per crown), not every year.
    if (Math.abs(raw - p.vigor) >= T.VIGOR_STEP) p.vigor = Math.round(raw / T.VIGOR_STEP) * T.VIGOR_STEP;

    // Stagnation breaker.
    const area = p.area;
    const n = p.settlements.length;
    const moved =
      Math.abs(area - p.refArea) > T.STAGNANT_CHANGE * Math.max(8, p.refArea) ||
      Math.abs(n - p.refSettlements) > T.STAGNANT_CHANGE * Math.max(3, p.refSettlements);
    if (moved) {
      p.refArea = area;
      p.refSettlements = n;
      p.shapeDay = day;
      return;
    }
    const frag = this.polFrag[p.id];
    const still = (day - p.shapeDay) / DAYS_PER_YEAR - T.STAGNANT_YEARS * (1 - T.FRAG_STAGNANT * frag);
    if (still <= 0 || POLITY_STAGE_INDEX[p.stage] < 2) return;
    if (!rng.chance(Math.min(0.05, (T.STAGNANT_CHANCE_PER_CENTURY * (1 + T.FRAG_CRISIS * frag) * still) / 100))) return;
    // A great crisis: a contested succession, a failed harvest, a court that no longer answers.
    p.legitimacy = Math.max(0, p.legitimacy - T.STAGNANT_LEGIT_HIT);
    p.cohesion = Math.max(0, p.cohesion - T.STAGNANT_COHESION_HIT);
    for (const s of p.settlements) if (s !== p.capital) s.loyalty = Math.max(0, s.loyalty - 15);
    p.shapeDay = day;
  }

  /** A vigorous kingdom+ swallows a much weaker neighbouring realm whole (stamp). */
  private conquest(day: number, rng: Rng): void {
    const list = this.alive.slice();
    for (const q of list) {
      if (q.died || !q.capital || q.vigor < T.CONQUEST_MIN_VIGOR || this.playerCtl.has(q.id)) continue;
      const qFrag = this.polFrag[q.id];
      // In the fragmented cluster chiefdoms war over their neighbours too (turnover of the mosaic).
      const warlike = qFrag >= T.FRAG_WAR_MIN && this.density[q.capital.cell] >= T.DENSE_CLASS;
      if (POLITY_STAGE_INDEX[q.stage] < (warlike ? 2 : 3)) continue;
      if (q.legitimacy < 38 || q.overext > 0.35) continue;
      if ((day - q.lastConquest) / DAYS_PER_YEAR < T.CONQUEST_COOLDOWN_YEARS) continue;
      if (!rng.chance(T.CONQUEST_CHANCE * (q.vigor - 1) * 4 * (warlike ? 1 + T.FRAG_WAR * qFrag : 1))) continue;
      const qc = q.capital;
      const conquestKm = T.CONQUEST_KM * (1 - T.FRAG_RANGE * qFrag);
      let best: Polity | null = null;
      let bestScore = 0;
      for (const p of this.alive) {
        if (p === q || p.died || !p.capital || p.settlements.length > T.CONQUEST_MAX_SETTLEMENTS) continue;
        if (POLITY_STAGE_INDEX[p.stage] > POLITY_STAGE_INDEX[q.stage] || p.settlements.some((s) => s.mobile)) continue;
        if (q.pop < p.pop * T.CONQUEST_RATIO || p.vigor > q.vigor * 0.85) continue;
        if ((day - p.born) / DAYS_PER_YEAR < T.MIN_POLITY_YEARS) continue;
        const km = kmBetween(qc.lon, qc.lat, p.capital.lon, p.capital.lat);
        if (km > conquestKm) continue;
        // In fragmented lands a crown swallows only a little more than it can govern: the winner
        // overreaches and later breaks apart (collapse, secession) under new names.
        if (qFrag > 0.25 && q.settlements.length + p.settlements.length > q.capacity * (1 + T.FRAG_WAR_SLACK)) continue;
        const score = (q.pop / p.pop) * (1 - km / (conquestKm * 1.2)) * (q.vigor - p.vigor + 0.2);
        if (score > bestScore) {
          bestScore = score;
          best = p;
        }
      }
      if (!best) continue;
      const cells: number[] = [];
      this.collectCells(best, cells);
      if (!cells.length || !this.touches(cells, q.id)) continue;
      q.lastConquest = day;
      const at = this.placeOf(best);
      for (const s of best.settlements.slice()) this.moveSettlement(s, q);
      this.world.field.assign(cells, cells.length, q.id, 35);
      const ev = this.polityEnds(best, day, q, at);
      this.pendingTransfers.push({
        kind: "stamp",
        day,
        polityId: q.id,
        fromIds: [best.id],
        lon: at.lon,
        lat: at.lat,
        radiusKm: Math.round(Math.sqrt(cells.length / 3.14159) * 39 + 20),
        eventId: ev.id,
      });
      this.aggregate(q);
    }
  }

  /** True if any of `cells` has a 4-neighbour owned by `polity` (shared border). */
  private touches(cells: readonly number[], polity: number): boolean {
    const owner = this.world.field.owner;
    for (const c of cells) {
      const x = c % SIM_W;
      if (owner[c - x + ((x + 1) % SIM_W)] === polity || owner[c - x + ((x + SIM_W - 1) % SIM_W)] === polity) return true;
      if (c >= SIM_W && owner[c - SIM_W] === polity) return true;
      if (c + SIM_W < SIM_CELLS && owner[c + SIM_W] === polity) return true;
    }
    return false;
  }

  /** Small polities fall under the sway of a much stronger neighbour (vassalage; stamp). */
  private absorption(day: number, year: number, rng: Rng): void {
    for (const p of this.alive) {
      if (p.died || !p.capital || p.settlements.length > T.ABSORB_SMALL || POLITY_STAGE_INDEX[p.stage] > 3) continue;
      if (this.playerCtl.size && this.playerCtl.has(p.id)) continue;
      if ((day - p.born) / DAYS_PER_YEAR < T.MIN_POLITY_YEARS || p.settlements.some((s) => s.mobile)) continue;
      // Roll first (the odds below never exceed ABSORB_CHANCE × 1.3): most years nothing happens,
      // so the O(alive) search for an overlord is skipped (yearly budget with ~390 crowns).
      const roll = rng.next();
      if (roll >= T.ABSORB_CHANCE * 1.3) continue;
      const pc = p.capital;
      let best: Polity | null = null;
      let bestScore = 0;
      for (const q of this.alive) {
        if (q === p || q.died || !q.capital || POLITY_STAGE_INDEX[q.stage] < Math.max(2, POLITY_STAGE_INDEX[p.stage])) continue;
        if (this.playerCtl.size && this.playerCtl.has(q.id)) continue;
        if (q.pop < p.pop * T.ABSORB_RATIO || q.overext > 0.6) continue;
        const absorbKm = T.ABSORB_KM * (1 - T.FRAG_RANGE * this.polFrag[q.id]);
        // Cheap latitude gate before the great-circle distance (most pairs are far apart).
        const dLat = q.capital.lat - pc.lat;
        if (dLat * KM_PER_DEG > absorbKm || -dLat * KM_PER_DEG > absorbKm) continue;
        const km = kmBetween(pc.lon, pc.lat, q.capital.lon, q.capital.lat);
        if (km > absorbKm) continue;
        if (this.polFrag[q.id] > 0.25 && q.settlements.length + p.settlements.length > q.capacity) continue;
        const score = (q.pop / p.pop) * (1 - km / (absorbKm * 1.2)) * (this.cultDist(p.culture, q.culture) <= 0.4 ? 1 : 0.35);
        if (score > bestScore) {
          bestScore = score;
          best = q;
        }
      }
      if (!best) continue;
      const kin = this.cultDist(p.culture, best.culture) <= 0.4;
      if (roll >= T.ABSORB_CHANCE * (kin ? 1 : 0.35) * clamp(best.legitimacy / 55, 0.3, 1.3)) continue;
      const at = this.placeOf(p);
      const cells: number[] = [];
      this.collectCells(p, cells);
      for (const s of p.settlements.slice()) this.moveSettlement(s, best);
      this.world.field.assign(cells, cells.length, best.id, 35);
      const ev = this.polityEnds(p, day, best, at);
      this.pendingTransfers.push({
        kind: "stamp",
        day,
        polityId: best.id,
        fromIds: [p.id],
        lon: at.lon,
        lat: at.lat,
        radiusKm: Math.round(Math.sqrt(cells.length / 3.14159) * 39 + 20),
        eventId: ev.id,
      });
    }
    void year;
  }

  private changeStage(p: Polity, next: PolityStage, day: number, year: number): void {
    const before = this.nm(p);
    const up = POLITY_STAGE_INDEX[next] > POLITY_STAGE_INDEX[p.stage];
    const wasBand = p.stage === "band";
    p.stage = next;
    p.stageDay = day;
    this.reached.add(next);
    if (wasBand && next !== "band") this.adoptTerritory(p);
    const after = this.rename(p);
    const si = POLITY_STAGE_INDEX[next];
    const imp: 0 | 1 | 2 | 3 = up ? (si >= 4 ? 3 : si === 3 ? 2 : 1) : si >= 3 ? 2 : si === 2 ? 1 : 0;
    const cap0 = p.capital!;
    const causes: ChronicleCause[] = [];
    let why = "";
    if (up) {
      if (next === "tribe") {
        causes.push({ kind: "growth", text: `com ${popPt(p.pop)} almas`, weight: 1 });
        why = `já com ${popPt(p.pop)} almas e casas de pedra e barro`;
      } else if (next === "chiefdom") {
        causes.push({ kind: "dominantLeader", text: "sob um chefe de grande prestígio", weight: 1 });
        why = `com ${countPt(p.settlements.length, false)} povoados sob um chefe de grande prestígio`;
      } else if (next === "kingdom") {
        causes.push({ kind: "growth", text: `com ${cap0.name} passando de 5 mil almas`, weight: 0.6 });
        causes.push({ kind: "growth", text: "e a escrita em uso", weight: 0.5 });
        why = `com ${cap0.name} passando de cinco mil almas e a escrita em uso`;
      } else {
        causes.push({ kind: "growth", text: `governando ${popPt(p.pop)} de almas de vários povos`, weight: 1 });
        why = `governando ${popPt(p.pop)} de almas${p.cultures > 1 ? ` de ${countPt(p.cultures, false)} povos` : ` e ${countPt(p.settlements.length, false)} cidades`}`;
      }
    } else {
      causes.push({ kind: "legitimacy", text: "minguando em gente e terras", weight: 1 });
      why = "minguando em gente e terras";
    }
    const sameName = before.name === after.name;
    const STAGE_NOUN: Record<PolityStage, string> = { band: "um bando", tribe: "uma tribo", chiefdom: "uma chefia", kingdom: "um reino", empire: "um império" };
    const verb = up ? vb(before, "tornou-se", "tornaram-se") : vb(before, "voltou a ser", "voltaram a ser");
    this.emit(
      day,
      up ? "stageUp" : "stageDown",
      imp,
      up ? (si >= 3 ? "civBirth" : "idea") : "distant",
      [p],
      this.placeOf(p),
      causes,
      up
        ? sameName
          ? fitTitle(`${short(p)} torna-se ${POLITY_STAGE_LABEL[next]}`, `Ascensão de ${short(p)}`)
          : fitTitle(`${plural(after) ? "Nascem" : "Nasce"} ${withArticle(after)}`, `${short(p)} torna-se ${POLITY_STAGE_LABEL[next]}`)
        : fitTitle(`${short(p)} volta a ser ${POLITY_STAGE_LABEL[next]}`, `Declínio de ${short(p)}`),
      `${yearPhrase(year)}, ${withArticle(before)}, ${why}, ${verb} ${sameName ? STAGE_NOUN[next] : withArticle(after)}.`,
    );
  }

  // ---------------------------------------------------------------------------------------------
  // Births
  // ---------------------------------------------------------------------------------------------

  private landPath(lonA: number, latA: number, lonB: number, latB: number, maxSeaKm: number): boolean {
    const g = this.world.grid;
    const d = kmBetween(lonA, latA, lonB, latB);
    const steps = Math.max(2, Math.ceil(d / 30));
    const dl = wrapDLon(lonB - lonA);
    let sea = 0;
    for (let i = 1; i < steps; i++) {
      const t = i / steps;
      const c = simCellOf(lonA + dl * t, latA + (latB - latA) * t);
      if (g.land[c] < 100) {
        sea += d / steps;
        if (sea > maxSeaKm) return false;
      } else sea = 0;
    }
    return true;
  }

  private findSite(
    rng: Rng,
    lon: number,
    lat: number,
    km: readonly [number, number],
    minFert: number,
    maxSeaKm: number,
    tries: number,
  ): { lon: number; lat: number; cell: number } | null {
    const g = this.world.grid;
    const owner = this.world.field.owner;
    let best: { lon: number; lat: number; cell: number } | null = null;
    let bestScore = -1;
    let valid = 0;
    for (let t = 0; t < tries && valid < 8; t++) {
      const r = rng.range(km[0], km[1]);
      const a = rng.next() * 360;
      const [tl, tt] = offsetKm(lon, lat, r * dcosDeg(a), r * dsinDeg(a));
      const c = simCellOf(tl, tt);
      if (!g.playable[c] || this.blocked[c] || g.fertility[c] < minFert || g.land[c] < 160 || owner[c] !== 0) continue;
      if (!this.freeAround(c, 3)) continue;
      // GDD §6f: 100 km from every town (camps exempt) and off the resource nodes.
      if (this.terr.nearestTown(tl, tt, 100) || (this.terr.nodes && this.terr.nodes.near(tl, tt, 10) >= 0)) continue;
      if (!this.landPath(lon, lat, tl, tt, maxSeaKm)) continue;
      valid++;
      const score = g.fertility[c] + rng.next() * 0.15;
      if (score > bestScore) {
        bestScore = score;
        best = { lon: tl, lat: tt, cell: c };
      }
    }
    return best;
  }

  private birthsExodus(day: number, year: number, rng: Rng): void {
    if (this.alive.length >= T.SOFT_ALIVE) return;
    const g = this.world.grid;
    const list = this.alive.slice();
    for (const p of list) {
      if (p.died || (p.stage !== "band" && p.stage !== "tribe") || !p.capital) continue;
      if (this.alive.length >= T.SOFT_ALIVE) return;
      {
        const [n, cap] = this.classRoom(p.capital.cell);
        if (n >= (cap * T.SOFT_ALIVE) / T.MAX_ALIVE) continue;
      }
      if ((day - p.lastExodus) / DAYS_PER_YEAR < T.EXODUS_COOLDOWN_YEARS) continue;
      const src = this.largest(p.settlements)!;
      if (src.trek || src.pop < (p.stage === "band" ? 380 : 1200)) continue;
      const crowd = src.pop / Math.max(1, src.cap);
      if (!rng.chance(T.EXODUS_CHANCE * clamp((crowd - T.EXODUS_CROWD) / (1 - T.EXODUS_CROWD), 0.08, 1))) continue;
      const site = this.findSite(rng, src.lon, src.lat, T.EXODUS_KM, 0.2, T.LAND_SEA_KM, 40);
      if (!site) {
        p.lastExodus = day - (T.EXODUS_COOLDOWN_YEARS - 5) * DAYS_PER_YEAR;
        continue;
      }
      p.lastExodus = day;
      const cult = this.cultureById.get(p.culture)!;
      const child = this.createPolity({
        rng,
        day,
        parent: p,
        culture: p.culture,
        stage: "band",
        birth: "exodus",
        style: "plain",
        root: word(cult.lang, `p:${this.nextPolity}`),
        colorBase: p.color,
        hue: [20, 40],
        flag: kinFlag(rng, p.flag, this.envAt(site.cell), year > T.TOTEMIC_UNTIL_YEAR_AS),
        near: { lon: site.lon, lat: site.lat },
      });
      const pop = Math.max(150, src.pop * T.EXODUS_SHARE);
      src.pop -= pop;
      const s = this.addSettlement(child, src.lon, src.lat, pop, day, true, true);
      s.tLon = site.lon;
      s.tLat = site.lat;
      s.trek = T.TREK_SPEED_KM_DAY;
      const km = Math.round(kmBetween(src.lon, src.lat, site.lon, site.lat) / 10) * 10;
      const dir = compassPt(src.lon, src.lat, site.lon, site.lat);
      const causes: ChronicleCause[] = [
        { kind: "overpopulation", text: "apertadas numa terra que já não as sustentava", weight: 0.8 },
        { kind: "fertileLand", text: `em busca de terras ${g.fertility[site.cell] > 0.5 ? "férteis" : "livres"}`, weight: 0.5 },
      ];
      const cn = this.nm(child);
      this.emit(
        day,
        "exodus",
        2,
        "civBirth",
        [child, p],
        { lon: site.lon, lat: site.lat, name: landNameish(this, site.lon, site.lat) },
        causes,
        fitTitle(`Êxodo: nasce ${withArticle(cn)}`, `Êxodo: nasce o povo de ${child.root}`),
        `${yearPhrase(year)}, famílias ${deName(this.nm(p))}, ${this.causeText(causes)}, partiram rumo ao ${dir} e, a ${km} km dali, tornaram-se ${withArticle(cn)}.`,
      );
    }
  }

  private birthsUnion(day: number, year: number, rng: Rng): void {
    const used = new Set<number>();
    const tribes = this.alive.filter((p) => !p.died && p.stage === "tribe" && p.capital && (day - p.born) / DAYS_PER_YEAR >= 30);
    tribes.sort((a, b) => b.pop - a.pop || a.id - b.id);
    for (const D of tribes) {
      if (used.has(D.id) || D.died) continue;
      const dc = D.capital!;
      const members = tribes.filter(
        (t) =>
          t !== D &&
          !used.has(t.id) &&
          !t.died &&
          // Exact prefilter: the latitude gap alone already exceeds the union reach.
          Math.abs(t.capital!.lat - dc.lat) * KM_PER_DEG <= T.UNION_KM &&
          this.cultDist(t.culture, D.culture) <= 0.4 &&
          kmBetween(dc.lon, dc.lat, t.capital!.lon, t.capital!.lat) <= T.UNION_KM,
      );
      if (members.length + 1 < T.UNION_MIN_TRIBES) continue;
      members.sort((a, b) => b.pop - a.pop || a.id - b.id);
      const group = [D, ...members.slice(0, 4)];
      const mean = members.reduce((s, m) => s + m.pop, 0) / members.length;
      const dominant = D.pop >= mean * 1.25;
      let threat: Polity | null = null;
      for (const q of this.alive) {
        if (q.died || !q.capital || POLITY_STAGE_INDEX[q.stage] < 2 || q.pop < D.pop || Math.abs(q.capital.lat - dc.lat) * KM_PER_DEG > T.UNION_THREAT_KM) continue;
        if (this.cultDist(q.culture, D.culture) <= 0.4) continue;
        if (q.pop >= D.pop && kmBetween(dc.lon, dc.lat, q.capital.lon, q.capital.lat) <= T.UNION_THREAT_KM) {
          threat = q;
          break;
        }
      }
      if (!dominant && !threat) continue;
      if (!rng.chance(T.UNION_CHANCE)) continue;
      for (const m of group) used.add(m.id);
      const second = group[1];
      const joined = `${D.root}-${second.root}`;
      const root = joined.length <= 13 && isAcceptableName(joined) ? joined : D.root;
      const cult = this.cultureById.get(D.culture)!;
      const u = this.createPolity({
        rng,
        day,
        parent: D,
        culture: D.culture,
        stage: "tribe",
        birth: "tribalUnion",
        style: "union",
        root,
        colorBase: D.color,
        hue: [20, 40],
        flag: unionFlag(rng, group.map((m) => m.flag), year > T.TOTEMIC_UNTIL_YEAR_AS),
        near: { lon: dc.lon, lat: dc.lat },
        nume: group.find((m) => m.nume)?.nume ?? 0,
      });
      u.literate = group.some((m) => m.literate);
      const oldNames = group.map((m) => m.root);
      const leader = personName(cult.lang, `leader:${u.id}`);
      const cells: number[] = [];
      for (const m of group) {
        this.collectCells(m, cells);
        for (const s of m.settlements.slice()) this.moveSettlement(s, u);
      }
      u.capital = dc;
      this.world.field.assign(cells, cells.length, u.id, 40);
      for (const m of group) this.killPolity(m, day);
      this.aggregate(u);
      if (u.pop >= T.CHIEFDOM_POP) {
        u.stage = "chiefdom";
        this.rename(u);
      }
      const causes: ChronicleCause[] = [];
      if (dominant) causes.push({ kind: "dominantLeader", text: `sob a mão firme de ${leader}`, weight: 0.8 });
      if (threat) causes.push({ kind: "externalThreat", text: `temendo o avanço ${deName(this.nm(threat))}`, weight: 0.9 });
      const un = this.nm(u);
      const ev = this.emit(
        day,
        "tribalUnion",
        2,
        "civBirth",
        [u, ...group],
        { lon: dc.lon, lat: dc.lat, name: dc.name },
        causes,
        `${plural(un) ? "Nascem" : "Nasce"} ${withArticle(un)}`,
        `${yearPhrase(year)}, ${this.causeText(causes)}, as tribos de ${joinPt(oldNames)} juraram-se um só povo: ${plural(un) ? "nasceram" : "nasceu"} ${withArticle(un)}.`,
      );
      this.pendingTransfers.push({
        kind: "stamp",
        day,
        polityId: u.id,
        fromIds: group.map((m) => m.id),
        lon: dc.lon,
        lat: dc.lat,
        radiusKm: Math.round(Math.sqrt(cells.length / 3.14159) * 39 + 30),
        eventId: ev.id,
      });
    }
    if (used.size) this.refreshAlive();
  }

  /** Cells owned by `p` around its settlements (bbox scan). */
  private collectCells(p: Polity, out: number[]): void {
    const owner = this.world.field.owner;
    if (!p.capital) return;
    const cx = p.capital.cell % SIM_W;
    const cy = (p.capital.cell - cx) / SIM_W;
    let rx = 6;
    let ry = 6;
    for (const s of p.settlements) {
      const x = s.cell % SIM_W;
      const y = (s.cell - x) / SIM_W;
      let dx = Math.abs(x - cx);
      if (dx > SIM_W / 2) dx = SIM_W - dx;
      rx = Math.max(rx, dx + 16);
      ry = Math.max(ry, Math.abs(y - cy) + 16);
    }
    rx = Math.min(rx, SIM_W / 2);
    for (let y = Math.max(0, cy - ry); y <= Math.min(SIM_H - 1, cy + ry); y++) {
      for (let dx = -rx; dx < rx; dx++) {
        const c = y * SIM_W + ((cx + dx + SIM_W * 2) % SIM_W);
        if (owner[c] === p.id) out.push(c);
      }
    }
  }

  /** Split the mother's cells by nearest site (Voronoi in km). Returns cells per group index. */
  private voronoi(mother: Polity, sites: { s: Settlement; group: number }[], groups: number, maxKm: number): number[][] {
    const cells: number[] = [];
    this.collectCells(mother, cells);
    const out: number[][] = [];
    for (let i = 0; i < groups; i++) out.push([]);
    const g = this.world.grid;
    for (const c of cells) {
      const x = c % SIM_W;
      const y = (c - x) / SIM_W;
      const kx = g.cellKmX[y];
      let best = -1;
      let bestD = Infinity;
      for (const st of sites) {
        const sx = st.s.cell % SIM_W;
        const sy = (st.s.cell - sx) / SIM_W;
        let dx = Math.abs(x - sx);
        if (dx > SIM_W / 2) dx = SIM_W - dx;
        const ex = dx * kx;
        const ey = (y - sy) * g.cellKmY;
        const d = ex * ex + ey * ey;
        if (d < bestD) {
          bestD = d;
          best = st.group;
        }
      }
      if (best >= 0 && bestD <= maxKm * maxKm) out[best].push(c);
    }
    return out;
  }

  private aggregate(p: Polity): void {
    let urban = 0;
    for (const s of p.settlements) urban += s.pop;
    p.urban = urban;
    p.area = this.world.field.area[p.id] ?? p.area;
    p.pop = urban + p.rural;
  }

  /**
   * Prenúncio of a rising (Chronicle "Fermenta a revolta"). GDD §6f: the old yearly secession roll is
   * gone; towns critical for RISE_MONTHS rise in the monthly pass (risingsMonth), without any roll.
   */
  private birthsSecession(day: number, year: number): void {
    const list = this.alive.slice();
    for (const m of list) {
      if (m.died || !m.capital || m.settlements.length < 2) continue;
      const low = m.settlements.filter((s) => s !== m.capital && s.lowMonths >= T.UNREST_NOTICE_MONTHS);
      if (!low.length) {
        m.unrestAnnounced = false;
        continue;
      }
      if (!m.unrestAnnounced && day - m.unrestDay > T.UNREST_REANNOUNCE_YEARS * DAYS_PER_YEAR) {
        m.unrestAnnounced = true;
        m.unrestDay = day;
        const s0 = this.largest(low)!;
        this.emit(
          day,
          "unrest",
          1,
          "revolt",
          [m],
          { lon: s0.lon, lat: s0.lat, name: s0.name },
          [{ kind: "distance", text: "longe demais da capital", weight: 0.5 }],
          fitTitle(`Fermenta a revolta em ${s0.name}`, "Fermenta uma revolta"),
          `${yearPhrase(year)}, em ${s0.name} e arredores murmura-se contra ${withArticle(this.nm(m))}; o povo já não paga o tributo de bom grado.`,
        );
      }
    }
  }

  private secede(m: Polity, grp: Settlement[], day: number, year: number, rng: Rng): void {
    const capS = this.largest(grp)!;
    const culture = capS.culture || m.culture;
    const cult = this.cultureById.get(culture) ?? this.cultureById.get(m.culture)!;
    const mn = this.nm(m);
    const rebel = this.createPolity({
      rng,
      day,
      parent: m,
      culture: cult.id,
      stage: grp.reduce((t, g) => t + g.pop, 0) >= T.CHIEFDOM_POP / 2 ? "chiefdom" : "tribe",
      birth: "secession",
      style: "free",
      root: capS.name,
      colorBase: m.color,
      hue: [24, 44],
      flag: rebelFlag(rng, m.flag, this.envAt(capS.cell), year > T.TOTEMIC_UNTIL_YEAR_AS),
      near: { lon: capS.lon, lat: capS.lat },
      nume: cult.id !== m.culture ? 0 : m.nume,
    });
    const sites: { s: Settlement; group: number }[] = [];
    for (const s of m.settlements) sites.push({ s, group: grp.includes(s) ? 1 : 0 });
    const parts = this.voronoi(m, sites, 2, 420);
    for (const s of grp) this.moveSettlement(s, rebel);
    rebel.capital = capS;
    this.world.field.assign(parts[1], parts[1].length, rebel.id, 30);
    m.legitimacy = Math.max(0, m.legitimacy - 6);
    m.cohesion = Math.max(0, m.cohesion - 8);
    m.unrestAnnounced = false;
    for (const s of m.settlements) s.loyalty = Math.min(100, s.loyalty + 8);
    this.aggregate(rebel);
    this.aggregate(m);
    if (m.nume && cult.id !== m.culture && cult.parentId === m.culture) this.numeFollows(rebel, m.nume, cult, day, year);
    const leader = personName(cult.lang, `rebel:${rebel.id}`);
    const causes: ChronicleCause[] = [];
    const meanDays = grp.reduce((s, x) => s + x.days, 0) / grp.length;
    const reach = STAGE_REACH_DAYS[m.stage];
    if (meanDays > reach) causes.push({ kind: "distance", text: `a ${Math.round(meanDays)} dias de viagem da capital`, weight: 0.4 + Math.min(0.6, meanDays / reach / 4) });
    if (this.cultDist(culture, m.culture) >= 0.4) causes.push({ kind: "culture", text: "de outra fala e outros costumes", weight: 0.75 });
    if (m.overext > 0.1) causes.push({ kind: "overextension", text: `cansadas do tributo de ${m.root}`, weight: 0.5 + Math.min(0.4, m.overext) });
    if (m.legitimacy < 40) causes.push({ kind: "legitimacy", text: `descrentes da coroa de ${m.root}`, weight: 0.6 });
    if (!causes.length) causes.push({ kind: "tribute", text: `cansadas do tributo de ${m.root}`, weight: 0.5 });
    const rn = this.nm(rebel);
    const imp: 2 | 3 = POLITY_STAGE_INDEX[rebel.stage] >= 3 ? 3 : 2;
    const names = grp.slice(0, 3).map((s) => s.name);
    const ev = this.emit(
      day,
      "secession",
      imp,
      "revolt",
      [rebel, m],
      { lon: capS.lon, lat: capS.lat, name: capS.name },
      causes,
      `${plural(rn) ? "Nascem" : "Nasce"} ${withArticle(rn)}`,
      `${yearPhrase(year)}, ${grp.length > 1 ? `as cidades de ${joinPt(names)}` : `as gentes de ${capS.name}`}, ${this.causeText(causes)}, ergueram-se sob ${leader} e proclamaram ${withArticle(rn)}, rompendo com ${withArticle(mn)}.`,
    );
    this.pendingTransfers.push({
      kind: "crack",
      day,
      polityId: rebel.id,
      fromIds: [m.id],
      lon: capS.lon,
      lat: capS.lat,
      radiusKm: Math.round(Math.sqrt(parts[1].length / 3.14159) * 39 + 25),
      eventId: ev.id,
    });
    m.secessionsWeathered++;
    this.lin(m.lineage).secessionsWeathered++;
  }

  private birthsCollapse(day: number, year: number, rng: Rng): void {
    const list = this.alive.slice();
    for (const m of list) {
      if (m.died || !m.capital || POLITY_STAGE_INDEX[m.stage] < 2) continue;
      // Fragmented crowns (Old World cluster) break apart smaller and sooner.
      const mFrag = this.polFrag[m.id];
      if (m.settlements.length < Math.round(T.COLLAPSE_MIN_SETTLEMENTS * (1 - T.FRAG_COLLAPSE_SIZE * mFrag))) continue;
      if (m.legitimacy >= T.COLLAPSE_LEGIT + T.FRAG_COLLAPSE_LEGIT * mFrag) continue;
      // Without legitimacy a crown can only hold what a lesser one could (GDD: size > 1.5× capacity).
      const lesser = T.CAPACITY_SETTLEMENTS[POLITY_STAGE_INDEX[m.stage] - 1];
      if (m.settlements.length < lesser * T.COLLAPSE_SIZE * (1 - T.FRAG_COLLAPSE_SIZE * mFrag) && m.overext < 0.5) continue;
      if ((day - m.born) / DAYS_PER_YEAR < T.MIN_POLITY_YEARS) continue;
      if (this.alive.length + 3 > T.MAX_ALIVE || this.roomLeft(m.capital.cell) < 3 || !rng.chance(T.COLLAPSE_CHANCE * (1 + T.FRAG_COLLAPSE_CHANCE * mFrag))) continue;
      this.collapse(m, day, year, rng);
    }
  }

  private collapse(m: Polity, day: number, year: number, rng: Rng): void {
    const perSuccessor = T.COLLAPSE_SETTLEMENTS_PER_SUCCESSOR * (1 - T.FRAG_COLLAPSE_SPLIT * this.polFrag[m.id]);
    const k = clamp(Math.round(m.settlements.length / perSuccessor), 2, 5);
    // Seams first: every distinct people with a real share of the towns becomes its own successor,
    // led from its biggest town; then farthest-point seeds starting from the capital.
    const seeds: Settlement[] = [m.capital!];
    const seedCulture: number[] = [0];
    const byCulture = new Map<number, Settlement[]>();
    for (const s of m.settlements) {
      const c = s.culture || m.culture;
      let l = byCulture.get(c);
      if (!l) byCulture.set(c, (l = []));
      l.push(s);
    }
    const capCulture = m.capital!.culture || m.culture;
    const seams = [...byCulture.entries()]
      .filter(([c, l]) => c !== capCulture && l.length >= Math.max(2, m.settlements.length * T.COLLAPSE_CULTURE_SHARE) && this.cultDist(c, capCulture) >= 0.4)
      .sort((a, b) => b[1].length - a[1].length || a[0] - b[0]);
    for (const [c, l] of seams) {
      if (seeds.length >= 6) break;
      const lead = this.largest(l)!;
      if (seeds.includes(lead)) continue;
      seeds.push(lead);
      seedCulture.push(c);
    }
    while (seeds.length < k) {
      let best: Settlement | null = null;
      let bestD = -1;
      for (const s of m.settlements) {
        if (seeds.includes(s)) continue;
        let d = Infinity;
        for (const q of seeds) d = Math.min(d, kmBetween(s.lon, s.lat, q.lon, q.lat));
        d *= 0.6 + Math.min(1, s.pop / 20000) * 0.4;
        if (d > bestD) {
          bestD = d;
          best = s;
        }
      }
      if (!best) break;
      seeds.push(best);
      seedCulture.push(0);
    }
    const groupOf = new Map<number, number>();
    const groups: Settlement[][] = seeds.map(() => []);
    for (const s of m.settlements) {
      let gi = 0;
      let bd = Infinity;
      const sc = s.culture || m.culture;
      seeds.forEach((q, i) => {
        // Towns of a seam people follow their own leader (within reach); the rest go to the nearest seed.
        let d = kmBetween(s.lon, s.lat, q.lon, q.lat);
        if (seedCulture[i] && seedCulture[i] === sc && d < 900) d *= 0.35;
        if (d < bd) {
          bd = d;
          gi = i;
        }
      });
      groupOf.set(s.id, gi);
      groups[gi].push(s);
    }
    const sites = m.settlements.map((s) => ({ s, group: groupOf.get(s.id)! }));
    const parts = this.voronoi(m, sites, seeds.length, 500);
    const mn = this.nm(m);
    const succ: Polity[] = [];
    const prevUses = this.rootUses.get(m.root) ?? 1;
    // Most often a new house takes the old heartland and gives it a new name: the map must read the fall.
    const keepName = rng.chance(T.COLLAPSE_KEEP_NAME);
    groups.forEach((grp, i) => {
      if (!grp.length) return;
      const capS = seeds[i];
      const culture = capS.culture || m.culture;
      const heir = i === 0 && keepName;
      const stage: PolityStage = grp.length >= 8 && i === 0 ? "kingdom" : grp.length >= 3 ? "chiefdom" : "tribe";
      const p = this.createPolity({
        rng,
        day,
        parent: m,
        culture,
        stage,
        birth: "collapse",
        style: i === 0 ? "plain" : "successor",
        root: heir ? m.root : capS.name,
        ordinal: heir ? prevUses + 1 : 0,
        colorBase: m.color,
        hue: [20, 40],
        flag: heir ? kinFlag(rng, m.flag, this.envAt(capS.cell), year > T.TOTEMIC_UNTIL_YEAR_AS) : rebelFlag(rng, m.flag, this.envAt(capS.cell), year > T.TOTEMIC_UNTIL_YEAR_AS),
        near: { lon: capS.lon, lat: capS.lat },
        nume: culture !== m.culture ? 0 : m.nume,
      });
      p.literate = m.literate;
      for (const s of grp) this.moveSettlement(s, p);
      p.capital = capS;
      succ.push(p);
      this.world.field.assign(parts[i], parts[i].length, p.id, 30);
      this.aggregate(p);
    });
    this.killPolity(m, day);
    const causes: ChronicleCause[] = [
      { kind: "legitimacy", text: "sem legitimidade", weight: 0.8 },
      { kind: "overextension", text: "grande demais para se manter", weight: 0.7 },
    ];
    const imp = POLITY_STAGE_INDEX[m.stage] >= 3 ? 3 : 2;
    const ev = this.emit(
      day,
      "collapse",
      imp,
      "revolt",
      [...succ, m],
      this.placeOf(succ[0] ?? m),
      causes,
      fitTitle(`Cai ${withArticle(mn)}`, `Cai ${mn.article ? mn.article + " " : ""}${POLITY_STAGE_LABEL[m.stage]} de ${short(m)}`, `Colapso em ${short(m)}`),
      `${yearPhrase(year)}, ${withArticle(mn)}, ${this.causeText(causes)}, partiu-se em ${countPt(succ.length, false)} sucessores: ${joinPt(succ.map((s) => s.name))}.`,
    );
    for (const p of succ) {
      this.pendingTransfers.push({
        kind: "crack",
        day,
        polityId: p.id,
        fromIds: [m.id],
        lon: p.capital!.lon,
        lat: p.capital!.lat,
        radiusKm: Math.round(Math.sqrt(Math.max(1, p.area) / 3.14159) * 39 + 25),
        eventId: ev.id,
      });
    }
    this.refreshAlive();
  }

  private birthsColony(day: number, year: number, rng: Rng): void {
    if (this.alive.length >= T.MAX_ALIVE - T.COLONY_ROOM) return;
    const g = this.world.grid;
    const list = this.alive.slice();
    for (const m of list) {
      if (m.died || !m.capital || POLITY_STAGE_INDEX[m.stage] < 2 || (this.playerCtl.size && this.playerCtl.has(m.id))) continue;
      if (this.alive.length >= T.MAX_ALIVE - T.COLONY_ROOM) return;
      if ((day - m.lastColony) / DAYS_PER_YEAR < T.COLONY_COOLDOWN_YEARS) continue;
      let pressured = 0;
      for (const s of m.settlements) if (s.pop >= s.cap * 0.85) pressured++;
      const pressure = pressured / Math.max(1, m.settlements.length);
      if (!rng.chance(T.COLONY_CHANCE * (0.3 + pressure) * (m.lume > 0 ? 1.3 : 1))) continue;
      if (this.roomLeft(m.capital.cell) <= T.COLONY_ROOM) continue;
      const src = m.settlements[rng.int(0, m.settlements.length - 1)];
      const coastal = g.coastKm[src.cell] < 50;
      const site = this.findSite(rng, src.lon, src.lat, T.COLONY_KM, T.COLONY_MIN_FERT, coastal ? T.COLONY_SEA_KM_COASTAL : T.LAND_SEA_KM, 50);
      if (!site) {
        m.lastColony = day - (T.COLONY_COOLDOWN_YEARS - 10) * DAYS_PER_YEAR;
        continue;
      }
      m.lastColony = day;
      const colony = this.createPolity({
        rng,
        day,
        parent: m,
        culture: m.culture,
        stage: "tribe",
        birth: "colony",
        style: "colony",
        root: this.colonyRootAt(m, site.cell, site.lon, site.lat, coastal),
        colorBase: m.color,
        hue: [20, 40],
        flag: colonyFlag(rng, m.flag, this.envAt(site.cell), year > T.TOTEMIC_UNTIL_YEAR_AS),
        near: { lon: site.lon, lat: site.lat },
      });
      colony.literate = m.literate;
      const pop = Math.min(T.COLONY_POP, src.pop * 0.25);
      src.pop -= pop;
      const s = this.settleCity(colony, site.lon, site.lat, pop, day);
      this.aggregate(colony);
      const km = Math.round(kmBetween(src.lon, src.lat, site.lon, site.lat) / 10) * 10;
      const sea = !this.landPath(src.lon, src.lat, site.lon, site.lat, T.LAND_SEA_KM);
      const causes: ChronicleCause[] = [
        { kind: "fertileLand", text: "atrás de terra fértil e sem dono", weight: 0.7 },
        { kind: "overpopulation", text: "com as cidades cheias demais", weight: 0.3 + pressure * 0.5 },
      ];
      const cn = this.nm(colony);
      this.emit(
        day,
        "colony",
        2,
        "civBirth",
        [colony, m],
        { lon: s.lon, lat: s.lat, name: s.name },
        causes,
        fitTitle(`Colonos fundam ${withArticle(cn)}`, `Nasce ${cn.name}`),
        `${yearPhrase(year)}, colonos ${deName(this.nm(m))}, ${this.causeText(causes, 1)}, ${sea ? "cruzaram o mar" : `cruzaram ${km} km de terra sem dono`} rumo ao ${compassPt(src.lon, src.lat, site.lon, site.lat)} e fundaram ${cn.name}, com ${s.name} por primeira casa.`,
      );
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Identity: cultural / language splits (and the Nume splits with them)
  // ---------------------------------------------------------------------------------------------

  // =============================================================================================
  // Povos que chegam (GDD §4, decision 2026-11-29): new wandering peoples keep arriving until Year 0
  // =============================================================================================

  /** Yearly: spawn new peoples beyond the free borders of the crowns (rate per free front). */
  private arrivalsYear(day: number, year: number): void {
    if (year < T.ARRIVAL_STOP_YEAR_AS || !this.playable.length) return;
    if (this.arrivalRecs.length >= T.ARRIVAL_MAX_ACTIVE) return;
    // A full world still receives peoples, but they can only join a crown's border (no new polity).
    const full = this.alive.length >= T.MAX_ALIVE * T.ARRIVAL_ALIVE_SHARE;
    const rng = this.rngFor("arrive", year);
    const g = this.world.grid;
    const owner = this.world.field.owner;
    // Free front of each crown: sum of fertility of free land cells touching its owned cells, and
    // one front cell per crown (lowest per-year hash: deterministic, uniform along the front).
    const front = this.arrFront;
    const pick = this.arrPick;
    const pickK = this.arrPickK;
    for (const p of this.alive) {
      front[p.id] = 0;
      pick[p.id] = -1;
      pickK[p.id] = 2;
    }
    const pl = this.playable;
    const freeF = (n: number) => (!owner[n] && g.playable[n] && g.land[n] >= 160 && !this.blocked[n] ? g.fertility[n] : 0);
    for (let i = 0; i < pl.length; i++) {
      const c = pl[i];
      const o = owner[c];
      if (!o) continue;
      const x = c % SIM_W;
      const row = c - x;
      let f = freeF(row + ((x + SIM_W - 1) % SIM_W)) + freeF(row + ((x + 1) % SIM_W));
      if (c >= SIM_W) f += freeF(c - SIM_W);
      if (c + SIM_W < SIM_CELLS) f += freeF(c + SIM_W);
      if (f <= 0) continue;
      front[o] += f;
      const k = hash01(c, year * 7 + 3);
      if (k < pickK[o]) {
        pickK[o] = k;
        pick[o] = c;
      }
    }
    let spawned = 0;
    const hosts = this.alive.slice();
    for (const h of hosts) {
      if (spawned >= T.ARRIVAL_MAX_YEAR || this.arrivalRecs.length >= T.ARRIVAL_MAX_ACTIVE) break;
      if (h.died || !h.capital || h.stage === "band" || pick[h.id] < 0) continue;
      // Isolated crowns have long free fronts: they draw more newcomers (a civ never stays alone).
      const odds = T.ARRIVAL_CHANCE * Math.min(1, front[h.id] / T.ARRIVAL_FRONT_REF) * (h.stage === "tribe" ? 0.6 : 1);
      if (!rng.chance(odds)) continue;
      const fc = pick[h.id];
      const flon = simLonOf(fc);
      const flat = simLatOf(fc);
      const cls = this.classRoom(fc);
      if (!full && cls[0] >= cls[1]) continue;
      const origin = this.findSite(rng, flon, flat, T.ARRIVAL_ORIGIN_KM, 0.08, T.LAND_SEA_KM, 30);
      if (!origin) continue;
      const out = this.findSite(rng, flon, flat, T.ARRIVAL_OUTSIDE_KM, 0.18, T.LAND_SEA_KM, 24);
      const hostCult = this.cultureById.get(h.culture)!;
      const kin = rng.chance(T.ARRIVAL_KIN_CHANCE);
      const cult = this.arrivalCulture(kin ? hostCult : null, origin.lon, origin.lat, day, rng);
      // Join or found (deterministic): a strong, welcoming crown with little good free land around
      // takes them in on its border; good empty land and a foreign tongue make them found their own.
      const strength = clamp(h.pop / 30000, 0, 1);
      const hosp = 1 - clamp(this.cultDist(cult.id, h.culture), 0, 1);
      const freeGood = out ? g.fertility[out.cell] : 0;
      const room = clamp(this.roomLeft(fc) / Math.max(1, cls[1]), 0, 1);
      const jitter = rng.range(-0.15, 0.15);
      const join =
        !this.occ[fc] &&
        owner[fc] === h.id &&
        (!out || 0.45 * strength + 0.45 * hosp + 0.25 * (1 - room) - 0.55 * freeGood + jitter > 0.32);
      const target = join ? { lon: flon, lat: flat, cell: fc } : out;
      if (!target || (full && !join)) continue;
      this.spawnArrival(day, year, rng, cult, h, origin, target, join);
      spawned++;
    }
    // Rarer: a people out of the empty fertile wilds, far from everyone.
    if (!full && spawned < T.ARRIVAL_MAX_YEAR && this.arrivalRecs.length < T.ARRIVAL_MAX_ACTIVE && rng.chance(T.ARRIVAL_FAR_CHANCE)) {
      for (let t = 0; t < 40; t++) {
        const c = pl[rng.int(0, pl.length - 1)];
        if (owner[c] || this.blocked[c] || g.fertility[c] < 0.42 || g.land[c] < 160) continue;
        if (!this.freeAround(c, T.ARRIVAL_FAR_FREE_CELLS)) continue;
        const cls = this.classRoom(c);
        if (cls[0] >= cls[1]) break;
        const lon = simLonOf(c);
        const lat = simLatOf(c);
        const target = this.findSite(rng, lon, lat, [80, 260], 0.3, T.LAND_SEA_KM, 24);
        if (!target) continue;
        const cult = this.arrivalCulture(null, lon, lat, day, rng);
        this.spawnArrival(day, year, rng, cult, null, { lon, lat, cell: c }, target, false);
        this.arrivalStats.far++;
        break;
      }
    }
  }

  /** A culture of its own: a sound-shifted daughter of the host's, or a brand-new root tongue. */
  private arrivalCulture(kin: Culture | null, lon: number, lat: number, day: number, rng: Rng): Culture {
    if (kin) {
      const L = splitLanguage(kin.lang, this.nextLanguage++, rng, day);
      this.langs.push(L);
      return this.newCulture(kin.id, L, lon, lat, day, pickColor(rng, kin.color, 28, 60, []), rng);
    }
    return this.newCulture(0, null, lon, lat, day, { l: rng.range(0.62, 0.74), c: rng.range(0.1, 0.14), h: rng.next() * 360 }, rng);
  }

  private spawnArrival(
    day: number,
    year: number,
    rng: Rng,
    cult: Culture,
    host: Polity | null,
    origin: { lon: number; lat: number; cell: number },
    target: { lon: number; lat: number; cell: number },
    join: boolean,
  ): void {
    const p = this.createPolity({
      rng,
      day,
      parent: null,
      culture: cult.id,
      stage: "band",
      birth: "arrival",
      style: "plain",
      root: word(cult.lang, `p:${this.nextPolity}`),
      colorBase: cult.color,
      hue: [10, 30],
      flag: newFlag(rng, this.envAt(origin.cell), year > T.TOTEMIC_UNTIL_YEAR_AS),
      near: { lon: target.lon, lat: target.lat },
    });
    // Counted as a civ birth only once they actually found their own people (arrivalSettle).
    this.births.arrival = (this.births.arrival ?? 1) - 1;
    const s = this.addSettlement(p, origin.lon, origin.lat, Math.round(rng.range(T.ARRIVAL_POP[0], T.ARRIVAL_POP[1])), day, true, true);
    const km = kmBetween(origin.lon, origin.lat, target.lon, target.lat);
    s.tLon = target.lon;
    s.tLat = target.lat;
    s.trek = clamp(km / rng.range(T.ARRIVAL_TREK_DAYS[0], T.ARRIVAL_TREK_DAYS[1]), 2, 30);
    this.arrivalRecs.push({
      p,
      s,
      host: host?.id ?? 0,
      join,
      fromLon: origin.lon,
      fromLat: origin.lat,
      toLon: target.lon,
      toLat: target.lat,
      km: Math.max(1, km),
      day,
    });
    this.arrivalStats.spawned++;
    const people = cult.lang.people || `os ${p.root}`;
    const where = host ? `às margens ${deName(this.nm(host))}` : `às terras de ${landNameish(this, target.lon, target.lat)}`;
    const dir = compassPt(origin.lon, origin.lat, target.lon, target.lat);
    this.emit(
      day,
      "arrivalComing",
      1,
      "distant",
      host ? [p, host] : [p],
      { lon: origin.lon, lat: origin.lat, name: landNameish(this, origin.lon, origin.lat) },
      [{ kind: "fertileLand", text: "em busca de terra que os sustente", weight: 0.7 }],
      fitTitle(`Chegam ${people} ${where}`, `Chegam ${people}`),
      `${yearPhrase(year)}, vindos de terras ainda sem nome, ${people} seguiram rumo ao ${dir}: chegam ${people} ${where}, falando o ${cult.lang.name}.`,
    );
  }

  /** Monthly: peoples whose trek has ended settle (inside on the border strip, or found their own). */
  private arrivalsMonth(day: number): void {
    if (!this.arrivalRecs.length) return;
    const recs = this.arrivalRecs;
    let w = 0;
    for (let i = 0; i < recs.length; i++) {
      const a = recs[i];
      if (a.p.died || !a.s.alive || a.s.polity !== a.p.id) continue; // absorbed or conquered on the way
      if (a.s.trek) {
        recs[w++] = a;
        continue;
      }
      this.arrivalSettle(a, day);
    }
    recs.length = w;
  }

  private arrivalSettle(a: ArrivalRec, day: number): void {
    const year = yearOf(day);
    const owner = this.world.field.owner;
    const p = a.p;
    const s = a.s;
    const cult = this.cultureById.get(p.culture)!;
    const people = cult.lang.people || `os ${p.root}`;
    const People = people.charAt(0).toUpperCase() + people.slice(1);
    const host = a.host ? this.pol.get(a.host) : undefined;
    const cell = simCellOf(s.lon, s.lat);
    if (a.join && host && !host.died && host.capital && host.stage !== "band" && owner[cell] === host.id) {
      // Settle on the host's BORDER STRIP: contiguous edge cells (touching a cell not of the host),
      // grown from the arrival cell — never the interior, never scattered.
      // Snap to the nearest free host EDGE cell first (the trek may end a few cells inside).
      const edge = this.nearestEdgeCell(owner[s.cell] === host.id ? s.cell : cell, host.id, s.id);
      if (edge >= 0 && edge !== s.cell) {
        if (this.occ[s.cell] === s.id) this.occ[s.cell] = 0;
        this.occ[edge] = s.id;
        s.cell = edge;
        s.lon = simLonOf(edge);
        s.lat = simLatOf(edge);
      }
      // GDD §6f: no new town within CITY_MIN_KM of another (any realm). Arrivals that cannot raise a
      // town of their own on the border join the nearest town of the host instead.
      const tooNear = this.terrBuilt ? this.terr.nearestTown(s.lon, s.lat, CITY_MIN_KM, s.id) : null;
      if (tooNear) {
        const t = tooNear.s.polity === host.id ? tooNear.s : this.largest(host.settlements.filter((x) => x.alive && !x.mobile));
        if (t) {
          t.pop += s.pop;
          this.killSettlement(s);
          this.killPolity(p, day);
          this.aggregate(host);
          this.mobileDirty = true;
          this.emitDirty = true;
          this.arrivalStats.inside++;
          this.emit(
            day,
            "arrivalSettled",
            1,
            "distant",
            [host],
            { lon: t.lon, lat: t.lat, name: t.name },
            [{ kind: "culture", text: "gente de outra fala", weight: 0.8 }],
            fitTitle(`${People} se juntam a ${t.name}`, `${People} se juntam a ${short(host)}`),
            `${yearPhrase(year)}, ${people} chegam à fronteira ${deName(this.nm(host))} e, sem terra para erguer uma cidade própria, juntam-se a ${t.name}, com a sua fala e os seus deuses.`,
          );
          return;
        }
      }
      const strip = edge >= 0 ? this.borderStrip(edge, host.id, T.ARRIVAL_STRIP_CELLS) : [];
      if (edge < 0 || !this.isEdgeOf(s.cell, host.id)) this.arrivalStats.insideInterior++;
      for (const c of strip) {
        if (!this.isEdgeOf(c, host.id)) this.arrivalStats.insideInterior++;
        this.cultureField[c] = cult.id;
      }
      s.mobile = false;
      this.setlRev++;
      s.trek = 0;
      s.style = this.styleAt(s.cell, false);
      s.stage = this.stageForPop(s.pop, 0);
      s.culture = cult.id;
      this.moveSettlement(s, host);
      s.loyalty = T.ARRIVAL_LOYALTY;
      this.mobileDirty = true;
      this.emitDirty = true;
      this.killPolity(p, day);
      this.aggregate(host);
      this.arrivalStats.inside++;
      this.emit(
        day,
        "arrivalSettled",
        1,
        "distant",
        [host],
        { lon: s.lon, lat: s.lat, name: s.name },
        [{ kind: "culture", text: "gente de outra fala", weight: 0.8 }],
        fitTitle(`${People} se assentam na fronteira de ${short(host)}`, `${People} se assentam em ${short(host)}`),
        `${yearPhrase(year)}, ${people} se assentam na fronteira ${deName(this.nm(host))}: ergueram ${s.name} na orla do reino e ali ficaram, com a sua fala e os seus deuses.`,
      );
      return;
    }
    // Found their own people where the trek ended (a new Bando beside the civ).
    this.births.arrival = (this.births.arrival ?? 0) + 1;
    this.arrivalStats.outside++;
    s.homeLon = s.lon;
    s.homeLat = s.lat;
    if (!owner[s.cell]) this.world.field.assign([s.cell], 1, p.id, 25);
    const near = host && !host.died ? host : null;
    this.emit(
      day,
      "arrivalFounded",
      2,
      "civBirth",
      near ? [p, near] : [p],
      { lon: s.lon, lat: s.lat, name: landNameish(this, s.lon, s.lat) },
      [{ kind: "fertileLand", text: "numa terra livre", weight: 0.8 }],
      fitTitle(`${People} fundam um povo novo`, `Nasce ${withArticle(this.nm(p))}`),
      `${yearPhrase(year)}, ${people} fundam um povo novo${near ? ` ao lado ${deName(this.nm(near))}` : ""}: acenderam as fogueiras ${deName(this.nm(p))} numa terra livre.`,
    );
  }

  /** True when `c` belongs to `pid` and touches (4-adjacent) a cell that does not. */
  private isEdgeOf(c: number, pid: number): boolean {
    const owner = this.world.field.owner;
    if (owner[c] !== pid) return false;
    const x = c % SIM_W;
    const row = c - x;
    if (owner[row + ((x + SIM_W - 1) % SIM_W)] !== pid || owner[row + ((x + 1) % SIM_W)] !== pid) return true;
    if (c < SIM_W || owner[c - SIM_W] !== pid) return true;
    if (c + SIM_W >= SIM_CELLS || owner[c + SIM_W] !== pid) return true;
    return false;
  }

  /** 4-neighbours of a cell (lon wraps; no row past the poles). */
  private n4(c: number, out: number[]): number[] {
    out.length = 0;
    const x = c % SIM_W;
    const row = c - x;
    out.push(row + ((x + SIM_W - 1) % SIM_W), row + ((x + 1) % SIM_W));
    if (c >= SIM_W) out.push(c - SIM_W);
    if (c + SIM_W < SIM_CELLS) out.push(c + SIM_W);
    return out;
  }

  /** Nearest edge cell of `pid` reachable from `start` through `pid` cells (4-conn BFS), free of other settlements. */
  private nearestEdgeCell(start: number, pid: number, sid: number): number {
    const owner = this.world.field.owner;
    if (owner[start] !== pid) return -1;
    const seen = new Set<number>([start]);
    const q = [start];
    const nb: number[] = [];
    let fallback = -1;
    for (let k = 0; k < q.length && k < 4096; k++) {
      const c = q[k];
      if (this.isEdgeOf(c, pid)) {
        if (!this.occ[c] || this.occ[c] === sid) return c;
        if (fallback < 0) fallback = c;
      }
      for (const n of this.n4(c, nb)) {
        if (seen.has(n) || owner[n] !== pid) continue;
        seen.add(n);
        q.push(n);
      }
    }
    return fallback;
  }

  /** Contiguous edge cells of polity `pid` (each touches a non-`pid` cell), 4-conn BFS along the edge from `start`. */
  private borderStrip(start: number, pid: number, max: number): number[] {
    const out: number[] = [];
    if (!this.isEdgeOf(start, pid)) return out;
    const seen = new Set<number>([start]);
    const q = [start];
    const nb: number[] = [];
    for (let k = 0; k < q.length && out.length < max; k++) {
      const c = q[k];
      out.push(c);
      for (const n of this.n4(c, nb)) {
        if (seen.has(n) || !this.isEdgeOf(n, pid)) continue;
        seen.add(n);
        q.push(n);
      }
    }
    return out;
  }

  /** Peoples on the move (snapshot `arrivals`). */
  arrivalInfos(): ArrivalInfo[] {
    const out: ArrivalInfo[] = [];
    for (const a of this.arrivalRecs) {
      if (a.p.died || !a.s.alive || !a.s.trek) continue;
      const cult = this.cultureById.get(a.p.culture);
      const left = kmBetween(a.s.lon, a.s.lat, a.toLon, a.toLat);
      out.push({
        polityId: a.p.id,
        settlementId: a.s.id,
        people: cult?.lang.people || `os ${a.p.root}`,
        cultureId: a.p.culture,
        color: a.p.rgb,
        lon: a.s.lon,
        lat: a.s.lat,
        fromLon: a.fromLon,
        fromLat: a.fromLat,
        toLon: a.toLon,
        toLat: a.toLat,
        progress: clamp(1 - left / a.km, 0, 1),
        startDay: a.day,
        hostId: a.host,
        intent: a.join ? "join" : "found",
      });
    }
    return out;
  }

  private identity(day: number, year: number, rng: Rng): void {
    for (const p of this.alive) {
      if (p.died || !p.capital || p.stage === "band") continue;
      if ((day - p.lastSplit) / DAYS_PER_YEAR < T.CULTURE_SPLIT_YEARS) continue;
      const c = this.cultureById.get(p.culture);
      if (!c) continue;
      // Provinces far from the court start to speak differently (Coroa × Cultura, GDD §4).
      if (POLITY_STAGE_INDEX[p.stage] >= 2 && p.settlements.length >= 6) {
        const cap0 = p.capital;
        const far = p.settlements.filter((s) => s.culture === p.culture && kmBetween(s.lon, s.lat, cap0.lon, cap0.lat) >= T.REGION_SPLIT_KM);
        if (far.length >= 3 && rng.chance(T.REGION_SPLIT_CHANCE)) {
          this.splitRegion(p, c, far, day, year, rng);
          continue;
        }
      }
      const far = kmBetween(p.capital.lon, p.capital.lat, c.hearthLon, c.hearthLat) >= T.CULTURE_SPLIT_KM;
      const shared = this.alive.some((q) => q !== p && !q.died && q.culture === p.culture);
      if (!far || !shared) continue;
      if (!rng.chance(T.CULTURE_SPLIT_CHANCE * (p.birth === "seed" ? 0.6 : 1.2))) continue;
      this.splitCulture(p, c, day, year, rng);
    }
  }

  /** A regional daughter culture inside the realm: the far provinces' speech drifts away. */
  private splitRegion(p: Polity, c: Culture, far: Settlement[], day: number, year: number, rng: Rng): void {
    p.lastSplit = day;
    // Keep one coherent region: the settlements near the largest far one.
    const core = this.largest(far)!;
    const region = far.filter((s) => kmBetween(s.lon, s.lat, core.lon, core.lat) <= T.SECESSION_GROUP_KM * 1.2);
    const L = splitLanguage(c.lang, this.nextLanguage++, rng, day);
    this.langs.push(L);
    const nc = this.newCulture(c.id, L, core.lon, core.lat, day, pickColor(rng, c.color, 20, 40, []), rng);
    const g = this.world.grid;
    const nbuf = this.nb;
    for (const s of region) {
      s.culture = nc.id;
      const renamed = applyChanges(s.name, L.own);
      if (renamed !== s.name) {
        s.name = renamed;
        this.nameLog.push({ id: s.id, name: renamed });
      }
      this.cultureField[s.cell] = nc.id;
      const k = g.neighbours(s.cell, nbuf);
      for (let i = 0; i < k; i++) if (this.world.field.owner[nbuf[i]] === p.id) this.cultureField[nbuf[i]] = nc.id;
    }
    const names = region.slice(0, 3).map((s) => s.name);
    this.emit(
      day,
      "cultureSplit",
      1,
      "idea",
      [p],
      { lon: core.lon, lat: core.lat, name: core.name },
      [{ kind: "distance", text: "longe da corte", weight: 1 }],
      fitTitle(`Nasce o ${L.name} em ${core.name}`, `Nasce o ${L.name}`),
      `${yearPhrase(year)}, em ${joinPt(names)}, longe da corte de ${p.capital!.name}, a fala do povo mudou: do ${c.lang.name} nasceu o ${L.name}${sampleText(L.sample)}.`,
    );
  }

  private splitCulture(p: Polity, c: Culture, day: number, year: number, rng: Rng): void {
    p.lastSplit = day;
    const L = splitLanguage(c.lang, this.nextLanguage++, rng, day);
    this.langs.push(L);
    const nc = this.newCulture(c.id, L, p.capital!.lon, p.capital!.lat, day, pickColor(rng, c.color, 20, 40, []), rng);
    const old = p.culture;
    p.culture = nc.id;
    this.polCulture[p.id] = nc.id;
    for (const s of p.settlements) {
      if (s.culture !== old) continue;
      s.culture = nc.id;
      // Place names drift with the speech ("Kerasu" → "Hersu").
      const renamed = applyChanges(s.name, L.own);
      if (renamed !== s.name) {
        s.name = renamed;
        this.nameLog.push({ id: s.id, name: renamed });
      }
      this.cultureField[s.cell] = nc.id;
    }
    this.emit(
      day,
      "languageSplit",
      1,
      "idea",
      [p],
      this.placeOf(p),
      [{ kind: "culture", text: "longe do berço do seu povo", weight: 1 }],
      `Nasce o ${L.name}`,
      `${yearPhrase(year)}, longe do berço do seu povo, a gente ${deName(this.nm(p))} já falava diferente: do ${c.lang.name} nasceu o ${L.name}${sampleText(L.sample)}.`,
    );
    // The Nume splits with the language.
    const nu = this.numes.find((n) => n.id === p.nume);
    if (nu && nu.state === "vivo") {
      const name = word(L, nu.rootWord);
      const n2 = this.addNume(nu.nascenteId, nc.id, p, day, name, nu.epithet, nu.id, nu.rootWord);
      const i = nu.polityIds.indexOf(p.id);
      if (i >= 0) nu.polityIds.splice(i, 1);
      p.nume = n2.id;
      this.emit(
        day,
        "numeSplit",
        2,
        "omen",
        [p],
        this.placeOf(p),
        [{ kind: "faith", text: "com a fala mudada", weight: 1 }],
        fitTitle(`${nu.name} se divide: nasce ${name}`, `Nasce o Nume ${name}`),
        `${yearPhrase(year)}, com a fala mudada, também o deus mudou: ${withArticle(this.nm(p))} já não chama ${nu.name}, mas ${n2.fullName}.`,
      );
    }
  }

  /** The rebel's daughter culture keeps the mother's god under a sound-changed name. */
  private numeFollows(p: Polity, numeId: number, cult: Culture, day: number, year: number): void {
    const nu = this.numes.find((n) => n.id === numeId);
    if (!nu || nu.state !== "vivo") return;
    const name = word(cult.lang, nu.rootWord);
    if (name === nu.name) {
      p.nume = nu.id;
      if (!nu.polityIds.includes(p.id)) nu.polityIds.push(p.id);
      return;
    }
    const n2 = this.addNume(nu.nascenteId, cult.id, p, day, name, nu.epithet, nu.id, nu.rootWord);
    p.nume = n2.id;
    const i = nu.polityIds.indexOf(p.id);
    if (i >= 0) nu.polityIds.splice(i, 1);
    this.emit(
      day,
      "numeSplit",
      2,
      "omen",
      [p],
      this.placeOf(p),
      [{ kind: "faith", text: "com a fala mudada", weight: 1 }],
      fitTitle(`${nu.name} se divide: nasce ${name}`, `Nasce o Nume ${name}`),
      `${yearPhrase(year)}, os rebeldes levaram o deus consigo, mas já o chamavam de outro jeito: ${nu.name} tornou-se ${n2.fullName}.`,
    );
  }

  private addNume(nascenteId: number, cultureId: number, p: Polity, day: number, name: string, epithet: string, parentId: number, rootWord: string): Nume {
    const id = this.nextNume++;
    const n: Nume = {
      id,
      parentId,
      name,
      epithet,
      fullName: `${name}, ${epithet}`,
      nascenteId,
      cultureId,
      polityIds: [p.id],
      bornDay: day,
      vigor: 1,
      constellationSeed: mixSeed(this.base, "nume", id),
      state: "vivo",
      rootWord,
    };
    this.numes.push(n);
    this.culturesRev++;
    this.lin(p.lineage).numes++;
    return n;
  }

  private numesYear(day: number, year: number, rng: Rng): void {
    for (const n of this.nasc) {
      if (n.state === "apagada" || !n.holder) continue;
      const h = this.pol.get(n.holder);
      if (!h || h.died) continue;
      for (const k of [...h.hold.keys()]) if (k !== n.id && this.nasc.find((x) => x.id === k)?.holder !== h.id) h.hold.delete(k);
      const yrs = (h.hold.get(n.id) ?? 0) + 1;
      h.hold.set(n.id, yrs);
      if (h.nume || yrs < T.NUME_HOLD_YEARS || h.stage === "band") continue;
      const c = this.cultureById.get(h.culture)!;
      const key = `nume:${n.id}:${h.id}`;
      const name = word(c.lang, key);
      const fem = rng.chance(0.5);
      const ep = rng.pick(NASCENTE_EPITHETS[n.type as NascenteType][fem ? "f" : "m"]);
      const nu = this.addNume(n.id, c.id, h, day, name, ep, 0, key);
      h.nume = nu.id;
      const gens = Math.round(yrs / 25);
      this.emit(
        day,
        "numeBorn",
        2,
        "omen",
        [h],
        { lon: n.lon, lat: n.lat, name: n.name },
        [{ kind: "faith", text: `depois de ${gens} gerações de culto`, weight: 1 }],
        fitTitle(`Nasce ${nu.fullName}`, `Nasce o Nume ${name}`),
        `${yearPhrase(year)}, depois de ${gens} gerações cultuando ${this.nascArticle(n)}, ${withArticle(this.nm(h))} viu o Lume coagular-se num deus: ${nu.fullName}.`,
      );
    }
    for (const nu of this.numes) {
      if (nu.state !== "vivo") continue;
      const n = this.nasc.find((x) => x.id === nu.nascenteId);
      nu.vigor = n ? Math.round(n.live * (nu.polityIds.length ? 1 : 0.3) * 100) / 100 : 0;
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Lume timeline (GDD §8 calendar) and the Silêncio
  // ---------------------------------------------------------------------------------------------

  private timeline(day: number, year: number): void {
    const none: Polity[] = [];
    if (year === T.TOTEMIC_UNTIL_YEAR_AS) {
      for (const p of this.alive) {
        p.flag = withTotemic(p.flag, false);
        p.info.flag = p.flag;
      }
    }
    if (year === MINGUANTE_YEAR_AS) {
      // Where the omen is told: by the brightest living Nascente (tap-to-fly lands somewhere meaningful).
      let top: NascenteRec | null = null;
      for (const n of this.nasc) if (n.state !== "apagada" && (!top || n.live * n.power > top.live * top.power)) top = n;
      const at: Place = top ? { lon: top.lon, lat: top.lat, name: top.name } : this.marcoZero ?? { lon: 0, lat: 20, name: "" };
      const holder = top?.holder ? this.pol.get(top.holder) : undefined;
      const actors = holder && !holder.died ? [holder] : none;
      this.emit(
        day,
        "minguante",
        3,
        "omen",
        actors,
        at,
        [{ kind: "fate", text: "sem aviso", weight: 1 }],
        "Começa o Minguante",
        `${yearPhrase(year)}, sem aviso, as Nascentes começaram a perder o brilho${top ? `, e até ${this.nascArticle(top)} tremeluziu` : ""}; os sábios chamaram aquilo de Minguante.`,
      );
      this.emit(
        day,
        "lacuna",
        3,
        "omen",
        actors,
        at,
        [{ kind: "fate", text: "no céu noturno", weight: 1 }],
        "Surge a Lacuna no céu",
        `${yearPhrase(year)}, um vazio abriu-se entre as estrelas e começou a engoli-las uma a uma: a Lacuna.`,
      );
    }
  }

  private silence(day: number): void {
    this.ended = true;
    // Marco Zero: where the Lume was most concentrated in the last century.
    let best: NascenteRec | null = null;
    for (const n of this.nasc) if (!best || n.recent > best.recent) best = n;
    let place: Place = { lon: 0, lat: 20, name: "" };
    if (best && best.recent > 0) place = { lon: best.lon, lat: best.lat, name: best.name };
    else {
      let top: Polity | null = null;
      for (const p of this.alive) if (p.capital && (!top || p.lume > top.lume)) top = p;
      if (top?.capital) place = { lon: top.capital.lon, lat: top.capital.lat, name: top.capital.name };
    }
    this.marcoZero = place;
    const actors = this.alive.filter((p) => !p.died && POLITY_STAGE_INDEX[p.stage] >= 3).slice(0, 8);
    this.emit(
      day,
      "silence",
      3,
      "omen",
      actors,
      place,
      [{ kind: "fate", text: "no Marco Zero", weight: 1 }],
      "O Silêncio",
      `No Ano 0, o Silente desceu no Marco Zero${place.name ? `, junto ${place.name.startsWith("Fornalha") || place.name.startsWith("Agulha") || place.name.startsWith("Fenda") || place.name.startsWith("Cicatriz") ? "à" : "ao"} ${place.name}` : ""}; o ouro se apagou e a cor escorreu do mundo.`,
    );
    for (const n of this.nasc) {
      if (n.type !== "cicatriz") {
        n.live = 0;
        n.state = "apagada";
      }
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Endings and Legado
  // ---------------------------------------------------------------------------------------------

  private polityEnds(p: Polity, day: number, by: Polity | null, at?: Place): ChronicleEvent {
    const place = at ?? (p.capital ? this.placeOf(p) : by ? this.placeOf(by) : { lon: 0, lat: 0, name: "" });
    this.killPolity(p, day);
    const y = yearPhrase(yearOf(day));
    if (p.stage === "band" && !by) {
      return this.emit(day, "polityEnd", 0, "distant", [p], place, [{ kind: "fate", text: "dispersos", weight: 1 }], fitTitle(`Some ${withArticle(this.nm(p))}`, `Some o povo de ${short(p)}`), `${y}, ${withArticle(this.nm(p))} dispersou-se entre os povos vizinhos.`);
    }
    const imp = POLITY_STAGE_INDEX[p.stage] >= 3 ? 2 : POLITY_STAGE_INDEX[p.stage] === 2 ? 1 : 0;
    if (by) {
      return this.emit(
        day,
        "polityEnd",
        imp as 0 | 1 | 2,
        "distant",
        [p, by],
        place,
        [{ kind: "externalThreat", text: `à sombra ${deName(this.nm(by))}`, weight: 1 }],
        fitTitle(`${short(by)} absorve ${short(p)}`, `Fim de ${short(p)}`),
        `${y}, à sombra ${deName(this.nm(by))}, ${withArticle(this.nm(p))} ${vb(this.nm(p), "perdeu", "perderam")} a independência: ${place.name || "a sua capital"} passou a pagar tributo a ${short(by)}.`,
      );
    }
    return this.emit(
      day,
      "polityEnd",
      imp as 0 | 1 | 2,
      "distant",
      [p],
      place,
      [{ kind: "fate", text: "absorvido pelos vizinhos", weight: 1 }],
      fitTitle(`Fim ${deName(this.nm(p))}`, `Fim de ${short(p)}`),
      `${y}, as últimas terras ${deName(this.nm(p))} passaram a outras mãos, e o nome caiu em desuso.`,
    );
  }

  private legacyYear(): void {
    for (const p of this.alive) {
      if (p.died) continue;
      const l = this.lin(p.lineage);
      l.sangue += p.pop / 20000;
      l.terra += p.area / 200;
      const score = p.pop * Math.max(1, p.area);
      if (score > l.bestScore) {
        l.bestScore = score;
        l.bestId = p.id;
      }
    }
  }

  legacy(lineage: number): LegacyScore | null {
    const l = this.lineage.get(lineage);
    if (!l) return null;
    let aliveCities = 0;
    let founded = 0;
    for (const s of this.setl) if (s.alive && s.foundLineage === lineage) aliveCities++;
    founded = l.cities;
    let daughterShare = 0;
    for (const p of this.pol.values()) if (p.lineage === lineage && p.parentId) daughterShare += 1;
    // People-years grow without bound; a square-root scale keeps Sangue comparable to the other parts.
    const sangue = Math.round(8 * Math.sqrt(Math.max(0, l.sangue)));
    const terra = Math.round(l.terra);
    const filhas = Math.round(200 * l.daughters + 0.05 * (sangue + terra) * Math.min(1, daughterShare / Math.max(1, daughterShare + 1)));
    // Long-lived realms found hundreds of villages: Memória also grows on a square-root scale.
    const memoria = Math.round(40 * Math.sqrt(Math.max(0, 50 * (founded - aliveCities) + 150 * aliveCities + 150 * l.numes + 5 * l.events)));
    const fratura = Math.round(100 * l.secessionsWeathered + 0.3 * l.cohesionYears);
    const best = this.pol.get(l.bestId);
    const lines: string[] = [];
    lines.push(`Fundou ${founded} ${founded === 1 ? "povoado" : "povoados"}; ${aliveCities} ainda de pé${this.ended ? " no Silêncio" : ""}.`);
    if (l.daughters) lines.push(`Deu origem a ${l.daughters} ${l.daughters === 1 ? "nação-filha" : "nações-filhas"}.`);
    if (l.numes) lines.push(`${l.numes === 1 ? "Um Nume nasceu" : `${l.numes} Numes nasceram`} da sua fé.`);
    if (l.secessionsWeathered) lines.push(`Resistiu a ${l.secessionsWeathered} ${l.secessionsWeathered === 1 ? "secessão" : "secessões"}.`);
    lines.push(`Entrou ${l.events} ${l.events === 1 ? "vez" : "vezes"} na Crônica.`);
    // Life story (8–15 lines when the lineage lived that much): founding first, then the turns, in order.
    const story = l.milestones.slice();
    if (story.length > MILESTONE_SHOW) {
      const keep = new Set<number>([0]);
      const ranked = story.map((m, i) => ({ m, i })).slice(1).sort((a, b) => b.m.importance - a.m.importance || a.i - b.i);
      for (const r of ranked) {
        if (keep.size >= MILESTONE_SHOW) break;
        keep.add(r.i);
      }
      for (let i = story.length - 1; i >= 0; i--) if (!keep.has(i)) story.splice(i, 1);
    }
    story.sort((a, b) => a.day - b.day);
    for (const m of story) lines.push(m.text);
    return {
      lineageId: lineage,
      name: best?.name ?? "",
      total: sangue + terra + filhas + memoria + fratura,
      sangue,
      terra,
      filhas,
      memoria,
      fratura,
      lines,
    };
  }

  // =============================================================================================
  // Read side
  // =============================================================================================

  polities(): PolityInfo[] {
    const out: PolityInfo[] = [];
    for (const p of this.alive) {
      if (p.died) continue;
      const i = p.info;
      i.cultureId = p.culture;
      i.languageId = this.cultureById.get(p.culture)?.lang.id ?? 0;
      i.numeId = p.nume;
      i.stage = p.stage;
      i.name = p.name;
      i.root = p.root;
      i.shortName = short(p);
      i.flag = p.flag;
      i.capitalId = p.capital?.id ?? 0;
      i.capitalLon = p.capital?.lon ?? 0;
      i.capitalLat = p.capital?.lat ?? 0;
      i.pop = Math.round(p.pop);
      i.area = this.world.field.area[p.id] ?? p.area;
      i.settlements = p.settlements.length;
      i.lume = Math.round(p.lume);
      i.lumeIncome = Math.round(p.lumeIncome);
      i.legitimacy = Math.round(p.legitimacy);
      i.cohesion = Math.round(p.cohesion);
      i.unrest = Math.round(p.unrest * 100) / 100;
      out.push(i);
    }
    return out;
  }

  writeSettlements(into: SettlementBlock | null, empty: (n: number) => SettlementBlock): SettlementBlock {
    const n = this.setl.length;
    const b = into && into.id.length >= n && into.id.byteLength > 0 ? into : empty(Math.max(64, Math.ceil(n * 1.25)));
    const year = yearOf(this.world.day);
    const coastKm = this.world.grid.coastKm;
    const river = this.world.grid.river;
    const nearNascente = this.nearNascente;
    const setl = this.setl;
    let k = 0;
    let lastId = -1;
    let p: Polity | undefined;
    for (let i = 0; i < setl.length; i++) {
      const s = setl[i];
      if (!s.alive) continue;
      // Settlements of one polity are mostly contiguous in the list: reuse the last lookup.
      if (s.polity !== lastId) {
        lastId = s.polity;
        p = this.pol.get(lastId);
      }
      const cell = s.cell;
      let f = 0;
      if (p?.capital === s) f |= SETTLEMENT_FLAG.capital;
      if (s.mobile) f |= SETTLEMENT_FLAG.mobile;
      if (coastKm[cell] < 40) f |= SETTLEMENT_FLAG.coastal;
      if (river[cell] >= 4) f |= SETTLEMENT_FLAG.river;
      if (p?.nume && s.stage >= 2) f |= SETTLEMENT_FLAG.temple;
      if (s.grewYear - year <= 1 && s.grewYear >= year) f |= SETTLEMENT_FLAG.grew;
      const nn = nearNascente[cell];
      if (nn && this.nasc[nn - 1].holder === s.polity && this.nasc[nn - 1].state !== "apagada") f |= SETTLEMENT_FLAG.lume;
      b.id[k] = s.id;
      b.lon[k] = s.lon;
      b.lat[k] = s.lat;
      b.stage[k] = s.stage;
      b.pop[k] = s.pop;
      b.polityId[k] = s.polity;
      b.cultureId[k] = s.culture;
      b.style[k] = s.style;
      b.flags[k] = f;
      b.foundedDay[k] = s.founded;
      k++;
    }
    b.count = k;
    return b;
  }

  settlementNamesSince(seq: number): SettlementName[] {
    // seq 0 = everything (first snapshot, lookups); otherwise drain the changes since the last call.
    if (seq <= 0) {
      this.nameLog = [];
      return this.setl.filter((s) => s.alive).map((s) => ({ id: s.id, name: s.name }));
    }
    const out = this.nameLog;
    this.nameLog = [];
    return out;
  }

  cultureInfos(): CultureInfo[] {
    return this.cultures.map((c) => c.info);
  }

  languageInfos(): LanguageInfo[] {
    return this.langs.map((L) => ({
      id: L.id,
      parentId: L.parentId,
      name: L.name,
      seed: L.rootSeed,
      soundChanges: L.own.map((id) => soundChangeLabel(id)),
      sample: L.sample,
    }));
  }

  numeInfos(): NumeInfo[] {
    return this.numes.map((n) => ({
      id: n.id,
      parentId: n.parentId,
      name: n.name,
      epithet: n.epithet,
      fullName: n.fullName,
      nascenteId: n.nascenteId,
      cultureId: n.cultureId,
      polityIds: n.polityIds.slice(),
      bornDay: n.bornDay,
      vigor: n.vigor,
      constellationSeed: n.constellationSeed,
      state: n.state,
    }));
  }

  nascenteInfos(): NascenteLive[] {
    return this.nasc.map((n) => ({ id: n.id, live: Math.round(n.live * 1000) / 1000, holder: n.holder, state: n.state, relightDay: n.relightDay }));
  }

  clock(): WorldClock {
    const year = yearOf(this.world.day);
    let live = 0;
    let total = 0;
    for (const n of this.nasc) {
      live += n.live * n.power;
      total += n.power;
    }
    const t = year <= MINGUANTE_YEAR_AS ? clamp((MINGUANTE_YEAR_AS - year) / MINGUANTE_YEAR_AS, 0, 1) : 0;
    return { lacuna: this.ended ? 1 : t * (0.45 + 0.55 * t), lumeTotal: total ? live / total : 1, silenced: this.ended ? 1 : 0 };
  }

  drainEvents(): ChronicleEvent[] {
    // M2 drains every day while breakpoints are set: never allocate when nothing is pending.
    if (!this.pendingEvents.length) return NO_EVENTS;
    const e = this.pendingEvents;
    this.pendingEvents = [];
    return e;
  }

  drainTransfers(): TransferFx[] {
    if (!this.pendingTransfers.length) return NO_TRANSFERS;
    const t = this.pendingTransfers;
    this.pendingTransfers = [];
    return t;
  }

  lineageOf(id: number): number {
    return this.pol.get(id)?.lineage ?? id;
  }

  /** out[p.id] = 1 for every living polity of `lineage` (fog / seen masks; no PolityInfo refresh). */
  markLineage(lineage: number, out: Uint8Array): void {
    for (const p of this.alive) if (!p.died && p.lineage === lineage && p.id < out.length) out[p.id] = 1;
  }

  staticInfo(): Pick<SimStatic, "bands" | "cultures" | "ermos" | "rascunhos" | "followCandidates"> {
    return {
      bands: this.seededBands,
      cultures: this.seededCultures,
      ermos: this.ermos.slice(),
      rascunhos: this.rascunhos.slice(),
      followCandidates: this.currentCandidates(),
    };
  }

  /**
   * Bands to follow: the seed bands at day 0 (most fertile first = "Escolher por mim"); when the
   * world starts later (?day=), the living polities, smallest first, most fertile first.
   */
  private currentCandidates(): SimStatic["followCandidates"] {
    const seedAlive = this.followCandidates.filter((c) => {
      const p = this.pol.get(c.polityId);
      return p && !p.died;
    });
    if (seedAlive.length >= this.followCandidates.length * 0.5) {
      return seedAlive.map((c) => {
        const p = this.pol.get(c.polityId)!;
        return p.capital ? { ...c, name: p.name, lon: p.capital.lon, lat: p.capital.lat } : c;
      });
    }
    const g = this.world.grid;
    return this.alive
      .filter((p) => !p.died && p.capital)
      .map((p) => ({ polityId: p.id, lon: p.capital!.lon, lat: p.capital!.lat, name: p.name, fertility: g.fertility[p.capital!.cell], si: POLITY_STAGE_INDEX[p.stage] }))
      .sort((a, b) => a.si - b.si || b.fertility - a.fertility || a.polityId - b.polityId)
      .slice(0, 150)
      .map(({ polityId, lon, lat, name, fertility }) => ({ polityId, lon, lat, name, fertility }));
  }

  polityDetail(id: number): PolityDetail | null {
    const p = this.pol.get(id);
    if (!p) return null;
    if (!p.died) this.polities();
    const c = this.cultureById.get(p.culture) ?? null;
    const ancestry: { id: number; name: string }[] = [];
    let q = this.pol.get(p.parentId);
    for (let i = 0; q && i < 64; i++) {
      ancestry.push({ id: q.id, name: q.name });
      q = this.pol.get(q.parentId);
    }
    const nume = this.numeInfos().find((n) => n.id === p.nume) ?? null;
    const lang = c ? (this.languageInfos().find((l) => l.id === c.lang.id) ?? null) : null;
    return {
      polity: { ...p.info },
      culture: c?.info ?? null,
      language: lang,
      nume,
      ancestry,
      daughters: p.daughters.map((d) => {
        const x = this.pol.get(d)!;
        return { id: d, name: x.name, alive: !x.died };
      }),
      cities: p.settlements
        .slice()
        .sort((a, b) => b.pop - a.pop || a.id - b.id)
        .slice(0, 8)
        .map((s) => ({ id: s.id, name: s.name, stage: s.stage, pop: Math.round(s.pop) })),
      eventIds: p.events.slice(),
    };
  }

  lineageDetail(id: number): LineageDetail | null {
    if (!this.lineage.has(id)) return null;
    const nodes: LineageDetail["nodes"] = [];
    for (const p of this.pol.values()) {
      if (p.lineage !== id) continue;
      nodes.push({ id: p.id, parentId: p.parentId, name: p.name, bornDay: p.born, diedDay: p.died, stage: p.stage });
    }
    return { lineageId: id, nodes };
  }

  stats(): Omit<SimStats, "checksum"> {
    const polities: Record<PolityStage, number> = { band: 0, tribe: 0, chiefdom: 0, kingdom: 0, empire: 0 };
    let pop = 0;
    for (const p of this.alive) {
      if (p.died) continue;
      polities[p.stage]++;
      pop += p.pop;
    }
    const settlements = [0, 0, 0, 0, 0];
    for (const s of this.setl) if (s.alive) settlements[s.stage]++;
    return { day: this.world.day, polities, births: { ...this.births }, settlements, pop: Math.round(pop) };
  }

  /** Stages ever reached (stage changes are recorded here). */
  readonly reached = new Set<PolityStage>();
  /** Realms that began as kingdoms (start rule 2026-12-04): demoted only when left with one town. */
  readonly startKingdoms = new Set<number>();
  depletedCount = 0;

  /** Extra harness numbers (not part of the contract). */
  debugStats() {
    return {
      alive: this.alive.filter((p) => !p.died).length,
      total: this.pol.size,
      cultures: this.cultures.length,
      languages: this.langs.length,
      numes: this.numes.length,
      reached: POLITY_STAGES.filter((s) => this.reached.has(s)),
      depleted: this.depletedCount,
      events: this.nextEvent - 1,
      marcoZero: this.marcoZero,
    };
  }

  // =============================================================================================
  // M2 bridge hooks (sim-war, docs/M2-SPEC.md §2.2). Additive: none of these run in M1/spectator
  // mode unless a war/crown module calls them. society/bridge.ts wraps them as SocietyBridge.
  // =============================================================================================

  /** Live settlement by id (null if gone). */
  liveSettlement(id: number): Settlement | null {
    const s = this.setlById.get(id);
    return s && s.alive ? s : null;
  }

  livePolity(id: number): Polity | null {
    const p = this.pol.get(id);
    return p && !p.died ? p : null;
  }

  /** Settlement whose cell this is (0 = none). */
  settlementOnCell(cell: number): number {
    const id = this.occ[cell];
    if (!id) return 0;
    const s = this.setlById.get(id);
    return s && s.alive ? id : 0;
  }

  /** Every live settlement in list order (economy scans; no allocation). */
  forEachSettlement(fn: (s: Settlement) => void): void {
    const setl = this.setl;
    for (let i = 0; i < setl.length; i++) {
      const s = setl[i];
      if (s.alive) fn(s);
    }
  }

  /** The settlement (and, with `withBasin`, its basin cells) change hands (siege fell / peace cession). */
  transferSettlementTo(id: number, to: number, day: number, withBasin: boolean, basinDays: number, scratch: Int32Array): boolean {
    const s = this.liveSettlement(id);
    const winner = this.livePolity(to);
    if (!s || !winner || s.polity === to || s.mobile) return false;
    const from = this.pol.get(s.polity);
    let n = 0;
    // GDD §6f: with city territories the town carries its own cells (moveSettlement); the old travel
    // basin only applies before cityOf exists (first month of a game).
    if (withBasin && from && !this.terrBuilt) n = this.world.field.basin(s.cell, from.id, basinDays, scratch);
    const at = { lon: s.lon, lat: s.lat, name: s.name };
    this.moveSettlement(s, winner);
    if (n > 0) this.world.field.assign(scratch, n, to, 35);
    else this.world.field.assign([s.cell], 1, to, 35);
    this.emitDirty = true;
    this.classDirty = true;
    this.aggregate(winner);
    if (from && !from.died) {
      if (!from.settlements.length) {
        this.polityEnds(from, day, winner, at);
        this.refreshAlive();
      } else this.aggregate(from);
    }
    return true;
  }

  addSettlementPop(id: number, delta: number): void {
    const s = this.liveSettlement(id);
    if (!s) return;
    s.pop = Math.max(1, s.pop + delta);
    const p = this.pol.get(s.polity);
    if (p && !p.died) this.aggregate(p);
  }

  addSettlementLoyalty(id: number, delta: number, cause?: PushCause): void {
    const s = this.liveSettlement(id);
    if (!s) return;
    s.loyalty = clamp(s.loyalty + delta, 0, 100);
    // Recorded by cause for the revolt tooltip (GDD §6f "motivos e o peso de cada um").
    const pu = s.push ?? (s.push = [0, 0, 0, 0, 0, 0]);
    pu[cause === "sol" ? PUSH.sol : cause === "tax" ? PUSH.tax : PUSH.other] += delta;
  }

  /** Resolved risings older than 30 years are forgotten (yearly). */
  private pruneRisings(day: number): void {
    if (this.risings.length && this.risings.some((r) => r.state >= 2 && day - r.day > 30 * DAYS_PER_YEAR)) this.risings = this.risings.filter((r) => r.state < 2 || day - r.day <= 30 * DAYS_PER_YEAR);
  }

  addPolityLegitimacy(id: number, delta: number): void {
    const p = this.livePolity(id);
    if (p) p.legitimacy = clamp(p.legitimacy + delta, 0, 100);
  }

  spendPolityLume(id: number, amount: number): boolean {
    const p = this.livePolity(id);
    if (!p || p.lume < amount) return false;
    p.lume -= amount;
    return true;
  }

  /** A town of `polity` may be founded on the centre of `cell` (GDD §6f rules: territory.ts check()). */
  canFoundAt(polity: number, cell: number): boolean {
    return this.terr.check(polity, simLonOf(cell), simLatOf(cell)).ok;
  }

  /**
   * Colonists without an exact point (dev scenarios, old callers): the centre of `cell`, else the
   * nearest valid cell centre within 2 cells (fixed ring order: deterministic). GDD §6f rules apply.
   */
  foundSettlementAt(polity: number, cell: number, pop: number, day: number): number {
    const p = this.livePolity(polity);
    if (!p) return 0;
    const x0 = cell % SIM_W;
    const y0 = (cell - x0) / SIM_W;
    let best = -1;
    let bestD = 1e9;
    for (let dy = -2; dy <= 2; dy++) {
      const y = y0 + dy;
      if (y < 0 || y >= SIM_H) continue;
      for (let dx = -2; dx <= 2; dx++) {
        const d = dx * dx + dy * dy;
        if (d >= bestD) continue;
        const c = y * SIM_W + ((x0 + dx + SIM_W) % SIM_W);
        if (this.canFoundAt(polity, c)) {
          best = c;
          bestD = d;
        }
      }
    }
    if (best < 0) return 0;
    cell = best;
    const s = this.settleCity(p, simLonOf(cell), simLatOf(cell), Math.max(1, pop), day);
    this.aggregate(p);
    return s.id;
  }

  /**
   * Decision 4 (revised 2026-12-01): the founding ceremony is the union of the clans. A BAND becomes a
   * TRIBE at once: its camps settle where they stand (aldeia: a stage ≥ 1 town, so it can raise its
   * one host; the clans gather in the capital up to an aldeia's people), the realm takes the tribe
   * stage and name. No Chronicle event of its own (the dynastyFounded entry carries it). Returns
   * false when the polity is gone or is not a band (nothing changes). Deterministic, no RNG.
   */
  promoteBandToTribe(polity: number, day: number): boolean {
    const p = this.livePolity(polity);
    if (!p || p.stage !== "band") return false;
    const cap = p.capital;
    for (const s of p.settlements) {
      if (!s.alive) continue;
      if (s.mobile) {
        s.mobile = false;
        this.setlRev++;
        s.trek = 0;
        s.style = this.styleAt(s.cell, false);
      }
      if (s === cap && s.pop < SETTLEMENT_STAGE_POP[1]) s.pop = SETTLEMENT_STAGE_POP[1];
      s.stage = Math.max(1, this.stageForPop(s.pop, 0)) as SettlementStage;
      // The camp becomes a town plate: re-send its name (view-only delta) so a map that missed the
      // first full name list still labels the new capital (bug: capital plate missing after "Nasce um povo").
      this.nameLog.push({ id: s.id, name: s.name });
    }
    p.stage = "tribe";
    p.stageDay = day;
    this.reached.add("tribe");
    this.rename(p);
    this.mobileDirty = true;
    this.emitDirty = true;
    this.classDirty = true;
    this.adoptTerritory(p);
    this.aggregate(p);
    return true;
  }

  /**
   * Start as a kingdom (user request 2026-12-04): the player's people and the four cradle realms
   * (Grécia, Egito, Mesopotâmia, Pérsia) begin as KINGDOMS, never tribes: the band settles, its
   * capital grows to a Vila past the kingdom threshold, `villages` aldeias are founded around it
   * (nearest valid cells on a fixed ring: deterministic, no RNG), the land around them is claimed,
   * and the realm takes the kingdom stage with writing. Such a realm only falls back to chiefdom when
   * it is left with a single town (the usual 4 towns / 35 mil rule would undo it at once).
   */
  promoteToKingdom(polity: number, day: number, villages = 3): boolean {
    const p = this.livePolity(polity);
    if (!p) return false;
    if (p.stage === "band" && !this.promoteBandToTribe(polity, day)) return false;
    if (POLITY_STAGE_INDEX[p.stage] >= 3) return false;
    const cap = p.capital;
    if (!cap) return false;
    if (cap.pop < T.KINGDOM_TOWN_POP + 1000) cap.pop = T.KINGDOM_TOWN_POP + 1000;
    cap.stage = Math.max(2, this.stageForPop(cap.pop, 0)) as SettlementStage;
    // GDD §6f: the aldeias keep 100 km from every town (the capital included) and ~10 km from any
    // node: fixed km rings and bearings (deterministic, no RNG); each point may nudge a little.
    let made = 0;
    for (const km of [115, 140, 170, 210]) {
      for (const deg of [0, 120, 240, 60, 180, 300, 30, 150, 270, 90, 210, 330]) {
        if (made >= villages) break;
        const [lon, lat] = offsetKm(cap.lon, cap.lat, km * dcosDeg(deg), km * dsinDeg(deg));
        if (this.foundCityAt(polity, lon, lat, SETTLEMENT_STAGE_POP[1] + 200, day, true)) made++;
      }
    }
    p.literate = true;
    if (p.legitimacy < T.KINGDOM_LEGITIMACY + 10) p.legitimacy = T.KINGDOM_LEGITIMACY + 10;
    p.stage = "kingdom";
    p.stageDay = day;
    this.reached.add("kingdom");
    this.startKingdoms.add(p.id);
    this.rename(p);
    this.emitDirty = true;
    this.classDirty = true;
    // The capital (now a Vila) takes its territory at once; the band's roaming land is reconciled.
    this.adoptTerritory(p);
    this.aggregate(p);
    return true;
  }

  /** moveCamp order: the band camp walks to (lon, lat) and settles its home there. */
  setCampTarget(id: number, lon: number, lat: number): void {
    const s = this.liveSettlement(id);
    if (!s || !s.mobile) return;
    s.tLon = lon;
    s.tLat = lat;
    s.homeLon = lon;
    s.homeLat = lat;
    s.trek = 0;
  }

  setPlayerControlled(polity: number, on: boolean): void {
    if (on) this.playerCtl.add(polity);
    else this.playerCtl.delete(polity);
  }

  /**
   * M5 Passada B "Criar civilização" (create-civ): the player's chosen realm root, people/language
   * name, colour hue and flag, applied once at the founding ceremony (an order: replays match). The
   * values are saved with the polity/culture records (the society codec saves the whole graph).
   */
  applyCustomCiv(polity: number, civ: { realmName: string; cultureName: string; hue: number; flag: import("../types").FlagSpec | null }): boolean {
    const p = this.pol.get(polity);
    if (!p || p.died) return false;
    if (civ.realmName) {
      p.root = civ.realmName;
      this.rename(p);
      p.info.root = p.root;
      p.info.name = p.name;
      p.info.shortName = p.root;
    }
    if (civ.hue >= 0 && civ.hue <= 360) {
      p.color = fitGamut({ l: p.color.l, c: Math.max(0.11, p.color.c), h: civ.hue });
      p.rgb = oklchToRgb(p.color);
      p.info.color = p.rgb;
      p.info.colorOklch = p.color;
    }
    if (civ.flag) {
      p.flag = withTotemic(civ.flag, p.flag.totemic);
      p.info.flag = p.flag;
    }
    if (civ.cultureName) {
      const c = this.cultureById.get(p.culture);
      if (c) {
        const f = ethnicForms(civ.cultureName);
        c.lang.name = f.language;
        c.lang.adjective = f.adjective;
        c.lang.people = f.people;
        c.info.name = f.people;
        c.info.adjective = f.adjective;
        this.culturesRev++;
      }
    }
    return true;
  }

  /** Legitimacy 0..100 of a live polity (economy: Autoridade term). */
  legitimacyOf(polity: number): number {
    return this.pol.get(polity)?.legitimacy ?? 0;
  }

  /** Overextension of a live polity (economy: Autoridade term). */
  overextOf(polity: number): number {
    return this.pol.get(polity)?.overext ?? 0;
  }

  /**
   * War LOD (§2.14): ONE M1 conquest() roll of `attacker` against `defender` — the yearly M1 odds
   * (CONQUEST_CHANCE × (vigor − 1) × 4, ×(1 + FRAG_WAR × frag) in the warlike cluster), the M1 target
   * rules (pop ratio, size, shared border) and the M1 transfer (stamp, polityEnd). Seeded per
   * (attacker, defender, day). Returns true if land changed hands.
   */
  abstractConquestRoll(attacker: number, defender: number, day: number): boolean {
    const q = this.livePolity(attacker);
    const p = this.livePolity(defender);
    if (!q || !p || !q.capital || !p.capital || q === p) return false;
    if (p.settlements.length > T.CONQUEST_MAX_SETTLEMENTS || p.settlements.some((x) => x.mobile)) return false;
    if (POLITY_STAGE_INDEX[p.stage] > POLITY_STAGE_INDEX[q.stage] || q.pop < p.pop * T.CONQUEST_RATIO) return false;
    const qFrag = this.polFrag[q.id];
    const warlike = qFrag >= T.FRAG_WAR_MIN && this.density[q.capital.cell] >= T.DENSE_CLASS;
    const rng = this.rngFor("abstractConquest", attacker, defender, day);
    if (!rng.chance(T.CONQUEST_CHANCE * Math.max(0, q.vigor - 1) * 4 * (warlike ? 1 + T.FRAG_WAR * qFrag : 1))) return false;
    const cells: number[] = [];
    this.collectCells(p, cells);
    if (!cells.length || !this.touches(cells, q.id)) return false;
    q.lastConquest = day;
    const at = this.placeOf(p);
    for (const s of p.settlements.slice()) this.moveSettlement(s, q);
    this.world.field.assign(cells, cells.length, q.id, 35);
    const ev = this.polityEnds(p, day, q, at);
    this.pendingTransfers.push({
      kind: "stamp",
      day,
      polityId: q.id,
      fromIds: [p.id],
      lon: at.lon,
      lat: at.lat,
      radiusKm: Math.round(Math.sqrt(cells.length / 3.14159) * 39 + 20),
      eventId: ev.id,
    });
    this.aggregate(q);
    this.emitDirty = true;
    this.refreshAlive();
    return true;
  }

  /** An M2 Chronicle event (id allocated here so ids stay monotonic; recorded in polity/lineage history). */
  emitExternal(e: Omit<ChronicleEvent, "id">): number {
    const ev: ChronicleEvent = { ...e, id: this.nextEvent++, title: fitTitle(e.title) };
    this.pendingEvents.push(ev);
    for (const id of e.actors) {
      const a = this.pol.get(id);
      if (!a) continue;
      a.events.unshift(ev.id);
      if (a.events.length > 20) a.events.length = 20;
    }
    for (const l of e.lineages) {
      const ls = this.lin(l);
      ls.events++;
      this.milestone(ls, ev);
    }
    return ev.id;
  }

  pushTransferFx(fx: TransferFx): void {
    this.pendingTransfers.push(fx);
  }

  /** A pt-BR-flavoured place name near a cell: the nearest settlement's name, else a land word. */
  placeNameAt(cell: number): string {
    const g = this.world.grid;
    const lon = simLonOf(cell);
    const lat = simLatOf(cell);
    let best: Settlement | null = null;
    let bestKm = 160;
    for (const s of this.setl) {
      if (!s.alive) continue;
      const dLat = s.lat - lat;
      if (dLat > 2 || dLat < -2) continue;
      const km = kmBetween(lon, lat, s.lon, s.lat);
      if (km < bestKm) {
        bestKm = km;
        best = s;
      }
    }
    const root = best ? best.name : landNameish(this, lon, lat);
    const h = Math.imul(cell, 2654435761) >>> 0;
    const t = g.terrain[cell];
    const pick = (a: readonly string[]) => a[h % a.length];
    if (g.river[cell] >= 5) return pick([`Vau de ${root}`, `Margens de ${root}`, `Vau ${VAU_ADJ[(h >>> 8) % VAU_ADJ.length]}`]);
    if (t === TERRAIN.mountain) return pick([`Passo de ${root}`, `Garganta de ${root}`]);
    if (t === TERRAIN.hills) return pick([`Colinas de ${root}`, `Outeiro de ${root}`]);
    if (t === TERRAIN.forest) return pick([`Mata de ${root}`, `Bosque de ${root}`]);
    if (t === TERRAIN.marsh) return `Brejos de ${root}`;
    if (t === TERRAIN.desert) return pick([`Areias de ${root}`, `Dunas de ${root}`]);
    if (g.coastKm[cell] < 25) return pick([`Praia de ${root}`, `Enseada de ${root}`]);
    return best && bestKm < 25 ? pick([`Muros de ${root}`, `Campos de ${root}`]) : pick([`Campos de ${root}`, `Planície de ${root}`]);
  }

  /** A procedural word in the polity's language (house names, rulers, hosts). */
  polityWord(polity: number, seed: number): string {
    const p = this.pol.get(polity);
    const c = p ? this.cultureById.get(p.culture) : undefined;
    if (!c) return "Sem-Nome";
    return word(c.lang, `m2:${seed}`);
  }

  /** Short name of a polity ("Toruma"); "" if unknown. */
  shortNameOf(polity: number): string {
    const p = this.pol.get(polity);
    return p ? short(p) : "";
  }

  checksum(h0: number): number {
    let h = fnv(h0, this.alive.length);
    for (const p of this.alive) {
      if (p.died) continue;
      h = fnv(h, p.id);
      h = fnv(h, POLITY_STAGE_INDEX[p.stage]);
      h = fnv(h, Math.round(p.pop));
      h = fnv(h, p.settlements.length);
      h = fnv(h, Math.round(p.legitimacy * 16));
      h = fnv(h, flagHash(p.flag));
      h = fnv(h, Math.round(p.color.h * 8));
    }
    for (const s of this.setl) {
      if (!s.alive) continue;
      h = fnv(h, s.id);
      h = fnv(h, s.cell);
      h = fnv(h, Math.round(s.pop));
      h = fnv(h, Math.round(s.loyalty * 8));
      // GDD §6f Revolta (absent in old saves → 0): relief, calm, rising.
      if (s.relief || s.calmUntil || s.rising) {
        h = fnv(h, (s.relief ? 1 : 0) + (s.rising ?? 0) * 2);
        h = fnv(h, s.calmUntil ?? 0);
      }
    }
    for (const r of this.risings) h = fnv(h, r.id * 8 + r.state + r.warId * 65536);
    for (const n of this.nasc) h = fnv(h, Math.round(n.live * 4096) + n.holder * 7);
    h = fnv(h, this.cultures.length);
    h = fnv(h, this.numes.length);
    h = fnv(h, this.nextEvent);
    h = fnv(h, this.terrN | 0);
    return h >>> 0;
  }
}


/** " (Kerasu → Hersu)" from the first sample whose form actually changed, or "". */
/** Per-type quota of lineage milestones (types not listed never enter the folio). */
const MILESTONE_TYPE_CAP: Partial<Record<ChronicleEventType, number>> = {
  cityFounded: 1,
  stageUp: 6,
  stageDown: 2,
  cityGrew: 2,
  exodus: 2,
  tribalUnion: 2,
  secession: 3,
  collapse: 2,
  colony: 2,
  nascenteCaptured: 2,
  nascenteDepleted: 1,
  numeBorn: 2,
  numeSplit: 1,
  polityEnd: 2,
  languageSplit: 1,
  cultureSplit: 1,
};
const MILESTONE_KEEP = 24;
/** Shared empty drains (never mutated by readers: Simulation only iterates them). */
const NO_EVENTS: ChronicleEvent[] = [];
const NO_TRANSFERS: TransferFx[] = [];
/** Milestones shown on the folio. */
const MILESTONE_SHOW = 14;

function sampleText(sample: readonly string[]): string {
  for (const s of sample) {
    const [a, b] = s.split(" → ");
    if (a && b && a !== b) return ` (${a} → ${b})`;
  }
  return "";
}

/** Emitter power by settlement stage (acampamento … metrópole). */
const EMIT_POWER = [25, 45, 80, 130, 150, 150, 150, 150];

function short(p: Polity): string {
  return p.root;
}

const VAU_ADJ = ["Cinzento", "Fundo", "Largo", "Antigo", "das Pedras", "dos Juncos"];

function landNameish(e: SocietyEngine, lon: number, lat: number): string {
  return regionLanguage(lon, lat, e.loreSeed).name(`land:${Math.round(lon / 8)}:${Math.round(lat / 8)}`);
}
