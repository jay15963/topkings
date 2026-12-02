/**
 * render-armies (docs/M2-SPEC.md §7.2, GDD §7 / §9 "Exércitos"): army miniatures on round bases —
 * 3 to 7 painted figurines by strength (spears, shields, a horn bearer, the standard bearer) dressed
 * by culture style, a heraldic standard painted from the polity's FlagSpec (totemic pennant before
 * ~1500 a.S.), the base rim in the realm's colour (gold filet for the player) — at a FIXED km size
 * (UNIT_BASE_KM × unitScale, ≤ 1.5×). Far out (Atlas, or when the toy is a few px) a screen-space
 * standard pin + parchment strength plate take over (UI symbols, decluttered). March sway/bob, dust
 * and footprints, standards fluttering in the wind, idle breathing, all on uAnimTime. Positions
 * extrapolate along the Catmull-Rom route at speedKmDay × (clockDay − snapshot.day), clamped to
 * MAX_LEAD_DAYS_CONTACT and the next waypoint; corrections ease over ~0.4 s (never a jump, also after
 * an exact-pause rewind). Committed routes (dashed ink ribbons, gold arrowheads), the route preview
 * (a quill stroke drawing itself, coloured segments, day ticks, a destination mark + ETA pennant),
 * the selection ring + ZOC disc, battle bubbles (dust dome, trampled ground, clashing hosts, sparks,
 * smoke when a side breaks). Every drawn unit is registered in ctx.picks each update.
 *
 * M2a-2/3: siege camps (tent rings tightening with progress, trench, campfires blazing at night,
 * smoke, dust on the fall), colonist ox carts, sail boats under embarked hosts (foam wake), Tormenta
 * (storm cloud, rain, lightning over the enemy) and Tremor (cracks racing out, ripples, dust columns).
 *
 * Draw calls: units near, units far, props, decals, routes, fx, domes, pins = 8 (≤ 8). No per-frame
 * allocation on the hot path (records are created when units appear; route ribbons are rebuilt
 * only when the drawn route set changes).
 */
import * as THREE from "three";
import type { FrameInfo, LayerContext, RenderLayer } from "../core/contract";
import { BAND_ATLAS_KM, kmPerPixelAt, project, RENDER_ORDER, UNIT_BASE_KM, UNIT_PIN_FROM_WIDTH_KM, unitScale, unproject, W } from "../core/contract";
import type { ArmyInfo, ArmyRoute, BattleInfo, FlagSpec, PolityInfo, ProdigyKind, RGB, RoutePlan, RouteSegmentKind, SiegeInfo } from "../../sim/types";
import { STAGE_FOOTPRINT_KM } from "../cities/layout";
import { buildPropKit, PROP, PROP_FRAG, PROP_VERT } from "./props";
import { ARMY_FLAG } from "../../sim/types";
import { MAX_LEAD_DAYS_CONTACT } from "../../sim/protocol";
import { packFlag, type PackedFlag } from "./flags";
import { buildDecalGrid, buildDome, buildQuad, buildUnitKit, buildUnitKitFar } from "./geometry";
import { RouteCurve, type CurvePoint } from "./curve";
import { LegSnapper } from "./legs";
import { daysCodes, packCodes, PlateGlyphs, strengthCodes } from "./glyphs";
import { FAKE_POLITIES, WarFake, warFakeMode, type HeroTag } from "./fake";
import { HeroPlates } from "./heroPlates";
import { MapMarks } from "./mapMarks";
import { FleetLayer } from "./fleets";
import type { RascunhoKind } from "../../core/names";
import { BATTLE_CLEAR_FRAC, UNIT_CLEAR_FOOT, UnitClearing } from "./clearing";
import {
  DECAL,
  DECAL_FRAG,
  DECAL_VERT,
  DOME_FRAG,
  DOME_VERT,
  FX,
  FX_FRAG,
  FX_VERT,
  MAX_ROUTES,
  PIN,
  PIN_FRAG,
  PIN_VERT,
  ROUTE_FRAG,
  ROUTE_KIND,
  ROUTE_VERT,
  UNIT_FRAG,
  UNIT_VERT,
} from "./shaders";

/** Screen footprint (CSS px) below which the far kit is drawn. */
const LOD_FAR_PX = 9;
/** Pins fade in as the miniature shrinks below these footprints (CSS px). */
const PIN_IN_PX = 8;
const PIN_OUT_PX = 14;
/** Correction easing time constant (s): ~0.4 s to settle. */
const EASE_TAU = 0.12;
/** Beyond this jump (km) a correction is not eased (a new unit or a teleport). */
const SNAP_KM = 400;
const NEVER = 1e9;
const FX_CAP = 2048;
const SEL_RING_MIN_PX = 17;

interface UnitRec {
  id: number;
  info: ArmyInfo;
  polity: number;
  col: RGB;
  flag: PackedFlag;
  style: number;
  seed: number;
  /** Displayed scene position (x unwrapped, continuous) and heading (rad). */
  x: number;
  z: number;
  heading: number;
  /** Raw target this frame, and the eased correction added to it. */
  tx: number;
  tz: number;
  offX: number;
  offZ: number;
  hasPos: boolean;
  /** km along the committed route currently shown (routes hide the part behind). */
  km: number;
  alpha: number;
  visible: boolean;
  dying: boolean;
  march: number;
  battle: number;
  /** Battle placement (clash side), set each frame. */
  inBattle: boolean;
  bx: number;
  bz: number;
  bHeading: number;
  /** Strength plate chars. */
  plateMen: number;
  plateCodes: number[];
  platePacked: number;
  /** Declutter: kept this round, and the eased pin/plate alpha. */
  keep: boolean;
  pin: number;
  footPx: number;
  y: number;
  selectedAt: number;
  dust: number;
  /**
   * Route rev of the retreat this host is on (0 = none). The sim drops the `retreating` flag after a
   * few days, but a beaten host keeps walking home on the same route: it keeps the routed look and
   * its trail until it arrives or gets a new order (a new rev).
   */
  routRev: number;
  /** Routed or still walking home on its retreat route (updated every frame). */
  rout: boolean;
  bornAt: number;
  /** Declutter scratch: screen position (CSS px) and priority. */
  sx: number;
  sy: number;
  pri: number;
}

interface RouteRec {
  rev: number;
  curve: RouteCurve;
}

interface BattleRec {
  id: number;
  info: BattleInfo;
  x: number;
  z: number;
  startAt: number;
  pulseAt: number;
  pulseReal: number;
  endAt: number;
  days: number;
  axis: number;
  colA: RGB;
  colD: RGB;
  seed: number;
  spark: number;
  smoke: number;
  /** Prodígios seen on this battle: Tormenta side (1 = cast by the attacker → storm over the defender, −1), Tremor start. */
  stormSide: number;
  stormAcc: number;
  boltAt: number;
  tremorAt: number;
  tremorAcc: number;
}

interface SiegeRec {
  id: number;
  info: SiegeInfo;
  x: number;
  z: number;
  startAt: number;
  endAt: number;
  col: RGB;
  seed: number;
  smoke: number;
  tremorAt: number;
  tremorAcc: number;
  fell: boolean;
}

/** A growable instanced batch with named vec4 attributes. */
class Batch {
  readonly geo = new THREE.InstancedBufferGeometry();
  readonly mesh: THREE.Mesh;
  private cap = 0;
  data: Record<string, Float32Array> = {};
  count = 0;

  constructor(
    kit: THREE.BufferGeometry,
    private names: string[],
    mat: THREE.ShaderMaterial,
    order: number,
    name: string,
    initial = 64,
  ) {
    for (const k of Object.keys(kit.attributes)) this.geo.setAttribute(k, kit.getAttribute(k));
    this.geo.setIndex(kit.getIndex());
    this.mesh = new THREE.Mesh(this.geo, mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = order;
    this.mesh.name = name;
    this.ensure(initial);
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
    this.cap = cap;
  }

  begin(): void {
    this.count = 0;
  }

  /** Reserve one instance; returns its float offset (write 4 floats per attribute at it). */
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

function figuresFor(men: number): number {
  return men < 2000 ? 3 : men < 5000 ? 4 : men < 10000 ? 5 : men < 20000 ? 6 : 7;
}

function wrapDelta(d: number): number {
  return d - W * Math.round(d / W);
}

function angleLerp(a: number, b: number, k: number): number {
  let d = b - a;
  d -= Math.PI * 2 * Math.round(d / (Math.PI * 2));
  return a + d * k;
}

const NO_BATTLES: readonly BattleInfo[] = [];
const NO_SIEGES: readonly SiegeInfo[] = [];

const KIND_CODE: Record<RouteSegmentKind, number> = {
  march: ROUTE_KIND.march,
  attrition: ROUTE_KIND.attrition,
  embark: ROUTE_KIND.embark,
  sea: ROUTE_KIND.sea,
  ford: ROUTE_KIND.ford,
  enemyZoc: ROUTE_KIND.enemyZoc,
};

/** Unified per-frame input (the worker's snapshot or the ?warfake feed). */
interface Feed {
  version: number;
  day: number;
  clockDay: number;
  armies: readonly ArmyInfo[];
  routes: readonly ArmyRoute[] | undefined;
  battles: readonly BattleInfo[];
  sieges: readonly SiegeInfo[];
  playerPolity: number;
  selectedArmy: number;
  preview: RoutePlan | null;
  /** M2b: heroes riding with armies, and tamed Rascunho units (by army id). */
  heroes: ReadonlyMap<number, HeroTag>;
  tamed: ReadonlyMap<number, RascunhoKind>;
}

/** Prop drawn for a tamed Rascunho unit, by kind (Lobos-Tormenta, Colosso; any other kind coils as a serpent). */
const TAMED_PROP: Record<RascunhoKind, number> = { lobos: PROP.wolves, colosso: PROP.colosso, serpe: PROP.serpe, vurme: PROP.serpe, ilhamar: PROP.serpe };
/** Footprint multiplier of a tamed unit's toy (the Colosso stands a head above a host; same fixed km rule). */
const TAMED_FOOT: Record<RascunhoKind, number> = { lobos: 1.0, colosso: 1.15, serpe: 1.0, vurme: 1.0, ilhamar: 1.0 };

/** Structural read of the M2b lume snapshot (sim-lume adds `SimSnapshot.lume`; render must not need it). */
interface LumeView {
  heroes?: readonly { armyId: number; name: string; epithet: string; alive: boolean }[];
  rascunhoFates?: readonly { kind: RascunhoKind; state: string; form: string | null; armyId: number }[];
}

class ArmiesLayer implements RenderLayer {
  readonly name = "armies";
  readonly object = new THREE.Group();
  /** Tree clearings under hosts and battle bubbles (vegetation reads them via UNIT_CLEAR_GLSL). */
  readonly clearing = new UnitClearing();
  private ctx: LayerContext;
  private mats: THREE.ShaderMaterial[] = [];
  private near: Batch;
  private far: Batch;
  private decals: Batch;
  private fx: Batch;
  private domes: Batch;
  private pins: Batch;
  /** Tents, colonist carts, boats (props.ts). */
  private props: Batch;
  private sieges = new Map<number, SiegeRec>();
  private routeMesh: THREE.Mesh;
  private routeMat: THREE.ShaderMaterial;
  private routeInfo: THREE.Vector4[] = [];
  private routeHead: THREE.Vector4[] = [];
  private routeKey = 0;
  /** Ford / embark legs re-centred on the drawn river / coastline. */
  private legSnap: LegSnapper;
  /** Drawn route slots: unit id (0 = preview) per slot. */
  private routeSlots: number[] = [];
  private routeSlotCount = 0;
  private glyphs: PlateGlyphs;

  private units = new Map<number, UnitRec>();
  private routes = new Map<number, RouteRec>();
  private battles = new Map<number, BattleRec>();
  private polities = new Map<number, PolityInfo>();
  private lastVersion = -1;
  private lastClockDay = -Infinity;
  private primed = false;
  private lastSelected = 0;
  private selectedAt = -NEVER;
  private preview: RoutePlan | null = null;
  private previewCurve: RouteCurve | null = null;
  private previewAt = -NEVER;
  private previewSerial = 0;
  /** Medallions along the preview (km, ROUTE_KIND code): fords, embark/landing, first attrition, enemy ZOC. */
  private previewMarks: { km: number; kind: number }[] = [];
  private declutterAt = -NEVER;
  private fxHead = 0;
  /** M3 supply: smoke accumulator per starving host (thin grey wisps of a cold, foodless camp). */
  private hungerSmoke = new Map<number, number>();
  private fxDirtyLo = FX_CAP;
  private fxDirtyHi = -1;
  private rng = 0x2545f491;
  private cp: CurvePoint = { x: 0, z: 0, dx: 0, dz: -1 };
  private ll = { lon: 0, lat: 0 };
  private xz = { x: 0, z: 0 };
  private v3 = new THREE.Vector3();
  private codes: number[] = [];
  private fake: WarFake | null = null;
  /** Reused per-frame view of the real snapshot (no allocation per frame). */
  private heroOf = new Map<number, HeroTag>();
  private tamedOf = new Map<number, RascunhoKind>();
  private heroPlates = new HeroPlates();
  /** M5: city nameplates + army badges (attrition bar, flag, reason, colony medallion) on the DOM overlay. */
  private marks: MapMarks;
  private fleets: FleetLayer;
  private feedOut: Feed = { version: 0, day: 0, clockDay: 0, armies: [], routes: undefined, battles: [], sieges: [], playerPolity: 0, selectedArmy: 0, preview: null, heroes: this.heroOf, tamed: this.tamedOf };
  private fakeVersionSeen = -1;
  private stats = { units: 0, near: 0, far: 0, pins: 0, routes: 0, battles: 0 };

  constructor(ctx: LayerContext) {
    this.ctx = ctx;
    this.marks = new MapMarks(ctx);
    this.fleets = new FleetLayer(ctx);
    this.object.name = "armies";
    const fm = warFakeMode();
    this.legSnap = new LegSnapper(ctx.assets);
    if (fm !== null) this.fake = new WarFake(fm, (lon, lat) => ctx.assets.isLand(lon, lat));
    this.glyphs = new PlateGlyphs();
    const base = { ...ctx.uniforms } as unknown as Record<string, THREE.IUniform>;
    const premult: Partial<THREE.ShaderMaterialParameters> = {
      transparent: true,
      depthWrite: false,
      blending: THREE.CustomBlending,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneMinusSrcAlphaFactor,
      blendSrcAlpha: THREE.OneFactor,
      blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
    };
    const mk = (vert: string, frag: string, extra: Record<string, THREE.IUniform>, opts: Partial<THREE.ShaderMaterialParameters> = {}) => {
      const m = new THREE.ShaderMaterial({ uniforms: { ...base, ...extra }, vertexShader: vert, fragmentShader: frag, ...opts });
      this.mats.push(m);
      return m;
    };
    const unitMat = mk(UNIT_VERT, UNIT_FRAG, {}, { side: THREE.DoubleSide });
    const U = ["iA", "iB", "iC", "iD", "iE"];
    this.near = new Batch(buildUnitKit(), U, unitMat, RENDER_ORDER.armies, "armies.near");
    this.far = new Batch(buildUnitKitFar(), U, unitMat, RENDER_ORDER.armies, "armies.far");
    const propMat = mk(PROP_VERT, PROP_FRAG, {}, { side: THREE.DoubleSide });
    this.props = new Batch(buildPropKit(), ["iA", "iB", "iC"], propMat, RENDER_ORDER.armies, "armies.props", 64);
    const decalMat = mk(DECAL_VERT, DECAL_FRAG, {}, { ...premult, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 });
    this.decals = new Batch(buildDecalGrid(8), ["iA", "iB", "iC"], decalMat, RENDER_ORDER.routes - 0.5, "armies.decals", 128);
    const fxMat = mk(FX_VERT, FX_FRAG, {}, premult);
    this.fx = new Batch(buildQuad(), ["iA", "iB", "iC"], fxMat, RENDER_ORDER.armies + 1, "armies.fx", FX_CAP);
    for (let i = 0; i < FX_CAP; i++) {
      set4(this.fx.data.iA, i * 4, 0, 0, 0, -NEVER);
      set4(this.fx.data.iB, i * 4, 0, 0, 0, 1);
    }
    this.fx.count = FX_CAP;
    this.fx.commit();
    const domeMat = mk(DOME_VERT, DOME_FRAG, {}, premult);
    this.domes = new Batch(buildDome(), ["iA", "iB", "iC", "iD"], domeMat, RENDER_ORDER.battleFx, "armies.domes", 8);
    const pinMat = mk(PIN_VERT, PIN_FRAG, { tGlyphs: { value: this.glyphs.texture } }, { ...premult, depthTest: false });
    this.pins = new Batch(buildQuad(), ["iA", "iB", "iC", "iD", "iE"], pinMat, RENDER_ORDER.labels - 1, "armies.pins", 128);
    for (let i = 0; i < MAX_ROUTES; i++) {
      this.routeInfo.push(new THREE.Vector4());
      this.routeHead.push(new THREE.Vector4());
    }
    this.routeMat = mk(ROUTE_VERT, ROUTE_FRAG, { uRouteInfo: { value: this.routeInfo }, uRouteHead: { value: this.routeHead } }, {
      ...premult,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -4,
    });
    this.routeMesh = new THREE.Mesh(new THREE.BufferGeometry(), this.routeMat);
    this.routeMesh.frustumCulled = false;
    this.routeMesh.renderOrder = RENDER_ORDER.routes;
    this.routeMesh.name = "armies.routes";
    this.routeMesh.visible = false;
    for (const m of [this.decals.mesh, this.routeMesh, this.near.mesh, this.far.mesh, this.props.mesh, this.fx.mesh, this.domes.mesh, this.pins.mesh]) this.object.add(m);
    this.object.add(this.heroPlates.object);
    this.object.add(this.fleets.object);
    if (typeof window !== "undefined" && process.env.NODE_ENV !== "production") {
      (window as unknown as Record<string, unknown>).__topkingsArmies = {
        stats: () => ({
          ...this.stats,
          drawCalls: this.object.children.filter((c) => c.visible).length,
          trisNearKit: (this.near.geo.getIndex()?.count ?? 0) / 3,
          trisFarKit: (this.far.geo.getIndex()?.count ?? 0) / 3,
        }),
        unit: (id: number) => {
          const u = this.units.get(id);
          if (!u) return null;
          const ll = unproject(u.x, u.z);
          return { lon: ll.lon, lat: ll.lat, x: u.x, z: u.z, km: u.km, alpha: u.alpha, footPx: u.footPx, pin: u.pin, heading: u.heading };
        },
      };
    }
  }

  // ------------------------------------------------------------------ input

  private readFeed(f: FrameInfo): Feed | null {
    const sim = this.ctx.sim;
    if (this.fake) {
      const fr = this.fake.frame(f.uniforms.uAnimTime.value, sim.selectedArmy, sim.routePreview);
      if (fr.version !== this.fakeVersionSeen) {
        this.fakeVersionSeen = fr.version;
        this.polities.clear();
      }
      return fr;
    }
    const s = sim.snapshot;
    if (!s || !s.armies) return null;
    if (sim.version !== this.lastVersion) {
      this.polities.clear();
      for (const p of s.polities) this.polities.set(p.id, p);
      // M2b: heroes and tamed units (absent until sim-lume publishes them)
      this.heroOf.clear();
      this.tamedOf.clear();
      const lume = (s as unknown as { lume?: LumeView | null }).lume;
      if (lume) {
        for (const h of lume.heroes ?? []) if (h.alive && h.armyId) this.heroOf.set(h.armyId, { name: h.name, epithet: h.epithet });
        for (const t of lume.rascunhoFates ?? []) if (t.state === "tamed" && t.form === "unit" && t.armyId) this.tamedOf.set(t.armyId, t.kind);
      }
    }
    const fd = this.feedOut;
    fd.version = sim.version;
    fd.day = s.day;
    fd.clockDay = sim.clockDay;
    fd.armies = s.armies;
    fd.routes = s.armyRoutes;
    fd.battles = s.battles ?? NO_BATTLES;
    fd.sieges = s.sieges ?? NO_SIEGES;
    fd.playerPolity = sim.playerPolity;
    fd.selectedArmy = sim.selectedArmy;
    fd.preview = sim.routePreview;
    return fd;
  }

  private polityLook(id: number): { color: RGB; flag: FlagSpec | null; style: number } {
    const fp = FAKE_POLITIES.get(id);
    if (fp) return { color: fp.color, flag: fp.flag, style: fp.style };
    const p = this.polities.get(id);
    if (p) return { color: p.color, flag: p.flag, style: -1 };
    return { color: [150, 140, 130], flag: null, style: -1 };
  }

  /** Culture style of a unit: its home settlement's style (else the realm capital's, else a hash). */
  private styleFor(a: ArmyInfo, fallback: number): number {
    if (fallback >= 0) return fallback;
    const s = this.ctx.sim.snapshot?.settlements;
    if (s) {
      const want = a.homeSettlementId || this.polities.get(a.polityId)?.capitalId || 0;
      if (want) for (let i = 0; i < s.count; i++) if (s.id[i] === want) return s.style[i];
    }
    return (a.polityId * 7) % 6;
  }

  private sync(feed: Feed, now: number): void {
    // routes first (units read them)
    if (feed.routes) for (const r of feed.routes) this.routes.set(r.armyId, { rev: r.rev, curve: new RouteCurve(r.plan) });
    const seen = new Set<number>();
    for (const a of feed.armies) {
      seen.add(a.id);
      let u = this.units.get(a.id);
      const look = this.polityLook(a.polityId);
      if (!u) {
        u = {
          id: a.id,
          info: a,
          polity: a.polityId,
          col: look.color,
          flag: [0, 0, 0, 0],
          style: this.styleFor(a, look.style),
          seed: ((a.id * 0.618034) % 1) + 0.01,
          x: 0,
          z: 0,
          heading: (a.headingDeg * Math.PI) / 180,
          tx: 0,
          tz: 0,
          offX: 0,
          offZ: 0,
          hasPos: false,
          km: 0,
          alpha: 0,
          visible: false,
          dying: false,
          march: 0,
          battle: 0,
          inBattle: false,
          bx: 0,
          bz: 0,
          bHeading: 0,
          plateMen: -1,
          plateCodes: [],
          platePacked: 0,
          keep: false,
          pin: 0,
          footPx: 0,
          y: 0,
          selectedAt: -NEVER,
          dust: 0,
          routRev: 0,
          rout: false,
          bornAt: this.primed ? now : -NEVER,
          sx: 0,
          sy: 0,
          pri: 0,
        };
        this.units.set(a.id, u);
      }
      u.info = a;
      u.dying = false;
      u.col = look.color;
      packFlag(look.flag, u.flag);
      if (u.polity !== a.polityId) {
        u.polity = a.polityId;
        u.style = this.styleFor(a, look.style);
      }
    }
    for (const [id, u] of this.units) if (!seen.has(id)) u.dying = true;
    // routes of dead units
    for (const id of this.routes.keys()) if (!this.units.has(id)) this.routes.delete(id);
    this.syncBattles(feed, now);
    this.syncSieges(feed, now);
    this.primed = true;
  }

  private syncBattles(feed: Feed, now: number): void {
    const live = new Set<number>();
    for (const b of feed.battles) {
      live.add(b.id);
      let r = this.battles.get(b.id);
      project(b.lon, b.lat, this.xz);
      if (!r) {
        const ca = this.polityLook(b.attacker.polityIds[0] ?? 0).color;
        const cd = this.polityLook(b.defender.polityIds[0] ?? 0).color;
        r = {
          id: b.id,
          info: b,
          x: this.xz.x,
          z: this.xz.z,
          startAt: now,
          pulseAt: now,
          pulseReal: this.ctx.uniforms.uRealTime.value,
          endAt: NEVER,
          days: b.days,
          axis: 0,
          colA: ca,
          colD: cd,
          seed: (b.id * 0.37) % 1,
          spark: 0,
          smoke: 0,
          stormSide: 0,
          stormAcc: 0,
          boltAt: now,
          tremorAt: NEVER,
          tremorAcc: 0,
        };
        this.battles.set(b.id, r);
      }
      r.info = b;
      if (b.days !== r.days) {
        r.days = b.days;
        r.pulseAt = now;
        r.pulseReal = this.ctx.uniforms.uRealTime.value;
        this.burst(r);
      }
      if (b.state === "ended" && r.endAt === NEVER) r.endAt = now;
      const pa: ProdigyKind | null = b.attacker.prodigy;
      const pd: ProdigyKind | null = b.defender.prodigy;
      r.stormSide = pa === "tormenta" ? 1 : pd === "tormenta" ? -1 : 0;
      if (pa === "tremor" || pd === "tremor") {
        if (r.tremorAt === NEVER) r.tremorAt = now;
      } else r.tremorAt = NEVER;
    }
    for (const r of this.battles.values()) if (!live.has(r.id) && r.endAt === NEVER) r.endAt = now;
  }

  private syncSieges(feed: Feed, now: number): void {
    const live = new Set<number>();
    for (const sg of feed.sieges) {
      live.add(sg.id);
      let r = this.sieges.get(sg.id);
      if (!r) {
        project(sg.lon, sg.lat, this.xz);
        r = {
          id: sg.id,
          info: sg,
          x: this.xz.x,
          z: this.xz.z,
          startAt: this.primed ? now : now - 10,
          endAt: NEVER,
          col: this.polityLook(sg.besiegerPolity).color,
          seed: ((sg.id * 0.731) % 1) + 0.01,
          smoke: 0,
          tremorAt: NEVER,
          tremorAcc: 0,
          fell: false,
        };
        this.sieges.set(sg.id, r);
      }
      r.info = sg;
      if (sg.prodigy === "tremor") {
        if (r.tremorAt === NEVER) r.tremorAt = now;
      } else r.tremorAt = NEVER; // cleared: a later Tremor plays again
      if ((sg.state === "fallen" || sg.state === "lifted") && r.endAt === NEVER) {
        r.endAt = now;
        if (sg.state === "fallen" && !r.fell) {
          r.fell = true;
          const rad = STAGE_FOOTPRINT_KM[sg.stage] ?? 5;
          for (let k = 0; k < 16; k++) {
            const a = this.rand() * Math.PI * 2;
            const d = this.rand() * rad * 0.4;
            this.spawn(r.x + Math.cos(a) * d, r.z + Math.sin(a) * d, 0, Math.cos(a) * rad * 0.1, Math.sin(a) * rad * 0.1, 0.05, 2.6, rad * 0.15, rad * 0.5, FX.battleDust, now);
          }
          this.spawn(r.x, r.z, 0, 0, 0, 0, 1.4, rad * 0.3, rad * 1.4, FX.ring, now);
        }
      }
    }
    for (const r of this.sieges.values()) if (!live.has(r.id) && r.endAt === NEVER) r.endAt = now;
  }

  /** Tremor: the crack decal + dust columns rising along the ripples. */
  private tremorFx(x: number, z: number, radKm: number, at: number, acc: { tremorAcc: number }, now: number, animDt: number, alpha: number): void {
    const since = now - at;
    if (since > 9) return;
    const o = this.decals.next();
    set4(this.decals.data.iA, o, x, z, radKm, 0.7);
    set4(this.decals.data.iB, o, DECAL.tremor, at, 0, 0);
    set4(this.decals.data.iC, o, 0, 0, 0, alpha);
    if (animDt > 0 && since < 5) {
      acc.tremorAcc += animDt * 16;
      while (acc.tremorAcc >= 1) {
        acc.tremorAcc -= 1;
        const a = this.rand() * Math.PI * 2;
        const d = Math.min(1, since * 0.55) * Math.sqrt(this.rand()) * radKm;
        this.spawn(x + Math.cos(a) * d, z + Math.sin(a) * d, 0, Math.cos(a) * radKm * 0.01, Math.sin(a) * radKm * 0.01, 0.12 + this.rand() * 0.1, 2 + this.rand(), radKm * 0.04, radKm * (0.1 + this.rand() * 0.06), FX.battleDust, now);
      }
    }
  }

  /** Tormenta: a dark cloud over the target with rain streaks and lightning to the ground. */
  private stormFx(b: BattleRec, footKm: number, now: number, animDt: number, exag: number, alpha: number): void {
    const rad = b.info.radiusKm;
    const sgn = -b.stormSide; // over the side that did NOT cast it
    const cx = b.x + Math.sin(b.axis) * sgn * footKm * 0.6;
    const cz = b.z - Math.cos(b.axis) * sgn * footKm * 0.6;
    const sr = Math.max(rad * 0.45, footKm * 1.6);
    const lift = sr * 0.35;
    const so = this.decals.next();
    set4(this.decals.data.iA, so, cx, cz, sr * 1.2, 0);
    set4(this.decals.data.iB, so, DECAL.shadow, 0, 0, 0);
    set4(this.decals.data.iC, so, 0, 0, 0, alpha);
    if (animDt <= 0) return;
    const w = this.ctx.uniforms.uWind.value;
    b.stormAcc += animDt * 70;
    while (b.stormAcc >= 1) {
      b.stormAcc -= 1;
      const a = this.rand() * Math.PI * 2;
      const d = Math.sqrt(this.rand()) * sr;
      const px = cx + Math.cos(a) * d;
      const pz = cz + Math.sin(a) * d;
      if (this.rand() < 0.12) {
        this.spawn(px, pz, lift * (0.9 + this.rand() * 0.3), w.x * sr * 0.02, w.y * sr * 0.02, 0, 3.5 + this.rand() * 1.5, sr * 0.3, sr * (0.45 + this.rand() * 0.2), FX.stormCloud, now);
      } else {
        const len = lift * exag * 0.07;
        this.spawn(px, pz, lift * 0.85, -sr * 0.03, sr * 0.02, -lift * 1.6, 0.55, len, len, FX.rain, now);
      }
    }
    if (now - b.boltAt > 0.6 + ((b.seed * 7 + now) % 1) * 1.1) {
      b.boltAt = now;
      const a = this.rand() * Math.PI * 2;
      const d = Math.sqrt(this.rand()) * sr * 0.7;
      const px = cx + Math.cos(a) * d;
      const pz = cz + Math.sin(a) * d;
      const h = lift * exag * 0.5;
      this.spawn(px, pz, 0, 0, 0, 0, 0.35, h, h, FX.lightning, now);
      this.spawn(px, pz, 0, 0, 0, 0, 0.5, sr * 0.05, sr * 0.3, FX.ring, now);
    }
  }

  // ------------------------------------------------------------------ fx

  private rand(): number {
    this.rng = (this.rng * 1664525 + 1013904223) >>> 0;
    return this.rng / 4294967296;
  }

  private spawn(x: number, z: number, lift: number, vx: number, vz: number, vy: number, life: number, s0: number, s1: number, type: number, now: number): void {
    const i = this.fxHead;
    this.fxHead = (this.fxHead + 1) % FX_CAP;
    const o = i * 4;
    set4(this.fx.data.iA, o, x, z, lift, now);
    set4(this.fx.data.iB, o, vx, vz, vy, life);
    set4(this.fx.data.iC, o, s0, s1, type, this.rand());
    if (i < this.fxDirtyLo) this.fxDirtyLo = i;
    if (i > this.fxDirtyHi) this.fxDirtyHi = i;
  }

  private burst(r: BattleRec): void {
    const now = this.ctx.uniforms.uAnimTime.value;
    const rad = r.info.radiusKm;
    for (let k = 0; k < 14; k++) {
      const a = this.rand() * Math.PI * 2;
      const d = this.rand() * rad * 0.2;
      this.spawn(r.x + Math.cos(a) * d, r.z + Math.sin(a) * d, 0.05, Math.cos(a) * rad * 0.08, Math.sin(a) * rad * 0.08, 0.25 + this.rand() * 0.3, 0.7, rad * 0.025, rad * 0.01, FX.spark, now);
    }
    this.spawn(r.x, r.z, 0, 0, 0, 0, 1.1, rad * 0.2, rad * 0.9, FX.ring, now);
  }

  private commitFx(): void {
    const a = this.fx.geo.getAttribute("iA") as THREE.InstancedBufferAttribute;
    const b = this.fx.geo.getAttribute("iB") as THREE.InstancedBufferAttribute;
    const c = this.fx.geo.getAttribute("iC") as THREE.InstancedBufferAttribute;
    if (this.fxDirtyHi < this.fxDirtyLo) return;
    for (const at of [a, b, c]) {
      at.clearUpdateRanges();
      at.addUpdateRange(this.fxDirtyLo * 4, (this.fxDirtyHi - this.fxDirtyLo + 1) * 4);
      at.needsUpdate = true;
    }
    this.fxDirtyLo = FX_CAP;
    this.fxDirtyHi = -1;
  }

  // ------------------------------------------------------------------ per frame

  update(f: FrameInfo): void {
    const feed = this.readFeed(f);
    const u = f.uniforms;
    const now = u.uAnimTime.value;
    const real = u.uRealTime.value;
    const picks = this.ctx.picks;
    picks.begin();
    // render-navy (M5 Passada B): fleets on the water (own picks: −fleetId)
    const anyFleet = this.fleets.update(f, picks);
    if (!anyFleet && !feed && this.units.size === 0 && this.battles.size === 0 && this.sieges.size === 0) {
      this.object.visible = false;
      this.clearing.begin(0, 0);
      this.publishClearing(f);
      this.marks.update(f, NO_MARK_UNITS, this.ctx.sim.playerPolity, 0);
      return;
    }
    this.object.visible = true;
    let discontinuity = false;
    if (feed && feed.version !== this.lastVersion) {
      this.lastVersion = feed.version;
      this.sync(feed, now);
      discontinuity = true;
    }
    if (!feed) for (const r of this.units.values()) r.dying = true;
    const clockDay = feed ? feed.clockDay : this.lastClockDay;
    if (clockDay < this.lastClockDay - 1e-6) discontinuity = true; // exact-pause rewind
    // game days per real second this frame (0 paused): a running host's dust is carried along with it
    const dayRate = !(f.dt > 0) || !Number.isFinite(this.lastClockDay) ? 0 : Math.max(0, Math.min(40, (clockDay - this.lastClockDay) / f.dt));
    this.lastClockDay = clockDay;
    const snapDay = feed ? feed.day : 0;
    const player = feed?.playerPolity ?? 0;
    const selected = feed?.selectedArmy ?? 0;
    if (selected !== this.lastSelected) {
      this.lastSelected = selected;
      this.selectedAt = real;
    }
    const preview = feed?.preview ?? null;
    if (preview !== this.preview) {
      this.preview = preview;
      this.previewCurve = preview && preview.ok && preview.points.length >= 2 ? new RouteCurve(preview) : null;
      this.previewAt = real;
      this.previewSerial++;
      this.previewMarks = this.previewCurve && preview ? routeMarks(preview, this.legSnap.legs(preview, this.previewCurve).marks) : [];
    }

    const view = f.view;
    const widthKm = view.widthKm;
    const footKm = UNIT_BASE_KM * unitScale(widthKm);
    const miniFade = 1 - smooth(UNIT_PIN_FROM_WIDTH_KM * 0.82, UNIT_PIN_FROM_WIDTH_KM, widthKm);
    const ease = 1 - Math.exp(-f.dt / EASE_TAU);
    const animDt = f.animDt;
    const exag = u.uExaggeration.value;

    // ---- battle placement: the founding hosts meet at the bubble's centre, facing each other
    for (const b of this.battles.values()) {
      if (b.endAt !== NEVER) continue;
      const info = b.info;
      let ax = 0;
      let az = 0;
      for (const id of info.attacker.armyIds) {
        const r = this.units.get(id);
        if (r) {
          project(r.info.lon, r.info.lat, this.xz);
          ax += wrapDelta(this.xz.x - b.x);
          az += this.xz.z - b.z;
        }
      }
      for (const id of info.defender.armyIds) {
        const r = this.units.get(id);
        if (r) {
          project(r.info.lon, r.info.lat, this.xz);
          ax -= wrapDelta(this.xz.x - b.x);
          az -= this.xz.z - b.z;
        }
      }
      const l = Math.hypot(ax, az);
      if (l > 1e-6) b.axis = Math.atan2(ax / l, -az / l);
      this.placeSide(b, info.attacker.armyIds, 1, footKm);
      this.placeSide(b, info.defender.armyIds, -1, footKm);
    }

    // ---- units
    this.clearing.begin(view.centerX, view.centerZ);
    this.near.begin();
    this.far.begin();
    this.decals.begin();
    this.props.begin();
    this.heroPlates.begin();
    let nUnits = 0;
    for (const [id, r] of this.units) {
      const a = r.info;
      const own = player !== 0 && a.polityId === player;
      r.visible = !r.dying && (own || a.seen);
      // alpha: rise when shown, sink when hidden or gone
      const target = r.visible ? 1 : 0;
      r.alpha += (target - r.alpha) * Math.min(1, f.dt / 0.35);
      if (Math.abs(target - r.alpha) < 0.002) r.alpha = target;
      if (r.dying && r.alpha <= 0.002) {
        this.units.delete(id);
        this.hungerSmoke.delete(id);
        r.inBattle = false;
        continue;
      }
      // raw target position
      let tx: number;
      let tz: number;
      let th = r.heading;
      const route = this.routes.get(id);
      const moving = (a.flags & ARMY_FLAG.moving) !== 0 && a.speedKmDay > 0;
      let onRoute: RouteCurve | null = null;
      let rdx = 0;
      let rdz = 0;
      if (r.inBattle && (a.flags & ARMY_FLAG.inBattle) !== 0) {
        tx = r.bx;
        tz = r.bz;
        th = r.bHeading;
      } else if (route && route.rev === a.routeRev && a.routeRev !== 0) {
        const c = route.curve;
        let km = a.routeKm;
        if (moving) {
          const lead = Math.max(0, Math.min(MAX_LEAD_DAYS_CONTACT, clockDay - snapDay));
          km = Math.min(km + a.speedKmDay * lead, c.nextWaypointKm(a.routeKm), c.totalKm);
        }
        r.km = km;
        c.at(km, this.cp);
        tx = this.cp.x;
        tz = this.cp.z;
        onRoute = c;
        rdx = this.cp.dx;
        rdz = this.cp.dz;
        if (moving) th = Math.atan2(this.cp.dx, -this.cp.dz);
      } else {
        project(a.lon, a.lat, this.xz);
        tx = this.xz.x;
        tz = this.xz.z;
        if (!r.hasPos || !moving) th = (a.headingDeg * Math.PI) / 180;
      }
      r.inBattle = false;
      if (!r.hasPos) {
        r.hasPos = true;
        r.x = tx;
        r.z = tz;
        r.heading = th;
        r.offX = r.offZ = 0;
        if (this.primed && r.bornAt === now) this.raiseFx(tx, tz, footKm, now);
      } else if (discontinuity || Math.abs(wrapDelta(tx - r.tx)) > SNAP_KM * 0.25 || Math.abs(tz - r.tz) > SNAP_KM * 0.25) {
        // a new snapshot (or a rewind): keep what is on screen, ease the difference away
        r.offX = wrapDelta(r.x - tx);
        r.offZ = r.z - tz;
        if (Math.hypot(r.offX, r.offZ) > SNAP_KM) r.offX = r.offZ = 0;
      }
      r.tx = tx;
      r.tz = tz;
      r.offX -= r.offX * ease;
      r.offZ -= r.offZ * ease;
      r.x = tx + r.offX;
      r.z = tz + r.offZ;
      // the trail starts under the toy as drawn (the eased correction shifts it along the route)
      if (onRoute) r.km = Math.max(0, Math.min(onRoute.totalKm, r.km + r.offX * rdx + r.offZ * rdz));
      r.heading = angleLerp(r.heading, th, Math.min(1, f.dt * 5));
      // routed, or still homebound on the retreat route
      if (a.flags & ARMY_FLAG.retreating) r.routRev = a.routeRev;
      else if (a.routeRev !== r.routRev || !(a.flags & ARMY_FLAG.moving)) r.routRev = 0;
      r.rout = (a.flags & ARMY_FLAG.retreating) !== 0 || (r.routRev !== 0 && (a.flags & ARMY_FLAG.moving) !== 0);
      const marchT = moving && !(a.flags & ARMY_FLAG.inBattle) ? 1 : 0;
      r.march += (marchT - r.march) * Math.min(1, f.dt * 2.5);
      const battleT = a.flags & ARMY_FLAG.inBattle ? 1 : 0;
      r.battle += (battleT - r.battle) * Math.min(1, f.dt * 2.5);
      if (r.alpha <= 0.002) continue;
      nUnits++;
      // ground + screen footprint
      unproject(r.x, r.z, this.ll);
      r.y = Math.max(0, this.ctx.assets.groundKmAt(this.ll.lon, this.ll.lat, widthKm, u.uSeabedScale.value)) * exag;
      const xn = r.x + W * Math.round((view.centerX - r.x) / W);
      r.footPx = footKm / Math.max(1e-6, kmPerPixelAt(f, xn, r.y, r.z));
      const sel = id === selected;
      if (sel && r.selectedAt !== this.selectedAt) r.selectedAt = this.selectedAt;
      // off screen: nothing to draw or pick (pins are handled by the declutter)
      const vb = view.visibleBoundsXZ;
      const m = Math.max(footKm * 3, (sel ? a.zocKm : 0) + footKm);
      if (xn < vb.minX - m || xn > vb.maxX + m || r.z < vb.minZ - m || r.z > vb.maxZ + m) continue;
      // picks (screen-space radius; the copy nearest the view centre)
      // (lifted to the toy's middle, so a tap on the figures or the standard lands too)
      if (r.visible && r.alpha > 0.3) picks.add(id, xn, r.y + footKm * 0.2 * Math.min(1.3, Math.max(0.82, exag / 9)) * miniFade, r.z);
      // the miniature
      const rise = easeOutBack(r.alpha) * miniFade;
      // embarked: the sim's flag, or a host crossing water (the toy rides a small sail boat)
      const boat = a.kind === "army" && ((a.flags & ARMY_FLAG.embarked) !== 0 || !this.ctx.assets.isLand(this.ll.lon, this.ll.lat));
      const tamedKind = feed?.tamed.get(id);
      const hero = feed?.heroes.get(id);
      if (rise > 0.002 && r.footPx > 0.8 && tamedKind !== undefined && !boat) {
        // a tamed Rascunho: its own animated toy instead of the figurines
        const po = this.props.next();
        set4(this.props.data.iA, po, r.x, r.z, r.heading, footKm * TAMED_FOOT[tamedKind]);
        set4(this.props.data.iB, po, r.col[0] / 255, r.col[1] / 255, r.col[2] / 255, TAMED_PROP[tamedKind]);
        set4(this.props.data.iC, po, r.seed, Math.max(0.003, rise), r.march, own ? 1 : 0);
      }
      if (rise > 0.002 && r.footPx > 0.8 && hero) {
        // the hero's standard: a tall gold-trimmed banner beside the host (or the beast)
        const fx = Math.sin(r.heading);
        const fz = -Math.cos(r.heading);
        const sx = r.x + -fz * footKm * 0.36 - fx * footKm * 0.22;
        const sz = r.z + fx * footKm * 0.36 - fz * footKm * 0.22;
        const po = this.props.next();
        set4(this.props.data.iA, po, sx, sz, r.heading + Math.PI / 2, footKm);
        set4(this.props.data.iB, po, r.col[0] / 255, r.col[1] / 255, r.col[2] / 255, PROP.standard);
        set4(this.props.data.iC, po, r.seed, Math.max(0.003, rise), r.march, own ? 1 : 0);
        // the name plate floats over the finial (screen px), once the toy is big enough to read
        const want = r.visible ? smooth(10, 18, r.footPx) * miniFade : 0;
        if (want > 0.01) {
          const vm = footKm * Math.min(1.3, Math.max(0.82, exag / 9)) * rise;
          const sxn = sx + W * Math.round((view.centerX - sx) / W);
          const kpp = kmPerPixelAt(f, sxn, r.y + vm * 1.4, sz);
          this.heroPlates.place(id, hero.name, hero.epithet, r.col, sxn, r.y + vm * 1.4 + kpp * 4, sz, kpp, want, f.dt);
        }
      }
      // M3 supply: a host cut off from its supply line (starving) trails a thin, grey hunger smoke
      if ((a.flags & ARMY_FLAG.starving) !== 0 && animDt > 0 && r.visible && r.footPx > 3 && rise > 0.3) {
        let acc = (this.hungerSmoke.get(id) ?? 0) + animDt * 1.4;
        const now = u.uAnimTime.value;
        const wind = u.uWind.value;
        while (acc >= 1) {
          acc -= 1;
          const ang = this.rand() * Math.PI * 2;
          const d = footKm * (0.08 + 0.22 * this.rand());
          this.spawn(r.x + Math.cos(ang) * d, r.z + Math.sin(ang) * d, 0.02, wind.x * footKm * 0.12, wind.y * footKm * 0.12, 0.03 + this.rand() * 0.02, 3.5 + this.rand() * 2, footKm * 0.05, footKm * 0.32, FX.smoke, now);
        }
        this.hungerSmoke.set(id, acc);
      } else if (this.hungerSmoke.size && this.hungerSmoke.has(id)) this.hungerSmoke.delete(id);
      if (rise > 0.002 && r.footPx > 0.8 && (tamedKind === undefined || boat)) {
        const b = r.footPx < LOD_FAR_PX ? this.far : this.near;
        const o = b.next();
        const d = b.data;
        let bits = 0;
        if (own) bits += 1;
        if (sel) bits += 2;
        if (a.kind === "colonists") bits += 4;
        if (a.flags & ARMY_FLAG.inBattle) bits += 16;
        if (a.flags & ARMY_FLAG.starving) bits += 32;
        if (r.rout) bits += 64;
        if (boat) bits += 128;
        set4(d.iA, o, r.x, r.z, r.heading, footKm);
        set4(d.iB, o, r.col[0] / 255, r.col[1] / 255, r.col[2] / 255, bits);
        set4(d.iC, o, a.kind === "colonists" ? 4 : figuresFor(a.men), r.style, r.seed, r.march);
        set4(d.iD, o, r.flag[0], r.flag[1], r.flag[2], r.flag[3]);
        set4(d.iE, o, r.battle, Math.max(0.003, rise), r.selectedAt, 0);
        // props: the boat under an embarked host, the ox cart trailing a colonist column
        if (boat || a.kind === "colonists") {
          const po = this.props.next();
          const pd = this.props.data;
          const fx = Math.sin(r.heading);
          const fz = -Math.cos(r.heading);
          if (boat) set4(pd.iA, po, r.x, r.z, r.heading, footKm * 1.05);
          else set4(pd.iA, po, r.x - fx * footKm * 0.6, r.z - fz * footKm * 0.6, r.heading, footKm * 0.7);
          set4(pd.iB, po, r.col[0] / 255, r.col[1] / 255, r.col[2] / 255, boat ? PROP.boat : PROP.cart);
          set4(pd.iC, po, r.seed, Math.max(0.003, rise), r.march, own ? 1 : 0);
          // a foam wake behind a boat under way
          if (boat && animDt > 0 && r.march > 0.1 && r.footPx > 3) {
            r.dust += animDt * 7 * r.march;
            while (r.dust >= 1) {
              r.dust -= 1;
              const side = (this.rand() - 0.5) * footKm * 0.25;
              this.spawn(r.x - fx * footKm * 0.6 - fz * side, r.z - fz * footKm * 0.6 + fx * side, 0, -fz * footKm * 0.08 * Math.sign(side), fx * footKm * 0.08 * Math.sign(side), 0, 2.2, footKm * 0.1, footKm * 0.45, FX.foam, now);
            }
          }
        }
        // trees part around the base (only once the toy is big enough for trees to crowd it)
        if (r.footPx > 2) this.clearing.add(r.x, r.z, footKm * UNIT_CLEAR_FOOT, rise * smooth(2, 5, r.footPx));
        // contact shadow
        const so = this.decals.next();
        set4(this.decals.data.iA, so, r.x + footKm * 0.07, r.z + footKm * 0.06, footKm * 0.62, 0);
        set4(this.decals.data.iB, so, DECAL.shadow, 0, 0, 0);
        set4(this.decals.data.iC, so, 0, 0, 0, rise);
        // footprints behind a marching host
        if (r.march > 0.05 && r.footPx > 4 && !boat) {
          const hl = footKm * 1.2;
          const fx = Math.sin(r.heading);
          const fz = -Math.cos(r.heading);
          const to = this.decals.next();
          set4(this.decals.data.iA, to, r.x - fx * (footKm * 0.45 + hl), r.z - fz * (footKm * 0.45 + hl), hl, r.heading);
          set4(this.decals.data.iB, to, DECAL.trail, 0, 0.3, 0);
          set4(this.decals.data.iC, to, 0, 0, 0, r.march * rise);
        }
        // march dust (a routed host raises a thick, long-lived cloud: it is running)
        const rout = r.rout;
        if (animDt > 0 && !boat && r.march > 0.1 && r.footPx > (rout ? 2 : 3)) {
          r.dust += animDt * (rout ? 18 : 5) * r.march;
          const big = rout ? 1.6 : 1;
          // a routed host's plume is floored in screen px, so the flight reads at the regional zoom too
          const minKm = rout ? f.view.kmPerPixel : 0;
          while (r.dust >= 1) {
            r.dust -= 1;
            const fx = Math.sin(r.heading);
            const fz = -Math.cos(r.heading);
            // a routed plume hugs the running host (carried at most of its ground speed, it trails a few km)
            const carry = rout ? 0.85 * a.speedKmDay * dayRate * r.march : 0;
            const side = (this.rand() - 0.5) * footKm * (rout ? 1.2 : 0.9);
            const back = footKm * (0.3 + this.rand() * (rout ? 0.6 : 0.35));
            this.spawn(
              r.x - fx * back - fz * side,
              r.z - fz * back + fx * side,
              0.0,
              fx * carry - fx * footKm * (rout ? 0.2 : 0.12) + (this.rand() - 0.5) * footKm * 0.1,
              fz * carry - fz * footKm * (rout ? 0.2 : 0.12) + (this.rand() - 0.5) * footKm * 0.1,
              (0.012 + this.rand() * 0.02) * big,
              (1.1 + this.rand() * 0.6) * big,
              Math.max(footKm * 0.1, minKm * 4),
              Math.max(footKm * (0.24 + this.rand() * 0.12) * big, minKm * (9 + this.rand() * 5)),
              rout ? FX.routDust : FX.dust,
              now,
            );
          }
        }
      }
      // selection ring + ZOC disc
      if (sel && r.visible) {
        const zo = this.decals.next();
        set4(this.decals.data.iA, zo, r.x, r.z, Math.max(a.zocKm, footKm * 2), 0);
        set4(this.decals.data.iB, zo, DECAL.zoc, this.selectedAt, 0, 0);
        set4(this.decals.data.iC, zo, r.col[0] / 255, r.col[1] / 255, r.col[2] / 255, r.alpha);
        const ro = this.decals.next();
        set4(this.decals.data.iA, ro, r.x, r.z, footKm * 0.72, 0);
        set4(this.decals.data.iB, ro, DECAL.ring, this.selectedAt, 0, SEL_RING_MIN_PX);
        set4(this.decals.data.iC, ro, 1, 0.8, 0.4, r.alpha);
      }
    }

    // ---- battles: trampled ground, dome, dust, sparks, smoke
    this.domes.begin();
    let nBattles = 0;
    for (const [id, b] of this.battles) {
      const ended = b.endAt !== NEVER;
      if (ended && now - b.endAt > 4.5) {
        this.battles.delete(id);
        continue;
      }
      nBattles++;
      const rad = b.info.radiusKm;
      const fadeG = ended ? Math.max(0, 1 - (now - b.endAt) / 4) : Math.min(1, (now - b.startAt) / 0.8);
      const go = this.decals.next();
      set4(this.decals.data.iA, go, b.x, b.z, rad * 0.62, b.seed * 6.28);
      set4(this.decals.data.iB, go, DECAL.battle, 0, b.pulseAt, 0);
      set4(this.decals.data.iC, go, 0, 0, 0, fadeG);
      // the melee field is cleared (the hosts clash there); the outer trampled ring keeps its woods
      this.clearing.add(b.x, b.z, Math.max(footKm * 2.5, rad * BATTLE_CLEAR_FRAC), fadeG);
      const dmo = this.domes.next();
      const dd = this.domes.data;
      set4(dd.iA, dmo, b.x, b.z, rad, b.startAt);
      set4(dd.iB, dmo, b.pulseAt, b.endAt, b.axis, 1);
      set4(dd.iC, dmo, b.colA[0] / 255, b.colA[1] / 255, b.colA[2] / 255, b.seed);
      set4(dd.iD, dmo, b.colD[0] / 255, b.colD[1] / 255, b.colD[2] / 255, 0);
      if (b.stormSide !== 0 && !ended) this.stormFx(b, footKm, now, animDt, exag, fadeG);
      if (b.tremorAt !== NEVER) this.tremorFx(b.x, b.z, Math.max(rad * 2, 30), b.tremorAt, b, now, animDt, fadeG);
      if (animDt > 0) {
        const rpx = rad / Math.max(1e-6, view.kmPerPixel);
        if (rpx > 5) {
          if (!ended) {
            b.spark += animDt * 18;
            while (b.spark >= 1) {
              b.spark -= 1;
              const along = (this.rand() - 0.5) * footKm * 1.6;
              const ax = Math.sin(b.axis);
              const az = -Math.cos(b.axis);
              const px = b.x - az * along + ax * (this.rand() - 0.5) * footKm * 0.25;
              const pz = b.z + ax * along + az * (this.rand() - 0.5) * footKm * 0.25;
              this.spawn(px, pz, 0.08 + this.rand() * 0.1, (this.rand() - 0.5) * footKm * 0.6, (this.rand() - 0.5) * footKm * 0.6, 0.12 + this.rand() * 0.2, 0.45 + this.rand() * 0.3, footKm * 0.05, footKm * 0.02, FX.spark, now);
              if (this.rand() < 0.4) {
                const a2 = this.rand() * Math.PI * 2;
                const d2 = Math.sqrt(this.rand()) * rad * 0.55;
                this.spawn(b.x + Math.cos(a2) * d2, b.z + Math.sin(a2) * d2, 0, Math.cos(a2) * rad * 0.03, Math.sin(a2) * rad * 0.03, 0.04, 2.2 + this.rand(), rad * 0.08, rad * 0.22, FX.battleDust, now);
              }
            }
          } else if (now - b.endAt < 3.2) {
            b.smoke += animDt * 9;
            while (b.smoke >= 1) {
              b.smoke -= 1;
              const a2 = this.rand() * Math.PI * 2;
              const d2 = Math.sqrt(this.rand()) * rad * 0.4;
              this.spawn(b.x + Math.cos(a2) * d2, b.z + Math.sin(a2) * d2, 0.05, u.uWind.value.x * rad * 0.02, u.uWind.value.y * rad * 0.02, 0.09 + this.rand() * 0.05, 3 + this.rand() * 1.5, rad * 0.1, rad * 0.35, FX.smoke, now);
            }
          }
        }
      }
    }
    this.domes.commit();
    this.updateSieges(f, now, animDt, widthKm);
    this.publishClearing(f);

    // ---- route preview destination mark
    const pc = this.previewCurve;
    if (pc) {
      const n = pc.n - 1;
      const dmo = this.decals.next();
      set4(this.decals.data.iA, dmo, pc.xs[n], pc.zs[n], footKm * 0.9, 0);
      set4(this.decals.data.iB, dmo, DECAL.dest, this.previewAt, 0, 14);
      set4(this.decals.data.iC, dmo, 1, 0.8, 0.4, 1);
    }
    this.near.commit();
    this.far.commit();
    this.props.commit();
    this.heroPlates.end(f.dt);
    this.decals.commit();
    this.commitFx();

    // ---- routes
    this.updateRoutes(player, selected);

    // ---- pins + plates (screen space), decluttered a few times per second
    this.updatePins(f, player, selected, widthKm, real);
    this.marks.update(f, this.units.values(), player, selected);

    this.stats.units = nUnits;
    this.stats.near = this.near.count;
    this.stats.far = this.far.count;
    this.stats.battles = nBattles;
  }

  /** Hosts of one battle side stand shoulder to shoulder, facing the other side across the centre. */
  /**
   * Commit the clearing discs and, once the lead has added the vegetation hook uniforms
   * (uUnitClear: Vector4[UNIT_CLEAR_MAX], uUnitClearCount) to WorldUniforms, write them.
   */
  private publishClearing(f: FrameInfo): void {
    this.clearing.commit();
    const u = f.uniforms as unknown as { uUnitClear?: { value: THREE.Vector4[] }; uUnitClearCount?: { value: number } };
    if (u.uUnitClear && u.uUnitClear.value !== this.clearing.discs) u.uUnitClear.value = this.clearing.discs;
    if (u.uUnitClearCount) u.uUnitClearCount.value = this.clearing.count;
  }

  /** Siege camps: a ring of tents tightening with progress, campfires at night, smoke, Tremor. */
  private updateSieges(f: FrameInfo, now: number, animDt: number, widthKm: number): void {
    const sc = unitScale(widthKm);
    const vb = f.view.visibleBoundsXZ;
    const wind = f.uniforms.uWind.value;
    for (const [id, r] of this.sieges) {
      const ended = r.endAt !== NEVER;
      if (ended && now - r.endAt > 3) {
        this.sieges.delete(id);
        continue;
      }
      const sg = r.info;
      const stage = Math.max(0, Math.min(4, sg.stage));
      const foot = STAGE_FOOTPRINT_KM[stage] ?? 5;
      const R = (foot * 0.5 + 2.6 * sc) * (1.15 - 0.25 * Math.max(0, Math.min(1, sg.progress)));
      const xn = r.x + W * Math.round((f.view.centerX - r.x) / W);
      const m = R * 1.6;
      if (xn < vb.minX - m || xn > vb.maxX + m || r.z < vb.minZ - m || r.z > vb.maxZ + m) continue;
      const fade = ended ? Math.max(0, 1 - (now - r.endAt) / 2.5) : Math.min(1, (now - r.startAt) / 0.8);
      const n = 10 + stage * 3;
      const o = this.decals.next();
      set4(this.decals.data.iA, o, r.x, r.z, R / 0.8, 0);
      set4(this.decals.data.iB, o, DECAL.siege, sg.progress, n, 0);
      set4(this.decals.data.iC, o, 0, 0, 0, fade);
      this.clearing.add(r.x, r.z, R * 1.15, fade);
      const tentKm = 1.15 * sc;
      const tentPx = tentKm / Math.max(1e-6, f.view.kmPerPixel);
      if (tentPx > 0.6) {
        for (let i = 0; i < n; i++) {
          const h = Math.sin((i + 1) * 12.9898 + r.seed * 78.233) * 43758.5453;
          const j = h - Math.floor(h);
          const ang = (i / n) * Math.PI * 2 + (j - 0.5) * 0.18;
          const rr = R * (0.97 + j * 0.08);
          const rise = Math.max(0, Math.min(1, (now - r.startAt) * 2.2 - i * 0.06)) * fade;
          if (rise <= 0.002) continue;
          const po = this.props.next();
          const pd = this.props.data;
          set4(pd.iA, po, r.x + Math.cos(ang) * rr, r.z + Math.sin(ang) * rr, j * 6.28, tentKm * (0.85 + j * 0.3));
          set4(pd.iB, po, r.col[0] / 255, r.col[1] / 255, r.col[2] / 255, PROP.tent);
          set4(pd.iC, po, j, easeOutBack(rise), 0, 0);
        }
      }
      // campfire smoke
      if (animDt > 0 && !ended && tentPx > 1.5) {
        r.smoke += animDt * 3;
        while (r.smoke >= 1) {
          r.smoke -= 1;
          const fi = Math.floor(this.rand() * n);
          const fa = ((fi + 0.5) / n) * Math.PI * 2;
          const fr = (R / 0.8) * (0.8 + 0.06 * Math.sin(fi * 3.7));
          this.spawn(r.x + Math.cos(fa) * fr, r.z + Math.sin(fa) * fr, 0.02, wind.x * tentKm * 0.2, wind.y * tentKm * 0.2, 0.05 + this.rand() * 0.03, 3 + this.rand() * 2, tentKm * 0.15, tentKm * 0.7, FX.smoke, now);
        }
      }
      if (r.tremorAt !== NEVER) this.tremorFx(r.x, r.z, Math.max(foot * 1.6, 20), r.tremorAt, r, now, animDt, fade);
    }
  }

  private placeSide(b: BattleRec, ids: readonly number[], sgn: number, footKm: number): void {
    const dx = Math.sin(b.axis);
    const dz = -Math.cos(b.axis);
    const n = ids.length;
    for (let i = 0; i < n; i++) {
      const r = this.units.get(ids[i]);
      if (!r) continue;
      const lat = (i - (n - 1) / 2) * footKm * 1.08;
      r.inBattle = true;
      r.bx = b.x + dx * sgn * footKm * 0.6 - dz * lat;
      r.bz = b.z + dz * sgn * footKm * 0.6 + dx * lat;
      r.bHeading = b.axis + (sgn > 0 ? Math.PI : 0);
    }
  }

  private raiseFx(x: number, z: number, footKm: number, now: number): void {
    this.spawn(x, z, 0, 0, 0, 0, 1.0, footKm * 0.4, footKm * 1.8, FX.ring, now);
    for (let k = 0; k < 10; k++) {
      const a = (k / 10) * Math.PI * 2;
      this.spawn(x + Math.cos(a) * footKm * 0.4, z + Math.sin(a) * footKm * 0.4, 0, Math.cos(a) * footKm * 0.5, Math.sin(a) * footKm * 0.5, 0.02, 1.2, footKm * 0.18, footKm * 0.5, FX.dust, now);
    }
  }

  // ------------------------------------------------------------------ routes

  private updateRoutes(player: number, selected: number): void {
    // which routes to draw: the player's marching hosts (selected bold) + the preview
    let key = 17;
    let n = 0;
    for (const [id, r] of this.units) {
      if (n >= MAX_ROUTES - 1) break;
      const a = r.info;
      // own marching hosts, plus any visible host falling back home (a rout reads at a glance: where
      // it runs to, and that it is out of the fight)
      const rout = r.rout;
      if (!r.visible || r.alpha < 0.05 || !(a.flags & ARMY_FLAG.moving)) continue;
      if (!rout && !(player !== 0 && a.polityId === player)) continue;
      const rt = this.routes.get(id);
      if (!rt || rt.rev !== a.routeRev) continue;
      key = (Math.imul(key, 31) + id) | 0;
      key = (Math.imul(key, 31) + rt.rev) | 0;
      key = (Math.imul(key, 31) + (id === selected ? 1 : 2) + (rout ? 4 : 0)) | 0;
      this.routeSlots[n++] = id;
    }
    if (this.previewCurve) {
      key = (Math.imul(key, 31) + 1000003 + this.previewSerial) | 0;
      this.routeSlots[n++] = 0;
    }
    key = (Math.imul(key, 31) + n) | 0;
    this.routeSlotCount = n;
    if (key !== this.routeKey) {
      this.routeKey = key;
      this.buildRoutes();
    }
    // per-frame: heads (traveled part) and info
    for (let i = 0; i < n; i++) {
      const id = this.routeSlots[i];
      if (id === 0) {
        const p = this.previewCurve!;
        this.routeInfo[i].set(2, this.previewAt, p.totalKm, Math.max(0.5, this.preview?.etaDays ?? 1));
        this.routeHead[i].set(-1, 1, 0.8, 0.4);
      } else {
        const r = this.units.get(id)!;
        const c = this.routes.get(id)!.curve;
        const rout = r.rout;
        this.routeInfo[i].set(rout ? 3 : id === selected ? 1 : 0, id === selected ? 1 : 0, c.totalKm, r.alpha);
        this.routeHead[i].set(r.km, r.col[0] / 255, r.col[1] / 255, r.col[2] / 255);
      }
    }
    this.routeMesh.visible = n > 0;
    this.stats.routes = n;
  }

  private buildRoutes(): void {
    const verts: number[] = [];
    const side: number[] = [];
    const along: number[] = [];
    const dir: number[] = [];
    const kind: number[] = [];
    const slot: number[] = [];
    const ref: number[] = [];
    const idx: number[] = [];
    const cp = this.cp;
    const kms: number[] = [];
    for (let s = 0; s < this.routeSlotCount; s++) {
      const id = this.routeSlots[s];
      const curve = id === 0 ? this.previewCurve! : this.routes.get(id)!.curve;
      const plan = curve.plan;
      const total = curve.totalKm;
      if (total <= 0) continue;
      const step = Math.max(0.8, Math.min(6, total / 320));
      kms.length = 0;
      for (let k = 0; k < total; k += step) kms.push(k);
      kms.push(total);
      for (const sg of plan.segments) kms.push(sg.fromKm, sg.toKm);
      for (let i = 0; i < curve.n; i++) kms.push(curve.km[i]);
      kms.sort((p, q) => p - q);
      // ford / embark legs as drawn: on the drawn river / coastline (legs.ts)
      const legs = this.legSnap.legs(plan, curve);
      for (const sg of legs.over) kms.push(sg.fromKm, sg.toKm);
      kms.sort((p, q) => p - q);
      const segs = legs.base;
      const over = legs.over;
      const kindAt = (km: number) => {
        for (const sg of over) if (km >= sg.fromKm && km <= sg.toKm) return KIND_CODE[sg.kind] ?? 0;
        for (const sg of segs) if (km >= sg.fromKm && km <= sg.toKm) return KIND_CODE[sg.kind] ?? 0;
        return 0;
      };
      const r0 = curve.xs[0];
      for (let i = 0; i < kms.length - 1; i++) {
        const k0 = kms[i];
        const k1 = kms[i + 1];
        if (k1 - k0 < 1e-4) continue;
        const kd = kindAt((k0 + k1) * 0.5);
        const base = verts.length / 3;
        for (const k of [k0, k1]) {
          curve.at(k, cp);
          for (const sd of [-1, 1]) {
            verts.push(cp.x, 0, cp.z);
            side.push(sd);
            along.push(k);
            dir.push(cp.dx, cp.dz);
            kind.push(kd);
            slot.push(s);
            ref.push(r0);
          }
        }
        idx.push(base, base + 2, base + 1, base + 1, base + 2, base + 3);
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(verts, 3));
    g.setAttribute("aSide", new THREE.Float32BufferAttribute(side, 1));
    g.setAttribute("aAlong", new THREE.Float32BufferAttribute(along, 1));
    g.setAttribute("aDir", new THREE.Float32BufferAttribute(dir, 2));
    g.setAttribute("aKind", new THREE.Float32BufferAttribute(kind, 1));
    g.setAttribute("aRoute", new THREE.Float32BufferAttribute(slot, 1));
    g.setAttribute("aRef", new THREE.Float32BufferAttribute(ref, 1));
    g.setIndex(idx);
    this.routeMesh.geometry.dispose();
    this.routeMesh.geometry = g;
  }

  // ------------------------------------------------------------------ pins + plates

  private updatePins(f: FrameInfo, player: number, selected: number, widthKm: number, real: number): void {
    const p = this.pins;
    p.begin();
    const atlas = widthKm >= BAND_ATLAS_KM;
    const pinForced = smooth(UNIT_PIN_FROM_WIDTH_KM * 0.8, UNIT_PIN_FROM_WIDTH_KM, widthKm);
    // declutter: greedy by priority over projected boxes, ~5 Hz
    if (real - this.declutterAt > 0.2) {
      this.declutterAt = real;
      this.declutter(f, player, selected, atlas);
    }
    let nPins = 0;
    const k = Math.min(1, f.dt / 0.25);
    for (const [id, r] of this.units) {
      if (r.alpha <= 0.002) continue;
      const a = r.info;
      const own = player !== 0 && a.polityId === player;
      const sel = id === selected;
      const inB = (a.flags & ARMY_FLAG.inBattle) !== 0;
      const pinWant = Math.max(pinForced, 1 - smooth(PIN_IN_PX, PIN_OUT_PX, r.footPx));
      const plateWant = own || sel || inB || !atlas ? 1 : 0;
      const tgt = r.keep ? 1 : 0;
      r.pin += (tgt - r.pin) * k;
      const vis = r.pin * r.alpha;
      if (vis <= 0.003) continue;
      let bits = 0;
      if (own) bits += 1;
      if (sel) bits += 2;
      if (inB) bits += 4;
      if (a.flags & ARMY_FLAG.starving) bits += 8;
      if (r.rout) bits += 16;
      const miniPx = Math.min(r.footPx, 60) * (1 - pinForced);
      // the standard pin
      const pa = vis * pinWant;
      if (pa > 0.003) {
        const o = p.next();
        const d = p.data;
        const hw = 7.5;
        const hh = 10;
        set4(d.iA, o, r.x, r.z, miniPx * 0.55, PIN.standard);
        set4(d.iB, o, r.col[0] / 255, r.col[1] / 255, r.col[2] / 255, pa);
        set4(d.iC, o, r.flag[0], r.flag[1], r.flag[2], r.flag[3]);
        set4(d.iD, o, hw, hh, hw * 0.62, hh);
        set4(d.iE, o, 0, 0, bits, r.selectedAt);
        nPins++;
      }
      // the strength plate
      const la = vis * plateWant * (pinWant > 0.5 ? 1 : smooth(4, 10, r.footPx));
      if (la > 0.003) {
        if (r.plateMen !== a.men) {
          r.plateMen = a.men;
          strengthCodes(a.men, r.plateCodes);
          r.platePacked = packCodes(r.plateCodes);
        }
        const nc = r.plateCodes.length;
        const hh = 6.5;
        const hw = (plateEm(r.plateCodes) * hh * 2 + 10) / 2;
        const o = p.next();
        const d = p.data;
        const below = pinWant > 0.5 ? hh + 2 : hh + 3 + miniPx * 0.42;
        set4(d.iA, o, r.x, r.z, 0, PIN.plate);
        set4(d.iB, o, r.col[0] / 255, r.col[1] / 255, r.col[2] / 255, la);
        set4(d.iC, o, 0, 0, 0, 0);
        set4(d.iD, o, hw, hh, pinWant > 0.5 ? 2 : 0, -below);
        set4(d.iE, o, r.platePacked, nc, bits, r.selectedAt);
      }
    }
    // battle pins (where the bubble is too small to read)
    for (const b of this.battles.values()) {
      const rpx = b.info.radiusKm / Math.max(1e-6, f.view.kmPerPixel);
      const ended = b.endAt !== NEVER;
      const al = (1 - smooth(18, 40, rpx)) * (ended ? Math.max(0, 1 - (f.uniforms.uAnimTime.value - b.endAt) / 2) : 1);
      if (al <= 0.003) continue;
      const o = p.next();
      const d = p.data;
      set4(d.iA, o, b.x, b.z, 0, PIN.battle);
      set4(d.iB, o, 0.8, 0.2, 0.15, al);
      set4(d.iC, o, 0, 0, 0, 0);
      set4(d.iD, o, 10, 10, 0, 12);
      set4(d.iE, o, 0, 0, 4, b.pulseReal);
    }
    // the preview's leg medallions (they pop in as the quill stroke passes them; a crowded one is skipped)
    const pc = this.previewCurve;
    if (pc && this.preview && this.previewMarks.length) {
      const total = pc.totalKm;
      const t = Math.min(1, Math.max(0, (real - this.previewAt) / 0.45));
      const headKm = (1 - Math.pow(1 - t, 3)) * total;
      const minKm = 26 * f.view.kmPerPixel;
      let lastKm = -1e9;
      for (const mk of this.previewMarks) {
        if (mk.km - lastKm < minKm || total - mk.km < minKm * 0.8) continue;
        lastKm = mk.km;
        if (mk.km > headKm) break;
        pc.at(mk.km, this.cp);
        // when the stroke reached it (inverse of the ease-out), for the pop
        const reach = this.previewAt + 0.45 * (1 - Math.cbrt(Math.max(0, 1 - mk.km / Math.max(1e-6, total))));
        const o = p.next();
        const d = p.data;
        set4(d.iA, o, this.cp.x, this.cp.z, 0, PIN.mark);
        set4(d.iB, o, 1, 1, 1, Math.min(1, (real - reach) / 0.12));
        set4(d.iC, o, mk.kind, 0, 0, 0);
        set4(d.iD, o, 12, 12, 0, 0);
        set4(d.iE, o, 0, 0, 2, reach);
      }
    }
    // the preview's ETA pennant at the destination
    if (pc && this.preview) {
      const n = pc.n - 1;
      const o = p.next();
      const d = p.data;
      const since = Math.min(1, Math.max(0, (real - this.previewAt - 0.3) / 0.25));
      set4(d.iA, o, pc.xs[n], pc.zs[n], 4, PIN.standard);
      set4(d.iB, o, 1, 0.8, 0.3, since);
      set4(d.iC, o, 0, 0, 0, 0); // a plain gold pennant
      set4(d.iD, o, 8, 11, 8 * 0.62, 11);
      set4(d.iE, o, 0, 0, 1, -NEVER);
      daysCodes(this.preview.etaDays, this.codes);
      const nc = this.codes.length;
      const hh = 7;
      const o2 = p.next();
      set4(d.iA, o2, pc.xs[n], pc.zs[n], 0, PIN.plate);
      set4(d.iB, o2, 0.9, 0.7, 0.3, since);
      set4(d.iC, o2, 0, 0, 0, 0);
      set4(d.iD, o2, (plateEm(this.codes) * hh * 2 + 10) / 2, hh, 2, -(hh + 2));
      set4(d.iE, o2, packCodes(this.codes), nc, 1, -NEVER);
    }
    p.commit();
    this.stats.pins = nPins;
  }

  private declutterList: UnitRec[] = [];
  private declutterKept: UnitRec[] = [];

  private declutter(f: FrameInfo, player: number, selected: number, atlas: boolean): void {
    const cam = f.camera3;
    const vw = f.view.viewportWidth;
    const vh = f.view.viewportHeight;
    const cand = this.declutterList;
    cand.length = 0;
    for (const [id, r] of this.units) {
      r.keep = false;
      if (r.alpha <= 0.002 || !r.visible) continue;
      const xn = r.x + W * Math.round((f.view.centerX - r.x) / W);
      this.v3.set(xn, r.y, r.z).project(cam);
      if (this.v3.z > 1 || Math.abs(this.v3.x) > 1.2 || Math.abs(this.v3.y) > 1.2) continue;
      const a = r.info;
      let pri = a.men / 1e6;
      if (id === selected) pri += 1000;
      if (player !== 0 && a.polityId === player) pri += 100;
      if (a.flags & ARMY_FLAG.inBattle) pri += 50;
      r.sx = ((this.v3.x + 1) / 2) * vw;
      r.sy = ((1 - this.v3.y) / 2) * vh;
      r.pri = pri;
      cand.push(r);
    }
    cand.sort((p, q) => q.pri - p.pri);
    const kept = this.declutterKept;
    kept.length = 0;
    // boxes: pin + plate stack around the anchor; a little tighter at the Atlas
    const bw = atlas ? 20 : 26;
    const bh = atlas ? 26 : 32;
    for (const r of cand) {
      let ok = true;
      for (const k of kept) {
        if (Math.abs(k.sx - r.sx) < bw && Math.abs(k.sy - r.sy) < bh) {
          ok = false;
          break;
        }
      }
      if (ok || r.pri >= 1000) {
        r.keep = true;
        kept.push(r);
      }
    }
  }

  dispose(): void {
    for (const b of [this.near, this.far, this.props, this.decals, this.fx, this.domes, this.pins]) b.dispose();
    this.routeMesh.geometry.dispose();
    for (const m of this.mats) m.dispose();
    this.glyphs.dispose();
    this.heroPlates.dispose();
    this.marks.dispose();
    this.fleets.dispose();
    if (typeof window !== "undefined") delete (window as unknown as Record<string, unknown>).__topkingsArmies;
  }
}

/**
 * Where the preview gets a medallion: the middle of each ford and embark/landing leg, the start of
 * the first attrition leg and of the first enemy-ZOC leg. These legs are short (a ford is one 12 km
 * step), so the colour alone would vanish at campaign zoom; the medallion keeps them legible.
 */
function routeMarks(plan: RoutePlan, legMarks: readonly { km: number; kind: RouteSegmentKind }[]): { km: number; kind: number }[] {
  const out: { km: number; kind: number }[] = legMarks.map((m) => ({ km: m.km, kind: KIND_CODE[m.kind] }));
  let attr = false;
  let zoc = false;
  for (const sg of plan.segments) {
    if (sg.kind === "ford" || sg.kind === "embark") continue;
    else if (sg.kind === "attrition" && !attr) {
      attr = true;
      out.push({ km: sg.fromKm, kind: KIND_CODE.attrition });
    } else if (sg.kind === "enemyZoc" && !zoc) {
      zoc = true;
      out.push({ km: sg.fromKm, kind: KIND_CODE.enemyZoc });
    }
  }
  out.sort((a, b) => a.km - b.km);
  return out;
}

/** Width of a plate's text in em (digits 0.6, the comma 0.32: same as PIN_FRAG). */
function plateEm(codes: readonly number[]): number {
  let w = 0;
  for (const c of codes) w += c === 10 ? 0.32 : 0.6;
  return w;
}

function smooth(a: number, b: number, v: number): number {
  const t = Math.max(0, Math.min(1, (v - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

/** 0 → 1 with a small overshoot (the toy is set down and settles). */
function easeOutBack(t: number): number {
  if (t >= 1) return 1;
  if (t <= 0) return 0;
  const c1 = 1.6;
  const c3 = c1 + 1;
  const s = t - 1;
  return 1 + c3 * s * s * s + c1 * s * s;
}

const NO_MARK_UNITS: readonly never[] = [];

export function createArmiesLayer(ctx: LayerContext): RenderLayer | null {
  return new ArmiesLayer(ctx);
}
