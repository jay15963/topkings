/**
 * M5 diplomacy (GDD §6c "Diplomacia", docs/M5-SPEC.md "Diplomacia, ranking e eventos"). Owned by sim-diplo.
 *
 * - Relations −100..+100 per pair of realms (symmetric, sparse): a pair absent from the map sits on its
 *   baseline (interests: neighbour, rival, faith, culture, power, treaties, marriage, war). A stored pair
 *   drifts back toward the baseline every month and is dropped once it is there again.
 * - Treaties per pair (bitmask): mapShare, openBorders (mutual), alliance, portShare (fleets repair and
 *   resupply in the other's ports: `canUsePort`, Passada B). Trade treaties stay in the economy (economy/treaties.ts).
 * - Reluctance: a realm signs when relation + interest ≥ the treaty's threshold.
 * - "Melhorar relações": one envoy per realm, +REL_ENVOY_MONTH a month for ENVOY_MONTHS.
 * - AI: a twelfth of the realms per month (id % 12) looks at its borders and proposes / breaks treaties or
 *   sends an envoy. Deterministic: seeded rolls, sorted iteration, nothing O(realms²) per day.
 */
import type { PolityId, PolityInfo } from "../types";
import { fnvWord } from "../world/math";
import { monthOf, pairKey, type CrownShared } from "./shared";

export type DiploTreaty = "mapShare" | "openBorders" | "alliance" | "portShare";
export const DIPLO_TREATIES: readonly DiploTreaty[] = ["mapShare", "openBorders", "alliance", "portShare"];
export const TREATY_BIT: Record<DiploTreaty, number> = { mapShare: 1, openBorders: 2, alliance: 4, portShare: 8 };
/** pt-BR names (UI + Chronicle). */
export const TREATY_NAME: Record<DiploTreaty, string> = {
  mapShare: "Compartilhar mapas",
  openBorders: "Fronteiras abertas",
  alliance: "Aliança",
  portShare: "Portos compartilhados",
};
/** Relation + interest the asked realm needs to sign (reluctance). */
export const TREATY_THRESHOLD: Record<DiploTreaty, number> = { mapShare: 5, openBorders: 25, alliance: 50, portShare: 20 };
/** Relation hit on the other side when a treaty is broken. */
export const TREATY_BREAK_HIT: Record<DiploTreaty, number> = { mapShare: 5, openBorders: 15, alliance: 35, portShare: 10 };
/** mapShare value (GDD §6h.1): +1 per this many unknown land blocks (~156 km) the partner knows… */
const MAP_VALUE_BLOCKS = 6;
/** …up to this much. */
const MAP_VALUE_MAX = 10;
/** Baseline bonus a treaty gives the pair while it lasts. */
const TREATY_BASE: Record<DiploTreaty, number> = { mapShare: 4, openBorders: 8, alliance: 20, portShare: 5 };

export const REL_MIN = -100;
export const REL_MAX = 100;
/** Refusing a call to arms (GDD §6c Aliança). */
export const REL_REFUSE_CALL = -30;
/** A refused proposal stings a little. */
export const REL_REFUSE_PROPOSAL = -5;
/** Joining an ally's war. */
export const REL_JOIN_WAR = 15;
/** War declared on someone. */
export const REL_WAR = -60;
export const REL_ENVOY_MONTH = 3;
export const ENVOY_MONTHS = 24;
/** Monthly drift of a stored relation back toward its baseline. */
const DRIFT = 1;
/** Perf (M5 Passada B): a third of the stored pairs drift each month (pairKey % 3), DRIFT × 3 at a time. */
const DRIFT_SPLIT = 3;
/** A realm keeps at most this many alliances (reluctance: a fourth is refused). */
export const MAX_ALLIES = 3;
/** Months a realm waits after any proposal to the same realm. */
export const PROPOSAL_COOLDOWN_DAYS = 365;

export interface EnvoyRec {
  from: PolityId;
  to: PolityId;
  until: number;
}

/** What the relations module needs from the crown (installed by crown/index.ts). */
export interface RelationsHost {
  /** Pair keys (lo·65536+hi) of realms sharing a border (the crown's rolling adjacency). */
  borders(): ReadonlySet<number>;
  married(a: PolityId, b: PolityId): boolean;
  atWar(a: PolityId, b: PolityId): boolean;
  hasTruce(a: PolityId, b: PolityId, day: number): boolean;
  /** The player's realm (AI never acts for it unless `aiForPlayer`). */
  player(): PolityId;
  aiForPlayer(): boolean;
  /** Territory reveal (sim-explore's revealPolity). */
  reveal(viewer: PolityId, target: PolityId): void;
  /** Known maps (GDD §6h.1): merge both realms' maps (mapShare). Optional (tests / stand-ins). */
  shareMaps?(a: PolityId, b: PolityId): void;
  /** Known maps: land blocks `from` knows that `of` does not. */
  mapGain?(of: PolityId, from: PolityId): number;
  /** Sends a pact proposal / break / envoy through the crown's validator (AI path). */
  submit(kind: "improve" | "propose" | "break", from: PolityId, to: PolityId, treaty: DiploTreaty | null, day: number): void;
}

/** One realm as the player's diplomacy card sees it (snapshot `diplo.realms`). */
export interface DiploRealmView {
  id: PolityId;
  /** Relation −100..+100 with the player's realm. */
  rel: number;
  /** What the AI thinks of the player beyond the relation (interest, −50..+50). */
  interest: number;
  /** Treaties with the player. */
  treaties: DiploTreaty[];
  atWar: boolean;
  ally: boolean;
  /** Units of the player may enter its land. */
  canEnter: boolean;
  /** Margin per treaty (relation + interest − threshold): ≥ 0 = it would sign today. */
  margin: Record<DiploTreaty, number>;
  /** Short reasons for the relation (pt-BR), e.g. "Vizinhos (−5)". */
  reasons: string[];
}

export interface DiploSnapshot {
  realms: DiploRealmView[];
  /** The player's envoy (null = none). */
  envoy: { targetId: PolityId; untilDay: number } | null;
  /** Allies of the player (ids). */
  allies: PolityId[];
}

const NO_PARTNERS: readonly PolityId[] = [];
const clampRel = (v: number) => (v > REL_MAX ? REL_MAX : v < REL_MIN ? REL_MIN : v);

export class Relations {
  readonly sh: CrownShared;
  host: RelationsHost | null = null;
  /** pairKey → stored relation (drifts to the baseline). */
  rel = new Map<number, number>();
  /** pairKey → treaty bitmask. */
  treaties = new Map<number, number>();
  envoys: EnvoyRec[] = [];
  /** pairKey·4+treatyIndex → day of the last proposal (cooldown, AI + player). */
  lastProposal = new Map<number, number>();
  /** Alliances per realm, rebuilt when the treaty map changed (tRev). */
  private allyCnt = new Map<number, number>();
  private allyCntRev = -1;
  private tRev = 0;
  allyCount(p: PolityId): number {
    if (this.allyCntRev !== this.tRev) {
      this.allyCnt.clear();
      for (const [k, m] of this.treaties) {
        if (!(m & TREATY_BIT.alliance)) continue;
        const lo = Math.floor(k / 65536);
        const hi = k % 65536;
        this.allyCnt.set(lo, (this.allyCnt.get(lo) ?? 0) + 1);
        this.allyCnt.set(hi, (this.allyCnt.get(hi) ?? 0) + 1);
      }
      this.allyCntRev = this.tRev;
    }
    return this.allyCnt.get(p) ?? 0;
  }
  /** Bumped on every change (view cache). */
  rev = 0;
  /**
   * View lookups go through this (set only inside view()): the crown's polity cache must never be
   * refreshed by a snapshot, or the AI's cached reads would depend on when the UI asked (determinism).
   */
  private look: ((id: PolityId) => PolityInfo | null) | null = null;
  private info(id: PolityId, day: number): PolityInfo | null {
    return this.look ? this.look(id) : this.sh.polity(id, day);
  }

  constructor(sh: CrownShared) {
    this.sh = sh;
  }

  // ---- read side ----

  treatyMask(a: PolityId, b: PolityId): number {
    if (!a || !b || a === b) return 0;
    return this.treaties.get(pairKey(a, b)) ?? 0;
  }
  has(a: PolityId, b: PolityId, t: DiploTreaty): boolean {
    return (this.treatyMask(a, b) & TREATY_BIT[t]) !== 0;
  }
  isAlly(a: PolityId, b: PolityId): boolean {
    return this.has(a, b, "alliance");
  }
  /**
   * M5 Passada B (navy): fleets of `a` may repair and resupply in `b`'s ports — own ports, an alliance or
   * "Portos compartilhados" (portShare). Not open borders alone, not war.
   */
  canUsePort(a: PolityId, b: PolityId): boolean {
    if (!a || !b) return false;
    if (a === b) return true;
    return (this.treatyMask(a, b) & (TREATY_BIT.alliance | TREATY_BIT.portShare)) !== 0;
  }
  /** Realms whose ports `p`'s fleets may use (alliance or portShare), ascending; rebuilt when treaties change. */
  portPartners(p: PolityId): readonly PolityId[] {
    if (this.partnersRev !== this.tRev) {
      this.partners.clear();
      const add = (a: number, b: number) => {
        let l = this.partners.get(a);
        if (!l) this.partners.set(a, (l = []));
        l.push(b);
      };
      for (const [k, m] of this.treaties) {
        if (!(m & (TREATY_BIT.alliance | TREATY_BIT.portShare))) continue;
        const lo = Math.floor(k / 65536);
        const hi = k % 65536;
        add(lo, hi);
        add(hi, lo);
      }
      for (const l of this.partners.values()) l.sort((x, y) => x - y);
      this.partnersRev = this.tRev;
    }
    return this.partners.get(p) ?? NO_PARTNERS;
  }
  private partners = new Map<number, number[]>();
  private partnersRev = -1;

  alliesOf(p: PolityId, out: PolityId[] = []): PolityId[] {
    out.length = 0;
    for (const [k, m] of this.treaties) {
      if (!(m & TREATY_BIT.alliance)) continue;
      const lo = Math.floor(k / 65536);
      const hi = k % 65536;
      if (lo === p) out.push(hi);
      else if (hi === p) out.push(lo);
    }
    return out.sort((x, y) => x - y);
  }

  /** Relation of the pair now (stored or baseline). */
  get(a: PolityId, b: PolityId, day: number): number {
    if (!a || !b || a === b) return 0;
    const v = this.rel.get(pairKey(a, b));
    return v !== undefined ? v : this.baseline(a, b, day);
  }

  /** Where the pair's relation rests (neighbours, faith, culture, treaties, marriage, war, truce). */
  baseline(a: PolityId, b: PolityId, day: number, reasons?: string[]): number {
    const h = this.host;
    const pa = this.info(a, day);
    const pb = this.info(b, day);
    let v = 0;
    const add = (d: number, why: string) => {
      if (!d) return;
      v += d;
      if (reasons) reasons.push(`${why} (${d > 0 ? "+" : "−"}${Math.abs(Math.round(d))})`);
    };
    if (pa && pb) {
      if (pa.cultureId && pa.cultureId === pb.cultureId) add(10, "Mesma cultura");
      if (pa.numeId && pa.numeId === pb.numeId) add(10, "Mesma fé");
      else if (pa.numeId && pb.numeId) add(-5, "Fés diferentes");
    }
    if (h) {
      const k = pairKey(a, b);
      if (h.borders().has(k)) {
        add(-5, "Vizinhos");
        if (pa && pb && rivalPower(pa, pb)) add(-15, "Rivais de força parecida");
      }
      if (h.married(a, b)) add(25, "Casas casadas");
      if (h.atWar(a, b)) add(REL_WAR, "Em guerra");
      else if (h.hasTruce(a, b, day)) add(-15, "Trégua recente");
    }
    const m = this.treatyMask(a, b);
    for (const t of DIPLO_TREATIES) if (m & TREATY_BIT[t]) add(TREATY_BASE[t], TREATY_NAME[t]);
    return clampRel(v);
  }

  /**
   * What `of` gains from a closer tie with `to` beyond the relation (AI interest): a common enemy, a
   * strong friend for a small realm, a rival neighbour, a realm at war (dangerous ally).
   */
  interest(of: PolityId, to: PolityId, day: number): number {
    const h = this.host;
    const po = this.info(of, day);
    const pt = this.info(to, day);
    if (!po || !pt) return 0;
    let v = 0;
    // Power: a small realm wants a big friend; a big one cares less.
    const ratio = pt.pop / Math.max(1, po.pop);
    v += ratio > 1 ? Math.min(20, 10 * Math.log2(ratio)) : Math.max(-10, 5 * Math.log2(ratio));
    if (h) {
      // A common enemy (each at war with the same realm).
      const eo = this.enemiesC(of);
      const et = this.enemiesC(to);
      if (eo.some((x) => et.includes(x))) v += 25;
      // The other is at war: dragged into it.
      if (et.length && !eo.length) v -= 10;
    }
    return Math.max(-50, Math.min(50, Math.round(v)));
  }

  /** Perf (M5): enemies memo while the AI month runs (no war starts or ends inside it). */
  private enemyMemo: Map<PolityId, PolityId[]> | null = null;
  private enemiesC(p: PolityId): PolityId[] {
    const memo = this.enemyMemo;
    if (!memo) return this.enemies(p);
    let v = memo.get(p);
    if (!v) memo.set(p, (v = this.enemies(p)));
    return v;
  }

  /** Overridden by the crown with the diplomacy's enemiesOf (kept tiny). */
  enemies: (p: PolityId) => PolityId[] = () => [];

  /** Relation + interest − threshold (≥ 0 = `to` would sign `t` with `from` today). */
  margin(from: PolityId, to: PolityId, t: DiploTreaty, day: number): number {
    if (t === "alliance" && this.allyCount(to) >= MAX_ALLIES) return -100;
    return Math.round(this.get(from, to, day) + this.interest(to, from, day) + (t === "mapShare" ? this.mapValue(to, from) : 0) - TREATY_THRESHOLD[t]);
  }

  /**
   * GDD §6h.1 "Mapa conhecido da IA": what a map share is worth to `of` beyond the relation: +1 per
   * MAP_VALUE_BLOCKS land blocks `from` knows and `of` does not, up to MAP_VALUE_MAX.
   */
  mapValue(of: PolityId, from: PolityId): number {
    const g = this.host?.mapGain?.(of, from) ?? 0;
    return Math.min(MAP_VALUE_MAX, Math.floor(g / MAP_VALUE_BLOCKS));
  }

  /**
   * Partners of a map share merge their known maps once a year (a twelfth of the pairs a month,
   * pairKey % 12; sorted keys, so a resumed game merges in the same order).
   */
  private shareMapsMonth(day: number): void {
    const h = this.host;
    if (!h?.shareMaps || !this.treaties.size) return;
    const phase = monthOf(day) % 12;
    const keys: number[] = [];
    for (const [k, m] of this.treaties) if (m & TREATY_BIT.mapShare && k % 12 === phase) keys.push(k);
    keys.sort((x, y) => x - y);
    for (const k of keys) h.shareMaps(Math.floor(k / 65536), k % 65536);
  }

  // ---- write side ----

  add(a: PolityId, b: PolityId, d: number, day: number): void {
    if (!a || !b || a === b || !d) return;
    const k = pairKey(a, b);
    const cur = this.rel.get(k);
    this.rel.set(k, clampRel(Math.round((cur !== undefined ? cur : this.baseline(a, b, day)) + d)));
    this.rev++;
  }

  sign(a: PolityId, b: PolityId, t: DiploTreaty): void {
    const k = pairKey(a, b);
    this.treaties.set(k, (this.treaties.get(k) ?? 0) | TREATY_BIT[t]);
    this.rev++;
    this.tRev++;
  }

  unsign(a: PolityId, b: PolityId, t: DiploTreaty): boolean {
    const k = pairKey(a, b);
    const m = this.treaties.get(k) ?? 0;
    if (!(m & TREATY_BIT[t])) return false;
    const n = m & ~TREATY_BIT[t];
    if (n) this.treaties.set(k, n);
    else this.treaties.delete(k);
    this.rev++;
    this.tRev++;
    return true;
  }

  /** War between a and b: alliances/open borders between them end (a war cancels them). */
  onWar(a: PolityId, b: PolityId, day: number): void {
    this.add(a, b, REL_WAR / 2, day);
    const k = pairKey(a, b);
    if (this.treaties.has(k)) {
      this.treaties.delete(k);
      this.rev++;
      this.tRev++;
    }
  }

  envoyOf(p: PolityId): EnvoyRec | null {
    for (const e of this.envoys) if (e.from === p) return e;
    return null;
  }

  sendEnvoy(from: PolityId, to: PolityId, day: number): void {
    this.envoys = this.envoys.filter((e) => e.from !== from);
    this.envoys.push({ from, to, until: day + ENVOY_MONTHS * 30 });
    this.envoys.sort((x, y) => x.from - y.from);
    this.rev++;
  }

  proposalCooldown(a: PolityId, b: PolityId, t: DiploTreaty, day: number): boolean {
    const d = this.lastProposal.get(pairKey(a, b) * 4 + DIPLO_TREATIES.indexOf(t));
    return d !== undefined && day - d < PROPOSAL_COOLDOWN_DAYS;
  }
  markProposal(a: PolityId, b: PolityId, t: DiploTreaty, day: number): void {
    this.lastProposal.set(pairKey(a, b) * 4 + DIPLO_TREATIES.indexOf(t), day);
  }

  // ---- monthly ----

  /** Drift, envoys, dead realms, AI decisions for a twelfth of the realms. */
  monthly(day: number): void {
    const sh = this.sh;
    // Envoys.
    if (this.envoys.length) {
      const keep: EnvoyRec[] = [];
      for (const e of this.envoys) {
        if (!sh.isAlive(e.from) || !sh.isAlive(e.to) || day >= e.until) continue;
        const cur = this.get(e.from, e.to, day);
        // Slower above +50: an envoy alone does not make a sworn friend.
        this.add(e.from, e.to, cur >= 50 ? 1 : REL_ENVOY_MONTH, day);
        keep.push(e);
      }
      if (keep.length !== this.envoys.length) this.rev++;
      this.envoys = keep;
    }
    // Drift toward the baseline (sorted keys: same order after a resume). Perf (Passada B): this month's
    // third of the pairs only (pairKey % DRIFT_SPLIT), each moving DRIFT_SPLIT steps.
    if (this.rel.size) {
      const phase = monthOf(day) % DRIFT_SPLIT;
      const step = DRIFT * DRIFT_SPLIT;
      const keys: number[] = [];
      for (const k of this.rel.keys()) if (k % DRIFT_SPLIT === phase) keys.push(k);
      keys.sort((x, y) => x - y);
      const envoyPairs = new Set(this.envoys.map((e) => pairKey(e.from, e.to)));
      for (const k of keys) {
        const a = Math.floor(k / 65536);
        const b = k % 65536;
        if (!sh.isAlive(a) || !sh.isAlive(b)) {
          this.rel.delete(k);
          continue;
        }
        if (envoyPairs.has(k)) continue;
        const v = this.rel.get(k) ?? 0;
        const base = this.baseline(a, b, day);
        if (Math.abs(v - base) <= step) this.rel.delete(k);
        else this.rel.set(k, v + (base > v ? step : -step));
      }
      this.rev++;
    }
    // Treaties with the dead go.
    if (this.treaties.size) {
      // Perf (Passada B): collect first, no sort unless someone died (deleting is order-free).
      let dead: number[] | null = null;
      for (const k of this.treaties.keys()) if (!sh.isAlive(Math.floor(k / 65536)) || !sh.isAlive(k % 65536)) (dead ??= []).push(k);
      if (dead)
        for (const k of dead) {
          this.treaties.delete(k);
          this.rev++;
          this.tRev++;
        }
    }
    if (this.lastProposal.size > 4096) {
      for (const [k, d] of [...this.lastProposal]) if (day - d >= PROPOSAL_COOLDOWN_DAYS) this.lastProposal.delete(k);
    }
    this.shareMapsMonth(day);
    this.aiMonth(day);
  }

  /** AI: realms with id % 12 === month % 12 look at their borders (sorted pairs). */
  private aiMonth(day: number): void {
    const h = this.host;
    if (!h) return;
    const phase = monthOf(day) % 12;
    const player = h.player();
    const forPlayer = h.aiForPlayer();
    // Perf (M5): only the pairs with a side on this month's phase (same order: sorted after the filter).
    const pairs: number[] = [];
    for (const k of h.borders()) if (Math.floor(k / 65536) % 12 === phase || (k % 65536) % 12 === phase) pairs.push(k);
    pairs.sort((x, y) => x - y);
    this.enemyMemo = new Map();
    try {
      this.aiPairs(pairs, phase, player, forPlayer, day);
    } finally {
      this.enemyMemo = null;
    }
  }

  private aiPairs(pairs: number[], phase: number, player: PolityId, forPlayer: boolean, day: number): void {
    let acts = 0;
    for (const k of pairs) {
      if (acts >= 24) break;
      const lo = Math.floor(k / 65536);
      const hi = k % 65536;
      for (const [me, other] of [
        [lo, hi],
        [hi, lo],
      ] as const) {
        if (me % 12 !== phase) continue;
        if (me === player && !forPlayer) continue;
        if (!this.sh.isAlive(me) || !this.sh.isAlive(other)) continue;
        const info = this.sh.polity(me, day);
        if (!info) continue;
        // Bands deal with the player's people only (GDD §6c 2026-12-02): AI realms and bands keep the
        // M1 rhythm between themselves.
        if (me !== player && other !== player && (info.stage === "band" || this.info(other, day)?.stage === "band")) continue;
        if (this.aiPair(me, other, day)) acts++;
      }
    }
  }

  /** One AI realm considers one neighbour. Returns true if it acted. */
  private aiPair(me: PolityId, other: PolityId, day: number): boolean {
    const h = this.host!;
    if (h.atWar(me, other)) return false;
    const rel = this.get(me, other, day);
    const m = this.treatyMask(me, other);
    // Perf (M5): the rng (pure in me/other/day) and both interests are built lazily, once per pair.
    let rngC: ReturnType<CrownShared["rngFor"]> | null = null;
    const rng = { chance: (pr: number) => (rngC ??= this.sh.rngFor("diploAi", me, other, day)).chance(pr) };
    let myI: number | null = null;
    let theirI: number | null = null;
    const myInterest = () => (myI ??= this.interest(me, other, day));
    const theirInterest = () => (theirI ??= this.interest(other, me, day));
    // Break: a sour relation ends the closest tie.
    if (m && rel < -25) {
      for (const t of ["alliance", "openBorders", "mapShare", "portShare"] as const)
        if (m & TREATY_BIT[t]) {
          h.submit("break", me, other, t, day);
          return true;
        }
    }
    // Propose: the cheapest treaty the other would sign, highest value first.
    for (const t of ["alliance", "openBorders", "mapShare"] as const) {
      if (m & TREATY_BIT[t]) continue;
      if (this.proposalCooldown(me, other, t, day)) continue;
      // A map share is worth more to a realm that would learn new land (GDD §6h.1).
      // The map value (a 4 KB scan) is only computed when it could change the verdict.
      const myBase = rel + myInterest();
      if (myBase - TREATY_THRESHOLD[t] < 0) {
        if (t !== "mapShare" || myBase + MAP_VALUE_MAX - TREATY_THRESHOLD[t] < 0) continue;
        if (myBase + this.mapValue(me, other) - TREATY_THRESHOLD[t] < 0) continue;
      }
      // = margin(me, other, t, day) with the cached interest
      if (t === "alliance" && this.allyCount(other) >= MAX_ALLIES) continue;
      const theirBase = rel + theirInterest();
      if (Math.round(theirBase - TREATY_THRESHOLD[t]) < 0) {
        if (t !== "mapShare" || Math.round(theirBase + MAP_VALUE_MAX - TREATY_THRESHOLD[t]) < 0) continue;
        if (Math.round(theirBase + this.mapValue(other, me) - TREATY_THRESHOLD[t]) < 0) continue;
      }
      if (t === "alliance" && this.allyCount(me) >= MAX_ALLIES) continue;
      if (!rng.chance(t === "alliance" ? 0.25 : 0.5)) continue;
      h.submit("propose", me, other, t, day);
      return true;
    }
    // Envoy toward a strong neighbour we like a little.
    if (!this.envoyOf(me) && rel > -20 && rel < 40 && myInterest() > 5 && rng.chance(0.15)) {
      h.submit("improve", me, other, null, day);
      return true;
    }
    return false;
  }

  // ---- view (player) ----

  view(player: PolityId, day: number, list: readonly PolityInfo[], canEnter: (a: PolityId, b: PolityId) => boolean): DiploSnapshot {
    const h = this.host;
    const realms: DiploRealmView[] = [];
    const byId = new Map<number, PolityInfo>();
    for (const p of list) byId.set(p.id, p);
    this.look = (id) => byId.get(id) ?? null;
    for (const p of list) {
      if (p.id === player) continue;
      const reasons: string[] = [];
      const stored = this.rel.get(pairKey(player, p.id));
      const base = this.baseline(player, p.id, day, reasons);
      const rel = stored !== undefined ? stored : base;
      if (stored !== undefined && stored !== base) reasons.push(`Lembranças recentes (${stored > base ? "+" : "−"}${Math.abs(stored - base)})`);
      const mask = this.treatyMask(player, p.id);
      const interest = this.interest(p.id, player, day);
      const margin = {} as Record<DiploTreaty, number>;
      for (const t of DIPLO_TREATIES)
        margin[t] =
          t === "alliance" && this.allyCount(p.id) >= MAX_ALLIES
            ? -100
            : // The map value (a 4 KB scan per realm) only matters while the maps are not shared yet.
              Math.round(rel + interest + (t === "mapShare" && !(mask & TREATY_BIT.mapShare) ? this.mapValue(p.id, player) : 0) - TREATY_THRESHOLD[t]);
      realms.push({
        id: p.id,
        rel,
        interest,
        treaties: DIPLO_TREATIES.filter((t) => mask & TREATY_BIT[t]),
        atWar: h ? h.atWar(player, p.id) : false,
        ally: (mask & TREATY_BIT.alliance) !== 0,
        canEnter: canEnter(player, p.id),
        margin,
        reasons,
      });
    }
    this.look = null;
    const e = this.envoyOf(player);
    return { realms, envoy: e ? { targetId: e.to, untilDay: e.until } : null, allies: this.alliesOf(player) };
  }

  // ---- checksum / codec ----

  checksum(h: number): number {
    for (const k of [...this.rel.keys()].sort((x, y) => x - y)) {
      h = fnvWord(h, k);
      h = fnvWord(h, (this.rel.get(k) ?? 0) & 0xffff);
    }
    for (const k of [...this.treaties.keys()].sort((x, y) => x - y)) {
      h = fnvWord(h, k);
      h = fnvWord(h, this.treaties.get(k) ?? 0);
    }
    for (const e of this.envoys) {
      h = fnvWord(h, e.from);
      h = fnvWord(h, e.to);
      h = fnvWord(h, e.until);
    }
    return h;
  }

  get empty(): boolean {
    return !this.rel.size && !this.treaties.size && !this.envoys.length && !this.lastProposal.size;
  }

  save(): { rel: [number, number][]; treaties: [number, number][]; envoys: EnvoyRec[]; last: [number, number][] } {
    const sorted = (m: Map<number, number>) => [...m].sort((a, b) => a[0] - b[0]);
    return { rel: sorted(this.rel), treaties: sorted(this.treaties), envoys: this.envoys.slice(), last: sorted(this.lastProposal) };
  }

  load(s: ReturnType<Relations["save"]> | undefined): void {
    this.rel = new Map(s?.rel ?? []);
    this.treaties = new Map(s?.treaties ?? []);
    this.envoys = (s?.envoys ?? []).slice();
    this.lastProposal = new Map(s?.last ?? []);
    this.rev++;
    this.tRev++;
  }
}

/** Neighbours of similar strength are rivals (pop within ×1.5 both ways, both past the tribe). */
function rivalPower(a: PolityInfo, b: PolityInfo): boolean {
  if (a.stage === "band" || b.stage === "band" || a.stage === "tribe" || b.stage === "tribe") return false;
  const r = a.pop / Math.max(1, b.pop);
  return r > 0.67 && r < 1.5;
}

/**
 * M5 diplomacy orders (crown validator; appended to crownTypes `Order`). `proposePact`/`breakPact` are
 * the spec's proposeTreaty/breakTreaty: renamed because the M4 economy already owns `proposeTreaty`
 * (trade treaties, `terms`). The answer to a proposal to an AI realm is immediate (ok = signed,
 * reason "refused" = declined); a proposal to the player arrives as a pending decision (answerEvent).
 */
export type DiploOrder =
  /** Send an envoy: +3 relation a month for 24 months (one envoy per realm). */
  | { kind: "improveRelations"; polityId: PolityId; targetId: PolityId }
  | { kind: "proposePact"; polityId: PolityId; targetId: PolityId; treaty: DiploTreaty }
  | { kind: "breakPact"; polityId: PolityId; targetId: PolityId; treaty: DiploTreaty }
  /** Call the realm's allies into war `warId` (defensive or offensive; each ally answers once per war). */
  | { kind: "callAllies"; polityId: PolityId; warId: number }
  /** Answer the pending decision event (snapshot `pendingEvent`). */
  | { kind: "answerEvent"; polityId: PolityId; eventId: number; choice: number };
