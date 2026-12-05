/**
 * War AI strategy (docs/M2-SPEC.md §6): monthly, a realm thinks in its month (`id % 12`). Gates mirror
 * the M1 conquest() so the world keeps its M1 rhythm; a chosen target is held as a WAR INTENT for at
 * least AI_WAR_INTENT_MIN_DAYS before the declaration (M2b Profecia reads them); armies are raised
 * meanwhile for wars that will be real; peace offers/answers; disband at peace when broke.
 * Owned by sim-crown. Every action is an Order through the host (same validator as the player).
 */
import { minHostMen } from "../war/units";
import {
  AI_WAR_INTENT_MIN_DAYS,
  ARMY_FLAG,
  MAX_ARMIES_BY_STAGE,
  MIN_ARMY_MEN,
  ORDER_COST,
  POLITY_STAGE_INDEX,
  SIM_W,
  simCellOf,
  simLatOf,
  simLonOf,
  type Order,
  type PolityId,
  type PolityInfo,
  type StateReader,
  type StateWriter,
  type WarMode,
} from "../types";
import * as T from "../society/tuning";
import { kmBetween } from "../society/dmath";
import { fnvWord } from "../world/math";
import { readJson, writeJson } from "../save/codec";
import { monthOf, pairKey, yearASOf } from "../crown/shared";
import { riverWithin } from "../world/grid";
// Site search ring (COLONY_RING_MIN…COLONY_RING cells, ~120–390 km), shared with the explorers.
import { COLONY_RING, COLONY_RING_MIN, landAiStats, landBlockOf } from "../world/fog";
import { areaPotentials } from "../economy/deposits";
import { AREA_POTENTIAL } from "../economy/types";
import type { AiArmy, AiHost } from "./host";
import type { NavyAi, NavyState } from "./navy";

export interface WarIntent {
  target: PolityId;
  day: number;
  mode: WarMode;
}

/** Optional M1 gate hook (sim-war, SocietyBridge): exact M1 conquest gates + target, no RNG, no effects. */
type ConquestTargetFn = (attacker: PolityId, day: number) => { target: PolityId; chance: number } | null;

/** Headless bot (player's realm): years of peace between its wars, yearly war roll, minimum pop ratio. */
const BOT_WAR_COOLDOWN_YEARS = 6;
const BOT_WAR_CHANCE = 0.5;
const BOT_POP_RATIO = 0.6;
/** Yearly chance an AI march-neighbour of the player's realm picks it as its war target (PROPOSED). */
const REACH_WAR_CHANCE = 0.15;
/**
 * Neighbours of the player's realm (bordering or within march reach) are judged on gentler gates than
 * the M1 conquest roll so the first real war comes within ~100 years of the founding (§12): tribe+,
 * this cooldown after its last war, this age, and this share of the player's people (M1: 2.2×).
 */
const REACH_COOLDOWN_YEARS = 10;
const REACH_MIN_AGE_YEARS = 10;
const REACH_POP_RATIO = 1.1;
/**
 * Every AI realm colonizes with real columns since 2026-12-05 (GDD §6h.1): yearly roll by stage index
 * (band, tribe, chiefdom, kingdom, empire) × the realm's temperament; a chiefdom/kingdom with a Vila
 * and free green land in reach founds ~2–5 towns a century (plus the society's budding).
 */
const COLONY_CHANCE_BY_STAGE: readonly number[] = [0, 0.025, 0.04, 0.05, 0.05];
const COLONY_MIN_POP = 3000;
const COLONY_RIQUEZA = 80;
/** Restless realms (mean loyalty deficit) keep their people home. */
const COLONY_MAX_UNREST = 0.45;
/** The land must keep the colony's aldeia (people), the green of the founding colours. */
const COLONY_KEEP_PEOPLE = 1000;
/** Founding checks per site search (best-scored candidates first). */
const COLONY_CHECKS = 40;
/** A realm that found no known site asks its explorers for land this long (GDD §6h.1 "Mapa conhecido da IA"). */
const COLONY_WISH_DAYS = 6 * 365;

/** AI colonist diagnostics (harness only; never read by the sim). */
export const colonyAiStats = { thinks: 0, rolls: 0, wishRetries: 0, noSource: 0, noSite: 0, sent: 0, refused: 0, retargeted: 0, disbanded: 0, sentHome: 0, siteScouted: 0, siteKnown: 0 };
/**
 * Crown-era AI war gates ("mais guerras, mais batalhas", 2026-12-01; NEAR roll/cooldown raised in the M4
 * fix pass 4, 2026-12-02, after the Tesouro sinks thinned real wars 866 → 725 per 1000 y). While a dynasty rules the society's
 * M1 conquest is off and every war is the crown's, so the M1 numbers (35-year cooldown, 2.2× people,
 * ~1 % yearly) left the world nearly at peace (24 wars in 1000 years). Two rings:
 * - NEAR (the realm's capital within the real-war LOD reach of the player's land: its wars are real,
 *   fought with hosts on the map): tribe+, short cooldown, frequent roll, ~1.2× people;
 * - FAR (abstract wars, resolved by the M1 roll): chiefdom+, a few times the M1 chance, 1.6× people,
 *   so distant history moves without drowning the world in wars.
 * A neighbour already at war (weakened) is a target at a lower ratio (opportunism).
 */
interface WarGates {
  minStage: number;
  cooldownYears: number;
  minAgeYears: number;
  legitimacy: number;
  /** Yearly declaration roll by stage index (band, tribe, chiefdom, kingdom, empire). */
  chance: readonly number[];
  ratio: number;
  opportunistRatio: number;
  km: number;
}
const NEAR_GATES: WarGates = { minStage: 1, cooldownYears: 10, minAgeYears: 10, legitimacy: 25, chance: [0, 0.06, 0.12, 0.18, 0.18], ratio: 1.15, opportunistRatio: 0.8, km: 900 };
const FAR_GATES: WarGates = { minStage: 2, cooldownYears: 20, minAgeYears: 15, legitimacy: 30, chance: [0, 0, 0.02, 0.04, 0.04], ratio: 1.4, opportunistRatio: 1.0, km: 800 };
/** Share of the manpower pool the AI commits when it raises (§6). */
const RAISE_SHARE = 0.6;
/** Yearly roll of a coastal realm with a fleet to pick a target across the water (M5 Passada B). */
const SEA_WAR_CHANCE = 0.08;
/** Share a defending last-stand realm commits (every hand). */
const LAST_STAND_SHARE = 1;
/**
 * GDD §6h.1 "Guerra sem frente": a real war between AI realms in which no host of either side and no
 * capital stands on the same land as an enemy town, with no naval expedition under way, ends in a white
 * peace after this many days (hosts waited out years beside the sea; most never fought).
 */
const NO_FRONT_DAYS = 120;
/**
 * Age of the polity list the strategy may read. MUST stay 0: the list cache is not saved in
 * checkpoints, so any staleness would make a resumed run decide on different data (save/resume
 * determinism). society.polities() costs ~0.2 ms per month instead.
 */
const POLITY_LIST_MAX_AGE = 0;

/** Why the headless bot did not pick a war target (harness diagnostics only; never read by the sim). */
export const botGateStats = { thinks: 0, stage: 0, cooldown: 0, roll: 0, noNeighbour: 0, tooStrong: 0, picked: 0, firstPickDay: -1, firstNeighbourDay: -1 };

export class Strategy {
  readonly host: AiHost;
  /** Intents by attacker, kept sorted by attacker id. */
  intents = new Map<PolityId, WarIntent>();
  /** Polities that think this month whatever their shard (a war just started on them). */
  urgent = new Set<PolityId>();
  /** M5 Passada B naval AI (set by createWarAi): overseas targets + its state rides this save. */
  navy: NavyAi | null = null;
  /** Scratch candidates of colonySite (no state). */
  private siteBuf: { c: number; score: number }[] = [];
  /** Scratch area potentials of colonySite (no state). */
  private potBuf = new Uint8Array(8);

  constructor(host: AiHost) {
    this.host = host;
  }

  monthly(day: number): void {
    const h = this.host;
    if (!h.warsEnabled) return;
    const sh = h.sh;
    const m = monthOf(day);
    const list = sh.polities(day, POLITY_LIST_MAX_AGE);
    // Fixed order: ascending id (the society's list order is not part of the contract).
    const think: PolityInfo[] = [];
    for (const p of list) if (p.id % 12 === m || this.urgent.has(p.id)) think.push(p);
    think.sort((a, b) => a.id - b.id);
    // Peace runs every month for every side of a real war (whatever the shard): a beaten realm must
    // not wait up to a year to ask for terms (M2a-1 critic: "no AI peace offer in 700 days").
    this.peacePass(day);
    for (const p of think) {
      const isPlayer = p.id === h.playerPolity;
      if (isPlayer && !h.bot && !h.realmDelegated) continue;
      if (!sh.isAlive(p.id)) continue;
      this.think(p, day, isPlayer);
    }
    this.urgent.clear();
    // Intents of the dead are dropped (sorted iteration → fixed order).
    for (const id of [...this.intents.keys()].sort((a, b) => a - b)) if (!sh.isAlive(id)) this.intents.delete(id);
  }

  private emit(order: Order, day: number, isPlayer: boolean) {
    // "Delegar o reino": the player's realm acts through the AI path (validated, unlogged).
    if (isPlayer && this.host.realmDelegated) return this.host.submit(order, day, true);
    if (isPlayer) {
      this.host.submitBot(order);
      return { ok: true };
    }
    return this.host.submit(order, day);
  }

  /**
   * Monthly peace logic of every real war (§2.8): each side's lead realm (AI, or the player's while
   * the headless bot plays it) offers white/cede by score and weariness (Diplomacy.aiProposal).
   * Offers to AI realms are answered in Diplomacy.monthly; offers to the player wait for the letter
   * (the bot answers in crown.daily). Fixed order: wars by id, attackers then defenders.
   */
  private peacePass(day: number): void {
    const h = this.host;
    const dip = h.dip;
    if (!dip.anyReal) return;
    let armies: readonly AiArmy[] | null = null;
    const wars = dip.wars.slice();
    for (const w of wars) {
      if (w.mode !== "real" || !dip.war(w.id)) continue;
      // Risings keep their own end rules (crushed / RISING_MAX_DAYS): a white peace would free the rebels.
      if (!w.rising && day - w.startDay >= NO_FRONT_DAYS && !w.attackers.includes(h.playerPolity) && !w.defenders.includes(h.playerPolity)) {
        if (!armies) armies = h.armiesToday(day);
        if (this.noFront(w, armies)) {
          dip.end(w, "white", [], day, h.playerPolity, false);
          continue;
        }
      }
      for (const p of [w.attackers[0], w.defenders[0]]) {
        const isPlayer = p === h.playerPolity;
        if ((isPlayer && !h.bot && !h.realmDelegated) || !h.sh.isAlive(p)) continue;
        if (dip.offers.some((o) => o.warId === w.id && (o.from === p || o.to === p))) continue;
        const enemy = p === w.attackers[0] ? w.defenders[0] : w.attackers[0];
        const terms = dip.aiProposal(
          w,
          p,
          day,
          (side) => {
            if (!armies) armies = h.armiesToday(day);
            return this.canTake(w, side, armies, day);
          },
          enemy === h.playerPolity,
        );
        if (terms) this.emit({ kind: "offerPeace", polityId: p, warId: w.id, terms }, day, isPlayer);
      }
    }
  }

  /** Neither side can reach the other by land (hosts and capitals), and no naval errand is under way. */
  private noFront(w: { attackers: PolityId[]; defenders: PolityId[] }, armies: readonly AiArmy[]): boolean {
    const b = this.host.sh.bridge;
    const eng = (this.host.sh.ctx.war as unknown as { engine?: { aiSameLand?(aLon: number, aLat: number, bLon: number, bLat: number): boolean } }).engine;
    if (!b || !eng?.aiSameLand) return false;
    const near = (lon: number, lat: number, foes: readonly PolityId[]) => {
      for (const e of foes)
        for (const sid of b.settlementsOf(e)) {
          const s = b.settlement(sid);
          if (s && eng.aiSameLand!(lon, lat, s.lon, s.lat)) return true;
        }
      return false;
    };
    for (const [mine, foes] of [[w.attackers, w.defenders], [w.defenders, w.attackers]] as const) {
      for (const a of armies) {
        if (a.kind !== "army" || !mine.includes(a.polityId)) continue;
        if (this.navy?.reserved(a.id) || a.flags & ARMY_FLAG.embarked || near(a.lon, a.lat, foes)) return false;
      }
      for (const p of mine) {
        const cap = b.settlement(b.capitalOf(p));
        if (cap && near(cap.lon, cap.lat, foes)) return false;
      }
    }
    return true;
  }

  /** A host of `side` stands within its ZOC of a settlement of the other side (a cession would move it). */
  private canTake(w: { attackers: PolityId[]; defenders: PolityId[] }, side: 0 | 1, armies: readonly AiArmy[], day: number): boolean {
    void day;
    const b = this.host.sh.bridge;
    if (!b) return false;
    const mine = side === 0 ? w.attackers : w.defenders;
    const theirs = side === 0 ? w.defenders : w.attackers;
    for (const a of armies) {
      if (a.kind !== "army" || !mine.includes(a.polityId) || a.men < minHostMen(b.stageOf(a.polityId), MIN_ARMY_MEN)) continue;
      for (const e of theirs)
        for (const sid of b.settlementsOf(e)) {
          const s = b.settlement(sid);
          if (s && kmBetween(a.lon, a.lat, s.lon, s.lat) <= a.zocKm) return true;
        }
    }
    return false;
  }

  private think(p: PolityInfo, day: number, isPlayer: boolean): void {
    const h = this.host;
    const dip = h.dip;
    const sh = h.sh;
    // ---- wars it is in (real wars only; abstract wars resolve themselves; peace: peacePass) ----
    let inReal = false;
    for (const w of dip.wars) {
      const side = w.attackers.includes(p.id) ? 0 : w.defenders.includes(p.id) ? 1 : -1;
      if (side < 0) continue;
      if (w.mode !== "real") continue;
      inReal = true;
    }
    // ---- intents (≥ 365 days before the declaration) ----
    let it = this.intents.get(p.id);
    // A stale intent (target married, at war, in truce, the dynasty breathing...) is dropped and the
    // realm looks for another target in the same think instead of idling until next year.
    if (it && !this.validTarget(p, it.target, day)) {
      this.intents.delete(p.id);
      it = undefined;
    }
    if (it) {
      // The declaration costs Autoridade: a realm short of it keeps its intent and waits (it refills
      // monthly) instead of being refused and forgetting the war.
      const ready = (h.sh.ctx.war.economy(p.id)?.autoridade ?? 100) >= ORDER_COST.declareWarAutoridade + 1;
      if (day - it.day >= AI_WAR_INTENT_MIN_DAYS && ready) {
        this.intents.delete(p.id);
        this.emit({ kind: "declareWar", polityId: p.id, targetId: it.target }, day, isPlayer);
      } else if (it.mode === "real") this.raise(p, day, isPlayer, true);
    } else if (!dip.warsOf(p.id)) {
      const pick = isPlayer ? this.pickBotTarget(p, day) : this.pickTarget(p, day) || this.pickReachTarget(p, day) || this.pickSeaTarget(p, day);
      if (pick) {
        const mode = dip.lodMode(p.id, pick, h.playerPolity, day);
        // GDD §6h.1: a real war needs a front — land the hosts can walk to, or a fleet across the water
        // (a border across a strait made real wars where no host could ever meet the enemy).
        if (mode !== "real" || this.canReach(p, pick, day)) {
          this.intents.set(p.id, { target: pick, day, mode });
          // Sorted map: re-insert in id order so every iteration (codec, checksum) is fixed.
          this.intents = new Map([...this.intents].sort((a, b) => a[0] - b[0]));
        }
      }
    }
    if (inReal) this.raise(p, day, isPlayer);
    else if (!dip.warsOf(p.id)) this.colonize(p, day, isPlayer);
    // ---- disband at peace (abstract wars count: they raise no host) when the treasury is empty ----
    if (!inReal && !this.intents.has(p.id)) {
      const eco = sh.ctx.war.economy(p.id);
      if (eco && eco.riqueza < 0)
        for (const a of h.armiesToday(day)) if (a.polityId === p.id && a.kind === "army") this.emit({ kind: "disband", polityId: p.id, armyId: a.id }, day, isPlayer);
    }
  }

  /**
   * AI colonists (§2.9; GDD §6h.1 "IA que coloniza", 2026-12-05): every AI realm (not only the
   * player's march-neighbours) at peace, tribe+, solvent and fed, with a Vila of ≥ COLONY_MIN_POP and
   * room under its settlement capacity, rolls once a year (COLONY_CHANCE_BY_STAGE × a fixed per-realm
   * temperament) and sends one column to the best free site in reach (colonySite). A column of its own
   * standing idle (refused on arrival, route lost, a colono trained for the navy and left in port) is
   * sent to a new site, else disbanded back into its town: it never blocks the realm forever.
   */
  private colonize(p: PolityInfo, day: number, isPlayer: boolean): void {
    const h = this.host;
    const si = POLITY_STAGE_INDEX[p.stage];
    colonyAiStats.thinks++;
    if (si < 1) return;
    const b = h.sh.bridge;
    if (!b) return;
    for (const a of h.armiesToday(day))
      if (a.polityId === p.id && a.kind === "colonists") {
        if (a.flags & ARMY_FLAG.moving) return;
        // The player's columns wait for Colonizar on arrival (2026-12-04): the headless bot presses it.
        if (isPlayer) {
          this.emit({ kind: "colonize", polityId: p.id, armyId: a.id }, day, isPlayer);
          return;
        }
        // A colono on a navy errand (waiting for its fleet) is the navy's.
        if (this.navy?.reserved(a.id)) return;
        const site = this.colonySite(p.id, simCellOf(a.lon, a.lat), h.sh.rngFor("aiColonyRetarget", p.id, day), day, true);
        if (site >= 0 && h.submit({ kind: "move", polityId: p.id, armyId: a.id, toLon: simLonOf(site), toLat: simLatOf(site) }, day).ok) {
          colonyAiStats.retargeted++;
          return;
        }
        // No land site: a colono waiting in one of its towns stays for the navy (chiefdom+ ship colonos
        // overseas); otherwise it melts back into its people, or walks home first when off its land.
        let home = 0;
        let homeKm = Infinity;
        for (const sid of b.settlementsOf(p.id)) {
          const s = b.settlement(sid);
          if (!s) continue;
          const km = kmBetween(a.lon, a.lat, s.lon, s.lat);
          if (km < homeKm) {
            homeKm = km;
            home = sid;
          }
        }
        if (homeKm <= 30 && si >= 2) return;
        if (h.submit({ kind: "disband", polityId: p.id, armyId: a.id }, day).ok) colonyAiStats.disbanded++;
        else if (home) {
          const s = b.settlement(home)!;
          if (h.submit({ kind: "move", polityId: p.id, armyId: a.id, toLon: s.lon, toLat: s.lat }, day).ok) colonyAiStats.sentHome++;
        }
        return;
      }
    const eco = h.sh.ctx.war.economy(p.id);
    if (!eco || eco.riqueza < COLONY_RIQUEZA || eco.autoridade < ORDER_COST.colonistsAutoridade + 5) return;
    // No runaway: hungry, broke or restless realms and crowns at their settlement capacity stay home.
    if (eco.comida < 0 || (eco.riquezaNet < 0 && eco.riqueza < COLONY_RIQUEZA * 3) || p.unrest > COLONY_MAX_UNREST) return;
    if (p.settlements >= T.CAPACITY_SETTLEMENTS[si] * T.FOUND_CAPACITY_SLACK) return;
    const rng = h.sh.rngFor("aiColony", p.id, day);
    // Fixed temperament per realm (0.7…1.3): some peoples spread, others stay.
    const temper = 0.7 + 0.6 * ((fnvWord(0x9e3779b9, p.id) >>> 8) / 16777216);
    // GDD §6h.1 "Mapa conhecido da IA": a realm whose last roll found no known site keeps looking
    // every year while its explorers search for land (the wish), without a new roll.
    const fog = isPlayer ? undefined : h.sh.ctx.world.fog;
    const wish = fog?.landWish ? fog.landWish(p.id, day) : -1;
    if (wish < 0 && !rng.chance(COLONY_CHANCE_BY_STAGE[si] * temper)) return;
    if (wish < 0) colonyAiStats.rolls++;
    else colonyAiStats.wishRetries++;
    let from = 0;
    let fromPop = 0;
    for (const sid of b.settlementsOf(p.id)) {
      const s = b.settlement(sid);
      if (s && s.stage >= 2 && s.pop >= COLONY_MIN_POP && (s.pop > fromPop || (s.pop === fromPop && sid < from))) {
        from = sid;
        fromPop = s.pop;
      }
    }
    const src = from ? b.settlement(from) : null;
    if (!src) {
      colonyAiStats.noSource++;
      return;
    }
    const best = this.colonySite(p.id, src.cell, rng, day, !isPlayer);
    if (best < 0) {
      colonyAiStats.noSite++;
      // No known green site: the explorers look for land around this Vila (war engine aiScouts).
      if (wish < 0) fog?.wishLand?.(p.id, src.cell, day + COLONY_WISH_DAYS);
      return;
    }
    fog?.clearLandWish?.(p.id);
    if (!isPlayer) {
      if (landAiStats.scouted.has(p.id * 65536 + landBlockOf(best))) colonyAiStats.siteScouted++;
      else colonyAiStats.siteKnown++;
    }
    const r = this.emit({ kind: "sendColonists", polityId: p.id, settlementId: from, toLon: simLonOf(best), toLat: simLatOf(best) }, day, isPlayer);
    if (r.ok) colonyAiStats.sent++;
    else colonyAiStats.refused++;
  }

  /**
   * The colony site for a realm around `cell` (GDD §6h.1): free or own land 3–COLONY_RING cells away
   * whose land keeps the 1,000-person aldeia with Campos > 0 (the green of the founding colours: food3 ×
   * FOOD_PEOPLE × era × TOWN_CAP_MULT × √2 ≥ 1000 and landCampos > 0), scored by that food with a
   * river and a coast bonus and a small distance cost, and pre-validated with the very founding check the order uses (100 km from every
   * town, off the nodes, no Ermo, no Rascunho guard, no foreign land). One of the best few is picked by
   * `rng` so a site whose route failed is not retried forever. −1 = none.
   */
  private colonySite(polity: PolityId, cell: number, rng: { next(): number }, day: number, knownOnly: boolean): number {
    const h = this.host;
    const b = h.sh.bridge;
    if (!b) return -1;
    // GDD §6h.1 "Mapa conhecido da IA": an AI realm only weighs land its known map covers.
    const known = knownOnly ? (h.sh.ctx.world.fog?.landMap?.(polity) ?? null) : null;
    const grid = h.sh.ctx.world.grid;
    const owner = h.sh.ctx.field.owner;
    const keep = T.FOOD_PEOPLE * T.eraFactor(yearASOf(day)) * T.TOWN_CAP_MULT * T.STAGE_SQRT[1];
    const cx = cell % SIM_W;
    const cy = (cell - cx) / SIM_W;
    const cand = this.siteBuf;
    cand.length = 0;
    const R = COLONY_RING;
    for (let dy = -R; dy <= R; dy++) {
      const y = cy + dy;
      if (y < 1 || y >= grid.h - 1) continue;
      for (let dx = -R; dx <= R; dx++) {
        const r2 = dx * dx + dy * dy;
        if (r2 < COLONY_RING_MIN * COLONY_RING_MIN || r2 > R * R) continue;
        const c = y * SIM_W + ((cx + dx + SIM_W) % SIM_W);
        if (!grid.playable[c] || grid.land[c] < 140 || grid.ermo[c]) continue;
        const own = owner[c];
        if (own && own !== polity) continue;
        if (known) {
          const k = landBlockOf(c);
          if (!(known[k >> 3] & (1 << (k & 7)))) continue;
        }
        let f3 = 0;
        for (let ny = -1; ny <= 1; ny++) {
          const row = (y + ny) * SIM_W;
          for (let nx = -1; nx <= 1; nx++) {
            const cc = row + ((cx + dx + nx + SIM_W) % SIM_W);
            if (grid.playable[cc]) f3 += grid.fertility[cc] * (grid.land[cc] / 255);
          }
        }
        const people = f3 * keep;
        if (people < COLONY_KEEP_PEOPLE) continue;
        const river = riverWithin(grid.river, c, 1, 4) ? 1.25 : 1;
        const coast = grid.coastKm[c] <= 25 ? 1.1 : 1;
        cand.push({ c, score: people * river * coast * (1 - 0.03 * Math.sqrt(r2)) });
      }
    }
    if (!cand.length) return -1;
    cand.sort((a, z) => z.score - a.score || a.c - z.c);
    const ok: number[] = [];
    const pot = this.potBuf;
    for (let i = 0; i < cand.length && i < COLONY_CHECKS && ok.length < 3; i++) {
      const c = cand[i].c;
      // Campos 0% (no Fazenda possible) is painted "Sem campos" (yellow) by the founding colours
      // (SimStatic.landCampos, same areaPotentials at stage 1); the AI skips it too. Saara green is
      // taken as 0 here (conservative: it only ever adds Campos).
      areaPotentials(grid, c, 1, 0, pot, 0);
      if (pot[AREA_POTENTIAL.campos] === 0) continue;
      if (!b.checkFound || b.checkFound(polity, simLonOf(c), simLatOf(c)).ok) ok.push(c);
    }
    if (!ok.length) return -1;
    // Mostly the best; sometimes the 2nd/3rd (a failed route is not retried every year).
    const u = rng.next();
    return ok[u < 0.6 || ok.length === 1 ? 0 : u < 0.85 || ok.length === 2 ? 1 : 2];
  }

  /** Raise armies up to the limit with RAISE_SHARE of the manpower (§6). */
  private raise(p: PolityInfo, day: number, isPlayer: boolean, beforeWar = false): void {
    const h = this.host;
    const b = h.sh.bridge;
    const eco = h.sh.ctx.war.economy(p.id);
    if (!b || !eco) return;
    // Bands and tribes recruit Guerreiros (war engine aiUnits), never the old levy (GDD §6c 2026-12-02).
    if (p.stage === "band" || p.stage === "tribe") {
      // The bot/delegated dynasty (the war engine's aiUnits skips the player) recruits one band of
      // Guerreiros at its capital through the same order the player clicks.
      const cap = isPlayer ? b.capitalOf(p.id) : 0;
      if (cap && eco.riqueza >= 20 && eco.maoDeObra >= 120) this.emit({ kind: "buildUnit", polityId: p.id, settlementId: cap, unitKind: "guerreiros" }, day, isPlayer);
      return;
    }
    // Before the declaration, never spend the Autoridade the declaration itself needs.
    if (beforeWar && eco.autoridade < ORDER_COST.declareWarAutoridade + ORDER_COST.raiseAutoridade) return;
    // Levy of the last stand: the dynasty's realm (or any 1–2 town realm) defending its land calls
    // every hand and one more host (M3 fix: the line died in its first defensive war).
    const lastStand = this.defending(p, isPlayer);
    const limit = MAX_ARMIES_BY_STAGE[p.stage] + (lastStand ? 1 : 0);
    let have = 0;
    for (const a of h.armiesToday(day)) if (a.polityId === p.id && a.kind === "army") have++;
    if (have >= limit) return;
    let men = Math.floor((eco.maoDeObra * (lastStand ? LAST_STAND_SHARE : RAISE_SHARE)) / (limit - have));
    // Raise what the treasury can pay today (a smaller host instead of a refused levy: the M4 Tesouro
    // sinks keep it low, and a refused raise left wars without hosts, hence without battles).
    men = Math.min(men, Math.floor((Math.max(0, eco.riqueza - 0.5) * 1000) / ORDER_COST.raisePer1000));
    if (men < MIN_ARMY_MEN) return;
    const cap = b.capitalOf(p.id);
    if (!cap) return;
    this.emit({ kind: "raiseArmy", polityId: p.id, settlementId: cap, men }, day, isPlayer);
  }

  /** A host of `p` can reach `target`: their capitals share walkable land, or `p` may strike by sea. */
  private canReach(p: PolityInfo, target: PolityId, day: number): boolean {
    const h = this.host;
    const t = h.sh.polity(target, day);
    const eng = (h.sh.ctx.war as unknown as { engine?: { aiSameLand?(aLon: number, aLat: number, bLon: number, bLat: number): boolean } }).engine;
    if (!t || !eng?.aiSameLand || eng.aiSameLand(p.capitalLon, p.capitalLat, t.capitalLon, t.capitalLat)) return true;
    return !!h.seaWars && (this.navy?.seaReach(p.id, target, day) ?? false);
  }

  /** `p` defends a real war and is the dynasty's realm or a small one (≤ 2 settlements). */
  private defending(p: PolityInfo, isPlayer: boolean): boolean {
    if (!isPlayer && p.settlements > 2) return false;
    for (const w of this.host.dip.wars) if (w.mode === "real" && w.defenders.includes(p.id)) return true;
    return false;
  }

  private validTarget(p: PolityInfo, target: PolityId, day: number): boolean {
    const h = this.host;
    if (!h.sh.isAlive(target) || h.dip.atWar(p.id, target) || h.dip.hasTruce(p.id, target, day) || h.warBlocked(p.id, target, day)) return false;
    return h.borders(day).has(pairKey(p.id, target)) || this.marchNeighbours(p.id, target) || (!!h.seaWars && (this.navy?.seaReach(p.id, target, day) ?? false));
  }

  /**
   * M5 Passada B: a coastal AI realm with a fleet may strike a realm across the water (islands and
   * opposite coasts had no war target at all). NEAR gates, a lower roll, the weakest within reach.
   */
  private pickSeaTarget(q: PolityInfo, day: number): PolityId {
    const h = this.host;
    const navy = this.navy;
    if (!navy || !h.seaWars || q.id === h.playerPolity) return 0;
    const si = POLITY_STAGE_INDEX[q.stage];
    if (si < 2 || !q.capitalId || q.legitimacy < NEAR_GATES.legitimacy) return 0;
    const last = h.dip.lastWarEnd.get(q.id) ?? -1e9;
    if ((day - last) / 365 < NEAR_GATES.cooldownYears || (day - q.bornDay) / 365 < NEAR_GATES.minAgeYears) return 0;
    let hasFleet = false;
    for (const f of navy.fleetsToday(day))
      if (f.polityId === q.id && f.transport > 0) {
        hasFleet = true;
        break;
      }
    if (!hasFleet || !h.sh.rngFor("seaIntent", q.id, day).chance(SEA_WAR_CHANCE)) return 0;
    let best = 0;
    let bestScore = 0;
    for (const p of h.sh.politiesToday(day)) {
      if (p.id === q.id || !p.capitalId || p.stage === "band" || !h.sh.isAlive(p.id)) continue;
      if (q.pop < p.pop * NEAR_GATES.ratio || POLITY_STAGE_INDEX[p.stage] > si + 1) continue;
      if (p.id === h.playerPolity && (h.dip.warsOf(p.id) > 0 || this.anyIntentOn(p.id))) continue;
      const km = kmBetween(q.capitalLon, q.capitalLat, p.capitalLon, p.capitalLat);
      if (km > 700) continue;
      const score = (q.pop / p.pop) * (1 - km / 840);
      if (score <= bestScore) continue;
      if (!this.validTarget(q, p.id, day)) continue;
      bestScore = score;
      best = p.id;
    }
    return best;
  }

  /** Option (b) (§12): one of the two is the player's realm and the other is within WAR_REACH_DAYS of march. */
  private marchNeighbours(a: PolityId, b: PolityId): boolean {
    const pl = this.host.playerPolity;
    const r = this.host.reach;
    return (a === pl && r.has(pl, b)) || (b === pl && r.has(pl, a));
  }

  /**
   * An AI realm that is a march-neighbour of the player's realm (but does not border it) may choose it
   * as a target when the M1 roll found none (option (b), §12): tribe+, M1 cooldown and age, one seeded
   * roll per think (REACH_WAR_CHANCE), at least CONQUEST_RATIO of the player's people; never while the
   * player is at war or another realm already holds an intent on it (a dense region has ~30 realms in reach).
   */
  private pickReachTarget(q: PolityInfo, day: number): PolityId {
    const h = this.host;
    const pl = h.playerPolity;
    if (!pl || q.id === pl || !h.reach.has(pl, q.id) || POLITY_STAGE_INDEX[q.stage] < 1 || !q.capitalId) return 0;
    const last = h.dip.lastWarEnd.get(q.id) ?? -1e9;
    if ((day - last) / 365 < REACH_COOLDOWN_YEARS) return 0;
    if ((day - q.bornDay) / 365 < REACH_MIN_AGE_YEARS) return 0;
    const me = h.sh.polity(pl, day);
    if (!me || me.stage === "band" || q.pop < me.pop * REACH_POP_RATIO) return 0;
    // One far-reaching enemy at a time: not while the player is at war or another realm already means to strike.
    if (h.dip.warsOf(pl) > 0) return 0;
    for (const it of this.intents.values()) if (it.target === pl) return 0;
    if (!h.sh.rngFor("reachIntent", q.id, day).chance(REACH_WAR_CHANCE)) return 0;
    return this.validTarget(q, pl, day) ? pl : 0;
  }

  /**
   * The headless bot's own war choice (the player's realm, `--crown bot`): a human ruler makes war more
   * often than the M1 crowns (and as a tribe: Decision 4 revised), so the 1000-year campaign test sees
   * real wars, battles and cessions. Tribe+, BOT_WAR_COOLDOWN_YEARS after its last war, one seeded roll
   * per think; target = a bordering realm (not a band) it can match (pop ≥ BOT_POP_RATIO × theirs),
   * nearest/weakest first. Never folded: only reached through the logged bot path.
   */
  private pickBotTarget(q: PolityInfo, day: number): PolityId {
    const h = this.host;
    const sh = h.sh;
    const dip = h.dip;
    const st = botGateStats;
    st.thinks++;
    if (POLITY_STAGE_INDEX[q.stage] < 1 || !q.capitalId) return (st.stage++, 0);
    const last = dip.lastWarEnd.get(q.id) ?? -1e9;
    if ((day - last) / 365 < BOT_WAR_COOLDOWN_YEARS) return (st.cooldown++, 0);
    // One war at a time: never open a second front (the line died fighting two wars at once).
    if (dip.warsOf(q.id) > 0) return (st.cooldown++, 0);
    if (!sh.rngFor("botIntent", q.id, day).chance(BOT_WAR_CHANCE)) return (st.roll++, 0);
    const borders = h.borders(day);
    let best = 0;
    let bestScore = 0;
    let neighbours = 0;
    for (const p of sh.politiesToday(day)) {
      if (!sh.isAlive(p.id)) continue;
      if (p.id === q.id || !p.capitalId || p.stage === "band") continue;
      const touch = borders.has(pairKey(q.id, p.id));
      // Option (b) (§12): a realm within WAR_REACH_DAYS of march counts as a neighbour.
      const march = touch ? 0 : h.reach.has(q.id, p.id) ? (h.reach.days.get(p.id) ?? 0) : -1;
      if (march < 0 || dip.atWar(q.id, p.id) || dip.hasTruce(q.id, p.id, day)) continue;
      neighbours++;
      if (q.pop < p.pop * BOT_POP_RATIO) continue;
      const km = touch ? kmBetween(q.capitalLon, q.capitalLat, p.capitalLon, p.capitalLat) : march * 20;
      const score = Math.min(4, q.pop / Math.max(1, p.pop)) / (1 + km / 300);
      if (score > bestScore || (score === bestScore && p.id < best)) {
        bestScore = score;
        best = p.id;
      }
    }
    if (best) {
      st.picked++;
      if (st.firstPickDay < 0) st.firstPickDay = day;
    } else if (neighbours) st.tooStrong++;
    if (!neighbours) st.noNeighbour++;
    else if (st.firstNeighbourDay < 0) st.firstNeighbourDay = day;
    return best;
  }

  /**
   * M1 conquest() gates and target choice (society/tuning constants). With the bridge's exact hook
   * (`conquestTarget`, sim-war) the M1 internals (vigor, fragmentation, density) decide; without it a
   * faithful approximation from PolityInfo + shared borders. One seeded roll per realm per year.
   */
  private pickTarget(q: PolityInfo, day: number): PolityId {
    const h = this.host;
    const sh = h.sh;
    const dip = h.dip;
    const rng = sh.rngFor("intent", q.id, day);
    const hook = (sh.bridge as unknown as { conquestTarget?: ConquestTargetFn } | null)?.conquestTarget;
    if (hook) {
      const r = hook(q.id, day);
      if (!r || !r.target || !rng.chance(r.chance)) return 0;
      return this.validTarget(q, r.target, day) ? r.target : 0;
    }
    const si = POLITY_STAGE_INDEX[q.stage];
    if (si < 1 || !q.capitalId) return 0;
    const near = dip.lodMode(q.id, q.id, h.playerPolity, day) === "real";
    const g = near ? NEAR_GATES : FAR_GATES;
    if (si < g.minStage || q.legitimacy < g.legitimacy) return 0;
    const last = dip.lastWarEnd.get(q.id) ?? -1e9;
    if ((day - last) / 365 < g.cooldownYears) return 0;
    if ((day - q.bornDay) / 365 < g.minAgeYears) return 0;
    if (!rng.chance(g.chance[si] ?? 0)) return 0;
    const borders = h.borders(day);
    let best = 0;
    let bestScore = 0;
    for (const p of sh.politiesToday(day)) {
      if (!sh.isAlive(p.id)) continue;
      if (p.id === q.id || !p.capitalId || p.stage === "band" || p.settlements > T.CONQUEST_MAX_SETTLEMENTS) continue;
      // Opportunism: a neighbour already fighting someone else is fair game at a lower ratio.
      const weakened = dip.warsOf(p.id) > 0;
      if (POLITY_STAGE_INDEX[p.stage] > si + 1 || q.pop < p.pop * (weakened ? g.opportunistRatio : g.ratio)) continue;
      if ((day - p.bornDay) / 365 < g.minAgeYears) continue;
      if (!borders.has(pairKey(q.id, p.id)) || dip.atWar(q.id, p.id) || dip.hasTruce(q.id, p.id, day) || h.warBlocked(q.id, p.id, day)) continue;
      // The player's realm faces one enemy at a time (no dog-pile: frequent wars, not a quick end).
      if (p.id === h.playerPolity && (dip.warsOf(p.id) > 0 || this.anyIntentOn(p.id))) continue;
      const km = kmBetween(q.capitalLon, q.capitalLat, p.capitalLon, p.capitalLat);
      if (km > g.km) continue;
      const score = (q.pop / p.pop) * (weakened ? 1.5 : 1) * (1 - km / (g.km * 1.2));
      if (score > bestScore || (score === bestScore && p.id < best)) {
        bestScore = score;
        best = p.id;
      }
    }
    return best;
  }

  private anyIntentOn(target: PolityId): boolean {
    for (const it of this.intents.values()) if (it.target === target) return true;
    return false;
  }

  checksum(h: number): number {
    // The player's realm only has intents while the headless bot plays it: never folded, so a replay
    // of the bot's order log (bot off) gives the same checksums.
    const player = this.host.playerPolity;
    // A delegated realm's intents are AI state (unlogged path): folded like any AI realm's.
    const foldPlayer = this.host.realmDelegated;
    for (const [p, it] of this.intents) {
      if (p === player && !foldPlayer) continue;
      h = fnvWord(h, p);
      h = fnvWord(h, it.target);
      h = fnvWord(h, it.day);
      h = fnvWord(h, it.mode === "real" ? 1 : 0);
    }
    return h;
  }

  save(w: StateWriter): void {
    writeJson(w, { intents: [...this.intents], urgent: [...this.urgent].sort((a, b) => a - b), navy: this.navy?.saveState() });
  }
  load(r: StateReader): void {
    const s = readJson<{ intents: [number, WarIntent][]; urgent: number[]; navy?: NavyState }>(r);
    this.intents = new Map(s.intents);
    this.urgent = new Set(s.urgent);
    // Older saves have no naval errands: the navy AI starts with none.
    this.navy?.loadState(s.navy);
  }
}
