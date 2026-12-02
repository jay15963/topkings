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
import { yearPhrase, type CrownShared } from "./shared";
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
  /** Set by the crown: declares a war without the Autoridade charge (rebels, federation allies). */
  declare: ((att: PolityId, def: PolityId, day: number) => { name: string } | null) | null = null;

  readonly sh: CrownShared;
  readonly dip: Diplomacy;

  constructor(sh: CrownShared, dip: Diplomacy) {
    this.sh = sh;
    this.dip = dip;
  }

  get empty(): boolean {
    return !this.marriages.length && !this.feds.length && this.nextFed === 1;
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
    const w = this.declare?.(rebel, p, day);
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

  // ---- yearly ----

  yearly(day: number, player: PolityId, aiPlaysPlayer: boolean, borders: ReadonlySet<number>): void {
    const sh = this.sh;
    // Cleanup: the dead leave marriages and leagues.
    this.marriages = this.marriages.filter((m) => sh.isAlive(m.a) && sh.isAlive(m.b));
    for (const f of this.feds) f.members = f.members.filter((q) => sh.isAlive(q));
    this.feds = this.feds.filter((f) => f.members.length >= 2 && sh.isAlive(f.threat));
    // Personal unions (one a year at most).
    for (const m of this.marriages.slice()) {
      if (!sh.rngFor("union", m.a, m.b, day).chance(UNION_CHANCE)) continue;
      if (this.union(m, day, player)) {
        this.marriages.splice(this.marriages.indexOf(m), 1);
        break;
      }
    }
    const list = sh.polities(day, 90).slice().sort((a, b) => a.id - b.id);
    const aiOf = (p: PolityId) => p !== player || aiPlaysPlayer;
    // AI civil wars (one a year).
    for (const p of list) {
      if (!aiOf(p.id) || p.id === player || p.stage === "band" || p.settlements < 4 || p.legitimacy >= WEAK_LEGITIMACY - 10) continue;
      if (!sh.rngFor("aiCivil", p.id, day).chance(AI_CIVIL_CHANCE)) continue;
      if (this.civilWar(p.id, day, player, true)) break;
    }
    // Colonial independence (one a year; the player's colonies too — it may grant them first).
    for (const p of list) {
      if (p.stage === "band" || p.settlements < 3 || !sh.rngFor("indep", p.id, day).chance(INDEPENDENCE_CHANCE)) continue;
      if (this.independence(p.id, day, player, false)) break;
    }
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
  }

  // ---- view / determinism / save ----

  checksum(h: number): number {
    h = fnvWord(h, this.nextFed);
    for (const m of this.marriages) h = fnvWord(fnvWord(fnvWord(h, m.a), m.b), m.day);
    for (const f of this.feds) {
      h = fnvWord(fnvWord(h, f.id), f.threat);
      for (const q of f.members) h = fnvWord(h, q);
    }
    return h;
  }
  save(): { marriages: MarriageRec[]; feds: FederationRec[]; nextFed: number; stats: RealmStats } {
    return { marriages: this.marriages, feds: this.feds, nextFed: this.nextFed, stats: this.stats };
  }
  load(s: ReturnType<Realms["save"]> | undefined): void {
    this.marriages = s?.marriages ?? [];
    this.feds = s?.feds ?? [];
    this.nextFed = s?.nextFed ?? 1;
    this.stats = s?.stats ?? { civilWars: 0, marriages: 0, unions: 0, federations: 0, independences: 0 };
  }
}
