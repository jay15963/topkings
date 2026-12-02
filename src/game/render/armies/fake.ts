/**
 * Dev-only fake war feed for render-armies (docs/M2-SPEC.md §7.1 "Fakes without lead wiring"):
 * `?warfake=1` puts a small war in Anatolia (the player's hosts, one selected with a route preview
 * over the Taurus, a river ford, the coast and the sea to Cyprus; a committed march; colonists; an
 * enemy host; a battle in Cilicia), `?warfake=200` adds a crowd of ~200 AI hosts over the continents
 * (perf / Atlas). The fake keeps its own clock on uAnimTime (0.4 day/s; hosts walk their routes back and forth) and publishes a "snapshot"
 * every whole day, so the layer's clamped extrapolation and eased corrections run exactly as with the
 * worker. Never read in production. Render-side only.
 */
import type { RascunhoKind } from "../../core/names";
import type { ArmyInfo, ArmyRoute, BattleInfo, FlagSpec, RGB, RoutePlan, RouteSegment, RouteSegmentKind, SiegeInfo } from "../../sim/types";

let cached: number | null | undefined;
/** null = off; 0 = scenario only; N = scenario + a crowd of N hosts. */
export function warFakeMode(): number | null {
  if (cached !== undefined) return cached;
  cached = null;
  if (typeof window !== "undefined" && process.env.NODE_ENV !== "production") {
    const v = new URLSearchParams(window.location.search).get("warfake");
    if (v) cached = Number(v) > 1 ? Math.min(240, Math.floor(Number(v))) : 0;
  }
  return cached;
}

export interface FakePolity {
  color: RGB;
  flag: FlagSpec;
  /** SETTLEMENT_STYLES index. */
  style: number;
}

/** A hero riding with an army (name plate over the hero standard). */
export interface HeroTag {
  name: string;
  epithet: string;
}

/** M2b fake: the player's first host carries a hero; a tamed wolf pack and a tamed Colosso walk the plateau. */
const FAKE_HEROES = new Map<number, HeroTag>([
  [1, { name: "Ithra Venn", epithet: "a Lança do Vau" }],
  [12, { name: "Corun Taal", epithet: "o Domador" }],
]);
const FAKE_TAMED = new Map<number, RascunhoKind>([
  [12, "lobos"],
  [13, "colosso"],
]);

export interface FakeFrame {
  version: number;
  day: number;
  clockDay: number;
  armies: ArmyInfo[];
  /** Route deltas for this version (all of them on the first frame). */
  routes: ArmyRoute[];
  battles: BattleInfo[];
  sieges: SiegeInfo[];
  playerPolity: number;
  selectedArmy: number;
  preview: RoutePlan | null;
  heroes: ReadonlyMap<number, HeroTag>;
  tamed: ReadonlyMap<number, RascunhoKind>;
}

const PLAYER = 9001;
const ENEMY = 9002;

export const FAKE_POLITIES = new Map<number, FakePolity>([
  [PLAYER, { color: [184, 52, 44], style: 3, flag: { division: "perPale", tinctures: [0, 2], charge: { glyph: "sol", tincture: 1, position: "center", count: 1 }, totemic: false } }],
  [ENEMY, { color: [52, 86, 172], style: 1, flag: { division: "chief", tinctures: [3, 1], charge: { glyph: "lobo", tincture: 1, position: "center", count: 1 }, totemic: false } }],
  [9003, { color: [44, 134, 94], style: 4, flag: { division: "plain", tinctures: [4, 0], charge: { glyph: "cervo", tincture: 0, position: "center", count: 1 }, totemic: true } }],
  [9004, { color: [204, 150, 60], style: 0, flag: { division: "perBend", tinctures: [9, 7], charge: { glyph: "torre", tincture: 1, position: "center", count: 1 }, totemic: false } }],
  [9005, { color: [120, 52, 128], style: 2, flag: { division: "wavy", tinctures: [5, 1], charge: { glyph: "peixe", tincture: 0, position: "center", count: 1 }, totemic: false } }],
  [9006, { color: [214, 196, 120], style: 5, flag: { division: "quarterly", tinctures: [8, 0], charge: null, totemic: false } }],
]);

function hav(a: [number, number], b: [number, number]): number {
  const R = 6371;
  const d2r = Math.PI / 180;
  const dLat = (b[1] - a[1]) * d2r;
  const dLon = (b[0] - a[0]) * d2r;
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * d2r) * Math.cos(b[1] * d2r) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
}

/** A plan through points; `kinds[i]` = kind of leg i (default march). */
function plan(points: [number, number][], kmPerDay: number, startDay: number, kinds: RouteSegmentKind[] = []): RoutePlan {
  const pointKm = [0];
  for (let i = 1; i < points.length; i++) pointKm.push(pointKm[i - 1] + hav(points[i - 1], points[i]));
  const segments: RouteSegment[] = [];
  for (let i = 0; i < points.length - 1; i++) {
    const kind = kinds[i] ?? "march";
    const last = segments[segments.length - 1];
    if (last && last.kind === kind) last.toKm = pointKm[i + 1];
    else segments.push({ fromKm: pointKm[i], toKm: pointKm[i + 1], kind });
  }
  const totalKm = pointKm[pointKm.length - 1];
  const etaDays = Math.ceil(totalKm / kmPerDay) + segments.filter((s) => s.kind === "embark").length * 2;
  return { ok: true, points, pointKm, segments, totalKm, etaDays, arriveDay: startDay + etaDays };
}

interface Mover {
  info: ArmyInfo;
  route: RoutePlan | null;
  startDay: number;
  rev: number;
}

function army(id: number, polityId: number, name: string, men: number, lon: number, lat: number, extra: Partial<ArmyInfo> = {}): ArmyInfo {
  return {
    id,
    kind: "army",
    polityId,
    lineageId: polityId,
    name,
    lon,
    lat,
    headingDeg: 0,
    men,
    menMax: men,
    morale: 0.9,
    quality: 1,
    foodDays: 24,
    posture: "marcha",
    targetArmyId: 0,
    targetSettlementId: 0,
    flags: 0,
    zocKm: Math.min(60, 20 + 5 * (men / 10000)),
    destLon: NaN,
    destLat: NaN,
    etaDays: -1,
    routeRev: 0,
    routeKm: 0,
    speedKmDay: 0,
    battleId: 0,
    siegeId: 0,
    raisedDay: 0,
    homeSettlementId: 0,
    seen: true,
    ...extra,
  };
}

/** Land boxes [lonMin, lonMax, latMin, latMax] for the crowd. */
const BOXES: [number, number, number, number][] = [
  [-8, 30, 38, 58],
  [30, 60, 30, 52],
  [60, 120, 25, 50],
  [-10, 40, -30, 15],
  [-120, -75, 30, 50],
  [-70, -40, -30, 0],
  [70, 90, 10, 28],
  [100, 125, 22, 40],
];

export class WarFake {
  private movers: Mover[] = [];
  private battle: BattleInfo;
  private siege: SiegeInfo;
  private preview: RoutePlan;
  private lastDay = -1;
  private version = 0;
  private sentRoutes = false;
  private seed = 12345;
  private list: ArmyInfo[] = [];

  constructor(crowd: number, isLand: (lon: number, lat: number) => boolean) {
    const d0 = 100;
    // the player's marching host (committed route over the Anatolian plateau to Cilicia)
    const r1 = plan(
      [
        [32.2, 39.75],
        [33.1, 39.3],
        [34.0, 38.75],
        [34.8, 38.1],
        [35.4, 37.55],
        [35.9, 37.2],
      ],
      19,
      d0,
    );
    this.movers.push({ info: army(1, PLAYER, "Hoste de Toruma", 12400, 32.2, 39.75, { posture: "marcha", homeSettlementId: 0 }), route: r1, startDay: d0 - 3, rev: 1 });
    // the selected host, holding near Ankara: the preview starts from it
    this.movers.push({ info: army(2, PLAYER, "Segunda Hoste de Toruma", 4200, 33.35, 39.95, { posture: "defender", headingDeg: 150 }), route: null, startDay: d0, rev: 0 });
    // colonists heading west
    const r3 = plan(
      [
        [31.6, 39.5],
        [31.0, 39.1],
        [30.4, 38.7],
        [29.8, 38.5],
      ],
      14,
      d0,
    );
    this.movers.push({ info: army(3, PLAYER, "Colonos de Toruma", 1000, 31.6, 39.5, { kind: "colonists" }), route: r3, startDay: d0, rev: 1 });
    // an enemy host coming down from the east
    const r4 = plan(
      [
        [39.6, 38.6],
        [38.8, 38.2],
        [37.9, 37.85],
        [37.2, 37.5],
      ],
      17,
      d0,
    );
    this.movers.push({ info: army(4, ENEMY, "Hoste de Vessa", 8600, 39.6, 38.6), route: r4, startDay: d0 - 2, rev: 1 });
    // the battle in Cilicia
    const bLon = 35.05;
    const bLat = 36.98;
    this.movers.push({ info: army(5, PLAYER, "Terceira Hoste de Toruma", 6100, bLon - 0.08, bLat + 0.03, { battleId: 1, flags: 2 }), route: null, startDay: d0, rev: 0 });
    this.movers.push({ info: army(6, ENEMY, "Segunda Hoste de Vessa", 9300, bLon + 0.08, bLat - 0.02, { battleId: 1, flags: 2 }), route: null, startDay: d0, rev: 0 });
    // a totemic people and two others standing around
    this.movers.push({ info: army(7, 9003, "Hoste de Karum", 2800, 38.4, 39.4, { posture: "defender", headingDeg: 240 }), route: null, startDay: d0, rev: 0 });
    const r8 = plan(
      [
        [30.8, 37.4],
        [30.0, 37.6],
        [29.2, 37.9],
      ],
      16,
      d0,
    );
    this.movers.push({ info: army(8, 9004, "Hoste de Ilhar", 15800, 30.8, 37.4), route: r8, startDay: d0, rev: 1 });
    // a routed enemy host running home east of the battle (dipped standard, dust, retreat trail)
    const r9 = plan(
      [
        [35.3, 37.05],
        [35.7, 37.25],
        [36.1, 37.3],
        [36.6, 37.5],
      ],
      9,
      d0,
    );
    this.movers.push({ info: army(9, ENEMY, "Terceira Hoste de Vessa", 1710, 35.3, 37.05, { flags: 16 }), route: r9, startDay: d0, rev: 1 });
    // an embarked host sailing from the Cilician coast toward Cyprus (boat, foam wake)
    const r10 = plan(
      [
        [35.45, 36.55],
        [35.05, 36.15],
        [34.72, 35.86],
      ],
      30,
      d0,
      ["sea", "sea"],
    );
    this.movers.push({ info: army(10, PLAYER, "Quarta Hoste de Toruma", 3300, 35.45, 36.55, { flags: 8 }), route: r10, startDay: d0, rev: 1 });
    // a siege of a town on the plateau (tent ring, campfires at night, a Tremor a few days in)
    this.movers.push({ info: army(11, PLAYER, "Quinta Hoste de Toruma", 7200, 32.62, 38.0, { flags: 4, siegeId: 1, headingDeg: 200 }), route: null, startDay: d0, rev: 0 });
    this.siege = {
      id: 1,
      warId: 1,
      settlementId: 0,
      settlementName: "Ikona",
      lon: 32.49,
      lat: 37.87,
      stage: 3,
      besiegerPolity: PLAYER,
      defenderPolity: ENEMY,
      armyIds: [11],
      startDay: d0,
      wallHp: 100,
      wallHpMax: 100,
      garrison: 900,
      garrisonMax: 1200,
      foodDays: 40,
      state: "starving",
      progress: 0,
      prodigy: null,
    };
    this.battle = {
      id: 1,
      name: "Batalha do Vau Cinzento",
      warId: 1,
      lon: bLon,
      lat: bLat,
      radiusKm: 16,
      startDay: d0,
      days: 1,
      act: 1,
      terrain: 2,
      river: true,
      attacker: { polityIds: [PLAYER], armyIds: [5], men: 4900, menStart: 4900, reserves: 1200, morale: 0.9, losses: 0, committed: false, retreating: false, prodigy: "tormenta" },
      defender: { polityIds: [ENEMY], armyIds: [6], men: 7400, menStart: 7400, reserves: 1900, morale: 0.9, losses: 0, committed: false, retreating: false, prodigy: null },
      state: "fighting",
      outcome: "none",
      log: [],
    };
    // the preview from host 2: plateau → Taurus (attrition) → a ford → the Cilician coast (embark) → sea → Cyprus (enemy ZOC)
    this.preview = plan(
      [
        [33.35, 39.95],
        [33.7, 39.2],
        [34.1, 38.45],
        [34.55, 37.75],
        [34.95, 37.25],
        [35.3, 36.98],
        [35.62, 36.78],
        [35.15, 36.25],
        [34.45, 35.7],
        [33.95, 35.32],
        [33.42, 35.16],
      ],
      18,
      d0,
      ["march", "attrition", "attrition", "march", "ford", "march", "embark", "sea", "sea", "enemyZoc"],
    );
    // M2b: a tamed Lobos-Tormenta pack (with its tamer) loping west, and a tamed Colosso standing guard
    const r12 = plan(
      [
        [33.9, 39.6],
        [33.5, 39.45],
        [33.1, 39.35],
      ],
      22,
      d0,
    );
    this.movers.push({ info: army(12, PLAYER, "Lobos-Tormenta de Toruma", 600, 33.9, 39.6), route: r12, startDay: d0, rev: 1 });
    this.movers.push({ info: army(13, PLAYER, "Colosso de Toruma", 400, 33.6, 39.95, { posture: "defender", headingDeg: 200 }), route: null, startDay: d0, rev: 0 });
    // the crowd
    let id = 100;
    for (let i = 0; i < crowd; i++) {
      const box = BOXES[i % BOXES.length];
      let pt: [number, number] | null = null;
      for (let k = 0; k < 30 && !pt; k++) {
        const lon = box[0] + this.rand() * (box[1] - box[0]);
        const lat = box[2] + this.rand() * (box[3] - box[2]);
        if (isLand(lon, lat)) pt = [lon, lat];
      }
      if (!pt) continue;
      const pol = 9003 + (i % 4);
      const men = Math.round(800 + this.rand() ** 2 * 30000);
      const pts: [number, number][] = [pt];
      for (let k = 0; k < 4; k++) {
        const prev = pts[pts.length - 1];
        const nxt: [number, number] = [prev[0] + (this.rand() - 0.5) * 2.4, prev[1] + (this.rand() - 0.5) * 1.6];
        if (isLand(nxt[0], nxt[1])) pts.push(nxt);
      }
      const moving = pts.length > 1 && this.rand() < 0.7;
      this.movers.push({
        info: army(id++, pol, `Hoste ${i}`, men, pt[0], pt[1], { posture: moving ? "marcha" : "defender", headingDeg: this.rand() * 360 }),
        route: moving ? plan(pts, 14 + this.rand() * 10, d0) : null,
        startDay: d0 - Math.floor(this.rand() * 10),
        rev: moving ? 1 : 0,
      });
    }
    this.list = this.movers.map((m) => m.info);
  }

  private rand(): number {
    this.seed = (this.seed * 1664525 + 1013904223) >>> 0;
    return this.seed / 4294967296;
  }

  /** The fake world at a given animation time (s). */
  frame(animTime: number, selected: number, preview: RoutePlan | null): FakeFrame {
    const clockDay = 100 + animTime * 0.4;
    const day = Math.floor(clockDay);
    const routes: ArmyRoute[] = [];
    if (day !== this.lastDay) {
      this.lastDay = day;
      this.version++;
      for (const m of this.movers) {
        const a = m.info;
        if (!m.route) continue;
        let speed = m.route.totalKm / Math.max(1, m.route.etaDays);
        // at the end of the route: turn around (a new route rev, the reversed plan), never a jump
        if ((day - m.startDay) * speed > m.route.totalKm + speed * 2) {
          const r = m.route;
          const pts = r.points.slice().reverse();
          const total = r.totalKm;
          m.route = {
            ...r,
            points: pts,
            pointKm: r.pointKm.map((k) => total - k).reverse(),
            segments: r.segments.map((sg) => ({ fromKm: total - sg.toKm, toKm: total - sg.fromKm, kind: sg.kind })).reverse(),
          };
          m.rev++;
          m.startDay = day;
          routes.push({ armyId: a.id, rev: m.rev, plan: m.route });
          speed = m.route.totalKm / Math.max(1, m.route.etaDays);
        }
        const km = Math.min(m.route.totalKm, (day - m.startDay) * speed);
        a.routeKm = Math.max(0, km);
        a.routeRev = m.rev;
        const moving = a.routeKm < m.route.totalKm - 1e-6;
        a.flags = moving ? a.flags | 1 : a.flags & ~1;
        a.speedKmDay = moving ? speed : 0;
        const last = m.route.points[m.route.points.length - 1];
        a.destLon = last[0];
        a.destLat = last[1];
        a.etaDays = moving ? Math.ceil((m.route.totalKm - a.routeKm) / speed) : -1;
        // sim position on the straight legs
        const pk = m.route.pointKm;
        let i = 0;
        while (i < pk.length - 2 && pk[i + 1] <= a.routeKm) i++;
        const t = Math.min(1, (a.routeKm - pk[i]) / Math.max(1e-6, pk[i + 1] - pk[i]));
        const p0 = m.route.points[i];
        const p1 = m.route.points[Math.min(pk.length - 1, i + 1)];
        a.lon = p0[0] + (p1[0] - p0[0]) * t;
        a.lat = p0[1] + (p1[1] - p0[1]) * t;
        a.headingDeg = (Math.atan2(p1[0] - p0[0], p1[1] - p0[1]) * 180) / Math.PI;
      }
      // the battle: a new day every 3 fake days, 6 days then a fresh one
      const bd = Math.floor((day - 100) / 3);
      const cycle = bd % 8;
      const b = this.battle;
      if (cycle < 6) {
        b.state = "fighting";
        b.outcome = "none";
        b.days = cycle + 1;
        b.act = b.days <= 1 ? 1 : b.days <= 3 ? 2 : 3;
        b.id = 1 + Math.floor(bd / 8);
        for (const m of this.movers) if (m.info.id === 5 || m.info.id === 6) {
          m.info.battleId = b.id;
          m.info.flags |= 2;
        }
      } else if (cycle === 6) {
        b.state = "ended";
        b.outcome = "attacker";
        for (const m of this.movers) if (m.info.id === 5 || m.info.id === 6) {
          m.info.battleId = 0;
          m.info.flags &= ~2;
        }
      }
      this.siege.progress = ((day - 100) % 60) / 60;
      // a Tremor every 8 fake days (20 s), held 4 days
      this.siege.prodigy = (day - 100) % 8 < 4 ? "tremor" : null;
      this.siege.wallHp = this.siege.prodigy ? 0 : 100;
      b.attacker.armyIds = [5];
      b.defender.armyIds = [6];
      if (!this.sentRoutes) {
        this.sentRoutes = true;
        for (const m of this.movers) if (m.route) routes.push({ armyId: m.info.id, rev: m.rev, plan: m.route });
      }
    }
    const fighting = this.battle.state === "fighting" || (this.battle.state === "ended" && Math.floor((day - 100) / 3) % 8 === 6);
    return {
      version: this.version,
      day,
      clockDay,
      armies: this.list,
      routes,
      battles: fighting ? [this.battle] : [],
      sieges: [this.siege],
      playerPolity: PLAYER,
      selectedArmy: selected || 2,
      preview: preview ?? ((selected || 2) === 2 ? this.preview : null),
      heroes: FAKE_HEROES,
      tamed: FAKE_TAMED,
    };
  }
}
