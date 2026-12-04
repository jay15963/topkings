/**
 * M5 Passada B "Interface naval" (ui-navy): tolerant reader of the naval snapshot parts written by
 * navy-core / navy-path / econ-navy (docs/M5-SPEC.md "Passada B"), the ship catalog as the UI shows it
 * (sim defs when present, approved GDD §6c numbers otherwise), the selected fleet, and the loose naval
 * orders (`buildUnit` with a sea kind, `moveFleet`, `embark`, `disembark`, `fleetStock`,
 * `disbandUnit`). The sim validates every order; the UI never decides outcomes.
 */
import { useSyncExternalStore } from "react";
import type { Bus } from "@/game/core/bus";
import type { ArmyInfo, Order, PolityId, SimSnapshot } from "@/game/sim/types";
import { IDEAS } from "@/game/sim/ideas/catalog";
import { GOOD } from "@/game/sim/economy/types";
import { unitDef } from "@/game/sim/war/units";
import { SHIP_DEFS, SHIP_IDEA, type ShipKind as SimShipKind } from "@/game/sim/war/naval";

type Loose = Record<string, unknown>;
const obj = (v: unknown): Loose | null => (v && typeof v === "object" ? (v as Loose) : null);
const num = (v: unknown, d = 0): number => (typeof v === "number" && Number.isFinite(v) ? v : d);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

export type Tier = "red" | "yellow" | "green";
export type ShipKind = SimShipKind;
export const SHIP_KINDS: readonly ShipKind[] = ["barcoRemo", "barcaCarga", "gale", "galeGrande", "nauVela"];

/** How a ship is shown and what it needs (sim numbers override the fallbacks). */
export interface ShipCost {
  kind: ShipKind;
  label: string;
  blurb: string;
  riqueza: number;
  mao: number;
  /** Goods taken from the city's celeiro when the build starts. */
  goods: { good: number; qty: number }[];
  days: number;
  hull: number;
  combat: number;
  /** Men it carries. */
  transport: number;
  /** Units of goods it holds. */
  stock: number;
  /** Wood (and pitch) per month, paid by the owner × naval budget. */
  upkeepGoods: { good: number; qty: number }[];
  upkeepRiqueza: number;
  /** Ideas (catalog keys) it needs; all must be known. */
  ideas: string[];
  needsShipyard: boolean;
  /** Barco a Remo may be built in a river town with a way out to the sea. */
  riverOk: boolean;
  /** Attrition at open sea relative to a galley (Nau: less). */
  openSeaWear: number;
}

const W = GOOD.madeira;
const P = GOOD.piche;
const FALLBACK: Record<ShipKind, Omit<ShipCost, "kind">> = {
  barcoRemo: { label: "Barco a Remo", blurb: "Casco escavado e remos: explora a costa e sobe rios. Só pela costa: não entra em mar aberto. Leva pouca gente.", riqueza: 25, mao: 40, goods: [{ good: W, qty: 15 }], days: 20, hull: 40, combat: 0.4, transport: 150, stock: 15, upkeepGoods: [{ good: W, qty: 0.4 }], upkeepRiqueza: 0.5, ideas: ["barcoRemo"], needsShipyard: false, riverOk: true, openSeaWear: 1.6 },
  barcaCarga: { label: "Barca de Carga", blurb: "Bojuda e lenta: muito transporte e muito estoque, quase nada de luta.", riqueza: 45, mao: 60, goods: [{ good: W, qty: 35 }], days: 30, hull: 70, combat: 0.3, transport: 500, stock: 120, upkeepGoods: [{ good: W, qty: 0.8 }], upkeepRiqueza: 1, ideas: ["barcoRemo"], needsShipyard: false, riverOk: false, openSeaWear: 1.3 },
  gale: { label: "Galé", blurb: "Fileiras de remos e um esporão: o navio de guerra da costa.", riqueza: 90, mao: 160, goods: [{ good: W, qty: 60 }, { good: P, qty: 10 }], days: 45, hull: 110, combat: 1, transport: 250, stock: 30, upkeepGoods: [{ good: W, qty: 1.5 }, { good: P, qty: 0.3 }], upkeepRiqueza: 2, ideas: ["gale"], needsShipyard: true, riverOk: false, openSeaWear: 1 },
  galeGrande: { label: "Galé Grande", blurb: "Dois andares de remos e casco reforçado com ferro: guerra pesada.", riqueza: 150, mao: 260, goods: [{ good: W, qty: 100 }, { good: P, qty: 20 }, { good: GOOD.ferro, qty: 10 }], days: 70, hull: 190, combat: 1.7, transport: 400, stock: 50, upkeepGoods: [{ good: W, qty: 2.5 }, { good: P, qty: 0.5 }], upkeepRiqueza: 3.5, ideas: ["gale", "ferro"], needsShipyard: true, riverOk: false, openSeaWear: 1 },
  nauVela: { label: "Nau Mercante à Vela", blurb: "Velas grandes e porão fundo: viagens longas, desgasta menos em alto mar.", riqueza: 130, mao: 120, goods: [{ good: W, qty: 90 }, { good: P, qty: 15 }, { good: GOOD.linho, qty: 10 }], days: 60, hull: 150, combat: 0.6, transport: 600, stock: 200, upkeepGoods: [{ good: W, qty: 2 }, { good: P, qty: 0.4 }], upkeepRiqueza: 2.5, ideas: ["vela"], needsShipyard: true, riverOk: false, openSeaWear: 0.5 },
};

function goodsList(v: unknown): { good: number; qty: number }[] | null {
  if (Array.isArray(v)) {
    const out = v.map((x) => obj(x)).filter((x): x is Loose => !!x).map((x) => ({ good: num(x.good, -1), qty: num(x.qty ?? x.amount) }));
    return out.filter((g) => g.good >= 0);
  }
  const o = obj(v);
  if (o) {
    const out: { good: number; qty: number }[] = [];
    for (const [k, q] of Object.entries(o)) {
      const g = Number.isFinite(Number(k)) ? Number(k) : ((GOOD as Record<string, number>)[k] ?? -1);
      if (g >= 0 && typeof q === "number") out.push({ good: g, qty: q });
    }
    return out;
  }
  return null;
}

/** Ship catalog: navy-core's SHIP_DEFS (war/naval.ts) for every number; GDD fallback only for missing kinds. */
export function shipCatalog(): ShipCost[] {
  return SHIP_KINDS.map((kind) => {
    const f = FALLBACK[kind];
    const d = SHIP_DEFS[kind];
    if (!d) return { kind, ...f };
    return {
      kind,
      label: d.label,
      blurb: d.blurb,
      riqueza: d.riqueza,
      mao: d.mao,
      goods: [{ good: W, qty: d.madeira }],
      days: d.days,
      hull: d.hull,
      combat: d.combat,
      transport: d.transport,
      stock: d.stock,
      upkeepGoods: [{ good: W, qty: d.woodMonth }],
      upkeepRiqueza: d.riquezaMonth,
      ideas: [SHIP_IDEA[kind] ?? f.ideas[0]],
      needsShipyard: d.shipyard,
      riverOk: d.river,
      openSeaWear: d.wearOpen / Math.max(1e-6, SHIP_DEFS.gale.wearOpen),
    };
  });
}

export function ideaIndex(key: string): number {
  return IDEAS.find((i) => i.key === key)?.index ?? -1;
}
export function ideaName(key: string): string {
  return IDEAS.find((i) => i.key === key)?.name ?? key;
}

// ------------------------------------------------------------------ fleets

export interface ShipView {
  id: number;
  kind: string;
  label: string;
  hull: number;
  hullMax: number;
}

export interface FleetView {
  id: number;
  name: string;
  polityId: PolityId;
  lon: number;
  lat: number;
  ships: ShipView[];
  hull: number;
  hullMax: number;
  attrition: { tier: Tier; reasons: string[] };
  supplyTier: Tier;
  /** Goods in the hold. */
  stock: { good: number; qty: number }[];
  stockCap: number;
  transportCap: number;
  /** Men aboard and the embarked hosts. */
  aboard: number;
  armyIds: number[];
  /** Port settlement where it is moored (0 = at sea). */
  portId: number;
  /** In a friendly port (own, allied or portShare): stock can move, hull is repaired in green. */
  inPort: boolean;
  /** Embarked hosts (name, men, units). */
  cargo: { name: string; men: number; units: number }[];
  moving: boolean;
  openSea: boolean;
  etaDays: number;
}

const tierOf = (v: unknown, d: Tier = "green"): Tier => (v === "red" || v === "yellow" || v === "green" ? v : d);
const SHIP_LABEL = (k: string) => (FALLBACK as Record<string, { label: string }>)[k]?.label ?? unitDef(k)?.label ?? "Navio";

function readFleet(x: Loose): FleetView {
  const shipsRaw = arr(x.ships ?? x.units);
  const ships: ShipView[] = shipsRaw
    .map((s) => obj(s))
    .filter((s): s is Loose => !!s)
    .map((s) => {
      const kind = String(s.kind ?? "");
      const hullMax = num(s.hullMax ?? s.maxHull, FALLBACK[kind as ShipKind]?.hull ?? 100);
      return { id: num(s.id), kind, label: typeof s.label === "string" ? s.label : SHIP_LABEL(kind), hull: num(s.hull, hullMax), hullMax };
    });
  const hull = num(x.hull, ships.reduce((a, s) => a + s.hull, 0));
  const hullMax = Math.max(1, num(x.hullMax ?? x.maxHull, ships.reduce((a, s) => a + s.hullMax, 0)));
  const at = obj(x.attrition);
  const cat = shipCatalog();
  const capOf = (k: "transport" | "stock") => ships.reduce((a, s) => a + (cat.find((c) => c.kind === s.kind)?.[k] ?? 0), 0);
  return {
    id: num(x.id),
    name: typeof x.name === "string" ? x.name : `Frota ${num(x.id)}`,
    polityId: num(x.polityId ?? x.owner ?? x.polity),
    lon: num(x.lon),
    lat: num(x.lat),
    ships,
    hull,
    hullMax,
    attrition: { tier: tierOf(at?.tier ?? x.attritionTier), reasons: arr(at?.reasons).map(String) },
    supplyTier: tierOf(x.supplyTier, "green"),
    stock: goodsList(x.stock) ?? [],
    stockCap: num(x.stockCap ?? x.stockMax ?? x.hold, capOf("stock")),
    transportCap: num(x.transportCap ?? x.transport ?? x.capacity, capOf("transport")),
    aboard: num(x.aboard ?? x.carried ?? x.men),
    armyIds: arr(x.armyIds ?? x.embarked ?? x.cargoArmies).map((v) => num(v)).filter(Boolean),
    portId: num(x.portId ?? x.dockedAt ?? x.settlementId),
    inPort: x.inPort === true || num(x.portId ?? x.dockedAt) > 0,
    cargo: arr(x.cargo).map((c) => obj(c)).filter((c): c is Loose => !!c).map((c) => ({ name: String(c.name ?? "Hoste"), men: num(c.men), units: num(c.units) })),
    moving: x.moving === true || (typeof x.flags === "number" && (x.flags & 1) !== 0) || num(x.etaDays, -1) > 0,
    openSea: x.openSea === true || x.zone === "open" || x.coastal === false,
    etaDays: num(x.etaDays, -1),
  };
}

/** Fleets in the snapshot: `fleets[]`, `navy.fleets[]`, or ArmyInfo entries whose units are all at sea. */
function readFleets(s: Loose): FleetView[] | null {
  const raw = Array.isArray(s.fleets) ? s.fleets : Array.isArray(obj(s.navy)?.fleets) ? (obj(s.navy)!.fleets as unknown[]) : null;
  if (raw) return raw.map((x) => obj(x)).filter((x): x is Loose => !!x).map(readFleet);
  const seaArmies = arr(s.armies).map((x) => obj(x)).filter((x): x is Loose => !!x && arr(x.units).length > 0 && arr(x.units).every((u) => obj(u)?.domain === "sea"));
  return seaArmies.length ? seaArmies.map(readFleet) : null;
}

/** Ports and shipyards (econ-navy / navy-path): `ports[]` or per-city flags in the economy snapshot. */
function readPorts(s: Loose): Map<number, { port: boolean; river: boolean; shipyard: boolean }> | null {
  const out = new Map<number, { port: boolean; river: boolean; shipyard: boolean }>();
  for (const p of arr(s.ports)) {
    const o = obj(p);
    if (o) out.set(num(o.settlementId ?? o.id), { port: o.port !== false, river: o.river === true, shipyard: o.shipyard === true || o.estaleiro === true });
  }
  for (const c of arr(obj(s.economy)?.cities)) {
    const o = obj(c);
    if (!o || (o.port === undefined && o.coastal === undefined && o.shipyard === undefined && o.seaAccess === undefined)) continue;
    const sid = num(o.settlementId);
    const prev = out.get(sid);
    out.set(sid, {
      port: o.port === true || o.coastal === true || o.seaAccess === true || !!prev?.port,
      river: o.river === true || o.seaAccess === "river" || !!prev?.river,
      shipyard: o.shipyard === true || o.estaleiro === true || !!prev?.shipyard,
    });
  }
  return out.size ? out : null;
}

export class NavyStore {
  fleets: FleetView[] = [];
  /** Whether the sim sends fleets at all (UI shows naval bits only then, or with ?navyfake). */
  live = false;
  ports: Map<number, { port: boolean; river: boolean; shipyard: boolean }> | null = null;
  player: PolityId = 0;
  knownIdeas: Set<number> | null = null;
  selected = 0;
  /** Ship builds of the player by town (SimSnapshot.shipBuilds). */
  builds = new Map<number, { kind: string; progress: number; days: number }[]>();
  /** Map pick mode for the selected fleet: move / disembark (next map tap is the target). */
  pick: "" | "move" | "disembark" = "";
  /**
   * Like a host (user request 2026-12-04): with a fleet selected, a tap on the map stakes the
   * destination (dashed line); a second tap on the stake confirms it.
   */
  target: { lon: number; lat: number; kind: "move" | "disembark" } | null = null;
  /** A closed-sea rejection is being shown on the fleet card (cleared after ~4 s). */
  closedSea = false;
  /** The last order was refused because a Barco a Remo holds the fleet to the coast (cursor note + card warning). */
  openSeaBlock = false;
  private version = 0;
  private fns = new Set<() => void>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private off: () => void;
  readonly fake: boolean;

  constructor(readonly bus: Bus) {
    this.off = bus.on("simSnapshot", (s) => this.ingest(s));
    this.fake = typeof window !== "undefined" && new URLSearchParams(window.location.search).has("navyfake");
  }

  private ingest(snap: SimSnapshot): void {
    const s = snap as unknown as Loose;
    const dy = obj(s.dynasty);
    if (dy) this.player = dy.status === "ruling" ? num(dy.polityId) : 0;
    const f = readFleets(s);
    if (f && (f.length || !this.fake)) {
      this.fleets = f;
      this.live = true;
    } else if (this.fake && this.player) this.fleets = this.fakeFleets(s);
    if (Array.isArray(s.shipBuilds)) {
      this.builds.clear();
      const day = num(s.day);
      for (const b of s.shipBuilds) {
        const o = obj(b);
        if (!o) continue;
        const sid = num(o.settlementId);
        const start = num(o.startDay);
        const done = num(o.doneDay);
        const list = this.builds.get(sid) ?? [];
        list.push({ kind: String(o.kind), progress: Math.max(0, Math.min(1, (day - start) / Math.max(1, done - start))), days: Math.max(0, Math.ceil(done - day)) });
        this.builds.set(sid, list);
      }
    }
    const p = readPorts(s);
    if (p) this.ports = p;
    const r = obj(s.research) ?? obj(obj(s.ideas)?.research);
    if (r && Array.isArray(r.known)) this.knownIdeas = new Set(r.known as number[]);
    if (this.selected && !this.fleets.some((x) => x.id === this.selected)) {
      this.selected = 0;
      this.pick = "";
      this.target = null;
    }
    this.schedule();
  }

  private fakeFleets(s: Loose): FleetView[] {
    const mine = arr(s.armies).map((x) => obj(x) as unknown as ArmyInfo).find((a) => a && a.polityId === this.player);
    const lon = (mine?.lon ?? 20) + 0.6;
    const lat = (mine?.lat ?? 38) - 0.4;
    return [
      readFleet({ id: 9001, name: "Frota do Golfo", polityId: this.player, lon, lat, ships: [{ id: 1, kind: "gale", hull: 80 }, { id: 2, kind: "barcaCarga", hull: 70 }, { id: 3, kind: "barcoRemo", hull: 18 }], attrition: { tier: "yellow", reasons: ["openSea"] }, supplyTier: "yellow", stock: { [GOOD.grao]: 40, [GOOD.madeira]: 12 }, aboard: 0, portId: 0 }),
      readFleet({ id: 9002, name: "Esquadra Costeira", polityId: this.player, lon: lon + 1, lat, ships: [{ id: 4, kind: "barcoRemo", hull: 40 }], attrition: { tier: "red", reasons: ["farFromPort"] }, supplyTier: "red", stock: {}, portId: 0 }),
    ];
  }

  mine(): FleetView[] {
    return this.fleets.filter((f) => f.polityId === this.player);
  }
  fleet(id: number): FleetView | undefined {
    return this.fleets.find((f) => f.id === id);
  }
  portOf(sid: number): { port: boolean; river: boolean; shipyard: boolean } | null {
    return this.ports?.get(sid) ?? null;
  }
  ideaKnown(key: string): boolean | null {
    const i = ideaIndex(key);
    if (i < 0) return true;
    return this.knownIdeas ? this.knownIdeas.has(i) : null;
  }

  select(id: number): void {
    if (id === this.selected) return;
    this.selected = id;
    this.pick = "";
    this.target = null;
    this.bus.emit("sfx", { name: id ? "armySelect" : "close" });
    this.bump();
  }
  setPick(p: NavyStore["pick"]): void {
    this.pick = p;
    this.target = null;
    this.bus.emit("sfx", { name: "tick" });
    this.bump();
  }

  /** Loose naval order (shapes in docs/M5-SPEC.md Passada B; the sim validates). */
  static order(o: Record<string, unknown>): Order {
    return o as unknown as Order;
  }

  private schedule(): void {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.bump();
    }, 250);
  }
  bump(): void {
    this.version++;
    for (const f of this.fns) f();
  }
  subscribe = (fn: () => void): (() => void) => {
    this.fns.add(fn);
    return () => this.fns.delete(fn);
  };
  getVersion = (): number => this.version;
  dispose(): void {
    this.off();
  }
}

const stores = new WeakMap<Bus, NavyStore>();
export function attachNavy(bus: Bus): NavyStore {
  let s = stores.get(bus);
  if (!s) {
    s = new NavyStore(bus);
    stores.set(bus, s);
  }
  return s;
}
export function useNavy(store: NavyStore): number {
  return useSyncExternalStore(store.subscribe, store.getVersion, store.getVersion);
}

// ------------------------------------------------------------------ embark preview

/** Distance on the sphere, km. */
export function km(lon1: number, lat1: number, lon2: number, lat2: number): number {
  const r = Math.PI / 180;
  const dLat = (lat2 - lat1) * r;
  const dLon = (lon2 - lon1) * r;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(dLon / 2) ** 2;
  return 12742 * Math.asin(Math.min(1, Math.sqrt(a)));
}

export const EMBARK_KM = 30;
export const FLEET_SUPPLY_KM = 40;

/** How many of the host's men go aboard (whole units first, by the sim's rule) and how many stay. */
export function embarkPreview(a: ArmyInfo, f: FleetView): { up: number; stay: number; unitsUp: number; unitsStay: number } {
  const room = Math.max(0, f.transportCap - f.aboard);
  const units = (a as unknown as { units?: { men: number }[] }).units;
  if (units?.length) {
    let used = 0;
    let unitsUp = 0;
    for (const u of units) {
      if (used + u.men <= room) {
        used += u.men;
        unitsUp++;
      }
    }
    return { up: used, stay: a.men - used, unitsUp, unitsStay: units.length - unitsUp };
  }
  const up = Math.min(room, a.men);
  return { up, stay: a.men - up, unitsUp: up > 0 ? 1 : 0, unitsStay: a.men - up > 0 ? 1 : 0 };
}

/** The nearest own fleet within reach of a host (for the Embarcar button). */
export function fleetNear(store: NavyStore, a: ArmyInfo, reachKm = EMBARK_KM): { fleet: FleetView; dist: number } | null {
  let best: { fleet: FleetView; dist: number } | null = null;
  for (const f of store.mine()) {
    if (f.moving) continue;
    const d = km(a.lon, a.lat, f.lon, f.lat);
    if (d <= reachKm && (!best || d < best.dist)) best = { fleet: f, dist: d };
  }
  return best;
}

export const CLOSED_SEA_TEXT = "Mar fechado: a zona marítima desse reino só se abre com guerra, aliança, fronteiras abertas ou portos compartilhados.";

export const OPEN_SEA_TEXT = "Só pela costa: o Barco a Remo não entra em mar aberto e prende a frota inteira à costa. Escolha um destino pela costa ou separe o barco da frota.";

/** Distance (km) under which two own fleets can be joined (sim PORT_KM). */
export const MERGE_KM = 40;

export const FLEET_REASON_TEXT: Record<string, string> = {
  openSea: "em alto mar",
  highSea: "em alto mar",
  farFromPort: "longe de porto amigo",
  longVoyage: "muito tempo longe de um porto amigo",
  unpaid: "manutenção em madeira não paga",
  noFood: "tropa embarcada sem comida",
  noPort: "longe de porto amigo",
  budgetCut: "orçamento da marinha cortado",
  budgetLow: "orçamento da marinha apertado",
  noWood: "falta madeira para a manutenção",
  closedSea: "em mar fechado",
  winter: "mar de inverno",
};

export const FLEET_TIER_TEXT: Record<Tier, string> = {
  green: "Em ordem: os cascos são reparados perto de porto amigo.",
  yellow: "Estável: o casco gasta devagar e não há reparo.",
  red: "Desgaste grave: navios podem afundar de vez.",
};
