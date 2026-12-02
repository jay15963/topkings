/**
 * The Lume module (docs/M2-SPEC.md §13, M2b): Profecia, heroes' deeds and Semideuses, Rascunho
 * hunt/tame, Relicários. Owned by sim-lume.
 *
 * Deterministic (§2.13): no Math.random, no wall clock. Every roll comes from a stateless stream
 * derived from the world seed + stable keys (kind, ids, day), so the codec saves no RNG state and a
 * resumed run rolls the same numbers. Iteration is always by ascending id. Lume/Riqueza/armies/
 * Nascentes live elsewhere and are touched only through the narrow `LumeDeps`.
 */
import { createRng, mixSeed, RASCUNHO_LABEL, type Rng } from "../../core/names";
import { DAYS_PER_YEAR, START_YEAR_AS } from "../../core/types";
import { kmBetween } from "../society/dmath";
import { readJson, writeJson } from "../save/codec";
import { fnvWord } from "../world/math";
import type { ArmyId, PolityId, SettlementId, StateCodec, StateReader, StateWriter } from "../types";
import { heroEpithet, heroTraits, syllables } from "./names";
import {
  DEED_SCORE,
  HERO_BIRTH_SCORE,
  HERO_BONUS,
  HEROIC_ODDS,
  HUNT_NASCENTE_DIM,
  LEGADO_HUNT,
  LEGADO_RELIQUARY,
  LEGADO_SEMIDEUS,
  LEGADO_TAME,
  LUME_COST,
  LUME_ORDER_KINDS,
  MAX_HEROES_PER_REALM,
  PROPHECY_HORIZON_DAYS,
  PROPHET_AI_WEIGHT,
  PROPHET_EXPOSED_DAYS,
  RASCUNHO_REACH_KM,
  RASCUNHO_STRENGTH,
  RELIQUARY_CAPACITY,
  RELIQUARY_MIN_STAGE,
  SEMIDEUS_SCORE,
  TAMED_FORM,
  type Deed,
  type DeedKind,
  type HeroInfo,
  type HuntResult,
  type KnownIntent,
  type LumeDeps,
  type LumeOrder,
  type LumeOrderResult,
  type LumeSnapshot,
  type ProphecyKind,
  type ProphecyVision,
  type RascunhoFate,
  type ReliquaryInfo,
  type TombInfo,
} from "./types";

export * from "./types";

/** One-shot events for Simulation → Chronicle / notices / render brushes (drained each day boundary). */
export type LumeEvent =
  | { type: "vision"; vision: ProphecyVision }
  | { type: "hunt"; result: HuntResult }
  | { type: "heroBorn"; hero: HeroInfo }
  | { type: "heroDied"; hero: HeroInfo; tomb: TombInfo | null }
  | { type: "reliquaryBuilt"; reliquary: ReliquaryInfo };

export interface LumeApi {
  applyOrder(order: LumeOrder, day: number): LumeOrderResult;
  /**
   * A deed by an army (sim-war calls it: siege taken, colonists' city founded; hunts record their own).
   * Returns the hero born from it, if any.
   */
  recordDeed(armyId: ArmyId, polityId: PolityId, kind: DeedKind, day: number, lon: number, lat: number, place: string): HeroInfo | null;
  /** A battle won by `armyId`: a deed only at ≥ 1:1.5 odds (enemyMen / ownMen ≥ HEROIC_ODDS). */
  recordBattleWon(armyId: ArmyId, polityId: PolityId, ownMen: number, enemyMen: number, day: number, lon: number, lat: number, place: string): HeroInfo | null;
  /** The army is gone: `destroyed` kills its hero (Semideus → tomb); disbanding just unassigns. */
  armyGone(armyId: ArmyId, day: number, destroyed: boolean): void;
  /** Natural hero deaths (pre-rolled deathDay). Call from Simulation's yearly phase. */
  yearly(day: number): void;
  /** Hero bonus for an army (null = no hero). sim-war adds it to quality / morale / ZOC. */
  heroBonus(armyId: ArmyId): { quality: number; morale: number; zocKm: number } | null;
  /** AI war-intent weight against `target` (×1.2 for 10 years after its prophet spoke). */
  aiWarWeight(target: PolityId, day: number): number;
  /** False once the Rascunho is slain or tamed (colonization block lifts). */
  rascunhoBlocks(rascunhoId: number): boolean;
  /** A settlement changed hands: its Relicário follows it. */
  onSettlementTransfer(id: SettlementId, to: PolityId): void;
  /** Year 0 sweep: Relicários that keep their gold (all of them; flag `survivesSilence`). */
  silenceSurvivors(): ReliquaryInfo[];
  legado(polity: PolityId): number;
  drainEvents(): LumeEvent[];
  snapshot(viewer: PolityId, day: number): LumeSnapshot;
  checksum(h: number): number;
  codec: StateCodec;
}

export function isLumeOrder(o: { kind: string }): o is LumeOrder {
  return (LUME_ORDER_KINDS as readonly string[]).includes(o.kind);
}

interface ArmyDeeds {
  armyId: ArmyId;
  polityId: PolityId;
  score: number;
  deeds: Deed[];
}

interface LumeState {
  nextHeroId: number;
  nextVisionId: number;
  nextReliquaryId: number;
  heroes: HeroInfo[];
  tombs: TombInfo[];
  armyDeeds: ArmyDeeds[];
  visions: ProphecyVision[];
  /** [polity, day the next prophecy is allowed]. */
  prophecyReady: [PolityId, number][];
  /** [polity, day its prophet stops being "discovered"]. */
  exposedUntil: [PolityId, number][];
  fates: RascunhoFate[];
  reliquaries: ReliquaryInfo[];
  legado: [PolityId, number][];
}

function emptyState(): LumeState {
  return {
    nextHeroId: 1,
    nextVisionId: 1,
    nextReliquaryId: 1,
    heroes: [],
    tombs: [],
    armyDeeds: [],
    visions: [],
    prophecyReady: [],
    exposedUntil: [],
    fates: [],
    reliquaries: [],
    legado: [],
  };
}

const PROPHECY_KIND_ORDER: Record<ProphecyKind, number> = { war: 0, siege: 1, rulerDeath: 2, secession: 3, fade: 4, silence: 5 };
const DEED_INDEX: Record<DeedKind, number> = { battle: 0, siege: 1, city: 2, rascunho: 3 };
const VISIONS_KEPT = 32;

function yearWhen(day: number): string {
  const y = START_YEAR_AS - Math.floor(day / DAYS_PER_YEAR);
  return y <= 0 ? "No Ano 0" : `Em ${y} a.S.`;
}
function q(v: number): number {
  return Math.round(v * 1000) | 0;
}
function getPair(list: [number, number][], key: number): number {
  for (const p of list) if (p[0] === key) return p[1];
  return 0;
}
function setPair(list: [number, number][], key: number, v: number): void {
  for (const p of list)
    if (p[0] === key) {
      p[1] = v;
      return;
    }
  list.push([key, v]);
  list.sort((a, b) => a[0] - b[0]);
}
function clamp(v: number, a: number, b: number): number {
  return v < a ? a : v > b ? b : v;
}

export function visionText(kind: ProphecyKind, it: KnownIntent | null): { title: string; text: string } {
  if (!it || kind === "silence") return { title: "Uma visão: silêncio", text: "Os Veios calam: nenhum grande evento se aproxima." };
  const when = yearWhen(it.day);
  switch (kind) {
    case "war":
      return { title: "Uma visão: guerra a caminho", text: `${when}, os Veios mostram as hostes de ${it.actor} marchando contra ${it.target}.` };
    case "siege":
      return { title: "Uma visão: muralhas cercadas", text: `${when}, tendas de ${it.actor} cercam ${it.target}.` };
    case "rulerDeath":
      return { title: "Uma visão: o fim de um reinado", text: `${when}, a chama de ${it.target} se apaga.` };
    case "secession":
      return { title: "Uma visão: revolta fermenta", text: `${when}, ${it.actor} rompe com ${it.target}: a revolta já fermenta.` };
    case "fade":
      return { title: "Uma visão: uma Nascente míngua", text: `${when}, a luz de ${it.target} se esgota.` };
  }
}

export function createLume(deps: LumeDeps): LumeApi {
  let s = emptyState();
  let events: LumeEvent[] = [];

  const rngFor = (label: string, a: number, b: number, c = 0): Rng => createRng(mixSeed(deps.seed, "lume", label, a, b, c));

  const isEmpty = (): boolean =>
    s.nextHeroId === 1 &&
    s.nextVisionId === 1 &&
    s.nextReliquaryId === 1 &&
    !s.armyDeeds.length &&
    !s.prophecyReady.length &&
    !s.exposedUntil.length &&
    !s.fates.length &&
    !s.legado.length &&
    !s.tombs.length;

  const heroOfArmy = (armyId: ArmyId): HeroInfo | null => {
    if (armyId === 0) return null;
    for (const h of s.heroes) if (h.alive && h.armyId === armyId) return h;
    return null;
  };
  const livingHeroes = (polity: PolityId): number => {
    let n = 0;
    for (const h of s.heroes) if (h.alive && h.polityId === polity) n++;
    return n;
  };
  const addLegado = (polity: PolityId, v: number) => setPair(s.legado, polity, getPair(s.legado, polity) + v);
  const fateOf = (id: number): RascunhoFate | null => {
    for (const f of s.fates) if (f.rascunhoId === id) return f;
    return null;
  };
  const reliquaryAt = (sid: SettlementId): ReliquaryInfo | null => {
    for (const r of s.reliquaries) if (r.settlementId === sid) return r;
    return null;
  };

  function birthHero(rec: ArmyDeeds, day: number, founding: Deed): HeroInfo {
    const id = s.nextHeroId++;
    const rng = rngFor("hero", id, day);
    const female = rng.chance(0.5);
    const first = deps.word ? deps.word(rec.polityId, (mixSeed(deps.seed, "heroName", id) & 0x7fffffff) | 0) : syllables(rng);
    const name = `${first} ${syllables(rng)}`;
    const ageAtBirth = rng.int(20, 35);
    const deathAge = rng.int(45, 72);
    const hero: HeroInfo = {
      id,
      name,
      epithet: heroEpithet(rng, founding.kind, female),
      polityId: rec.polityId,
      armyId: rec.armyId,
      traits: heroTraits(rng, founding.kind),
      bornDay: day,
      deathDay: day + (deathAge - ageAtBirth) * DAYS_PER_YEAR + rng.int(0, DAYS_PER_YEAR - 1),
      deeds: rec.deeds.slice(),
      score: rec.score,
      semideus: rec.score >= SEMIDEUS_SCORE,
      alive: true,
      diedDay: -1,
    };
    s.heroes.push(hero);
    events.push({ type: "heroBorn", hero: { ...hero, deeds: hero.deeds.slice(), traits: hero.traits.slice() } });
    return hero;
  }

  function heroDies(h: HeroInfo, day: number): void {
    h.alive = false;
    h.diedDay = day;
    h.armyId = 0;
    let tomb: TombInfo | null = null;
    if (h.semideus) {
      const last = h.deeds[h.deeds.length - 1];
      tomb = { heroId: h.id, name: `Túmulo de ${h.name}`, polityId: h.polityId, lon: last ? last.lon : 0, lat: last ? last.lat : 0, day };
      s.tombs.push(tomb);
      addLegado(h.polityId, LEGADO_SEMIDEUS);
    }
    events.push({ type: "heroDied", hero: { ...h, deeds: h.deeds.slice(), traits: h.traits.slice() }, tomb });
  }

  function recordDeed(armyId: ArmyId, polityId: PolityId, kind: DeedKind, day: number, lon: number, lat: number, place: string): HeroInfo | null {
    if (armyId === 0) return null;
    const text =
      kind === "battle"
        ? `Venceu ${place ? `em ${place} ` : ""}contra hostes maiores`
        : kind === "siege"
          ? `Tomou ${place || "uma cidade"} após o cerco`
          : kind === "city"
            ? `Fundou ${place || "uma cidade"}`
            : `Enfrentou ${place || "um Rascunho"} no Ermo`;
    const deed: Deed = { kind, day, lon, lat, text };
    const hero = heroOfArmy(armyId);
    if (hero) {
      hero.deeds.push(deed);
      hero.score += DEED_SCORE[kind];
      if (hero.score >= SEMIDEUS_SCORE) hero.semideus = true;
      return null;
    }
    let rec: ArmyDeeds | null = null;
    for (const r of s.armyDeeds) if (r.armyId === armyId) rec = r;
    if (!rec) {
      rec = { armyId, polityId, score: 0, deeds: [] };
      s.armyDeeds.push(rec);
      s.armyDeeds.sort((a, b) => a.armyId - b.armyId);
    }
    rec.polityId = polityId;
    rec.deeds.push(deed);
    rec.score += DEED_SCORE[kind];
    if (rec.score >= HERO_BIRTH_SCORE && livingHeroes(polityId) < MAX_HEROES_PER_REALM) {
      s.armyDeeds = s.armyDeeds.filter((r) => r.armyId !== armyId);
      return birthHero(rec, day, deed);
    }
    return null;
  }

  // ---- orders ----

  function prophecy(o: Extract<LumeOrder, { kind: "prophecy" }>, day: number): LumeOrderResult {
    const p = o.polityId;
    let holds = false;
    for (const n of deps.nascentes()) if (n.holder === p && n.live > 0) holds = true;
    if (!holds) return { ok: false, reason: "outOfReach" };
    if (day < getPair(s.prophecyReady, p)) return { ok: false, reason: "cooldown" };
    if (deps.lume(p) < LUME_COST.prophecyLume) return { ok: false, reason: "noLume" };
    if (!deps.spendLume(p, LUME_COST.prophecyLume)) return { ok: false, reason: "noLume" };
    // The next great event already decided in the world, earliest first (ties: kind, lon, lat).
    let best: KnownIntent | null = null;
    for (const it of deps.knownIntents(p, day)) {
      if (it.day <= day || it.day > day + PROPHECY_HORIZON_DAYS) continue;
      if (
        !best ||
        it.day < best.day ||
        (it.day === best.day &&
          (PROPHECY_KIND_ORDER[it.kind] < PROPHECY_KIND_ORDER[best.kind] ||
            (PROPHECY_KIND_ORDER[it.kind] === PROPHECY_KIND_ORDER[best.kind] && (it.lon < best.lon || (it.lon === best.lon && it.lat < best.lat)))))
      )
        best = it;
    }
    // The vision is painted AT THE REALM (the brightest held Nascente the prophet drank from), never at
    // the foretold place: that may lie under unexplored cloud. Ties: lowest Nascente id (fixed order).
    let lon = 0;
    let lat = 0;
    let live = -1;
    for (const n of deps.nascentes())
      if (n.holder === p && n.live > live) {
        live = n.live;
        lon = n.lon;
        lat = n.lat;
      }
    const kind: ProphecyKind = best ? best.kind : "silence";
    const t = visionText(kind, best);
    const v: ProphecyVision = {
      id: s.nextVisionId++,
      polityId: p,
      kind,
      madeDay: day,
      eventDay: best ? best.day : day,
      lon,
      lat,
      title: t.title,
      text: t.text,
      category: "omen",
    };
    s.visions.push(v);
    if (s.visions.length > VISIONS_KEPT) s.visions.splice(0, s.visions.length - VISIONS_KEPT);
    setPair(s.prophecyReady, p, day + LUME_COST.prophecyCooldownDays);
    setPair(s.exposedUntil, p, day + PROPHET_EXPOSED_DAYS);
    events.push({ type: "vision", vision: { ...v } });
    return { ok: true, createdId: v.id };
  }

  function huntOrTame(o: Extract<LumeOrder, { kind: "hunt" | "tame" }>, day: number): LumeOrderResult {
    const army = deps.army(o.armyId);
    if (!army) return { ok: false, reason: "noSuchUnit" };
    if (army.polityId !== o.polityId) return { ok: false, reason: "notYours" };
    if (army.busy) return { ok: false, reason: "busy" };
    const r = deps.rascunho(o.rascunhoId);
    if (!r || fateOf(r.id)) return { ok: false, reason: "invalid" };
    if (kmBetween(army.lon, army.lat, r.lon, r.lat) > RASCUNHO_REACH_KM) return { ok: false, reason: "unreachable" };
    const hero = heroOfArmy(army.id);
    const label = RASCUNHO_LABEL[r.kind];
    const strength = RASCUNHO_STRENGTH[r.kind];
    const rng = rngFor(o.kind, army.id, r.id, day);
    const res: HuntResult = {
      kind: o.kind,
      rascunhoId: r.id,
      armyId: army.id,
      polityId: o.polityId,
      day,
      success: false,
      lossFrac: 0,
      nascenteId: -1,
      form: null,
      title: "",
      text: "",
      lon: r.lon,
      lat: r.lat,
    };
    if (o.kind === "tame") {
      if (!hero) return { ok: false, reason: "invalid" };
      if (deps.lume(o.polityId) < LUME_COST.tameLume || !deps.spendLume(o.polityId, LUME_COST.tameLume)) return { ok: false, reason: "noLume" };
      const lumeLeft = deps.lume(o.polityId);
      let chance = 0.2 + 0.04 * Math.min(hero.score, 15) + 0.002 * Math.max(0, Math.min(lumeLeft, 200));
      if (hero.traits.includes("cacador") || hero.traits.includes("devoto")) chance += 0.1;
      chance = clamp(chance, 0.05, 0.75);
      if (rng.next() < chance) {
        const form = TAMED_FORM[r.kind];
        let unitId = 0;
        if (form === "unit" && deps.spawnTamedUnit) unitId = deps.spawnTamedUnit(o.polityId, r.kind, r.lon, r.lat, day);
        s.fates.push({ rascunhoId: r.id, kind: r.kind, state: "tamed", polityId: o.polityId, day, form, armyId: unitId });
        s.fates.sort((a, b) => a.rascunhoId - b.rascunhoId);
        addLegado(o.polityId, LEGADO_TAME);
        res.success = true;
        res.form = form;
        res.title = `${hero.name} doma ${r.name}`;
        res.text =
          form === "unit"
            ? `${label.article === "os" ? "Os" : label.article === "a" ? "A" : "O"} ${label.name} agora marcha sob o estandarte de ${hero.name}.`
            : `${r.name} passa a guardar o seu Ermo para o reino.`;
        recordDeed(army.id, o.polityId, "rascunho", day, r.lon, r.lat, r.name);
        events.push({ type: "hunt", result: { ...res } });
        return { ok: true, createdId: unitId || undefined };
      }
      res.lossFrac = 0.15 + 0.15 * rng.next();
      deps.damageArmy(army.id, res.lossFrac, 0.3, day);
      res.title = `${r.name} recusa o jugo`;
      res.text = `${hero.name} não doma ${r.name}; a hoste recua ferida.`;
      events.push({ type: "hunt", result: { ...res } });
      return { ok: true };
    }
    // Hunt: one battle against the Rascunho's strength.
    const power = army.men * army.quality * (0.6 + 0.4 * army.morale) * (hero ? 1 + HERO_BONUS.quality : 1);
    const pWin = (power * power) / (power * power + strength * strength);
    if (rng.next() < pWin) {
      res.success = true;
      res.lossFrac = 0.05 + (0.3 * strength) / (power + strength);
      deps.damageArmy(army.id, res.lossFrac, army.morale, day);
      // The region's nearest Nascente loses live power (ascending id breaks distance ties).
      let best = -1;
      let bestKm = Infinity;
      for (const n of deps.nascentes()) {
        const km = kmBetween(r.lon, r.lat, n.lon, n.lat);
        if (km < bestKm) {
          bestKm = km;
          best = n.id;
        }
      }
      if (best >= 0) deps.dimNascente(best, HUNT_NASCENTE_DIM, day);
      res.nascenteId = best;
      s.fates.push({ rascunhoId: r.id, kind: r.kind, state: "slain", polityId: o.polityId, day, form: null, armyId: 0 });
      s.fates.sort((a, b) => a.rascunhoId - b.rascunhoId);
      addLegado(o.polityId, LEGADO_HUNT);
      res.title = `${r.name} tomba`;
      res.text = `A hoste abate ${r.name}; o Ermo se abre e uma Nascente próxima esmaece.`;
      recordDeed(army.id, o.polityId, "rascunho", day, r.lon, r.lat, r.name);
    } else {
      res.lossFrac = 0.35 + 0.3 * rng.next();
      deps.damageArmy(army.id, res.lossFrac, 0.15, day);
      res.title = `${r.name} repele a caçada`;
      res.text = `A hoste foi dilacerada no Ermo e foge em desordem.`;
    }
    events.push({ type: "hunt", result: { ...res } });
    return { ok: true };
  }

  function buildReliquary(o: Extract<LumeOrder, { kind: "buildReliquary" }>, day: number): LumeOrderResult {
    const st = deps.settlement(o.settlementId);
    if (!st) return { ok: false, reason: "invalid" };
    if (st.polityId !== o.polityId) return { ok: false, reason: "notYours" };
    if (st.stage < RELIQUARY_MIN_STAGE || reliquaryAt(st.id)) return { ok: false, reason: "invalid" };
    if (deps.riqueza(o.polityId) < LUME_COST.reliquaryRiqueza) return { ok: false, reason: "noWealth" };
    if (deps.lume(o.polityId) < LUME_COST.reliquaryLume) return { ok: false, reason: "noLume" };
    if (!deps.spendRiqueza(o.polityId, LUME_COST.reliquaryRiqueza)) return { ok: false, reason: "noWealth" };
    if (!deps.spendLume(o.polityId, LUME_COST.reliquaryLume)) return { ok: false, reason: "noLume" };
    const rel: ReliquaryInfo = {
      id: s.nextReliquaryId++,
      settlementId: st.id,
      polityId: o.polityId,
      name: `Relicário de ${st.name}`,
      lon: st.lon,
      lat: st.lat,
      builtDay: day,
      lume: 0,
      survivesSilence: true,
    };
    s.reliquaries.push(rel);
    addLegado(o.polityId, LEGADO_RELIQUARY);
    events.push({ type: "reliquaryBuilt", reliquary: { ...rel } });
    return { ok: true, createdId: rel.id };
  }

  function storeLume(o: Extract<LumeOrder, { kind: "storeLume" }>): LumeOrderResult {
    const rel = reliquaryAt(o.settlementId);
    if (!rel) return { ok: false, reason: "invalid" };
    if (rel.polityId !== o.polityId) return { ok: false, reason: "notYours" };
    const want = Math.floor(o.amount);
    if (!(want > 0)) return { ok: false, reason: "invalid" };
    const amt = Math.min(want, RELIQUARY_CAPACITY - rel.lume);
    if (amt <= 0) return { ok: false, reason: "limit" };
    if (!deps.spendLume(o.polityId, amt)) return { ok: false, reason: "noLume" };
    rel.lume += amt;
    return { ok: true, createdId: amt };
  }

  function assignHero(o: Extract<LumeOrder, { kind: "assignHero" }>): LumeOrderResult {
    let hero: HeroInfo | null = null;
    for (const h of s.heroes) if (h.id === o.heroId && h.alive) hero = h;
    if (!hero) return { ok: false, reason: "invalid" };
    if (hero.polityId !== o.polityId) return { ok: false, reason: "notYours" };
    if (o.armyId !== 0) {
      const a = deps.army(o.armyId);
      if (!a) return { ok: false, reason: "noSuchUnit" };
      if (a.polityId !== o.polityId) return { ok: false, reason: "notYours" };
      const other = heroOfArmy(o.armyId);
      if (other && other.id !== hero.id) return { ok: false, reason: "busy" };
    }
    hero.armyId = o.armyId;
    return { ok: true };
  }

  const snapCopyHero = (h: HeroInfo): HeroInfo => ({ ...h, traits: h.traits.slice(), deeds: h.deeds.map((d) => ({ ...d })) });

  const api: LumeApi = {
    applyOrder(order, day) {
      switch (order.kind) {
        case "prophecy":
          return prophecy(order, day);
        case "hunt":
        case "tame":
          return huntOrTame(order, day);
        case "buildReliquary":
          return buildReliquary(order, day);
        case "storeLume":
          return storeLume(order);
        case "assignHero":
          return assignHero(order);
      }
    },
    recordDeed,
    recordBattleWon(armyId, polityId, ownMen, enemyMen, day, lon, lat, place) {
      if (!(ownMen > 0) || enemyMen / ownMen < HEROIC_ODDS) return null;
      return recordDeed(armyId, polityId, "battle", day, lon, lat, place);
    },
    armyGone(armyId, day, destroyed) {
      s.armyDeeds = s.armyDeeds.filter((r) => r.armyId !== armyId);
      const h = heroOfArmy(armyId);
      if (!h) return;
      if (destroyed) heroDies(h, day);
      else h.armyId = 0;
    },
    yearly(day) {
      for (const h of s.heroes) if (h.alive && h.deathDay <= day) heroDies(h, day);
    },
    heroBonus(armyId) {
      return heroOfArmy(armyId) ? { quality: HERO_BONUS.quality, morale: HERO_BONUS.morale, zocKm: HERO_BONUS.zocKm } : null;
    },
    aiWarWeight(target, day) {
      return day < getPair(s.exposedUntil, target) ? PROPHET_AI_WEIGHT : 1;
    },
    rascunhoBlocks(id) {
      return fateOf(id) === null;
    },
    onSettlementTransfer(id, to) {
      const r = reliquaryAt(id);
      if (r) r.polityId = to;
    },
    silenceSurvivors() {
      return s.reliquaries.filter((r) => r.survivesSilence).map((r) => ({ ...r }));
    },
    legado(polity) {
      return getPair(s.legado, polity);
    },
    drainEvents() {
      const out = events;
      events = [];
      return out;
    },
    snapshot(viewer, day) {
      const visions = s.visions.filter((v) => v.polityId === viewer).slice(-8).map((v) => ({ ...v }));
      const ready = getPair(s.prophecyReady, viewer);
      return {
        heroes: s.heroes.filter((h) => h.alive).map(snapCopyHero),
        tombs: s.tombs.map((t) => ({ ...t })),
        reliquaries: s.reliquaries.map((r) => ({ ...r })),
        rascunhoFates: s.fates.map((f) => ({ ...f })),
        visions,
        prophecyReadyDay: ready > day ? ready : 0,
        legado: getPair(s.legado, viewer),
      };
    },
    checksum(h) {
      // Untouched module (spectator, or no Lume act yet): fold nothing, so M1/M2a-1 checksums and
      // older checkpoints stay bit-identical.
      if (isEmpty()) return h;
      h = fnvWord(h, s.nextHeroId);
      h = fnvWord(h, s.nextVisionId);
      h = fnvWord(h, s.nextReliquaryId);
      for (const x of s.heroes) {
        h = fnvWord(h, x.id);
        h = fnvWord(h, x.polityId);
        h = fnvWord(h, x.armyId);
        h = fnvWord(h, x.bornDay);
        h = fnvWord(h, x.deathDay);
        h = fnvWord(h, x.diedDay);
        h = fnvWord(h, x.score);
        h = fnvWord(h, (x.alive ? 1 : 0) | (x.semideus ? 2 : 0));
        for (const d of x.deeds) h = fnvWord(h, d.day * 4 + DEED_INDEX[d.kind]);
      }
      for (const t of s.tombs) h = fnvWord(fnvWord(h, t.heroId), t.day);
      for (const r of s.armyDeeds) {
        h = fnvWord(h, r.armyId);
        h = fnvWord(h, r.polityId);
        h = fnvWord(h, r.score);
      }
      for (const v of s.visions) {
        h = fnvWord(h, v.id);
        h = fnvWord(h, v.polityId);
        h = fnvWord(h, PROPHECY_KIND_ORDER[v.kind]);
        h = fnvWord(h, v.madeDay);
        h = fnvWord(h, v.eventDay);
      }
      for (const p of s.prophecyReady) h = fnvWord(fnvWord(h, p[0]), p[1]);
      for (const p of s.exposedUntil) h = fnvWord(fnvWord(h, p[0]), p[1]);
      for (const f of s.fates) {
        h = fnvWord(h, f.rascunhoId);
        h = fnvWord(h, f.polityId);
        h = fnvWord(h, f.day);
        h = fnvWord(h, (f.state === "tamed" ? 1 : 0) | (f.form === "unit" ? 2 : f.form === "guardian" ? 4 : 0));
        h = fnvWord(h, f.armyId);
      }
      for (const r of s.reliquaries) {
        h = fnvWord(h, r.id);
        h = fnvWord(h, r.settlementId);
        h = fnvWord(h, r.polityId);
        h = fnvWord(h, r.builtDay);
        h = fnvWord(h, q(r.lume));
      }
      for (const p of s.legado) h = fnvWord(fnvWord(h, p[0]), q(p[1]));
      return h;
    },
    codec: {
      version: 1,
      save(w: StateWriter) {
        writeJson(w, s);
      },
      load(r: StateReader) {
        s = readJson<LumeState>(r);
        events = [];
      },
    },
  };
  return api;
}
