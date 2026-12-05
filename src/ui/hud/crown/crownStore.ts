/**
 * HUD-side memory of the crown (ui-audio, docs/M2-SPEC.md §9): the player's dynasty, realm economy,
 * units, battles, wars and peace offers from the snapshots (or from the `?warfake=1` feed), plus the
 * view state of the order flow — selected unit, route preview, Mover mode, the expanded army panel,
 * the open battle card, the last ink note. One store per Bus (WeakMap), attached on first use.
 *
 * Hot path: snapshots only swap references; React is notified at ≤ 5 Hz for data and at once for
 * view-state changes. Orders go through `submit()` (SimClient.order, or the fake), so the caller gets
 * the result promise and the ink note / sounds follow it.
 */
import { useSyncExternalStore } from "react";
import type { Bus } from "@/game/core/bus";
import type { SfxName } from "@/game/core/types";
import type { SimClient } from "@/game/sim/SimClient";
import {
  ORDER_REJECT_TEXT,
  type ArmyId,
  type ArmyInfo,
  type BattleId,
  type BattleInfo,
  type ChronicleEvent,
  type DynastyInfo,
  type Order,
  type OrderResult,
  type PeaceOffer,
  type PolityId,
  type RealmEconomy,
  type RoutePlan,
  type SettlementFocus,
  type SettlementId,
  type SiegeInfo,
  type SimSnapshot,
  type WarAlert,
  type WarInfo,
  type RascunhoInfo,
} from "@/game/sim/types";
import type { LumeSnapshot } from "@/game/sim/lume/types";
import type { LumeEvent } from "@/game/sim/lume";
import { LandUnit, type Unit } from "../unit";

/** What the crown HUD reads. Arrays are never mutated in place (new references on change). */
export interface CrownData {
  day: number;
  dynasty: DynastyInfo | null;
  realm: RealmEconomy | null;
  armies: ArmyInfo[];
  battles: BattleInfo[];
  sieges: SiegeInfo[];
  wars: WarInfo[];
  peaceOffers: PeaceOffer[];
}

/** A drawn route preview waiting for confirmation (second tap within 44 px, or OK). */
export interface Preview {
  /** The unit the route is for (a host or a fleet: one flow for both, see ../unit.ts). */
  unit: Unit;
  /** The host's id (0 for a fleet). */
  armyId: ArmyId;
  toLon: number;
  toLat: number;
  plan: RoutePlan;
  /** The destination was clamped to the explored edge ("Terra desconhecida"). */
  clamped: boolean;
}

/** "Seguir o herdeiro?" (GDD §5): the realm split and the lineage lives on in another polity. */
export interface HeirChoice {
  eventId: number;
  options: { polityId: PolityId; name: string }[];
  /** Game day after which the offer lapses (default: stay). */
  expiresDay: number;
}

/**
 * The answer to a peace the player offered (docs/M2-SPEC.md §9.8): the offer left the snapshot while
 * the war goes on (refused / lapsed), or the war ended with it (accepted: the treaty sheet follows).
 */
export interface PeaceAnswer {
  id: number;
  warId: number;
  warName: string;
  /** The realm that answered. */
  from: PolityId;
  terms: PeaceOffer["terms"];
  accepted: boolean;
  /** Game day the answer arrived; days the envoy waited. */
  day: number;
  waited: number;
}

export interface InkNote {
  id: number;
  text: string;
  tone: "ink" | "vermilion" | "gold";
}

/** The feed contract the fake implements (crown/fake.ts). */
export interface CrownFeed {
  submit(order: Order): Promise<OrderResult>;
  route(armyId: ArmyId, toLon: number, toLat: number): Promise<RoutePlan>;
  dispose(): void;
}

const EMPTY: CrownData = { day: 0, dynasty: null, realm: null, armies: [], battles: [], sieges: [], wars: [], peaceOffers: [] };
const DATA_NOTIFY_MS = 200;
/** Ended battles stay readable (card outcome, Chronicle replay) for this many game days. */
const ENDED_BATTLE_KEEP_DAYS = 120;
/** Days the "Seguir o herdeiro?" decision stays open (docs/M2-SPEC.md §2.11). */
const HEIR_DAYS = 30;

export class CrownStore {
  data: CrownData = EMPTY;
  /** Dynasty ruling: its realm id, else 0 (spectator / choosing / extinct). */
  player: PolityId = 0;
  selected: ArmyId = 0;
  preview: Preview | null = null;
  previewPending = false;
  /** "Mover" explicit mode (taps never open cards). */
  moveMode = false;
  expanded = false;
  battleOpen: BattleId = 0;
  note: InkNote | null = null;
  heir: HeirChoice | null = null;
  /**
   * A band dynasty has no armies yet (GDD §2 layout "Mover | Acampar | OK" for the camp, Decision 4):
   * its camp is selected instead (settlement id, 0 = none) and a destination waits for OK.
   */
  camp: SettlementId = 0;
  campTarget: { lon: number; lat: number } | null = null;
  /** Set by CrownHud: send the pending camp move (OK button, Enter, second tap). */
  confirmCamp: () => Promise<void> = async () => {};

  setConfirmCamp(fn: () => Promise<void>): void {
    this.confirmCamp = fn;
  }
  /** The realm card (CivCard) is open on this polity (0 = closed): the army panel steps aside. */
  civOpen: PolityId = 0;
  /** UI memory of the focus chosen per settlement (the snapshot does not carry it yet). */
  readonly focus = new Map<SettlementId, SettlementFocus>();
  /** Ceremony "Nasce um povo" seen for this lineage (so a resumed game does not replay it). */
  ceremonyDone = false;
  /** The onboarding's "Só assistir" was chosen: never offer a dynasty again this session. */
  spectator = false;
  fake: CrownFeed | null = null;

  dataVersion = 0;
  viewVersion = 0;

  private readonly names = new Map<ArmyId, string>();
  private readonly battleCache = new Map<BattleId, BattleInfo>();
  private sim: SimClient | null = null;
  private dataFns = new Set<() => void>();
  private viewFns = new Set<() => void>();
  private dataTimer: ReturnType<typeof setTimeout> | null = null;
  private noteSeq = 0;
  private noteTimer: ReturnType<typeof setTimeout> | null = null;
  private previewSeq = 0;

  constructor(readonly bus: Bus) {
    bus.on("simSnapshot", (s) => {
      if (!this.fake) this.ingestSnapshot(s);
    });
    bus.on("chronicleEvent", (e) => this.onEvent(e));
    bus.on("warAlert", (a) => this.onAlert(a));
    bus.on("battleOpen", ({ battleId }) => this.openBattle(battleId));
    bus.on("simReady", (st) => {
      this.rascunhos = st.rascunhos ?? [];
    });
    bus.on("civSelect", ({ polityId }) => {
      if (polityId === this.civOpen) return;
      this.civOpen = polityId;
      this.bumpView();
    });
  }

  attachSim(sim: SimClient): void {
    this.sim = sim;
  }

  /** View-only worker query (null without a sim or on failure). */
  async query(q: Parameters<SimClient["query"]>[0]): Promise<Awaited<ReturnType<SimClient["query"]>> | null> {
    const sim = this.sim;
    if (!sim || !sim.ready) return null;
    try {
      return await sim.query(q);
    } catch {
      return null;
    }
  }

  /** Dev `?warfake=1`: swap the snapshot feed for the fake (null = back to the real feed). */
  setFake(fake: CrownFeed | null): void {
    this.fake = fake;
  }

  // ------------------------------------------------------------------ data in

  // ------------------------------------------------------------------ M2b "o Lume"

  /** The lume module's view of the player's realm (null before a dynasty / not wired yet). */
  lume: LumeSnapshot | null = null;
  /** Rascunhos of the world (static, from simReady). */
  rascunhos: RascunhoInfo[] = [];
  /** Lume moments of the player waiting for their illuminated card (oldest first). */
  readonly lumeCards: LumeEvent[] = [];
  /** The Lume sheet (Profecia, Rei-Nume, Heróis, Relicários) is open. */
  lumeOpen = false;
  setLumeOpen(on: boolean): void {
    if (this.lumeOpen === on) return;
    this.lumeOpen = on;
    this.bumpView();
  }
  /** Queue a Lume card (real events from snapshots, or dev/fake ones). */
  pushLumeCard(e: LumeEvent): void {
    this.lumeCards.push(e);
    this.bumpView();
  }
  popLumeCard(): void {
    if (!this.lumeCards.length) return;
    this.lumeCards.shift();
    this.bumpView();
  }
  private ingestLume(s: SimSnapshot): void {
    if (s.lume !== undefined && s.lume !== this.lume) {
      this.lume = s.lume;
      this.scheduleData();
    }
    const p = this.player;
    if (!p || !s.lumeEvents?.length) return;
    for (const e of s.lumeEvents) {
      const mine =
        e.type === "vision"
          ? e.vision.polityId === p
          : e.type === "hunt"
            ? e.result.polityId === p
            : e.type === "reliquaryBuilt"
              ? e.reliquary.polityId === p
              : e.hero.polityId === p;
      if (mine) this.lumeCards.push(e);
    }
    this.bumpView();
  }

  /** From a real snapshot (hot path: references only). */
  ingestSnapshot(s: SimSnapshot): void {
    this.ingestLume(s);
    const d = this.data;
    const armies = s.armies ?? d.armies;
    if (s.armies) this.fillNames(s.armies);
    const next: CrownData = {
      day: s.day,
      dynasty: s.dynasty !== undefined ? s.dynasty : d.dynasty,
      realm: s.realm !== undefined ? s.realm : d.realm,
      armies,
      battles: s.battles ? this.mergeBattles(s.battles, s.day) : d.battles,
      sieges: s.sieges ?? d.sieges,
      wars: s.wars ?? d.wars,
      peaceOffers: s.peaceOffers ?? d.peaceOffers,
    };
    this.ingest(next);
  }

  /** From any feed (the fake calls this directly). */
  ingest(next: CrownData): void {
    const prev = this.data;
    this.data = next;
    if (prev.peaceOffers !== next.peaceOffers) this.watchEnvoys(prev, next);
    const dy = next.dynasty;
    const player = dy && dy.status === "ruling" ? dy.polityId : 0;
    if (player !== this.player) {
      this.player = player;
      if (!player) this.deselect();
      this.bumpView();
    }
    // A selected unit that died / changed hands is dropped.
    if (this.selected && !next.armies.some((a) => a.id === this.selected && a.polityId === player)) this.deselect();
    if (this.heir && next.day > this.heir.expiresDay) {
      this.heir = null;
      this.bumpView();
    }
    // The real sim names the daughters itself (DynastyInfo.heirChoices = [current, ...daughters],
    // open until heirUntil): that wins over the event-derived guess. "Ficar" closes it for good.
    if (dy && dy.status === "ruling" && dy.heirChoices && dy.heirChoices.length > 1 && (dy.heirUntil ?? -1) >= next.day) {
      const until = dy.heirUntil ?? next.day;
      const key = -until;
      if (this.heirDismissed !== until && (!this.heir || this.heir.eventId !== key)) {
        this.heir = {
          eventId: key,
          options: dy.heirChoices.filter((id) => id !== dy.polityId).map((id) => ({ polityId: id, name: "" })),
          expiresDay: until,
        };
        this.bumpView();
      }
    } else if (this.heir && this.heir.eventId < 0) {
      this.heir = null;
      this.bumpView();
    }
    // M1 spectator mode (no dynasty): nothing of the crown is on screen — wake React only if one appears.
    if (!dy) {
      if (prev.dynasty) this.scheduleData();
      return;
    }
    if (
      prev.dynasty !== next.dynasty ||
      prev.realm !== next.realm ||
      prev.armies !== next.armies ||
      prev.battles !== next.battles ||
      prev.wars !== next.wars ||
      prev.peaceOffers !== next.peaceOffers ||
      prev.sieges !== next.sieges ||
      Math.floor(prev.day) !== Math.floor(next.day)
    )
      this.scheduleData();
  }

  /** The player's own offers that left the snapshot: refused (the war goes on) or accepted. */
  private watchEnvoys(prev: CrownData, next: CrownData): void {
    const p = this.player || (next.dynasty && next.dynasty.status === "ruling" ? next.dynasty.polityId : 0);
    if (!p) return;
    for (const o of prev.peaceOffers) {
      if (o.from !== p || next.peaceOffers.some((x) => x.id === o.id)) continue;
      const war = next.wars.find((w) => w.id === o.warId);
      const before = prev.wars.find((w) => w.id === o.warId);
      const a: PeaceAnswer = {
        id: o.id,
        warId: o.warId,
        warName: (war ?? before)?.name ?? "",
        from: o.to,
        terms: o.terms,
        accepted: !war,
        day: next.day,
        waited: Math.max(0, Math.round(next.day - o.day)),
      };
      this.answers.push(a);
      if (a.accepted) this.accepted.set(o.to, next.day);
      this.bumpView();
    }
  }

  /** Answers to the player's peace offers, oldest first (PeaceAnswer shows and pops them). */
  readonly answers: PeaceAnswer[] = [];
  /** Realm → game day it accepted our offer (the treaty sheet says "Proposta aceita"). */
  readonly accepted = new Map<PolityId, number>();

  /** An offer just left (ink note until the snapshot carries it). */
  notePeaceSent(warId: number, to: PolityId, terms: PeaceOffer["terms"]): void {
    void warId;
    void to;
    this.say(terms === "white" ? "O mensageiro parte com a proposta de paz branca." : "O mensageiro parte: que cedam o que ocupamos.", "gold", 3000);
  }

  popAnswer(): void {
    if (!this.answers.length) return;
    this.answers.shift();
    this.bumpView();
  }

  /** ArmyInfo.name is delta-only ("" = unchanged): keep our own cache and fill it back. */
  private fillNames(list: ArmyInfo[]): void {
    for (const a of list) {
      if (a.name) this.names.set(a.id, a.name);
      else {
        const n = this.names.get(a.id);
        if (n) a.name = n;
      }
    }
  }

  /** Active battles + the ones that just ended (sent once): keep ended ones a while for the card. */
  private mergeBattles(list: BattleInfo[], day: number): BattleInfo[] {
    for (const b of list) {
      this.battleCache.set(b.id, b);
      if (b.warId) {
        let seen = this.warBattles.get(b.warId);
        if (!seen) this.warBattles.set(b.warId, (seen = new Set()));
        seen.add(b.id);
      }
    }
    for (const [id, b] of this.battleCache)
      if (b.state === "ended" && day - (b.startDay + b.days) > ENDED_BATTLE_KEEP_DAYS && id !== this.battleOpen) this.battleCache.delete(id);
    return [...this.battleCache.values()].sort((a, b) => a.id - b.id);
  }

  /** War id → battle ids seen in snapshots (the wars sheet counter when WarInfo.battles lags). */
  private readonly warBattles = new Map<number, Set<BattleId>>();
  /** Battles fought in a war: the sim's counter or, if larger, the ones this HUD saw. */
  battlesIn(warId: number, simCount: number): number {
    return Math.max(simCount | 0, this.warBattles.get(warId)?.size ?? 0);
  }

  /** The player's live siege (ours or against us) that was not dismissed, else undefined. */
  liveSiege(): SiegeInfo | undefined {
    const p = this.player;
    if (!p) return undefined;
    return this.data.sieges.find(
      (s) => (s.state === "investing" || s.state === "starving" || s.state === "breached") && (s.besiegerPolity === p || s.defenderPolity === p) && !this.siegeDismissed.has(s.id),
    );
  }

  private onEvent(e: ChronicleEvent): void {
    const dy = this.data.dynasty;
    if (!dy || dy.status !== "ruling") return;
    // GDD §5 "Seguir o herdeiro": the player's realm split (secession / collapse of our polity).
    if ((e.type === "secession" || e.type === "collapse") && e.lineages.includes(dy.lineageId) && e.actors.includes(dy.polityId)) {
      const options = e.actors
        .filter((id) => id && id !== dy.polityId)
        .map((id) => ({ polityId: id, name: e.actorNames[e.actors.indexOf(id)] ?? "" }));
      if (options.length) {
        this.heir = { eventId: e.id, options, expiresDay: e.day + HEIR_DAYS };
        this.bumpView();
      }
    }
  }

  private onAlert(a: WarAlert): void {
    const sfx: Partial<Record<WarAlert["kind"], SfxName>> = {
      armyArrived: "armyArrived",
      battleStarted: "battleStart",
      siegeStarted: "siegeBegin",
      besieged: "siegeBegin",
      colonistsArrived: "colonists",
    };
    const name = sfx[a.kind];
    if (name) this.bus.emit("sfx", { name });
    // Starvation is voiced by its notice card (and the strip reads "Sem comida"): no second ink note.
  }

  // ------------------------------------------------------------------ queries

  /** The player's units (armies + colonists), by id. */
  own(): ArmyInfo[] {
    const p = this.player;
    if (!p) return [];
    return this.data.armies.filter((a) => a.polityId === p);
  }

  army(id: ArmyId): ArmyInfo | undefined {
    return id ? this.data.armies.find((a) => a.id === id) : undefined;
  }

  battle(id: BattleId): BattleInfo | undefined {
    return id ? (this.data.battles.find((b) => b.id === id) ?? this.battleCache.get(id)) : undefined;
  }

  /** The side of a battle the player fights on (null = not ours). */
  sideOf(b: BattleInfo): "attacker" | "defender" | null {
    const p = this.player;
    if (!p) return null;
    if (b.attacker.polityIds.includes(p)) return "attacker";
    if (b.defender.polityIds.includes(p)) return "defender";
    return null;
  }

  warWith(polity: PolityId): WarInfo | undefined {
    const p = this.player;
    return this.data.wars.find(
      (w) => (w.attackers.includes(p) && w.defenders.includes(polity)) || (w.defenders.includes(p) && w.attackers.includes(polity)),
    );
  }

  /** The player's armies that are fighting now (Astrolábio cap, music). */
  fighting(): boolean {
    for (const b of this.data.battles) if (b.state === "fighting" && this.sideOf(b)) return true;
    return false;
  }

  /** Hostile and seen (or ours): what the HUD may show of a unit. */
  visible(a: ArmyInfo): boolean {
    return a.polityId === this.player || a.seen;
  }

  // ------------------------------------------------------------------ view state

  /** Select the band's camp (a band dynasty moves its camp, GDD §0 "M1 sem dinastia"). */
  selectCamp(settlementId: SettlementId): void {
    if (this.selected) this.deselect();
    if (settlementId === this.camp) return;
    this.camp = settlementId;
    this.campTarget = null;
    if (settlementId) this.bus.emit("sfx", { name: "armySelect" });
    this.bumpView();
  }

  /**
   * Mark (or clear) the camp's destination. With `from` (the camp), a straight two-point preview is
   * drawn by the route layer like an army's (the band walk is not HPA*-planned: M1 camp walk).
   */
  setCampTarget(t: { lon: number; lat: number } | null, from?: { lon: number; lat: number; kmPerDay: number; day: number }): void {
    const had = this.campTarget !== null;
    this.campTarget = t;
    if (t && from) {
      const km = Math.hypot((t.lon - from.lon) * Math.cos((from.lat * Math.PI) / 180), t.lat - from.lat) * 111.2;
      const eta = Math.max(1, Math.round(km / from.kmPerDay));
      this.bus.emit("routePreview", {
        plan: {
          ok: true,
          points: [
            [from.lon, from.lat],
            [t.lon, t.lat],
          ],
          pointKm: [0, km],
          segments: [{ fromKm: 0, toKm: km, kind: "march" }],
          totalKm: km,
          etaDays: eta,
          arriveDay: from.day + eta,
        },
      });
      this.bus.emit("sfx", { name: "routeDraw" });
    } else if (had) this.bus.emit("routePreview", { plan: null });
    this.bumpView();
  }

  select(id: ArmyId, opts: { quiet?: boolean } = {}): void {
    if (id === this.selected) return;
    if (this.camp) {
      this.camp = 0;
      this.campTarget = null;
    }
    this.selected = id;
    this.clearPreview();
    this.moveMode = false;
    this.bus.emit("armySelect", { armyId: id });
    if (id && !opts.quiet) this.bus.emit("sfx", { name: "armySelect" });
    this.bumpView();
  }

  deselect(): void {
    if (this.camp) {
      this.camp = 0;
      if (this.campTarget) this.bus.emit("routePreview", { plan: null });
      this.campTarget = null;
      this.moveMode = false;
      this.bumpView();
    }
    if (!this.selected && !this.preview && !this.moveMode) return;
    this.selected = 0;
    this.moveMode = false;
    this.expanded = false;
    this.clearPreview();
    this.bus.emit("armySelect", { armyId: 0 });
    this.bumpView();
  }

  /** Select the next own unit after the current one (key E, "Hostes" button). */
  selectNext(): ArmyInfo | null {
    const own = this.own();
    if (!own.length) return null;
    const i = own.findIndex((a) => a.id === this.selected);
    const next = own[(i + 1) % own.length];
    this.select(next.id);
    return next;
  }

  setMoveMode(on: boolean): void {
    if (this.moveMode === on) return;
    this.moveMode = on;
    this.bumpView();
  }

  /** "Erguer hoste" on the realm card: the city chosen (0 = closed) and the men on the slider. */
  raiseFor: SettlementId = 0;
  raiseMen = 2000;

  setRaise(settlementId: SettlementId, men?: number): void {
    if (this.raiseFor === settlementId && (men === undefined || men === this.raiseMen)) return;
    this.raiseFor = settlementId;
    if (men !== undefined) this.raiseMen = men;
    this.bumpView();
  }

  // ------------------------------------------------------------------ M2a-2/3 view state

  /** "Guerras" sheet open (§9.5). */
  warsOpen = false;
  setWarsOpen(on: boolean): void {
    if (this.warsOpen === on) return;
    this.warsOpen = on;
    this.bumpView();
  }

  /** Siege card open on this siege (0 = closed; §9.7). Siege ids the player closed stay closed. */
  siegeOpen = 0;
  readonly siegeDismissed = new Set<number>();
  setSiegeOpen(id: number): void {
    if (this.siegeOpen === id) return;
    if (!id && this.siegeOpen) this.siegeDismissed.add(this.siegeOpen);
    this.siegeOpen = id;
    this.bumpView();
  }

  /** "Enviar colonos": the vila they leave from (0 = not choosing) and the spot tapped (waits for OK). */
  colonistFrom: SettlementId = 0;
  colonistTarget: { lon: number; lat: number } | null = null;
  colonistFromName = "";
  setColonists(from: SettlementId, target: { lon: number; lat: number } | null = null, name?: string): void {
    if (name !== undefined) this.colonistFromName = name;
    if (from !== this.colonistFrom || target !== this.colonistTarget) {
      if (from && !this.colonistFrom) this.deselect();
      this.colonistFrom = from;
      this.colonistTarget = from ? target : null;
      this.bus.emit("routePreview", { plan: null });
      this.bumpView();
    }
  }

  /** Posture Seguir: the next tap on a host picks whom the selected army follows. */
  followPick = false;
  setFollowPick(on: boolean): void {
    if (this.followPick === on) return;
    this.followPick = on;
    this.bumpView();
  }

  /** Prodígio targeting: chosen in a card, waiting for a tap on the battle/siege (fallback: confirm in card). */
  prodigyAim: { prodigy: "tormenta" | "tremor"; battleId?: BattleId; siegeId?: number } | null = null;
  setProdigyAim(a: CrownStore["prodigyAim"]): void {
    this.prodigyAim = a;
    this.bumpView();
  }

  /** "Delegar o reino" (UI memory until the realm snapshot carries it). */
  realmDelegated = false;
  setRealmDelegated(on: boolean): void {
    this.realmDelegated = on;
    this.bumpView();
  }

  setExpanded(on: boolean): void {
    if (this.expanded === on) return;
    this.expanded = on;
    this.bumpView();
  }

  openBattle(id: BattleId): void {
    if (this.battleOpen === id) return;
    this.battleOpen = id;
    this.bumpView();
  }

  closeBattle(): void {
    if (!this.battleOpen) return;
    this.battleOpen = 0;
    this.bumpView();
  }

  /** heirUntil of a real-sim heir decision the player closed ("Ficar"). */
  private heirDismissed = -1;

  setHeir(h: HeirChoice | null): void {
    if (!h) this.heirDismissed = this.heir && this.heir.eventId < 0 ? -this.heir.eventId : (this.data.dynasty?.heirUntil ?? this.heirDismissed);
    this.heir = h;
    this.bumpView();
  }

  /** Tap on the selected unit (host or fleet): cancel its destination. Installed by CrownHud. */
  cancelDestination: (u: Unit) => Promise<void> = async () => {};
  setCancelDestination(fn: (u: Unit) => Promise<void>): void {
    this.cancelDestination = fn;
  }

  /** Send the previewed route as the unit's move order (host or fleet). */
  async confirmPreview(): Promise<OrderResult | null> {
    const pv = this.preview;
    if (!pv || !this.player) return null;
    this.clearPreview();
    this.setMoveMode(false);
    return this.submit(pv.unit.moveOrder(this.player, pv.toLon, pv.toLat));
  }

  clearPreview(): void {
    this.previewSeq++;
    this.previewPending = false;
    this.previewFleet = 0;
    if (!this.preview) return;
    this.preview = null;
    this.bus.emit("routePreview", { plan: null });
    this.bumpView();
  }

  /** Why the last route preview failed (pt-BR, from the sim's plan), or "". */
  previewFail = "";
  /** The fleet whose preview is drawn (fleets are selected in the navy store; 0 = none). */
  previewFleet = 0;

  /** Ask for a route preview of the selected unit to (lon, lat); draws it when it arrives. */
  async requestPreview(toLon: number, toLat: number, clamped: boolean): Promise<Preview | null> {
    const a = this.army(this.selected);
    if (!a) return null;
    return this.requestUnitPreview(new LandUnit(a), toLon, toLat, clamped);
  }

  /** Route preview of any unit (host or fleet): same stroke, same pennant, same second-tap confirm. */
  async requestUnitPreview(unit: Unit, toLon: number, toLat: number, clamped = false): Promise<Preview | null> {
    const id = unit.id;
    const stillOn = () => (unit.domain === "land" ? this.selected === id : this.previewFleet === id);
    if (unit.domain === "sea") this.previewFleet = id;
    const seq = ++this.previewSeq;
    this.previewPending = true;
    this.previewFail = "";
    this.bumpView();
    let plan: RoutePlan;
    try {
      plan = this.fake && unit.domain === "land" ? await this.fake.route(id, toLon, toLat) : await this.queryUnitRoute(unit, toLon, toLat);
    } catch {
      plan = { ok: false, reason: ORDER_REJECT_TEXT.unreachable, points: [], pointKm: [], segments: [], totalKm: 0, etaDays: 0, arriveDay: 0 };
    }
    if (seq !== this.previewSeq || !stillOn()) return null;
    this.previewPending = false;
    if (!plan.ok) {
      this.preview = null;
      this.previewFail = plan.reason ?? "";
      this.bus.emit("routePreview", { plan: null });
      this.bumpView();
      return null;
    }
    this.preview = { unit, armyId: unit.domain === "land" ? id : 0, toLon, toLat, plan, clamped };
    this.bus.emit("routePreview", { plan });
    this.bus.emit("sfx", { name: "routeDraw" });
    this.bumpView();
    return this.preview;
  }

  /** Last ink note under the order bar (rejections, hints); fades after a while. */
  say(text: string, tone: InkNote["tone"] = "ink", ms = 3200): void {
    this.note = { id: ++this.noteSeq, text, tone };
    if (this.noteTimer) clearTimeout(this.noteTimer);
    this.noteTimer = setTimeout(() => {
      this.note = null;
      this.bumpView();
    }, ms);
    this.bumpView();
  }

  // ------------------------------------------------------------------ orders

  /**
   * Send an order (real: SimClient.order — GameRoot's bus "order" path is not used so the result
   * comes back to the caller; the bus still sees "orderResult"). Rejections write the pt-BR ink note
   * and play orderRejected; `okSfx` (default orderGiven) plays on success.
   */
  async submit(order: Order, okSfx: SfxName | null = "orderGiven"): Promise<OrderResult> {
    let r: OrderResult;
    if (this.fake) r = await this.fake.submit(order);
    else if (this.sim) r = await this.sim.order(order);
    else r = { seq: 0, ok: false, reason: "invalid", beforeDay: 0 };
    if (r.ok) {
      if (okSfx) this.bus.emit("sfx", { name: okSfx });
    } else {
      this.bus.emit("sfx", { name: "orderRejected" });
      this.say(ORDER_REJECT_TEXT[r.reason ?? "invalid"] ?? ORDER_REJECT_TEXT.invalid, "vermilion");
    }
    return r;
  }

  private async queryUnitRoute(unit: Unit, toLon: number, toLat: number): Promise<RoutePlan> {
    const sim = this.sim;
    if (!sim) throw new Error("no sim");
    const r = await sim.query(unit.routeQuery(toLon, toLat));
    if (r.kind !== "route") throw new Error("bad answer");
    return r.plan;
  }

  // ------------------------------------------------------------------ subscriptions

  private scheduleData(): void {
    if (this.dataTimer) return;
    this.dataTimer = setTimeout(() => {
      this.dataTimer = null;
      this.dataVersion++;
      for (const fn of this.dataFns) fn();
    }, DATA_NOTIFY_MS);
  }

  bumpView(): void {
    this.viewVersion++;
    for (const fn of this.viewFns) fn();
  }

  subscribeData = (fn: () => void) => {
    this.dataFns.add(fn);
    return () => this.dataFns.delete(fn);
  };
  subscribeView = (fn: () => void) => {
    this.viewFns.add(fn);
    return () => this.viewFns.delete(fn);
  };
}

const stores = new WeakMap<Bus, CrownStore>();

export function attachCrown(bus: Bus): CrownStore {
  let s = stores.get(bus);
  if (!s) {
    s = new CrownStore(bus);
    stores.set(bus, s);
    // Dev handle for screenshots and checks (like __topkingsNavy / __topkingsEcon).
    if (typeof window !== "undefined") (window as unknown as { __topkingsCrown?: CrownStore }).__topkingsCrown = s;
  }
  return s;
}

const zero = () => 0;

export function useCrownData(store: CrownStore): number {
  return useSyncExternalStore(store.subscribeData, () => store.dataVersion, zero);
}

export function useCrownView(store: CrownStore): number {
  return useSyncExternalStore(store.subscribeView, () => store.viewVersion, zero);
}
