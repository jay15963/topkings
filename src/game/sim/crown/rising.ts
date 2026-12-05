/**
 * GDD §6f "Levante" (crown side): the society raises a rebel realm when a town stays critical long
 * enough (society/engine.ts risingsMonth); here the crown starts its Guerra de Independência at once
 * (no Autoridade, truces ignored), musters the rebel host from the risen towns' people, and ends the
 * rising: crushed when the rebels have no host left and every rebel town is occupied or besieged by
 * the crown (or a far war's monthly roll), won when the peace is signed otherwise or the crown gives up
 * after RISING_MAX_DAYS. The AI also sends an idle host to garrison its most restless town.
 *
 * Deterministic: queue / war list order, sim state only; the state lives in the society (RisingRec)
 * and on the WarRec (`rising`), both saved.
 */
import { ARMY_FLAG, MIN_ARMY_MEN, type Order, type PolityId } from "../types";
import { minHostMen } from "../war/units";
import type { WarBridge } from "../society/bridge";
import type { AiArmy } from "../ai/host";
import { kmBetween } from "../society/dmath";
import { REVOLT_CRIT } from "../society/tuning";
import type { CrownShared } from "./shared";
import type { Diplomacy, PeaceCause, WarRec } from "./diplomacy";

/** The crown gives up a war of independence after this long (the risen towns stay free). */
export const RISING_MAX_DAYS = 5 * 365;
/** Rebels with no host left are crushed once every rebel town is held or besieged by the crown (after this many days). */
export const RISING_CRUSH_MIN_DAYS = 30;
/**
 * AI garrison (GDD §6h.1, 2026-12-05): a host goes to a town this restless (critical months) within this
 * many km, checked monthly (was 12 months, quarterly: most critical towns stood bare).
 */
const GARRISON_MIN_MONTHS = 6;
const GARRISON_MAX_KM = 900;
/** A host this close to a town is its garrison (war engine GARRISON_KM). */
const GARRISON_AT_KM = 22;
/** Milícia (GDD §6h.1): a host-less realm at real war arms this share of a threatened town, up to MILITIA_MAX men. */
const MILITIA_SHARE = 0.2;
const MILITIA_MAX = 5000;
/** Smallest militia (a tribal host counts from 40 men; the audit counts hosts from 100). */
const MILITIA_MIN = 100;
/** An enemy host this close to a town threatens it (km). */
const MILITIA_KM = 60;

interface RisingWar {
  spawnRebelHost?(polity: number, sid: number, men: number, day: number, floor?: number, drawn?: number): number;
  hostCount?(polity: number): number;
  besieger?(sid: number): number;
  occupation: Uint16Array;
}

export class Risings {
  readonly sh: CrownShared;
  readonly dip: Diplomacy;
  /** realms.declare (rebels: no Autoridade, truces ignored). */
  declare: ((att: PolityId, def: PolityId, day: number, rebel: boolean) => WarRec | null) | null = null;
  /** AI order path (unlogged). */
  submit: ((order: Order, day: number) => void) | null = null;
  readonly stats = { risings: 0, crushed: 0, won: 0, hosts: 0, militia: 0 };

  constructor(sh: CrownShared, dip: Diplomacy) {
    this.sh = sh;
    this.dip = dip;
  }

  private get b(): WarBridge | null {
    const b = this.sh.bridge as WarBridge | null;
    return b && typeof b.drainRisings === "function" ? b : null;
  }
  private get war(): RisingWar {
    return this.sh.ctx.war as unknown as RisingWar;
  }

  /** Monthly, after dip.monthly: new risings → wars; the end of the running ones. */
  monthly(day: number, player: PolityId): void {
    const b = this.b;
    if (!b) return;
    for (const id of b.drainRisings()) this.start(id, day);
    for (const w of this.dip.wars.slice()) {
      const r = w.rising;
      if (!r || this.dip.war(w.id) !== w) continue;
      if (!this.sh.isAlive(r.rebel) || !this.sh.isAlive(r.parent)) continue; // dip.monthly ends it ("extinct")
      const age = day - w.startDay;
      if (w.mode === "abstract") {
        if (b.risingRoll(r.id, day)) {
          this.dip.end(w, "conquest", [r.parent], day, player, false);
          continue;
        }
      } else if (age >= RISING_CRUSH_MIN_DAYS && this.beaten(r.rebel, w)) {
        this.dip.end(w, "capitulation", w.defenders.includes(r.parent) ? w.defenders.slice() : [r.parent], day, player, false);
        continue;
      }
      if (age >= RISING_MAX_DAYS) this.dip.end(w, "exhausted", [], day, player, false);
    }
  }

  private start(id: number, day: number): void {
    const b = this.b!;
    const r = b.rising(id);
    if (!r) return;
    this.stats.risings++;
    const w = this.sh.isAlive(r.rebel) && this.sh.isAlive(r.parent) && this.declare ? this.declare(r.rebel, r.parent, day, true) : null;
    if (!w) {
      // No war possible (world war cap, a realm gone): the risen towns are simply free.
      b.risingResolve(id, "won", day);
      this.stats.won++;
      return;
    }
    w.name = `Guerra de Independência de ${this.sh.shortName(r.rebel, day)}`;
    w.rising = { id, rebel: r.rebel, parent: r.parent };
    b.risingAtWar(id, w.id);
    if (w.mode !== "real" || !this.war.spawnRebelHost) return;
    // The people take up arms: drawn from every risen town, mustered at the town that rose first.
    let men = 0;
    for (let i = 0; i < r.draws.length; i += 2) {
      const st = b.settlement(r.draws[i]);
      if (!st || st.polityId !== r.rebel) continue;
      const n = Math.min(r.draws[i + 1], st.pop * 0.3);
      if (n <= 0) continue;
      b.addPop(r.draws[i], -n);
      men += n;
    }
    if (men <= 0) return;
    if (this.war.spawnRebelHost(r.rebel, r.origin, men, day)) this.stats.hosts++;
  }

  /** No rebel host left and every rebel town occupied or besieged by the crown's side. */
  private beaten(rebel: PolityId, w: WarRec): boolean {
    const b = this.b!;
    const war = this.war;
    if (!war.hostCount || war.hostCount(rebel) > 0) return false;
    const ids = b.settlementsOf(rebel);
    if (!ids.length) return true;
    const crown = w.attackers.includes(rebel) ? w.defenders : w.attackers;
    for (const sid of ids) {
      const s = b.settlement(sid);
      if (!s) continue;
      const o = war.occupation[s.cell];
      if (o && crown.includes(o)) continue;
      const by = war.besieger ? war.besieger(sid) : 0;
      if (by && crown.includes(by)) continue;
      return false;
    }
    return true;
  }

  /**
   * GDD §6h.1 "Milícia" (2026-12-05): monthly, an AI realm in a real war with no host at all whose town
   * is besieged by an enemy, or has an enemy host within MILITIA_KM, calls its people to arms there
   * (MILITIA_SHARE of the town, up to MILITIA_MAX, drawn from its people; none below the realm's smallest host, nor MILITIA_MIN).
   * Tribes and small realms were overrun without a single battle. The player's realm is never driven.
   */
  militia(day: number, armies: readonly AiArmy[], skip: PolityId): void {
    const b = this.b;
    const war = this.war;
    if (!b || !war.spawnRebelHost || !war.hostCount) return;
    for (const w of this.dip.wars) {
      if (w.mode !== "real") continue;
      for (const [mine, foes] of [[w.attackers, w.defenders], [w.defenders, w.attackers]] as const)
        for (const p of mine) {
          if (p === skip || !this.sh.isAlive(p) || war.hostCount(p) > 0) continue;
          // Never below the realm's smallest host (sweepIdle melts a smaller one at home).
          const floor = Math.max(MILITIA_MIN, minHostMen(b.stageOf(p), MIN_ARMY_MEN));
          let best = 0;
          let bestPop = 0;
          for (const sid of b.settlementsOf(p)) {
            const s = b.settlement(sid);
            if (!s || s.polityId !== p || s.pop * MILITIA_SHARE < floor || s.pop <= bestPop) continue;
            const by = war.besieger ? war.besieger(sid) : 0;
            let threat = by !== 0 && foes.includes(by);
            for (let i = 0; !threat && i < armies.length; i++) {
              const a = armies[i];
              threat = a.kind === "army" && foes.includes(a.polityId) && kmBetween(a.lon, a.lat, s.lon, s.lat) <= MILITIA_KM;
            }
            if (threat) {
              best = sid;
              bestPop = s.pop;
            }
          }
          if (!best) continue;
          const men = Math.min(MILITIA_MAX, Math.floor(bestPop * MILITIA_SHARE));
          // The engine itself (the war API wrapper keeps the rebels' MIN_ARMY_MEN floor): a tribe's militia is small.
          const eng = (war as unknown as { engine?: RisingWar }).engine;
          if (!(eng?.spawnRebelHost ?? war.spawnRebelHost).call(eng ?? war, p, best, men, day, floor, men)) continue;
          b.addPop(best, -men);
          this.stats.militia++;
        }
    }
  }

  /** dip.onWarEnded: the crown won → crushed (towns back, calm); otherwise the rising stands. */
  ended(w: WarRec, cause: PeaceCause): void {
    const r = w.rising;
    const b = this.b;
    if (!r || !b) return;
    const won = w.won ?? [];
    const crushed = (cause === "cede" || cause === "capitulation" || cause === "conquest" || cause === "extinct") && won.includes(r.parent) && this.sh.isAlive(r.parent);
    b.risingResolve(r.id, crushed ? "crushed" : "won", w.endDay ?? w.startDay);
    if (crushed) this.stats.crushed++;
    else this.stats.won++;
    this.sh.dirtyPolities();
  }
  /**
   * AI garrison (GDD §6f "a IA usa as mesmas ferramentas"; §6h.1): an AI realm out of real wars sends
   * one idle host to its most restless town without a garrison, checked monthly. A host already there
   * or marching there counts; a host guarding another critical town is not taken from it.
   */
  aiGarrison(day: number, month: number, armies: readonly AiArmy[], skip: PolityId): void {
    void month;
    this.militia(day, armies, skip);
    const b = this.b;
    if (!b || !this.submit || !armies.length) return;
    const pols = b.polityList();
    const busy = ARMY_FLAG.moving | ARMY_FLAG.inBattle | ARMY_FLAG.besieging | ARMY_FLAG.embarked | ARMY_FLAG.retreating;
    for (const p of pols) {
      if (p.died || p.id === skip || !p.capital || this.dip.warsOf(p.id) > 0 && this.inRealWar(p.id)) continue;
      let town: { id: number; lon: number; lat: number; loyalty: number; lowMonths: number } | null = null;
      for (const s of p.settlements) {
        if (!s.alive || s.mobile || s === p.capital || s.lowMonths < GARRISON_MIN_MONTHS || 100 - s.loyalty < REVOLT_CRIT) continue;
        if (!town || s.lowMonths > town.lowMonths) town = s;
      }
      if (!town) continue;
      let best: AiArmy | null = null;
      let bk = GARRISON_MAX_KM;
      for (const a of armies) {
        if (a.polityId !== p.id || a.kind !== "army") continue;
        // Already there, or on the way.
        if (kmBetween(a.lon, a.lat, town.lon, town.lat) < GARRISON_AT_KM || (a.flags & ARMY_FLAG.moving && Number.isFinite(a.destLon) && kmBetween(a.destLon, a.destLat, town.lon, town.lat) < GARRISON_AT_KM)) {
          best = null;
          break;
        }
        if ((a.flags & busy) !== 0) continue;
        const km = kmBetween(a.lon, a.lat, town.lon, town.lat);
        if (km < bk && !this.guarding(p.settlements, a, town)) {
          bk = km;
          best = a;
        }
      }
      if (best) this.submit({ kind: "move", polityId: p.id, armyId: best.id, toLon: town.lon, toLat: town.lat }, day);
    }
  }

  /** A host stands at another critical town of its realm (its garrison: leave it there). */
  private guarding(towns: readonly { alive: boolean; mobile: boolean; lon: number; lat: number; loyalty: number; lowMonths: number }[], a: AiArmy, except: object): boolean {
    for (const s of towns)
      if (s !== except && s.alive && !s.mobile && 100 - s.loyalty >= REVOLT_CRIT && s.lowMonths >= 1 && kmBetween(a.lon, a.lat, s.lon, s.lat) < GARRISON_AT_KM) return true;
    return false;
  }

  private inRealWar(p: PolityId): boolean {
    for (const w of this.dip.wars) if (w.mode === "real" && (w.attackers.includes(p) || w.defenders.includes(p))) return true;
    return false;
  }
}
