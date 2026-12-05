/**
 * The crown (docs/M2-SPEC.md §2, §3.1, §6): order dispatch + validation + replay log, diplomacy
 * (wars real/abstract, peace offers, truces, weariness), the player's dynasty, and the war AI host.
 * Owned by sim-crown.
 *
 * One validator for everyone: player orders (logged) and AI orders (not logged) go through the same
 * checks; unit/economy orders end in `war.applyOrder`. Spectator mode (no dynasty): nothing runs and
 * nothing is folded into the checksum, so the M1 history stays bit-identical.
 */
import { minHostMen } from "../war/units";
import {
  ARMY_FLAG,
  MAX_WARS_WORLD,
  MIN_ARMY_MEN,
  SETTLEMENT_FLAG,
  SIM_CELLS,
  SIM_W,
  type BattleInfo,
  type CrownApi,
  type CrownContext,
  type DynastyInfo,
  type Order,
  type OrderEnvelope,
  type OrderRecord,
  type OrderRejectReason,
  type OrderResult,
  type PolityId,
  type StateCodec,
} from "../types";
import { createWarAi, type AiHost, type WarAiApi } from "../ai";
import type { AiArmy } from "../ai/host";
import { fnvWord } from "../world/math";
import { kmBetween } from "../society/dmath";
import { readJson, writeJson } from "../save/codec";
import { sanitizeCustomCiv } from "./customCiv";
import type { CustomCivSpec } from "../crownTypes";
import { CrownShared, monthOf, yearPhrase } from "./shared";
import { Diplomacy, OFFER_FROM_PLAYER_ANSWER_DAYS, PLAYER_BREATH_YEARS, WEAR_LOSS, winnersOf, type WarRec } from "./diplomacy";
import { Dynasty } from "./dynasty";
import { MarchReach } from "./reach";
import { isDevScenarioOrder, runDevScenario, type DevScenarioOrder } from "./devScenario";
import { Divine } from "./divine";
import { Realms, type RealmStats } from "./realm";
import { Risings } from "./rising";
import { DAYS_PER_YEAR, START_YEAR_AS } from "../../core/types";
import { deathHazard } from "./dynasty";
import type { KnownIntent } from "../lume/types";
import { DIPLO_TREATIES, REL_JOIN_WAR, REL_REFUSE_CALL, REL_REFUSE_PROPOSAL, Relations, TREATY_BREAK_HIT, TREATY_NAME, type DiploSnapshot, type DiploTreaty } from "./relations";
import { Ranking, type RankEntry } from "./ranking";
import { CALL_TO_ARMS_KEY, Events, PACT_OFFER_KEY, type EventRec, type PendingEventView } from "./events";

/** M5 (sim-diplo): hooks Simulation installs (sim-explore reveal/knows, ranking inputs). */
export interface DiploHooks {
  /** sim-explore: reveal all of `target`'s territory to `viewer` (treaty / war). */
  reveal?(viewer: PolityId, target: PolityId): void;
  /** sim-explore: `viewer` has discovered `target`. Default: true. */
  knows?(viewer: PolityId, target: PolityId): boolean;
  /** Ranking inputs (defaults: 0 / legitimacy·cohesion / population). */
  ideas?(p: PolityId): number;
  navy?(p: PolityId): number;
  living?(p: PolityId): number;
  economy?(p: PolityId): number;
}

/** The lume module as the crown sees it (attachLume; Simulation owns it). */
export interface CrownLumeView {
  snapshot(viewer: PolityId, day: number): { heroes: { id: number; polityId: PolityId; armyId: number; alive: boolean }[] };
  applyOrder(order: Order & { kind: "assignHero" | "prophecy" }, day: number): { ok: boolean; reason?: OrderRejectReason; createdId?: number };
  recordDeed?(armyId: number, polityId: PolityId, kind: "battle" | "siege" | "city" | "rascunho", day: number, lon: number, lat: number, place: string): unknown;
  armyGone?(armyId: number, day: number, destroyed: boolean): void;
}
/** AI: chance per year that an eligible realm proclaims its ruler Rei-Nume; heroes are attached yearly. */
const AI_DIVINE_CHANCE = 0.08;
/** AI: yearly chance a Nascente-holding realm asks for a Profecia (PROPOSED, cheap: one roll per holder). */
const AI_PROPHECY_CHANCE = 0.05;
/** The oath may be sworn from the last year before the Silêncio on (Year 0 = START_YEAR_AS years in). */
const SILENCE_OATH_DAY = (START_YEAR_AS - 1) * DAYS_PER_YEAR;

type Res = Omit<OrderResult, "seq" | "beforeDay">;
const rej = (reason: OrderRejectReason): Res => ({ ok: false, reason });
const OK: Res = { ok: true };
/** Harness-only counters (never saved, never read by the sim): AI orders refused, by "kind:reason". */
export const aiOrderStats = { refused: {} as Record<string, number> };

/** Headless-bot order sequence numbers live far from the client's (1, 2, …). */
const BOT_SEQ0 = 1_000_000_000;
/** The bot moves its band camp every this many years (band → tribe needs good land). */
const BOT_CAMP_YEARS = 2;

/** Harness metrics (not sim state that matters: never folded; saved so a resumed run keeps counting). */
export interface CrownStats {
  warsReal: number;
  warsAbstract: number;
  peaces: Record<string, number>;
  /** Day the dynasty's realm first reached tribe (−1 = not yet). */
  bandToTribeDay: number;
  /** Peace offers made (real wars), by terms; and those made to the player (letters). */
  offers?: { white: number; cede: number; toPlayer: number };
  /** Start day of the first war with the dynasty's realm as a belligerent (§12: ≤ 100 years after founding). */
  firstPlayerWarDay?: number;
  /** M3: civil wars, marriages, unions, federations, independences. */
  realm?: RealmStats;
  /** M5: allies' answers to calls to arms. */
  allyCalls?: { joined: number; refused: number };
}

/** The crown with the worker/harness-side extras (Simulation types it this way). */
export interface CrownImpl extends CrownApi {
  readonly codec: StateCodec;
  readonly ai: WarAiApi;
  /** Headless bot: the war AI plays the player's realm (orders queued, applied logged before the next day). */
  setBot(on: boolean): void;
  readonly bot: boolean;
  /**
   * Apply the bot's queued orders before `beforeDay` (Simulation, end of each day). `after` runs after
   * each applied order (Simulation.afterOrder), exactly as the replay path does for the same order.
   */
  flushBot(beforeDay: number, after?: (order: Order) => void): void;
  /** Queue a bot order for the player's realm (logged when flushed). */
  submitBot(order: Order): void;
  /** A decision for the player appeared since the last call (exact halt; fixed pause). */
  takeDecisionHalt(): boolean;
  /** Restore the order log of a checkpoint (save/resume). */
  restoreLog(log: readonly OrderRecord[]): void;
  /**
   * View deltas the AI consumed while reading the war module (war.armies() sends a unit's name only
   * once; war.battles() hands out an ended battle only once): the snapshot writer merges them back.
   */
  takeViewDeltas(): { names: Map<number, string>; ended: BattleInfo[] };
  stats(): CrownStats;
  /** March-neighbours of the player's realm (option (b); harness + snapshot). */
  readonly reach: MarchReach;
  /** M2b: intents a Profecia of `polity` may see (lume deps.knownIntents). */
  knownIntents(polity: PolityId, day: number): readonly KnownIntent[];
  /** M2b: the lume module (Simulation calls it once after createLume): AI heroes + dev scenarios. */
  attachLume(l: CrownLumeView): void;
  /** M2b: Rei-Nume / Mandato / Juramento state. */
  readonly divine: Divine;
  /** M3: AI letters to the player (snapshot `proposals` / `civilWar`; null = none ever sent). */
  letters(day: number): ReturnType<Realms["view"]> | null;
  // ---- M5 diplomacy, ranking, events (sim-diplo) ----
  /** Own land, war, open borders or alliance (sim-units movement; render). */
  canEnter(a: PolityId, b: PolityId): boolean;
  isAlly(a: PolityId, b: PolityId): boolean;
  /** M5 Passada B: fleets of `a` may repair/resupply in `b`'s ports (own, alliance or portShare). */
  canUsePort(a: PolityId, b: PolityId): boolean;
  /** M5 Passada B (perf): every realm b with canUsePort(a, b) for b ≠ a (alliance or portShare), ascending. */
  portPartners(a: PolityId): readonly PolityId[];
  /** The player's diplomacy view (relations, treaties, envoy, allies); null before a dynasty. */
  diploView(day: number): DiploSnapshot | null;
  /** Ranking of powers for the viewer (known flags from sim-explore) and the viewer's entry. */
  rankingView(viewer: PolityId, day: number): { ranking: RankEntry[]; myRank: RankEntry | null };
  /** The pending decision event of the player (null = none). */
  pendingEvent(day: number): PendingEventView | null;
  setDiploHooks(h: DiploHooks): void;
  readonly relations: Relations;
}

export function createCrown(ctx: CrownContext): CrownImpl {
  const sh = new CrownShared(ctx);
  const dip = new Diplomacy(sh);
  const dyn = new Dynasty(sh);
  const reach = new MarchReach(sh);
  const div = new Divine(sh);
  let lumeMod: CrownLumeView | null = null;
  const realms = new Realms(sh, dip);
  /** GDD §6f: wars of independence of the society's risings (crown/rising.ts). */
  const risings = new Risings(sh, dip);
  /** One M1 conquest roll (abstract wars; allocated once, called from crown.daily). */
  const abstractRoll = (a: PolityId, d: PolityId, dd: number): boolean => ctx.bridge?.abstractConquest?.(a, d, dd) ?? false;
  dyn.onCrowned = (p, day) => {
    div.onSuccession(p, day, true);
    // M3: a weak succession may be contested (Guerra de Sucessão).
    // The player's ruler hears the pretender first (ultimatum letter); a delegated realm fights at once.
    // The headless bot takes the letter path too and answers it with a logged order: `bot` is not in the
    // order log, so branching on it here would break replay (run C replays with the bot off).
    if (ctx.bridge) {
      if (p === dyn.polityId && !realmDelegated) realms.offerUltimatum(p, day);
      else realms.civilWar(p, day, dyn.polityId);
    }
  };
  // Letters to the player: the headless bot answers through the logged path; a delegated realm at once.
  realms.onLetter = (id, kind, day) => {
    const p = playerPolity();
    if (!p) return;
    if (!bot && !realmDelegated) {
      dip.decisionPending = true;
      return;
    }
    const yes = sh.rngFor("letterAnswer", p, id, day).chance(0.6);
    const order: Order =
      kind === "proposal"
        ? { kind: "answerProposal", polityId: p, proposalId: id, accept: yes }
        : { kind: "civilWar", polityId: p, civilWarId: id, choice: yes ? "concede" : "fight" };
    if (bot) botQueue.push(order);
    else applyAi(order, day, true);
  };
  let log: OrderRecord[] = [];
  let bot = false;
  /** M2a-3 "Delegar o reino": the AI runs the player's realm through the unlogged AI path (forPlayer). */
  let realmDelegated = false;
  let botQueue: Order[] = [];
  let botSeq = BOT_SEQ0;
  let borderSet = new Set<number>();
  /** Rolling scan: 1/12 of the rows per month into borderAcc; swapped in every 12 months. */
  let borderAcc = new Set<number>();
  let borderPart = 0;
  let borderDay = -1;
  let armiesDay = -1;
  let armiesList: readonly AiArmy[] = [];
  /** war.armiesLite (pooled ArmyAi rows, no view deltas); falls back to the full snapshot list. */
  const armiesLite = (ctx.war as { armiesLite?: (viewer: number) => readonly AiArmy[] }).armiesLite;
  let viewNames = new Map<number, string>();
  let viewEnded: BattleInfo[] = [];
  let lastCamp = -1e9;
  /** Weariness from losses (§2.8): each army's men at the last monthly, [polity, men] by army id. */
  let lastMen = new Map<number, [number, number]>();
  const stats: CrownStats = { warsReal: 0, warsAbstract: 0, peaces: {}, bandToTribeDay: -1 };
  const nbScratch = new Set<number>();

  const playerPolity = () => dyn.polityId;
  /**
   * A band's camp. SettlementView.flags may lack the mobile bit (the society adds it only when writing
   * snapshot blocks), so a settlement of a band realm counts as its camp too.
   */
  const isCamp = (flags: number, polity: PolityId) => (flags & SETTLEMENT_FLAG.mobile) !== 0 || ctx.bridge?.stageOf(polity) === "band";
  // M3 (user decision 2026-12-02): the world keeps warring after the dynasty's extinction.
  const warsEnabled = () => !!dyn.rec && !!ctx.bridge;

  const host: AiHost = {
    seaWars: true, // M5 Passada B: overseas wars (GDD §6c, campanhas ultramar)
    sh,
    dip,
    dyn,
    get warsEnabled() {
      return warsEnabled();
    },
    get bot() {
      return bot;
    },
    get realmDelegated() {
      return realmDelegated && !bot && !!playerPolity();
    },
    get playerPolity() {
      return playerPolity();
    },
    submit: (order, day, forPlayer) => applyAi(order, day, !!forPlayer),
    submitBot: (order) => {
      botQueue.push(order);
    },
    armiesToday(day) {
      if (day !== armiesDay) {
        armiesDay = day;
        if (armiesLite) armiesList = armiesLite(0);
        else {
          const full = ctx.war.armies(0);
          for (const a of full) if (a.name) viewNames.set(a.id, a.name);
          armiesList = full;
        }
      }
      return armiesList;
    },
    battles() {
      const list = ctx.war.battles();
      for (const b of list) if (b.state === "ended") viewEnded.push(b);
      return list;
    },
    borders() {
      // Built by borderMonth (a full scan on the first month wars are enabled, then the rolling
      // scan): never lazily here, so its schedule does not depend on who asks first.
      return borderSet;
    },
    reach,
    // Same "cooldown" rules declareWar applies (marriage, the dynasty's breathing truce / one front),
    // so an AI intent is never held a whole year only to be refused at the declaration.
    warBlocked: (att, def, day) => realms.married(att, def) || rel.isAlly(att, def) || (def === playerPolity() && playerBreathing(day, true)),
  };
  const ai = createWarAi(host);
  // M3: after extinction the war LOD stays anchored on the line's last realm (while it lives).
  dip.lodAnchor = () => {
    const r = dyn.rec;
    return r && r.status === "extinct" && sh.isAlive(r.polityId) ? r.polityId : 0;
  };
  dip.lodPoint = () => {
    const r = dyn.rec;
    return r && r.status === "extinct" && r.lastLon !== undefined ? { lon: r.lastLon, lat: r.lastLat ?? 0 } : null;
  };
  dip.onWarStarted = (w) => {
    if (w.mode === "real") stats.warsReal++;
    else stats.warsAbstract++;
    const p = playerPolity();
    if (p && stats.firstPlayerWarDay === undefined && (w.attackers.includes(p) || w.defenders.includes(p))) stats.firstPlayerWarDay = w.startDay;
    ai.wake([...w.attackers, ...w.defenders]);
    realms.onWar(w.attackers[0], w.defenders[0], w.startDay, playerPolity());
    diploOnWar(w);
  };
  // M3: rebels and league allies go to war without the Autoridade charge (still capped worldwide).
  const declareRebel = (att: PolityId, def: PolityId, day: number, rebel?: boolean): WarRec | null => {
    if (!sh.isAlive(att) || !sh.isAlive(def) || dip.atWar(att, def) || dip.wars.length >= MAX_WARS_WORLD + 4) return null;
    const p0 = playerPolity();
    // Truces hold for leagues too; a pretender's rising is the only war that ignores them.
    if (!rebel && (dip.hasTruce(att, def, day) || (def === p0 && playerBreathing(day)))) return null;
    const w = dip.declare(att, def, day, dip.lodMode(att, def, p0, day), p0);
    sh.dirtyPolities();
    return w;
  };
  realms.declare = declareRebel;
  dip.onWarEnded = (w, cause) => {
    stats.peaces[cause] = (stats.peaces[cause] ?? 0) + 1;
    if (w.rising) risings.ended(w, cause);
  };
  risings.declare = declareRebel;
  risings.submit = (order, day) => {
    applyAi(order, day, false);
  };

  // ---------------------------------------------------------------------------------------------
  // M5 diplomacy (sim-diplo): relations, treaties, alliances (call to arms), ranking, decision events
  // ---------------------------------------------------------------------------------------------

  const rel = new Relations(sh);
  const ranking = new Ranking();
  const events = new Events(sh);
  let hooks: DiploHooks = {};
  let diploCache: { key: string; view: DiploSnapshot } | null = null;
  let rankCache: { key: string; view: { ranking: RankEntry[]; myRank: RankEntry | null } } | null = null;
  /** warId·65536 + ally: allies that already answered a call for that war (no second call). */
  let calledAllies: number[] = [];
  // sim-explore's knowledge (world.fog, deterministic sim state); hooks override (tests / stand-ins).
  const fogApi = () => (ctx.world as { fog?: import("../world/fog").FogApi }).fog ?? null;
  const knows = (a: PolityId, b: PolityId) => {
    if (!a || !b || a === b) return true;
    if (hooks.knows) return hooks.knows(a, b);
    const f = fogApi();
    return f ? f.knows(a, b) : true;
  };
  const reveal = (viewer: PolityId, target: PolityId) => {
    if (!viewer || !target || viewer === target) return;
    if (hooks.reveal) hooks.reveal(viewer, target);
    else fogApi()?.revealPolity(viewer, target);
  };
  const canEnter = (a: PolityId, b: PolityId) => !a || !b || a === b || dip.atWar(a, b) || (rel.treatyMask(a, b) & 6) !== 0;
  rel.enemies = (p) => dip.enemiesOf(p, false, []);
  rel.host = {
    borders: () => host.borders(0),
    married: (a, b) => realms.married(a, b),
    atWar: (a, b) => dip.atWar(a, b),
    hasTruce: (a, b, day) => dip.hasTruce(a, b, day),
    player: () => playerPolity(),
    aiForPlayer: () => realmDelegated,
    reveal,
    // GDD §6h.1 "Mapa conhecido da IA": map sharing merges known maps; its worth in the AI's eyes.
    shareMaps: (a, b) => void fogApi()?.shareLand?.(a, b),
    mapGain: (of, from) => fogApi()?.landGain?.(of, from) ?? 0,
    submit(kind, from, to, treaty, day) {
      const order: Order =
        kind === "improve"
          ? { kind: "improveRelations", polityId: from, targetId: to }
          : kind === "propose"
            ? { kind: "proposePact", polityId: from, targetId: to, treaty: treaty! }
            : { kind: "breakPact", polityId: from, targetId: to, treaty: treaty! };
      applyAi(order, day, from === playerPolity());
    },
  };
  events.host = {
    neighbour(p, day, atWarOnly, salt) {
      const nb: PolityId[] = [];
      for (const k of host.borders(day)) {
        const lo = Math.floor(k / 65536);
        const hi = k % 65536;
        const o = lo === p ? hi : hi === p ? lo : 0;
        if (!o || !sh.isAlive(o) || dip.atWar(p, o)) continue;
        if (atWarOnly && !dip.warsOf(o)) continue;
        nb.push(o);
      }
      if (!nb.length) return 0;
      nb.sort((x, y) => x - y);
      return nb[salt % nb.length];
    },
    stageIndex: (p) => {
      const st = ctx.bridge?.stageOf(p);
      return st === "empire" ? 4 : st === "kingdom" ? 3 : st === "chiefdom" ? 2 : st === "tribe" ? 1 : 0;
    },
    treasury: (p) => ctx.war.economy(p)?.riqueza ?? 0,
    addTreasury: (p, v) => (ctx.war as { addRiqueza?: (p: number, v: number) => void }).addRiqueza?.(p, v),
    addRel: (a, b, v, day) => rel.add(a, b, v, day),
    joinWar: (warId, p, leader, day) => {
      const w = dip.war(warId);
      if (!w) return false;
      return allyJoins(w, p, leader, day);
    },
    refuseCall: (warId, p, leader, day) => allyRefuses(warId, p, leader, day),
    warName: (warId) => dip.war(warId)?.name ?? "guerra",
    warAlive: (warId) => !!dip.war(warId),
    answerPact: (rec, accept, day) => {
      if (!rec.treaty || !sh.isAlive(rec.other)) return;
      if (accept) signPact(rec.other, rec.polity, rec.treaty, day);
      else {
        rel.add(rec.polity, rec.other, REL_REFUSE_PROPOSAL, day);
        rel.markProposal(rec.other, rec.polity, rec.treaty, day);
      }
    },
  };

  /** A new war: relations sour, territories revealed, both leaders call their allies. */
  function diploOnWar(w: WarRec): void {
    const day = w.startDay;
    const att = w.attackers[0];
    const def = w.defenders[0];
    rel.onWar(att, def, day);
    reveal(att, def);
    reveal(def, att);
    callAllies(w, def, day);
    callAllies(w, att, day);
  }

  /** `caller` (a belligerent of w) calls its allies to its side; AI allies answer at once, the player by a decision. */
  function callAllies(w: WarRec, caller: PolityId, day: number): number {
    const side: 0 | 1 = w.attackers.includes(caller) ? 0 : 1;
    const foes = side === 0 ? w.defenders : w.attackers;
    const p0 = playerPolity();
    let n = 0;
    for (const ally of rel.alliesOf(caller)) {
      if (w.attackers.includes(ally) || w.defenders.includes(ally) || !sh.isAlive(ally)) continue;
      if (calledAllies.includes(w.id * 65536 + ally)) continue;
      // An ally of both sides stays out (no call, no penalty).
      if (foes.some((f) => rel.isAlly(ally, f) || realms.married(ally, f))) continue;
      n++;
      if (ally === p0) {
        events.callToArms(ally, caller, w.id, side === 0, day);
        continue;
      }
      if (aiAcceptsCall(ally, caller, foes[0], day)) allyJoins(w, ally, caller, day);
      else allyRefuses(w.id, ally, caller, day);
    }
    return n;
  }

  /** The AI ally's answer: same rule for defensive and offensive wars (user decision 2026-12-02). */
  function aiAcceptsCall(ally: PolityId, leader: PolityId, enemy: PolityId, day: number): boolean {
    const info = sh.polity(ally, day);
    if (!info) return false;
    if (dip.warsOf(ally) >= 2 || dip.weariness(ally) >= 0.5) return false;
    const v = rel.get(ally, leader, day) + rel.interest(ally, leader, day) - 0.3 * rel.get(ally, enemy, day);
    return v >= 40;
  }

  function allyJoins(w: WarRec, p: PolityId, leader: PolityId, day: number): boolean {
    calledAllies.push(w.id * 65536 + p);
    const side: 0 | 1 = w.attackers.includes(leader) ? 0 : 1;
    if (!dip.joinWar(w, p, side, day, playerPolity())) return false;
    rel.add(p, leader, REL_JOIN_WAR, day);
    for (const f of side === 0 ? w.defenders : w.attackers) {
      reveal(p, f);
      reveal(f, p);
      rel.add(p, f, -20, day);
    }
    stats.allyCalls = stats.allyCalls ?? { joined: 0, refused: 0 };
    stats.allyCalls.joined++;
    ai.wake([p]);
    sh.dirtyPolities();
    return true;
  }

  function allyRefuses(warId: number, p: PolityId, leader: PolityId, day: number): void {
    if (!calledAllies.includes(warId * 65536 + p)) calledAllies.push(warId * 65536 + p);
    rel.add(p, leader, REL_REFUSE_CALL, day);
    stats.allyCalls = stats.allyCalls ?? { joined: 0, refused: 0 };
    stats.allyCalls.refused++;
    const p0 = playerPolity();
    if (p === p0 || leader === p0)
      sh.emit(
        day,
        "allianceCall",
        2,
        "distant",
        [p, leader],
        sh.placeOf(p, day),
        [{ kind: "treaty", text: "chamado recusado", weight: 1 }],
        `${sh.shortName(p, day)} recusa o chamado`,
        `${sh.fullName(p, day)} recusou o chamado às armas de ${sh.fullName(leader, day)}; a aliança esfriou.`,
      );
  }

  function signPact(a: PolityId, b: PolityId, t: DiploTreaty, day: number): void {
    rel.sign(a, b, t);
    rel.add(a, b, 5, day);
    // Any treaty reveals the other's land; map sharing is the explicit one.
    reveal(a, b);
    reveal(b, a);
    // Map sharing: the two known maps merge at once (then yearly while it lasts, Relations).
    if (t === "mapShare" && !hooks.reveal) fogApi()?.shareLand?.(a, b);
    const p0 = playerPolity();
    const mine = a === p0 || b === p0;
    if (mine || t === "alliance")
      sh.emit(
        day,
        "diploTreaty",
        mine ? 2 : 1,
        "distant",
        [a, b],
        sh.placeOf(b, day),
        [{ kind: "treaty", text: TREATY_NAME[t].toLowerCase(), weight: 1 }],
        `${TREATY_NAME[t]}: ${sh.shortName(a, day)} e ${sh.shortName(b, day)}`,
        `${yearPhrase(day)}, ${sh.fullName(a, day)} e ${sh.fullName(b, day)} assinaram um tratado: ${TREATY_NAME[t].toLowerCase()}.`,
      );
  }

  /** Validation shared by the pact orders: a living people other than oneself (bands and tribes too, GDD §6c 2026-12-02). */
  function pactTarget(from: PolityId, to: PolityId, day: number, byPlayer: boolean): OrderRejectReason | null {
    if (!to || to === from || !sh.isAlive(to)) return "invalid";
    const ti = sh.polity(to, day);
    const fi = sh.polity(from, day);
    if (!ti || !fi) return "invalid";
    if (byPlayer && !knows(from, to)) return "unknownRealm";
    return null;
  }

  function applyDiplo(order: Order, day: number, byPlayer: boolean): Res | null {
    switch (order.kind) {
      case "improveRelations": {
        const why = pactTarget(order.polityId, order.targetId, day, byPlayer);
        if (why) return rej(why);
        if (dip.atWar(order.polityId, order.targetId)) return rej("alreadyAtWar");
        rel.sendEnvoy(order.polityId, order.targetId, day);
        return OK;
      }
      case "proposePact": {
        const { polityId: from, targetId: to, treaty: t } = order;
        if (!DIPLO_TREATIES.includes(t)) return rej("invalid");
        const why = pactTarget(from, to, day, byPlayer);
        if (why) return rej(why);
        if (dip.atWar(from, to)) return rej("alreadyAtWar");
        if (rel.has(from, to, t)) return rej("busy");
        if (rel.proposalCooldown(from, to, t, day)) return rej("cooldown");
        if (to === playerPolity()) {
          // A letter to the player (answered by answerEvent; the bot/delegated realm through the same order).
          rel.markProposal(from, to, t, day);
          events.pactOffer(to, from, t, day);
          return OK;
        }
        if (rel.margin(from, to, t, day) >= 0) {
          signPact(from, to, t, day);
          return { ok: true, createdId: 1 };
        }
        rel.markProposal(from, to, t, day);
        rel.add(from, to, REL_REFUSE_PROPOSAL, day);
        return rej("refused");
      }
      case "breakPact": {
        const { polityId: from, targetId: to, treaty: t } = order;
        if (!DIPLO_TREATIES.includes(t) || !rel.unsign(from, to, t)) return rej("invalid");
        rel.add(from, to, -TREATY_BREAK_HIT[t], day);
        const p0 = playerPolity();
        if (from === p0 || to === p0 || t === "alliance")
          sh.emit(
            day,
            "diploTreaty",
            from === p0 || to === p0 ? 2 : 1,
            "distant",
            [from, to],
            sh.placeOf(to, day),
            [{ kind: "treaty", text: "tratado rompido", weight: 1 }],
            `${sh.shortName(from, day)} rompe: ${TREATY_NAME[t].toLowerCase()}`,
            `${yearPhrase(day)}, ${sh.fullName(from, day)} rompeu o tratado (${TREATY_NAME[t].toLowerCase()}) com ${sh.fullName(to, day)}.`,
          );
        return OK;
      }
      case "callAllies": {
        const w = dip.war(order.warId);
        if (!w) return rej("notAtWar");
        if (!w.attackers.includes(order.polityId) && !w.defenders.includes(order.polityId)) return rej("notAtWar");
        const n = callAllies(w, order.polityId, day);
        sh.dirtyPolities();
        return n ? { ok: true, createdId: n } : rej("noAllies");
      }
      case "answerEvent": {
        const pe = events.pending;
        if (!pe || pe.id !== order.eventId) return rej("ended");
        if (pe.polity !== order.polityId) return rej("notYours");
        const why = events.answer(order.eventId, order.choice, day);
        sh.dirtyPolities();
        return why ? rej(why) : OK;
      }
      case "proposeTreaty": {
        // M4 trade treaty (economy): only with a realm the player has discovered (M5 névoa).
        if (byPlayer && !knows(order.polityId, order.targetId)) return rej("unknownRealm");
        return null;
      }
      default:
        return null;
    }
  }

  /** AI answer to a pending decision of the player's realm (call to arms / pact / event). */
  const eventAccept = (rec: EventRec): boolean => {
    if (rec.key === CALL_TO_ARMS_KEY) {
      const w = rec.warId ? dip.war(rec.warId) : null;
      if (!w || !rec.leader) return false;
      const foes = w.attackers.includes(rec.leader) ? w.defenders : w.attackers;
      return aiAcceptsCall(rec.polity, rec.leader, foes[0], events.pending?.day ?? 0);
    }
    if (rec.key === PACT_OFFER_KEY && rec.treaty) return rel.margin(rec.other, rec.polity, rec.treaty, rec.day) >= 0;
    return false;
  };

  /**
   * Ranking inputs: army men per realm from today's army list. Perf (M5 Passada B): every other month
   * (odd months), half of the realms re-read (id % RANK_SLICES), the rest from the ranking's cache; the
   * polity list is the crown cache as it is (a view never refreshes it: resume determinism).
   */
  const RANK_SLICES = 2;
  function computeRanking(day: number): void {
    const men = new Map<number, number>();
    for (const a of host.armiesToday(day)) if (a.kind === "army") men.set(a.polityId, (men.get(a.polityId) ?? 0) + a.men);
    ranking.compute(
      sh.peekPolities(),
      {
        army: (p) => men.get(p) ?? 0,
        navy: (p) => hooks.navy?.(p) ?? 0,
        ideas: (p) => hooks.ideas?.(p) ?? 0,
        living: (p) => (hooks.living ? hooks.living(p.id) : (0.5 * p.legitimacy + 0.5 * p.cohesion) / 100),
        economy: (p) => (hooks.economy ? hooks.economy(p.id) + 0.05 * p.pop : p.pop),
      },
      day,
      (monthOf(day) >> 1) % RANK_SLICES,
      RANK_SLICES,
    );
  }
  // War score field balance (§2.8 M2a-1): Σ men × quality × (½ + ½ morale) of each side's hosts today.
  dip.strength = (w, day) => {
    const out: [number, number] = [0, 0];
    for (const a of host.armiesToday(day)) {
      if (a.kind !== "army") continue;
      // Morale weighs half: a winner marching hungry is still the winner.
      const pw = a.men * a.quality * (0.5 + 0.5 * a.morale);
      if (w.attackers.includes(a.polityId)) out[0] += pw;
      else if (w.defenders.includes(a.polityId)) out[1] += pw;
    }
    return out;
  };

  // Capital held (peace answers): an enemy host of ≥ MIN_ARMY_MEN, not routed, inside its ZOC of p's capital.
  dip.capitalHeld = (w, p, day) => {
    const b = ctx.bridge;
    const cap = b ? b.capitalOf(p) : 0;
    const s = cap && b ? b.settlement(cap) : null;
    if (!s) return false;
    const foes = w.attackers.includes(p) ? w.defenders : w.attackers;
    for (const a of host.armiesToday(day)) {
      if (a.kind !== "army" || a.men < minHostMen(b?.stageOf(a.polityId), MIN_ARMY_MEN) || !foes.includes(a.polityId) || (a.flags & (ARMY_FLAG.retreating | ARMY_FLAG.inBattle)) !== 0) continue;
      if (kmBetween(a.lon, a.lat, s.lon, s.lat) <= a.zocKm) return true;
    }
    return false;
  };

  /**
   * Monthly: refresh the army list once (the same moment in every run: bot, replay, resumed), then
   * weariness from the month's losses (+ WEAR_LOSS × men lost / manpower max, §2.8) for realms at war.
   */
  function monthArmies(day: number): void {
    if (!dip.anyReal && !lastMen.size) return;
    armiesDay = -1;
    const list = host.armiesToday(day);
    const next = new Map<number, [number, number]>();
    const loss = new Map<number, number>();
    for (const a of list) {
      if (a.kind !== "army") continue;
      const prev = lastMen.get(a.id);
      if (prev && a.men < prev[1]) loss.set(a.polityId, (loss.get(a.polityId) ?? 0) + prev[1] - a.men);
      next.set(a.id, [a.polityId, a.men]);
    }
    // Hosts gone since last month (destroyed in battle, or disbanded while at war) count as lost.
    for (const [id, [p, men]] of lastMen) if (!next.has(id) && dip.warsOf(p) > 0) loss.set(p, (loss.get(p) ?? 0) + men);
    lastMen = dip.anyReal ? next : new Map();
    for (const p of [...loss.keys()].sort((x, y) => x - y)) {
      if (!dip.warsOf(p)) continue;
      const eco = ctx.war.economy(p);
      const max = Math.max(1000, eco?.maoDeObraMax ?? 0);
      dip.addWear(p, (WEAR_LOSS * (loss.get(p) ?? 0)) / max);
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Validation + dispatch (one validator: player and AI)
  // ---------------------------------------------------------------------------------------------

  function applyPlayer(order: Order, day: number): Res {
    if (isDevScenarioOrder(order)) return devScenario(order, day);
    if (order.kind === "foundDynasty") return foundDynasty(order.polityId, day);
    const r = dyn.rec;
    if (!r || r.status === "extinct") return rej("noDynasty");
    if (order.kind === "customCiv") return applyCustomCiv(order.civ, r);
    if (order.polityId !== r.polityId) return rej("notYours");
    if (!sh.isAlive(order.polityId)) return rej("invalid");
    return apply(order, day, true);
  }

  function applyAi(order: Order, day: number, forPlayer: boolean): Res {
    if (order.kind === "foundDynasty" || order.kind === "nameHouse" || order.kind === "followHeir") return rej("notYours");
    const p = playerPolity();
    if (p && order.polityId === p && !forPlayer) return rej("notYours");
    if (!sh.isAlive(order.polityId)) return rej("invalid");
    const r = apply(order, day, false);
    if (!r.ok && order.polityId !== p) {
      const k = `${order.kind}:${r.reason}`;
      aiOrderStats.refused[k] = (aiOrderStats.refused[k] ?? 0) + 1;
    }
    return r;
  }

  function apply(order: Order, day: number, byPlayer: boolean): Res {
    const dr = applyDiplo(order, day, byPlayer);
    if (dr) return dr;
    switch (order.kind) {
      case "foundDynasty":
        return rej("invalid");
      case "nameHouse": {
        const r = dyn.rec;
        if (!r || r.status !== "choosing") return rej("invalid");
        if (!(order.index >= 0 && order.index < r.candidates.length) || (order.index | 0) !== order.index) return rej("invalid");
        dyn.nameHouse(order.index, day);
        // Decision 4 revised (§15): "Nasce um povo" is the union of the clans — a band becomes a tribe
        // on "Começar" (sim-war's SocietyBridge.promoteToTribe; logged with this order, so replays match).
        promoteToTribe(r.polityId, day);
        return OK;
      }
      case "followHeir": {
        const r = dyn.rec;
        if (!r || !r.heirChoices.includes(order.toPolityId) || order.toPolityId === r.polityId) return rej("invalid");
        if (!sh.isAlive(order.toPolityId)) return rej("ended");
        dyn.moveTo(order.toPolityId, day, r.polityId, true);
        return OK;
      }
      case "moveCamp": {
        const b = ctx.bridge;
        if (!b) return rej("notImplemented");
        const s = b.settlement(order.settlementId);
        if (!s || s.polityId !== order.polityId || !isCamp(s.flags, s.polityId)) return rej("invalid");
        if (!Number.isFinite(order.toLon) || !Number.isFinite(order.toLat)) return rej("invalid");
        // sim-war owns the terrain checks (open sea, unplayable cell, ≤ 400 km) and sets the target.
        return ctx.war.applyOrder(order, day);
      }
      case "delegateRealm": {
        // Only the player toggles it; the AI never hands its realm to anyone.
        if (!byPlayer || typeof order.delegated !== "boolean") return rej("invalid");
        realmDelegated = order.delegated;
        sh.dirtyPolities();
        return OK;
      }
      case "setTaxRelief": {
        // GDD §6f: per-town tax relief (state on the society's settlement; the economy reads it).
        const b = ctx.bridge as import("../society/bridge").WarBridge | null;
        if (!b || typeof b.setTaxRelief !== "function") return rej("notImplemented");
        const s = b.settlement(order.settlementId);
        if (!s) return rej("invalid");
        if (s.polityId !== order.polityId) return rej("notYours");
        if (b.capitalOf(order.polityId) === order.settlementId || typeof order.on !== "boolean") return rej("invalid");
        if (!b.setTaxRelief(order.settlementId, order.polityId, order.on)) return rej("invalid");
        return OK;
      }
      case "declareWar":
        return declareWar(order.polityId, order.targetId, day, byPlayer, order);
      case "proclaimDivine": {
        const why = div.proclaim(order.polityId, day);
        if (why) return rej(why);
        sh.dirtyPolities();
        return OK;
      }
      case "seekMandate":
      case "renounceDivine": {
        const why = div.answer(order.polityId, order.kind === "seekMandate" ? "seek" : "renounce", day);
        if (why) return rej(why);
        sh.dirtyPolities();
        return OK;
      }
      case "swearOath": {
        if (!byPlayer) return rej("notYours");
        // The Year-0 sequence: the last year before the Silêncio (or opened by the dev scenario).
        if (day >= SILENCE_OATH_DAY) div.oathOpen = true;
        const why = div.swearOath(order.polityId, order.oath, day);
        return why ? rej(why) : OK;
      }
      // ---- M3 (crown/realm.ts) ----
      case "proposeMarriage": {
        const why = realms.proposeMarriage(order.polityId, order.targetId, day, playerPolity());
        sh.dirtyPolities();
        return why ? rej(why) : OK;
      }
      case "formFederation": {
        const why = realms.formFederation(order.polityId, order.threatId, day);
        return why ? rej(why) : OK;
      }
      case "answerProposal": {
        const why = realms.answerProposal(order.polityId, order.proposalId, order.accept, day, playerPolity());
        sh.dirtyPolities();
        return why ? rej(why) : OK;
      }
      case "civilWar": {
        const why = realms.answerUltimatum(order.polityId, order.civilWarId, order.choice, day, playerPolity());
        sh.dirtyPolities();
        return why ? rej(why) : OK;
      }
      case "grantIndependence": {
        const neo = realms.independence(order.polityId, day, playerPolity(), true);
        return neo ? { ok: true, createdId: neo } : rej("invalid");
      }
      case "offerPeace": {
        const w = dip.war(order.warId);
        if (!w) return rej("notAtWar");
        const side = w.attackers.includes(order.polityId) ? 0 : w.defenders.includes(order.polityId) ? 1 : -1;
        if (side < 0) return rej("notAtWar");
        if (order.terms !== "white" && order.terms !== "cede") return rej("invalid");
        if (dip.offers.some((o) => o.warId === w.id && o.from === order.polityId)) return rej("busy");
        const to = side === 0 ? w.defenders[0] : w.attackers[0];
        const o = dip.offer(w.id, order.polityId, to, order.terms, day, to === playerPolity());
        const oc = stats.offers ?? (stats.offers = { white: 0, cede: 0, toPlayer: 0 });
        oc[order.terms]++;
        if (to === playerPolity()) oc.toPlayer++;
        return { ok: true, createdId: o.id };
      }
      case "answerPeace": {
        const o = dip.offers.find((x) => x.id === order.offerId);
        if (!o) return rej("ended");
        if (o.to !== order.polityId) return rej("notYours");
        dip.offers.splice(dip.offers.indexOf(o), 1);
        const w = dip.war(o.warId);
        if (!w) return rej("ended");
        if (order.accept) endWar(w, o.terms === "white" ? "white" : "cede", o.terms === "cede" ? winnersOf(dip, w) : [], day, byPlayer);
        return OK;
      }
      default: {
        // Bands do not make war (Decision 4): no units for a band realm.
        const r = ctx.war.applyOrder(order, day);
        return r;
      }
    }
  }

  function promoteToTribe(p: PolityId, day: number): void {
    // The player's people start as a KINGDOM (user request 2026-12-04): capital, 3 aldeias, land.
    const b = ctx.bridge as (typeof ctx.bridge & { promoteToKingdom?: (polity: PolityId, day: number) => boolean; promoteToTribe?: (polity: PolityId, day: number) => boolean }) | null;
    if (!b) return;
    const st = b.stageOf(p);
    if (st === "kingdom" || st === "empire") return;
    if (typeof b.promoteToKingdom === "function") {
      if (b.promoteToKingdom(p, day)) sh.dirtyPolities();
      return;
    }
    if (st === "band" && typeof b.promoteToTribe === "function" && b.promoteToTribe(p, day)) sh.dirtyPolities();
  }


  /** Dev scenario (logged record, replayable): see crown/devScenario.ts. */
  function devScenario(order: DevScenarioOrder, day: number): Res {
    const r = dyn.rec;
    if (!r || r.status === "extinct") return rej("noDynasty");
    const res = runDevScenario(order, day, sh, dip, dyn, playerPolity(), { div, lume: lumeMod, armies: (d) => host.armiesToday(d), realms });
    sh.dirtyPolities();
    return res.ok ? { ok: true, createdId: res.createdId } : rej(res.reason ?? "invalid");
  }

  /** M5 Passada B "Criar civilização": only while the ceremony is open (house not yet named). */
  function applyCustomCiv(raw: CustomCivSpec, r: NonNullable<typeof dyn.rec>): Res {
    if (r.status !== "choosing") return rej("invalid");
    const civ = sanitizeCustomCiv(raw);
    if (!civ) return rej("invalid");
    const b = ctx.bridge as (typeof ctx.bridge & { applyCustomCiv?: (p: PolityId, c: CustomCivSpec) => boolean }) | null;
    if (b && typeof b.applyCustomCiv === "function") b.applyCustomCiv(r.polityId, civ);
    if (civ.houseName) {
      const house = `Casa ${civ.houseName}`;
      r.candidates = [house, ...r.candidates.filter((c) => c !== house)].slice(0, Math.max(1, r.candidates.length));
    }
    sh.dirtyPolities();
    return OK;
  }

  function foundDynasty(polityId: PolityId, day: number): Res {
    if (dyn.rec) return rej("invalid");
    if (!sh.isAlive(polityId)) return rej("invalid");
    dyn.found(polityId, day);
    return OK;
  }

  function declareWar(att: PolityId, def: PolityId, day: number, byPlayer: boolean, order: Order): Res {
    if (!def || att === def || !sh.isAlive(def)) return rej("invalid");
    const a = sh.polity(att, day);
    const d = sh.polity(def, day);
    if (!a || !d) return rej("invalid");
    // Bands fight the player's people both ways (GDD §6c 2026-12-02, revises M2 Decision 4); between AI
    // peoples bands still never go to war (M1 history intact, no hunts across the world).
    if ((a.stage === "band" || d.stage === "band") && att !== playerPolity() && def !== playerPolity()) return rej("bandWar");
    if (dip.atWar(att, def)) return rej("alreadyAtWar");
    if (dip.hasTruce(att, def, day)) return rej("cooldown");
    if (realms.married(att, def)) return rej("cooldown");
    // M5: the AI never stabs an ally (the player may: the war ends the alliance, crown/relations.ts onWar).
    if (!byPlayer && rel.isAlly(att, def)) return rej("cooldown");
    // The dynasty's realm gets its breathing truce after every peace (M3 fix: no war right after a war).
    if (!byPlayer && def === playerPolity() && playerBreathing(day, true)) return rej("cooldown");
    if (!byPlayer && dip.wars.length >= MAX_WARS_WORLD) return rej("limit");
    // Shared border: exact scan for the player (rare, the UI waits on it); the AI reads the rolling
    // adjacency (≤ 1 year old, same for every run: deterministic) to keep declarations cheap.
    // Option (b) (§12): a march-neighbour of the player's realm (≤ WAR_REACH_DAYS) counts as a neighbour.
    const p0 = playerPolity();
    const byReach = (att === p0 && reach.has(p0, def)) || (def === p0 && reach.has(p0, att)) || (!byPlayer && ai.seaReach(att, def, day));
    const borders = byPlayer && !byReach ? sh.neighboursOf(att, nbScratch) : null;
    if (!byReach && (borders ? !borders.has(def) : !host.borders(day).has(att < def ? att * 65536 + def : def * 65536 + att))) return rej("notNeighbour");
    // Autoridade (economy is sim-war's): pre-check here, the war module charges it in applyOrder.
    const eco = ctx.war.economy(att);
    if (eco && eco.autoridade < 25) return rej("noAuthority");
    const charge = ctx.war.applyOrder(order, day);
    if (!charge.ok && (charge.reason === "noAuthority" || charge.reason === "noWealth")) return charge;
    const mode = dip.lodMode(att, def, playerPolity(), day);
    const w = dip.declare(att, def, day, mode, playerPolity());
    if (a.cultureId === d.cultureId) ctx.bridge?.addLegitimacy(att, -5);
    sh.dirtyPolities();
    return { ok: true, createdId: w.id };
  }

  /** The dynasty's realm made peace less than PLAYER_BREATH_YEARS ago (AI realms leave it alone). */
  function playerBreathing(day: number, oneFront = false): boolean {
    const p = playerPolity();
    if (!p) return false;
    if (oneFront && dip.warsOf(p) > 0) return true;
    const last = dip.lastWarEnd.get(p);
    return last !== undefined && day - last < PLAYER_BREATH_YEARS * 365 && dip.warsOf(p) === 0;
  }

  function endWar(w: WarRec, cause: "white" | "cede", winners: readonly PolityId[], day: number, byPlayer: boolean): void {
    dip.end(w, cause, winners, day, playerPolity(), byPlayer);
    sh.dirtyPolities();
  }

  // ---------------------------------------------------------------------------------------------
  // Periodic
  // ---------------------------------------------------------------------------------------------

  /** One month of the rolling border scan (≈ 43 rows, ~0.05 ms): the AI adjacency is ≤ 1 year old. */
  function borderMonth(day: number): void {
    if (borderDay < 0) {
      borderSet = new Set(sh.allBorders());
      borderDay = day;
      return;
    }
    const rows = ctx.world.grid.h;
    const y0 = Math.floor((borderPart * rows) / 12);
    const y1 = Math.floor(((borderPart + 1) * rows) / 12);
    sh.scanBorders(y0, y1, borderAcc);
    borderPart++;
    if (borderPart === 12) {
      borderSet = borderAcc;
      borderAcc = new Set();
      borderPart = 0;
      borderDay = day;
    }
  }

  /** Abstract → real when the war's front reaches the player's border (monthly, from the adjacency; §2.14). */
  function lodUpgrade(day: number): void {
    const p = playerPolity();
    if (!p || !dip.wars.some((w) => w.mode === "abstract")) return;
    const nb = host.borders(day);
    const touches = (x: PolityId) => nb.has(x < p ? x * 65536 + p : p * 65536 + x);
    for (const w of dip.wars) {
      if (w.mode !== "abstract") continue;
      if (w.attackers.some(touches) || w.defenders.some(touches)) {
        w.mode = "real";
        stats.warsReal++;
        ai.wake([...w.attackers, ...w.defenders]);
      }
    }
  }

  /** The bot's band moves its camp toward the most fertile land nearby (band → tribe). */
  function botCamp(day: number): void {
    const b = ctx.bridge;
    const p = playerPolity();
    if (!b || !p || b.stageOf(p) !== "band" || day - lastCamp < BOT_CAMP_YEARS * 365) return;
    const grid = ctx.world.grid;
    for (const sid of b.settlementsOf(p)) {
      const s = b.settlement(sid);
      if (!s || !isCamp(s.flags, p)) continue;
      const cx = s.cell % SIM_W;
      const cy = (s.cell - cx) / SIM_W;
      let best = s.cell;
      let bestF = grid.fertility[s.cell];
      for (let dy = -4; dy <= 4; dy++)
        for (let dx = -4; dx <= 4; dx++) {
          const y = cy + dy;
          if (y < 0 || y >= grid.h) continue;
          const c = y * SIM_W + ((cx + dx + SIM_W) % SIM_W);
          if (c < 0 || c >= SIM_CELLS || !grid.playable[c] || !grid.land[c]) continue;
          const own = ctx.field.owner[c];
          if (own && own !== p) continue;
          if (grid.fertility[c] > bestF) {
            bestF = grid.fertility[c];
            best = c;
          }
        }
      lastCamp = day;
      if (best !== s.cell) {
        const lon = -180 + ((best % SIM_W) + 0.5) * (360 / SIM_W);
        const lat = 90 - (Math.floor(best / SIM_W) + 0.5) * (360 / SIM_W);
        botQueue.push({ kind: "moveCamp", polityId: p, settlementId: sid, toLon: lon, toLat: lat });
      }
      return;
    }
  }

  /**
   * M2b AI (yearly, after the dynasty): (1) living heroes without a host ride with their realm's
   * largest army (same assignHero order); (2) an eligible realm may proclaim its ruler Rei-Nume
   * (seeded chance, same validator). Realms at war only scan heroes; at most 4 proclamations a year.
   */
  function aiLume(day: number): void {
    const p0 = playerPolity();
    const delegated = realmDelegated && !bot;
    if (lumeMod) {
      const heroes = lumeMod.snapshot(0, day).heroes;
      if (heroes.length) {
        const armies = host.armiesToday(day);
        for (const h of heroes) {
          if (!h.alive || h.armyId) continue;
          if (h.polityId === p0 && !bot && !delegated) continue;
          let best = 0;
          let men = 0;
          for (const a of armies)
            if (a.kind === "army" && a.polityId === h.polityId && a.men > men && !heroes.some((x) => x.alive && x.armyId === a.id)) {
              best = a.id;
              men = a.men;
            }
          if (!best) continue;
          const o: Order = { kind: "assignHero", polityId: h.polityId, heroId: h.id, armyId: best };
          if (h.polityId === p0 && bot) botQueue.push(o);
          else applyAi(o, day, h.polityId === p0);
        }
      }
    }
    let made = 0;
    for (const info of sh.polities(day, 90)) {
      if (made >= 4) break;
      if (!info.numeId || info.legitimacy < 60 || info.lume < 50 || info.stage === "band") continue;
      if (info.id === p0 && !bot && !delegated) continue;
      if (div.of(info.id) || !sh.rngFor("aiDivine", info.id, day).chance(AI_DIVINE_CHANCE)) continue;
      const o: Order = { kind: "proclaimDivine", polityId: info.id };
      if (info.id === p0 && bot) {
        botQueue.push(o);
        made++;
      } else if (applyAi(o, day, info.id === p0).ok) made++;
    }
    // (3) A realm holding a lit Nascente sometimes consults the Veios (Profecia; same validator: Lume,
    // cooldown). Seeded yearly roll, holders in id order, at most 4 a year. Visions are private to the realm.
    if (lumeMod) {
      const holders: number[] = [];
      for (const n of ctx.society.nascentes()) if (n.holder && n.live > 0 && !holders.includes(n.holder)) holders.push(n.holder);
      holders.sort((x, y) => x - y);
      let seen = 0;
      for (const hp of holders) {
        if (seen >= 4) break;
        if (hp === p0 && !bot && !delegated) continue;
        if (!sh.isAlive(hp) || !sh.rngFor("aiProphecy", hp, day).chance(AI_PROPHECY_CHANCE)) continue;
        const o: Order = { kind: "prophecy", polityId: hp };
        if (hp === p0 && bot) {
          botQueue.push(o);
          seen++;
        } else if (applyAi(o, day, hp === p0).ok) seen++;
      }
    }
    // The bot answers its own Mandato crisis (seek when it can afford it).
    const m = div.mandato;
    if (bot && m && m.state === "crisis") botQueue.push({ kind: (ctx.war.economy(m.polityId)?.lume ?? 0) >= 30 ? "seekMandate" : "renounceDivine", polityId: m.polityId });
  }

  /** Intents a Profecia of `polity` may see (§13.1): AI war intents on it, its ruler's death, ripe secessions. */
  function knownIntents(polity: PolityId, day: number): KnownIntent[] {
    const out: KnownIntent[] = [];
    const tgt = sh.shortName(polity, day);
    for (const [att, it] of ai.intents()) {
      if (it.target !== polity || !sh.isAlive(att)) continue;
      const pl = sh.placeOf(att, day);
      out.push({ kind: "war", day: Math.max(day + 1, it.day + 365), lon: pl.lon, lat: pl.lat, actor: sh.shortName(att, day), target: tgt });
    }
    // The ruler's death: replay the dynasty's own yearly death rolls ahead (same seeded streams).
    const r = dyn.rec;
    if (r && r.polityId === polity && r.status === "ruling" && r.ruler) {
      const y0 = Math.floor(day / DAYS_PER_YEAR) + 1;
      for (let y = y0; y < y0 + 3; y++) {
        const d = y * DAYS_PER_YEAR;
        const age = Math.floor((d - r.ruler.bornDay) / DAYS_PER_YEAR);
        if (sh.rngFor("ruler", r.lineageId, r.rulers, d).chance(deathHazard(age))) {
          const pl = sh.placeOf(polity, day);
          out.push({ kind: "rulerDeath", day: d, lon: pl.lon, lat: pl.lat, actor: tgt, target: r.ruler.given });
          break;
        }
      }
    }
    const info = sh.polity(polity, day);
    if (info && info.unrest >= 0.35) {
      const pl = sh.placeOf(polity, day);
      out.push({ kind: "secession", day: day + 365, lon: pl.lon, lat: pl.lat, actor: "uma província", target: tgt });
    }
    return out;
  }

  // ---------------------------------------------------------------------------------------------
  // The API
  // ---------------------------------------------------------------------------------------------

  /** v2 (M5 sim-diplo): relations, treaties, envoys, decision events, called allies. */
  const CROWN_CODEC_VERSION = 3; // 3: M5 Passada B (events.firstDay: quiet years)

  const crown: CrownImpl = {
    submitBot(order: Order) {
      if (bot) botQueue.push(order);
    },
    get playerPolity() {
      return playerPolity();
    },
    get playerLineage() {
      return dyn.lineageId;
    },
    atWar: (a, b) => dip.atWar(a, b),
    warBetween: (a, b) => dip.warBetween(a, b),
    warsOf: (p) => dip.warsOf(p),
    weariness: (p) => dip.weariness(p),
    warMode: (w) => dip.warMode(w),
    init() {},

    submit(env: OrderEnvelope, beforeDay: number): OrderResult {
      log.push({ beforeDay, seq: env.seq, order: env.order });
      let r: Res;
      try {
        r = applyPlayer(env.order, beforeDay);
      } catch (err) {
        // A malformed order must never kill the worker (it is logged; replays reject it the same way).
        void err;
        r = rej("invalid");
      }
      return { seq: env.seq, beforeDay, ...r };
    },

    daily(day) {
      if (!dyn.rec) return;
      dyn.checkRealm(day);
      if (dip.wars.length && ctx.bridge?.abstractConquest) dip.dailyAbstract(day, playerPolity(), abstractRoll);
      if (dip.offers.length) {
        const p = playerPolity();
        if (dip.offers.some((o) => o.from === p && o.to !== p && day - o.day >= OFFER_FROM_PLAYER_ANSWER_DAYS)) {
          // The player's offers are answered on a fresh field (§2.8): today's army list, after war.daily.
          armiesDay = -1;
          dip.answerPlayerOffers(day, p);
        }
      }
      const p = playerPolity();
      if (p && stats.bandToTribeDay < 0 && ctx.bridge && ctx.bridge.stageOf(p) !== "band" && ctx.bridge.stageOf(p) !== null)
        stats.bandToTribeDay = day;
      if (bot) {
        const r = dyn.rec;
        if (r && r.status === "choosing") botQueue.push({ kind: "nameHouse", polityId: r.polityId, index: 0 });
        for (const o of dip.offers) if (o.to === p && o.day < day) botQueue.push({ kind: "answerPeace", polityId: p, offerId: o.id, accept: dip.aiAccepts(o, day) });
      } else if (realmDelegated && p) {
        // Delegated realm: the AI answers the letters (unlogged AI path, deterministic: the toggle is logged).
        for (const o of dip.offers.slice())
          if (o.to === p && o.day < day) applyAi({ kind: "answerPeace", polityId: p, offerId: o.id, accept: dip.aiAccepts(o, day) }, day, true);
      }
      // M5: the bot / a delegated realm answers the player's pending decision (same logged order path).
      const pe = events.pending;
      if (pe && p && pe.polity === p && pe.day < day && (bot || realmDelegated)) {
        const order: Order = { kind: "answerEvent", polityId: p, eventId: pe.id, choice: events.aiChoice(day, eventAccept) };
        if (bot) botQueue.push(order);
        else applyAi(order, day, true);
      }
      ai.daily(day);
      if (div.mandato && (div.mandato.state === "crisis" || div.mandato.state === "seeking")) div.daily(day, host.armiesToday(day));
    },

    monthly(day) {
      if (!dyn.rec) return;
      monthArmies(day);
      dip.monthly(day, playerPolity(), ctx.bridge?.abstractConquest ? (a, d, dd) => ctx.bridge?.abstractConquest?.(a, d, dd) ?? false : null);
      if (warsEnabled()) {
        borderMonth(day);
        const p = playerPolity();
        if (reach.due(p)) reach.refresh(p, day);
      }
      // GDD §6f: risings → wars of independence, and their end (after the month's scores).
      if (warsEnabled()) {
        risings.monthly(day, playerPolity());
        risings.aiGarrison(day, monthOf(day), host.armiesToday(day), realmDelegated ? 0 : playerPolity());
      }
      lodUpgrade(day);
      ai.monthly(day);
      // M3 realm depth: the yearly scans run one phase a month (crown/realm.ts), letters expire monthly.
      // Only a delegated realm (a logged order) acts for the player here: the headless bot is not in the
      // order log, so letting it marry through this unlogged path broke replay (run C diverged at 3386 a.S.).
      if (warsEnabled()) realms.monthly(day, playerPolity(), realmDelegated, host.borders(day));
      // M5 (sim-diplo): relations drift + AI treaties, decision events, ranking of powers.
      if (warsEnabled()) {
        rel.monthly(day);
        if (calledAllies.length) calledAllies = calledAllies.filter((k) => dip.war(Math.floor(k / 65536)) !== null);
        events.monthly(day, playerPolity());
        // Perf (M5 B): the ranking is a view (no sim decision reads it): a slice of the realms every other month.
        // Same schedule after a load (no "first time" refresh: it would move the polity cache refresh).
        if (monthOf(day) % 2 === 1) computeRanking(day);
      }
      // A delegated realm answers its own letters: no fixed pause for them.
      if (realmDelegated && !bot) {
        dip.decisionPending = false;
        events.decisionPending = false;
      }
    },

    yearly(day) {
      if (!dyn.rec) return;
      dyn.yearly(day);
      dyn.checkSplit(day);
      if (bot) botCamp(day);
      const p = playerPolity();
      if (warsEnabled()) reach.refresh(p, day);
      div.yearly(day);
      if (warsEnabled()) aiLume(day);
    },

    letters: (day: number) => (realms.nextLetter === 1 ? null : realms.view(day)),
    wars: () => dip.info(),
    peaceOffers: () => {
      const p = playerPolity();
      return p ? dip.offers.filter((o) => o.to === p || o.from === p).map((o) => ({ ...o })) : [];
    },
    dynasty: () => {
      const info = dyn.info();
      const p = playerPolity();
      if (info && realmDelegated) info.realmDelegated = true;
      if (info && p) {
        // View only: names from the society directly (never through the AI's polity cache).
        const nm = (q: PolityId) => ctx.society.polityDetail(q)?.polity.shortName ?? "";
        info.marriages = realms.spouses(p).map((q) => ({ polityId: q, name: nm(q), sinceDay: realms.marriages.find((m) => (m.a === p && m.b === q) || (m.b === p && m.a === q))?.day ?? 0 }));
        const f = realms.federationOf(p);
        info.federation = f ? { id: f.id, name: f.name, members: f.members.slice(), threatId: f.threat, threatName: nm(f.threat) } : null;
        info.canGrantIndependence = realms.hasColonies(p);
      }
      if (info && p && !div.empty) {
        const v = div.view(p);
        info.divine = v.divine;
        info.mandateCrisis = v.mandateCrisis;
        info.oath = v.oath;
      }
      if (!info || !p || reach.from !== p || !reach.days.size) return info;
      // Option (b) (§12): realms within WAR_REACH_DAYS of march, for the diplomacy list ("a N dias de
      // marcha"). Additive view field (not in DynastyInfo yet: the lead adds it to crownTypes).
      const out: DynastyInfo & { marchNeighbours: { polityId: number; days: number }[] } = { ...info, marchNeighbours: [] };
      for (const [polityId, days] of reach.days) out.marchNeighbours.push({ polityId, days });
      return out;
    },
    orderLog: () => log,

    checksum(h) {
      if (!dyn.rec && dip.empty) return h;
      h = dyn.checksum(h);
      h = dip.checksum(h);
      h = fnvWord(h, borderDay | 0);
      h = fnvWord(h, borderPart);
      if (realmDelegated) h = fnvWord(h, 0xde1e);
      h = div.checksum(h);
      if (!realms.empty) h = realms.checksum(h);
      if (!rel.empty) h = rel.checksum(h);
      if (!events.empty) h = events.checksum(h);
      return ai.checksum(h);
    },

    codec: {
      version: CROWN_CODEC_VERSION,
      save(w) {
        dyn.save(w);
        dip.save(w);
        ai.save(w);
        writeJson(w, {
          borderDay,
          borderPart,
          borderAcc: [...borderAcc].sort((a, b) => a - b),
          borders: [...borderSet].sort((a, b) => a - b),
          lastCamp,
          botSeq,
          stats,
          lastMen: [...lastMen].sort((a, b) => a[0] - b[0]),
          reach: reach.save(),
          realmDelegated,
          realms: realms.empty ? undefined : realms.save(),
          divine: div.empty ? undefined : { divine: div.divine, mandato: div.mandato, oath: div.oath, oathOpen: div.oathOpen, decisionPending: div.decisionPending },
          diplo: { rel: rel.save(), events: events.save(), calledAllies },
        });
      },
      load(r) {
        dyn.load(r);
        dip.load(r);
        ai.load(r);
        const s = readJson<{
          borderDay: number;
          borderPart: number;
          borderAcc: number[];
          borders: number[];
          lastCamp: number;
          botSeq: number;
          stats: CrownStats;
          lastMen?: [number, [number, number]][];
          reach?: { from: number; day: number; days: [number, number][] };
          realmDelegated?: boolean;
          realms?: ReturnType<Realms["save"]>;
          divine?: { divine: Divine["divine"]; mandato: Divine["mandato"]; oath: Divine["oath"]; oathOpen: boolean; decisionPending: boolean };
          diplo?: { rel: ReturnType<Relations["save"]>; events: ReturnType<Events["save"]>; calledAllies: number[] };
        }>(r);
        rel.load(s.diplo?.rel);
        events.load(s.diplo?.events);
        calledAllies = (s.diplo?.calledAllies ?? []).slice();
        ranking.day = -1;
        div.divine = s.divine?.divine ?? [];
        div.mandato = s.divine?.mandato ?? null;
        div.oath = s.divine?.oath ?? null;
        div.oathOpen = !!s.divine?.oathOpen;
        div.decisionPending = !!s.divine?.decisionPending;
        realmDelegated = !!s.realmDelegated;
        realms.load(s.realms);
        borderDay = s.borderDay;
        borderPart = s.borderPart;
        borderAcc = new Set(s.borderAcc);
        borderSet = new Set(s.borders);
        lastCamp = s.lastCamp;
        botSeq = s.botSeq;
        Object.assign(stats, s.stats);
        lastMen = new Map(s.lastMen ?? []);
        reach.load(s.reach);
        armiesDay = -1;
        sh.dirtyPolities();
        botQueue = [];
      },
    },
    ai,
    setBot(on) {
      bot = on;
    },
    get bot() {
      return bot;
    },
    flushBot(beforeDay, after) {
      if (!botQueue.length) return;
      const q = botQueue;
      botQueue = [];
      for (const order of q) {
        crown.submit({ seq: botSeq++, order }, beforeDay);
        after?.(order);
      }
    },
    takeDecisionHalt() {
      const any = dip.decisionPending || dyn.decisionPending || div.decisionPending || events.decisionPending;
      events.decisionPending = false;
      div.decisionPending = false;
      dip.decisionPending = false;
      dyn.decisionPending = false;
      return any;
    },
    restoreLog(l) {
      log = l.slice();
    },
    takeViewDeltas() {
      const out = { names: viewNames, ended: viewEnded };
      if (viewNames.size) viewNames = new Map();
      if (viewEnded.length) viewEnded = [];
      return out;
    },
    stats: () => ({ ...stats, realm: realms.stats, risings: risings.stats }),
    reach,
    divine: div,
    knownIntents,
    attachLume(l) {
      lumeMod = l;
    },
    // ---- M5 (sim-diplo) ----
    canEnter,
    isAlly: (a, b) => rel.isAlly(a, b),
    canUsePort: (a, b) => rel.canUsePort(a, b),
    portPartners: (a) => rel.portPartners(a),
    relations: rel,
    setDiploHooks(h) {
      hooks = h;
    },
    diploView(day) {
      const p = playerPolity();
      if (!p) return null;
      // View only: the society's list directly (never the AI's polity cache), cached per day + revision.
      const key = `${p}:${day}:${rel.rev}:${dip.wars.length}`;
      if (diploCache && diploCache.key === key) return diploCache.view;
      const list = ctx.society.polities().filter((x) => knows(p, x.id));
      const view = rel.view(p, day, list, canEnter);
      diploCache = { key, view };
      return view;
    },
    rankingView(viewer, _day) {
      void _day;
      const fr = (fogApi() as { rev?: number } | null)?.rev ?? 0;
      const key = `${viewer}:${ranking.day}:${fr}`;
      if (rankCache && rankCache.key === key) return rankCache.view;
      const list = ranking.view(viewer, knows);
      const view = { ranking: list, myRank: list.find((e) => e.id === viewer) ?? null };
      rankCache = { key, view };
      return view;
    },
    pendingEvent(day) {
      const pe = events.pending;
      if (!pe || pe.polity !== playerPolity()) return null;
      return events.view(day, (id) => {
        const d = ctx.society.polityDetail(id)?.polity;
        return d ? { name: d.name || d.shortName, shortName: d.shortName || d.name, lume: d.lume } : null;
      });
    },
  };
  return crown;
}
