/**
 * War AI tactics (docs/M2-SPEC.md §6): every AI army of a REAL war thinks every 5 days (sharded by
 * `armyId % 5`), at once when idle; re-plans at most every AI_REPLAN_MIN_DAYS. Priorities: defend own
 * land → attack a weaker field army → siege the nearest walled settlement (capital first) → occupy
 * unwalled ones → march on the enemy capital. Battle decisions in act 2 (§2.6): commit reserves when
 * morale lags the enemy's by > 0.1; retreat when morale < 0.35 and power < 0.7× the enemy's.
 * Owned by sim-crown. Same Order objects as the player; no state is mutated here.
 */
import { minHostMen } from "../war/units";
import {
  AI_REPLAN_MIN_DAYS,
  ARMY_FLAG,
  MIN_ARMY_MEN,
  marchKmPerDay,
  simCellOf,
  type BattleInfo,
  type BattleSide,
  type Order,
  type PolityId,
  type StateReader,
  type StateWriter,
} from "../types";
import { kmBetween } from "../society/dmath";
import { fnvWord } from "../world/math";
import { readJson, writeJson } from "../save/codec";
import { yearASOf } from "../crown/shared";
import type { AiArmy, AiHost } from "./host";
import type { NavyAi } from "./navy";

const DEFEND_DAYS = 20;
/**
 * Seek battle (M2a-1 leftover "battles too rare"): a host marches on an enemy field host within this
 * many days when its power is ≥ ATTACK_RATIO × the enemy's (was 15 d / 1.3×: hosts walked past each
 * other to besiege towns and the world saw ~5 battles per 1000 years).
 */
const ATTACK_DAYS = 60;
const ATTACK_RATIO = 0.6;
/** Intercept an invader of own land at this share of its power (home ground, Defender bonus). */
const INTERCEPT_RATIO = 0.6;
/** Assault a siege when the walls are down or the garrison has fallen below this share (§6). */
const ASSAULT_GARRISON = 0.3;
const SIEGE_DAYS = 40;
/** Close enough to start a siege (km). */
const AT_KM = 12;
/** A host below this share of its raised strength, or this morale, regroups at home (no new battles). */
const WEAK_SHARE = 0.35;
const WEAK_MORALE = 0.35;
/**
 * A bled host (below WEAK_SHARE) that has rested back to this morale takes the field again (it stood in
 * Defender at home for good: dead men never come back to a host, so its share never recovered).
 */
const RALLY_MORALE = 0.7;
/** A marching host keeps its route while its end lies within this many km, or this share of the way, of the new target. */
const KEEP_KM = 25;
const KEEP_SHARE = 0.25;

const power = (a: AiArmy) => a.men * a.quality * a.morale;

export class Tactics {
  readonly host: AiHost;
  /** M5 Passada B: hosts on a naval errand (and fleets listed among the hosts) are the navy AI's. */
  navy: NavyAi | null = null;
  /** Last day an order was issued to each army (re-plan throttle), by army id. */
  lastOrder = new Map<number, number>();
  /** Battles (id) and sides already decided this act: id*2 + side. */
  decided = new Set<number>();
  /**
   * The same memory for units the headless BOT drives (the player's, not delegated). Never folded
   * into the checksum: a replay of the bot's order log (bot off) has no such memory and must match.
   */
  botLastOrder = new Map<number, number>();
  botDecided = new Set<number>();
  private enemies: number[] = [];

  constructor(host: AiHost) {
    this.host = host;
  }

  /** Who drives this army: "ai" path, "bot" path, or nobody (the human). */
  private controller(a: AiArmy): "ai" | "aiPlayer" | "bot" | null {
    const h = this.host;
    if (a.polityId !== h.playerPolity) return "ai";
    if (a.flags & ARMY_FLAG.delegated) return "aiPlayer";
    if (h.bot) return "bot";
    // "Delegar o reino": every host of the player's realm follows the AI.
    return h.realmDelegated ? "aiPlayer" : null;
  }

  private send(ctl: "ai" | "aiPlayer" | "bot", order: Order, day: number): boolean {
    if (ctl === "bot") {
      this.host.submitBot(order);
      return true;
    }
    return this.host.submit(order, day, ctl === "aiPlayer").ok;
  }

  daily(day: number): void {
    const h = this.host;
    if (!h.warsEnabled || !h.dip.anyReal) return;
    const armies = h.armiesToday(day);
    if (!armies.length) return;
    let anyBattle = false;
    for (const a of armies) if (a.flags & ARMY_FLAG.inBattle) anyBattle = true;
    if (anyBattle) this.battles(day, armies);
    const speed = marchKmPerDay(yearASOf(day));
    for (const a of armies) {
      if (a.kind !== "army") continue;
      if (a.flags & (ARMY_FLAG.inBattle | ARMY_FLAG.retreating)) continue;
      if (this.navy?.reserved(a.id)) continue;
      const ctl = this.controller(a);
      if (!ctl) continue;
      const memo = ctl === "bot" ? this.botLastOrder : this.lastOrder;
      const last = memo.get(a.id) ?? -1e9;
      if (day - last < AI_REPLAN_MIN_DAYS) continue;
      const idle = !(a.flags & ARMY_FLAG.moving) && !(a.flags & ARMY_FLAG.besieging);
      if (a.id % 5 !== day % 5 && !idle) continue;
      const enemies = h.dip.enemiesOf(a.polityId, true, this.enemies);
      if (!enemies.length) continue;
      if (this.decide(a, enemies, armies, speed, day, ctl)) memo.set(a.id, day);
    }
  }

  private decide(a: AiArmy, enemies: readonly PolityId[], armies: readonly AiArmy[], speed: number, day: number, ctl: "ai" | "aiPlayer" | "bot"): boolean {
    const h = this.host;
    const owner = h.sh.ctx.field.owner;
    const me = a.polityId;
    const myPow = power(a);
    // GDD §6h.1: never aim where the move would be refused (closed border, warded site) — pick another
    // target instead of standing; never aim at a town already held by its own side (siege "invalid").
    const eng = (h.sh.ctx.war as unknown as { engine?: { aiMayMove?(p: number, lon: number, lat: number, day: number): boolean; aiSameLand?(aLon: number, aLat: number, bLon: number, bLat: number): boolean } }).engine;
    // Never aim across the water either (no land path: the move was refused as "unreachable" and the
    // host stood re-planning it every few days); overseas targets are the navy AI's expeditions.
    const mayGo = (lon: number, lat: number) => (!eng?.aiSameLand || eng.aiSameLand(a.lon, a.lat, lon, lat)) && (!eng?.aiMayMove || eng.aiMayMove(me, lon, lat, day));
    const occ = h.sh.ctx.war.occupation;
    const held = (cell: number) => occ[cell] !== 0 && !enemies.includes(occ[cell]);
    // (0) a broken host (routed remnant, bled white, morale gone) does not seek battle: it goes home to
    // the nearest own settlement, disbands there if it is a remnant, else holds in Defender.
    if ((a.men < minHostMen(h.sh.bridge?.stageOf(me), MIN_ARMY_MEN) && a.men < 0.9 * a.menMax) || (a.men < WEAK_SHARE * a.menMax && a.morale < RALLY_MORALE) || a.morale < WEAK_MORALE) return this.regroup(a, day, ctl);
    // (1) defend own land.
    let threat: AiArmy | null = null;
    let threatKm = Infinity;
    let prey: AiArmy | null = null;
    let preyKm = Infinity;
    for (const o of armies) {
      if (o.kind !== "army" || !enemies.includes(o.polityId)) continue;
      const km = kmBetween(a.lon, a.lat, o.lon, o.lat);
      if (owner[simCellOf(o.lon, o.lat)] === me && km <= DEFEND_DAYS * speed && km < threatKm) {
        threat = o;
        threatKm = km;
      }
      if ((o.flags & ARMY_FLAG.retreating) !== 0) continue;
      if (km <= ATTACK_DAYS * speed && myPow >= ATTACK_RATIO * power(o) && km < preyKm && mayGo(o.lon, o.lat)) {
        prey = o;
        preyKm = km;
      }
    }
    if (threat) {
      if (myPow >= INTERCEPT_RATIO * power(threat)) return this.moveTo(a, threat.lon, threat.lat, day, ctl);
      const b = h.sh.bridge;
      const cap = b ? b.capitalOf(me) : 0;
      const cs = cap && b ? b.settlement(cap) : null;
      if (cs && kmBetween(a.lon, a.lat, cs.lon, cs.lat) > AT_KM) return this.moveTo(a, cs.lon, cs.lat, day, ctl);
      if (a.posture !== "defender") return this.send(ctl, { kind: "setPosture", polityId: me, armyId: a.id, posture: "defender" }, day);
      return false;
    }
    // (2) attack a weaker field army.
    if (prey) return this.moveTo(a, prey.lon, prey.lat, day, ctl);
    // (3) siege the nearest walled settlement (capital first), (4) else occupy an unwalled one.
    const b = h.sh.bridge;
    if (!b) return false;
    // Already besieging: assault when the walls are breached or the garrison is spent (§6), else hold.
    if (a.flags & ARMY_FLAG.besieging) {
      for (const sg of h.sh.ctx.war.sieges()) {
        if (!sg.armyIds.includes(a.id) || sg.besiegerPolity !== me) continue;
        if (sg.wallHp <= 0 || sg.garrison < ASSAULT_GARRISON * Math.max(1, sg.garrisonMax))
          return this.send(ctl, { kind: "assault", polityId: me, siegeId: sg.id }, day);
        return false;
      }
    }
    let tgt = 0;
    let tgtKm = Infinity;
    let tgtLon = 0;
    let tgtLat = 0;
    for (const e of enemies) {
      const cap = b.capitalOf(e);
      for (const sid of b.settlementsOf(e)) {
        const s = b.settlement(sid);
        if (!s || held(s.cell)) continue;
        const km = kmBetween(a.lon, a.lat, s.lon, s.lat);
        const isWalled = s.stage >= 2;
        // Capital first: it counts as 40 % nearer.
        const eff = sid === cap ? km * 0.6 : km;
        if (isWalled && km > SIEGE_DAYS * speed) continue;
        if (eff < tgtKm && mayGo(s.lon, s.lat)) {
          tgt = sid;
          tgtKm = eff;
          tgtLon = s.lon;
          tgtLat = s.lat;
        }
      }
    }
    if (!tgt) {
      // (5) nothing in reach: march on the nearest enemy capital not yet held (hosts must meet: no idle
      // fronts), else on the nearest enemy host anywhere, else on any enemy town still free.
      for (const e of enemies) {
        const cap = b.capitalOf(e);
        const s = cap ? b.settlement(cap) : null;
        if (!s || held(s.cell) || !mayGo(s.lon, s.lat)) continue;
        const km = kmBetween(a.lon, a.lat, s.lon, s.lat);
        if (km < tgtKm) {
          tgt = cap;
          tgtKm = km;
          tgtLon = s.lon;
          tgtLat = s.lat;
        }
      }
      if (!tgt) {
        let foe: AiArmy | null = null;
        let foeKm = Infinity;
        for (const o of armies) {
          if (o.kind !== "army" || !enemies.includes(o.polityId) || (o.flags & ARMY_FLAG.embarked) !== 0) continue;
          const km = kmBetween(a.lon, a.lat, o.lon, o.lat);
          if (km < foeKm && mayGo(o.lon, o.lat)) {
            foe = o;
            foeKm = km;
          }
        }
        if (foe) return this.moveTo(a, foe.lon, foe.lat, day, ctl);
        for (const e of enemies)
          for (const sid of b.settlementsOf(e)) {
            const s = b.settlement(sid);
            if (!s || held(s.cell) || !mayGo(s.lon, s.lat)) continue;
            const km = kmBetween(a.lon, a.lat, s.lon, s.lat);
            if (km < tgtKm) {
              tgt = sid;
              tgtKm = km;
              tgtLon = s.lon;
              tgtLat = s.lat;
            }
          }
      }
      if (!tgt) return false;
    }
    // At the town: invest it, walled or not (an unwalled town falls if nobody defends it). The engine's
    // auto-investment only runs while a hostile host is in the field, so a host stood beside the open
    // town of a realm with no host left.
    if (kmBetween(a.lon, a.lat, tgtLon, tgtLat) <= AT_KM && !(a.flags & ARMY_FLAG.besieging)) {
      if (this.send(ctl, { kind: "siege", polityId: me, armyId: a.id, settlementId: tgt }, day)) return true;
    }
    return this.moveTo(a, tgtLon, tgtLat, day, ctl);
  }

  /** Home to the nearest own settlement; disband a remnant there, else hold in Defender. */
  private regroup(a: AiArmy, day: number, ctl: "ai" | "aiPlayer" | "bot"): boolean {
    const h = this.host;
    const b = h.sh.bridge;
    if (!b) return false;
    const me = a.polityId;
    let best = 0;
    let bestKm = Infinity;
    let lon = 0;
    let lat = 0;
    for (const sid of b.settlementsOf(me)) {
      const s = b.settlement(sid);
      if (!s) continue;
      const km = kmBetween(a.lon, a.lat, s.lon, s.lat);
      if (km < bestKm || (km === bestKm && sid < best)) {
        best = sid;
        bestKm = km;
        lon = s.lon;
        lat = s.lat;
      }
    }
    if (!best) return false;
    if (bestKm > AT_KM) return this.moveTo(a, lon, lat, day, ctl);
    if (a.men < minHostMen(h.sh.bridge?.stageOf(me), MIN_ARMY_MEN) && a.men < 0.9 * a.menMax && h.sh.ctx.field.owner[simCellOf(a.lon, a.lat)] === me)
      return this.send(ctl, { kind: "disband", polityId: me, armyId: a.id }, day);
    if (a.posture !== "defender") return this.send(ctl, { kind: "setPosture", polityId: me, armyId: a.id, posture: "defender" }, day);
    return false;
  }

  private moveTo(a: AiArmy, lon: number, lat: number, day: number, ctl: "ai" | "aiPlayer" | "bot"): boolean {
    // Already heading there (same destination cell): nothing to do.
    if (a.etaDays >= 0 && Number.isFinite(a.destLon) && simCellOf(a.destLon, a.destLat) === simCellOf(lon, lat)) return false;
    // Chasing a moving host: keep the march while its end is still near the target (a new order
    // re-queues the route plan at the back of the queue and the host stands until it is planned).
    if (a.etaDays >= 0 && Number.isFinite(a.destLon) && kmBetween(a.destLon, a.destLat, lon, lat) <= Math.max(KEEP_KM, KEEP_SHARE * kmBetween(a.lon, a.lat, lon, lat))) return false;
    if (a.posture !== "marcha") this.send(ctl, { kind: "setPosture", polityId: a.polityId, armyId: a.id, posture: "marcha" }, day);
    return this.send(ctl, { kind: "move", polityId: a.polityId, armyId: a.id, toLon: lon, toLat: lat }, day);
  }

  /** Battle decisions of AI-driven sides (act 2 only). */
  private battles(day: number, armies: readonly AiArmy[]): void {
    const h = this.host;
    const list = h.battles();
    for (const b of list) {
      if (b.state !== "fighting" || b.act !== 2) continue;
      this.side(b, b.attacker, b.defender, 0, day, armies);
      this.side(b, b.defender, b.attacker, 1, day, armies);
    }
  }

  private side(b: BattleInfo, s: BattleSide, o: BattleSide, k: number, day: number, armies: readonly AiArmy[]): void {
    const key = b.id * 2 + k;
    const pol = s.polityIds[0];
    if (!pol) return;
    // The side is AI-driven when its first army is (player armies need the delegated flag or the bot).
    const lead = armies.find((a) => a.id === s.armyIds[0]);
    const ctl = lead ? this.controller(lead) : pol === this.host.playerPolity ? null : "ai";
    if (!ctl) return;
    const decided = ctl === "bot" ? this.botDecided : this.decided;
    if (decided.has(key)) return;
    const myPow = s.men * s.morale;
    const thPow = o.men * o.morale;
    if (!s.retreating && s.morale < 0.35 && myPow < 0.7 * thPow) {
      decided.add(key);
      this.send(ctl, { kind: "retreat", polityId: pol, battleId: b.id }, day);
      return;
    }
    if (!s.committed && s.reserves > 0 && s.morale < o.morale - 0.1) {
      decided.add(key);
      this.send(ctl, { kind: "commitReserves", polityId: pol, battleId: b.id }, day);
    }
  }

  /** Drop memory of units/battles that no longer exist (monthly; sorted → fixed order). */
  prune(day: number): void {
    const live = new Set<number>();
    for (const a of this.host.armiesToday(day)) live.add(a.id);
    for (const memo of [this.lastOrder, this.botLastOrder])
      for (const id of [...memo.keys()].sort((x, y) => x - y)) if (!live.has(id)) memo.delete(id);
    if (this.decided.size || this.botDecided.size) {
      const fighting = new Set<number>();
      for (const b of this.host.battles()) if (b.state === "fighting") fighting.add(b.id);
      for (const set of [this.decided, this.botDecided])
        for (const key of [...set].sort((x, y) => x - y)) if (!fighting.has(Math.floor(key / 2))) set.delete(key);
    }
  }

  checksum(h: number): number {
    for (const id of [...this.lastOrder.keys()].sort((x, y) => x - y)) {
      h = fnvWord(h, id);
      h = fnvWord(h, this.lastOrder.get(id) ?? 0);
    }
    for (const k of [...this.decided].sort((x, y) => x - y)) h = fnvWord(h, k);
    return h;
  }

  save(w: StateWriter): void {
    const byKey = (a: [number, number], b: [number, number]) => a[0] - b[0];
    writeJson(w, {
      lastOrder: [...this.lastOrder].sort(byKey),
      decided: [...this.decided].sort((a, b) => a - b),
      botLastOrder: [...this.botLastOrder].sort(byKey),
      botDecided: [...this.botDecided].sort((a, b) => a - b),
    });
  }
  load(r: StateReader): void {
    const s = readJson<{ lastOrder: [number, number][]; decided: number[]; botLastOrder: [number, number][]; botDecided: number[] }>(r);
    this.lastOrder = new Map(s.lastOrder);
    this.decided = new Set(s.decided);
    this.botLastOrder = new Map(s.botLastOrder);
    this.botDecided = new Set(s.botDecided);
  }
}
