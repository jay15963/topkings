/**
 * M5 decision events (GDD §6c "Eventos de decisão", Paradox style). Owned by sim-diplo.
 *
 * The player's realm (or a delegated/bot realm, answered by the AI) meets a decision every few years:
 * 2–3 choices with real effects (Tesouro, Legitimidade, loyalty, population, Lume, relations). The game
 * pauses when one arrives (crown.takeDecisionHalt). The ally's call to arms is the same kind of decision.
 * One pending event at a time; it lapses after EVENT_DAYS with the last choice.
 * Deterministic: seeded rolls (rngFor), effects through the society bridge / war module.
 */
import type { PolityId } from "../types";
import { fnvWord } from "../world/math";
import { yearPhrase, type CrownShared } from "./shared";
import { TREATY_NAME, type DiploTreaty } from "./relations";

export type EventEffect =
  | { k: "treasury"; v: number }
  | { k: "legit"; v: number }
  /** Loyalty of every settlement of the realm (0..1 scale). */
  | { k: "loyalty"; v: number }
  /** Population of the capital, as a fraction (−0.05 = −5%). */
  | { k: "pop"; v: number }
  /** Lume spent (cost; the choice is disabled without it). */
  | { k: "lume"; v: number }
  /** Relation with the event's other realm. */
  | { k: "rel"; v: number }
  /** Call to arms: join the war on the leader's side. */
  | { k: "join" }
  /** Call to arms refused (relation with the leader −30). */
  | { k: "refuse" }
  /** An AI realm's treaty proposal: sign / decline. */
  | { k: "pact"; accept: boolean };

interface ChoiceDef {
  label: string;
  effects: EventEffect[];
}
interface EventDef {
  key: string;
  /** "neighbour": needs a bordering realm; "warNeighbour": a bordering realm at war with someone. */
  other?: "neighbour" | "warNeighbour";
  /** Minimum realm stage index (1 tribe, 2 chiefdom, 3 kingdom). */
  minStage?: number;
  title: string;
  text: string;
  choices: ChoiceDef[];
}

/** `{X}` = the other realm's name, `{R}` = the player's realm, `{Y}` = year phrase. */
export const EVENT_DEFS: readonly EventDef[] = [
  {
    key: "colheitaFarta",
    title: "Colheita farta",
    text: "{Y}, os campos de {R} deram mais do que os celeiros guardam. Os mercadores oferecem bom preço pelo excedente, mas o povo pede festa.",
    choices: [
      { label: "Vender o excedente", effects: [{ k: "treasury", v: 120 }] },
      { label: "Dar uma festa ao povo", effects: [{ k: "loyalty", v: 0.05 }, { k: "legit", v: 3 }] },
    ],
  },
  {
    key: "febre",
    title: "Febre nos bairros",
    text: "Uma febre corre pelos bairros baixos da capital. Os curandeiros pedem quarentena; os mercadores, que nada feche.",
    choices: [
      { label: "Quarentena e curandeiros", effects: [{ k: "treasury", v: -80 }, { k: "pop", v: -0.01 }] },
      { label: "Deixar a cidade aberta", effects: [{ k: "pop", v: -0.05 }, { k: "loyalty", v: -0.03 }] },
    ],
  },
  {
    key: "emissarios",
    other: "neighbour",
    title: "Emissários de {X}",
    text: "Emissários de {X} chegam com presentes modestos e muita curiosidade sobre as defesas de {R}.",
    choices: [
      { label: "Receber com banquete", effects: [{ k: "treasury", v: -60 }, { k: "rel", v: 20 }] },
      { label: "Despachá-los cedo", effects: [{ k: "rel", v: -10 }, { k: "legit", v: 2 }] },
    ],
  },
  {
    key: "pregador",
    title: "Um pregador do Lume",
    text: "Um pregador anda pelas aldeias dizendo que o Lume escorre das Nascentes para quem não tem senhor. O povo ouve; os nobres, não.",
    choices: [
      { label: "Acolher a pregação", effects: [{ k: "legit", v: -3 }, { k: "loyalty", v: 0.04 }] },
      { label: "Expulsá-lo do reino", effects: [{ k: "legit", v: 4 }, { k: "loyalty", v: -0.03 }] },
    ],
  },
  {
    key: "caravana",
    other: "neighbour",
    title: "Caravana de {X}",
    text: "Uma longa caravana de {X} pede passagem pelas estradas de {R}. Os guardas querem saber quanto cobrar.",
    choices: [
      { label: "Cobrar pedágio pesado", effects: [{ k: "treasury", v: 90 }, { k: "rel", v: -8 }] },
      { label: "Deixar passar livre", effects: [{ k: "rel", v: 12 }] },
    ],
  },
  {
    key: "camponeses",
    minStage: 2,
    title: "Camponeses em armas",
    text: "Camponeses cansados de tributos se juntam nas estradas com foices e tochas. Pedem alívio, ou pelo menos um ouvido.",
    choices: [
      { label: "Perdoar tributos", effects: [{ k: "treasury", v: -100 }, { k: "loyalty", v: 0.05 }] },
      { label: "Mandar a guarda", effects: [{ k: "legit", v: 2 }, { k: "loyalty", v: -0.06 }, { k: "pop", v: -0.01 }] },
    ],
  },
  {
    key: "dote",
    other: "neighbour",
    minStage: 2,
    title: "A herdeira de {X}",
    text: "A casa reinante de {X} oferece uma herdeira com dote generoso para um nobre de {R}. A corte murmura sobre dívidas futuras.",
    choices: [
      { label: "Aceitar o dote", effects: [{ k: "treasury", v: 150 }, { k: "rel", v: 10 }, { k: "legit", v: -2 }] },
      { label: "Recusar com cortesia", effects: [{ k: "rel", v: -15 }] },
    ],
  },
  {
    key: "estrela",
    title: "Uma estrela risca o céu",
    text: "{Y}, uma estrela riscou o céu sobre {R} e caiu além das colinas. Os sábios brigam sobre o que ela anuncia.",
    choices: [
      { label: "Proclamar bom augúrio", effects: [{ k: "legit", v: 5 }, { k: "loyalty", v: -0.01 }] },
      { label: "Consultar as Nascentes", effects: [{ k: "lume", v: 20 }, { k: "legit", v: 8 }, { k: "loyalty", v: 0.02 }] },
      { label: "Ignorar os sábios", effects: [{ k: "loyalty", v: 0.01 }] },
    ],
  },
  {
    key: "pastores",
    other: "neighbour",
    title: "Pastores na fronteira de {X}",
    text: "Pastores de {X} levaram rebanhos aos pastos de {R}. Os nossos exigem que a coroa os defenda.",
    choices: [
      { label: "Expulsar os rebanhos", effects: [{ k: "rel", v: -20 }, { k: "legit", v: 4 }] },
      { label: "Partilhar os pastos", effects: [{ k: "rel", v: 10 }, { k: "loyalty", v: -0.02 }] },
    ],
  },
  {
    key: "ruina",
    title: "Tesouro numa ruína",
    text: "Lavradores acharam uma câmara antiga sob uma ruína, cheia de metal e ossos. Os velhos dizem que é um túmulo de Nume Apagado.",
    choices: [
      { label: "Escavar o tesouro", effects: [{ k: "treasury", v: 200 }, { k: "legit", v: -3 }] },
      { label: "Selar a câmara", effects: [{ k: "legit", v: 3 }] },
    ],
  },
  {
    key: "seca",
    title: "Seca",
    text: "Os rios baixaram e as plantações secam no pé. O povo olha para os celeiros da coroa.",
    choices: [
      { label: "Abrir os celeiros", effects: [{ k: "treasury", v: -120 }, { k: "loyalty", v: 0.03 }] },
      { label: "Racionar", effects: [{ k: "pop", v: -0.02 }, { k: "loyalty", v: -0.04 }] },
    ],
  },
  {
    key: "refugiados",
    other: "warNeighbour",
    title: "Refugiados de {X}",
    text: "Famílias fugindo da guerra em {X} chegam às portas de {R} com o que conseguiram carregar.",
    choices: [
      { label: "Acolher os refugiados", effects: [{ k: "pop", v: 0.03 }, { k: "treasury", v: -50 }, { k: "rel", v: 8 }] },
      { label: "Fechar os portões", effects: [{ k: "rel", v: -5 }, { k: "legit", v: 1 }] },
    ],
  },
];

/** Call to arms (an ally's war, defensive or offensive). */
export const CALL_TO_ARMS_KEY = "chamadoAliado";
/** An AI realm proposes a treaty to the player. */
export const PACT_OFFER_KEY = "propostaTratado";

/** Pending decisions lapse after this many days (with the last choice). */
export const EVENT_DAYS = 180;
/**
 * Pace (M5 Passada B): no letter in the realm's first EVENT_QUIET_DAYS, then at least EVENT_GAP_DAYS
 * between two of them and a monthly chance after that (≈ one decision every 4–6 years). Calls to
 * arms ignore the pace (a war does not wait); treaty offers from the AI respect it (dropped if early).
 */
const EVENT_MONTH_CHANCE = 1 / 12;
/** At least this long between two events. */
const EVENT_GAP_DAYS = 4 * 365;
/** No decision event before this many days after the first monthly with a player realm. */
const EVENT_QUIET_DAYS = 5 * 365;

export interface EventRec {
  id: number;
  key: string;
  polity: PolityId;
  other: PolityId;
  day: number;
  expiresDay: number;
  /** Call to arms: the war and its leader (side of the leader). */
  warId?: number;
  leader?: PolityId;
  offensive?: boolean;
  /** Treaty proposal: the treaty. */
  treaty?: DiploTreaty;
}

/** Snapshot `pendingEvent`. */
export interface PendingEventView {
  id: number;
  key: string;
  title: string;
  text: string;
  otherId: PolityId;
  day: number;
  expiresDay: number;
  choices: { index: number; label: string; effects: string[]; disabled: boolean }[];
  /** Call to arms extras. */
  warId?: number;
  offensive?: boolean;
  /** Treaty proposal: the treaty. */
  treaty?: DiploTreaty;
}

export interface EventsHost {
  /** A bordering realm of p (seeded pick; 0 = none); `atWarOnly`: one that is at war. */
  neighbour(p: PolityId, day: number, atWarOnly: boolean, salt: number): PolityId;
  stageIndex(p: PolityId): number;
  treasury(p: PolityId): number;
  addTreasury(p: PolityId, v: number): void;
  addRel(a: PolityId, b: PolityId, v: number, day: number): void;
  /** Call to arms: join / refuse (the crown does the war work). */
  joinWar(warId: number, p: PolityId, leader: PolityId, day: number): boolean;
  refuseCall(warId: number, p: PolityId, leader: PolityId, day: number): void;
  warName(warId: number): string;
  warAlive(warId: number): boolean;
  /** Treaty proposal answered by the player. */
  answerPact(rec: EventRec, accept: boolean, day: number): void;
}

export class Events {
  readonly sh: CrownShared;
  host: EventsHost | null = null;
  pending: EventRec | null = null;
  /** Queued decisions waiting their turn (call to arms behind another event). */
  queue: EventRec[] = [];
  nextId = 1;
  lastDay = -1e9;
  /** First monthly with a player realm (start of the quiet years); -1 = not yet. */
  firstDay = -1;
  decisionPending = false;
  /** Keys already met recently (no repeat within 3 events). */
  recent: string[] = [];

  constructor(sh: CrownShared) {
    this.sh = sh;
  }

  /** Monthly: lapse, next queued, maybe a new event for the player's realm. */
  monthly(day: number, player: PolityId): void {
    const h = this.host;
    if (!h || !player) return;
    if (this.firstDay < 0) this.firstDay = day;
    const pe = this.pending;
    if (pe && (day >= pe.expiresDay || pe.polity !== player || !this.sh.isAlive(pe.polity))) {
      if (pe.polity === player && this.sh.isAlive(player)) this.answer(pe.id, this.defs(pe).choices.length - 1, day);
      else this.pending = null;
    }
    if (!this.pending && this.queue.length) this.promote(day);
    if (this.pending || this.quiet(day)) return;
    if (h.stageIndex(player) < 1) return;
    const rng = this.sh.rngFor("decisionEvent", player, day);
    if (!rng.chance(EVENT_MONTH_CHANCE)) return;
    const st = h.stageIndex(player);
    const pool = EVENT_DEFS.filter((d) => (d.minStage ?? 1) <= st && !this.recent.includes(d.key));
    if (!pool.length) return;
    const def = rng.pick(pool);
    let other = 0;
    if (def.other) {
      other = h.neighbour(player, day, def.other === "warNeighbour", rng.int(0, 1 << 20));
      if (!other) return;
    }
    this.open({ id: this.nextId++, key: def.key, polity: player, other, day, expiresDay: day + EVENT_DAYS }, day);
    this.recent.push(def.key);
    if (this.recent.length > 3) this.recent.shift();
  }

  /** An ally's call to arms for `p` (queued behind a pending event). */
  callToArms(p: PolityId, leader: PolityId, warId: number, offensive: boolean, day: number): void {
    if (this.pending?.warId === warId || this.queue.some((q) => q.warId === warId && q.polity === p)) return;
    const rec: EventRec = { id: this.nextId++, key: CALL_TO_ARMS_KEY, polity: p, other: leader, day, expiresDay: day + 60, warId, leader, offensive };
    if (this.pending) this.queue.push(rec);
    else this.open(rec, day);
  }

  /** True while new letters wait: the realm's first years, or too soon after the last letter. */
  quiet(day: number): boolean {
    if (this.firstDay < 0) this.firstDay = day;
    return day - this.firstDay < EVENT_QUIET_DAYS || day - this.lastDay < EVENT_GAP_DAYS;
  }

  /** An AI realm's treaty proposal to `p` (queued behind a pending event; one per proposer; dropped while quiet). */
  pactOffer(p: PolityId, from: PolityId, treaty: DiploTreaty, day: number): void {
    if (this.quiet(day)) return;
    if ((this.pending?.key === PACT_OFFER_KEY && this.pending.other === from) || this.queue.some((q) => q.key === PACT_OFFER_KEY && q.other === from)) return;
    const rec: EventRec = { id: this.nextId++, key: PACT_OFFER_KEY, polity: p, other: from, day, expiresDay: day + 90, treaty };
    if (this.pending) this.queue.push(rec);
    else this.open(rec, day);
  }

  private promote(day: number): void {
    while (this.queue.length) {
      const q = this.queue.shift()!;
      if (q.warId && !this.host?.warAlive(q.warId)) continue;
      q.expiresDay = Math.max(q.expiresDay, day + 30);
      this.open(q, day);
      return;
    }
  }

  private open(rec: EventRec, day: number): void {
    this.pending = rec;
    this.lastDay = day;
    this.decisionPending = true;
  }

  private defs(rec: EventRec): EventDef {
    if (rec.key === CALL_TO_ARMS_KEY) {
      return {
        key: CALL_TO_ARMS_KEY,
        title: "Chamado às armas",
        text: rec.offensive
          ? "{X}, nosso aliado, marchou contra os inimigos dele e pede que {R} entre na guerra ao seu lado. Recusar custa a confiança da aliança."
          : "{X}, nosso aliado, foi atacado e pede que {R} honre a aliança e entre na guerra. Recusar custa a confiança da aliança.",
        choices: [
          { label: "Honrar a aliança", effects: [{ k: "join" }] },
          { label: "Recusar o chamado", effects: [{ k: "refuse" }] },
        ],
      };
    }
    if (rec.key === PACT_OFFER_KEY) {
      const tn = rec.treaty ? TREATY_NAME[rec.treaty] : "um tratado";
      return {
        key: PACT_OFFER_KEY,
        title: `Proposta de {X}`,
        text: `Enviados de {X} propõem a {R} um tratado: ${tn}.${rec.treaty === "alliance" ? " Aliados são chamados às guerras um do outro, de ataque ou de defesa, e recusar o chamado custa caro." : ""}`,
        choices: [
          { label: "Assinar o tratado", effects: [{ k: "pact", accept: true }] },
          { label: "Recusar", effects: [{ k: "pact", accept: false }] },
        ],
      };
    }
    return EVENT_DEFS.find((d) => d.key === rec.key) ?? EVENT_DEFS[0];
  }

  /** Apply a choice (validated: the pending event's id, the realm, a valid index). Returns an error or null. */
  answer(id: number, choice: number, day: number): "invalid" | "ended" | "noLume" | "noWealth" | null {
    const h = this.host;
    const rec = this.pending;
    if (!h || !rec || rec.id !== id) return "ended";
    const def = this.defs(rec);
    if (!(choice >= 0 && choice < def.choices.length) || (choice | 0) !== choice) return "invalid";
    const p = rec.polity;
    const ch = def.choices[choice];
    for (const e of ch.effects) {
      if (e.k === "lume" && !this.sh.isAlive(p)) return "invalid";
    }
    const lumeCost = ch.effects.find((e) => e.k === "lume") as { k: "lume"; v: number } | undefined;
    if (lumeCost) {
      const b = this.sh.bridge;
      if (!b || !b.spendLume(p, lumeCost.v)) return "noLume";
    }
    const b = this.sh.bridge;
    for (const e of ch.effects) {
      switch (e.k) {
        case "treasury":
          h.addTreasury(p, e.v);
          break;
        case "legit":
          b?.addLegitimacy(p, e.v);
          break;
        case "loyalty":
          if (b) for (const sid of b.settlementsOf(p)) b.addLoyalty(sid, e.v);
          break;
        case "pop": {
          const cap = b ? b.capitalOf(p) : 0;
          const s = cap && b ? b.settlement(cap) : null;
          if (s && b) b.addPop(cap, Math.round(s.pop * e.v));
          break;
        }
        case "rel":
          if (rec.other) h.addRel(p, rec.other, e.v, day);
          break;
        case "join":
          if (rec.warId && rec.leader) h.joinWar(rec.warId, p, rec.leader, day);
          break;
        case "refuse":
          if (rec.warId && rec.leader) h.refuseCall(rec.warId, p, rec.leader, day);
          break;
        case "pact":
          h.answerPact(rec, e.accept, day);
          break;
        case "lume":
          break;
      }
    }
    if (rec.key !== CALL_TO_ARMS_KEY && rec.key !== PACT_OFFER_KEY) {
      this.sh.emit(
        day,
        "decision",
        1,
        "distant",
        rec.other ? [p, rec.other] : [p],
        this.sh.placeOf(p, day),
        [],
        this.fill(def.title, rec, day),
        `${yearPhrase(day)}, ${this.sh.fullName(p, day)}: ${ch.label.toLowerCase()}.`,
      );
    }
    this.pending = null;
    this.decisionPending = false;
    if (this.queue.length) this.promote(day);
    return null;
  }

  private fill(s: string, rec: EventRec, day: number, name?: (id: PolityId) => string): string {
    const y = yearPhrase(day);
    const nm = name ?? ((id: PolityId) => this.sh.fullName(id, day));
    return s
      .replace(/\{X\}/g, rec.other ? nm(rec.other) : "um reino vizinho")
      .replace(/\{R\}/g, nm(rec.polity))
      .replace(/\{Y\}/g, y.charAt(0).toUpperCase() + y.slice(1));
  }

  /**
   * Snapshot view. Names / Lume come from the caller (the society directly): a view must never refresh
   * the crown's polity cache (determinism of the AI's cached reads).
   */
  view(day: number, look: (id: PolityId) => { name: string; shortName: string; lume: number } | null): PendingEventView | null {
    const rec = this.pending;
    const h = this.host;
    if (!rec || !h) return null;
    const def = this.defs(rec);
    const lume = look(rec.polity)?.lume ?? 0;
    const otherName = rec.other ? (look(rec.other)?.shortName ?? "") : "";
    const full = (id: PolityId) => look(id)?.name || "um povo";
    return {
      id: rec.id,
      key: rec.key,
      title: this.fill(def.title, rec, day, full),
      text: this.fill(def.text, rec, day, full),
      otherId: rec.other,
      day: rec.day,
      expiresDay: rec.expiresDay,
      warId: rec.warId,
      offensive: rec.offensive,
      treaty: rec.treaty,
      choices: def.choices.map((c, index) => {
        const lc = c.effects.find((e) => e.k === "lume") as { k: "lume"; v: number } | undefined;
        return { index, label: c.label, effects: c.effects.map((e) => effectText(e, otherName, rec.warId ? h.warName(rec.warId) : "")).filter(Boolean), disabled: !!lc && lume < lc.v };
      }),
    };
  }

  /** AI / bot choice for a pending event: deterministic, prefers no losses of Lume it lacks. */
  aiChoice(day: number, accept: (rec: EventRec) => boolean): number {
    const rec = this.pending;
    if (!rec) return 0;
    if (rec.key === CALL_TO_ARMS_KEY || rec.key === PACT_OFFER_KEY) return accept(rec) ? 0 : 1;
    const def = this.defs(rec);
    const lume = this.sh.polity(rec.polity, day)?.lume ?? 0;
    const rng = this.sh.rngFor("eventAi", rec.id, day);
    const ok = def.choices.map((c, i) => i).filter((i) => {
      const lc = def.choices[i].effects.find((e) => e.k === "lume") as { k: "lume"; v: number } | undefined;
      return !lc || lume >= lc.v;
    });
    return ok.length ? rng.pick(ok) : def.choices.length - 1;
  }

  checksum(h: number): number {
    const r = this.pending;
    if (r) {
      h = fnvWord(h, r.id);
      h = fnvWord(h, r.other);
      h = fnvWord(h, r.expiresDay);
    }
    h = fnvWord(h, this.queue.length);
    return fnvWord(h, this.nextId);
  }

  get empty(): boolean {
    return !this.pending && !this.queue.length && this.nextId === 1;
  }

  save(): { pending: EventRec | null; queue: EventRec[]; nextId: number; lastDay: number; firstDay?: number; recent: string[]; decisionPending: boolean } {
    return { pending: this.pending, queue: this.queue, nextId: this.nextId, lastDay: this.lastDay, firstDay: this.firstDay, recent: this.recent, decisionPending: this.decisionPending };
  }

  load(s: ReturnType<Events["save"]> | undefined): void {
    this.pending = s?.pending ?? null;
    this.queue = s?.queue ?? [];
    this.nextId = s?.nextId ?? 1;
    this.lastDay = s?.lastDay ?? -1e9;
    // Older saves: no quiet years (the realm is already under way).
    this.firstDay = s ? (s.firstDay ?? -1e9) : -1;
    this.recent = s?.recent ?? [];
    this.decisionPending = !!s?.decisionPending;
  }
}

function effectText(e: EventEffect, other: string, war: string): string {
  const sg = (v: number) => (v > 0 ? "+" : "−") + Math.abs(v);
  switch (e.k) {
    case "treasury":
      return `${sg(e.v)} Riqueza`;
    case "legit":
      return `Legitimidade ${sg(e.v)}`;
    case "loyalty":
      return `Lealdade das cidades ${sg(Math.round(e.v * 100))}%`;
    case "pop":
      return `População da capital ${sg(Math.round(e.v * 100))}%`;
    case "lume":
      return `Custa ${e.v} de Lume`;
    case "rel":
      return `Relação com ${other || "o vizinho"} ${sg(e.v)}`;
    case "join":
      return war ? `Entra na ${war}` : "Entra na guerra";
    case "refuse":
      return `Relação com ${other || "o aliado"} −30`;
    case "pact":
      return e.accept ? `Tratado com ${other} assinado` : `Relação com ${other} −5`;
  }
}
