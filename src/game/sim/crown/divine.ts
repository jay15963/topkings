/**
 * M2b (docs/M2-SPEC.md §13 items 2 and 6): Rei-Nume + Mandato, and the Juramento do Silêncio.
 * Owned by sim-crown.
 *
 * - proclaimDivine: a realm with a living Nume, legitimacy ≥ 60, Lume ≥ 50 and Autoridade ≥ 40 makes
 *   its ruler a Rei-Nume. Effect (until the Fé field, M3): every year the settlements of the Nume's
 *   culture gain loyalty (the "campo do culto": half of the distance term, approximated as a flat
 *   yearly bonus) and the realm +1 legitimacy.
 * - Mandato: at each succession of a divine realm the heir needs it: legitimacy ≥ 50 and Nume vigor
 *   ≥ 0.3 → granted; else a crisis decision (player: "Buscar o Mandato" = 30 Lume + one of the realm's
 *   hosts must reach the Nume's Nascente within a year; "Renunciar à divindade"). Without it: −20
 *   legitimacy, −10 loyalty everywhere (unrest) and the divinity is lost. The AI decides at once.
 * - Juramento do Silêncio: one fixed choice (Lembrar / Aceitar / Amaldiçoar) during the Year-0
 *   sequence, recorded in the Chronicle (Legado/Livro read DynastyInfo.oath).
 *
 * Deterministic: no rolls except the seeded AI proclamation chance (crown index). Sorted state.
 */
import { DAYS_PER_YEAR } from "../../core/types";
import type { OathChoice, PolityId, StateReader, StateWriter } from "../types";
export type { OathChoice };
import { readJson, writeJson } from "../save/codec";
import { fnvWord } from "../world/math";
import { kmBetween } from "../society/dmath";
import { mixSeed, nascenteName } from "../../core/names";
import type { CrownShared } from "./shared";
import { yearPhrase } from "./shared";

export const DIVINE_COST = { lume: 50, autoridade: 40, legitimacy: 60 } as const;
export const MANDATO_RULES = { legitimacy: 50, vigor: 0.3, seekLume: 30, seekDays: DAYS_PER_YEAR, reachKm: 60, answerDays: 60 } as const;
export const DIVINE_YEARLY = { loyalty: 2, legitimacy: 1 } as const;

export type MandatoState = "granted" | "crisis" | "seeking" | "lost";
export const OATH_LABEL: Record<OathChoice, string> = { lembrar: "Lembrar", aceitar: "Aceitar", amaldicoar: "Amaldiçoar" };

export interface DivineRec {
  polityId: PolityId;
  numeId: number;
  numeName: string;
  day: number;
}
export interface MandatoRec {
  polityId: PolityId;
  state: MandatoState;
  /** crisis: answer by this day (else renounce); seeking: reach the Nascente by this day. */
  until: number;
  nascenteId: number;
  lon: number;
  lat: number;
  day: number;
  /** Where the pilgrimage goes, by its real name (the Nume's Nascente, else a held Nascente, else the capital). */
  place?: string;
}
export interface OathRec {
  choice: OathChoice;
  day: number;
  polityId: PolityId;
}

/** View for DynastyInfo (additive fields of crownTypes). */
export interface DivineView {
  divine: boolean;
  mandateCrisis: { until: number; seeking: boolean; numeName: string; nascenteLon: number; nascenteLat: number } | null;
  oath: OathChoice | null;
}

export class Divine {
  readonly sh: CrownShared;
  divine: DivineRec[] = [];
  mandato: MandatoRec | null = null;
  oath: OathRec | null = null;
  /** The Year-0 sequence (or the dev scenario) opened the oath decision. */
  oathOpen = false;
  /** A decision for the player appeared (exact halt). */
  decisionPending = false;

  constructor(sh: CrownShared) {
    this.sh = sh;
  }

  of(p: PolityId): DivineRec | null {
    for (const d of this.divine) if (d.polityId === p) return d;
    return null;
  }

  private nume(id: number): { name: string; fullName: string; vigor: number; nascenteId: number; cultureId: number; state: string } | null {
    if (!id) return null;
    for (const n of this.sh.ctx.society.numes()) if (n.id === id) return n;
    return null;
  }

  /** Validation shared by player and AI. Returns a reject reason or null. */
  check(p: PolityId, day: number): "invalid" | "noLume" | "noAuthority" | "busy" | null {
    if (this.of(p)) return "busy";
    const info = this.sh.polity(p, day);
    if (!info || !info.numeId) return "invalid";
    const n = this.nume(info.numeId);
    if (!n || n.state !== "vivo") return "invalid";
    if (info.legitimacy < DIVINE_COST.legitimacy) return "invalid";
    const eco = this.sh.ctx.war.economy(p);
    if (eco && eco.autoridade < DIVINE_COST.autoridade) return "noAuthority";
    if ((eco ? eco.lume : info.lume) < DIVINE_COST.lume) return "noLume";
    return null;
  }

  proclaim(p: PolityId, day: number, force = false): "invalid" | "noLume" | "noAuthority" | "busy" | null {
    if (!force) {
      const why = this.check(p, day);
      if (why) return why;
    }
    const b = this.sh.bridge;
    if (!b) return "invalid";
    if (!force && !b.spendLume(p, DIVINE_COST.lume)) return "noLume";
    const info = this.sh.polity(p, day);
    const n = info ? this.nume(info.numeId) : null;
    const numeName = n ? n.fullName : "o Nume";
    this.divine.push({ polityId: p, numeId: info?.numeId ?? 0, numeName, day });
    this.divine.sort((a, c) => a.polityId - c.polityId);
    b.addLegitimacy(p, 5);
    const name = this.sh.shortName(p, day);
    this.sh.emit(
      day,
      "reiNume",
      2,
      "omen",
      [p],
      this.sh.placeOf(p, day),
      [{ kind: "lume", text: `o culto de ${numeName}`, weight: 1 }],
      `Rei-Nume em ${name}`,
      `${yearPhrase(day)}, o soberano de ${name} proclamou-se Rei-Nume, voz de ${numeName} sobre a terra.`,
    );
    return null;
  }

  /** Called by the dynasty right after a ruler of `p` is crowned (player realm) or by the AI path. */
  onSuccession(p: PolityId, day: number, isPlayer: boolean): void {
    const d = this.of(p);
    if (!d) return;
    const info = this.sh.polity(p, day);
    const n = this.nume(d.numeId);
    const ok = !!info && !!n && n.state === "vivo" && info.legitimacy >= MANDATO_RULES.legitimacy && n.vigor >= MANDATO_RULES.vigor;
    if (ok) {
      if (isPlayer) this.mandato = { polityId: p, state: "granted", until: -1, nascenteId: n!.nascenteId, lon: 0, lat: 0, day };
      this.sh.emit(
        day,
        "mandato",
        isPlayer ? 2 : 1,
        "succession",
        [p],
        this.sh.placeOf(p, day),
        [{ kind: "legitimacy", text: "o Nume reconhece o herdeiro", weight: 1 }],
        `O Mandato de ${d.numeName}`,
        `${yearPhrase(day)}, ${d.numeName} reconheceu o novo soberano de ${this.sh.shortName(p, day)}: o Mandato passa de mão em mão.`,
      );
      return;
    }
    if (!isPlayer) {
      // The AI renounces when it cannot afford the pilgrimage (no host walks to a Nascente for it).
      this.lose(p, day, "renounce");
      return;
    }
    const site = this.pilgrimageSite(p, n ? n.nascenteId : -1, day);
    this.mandato = {
      polityId: p,
      state: "crisis",
      until: day + MANDATO_RULES.answerDays,
      nascenteId: site.nascenteId,
      lon: site.lon,
      lat: site.lat,
      day,
      place: site.name,
    };
    this.decisionPending = true;
  }

  /**
   * Where the heir's host must go for the Mandato: the Nume's own Nascente; with no real Nume (dead,
   * forced dev scenario) the realm's brightest held Nascente (ties: lowest id); else its capital.
   * Never 0,0. The name is the place's real name (lore seed as society's).
   */
  private pilgrimageSite(p: PolityId, numeNascente: number, day: number): { nascenteId: number; lon: number; lat: number; name: string } {
    const w = this.sh.ctx.world;
    const nas = w.grid.nascentes;
    const lore = w.seed || mixSeed(w.seedText);
    let id = numeNascente >= 0 && nas[numeNascente] ? numeNascente : -1;
    if (id < 0) {
      let live = -1;
      for (const n of this.sh.ctx.society.nascentes())
        if (n.holder === p && nas[n.id] && (n.live > live || (n.live === live && n.id < id))) {
          live = n.live;
          id = n.id;
        }
    }
    if (id >= 0) {
      const g = nas[id];
      return { nascenteId: id, lon: g.lon, lat: g.lat, name: nascenteName({ id: g.id, type: g.type as never, lon: g.lon, lat: g.lat }, lore).full };
    }
    const c = this.sh.placeOf(p, day);
    return { nascenteId: -2, lon: c.lon, lat: c.lat, name: c.name };
  }

  /** Player/AI answer to the crisis. */
  answer(p: PolityId, choice: "seek" | "renounce", day: number): "invalid" | "noLume" | null {
    const m = this.mandato;
    if (!m || m.polityId !== p || m.state !== "crisis") return "invalid";
    if (choice === "renounce" || m.nascenteId === -1) {
      this.lose(p, day, "renounce");
      return null;
    }
    const b = this.sh.bridge;
    if (!b || !b.spendLume(p, MANDATO_RULES.seekLume)) return "noLume";
    m.state = "seeking";
    m.until = day + MANDATO_RULES.seekDays;
    return null;
  }

  /** Daily (cheap): crisis lapses; the pilgrimage succeeds when a host of the realm stands at the Nascente. */
  daily(day: number, hosts: readonly { polityId: number; kind: string; lon: number; lat: number }[] | null): void {
    const m = this.mandato;
    if (!m || (m.state !== "crisis" && m.state !== "seeking")) return;
    if (m.state === "crisis" && day > m.until) {
      this.lose(m.polityId, day, "renounce");
      return;
    }
    if (m.state === "seeking") {
      if (hosts)
        for (const a of hosts)
          if (a.kind === "army" && a.polityId === m.polityId && kmBetween(a.lon, a.lat, m.lon, m.lat) <= MANDATO_RULES.reachKm) {
            m.state = "granted";
            const d = this.of(m.polityId);
            this.sh.bridge?.addLegitimacy(m.polityId, 10);
            this.sh.emit(
              day,
              "mandato",
              2,
              "succession",
              [m.polityId],
              { lon: m.lon, lat: m.lat, name: m.place || (d ? d.numeName : "") },
              [{ kind: "legitimacy", text: "a peregrinação à Nascente", weight: 1 }],
              "O Mandato é buscado",
              d && d.numeId
                ? `${yearPhrase(day)}, a hoste do herdeiro chegou à Nascente de ${d.numeName}: o Mandato foi concedido.`
                : `${yearPhrase(day)}, a hoste do herdeiro chegou a ${m.place || "a Nascente do reino"}: o Mandato foi concedido.`,
            );
            return;
          }
      if (day > m.until) this.lose(m.polityId, day, "failed");
    }
  }

  private lose(p: PolityId, day: number, why: "renounce" | "failed"): void {
    const d = this.of(p);
    const b = this.sh.bridge;
    if (b) {
      b.addLegitimacy(p, -20);
      for (const sid of b.settlementsOf(p)) b.addLoyalty(sid, -10);
    }
    this.divine = this.divine.filter((x) => x.polityId !== p);
    if (this.mandato && this.mandato.polityId === p) {
      this.mandato.state = "lost";
      this.mandato.until = -1;
    }
    const name = this.sh.shortName(p, day);
    this.sh.emit(
      day,
      "mandato",
      2,
      "succession",
      [p],
      this.sh.placeOf(p, day),
      [{ kind: "legitimacy", text: why === "renounce" ? "a divindade renunciada" : "a peregrinação falhou", weight: 1 }],
      why === "renounce" ? `${name} renuncia à divindade` : `${name} perde o Mandato`,
      why === "renounce"
        ? `${yearPhrase(day)}, o herdeiro de ${name} renunciou à divindade de ${d ? d.numeName : "seu Nume"}; o povo murmura.`
        : `${yearPhrase(day)}, a hoste não alcançou a Nascente a tempo: ${name} perdeu o Mandato e a revolta fermenta.`,
    );
  }

  /** Yearly: the cult's field (loyalty for the Nume's culture, legitimacy); dead realms drop out. */
  yearly(day: number): void {
    if (!this.divine.length) return;
    const b = this.sh.bridge;
    if (!b) return;
    this.divine = this.divine.filter((d) => this.sh.isAlive(d.polityId));
    for (const d of this.divine) {
      const info = this.sh.polity(d.polityId, day);
      if (!info) continue;
      b.addLegitimacy(d.polityId, DIVINE_YEARLY.legitimacy);
      for (const sid of b.settlementsOf(d.polityId)) {
        const s = b.settlement(sid);
        if (s && s.cultureId === info.cultureId) b.addLoyalty(sid, DIVINE_YEARLY.loyalty);
      }
    }
  }

  swearOath(p: PolityId, choice: OathChoice, day: number): "invalid" | null {
    if (!this.oathOpen || this.oath) return "invalid";
    if (choice !== "lembrar" && choice !== "aceitar" && choice !== "amaldicoar") return "invalid";
    this.oath = { choice, day, polityId: p };
    this.oathOpen = false;
    const line =
      choice === "lembrar"
        ? "jurou lembrar: o nome dos Numes será guardado na memória da casa"
        : choice === "aceitar"
          ? "jurou aceitar o Silêncio: o que se apaga, se apaga"
          : "jurou amaldiçoar o Silêncio: a casa não perdoará o que calou os Veios";
    this.sh.emit(
      day,
      "oath",
      3,
      "omen",
      [p],
      this.sh.placeOf(p, day),
      [{ kind: "lume", text: "o Juramento do Silêncio", weight: 1 }],
      `Juramento: ${OATH_LABEL[choice]}`,
      `${yearPhrase(day)}, diante do Silêncio, a casa de ${this.sh.shortName(p, day)} ${line}.`,
    );
    return null;
  }

  /** Additive DynastyInfo fields (crownTypes: divine, mandateCrisis, oath). */
  view(p: PolityId): DivineView {
    const d = this.of(p);
    const m = this.mandato && this.mandato.polityId === p && (this.mandato.state === "crisis" || this.mandato.state === "seeking") ? this.mandato : null;
    return {
      divine: !!d,
      mandateCrisis: m ? { until: m.until, seeking: m.state === "seeking", numeName: d && d.numeId ? d.numeName : m.place || (d ? d.numeName : ""), nascenteLon: m.lon, nascenteLat: m.lat } : null,
      oath: this.oath ? this.oath.choice : null,
    };
  }

  get empty(): boolean {
    return !this.divine.length && !this.mandato && !this.oath && !this.oathOpen;
  }

  checksum(h: number): number {
    if (this.empty) return h;
    h = fnvWord(h, 0xd171);
    for (const d of this.divine) h = fnvWord(fnvWord(fnvWord(h, d.polityId), d.numeId), d.day);
    const m = this.mandato;
    if (m) h = fnvWord(fnvWord(fnvWord(h, m.polityId), ["granted", "crisis", "seeking", "lost"].indexOf(m.state)), m.until | 0);
    if (this.oath) h = fnvWord(fnvWord(h, ["lembrar", "aceitar", "amaldicoar"].indexOf(this.oath.choice) + 1), this.oath.day);
    return fnvWord(h, this.oathOpen ? 1 : 0);
  }

  save(w: StateWriter): void {
    writeJson(w, { divine: this.divine, mandato: this.mandato, oath: this.oath, oathOpen: this.oathOpen, decisionPending: this.decisionPending });
  }
  load(r: StateReader): void {
    const s = readJson<{ divine: DivineRec[]; mandato: MandatoRec | null; oath: OathRec | null; oathOpen: boolean; decisionPending: boolean }>(r);
    this.divine = s.divine ?? [];
    this.mandato = s.mandato ?? null;
    this.oath = s.oath ?? null;
    this.oathOpen = !!s.oathOpen;
    this.decisionPending = !!s.decisionPending;
  }
}
