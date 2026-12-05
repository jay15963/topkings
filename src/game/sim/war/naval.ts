/**
 * M5 Passada B "Marinha — núcleo" (docs/M5-SPEC.md, GDD §6c). Owned by navy-core.
 *
 * Ships (domain "sea") built in port towns form fleets that sail the sea (route from navy-path's
 * injected `seaPath`; a straight line until it exists), wear their hulls (slow on the coast, fast on
 * the open sea), repair only on green near a friendly port, sink for good on red, pay wood (+Riqueza)
 * upkeep through the economy hooks, carry embarked land units (colonos and exploradores too), keep a
 * stock of goods that supplies nearby land hosts, and fight simple Lanchester battles.
 *
 * The state (NavyState) lives inside WarState and is saved whole by the war codec. Pure logic here;
 * the few war-engine services it needs come through `NavyHost` (implemented by WarEngine).
 * Deterministic: no Math.random/Date; chances come from a hash of (seed, day, ship id).
 */
import { fnv, kmBetween, wrapDLon } from "../society/dmath";
import { GOOD } from "../economy/types";
import type { AttritionTier, UnitRec } from "./units";

// ===========================================================================================
// Ship types
// ===========================================================================================

export type ShipKind = "barcoRemo" | "barcaCarga" | "gale" | "galeGrande" | "nauVela";
export const SHIP_KINDS: readonly ShipKind[] = ["barcoRemo", "barcaCarga", "gale", "galeGrande", "nauVela"];
export const SHIP_CODE: Record<ShipKind, number> = { barcoRemo: 0, barcaCarga: 1, gale: 2, galeGrande: 3, nauVela: 4 };

export interface ShipDef {
  kind: ShipKind;
  label: string;
  /** Riqueza charged when the build starts. */
  riqueza: number;
  /** Madeira (wood) charged when the build starts. */
  madeira: number;
  /** Mão de obra (crew) charged when the build starts. */
  mao: number;
  /** Build time, days. */
  days: number;
  /** Hull points at full repair. */
  hull: number;
  /** Combat strength per ship (galé = 4). */
  combat: number;
  /** Men carried. */
  transport: number;
  /** Units of goods carried in the fleet stock. */
  stock: number;
  /** Hull fraction lost per day on the coast (≤ 80 km) and on the open sea. */
  wearCoast: number;
  wearOpen: number;
  /** Sailing speed, km/day. */
  kmDay: number;
  /** Needs an Estaleiro in the port. */
  shipyard: boolean;
  /** Can be built in a river town with an outlet to the sea. */
  river: boolean;
  /** Wood and Riqueza upkeep per month. */
  woodMonth: number;
  riquezaMonth: number;
  blurb: string;
}

export const SHIP_DEFS: Record<ShipKind, ShipDef> = {
  barcoRemo: { kind: "barcoRemo", label: "Barco a Remo", riqueza: 20, madeira: 12, mao: 60, days: 15, hull: 40, combat: 1, transport: 400, stock: 20, wearCoast: 0.002, wearOpen: 0.03, kmDay: 40, shipyard: false, river: true, woodMonth: 1, riquezaMonth: 0.5, blurb: "Troncos e remos: explora a costa e os rios, leva pouca gente. Só pela costa: não entra em mar aberto." },
  barcaCarga: { kind: "barcaCarga", label: "Barca de Carga", riqueza: 35, madeira: 25, mao: 80, days: 25, hull: 60, combat: 0.5, transport: 1500, stock: 150, wearCoast: 0.002, wearOpen: 0.025, kmDay: 32, shipyard: false, river: false, woodMonth: 2, riquezaMonth: 1, blurb: "Bojuda e lenta: leva muita gente e muito estoque." },
  gale: { kind: "gale", label: "Galé", riqueza: 70, madeira: 45, mao: 200, days: 40, hull: 120, combat: 4, transport: 800, stock: 40, wearCoast: 0.0015, wearOpen: 0.02, kmDay: 48, shipyard: true, river: false, woodMonth: 3, riquezaMonth: 2, blurb: "Remos em fileira e esporão: a guerra costeira." },
  galeGrande: { kind: "galeGrande", label: "Galé Grande", riqueza: 120, madeira: 80, mao: 320, days: 60, hull: 220, combat: 7, transport: 1200, stock: 60, wearCoast: 0.0015, wearOpen: 0.018, kmDay: 44, shipyard: true, river: false, woodMonth: 5, riquezaMonth: 3, blurb: "Casco reforçado a ferro: a rainha das batalhas no mar." },
  nauVela: { kind: "nauVela", label: "Nau Mercante à Vela", riqueza: 100, madeira: 65, mao: 120, days: 50, hull: 160, combat: 2, transport: 2000, stock: 220, wearCoast: 0.001, wearOpen: 0.006, kmDay: 60, shipyard: true, river: false, woodMonth: 4, riquezaMonth: 2, blurb: "Vela e porão fundo: viagens longas, desgasta pouco no alto mar." },
};

/** Ideas that unlock each ship (research.unitUnlocked receives the ship kind). */
/** Prerequisite unit kind checked besides the ship itself (Idea owners may gate galeGrande on Ferro, nauVela on Vela). */
export const SHIP_IDEA: Record<ShipKind, string> = { barcoRemo: "barcoRemo", barcaCarga: "barcoRemo", gale: "gale", galeGrande: "gale", nauVela: "barcoRemo" };

// ===========================================================================================
// Tuning
// ===========================================================================================

/** Sea within this many km of the coast is "costa" (slow wear). */
export const COAST_SEA_KM = 80;
/** A land host within this many km of an own fleet on the coast can embark. */
export const EMBARK_KM = 30;
/** Land hosts within this many km of an own/allied fleet draw supply from its stock. */
export const FLEET_SUPPLY_KM = 40;
/** A fleet within this many km of a friendly port repairs (green only) and can load/unload stock. */
export const PORT_KM = 40;
/** Hostile fleets within this many km fight. */
export const NAVAL_CONTACT_KM = 20;
/** Hull repaired per day in port (fraction of max). */
export const REPAIR_PER_DAY = 0.05;
/** Red: chance per day that a ship below half hull founders. */
export const RED_SINK_CHANCE = 0.04;
/** Food (stock units) one thousand men eat per day from a fleet. */
export const FLEET_FOOD_PER_1000 = 0.2;
export const MAX_SHIPS_PER_FLEET = 30;
export const MAX_SHIP_BUILDS_PER_CITY = 3;
/** Goods that feed troops (fleet supply). */
export const FOOD_GOODS: readonly number[] = [GOOD.grao, GOOD.peixe, GOOD.gado, GOOD.frutas];

// ===========================================================================================
// Saved state
// ===========================================================================================

export interface ShipRec {
  id: number;
  /** SHIP_CODE. */
  k: number;
  hull: number;
  home: number;
}

/** Embarked land host (its units ride the fleet until they land). */
export interface CargoRec {
  units: UnitRec[];
  quality: number;
  name: string;
  /** Host kind (0 soldiers, 1 colonists, 2 scouts). */
  kind: number;
}

export interface FleetRec {
  id: number;
  polity: number;
  name: string;
  lon: number;
  lat: number;
  ships: ShipRec[];
  /** Route polyline (empty = at anchor), and the index of the next point. */
  px: number[];
  py: number[];
  seg: number;
  /** Land here when the route ends (disembark order), else NaN. */
  landLon: number;
  landLat: number;
  cargo: CargoRec[];
  /** Fleet stock: good id → units. */
  stock: Record<number, number>;
  /** 0 green, 1 yellow, 2 red. */
  tier: number;
  /** Reason bits (NAVY_REASON_BIT). */
  why: number;
  /** Upkeep unpaid this month. */
  unpaid: boolean;
  /** Days since it last stood in a friendly port. */
  seaDays: number;
  /** Naval battle partner (fleet id) today, 0 = none. */
  foe: number;
  /** Allied / portShare town the fleet is moored at (0 = none; rescanned every 7 days). */
  fport: number;
  /** Friendly port within PORT_KM (cached: refreshed when the fleet moves or every 5 days). */
  port: number;
}

export interface ShipBuildRec {
  sid: number;
  polity: number;
  k: number;
  start: number;
  done: number;
}

export interface NavyState {
  nextFleetId: number;
  nextShipId: number;
  fleets: FleetRec[];
  builds: ShipBuildRec[];
}

export function newNavyState(): NavyState {
  return { nextFleetId: 1, nextShipId: 1, fleets: [], builds: [] };
}

export type NavyReason = "openSea" | "longVoyage" | "unpaid" | "budgetCut" | "budgetLow" | "noFood";
export const NAVY_REASON_BIT: Record<NavyReason, number> = { openSea: 1, longVoyage: 2, unpaid: 4, budgetCut: 8, budgetLow: 16, noFood: 32 };
export const NAVY_REASONS: readonly NavyReason[] = ["openSea", "longVoyage", "unpaid", "budgetCut", "budgetLow", "noFood"];
export const NAVY_REASON_TEXT: Record<NavyReason, string> = {
  openSea: "Em alto mar: o casco sofre depressa",
  longVoyage: "Muito tempo longe de um porto amigo",
  unpaid: "Manutenção (madeira) não paga este mês",
  budgetCut: "Orçamento da marinha cortado",
  budgetLow: "Orçamento da marinha apertado",
  noFood: "A tropa embarcada está sem comida",
};

// ===========================================================================================
// Snapshot + orders
// ===========================================================================================

export interface ShipInfo {
  id: number;
  kind: ShipKind;
  label: string;
  hull: number;
  maxHull: number;
}

export interface FleetInfo {
  id: number;
  polityId: number;
  name: string;
  lon: number;
  lat: number;
  ships: ShipInfo[];
  /** Hull now / max, summed. */
  hull: number;
  maxHull: number;
  /** Wear tier (worst of sea zone, upkeep, budget, voyage length) and reasons. */
  attrition: { tier: AttritionTier; reasons: NavyReason[] };
  /** Fleet stock (good id → units), capacity and the supply tier (red critical). */
  stock: Record<number, number>;
  stockCap: number;
  supplyTier: AttritionTier;
  /** Men embarked / capacity, and the embarked hosts. */
  men: number;
  transport: number;
  cargo: { name: string; kind: number; men: number; units: number }[];
  /** On the coast (≤ 80 km) or open sea; moving; route remainder. */
  coastal: boolean;
  moving: boolean;
  destLon: number;
  destLat: number;
  etaDays: number;
  route: { lon: number[]; lat: number[] } | null;
  speedKmDay: number;
  inBattle: boolean;
  inPort: boolean;
}

/** Light fleet row for the naval AI (see NavyEngine.fleetRowsAi). */
export interface FleetAiRow {
  id: number;
  polityId: number;
  lon: number;
  lat: number;
  ships: number;
  hull: number;
  maxHull: number;
  stock: number;
  stockCap: number;
  supplyTier: AttritionTier;
  men: number;
  transport: number;
  moving: boolean;
}

export interface ShipBuildInfo {
  settlementId: number;
  kind: ShipKind;
  startDay: number;
  doneDay: number;
}

export type NavyOrder =
  | { kind: "buildShip"; polityId: number; settlementId: number; shipKind: ShipKind }
  | { kind: "cancelShip"; polityId: number; settlementId: number; index: number }
  | { kind: "moveFleet"; polityId: number; fleetId: number; toLon: number; toLat: number }
  | { kind: "stopFleet"; polityId: number; fleetId: number }
  | { kind: "mergeFleets"; polityId: number; fleetId: number; intoFleetId: number }
  | { kind: "splitFleet"; polityId: number; fleetId: number; shipIds: number[] }
  | { kind: "disbandShip"; polityId: number; shipId: number }
  | { kind: "embark"; polityId: number; armyId: number; fleetId: number }
  | { kind: "disembark"; polityId: number; fleetId: number; toLon: number; toLat: number }
  /** amount > 0 loads from the port town's granary, < 0 unloads into it. */
  | { kind: "fleetStock"; polityId: number; fleetId: number; good: number; amount: number };

export const NAVY_ORDER_KINDS: readonly string[] = ["buildShip", "cancelShip", "moveFleet", "stopFleet", "mergeFleets", "splitFleet", "disbandShip", "embark", "disembark", "fleetStock"];

export type NavyReject = "invalid" | "notYours" | "noSuchUnit" | "busy" | "limit" | "noWealth" | "noManpower" | "noGoods" | "unitLocked" | "unreachable" | "closedSea" | "openSea" | "noPort" | "noShipyard" | "tooFar" | "noCapacity" | "notCoastal" | "closedBorder";
export type NavyResult = { ok: boolean; reason?: NavyReject; createdId?: number };

/** Debug counters for the sim CLI (not state, never saved, never read by the simulation). */
export const navyStats = { built: 0, sunk: 0, battleDays: 0 };

/** Injected by the owners of sea paths (navy-path), the economy (econ-navy) and diplomacy. All optional. */
export interface NavyHooks {
  /** navy-path: sea route (polyline lon/lat) or "closedSea"; null = no route. Default: straight line. */
  seaPath?(polity: number, ship: ShipKind | "coastal", lon0: number, lat0: number, lon1: number, lat1: number): { lon: number[]; lat: number[] } | "closedSea" | "openSea" | null;
  /** navy-path: the town is a port (coastal, or river town with a sea outlet when `river`). */
  hasSeaAccess?(settlement: number, river: boolean): boolean;
  /** econ-navy: building present (Estaleiro). Default permissive (true). */
  hasBuilding?(settlement: number, building: "estaleiro"): boolean;
  /** econ-navy: charge goods from the realm (good id → amount). Default permissive (true). */
  chargeGoods?(polity: number, goods: Record<number, number>, opts?: { settlementId?: number; buy?: "manutencao" | "ordem" | false }): boolean;
  /** econ-navy: move goods granary → fleet (returns what was taken) / fleet → granary. */
  granaryTake?(settlement: number, good: number, amount: number): number;
  granaryGive?(settlement: number, good: number, amount: number): void;
  /** perf2 / diplo: the realm may use the other's ports (own, ally, portShare). */
  canUsePort?(a: number, b: number): boolean;
  isAlly?(a: number, b: number): boolean;
  /** Perf: every realm b ≠ a with canUsePort(a, b) || isAlly(a, b), ascending (null = unknown: scan all). */
  portPartners?(a: number): readonly number[] | null;
}

/** War-engine services the navy calls (WarEngine implements them). */
export interface NavyHost {
  readonly seed: number;
  coastKmAt(lon: number, lat: number): number;
  isWater(lon: number, lat: number): boolean;
  hostile(a: number, b: number): boolean;
  /** Perf: the realm is at war with someone (hostile(a, b) implies atWar(a) && atWar(b)). Optional. */
  atWar?(polity: number): boolean;
  budgetTier(polity: number): AttritionTier;
  budgetLevel(polity: number): number;
  unitUnlocked(polity: number, kind: string): boolean;
  spendRiqueza(polity: number, amount: number): boolean;
  spendManpower(polity: number, settlement: number, men: number): boolean;
  book(polity: number, kind: "manutencao", amount: number): void;
  town(settlement: number): { id: number; polity: number; lon: number; lat: number; cell: number; stage: number; name: string } | null;
  townsOf(polity: number): readonly number[];
  /** Position of a live town (no allocation; read-only view, valid until the society changes). Optional (perf). */
  townPos?(settlement: number): { readonly lon: number; readonly lat: number } | null;
  /** A realm's town records in townsOf order, unfiltered (skip `!alive`); no allocation. Optional (perf). */
  townObjsOf?(polity: number): readonly { readonly id: number; readonly alive: boolean; readonly lon: number; readonly lat: number }[];
  /** Nearest town within km whose owner passes `ok` (0 = none); `among` = only these realms' towns (perf). */
  townNear(lon: number, lat: number, km: number, ok: (polity: number) => boolean, among?: readonly number[]): number;
  shortName(polity: number): string;
  /** Remove up to `room` men of whole units from a host; null if not found / not allowed. */
  takeFromHost(polity: number, armyId: number, room: number, lon: number, lat: number, km: number): CargoRec | null;
  /** Men a host would put aboard with `room` free places (preview). */
  hostBoardable(polity: number, armyId: number, room: number): { board: number; stay: number } | null;
  landHost(polity: number, cargo: CargoRec, lon: number, lat: number, day: number): boolean;
  /** Borders (diplo.canEnter): may this realm's troops step ashore here? */
  mayLand(polity: number, lon: number, lat: number): boolean;
  /** Land hosts (men) near a point, for fleet supply. */
  forHostsNear(lon: number, lat: number, km: number, fn: (polity: number, men: number) => void): void;
  alert(polity: number, title: string, body: string, lon: number, lat: number, day: number): void;
  revealAround(polity: number, lon: number, lat: number, km: number): void;
}

// ===========================================================================================
// Engine
// ===========================================================================================

function hash01(seed: number, a: number, b: number): number {
  let h = fnv(seed, a);
  h = fnv(h, b);
  return (h >>> 0) / 4294967296;
}

const SHIP_DEF_BY_CODE: readonly ShipDef[] = SHIP_KINDS.map((k) => SHIP_DEFS[k]);

export function shipDefOf(code: number): ShipDef {
  return SHIP_DEF_BY_CODE[code] ?? SHIP_DEFS.barcoRemo;
}

export class NavyEngine {
  S: NavyState = newNavyState();
  hooks: NavyHooks = {};
  /** Fleets that may supply land hosts (rebuilt daily, own + allied checked at query time). */
  private supplyRows: FleetRec[] = [];
  /**
   * Perf (M5 B): caches valid only inside one daily() call (nothing in the step changes towns or
   * budgets): town positions per realm (same order as townsOf) and the navy budget tier per realm.
   */
  private inDaily = false;
  private townCache = new Map<number, number[]>();
  private tierCache = new Map<number, AttritionTier>();
  /** Battle scratch: fleet indices per 0.5° latitude band (index = band + 182), and the bands in use. */
  private bands: number[][] = [];
  private bandsUsed: number[] = [];

  /** Flat [sid, lon, lat, ...] of a realm's towns, in townsOf order (cached during daily()). */
  private townsXY(p: number): number[] {
    if (this.inDaily) {
      const hit = this.townCache.get(p);
      if (hit) return hit;
    }
    const h = this.host;
    const out: number[] = [];
    for (const sid of h.townsOf(p)) {
      const t = h.townPos ? h.townPos(sid) : h.town(sid);
      if (t) out.push(sid, t.lon, t.lat);
    }
    if (this.inDaily) this.townCache.set(p, out);
    return out;
  }

  private budgetTierOf(p: number): AttritionTier {
    if (!this.inDaily) return this.host.budgetTier(p);
    let t = this.tierCache.get(p);
    if (t === undefined) {
      t = this.host.budgetTier(p);
      this.tierCache.set(p, t);
    }
    return t;
  }

  readonly host: NavyHost;

  constructor(host: NavyHost) {
    this.host = host;
  }

  // ---- queries ------------------------------------------------------------------------------

  fleet(id: number): FleetRec | null {
    for (const f of this.S.fleets) if (f.id === id) return f;
    return null;
  }

  transportOf(f: FleetRec): number {
    let t = 0;
    for (const s of f.ships) t += shipDefOf(s.k).transport;
    return t;
  }

  stockCapOf(f: FleetRec): number {
    let t = 0;
    for (const s of f.ships) t += shipDefOf(s.k).stock;
    return t;
  }

  menAboard(f: FleetRec): number {
    let n = 0;
    for (const c of f.cargo) for (const u of c.units) n += u.men + u.wounded;
    return n;
  }

  stockTotal(f: FleetRec): number {
    let n = 0;
    for (const k in f.stock) n += f.stock[k];
    return n;
  }

  foodOf(f: FleetRec): number {
    let n = 0;
    for (const g of FOOD_GOODS) n += f.stock[g] ?? 0;
    return n;
  }

  speedOf(f: FleetRec): number {
    let v = 999;
    for (const s of f.ships) v = Math.min(v, shipDefOf(s.k).kmDay);
    return f.ships.length ? v : 0;
  }

  /** Lead ship kind for routing (a fleet with only Barcos a Remo may use river outlets). */
  /** Route mode of a fleet: its biggest hull, but any Barco a Remo holds the whole fleet to the coast (GDD §6c). */
  private routeKind(f: FleetRec): ShipKind | "coastal" {
    let remo = false;
    let best: ShipKind | null = null;
    for (const s of f.ships) {
      if (s.k === 0) remo = true;
      else best = SHIP_KINDS[s.k];
    }
    if (!best) return "barcoRemo";
    return remo ? "coastal" : best;
  }

  private friendlyPort(f: FleetRec): number {
    let best = 0;
    let bestKm = PORT_KM;
    const objs = this.host.townObjsOf?.(f.polity);
    if (objs) {
      for (const t of objs) {
        if (!t.alive || Math.abs(t.lat - f.lat) > 0.4) continue;
        const km = kmBetween(f.lon, f.lat, t.lon, t.lat);
        if (km <= bestKm) {
          bestKm = km;
          best = t.id;
        }
      }
      return best;
    }
    const xy = this.townsXY(f.polity);
    // 0.4° of latitude is > 44 km: farther towns cannot be within PORT_KM (pure skip).
    for (let i = 0; i < xy.length; i += 3) {
      if (Math.abs(xy[i + 2] - f.lat) > 0.4) continue;
      const km = kmBetween(f.lon, f.lat, xy[i + 1], xy[i + 2]);
      if (km <= bestKm) {
        bestKm = km;
        best = xy[i];
      }
    }
    return best;
  }

  /** Port the fleet may repair / resupply at: own town, else the allied / portShare town noted in `fport`. */
  portNear(f: FleetRec, ownOnly: boolean): number {
    const own = this.friendlyPort(f);
    if (own || ownOnly) return own;
    if (!f.fport) return 0;
    const t = this.host.town(f.fport);
    if (t && this.letsIn(f.polity, t.polity) && kmBetween(f.lon, f.lat, t.lon, t.lat) <= PORT_KM) return f.fport;
    return 0;
  }

  private letsIn(a: number, b: number): boolean {
    const hk = this.hooks;
    return a === b || (hk.canUsePort ? hk.canUsePort(a, b) : false) || (hk.isAlly ? hk.isAlly(a, b) : false);
  }

  /** Anchored fleets look for a foreign friendly port every few days (saved in `fport`). */
  private scanForeignPort(f: FleetRec, day: number): void {
    if ((day + f.id) % 7 !== 0) return;
    if (f.seg < f.px.length || this.friendlyPort(f)) {
      f.fport = 0;
      return;
    }
    // Only the realms that let this fleet in can own the port (perf: their towns, not the world's).
    const among = this.hooks.portPartners?.(f.polity) ?? undefined;
    const sid = among && !among.length ? 0 : this.host.townNear(f.lon, f.lat, PORT_KM, (p) => p !== f.polity && this.letsIn(f.polity, p), among);
    f.fport = sid;
  }

  // ---- daily ----------------------------------------------------------------------------------

  daily(day: number): void {
    const S = this.S;
    if (S.builds.length) this.buildStep(day);
    if (!S.fleets.length) return;
    this.inDaily = true;
    this.townCache.clear();
    this.tierCache.clear();
    try {
      this.dailyFleets(day);
    } finally {
      this.inDaily = false;
      this.townCache.clear();
      this.tierCache.clear();
    }
  }

  private dailyFleets(day: number): void {
    const S = this.S;
    for (const f of S.fleets) {
      const moving = f.seg < f.px.length;
      this.sail(f, day);
      if (moving || (day + f.id) % 5 === 0) f.port = this.portNear(f, false);
    }
    if (S.fleets.length > 1) this.battles(day);
    for (const f of S.fleets) this.scanForeignPort(f, day);
    for (let i = S.fleets.length - 1; i >= 0; i--) {
      const f = S.fleets[i];
      this.wear(f, day);
      if (!f.ships.length) this.lose(i, day);
    }
    this.feed(day);
  }

  private sail(f: FleetRec, day: number): void {
    if (f.foe) return; // locked in battle
    if (f.seg >= f.px.length) return;
    let budget = this.speedOf(f);
    while (budget > 0 && f.seg < f.px.length) {
      const tx = f.px[f.seg];
      const ty = f.py[f.seg];
      const km = kmBetween(f.lon, f.lat, tx, ty);
      if (km <= budget) {
        f.lon = tx;
        f.lat = ty;
        budget -= km;
        f.seg++;
      } else {
        const t = budget / km;
        f.lon = f.lon + wrapDLon(tx - f.lon) * t;
        if (f.lon > 180) f.lon -= 360;
        else if (f.lon < -180) f.lon += 360;
        f.lat = f.lat + (ty - f.lat) * t;
        budget = 0;
      }
    }
    if (f.seg >= f.px.length) {
      f.px = [];
      f.py = [];
      f.seg = 0;
      if (Number.isFinite(f.landLon)) this.land(f, f.landLon, f.landLat, day);
    }
    this.host.revealAround(f.polity, f.lon, f.lat, 70);
  }

  private land(f: FleetRec, lon: number, lat: number, day: number): void {
    f.landLon = NaN;
    f.landLat = NaN;
    if (!f.cargo.length) return;
    if (!this.host.mayLand(f.polity, lon, lat)) {
      this.host.alert(f.polity, `${f.name} não pode desembarcar`, "Fronteira fechada: é preciso guerra, aliança ou fronteiras abertas. A tropa continua a bordo.", lon, lat, day);
      return;
    }
    const left: CargoRec[] = [];
    for (const c of f.cargo) if (!this.host.landHost(f.polity, c, lon, lat, day)) left.push(c);
    const landed = f.cargo.length - left.length;
    f.cargo = left;
    if (landed) this.host.alert(f.polity, `${f.name} desembarcou`, "A tropa pisa em terra firme e espera ordens.", lon, lat, day);
  }

  private wear(f: FleetRec, day: number): void {
    const h = this.host;
    const ck = h.coastKmAt(f.lon, f.lat);
    const open = ck < -COAST_SEA_KM;
    const port = f.port;
    if (port) f.seaDays = 0;
    else f.seaDays++;
    let why = 0;
    let tier = 0;
    if (open) {
      why |= NAVY_REASON_BIT.openSea;
      tier = Math.max(tier, 1);
    }
    if (f.seaDays > 120) {
      why |= NAVY_REASON_BIT.longVoyage;
      tier = Math.max(tier, f.seaDays > 240 ? 2 : 1);
    }
    if (f.unpaid) {
      why |= NAVY_REASON_BIT.unpaid;
      tier = 2;
    }
    const bt = this.budgetTierOf(f.polity);
    if (bt === "red") {
      why |= NAVY_REASON_BIT.budgetCut;
      tier = 2;
    } else if (bt === "yellow") {
      why |= NAVY_REASON_BIT.budgetLow;
      tier = Math.max(tier, 1);
    }
    if (f.cargo.length && this.foodOf(f) <= 0 && !port) {
      why |= NAVY_REASON_BIT.noFood;
      tier = Math.max(tier, 1);
    }
    f.tier = tier;
    f.why = why;
    const anchored = f.seg >= f.px.length;
    for (let i = f.ships.length - 1; i >= 0; i--) {
      const s = f.ships[i];
      const d = shipDefOf(s.k);
      if (tier === 0 && port && anchored) {
        s.hull = Math.min(d.hull, s.hull + d.hull * REPAIR_PER_DAY);
        continue;
      }
      if (port && anchored) continue; // moored: no wear
      let rate = open ? d.wearOpen : d.wearCoast;
      if (tier === 2) rate *= 2;
      s.hull -= d.hull * rate;
      if (tier === 2 && s.hull < d.hull * 0.5 && hash01(h.seed, day, s.id) < RED_SINK_CHANCE) s.hull = 0;
      if (s.hull <= 0) this.sinkShip(f, i, day, tier === 2 ? "afundou por falta de cuidado" : "afundou no mar");
    }
  }

  /** Remove ship i; men and stock beyond the new capacity go down with it. */
  private sinkShip(f: FleetRec, i: number, day: number, why: string): void {
    navyStats.sunk++;
    const d = shipDefOf(f.ships[i].k);
    f.ships.splice(i, 1);
    const men = this.menAboard(f);
    const cap = this.transportOf(f);
    if (men > cap) {
      const keep = cap / men;
      for (const c of f.cargo) for (const u of c.units) {
        u.men *= keep;
        u.wounded *= keep;
      }
      f.cargo = f.cargo.filter((c) => c.units.some((u) => u.men >= 1));
    }
    const scap = this.stockCapOf(f);
    const tot = this.stockTotal(f);
    if (tot > scap) {
      const k = tot > 0 ? scap / tot : 0;
      for (const g in f.stock) f.stock[g] = Math.floor(f.stock[g] * k * 10) / 10;
    }
    this.host.alert(f.polity, `${d.label} ${why}`, `A ${f.name} perdeu um navio. Navios afundados não voltam.`, f.lon, f.lat, day);
  }

  private lose(i: number, day: number): void {
    const f = this.S.fleets[i];
    this.S.fleets.splice(i, 1);
    this.host.alert(f.polity, `A ${f.name} se perdeu`, f.cargo.length ? "Todos os navios afundaram, e com eles a tropa embarcada." : "Todos os navios afundaram.", f.lon, f.lat, day);
  }

  /** Land hosts near own/allied fleets eat from the stock (every day, cheap: few fleets). */
  private feed(day: number): void {
    void day;
    const rows = this.supplyRows;
    rows.length = 0;
    for (const f of this.S.fleets) {
      // Embarked men eat from the stock first.
      const aboard = this.menAboard(f);
      if (aboard > 0) this.eat(f, (aboard / 1000) * FLEET_FOOD_PER_1000);
      if (this.foodOf(f) > 0) rows.push(f);
    }
    if (!rows.length) return;
    // Land hosts draw on fleets away from a friendly port (in port the town feeds them), every 5 days.
    if (day % 5 !== 0) return;
    for (const f of rows) {
      if (f.port) continue;
      let need = 0;
      this.host.forHostsNear(f.lon, f.lat, FLEET_SUPPLY_KM, (p, men) => {
        if (p === f.polity || this.hooks.isAlly?.(f.polity, p)) need += ((5 * men) / 1000) * FLEET_FOOD_PER_1000;
      });
      if (need > 0) this.eat(f, need);
    }
  }

  private eat(f: FleetRec, amount: number): void {
    for (const g of FOOD_GOODS) {
      const have = f.stock[g] ?? 0;
      if (have <= 0) continue;
      const t = Math.min(have, amount);
      f.stock[g] = Math.round((have - t) * 1000) / 1000;
      if (f.stock[g] <= 0) delete f.stock[g];
      amount -= t;
      if (amount <= 0) return;
    }
  }

  /** A land host at (lon, lat) is supplied by a fleet of its own realm or an ally (with food). */
  suppliesAt(polity: number, lon: number, lat: number): boolean {
    for (const f of this.S.fleets) {
      // 0.4° of latitude is > 44 km: out of FLEET_SUPPLY_KM (pure skip, cheapest test first).
      if (Math.abs(f.lat - lat) > 0.4) continue;
      if (kmBetween(lon, lat, f.lon, f.lat) > FLEET_SUPPLY_KM) continue;
      if (f.polity !== polity && !this.hooks.isAlly?.(polity, f.polity)) continue;
      if (this.foodOf(f) <= 0) continue;
      return true;
    }
    return false;
  }

  // ---- battles --------------------------------------------------------------------------------

  private power(f: FleetRec): number {
    let p = 0;
    for (const s of f.ships) {
      const d = shipDefOf(s.k);
      p += d.combat * (0.4 + 0.6 * (s.hull / d.hull));
    }
    return p;
  }

  private battles(day: number): void {
    const F = this.S.fleets;
    const h = this.host;
    for (const f of F) f.foe = 0;
    // Perf (M5 B): candidates from 0.5° latitude bands (|Δlat| ≤ 0.5 spans at most the band and its
    // two neighbours); each fleet still meets the FIRST partner by index, exactly like the plain
    // i < j scan (fight() may sink/route fleets but never moves them, so the bands stay valid).
    const bands = this.bands;
    const used = this.bandsUsed;
    for (const k of used) bands[k].length = 0;
    used.length = 0;
    // Only fleets of realms at war can meet a hostile fleet (pure skip; also keeps the bands small).
    const atWar = h.atWar;
    for (let i = 0; i < F.length; i++) {
      if (atWar && !atWar(F[i].polity)) continue;
      const k = Math.floor(F[i].lat * 2) + 182;
      let v = bands[k];
      if (!v) bands[k] = v = [];
      if (!v.length) used.push(k);
      v.push(i);
    }
    for (let i = 0; i < F.length; i++) {
      const a = F[i];
      if (a.foe || (atWar && !atWar(a.polity))) continue;
      const k = Math.floor(a.lat * 2) + 182;
      let bestJ = -1;
      for (let kk = k - 1; kk <= k + 1; kk++) {
        const v = bands[kk];
        if (!v || !v.length) continue;
        for (const j of v) {
          if (j <= i || (bestJ >= 0 && j >= bestJ)) continue;
          const b = F[j];
          if (b.foe || a.polity === b.polity) continue;
          if (Math.abs(a.lat - b.lat) > 0.5) continue;
          if (!h.hostile(a.polity, b.polity)) continue;
          if (kmBetween(a.lon, a.lat, b.lon, b.lat) > NAVAL_CONTACT_KM) continue;
          bestJ = j;
        }
      }
      if (bestJ < 0) continue;
      const b = F[bestJ];
      a.foe = b.id;
      b.foe = a.id;
      this.fight(a, b, day);
    }
  }

  /** One day of Lanchester: each side's damage ∝ the other's combat power; hulls absorb it. */
  private fight(a: FleetRec, b: FleetRec, day: number): void {
    navyStats.battleDays++;
    const pa = this.power(a);
    const pb = this.power(b);
    const k = 6 + 4 * hash01(this.host.seed, day, a.id * 7919 + b.id);
    this.hit(b, pa * k, day);
    this.hit(a, pb * k, day);
    const wasA = a.ships.length;
    const wasB = b.ships.length;
    if (!wasA || !wasB) {
      const w = wasA ? a : b;
      const l = wasA ? b : a;
      this.host.alert(w.polity, `Vitória no mar: ${w.name}`, `A frota inimiga (${l.name}) foi ao fundo.`, w.lon, w.lat, day);
      this.host.alert(l.polity, `Derrota no mar: ${l.name}`, `A ${w.name} afundou a frota.`, l.lon, l.lat, day);
      return;
    }
    // The clearly weaker side breaks off toward its last port (stops; the AI/player re-orders).
    const na = this.power(a);
    const nb = this.power(b);
    if (na < nb * 0.35 || nb < na * 0.35) {
      const lo = na < nb ? a : b;
      lo.foe = 0;
      lo.px = [];
      lo.py = [];
      lo.seg = 0;
      const port = this.homePort(lo);
      if (port) {
        const t = this.host.town(port)!;
        this.route(lo, t.lon, t.lat);
      }
      this.host.alert(lo.polity, `${lo.name} recua`, "Batida no mar, a frota foge para o porto.", lo.lon, lo.lat, day);
    }
  }

  private hit(f: FleetRec, dmg: number, day: number): void {
    // Spread over the ships by hull (big hulls take more), sink the ones at zero.
    let hull = 0;
    for (const s of f.ships) hull += s.hull;
    if (hull <= 0) return;
    for (let i = f.ships.length - 1; i >= 0; i--) {
      const s = f.ships[i];
      s.hull -= dmg * (s.hull / hull);
      if (s.hull <= 1) this.sinkShip(f, i, day, "afundou em combate");
    }
  }

  private homePort(f: FleetRec): number {
    const h = this.host;
    let best = 0;
    let bestKm = Infinity;
    for (const sid of h.townsOf(f.polity)) {
      const t = h.townPos ? h.townPos(sid) : h.town(sid);
      if (!t || h.coastKmAt(t.lon, t.lat) > 15) continue;
      const km = kmBetween(f.lon, f.lat, t.lon, t.lat);
      if (km < bestKm) {
        bestKm = km;
        best = sid;
      }
    }
    return best;
  }

  // ---- monthly --------------------------------------------------------------------------------

  monthly(day: number): void {
    void day;
    const h = this.host;
    const byPol = new Map<number, { wood: number; riq: number; fleets: FleetRec[] }>();
    for (const f of this.S.fleets) {
      let r = byPol.get(f.polity);
      if (!r) byPol.set(f.polity, (r = { wood: 0, riq: 0, fleets: [] }));
      r.fleets.push(f);
      for (const s of f.ships) {
        const d = shipDefOf(s.k);
        r.wood += d.woodMonth;
        r.riq += d.riquezaMonth;
      }
    }
    const pols = [...byPol.keys()].sort((a, b) => a - b);
    for (const p of pols) {
      const r = byPol.get(p)!;
      const lvl = Math.max(0, Math.min(1, h.budgetLevel(p)));
      const mul = 0.4 + lvl;
      const wood = Math.round(r.wood * mul * 10) / 10;
      const riq = Math.round(r.riq * mul * 10) / 10;
      const woodOk = this.hooks.chargeGoods ? this.hooks.chargeGoods(p, { [GOOD.madeira]: wood }, { buy: "manutencao" }) : true;
      const riqOk = riq <= 0 || h.spendRiqueza(p, riq);
      if (riqOk && riq > 0) h.book(p, "manutencao", riq);
      const paid = woodOk && riqOk;
      for (const f of r.fleets) {
        if (!paid && !f.unpaid) h.alert(p, `Manutenção da ${f.name} não paga`, "Falta madeira ou Riqueza: a frota se desgasta e pode perder navios.", f.lon, f.lat, day);
        f.unpaid = !paid;
      }
    }
  }

  // ---- builds ---------------------------------------------------------------------------------

  private buildStep(day: number): void {
    const S = this.S;
    for (let i = 0; i < S.builds.length; i++) {
      const q = S.builds[i];
      if (q.done > day) continue;
      S.builds.splice(i--, 1);
      this.completeBuild(q, day);
    }
  }

  private completeBuild(q: ShipBuildRec, day: number): void {
    const h = this.host;
    const t = h.town(q.sid);
    if (!t || t.polity !== q.polity) return;
    const d = shipDefOf(q.k);
    const ship: ShipRec = { id: this.S.nextShipId++, k: q.k, hull: d.hull, home: q.sid };
    navyStats.built++;
    // Joins an anchored fleet of the realm in this port, else a new fleet. Only the same class joins:
    // a Barco a Remo would hold an offshore fleet to the coast (GDD §6c), so it sails apart.
    const remo = q.k === 0;
    for (const f of this.S.fleets)
      if (f.polity === q.polity && f.seg >= f.px.length && !f.foe && f.ships.length < MAX_SHIPS_PER_FLEET && kmBetween(f.lon, f.lat, t.lon, t.lat) <= PORT_KM && f.ships.every((x) => (x.k === 0) === remo)) {
        f.ships.push(ship);
        h.alert(q.polity, `${d.label} lançado em ${t.name}`, `O navio se juntou à ${f.name}.`, t.lon, t.lat, day);
        return;
      }
    const f = this.newFleet(q.polity, t.lon, t.lat);
    f.ships.push(ship);
    h.alert(q.polity, `${d.label} lançado em ${t.name}`, `Nasce a ${f.name}. Mande-a navegar, carregar estoque ou embarcar tropas.`, t.lon, t.lat, day);
  }

  private fleetOrdinal(polity: number): number {
    let n = 0;
    for (const f of this.S.fleets) if (f.polity === polity) n++;
    return n + 1;
  }

  private newFleet(polity: number, lon: number, lat: number): FleetRec {
    const short = this.host.shortName(polity) || "Sem-Nome";
    const ord = this.fleetOrdinal(polity);
    const f: FleetRec = { id: this.S.nextFleetId++, polity, name: `${ROMAN[Math.min(ord, ROMAN.length - 1)]} Frota de ${short}`, lon, lat, ships: [], px: [], py: [], seg: 0, landLon: NaN, landLat: NaN, cargo: [], stock: {}, tier: 0, why: 0, unpaid: false, seaDays: 0, foe: 0, fport: 0, port: 0 };
    this.S.fleets.push(f);
    return f;
  }

  // ---- orders ---------------------------------------------------------------------------------

  applyOrder(o: NavyOrder, day: number): NavyResult {
    switch (o.kind) {
      case "buildShip":
        return this.buildShip(o.polityId, o.settlementId, o.shipKind, day);
      case "cancelShip": {
        let n = 0;
        const B = this.S.builds;
        for (let i = 0; i < B.length; i++) {
          if (B[i].sid !== o.settlementId) continue;
          if (n++ !== o.index) continue;
          if (B[i].polity !== o.polityId) return { ok: false, reason: "notYours" };
          B.splice(i, 1);
          return { ok: true };
        }
        return { ok: false, reason: "invalid" };
      }
      case "moveFleet": {
        const f = this.mine(o.polityId, o.fleetId);
        if (typeof f === "string") return { ok: false, reason: f };
        if (f.foe) return { ok: false, reason: "busy" };
        const r = this.route(f, o.toLon, o.toLat);
        if (r) return { ok: false, reason: r };
        f.landLon = NaN;
        f.landLat = NaN;
        return { ok: true };
      }
      case "stopFleet": {
        const f = this.mine(o.polityId, o.fleetId);
        if (typeof f === "string") return { ok: false, reason: f };
        f.px = [];
        f.py = [];
        f.seg = 0;
        f.landLon = NaN;
        f.landLat = NaN;
        return { ok: true };
      }
      case "mergeFleets": {
        const a = this.mine(o.polityId, o.fleetId);
        const b = this.mine(o.polityId, o.intoFleetId);
        if (typeof a === "string") return { ok: false, reason: a };
        if (typeof b === "string") return { ok: false, reason: b };
        if (a === b) return { ok: false, reason: "invalid" };
        if (kmBetween(a.lon, a.lat, b.lon, b.lat) > PORT_KM) return { ok: false, reason: "tooFar" };
        if (a.ships.length + b.ships.length > MAX_SHIPS_PER_FLEET) return { ok: false, reason: "limit" };
        b.ships.push(...a.ships);
        b.cargo.push(...a.cargo);
        for (const g in a.stock) b.stock[g] = (b.stock[g] ?? 0) + a.stock[g];
        this.S.fleets.splice(this.S.fleets.indexOf(a), 1);
        return { ok: true, createdId: b.id };
      }
      case "splitFleet": {
        const f = this.mine(o.polityId, o.fleetId);
        if (typeof f === "string") return { ok: false, reason: f };
        const ids = new Set(o.shipIds);
        const go = f.ships.filter((s) => ids.has(s.id));
        if (!go.length || go.length === f.ships.length) return { ok: false, reason: "invalid" };
        const g = this.newFleet(f.polity, f.lon, f.lat);
        g.ships = go;
        f.ships = f.ships.filter((s) => !ids.has(s.id));
        // Cargo that no longer fits moves along with the new fleet.
        while (f.cargo.length && this.menAboard(f) > this.transportOf(f)) g.cargo.push(f.cargo.pop()!);
        const cap = this.stockCapOf(f);
        const tot = this.stockTotal(f);
        if (tot > cap && tot > 0) {
          const k = (tot - cap) / tot;
          for (const key in f.stock) {
            const mv = f.stock[key] * k;
            f.stock[key] -= mv;
            g.stock[key] = (g.stock[key] ?? 0) + mv;
          }
        }
        return { ok: true, createdId: g.id };
      }
      case "disbandShip": {
        for (const f of this.S.fleets) {
          const i = f.ships.findIndex((s) => s.id === o.shipId);
          if (i < 0) continue;
          if (f.polity !== o.polityId) return { ok: false, reason: "notYours" };
          if (f.foe) return { ok: false, reason: "busy" };
          // Never strand troops at sea.
          if (!this.friendlyPort(f) && this.menAboard(f) > this.transportOf(f) - shipDefOf(f.ships[i].k).transport) return { ok: false, reason: "noCapacity" };
          f.ships.splice(i, 1);
          if (!f.ships.length) {
            const port = this.friendlyPort(f);
            if (f.cargo.length && port) {
              const t = this.host.town(port)!;
              this.land(f, t.lon, t.lat, day);
            }
            this.S.fleets.splice(this.S.fleets.indexOf(f), 1);
          }
          return { ok: true };
        }
        return { ok: false, reason: "noSuchUnit" };
      }
      case "embark":
        return this.embark(o.polityId, o.armyId, o.fleetId);
      case "disembark": {
        const f = this.mine(o.polityId, o.fleetId);
        if (typeof f === "string") return { ok: false, reason: f };
        if (!f.cargo.length) return { ok: false, reason: "invalid" };
        if (this.host.isWater(o.toLon, o.toLat)) return { ok: false, reason: "notCoastal" };
        if (this.host.coastKmAt(o.toLon, o.toLat) > 40) return { ok: false, reason: "notCoastal" };
        if (!this.host.mayLand(f.polity, o.toLon, o.toLat)) return { ok: false, reason: "closedBorder" };
        if (kmBetween(f.lon, f.lat, o.toLon, o.toLat) <= EMBARK_KM) {
          this.land(f, o.toLon, o.toLat, day);
          return { ok: true };
        }
        // Sail to the nearest sea point and land there.
        const r = this.route(f, o.toLon, o.toLat);
        if (r) return { ok: false, reason: r };
        f.landLon = o.toLon;
        f.landLat = o.toLat;
        return { ok: true };
      }
      case "fleetStock":
        return this.fleetStock(o.polityId, o.fleetId, o.good, o.amount);
      default:
        return { ok: false, reason: "invalid" };
    }
  }

  private mine(polity: number, id: number): FleetRec | NavyReject {
    const f = this.fleet(id);
    if (!f) return "noSuchUnit";
    if (f.polity !== polity) return "notYours";
    return f;
  }

  /** Port test: navy-path's hasSeaAccess, else the town stands on the coast. */
  isPort(sid: number, river: boolean): boolean {
    const hk = this.hooks;
    if (hk.hasSeaAccess) return hk.hasSeaAccess(sid, river);
    const t = this.host.town(sid);
    return !!t && this.host.coastKmAt(t.lon, t.lat) <= 15;
  }

  /** Why a ship cannot be built here (null = it can). For the city window too. */
  canBuild(polity: number, sid: number, kind: ShipKind): NavyReject | null {
    const t = this.host.town(sid);
    const d = SHIP_DEFS[kind];
    if (!t || !d) return "invalid";
    if (t.polity !== polity) return "notYours";
    if (!this.host.unitUnlocked(polity, kind) || !this.host.unitUnlocked(polity, SHIP_IDEA[kind])) return "unitLocked";
    if (!this.isPort(sid, d.river)) return "noPort";
    if (d.shipyard && this.hooks.hasBuilding && !this.hooks.hasBuilding(sid, "estaleiro")) return "noShipyard";
    let n = 0;
    for (const b of this.S.builds) if (b.sid === sid) n++;
    if (n >= MAX_SHIP_BUILDS_PER_CITY) return "limit";
    return null;
  }

  private buildShip(polity: number, sid: number, kind: ShipKind, day: number): NavyResult {
    const why = this.canBuild(polity, sid, kind);
    if (why) return { ok: false, reason: why };
    const d = SHIP_DEFS[kind];
    const h = this.host;
    if (this.hooks.chargeGoods && !this.hooks.chargeGoods(polity, { [GOOD.madeira]: d.madeira }, { settlementId: sid, buy: "ordem" })) return { ok: false, reason: "noGoods" };
    if (!h.spendRiqueza(polity, d.riqueza)) return { ok: false, reason: "noWealth" };
    h.spendManpower(polity, sid, d.mao);
    let last = day;
    for (const b of this.S.builds) if (b.sid === sid) last = Math.max(last, b.done);
    this.S.builds.push({ sid, polity, k: SHIP_CODE[kind], start: last, done: last + d.days });
    return { ok: true };
  }

  /** Route the fleet (seaPath hook or a straight line). Returns a reject reason or null. */
  route(f: FleetRec, toLon: number, toLat: number): NavyReject | null {
    if (!Number.isFinite(toLon) || !Number.isFinite(toLat)) return "invalid";
    const hk = this.hooks;
    let lon: number[];
    let lat: number[];
    if (hk.seaPath) {
      const r = hk.seaPath(f.polity, this.routeKind(f), f.lon, f.lat, toLon, toLat);
      if (r === "closedSea" || r === "openSea") return r;
      if (!r || !r.lon.length) return "unreachable";
      lon = r.lon.slice();
      lat = r.lat.slice();
    } else {
      // Placeholder until navy-path lands: straight hops of ≤ 100 km.
      const km = kmBetween(f.lon, f.lat, toLon, toLat);
      const n = Math.max(1, Math.ceil(km / 100));
      lon = [];
      lat = [];
      const dl = wrapDLon(toLon - f.lon);
      for (let i = 1; i <= n; i++) {
        let x = f.lon + (dl * i) / n;
        if (x > 180) x -= 360;
        else if (x < -180) x += 360;
        lon.push(x);
        lat.push(f.lat + ((toLat - f.lat) * i) / n);
      }
    }
    f.px = lon;
    f.py = lat;
    f.seg = 0;
    return null;
  }

  /**
   * Route preview of a fleet (pure: never changes the fleet). Same shape as a host's RoutePlan so the
   * UI draws it with the same quill-stroke preview and confirms it with the same second tap.
   */
  planRoute(polity: number, fleetId: number, toLon: number, toLat: number, day: number): import("../crownTypes").RoutePlan {
    const fail = (reason: string): import("../crownTypes").RoutePlan => ({ ok: false, reason, points: [], pointKm: [], segments: [], totalKm: 0, etaDays: -1, arriveDay: -1 });
    const f = this.fleet(fleetId);
    if (!f || f.polity !== polity) return fail("Essa frota não existe mais.");
    if (f.foe) return fail("A frota está em combate.");
    const px = f.px;
    const py = f.py;
    const seg = f.seg;
    const r = this.route(f, toLon, toLat);
    const lon = f.px;
    const lat = f.py;
    f.px = px;
    f.py = py;
    f.seg = seg;
    if (r === "closedSea") return fail("Mar fechado: é preciso guerra, aliança, fronteiras abertas ou portos compartilhados.");
    if (r === "openSea") return fail("Só pela costa: o Barco a Remo não entra em mar aberto.");
    if (r) return fail("Sem caminho por mar até lá.");
    const points: [number, number][] = [[f.lon, f.lat]];
    const pointKm: number[] = [0];
    let total = 0;
    let pl = f.lon;
    let pa = f.lat;
    // lon unwrapped along the path (the route renderer never jumps at ±180)
    let ux = f.lon;
    for (let i = 0; i < lon.length; i++) {
      total += kmBetween(pl, pa, lon[i], lat[i]);
      ux += wrapDLon(lon[i] - pl);
      pl = lon[i];
      pa = lat[i];
      points.push([ux, lat[i]]);
      pointKm.push(total);
    }
    // ≤ 64 points like a host's plan (keep the ends)
    if (points.length > 64) {
      const step = (points.length - 1) / 63;
      const pts: [number, number][] = [];
      const kms: number[] = [];
      for (let k = 0; k < 64; k++) {
        const j = k === 63 ? points.length - 1 : Math.round(k * step);
        pts.push(points[j]);
        kms.push(pointKm[j]);
      }
      points.length = 0;
      points.push(...pts);
      pointKm.length = 0;
      pointKm.push(...kms);
    }
    const v = Math.max(1, this.speedOf(f));
    const eta = Math.max(1, Math.ceil(total / v));
    // Drawn with the host's march stroke on purpose: a fleet's preview must read exactly like a host's (user request).
    return { ok: true, points, pointKm, segments: [{ fromKm: 0, toKm: total, kind: "march" }], totalKm: total, etaDays: eta, arriveDay: day + eta };
  }

  /** "sobem X · ficam Y" for the Embarcar button. */
  embarkPreview(polity: number, armyId: number, fleetId: number): { board: number; stay: number } | null {
    const f = this.fleet(fleetId);
    if (!f || f.polity !== polity) return null;
    return this.host.hostBoardable(polity, armyId, Math.max(0, this.transportOf(f) - this.menAboard(f)));
  }

  private embark(polity: number, armyId: number, fleetId: number): NavyResult {
    const f = this.mine(polity, fleetId);
    if (typeof f === "string") return { ok: false, reason: f };
    if (f.foe) return { ok: false, reason: "busy" };
    if (this.host.coastKmAt(f.lon, f.lat) < -COAST_SEA_KM) return { ok: false, reason: "notCoastal" };
    const room = this.transportOf(f) - this.menAboard(f);
    if (room <= 0) return { ok: false, reason: "noCapacity" };
    const c = this.host.takeFromHost(polity, armyId, room, f.lon, f.lat, EMBARK_KM);
    if (!c) return { ok: false, reason: "tooFar" };
    f.cargo.push(c);
    let men = 0;
    for (const u of c.units) men += u.men + u.wounded;
    return { ok: true, createdId: Math.round(men) };
  }

  private fleetStock(polity: number, fleetId: number, good: number, amount: number): NavyResult {
    const f = this.mine(polity, fleetId);
    if (typeof f === "string") return { ok: false, reason: f };
    if (!Number.isFinite(amount) || amount === 0 || !(good >= 0 && good < 64)) return { ok: false, reason: "invalid" };
    const port = this.friendlyPort(f);
    if (!port) return { ok: false, reason: "noPort" };
    if (amount > 0) {
      const room = this.stockCapOf(f) - this.stockTotal(f);
      const want = Math.min(room, amount);
      if (want <= 0) return { ok: false, reason: "noCapacity" };
      const got = this.hooks.granaryTake ? this.hooks.granaryTake(port, good, want) : want;
      if (got <= 0) return { ok: false, reason: "noGoods" };
      f.stock[good] = (f.stock[good] ?? 0) + got;
      return { ok: true, createdId: Math.round(got) };
    }
    const have = f.stock[good] ?? 0;
    const give = Math.min(have, -amount);
    if (give <= 0) return { ok: false, reason: "noGoods" };
    f.stock[good] = have - give;
    if (f.stock[good] <= 0) delete f.stock[good];
    this.hooks.granaryGive?.(port, good, give);
    return { ok: true, createdId: Math.round(give) };
  }

  // ---- snapshot -------------------------------------------------------------------------------

  fleetInfo(f: FleetRec, day: number): FleetInfo {
    const ships: ShipInfo[] = [];
    let hull = 0;
    let maxHull = 0;
    for (const s of f.ships) {
      const d = shipDefOf(s.k);
      ships.push({ id: s.id, kind: d.kind, label: d.label, hull: Math.round(s.hull), maxHull: d.hull });
      hull += s.hull;
      maxHull += d.hull;
    }
    const reasons: NavyReason[] = [];
    for (const r of NAVY_REASONS) if (f.why & NAVY_REASON_BIT[r]) reasons.push(r);
    const stockCap = this.stockCapOf(f);
    const food = this.foodOf(f);
    const aboard = this.menAboard(f);
    // Supply tier: food days for the embarked men (or the stock fill when nobody is aboard).
    const perDay = (aboard / 1000) * FLEET_FOOD_PER_1000;
    const days = perDay > 0 ? food / perDay : stockCap > 0 ? (food / stockCap) * 120 : 0;
    const supplyTier: AttritionTier = days >= 60 ? "green" : days >= 15 || (aboard <= 0 && f.port !== 0) ? "yellow" : "red";
    const moving = f.seg < f.px.length;
    const speed = this.speedOf(f);
    let rest = 0;
    let x = f.lon;
    let y = f.lat;
    for (let i = f.seg; i < f.px.length; i++) {
      rest += kmBetween(x, y, f.px[i], f.py[i]);
      x = f.px[i];
      y = f.py[i];
    }
    const stock: Record<number, number> = {};
    for (const g in f.stock) stock[+g] = Math.round(f.stock[g] * 10) / 10;
    void day;
    return {
      id: f.id,
      polityId: f.polity,
      name: f.name,
      lon: Math.round(f.lon * 1000) / 1000,
      lat: Math.round(f.lat * 1000) / 1000,
      ships,
      hull: Math.round(hull),
      maxHull,
      attrition: { tier: f.tier === 2 ? "red" : f.tier === 1 ? "yellow" : "green", reasons },
      stock,
      stockCap,
      supplyTier,
      men: Math.round(aboard),
      transport: this.transportOf(f),
      cargo: f.cargo.map((c) => ({ name: c.name, kind: c.kind, men: Math.round(c.units.reduce((n, u) => n + u.men + u.wounded, 0)), units: c.units.length })),
      coastal: this.host.coastKmAt(f.lon, f.lat) >= -COAST_SEA_KM,
      moving,
      destLon: moving ? f.px[f.px.length - 1] : NaN,
      destLat: moving ? f.py[f.py.length - 1] : NaN,
      etaDays: moving && speed > 0 ? Math.ceil(rest / speed) : -1,
      route: moving ? { lon: f.px.slice(f.seg), lat: f.py.slice(f.seg) } : null,
      speedKmDay: speed,
      inBattle: f.foe !== 0,
      inPort: f.port !== 0,
    };
  }

  fleetList(day: number): FleetInfo[] {
    return this.S.fleets.map((f) => this.fleetInfo(f, day));
  }

  /**
   * Perf (M5 B): the few fields the naval AI reads (ai/navy.ts normFleet), with exactly the values
   * fleetInfo() would give (same rounding, stock summed in the same key order), without the ships,
   * cargo, route and reason arrays.
   */
  fleetRowsAi(): FleetAiRow[] {
    const out: FleetAiRow[] = [];
    for (const f of this.S.fleets) {
      let hull = 0;
      let maxHull = 0;
      for (const s of f.ships) {
        hull += s.hull;
        maxHull += shipDefOf(s.k).hull;
      }
      const stockCap = this.stockCapOf(f);
      const food = this.foodOf(f);
      const aboard = this.menAboard(f);
      const perDay = (aboard / 1000) * FLEET_FOOD_PER_1000;
      const days = perDay > 0 ? food / perDay : stockCap > 0 ? (food / stockCap) * 120 : 0;
      const supplyTier: AttritionTier = days >= 60 ? "green" : days >= 15 || (aboard <= 0 && f.port !== 0) ? "yellow" : "red";
      let stock = 0;
      for (const g in f.stock) stock += Math.round(f.stock[g] * 10) / 10;
      out.push({
        id: f.id,
        polityId: f.polity,
        lon: Math.round(f.lon * 1000) / 1000,
        lat: Math.round(f.lat * 1000) / 1000,
        ships: f.ships.length,
        hull: Math.round(hull),
        maxHull,
        stock,
        stockCap,
        supplyTier,
        men: Math.round(aboard),
        transport: this.transportOf(f),
        moving: f.seg < f.px.length,
      });
    }
    return out;
  }

  shipBuilds(polity: number): ShipBuildInfo[] {
    const out: ShipBuildInfo[] = [];
    for (const b of this.S.builds) if (b.polity === polity) out.push({ settlementId: b.sid, kind: SHIP_KINDS[b.k], startDay: b.start, doneDay: b.done });
    return out;
  }

  /** Ranking / AI: naval strength of a realm (sum of combat × hull share). */
  strength(polity: number): number {
    let p = 0;
    for (const f of this.S.fleets) if (f.polity === polity) p += this.power(f);
    return p;
  }

  checksum(h0: number): number {
    const S = this.S;
    let h = fnv(h0, S.nextFleetId);
    h = fnv(h, S.nextShipId);
    h = fnv(h, S.builds.length);
    for (const f of S.fleets) {
      h = fnv(h, f.id);
      h = fnv(h, Math.round(f.lon * 100));
      h = fnv(h, Math.round(f.lat * 100));
      h = fnv(h, f.tier | (f.why << 2) | (f.port ? 1 << 10 : 0));
      for (const s of f.ships) h = fnv(h, s.id * 31 + Math.round(s.hull));
      h = fnv(h, Math.round(this.stockTotal(f) * 10));
      h = fnv(h, Math.round(this.menAboard(f)));
    }
    return h;
  }
}

const ROMAN = ["", "I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X", "XI", "XII", "XIII", "XIV", "XV", "XVI", "XVII", "XVIII", "XIX", "XX"];
