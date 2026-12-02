/**
 * The player's Dynasty (docs/M2-SPEC.md §2.11, GDD §5): founding + house name ceremony, rulers with
 * name, age and death, automatic heirs, following the heir when the realm splits, moving to the
 * largest living polity of the lineage when the realm dies, and "Fim da linhagem". Owned by sim-crown.
 *
 * Seeded per ruler/year (stateless streams); names in the realm's language via bridge.word.
 */
import { DAYS_PER_YEAR } from "../../core/types";
import { mixSeed } from "../../core/names";
import type { DynastyInfo, DynastyStatus, LineageId, PolityId, StateReader, StateWriter } from "../types";
import { readJson, writeJson } from "../save/codec";
import { fnvWord } from "../world/math";
import { CrownShared, yearPhrase } from "./shared";

/** Yearly death hazard by age (PROPOSED §2.11, approved Decision 10). */
export function deathHazard(ageYears: number): number {
  if (ageYears < 40) return 0.01;
  if (ageYears < 60) return 0.03;
  if (ageYears < 70) return 0.08;
  return 0.2;
}
/** "Seguir o herdeiro?" stays open this long (default: stay). */
export const FOLLOW_HEIR_DAYS = 30;

interface RulerRec {
  given: string;
  name: string;
  ordinal: number;
  epithet: string;
  bornDay: number;
  reignDay: number;
}

interface DynastyRec {
  lineageId: LineageId;
  polityId: PolityId;
  houseRoot: string;
  houseName: string;
  candidates: string[];
  foundedDay: number;
  status: DynastyStatus;
  ruler: RulerRec | null;
  heirGiven: string;
  rulers: number;
  /** Times each given name was used (ordinals: "Ithra II"). Sorted by name in the codec. */
  names: [string, number][];
  /** "Seguir o herdeiro?" (realm split): the realms to choose from and when the offer lapses. */
  heirChoices: PolityId[];
  heirUntil: number;
  /** M3: where the realm's capital last stood (war-LOD centre after the line ends; absent in old saves). */
  lastLon?: number;
  lastLat?: number;
}

const ROMAN = ["", "I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X", "XI", "XII", "XIII", "XIV", "XV"];
export function roman(n: number): string {
  return ROMAN[n] ?? String(n);
}

export class Dynasty {
  readonly sh: CrownShared;
  rec: DynastyRec | null = null;
  /** A decision for the player appeared (exact halt). */
  decisionPending = false;
  /** M2b: an heir was just crowned (Mandato check, crown/divine.ts). */
  onCrowned: ((polity: PolityId, day: number) => void) | null = null;

  constructor(sh: CrownShared) {
    this.sh = sh;
  }

  get polityId(): PolityId {
    const r = this.rec;
    return r && (r.status === "ruling" || r.status === "choosing") ? r.polityId : 0;
  }
  get lineageId(): LineageId {
    return this.rec && this.rec.status !== "extinct" ? this.rec.lineageId : 0;
  }

  private word(p: PolityId, key: string | number): string {
    const b = this.sh.bridge;
    const w = b ? b.word(p, mixSeed(this.sh.ctx.world.seed, "dynasty", key)) : "";
    return w || "Ithra";
  }

  found(polityId: PolityId, day: number): void {
    const sh = this.sh;
    const lineage = sh.lineageOf(polityId);
    const cands: string[] = [];
    for (let k = 0; cands.length < 3 && k < 12; k++) {
      const w = this.word(polityId, `house:${k}`);
      const name = `Casa ${w}`;
      if (!cands.includes(name)) cands.push(name);
    }
    while (cands.length < 3) cands.push(`Casa ${["Vessar", "Ithren", "Karu"][cands.length]}`);
    this.rec = {
      lineageId: lineage,
      polityId,
      houseRoot: "",
      houseName: "",
      candidates: cands,
      foundedDay: day,
      status: "choosing",
      ruler: null,
      heirGiven: "",
      rulers: 0,
      names: [],
      heirChoices: [],
      heirUntil: -1,
    };
    const b = sh.bridge;
    if (b) {
      b.setPlayerControlled(polityId, true);
      b.setWarsEnabled(true);
    }
    const nm = sh.fullName(polityId, day);
    sh.emit(
      day,
      "dynastyFounded",
      3,
      "decision",
      [polityId],
      sh.placeOf(polityId, day),
      [{ kind: "fate", text: "pela escolha dos anciãos", weight: 1 }],
      `Nasce um povo: ${sh.shortName(polityId, day)}`,
      `${yearPhrase(day)}, os anciãos de ${nm} ergueram um estandarte e juraram fundar uma casa que durasse além deles.`,
    );
  }

  nameHouse(index: number, day: number): void {
    const r = this.rec;
    if (!r) return;
    r.houseName = r.candidates[index];
    r.houseRoot = r.houseName.replace(/^Casa /, "");
    r.status = "ruling";
    // The founder: 25–40 years old at the founding.
    const rng = this.sh.rngFor("founder", r.lineageId, r.foundedDay);
    const age = rng.int(25, 40);
    this.crown(this.word(r.polityId, "ruler:0"), r.foundedDay - age * DAYS_PER_YEAR - rng.int(0, 364), day);
    r.heirGiven = this.word(r.polityId, "ruler:1");
  }

  private crown(given: string, bornDay: number, day: number): RulerRec {
    const r = this.rec as DynastyRec;
    let used = 0;
    for (const e of r.names) if (e[0] === given) used = e[1];
    const ordinal = used + 1;
    const i = r.names.findIndex((e) => e[0] === given);
    if (i >= 0) r.names[i][1] = ordinal;
    else {
      r.names.push([given, ordinal]);
      r.names.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    }
    const ruler: RulerRec = {
      given,
      name: `${given} ${r.houseRoot}`.trim(),
      ordinal,
      epithet: "",
      bornDay,
      reignDay: day,
    };
    r.ruler = ruler;
    r.rulers++;
    return ruler;
  }

  private rulerTitle(ru: RulerRec): string {
    return ru.ordinal > 1 ? `${ru.given} ${roman(ru.ordinal)}` : ru.given;
  }

  /** Yearly: the ruler ages and may die; the heir takes the throne. */
  yearly(day: number): void {
    const r = this.rec;
    if (!r || r.status !== "ruling" || !r.ruler) return;
    const ru = r.ruler;
    const age = Math.floor((day - ru.bornDay) / DAYS_PER_YEAR);
    const rng = this.sh.rngFor("ruler", r.lineageId, r.rulers, day);
    if (!rng.chance(deathHazard(age))) return;
    this.rulerDies(day, rng);
  }

  /**
   * The ruler dies today and the heir is crowned ("rulerDied" → Pausar via Leis "succession", then
   * "rulerCrowned"). Natural death (yearly) or the dev scenario "rulerDeath" (logged, replayable).
   */
  rulerDies(day: number, rng = this.sh.rngFor("ruler", this.rec?.lineageId ?? 0, this.rec?.rulers ?? 0, day, "forced")): void {
    const r = this.rec;
    if (!r || r.status !== "ruling" || !r.ruler) return;
    const ru = r.ruler;
    const age = Math.max(0, Math.floor((day - ru.bornDay) / DAYS_PER_YEAR));
    const sh = this.sh;
    const p = r.polityId;
    const dead = this.rulerTitle(ru);
    const reignYears = Math.floor((day - ru.reignDay) / DAYS_PER_YEAR);
    sh.emit(
      day,
      "rulerDied",
      2,
      "succession",
      [p],
      sh.placeOf(p, day),
      [{ kind: "succession", text: age >= 60 ? "cheio de anos" : "antes do tempo", weight: 1 }],
      `Morre ${dead}`,
      `${yearPhrase(day)}, morreu ${dead} da ${r.houseName}, aos ${age} anos, depois de ${reignYears < 1 ? "menos de um ano" : reignYears === 1 ? "um ano" : `${reignYears} anos`} de reinado.`,
    );
    const heirAge = rng.int(18, 35);
    const next = this.crown(r.heirGiven || this.word(p, `ruler:${r.rulers}`), day - heirAge * DAYS_PER_YEAR - rng.int(0, 364), day);
    r.heirGiven = this.word(p, `ruler:${r.rulers}`);
    sh.emit(
      day,
      "rulerCrowned",
      2,
      "succession",
      [p],
      sh.placeOf(p, day),
      [{ kind: "succession", text: "pelo sangue da casa", weight: 1 }],
      `${this.rulerTitle(next)} é coroado`,
      `${yearPhrase(day)}, ${this.rulerTitle(next)}, de ${heirAge} anos, herdou o trono da ${r.houseName}.`,
    );
    if (this.onCrowned) this.onCrowned(p, day);
  }

  /** Daily (cheap): the realm died → follow the largest living polity of the lineage, or the end. */
  checkRealm(day: number): void {
    const r = this.rec;
    if (!r || r.status === "extinct") return;
    if (r.heirChoices.length && day > r.heirUntil) {
      r.heirChoices = [];
      r.heirUntil = -1;
    }
    if (this.sh.isAlive(r.polityId)) {
      // Cheap (capital lookup): keep the war-LOD centre for after the line's end.
      if ((day & 31) === 0) {
        const pl = this.sh.placeOf(r.polityId, day);
        if (pl.lon || pl.lat) {
          r.lastLon = pl.lon;
          r.lastLat = pl.lat;
        }
      }
      return;
    }
    const sh = this.sh;
    sh.dirtyPolities();
    let best = 0;
    let bestPop = -1;
    for (const p of sh.polities(day)) {
      if (p.lineageId !== r.lineageId || !sh.isAlive(p.id)) continue;
      if (p.pop > bestPop || (p.pop === bestPop && p.id < best)) {
        best = p.id;
        bestPop = p.pop;
      }
    }
    const old = r.polityId;
    r.heirChoices = [];
    r.heirUntil = -1;
    if (best) {
      this.moveTo(best, day, old, false);
      return;
    }
    r.status = "extinct";
    r.polityId = 0;
    r.ruler = null;
    sh.emit(
      day,
      "lineageExtinct",
      3,
      "decision",
      [old],
      sh.placeOf(old, day),
      [{ kind: "fate", text: "sem herdeiros nem terra", weight: 1 }],
      `Fim da ${r.houseName || "linhagem"}`,
      `${yearPhrase(day)}, não restou terra nem herdeiro da ${r.houseName || "linhagem"}: a casa se apagou da Crônica.`,
    );
  }

  /** The dynasty moves to another polity of its lineage (heir followed by choice or by necessity). */
  moveTo(to: PolityId, day: number, from: PolityId, chosen: boolean): void {
    const r = this.rec;
    if (!r) return;
    const sh = this.sh;
    const b = sh.bridge;
    if (b && from && sh.isAlive(from)) b.setPlayerControlled(from, false);
    if (b) b.setPlayerControlled(to, true);
    r.polityId = to;
    r.heirChoices = [];
    r.heirUntil = -1;
    sh.emit(
      day,
      "heirFollowed",
      3,
      chosen ? "distant" : "decision",
      [to],
      sh.placeOf(to, day),
      [{ kind: "succession", text: chosen ? "pela escolha do herdeiro" : "com o reino antigo perdido", weight: 1 }],
      `A ${r.houseName || "casa"} segue para ${sh.shortName(to, day)}`,
      `${yearPhrase(day)}, ${chosen ? "o herdeiro escolheu" : "sem o reino antigo, a casa buscou"} ${sh.fullName(to, day)}, onde a ${r.houseName || "linhagem"} seguiu reinando.`,
    );
  }

  /** Yearly, after the society's births: a daughter of the player's realm → "Seguir o herdeiro?". */
  checkSplit(day: number): void {
    const r = this.rec;
    if (!r || r.status !== "ruling") return;
    const sh = this.sh;
    sh.dirtyPolities();
    const daughters: PolityId[] = [];
    for (const p of sh.polities(day)) {
      if (p.parentId !== r.polityId || p.lineageId !== r.lineageId) continue;
      if (p.bornDay < day - DAYS_PER_YEAR || (p.birth !== "secession" && p.birth !== "collapse")) continue;
      daughters.push(p.id);
    }
    if (!daughters.length) return;
    daughters.sort((a, b) => a - b);
    r.heirChoices = [r.polityId, ...daughters];
    r.heirUntil = day + FOLLOW_HEIR_DAYS;
    this.decisionPending = true;
  }

  info(): DynastyInfo | null {
    const r = this.rec;
    if (!r) return null;
    const ru = r.ruler;
    const out: DynastyInfo & { heirChoices: PolityId[]; heirUntil: number } = {
      lineageId: r.lineageId,
      polityId: r.status === "extinct" ? 0 : r.polityId,
      houseName: r.houseName,
      houseCandidates: r.status === "choosing" ? r.candidates.slice() : [],
      foundedDay: r.foundedDay,
      ruler: ru ? { name: ru.ordinal > 1 ? `${ru.given} ${roman(ru.ordinal)} ${r.houseRoot}`.trim() : ru.name, ordinal: ru.ordinal, epithet: ru.epithet, bornDay: ru.bornDay, reignDay: ru.reignDay } : null,
      heirName: r.heirGiven,
      rulers: r.rulers,
      status: r.status,
      heirChoices: r.heirChoices.slice(),
      heirUntil: r.heirUntil,
    };
    return out;
  }

  checksum(h: number): number {
    const r = this.rec;
    if (!r) return h;
    h = fnvWord(h, r.lineageId);
    h = fnvWord(h, r.polityId);
    h = fnvWord(h, r.foundedDay);
    h = fnvWord(h, r.rulers);
    h = fnvWord(h, r.status === "ruling" ? 1 : r.status === "choosing" ? 2 : r.status === "exile" ? 3 : 4);
    if (r.ruler) {
      h = fnvWord(h, r.ruler.bornDay | 0);
      h = fnvWord(h, r.ruler.reignDay | 0);
      h = fnvWord(h, r.ruler.ordinal);
    }
    for (const c of r.heirChoices) h = fnvWord(h, c);
    if (r.lastLon !== undefined) h = fnvWord(h, Math.round((r.lastLon + 360) * 100) ^ (Math.round((r.lastLat ?? 0) * 100) << 16));
    return fnvWord(h, r.heirUntil | 0);
  }

  save(w: StateWriter): void {
    writeJson(w, { rec: this.rec, decisionPending: this.decisionPending });
  }
  load(rd: StateReader): void {
    const s = readJson<{ rec: DynastyRec | null; decisionPending: boolean }>(rd);
    this.rec = s.rec;
    this.decisionPending = s.decisionPending;
  }
}
