/**
 * The whole simulation in one object (docs/M1-SPEC.md §2): grid + influence field (sim-world) +
 * society (sim-society), the fixed per-day order, yearly checksums and snapshot building. Owned by
 * sim-world. Runs unchanged in the Worker (worker.ts) and headless in Node (scripts/sim/run.ts).
 *
 * Wall time is passed in (`now`) and only decides how many days fit in a slice — never what happens
 * in them (determinism). Fog/labels/snapshots are view state and never feed back into the sim.
 */
import { DAYS_PER_YEAR, START_YEAR_AS } from "../core/types";
import { mixSeed } from "../core/names";
import {
  BIRTH_EVENT_TYPES,
  INFLUENCE_EVERY_DAYS,
  SILENCE_DAY,
  SIM_CELLS,
  SIM_W,
  SETTLEMENT_FLAG,
  SETTLEMENT_STAGE_POP,
  simCellOf,
  simLatOf,
  simLonOf,
  type BreakpointCategories,
  type ChronicleEvent,
  type SimCheckpoint,
  type StateCodec,
  type WarMode,
  type LineageId,
  type OrderEnvelope,
  type OrderRecord,
  type OrderResult,
  type PolityId,
  type PolityInfo,
  type RealmEconomy,
  type SettlementBlock,
  type SimGrid,
  type SimQuery,
  type SimQueryResult,
  type SimSnapshot,
  type SimStatic,
  type SimWorldApi,
  type SocietyApi,
  type SocietyBridge,
  type TerrainClass,
  type TransferFx,
  type WarAlert,
  type WarApi,
} from "./types";
import {
  createFogTracker,
  createInfluenceField,
  createLabelWriter,
  loadSimGrid,
  type FogTracker,
  type InfluenceFieldImpl,
  type LabelWriter,
  type SimDataSource,
} from "./world";
import { createFogKnowledge, type FogKnowledge } from "./world/fog"; // M5 sim-explore
import { FNV_OFFSET } from "./world/math";
import { createSociety } from "./society";
import { createWar, type WarLumeHooks } from "./war";
import { installSeaRouter, navyPathHooks } from "./war/seaPath"; // M5 Passada B navy-path
import { createCrown, type CrownImpl } from "./crown";
import { createFaith, type FaithApi } from "./faith";
import { createLume, isLumeOrder, type LumeApi, type LumeArmyView, type LumeEvent, type KnownIntent, type LumeRascunhoView } from "./lume";
import { createEras, type ErasApi } from "./eras";
import { IDEAS } from "./ideas/catalog";
import { createIdeas, isResearchOrder, type IdeasApi, type IdeaSettlement } from "./ideas";
import { createEconomy, type EconomyImpl } from "./economy";
import { wireEconomy, isEconOrder, econEventToChronicle } from "./economy/wire";
import { areaPotentials } from "./economy/deposits";
import { foundRefusalText } from "./society/territory";
import { WAR_REACH_DAYS } from "./crown/reach";
import { TimelapseRecorder } from "../../ui/hud/silence/timelapse";
import { SIM_PROTOCOL_VERSION } from "./protocol";
import { CheckpointError, checkCheckpoint, checkpointSteps, readCheckpoint, writeCheckpoint, type CheckpointParts } from "./save/checkpoint";
import type { DevScenarioKind, DevScenarioOrder } from "./crown/devScenario";

/** Month start days of the year (GDD calendar; mirrors src/game/time/calendar.ts MONTH_START_DAY). */
const MONTH_START = new Uint8Array(DAYS_PER_YEAR);
for (const d of [0, 30, 60, 91, 122, 152, 183, 213, 243, 274, 304, 334]) MONTH_START[d] = 1;

/** Turn the shareable seed text into the master seed ("a7f3" ≡ "A7F3"). */
export function worldSeedOf(seedText: string): number {
  return mixSeed("topkings-mundo", seedText.trim().toUpperCase());
}

export interface SimulationOptions {
  /** Shareable seed text ("A7F3"). */
  seed: string;
  source: SimDataSource;
  /** Fast-forward to this day before the first snapshot (dev). */
  startDay?: number;
  /** Build the society (default: sim-society's createSociety). The harness may inject another. */
  societyFactory?: (world: SimWorldApi) => SocietyApi;
  /** Collect per-phase timings (harness). */
  profile?: boolean;
  /** M2a: player orders to re-apply, each right before its `beforeDay` (deterministic replay). */
  replay?: OrderRecord[];
  /**
   * M2a save/resume (docs/M2-SPEC.md §2.15): start from this checkpoint instead of day 0. Throws
   * CheckpointError on a seed/protocol/version mismatch or a missing codec (the worker then starts
   * a fresh world).
   */
  restore?: SimCheckpoint;
  /** Harness: the war AI plays the player's realm (headless bot, "--crown bot"). */
  bot?: boolean;
}

/** Buffers the snapshot writer may reuse (returned by the main thread through "release"). */
export interface SnapshotPool {
  /** A buffer of exactly `bytes`, or null when the pool for that size is empty. */
  take(bytes: number): ArrayBuffer | null;
  give(buf: ArrayBuffer): void;
  /** A recycled settlements block (or null). */
  takeSettlements?(): SettlementBlock | null;
}

export interface SnapshotOptions {
  /** Fold the territory into the fog mask (worker: ≤ 2 Hz). Default true. */
  fog?: boolean;
  /** Recompute curved labels if anything changed (default true). */
  labels?: boolean;
}

/** Per-phase timings collected when `profile` is on (ms). */
export interface SimProfile {
  influence: number[];
  /** M2a: war.daily per day (ms). */
  war: number[];
  /** M2a: crown.daily (AI tactics, dynasty checks) per day (ms). */
  crownDaily: number[];
  /** M2a: per month: war.monthly (economy) and crown.monthly (diplomacy + AI strategy), ms. */
  warMonthly: number[];
  crownMonthly: number[];
  /** M4: faith.monthly + ideas.monthly per month (ms), timed apart from crownMonthly (crown + AI only). */
  faithIdeasMonthly: number[];
  /** Influence tick split (carry-over p95 spike hunt): emitters, field.step, afterInfluence (society + war). */
  tickEmit: number[];
  tickField: number[];
  tickAfter: number[];
  yearly: number[];
  monthly: number[];
  snapshot: number[];
  daysTimed: number;
  msTotal: number;
}

/** Cells per checksum slice of a stepped checkpoint (1/16 of the field). */
const CHECKSUM_BLOCK_CELLS = 32768;
/** GDD §6f: the city-territory plane (2 MB) is resent at most this often in sim days (sooner when urgent). */
export const CITY_LAYER_MIN_DAYS = 10;
/** GDD §6f: the per-town revolt layer is resent at most this often (it changes monthly). */
export const REVOLT_LAYER_MIN_DAYS = 5;
/** Harness only (TOPKINGS_STRICT_RESTORE=1): a restore whose state checksum differs throws instead of warning. */
const STRICT_RESTORE_CHECKSUM = typeof process !== "undefined" && process.env?.TOPKINGS_STRICT_RESTORE === "1";

/** Sight (km) of a new player realm around its own settlements when it starts (fog + who it knows). */
const START_SIGHT_KM = 220;

export class Simulation {
  /** Last fully simulated day (−1 before day 0 ran). */
  day = -1;
  followPolity: PolityId = 0;
  followLineage: LineageId = 0;
  reveal = false;
  wantCulture = false;
  /** Called after each simulated year with its checksum. */
  onYear: ((yearAS: number, checksum: number) => void) | null = null;
  /** Last yearly checksum. */
  lastChecksum = 0;
  readonly seedText: string;
  readonly seed: number;
  readonly society: SocietyApi;
  readonly grid: SimGrid;
  readonly field: InfluenceFieldImpl;
  readonly startDay: number;
  readonly profile: SimProfile | null;
  /** M2a: the military + economy machine (sim-war) and the will (sim-crown). */
  readonly war: WarApi;
  readonly crown: CrownImpl;
  /** M2b "o Lume" (sim-lume): Profecia, heroes, Rascunho hunt/tame, Relicários. */
  readonly lume: LumeApi;
  /** M3 sim-faith: pantheons, Cisma, sincretismo, Numes Apagados, campo de Fé. */
  readonly faith: FaithApi;
  /** M3 world eras (sim-eras): Saara Verde, Minguante, Elipse, Século Calado. */
  readonly eras: ErasApi;
  /** M3 sim-ideas: 24 Ideas spreading as fronts (Escolas × Engenho × Mãos Nuas). */
  readonly ideas: IdeasApi;
  /** M4 "O Mercado" (econ-integration): goods, strata, Feiras, taxes, treaties (economy/index.ts). */
  readonly economy: EconomyImpl;
  /** M5 sim-explore: who knows whom + unit/treaty cloud reveals (also `world.fog`). */
  readonly knowledge: FogKnowledge;
  private sentKnownRev = -1;
  private sentKnownFor = 0;
  private knownCache: PolityId[] | undefined = undefined;
  private mergedViewRev = -1;
  /** M3 ui-silence: per-century ownership frames (saved, not checksummed: observation only). */
  readonly timelapse = new TimelapseRecorder();
  /** Lume events since the last snapshot (view state). */
  private pendingLume: LumeEvent[] = [];

  /** Events / transfers drained from the society since the last snapshot. */
  private pendingEvents: ChronicleEvent[] = [];
  private pendingTransfers: TransferFx[] = [];
  private urgent = false;
  private daysSinceSnapshot = 0;
  private seq = 0;
  private ticksSinceSnapshot = 0;
  private yearsSinceSnapshot = 0;
  private yearsSinceCulture = 1;
  private labelsDirty = true;
  private sentCulturesRev = -1;
  private sentNumesKey = "";
  private lastCulture: Uint16Array | null = null;
  private fog: FogTracker;
  private fogDirty = true;
  private fogPending = false;
  private fogMode: "none" | "reveal" | "lineage" | "" = "";
  private labels: LabelWriter;
  private isLineage = new Uint8Array(65536);
  private settleCache: SettlementBlock | null = null;
  /** Settlement names as sent in snapshots (for "at" queries; never consumes the society's deltas). */
  private names = new Map<number, string>();
  private settleCacheDay = -2;
  // Perf (wall time; view only).
  private perfMsPerDay = 0;
  private perfMsPerTick = 0;
  private now: () => number = () => 0;
  private worldDay = 0;
  // ---- M2a: orders, breakpoints (docs/M2-SPEC.md §3) ----
  /** Replay records not applied yet, sorted by (beforeDay, seq). */
  private replay: OrderRecord[] = [];
  private replayAt = 0;
  private breakpoints = new Set<string>();
  /** Day after which a breakpoint fired (-1 = none): advance() stops there until clearHalt(). */
  private haltDay = -1;
  private haltEvents: number[] = [];
  private pendingAlerts: WarAlert[] = [];
  private sentRoutesOnce = false;
  private sentOccupationRev = -1;
  /** GDD §6f city layer: revision and day of the last send (−1 = never). */
  private sentTerritoryRev = -1;
  private sentTerritoryDay = -1e9;
  /** GDD §6f revolt layer: revision and day of the last send (−1 = never). */
  private sentRevoltRev = -1;
  private sentRevoltDay = -1e9;

  private constructor(opts: SimulationOptions, grid: SimGrid, field: InfluenceFieldImpl) {
    this.seedText = opts.seed.trim().toUpperCase() || "A7F3";
    this.seed = worldSeedOf(this.seedText);
    this.grid = grid;
    this.field = field;
    this.startDay = Math.max(0, Math.floor(opts.startDay ?? 0));
    this.profile = opts.profile
      ? { influence: [], war: [], crownDaily: [], warMonthly: [], crownMonthly: [], faithIdeasMonthly: [], tickEmit: [], tickField: [], tickAfter: [], yearly: [], monthly: [], snapshot: [], daysTimed: 0, msTotal: 0 }
      : null;
    const dayOf = () => this.worldDay;
    this.knowledge = createFogKnowledge({
      grid,
      owner: () => field.owner,
      lineageOf: (p) => this.society.lineageOf(p),
      alive: () => this.society.polities().map((p) => p.id),
      forEachBand: (fn) =>
        (this.society.bridge as import("./society/bridge").WarBridge | null | undefined)?.forEachSettlement((s) => {
          if (s.mobile) fn(s.polity, s.cell);
        }),
      viewLineage: () => this.fogLineage,
      // Known maps (GDD §6h.1 "Mapa conhecido da IA"): parent realm and settled towns.
      parentOf: (p) => {
        const b = this.society.bridge as import("./society/bridge").WarBridge | null | undefined;
        for (const q of b?.polityList() ?? []) if (q.id === p) return q.parentId || 0;
        return 0;
      },
      forEachTown: (fn) =>
        (this.society.bridge as import("./society/bridge").WarBridge | null | undefined)?.forEachSettlement((s) => {
          if (s.alive && !s.mobile) fn(s.polity, s.cell);
        }),
      townCellsOf: (p) => {
        const b = this.society.bridge as import("./society/bridge").WarBridge | null | undefined;
        const out: number[] = [];
        for (const s of b?.settlementObjsOf(p) ?? []) if (s.alive && !s.mobile) out.push(s.cell);
        return out;
      },
    });
    const world: SimWorldApi = {
      grid,
      field,
      fog: this.knowledge,
      seed: this.seed,
      seedText: this.seedText,
      get day() {
        return dayOf();
      },
    };
    // M3: eras first (the Saara starts green before the society seeds its bands); deps are lazy.
    this.eras = createEras({
      grid,
      seed: this.seed,
      emit: () => (this.society.bridge ? (e) => this.society.bridge!.emitEvent(e) : null),
      polities: () => this.society.polities(),
      spendLume: (p, a) => this.society.bridge?.spendLume(p, a) ?? false,
      placeName: (c) => this.society.bridge?.placeName(c) ?? "",
    });
    this.society = (opts.societyFactory ?? createSociety)(world);
    const bridge = this.society.bridge ?? null;
    // The war module reads diplomacy through the crown, which is created right after it.
    let crownRef: CrownImpl | null = null;
    const diplomacy = {
      atWar: (a: PolityId, b: PolityId) => crownRef?.atWar(a, b) ?? false,
      warBetween: (a: PolityId, b: PolityId) => crownRef?.warBetween(a, b) ?? 0,
      warsOf: (p: PolityId) => crownRef?.warsOf(p) ?? 0,
      weariness: (p: PolityId) => crownRef?.weariness(p) ?? 0,
      warMode: (w: number): WarMode => crownRef?.warMode(w) ?? "abstract",
      // M5 sim-diplo: borders (own / war / open borders / alliance) and allies.
      canEnter: (a: PolityId, b: PolityId) => crownRef?.canEnter(a, b) ?? true,
      isAlly: (a: PolityId, b: PolityId) => crownRef?.isAlly(a, b) ?? false,
      // M5 Passada B (perf2): ports usable by a fleet (own, alliance, portShare).
      canUsePort: (a: PolityId, b: PolityId) => crownRef?.canUsePort(a, b) ?? a === b,
      get playerPolity() {
        return crownRef?.playerPolity ?? 0;
      },
      get playerLineage() {
        return crownRef?.playerLineage ?? 0;
      },
    };
    this.war = createWar({ world, field, society: this.society, bridge, diplomacy });
    this.crown = createCrown({ world, field, society: this.society, bridge, war: this.war });
    crownRef = this.crown;
    // Fixed borders (user request 2026-12-04): settled peoples keep their land without support and
    // lose it only to an enemy at war (or by cession at the peace); bands still roam (old field).
    if (bridge) {
      const settled = (p: PolityId) => {
        const st = bridge.stageOf(p);
        return st !== null && st !== "band";
      };
      // GDD §6f: settled land is the sum of its cities' territories (society/territory.ts). Influence
      // never moves it (not even at war: only cities are conquered) and settled peoples never claim
      // land by influence; bands still roam over free and band land.
      field.setBorderRules(
        settled,
        (o, c) => !settled(o) && !settled(c),
        (p) => !settled(p),
      );
    }
    // M5 sim-diplo: ranking inputs (Ideas known, Tesouro; the crown adds people); reveal/knows come from world.fog.
    this.crown.setDiploHooks({
      ideas: (p) => {
        let m = (this.ideas ? this.ideas.adopted(p) : 0) >>> 0;
        let n = 0;
        while (m) {
          m &= m - 1;
          n++;
        }
        return n;
      },
      economy: (p) => {
        const eng = (this.war as unknown as { engine?: { S: { econ: Map<number, { riqueza: number }> } } }).engine;
        return Math.max(0, eng?.S.econ.get(p)?.riqueza ?? 0);
      },
    });
    this.lume = this.createLumeModule(bridge);
    this.faith = createFaith({ seed: world.seed, society: this.society, field, bridge });
    this.crown.attachLume(this.lume); // M2b: AI heroes + dev scenarios (sim-crown)
    // M3 sim-ideas: the live bridge is a society WarBridge (forEachSettlement / lume).
    const ib = bridge as unknown as { forEachSettlement?(fn: (s: IdeaSettlement) => void): void; lume?(p: PolityId): number } | null;
    this.ideas = createIdeas({
      seed: this.seed,
      forEachSettlement: (fn) => ib?.forEachSettlement?.(fn),
      stageOf: (p) => bridge?.stageOf(p) ?? null,
      lume: (p) => ib?.lume?.(p) ?? 0,
      addLoyalty: (id, d) => bridge?.addLoyalty(id, d),
      addPop: (id, d) => bridge?.addPop(id, d),
      // M5 sim-research: points from letrados / Instrução / education budget (economy built just below)
      letrados: (p) => this.economy?.realmView(p)?.strataPop[2] ?? 0,
      instrucao: (p) => this.economy?.realmView(p)?.instr ?? 0,
      education: (p) => this.economy?.budgetLevel?.(p, "education") ?? 0.6,
      isPlayer: (p) => {
        const c = this.crown as unknown as { playerPolity: number; bot?: boolean; realmDelegated?: boolean };
        // `bot` is not in the order log: the bot picks through a logged `research` order instead (monthly).
        return p !== 0 && p === c.playerPolity && !c.realmDelegated;
      },
    });
    {
      // M5 sim-research: `research` orders ride the crown's validator + replay log like the economy's.
      const warApply = this.war.applyOrder;
      const ideas = this.ideas;
      this.war.applyOrder = (order, day, source) => {
        if (!isResearchOrder(order)) return warApply(order, day, source);
        const r = ideas.applyOrder(order);
        return r ? { ok: false, reason: r } : { ok: true };
      };
    }
    // M4: the economy (orders ride the crown's validator + replay log through war.applyOrder, like the Lume).
    this.economy = createEconomy();
    {
      const warApply = this.war.applyOrder;
      const econ = this.economy;
      this.war.applyOrder = (order, day, source) => {
        if (!isEconOrder(order)) return warApply(order, day, source);
        const r = econ.applyOrder(order, day, source === "ai" ? "ai" : "player");
        return r ? { ok: false, reason: r } : { ok: true };
      };
    }
    {
      // GDD §6f Revolta: the economy's administration inputs of the per-city revolt equation (the war
      // module adds the garrison when it activates). Reads only: deterministic sim state.
      const wb = bridge as import("./society/bridge").WarBridge | null;
      const econ = this.economy;
      wb?.setRevoltHooks?.({
        courtLevel: (p) => econ.budgetLevel(p, "court"),
        governorSeat: (id) => econ.governorSeat(id),
        routeLinked: (id) => econ.routeLinked(id),
      });
    }
    {
      // M5 sim-units: war/units.ts UnitHooks (borders from sim-diplo, sight from sim-explore, unit
      // unlocks from sim-research; the budget tier is installed by economy/wire.ts). Lazy + optional.
      const w = this.war as WarApi & { setUnitHooks?(h: Record<string, unknown>): void };
      w.setUnitHooks?.({
        canEnter: (a: number, b: number) => {
          const c = this.crown as unknown as { canEnter?(a: number, b: number): boolean };
          return typeof c.canEnter === "function" ? c.canEnter(a, b) : true;
        },
        revealAround: (p: number, lon: number, lat: number, km: number) => {
          const k = this.knowledge as unknown as { revealAround?(v: number, lon: number, lat: number, km: number): void } | undefined;
          k?.revealAround?.(p, lon, lat, km);
        },
        knows: (v: number, p: number) => {
          const k = this.knowledge as unknown as { knows?(v: number, p: number): boolean } | undefined;
          return k?.knows ? k.knows(v, p) : true;
        },
        unitUnlocked: (p: number, kind: string) => {
          const i = this.ideas as unknown as { unitUnlocked?(p: number, kind: string): boolean } | undefined;
          return i?.unitUnlocked ? i.unitUnlocked(p, kind) : true;
        },
      });
    }
    {
      // M5 Passada B navy-ai (src/game/sim/ai/navy.ts NavyPort): the economy side of the naval AI
      // (Estaleiro, navy budget). Fleets / hasSeaAccess are probed on the war API itself. Lazy + optional.
      const w = this.war as WarApi & { navyAi?: Record<string, unknown> };
      w.navyAi = {
        hasShipyard: (sid: number) => {
          const e = this.economy as unknown as { hasBuilding?(id: number, key: string): boolean } | undefined;
          return !!e?.hasBuilding?.(sid, "estaleiro");
        },
        navyBudget: (p: number) => {
          const e = this.economy as unknown as { budgetLevel?(p: number, s: string): number } | undefined;
          return e?.budgetLevel ? e.budgetLevel(p, "navy") : 0.6;
        },
      };
    }
    {
      // M5 Passada B navy-core: war/naval.ts NavyHooks (ports / alliances from the crown, Estaleiro and
      // goods from the economy when they expose them). Lazy + optional: owners may also call setNavyHooks.
      const w = this.war as WarApi & { setNavyHooks?(h: Record<string, unknown>): void };
      const crownAny = () => this.crown as unknown as { canUsePort?(a: number, b: number): boolean; isAlly?(a: number, b: number): boolean; portPartners?(a: number): readonly number[] };
      type ChargeOpts = { settlementId?: number; buy?: "manutencao" | "ordem" | false };
      const econAny = () =>
        this.economy as unknown as {
          hasBuilding?(sid: number, b: string): boolean;
          chargeGoods?(p: number, goods: readonly { good: number; qty: number }[], opts?: ChargeOpts): number;
          celeiroTake?(sid: number, good: number, amount: number): number;
          celeiroPut?(sid: number, good: number, amount: number): number;
        };
      w.setNavyHooks?.({
        canUsePort: (a: number, b: number) => {
          const c = crownAny();
          return typeof c.canUsePort === "function" ? c.canUsePort(a, b) : false;
        },
        isAlly: (a: number, b: number) => {
          const c = crownAny();
          return typeof c.isAlly === "function" ? c.isAlly(a, b) : false;
        },
        // Perf: the realms whose ports a fleet may use (the foreign-port scan only looks at their towns).
        portPartners: (a: number) => {
          const c = crownAny();
          return typeof c.portPartners === "function" ? c.portPartners(a) : null;
        },
        hasBuilding: (sid: number, b: string) => {
          const e = econAny();
          return typeof e.hasBuilding === "function" ? e.hasBuilding(sid, b) : true;
        },
        // Integrator: the economy takes [{good, qty}] and returns the delivered share 0..1.
        chargeGoods: (p: number, goods: Record<number, number>, opts?: ChargeOpts) => {
          const e = econAny();
          if (typeof e.chargeGoods !== "function") return true;
          const list: { good: number; qty: number }[] = [];
          for (const k of Object.keys(goods)) list.push({ good: Number(k), qty: goods[Number(k)] });
          list.sort((a, b) => a.good - b.good);
          return e.chargeGoods(p, list, opts) >= 0.999;
        },
        granaryTake: (sid: number, good: number, amount: number) => {
          const e = econAny();
          return typeof e.celeiroTake === "function" ? e.celeiroTake(sid, good, amount) : amount;
        },
        granaryGive: (sid: number, good: number, amount: number) => {
          econAny().celeiroPut?.(sid, good, amount);
        },
      });
    }
    {
      // M5 Passada B navy-path: sea grid + maritime zones precomputed at world load (war/seaPath.ts);
      // zones follow field.owner; ships enter foreign waters at war, with open borders, alliance or
      // portShare (crown canEnter / canUsePort). Installs seaPath / hasSeaAccess into the navy hooks.
      const crownSea = () => this.crown as unknown as { canEnter?(a: number, b: number): boolean; canUsePort?(a: number, b: number): boolean };
      const router = installSeaRouter(grid, {
        owner: field.owner,
        mayEnterSea: (a: number, b: number) => {
          const c = crownSea();
          return (typeof c.canEnter === "function" ? c.canEnter(a, b) : true) || (typeof c.canUsePort === "function" && c.canUsePort(a, b));
        },
      });
      const w = this.war as WarApi & { setNavyHooks?(h: Record<string, unknown>): void };
      w.setNavyHooks?.(navyPathHooks(router, (sid: number) => bridge?.settlement(sid)?.cell ?? -1));
    }
    if (opts.bot) this.crown.setBot(true);
    if (opts.replay?.length) this.replay = opts.replay.slice().sort((a, b) => a.beforeDay - b.beforeDay || a.seq - b.seq);
    this.fog = createFogTracker(grid);
    this.labels = createLabelWriter();
  }

  static async create(opts: SimulationOptions): Promise<Simulation> {
    const grid = await loadSimGrid(opts.source);
    const field = createInfluenceField(grid);
    const sim = new Simulation(opts, grid, field);
    sim.society.init();
    sim.war.init();
    sim.crown.init();
    wireEconomy(sim.economy, sim); // M4 (before restore: the codec loads into an initialised economy)
    if (opts.restore) {
      sim.restore(opts.restore);
      return sim;
    }
    if (sim.startDay > 0) {
      // Silent fast-forward (dev ?day=): history happens, notices are dropped.
      while (sim.day < sim.startDay - 1 && !sim.ended) sim.stepDay(sim.day + 1);
      sim.pendingEvents.length = 0;
      sim.pendingTransfers.length = 0;
      sim.urgent = false;
    }
    return sim;
  }

  get ended(): boolean {
    return this.society.ended || this.day >= SILENCE_DAY;
  }

  /** True when a civ birth / transfer is waiting to be shown (snapshot soon). */
  get hasUrgent(): boolean {
    return this.urgent;
  }

  /** Influence ticks since the last snapshot. */
  get ticksPending(): number {
    return this.ticksSinceSnapshot;
  }

  /**
   * M2a (docs/M2-SPEC.md §3.2): once a dynasty rules every simulated day is snapshot-worthy (the
   * worker still throttles to ≤ 10 Hz), so the battle card sees each battle day (act II, the end).
   * Always 0 in spectator mode, which keeps the M1 cadence.
   */
  get daysPending(): number {
    return this.daysSinceSnapshot;
  }

  get perf(): { msPerDay: number; msPerInfluenceTick: number } {
    return { msPerDay: this.perfMsPerDay, msPerInfluenceTick: this.perfMsPerTick };
  }

  /**
   * Simulate whole days up to floor(toDay) while now() − start < budgetMs. Returns the number of days
   * simulated. Never simulates past the Silêncio.
   */
  advance(toDay: number, budgetMs: number, now: () => number): number {
    this.now = now;
    const target = Math.min(Math.floor(toDay), SILENCE_DAY);
    const t0 = now();
    let n = 0;
    while (this.day < target && !this.ended && this.haltDay < 0) {
      this.stepDay(this.day + 1);
      n++;
      if ((n & 3) === 0 && now() - t0 >= budgetMs) break;
    }
    if (n > 0) {
      const ms = (now() - t0) / n;
      this.perfMsPerDay = this.perfMsPerDay ? this.perfMsPerDay * 0.9 + ms * 0.1 : ms;
    }
    return n;
  }

  /** One day in the fixed order of docs/M1-SPEC.md §2.3 + docs/M2-SPEC.md §2.3. */
  stepDay(d: number): void {
    const s = this.society;
    const prof = this.profile;
    this.worldDay = d;
    // 0. M2a: replayed player orders recorded before this day (live orders were applied on arrival).
    while (this.replayAt < this.replay.length && this.replay[this.replayAt].beforeDay <= d) {
      const r = this.replay[this.replayAt++];
      this.crown.submit({ seq: r.seq, order: r.order }, r.beforeDay);
      this.drainLume(r.beforeDay);
      this.afterOrder(r.order.kind);
    }
    s.daily(d);
    if (prof) {
      const t0 = this.now();
      this.war.daily(d);
      const t1 = this.now();
      this.crown.daily(d);
      prof.war.push(t1 - t0);
      prof.crownDaily.push(this.now() - t1);
    } else {
      this.war.daily(d);
      this.crown.daily(d);
    }
    this.economy.daily(d); // M4: one settlement/realm slot per day (amortised)
    this.knowledge.daily(d); // M5 sim-explore: border contacts (1/120 of the map per day)
    this.drainEconomy(d);
    if (d % INFLUENCE_EVERY_DAYS === 0) {
      const t0 = this.now();
      s.fillEmitters(this.field.sink());
      const t1 = prof ? this.now() : 0;
      this.field.step(d);
      const t2 = prof ? this.now() : 0;
      s.afterInfluence(d);
      this.war.afterInfluence(d);
      const ms = this.now() - t0;
      if (prof) {
        prof.tickEmit.push(t1 - t0);
        prof.tickField.push(t2 - t1);
        prof.tickAfter.push(t0 + ms - t2);
      }
      this.perfMsPerTick = this.perfMsPerTick ? this.perfMsPerTick * 0.95 + ms * 0.05 : ms;
      if (prof) prof.influence.push(ms);
      this.ticksSinceSnapshot++;
      this.drainSociety(d);
    } else if (this.breakpoints.size || this.crown.playerPolity) this.drainSociety(d); // M2a: exact halts need the same day's events
    const doy = d % DAYS_PER_YEAR;
    if (MONTH_START[doy]) {
      const t0 = prof ? this.now() : 0;
      s.monthly(d);
      const t1 = prof ? this.now() : 0;
      this.war.monthly(d);
      const t2 = prof ? this.now() : 0;
      this.crown.monthly(d);
      const t3 = prof ? this.now() : 0;
      this.faith.monthly(d); // M3 sim-faith: Fé field
      this.ideas.monthly(d); // M3 perf: the ideas year step runs in month 6
      this.drainIdeas(d);
      if (this.crown.bot && this.crown.playerPolity) {
        // M5: the headless bot researches through the logged order path (replay runs with the bot off).
        const idea = this.ideas.suggestResearch(this.crown.playerPolity);
        if (idea >= 0) this.crown.submitBot({ kind: "research", polityId: this.crown.playerPolity, idea });
      }
      if (prof) {
        const t4 = this.now();
        prof.monthly.push(t4 - t0);
        prof.warMonthly.push(t2 - t1);
        prof.crownMonthly.push(t3 - t2);
        prof.faithIdeasMonthly.push(t4 - t3);
      }
    }
    if (doy === 0) {
      const t0 = prof ? this.now() : 0;
      this.eras.yearly(d); // M3: era grid/Lume effects + omens before the society's year
      s.yearly(d);
      this.war.yearly(d);
      this.crown.yearly(d);
      this.lume.yearly(d);
      this.ideas.yearly(d); // M3 sim-ideas
      this.faith.yearly(d); // M3 sim-faith: pantheons + loyalty effects
      this.economy.yearly(START_YEAR_AS - d / DAYS_PER_YEAR, d); // M4: LOD tiers, compaction
      this.knowledge.yearly(); // M5 sim-explore: forget dead realms
      this.drainLume(d);
      // M2a modules fold after the society (the no-op stubs return h unchanged: M1 checksums hold).
      // M2b: the lume module folds nothing while it is untouched (spectator stays bit-identical).
      const h = this.econFold(this.faith.checksum(this.eras.checksum(this.lume.checksum(this.crown.checksum(this.war.checksum(s.checksum(this.ideas.checksum(this.field.checksum(FNV_OFFSET))))))))) >>> 0;
      this.lastChecksum = h;
      if (prof) prof.yearly.push(this.now() - t0);
      this.yearsSinceSnapshot++;
      this.yearsSinceCulture++;
      this.labelsDirty = true;
      this.drainSociety(d);
      this.day = d;
      this.onYear?.(START_YEAR_AS - d / DAYS_PER_YEAR, h);
      this.recordTimelapse(d);
    }
    // M2a: decisions for the player (peace offer to answer, "Seguir o herdeiro?") are a fixed pause.
    if (this.crown.takeDecisionHalt() && this.crown.playerPolity) this.halt(d, 0);
    // M2a: the headless bot's orders of today are applied (logged) before tomorrow, like a replay: each
    // one runs afterOrder like a replayed order (a bot-named house meets its neighbours, new towns get
    // their economy slot), or the bot game and its replay drift apart in state the checksum does not see.
    if (this.crown.bot) this.crown.flushBot(d + 1, (o) => this.afterOrder(o.kind));
    // M2b: deeds recorded by the war module during the day (and the bot's orders) reach the Chronicle today.
    this.drainLume(d);
    if (this.crown.playerPolity) this.daysSinceSnapshot++;
    this.day = d;
  }

  private drainSociety(day: number): void {
    const ev = this.society.drainEvents();
    const bp = this.breakpoints;
    const lineage = this.crown.playerLineage || this.followLineage;
    if (ev.length) {
      for (const e of ev) {
        this.pendingEvents.push(e);
        if (BIRTH_EVENT_TYPES.includes(e.type)) this.urgent = true;
        if (bp.size && lineage && bp.has(e.category) && e.lineages.includes(lineage)) this.halt(day, e.id);
      }
    }
    const al = this.war.drainAlerts();
    if (al.length) {
      // A battle of a player army ALWAYS halts once a dynasty rules (§3.3: the speed cap of 1 must
      // land on battle day 1, whatever the battle law says). Alerts are the player's only.
      const ruling = this.crown.playerPolity !== 0;
      for (const a of al) {
        this.pendingAlerts.push(a);
        this.urgent = true;
        if (bp.has(a.category) || (ruling && a.kind === "battleStarted")) this.halt(day, 0);
      }
    }
    const tr = this.society.drainTransfers();
    if (tr.length) {
      for (const t of tr) this.pendingTransfers.push(t);
      this.urgent = true;
      this.labelsDirty = true;
    }
  }

  private halt(day: number, eventId: number): void {
    if (this.haltDay < 0) this.haltDay = day;
    if (eventId) this.haltEvents.push(eventId);
    this.urgent = true;
  }

  // ---- M2a: orders and breakpoints (docs/M2-SPEC.md §3) ----

  /**
   * A player order arrives between two days (the worker handles messages only between slices, so the
   * sim sits on a whole day): it takes effect before day `day + 1` and is recorded for replays.
   */
  submitOrder(env: OrderEnvelope): OrderResult {
    // M2b: the Juramento do Silêncio is sworn during the Year-0 sequence, after the last day.
    if (this.ended && env.order.kind !== "swearOath") return { seq: env.seq, ok: false, reason: "ended", beforeDay: this.day + 1 };
    const r = this.crown.submit(env, this.day + 1);
    this.drainLume(this.day + 1);
    this.afterOrder(env.order.kind);
    if (r.ok) this.urgent = true; // show the effect right away (even while paused)
    return r;
  }

  /**
   * Run after every applied order, live and in replay alike (so both stay identical):
   * - a new civilization's village (or any settlement an order created) gets its economy slot now, so its
   *   city window opens at once, even while paused;
   * - a new player dynasty meets the realms and bands within reach right away (no 120-day wait).
   */
  private afterOrder(kind: string): void {
    this.economy.syncSettlements();
    if (kind === "foundDynasty" || kind === "nameHouse" || kind === "customCiv") {
      const p = this.crown.playerPolity;
      if (p) {
        this.knowledge.scanPolity(p);
        // What the new realm's people can see around their home is discovered (and its clouds open).
        const b = this.society.bridge as import("./society/bridge").WarBridge | null | undefined;
        for (const s of b?.settlementObjsOf(p) ?? []) if (s.alive) this.knowledge.revealAround(p, s.lon, s.lat, START_SIGHT_KM);
      }
    }
  }

  /** Leis do Tempo categories that pause (from the main thread). View state: never changes WHAT happens. */
  setBreakpoints(categories: BreakpointCategories): void {
    this.breakpoints = new Set(categories);
  }

  /** The day a breakpoint fired and the events that fired it (null = running freely). */
  get halted(): { day: number; eventIds: number[] } | null {
    return this.haltDay < 0 ? null : { day: this.haltDay, eventIds: this.haltEvents };
  }

  /** M3 ui-silence: a century frame for the Livro do Silêncio (no effect on the sim). */
  private recordTimelapse(d: number): void {
    const yearAS = START_YEAR_AS - d / DAYS_PER_YEAR;
    if (Math.round(yearAS) % 100 !== 0) return;
    const colors = new Map<number, readonly [number, number, number]>();
    for (const p of this.society.polities()) colors.set(p.id, p.color);
    this.timelapse.maybeRecord(yearAS, this.field.owner, SIM_W, this.field.owner.length / SIM_W, (id) => colors.get(id) ?? null);
  }

  /** The main thread handled the halt: days may run again. */
  clearHalt(): void {
    this.haltDay = -1;
    this.haltEvents = [];
  }

  // ---- M2a: save / resume (docs/M2-SPEC.md §2.15) ----

  private codecs(): CheckpointParts["codecs"] {
    return {
      field: this.field.codec,
      society: (this.society as { codec?: StateCodec }).codec,
      war: this.war.codec,
      crown: this.crown.codec,
      lume: this.lume.codec,
      faith: this.faith.codec,
      eras: this.eras.codec,
      ideas: this.ideas.codec,
      timelapse: this.timelapse.codec,
      economy: this.economy.codec,
      fog: this.knowledge.codec,
    };
  }

  /** The sim checksum right now (the yearly fold, at any day boundary): checkpoint validation. */
  stateChecksum(): number {
    return this.econFold(this.faith.checksum(this.eras.checksum(this.lume.checksum(this.crown.checksum(this.war.checksum(this.society.checksum(this.ideas.checksum(this.field.checksum(FNV_OFFSET))))))))) >>> 0;
  }

  /** True when every stateful module can be saved (else checkpoint() throws "unsupported"). */
  get canCheckpoint(): boolean {
    const c = this.codecs();
    return !!(c.field && c.society && c.war && c.crown && c.lume);
  }

  /**
   * The whole sim state at the current day boundary + the order log (worker "checkpoint", harness
   * --save-at). Throws CheckpointError("unsupported") while a module has no codec.
   */
  checkpoint(): SimCheckpoint {
    return writeCheckpoint(
      {
        seed: this.seedText,
        protocol: SIM_PROTOCOL_VERSION,
        day: this.day,
        checksum: this.stateChecksum(),
        header: { lastChecksum: this.lastChecksum },
        codecs: this.codecs(),
      },
      this.crown.orderLog(),
    );
  }

  /**
   * The checkpoint in steps (worker autosave, §2.12 "≤ 10 ms per step"): the state checksum first,
   * then module by module (sliced codecs yield inside). `step(budgetMs)` runs chunks while the next
   * one is expected to fit, and returns the checkpoint when done. The caller must NOT advance days or
   * apply orders until it is done (the worker holds both).
   */
  beginCheckpoint(): { readonly day: number; step(budgetMs: number, now: () => number): SimCheckpoint | null } {
    const day = this.day;
    const field = this.field;
    const society = this.society;
    const war = this.war;
    const crown = this.crown;
    const lume = this.lume;
    const faith = this.faith;
    const eras = this.eras;
    const ideas = this.ideas;
    const econFold = (x: number) => this.econFold(x); // M4
    const parts = (checksum: number): CheckpointParts => ({
      seed: this.seedText,
      protocol: SIM_PROTOCOL_VERSION,
      day,
      checksum,
      header: { lastChecksum: this.lastChecksum },
      codecs: this.codecs(),
    });
    const log = this.crown.orderLog();
    function* gen(): Generator<boolean | void, SimCheckpoint, void> {
      // stateChecksum() as a sliced fold (the field alone is 512k cells, ~10 ms late in the run):
      // the same value, yielding between cell blocks and modules so no step exceeds the budget.
      let h = FNV_OFFSET;
      for (let c = 0; c < SIM_CELLS; c += CHECKSUM_BLOCK_CELLS) {
        h = field.checksumRange(h, c, c + CHECKSUM_BLOCK_CELLS);
        yield;
      }
      h = society.checksum(ideas.checksum(h));
      yield;
      h = war.checksum(h);
      yield;
      const checksum = econFold(faith.checksum(eras.checksum(lume.checksum(crown.checksum(h))))) >>> 0;
      yield true;
      return yield* checkpointSteps(parts(checksum), log);
    }
    const it = gen();
    // Chunks are uneven (checksum blocks ~0.1 ms, society slices up to ~3 ms): the next chunk is
    // assumed as big as the biggest one seen so far in this job, so a cheap chunk followed by an
    // expensive one cannot push a step past the budget (critic: first step 11.9 ms). At a module
    // boundary (`yield true`) the next chunk is unknown work (cold JIT on the first autosave of a
    // session: 6.6 ms for one field slice): the step ends there unless it has done nothing yet.
    let maxChunk = 0;
    return {
      day,
      step(budgetMs, now) {
        const t0 = now();
        for (;;) {
          const t = now();
          const r = it.next();
          const ms = now() - t;
          if (ms > maxChunk) maxChunk = ms;
          if (r.done) return r.value;
          const used = now() - t0;
          if (used + maxChunk > budgetMs || (r.value === true && used > budgetMs / 4)) return null;
        }
      },
    };
  }

  /**
   * DEV ONLY (worker drops it in production): force a rare dynasty moment (crown/devScenario.ts). It is
   * a logged order record applied at this day boundary, so replays and resumes reproduce it.
   */
  devScenario(scenario: DevScenarioKind, opts: { targetId?: number; terms?: "white" | "cede" } = {}): OrderResult {
    const order: DevScenarioOrder = { kind: "devScenario", polityId: this.crown.playerPolity, scenario, targetId: opts.targetId, terms: opts.terms };
    const r = this.submitOrder({ seq: 2_000_000_000 + ++this.devSeq, order: order as unknown as OrderEnvelope["order"] });
    this.urgent = true;
    return r;
  }
  private devSeq = 0;

  /** Load a checkpoint into this freshly initialized sim (create({restore})). */
  private restore(cp: SimCheckpoint): void {
    const codecs = this.codecs();
    checkCheckpoint(cp, this.seedText, SIM_PROTOCOL_VERSION, codecs);
    const h = readCheckpoint(cp, codecs);
    this.eras.sync(h.day); // M3: re-derive the era grid (fertility) for the restored year
    this.day = h.day;
    this.worldDay = Math.max(0, h.day);
    this.lastChecksum = h.lastChecksum >>> 0;
    this.crown.restoreLog(cp.log);
    // Replay records already applied live inside the state: keep only the later ones.
    this.replay = this.replay.filter((r) => r.beforeDay > h.day);
    this.replayAt = 0;
    // Every module decoded with matching codec versions (byte damage fails above). A different state
    // checksum here means a newer build re-derived data on load (land potentials, the Teia, tiers...),
    // which is expected after an update: keep the player's game instead of throwing it away.
    const sum = this.stateChecksum();
    if (sum !== cp.checksum >>> 0) {
      console.warn(`[sim] restore: state checksum ${sum.toString(16)} ≠ saved ${(cp.checksum >>> 0).toString(16)} (re-derived by a newer build; game kept)`);
      if (STRICT_RESTORE_CHECKSUM) throw new CheckpointError("corrupt", `checkpoint: state checksum ${sum.toString(16)} ≠ saved ${(cp.checksum >>> 0).toString(16)}`);
    }
    this.pendingEvents.length = 0;
    this.pendingTransfers.length = 0;
    this.pendingAlerts = [];
    this.urgent = true;
    this.labelsDirty = true;
    this.fogDirty = true;
    // View state: the resumed dynasty is followed from the first snapshot on (M2a-1 critic: follow 0).
    const p = this.crown.playerPolity;
    if (p) this.setFollow(p);
    else if (this.crown.playerLineage) this.followLineage = this.crown.playerLineage;
  }

  setFollow(polityId: PolityId): void {
    this.followPolity = polityId;
    this.followLineage = polityId ? this.society.lineageOf(polityId) : 0;
    this.fogDirty = true;
  }

  setReveal(reveal: boolean): void {
    if (reveal === this.reveal) return;
    this.reveal = reveal;
    this.fogDirty = true;
  }

  staticInfo(): SimStatic {
    const landFood = this.society.territory?.landFoodMask() ?? null;
    return { seed: this.seedText, startDay: this.startDay, ...this.society.staticInfo(), noFound: this.society.territory?.noFoundMask() ?? null, landFood, landCampos: landFood ? this.landCamposMask(landFood) : null };
  }

  /**
   * SimStatic.landCampos: the Campos potential (0..255) of the aldeia (stage 1) a colony founded on
   * each playable cell would get, by the economy's own areaPotentials, so the founding wash, the cursor
   * hint and the city card read one evaluation. View only (no sim state); ~120k cells × ~25, once per static.
   */
  private landCamposMask(landFood: Uint8Array): Uint8Array {
    const out = new Uint8Array(SIM_CELLS);
    const green = this.eras.view(Math.max(0, this.day)).saaraGreen || 0;
    const buf = this.areaBuf;
    for (let c = 0; c < SIM_CELLS; c++) {
      if (!landFood[c]) continue;
      areaPotentials(this.grid, c, 1, green, buf, 0);
      out[c] = buf[0]; // AREA_POTENTIAL.campos
    }
    return out;
  }

  private ownerChanges = new Int32Array(4096);
  /** Drain the field's owner journal into `ownerChanges`; returns the count. */
  private collectOwnerChanges(): number {
    let n = 0;
    this.field.drainOwnerChanges((c) => {
      if (n === this.ownerChanges.length) {
        const b = new Int32Array(n * 2);
        b.set(this.ownerChanges);
        this.ownerChanges = b;
      }
      this.ownerChanges[n++] = c;
    });
    return n;
  }

  /** Fog mask for the next snapshot, or null when unchanged (writes into `buf`). */
  /** The lineage the fog opens for: the dynasty's (M2) else the followed band's (M1). */
  private get fogLineage(): LineageId {
    return this.crown.playerLineage || this.followLineage;
  }

  private writeFog(buf: () => Uint8Array | null, fold: boolean): Uint8Array | null {
    const lineage = this.fogLineage;
    const mode = this.reveal || !lineage ? (this.reveal ? "reveal" : "none") : "lineage";
    if (mode !== "lineage") {
      if (fold) this.collectOwnerChanges();
      if (this.fogMode === mode && !this.fogDirty) return null;
      const out = buf();
      if (!out) return null;
      this.fogMode = mode;
      this.fogDirty = false;
      out.fill(255);
      return out;
    }
    let full = this.fogMode !== "lineage" || this.fogDirty;
    let changed = full || this.fogPending;
    if (this.fog.lineage !== lineage) {
      this.fog.setLineage(lineage);
      changed = full = true;
    }
    // M5 sim-explore: unit sight / revealed realms (view stamps of the same lineage).
    this.knowledge.syncView();
    const rows = this.knowledge.takeViewRows();
    if (full || rows) {
      const seen = this.fog.seen;
      const vm = this.knowledge.viewMask;
      const c0 = full ? 0 : rows![0] * SIM_W;
      const c1 = full ? SIM_CELLS : rows![1] * SIM_W;
      for (let c = c0; c < c1; c++) if (vm[c] > seen[c]) seen[c] = vm[c];
      if (this.knowledge.viewRev !== this.mergedViewRev) changed = true;
      this.mergedViewRev = this.knowledge.viewRev;
    }
    if (fold || changed) {
      const lin = this.isLineage;
      lin.fill(0);
      const mark = (this.society as { markLineage?: (l: number, out: Uint8Array) => void }).markLineage;
      if (mark) mark(lineage, lin);
      else for (const p of this.society.polities()) if (this.society.lineageOf(p.id) === lineage) lin[p.id] = 1;
      const n = this.collectOwnerChanges();
      if (full ? this.fog.update(this.field.owner, lin) : this.fog.update(this.field.owner, lin, this.ownerChanges, n)) changed = true;
    }
    if (!changed) return null;
    const out = buf();
    if (!out) {
      // No fog buffer free: send it with a later snapshot.
      this.fogPending = true;
      return null;
    }
    this.fogPending = false;
    this.fogMode = "lineage";
    this.fogDirty = false;
    out.set(this.fog.seen);
    return out;
  }

  /** True when curved labels are stale (a year passed or land was transferred). */
  get labelsStale(): boolean {
    return this.labelsDirty;
  }

  /** Recompute curved labels (~2 ms); the worker calls it between snapshots so they stay cheap. */
  refreshLabels(polities: PolityInfo[] = this.society.polities()): void {
    this.labels.compute(this.field.owner, polities);
    this.labelsDirty = false;
  }

  /**
   * Culture cells travel only while the Culturas mode wants them (M1-SPEC §3 setView). Turning it on
   * forces a full resend on the next snapshot. Returns true when a snapshot should follow.
   */
  setWantCulture(want: boolean): boolean {
    if (want === this.wantCulture) return false;
    this.wantCulture = want;
    if (want) {
      this.lastCulture = null;
      this.yearsSinceCulture = 1;
    }
    return want;
  }

  /** Build a snapshot of the current state (buffers from the pool when available). */
  buildSnapshot(pool: SnapshotPool | null, opts: SnapshotOptions = {}): SimSnapshot {
    const t0 = this.profile ? this.now() : 0;
    const take = (bytes: number) => pool?.take(bytes) ?? (pool ? null : new ArrayBuffer(bytes));
    const fieldBuf = take(SIM_CELLS * 4) ?? new ArrayBuffer(SIM_CELLS * 4);
    const field = new Uint8Array(fieldBuf);
    const dirty = this.field.writeTexture(field);
    const day = Math.max(0, this.day);
    const s = this.society;

    // Fog (view state).
    const fog = this.writeFog(() => {
      const b = take(SIM_CELLS);
      return b ? new Uint8Array(b) : null;
    }, opts.fog !== false);

    // Culture cells: only in Culturas mode, when changed, at most once per simulated year (the
    // first snapshot always carries them so the renderer has a baseline).
    let culture: Uint16Array | null = null;
    if (this.yearsSinceCulture > 0 && (this.wantCulture || !this.lastCulture)) {
      const cf = s.cultureField;
      const last = this.lastCulture;
      let differs = !last;
      if (last) {
        for (let i = 0; i < SIM_CELLS; i++)
          if (last[i] !== cf[i]) {
            differs = true;
            break;
          }
      }
      if (differs) {
        const b = take(SIM_CELLS * 2);
        if (b) {
          culture = new Uint16Array(b);
          culture.set(cf);
          if (!this.lastCulture) this.lastCulture = new Uint16Array(SIM_CELLS);
          this.lastCulture.set(cf);
          this.yearsSinceCulture = 0;
        }
      } else this.yearsSinceCulture = 0;
    }

    // Polities + curved labels.
    const raw = s.polities();
    if (this.labelsDirty && opts.labels !== false) this.refreshLabels(raw);
    const polities: PolityInfo[] = raw.map((p) => ({ ...p, label: this.labels.get(p.id) }));

    // Identity lists only when they changed.
    const rev = s.culturesRev;
    const sendCultures = rev !== this.sentCulturesRev;
    this.sentCulturesRev = rev;
    let numes = null;
    if (sendCultures || this.yearsSinceSnapshot > 0) {
      const list = s.numes();
      let key = `${list.length}`;
      for (const n of list) key += `|${n.id}:${n.state}:${Math.round(n.vigor * 20)}:${n.polityIds.length}`;
      if (key !== this.sentNumesKey) {
        this.sentNumesKey = key;
        numes = list;
      }
    }

    // GDD §6f city layer: only when a territory changed, at most every CITY_LAYER_MIN_DAYS days.
    let cityTerritory: Int32Array | null = null;
    let cityTerritoryCells: { ids: number[]; cells: number[] } | null = null;
    const terr = s.territory;
    if (terr) {
      const r = terr.rev();
      if (r !== this.sentTerritoryRev && (this.sentTerritoryRev < 0 || day - this.sentTerritoryDay >= CITY_LAYER_MIN_DAYS || this.urgent)) {
        // Its own buffer, cloned (not transferred) to the main thread: a 2 MB plane at most every few days.
        cityTerritory = new Int32Array(SIM_CELLS);
        cityTerritoryCells = terr.writeLayer(cityTerritory);
        this.sentTerritoryRev = r;
        this.sentTerritoryDay = day;
      }
    }

    // GDD §6f revolt layer: after a monthly pass / rising / relief order, at most every few days.
    let cityRevolt: import("./society/revolt").CityRevoltBlock | null = null;
    const rv = s.revolt;
    if (rv) {
      const r = rv.rev();
      if (r !== this.sentRevoltRev && (this.sentRevoltRev < 0 || day - this.sentRevoltDay >= REVOLT_LAYER_MIN_DAYS || this.urgent)) {
        cityRevolt = rv.write(day);
        this.sentRevoltRev = r;
        this.sentRevoltDay = day;
      }
    }

    const prevSeq = this.seq;
    const settlements = s.writeSettlements(pool?.takeSettlements?.() ?? null);
    const settlementNames = s.settlementNamesSince(prevSeq);
    for (const n of settlementNames) this.names.set(n.id, n.name);
    const snap: SimSnapshot = {
      seq: ++this.seq,
      day,
      yearAS: START_YEAR_AS - Math.floor(day / DAYS_PER_YEAR),
      field,
      dirty,
      culture,
      fog,
      cityTerritory,
      cityTerritoryCells,
      cityTerritoryRev: this.sentTerritoryRev,
      cityRevolt,
      polities,
      settlements,
      settlementNames,
      cultures: sendCultures ? s.cultures() : null,
      languages: sendCultures ? s.languages() : null,
      numes,
      nascentes: s.nascentes(),
      clock: s.clock(),
      events: this.pendingEvents,
      transfers: this.pendingTransfers,
      arrivals: s.arrivals ? s.arrivals() : [],
      follow: { polityId: this.followPolity, lineageId: this.followLineage },
      perf: { msPerDay: this.perfMsPerDay, msPerInfluenceTick: this.perfMsPerTick, lagDays: 0 },
      ...this.crownSnapshot(take),
      known: this.knownSnapshot(),
    };
    this.pendingEvents = [];
    this.pendingAlerts = [];
    this.pendingTransfers = [];
    this.urgent = false;
    this.ticksSinceSnapshot = 0;
    this.daysSinceSnapshot = 0;
    this.yearsSinceSnapshot = 0;
    if (this.profile) this.profile.snapshot.push(this.now() - t0);
    return snap;
  }

  /** M5 Passada B navy-core: every fleet + the player's ship builds. */
  private navySnapshot(player: PolityId): { fleets?: import("./war/naval").FleetInfo[]; shipBuilds?: import("./war/naval").ShipBuildInfo[] } {
    const w = this.war as WarApi & { fleetList?(): import("./war/naval").FleetInfo[]; shipBuilds?(p: number): import("./war/naval").ShipBuildInfo[] };
    if (!w.fleetList) return {};
    return { fleets: w.fleetList(), shipBuilds: player && w.shipBuilds ? w.shipBuilds(player) : undefined };
  }

  /** M5 sim-units: build queues + supply (used / limit) of the player realm. */
  private unitsSnapshot(player: PolityId): { unitBuilds?: import("./war/units").UnitBuildInfo[]; unitSupply?: { used: number; limit: number } } {
    const w = this.war as WarApi & { unitBuilds?(p: number): import("./war/units").UnitBuildInfo[]; supplyOf?(p: number): { used: number; limit: number } };
    if (!player || !w.unitBuilds || !w.supplyOf) return {};
    return { unitBuilds: w.unitBuilds(player), unitSupply: w.supplyOf(player) };
  }

  /** M5 sim-explore: the player's discovered realms (rebuilt only when knowledge changed). */
  private knownSnapshot(): PolityId[] | undefined {
    const p = this.crown.playerPolity;
    if (!p) return undefined;
    if (p !== this.sentKnownFor || this.knowledge.rev !== this.sentKnownRev || this.labelsDirty) {
      this.knownCache = this.knowledge.known(p);
      this.sentKnownFor = p;
      this.sentKnownRev = this.knowledge.rev;
    }
    return this.knownCache;
  }

  /**
   * M2a snapshot fields (docs/M2-SPEC.md §3.2). The occupation plane travels only when it changed
   * (and never while the stub's rev stays 0 after the first one is skipped: no dead 1 MB per snapshot).
   */
  /**
   * "Terra ao redor" preview for the player's hosts carrying a colono (view only): the 7 area
   * potentials the village founded where the host stands would get. Read-only on the grid; cached by
   * army (cell, stage, Saara Verde) so a standing host costs nothing and a marching one ~(2r+1)² cells
   * per new cell. Never touches sim state or checksums.
   */
  private colonistAreaPreview(armies: import("./types").ArmyInfo[], player: PolityId): void {
    let green = -1;
    const live = new Set<number>();
    for (const a of armies) {
      if (a.polityId !== player) continue;
      const col = a.units?.find((u) => u.kind === "colono");
      if (!col && a.kind !== "colonists") continue;
      live.add(a.id);
      const men = col ? col.men : a.men;
      let stage = 0;
      while (stage < 4 && men >= SETTLEMENT_STAGE_POP[stage + 1]) stage++;
      const cell = simCellOf(a.lon, a.lat);
      if (green < 0) green = this.eras.view(this.day).saaraGreen || 0;
      let c = this.areaPreview.get(a.id);
      if (!c || c.cell !== cell || c.stage !== stage || c.green !== green) {
        areaPotentials(this.grid, cell, stage, green, this.areaBuf, 0);
        const v: number[] = [];
        for (let k = 0; k < 7; k++) v.push(this.areaBuf[k] / 255);
        c = { cell, stage, green, v };
        this.areaPreview.set(a.id, c);
      }
      a.areaHere = c.v;
      // GDD §6f: founding check at the exact point (cached per army and position; rechecked each 10 days).
      const terr = this.society.territory;
      if (terr) {
        let f = this.foundCache.get(a.id);
        if (!f || f.lon !== a.lon || f.lat !== a.lat || this.day - f.day >= 10) {
          const pv = terr.check(player, a.lon, a.lat);
          f = { lon: a.lon, lat: a.lat, day: this.day, v: { ok: pv.ok, reason: pv.reason, text: foundRefusalText(pv), nearId: pv.nearId, nearName: pv.nearName, nearKm: Math.round(pv.nearKm) } };
          this.foundCache.set(a.id, f);
        }
        a.foundHere = f.v;
      }
    }
    if (this.foundCache.size > live.size) for (const id of this.foundCache.keys()) if (!live.has(id)) this.foundCache.delete(id);
    if (this.areaPreview.size > live.size) for (const id of this.areaPreview.keys()) if (!live.has(id)) this.areaPreview.delete(id);
  }
  private readonly areaPreview = new Map<number, { cell: number; stage: number; green: number; v: number[] }>();
  private readonly areaBuf = new Uint8Array(7);
  private readonly foundCache = new Map<number, { lon: number; lat: number; day: number; v: NonNullable<import("./types").ArmyInfo["foundHere"]> }>();

  private crownSnapshot(take: (bytes: number) => ArrayBuffer | null): Partial<SimSnapshot> {
    const war = this.war;
    const crown = this.crown;
    let occupation: Uint16Array | null = null;
    if (war.occupationRev !== 0 && war.occupationRev !== this.sentOccupationRev) {
      const b = take(SIM_CELLS * 2);
      if (b) {
        occupation = new Uint16Array(b);
        occupation.set(war.occupation);
        this.sentOccupationRev = war.occupationRev;
      }
    }
    const routes = war.drainRoutes(!this.sentRoutesOnce);
    this.sentRoutesOnce = true;
    const player = crown.playerPolity;
    // The war AI reads the same delta-sending accessors: names / ended battles it consumed since the
    // last snapshot come back here, so the renderer's caches still see every first name and every end.
    const seenByAi = crown.takeViewDeltas();
    const armies = war.armies(crown.playerLineage || this.followLineage);
    if (seenByAi.names.size) for (const a of armies) if (!a.name) a.name = seenByAi.names.get(a.id) ?? "";
    if (player) this.colonistAreaPreview(armies, player);
    let battles = war.battles();
    if (seenByAi.ended.length) {
      battles = battles.slice();
      for (const b of seenByAi.ended) if (!battles.some((x) => x.id === b.id)) battles.push(b);
    }
    return {
      armies,
      armyRoutes: routes,
      battles,
      sieges: war.sieges(),
      wars: crown.wars(),
      alerts: this.pendingAlerts,
      peaceOffers: crown.peaceOffers(),
      occupation,
      realm: player ? this.realmView(player) : null,
      dynasty: crown.dynasty(),
      ...this.lumeSnapshot(player),
      faith: this.faith.drainSnapshot(),
      era: this.eras.view(this.day),
      ideas: this.ideas.snapshot(player),
      economy: this.economy.snapshot(player, this.day), // M4
      // M5 sim-units: the player's build queues (city window) and supply limit (unit panel).
      ...this.unitsSnapshot(player),
      ...this.navySnapshot(player),
      // M3 sim-crown: AI letters to the player (marriage / federation) and a pretender's ultimatum.
      ...(player ? (crown.letters(this.day) ?? { proposals: [], civilWar: null }) : {}),
      // M5 sim-diplo: relations/treaties, ranking of powers, the pending decision event.
      diplo: player ? crown.diploView(this.day) : null,
      ...crown.rankingView(player, this.day),
      pendingEvent: player ? crown.pendingEvent(this.day) : null,
    };
  }

  // ---- M4 "O Mercado" (econ-integration) ----

  /** Economy checksum folded after every other module (FNV over its own hash). */
  private econFold(h: number): number {
    const e = this.economy.checksum();
    return (Math.imul(h ^ e, 0x01000193) ^ (e >>> 7)) >>> 0;
  }

  /** EconEvents → Chronicle (bridge.emitEvent), same day they happen (never saved undrained). */
  private drainEconomy(day: number): void {
    const ev = this.economy.drainEvents();
    if (!ev.length) return;
    const bridge = this.society.bridge ?? null;
    if (!bridge) return;
    const player = this.crown.playerPolity;
    for (const e of ev) {
      const c = econEventToChronicle(e, day, player, bridge, (p) => this.society.lineageOf(p));
      if (c) bridge.emitEvent(c);
    }
  }

  /** M5 research: the player's finished Ideas → Chronicle ("Pesquisa concluída"); others are dropped. */
  private drainIdeas(day: number): void {
    const ev = this.ideas.drainEvents();
    const player = this.crown.playerPolity;
    const bridge = this.society.bridge ?? null;
    if (!ev.length || !player || !bridge) return;
    for (const e of ev) {
      if (e.polityId !== player) continue;
      const name = IDEAS[e.idea]?.name ?? "uma Ideia";
      const lineage = this.society.lineageOf(player);
      const first = e.type === "invented" && e.first;
      const realm = (bridge as unknown as { shortName?(p: PolityId): string }).shortName?.(player) || "o reino";
      bridge.emitEvent({
        day,
        yearAS: START_YEAR_AS - day / DAYS_PER_YEAR,
        type: "researchDone",
        actors: [player],
        actorNames: [realm],
        lineages: lineage ? [lineage] : [],
        place: { lon: e.type === "invented" ? e.lon : 0, lat: e.type === "invented" ? e.lat : 0, name: "" },
        causes: [{ kind: "culture", text: "a pesquisa", weight: 1 }],
        title: `Pesquisa concluída: ${name}`,
        text: first
          ? `Os sábios de ${realm} concluem ${name}, a primeira vez que alguém em Iomar chega lá: o Legado é nosso.`
          : `Os sábios de ${realm} concluem ${name}.`,
        importance: 2,
        category: "idea",
      });
    }
  }

  // ---- M2b "o Lume" (sim-lume) ----

  /** Lume view for the player's realm (null in spectator mode) + the events since the last snapshot. */
  private lumeSnapshot(player: PolityId): Partial<SimSnapshot> {
    const ev = this.pendingLume;
    this.pendingLume = [];
    return { lume: player ? this.lume.snapshot(player, this.day) : null, lumeEvents: ev };
  }

  /**
   * Lume events → Chronicle (bridge.emitEvent) + the snapshot queue. Called right after every order
   * (live, replayed, bot), after lume.yearly and at the end of each day, so a checkpoint never holds
   * undrained events (the codec does not save them) and replays emit at the same points.
   */
  private drainLume(day: number): void {
    const ev = this.lume.drainEvents();
    if (!ev.length) return;
    const bridge = this.society.bridge ?? null;
    const yearAS = START_YEAR_AS - day / DAYS_PER_YEAR;
    for (const e of ev) {
      this.pendingLume.push(e);
      this.urgent = true;
      if (!bridge) continue;
      let polity = 0;
      let lon = 0;
      let lat = 0;
      let title = "";
      let text = "";
      let type: ChronicleEvent["type"] = "prophecy";
      let category: ChronicleEvent["category"] = "omen";
      let importance: ChronicleEvent["importance"] = 2;
      if (e.type === "vision") {
        ({ polityId: polity, lon, lat, title, text, category } = e.vision);
      } else if (e.type === "hunt") {
        ({ polityId: polity, lon, lat, title, text } = e.result);
        type = "rascunhoHunt";
        importance = e.result.success ? 3 : 2;
      } else if (e.type === "heroBorn") {
        const h = e.hero;
        polity = h.polityId;
        const d = h.deeds[h.deeds.length - 1];
        lon = d ? d.lon : 0;
        lat = d ? d.lat : 0;
        type = "heroBorn";
        category = "battle";
        title = `Nasce um herói: ${h.name}, ${h.epithet}`;
        text = d ? `${d.text}. Seu nome agora corre de boca em boca.` : `${h.name} ergue-se entre os seus.`;
      } else if (e.type === "heroDied") {
        const h = e.hero;
        polity = h.polityId;
        const d = h.deeds[h.deeds.length - 1];
        lon = e.tomb ? e.tomb.lon : d ? d.lon : 0;
        lat = e.tomb ? e.tomb.lat : d ? d.lat : 0;
        type = "heroDied";
        category = "succession";
        importance = h.semideus ? 3 : 2;
        title = h.semideus ? `${h.name} torna-se Semideus` : `Morre ${h.name}, ${h.epithet}`;
        text = h.semideus
          ? `${h.name}, ${h.epithet}, morreu e foi erguido(a) entre os Semideuses. Seu túmulo dourado guarda a memória do reino.`
          : `${h.name}, ${h.epithet}, morreu. Os feitos ficam na Crônica.`;
      } else {
        const r = e.reliquary;
        polity = r.polityId;
        lon = r.lon;
        lat = r.lat;
        type = "reliquaryBuilt";
        title = `Ergue-se o ${r.name}`;
        text = `Um Relicário foi erguido. O Lume guardado ali atravessará o Silêncio.`;
      }
      const lineage = polity ? this.society.lineageOf(polity) : 0;
      bridge.emitEvent({
        day,
        yearAS,
        type,
        actors: polity ? [polity] : [],
        actorNames: [],
        lineages: lineage ? [lineage] : [],
        place: { lon, lat, name: "" },
        causes: [],
        title,
        text,
        importance,
        category,
      });
    }
  }

  /** Wire the lume module to the bridge / war / crown / world through its narrow deps (lume/types.ts LumeDeps). */
  private createLumeModule(bridge: SocietyBridge | null): LumeApi {
    // Hooks sim-war / sim-crown / sim-society add for the Lume (optional until they land: the order
    // that needs a missing one is rejected, never forked).
    const war = this.war as WarApi & {
      spendRiqueza?(p: PolityId, amount: number): boolean;
      armyView?(id: number): LumeArmyView | null;
      damageArmy?(id: number, lossFrac: number, morale: number, day: number): void;
      spawnTamedUnit?(p: PolityId, kind: LumeRascunhoView["kind"], lon: number, lat: number, day: number): number;
    };
    const crown = this.crown as CrownImpl & { knownIntents?(p: PolityId, day: number): readonly KnownIntent[] };
    const society = this.society as SocietyApi & { dimNascente?(id: number, delta: number, day: number): void };
    const grid = this.grid;
    let rascunhos: Map<number, LumeRascunhoView> | null = null;
    const lume = createLume({
      seed: this.seed,
      lume: (p) => war.economy(p)?.lume ?? 0,
      spendLume: (p, a) => bridge?.spendLume(p, a) ?? false,
      riqueza: (p) => war.economy(p)?.riqueza ?? 0,
      spendRiqueza: (p, a) => (war.spendRiqueza ? war.spendRiqueza(p, a) : false),
      army: (id) => (war.armyView ? war.armyView(id) : null),
      damageArmy: (id, loss, morale, day) => war.damageArmy?.(id, loss, morale, day),
      settlement: (id) => {
        const v = bridge?.settlement(id);
        return v ? { id, polityId: v.polityId, stage: v.stage, lon: v.lon, lat: v.lat, name: v.name } : null;
      },
      rascunho: (id) => {
        if (!rascunhos) {
          rascunhos = new Map();
          for (const r of this.society.staticInfo().rascunhos)
            rascunhos.set(r.id, { id: r.id, kind: r.kind, name: r.name, lon: r.lon, lat: r.lat, ermoId: r.ermoId });
        }
        return rascunhos.get(id) ?? null;
      },
      nascentes: () =>
        this.society.nascentes().map((n) => {
          const g = grid.nascentes[n.id];
          return { id: n.id, lon: g ? g.lon : 0, lat: g ? g.lat : 0, holder: n.holder, live: n.live };
        }),
      dimNascente: (id, delta, day) => society.dimNascente?.(id, delta, day),
      knownIntents: (p, day) => (crown.knownIntents ? crown.knownIntents(p, day) : []),
      word: bridge ? (p, seed) => bridge.word(p, seed) : undefined,
      spawnTamedUnit: war.spawnTamedUnit ? (p, kind, lon, lat, day) => war.spawnTamedUnit?.(p, kind, lon, lat, day) ?? 0 : undefined,
    });
    // Lume orders ride the crown's single validator (dynasty / notYours / alive) and its replay log:
    // the crown hands every non-diplomacy order to war.applyOrder, so the Lume ones are routed here.
    // sim-war calls back into the Lume (battles won, sieges, colonies, hosts gone, hero bonus).
    const warEngine = (this.war as WarApi & { engine?: { lumeHooks: WarLumeHooks | null } }).engine;
    if (warEngine) warEngine.lumeHooks = lume;
    const warApply = war.applyOrder;
    war.applyOrder = (order, day, source) => (isLumeOrder(order) ? lume.applyOrder(order, day) : warApply(order, day, source));
    return lume;
  }

  /**
   * The player's economy + its march-neighbours (option (b), §12: crown/reach.ts, ≤ 1 year old) for the
   * diplomacy list ("a N dias de marcha"). Additive view fields read by ui/hud/crown/marchNeighbours.ts;
   * the lead adds them to RealmEconomy in crownTypes.
   */
  private realmView(player: number): RealmEconomy | null {
    const eco = this.war.economy(player);
    if (!eco) return null;
    const r = this.crown.reach;
    const list: { polityId: number; days: number }[] = [];
    if (r.from === player) for (const [polityId, days] of r.days) list.push({ polityId, days });
    const out: RealmEconomy & { marchNeighbours: { polityId: number; days: number }[]; warReachDays: number } = { ...eco, marchNeighbours: list, warReachDays: WAR_REACH_DAYS };
    return out;
  }

  /** Settlements for queries (cached per day; never the transferred block). */
  private querySettlements(): SettlementBlock {
    if (this.settleCacheDay !== this.day || !this.settleCache) {
      this.settleCache = this.society.writeSettlements(this.settleCache);
      this.settleCacheDay = this.day;
    }
    return this.settleCache;
  }

  query(q: SimQuery): SimQueryResult {
    switch (q.kind) {
      case "at": {
        const cell = simCellOf(q.lon, q.lat);
        const st = this.querySettlements();
        const cx = cell % SIM_W;
        const cy = (cell - cx) / SIM_W;
        let best = 0;
        let bestD = 1.5 * 1.5;
        let band = 0;
        let bandD = 3 * 3;
        for (let i = 0; i < st.count; i++) {
          const sc = simCellOf(st.lon[i], st.lat[i]);
          const sx = sc % SIM_W;
          const sy = (sc - sx) / SIM_W;
          let dx = Math.abs(sx - cx);
          if (dx > SIM_W / 2) dx = SIM_W - dx;
          const d2 = dx * dx + (sy - cy) * (sy - cy);
          if (d2 <= bestD) {
            bestD = d2;
            best = st.id[i];
          }
          if (st.flags[i] & SETTLEMENT_FLAG.mobile && d2 <= bandD) {
            bandD = d2;
            band = st.polityId[i];
          }
        }
        const name = best ? (this.names.get(best) ?? "") : "";
        return {
          kind: "at",
          hit: {
            cell,
            lon: simLonOf(cell),
            lat: simLatOf(cell),
            owner: this.field.owner[cell],
            cultureId: this.society.cultureField[cell],
            settlementId: best,
            settlementName: name,
            bandId: band,
            terrain: this.grid.terrain[cell] as TerrainClass,
          },
        };
      }
      case "polity":
        return { kind: "polity", detail: this.society.polityDetail(q.id) };
      case "lineage":
        return { kind: "lineage", detail: this.society.lineageDetail(q.lineageId) };
      case "legacy":
        return { kind: "legacy", score: this.society.legacy(q.lineageId) };
      case "stats":
        return { kind: "stats", stats: { ...this.society.stats(), checksum: this.lastChecksum } };
      case "route":
        return { kind: "route", plan: this.war.plan({ armyId: q.armyId, toLon: q.toLon, toLat: q.toLat }, Math.max(0, this.day)) };
      case "fleetRoute":
        return { kind: "route", plan: (this.war as WarApi & { fleetRoute(p: number, f: number, lon: number, lat: number, day: number): import("./crownTypes").RoutePlan }).fleetRoute(q.polityId, q.fleetId, q.toLon, q.toLat, Math.max(0, this.day)) };
      case "realm":
        return { kind: "realm", economy: this.war.economy(q.id) };
      case "timelapse":
        return { kind: "timelapse", frames: this.timelapse.frames };
      case "orderLog":
        return { kind: "orderLog", log: this.crown.orderLog().slice() };
      case "foundPreview":
        return { kind: "foundPreview", preview: this.society.territory ? this.society.territory.foundPreview(q.polityId, q.lon, q.lat, q.pop ?? 1000) : null };
      case "cityArea":
        return { kind: "cityArea", area: this.society.territory ? this.society.territory.cityArea(q.settlementId) : null };
      case "revolt":
        return { kind: "revolt", view: this.society.revolt ? this.society.revolt.view(q.settlementId, this.day) : null };
    }
  }
}
