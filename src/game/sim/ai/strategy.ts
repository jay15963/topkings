/**
 * War AI strategy (docs/M2-SPEC.md §6): monthly, a realm thinks in its month (`id % 12`). Gates mirror
 * the M1 conquest() so the world keeps its M1 rhythm; a chosen target is held as a WAR INTENT for at
 * least AI_WAR_INTENT_MIN_DAYS before the declaration (M2b Profecia reads them); armies are raised
 * meanwhile for wars that will be real; peace offers/answers; disband at peace when broke.
 * Owned by sim-crown. Every action is an Order through the host (same validator as the player).
 */
import {
  AI_WAR_INTENT_MIN_DAYS,
  MAX_ARMIES_BY_STAGE,
  MIN_ARMY_MEN,
  POLITY_STAGE_INDEX,
  type Order,
  type PeaceTerms,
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
import { monthOf, pairKey } from "../crown/shared";
import type { AiHost } from "./host";

export interface WarIntent {
  target: PolityId;
  day: number;
  mode: WarMode;
}

/** Optional M1 gate hook (sim-war, SocietyBridge): exact M1 conquest gates + target, no RNG, no effects. */
type ConquestTargetFn = (attacker: PolityId, day: number) => { target: PolityId; chance: number } | null;

/** Share of the manpower pool the AI commits when it raises (§6). */
const RAISE_SHARE = 0.6;
/** A real war the AI cannot win after this long: it offers a white peace. */
const TIRED_DAYS = 5 * 365;
/**
 * Age of the polity list the strategy may read. MUST stay 0: the list cache is not saved in
 * checkpoints, so any staleness would make a resumed run decide on different data (save/resume
 * determinism). society.polities() costs ~0.2 ms per month instead.
 */
const POLITY_LIST_MAX_AGE = 0;

export class Strategy {
  readonly host: AiHost;
  /** Intents by attacker, kept sorted by attacker id. */
  intents = new Map<PolityId, WarIntent>();
  /** Polities that think this month whatever their shard (a war just started on them). */
  urgent = new Set<PolityId>();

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
    for (const p of think) {
      const isPlayer = p.id === h.playerPolity;
      if (isPlayer && !h.bot) continue;
      if (!sh.isAlive(p.id)) continue;
      this.think(p, day, isPlayer);
    }
    this.urgent.clear();
    // Intents of the dead are dropped (sorted iteration → fixed order).
    for (const id of [...this.intents.keys()].sort((a, b) => a - b)) if (!sh.isAlive(id)) this.intents.delete(id);
  }

  private emit(order: Order, day: number, isPlayer: boolean) {
    if (isPlayer) {
      this.host.submitBot(order);
      return { ok: true };
    }
    return this.host.submit(order, day);
  }

  private think(p: PolityInfo, day: number, isPlayer: boolean): void {
    const h = this.host;
    const dip = h.dip;
    const sh = h.sh;
    // ---- wars it is in: peace logic (real wars only; abstract wars resolve themselves) ----
    let inReal = false;
    for (const w of dip.wars) {
      const side = w.attackers.includes(p.id) ? 0 : w.defenders.includes(p.id) ? 1 : -1;
      if (side < 0) continue;
      if (w.mode !== "real") continue;
      inReal = true;
      // Answer offers made to it (the bot answers for the player; AI realms answer in dip.monthly).
      if (isPlayer)
        for (const o of dip.offers)
          if (o.to === p.id && o.warId === w.id) this.emit({ kind: "answerPeace", polityId: p.id, offerId: o.id, accept: dip.aiAccepts(o, day) }, day, true);
      if (dip.offers.some((o) => o.warId === w.id && o.from === p.id)) continue;
      const forMe = dip.scoreFor(w, p.id);
      let terms: PeaceTerms | null = null;
      if (forMe >= 40 || -forMe >= 40) terms = "cede";
      else if ((dip.weariness(p.id) > 0.5 && Math.abs(w.score) < 25) || day - w.startDay > TIRED_DAYS) terms = "white";
      if (terms) this.emit({ kind: "offerPeace", polityId: p.id, warId: w.id, terms }, day, isPlayer);
    }
    // ---- intents (≥ 365 days before the declaration) ----
    const it = this.intents.get(p.id);
    if (it) {
      if (!this.validTarget(p, it.target, day)) this.intents.delete(p.id);
      else if (day - it.day >= AI_WAR_INTENT_MIN_DAYS) {
        this.intents.delete(p.id);
        this.emit({ kind: "declareWar", polityId: p.id, targetId: it.target }, day, isPlayer);
      } else if (it.mode === "real") this.raise(p, day, isPlayer);
    } else if (!dip.warsOf(p.id)) {
      const pick = this.pickTarget(p, day);
      if (pick) {
        const mode = dip.lodMode(p.id, pick, h.playerPolity, day);
        this.intents.set(p.id, { target: pick, day, mode });
        // Sorted map: re-insert in id order so every iteration (codec, checksum) is fixed.
        this.intents = new Map([...this.intents].sort((a, b) => a[0] - b[0]));
      }
    }
    if (inReal) this.raise(p, day, isPlayer);
    // ---- disband at peace when the treasury is empty ----
    if (!dip.warsOf(p.id) && !this.intents.has(p.id)) {
      const eco = sh.ctx.war.economy(p.id);
      if (eco && eco.riqueza < 0)
        for (const a of h.armiesToday(day)) if (a.polityId === p.id && a.kind === "army") this.emit({ kind: "disband", polityId: p.id, armyId: a.id }, day, isPlayer);
    }
  }

  /** Raise armies up to the limit with RAISE_SHARE of the manpower (§6). */
  private raise(p: PolityInfo, day: number, isPlayer: boolean): void {
    const h = this.host;
    const b = h.sh.bridge;
    const eco = h.sh.ctx.war.economy(p.id);
    if (!b || !eco) return;
    const limit = MAX_ARMIES_BY_STAGE[p.stage];
    let have = 0;
    for (const a of h.armiesToday(day)) if (a.polityId === p.id && a.kind === "army") have++;
    if (have >= limit) return;
    const men = Math.floor((eco.maoDeObra * RAISE_SHARE) / (limit - have));
    if (men < MIN_ARMY_MEN) return;
    const cap = b.capitalOf(p.id);
    if (!cap) return;
    this.emit({ kind: "raiseArmy", polityId: p.id, settlementId: cap, men }, day, isPlayer);
  }

  private validTarget(p: PolityInfo, target: PolityId, day: number): boolean {
    const h = this.host;
    if (!h.sh.isAlive(target) || h.dip.atWar(p.id, target) || h.dip.hasTruce(p.id, target, day)) return false;
    return h.borders(day).has(pairKey(p.id, target));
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
    if (si < 2 || q.legitimacy < 38 || !q.capitalId) return 0;
    const last = dip.lastWarEnd.get(q.id) ?? -1e9;
    if ((day - last) / 365 < T.CONQUEST_COOLDOWN_YEARS) return 0;
    if ((day - q.bornDay) / 365 < T.MIN_POLITY_YEARS) return 0;
    // M1: CONQUEST_CHANCE × (vigor − 1) × 4, vigor ≈ 1.25 for a crown that passes the gates.
    if (!rng.chance(T.CONQUEST_CHANCE * (si >= 3 ? 1 : 0.6))) return 0;
    const borders = h.borders(day);
    let best = 0;
    let bestScore = 0;
    for (const p of sh.polities(day, POLITY_LIST_MAX_AGE)) {
      if (p.id === q.id || !p.capitalId || p.stage === "band" || p.settlements > T.CONQUEST_MAX_SETTLEMENTS) continue;
      if (POLITY_STAGE_INDEX[p.stage] > si || q.pop < p.pop * T.CONQUEST_RATIO) continue;
      if ((day - p.bornDay) / 365 < T.MIN_POLITY_YEARS) continue;
      if (!borders.has(pairKey(q.id, p.id)) || dip.atWar(q.id, p.id) || dip.hasTruce(q.id, p.id, day)) continue;
      const km = kmBetween(q.capitalLon, q.capitalLat, p.capitalLon, p.capitalLat);
      if (km > T.CONQUEST_KM) continue;
      const score = (q.pop / p.pop) * (1 - km / (T.CONQUEST_KM * 1.2));
      if (score > bestScore || (score === bestScore && p.id < best)) {
        bestScore = score;
        best = p.id;
      }
    }
    return best;
  }

  checksum(h: number): number {
    // The player's realm only has intents while the headless bot plays it: never folded, so a replay
    // of the bot's order log (bot off) gives the same checksums.
    const player = this.host.playerPolity;
    for (const [p, it] of this.intents) {
      if (p === player) continue;
      h = fnvWord(h, p);
      h = fnvWord(h, it.target);
      h = fnvWord(h, it.day);
      h = fnvWord(h, it.mode === "real" ? 1 : 0);
    }
    return h;
  }

  save(w: StateWriter): void {
    writeJson(w, { intents: [...this.intents], urgent: [...this.urgent].sort((a, b) => a - b) });
  }
  load(r: StateReader): void {
    const s = readJson<{ intents: [number, WarIntent][]; urgent: number[] }>(r);
    this.intents = new Map(s.intents);
    this.urgent = new Set(s.urgent);
  }
}
