/**
 * M3 "Profundidade" (GDD §0 M3): the realm's depth. Owned by sim-crown.
 * - Succession civil war: a weak succession (low legitimacy) lets a pretender raise the far half of the
 *   realm (an M1 secession) and declare war on the crown ("Guerra de Sucessão").
 * - Marriage + personal union: houses marry (no war between them while it lasts); when one line dies
 *   without heir, the other house inherits its realm (all settlements change hands).
 * - Federations: small realms of one culture near a giant league together; when the giant attacks a
 *   member, the others declare war on it.
 * - Colonial independence: settlements far from the capital and disloyal secede into a new realm.
 * Deterministic: seeded rolls (rngFor), sorted iteration; state saved via the crown codec.
 */
import { fnvWord } from "../world/math";
import { kmBetween } from "../society/dmath";
import { createRng, mixSeed } from "../../core/names";
import type { PolityId, PolityInfo, SettlementId, OrderRejectReason } from "../types";
import { monthOf, yearPhrase, type CrownShared } from "./shared";
import type { Diplomacy } from "./diplomacy";

export interface MarriageRec {
  a: PolityId;
  b: PolityId;
  day: number;
}
export interface FederationRec {
  id: number;
  name: string;
  members: PolityId[];
  threat: PolityId;
  day: number;
}
/** A letter from an AI realm to the player (answered with the `answerProposal` order). */
export interface ProposalRec {
  id: number;
  kind: "marriage" | "federation";
  from: PolityId;
  /** Federation: the giant the league stands against (0 for a marriage). */
  threat: PolityId;
  day: number;
  expiresDay: number;
}
/** A pretender's ultimatum to the player (answered with the `civilWar` order). */
export interface UltimatumRec {
  id: number;
  polity: PolityId;
  /** 0..1 share of the realm behind the pretender. */
  support: number;
  day: number;
  expiresDay: number;
}
/** Days a letter waits for the player's answer. */
export const LETTER_DAYS = 90;
/** Days a pretender waits before rising anyway. */
export const ULTIMATUM_DAYS = 60;
/** At most one letter of a kind per this many years. */
const LETTER_EVERY_YEARS = 10;
/** Yearly chance a bordering house sends a marriage letter (once the rate limit allows). */
const LETTER_MARRIAGE_CHANCE = 0.25;

export interface RealmStats {
  civilWars: number;
  marriages: number;
  unions: number;
  federations: number;
  independences: number;
}

/** Legitimacy under which a succession may be contested. */
const WEAK_LEGITIMACY = 40;
const AI_CIVIL_CHANCE = 0.03;
const AI_MARRIAGE_CHANCE = 0.04;
const UNION_CHANCE = 0.02;
const INDEPENDENCE_CHANCE = 0.1;
/** A colony this far from its capital (km) may break away. */
const COLONY_KM = 1600;
/** The old yearly colonial-independence roll (off since GDD §6f: the levante replaces it). */
const COLONIAL_ROLL = false;
const FED_RADIUS_KM = 1500;
const MAX_FEDERATIONS = 8;
const MAX_MARRIAGES_PER_REALM = 2;

interface EngineSecede {
  livePolity(id: number): { id: number; settlements: { id: number; alive?: boolean; lon: number; lat: number; mobile?: boolean; loyalty: number }[]; capital: { id: number; lon: number; lat: number } | null } | null;
  secede(m: unknown, grp: unknown[], day: number, year: number, rng: unknown): void;
}

export class Realms {
  marriages: MarriageRec[] = [];
  feds: FederationRec[] = [];
  nextFed = 1;
  stats: RealmStats = { civilWars: 0, marriages: 0, unions: 0, federations: 0, independences: 0 };
  /** Letters to the player, oldest first. */
  proposals: ProposalRec[] = [];
  nextLetter = 1;
  /** Day of the last letter by kind ("marriage" | "federation" | "civilWar"). */
  lastLetter: Record<string, number> = {};
  ultimatum: UltimatumRec | null = null;
  /** Letters sent / accepted (harness). */
  letters = { sent: 0, accepted: 0, refused: 0, expired: 0 };
  /** Set by the crown: the headless bot / delegated realm answers a fresh letter (seeded). */
  onLetter: ((id: number, kind: "proposal" | "ultimatum", day: number) => void) | null = null;
  /** Set by the crown: declares a war without the Autoridade charge (rebels, federation allies). */
  declare: ((att: PolityId, def: PolityId, day: number, rebel?: boolean) => { name: string } | null) | null = null;

  readonly sh: CrownShared;
  readonly dip: Diplomacy;

  constructor(sh: CrownShared, dip: Diplomacy) {
    this.sh = sh;
    this.dip = dip;
  }

  get empty(): boolean {
    return !this.marriages.length && !this.feds.length && this.nextFed === 1 && this.nextLetter === 1;
  }

  married(a: PolityId, b: PolityId): boolean {
    for (const m of this.marriages) if ((m.a === a && m.b === b) || (m.a === b && m.b === a)) return true;
    return false;
  }
  spouses(p: PolityId): PolityId[] {
    const out: PolityId[] = [];
    for (const m of this.marriages) if (m.a === p) out.push(m.b);
    else if (m.b === p) out.push(m.a);
    return out;
  }
  federationOf(p: PolityId): FederationRec | null {
    return this.feds.find((f) => f.members.includes(p)) ?? null;
  }

  private engine(): EngineSecede | null {
    const e = (this.sh.ctx.society as unknown as { engine?: EngineSecede }).engine;
    return e && typeof e.secede === "function" ? e : null;
  }

  // ---- marriage ----

  /** Validate + answer a proposal (the target answers at once; seeded). Null = married. */
  proposeMarriage(a: PolityId, b: PolityId, day: number, player: PolityId): OrderRejectReason | null {
    const sh = this.sh;
    if (!b || a === b || !sh.isAlive(b)) return "invalid";
    const pa = sh.polity(a, day);
    const pb = sh.polity(b, day);
    if (!pa || !pb || pa.stage === "band" || pb.stage === "band") return "invalid";
    if (this.dip.atWar(a, b)) return "alreadyAtWar";
    if (this.married(a, b)) return "busy";
    if (this.spouses(a).length >= MAX_MARRIAGES_PER_REALM || this.spouses(b).length >= MAX_MARRIAGES_PER_REALM) return "limit";
    if (pa.lineageId && pa.lineageId === pb.lineageId) return "invalid";
    // The other house weighs the match: legitimacy and size of the suitor (the player's own realm never refuses itself).
    if (b !== player) {
      const odds = Math.min(0.9, 0.3 + pa.legitimacy / 200 + (pa.pop >= pb.pop ? 0.2 : 0));
      if (!sh.rngFor("marriageAnswer", a, b, day).chance(odds)) return "cooldown";
    }
    this.marriages.push({ a, b, day });
    this.marriages.sort((x, y) => x.a - y.a || x.b - y.b);
    this.stats.marriages++;
    const an = sh.shortName(a, day);
    const bn = sh.shortName(b, day);
    sh.emit(
      day,
      "marriage",
      a === player || b === player ? 3 : 1,
      a === player || b === player ? "succession" : "distant",
      [a, b],
      sh.placeOf(b, day),
      [{ kind: "treaty", text: "pela aliança das casas", weight: 1 }],
      `Casamento entre ${an} e ${bn}`,
      `${yearPhrase(day)}, as casas de ${sh.fullName(a, day)} e de ${sh.fullName(b, day)} se uniram em casamento. Enquanto durar, não haverá guerra entre elas.`,
    );
    return null;
  }

  /** When one married line dies without heir, the spouse inherits (personal union). */
  private union(m: MarriageRec, day: number, player: PolityId): boolean {
    const sh = this.sh;
    const b = sh.bridge;
    if (!b) return false;
    const pa = sh.polity(m.a, day);
    const pb = sh.polity(m.b, day);
    if (!pa || !pb) return false;
    // The player's line is kept by the player's dynasty: the other line is the one that dies.
    let heir: PolityInfo;
    let dead: PolityInfo;
    if (m.a === player) [heir, dead] = [pa, pb];
    else if (m.b === player) [heir, dead] = [pb, pa];
    else [heir, dead] = pa.pop >= pb.pop ? [pa, pb] : [pb, pa];
    if (this.dip.warsOf(dead.id) > 0 || this.dip.warsOf(heir.id) > 0) return false;
    const ids = b.settlementsOf(dead.id).slice().sort((x, y) => x - y);
    if (!ids.length) return false;
    const deadName = sh.fullName(dead.id, day);
    const place = sh.placeOf(dead.id, day);
    for (const sid of ids) {
      const s = b.settlement(sid);
      if (!s) continue;
      b.transferSettlement(sid, heir.id, day, "peace", true);
      b.pushTransfer({ kind: "stamp", day, polityId: heir.id, fromIds: [dead.id], lon: s.lon, lat: s.lat, radiusKm: 90, eventId: 0 });
    }
    sh.dirtyPolities();
    this.stats.unions++;
    sh.emit(
      day,
      "personalUnion",
      heir.id === player ? 3 : 2,
      heir.id === player ? "succession" : "distant",
      [heir.id, dead.id],
      place,
      [{ kind: "succession", text: "pela linha que se apagou sem herdeiro", weight: 1 }],
      `União pessoal: ${heir.shortName} herda ${dead.shortName}`,
      `${yearPhrase(day)}, a linha de ${deadName} se apagou sem herdeiro. Pelo casamento das casas, ${sh.fullName(heir.id, day)} herdou suas terras.`,
    );
    return true;
  }

  // ---- civil war / independence (both are M1 secessions) ----

  /** Split `grp` off `p` (engine secession). Returns the new realm (0 = failed). */
  private secede(p: PolityId, grpIds: readonly SettlementId[], day: number, tag: string): PolityId {
    const eng = this.engine();
    const m = eng?.livePolity(p);
    if (!eng || !m) return 0;
    const grp = m.settlements.filter((s) => grpIds.includes(s.id) && s !== m.capital && !s.mobile);
    if (!grp.length || grp.length >= m.settlements.length) return 0;
    eng.secede(m, grp, day, 4000 - Math.floor(day / 365), createRng(mixSeed(this.sh.ctx.world.seed, tag, p, day)));
    this.sh.dirtyPolities();
    const s = this.sh.bridge?.settlement(grp[0].id);
    return s && s.polityId !== p ? s.polityId : 0;
  }

  /** A weak succession in `p`: a pretender takes the far half and declares war. */
  civilWar(p: PolityId, day: number, player: PolityId, force = false): boolean {
    const sh = this.sh;
    const b = sh.bridge;
    const info = sh.polity(p, day);
    if (!b || !info || info.stage === "band" || info.settlements < 3) return false;
    if (!force && info.legitimacy >= WEAK_LEGITIMACY) return false;
    if (!force && !sh.rngFor("pretender", p, day).chance(p === player ? 0.5 : 1)) return false;
    const eng = this.engine();
    const m = eng?.livePolity(p);
    if (!m || !m.capital) return false;
    const cap = m.capital;
    const rest = m.settlements.filter((s) => s !== cap && !s.mobile);
    rest.sort((x, y) => kmBetween(y.lon, y.lat, cap.lon, cap.lat) - kmBetween(x.lon, x.lat, cap.lon, cap.lat) || x.id - y.id);
    const grp = rest.slice(0, Math.max(1, Math.floor(rest.length / 2))).map((s) => s.id);
    const rebel = this.secede(p, grp, day, "civilWar");
    if (!rebel) return false;
    this.stats.civilWars++;
    const pn = sh.shortName(p, day);
    sh.emit(
      day,
      "civilWar",
      p === player ? 3 : 2,
      p === player ? "revolt" : "distant",
      [rebel, p],
      sh.placeOf(rebel, day),
      [{ kind: "succession", text: "por uma sucessão sem legitimidade", weight: 1 }],
      p === player ? "Um pretendente reclama o seu trono" : `Guerra de Sucessão em ${pn}`,
      `${yearPhrase(day)}, um pretendente ao trono de ${sh.fullName(p, day)} ergueu as províncias distantes e fundou ${sh.fullName(rebel, day)}.`,
    );
    const w = this.declare?.(rebel, p, day, true);
    if (w) w.name = `Guerra de Sucessão de ${pn}`;
    return true;
  }

  /** Far, disloyal settlements of `p` (≥ COLONY_KM from the capital), grouped around the farthest. */
  private colonies(p: PolityId, loyaltyMax: number, minKm = COLONY_KM): SettlementId[] {
    const eng = this.engine();
    const m = eng?.livePolity(p);
    if (!m || !m.capital) return [];
    const cap = m.capital;
    let far: (typeof m.settlements)[number] | null = null;
    let farKm = minKm;
    for (const s of m.settlements) {
      if (s === cap || s.mobile || s.loyalty > loyaltyMax) continue;
      const k = kmBetween(s.lon, s.lat, cap.lon, cap.lat);
      if (k > farKm || (k === farKm && far && s.id < far.id)) {
        farKm = k;
        far = s;
      }
    }
    if (!far) return [];
    const out: SettlementId[] = [];
    for (const s of m.settlements)
      if (s !== cap && !s.mobile && kmBetween(s.lon, s.lat, cap.lon, cap.lat) >= minKm * 0.75 && kmBetween(s.lon, s.lat, far.lon, far.lat) <= Math.max(150, Math.min(700, minKm * 0.5))) out.push(s.id);
    return out.sort((x, y) => x - y);
  }

  /** The realm holds colonies far enough to free (view: "Libertar as colônias"). */
  hasColonies(p: PolityId): boolean {
    return this.colonies(p, 100).length > 0;
  }

  /** Colonial independence: `granted` (player order) is peaceful, else the colony rises (abstract war on it). */
  independence(p: PolityId, day: number, player: PolityId, granted: boolean, force = false): PolityId {
    const sh = this.sh;
    const grp = this.colonies(p, granted || force ? 100 : 55, force ? 1 : COLONY_KM);
    if (!grp.length) return 0;
    const pn = sh.shortName(p, day);
    const neo = this.secede(p, grp, day, "independence");
    if (!neo) return 0;
    this.stats.independences++;
    sh.emit(
      day,
      "independence",
      p === player ? 3 : 2,
      p === player ? "revolt" : "civBirth",
      [neo, p],
      sh.placeOf(neo, day),
      [{ kind: "distance", text: `longe demais do trono de ${pn}`, weight: 1 }],
      granted ? `${pn} liberta suas colônias` : `As colônias de ${pn} se declaram livres`,
      granted
        ? `${yearPhrase(day)}, ${sh.fullName(p, day)} concedeu a liberdade às suas terras do além, que se tornaram ${sh.fullName(neo, day)}.`
        : `${yearPhrase(day)}, as terras distantes de ${sh.fullName(p, day)} romperam com o trono e fundaram ${sh.fullName(neo, day)}.`,
    );
    // A granted freedom is sealed by a truce; a rising is fought.
    if (granted) this.dip.addTruce(p, neo, day + 20 * 365);
    return neo;
  }

  /** Dev: the farthest settlements of `p` rise whatever the distance. */
  forceIndependence(p: PolityId, day: number, player: PolityId): PolityId {
    return this.independence(p, day, player, false, true);
  }

  /** Dev: the line of `b` (married to `a`) dies now. */
  forceUnion(a: PolityId, b: PolityId, day: number, player: PolityId): boolean {
    const m = this.marriages.find((x) => (x.a === a && x.b === b) || (x.a === b && x.b === a));
    if (!m || !this.union(m, day, player)) return false;
    this.marriages.splice(this.marriages.indexOf(m), 1);
    return true;
  }

  /** Dev: `p` and the nearest small realms (any culture) league against `threat`. */
  forceFederation(p: PolityId, threat: PolityId, day: number): boolean {
    const sh = this.sh;
    const t = sh.polity(threat, day);
    const me = sh.polity(p, day);
    if (!t || !me) return false;
    const old = this.federationOf(p);
    if (old) this.feds.splice(this.feds.indexOf(old), 1);
    const cand = sh
      .polities(day)
      .filter((q) => q.id !== p && q.id !== threat && q.stage !== "band" && !this.federationOf(q.id) && !this.dip.atWar(q.id, p))
      .map((q) => ({ id: q.id, km: kmBetween(q.capitalLon, q.capitalLat, me.capitalLon, me.capitalLat) }))
      .sort((x, y) => x.km - y.km || x.id - y.id)
      .slice(0, 3)
      .map((q) => q.id);
    if (cand.length < 2) return false;
    return this.found([p, ...cand], threat, day, p);
  }

  private found(members: PolityId[], threat: PolityId, day: number, by: PolityId): boolean {
    const sh = this.sh;
    members.sort((x, y) => x - y);
    const word = sh.bridge?.word(by, mixSeed(threat, day)) ?? sh.shortName(by, day);
    const f: FederationRec = { id: this.nextFed++, name: `Liga de ${word}`, members: members.slice(0, 6), threat, day };
    this.feds.push(f);
    this.stats.federations++;
    sh.emit(
      day,
      "federation",
      2,
      "distant",
      f.members,
      sh.placeOf(by, day),
      [{ kind: "externalThreat", text: `diante do poder de ${sh.shortName(threat, day)}`, weight: 1 }],
      `Nasce a ${f.name}`,
      `${yearPhrase(day)}, ${f.members.length} reinos juraram defender uns aos outros contra ${sh.fullName(threat, day)}: nasce a ${f.name}.`,
    );
    return true;
  }

  // ---- federations ----

  /** `p` gathers the small realms of its culture near `threat` into a league. Null = formed. */
  formFederation(p: PolityId, threat: PolityId, day: number): OrderRejectReason | null {
    const sh = this.sh;
    const t = sh.polity(threat, day);
    const me = sh.polity(p, day);
    if (!t || !me || p === threat || me.stage === "band") return "invalid";
    if (this.federationOf(p)) return "busy";
    if (this.feds.length >= MAX_FEDERATIONS) return "limit";
    if (t.pop < me.pop * 2.5) return "invalid";
    const members = [p];
    for (const q of sh.polities(day)) {
      if (q.id === p || q.id === threat || q.cultureId !== me.cultureId || q.stage === "band" || q.pop * 2.5 > t.pop) continue;
      if (this.federationOf(q.id) || this.dip.atWar(q.id, p)) continue;
      if (kmBetween(q.capitalLon, q.capitalLat, t.capitalLon, t.capitalLat) > FED_RADIUS_KM) continue;
      members.push(q.id);
    }
    if (members.length < 3) return "outOfReach";
    this.found(members, threat, day, p);
    return null;
  }

  /** A war started: if a federation member was attacked, the league marches (the player joins by hand). */
  onWar(att: PolityId, def: PolityId, day: number, player: PolityId): void {
    const f = this.federationOf(def);
    if (!f || f.members.includes(att)) return;
    let n = 0;
    for (const q of f.members) {
      if (q === def || q === player || n >= 3 || !this.sh.isAlive(q) || this.dip.atWar(q, att) || this.married(q, att)) continue;
      if (this.declare?.(q, att, day)) n++;
    }
  }

  // ---- yearly work, spread over the months (one phase per month: crown.monthly stays cheap) ----

  monthly(day: number, player: PolityId, aiPlaysPlayer: boolean, borders: ReadonlySet<number>): void {
    const sh = this.sh;
    this.letterTick(day, player);
    const m = monthOf(day);
    if (m === 0) {
      // Cleanup: the dead leave marriages and leagues.
      if (this.marriages.some((x) => !sh.isAlive(x.a) || !sh.isAlive(x.b))) this.marriages = this.marriages.filter((x) => sh.isAlive(x.a) && sh.isAlive(x.b));
      for (const f of this.feds) if (f.members.some((q) => !sh.isAlive(q))) f.members = f.members.filter((q) => sh.isAlive(q));
      if (this.feds.some((f) => f.members.length < 2 || !sh.isAlive(f.threat))) this.feds = this.feds.filter((f) => f.members.length >= 2 && sh.isAlive(f.threat));
      return;
    }
    if (m === 6) {
      // Personal unions (one a year at most). Perf (M5 Passada B): their own month, apart from the
      // cleanup and the ranking; a realm at war is skipped before any polity lookup.
      for (const x of this.marriages.slice()) {
        if (!sh.isAlive(x.a) || !sh.isAlive(x.b) || this.dip.warsOf(x.a) > 0 || this.dip.warsOf(x.b) > 0) continue;
        if (!sh.rngFor("union", x.a, x.b, day).chance(UNION_CHANCE)) continue;
        if (this.union(x, day, player)) {
          this.marriages.splice(this.marriages.indexOf(x), 1);
          break;
        }
      }
      return;
    }
    if (m !== 2 && m !== 4 && m !== 5 && m !== 7 && m !== 8 && m !== 10) return;
    // The society's list (≤ 90 days old: the crown cache); already in ascending id order is not part
    // of the contract, so sort once per phase (no per-month allocation otherwise).
    // Perf: today's list even when a declaration dirtied it since (the strategy refreshed it this
    // morning); the dead are filtered, realms born today wait for the next phase.
    const list = sh.politiesToday(day).filter((p) => sh.isAlive(p.id)).sort((a, b) => a.id - b.id);
    const aiOf = (p: PolityId) => p !== player || aiPlaysPlayer;
    if (m === 2) {
      // AI civil wars (one a year).
      for (const p of list) {
        if (!aiOf(p.id) || p.id === player || p.stage === "band" || p.settlements < 4 || p.legitimacy >= WEAK_LEGITIMACY - 10) continue;
        if (!sh.rngFor("aiCivil", p.id, day).chance(AI_CIVIL_CHANCE)) continue;
        if (this.civilWar(p.id, day, player, true)) break;
      }
    } else if (m === 5) {
      // Colonial independence by a yearly roll is gone (GDD §6f 2026-12-04): far, disloyal towns now
      // rise through the levante (society risings + war of independence). Only a granted freedom
      // (player order) stays a peaceful split.
      for (const p of COLONIAL_ROLL ? list : []) {
        if (p.stage === "band" || p.settlements < 3 || !sh.rngFor("indep", p.id, day).chance(INDEPENDENCE_CHANCE)) continue;
        if (this.independence(p.id, day, player, false)) break;
      }
    } else if (m === 8) {
      // AI marriages: bordering houses of other lineages (at most 2 a year).
      let wed = 0;
      for (const p of list) {
        if (wed >= 2) break;
        if (!aiOf(p.id) || p.stage === "band" || this.spouses(p.id).length >= MAX_MARRIAGES_PER_REALM) continue;
        if (!sh.rngFor("aiMarry", p.id, day).chance(AI_MARRIAGE_CHANCE)) continue;
        let pick = 0;
        for (const q of list) {
          if (q.id === p.id || q.id === player || q.stage === "band" || q.lineageId === p.lineageId) continue;
          if (!borders.has(p.id < q.id ? p.id * 65536 + q.id : q.id * 65536 + p.id)) continue;
          if (!this.dip.atWar(p.id, q.id) && !this.married(p.id, q.id)) {
            pick = q.id;
            break;
          }
        }
        if (pick && !this.proposeMarriage(p.id, pick, day, player)) wed++;
      }
    } else if (m === 10) {
      // AI federations: around the largest kingdom/empire, small realms of one culture league (one a year).
      if (this.feds.length < MAX_FEDERATIONS) {
        let big: PolityInfo | null = null;
        for (const p of list) if ((p.stage === "kingdom" || p.stage === "empire") && (!big || p.pop > big.pop)) big = p;
        if (big && !this.feds.some((f) => f.threat === big!.id)) {
          for (const p of list) {
            if (!aiOf(p.id) || p.id === player || p.stage === "band" || p.pop * 2.5 > big.pop) continue;
            if (kmBetween(p.capitalLon, p.capitalLat, big.capitalLon, big.capitalLat) > FED_RADIUS_KM) continue;
            if (!sh.rngFor("aiFed", p.id, day).chance(0.25)) continue;
            if (!this.formFederation(p.id, big.id, day)) break;
          }
        }
      }
    } else if (m === 4) this.marriageLetter(day, player, list, borders);
    else if (m === 7) this.federationLetter(day, player, list);
  }

  // ---- letters to the player (M3: AI realms propose; `answerProposal` / `civilWar` orders) ----

  private canWrite(kind: string, day: number): boolean {
    const last = this.lastLetter[kind];
    return last === undefined || day - last >= LETTER_EVERY_YEARS * 365;
  }

  private send(kind: ProposalRec["kind"], from: PolityId, threat: PolityId, day: number, player: PolityId): void {
    const sh = this.sh;
    const rec: ProposalRec = { id: this.nextLetter++, kind, from, threat, day, expiresDay: day + LETTER_DAYS };
    this.proposals.push(rec);
    this.lastLetter[kind] = day;
    this.letters.sent++;
    const fn = sh.fullName(from, day);
    sh.emit(
      day,
      kind === "marriage" ? "marriage" : "federation",
      3,
      "succession",
      [from, player],
      sh.placeOf(from, day),
      [{ kind: "treaty", text: "por carta selada", weight: 1 }],
      kind === "marriage" ? `${sh.shortName(from, day)} propõe casamento` : `${sh.shortName(from, day)} propõe uma liga`,
      kind === "marriage"
        ? `${yearPhrase(day)}, chegou a carta de ${fn}: a casa propõe unir-se à sua em casamento.`
        : `${yearPhrase(day)}, ${fn} escreveu: diante de ${sh.fullName(threat, day)}, que os reinos pequenos jurem defender uns aos outros.`,
    );
    this.onLetter?.(rec.id, "proposal", day);
  }

  /** A bordering house of another lineage asks the player's house in marriage (rate-limited, seeded). */
  private marriageLetter(day: number, player: PolityId, list: readonly PolityInfo[], borders: ReadonlySet<number>): void {
    const sh = this.sh;
    if (!player || !this.canWrite("marriage", day) || this.proposals.some((x) => x.kind === "marriage")) return;
    const me = sh.polity(player, day);
    if (!me || me.stage === "band" || this.spouses(player).length >= MAX_MARRIAGES_PER_REALM) return;
    if (!sh.rngFor("letterMarriage", player, day).chance(LETTER_MARRIAGE_CHANCE)) return;
    let pick = 0;
    let best = -1;
    for (const q of list) {
      if (q.id === player || q.stage === "band" || q.lineageId === me.lineageId) continue;
      if (!borders.has(player < q.id ? player * 65536 + q.id : q.id * 65536 + player)) continue;
      if (this.dip.atWar(player, q.id) || this.married(player, q.id) || this.spouses(q.id).length >= MAX_MARRIAGES_PER_REALM) continue;
      if (q.pop > best) {
        best = q.pop;
        pick = q.id;
      }
    }
    if (pick) this.send("marriage", pick, 0, day, player);
  }

  /** A giant looms within FED_RADIUS_KM of the player's capital: a small neighbour asks for a league. */
  private federationLetter(day: number, player: PolityId, list: readonly PolityInfo[]): void {
    const sh = this.sh;
    if (!player || !this.canWrite("federation", day) || this.federationOf(player) || this.feds.length >= MAX_FEDERATIONS) return;
    if (this.proposals.some((x) => x.kind === "federation")) return;
    const me = sh.polity(player, day);
    if (!me || me.stage === "band") return;
    let big: PolityInfo | null = null;
    for (const q of list) {
      if (q.id === player || q.pop < me.pop * 2.5 || (q.stage !== "kingdom" && q.stage !== "empire" && q.stage !== "chiefdom")) continue;
      if (kmBetween(q.capitalLon, q.capitalLat, me.capitalLon, me.capitalLat) > FED_RADIUS_KM) continue;
      if (!big || q.pop > big.pop) big = q;
    }
    if (!big || this.married(player, big.id)) return;
    let from: PolityInfo | null = null;
    let fromKm = 1e9;
    for (const q of list) {
      if (q.id === player || q.id === big.id || q.stage === "band" || q.pop * 2.5 > big.pop || this.federationOf(q.id)) continue;
      if (this.dip.atWar(q.id, player) || this.dip.atWar(q.id, big.id)) continue;
      const km = kmBetween(q.capitalLon, q.capitalLat, me.capitalLon, me.capitalLat) + (q.cultureId === me.cultureId ? 0 : 400);
      if (km < fromKm && km < FED_RADIUS_KM) {
        fromKm = km;
        from = q;
      }
    }
    if (from) this.send("federation", from.id, big.id, day, player);
  }

  /** A weak succession in the player's realm: the pretender writes first (fight or cede the far half). */
  offerUltimatum(p: PolityId, day: number): boolean {
    const sh = this.sh;
    const info = sh.polity(p, day);
    if (this.ultimatum || !info || info.stage === "band" || info.settlements < 3 || info.legitimacy >= WEAK_LEGITIMACY) return false;
    if (!this.canWrite("civilWar", day) || !sh.rngFor("pretender", p, day).chance(0.5)) return false;
    const support = Math.min(0.7, Math.max(0.2, (WEAK_LEGITIMACY - info.legitimacy) / 60 + 0.2));
    this.ultimatum = { id: this.nextLetter++, polity: p, support: Math.round(support * 100) / 100, day, expiresDay: day + ULTIMATUM_DAYS };
    this.lastLetter.civilWar = day;
    this.letters.sent++;
    sh.emit(
      day,
      "civilWar",
      3,
      "revolt",
      [p],
      sh.placeOf(p, day),
      [{ kind: "succession", text: "por uma sucessão sem legitimidade", weight: 1 }],
      "Um pretendente reclama o seu trono",
      `${yearPhrase(day)}, um pretendente ao trono de ${sh.fullName(p, day)} exige as províncias distantes. Ceda-as, ou ele as erguerá em armas.`,
    );
    this.onLetter?.(this.ultimatum.id, "ultimatum", day);
    return true;
  }

  /** `answerProposal` order: validation + effects. Null = applied. */
  answerProposal(polityId: PolityId, id: number, accept: boolean, day: number, player: PolityId): OrderRejectReason | null {
    if (polityId !== player) return "notYours";
    const rec = this.proposals.find((x) => x.id === id);
    if (!rec) return "ended";
    if (typeof accept !== "boolean") return "invalid";
    this.proposals.splice(this.proposals.indexOf(rec), 1);
    if (!accept || !this.sh.isAlive(rec.from)) {
      this.letters.refused++;
      // A refused house remembers: a little legitimacy lost abroad, nothing more.
      if (!accept && rec.kind === "marriage") this.sh.bridge?.addLegitimacy(player, -1);
      return accept ? "ended" : null;
    }
    if (rec.kind === "marriage") {
      const why = this.proposeMarriage(rec.from, player, day, player);
      if (why) return why;
    } else {
      const sh = this.sh;
      if (this.federationOf(player) || this.feds.length >= MAX_FEDERATIONS || !sh.isAlive(rec.threat)) return "busy";
      const old = this.federationOf(rec.from);
      if (old) return "busy";
      const t = sh.polity(rec.threat, day);
      const members = [player, rec.from];
      if (t)
        for (const q of sh.polities(day, 90)) {
          if (members.length >= 5) break;
          if (members.includes(q.id) || q.id === rec.threat || q.stage === "band" || q.pop * 2.5 > t.pop || this.federationOf(q.id)) continue;
          if (this.dip.atWar(q.id, player) || this.dip.atWar(q.id, rec.from)) continue;
          if (kmBetween(q.capitalLon, q.capitalLat, t.capitalLon, t.capitalLat) > FED_RADIUS_KM * 0.6) continue;
          members.push(q.id);
        }
      this.found(members, rec.threat, day, rec.from);
    }
    this.letters.accepted++;
    return null;
  }

  /** `civilWar` order: fight (the pretender rises now) or concede (the far half leaves in peace + truce). */
  answerUltimatum(polityId: PolityId, id: number, choice: string, day: number, player: PolityId): OrderRejectReason | null {
    const u = this.ultimatum;
    if (polityId !== player) return "notYours";
    if (!u || u.id !== id) return "ended";
    if (choice !== "fight" && choice !== "concede") return "invalid";
    this.ultimatum = null;
    this.resolveUltimatum(u, choice === "concede", day, player);
    return null;
  }

  private resolveUltimatum(u: UltimatumRec, concede: boolean, day: number, player: PolityId): void {
    if (!this.sh.isAlive(u.polity)) return;
    if (!concede) {
      this.civilWar(u.polity, day, player, true);
      return;
    }
    const eng = this.engine();
    const m = eng?.livePolity(u.polity);
    if (!m || !m.capital) return;
    const cap = m.capital;
    const rest = m.settlements.filter((s) => s !== cap && !s.mobile);
    rest.sort((x, y) => kmBetween(y.lon, y.lat, cap.lon, cap.lat) - kmBetween(x.lon, x.lat, cap.lon, cap.lat) || x.id - y.id);
    const grp = rest.slice(0, Math.max(1, Math.floor(rest.length * u.support))).map((s) => s.id);
    const neo = this.secede(u.polity, grp, day, "pretenderPeace");
    if (!neo) return;
    this.stats.civilWars++;
    this.dip.addTruce(u.polity, neo, day + 20 * 365);
    this.sh.bridge?.addLegitimacy(u.polity, 10);
    const sh = this.sh;
    sh.emit(
      day,
      "civilWar",
      3,
      "succession",
      [neo, u.polity],
      sh.placeOf(neo, day),
      [{ kind: "succession", text: "pela paz com o pretendente", weight: 1 }],
      "O pretendente leva as províncias distantes",
      `${yearPhrase(day)}, para poupar o reino de uma guerra de sucessão, ${sh.fullName(u.polity, day)} cedeu as terras distantes ao pretendente, que fundou ${sh.fullName(neo, day)}.`,
    );
  }

  /** Expiry (monthly): an unanswered letter lapses; an unanswered pretender rises. */
  private letterTick(day: number, player: PolityId): void {
    if (this.proposals.length && this.proposals[0].expiresDay <= day) {
      const before = this.proposals.length;
      this.proposals = this.proposals.filter((x) => x.expiresDay > day && this.sh.isAlive(x.from));
      this.letters.expired += before - this.proposals.length;
    }
    const u = this.ultimatum;
    if (u && (u.expiresDay <= day || u.polity !== player)) {
      this.ultimatum = null;
      if (u.polity === player) this.resolveUltimatum(u, false, day, player);
    }
  }

  /** Snapshot view (pt-BR terms; HUD shape of ui/hud/crown/m3/m3View.ts). */
  view(day: number): {
    proposals: { id: number; kind: "marriage" | "federation"; fromName: string; terms: string; expiresDay: number }[];
    civilWar: { id: number; pretender: string; support: number; expiresDay: number } | null;
  } {
    const sh = this.sh;
    return {
      proposals: this.proposals.map((x) => ({
        id: x.id,
        kind: x.kind,
        fromName: sh.fullName(x.from, day),
        terms:
          x.kind === "marriage"
            ? "a herdeira da casa para o seu herdeiro; enquanto durar, não haverá guerra entre vocês"
            : `uma liga contra ${sh.shortName(x.threat, day)}: se ele atacar um, todos marcham`,
        expiresDay: x.expiresDay,
      })),
      civilWar: this.ultimatum
        ? { id: this.ultimatum.id, pretender: `Um pretendente de ${sh.shortName(this.ultimatum.polity, day)}`, support: this.ultimatum.support, expiresDay: this.ultimatum.expiresDay }
        : null,
    };
  }

  // ---- view / determinism / save ----

  checksum(h: number): number {
    h = fnvWord(h, this.nextFed);
    if (this.nextLetter !== 1) {
      h = fnvWord(h, this.nextLetter);
      for (const x of this.proposals) h = fnvWord(fnvWord(fnvWord(fnvWord(h, x.id), x.from), x.threat), x.expiresDay);
      if (this.ultimatum) h = fnvWord(fnvWord(h, this.ultimatum.id), this.ultimatum.expiresDay);
    }
    for (const m of this.marriages) h = fnvWord(fnvWord(fnvWord(h, m.a), m.b), m.day);
    for (const f of this.feds) {
      h = fnvWord(fnvWord(h, f.id), f.threat);
      for (const q of f.members) h = fnvWord(h, q);
    }
    return h;
  }
  save(): {
    marriages: MarriageRec[];
    feds: FederationRec[];
    nextFed: number;
    stats: RealmStats;
    letters?: { proposals: ProposalRec[]; nextLetter: number; lastLetter: Record<string, number>; ultimatum: UltimatumRec | null; counts: Realms["letters"] };
  } {
    return {
      marriages: this.marriages,
      feds: this.feds,
      nextFed: this.nextFed,
      stats: this.stats,
      letters: this.nextLetter === 1 ? undefined : { proposals: this.proposals, nextLetter: this.nextLetter, lastLetter: this.lastLetter, ultimatum: this.ultimatum, counts: this.letters },
    };
  }
  load(s: ReturnType<Realms["save"]> | undefined): void {
    this.marriages = s?.marriages ?? [];
    this.feds = s?.feds ?? [];
    this.nextFed = s?.nextFed ?? 1;
    this.stats = s?.stats ?? { civilWars: 0, marriages: 0, unions: 0, federations: 0, independences: 0 };
    const l = s?.letters;
    this.proposals = l?.proposals ?? [];
    this.nextLetter = l?.nextLetter ?? 1;
    this.lastLetter = l?.lastLetter ?? {};
    this.ultimatum = l?.ultimatum ?? null;
    this.letters = l?.counts ?? { sent: 0, accepted: 0, refused: 0, expired: 0 };
  }
}
