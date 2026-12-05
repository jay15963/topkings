/**
 * M5 Passada B "Marinha — IA logística" (docs/M5-SPEC.md, GDD §6c Marinha). Owned by navy-ai.
 *
 * Coastal AI realms (never the player's: the headless bot keeps its land-only play) use the navy with
 * the SAME orders as the player (validated by the dispatcher; a refused order costs nothing):
 * - build ships at a port with the navy budget (Galé / Galé Grande where there is an Estaleiro, Barca
 *   de Carga / Barco a Remo elsewhere), up to a fleet size by stage × navy budget level;
 * - load grain into the fleet stock while docked before an expedition (fleetStock);
 * - EXPEDITIONS: in a real war whose nearest enemy town lies across the sea, an idle host walks to a
 *   port, embarks on an idle fleet, sails to the enemy coast and disembarks; colonos are shipped to free
 *   coasts / islands across the water at peace and found an aldeia there;
 * - damaged / unsupplied fleets go home to repair and resupply;
 * - realms with a fleet propose `portShare` to a neighbour once in a while.
 * A light state machine per fleet (Plan), stepped every 5 days (sharded by fleet id); thinking is
 * monthly, sharded like the strategy (`id % 12`). Nothing per day is O(realms²).
 *
 * The naval API of navy-core / econ-navy is read through `navyPort()` with optional guards, so this
 * file compiles and is a no-op until those land (see the probe list there).
 */
import { ARMY_FLAG, POLITY_STAGE_INDEX, SIM_H, SIM_W, simCellOf, type Order, type PolityId, type PolityInfo } from "../types";
import { GOOD } from "../economy/types";
import { kmBetween } from "../society/dmath";
import { fnvWord } from "../world/math";
import { IDEAS } from "../ideas/catalog";
import { monthOf, pairKey } from "../crown/shared";
import type { AiArmy, AiHost } from "./host";

export type SupplyTier = "red" | "yellow" | "green";

/** What the AI reads of a fleet (normalised from navy-core's rows). */
export interface AiFleet {
  id: number;
  polityId: PolityId;
  lon: number;
  lat: number;
  ships: number;
  /** 0..1 share of the fleet's hull. */
  hull: number;
  /** Men it can carry. */
  transport: number;
  /** Men (any land unit) aboard now. */
  carried: number;
  /** Units of goods in the fleet stock and its capacity. */
  stock: number;
  stockMax: number;
  supplyTier: SupplyTier;
  moving: boolean;
}

/**
 * What the naval AI needs from navy-core (war module) and econ-navy (economy). Every member optional:
 * missing → the matching behaviour is skipped. `navyAi` on the war API may be installed by Simulation
 * (economy bridge); fleets / hasSeaAccess are probed on the war API itself.
 */
export interface NavyPort {
  fleets?(viewer: number): readonly unknown[];
  hasSeaAccess?(settlementId: number): boolean;
  hasShipyard?(settlementId: number): boolean;
  /** econ.budgetLevel(polity, "navy"), 0..1. */
  navyBudget?(polity: PolityId): number;
  /** navy-core NavyEngine.canBuild(...) === null (port, Estaleiro, Ideia, Riqueza, queue). */
  canBuild?(polity: PolityId, settlementId: number, kind: string): boolean;
  /** Ship builds queued by the realm. */
  pendingShips?(polity: PolityId): number;
}

/** Sea unit kinds by preference (spec names, war/units.ts of navy-core). */
const WAR_SHIPS_YARD = ["galeGrande", "gale", "barcaCarga", "barcoRemo"] as const;
const WAR_SHIPS = ["barcaCarga", "barcoRemo"] as const;
const PEACE_SHIPS_YARD = ["barcaCarga", "gale", "barcoRemo"] as const;
/** Ships wanted at a 100 % navy budget by stage index (band, tribe, chiefdom, kingdom, empire). */
const SHIPS_BY_STAGE = [0, 1, 2, 4, 6];
/** Riqueza kept in the Tesouro after a ship order (wars need the rest for hosts). */
const SHIP_RIQUEZA_FLOOR = 150;
/** A fleet below this hull share, or not green on supply, goes home to repair. */
const REPAIR_HULL = 0.55;
/** At/near a port (km): docked, can load and embark. */
const DOCK_KM = 45;
const EMBARK_KM = 28;
/** Fleet stock wanted (share of capacity) before sailing out. */
const STOCK_SHARE = 0.6;
/** A phase that lasts longer than this is abandoned (the fleet goes home). */
const PHASE_DAYS = 150;
/** Overseas targets considered (km between host/port and the enemy town). */
const SEA_REACH_KM = 900;
/** Yearly roll for a coastal realm at peace to ship a colono overseas. */
const SEA_COLONY_CHANCE = 0.2;
/** Yearly roll for a realm with a fleet to propose portShare to a neighbour. */
const PORT_SHARE_CHANCE = 0.12;
/** GDD §6h.1 "Exploração por mar": yearly roll for a coastal chiefdom+ at peace to ship an explorador. */
const SEA_SCOUT_CHANCE = 0.35;
/** Sea exploration errands in the whole world at once (one per realm). */
const SEA_SCOUT_MAX = 12;
/** An explorador this close to the port (km) may be taken on board. */
const SEA_SCOUT_PICK_KM = 250;

const ideaIdx = (k: string): number => IDEAS.findIndex((d) => d.key === k);
/** Research by need (researchNeed): toward the Galé on the coast, toward Ferro at war. */
const SEA_CHAIN = ["barcoRemo", "cobre", "vela", "bronze", "gale"].map(ideaIdx);
const WAR_CHAIN = ["cobre", "bronze", "alavanca", "metalurgia", "ferro"].map(ideaIdx);

/** Harness diagnostics only (never read by the sim). */
export const navyAiStats = {
  thinks: 0, ports: 0, fleetsMax: 0, builds: 0, stock: 0, repairs: 0, strikes: 0, colonies: 0, embarks: 0, landings: 0, colonized: 0, portShare: 0,
  /** Sea exploration: errands started (to an unmet town / unknown land), explorers put ashore, by century. */
  seaScouts: 0, seaScoutTown: 0, seaScoutLand: 0, seaScoutAshore: 0, seaScoutByCentury: [] as number[],
  /** Each landing: the realm, day, peoples it knew and known-map blocks then (harness compares later). */
  seaScoutLog: [] as { pol: number; day: number; met0: number; blocks0: number }[],
  orders: {} as Record<string, number>, rejects: {} as Record<string, number>,
};

type Phase = "gather" | "board" | "sail" | "land" | "home";

/** One fleet's errand (saved; sorted by fleet id). */
export interface NavyPlan {
  fleet: number;
  polity: PolityId;
  phase: Phase;
  /** The land unit (host or colonos) it carries; 0 = none. */
  army: number;
  /** Port where it boards (lon/lat). */
  pLon: number;
  pLat: number;
  /** Sea point off the target coast, and the land point where it disembarks. */
  sLon: number;
  sLat: number;
  tLon: number;
  tLat: number;
  /** 1 = colony errand (colonize on landing). */
  colony: number;
  since: number;
}

export interface NavyState {
  plans: NavyPlan[];
}

type Row = Record<string, unknown>;
const num = (v: unknown, d = 0): number => (typeof v === "number" && Number.isFinite(v) ? v : d);

function normFleet(r: Row): AiFleet | null {
  const id = num(r.id, -1);
  if (id < 0) return null;
  const shipsV = r.ships;
  const ships = Array.isArray(shipsV) ? shipsV.length : num(shipsV, num(r.shipCount, 1));
  let hull = 1;
  if (typeof r.hullFrac === "number") hull = r.hullFrac;
  else if (typeof r.hull === "number") {
    const max = num(r.maxHull, num(r.hullMax));
    hull = max > 0 ? r.hull / max : r.hull <= 1 ? r.hull : 1;
  }
  let stock = 0;
  const st = r.stock;
  if (typeof st === "number") stock = st;
  else if (Array.isArray(st)) for (const e of st) stock += typeof e === "number" ? e : num((e as Row)?.amount);
  else if (st && typeof st === "object") for (const v of Object.values(st as Row)) stock += num(v);
  const tierV = r.supplyTier ?? (r.attrition as Row | undefined)?.tier;
  const supplyTier: SupplyTier = tierV === "red" || tierV === "yellow" ? tierV : "green";
  const flags = num(r.flags);
  return {
    id,
    polityId: num(r.polityId, num(r.polity)),
    lon: num(r.lon),
    lat: num(r.lat),
    ships,
    hull: Math.max(0, Math.min(1, hull)),
    transport: num(r.transport, num(r.capacity)),
    carried: num(r.men, num(r.carriedMen, num(r.aboard))),
    stock,
    stockMax: num(r.stockMax, num(r.stockCap, 0)),
    supplyTier,
    moving: typeof r.moving === "boolean" ? r.moving : (flags & ARMY_FLAG.moving) !== 0,
  };
}

const cellLon = (c: number) => -180 + ((c % SIM_W) + 0.5) * (360 / SIM_W);
const cellLat = (c: number) => 90 - (Math.floor(c / SIM_W) + 0.5) * (360 / SIM_W);

export class NavyAi {
  readonly host: AiHost;
  plans = new Map<number, NavyPlan>();
  /** Land units reserved by an errand (tactics leave them alone). Derived from plans. */
  private reservedSet = new Set<number>();
  private fleetsDay = -1;
  private fleetList: AiFleet[] = [];
  private fleetIds = new Set<number>();

  constructor(host: AiHost) {
    this.host = host;
  }

  /** The naval API (probed every call: navy-core may install it after the crown is built). */
  private portDay = -1;
  private portCache: NavyPort = {};
  private port(): NavyPort {
    const day = this.host.sh.ctx.world.day;
    if (day === this.portDay) return this.portCache;
    this.portDay = day;
    this.portCache = this.probe();
    return this.portCache;
  }
  private probe(): NavyPort {
    const w = this.host.sh.ctx.war as unknown as Row & { navyAi?: NavyPort; naval?: NavyPort };
    const out: NavyPort = {};
    const nav = (w.naval ?? null) as (NavyPort & Row) | null;
    const extra = w.navyAi ?? null;
    const pick = <K extends keyof NavyPort>(k: K, ...names: string[]): void => {
      for (const src of [extra as Row | null, w, nav as Row | null]) {
        if (!src) continue;
        for (const n of [k as string, ...names]) {
          const f = src[n];
          if (typeof f === "function") {
            out[k] = (f as (...a: unknown[]) => never).bind(src) as NavyPort[K];
            return;
          }
        }
      }
    };
    pick("fleets", "fleetsAi", "fleetsLite");
    pick("hasSeaAccess");
    pick("hasShipyard");
    pick("navyBudget");
    // navy-core (war/naval.ts NavyEngine on the war engine): the authoritative fleet list, ports,
    // build checks and queued ship builds.
    const ne = ((w.engine as Row | undefined)?.navy ?? null) as {
      fleetList?(day: number): readonly unknown[];
      fleetRowsAi?(): readonly unknown[];
      isPort?(sid: number, river: boolean): boolean;
      canBuild?(polity: number, sid: number, kind: string): string | null;
      shipBuilds?(polity: number): readonly unknown[];
    } | null;
    if (ne) {
      const day = () => this.host.sh.ctx.world.day;
      // Perf (M5 B): the light rows (same values normFleet reads) when navy-core offers them.
      if (ne.fleetRowsAi) out.fleets = () => ne.fleetRowsAi!();
      else if (ne.fleetList) out.fleets = () => ne.fleetList!(day());
      if (ne.isPort) out.hasSeaAccess = (sid) => ne.isPort!(sid, false);
      if (ne.canBuild) out.canBuild = (pol, sid, k) => ne.canBuild!(pol, sid, k) === null;
      if (ne.shipBuilds) out.pendingShips = (pol) => ne.shipBuilds!(pol).length;
    }
    return out;
  }

  /** Own and foreign fleets today (normalised; cached per day). */
  fleetsToday(day: number): readonly AiFleet[] {
    if (day === this.fleetsDay) return this.fleetList;
    this.fleetsDay = day;
    this.fleetList = [];
    this.fleetIds.clear();
    const f = this.port().fleets;
    if (f) {
      for (const r of f(0)) {
        const n = r && typeof r === "object" ? normFleet(r as Row) : null;
        if (n) {
          this.fleetList.push(n);
          this.fleetIds.add(n.id);
        }
      }
      this.fleetList.sort((a, b) => a.id - b.id);
      navyAiStats.fleetsMax = Math.max(navyAiStats.fleetsMax, this.fleetList.length);
    }
    return this.fleetList;
  }

  /** Tactics skip land units on an errand (fleets are not hosts: their own id space). */
  reserved(id: number): boolean {
    return this.reservedSet.has(id);
  }

  private rebuildReserved(): void {
    this.reservedSet.clear();
    for (const p of this.plans.values()) if (p.army) this.reservedSet.add(p.army);
  }

  private submit(order: unknown, day: number): boolean {
    const r = this.host.submit(order as Order, day);
    const k = (order as { kind: string }).kind;
    const st = navyAiStats;
    if (r.ok) {
      st.orders[k] = (st.orders[k] ?? 0) + 1;
      // Audit 2026-12-05: the summary counters (were never incremented).
      if (k === "buildShip") st.builds++;
      else if (k === "embark") st.embarks++;
      else if (k === "disembark") st.landings++;
      else if (k === "colonize") st.colonized++;
      else if (k === "fleetStock") st.stock++;
    } else st.rejects[k + ":" + r.reason] = (st.rejects[k + ":" + r.reason] ?? 0) + 1;
    return r.ok;
  }

  private seaAccess(sid: number): boolean {
    const f = this.port().hasSeaAccess;
    if (f) return !!f(sid);
    const s = this.host.sh.bridge?.settlement(sid);
    if (!s) return false;
    const ck = this.host.sh.ctx.world.grid.coastKm;
    return ck[s.cell] >= 0 && ck[s.cell] <= 12;
  }

  /** The realm's ports (sorted by id); [] for land-locked realms. */
  private portsOf(p: PolityId): number[] {
    const b = this.host.sh.bridge;
    if (!b) return [];
    const out: number[] = [];
    for (const sid of b.settlementsOf(p)) {
      const s = b.settlement(sid);
      if (s && s.polityId === p && s.stage >= 1 && this.seaAccess(sid)) out.push(sid);
    }
    return out.sort((a, c) => a - c);
  }

  private nearestPort(ports: readonly number[], lon: number, lat: number): { sid: number; lon: number; lat: number; km: number } | null {
    const b = this.host.sh.bridge;
    let best: { sid: number; lon: number; lat: number; km: number } | null = null;
    for (const sid of ports) {
      const s = b?.settlement(sid);
      if (!s) continue;
      const km = kmBetween(lon, lat, s.lon, s.lat);
      if (!best || km < best.km) best = { sid, lon: s.lon, lat: s.lat, km };
    }
    return best;
  }

  /** True when the straight line between the two points crosses ≥ 3 consecutive sea cells (overseas). */
  private overseas(aLon: number, aLat: number, bLon: number, bLat: number): boolean {
    const land = this.host.sh.ctx.world.grid.land;
    const km = kmBetween(aLon, aLat, bLon, bLat);
    const n = Math.max(6, Math.min(40, Math.round(km / 25)));
    let run = 0;
    let dLon = bLon - aLon;
    if (dLon > 180) dLon -= 360;
    if (dLon < -180) dLon += 360;
    for (let i = 1; i < n; i++) {
      const t = i / n;
      const c = simCellOf(aLon + dLon * t, aLat + (bLat - aLat) * t);
      if (land[c] < 128) {
        if (++run >= 3) return true;
      } else run = 0;
    }
    return false;
  }

  /** A sea cell next to the coast near (lon, lat) and the land cell beside it: the landing. */
  private landing(lon: number, lat: number, maxR = 5, freeFor = 0): { sLon: number; sLat: number; tLon: number; tLat: number } | null {
    const grid = this.host.sh.ctx.world.grid;
    // freeFor: only land that is free or that realm's own (a closed border refuses the disembark).
    const owner = this.host.sh.ctx.field.owner;
    const c0 = simCellOf(lon, lat);
    const cx = c0 % SIM_W;
    const cy = (c0 - cx) / SIM_W;
    let best = -1;
    let bestLand = -1;
    let bestD = 1e9;
    for (let dy = -maxR; dy <= maxR; dy++)
      for (let dx = -maxR; dx <= maxR; dx++) {
        const y = cy + dy;
        if (y < 1 || y >= SIM_H - 1) continue;
        const c = y * SIM_W + ((cx + dx + SIM_W) % SIM_W);
        if (grid.land[c] >= 128 || grid.coastKm[c] > 10) continue;
        const d = dx * dx + dy * dy;
        if (d >= bestD) continue;
        // A land neighbour to step onto.
        let ln = -1;
        for (let k = 0; k < 4 && ln < 0; k++) {
          const nx = (cx + dx + (k === 0 ? 1 : k === 1 ? -1 : 0) + SIM_W) % SIM_W;
          const ny = y + (k === 2 ? 1 : k === 3 ? -1 : 0);
          const nc = ny * SIM_W + nx;
          if (grid.land[nc] >= 128 && grid.playable[nc] && (!freeFor || !owner[nc] || owner[nc] === freeFor)) ln = nc;
        }
        if (ln < 0) continue;
        bestD = d;
        best = c;
        bestLand = ln;
      }
    if (best < 0) return null;
    return { sLon: cellLon(best), sLat: cellLat(best), tLon: cellLon(bestLand), tLat: cellLat(bestLand) };
  }

  // ------------------------------------------------------------------------------------------------
  // Monthly thinking (sharded like the strategy)
  // ------------------------------------------------------------------------------------------------

  monthly(day: number, polities: readonly PolityInfo[]): void {
    const h = this.host;
    if (!h.warsEnabled) return;
    const fleets = this.fleetsToday(day);
    // Plans of dead fleets / realms are dropped (fixed order: ascending fleet id).
    let dirty = false;
    for (const id of [...this.plans.keys()].sort((a, b) => a - b)) {
      const pl = this.plans.get(id)!;
      if (!h.sh.isAlive(pl.polity) || !this.fleetIds.has(id)) {
        if (pl.colony === 2 && pl.army && h.sh.isAlive(pl.polity)) this.holdScout(pl.polity, pl.army, false, day);
        this.plans.delete(id);
        dirty = true;
      }
    }
    if (dirty) this.rebuildReserved();
    const m = monthOf(day);
    const pl = h.playerPolity;
    for (const p of polities) {
      if (p.id === pl || (p.id + 5) % 12 !== m || !h.sh.isAlive(p.id)) continue;
      if (POLITY_STAGE_INDEX[p.stage] < 1 || !p.capitalId) continue;
      const ports = this.portsOf(p.id);
      this.researchNeed(p.id, ports.length > 0, h.dip.warsOf(p.id) > 0, day);
      if (!ports.length) continue;
      navyAiStats.ports++;
      navyAiStats.thinks++;
      this.think(p, ports, fleets, day);
    }
  }

  /**
   * Audit 2026-12-05 (GDD §6h.1): research by need. A realm at war queues the next step toward Ferro, a
   * coastal one toward the Galé (validated `research` orders with queue: the first one whose
   * prerequisites are met goes next; known / locked ones are refused at no cost).
   */
  private researchNeed(p: PolityId, coastal: boolean, atWar: boolean, day: number): void {
    const chain = atWar ? WAR_CHAIN : coastal ? SEA_CHAIN : null;
    if (!chain) return;
    // Stateless stagger: each realm tries every ~6 months (a fully known chain is refused at every
    // step, so a monthly retry only churned refused orders; save/resume safe, no extra state).
    if ((Math.floor(day / 30) + p) % 6 !== 0) return;
    for (let i = 0; i < chain.length; i++) {
      const idea = chain[i];
      if (idea < 0 || !this.host.submit({ kind: "research", polityId: p, idea, queue: true } as Order, day).ok) continue;
      // Queueing the idea already in research clears the queue instead. A later step that needs it can
      // only be queued in that case (otherwise its prerequisite is neither known nor current), so try it:
      // the queue then holds the chain's next step, and nothing is overwritten when it was not current.
      for (let j = i + 1; j < chain.length; j++) {
        const nx = chain[j];
        if (nx >= 0 && IDEAS[nx].needs.includes(idea) && this.host.submit({ kind: "research", polityId: p, idea: nx, queue: true } as Order, day).ok) break;
      }
      return;
    }
  }

  private think(p: PolityInfo, ports: number[], fleets: readonly AiFleet[], day: number): void {
    const h = this.host;
    const eco = h.sh.ctx.war.economy(p.id);
    const atWar = h.dip.warsOf(p.id) > 0;
    const mine: AiFleet[] = [];
    let ships = 0;
    for (const f of fleets)
      if (f.polityId === p.id) {
        mine.push(f);
        ships += f.ships;
      }
    // ---- build ships by the navy budget ----
    const budget = this.port().navyBudget?.(p.id) ?? 0.6;
    const want = Math.round(SHIPS_BY_STAGE[POLITY_STAGE_INDEX[p.stage]] * Math.min(1, budget / 0.6) + (atWar ? 1 : 0));
    const np = this.port();
    const queued = np.pendingShips?.(p.id) ?? 0;
    if (budget >= 0.3 && ships + queued < want && queued < 2 && eco && eco.riqueza >= SHIP_RIQUEZA_FLOOR) {
      // The first port with an Estaleiro, else the capital if it is a port, else the first port.
      let at = 0;
      let hasYard = false;
      for (const sid of ports)
        if (np.hasShipyard?.(sid)) {
          at = sid;
          hasYard = true;
          break;
        }
      if (!at) at = ports.includes(p.capitalId) ? p.capitalId : ports[0];
      // Audit 2026-12-05: with a yard, every other ship is a warship at peace too (strikes need galés).
      const kinds = hasYard ? (atWar || ships % 2 === 1 ? WAR_SHIPS_YARD : PEACE_SHIPS_YARD) : WAR_SHIPS;
      for (const k of kinds) {
        if (np.canBuild && !np.canBuild(p.id, at, k)) continue;
        if (this.submit({ kind: "buildShip", polityId: p.id, settlementId: at, shipKind: k }, day)) break;
      }
    }
    // ---- fleets: repair / resupply / stock ----
    for (const f of mine) {
      if (this.plans.has(f.id)) continue;
      const home = this.nearestPort(ports, f.lon, f.lat);
      if (!home) continue;
      const docked = home.km <= DOCK_KM;
      if ((f.hull < REPAIR_HULL || f.supplyTier !== "green") && !docked && !f.moving) {
        if (this.submit({ kind: "moveFleet", polityId: p.id, fleetId: f.id, toLon: home.lon, toLat: home.lat }, day)) navyAiStats.repairs++;
        continue;
      }
      if (docked && f.stockMax > 0 && f.stock < f.stockMax * STOCK_SHARE && (atWar || mine.length > 1)) {
        const amount = Math.floor(f.stockMax * STOCK_SHARE - f.stock);
        if (amount > 0) this.submit({ kind: "fleetStock", polityId: p.id, fleetId: f.id, good: GOOD.grao, amount }, day);
      }
    }
    // ---- errands: an overseas strike in a real war, else a colony across the water ----
    const idle = mine.filter((f) => !this.plans.has(f.id) && !f.moving && f.hull >= REPAIR_HULL && f.supplyTier !== "red" && f.transport > 0);
    if (idle.length) {
      if (atWar) this.planStrike(p, ports, idle[0], day);
      else {
        this.planColony(p, ports, idle[0], day);
        if (!this.plans.has(idle[0].id)) this.planExplore(p, ports, idle[0], day);
      }
    }
    // ---- portShare with a neighbour (yearly roll; relations decide) ----
    const prng = h.sh.rngFor("aiPortShare", p.id, day);
    if (mine.length && prng.chance(PORT_SHARE_CHANCE)) {
      const borders = h.borders(day);
      const cands: PolityId[] = [];
      for (const q of h.sh.politiesToday(day)) {
        if (q.id === p.id || q.id === h.playerPolity || !q.capitalId || h.dip.atWar(p.id, q.id)) continue;
        if (borders.has(pairKey(p.id, q.id))) cands.push(q.id);
      }
      if (cands.length) {
        cands.sort((a, b) => a - b);
        // A seeded pick: a neighbour that already shares ports answers "busy" and the next roll tries another.
        const q = cands[Math.min(cands.length - 1, Math.floor(prng.next() * cands.length))];
        if (this.submit({ kind: "proposePact", polityId: p.id, targetId: q, treaty: "portShare" }, day)) navyAiStats.portShare++;
      }
    }
  }

  /** An idle host near home + an enemy town across the water within reach → gather. */
  private planStrike(p: PolityInfo, ports: number[], f: AiFleet, day: number): void {
    const h = this.host;
    const b = h.sh.bridge;
    if (!b) return;
    const enemies = h.dip.enemiesOf(p.id, true, []);
    if (!enemies.length) return;
    let host: AiArmy | null = null;
    for (const a of h.armiesToday(day)) {
      if (a.polityId !== p.id || a.kind !== "army" || this.reservedSet.has(a.id)) continue;
      if (a.flags & (ARMY_FLAG.inBattle | ARMY_FLAG.retreating | ARMY_FLAG.besieging | ARMY_FLAG.moving)) continue;
      if (a.men > f.transport * 1.6 || a.men < 300) continue;
      if (!host || a.men > host.men) host = a;
    }
    if (!host) return;
    const port = this.nearestPort(ports, host.lon, host.lat);
    if (!port || port.km > 400) return;
    // Enemy towns overseas within reach: the nearest one (weakest stage breaks ties).
    let tgt: { lon: number; lat: number; km: number } | null = null;
    let landReach = false;
    for (const e of enemies)
      for (const sid of b.settlementsOf(e)) {
        const s = b.settlement(sid);
        if (!s) continue;
        const km = kmBetween(port.lon, port.lat, s.lon, s.lat);
        if (km > SEA_REACH_KM) continue;
        if (!this.overseas(host.lon, host.lat, s.lon, s.lat)) {
          if (kmBetween(host.lon, host.lat, s.lon, s.lat) < km * 1.5) landReach = true;
          continue;
        }
        if (!tgt || km < tgt.km) tgt = { lon: s.lon, lat: s.lat, km };
      }
    // An enemy town reachable by land at a similar distance: the tactics march there instead.
    if (!tgt || landReach) return;
    const land = this.landing(tgt.lon, tgt.lat);
    if (!land) return;
    this.start({ fleet: f.id, polity: p.id, phase: "gather", army: host.id, pLon: port.lon, pLat: port.lat, ...land, colony: 0, since: day }, day);
  }

  /** At peace: an idle colono (or a new one from the port) shipped to a free coast across the water. */
  private planColony(p: PolityInfo, ports: number[], f: AiFleet, day: number): void {
    const h = this.host;
    if (POLITY_STAGE_INDEX[p.stage] < 2) return;
    const rng = h.sh.rngFor("aiSeaColony", p.id, day);
    if (!rng.chance(SEA_COLONY_CHANCE)) return;
    let col: AiArmy | null = null;
    for (const a of h.armiesToday(day))
      if (a.polityId === p.id && a.kind === "colonists" && !this.reservedSet.has(a.id) && !(a.flags & ARMY_FLAG.moving)) {
        col = a;
        break;
      }
    const port = this.nearestPort(ports, col ? col.lon : f.lon, col ? col.lat : f.lat);
    if (!port) return;
    if (!col) {
      // Train a colono at a port big enough (vila+, people to spare); it ships at a later think.
      const b0 = h.sh.bridge;
      for (const sid of ports) {
        const s = b0?.settlement(sid);
        if (s && s.stage >= 2 && s.pop >= 2500) {
          this.submit({ kind: "buildUnit", polityId: p.id, settlementId: sid, unitKind: "colono" }, day);
          break;
        }
      }
      return;
    }
    // A free, fertile coastal land cell 6–18 cells away across the water.
    const grid = h.sh.ctx.world.grid;
    const owner = h.sh.ctx.field.owner;
    const b = h.sh.bridge;
    const c0 = simCellOf(port.lon, port.lat);
    const cx = c0 % SIM_W;
    const cy = (c0 - cx) / SIM_W;
    let best = -1;
    let bestF = 0;
    for (let dy = -18; dy <= 18; dy += 2)
      for (let dx = -18; dx <= 18; dx += 2) {
        const r2 = dx * dx + dy * dy;
        if (r2 < 36 || r2 > 324) continue;
        const y = cy + dy;
        if (y < 1 || y >= SIM_H - 1) continue;
        const c = y * SIM_W + ((cx + dx + SIM_W) % SIM_W);
        if (!grid.playable[c] || grid.land[c] < 128 || owner[c] || grid.coastKm[c] > 25) continue;
        if (b?.settlementAt(c)) continue;
        const fe = grid.fertility[c];
        if (fe <= bestF) continue;
        // GDD §6f: 100 km from every town and off the resource nodes.
        if (b?.checkFound && !b.checkFound(p.id, cellLon(c), cellLat(c)).ok) continue;
        if (!this.overseas(port.lon, port.lat, cellLon(c), cellLat(c))) continue;
        bestF = fe;
        best = c;
      }
    if (best < 0) return;
    const land = this.landing(cellLon(best), cellLat(best), 3);
    if (!land) return;
    this.start({ fleet: f.id, polity: p.id, phase: "gather", army: col.id, pLon: port.lon, pLat: port.lat, ...land, colony: 1, since: day }, day);
  }

  /**
   * GDD §6h.1 "Exploração por mar": a coastal chiefdom, kingdom or empire at peace with an idle fleet ships an
   * explorador to the nearest unmet people (or unknown land) on another land mass (war engine
   * seaScoutTarget); an idle one near the port boards, else one is mustered there and boards later.
   * Ashore it explores there on its own and melts away when done. One per realm, SEA_SCOUT_MAX worldwide.
   */
  private planExplore(p: PolityInfo, ports: number[], f: AiFleet, day: number): void {
    const h = this.host;
    if (POLITY_STAGE_INDEX[p.stage] < 2) return;
    let all = 0;
    for (const pl of this.plans.values())
      if (pl.colony === 2) {
        if (pl.polity === p.id) return;
        all++;
      }
    if (all >= SEA_SCOUT_MAX) return;
    if (!h.sh.rngFor("aiSeaScout", p.id, day).chance(SEA_SCOUT_CHANCE)) return;
    const eng = this.engine();
    const port = this.nearestPort(ports, f.lon, f.lat);
    if (!eng?.seaScoutTarget || !port) return;
    // The unmet town first, else unknown land: ashore on free land near it (the explorer walks the rest;
    // sight ~180 km) on a course the fleet could sail (closed waters / open sea refuse it; "coastal" =
    // the strictest hull).
    const hk = eng.navy?.hooks;
    let t: { lon: number; lat: number; town: boolean } | null = null;
    let land: { sLon: number; sLat: number; tLon: number; tLat: number } | null = null;
    for (let k = 0; k < 2 && !land; k++) {
      t = eng.seaScoutTarget(p.id, port.lon, port.lat, day, k === 1);
      if (!t) continue;
      land = this.landing(t.lon, t.lat, 8, p.id);
      if (land && hk?.seaPath) {
        const r = hk.seaPath(p.id, "coastal", port.lon, port.lat, land.sLon, land.sLat);
        if (!r || typeof r === "string") land = null;
      }
    }
    if (!t || !land) return;
    const sc = this.idleScout(p.id, port.lon, port.lat, day);
    if (!sc && !this.submit({ kind: "buildUnit", polityId: p.id, settlementId: port.sid, unitKind: "explorador" }, day)) return;
    navyAiStats.seaScouts++;
    if (t.town) navyAiStats.seaScoutTown++;
    else navyAiStats.seaScoutLand++;
    const cent = Math.floor(day / 36500);
    navyAiStats.seaScoutByCentury[cent] = (navyAiStats.seaScoutByCentury[cent] ?? 0) + 1;
    this.start({ fleet: f.id, polity: p.id, phase: "gather", army: sc ? sc.id : 0, pLon: port.lon, pLat: port.lat, ...land, colony: 2, since: day }, day);
  }

  /** The war engine's sea-explorer helpers (optional). */
  private engine(): {
    seaScoutTarget?(pol: number, lon: number, lat: number, day: number, landOnly?: boolean): { lon: number; lat: number; town: boolean } | null;
    unitHooks?: { knows?(a: number, b: number): boolean };
    navy?: { hooks?: { seaPath?(polity: number, ship: string, lon0: number, lat0: number, lon1: number, lat1: number): unknown } };
  } | null {
    return ((this.host.sh.ctx.war as unknown as Row).engine ?? null) as ReturnType<NavyAi["engine"]>;
  }

  /**
   * An own explorador near (lon, lat) not on an errand (lowest id). One exploring there is taken too
   * (a fresh one mustered at the port with peoples left on its own land goes exploring at once).
   */
  private idleScout(p: PolityId, lon: number, lat: number, day: number): AiArmy | null {
    for (const a of this.host.armiesToday(day))
      if (a.polityId === p && a.kind === "scout" && !this.reservedSet.has(a.id) && !(a.flags & (ARMY_FLAG.inBattle | ARMY_FLAG.embarked)) && kmBetween(a.lon, a.lat, lon, lat) <= SEA_SCOUT_PICK_KM)
        return a;
    return null;
  }

  /** Held for the errand (the war engine keeps a delegated AI explorador from melting away), or let go. */
  private holdScout(p: PolityId, id: number, on: boolean, day: number): void {
    if (on) this.submit({ kind: "setExploring", polityId: p, armyId: id, on: false }, day);
    this.submit({ kind: "setDelegated", polityId: p, armyId: id, delegated: on }, day);
  }

  private start(plan: NavyPlan, day: number): void {
    if (plan.colony === 1) navyAiStats.colonies++;
    else if (!plan.colony) navyAiStats.strikes++;
    this.plans.set(plan.fleet, plan);
    this.plans = new Map([...this.plans].sort((a, b) => a[0] - b[0]));
    this.rebuildReserved();
    this.submit({ kind: "moveFleet", polityId: plan.polity, fleetId: plan.fleet, toLon: plan.pLon, toLat: plan.pLat }, day);
    if (!plan.army) return;
    if (plan.colony === 2) this.holdScout(plan.polity, plan.army, true, day);
    this.submit({ kind: "move", polityId: plan.polity, armyId: plan.army, toLon: plan.pLon, toLat: plan.pLat }, day);
  }

  // ------------------------------------------------------------------------------------------------
  // Errand steps (every 5 days per fleet)
  // ------------------------------------------------------------------------------------------------

  daily(day: number): void {
    if (!this.plans.size || !this.host.warsEnabled) return;
    let any = false;
    for (const pl of this.plans.values()) if (pl.fleet % 5 === day % 5) any = true;
    if (!any) return;
    const fleets = this.fleetsToday(day);
    const armies = this.host.armiesToday(day);
    let dirty = false;
    for (const id of [...this.plans.keys()]) {
      const pl = this.plans.get(id)!;
      if (pl.fleet % 5 !== day % 5) continue;
      const f = fleets.find((x) => x.id === pl.fleet);
      const a = pl.army ? (armies.find((x) => x.id === pl.army) ?? null) : null;
      if (!f || this.step(pl, f, a, day)) {
        // A sea explorer still held when the errand ends (fleet lost, or put ashore without landing
        // where it meant to) is let go, so it melts away or explores like any idle AI explorador.
        if (pl.colony === 2 && pl.army && a && this.host.sh.isAlive(pl.polity)) this.holdScout(pl.polity, pl.army, false, day);
        this.plans.delete(id);
        dirty = true;
      }
    }
    if (dirty) this.rebuildReserved();
  }

  /** One step of an errand; true = done (drop the plan). */
  private step(pl: NavyPlan, f: AiFleet, a: AiArmy | null, day: number): boolean {
    const P = pl.polity;
    const timeout = day - pl.since > PHASE_DAYS;
    const goHome = () => {
      // A sea explorer not yet aboard is let go (it melts away at home like any idle AI explorador).
      if (pl.colony === 2 && pl.army && (pl.phase === "gather" || pl.phase === "board")) this.holdScout(P, pl.army, false, day);
      pl.phase = "home";
      pl.since = day;
      pl.army = 0;
      this.submit({ kind: "moveFleet", polityId: P, fleetId: f.id, toLon: pl.pLon, toLat: pl.pLat }, day);
    };
    const sail = () => this.submit({ kind: "disembark", polityId: P, fleetId: f.id, toLon: pl.tLon, toLat: pl.tLat }, day);
    switch (pl.phase) {
      case "gather":
      case "board": {
        // A sea explorer still to muster at the port: take it on as soon as it stands there.
        if (pl.colony === 2 && !pl.army) {
          if (timeout) return (goHome(), false);
          const sc = this.idleScout(P, pl.pLon, pl.pLat, day);
          if (sc) {
            pl.army = sc.id;
            this.rebuildReserved();
            this.holdScout(P, sc.id, true, day);
            this.submit({ kind: "move", polityId: P, armyId: sc.id, toLon: pl.pLon, toLat: pl.pLat }, day);
          }
          return false;
        }
        // The land unit vanished (died / merged / disbanded) or the war ended for a strike: give up.
        if (!a || timeout || (!pl.colony && this.host.dip.warsOf(P) <= 0)) return (goHome(), false);
        const fk = kmBetween(f.lon, f.lat, pl.pLon, pl.pLat);
        const ak = kmBetween(a.lon, a.lat, f.lon, f.lat);
        // A sea explorer tries a little further out (the dispatcher's own reach decides; a cell is 30-39 km).
        if (!f.moving && ak <= EMBARK_KM + (pl.colony === 2 ? 12 : 0)) {
          // Alongside: top the stock up for a strike (food for the host on the far shore), then board.
          if (!pl.colony && f.stockMax > 0 && f.stock < f.stockMax * STOCK_SHARE)
            this.submit({ kind: "fleetStock", polityId: P, fleetId: f.id, good: GOOD.grao, amount: Math.floor(f.stockMax * STOCK_SHARE - f.stock) }, day);
          // A sea explorer once aboard sails on (the sail phase retries a refused course; it is gone from land).
          if (this.submit({ kind: "embark", polityId: P, armyId: a.id, fleetId: f.id }, day) && (sail() || pl.colony === 2)) {
            pl.phase = "sail";
            pl.since = day;
            return false;
          }
          pl.phase = "board";
          // A sea explorer out of reach steps to the water's edge below (else wait for the next step).
          if (pl.colony !== 2) return false;
        }
        if (f.moving) {
          // Fleet still sailing to the port: the land unit walks to the port town meanwhile.
          if (!(a.flags & ARMY_FLAG.moving) && kmBetween(a.lon, a.lat, pl.pLon, pl.pLat) > (pl.colony === 2 ? 60 : 8)) this.submit({ kind: "move", polityId: P, armyId: a.id, toLon: pl.pLon, toLat: pl.pLat }, day);
          return false;
        }
        // Anchored where its sea route ended: too far from the port means the route failed.
        if (fk > 150) return (goHome(), false);
        // The land unit walks to the shore beside the fleet (once per step, only when idle).
        if (!(a.flags & ARMY_FLAG.moving)) {
          const shore = this.landing(f.lon, f.lat, 2);
          let tLon = shore ? shore.tLon : pl.pLon;
          let tLat = shore ? shore.tLat : pl.pLat;
          // A sea explorer goes to the water's edge of that shore cell, toward the fleet (cell centres
          // are 30-39 km apart, the embark reach is ~30 km).
          if (pl.colony === 2 && shore) {
            let dLon = f.lon - tLon;
            if (dLon > 180) dLon -= 360;
            else if (dLon < -180) dLon += 360;
            const eLon = tLon + dLon * 0.45;
            const eLat = tLat + (f.lat - tLat) * 0.45;
            if (this.host.sh.ctx.world.grid.land[simCellOf(eLon, eLat)] >= 128) {
              tLon = eLon;
              tLat = eLat;
            }
          }
          if (kmBetween(a.lon, a.lat, tLon, tLat) > (pl.colony === 2 ? 3 : 8)) this.submit({ kind: "move", polityId: P, armyId: a.id, toLon: tLon, toLat: tLat }, day);
        }
        return false;
      }
      case "sail": {
        if (f.carried <= 0) {
          // Ashore: a colono founds its aldeia where it landed; a host is the tactics' again.
          if (pl.colony === 1) this.colonizeNear(P, pl.tLon, pl.tLat, day);
          else if (pl.colony === 2) this.exploreNear(P, pl.tLon, pl.tLat, day);
          goHome();
          return false;
        }
        if (timeout || f.hull < 0.25) {
          // Battered or lost at sea: put them ashore at the nearest coast, else back home.
          const near = this.landing(f.lon, f.lat, 2);
          if (!near || !this.submit({ kind: "disembark", polityId: P, fleetId: f.id, toLon: near.tLon, toLat: near.tLat }, day)) {
            pl.phase = "home";
            pl.since = day;
            this.submit({ kind: "moveFleet", polityId: P, fleetId: f.id, toLon: pl.pLon, toLat: pl.pLat }, day);
          }
          return false;
        }
        // A sea explorer whose course is refused (closed sea) is put back ashore at the port at once.
        if (!f.moving && !sail() && pl.colony === 2 && kmBetween(f.lon, f.lat, pl.pLon, pl.pLat) <= 150) {
          this.submit({ kind: "disembark", polityId: P, fleetId: f.id, toLon: pl.pLon, toLat: pl.pLat }, day);
          pl.phase = "home";
          pl.since = day;
        }
        return false;
      }
      case "land":
      case "home": {
        // Anchored (the route home ended as near the port as the sea allows) or out of time: done.
        if (!f.moving || kmBetween(f.lon, f.lat, pl.pLon, pl.pLat) <= DOCK_KM || timeout) {
          // Back with men still aboard (a turned-back strike): put them ashore.
          if (f.carried > 0) this.submit({ kind: "disembark", polityId: P, fleetId: f.id, toLon: pl.pLon, toLat: pl.pLat }, day);
          return true;
        }
        return false;
      }
    }
    return true;
  }

  /** The realm's colonists that just landed near (lon, lat) found their aldeia. */
  private colonizeNear(p: PolityId, lon: number, lat: number, day: number): void {
    for (const a of this.host.armiesToday(day))
      if (a.polityId === p && a.kind === "colonists" && kmBetween(a.lon, a.lat, lon, lat) <= 60) {
        this.submit({ kind: "colonize", polityId: p, armyId: a.id }, day);
        return;
      }
  }

  /** The realm's explorador just put ashore near (lon, lat) explores on its own from there. */
  private exploreNear(p: PolityId, lon: number, lat: number, day: number): void {
    for (const a of this.host.armiesToday(day))
      if (a.polityId === p && a.kind === "scout" && !(a.flags & ARMY_FLAG.exploring) && kmBetween(a.lon, a.lat, lon, lat) <= 60) {
        if (!this.submit({ kind: "setExploring", polityId: p, armyId: a.id, on: true }, day)) return;
        navyAiStats.seaScoutAshore++;
        // Harness only (never read by the sim): what the realm knew at the landing.
        const knows = this.engine()?.unitHooks?.knows;
        let met0 = 0;
        if (knows) for (const q of this.host.sh.politiesToday(day)) if (q.id !== p && knows(p, q.id)) met0++;
        const m = this.host.sh.ctx.world.fog?.landMap?.(p);
        let blocks0 = 0;
        if (m) for (let i = 0; i < m.length; i++) for (let v = m[i]; v; v &= v - 1) blocks0++;
        navyAiStats.seaScoutLog.push({ pol: p, day, met0, blocks0 });
        return;
      }
  }

  // ------------------------------------------------------------------------------------------------
  // Overseas war targets (keeps wars frequent on coasts and islands)
  // ------------------------------------------------------------------------------------------------

  /** `a` has a fleet and `b`'s capital lies across the water within reach of `a`'s nearest port. */
  seaReach(a: PolityId, b: PolityId, day: number): boolean {
    const sh = this.host.sh;
    let fleet = false;
    for (const f of this.fleetsToday(day))
      if (f.polityId === a && f.transport > 0) {
        fleet = true;
        break;
      }
    if (!fleet) return false;
    const qa = sh.polity(a, day);
    const qb = sh.polity(b, day);
    if (!qa || !qb || !qa.capitalId || !qb.capitalId) return false;
    const km = kmBetween(qa.capitalLon, qa.capitalLat, qb.capitalLon, qb.capitalLat);
    return km <= SEA_REACH_KM * 0.8 && this.overseas(qa.capitalLon, qa.capitalLat, qb.capitalLon, qb.capitalLat);
  }

  checksum(h: number): number {
    for (const p of this.plans.values()) {
      h = fnvWord(h, p.fleet);
      h = fnvWord(h, p.army);
      h = fnvWord(h, ["gather", "board", "sail", "land", "home"].indexOf(p.phase));
      h = fnvWord(h, p.since);
    }
    return h;
  }

  saveState(): NavyState {
    return { plans: [...this.plans.values()] };
  }
  loadState(s: NavyState | undefined): void {
    this.plans = new Map((s?.plans ?? []).map((p) => [p.fleet, p] as [number, NavyPlan]));
    this.rebuildReserved();
    this.fleetsDay = -1;
  }
}
