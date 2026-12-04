/**
 * DEV (`?warfake=1`, docs/M2-SPEC.md §7.1): a fake crown feed so the M2a HUD can be built and
 * screenshotted before the real war/crown modules exist. Once a band is followed it makes that band
 * the player's dynasty and stages a small war around its capital — two hosts, an enemy host, a war,
 * a battle with a 6-day log, a peace offer — and answers the HUD's orders and route queries itself
 * (nothing reaches the worker). Advances with the game days. Never used unless the URL asks for it.
 *
 * Stage via `&fake=`: `ceremony` (default) · `ruling` · `army` (a host selected) · `route` (a preview
 * drawn) · `battle` (+ `&fakeact=1|2|3`) · `peace` · `heir` · `extinct`. Dev handle:
 * `window.__crownFake.stage("battle", 2)`.
 *
 * Not simulation code: it may use floats freely (and is seeded anyway). Text pt-BR like the real sim.
 */
import type { Bus } from "@/game/core/bus";
import {
  ARMY_FLAG,
  marchKmPerDay,
  zocKm,
  type ArmyId,
  type ArmyInfo,
  type BattleDay,
  type BattleInfo,
  type DynastyInfo,
  type Order,
  type OrderResult,
  type PeaceOffer,
  type SiegeInfo,
  type PolityId,
  type PolityInfo,
  type RealmEconomy,
  type RoutePlan,
  type RouteSegment,
  type WarInfo,
} from "@/game/sim/types";
import type { SimHud } from "../simHud";
import type { CrownFeed, CrownStore } from "./crownStore";

export type FakeStage = "ceremony" | "ruling" | "army" | "route" | "battle" | "peace" | "heir" | "extinct" | "siege" | "wars";
const STAGES: readonly FakeStage[] = ["ceremony", "ruling", "army", "route", "battle", "peace", "heir", "extinct", "siege", "wars"];

export function fakeRequested(): boolean {
  if (typeof window === "undefined") return false;
  const v = new URLSearchParams(window.location.search).get("warfake");
  return v !== null && v !== "0";
}

const R_KM = 6371;
const RAD = Math.PI / 180;

export function gcKm(lon1: number, lat1: number, lon2: number, lat2: number): number {
  const dLat = (lat2 - lat1) * RAD;
  const dLon = (lon2 - lon1) * RAD;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * RAD) * Math.cos(lat2 * RAD) * Math.sin(dLon / 2) ** 2;
  return 2 * R_KM * Math.asin(Math.min(1, Math.sqrt(a)));
}

function cap(s: string): string {
  return s ? s[0].toUpperCase() + s.slice(1) : s;
}

interface Unit extends ArmyInfo {
  /** Remaining fake route (lon/lat), consumed as the days pass. */
  path: [number, number][];
}

export class FakeCrown implements CrownFeed {
  private stageName: FakeStage;
  private act: 1 | 2 | 3;
  private day = 0;
  private player: PolityInfo | null = null;
  private enemy: { id: PolityId; name: string; short: string; lon: number; lat: number } | null = null;
  private dynasty: DynastyInfo | null = null;
  private realm: RealmEconomy | null = null;
  private units: Unit[] = [];
  private battle: BattleInfo | null = null;
  private wars: WarInfo[] = [];
  private offers: PeaceOffer[] = [];
  private nextId = 20;
  private battleDayAcc = 0;
  private offs: (() => void)[] = [];

  constructor(
    private readonly bus: Bus,
    private readonly store: CrownStore,
    private readonly hud: SimHud,
  ) {
    const q = new URLSearchParams(window.location.search);
    const st = q.get("fake") as FakeStage | null;
    this.stageName = st && STAGES.includes(st) ? st : "ceremony";
    const a = Number(q.get("fakeact"));
    this.act = a === 1 || a === 3 ? a : 2;
    this.offs.push(
      bus.on("followChanged", ({ polityId }) => {
        if (polityId && !this.player) this.begin(polityId);
      }),
      bus.on("dayTick", ({ day }) => this.tick(day)),
    );
    if (hud.follow.polityId) this.begin(hud.follow.polityId);
    (window as unknown as { __crownFake?: unknown }).__crownFake = {
      stage: (s: FakeStage, act?: 1 | 2 | 3) => {
        this.stageName = s;
        if (act) this.act = act;
        this.stage();
      },
      feed: this,
    };
  }

  dispose(): void {
    this.offs.forEach((f) => f());
  }

  // ------------------------------------------------------------------ the staged world

  private begin(polityId: PolityId): void {
    const p = this.hud.polity(polityId);
    if (!p) {
      // Polity table not refreshed yet: try again on the next world update.
      const off = this.hud.subscribeWorld(() => {
        if (this.hud.polity(polityId)) {
          off();
          this.begin(polityId);
        }
      });
      return;
    }
    this.player = p;
    this.day = this.hud.day;
    let best: PolityInfo | null = null;
    let bestKm = Infinity;
    for (const o of this.hud.polities) {
      if (o.id === p.id) continue;
      const km = gcKm(p.capitalLon, p.capitalLat, o.capitalLon, o.capitalLat);
      if (km > 80 && km < bestKm) {
        best = o;
        bestKm = km;
      }
    }
    const e = best;
    this.enemy = e
      ? { id: e.id, name: e.name, short: e.shortName, lon: e.capitalLon, lat: e.capitalLat }
      : { id: 9999, name: "Tribo de Kerassu", short: "Kerassu", lon: p.capitalLon + 2.4, lat: p.capitalLat - 1.1 };
    this.stage();
  }

  private stage(): void {
    const p = this.player;
    const e = this.enemy;
    if (!p || !e) return;
    const root = cap(p.root || p.shortName || "Vessa");
    const house = [`Casa ${root}ar`, `Casa ${root.slice(0, 3)}enn`, `Casa Ith${root.slice(-2)}a`];
    const s = this.stageName;
    this.dynasty = {
      lineageId: p.lineageId,
      polityId: s === "extinct" ? 0 : p.id,
      houseName: s === "ceremony" ? "" : house[0],
      houseCandidates: s === "ceremony" ? house : [],
      foundedDay: this.day - (s === "ceremony" ? 0 : 3 * 365),
      ruler: { name: `Ithra ${root}`, ordinal: s === "extinct" ? 4 : 2, epithet: s === "ceremony" ? "" : "a Construtora", bornDay: this.day - 34 * 365, reignDay: this.day - 6 * 365 },
      heirName: "Kael",
      rulers: s === "extinct" ? 9 : 2,
      status: s === "ceremony" ? "choosing" : s === "extinct" ? "extinct" : "ruling",
    };
    this.realm = {
      polityId: p.id,
      riqueza: 320,
      riquezaNet: 12,
      comida: 1140,
      maoDeObra: 4200,
      maoDeObraMax: 6100,
      autoridade: 62,
      autoridadeNet: 0.9,
      lume: 42,
      lumeIncome: 1.2,
      upkeep: 37,
      armies: 2,
      armyLimit: 3,
      colonists: 0,
      weariness: 0.18,
      prodigyReadyDay: 0,
    };
    const c: [number, number] = [p.capitalLon, p.capitalLat];
    const toward = (k: number): [number, number] => [c[0] + (e.lon - c[0]) * k, c[1] + (e.lat - c[1]) * k];
    const mid = toward(0.5);
    this.units = [
      this.unit(1, p, `Hoste de ${p.shortName}`, s === "battle" ? toward(0.47) : [c[0] + 0.35, c[1] - 0.18], 12400, 15000, 0.82, 22),
      this.unit(2, p, `Segunda Hoste de ${p.shortName}`, [c[0] - 0.5, c[1] + 0.28], 6200, 8000, 0.64, 9, "defender"),
      this.unit(7, { id: e.id, lineageId: 0 } as PolityInfo, `Hoste de ${e.short}`, s === "battle" ? toward(0.53) : mid, 9800, 11000, 0.7, 17),
    ];
    this.wars = [
      {
        id: 1,
        name: `Guerra de ${p.shortName} contra ${e.short}`,
        attackers: [p.id],
        defenders: [e.id],
        startDay: this.day - 140,
        score: 18,
        weariness: [0.18, 0.31],
        battles: 2,
        occupiedPop: [s === "siege" || s === "wars" ? 4200 : 0, 0],
        mode: "real",
      },
      ...(s === "wars"
        ? [
            {
              id: 2,
              name: `Guerra de Lano contra ${p.shortName}`,
              attackers: [9998],
              defenders: [p.id],
              startDay: this.day - 900,
              score: 34,
              weariness: [0.22, 0.47] as [number, number],
              battles: 5,
              occupiedPop: [6100, 1800] as [number, number],
              mode: "real" as const,
            },
          ]
        : []),
    ];
    this.offers =
      s === "peace" ? [{ id: 1, warId: 1, from: e.id, to: p.id, terms: "white", day: this.day, expiresDay: this.day + 60 }] : [];
    this.battle = s === "battle" ? this.makeBattle(p, e, mid) : null;
    if (this.battle) {
      this.units[0].flags |= ARMY_FLAG.inBattle;
      this.units[2].flags |= ARMY_FLAG.inBattle;
      this.units[0].battleId = this.units[2].battleId = this.battle.id;
    }
    this.push();
    if (s === "army" || s === "route") this.store.select(1, { quiet: true });
    if (s === "route") {
      this.store.select(1, { quiet: true });
      const dest: [number, number] = [c[0] + (e.lon - c[0]) * 0.9 + 0.6, c[1] + (e.lat - c[1]) * 0.9 + 0.9];
      void this.store.requestPreview(dest[0], dest[1], false);
    }
    if (s === "battle") this.store.openBattle(this.battle!.id);
    if (s === "heir") {
      this.store.setHeir({
        eventId: -1,
        options: [
          { polityId: 9001, name: `Liga de ${e.short}ri` },
          { polityId: 9002, name: `Nova ${p.shortName}` },
        ],
        expiresDay: this.day + 30,
      });
    }
  }

  private unit(id: ArmyId, p: Pick<PolityInfo, "id" | "lineageId">, name: string, at: [number, number], men: number, menMax: number, morale: number, food: number, posture: ArmyInfo["posture"] = "marcha"): Unit {
    return {
      id,
      kind: "army",
      polityId: p.id,
      lineageId: p.lineageId,
      name,
      lon: at[0],
      lat: at[1],
      headingDeg: 70,
      men,
      menMax,
      morale,
      quality: 1,
      foodDays: food,
      posture,
      targetArmyId: 0,
      targetSettlementId: 0,
      flags: 0,
      zocKm: zocKm(men),
      destLon: NaN,
      destLat: NaN,
      etaDays: -1,
      routeRev: 0,
      routeKm: 0,
      speedKmDay: 0,
      battleId: 0,
      siegeId: 0,
      raisedDay: this.day - 200,
      homeSettlementId: 0,
      seen: true,
      path: [],
    };
  }

  /** A 6-day battle log: the player (attacker) wins narrowly after committing reserves. */
  private makeBattle(p: PolityInfo, e: NonNullable<FakeCrown["enemy"]>, at: [number, number]): BattleInfo {
    const days = this.act === 1 ? 1 : this.act === 2 ? 2 : 5;
    const log: BattleDay[] = [];
    let a = 9900;
    let d = 7800;
    let ma = 0.9;
    let md = 0.86;
    for (let i = 0; i < days; i++) {
      const la = Math.round(d * 0.045 * (1 + (i % 2) * 0.2));
      const ld = Math.round(a * 0.055 * (1 + ((i + 1) % 2) * 0.15));
      a -= la;
      d -= ld;
      ma = Math.max(0.2, ma - 0.06 - i * 0.01);
      md = Math.max(0.2, md - 0.09 - i * 0.025);
      log.push({ day: this.day - days + i + 1, men: [a, d], losses: [la, ld], morale: [ma, md] });
    }
    const ended = this.act === 3;
    const last = log[log.length - 1];
    return {
      id: 1,
      name: "Batalha do Vau Cinzento",
      warId: 1,
      lon: at[0],
      lat: at[1],
      radiusKm: 36,
      startDay: this.day - days + 1,
      days,
      act: this.act,
      terrain: 5 as BattleInfo["terrain"],
      river: true,
      attacker: { polityIds: [p.id], armyIds: [1], men: last.men[0], menStart: 9900, reserves: ended ? 0 : 2500, morale: last.morale[0], losses: 9900 - last.men[0], committed: ended, retreating: false, prodigy: null },
      defender: { polityIds: [e.id], armyIds: [7], men: last.men[1], menStart: 7800, reserves: ended ? 0 : 2000, morale: last.morale[1], losses: 7800 - last.men[1], committed: ended, retreating: false, prodigy: null },
      state: ended ? "ended" : "fighting",
      outcome: ended ? "attacker" : "none",
      log,
    };
  }

  private push(): void {
    const armies = this.units.map((u) => {
      const { path, ...info } = u;
      void path;
      return { ...info };
    });
    this.store.ingest({
      day: this.day,
      dynasty: this.dynasty ? { ...this.dynasty } : null,
      realm: this.realm ? { ...this.realm } : null,
      armies,
      battles: this.battle ? [{ ...this.battle, log: [...this.battle.log], attacker: { ...this.battle.attacker }, defender: { ...this.battle.defender } }] : [],
      sieges: this.stageName === "siege" && this.player && this.enemy ? [this.fakeSiege()] : [],
      wars: this.wars.map((w) => ({ ...w })),
      peaceOffers: [...this.offers],
    });
  }

  /** M2a-2 siege card fake: our host has invested the enemy capital for 40 days. */
  private fakeSiege(): SiegeInfo {
    const e = this.enemy!;
    const p = this.player!;
    return {
      id: 1,
      warId: 1,
      settlementId: 77,
      settlementName: e.short,
      lon: e.lon,
      lat: e.lat,
      stage: 3,
      besiegerPolity: p.id,
      defenderPolity: e.id,
      armyIds: [1],
      startDay: this.day - 40,
      wallHp: 26,
      wallHpMax: 60,
      garrison: 820,
      garrisonMax: 1500,
      foodDays: 38,
      state: "investing",
      progress: 0.46,
    };
  }

  /** One game day: marches advance, the battle fights a day every day. */
  private tick(day: number): void {
    if (!this.player) return;
    this.day = day;
    let changed = false;
    for (const u of this.units) {
      if (!u.path.length || u.flags & ARMY_FLAG.inBattle) continue;
      let left = u.speedKmDay || marchKmPerDay(this.hud.yearAS);
      while (left > 0 && u.path.length) {
        const [lon, lat] = u.path[0];
        const km = gcKm(u.lon, u.lat, lon, lat);
        if (km <= left) {
          u.lon = lon;
          u.lat = lat;
          u.path.shift();
          left -= km;
        } else {
          const t = left / km;
          u.headingDeg = (Math.atan2(lon - u.lon, lat - u.lat) / RAD + 360) % 360;
          u.lon += (lon - u.lon) * t;
          u.lat += (lat - u.lat) * t;
          left = 0;
        }
      }
      u.routeKm += u.speedKmDay;
      u.etaDays = Math.max(0, u.etaDays - 1);
      if (!u.path.length) {
        u.flags &= ~ARMY_FLAG.moving;
        u.etaDays = -1;
        u.destLon = u.destLat = NaN;
        u.speedKmDay = 0;
        this.bus.emit("warAlert", {
          kind: "armyArrived",
          category: "armyArrived",
          day,
          title: `A ${u.name} chegou`,
          body: "Ela aguarda as suas ordens.",
          lon: u.lon,
          lat: u.lat,
          armyId: u.id,
          battleId: 0,
          siegeId: 0,
        });
      }
      changed = true;
    }
    const b = this.battle;
    if (b && b.state === "fighting") {
      this.battleDayAcc++;
      if (this.battleDayAcc >= 1) {
        this.battleDayAcc = 0;
        this.fightDay(b, day);
        changed = true;
      }
    }
    if (changed || day % 30 === 0) this.push();
  }

  private fightDay(b: BattleInfo, day: number): void {
    const A = b.attacker;
    const D = b.defender;
    const la = Math.round(D.men * 0.05 * (D.retreating ? 0.3 : 1));
    const ld = Math.round(A.men * 0.06);
    A.men = Math.max(0, A.men - la);
    D.men = Math.max(0, D.men - ld);
    A.losses += la;
    D.losses += ld;
    A.morale = Math.max(0.05, A.morale - 0.05);
    D.morale = Math.max(0.05, D.morale - (A.committed ? 0.12 : 0.08));
    b.days++;
    b.log.push({ day, men: [A.men, D.men], losses: [la, ld], morale: [A.morale, D.morale] });
    b.act = b.days <= 1 ? 1 : b.days <= 3 ? 2 : 3;
    const breaks = (s: typeof A) => s.morale < 0.3 || s.men < 0.4 * s.menStart || s.retreating;
    if (breaks(A) || breaks(D) || b.days >= 6) {
      b.state = "ended";
      b.act = 3;
      b.outcome = A.retreating ? "defender" : breaks(D) && !breaks(A) ? "attacker" : breaks(A) && !breaks(D) ? "defender" : "draw";
      for (const u of this.units) {
        if (u.battleId === b.id) {
          u.flags &= ~ARMY_FLAG.inBattle;
          u.battleId = 0;
        }
      }
    }
  }

  // ------------------------------------------------------------------ CrownFeed

  async submit(order: Order): Promise<OrderResult> {
    const ok = (createdId?: number): OrderResult => ({ seq: 0, ok: true, createdId, beforeDay: this.day + 1 });
    const no = (reason: OrderResult["reason"]): OrderResult => ({ seq: 0, ok: false, reason, beforeDay: this.day + 1 });
    const u = "armyId" in order ? this.units.find((x) => x.id === order.armyId) : undefined;
    switch (order.kind) {
      case "nameHouse": {
        const d = this.dynasty;
        if (!d || d.status !== "choosing") return no("invalid");
        this.dynasty = { ...d, status: "ruling", houseName: d.houseCandidates[order.index] ?? d.houseCandidates[0], houseCandidates: [] };
        this.stageName = "ruling";
        break;
      }
      case "move": {
        if (!u) return no("noSuchUnit");
        if (u.flags & ARMY_FLAG.inBattle) return no("busy");
        const plan = await this.route(u.id, order.toLon, order.toLat);
        if (!plan.ok) return no("unreachable");
        u.path = plan.points.slice(1);
        u.destLon = order.toLon;
        u.destLat = order.toLat;
        u.etaDays = plan.etaDays;
        u.speedKmDay = plan.totalKm / Math.max(1, plan.etaDays);
        u.flags |= ARMY_FLAG.moving;
        u.routeRev++;
        u.routeKm = 0;
        u.posture = "marcha";
        break;
      }
      case "stop":
        if (!u) return no("noSuchUnit");
        u.path = [];
        u.flags &= ~ARMY_FLAG.moving;
        u.etaDays = -1;
        u.speedKmDay = 0;
        break;
      case "setPosture":
        if (!u) return no("noSuchUnit");
        if (order.posture !== "marcha" && order.posture !== "defender") return no("notImplemented");
        u.posture = order.posture;
        break;
      case "setDelegated":
        if (!u) return no("noSuchUnit");
        u.flags = order.delegated ? u.flags | ARMY_FLAG.delegated : u.flags & ~ARMY_FLAG.delegated;
        break;
      case "setExploring":
        if (!u) return no("noSuchUnit");
        u.flags = order.on ? u.flags | ARMY_FLAG.exploring : u.flags & ~ARMY_FLAG.exploring;
        break;
      case "disband":
        if (!u) return no("noSuchUnit");
        this.units = this.units.filter((x) => x !== u);
        if (this.realm) this.realm = { ...this.realm, armies: this.realm.armies - 1, maoDeObra: this.realm.maoDeObra + Math.round(u.men * 0.5) };
        break;
      case "merge": {
        const into = this.units.find((x) => x.id === order.intoArmyId);
        if (!u || !into) return no("noSuchUnit");
        into.men += u.men;
        into.menMax += u.menMax;
        this.units = this.units.filter((x) => x !== u);
        break;
      }
      case "raiseArmy": {
        const r = this.realm;
        const p = this.player;
        if (!r || !p) return no("noDynasty");
        if (r.armies >= r.armyLimit) return no("limit");
        if (order.men > r.maoDeObra) return no("noManpower");
        const cost = Math.ceil(order.men / 1000) * 10;
        if (cost > r.riqueza) return no("noWealth");
        const id = this.nextId++;
        const ord = ["Terceira", "Quarta", "Quinta"][Math.max(0, this.units.filter((x) => x.polityId === p.id).length - 2)] ?? "Nova";
        this.units.push(this.unit(id, p, `${ord} Hoste de ${p.shortName}`, [p.capitalLon + 0.1, p.capitalLat + 0.05], order.men, order.men, 1, 30, "defender"));
        this.realm = { ...r, armies: r.armies + 1, riqueza: r.riqueza - cost, maoDeObra: r.maoDeObra - order.men, autoridade: r.autoridade - 5 };
        this.push();
        return ok(id);
      }
      case "commitReserves": {
        const b = this.battle;
        if (!b || b.state !== "fighting") return no("ended");
        const s = b.attacker;
        s.men += s.reserves;
        s.reserves = 0;
        s.committed = true;
        s.morale = Math.min(1, s.morale + 0.1);
        break;
      }
      case "retreat": {
        const b = this.battle;
        if (!b || b.state !== "fighting") return no("ended");
        b.attacker.retreating = true;
        break;
      }
      case "answerPeace":
        this.offers = this.offers.filter((o) => o.id !== order.offerId);
        if (order.accept) this.wars = [];
        break;
      case "offerPeace":
        break;
      case "declareWar":
        if (this.realm && this.realm.autoridade < 25) return no("noAuthority");
        if (this.realm) this.realm = { ...this.realm, autoridade: this.realm.autoridade - 25 };
        break;
      case "followHeir":
        break;
      case "setFocus":
        break;
      default:
        return no("notImplemented");
    }
    this.push();
    return ok();
  }

  /** A believable preview: a gently curved path with a ford, and attrition / embark for long legs. */
  async route(armyId: ArmyId, toLon: number, toLat: number): Promise<RoutePlan> {
    const u = this.units.find((x) => x.id === armyId);
    const empty: RoutePlan = { ok: false, reason: "Sem caminho por terra", points: [], pointKm: [], segments: [], totalKm: 0, etaDays: 0, arriveDay: 0 };
    if (!u) return empty;
    const n = 14;
    const dx = toLon - u.lon;
    const dy = toLat - u.lat;
    const bend = 0.14;
    const points: [number, number][] = [];
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      const off = Math.sin(t * Math.PI) * bend;
      points.push([u.lon + dx * t - dy * off, u.lat + dy * t + dx * off]);
    }
    const pointKm = [0];
    for (let i = 1; i < points.length; i++) pointKm.push(pointKm[i - 1] + gcKm(points[i - 1][0], points[i - 1][1], points[i][0], points[i][1]));
    const total = pointKm[pointKm.length - 1];
    const seg = (a: number, b: number, kind: RouteSegment["kind"]): RouteSegment => ({ fromKm: total * a, toKm: total * b, kind });
    const segments: RouteSegment[] =
      total > 700
        ? [seg(0, 0.34, "march"), seg(0.34, 0.39, "ford"), seg(0.39, 0.6, "march"), seg(0.6, 0.72, "embark"), seg(0.72, 0.86, "march"), seg(0.86, 1, "attrition")]
        : [seg(0, 0.46, "march"), seg(0.46, 0.52, "ford"), seg(0.52, 0.82, "march"), seg(0.82, 1, "attrition")];
    const speed = marchKmPerDay(this.hud.yearAS);
    const etaDays = Math.max(1, Math.round(total / speed + 2 + (total > 700 ? 2 : 0)));
    return { ok: true, points, pointKm, segments, totalKm: total, etaDays, arriveDay: this.day + etaDays };
  }
}
