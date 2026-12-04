/**
 * Diplomacy (docs/M2-SPEC.md §2.8, §2.14): wars (real / abstract), war LOD, abstract-war resolution,
 * peace offers (white / cede), forced capitulation, truces, weariness. Owned by sim-crown.
 *
 * Small structures (a few dozen wars at most), kept sorted by id so every loop has a fixed order.
 * Lookups the war module makes on hot paths (atWar / warBetween / warsOf) are O(1).
 */
import {
  AI_WAR_INTENT_MIN_DAYS,
  MAX_POLITY_ID,
  marchKmPerDay,
  type PeaceOffer,
  type PeaceTerms,
  type PolityId,
  type StateReader,
  type StateWriter,
  type WarInfo,
  type WarMode,
} from "../types";
import { kmBetween } from "../society/dmath";
import { fnvWord } from "../world/math";
import { readJson, writeJson } from "../save/codec";
import { CrownShared, pairKey, yearASOf, yearPhrase } from "./shared";

/** Truce after any peace (PROPOSED, approved Decision 6). */
export const TRUCE_YEARS = 10;
/** A realm this small keeps its capital at the peace table (cession of the rest only). */
export const SMALL_REALM_SETTLEMENTS = 2;
/** Most Riqueza a peace with a band moves as tribute (half the loser's purse, capped). */
export const BAND_TRIBUTE_MAX = 60;
/** AI realms leave the dynasty's realm alone this long after any of its peaces (its breathing truce). */
export const PLAYER_BREATH_YEARS = 10;
/** Player answers AI offers within this many days (§2.8). */
export const OFFER_PLAYER_DAYS = 60;
/** AI answers within the next month. */
export const OFFER_AI_DAYS = 31;
/**
 * An AI realm answers an offer FROM THE PLAYER (or the bot playing the player's realm) this many days
 * after the day it was made (0 = at the end of that very day, after war.daily), judged on that day's
 * field (fresh score, hosts at its towns): a "Ceder o ocupado" offered with a host at the enemy
 * capital must not wait a month while the host leaves, starves or is drawn into a new battle.
 */
export const OFFER_FROM_PLAYER_ANSWER_DAYS = 0;
/** A realm whose capital an enemy host holds (inside its ZOC) accepts a cession this far behind. */
export const ACCEPT_CEDE_HELD = 10;
/** Forced capitulation: |score| ≥ this for CAPITULATION_DAYS → cede. */
export const CAPITULATION_SCORE = 90;
export const CAPITULATION_DAYS = 2 * 365;
/**
 * M2a-2 conquest: a side whose capital is occupied capitulates sooner (score ≥ CAPITULATION_HELD_SCORE
 * held CAPITULATION_HELD_DAYS); a side with EVERY settlement occupied capitulates at once (annexation
 * of the occupied: the cession moves them all).
 */
export const CAPITULATION_HELD_SCORE = 60;
export const CAPITULATION_HELD_DAYS = 180;
/** A side this weary (0..1) takes a white peace whatever the score short of a rout (§2.8 weariness). */
export const EXHAUSTED_WEAR = 0.8;
/**
 * Abstract wars (§2.14): every month the M1 conquest roll is tried once (bridge.abstractConquest
 * carries the M1 yearly odds, so over ABSTRACT_MAX_DAYS a vigorous crown usually wins, a weak one
 * gets a tired peace). The longest an abstract war lasts.
 */
export const ABSTRACT_MAX_DAYS = 6 * 365;
/** Days between two M1 conquest rolls of one abstract war. */
export const ABSTRACT_ROLL_DAYS = 30;
/** Weariness per month at war / recovery per month at peace (§2.8). */
export const WEAR_PER_MONTH = 0.01;
export const WEAR_RECOVERY = 0.02;
/** Weariness from losses: + WEAR_LOSS × men lost this month / manpower max (§2.8), capped per month. */
export const WEAR_LOSS = 0.5;
export const WEAR_LOSS_MAX_MONTH = 0.2;

/**
 * Field balance in the war score (M2a-1, sim-crown): the side whose hosts still stand wins the war
 * even before occupation exists (M2a-2). ± BALANCE_WEIGHT × (Pa − Pd)/(Pa + Pd), P = Σ men × quality ×
 * morale of the side's field hosts; ramps in over BALANCE_RAMP_DAYS so a declaration is not a score.
 */
export const BALANCE_WEIGHT = 40;
export const BALANCE_RAMP_DAYS = 60;

// ---- peace thresholds (PROPOSED numbers on the §2.8 rule; tuned with the bot harness) ----
/** No AI peace offer in the first days of a war. */
export const OFFER_MIN_AGE_DAYS = 60;
/**
 * "Mais guerras, mais batalhas" (2026-12-01): peace only after real fighting or real exhaustion. Before
 * the first battle of a war no AI side offers peace for PEACE_NO_BATTLE_DAYS, and after it not before
 * PEACE_MIN_AGE_DAYS, unless a capital is occupied (field balance alone used to end wars at day 90
 * before the hosts ever met).
 */
export const PEACE_MIN_AGE_DAYS = 365;
export const PEACE_NO_BATTLE_DAYS = 2 * 365;
/**
 * War LOD reach for AI-vs-AI wars (crownTypes WAR_LOD_DAYS = 45): a wider ring of real wars around the
 * player's realm so the map near the dynasty is alive with hosts, battles and sieges.
 */
export const REAL_LOD_DAYS = 75;
/** M3: share of the LOD reach used around the extinct line's last capital (lodPoint). */
export const REAL_LOD_POINT_SHARE = 0.5;
/** After an offer (answered, refused or lapsed) the same side waits this long before the next. */
export const OFFER_COOLDOWN_DAYS = 150;
/** … and this long before another letter to the PLAYER (each letter is a fixed pause). */
export const OFFER_PLAYER_COOLDOWN_DAYS = 365;
/** A real war still unresolved after this long ends in an exhausted white peace (an idle front). */
export const REAL_MAX_DAYS = 10 * 365;
/** A side this far ahead demands a cession ("Ceder o ocupado"). */
export const DEMAND_CEDE_SCORE = 40;
/** A side this far behind surrenders what the enemy holds. */
export const SURRENDER_CEDE_SCORE = 45;
/** A side this far behind (and tired) asks for a white peace. */
export const ASK_WHITE_SCORE = 20;
/** |score| below this after STALEMATE_DAYS = stalemate: both sides take a white peace. */
export const STALEMATE_SCORE = 20;
export const STALEMATE_DAYS = 365;
/**
 * The AI accepts a cession at this score against it (or ACCEPT_CEDE_TIRED with weariness): one battle
 * lost with its host routed already weighs ≈ −25..−50 (battles 30, casualties 20, field balance 40), and
 * an M2a-1 cession only takes the settlements inside the winner's ZOC.
 */
export const ACCEPT_CEDE_SCORE = 25;
export const ACCEPT_CEDE_TIRED = 20;
/** Weariness above which a side takes any reasonable peace. */
export const WEARY = 0.5;
/** Any real war older than this ends in a tired white peace at the next offer. */
export const TIRED_DAYS = 5 * 365;

export interface WarRec {
  id: number;
  name: string;
  attackers: PolityId[];
  defenders: PolityId[];
  startDay: number;
  mode: WarMode;
  score: number;
  battles: number;
  occPop: [number, number];
  /** Day |score| first reached CAPITULATION_SCORE (−1 = not now). */
  capSince: number;
  /** Abstract: decisive rolls tried so far. */
  tries: number;
  /** Day of the last peace offer made by [attackers, defenders] (−1e9 = never). Optional in old saves. */
  offerDay?: [number, number];
  /** Raw score from the war module (battles, occupation) before the field balance (view/debug). */
  raw?: number;
  /** GDD §6f: a war of independence of a rising (rebels = attackers[0], crown = defenders[0]). */
  rising?: { id: number; rebel: PolityId; parent: PolityId };
  /** Winners of the peace that ended it and its day (set by end() just before onWarEnded). */
  won?: PolityId[];
  endDay?: number;
}

export interface TruceRec {
  a: PolityId;
  b: PolityId;
  until: number;
}

/** Why a war ended (Chronicle text). */
export type PeaceCause = "white" | "cede" | "conquest" | "capitulation" | "extinct" | "exhausted";

export class Diplomacy {
  readonly sh: CrownShared;
  wars: WarRec[] = [];
  truces: TruceRec[] = [];
  offers: PeaceOffer[] = [];
  nextWarId = 1;
  nextOfferId = 1;
  /** pairKey → war id. */
  private pair = new Map<number, number>();
  /** Concurrent wars per polity. */
  readonly warCount = new Uint8Array(MAX_POLITY_ID + 1);
  /** 0..1 weariness per polity and the (ascending) list of polities with any. */
  readonly wear = new Float32Array(MAX_POLITY_ID + 1);
  wearList: number[] = [];
  /** Day each polity last ended a war (AI cooldown; 0 = never). */
  readonly lastWarEnd = new Map<number, number>();
  /** Set when a new offer to the player arrived (decision → exact halt). */
  decisionPending = false;
  /** Settlements that changed hands in the last peace (harness; Chronicle wording). */
  lastCeded = 0;
  /** Riqueza paid as tribute by the last peace with a band (0 = none). View only. */
  lastTribute = 0;
  /** Called when a war starts / ends (AI wake-up). */
  onWarStarted: ((w: WarRec) => void) | null = null;
  onWarEnded: ((w: WarRec, cause: PeaceCause) => void) | null = null;
  /**
   * Field strength of each side of a real war (Σ men × quality × morale), installed by the crown from
   * the day's army list. Null = no balance term (stand-in harness).
   */
  strength: ((w: WarRec, day: number) => [number, number]) | null = null;
  /**
   * An enemy host of `p` in war `w` holds p's capital today (inside its ZOC, ≥ MIN_ARMY_MEN), installed
   * by the crown from the day's army list. Null = never.
   */
  capitalHeld: ((w: WarRec, p: PolityId, day: number) => boolean) | null = null;

  constructor(sh: CrownShared) {
    this.sh = sh;
  }

  // ---- read side (DiplomacyView) ----

  warBetween(a: PolityId, b: PolityId): number {
    if (!a || !b || a === b) return 0;
    return this.pair.get(pairKey(a, b)) ?? 0;
  }
  atWar(a: PolityId, b: PolityId): boolean {
    return this.warBetween(a, b) !== 0;
  }
  war(id: number): WarRec | null {
    for (const w of this.wars) if (w.id === id) return w;
    return null;
  }
  warMode(id: number): WarMode {
    return this.war(id)?.mode ?? "abstract";
  }
  warsOf(p: PolityId): number {
    return p > 0 && p <= MAX_POLITY_ID ? this.warCount[p] : 0;
  }
  weariness(p: PolityId): number {
    return p > 0 && p <= MAX_POLITY_ID ? this.wear[p] : 0;
  }
  hasTruce(a: PolityId, b: PolityId, day: number): boolean {
    const lo = Math.min(a, b);
    const hi = Math.max(a, b);
    for (const t of this.truces) if (t.a === lo && t.b === hi && t.until > day) return true;
    return false;
  }
  /** True if any real war exists (tactics / war module gate). */
  get anyReal(): boolean {
    for (const w of this.wars) if (w.mode === "real") return true;
    return false;
  }
  enemiesOf(p: PolityId, realOnly: boolean, out: number[] = []): number[] {
    out.length = 0;
    for (const w of this.wars) {
      if (realOnly && w.mode !== "real") continue;
      if (w.attackers.includes(p)) for (const d of w.defenders) out.push(d);
      else if (w.defenders.includes(p)) for (const a of w.attackers) out.push(a);
    }
    return out;
  }

  info(): WarInfo[] {
    return this.wars.map((w) => ({
      id: w.id,
      name: w.name,
      attackers: w.attackers.slice(),
      defenders: w.defenders.slice(),
      startDay: w.startDay,
      score: w.score,
      weariness: [this.sideWear(w.attackers), this.sideWear(w.defenders)] as [number, number],
      battles: w.battles,
      occupiedPop: [w.occPop[0], w.occPop[1]] as [number, number],
      mode: w.mode,
      ...(w.rising ? { rising: { rebelId: w.rising.rebel, parentId: w.rising.parent } } : {}),
    }));
  }
  private sideWear(side: readonly PolityId[]): number {
    let m = 0;
    for (const p of side) if (this.wear[p] > m) m = this.wear[p];
    return m;
  }

  // ---- war LOD (§2.14) ----

  /**
   * Real if the player's realm is a belligerent, or a belligerent's capital is within REAL_LOD_DAYS of
   * march (great-circle km / marchKmPerDay) of any settlement of the player's realm. Sim state only.
   */
  /** M3: LOD anchor when there is no player realm (the extinct line's last realm; 0 = none). */
  lodAnchor: () => PolityId = () => 0;

  /**
   * M3: LOD centre when there is no player realm nor anchor realm (the line's last capital, so the
   * world around the followed land keeps fighting real wars after the line ends; null = none).
   */
  lodPoint: () => { lon: number; lat: number } | null = () => null;

  lodMode(att: PolityId, def: PolityId, player: PolityId, day: number): WarMode {
    if (!player) player = this.lodAnchor();
    const b = this.sh.bridge;
    if (!player) {
      const pt = b ? this.lodPoint() : null;
      if (!pt || !b) return "abstract";
      // Narrower than a living realm's reach: enough real wars around the old land, within perf budget.
      const reachKm = REAL_LOD_POINT_SHARE * REAL_LOD_DAYS * marchKmPerDay(yearASOf(day));
      for (const p of [att, def]) {
        const cap = b.capitalOf(p);
        const cs = cap ? b.settlement(cap) : null;
        if (cs && kmBetween(cs.lon, cs.lat, pt.lon, pt.lat) <= reachKm) return "real";
      }
      return "abstract";
    }
    if (att === player || def === player) return "real";
    if (!b) return "abstract";
    const reachKm = REAL_LOD_DAYS * marchKmPerDay(yearASOf(day));
    const mine = b.settlementsOf(player);
    for (const p of [att, def]) {
      const cap = b.capitalOf(p);
      const cs = cap ? b.settlement(cap) : null;
      if (!cs) continue;
      for (const id of mine) {
        const s = b.settlement(id);
        if (s && kmBetween(cs.lon, cs.lat, s.lon, s.lat) <= reachKm) return "real";
      }
    }
    return "abstract";
  }

  // ---- lifecycle ----

  declare(att: PolityId, def: PolityId, day: number, mode: WarMode, player: PolityId): WarRec {
    const sh = this.sh;
    const an = sh.shortName(att, day);
    const dn = sh.shortName(def, day);
    const w: WarRec = {
      id: this.nextWarId++,
      name: `Guerra de ${an} contra ${dn}`,
      attackers: [att],
      defenders: [def],
      startDay: day,
      mode,
      score: 0,
      battles: 0,
      occPop: [0, 0],
      capSince: -1,
      tries: 0,
      offerDay: [-1e9, -1e9],
    };
    this.wars.push(w);
    this.pair.set(pairKey(att, def), w.id);
    this.warCount[att]++;
    this.warCount[def]++;
    this.touchWear(att);
    this.touchWear(def);
    const mine = att === player || def === player;
    const atkInfo = sh.polity(att, day);
    const defInfo = sh.polity(def, day);
    const big = (atkInfo?.stage === "kingdom" || atkInfo?.stage === "empire") && (defInfo?.stage === "kingdom" || defInfo?.stage === "empire");
    sh.emit(
      day,
      "warDeclared",
      mine ? 3 : big ? 2 : 1,
      // War declared ON the player pauses (Leis do Tempo "war"); the player's own declaration does not.
      def === player ? "war" : "distant",
      [att, def],
      sh.placeOf(def, day),
      [{ kind: "war", text: `pela terra de ${dn}`, weight: 1 }],
      def === player ? `${an} declara guerra a você` : `Guerra contra ${dn}`,
      `${yearPhrase(day)}, ${sh.fullName(att, day)} declarou guerra a ${sh.fullName(def, day)}.`,
    );
    this.onWarStarted?.(w);
    return w;
  }

  /**
   * End a war. Real wars settle their battlefields/occupation in the war module (`war.endWar`);
   * abstract conquests already moved the land. Starts a truce and records the cooldown.
   */
  end(w: WarRec, cause: PeaceCause, winners: readonly PolityId[], day: number, player: PolityId, playerChose: boolean): void {
    const sh = this.sh;
    const terms: PeaceTerms = cause === "white" || cause === "exhausted" || cause === "extinct" ? "white" : "cede";
    // Settlements of the losing side before the peace: a "cede" that moved none reads as a white peace.
    const b = sh.bridge;
    const losers = winners.length ? (winners.includes(w.attackers[0]) ? w.defenders : w.attackers) : [];
    const before: [number, PolityId][] = [];
    if (terms === "cede" && b && cause !== "conquest") for (const p of losers) for (const sid of b.settlementsOf(p)) before.push([sid, p]);
    // A small realm (1–2 settlements) capitulates by cession but keeps its capital: never annihilated
    // at the table (M3 fix: the dynasty's last realm died in one peace).
    const small = terms === "cede" && b && cause !== "conquest" && w.mode === "real" && losers.length === 1 && winners.length > 0 && b.settlementsOf(losers[0]).length <= SMALL_REALM_SETTLEMENTS;
    if (small && b) {
      const L = losers[0];
      const cap = b.capitalOf(L);
      const occ = sh.ctx.war.occupation;
      let give = 0;
      let giveTo = winners[0];
      for (const sid of b.settlementsOf(L)) {
        if (sid === cap) continue;
        const st = b.settlement(sid);
        if (!st) continue;
        give = sid;
        const o = occ[st.cell];
        if (o && winners.includes(o)) giveTo = o;
      }
      // A band takes no towns (tribute instead, below).
      if (b.stageOf(giveTo) === "band") give = 0;
      sh.ctx.war.endWar(w.id, "white", winners, day);
      if (give && sh.isAlive(L)) {
        const st = b.settlement(give);
        if (st) {
          b.transferSettlement(give, giveTo, day, "peace", true);
          b.pushTransfer({ kind: "stamp", day, polityId: giveTo, fromIds: [L], lon: st.lon, lat: st.lat, radiusKm: 90, eventId: 0 });
        }
      }
      b.addLegitimacy(L, -8);
    } else if (w.mode === "real" && cause !== "conquest") sh.ctx.war.endWar(w.id, terms, winners, day);
    let moved = 0;
    for (const [sid, p] of before) {
      const st = b?.settlement(sid);
      if (st && st.polityId !== p) moved++;
    }
    this.lastCeded = moved;
    let tribute = 0;
    if (terms === "cede" && cause !== "conquest" && !moved && b) {
      // Nothing changed hands (no winner host held a town): the treaty is a white peace in all but name.
      cause = "white";
      // A war with a band (its camp is never annexed) ends in tribute instead (GDD §6c 2026-12-02).
      const L = losers[0];
      const W = winners[0];
      const band = [...losers, ...winners].some((p) => b.stageOf(p) === "band");
      const war = sh.ctx.war as { economy?: (p: PolityId) => { riqueza: number } | null; spendRiqueza?: (p: PolityId, v: number) => boolean; addRiqueza?: (p: PolityId, v: number) => void };
      if (band && L && W && sh.isAlive(L) && sh.isAlive(W) && war.economy && war.spendRiqueza && war.addRiqueza) {
        const has = war.economy(L)?.riqueza ?? 0;
        const amt = Math.floor(Math.min(BAND_TRIBUTE_MAX, Math.max(0, has) * 0.5));
        if (amt > 0 && war.spendRiqueza(L, amt)) {
          war.addRiqueza(W, amt);
          tribute = amt;
        }
      }
    }
    this.lastTribute = tribute;
    const i = this.wars.indexOf(w);
    if (i >= 0) this.wars.splice(i, 1);
    for (const a of w.attackers)
      for (const d of w.defenders) {
        this.pair.delete(pairKey(a, d));
        this.addTruce(a, d, day + TRUCE_YEARS * 365);
      }
    for (const p of [...w.attackers, ...w.defenders]) {
      if (this.warCount[p] > 0) this.warCount[p]--;
      this.lastWarEnd.set(p, day);
    }
    this.offers = this.offers.filter((o) => o.warId !== w.id);
    w.won = winners.slice();
    w.endDay = day;
    this.onWarEnded?.(w, cause);
    const att = w.attackers[0];
    const def = w.defenders[0];
    const mine = w.attackers.includes(player) || w.defenders.includes(player);
    const an = sh.shortName(att, day);
    const dn = sh.shortName(def, day);
    const win = winners[0] ?? 0;
    const lose = win === att ? def : win === def ? att : 0;
    let title = `Paz entre ${an} e ${dn}`;
    let text = `${yearPhrase(day)}, ${sh.fullName(att, day)} e ${sh.fullName(def, day)} selaram a paz`;
    switch (cause) {
      case "white":
        text += ", sem que nenhum dos dois cedesse terra.";
        break;
      case "exhausted":
        text += ", ambos exaustos de uma guerra sem vencedor.";
        break;
      case "cede":
        title = win ? `${sh.shortName(lose, day)} cede terras a ${sh.shortName(win, day)}` : title;
        text += win ? `; ${sh.fullName(lose, day)} cedeu o que ${sh.fullName(win, day)} ocupava.` : ", cada lado com o que ocupava.";
        break;
      case "capitulation":
        title = `${sh.shortName(lose, day)} capitula`;
        text = `${yearPhrase(day)}, vencida após anos de ocupação, ${sh.fullName(lose, day)} capitulou diante de ${sh.fullName(win, day)} e cedeu a terra ocupada.`;
        break;
      case "conquest":
        title = `${sh.shortName(win, day)} submete ${sh.shortName(lose, day)}`;
        text = `${yearPhrase(day)}, a guerra terminou com a submissão de ${sh.fullName(lose, day)} a ${sh.fullName(win, day)}.`;
        break;
      case "extinct":
        text = `${yearPhrase(day)}, a guerra entre ${an} e ${dn} terminou: um dos lados já não existia.`;
        break;
    }
    if (tribute > 0 && win && lose) {
      title = `${sh.shortName(lose, day)} paga tributo a ${sh.shortName(win, day)}`;
      text = `${yearPhrase(day)}, ${sh.fullName(att, day)} e ${sh.fullName(def, day)} selaram a paz: ${sh.fullName(lose, day)} pagou ${tribute} de Riqueza em tributo a ${sh.fullName(win, day)}.`;
    }
    sh.emit(
      day,
      "peace",
      mine ? 3 : 1,
      // A peace the player did not choose in that very order is worth a pause (Leis "war").
      mine && !playerChose ? "war" : "distant",
      [att, def],
      sh.placeOf(def, day),
      [{ kind: "treaty", text: cause === "white" ? "paz branca" : "cessão do ocupado", weight: 1 }],
      title,
      text,
    );
  }

  /**
   * M5 alliances (GDD §6c): `p` enters war `w` on `side` (0 attackers, 1 defenders). Refused (false) if
   * already a belligerent, at war with someone of its own side, or under truce with a lead enemy.
   * A belligerent of a joined war reads `atWar` with every member of the other side.
   */
  joinWar(w: WarRec, p: PolityId, side: 0 | 1, day: number, player: PolityId): boolean {
    if (!p || w.attackers.includes(p) || w.defenders.includes(p) || !this.sh.isAlive(p)) return false;
    const mine = side === 0 ? w.attackers : w.defenders;
    const foes = side === 0 ? w.defenders : w.attackers;
    for (const f of foes) if (this.pair.has(pairKey(p, f))) return false;
    for (const m of mine) if (this.pair.get(pairKey(p, m))) return false;
    if (this.hasTruce(p, foes[0], day)) return false;
    mine.push(p);
    for (const f of foes) this.pair.set(pairKey(p, f), w.id);
    this.warCount[p]++;
    this.touchWear(p);
    if (p === player && w.mode !== "real") w.mode = "real";
    const sh = this.sh;
    const lead = mine[0];
    const enemy = foes[0];
    sh.emit(
      day,
      "allianceCall",
      p === player || lead === player || foes.includes(player) ? 3 : 1,
      foes.includes(player) ? "war" : "distant",
      [p, lead, enemy],
      sh.placeOf(p, day),
      [{ kind: "war", text: "chamado da aliança", weight: 1 }],
      `${sh.shortName(p, day)} entra na guerra`,
      `${yearPhrase(day)}, ${sh.fullName(p, day)} honrou a aliança com ${sh.fullName(lead, day)} e entrou na guerra contra ${sh.fullName(enemy, day)}.`,
    );
    return true;
  }

  addTruce(a: PolityId, b: PolityId, until: number): void {
    const lo = Math.min(a, b);
    const hi = Math.max(a, b);
    for (const t of this.truces)
      if (t.a === lo && t.b === hi) {
        t.until = Math.max(t.until, until);
        return;
      }
    this.truces.push({ a: lo, b: hi, until });
  }

  private touchWear(p: PolityId): void {
    if (this.wearList.includes(p)) return;
    this.wearList.push(p);
    this.wearList.sort((x, y) => x - y);
  }

  // ---- offers ----

  offer(warId: number, from: PolityId, to: PolityId, terms: PeaceTerms, day: number, toPlayer: boolean): PeaceOffer {
    const o: PeaceOffer = {
      id: this.nextOfferId++,
      warId,
      from,
      to,
      terms,
      day,
      expiresDay: day + (toPlayer ? OFFER_PLAYER_DAYS : OFFER_AI_DAYS),
    };
    this.offers.push(o);
    const w = this.war(warId);
    if (w) {
      const od = w.offerDay ?? (w.offerDay = [-1e9, -1e9]);
      od[w.attackers.includes(from) ? 0 : 1] = day;
    }
    if (toPlayer) this.decisionPending = true;
    return o;
  }

  /** Day of the last offer made by p's side in w (−1e9 = never). */
  lastOfferBy(w: WarRec, p: PolityId): number {
    const od = w.offerDay;
    return od ? od[w.attackers.includes(p) ? 0 : 1] : -1e9;
  }

  /** Weariness from losses (crown, monthly): capped per month. */
  addWear(p: PolityId, v: number): void {
    if (!(p > 0 && p <= MAX_POLITY_ID) || !(v > 0)) return;
    this.wear[p] = Math.min(1, this.wear[p] + Math.min(WEAR_LOSS_MAX_MONTH, v));
    this.touchWear(p);
  }

  /** Score from the point of view of `p` (positive = p's side winning). */
  scoreFor(w: WarRec, p: PolityId): number {
    return w.attackers.includes(p) ? w.score : -w.score;
  }

  /**
   * The AI rule for answering an offer (§2.8, M2a-1 numbers): war score (battles + field balance,
   * later occupation) and weariness decide.
   * - white: taken by the side that is losing, by both sides in a stalemate (|score| < 20 after a
   *   year), by a weary side that is not clearly winning, and by anyone after TIRED_DAYS;
   * - cede ("Ceder o ocupado"): taken by the side that gains (winners = side ahead), by a side
   *   ≥ 35 behind, ≥ 20 behind and weary, or whose capital is occupied.
   */
  aiAccepts(o: PeaceOffer, day: number): boolean {
    const w = this.war(o.warId);
    if (!w) return false;
    const me = o.to;
    const forMe = this.scoreFor(w, me);
    const age = day - w.startDay;
    const wear = this.wear[me];
    if (o.terms === "white") {
      if (forMe <= -ASK_WHITE_SCORE) return true;
      if (forMe < 0 && age >= PEACE_MIN_AGE_DAYS) return true;
      if (forMe < STALEMATE_SCORE && age >= STALEMATE_DAYS) return true;
      if (wear >= WEARY && forMe < DEMAND_CEDE_SCORE) return true;
      // Exhausted: even a winner takes a white peace unless it is close to dictating terms.
      if (wear >= EXHAUSTED_WEAR && forMe < CAPITULATION_HELD_SCORE) return true;
      return age >= TIRED_DAYS;
    }
    if (winnersOf(this, w).includes(me)) return true;
    if (-forMe >= ACCEPT_CEDE_SCORE) return true;
    if (-forMe >= ACCEPT_CEDE_TIRED && wear >= WEARY / 2) return true;
    if (-forMe >= ACCEPT_CEDE_HELD && this.capitalHeld?.(w, me, day)) return true;
    return this.capitalOccupied(me, w) || age > ABSTRACT_MAX_DAYS;
  }

  /**
   * What the AI side of `p` proposes in war `w` today (null = keep fighting). `canTake(side)` = a host
   * of that side (0 attackers, 1 defenders) stands within its ZOC of an enemy settlement, so a cession
   * would move something (M2a-1 cession = settlements inside the winner's ZOC, §2.8).
   */
  aiProposal(w: WarRec, p: PolityId, day: number, canTake: (side: 0 | 1) => boolean, toPlayer = false): PeaceTerms | null {
    const age = day - w.startDay;
    if (age < OFFER_MIN_AGE_DAYS || day - this.lastOfferBy(w, p) < (toPlayer ? OFFER_PLAYER_COOLDOWN_DAYS : OFFER_COOLDOWN_DAYS)) return null;
    if (age < (w.battles > 0 ? PEACE_MIN_AGE_DAYS : PEACE_NO_BATTLE_DAYS) && !this.anyCapitalOccupied(w)) return null;
    const mySide: 0 | 1 = w.attackers.includes(p) ? 0 : 1;
    const forMe = this.scoreFor(w, p);
    const wear = this.wear[p];
    if (forMe >= DEMAND_CEDE_SCORE && (canTake(mySide) || age >= 2 * 365)) return "cede";
    if (forMe <= -SURRENDER_CEDE_SCORE && canTake(mySide === 0 ? 1 : 0)) return "cede";
    // Beaten (a lost battle with its host broken weighs ~−50) or tired: ask for a white peace.
    if (forMe <= -ASK_WHITE_SCORE && (forMe <= -DEMAND_CEDE_SCORE || age >= 90 || wear >= 0.15)) return "white";
    if (Math.abs(forMe) < STALEMATE_SCORE && age >= 2 * STALEMATE_DAYS) return "white";
    if (wear >= WEARY && forMe < 25) return "white";
    // Exhausted (§2.8 weariness): a realm bled white asks for terms short of a clear win.
    if (wear >= EXHAUSTED_WEAR && forMe < DEMAND_CEDE_SCORE) return "white";
    if (age >= TIRED_DAYS && forMe < DEMAND_CEDE_SCORE) return "white";
    return null;
  }

  /** A lead belligerent's capital is occupied (peace may come early: the war is decided). */
  private anyCapitalOccupied(w: WarRec): boolean {
    return this.capitalOccupied(w.attackers[0], w) || this.capitalOccupied(w.defenders[0], w);
  }

  /** Every settlement of p is occupied by an enemy (real wars; M2a-2 occupation overlay). */
  allOccupied(p: PolityId): boolean {
    const b = this.sh.bridge;
    if (!b || !p) return false;
    const ids = b.settlementsOf(p);
    if (!ids.length) return false;
    const occ = this.sh.ctx.war.occupation;
    for (const sid of ids) {
      const s = b.settlement(sid);
      if (!s) continue;
      const o = occ[s.cell];
      if (o === 0 || o === p) return false;
    }
    return true;
  }

  capitalOccupied(p: PolityId, w: WarRec): boolean {
    const b = this.sh.bridge;
    if (!b || w.mode !== "real") return false;
    const cap = b.capitalOf(p);
    const s = cap ? b.settlement(cap) : null;
    if (!s) return false;
    const occ = this.sh.ctx.war.occupation[s.cell];
    return occ !== 0 && occ !== p;
  }

  /** War score of a real war from today's field: the war module's raw score + the field balance. */
  refreshScore(w: WarRec, day: number): void {
    const raw = clampScore(this.sh.ctx.war.warScore(w.id, w.attackers, w.defenders));
    w.raw = raw;
    // Wars sheet battle counter (sim-war tally; deterministic, same cadence as the score).
    // Perf: the cheap tally read (warStats also scans held settlements and occupied cells).
    const wr = this.sh.ctx.war as {
      warBattles?: (war: number) => number;
      warStats?: (war: number, a: readonly PolityId[], d: readonly PolityId[]) => { battles: number };
    };
    if (wr.warBattles) w.battles = wr.warBattles(w.id);
    else if (wr.warStats) w.battles = wr.warStats(w.id, w.attackers, w.defenders).battles;
    let bal = 0;
    const st = this.strength ? this.strength(w, day) : null;
    if (st && st[0] + st[1] > 0) bal = (st[0] - st[1]) / (st[0] + st[1]);
    const ramp = Math.min(1, (day - w.startDay) / BALANCE_RAMP_DAYS);
    // Quantized so the checksum fold (×100) never meets float noise.
    w.score = clampScore(Math.round((raw + BALANCE_WEIGHT * bal * ramp) * 100) / 100);
  }

  /**
   * Daily (crown.daily, only while offers exist): AI realms answer the PLAYER's offers
   * OFFER_FROM_PLAYER_ANSWER_DAYS after they were made, on a fresh score. Fixed order: offers by id.
   */
  answerPlayerOffers(day: number, player: PolityId): void {
    if (!player || !this.offers.length) return;
    for (const o of this.offers.slice()) {
      if (o.from !== player || o.to === player || day - o.day < OFFER_FROM_PLAYER_ANSWER_DAYS) continue;
      const w = this.war(o.warId);
      if (!w) continue;
      if (w.mode === "real") this.refreshScore(w, day);
      const accept = this.aiAccepts(o, day);
      this.offers.splice(this.offers.indexOf(o), 1);
      if (accept) this.end(w, o.terms === "white" ? "white" : "cede", o.terms === "cede" ? winnersOf(this, w) : [], day, player, false);
    }
  }

  // ---- monthly bookkeeping (§2.8) ----

  /** Score, weariness, capitulation, offer expiry, AI answers, truce expiry. Returns wars to end. */
  monthly(day: number, player: PolityId, abstractConquest: ((att: PolityId, def: PolityId, day: number) => boolean) | null): void {
    const sh = this.sh;
    // Weariness.
    for (const p of this.wearList) {
      if (this.warCount[p] > 0) this.wear[p] = Math.min(1, this.wear[p] + WEAR_PER_MONTH);
      else this.wear[p] = Math.max(0, this.wear[p] - WEAR_RECOVERY);
    }
    this.wearList = this.wearList.filter((p) => this.wear[p] > 0 || this.warCount[p] > 0);
    // Wars (copy: ending a war splices the list).
    for (const w of this.wars.slice()) {
      const att = w.attackers[0];
      const def = w.defenders[0];
      if (!sh.isAlive(att) || !sh.isAlive(def)) {
        this.end(w, "extinct", sh.isAlive(att) ? [att] : sh.isAlive(def) ? [def] : [], day, player, false);
        continue;
      }
      if (w.mode === "real") {
        this.refreshScore(w, day);
        const loserSide = w.score > 0 ? w.defenders : w.attackers;
        const loser = loserSide[0];
        if (w.score !== 0 && this.allOccupied(loser)) {
          this.end(w, "capitulation", w.score > 0 ? w.attackers : w.defenders, day, player, false);
          continue;
        }
        const held = w.score !== 0 && this.capitalOccupied(loser, w);
        const capScore = held ? CAPITULATION_HELD_SCORE : CAPITULATION_SCORE;
        const capDays = held ? CAPITULATION_HELD_DAYS : CAPITULATION_DAYS;
        if (Math.abs(w.score) >= capScore) {
          if (w.capSince < 0) w.capSince = day;
          else if (day - w.capSince >= capDays) {
            this.end(w, "capitulation", w.score > 0 ? w.attackers : w.defenders, day, player, false);
            continue;
          }
        } else w.capSince = -1;
        if (day - w.startDay >= REAL_MAX_DAYS) {
          this.end(w, "exhausted", [], day, player, false);
          continue;
        }
      } else {
        // Abstract (§2.14): the decisive M1 conquest roll runs once a month per war, on the war's own
        // day of the month (dailyAbstract: spread over the days, so crown.monthly stays light).
        void abstractConquest;
        if (day - w.startDay >= ABSTRACT_MAX_DAYS) {
          this.end(w, "exhausted", [], day, player, false);
          continue;
        }
        w.score = clampScore(Math.floor(((day - w.startDay) / ABSTRACT_MAX_DAYS) * 20));
      }
    }
    // Offers: AI answers (offers to an AI realm), expiry.
    for (const o of this.offers.slice()) {
      const w = this.war(o.warId);
      if (!w) continue;
      if (o.to !== player) {
        if (o.from === player) continue; // answered by answerPlayerOffers (crown.daily)
        if (day <= o.day) continue; // answered next month at the earliest
        const accept = this.aiAccepts(o, day);
        this.offers.splice(this.offers.indexOf(o), 1);
        if (accept) this.end(w, o.terms === "white" ? "white" : "cede", o.terms === "cede" ? winnersOf(this, w) : [], day, player, false);
        continue;
      }
      if (day > o.expiresDay) this.offers.splice(this.offers.indexOf(o), 1);
    }
    // Truces.
    if (this.truces.some((t) => t.until <= day)) this.truces = this.truces.filter((t) => t.until > day);
  }

  /**
   * Abstract wars (§2.14): each war rolls the M1 conquest once every 30 days, phased by its start day
   * (same odds as the old monthly roll; the cost is spread over the month). Called from crown.daily.
   */
  dailyAbstract(day: number, player: PolityId, abstractConquest: ((att: PolityId, def: PolityId, day: number) => boolean) | null): void {
    if (!abstractConquest || !this.wars.length) return;
    const sh = this.sh;
    for (let i = 0; i < this.wars.length; i++) {
      const w = this.wars[i];
      // A war of independence has its own monthly roll (crown/rising.ts: the crown crushing the rising).
      if (w.mode !== "abstract" || w.rising || day <= w.startDay || (day - w.startDay) % ABSTRACT_ROLL_DAYS !== 0) continue;
      const att = w.attackers[0];
      const def = w.defenders[0];
      if (!sh.isAlive(att) || !sh.isAlive(def)) continue;
      w.tries++;
      sh.dirtyPolities();
      if (abstractConquest(att, def, day)) {
        w.score = 100;
        sh.dirtyPolities();
        this.end(w, "conquest", [att], day, player, false);
        i--;
      }
    }
  }

  /** War intents need this long before a declaration (exported for the AI). */
  static readonly INTENT_DAYS = AI_WAR_INTENT_MIN_DAYS;

  // ---- checksum / codec ----

  checksum(h: number): number {
    for (const w of this.wars) {
      h = fnvWord(h, w.id);
      for (const a of w.attackers) h = fnvWord(h, a);
      for (const d of w.defenders) h = fnvWord(h, d | 0x10000);
      h = fnvWord(h, w.startDay);
      h = fnvWord(h, (w.mode === "real" ? 1 : 0) | (w.tries << 1));
      h = fnvWord(h, Math.round(w.score * 100) | 0);
      h = fnvWord(h, w.capSince | 0);
      if (w.rising) h = fnvWord(h, w.rising.id | 0x40000);
    }
    for (const t of this.truces) {
      h = fnvWord(h, t.a);
      h = fnvWord(h, t.b);
      h = fnvWord(h, t.until);
    }
    for (const o of this.offers) {
      h = fnvWord(h, o.id);
      h = fnvWord(h, o.warId);
      h = fnvWord(h, o.from);
      h = fnvWord(h, o.to);
      h = fnvWord(h, o.terms === "white" ? 1 : 2);
      h = fnvWord(h, o.expiresDay);
    }
    for (const p of this.wearList) {
      h = fnvWord(h, p);
      h = fnvWord(h, Math.round(this.wear[p] * 10000));
    }
    return h;
  }

  get empty(): boolean {
    return !this.wars.length && !this.truces.length && !this.offers.length && !this.wearList.length && this.nextWarId === 1;
  }

  save(w: StateWriter): void {
    writeJson(w, {
      wars: this.wars,
      truces: this.truces,
      offers: this.offers,
      nextWarId: this.nextWarId,
      nextOfferId: this.nextOfferId,
      wear: this.wearList.map((p) => [p, this.wear[p]]),
      lastWarEnd: [...this.lastWarEnd].sort((a, b) => a[0] - b[0]),
      decisionPending: this.decisionPending,
    });
  }

  load(r: StateReader): void {
    const s = readJson<{
      wars: WarRec[];
      truces: TruceRec[];
      offers: PeaceOffer[];
      nextWarId: number;
      nextOfferId: number;
      wear: [number, number][];
      lastWarEnd: [number, number][];
      decisionPending: boolean;
    }>(r);
    this.wars = s.wars;
    this.truces = s.truces;
    this.offers = s.offers;
    this.nextWarId = s.nextWarId;
    this.nextOfferId = s.nextOfferId;
    this.wear.fill(0);
    this.wearList = [];
    for (const [p, v] of s.wear) {
      this.wear[p] = Math.fround(v);
      this.wearList.push(p);
    }
    this.lastWarEnd.clear();
    for (const [p, d] of s.lastWarEnd) this.lastWarEnd.set(p, d);
    this.decisionPending = s.decisionPending;
    this.pair.clear();
    this.warCount.fill(0);
    // One count per belligerent per war (M5 alliances: a war can have several members on each side).
    for (const w of this.wars) {
      for (const a of w.attackers) for (const d of w.defenders) this.pair.set(pairKey(a, d), w.id);
      for (const a of w.attackers) this.warCount[a]++;
      for (const d of w.defenders) this.warCount[d]++;
    }
  }
}

function clampScore(v: number): number {
  return v > 100 ? 100 : v < -100 ? -100 : v;
}

/** Winners of a "cede" peace: the side ahead on score (both sides keep what they occupy). */
export function winnersOf(d: Diplomacy, w: WarRec): PolityId[] {
  void d;
  return w.score >= 0 ? w.attackers.slice() : w.defenders.slice();
}
