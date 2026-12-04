/**
 * render-navy (M5 Passada B, GDD §6c "Marinha", docs/M5-SPEC.md "Mapa naval"): fleets on the water.
 *  - Painted ship miniatures per kind (Barco a Remo, Barca de Carga, Galé, Galé Grande, Nau Mercante à
 *    Vela): lofted planked hull with the realm's colour on the wale, deck, mast + square sail in linen
 *    with the realm's stripes (billowing, fluttering), banks of oars that row while under way, a
 *    pennant at the masthead, a stern lantern at night, cargo bales on the barge. A fleet shows up to
 *    5 ships in a wedge (the strongest leads). Bob, roll and pitch on uAnimTime (freezes on pause).
 *  - A foam wake behind every ship (Kelvin V + churned centre line) that grows with speed, and a soft
 *    ripple ring when anchored.
 *  - Fixed world km size (SHIP_KM × unitScale, like the hosts); minis fade out below a few px and the
 *    badge carries the fleet.
 *  - Badge (mapOverlay FleetBadge): realm flag, ship count, hull / attrition bar, a small discreet
 *    supply (stock) icon — red when critical.
 *  - Hover card: name, ships, hull, men aboard, stock, attrition reason.
 *  - Cursor warning "Mar fechado" when the route preview was refused for a closed sea zone.
 * Reads `snapshot.fleets` loosely (war/naval.ts FleetInfo). Fleets are registered in ctx.picks with
 * their fleet id (NavyHud tells them from hosts); the selected fleet / map pick / closed-sea flag come
 * from the naval HUD store (window.__topkingsNavy). Committed routes of the player's fleets are drawn
 * as marching dashes; while picking a target, a live dashed line runs from the fleet to the cursor.
 * Draw calls: 5 ship kits + wake + route dashes = 7.
 */
import * as THREE from "three";
import type { FrameInfo, LayerContext } from "../core/contract";
import { project, RENDER_ORDER, unitScale, W } from "../core/contract";
import type { UnitPickRegistry } from "../core/picking";
import { SIM_H, SIM_W, type FlagSpec, type PolityInfo, type RGB } from "../../sim/types";
import { DASH_FRAG, DASH_VERT, SHIP_FRAG, SHIP_VERT, WAKE_FRAG, WAKE_VERT } from "./fleetShaders";
import { buildQuad, buildShip, buildWakeGrid, SHIP_KINDS, SHIP_LABEL, SHIP_LEN, SHIP_RANK, SPECS, type ShipKind } from "./fleetKit";
import { getMapOverlay, releaseMapOverlay, type AttrTier, type FleetBadge, type MapOverlay } from "./mapOverlay";
import { alliesOf } from "./mapMarks";

// ---------------------------------------------------------------------------------------------
// Snapshot shape (read loosely: navy-core owns it)
// ---------------------------------------------------------------------------------------------

interface ShipLike {
  id?: number;
  kind?: string;
  label?: string;
  hull?: number;
  hullMax?: number;
  maxHull?: number;
  men?: number;
}

interface FleetLike {
  id: number;
  polityId?: number;
  owner?: number;
  name?: string;
  label?: string;
  lon: number;
  lat: number;
  ships?: ShipLike[] | number;
  hull?: number;
  hullMax?: number;
  maxHull?: number;
  men?: number;
  cargoMen?: number;
  coastal?: boolean;
  inPort?: boolean;
  route?: { lon: number[]; lat: number[] } | null;
  destLon?: number;
  destLat?: number;
  etaDays?: number;
  capacity?: number;
  transport?: number;
  embarked?: unknown[] | number;
  attrition?: { tier?: AttrTier; reasons?: unknown[] } | AttrTier | null;
  tier?: AttrTier;
  supplyTier?: AttrTier | "critical" | "low" | "ok" | "none" | number | null;
  stock?: Record<string, number> | { good?: string; amount?: number }[] | number | null;
  stockTotal?: number;
  stockCap?: number;
  heading?: number;
  moving?: boolean;
  state?: string;
  speedKmDay?: number;
  seen?: boolean;
  flag?: FlagSpec | null;
  inBattle?: boolean;
}

type SnapWithFleets = { fleets?: FleetLike[]; day: number; polities: PolityInfo[] };

// ---------------------------------------------------------------------------------------------
// Instanced batches
// ---------------------------------------------------------------------------------------------

class Batch {
  readonly geo = new THREE.InstancedBufferGeometry();
  readonly mesh: THREE.Mesh;
  private cap = 0;
  data: Record<string, Float32Array> = {};
  count = 0;

  constructor(kit: THREE.BufferGeometry, private names: string[], mat: THREE.ShaderMaterial, order: number, name: string) {
    for (const k of Object.keys(kit.attributes)) this.geo.setAttribute(k, kit.getAttribute(k));
    const ix = kit.getIndex();
    if (ix) this.geo.setIndex(ix);
    this.mesh = new THREE.Mesh(this.geo, mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = order;
    this.mesh.name = name;
    this.ensure(16);
    this.geo.instanceCount = 0;
  }

  ensure(n: number): void {
    if (n <= this.cap) return;
    let cap = Math.max(16, this.cap);
    while (cap < n) cap *= 2;
    for (const k of this.names) {
      const old = this.data[k];
      const arr = new Float32Array(cap * 4);
      if (old) arr.set(old);
      this.data[k] = arr;
      const a = new THREE.InstancedBufferAttribute(arr, 4);
      a.setUsage(THREE.DynamicDrawUsage);
      this.geo.setAttribute(k, a);
    }
    // three.js keeps the old (smaller) buffers bound in the cached VAO: drop it so the new ones bind.
    if (this.cap > 0) this.geo.dispose();
    this.cap = cap;
  }

  next(): number {
    this.ensure(this.count + 1);
    return this.count++ * 4;
  }

  commit(): void {
    for (const k of this.names) {
      const a = this.geo.getAttribute(k) as THREE.InstancedBufferAttribute;
      a.clearUpdateRanges();
      a.addUpdateRange(0, Math.max(1, this.count) * 4);
      a.needsUpdate = true;
    }
    this.geo.instanceCount = this.count;
    this.mesh.visible = this.count > 0;
  }

  dispose(): void {
    this.geo.dispose();
  }
}

function set4(a: Float32Array, o: number, x: number, y: number, z: number, w: number): void {
  a[o] = x;
  a[o + 1] = y;
  a[o + 2] = z;
  a[o + 3] = w;
}

// ---------------------------------------------------------------------------------------------
// Fleet records
// ---------------------------------------------------------------------------------------------

interface FleetRec {
  id: number;
  info: FleetLike;
  polity: number;
  col: RGB;
  kinds: ShipKind[];
  /** Eased scene position (km) and heading (rad). */
  x: number;
  z: number;
  heading: number;
  /** Target from the latest snapshot + velocity (km/day) between the two latest snapshots. */
  tx: number;
  tz: number;
  vx: number;
  vz: number;
  snapDay: number;
  speed: number;
  alpha: number;
  dying: boolean;
  seed: number;
  hull: number;
  sink: number;
  sx: number;
  sy: number;
  onScreen: boolean;
  footPx: number;
  seenAt: number;
  /** Committed route (scene km, x unwrapped next to the fleet), rebuilt when it changes. */
  rx: number[];
  rz: number[];
  routeSig: string;
}

/** Formation slots (unit lengths, x across, z aft) — a wedge behind the lead ship. */
const SLOTS: readonly [number, number][] = [
  [0, 0],
  [-0.62, 1.05],
  [0.62, 1.05],
  [-1.22, 2.1],
  [1.22, 2.1],
];
const MAX_DRAWN = SLOTS.length;
/** km of one unit length (a Galé is ~3.4 km long: a toy on the board, like the hosts' 3 km bases). */
const SHIP_KM = 3.4;
const EASE_TAU = 0.14;
const SNAP_KM = 400;
const MAX_LEAD_DAYS = 2;
const HOVER_PX = 24;

function wrapDelta(d: number): number {
  return d - W * Math.round(d / W);
}

function angleLerp(a: number, b: number, k: number): number {
  let d = b - a;
  d -= Math.PI * 2 * Math.round(d / (Math.PI * 2));
  return a + d * k;
}

function asKind(k: string | undefined): ShipKind {
  return k && (SHIP_KINDS as readonly string[]).includes(k) ? (k as ShipKind) : "gale";
}

function tierOf(x: unknown): AttrTier | null {
  return x === "red" || x === "yellow" || x === "green" ? x : null;
}

/** Supply level of the fleet's stock: "" = carries none (no icon). */
function supplyOf(f: FleetLike): { tier: AttrTier | ""; total: number; cap: number } {
  let total = typeof f.stockTotal === "number" ? f.stockTotal : 0;
  if (typeof f.stockTotal !== "number") {
    const s = f.stock;
    if (typeof s === "number") total = s;
    else if (Array.isArray(s)) for (const x of s) total += typeof x.amount === "number" ? x.amount : 0;
    else if (s && typeof s === "object") for (const k in s) total += Number((s as Record<string, number>)[k]) || 0;
  }
  const cap = typeof f.stockCap === "number" ? f.stockCap : 0;
  const st = f.supplyTier;
  let tier: AttrTier | "" = "";
  // nothing to feed and no hold to fill: no icon (a bare war galley is not "critical")
  const men = typeof f.men === "number" ? f.men : typeof f.cargoMen === "number" ? f.cargoMen : 0;
  if (cap <= 0 && men <= 0 && total <= 0) return { tier, total, cap };
  if (st === "red" || st === "critical") tier = "red";
  else if (st === "yellow" || st === "low") tier = "yellow";
  else if (st === "green" || st === "ok") tier = "green";
  else if (typeof st === "number") tier = st <= 0 ? "red" : st === 1 ? "yellow" : "green";
  else if (st === "none") tier = "";
  else if (total > 0 || cap > 0) tier = cap > 0 ? (total / cap < 0.15 ? "red" : total / cap < 0.45 ? "yellow" : "green") : "green";
  return { tier, total, cap };
}

function fmtN(n: number): string {
  if (n < 1000) return String(Math.round(n));
  if (n < 1e6) return `${(n / 1000).toFixed(n < 1e4 ? 1 : 0).replace(".", ",").replace(",0", "")} mil`;
  return `${(n / 1e6).toFixed(1).replace(".", ",")} mi`;
}

/** sim/war/units.ts ATTRITION_REASON_TEXT + the sea ones (render does not pull the sim module in). */
const SEA_REASON_TEXT: Record<string, string> = {
  // sim/war/naval.ts NAVY_REASON_TEXT
  longVoyage: "Muito tempo longe de um porto amigo",
  unpaid: "Manutenção (madeira) não paga este mês",
  noFood: "A tropa embarcada está sem comida",
  openSea: "Em alto mar: o casco sofre depressa",
  highSea: "Alto mar: o casco sofre",
  farFromPort: "Longe de um porto amigo",
  farFromCities: "Longe de um porto amigo",
  budgetCut: "Orçamento da marinha cortado",
  budgetLow: "Orçamento da marinha apertado",
  noWood: "Sem madeira para manutenção",
  starving: "Sem comida a bordo",
  closedSea: "Mar fechado: ninguém abastece aqui",
  storm: "Tempestade",
};

/** The naval HUD store (ui-navy NavyHud exposes it on window): selected fleet, map pick, closed-sea flag. */
interface NavyUi {
  selected?: number;
  pick?: string;
  /** Staked destination (first tap): a dashed line to it until the second tap confirms. */
  target?: { lon: number; lat: number; kind: string } | null;
  closedSea?: boolean;
  openSeaBlock?: boolean;
}
/** City card "Alcance" (ui-econ sets window.__topkingsReach): the ring the city reaches deposits within. */
interface CityReach {
  lon: number;
  lat: number;
  km: number;
}
function cityReach(): CityReach | null {
  if (typeof window === "undefined") return null;
  return (window as unknown as { __topkingsReach?: CityReach | null }).__topkingsReach ?? null;
}
function navyUi(): NavyUi | null {
  if (typeof window === "undefined") return null;
  return (window as unknown as { __topkingsNavy?: NavyUi }).__topkingsNavy ?? null;
}

const CLOSED_SEA_RE = /mar fechado|zona mar[ií]tima|closedSea|fronteira fechada|mar aberto|sem caminho por terra/i;
const OPEN_SEA_NOTE = "Só pela costa: o Barco a Remo não entra em mar aberto";
const CLOSED_SEA_NOTE = "Mar fechado: é preciso guerra, aliança, fronteiras abertas ou portos compartilhados";

/** Dev only: `?navyfake=1` sails a few demo fleets (all kinds, every supply/attrition tier) until navy-core lands. */
function navyFakeOn(): boolean {
  if (typeof window === "undefined" || process.env.NODE_ENV === "production") return false;
  return new URLSearchParams(window.location.search).has("navyfake");
}

const FAKE_SEAS: readonly [number, number, number][] = [
  // lon, lat, radius (deg) of a slow loop
  [18, 35, 2.2],
  [25, 37.5, 1.0],
  [5, 40, 1.6],
  [38, 21, 1.4],
  [87, 15, 2.5],
  [-20, 40, 3.0],
  [125, 33, 1.6],
];

function fakeFleets(day: number, polities: readonly PolityInfo[], player: number): FleetLike[] {
  const out: FleetLike[] = [];
  const tiers: AttrTier[] = ["green", "yellow", "red"];
  FAKE_SEAS.forEach(([lon, lat, rad], i) => {
    const ang = day * 0.05 * (i % 2 ? 1 : -1) + i;
    const pol = i === 0 && player ? player : polities.length ? polities[(i * 7) % polities.length].id : 0;
    const anchored = i === 1;
    const kinds = SHIP_KINDS.slice(0, 1 + (i % 5)).concat(i === 2 ? ["barcaCarga", "barcaCarga"] : []);
    out.push({
      id: 9000 + i,
      polityId: pol,
      lon: lon + (anchored ? 0 : Math.cos(ang) * rad),
      lat: lat + (anchored ? 0 : Math.sin(ang) * rad * 0.6),
      ships: kinds.map((k, j) => ({ kind: k, hull: 60 + ((i * 13 + j * 7) % 40), hullMax: 100 })),
      moving: !anchored,
      attrition: { tier: tiers[i % 3], reasons: i % 3 === 2 ? ["highSea"] : [] },
      stockTotal: [400, 120, 20, 0, 260, 50, 300][i],
      stockCap: i === 3 ? 0 : 400,
      cargoMen: i * 300,
      capacity: 2000,
    });
  });
  return out;
}

// ---------------------------------------------------------------------------------------------
// The fleet layer (owned by the armies layer: shares its object, picks and overlay)
// ---------------------------------------------------------------------------------------------

export class FleetLayer {
  readonly object = new THREE.Group();
  private ships: Record<ShipKind, Batch>;
  private wake: Batch;
  private dash: Batch;
  private mats: THREE.ShaderMaterial[] = [];
  private recs = new Map<number, FleetRec>();
  private polities = new Map<number, PolityInfo>();
  private fog: Uint8Array | null = null;
  private version = -1;
  private ov: MapOverlay | null;
  private canvas: HTMLCanvasElement;
  private v3 = new THREE.Vector3();
  private xz = { x: 0, z: 0 };
  private badges = new Map<number, FleetBadge>();
  private hoverId = 0;
  private px = [0];
  private pz = [0];
  readonly stats = { fleets: 0, ships: 0 };
  private fake = navyFakeOn();
  private fakeTick = -1;

  constructor(private ctx: LayerContext) {
    this.object.name = "fleets";
    const base = { ...ctx.uniforms } as unknown as Record<string, THREE.IUniform>;
    const shipMat = new THREE.ShaderMaterial({ uniforms: base, vertexShader: SHIP_VERT, fragmentShader: SHIP_FRAG, side: THREE.DoubleSide });
    const wakeMat = new THREE.ShaderMaterial({
      uniforms: base,
      vertexShader: WAKE_VERT,
      fragmentShader: WAKE_FRAG,
      transparent: true,
      depthWrite: false,
      blending: THREE.CustomBlending,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneMinusSrcAlphaFactor,
      blendSrcAlpha: THREE.OneFactor,
      blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -4,
      side: THREE.DoubleSide,
    });
    this.mats.push(shipMat, wakeMat);
    const ships = {} as Record<ShipKind, Batch>;
    for (const k of SHIP_KINDS) {
      ships[k] = new Batch(buildShip(k), ["iA", "iB", "iC", "iD"], shipMat, RENDER_ORDER.armies, `fleets.${k}`);
      this.object.add(ships[k].mesh);
    }
    this.ships = ships;
    this.wake = new Batch(buildWakeGrid(12, 20), ["iA", "iC"], wakeMat, RENDER_ORDER.routes - 0.6, "fleets.wake");
    this.object.add(this.wake.mesh);
    const dashMat = new THREE.ShaderMaterial({
      uniforms: base,
      vertexShader: DASH_VERT,
      fragmentShader: DASH_FRAG,
      transparent: true,
      depthWrite: false,
      blending: THREE.CustomBlending,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneMinusSrcAlphaFactor,
      blendSrcAlpha: THREE.OneFactor,
      blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
      depthTest: false,
      side: THREE.DoubleSide,
    });
    this.mats.push(dashMat);
    this.dash = new Batch(buildQuad(), ["iA", "iB", "iC"], dashMat, RENDER_ORDER.routes, "fleets.route");
    this.object.add(this.dash.mesh);
    this.canvas = ctx.three.renderer.domElement;
    this.ov = getMapOverlay(this.canvas);
  }

  private explored(lon: number, lat: number): boolean {
    if (!this.fog || this.ctx.sim.reveal || !this.ctx.sim.followPolity) return true;
    const x = Math.min(SIM_W - 1, Math.max(0, Math.floor(((lon + 180) / 360) * SIM_W)));
    const y = Math.min(SIM_H - 1, Math.max(0, Math.floor(((90 - lat) / 180) * SIM_H)));
    return this.fog[y * SIM_W + x] > 96;
  }

  private sync(fleets: readonly FleetLike[], day: number, now: number, player: number): void {
    for (const r of this.recs.values()) r.dying = true;
    for (const f of fleets) {
      if (!f || typeof f.id !== "number" || !Number.isFinite(f.lon) || !Number.isFinite(f.lat)) continue;
      if (f.seen === false) continue;
      if ((f.polityId ?? f.owner ?? 0) !== player && !this.explored(f.lon, f.lat)) continue;
      project(f.lon, f.lat, this.xz);
      const pol = f.polityId ?? f.owner ?? 0;
      let r = this.recs.get(f.id);
      const kinds = this.kindsOf(f);
      const look = this.polities.get(pol);
      const col: RGB = look?.color ?? [150, 140, 130];
      const hulls = Array.isArray(f.ships) ? f.ships : [];
      let h = 0, hm = 0;
      for (const s of hulls) {
        h += s.hull ?? 0;
        hm += s.hullMax ?? s.maxHull ?? 0;
      }
      const fm = f.maxHull ?? f.hullMax;
      if (typeof f.hull === "number" && typeof fm === "number") {
        h = f.hull;
        hm = fm;
      }
      const hull = hm > 0 ? Math.max(0, Math.min(1, h / hm)) : 1;
      if (!r) {
        r = {
          id: f.id, info: f, polity: pol, col, kinds,
          x: this.xz.x, z: this.xz.z, heading: typeof f.heading === "number" ? f.heading : 0,
          tx: this.xz.x, tz: this.xz.z, vx: 0, vz: 0, snapDay: day, speed: 0,
          alpha: 0, dying: false, seed: ((f.id * 2654435761) >>> 0) / 4294967296, hull, sink: 0,
          sx: 0, sy: 0, onScreen: false, footPx: 0, seenAt: now, rx: [], rz: [], routeSig: "",
        };
        this.recs.set(f.id, r);
      } else {
        const dd = day - r.snapDay;
        const dx = wrapDelta(this.xz.x - r.tx), dz = this.xz.z - r.tz;
        if (dd > 1e-6 && Math.hypot(dx, dz) < SNAP_KM) {
          r.vx = dx / dd;
          r.vz = dz / dd;
        } else if (dd > 1e-6) {
          r.vx = r.vz = 0;
        }
        if (Math.hypot(wrapDelta(this.xz.x - r.x), this.xz.z - r.z) > SNAP_KM) {
          r.x = this.xz.x;
          r.z = this.xz.z;
        }
        r.tx = this.xz.x;
        r.tz = this.xz.z;
        r.snapDay = day;
        r.info = f;
        r.polity = pol;
        r.col = col;
        r.kinds = kinds;
        r.hull = hull;
        r.dying = false;
      }
      this.setRoute(r, f);
      const moving = f.moving ?? (f.state ? f.state === "moving" || f.state === "marching" || f.state === "sailing" : undefined);
      if (moving === false) r.vx = r.vz = 0;
    }
  }

  private setRoute(r: FleetRec, f: FleetLike): void {
    const rt = f.route;
    if (!rt || !rt.lon || rt.lon.length === 0 || f.moving === false) {
      r.rx.length = r.rz.length = 0;
      r.routeSig = "";
      return;
    }
    const n = rt.lon.length;
    const sig = `${n}|${rt.lon[n - 1]}|${rt.lat[n - 1]}|${rt.lon[0]}|${rt.lat[0]}`;
    if (sig === r.routeSig) return;
    r.routeSig = sig;
    r.rx.length = r.rz.length = 0;
    let px = r.tx;
    for (let i = 0; i < n; i++) {
      project(rt.lon[i], rt.lat[i], this.xz);
      px = px + wrapDelta(this.xz.x - px);
      r.rx.push(px);
      r.rz.push(this.xz.z);
    }
  }

  /** Marching dashes from the fleet along its committed route, then the destination ring. */
  private drawRoute(r: FleetRec, f: FrameInfo, sel: boolean, real: number): void {
    if (!r.rx.length) return;
    // sea blue ink, gold on the selected fleet
    if (sel) this.dashLine(f, real, r.x, r.z, r.rx, r.rz, r.rx.length, 0.96, 0.8, 0.42, r.alpha * 0.95, 3.2);
    else this.dashLine(f, real, r.x, r.z, r.rx, r.rz, r.rx.length, 0.62, 0.84, 1.0, r.alpha * 0.6, 2.4);
  }

  /** Marching dashes from (x0, z0) through the points, then a breathing ring at the end. */
  private dashLine(f: FrameInfo, real: number, x0: number, z0: number, xs: readonly number[], zs: readonly number[], n: number, cr: number, cg: number, cb: number, alpha: number, widePx: number, endRing = true): void {
    const kmpp = Math.max(1e-6, f.view.kmPerPixel);
    const gap = 15 * kmpp;
    const dashLen = 7 * kmpp;
    const wide = widePx * kmpp;
    let phase = ((real * 22 * kmpp) % gap + gap) % gap;
    let ax = x0, az = z0;
    let budget = 220;
    for (let i = 0; i < n && budget > 0; i++) {
      const bx = ax + wrapDelta(xs[i] - ax), bz = zs[i];
      const dx = bx - ax, dz = bz - az;
      const L = Math.hypot(dx, dz);
      if (L < 1e-6) continue;
      const ux = dx / L, uz = dz / L;
      const h = Math.atan2(ux, -uz);
      let t = phase;
      while (t < L && budget-- > 0) {
        const o = this.dash.next();
        const m = Math.min(dashLen, L - t);
        set4(this.dash.data.iA, o, ax + ux * (t + m / 2), az + uz * (t + m / 2), h, m);
        set4(this.dash.data.iB, o, cr, cg, cb, alpha);
        set4(this.dash.data.iC, o, 0, wide, 0, 0);
        t += gap;
      }
      phase = t - L;
      ax = bx;
      az = bz;
    }
    if (!endRing) return;
    const o = this.dash.next();
    set4(this.dash.data.iA, o, ax, az, 0, 22 * kmpp);
    set4(this.dash.data.iB, o, cr, cg, cb, alpha);
    set4(this.dash.data.iC, o, 1, 0, 0, 0);
  }

  /** The city card's "Alcance" ring: a dashed gold circle of `km` around the city (64 legs). */
  private reachX: number[] = new Array(65).fill(0);
  private reachZ: number[] = new Array(65).fill(0);
  private drawReach(f: FrameInfo, real: number, r: CityReach): void {
    const N = 64;
    const kmLat = 111.32;
    const kmLon = kmLat * Math.max(0.05, Math.cos((r.lat * Math.PI) / 180));
    for (let i = 0; i <= N; i++) {
      const a = (i / N) * Math.PI * 2;
      project(r.lon + (Math.cos(a) * r.km) / kmLon, r.lat + (Math.sin(a) * r.km) / kmLat, this.xz);
      this.reachX[i] = this.xz.x;
      this.reachZ[i] = this.xz.z;
    }
    this.dashLine(f, real, this.reachX[0], this.reachZ[0], this.reachX.slice(1), this.reachZ.slice(1), N, 1.0, 0.9, 0.5, 1.0, 8.5, false);
  }

  /** The cursor on the sea plane (scene km), or false. */
  private mouseOnSea(f: FrameInfo, mx: number, my: number, out: { x: number; z: number }): boolean {
    const cam = f.camera3;
    const v = this.v3.set((mx / f.view.viewportWidth) * 2 - 1, 1 - (my / f.view.viewportHeight) * 2, 0.5).unproject(cam);
    const ox = cam.position.x, oy = cam.position.y, oz = cam.position.z;
    const dx = v.x - ox, dy = v.y - oy, dz = v.z - oz;
    if (dy > -1e-9) return false;
    const t = -oy / dy;
    out.x = ox + dx * t;
    out.z = oz + dz * t;
    return true;
  }

  private kindsOf(f: FleetLike): ShipKind[] {
    const out: ShipKind[] = [];
    if (Array.isArray(f.ships)) for (const s of f.ships) out.push(asKind(s.kind));
    else {
      const n = typeof f.ships === "number" ? Math.max(1, f.ships) : 1;
      for (let i = 0; i < n; i++) out.push("gale");
    }
    out.sort((a, b) => SHIP_RANK[b] - SHIP_RANK[a]);
    return out;
  }

  /** Per frame. Registers picks (fleet id). Returns true while anything is drawn. */
  update(f: FrameInfo, picks: UnitPickRegistry): boolean {
    const sim = this.ctx.sim;
    const s = sim.snapshot as unknown as SnapWithFleets | null;
    const u = f.uniforms;
    const now = u.uAnimTime.value;
    const real = u.uRealTime.value;
    const fleets = s ? (this.fake ? fakeFleets(Math.floor(sim.clockDay * 4) / 4, s.polities, sim.playerPolity) : s.fleets) : undefined;
    if (this.fake && s && Math.floor(sim.clockDay * 4) !== this.fakeTick) {
      this.fakeTick = Math.floor(sim.clockDay * 4);
      this.version = -2;
    }
    if (s && sim.version !== this.version) {
      this.version = sim.version;
      this.polities.clear();
      for (const p of s.polities) this.polities.set(p.id, p);
      const fog = (s as unknown as { fog?: Uint8Array | null }).fog;
      if (fog) {
        if (!this.fog || this.fog.length !== fog.length) this.fog = new Uint8Array(fog.length);
        this.fog.set(fog);
      }
      if (fleets) this.sync(fleets, this.fake ? Math.floor(sim.clockDay * 4) / 4 : s.day, now, sim.playerPolity);
      else for (const r of this.recs.values()) r.dying = true;
    }
    this.cursorNote();
    const reach = cityReach();
    if (this.recs.size === 0 && reach) {
      // No fleets, but the city card asks for its reach ring: draw only that.
      for (const k of SHIP_KINDS) {
        this.ships[k].count = 0;
        this.ships[k].commit();
      }
      this.wake.count = 0;
      this.wake.commit();
      this.dash.count = 0;
      this.drawReach(f, real, reach);
      this.dash.commit();
      this.badgesEnd(f, real);
      this.object.visible = true;
      return true;
    }
    if (this.recs.size === 0) {
      if (this.wake.count || this.dash.count) {
        for (const k of SHIP_KINDS) {
          this.ships[k].count = 0;
          this.ships[k].commit();
        }
        this.wake.count = 0;
        this.wake.commit();
        this.dash.count = 0;
        this.dash.commit();
      }
      this.badgesEnd(f, real);
      this.object.visible = false;
      return false;
    }
    this.object.visible = true;
    const player = sim.playerPolity;
    const nav = navyUi();
    const selFleet = nav?.selected ?? 0;
    const widthKm = f.view.widthKm;
    const kmUnit = SHIP_KM * unitScale(widthKm);
    const ek = 1 - Math.exp(-f.dt / EASE_TAU);
    const clockDay = sim.clockDay;
    for (const k of SHIP_KINDS) this.ships[k].count = 0;
    this.wake.count = 0;
    this.dash.count = 0;
    let nShips = 0;
    const ov = this.ov;
    if (ov) ov.begin("f");
    const mouse = ov?.mouse;
    let hover: FleetRec | null = null;
    let hoverD = HOVER_PX * HOVER_PX;
    for (const r of this.recs.values()) {
      // fade in / out (sunk or out of sight: the ships settle into the water)
      const want = r.dying ? 0 : 1;
      r.alpha += (want - r.alpha) * Math.min(1, f.dt / 0.35);
      // a battered or fighting fleet that vanishes went down: it settles into the water as it fades
      if (r.dying && (r.hull < 0.3 || r.info.inBattle)) r.sink = Math.min(1, r.sink + f.dt * 0.6);
      if (r.dying && r.alpha < 0.01) {
        this.recs.delete(r.id);
        this.badges.delete(r.id);
        continue;
      }
      // extrapolate between snapshots (clamped), ease toward it
      const lead = Math.max(0, Math.min(MAX_LEAD_DAYS, clockDay - r.snapDay));
      const gx = r.tx + r.vx * lead, gz = r.tz + r.vz * lead;
      const dx = wrapDelta(gx - r.x), dz = gz - r.z;
      r.x += dx * ek;
      r.z += dz * ek;
      r.x = wrapDelta(r.x);
      const v = Math.hypot(r.vx, r.vz);
      const moving = v > 0.5;
      if (typeof r.info.heading === "number" && !moving) r.heading = angleLerp(r.heading, r.info.heading, ek * 0.5);
      // heading: 0 = north (−z), clockwise
      else if (moving) r.heading = angleLerp(r.heading, Math.atan2(r.vx, -r.vz), ek * 0.6);
      r.speed += ((moving ? Math.min(1, 0.35 + v / 60) : 0) - r.speed) * Math.min(1, f.dt / 0.8);
      const own = r.polity !== 0 && r.polity === player;
      const sel = selFleet !== 0 && r.id === selFleet;
      const foe = this.isFoe(r.polity, player);
      const bits = (own ? 1 : 0) + (sel ? 2 : 0) + (foe ? 4 : 0);
      const ch = Math.cos(r.heading), sh = Math.sin(r.heading);
      const n = Math.min(MAX_DRAWN, r.kinds.length);
      const footPx = (kmUnit * 1.2) / Math.max(1e-6, f.view.kmPerPixel);
      r.footPx = footPx;
      const miniA = r.alpha * Math.min(1, Math.max(0, (footPx - 2.5) / 3));
      const rowing = r.speed;
      for (let i = 0; i < n; i++) {
        const kind = r.kinds[i];
        const len = SHIP_LEN[kind];
        const sl = SLOTS[i];
        const lx = sl[0], lz = sl[1];
        // local (x across, z aft) → scene (heading clockwise from north = −z)
        const ox = (lx * ch - lz * sh) * kmUnit;
        const oz = (lx * sh + lz * ch) * kmUnit;
        const x = r.x + ox, z = r.z + oz;
        const seed = r.seed + i * 0.137;
        if (miniA > 0.003) {
          const b = this.ships[kind];
          const o = b.next();
          const sailK = SPECS[kind].oars > 0 ? r.speed * 0.6 : 0.35 + 0.65 * r.speed;
          set4(b.data.iA, o, x, z, r.heading, kmUnit);
          set4(b.data.iB, o, r.col[0] / 255, r.col[1] / 255, r.col[2] / 255, bits);
          set4(b.data.iC, o, seed, rowing, sailK, miniA);
          set4(b.data.iD, o, r.hull, r.sink, 0, 0);
          const w = this.wake.next();
          set4(this.wake.data.iA, w, x, z, r.heading, kmUnit);
          set4(this.wake.data.iC, w, seed, r.speed, len, miniA);
          nShips++;
        }
      }
      if ((own || sel) && !r.dying && r.rx.length) this.drawRoute(r, f, sel, real);
      if (r.info.inBattle && !r.dying && footPx > 1.5) {
        // a naval clash: a red ring that throbs around the fleet
        const o = this.dash.next();
        const k = 0.5 + 0.5 * Math.sin(real * 6 + r.seed * 10);
        set4(this.dash.data.iA, o, r.x, r.z, 0, Math.max(kmUnit * 4, 40 * f.view.kmPerPixel) * (1 + 0.08 * k));
        set4(this.dash.data.iB, o, 0.95, 0.32, 0.22, r.alpha * (0.55 + 0.4 * k));
        set4(this.dash.data.iC, o, 2, 0, 0, 0);
      }
      if (sel && !r.dying) {
        const o = this.dash.next();
        set4(this.dash.data.iA, o, r.x, r.z, 0, Math.max(kmUnit * 3.4, 34 * f.view.kmPerPixel));
        set4(this.dash.data.iB, o, 0.96, 0.8, 0.42, r.alpha * 0.85);
        set4(this.dash.data.iC, o, 2, 0, 0, 0);
      }
      // pick + badge + hover
      const ok = this.toScreen(f, r.x, 0.02, r.z, r);
      r.onScreen = ok;
      if (ok && r.alpha > 0.3 && !r.dying) picks.add(-r.id, r.x + W * Math.round((f.view.centerX - r.x) / W), 0.02, r.z);
      if (ok && ov && !r.dying) {
        const showBadge = own || sel || footPx > 4.5;
        if (showBadge) {
          const item = this.badge(r, player);
          const lift = 18 + Math.min(60, footPx * 2.2) * 0.5;
          ov.put(item, r.sx, r.sy - lift, r.alpha, sel ? 6 : own ? 5 : 4);
        }
        if (mouse && Number.isFinite(mouse.x)) {
          const d2 = (mouse.x - r.sx) ** 2 + (mouse.y - r.sy) ** 2;
          if (d2 < hoverD) {
            hoverD = d2;
            hover = r;
          }
        }
      }
    }
    for (const k of SHIP_KINDS) this.ships[k].commit();
    this.wake.commit();
    // map pick of the selected fleet (move / disembark): a live dashed line to the cursor
    const sr = selFleet ? this.recs.get(selFleet) : undefined;
    if (sr && !sr.dying && nav?.pick && mouse && Number.isFinite(mouse.x) && this.mouseOnSea(f, mouse.x, mouse.y, this.xz)) {
      this.px[0] = this.xz.x;
      this.pz[0] = this.xz.z;
      const land = nav.pick === "disembark";
      this.dashLine(f, real, sr.x, sr.z, this.px, this.pz, 1, land ? 0.98 : 0.7, land ? 0.72 : 0.88, land ? 0.36 : 1.0, 0.9, 2.8);
    }
    if (sr && !sr.dying && nav?.target) {
      project(nav.target.lon, nav.target.lat, this.xz);
      this.px[0] = this.xz.x + W * Math.round((sr.x - this.xz.x) / W);
      this.pz[0] = this.xz.z;
      const land = nav.target.kind === "disembark";
      this.dashLine(f, real, sr.x, sr.z, this.px, this.pz, 1, land ? 0.98 : 1.0, land ? 0.72 : 0.84, land ? 0.36 : 0.42, 1, 3.4);
    }
    if (reach) this.drawReach(f, real, reach);
    this.dash.commit();
    if (ov) {
      ov.end("f", f.dt, real);
      if (hover) this.showTip(hover, player);
      else if (this.hoverId) ov.setFleetTip("", "", [], 0, 0);
      this.hoverId = hover ? hover.id : 0;
    }
    this.stats.fleets = this.recs.size;
    this.stats.ships = nShips;
    return true;
  }

  private badgesEnd(f: FrameInfo, real: number): void {
    const ov = this.ov;
    if (!ov) return;
    ov.begin("f");
    ov.end("f", f.dt, real);
    if (this.hoverId) ov.setFleetTip("", "", [], 0, 0);
    this.hoverId = 0;
  }

  private allyCache: { snap: unknown; set: Set<number> } = { snap: null, set: new Set() };
  private isAlly(pol: number, player: number): boolean {
    const snap = this.ctx.sim.snapshot;
    if (!player || !pol || !snap) return false;
    if (this.allyCache.snap !== snap) this.allyCache = { snap, set: alliesOf(snap, player) };
    return this.allyCache.set.has(pol);
  }

  private isFoe(pol: number, player: number): boolean {
    if (!player || !pol || pol === player) return false;
    const wars = (this.ctx.sim.snapshot as unknown as { wars?: { attackers?: number[]; defenders?: number[]; state?: string }[] } | null)?.wars;
    if (!wars) return false;
    for (const w of wars) {
      const a = w.attackers ?? [], d = w.defenders ?? [];
      if ((a.includes(player) && d.includes(pol)) || (d.includes(player) && a.includes(pol))) return true;
    }
    return false;
  }

  private toScreen(f: FrameInfo, x: number, y: number, z: number, out: { sx: number; sy: number }): boolean {
    const xn = x + W * Math.round((f.view.centerX - x) / W);
    this.v3.set(xn, y, z).project(f.camera3);
    if (this.v3.z > 1 || Math.abs(this.v3.x) > 1.1 || Math.abs(this.v3.y) > 1.1) return false;
    out.sx = ((this.v3.x + 1) / 2) * f.view.viewportWidth;
    out.sy = ((1 - this.v3.y) / 2) * f.view.viewportHeight;
    return true;
  }

  private attrOf(fl: FleetLike): { tier: AttrTier; reasons: string[] } {
    const a = fl.attrition;
    let tier: AttrTier = "green";
    let reasons: string[] = [];
    if (typeof a === "string") tier = tierOf(a) ?? "green";
    else if (a && typeof a === "object") {
      tier = tierOf(a.tier) ?? "green";
      reasons = (a.reasons ?? []).map((x) => (typeof x === "string" ? SEA_REASON_TEXT[x] ?? x : String((x as { text?: string; kind?: string })?.text ?? (x as { kind?: string })?.kind ?? "")));
    } else if (tierOf(fl.tier)) tier = fl.tier as AttrTier;
    return { tier, reasons: reasons.filter(Boolean) };
  }

  private badge(r: FleetRec, player: number): FleetBadge {
    const fl = r.info;
    const { tier } = this.attrOf(fl);
    const sup = supplyOf(fl);
    const supplyText =
      sup.tier === ""
        ? ""
        : `${sup.tier === "red" ? "Estoque crítico" : sup.tier === "yellow" ? "Estoque baixo" : "Estoque bom"}${sup.cap > 0 ? `: ${fmtN(sup.total)} de ${fmtN(sup.cap)}` : sup.total > 0 ? `: ${fmtN(sup.total)}` : ""}`;
    const flag = fl.flag ?? this.polities.get(r.polity)?.flag ?? null;
    const rel: FleetBadge["rel"] = r.polity === player && player ? "own" : this.isFoe(r.polity, player) ? "war" : this.isAlly(r.polity, player) ? "ally" : "";
    const prev = this.badges.get(r.id);
    if (prev && prev.tier === tier && prev.flag === flag && Math.abs(prev.fill - r.hull) < 0.025 && prev.supply === sup.tier && prev.supplyText === supplyText && prev.ships === r.kinds.length && prev.rel === rel)
      return prev;
    const item: FleetBadge = { kind: "fleet", key: `f${r.id}`, flag, tier, fill: r.hull, supply: sup.tier, supplyText, ships: r.kinds.length, rel };
    this.badges.set(r.id, item);
    return item;
  }

  private showTip(r: FleetRec, player: number): void {
    const ov = this.ov;
    if (!ov) return;
    const fl = r.info;
    const look = this.polities.get(r.polity);
    const title = fl.name ?? fl.label ?? (r.polity === player ? "Sua frota" : look ? `Frota de ${look.name}` : "Frota");
    const counts = new Map<ShipKind, number>();
    for (const k of r.kinds) counts.set(k, (counts.get(k) ?? 0) + 1);
    const shipsTxt = Array.from(counts, ([k, c]) => `${c} ${SHIP_LABEL[k]}`).join(", ");
    const at = this.attrOf(fl);
    const sup = supplyOf(fl);
    const men = typeof fl.cargoMen === "number" ? fl.cargoMen : typeof fl.men === "number" ? fl.men : 0;
    const cap = typeof fl.capacity === "number" ? fl.capacity : typeof fl.transport === "number" ? fl.transport : 0;
    const rows: [string, string, string?][] = [["Navios", shipsTxt || String(r.kinds.length)], ["Casco", `${Math.round(r.hull * 100)}%`, at.tier]];
    if (men > 0 || cap > 0) rows.push(["A bordo", cap > 0 ? `${fmtN(men)} de ${fmtN(cap)}` : fmtN(men)]);
    if (sup.tier) rows.push(["Estoque", sup.cap > 0 ? `${fmtN(sup.total)} de ${fmtN(sup.cap)}` : fmtN(sup.total), sup.tier]);
    const state = at.tier === "red" ? "Desgaste: navios podem afundar" : at.tier === "yellow" ? "Estável: sem reparo do casco" : "Em bom estado: o casco é reparado";
    rows.push(["Estado", state, at.tier]);
    for (const x of at.reasons.slice(0, 2)) rows.push(["Motivo", x, "red"]);
    const key = `${r.id}|${title}|${shipsTxt}|${Math.round(r.hull * 100)}|${men}|${cap}|${Math.round(sup.total)}|${sup.tier}|${at.tier}|${at.reasons.join(",")}`;
    ov.setFleetTip(key, title, rows, r.sx, r.sy - 30 - Math.min(40, r.footPx));
  }

  /** "Mar fechado" / "Só pela costa" note that follows the cursor while the route preview was refused for a closed sea. */
  private cursorNote(): void {
    const ov = this.ov;
    if (!ov) return;
    const p = this.ctx.sim.routePreview;
    const m = ov.mouse;
    if (p && !p.ok && p.reason && CLOSED_SEA_RE.test(p.reason) && Number.isFinite(m.x)) ov.setCursorNote(p.reason.length < 90 ? p.reason : CLOSED_SEA_NOTE, m.x, m.y);
    else if (navyUi()?.closedSea && Number.isFinite(m.x)) ov.setCursorNote(CLOSED_SEA_NOTE, m.x, m.y);
    else if (navyUi()?.openSeaBlock && Number.isFinite(m.x)) ov.setCursorNote(OPEN_SEA_NOTE, m.x, m.y);
    else ov.setCursorNote("", 0, 0);
  }

  dispose(): void {
    for (const k of SHIP_KINDS) this.ships[k].dispose();
    this.wake.dispose();
    this.dash.dispose();
    for (const m of this.mats) m.dispose();
    if (this.ov) releaseMapOverlay(this.canvas);
    this.ov = null;
  }
}

