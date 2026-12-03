/**
 * render-econ (M4 "O Mercado", docs/M4-SPEC.md §15): the economy on the map.
 *  - Point deposits as fixed-km miniatures (mine headframes with glowing ore heaps, white salt pans,
 *    grazing herds, groves with incense smoke, pitch kilns, quarries), exhausted ones turn grey;
 *    in the Recursos mode a floating enamel icon per deposit reads from the Atlas.
 *  - Trade flows: drifting ribbons (terra ochre, rio blue, mar white, tratado dotted gold, blocked red
 *    dashes) in the Feiras / Recursos modes, and caravans / barges / sailing ships (fixed km) that
 *    travel along every flow at all times.
 *  - Map-mode washes (one fullscreen ray-cast pass, below the cloud sea): Feiras (pigment field per
 *    market with ink borders + an animated market tent at each hub), Prosperidade (SoL halos, red
 *    ochre → green gold), Instrução (ink-blue halos), Recursos (pigment stains round the deposits).
 *  - M5 Teia (docs/M5-TEIA-SPEC.md §11): the web of Feiras, its tolls hubs and the Rotas da Coroa in
 *    the map mode "Teia" only (TeiaLayer, teia.ts); the flow movers give way to the web's own there.
 * Data: SimSnapshot.economy (deposits / map are null when unchanged: cached). Until it exists — or
 * with ?econfake=1 — fakes derived from the settlements fill the econ map modes.
 * Dev: window.__topkingsEconRender.state().
 */
import * as THREE from "three";
import type { FrameInfo, LayerContext, RenderLayer } from "../core/contract";
import { HALF_W, project, RENDER_ORDER, W } from "../core/contract";
import type { DepositView, EconSnapshot, FeiraView, TradeFlowView } from "../../sim/economy/types";
import { GOOD } from "../../sim/economy/types";
import { SIM_H, SIM_W, type SimSnapshot } from "../../sim/types";
import { buildKits } from "./geometry";
import { buildIconAtlas, feiraFallbackColor, GOOD_RGB, instrColor, KIT, KIT_COUNT, KIT_FOOTPRINT_KM, kitOfGood, solColor } from "./style";
import { HEIGHT_K, ICON_FRAG, ICON_VERT, KIT_FRAG, KIT_VERT, RIBBON_FRAG, RIBBON_VERT, WASH_FRAG, WASH_VERT } from "./shaders";
import { fakeDeposits, fakeFlows, fakeScalars, fakeWanted, type FakeScalars } from "./fake";
import { BUILDINGS, goodName } from "../../sim/economy/catalog";
import { getMapOverlay, releaseMapOverlay, type MapOverlay } from "../armies/mapOverlay";
import type { CityEconView } from "../../sim/economy/types";
import { realmFlows, realmHubs, type RealmFeiraHub } from "./realmFeiras";
import { FeiraLabels, type LabelItem } from "./labels";
import { TEIA_MOVER_STRIDE, TeiaLayer } from "./teia";
import { uTeiaFocus } from "../core/teiaFocus";
import type { TeiaView } from "../../sim/economy/types";

const ECON_MODES = ["recursos", "feiras", "prosperidade", "instrucao"] as const;
type EconMode = (typeof ECON_MODES)[number];
const MODE_INDEX: Record<EconMode, number> = { recursos: 0, feiras: 1, prosperidade: 2, instrucao: 3 };
const RIBBON_SEGS = 20;
const WRAPS = [-W, 0, W] as const;
/** Real seconds between rebuilds of the realm-Feira view (hubs, supply flows) from live data. */
const REALM_REBUILD_S = 6;
/** Building family → miniature kit placed in the ring round the player's city (fixed km). */
const MODEL_KIT: Record<string, number> = {
  forge: KIT.kiln, smelter: KIT.kiln, armory: KIT.kiln, charcoal: KIT.kiln, pottery: KIT.kiln, goldsmith: KIT.kiln, paper: KIT.kiln,
  farm: KIT.fields, flax: KIT.fields, orchard: KIT.fields, winery: KIT.fields, mill: KIT.fields, spice: KIT.fields, silk: KIT.fields,
  pasture: KIT.herd, stud: KIT.herd, quarry: KIT.quarry, claypit: KIT.quarry, mine: KIT.mine, saltpan: KIT.pans,
  fishery: KIT.boats, harbor: KIT.boats, lumber: KIT.grove, incense: KIT.grove, dye: KIT.pans,
};
/** On-map priority of a deposit icon by good (rare trade goods win the declutter). */
const ICON_RARITY: Partial<Record<number, number>> = {
  [GOOD.incenso]: 4, [GOOD.seda]: 4, [GOOD.especiarias]: 4, [GOOD.estanho]: 4, [GOOD.ouro]: 3.5,
  [GOOD.cobre]: 2.5, [GOOD.cavalos]: 2, [GOOD.tinturas]: 2,
};
/** Deposit icon size (CSS px, before the halo) for a view width: 34 px at 1300 km → 15 px at 16 000 km. */
function iconPxForWidth(widthKm: number): number {
  return Math.max(13, Math.min(36, 34 - 5.2 * Math.log2(Math.max(1, widthKm) / 1300)));
}
/** Beyond this view width the miniatures are sub-pixel: skip their per-frame instancing. */
const MINIATURE_MAX_WIDTH_KM = 4500;
/** Smoke-puff centres per kit (authoring units, see geometry.ts). */
const SMOKE_C: Partial<Record<number, [number, number, number]>> = { [KIT.grove]: [0.36, 0.03, 0.34], [KIT.kiln]: [0, 0.2, 0] };

interface Scalars {
  ids: Uint32Array;
  sol: Float32Array;
  instrucao: Float32Array;
  feira: Uint16Array;
  feiraColor: Uint32Array;
}

class KitBatch {
  readonly mesh: THREE.Mesh;
  private geo: THREE.InstancedBufferGeometry;
  private cap = 0;
  private a!: THREE.InstancedBufferAttribute;
  private b!: THREE.InstancedBufferAttribute;
  private c!: THREE.InstancedBufferAttribute;
  n = 0;
  constructor(base: THREE.BufferGeometry, mat: THREE.ShaderMaterial) {
    this.geo = new THREE.InstancedBufferGeometry();
    for (const k of Object.keys(base.attributes)) this.geo.setAttribute(k, base.getAttribute(k));
    this.grow(64);
    this.mesh = new THREE.Mesh(this.geo, mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = RENDER_ORDER.cities;
  }
  private grow(n: number): void {
    this.cap = n;
    this.a = new THREE.InstancedBufferAttribute(new Float32Array(n * 4), 4).setUsage(THREE.DynamicDrawUsage);
    this.b = new THREE.InstancedBufferAttribute(new Float32Array(n * 4), 4).setUsage(THREE.DynamicDrawUsage);
    this.c = new THREE.InstancedBufferAttribute(new Float32Array(n * 3), 3).setUsage(THREE.DynamicDrawUsage);
    this.geo.setAttribute("iA", this.a);
    this.geo.setAttribute("iB", this.b);
    this.geo.setAttribute("iC", this.c);
    // drop the cached VAO and instance cap of the old (smaller) buffers
    this.geo.dispose();
  }
  begin(): void {
    this.n = 0;
  }
  push(x: number, z: number, km: number, fade: number, yaw: number, rich: number, state: number, smoke: number, rgb: [number, number, number]): void {
    if (this.n >= this.cap) {
      const oa = this.a.array as Float32Array, ob = this.b.array as Float32Array, oc = this.c.array as Float32Array;
      this.grow(this.cap * 2);
      (this.a.array as Float32Array).set(oa);
      (this.b.array as Float32Array).set(ob);
      (this.c.array as Float32Array).set(oc);
    }
    const i = this.n++;
    const A = this.a.array as Float32Array, B = this.b.array as Float32Array, C = this.c.array as Float32Array;
    A[i * 4] = x;
    A[i * 4 + 1] = z;
    A[i * 4 + 2] = km;
    A[i * 4 + 3] = fade;
    B[i * 4] = yaw;
    B[i * 4 + 1] = rich;
    B[i * 4 + 2] = state;
    B[i * 4 + 3] = smoke;
    C[i * 3] = rgb[0] / 255;
    C[i * 3 + 1] = rgb[1] / 255;
    C[i * 3 + 2] = rgb[2] / 255;
  }
  end(): void {
    this.geo.instanceCount = this.n;
    this.mesh.visible = this.n > 0;
    if (this.n > 0) {
      this.a.needsUpdate = true;
      this.b.needsUpdate = true;
      this.c.needsUpdate = true;
    }
  }
  dispose(): void {
    this.geo.dispose();
  }
}

class EconomyLayer implements RenderLayer {
  readonly name = "economy";
  readonly object = new THREE.Group();
  private ctx: LayerContext;
  /** M5: deposit hover tooltip (resource name) on the shared map overlay. */
  private overlay: MapOverlay | null = null;
  private hoverDep = -1;
  private hoverAt = -1e9;
  private hoverMouseV = -1;
  private hv = new THREE.Vector3();
  private kitsBase: THREE.BufferGeometry[];
  private kitMats: THREE.ShaderMaterial[] = [];
  private batches: KitBatch[] = [];
  // wash
  private washData = new Uint8Array(SIM_W * SIM_H * 4);
  private washTex: THREE.DataTexture;
  private washMat: THREE.ShaderMaterial;
  private wash: THREE.Mesh;
  private accW = new Float32Array(SIM_W * SIM_H);
  private accR = new Float32Array(SIM_W * SIM_H);
  private accG = new Float32Array(SIM_W * SIM_H);
  private accB = new Float32Array(SIM_W * SIM_H);
  private builtMode: EconMode | null = null;
  /** The wash pass is showing the Teia veil (uMode 4) instead of an economy mode. */
  private veilOn = false;
  private washDirty = true;
  private sinceWash = 1e9;
  private vp = new THREE.Matrix4();
  // ribbons
  private ribGeo: THREE.InstancedBufferGeometry;
  private ribMat: THREE.ShaderMaterial;
  private rib: THREE.Mesh;
  private ribCap = 0;
  // icons
  private iconGeo = new THREE.BufferGeometry();
  private iconMat: THREE.ShaderMaterial;
  private icons: THREE.Points;
  private iconTex: THREE.CanvasTexture | null = null;
  private iconII = new Float32Array(0);
  private iconAttr: THREE.BufferAttribute | null = null;
  /** Deposit indices by on-map priority (rare/exploited/rich first), for decluttering. */
  private depOrder: number[] = [];
  private depFade = new Float32Array(0);
  private depFadeTo = new Float32Array(0);
  private depSerial = 0;
  private declutterKmpp = -1;
  private declutterSerial = -1;
  private declutterCells = new Map<number, number[]>();
  // data
  private lastVersion = -1;
  private econ: EconSnapshot | null = null;
  private deposits: DepositView[] = [];
  private depXZ = new Float32Array(0);
  private scalars: Scalars | null = null;
  private flows: TradeFlowView[] = [];
  private feiras: FeiraView[] = [];
  private fakeHubs: { lon: number; lat: number; color: number }[] = [];
  private source: "sim" | "fake" | "none" = "none";
  private forceFake = false;
  private lastFakeBuild = -1e9;
  private dataSerial = 0;
  private ribSerial = -1;
  private iconSerial = -1;
  // mode weights
  private kWash = 0;
  private kRibbon = 0;
  private kIcons = 0;
  private kTents = 0;
  private kWorld = 0;
  private kLabel = 0;
  private tmpRgb = [0, 0, 0];
  // live hubs (tents + labels) and movers, prebuilt into typed arrays: nothing allocated per frame
  private names = new Map<number, string>();
  private realmMode = false;
  private realmHubs: RealmFeiraHub[] = [];
  private polityFeiraColor = new Map<number, number>();
  private lastRealmBuild = -1e9;
  private lastRealmMonth = -1;
  private hubN = 0;
  private hubXZ = new Float32Array(0);
  private hubRgb: [number, number, number][] = [];
  private flowN = 0;
  private flowF = new Float32Array(0); // ax, az, dx, dz, len, kit, speed, movers
  private flowGood = new Uint8Array(0);
  private labels: FeiraLabels;
  private labelItems: LabelItem[] = [];
  private flowScratch: TradeFlowView[] = [];
  // the player's working buildings round its cities: x, z, kit, state, smoke, yaw, r, g, b
  private bldN = 0;
  private bldF = new Float32Array(0);
  private bldRgb: [number, number, number][] = [];
  // M5 Teia: the web layer (own map mode) and the last non-null web the snapshot sent
  private teiaLayer: TeiaLayer;
  private teiaView: TeiaView | null = null;

  constructor(ctx: LayerContext) {
    this.ctx = ctx;
    this.overlay = getMapOverlay(ctx.three.renderer.domElement);
    this.object.name = "economy";
    this.kitsBase = buildKits();
    const u = ctx.uniforms as unknown as Record<string, THREE.IUniform>;
    for (let k = 0; k < KIT_COUNT; k++) {
      const c = SMOKE_C[k] ?? [0, 0, 0];
      const mat = new THREE.ShaderMaterial({
        uniforms: { ...u, uSmokeC: { value: new THREE.Vector3(c[0], c[1], c[2]) }, uMinPx: { value: k >= KIT.caravan ? 3 : 4 } },
        vertexShader: KIT_VERT,
        fragmentShader: KIT_FRAG,
        side: THREE.DoubleSide,
      });
      this.kitMats.push(mat);
      const b = new KitBatch(this.kitsBase[k], mat);
      this.batches.push(b);
      this.object.add(b.mesh);
    }
    // wash
    this.washTex = new THREE.DataTexture(this.washData, SIM_W, SIM_H, THREE.RGBAFormat, THREE.UnsignedByteType);
    this.washTex.minFilter = THREE.LinearFilter;
    this.washTex.magFilter = THREE.LinearFilter;
    this.washTex.wrapS = THREE.RepeatWrapping;
    this.washTex.wrapT = THREE.ClampToEdgeWrapping;
    this.washTex.generateMipmaps = false;
    this.washTex.needsUpdate = true;
    const blend = {
      transparent: true,
      depthTest: false,
      depthWrite: false,
      blending: THREE.CustomBlending,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneMinusSrcAlphaFactor,
      blendSrcAlpha: THREE.OneFactor,
      blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
    } as const;
    this.washMat = new THREE.ShaderMaterial({
      uniforms: { ...u, uInvViewProj: { value: new THREE.Matrix4() }, tEcon: { value: this.washTex }, uK: { value: 0 }, uMode: { value: 0 } },
      vertexShader: WASH_VERT,
      fragmentShader: WASH_FRAG,
      ...blend,
    });
    const tri = new THREE.BufferGeometry();
    tri.setAttribute("position", new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
    this.wash = new THREE.Mesh(tri, this.washMat);
    this.wash.frustumCulled = false;
    this.wash.renderOrder = RENDER_ORDER.political + 1;
    this.wash.visible = false;
    this.wash.onBeforeRender = (_r, _s, cam) => {
      this.vp.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
      (this.washMat.uniforms.uInvViewProj.value as THREE.Matrix4).copy(this.vp).invert();
    };
    this.object.add(this.wash);
    // ribbons
    this.ribGeo = new THREE.InstancedBufferGeometry();
    this.ribGeo.setAttribute("position", new THREE.BufferAttribute(new Float32Array([0, -1, 0, 1, -1, 0, 1, 1, 0, 0, -1, 0, 1, 1, 0, 0, 1, 0]), 3));
    this.growRibbons(1024);
    this.ribMat = new THREE.ShaderMaterial({ uniforms: { ...u, uK: { value: 0 }, uDashFloor: { value: 0.45 } }, vertexShader: RIBBON_VERT, fragmentShader: RIBBON_FRAG, ...blend });
    this.rib = new THREE.Mesh(this.ribGeo, this.ribMat);
    this.rib.frustumCulled = false;
    this.rib.renderOrder = RENDER_ORDER.routes;
    this.rib.visible = false;
    this.object.add(this.rib);
    // icons
    this.iconGeo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(3), 3));
    this.iconGeo.setAttribute("iI", new THREE.BufferAttribute(new Float32Array(4), 4));
    try {
      this.iconTex = new THREE.CanvasTexture(buildIconAtlas());
      this.iconTex.colorSpace = THREE.NoColorSpace;
    } catch {
      this.iconTex = null;
    }
    this.iconMat = new THREE.ShaderMaterial({
      uniforms: { ...u, tIcons: { value: this.iconTex }, uK: { value: 0 }, uPx: { value: 26 } },
      vertexShader: ICON_VERT,
      fragmentShader: ICON_FRAG,
      ...blend,
    });
    this.icons = new THREE.Points(this.iconGeo, this.iconMat);
    this.icons.frustumCulled = false;
    this.icons.renderOrder = RENDER_ORDER.politicalFx - 2;
    this.icons.visible = false;
    this.object.add(this.icons);
    this.labels = new FeiraLabels(u, RENDER_ORDER.labels - 1);
    this.object.add(this.labels.mesh);
    this.teiaLayer = new TeiaLayer(u);
    this.object.add(this.teiaLayer.object);
    this.forceFake = fakeWanted();
    (window as unknown as { __topkingsEconRender?: unknown }).__topkingsEconRender = {
      state: () => ({
        source: this.source,
        deposits: this.deposits.length,
        flows: this.flows.length,
        feiras: this.hubN,
        realmMode: this.realmMode,
        movers: this.batches[KIT.caravan].n + this.batches[KIT.barge].n + this.batches[KIT.ship].n,
        scalars: this.scalars?.ids.length ?? 0,
        mode: this.builtMode,
        teia: { k: this.teiaLayer.k, nodes: this.teiaView?.nodes.length ?? 0, edges: this.teiaView?.edges.length ?? 0, movers: this.teiaLayer.moverN },
        wash: this.kWash,
        drawn: this.batches.map((b) => b.n),
      }),
    };
  }

  private growRibbons(n: number): void {
    this.ribCap = n;
    this.ribGeo.setAttribute("iP", new THREE.InstancedBufferAttribute(new Float32Array(n * 4), 4));
    this.ribGeo.setAttribute("iQ", new THREE.InstancedBufferAttribute(new Float32Array(n * 4), 4));
    this.ribGeo.setAttribute("iR", new THREE.InstancedBufferAttribute(new Float32Array(n * 2), 2));
    this.ribGeo.dispose(); // drop the cached VAO and instance cap of the old buffers
  }

  update(f: FrameInfo): void {
    const sim = this.ctx.sim;
    const snap = sim.snapshot;
    if (snap && sim.version !== this.lastVersion) {
      this.lastVersion = sim.version;
      this.ingest(snap, f);
    }
    const mode = sim.mapMode as string;
    const econMode = (ECON_MODES as readonly string[]).includes(mode) ? (mode as EconMode) : null;
    const real = this.source === "sim";
    const ease = (v: number, to: number, r: number) => {
      const n = v + (to - v) * (1 - Math.exp(-f.dt * r));
      return Math.abs(n - to) < 0.003 ? to : n;
    };
    // the wash crossfades through 0 when switching between two econ modes
    // Teia mode: the same pass becomes a dusky veil over the land so the web reads above the realms.
    const teiaOn = mode === "teia";
    if (teiaOn && !this.veilOn && this.kWash < 0.02) {
      this.veilOn = true;
      this.builtMode = null;
      this.washMat.uniforms.uMode.value = 4;
    } else if (!teiaOn && this.veilOn && this.kWash < 0.02) {
      this.veilOn = false;
    }
    const washTarget = teiaOn ? (this.veilOn ? 1 : 0) : !this.veilOn && econMode && this.builtMode === econMode ? 1 : 0;
    this.kWash = ease(this.kWash, washTarget, 3.4);
    this.sinceWash += f.dt;
    if (!this.veilOn && econMode && (this.builtMode !== econMode ? this.kWash < 0.02 : this.washDirty && this.sinceWash > 2.5)) {
      this.buildWash(econMode, snap);
    }
    this.washMat.uniforms.uK.value = this.kWash;
    this.wash.visible = this.kWash > 0;
    this.kRibbon = ease(this.kRibbon, econMode === "feiras" || econMode === "recursos" ? 1 : 0, 3);
    this.kIcons = ease(this.kIcons, econMode === "recursos" ? 1 : 0, 3);
    this.kTents = ease(this.kTents, econMode === "feiras" || econMode === "recursos" ? 1 : 0, 3);
    this.kWorld = ease(this.kWorld, real || econMode ? 1 : 0, 2);
    // ribbons
    if (this.ribSerial !== this.dataSerial) this.buildRibbons();
    this.ribMat.uniforms.uK.value = this.kRibbon;
    this.rib.visible = this.kRibbon > 0 && (this.ribGeo.instanceCount ?? 0) > 0;
    // icons
    if (this.iconSerial !== this.depSerial) this.buildIcons();
    // Icon size follows the zoom (big and legible at regional views, small at the world view),
    // and overlapping icons of lower priority fade out.
    const iconPx = iconPxForWidth(f.view.widthKm);
    this.iconMat.uniforms.uPx.value = iconPx;
    if (this.kIcons > 0) this.declutterIcons(f, iconPx);
    this.iconMat.uniforms.uK.value = this.kIcons;
    this.icons.visible = this.kIcons > 0 && this.deposits.length > 0 && this.iconTex !== null;
    // Feira name pennants (Feiras mode)
    const cv = f.renderer.domElement;
    this.kLabel = ease(this.kLabel, econMode === "feiras" ? 1 : 0, 3);
    this.labels.update(this.kLabel, cv.width, cv.height);
    // M5 Teia: only in its own map mode
    this.teiaLayer.update(f.dt, mode === "teia" && real, cv.width, cv.height);
    // the other glowing markers (Nascentes, Veios, beacons, city standards) step back under it
    uTeiaFocus.value = this.teiaLayer.k;
    // miniatures
    for (const b of this.batches) b.begin();
    if (f.view.widthKm < MINIATURE_MAX_WIDTH_KM && this.kWorld > 0) this.instance(f);
    for (const b of this.batches) b.end();
    this.hover(f, iconPx);
  }

  /** Canvas CSS px of deposit i (x wrapped to the view), or null off screen. */
  private depScreen(f: FrameInfo, i: number, lift: number): { x: number; y: number } | null {
    let x = this.depXZ[i * 2];
    x += W * Math.round((f.view.centerX - x) / W);
    const d = this.deposits[i];
    const y = Math.max(0, this.ctx.assets.groundKmAt(d.lon, d.lat, f.view.widthKm, f.uniforms.uSeabedScale.value)) * f.uniforms.uExaggeration.value;
    this.hv.set(x, y, this.depXZ[i * 2 + 1]).project(f.camera3);
    if (this.hv.z > 1 || Math.abs(this.hv.x) > 1.05 || Math.abs(this.hv.y) > 1.05) return null;
    return { x: ((this.hv.x + 1) / 2) * f.view.viewportWidth, y: ((1 - this.hv.y) / 2) * f.view.viewportHeight - lift };
  }

  /**
   * M5 (GDD §6c "Nome do recurso ao passar o mouse nos depósitos"): the deposit under the pointer (its
   * miniature, or its enamel icon in Recursos) gets a parchment tooltip with the good's name and state.
   * Hit test ~10×/s or on pointer move; the tooltip follows the deposit every frame.
   */
  private hover(f: FrameInfo, iconPx: number): void {
    const ov = this.overlay;
    if (!ov) return;
    const m = ov.mouse;
    const d = this.deposits;
    const minis = f.view.widthKm < MINIATURE_MAX_WIDTH_KM && this.kWorld > 0.5;
    const icons = this.kIcons > 0.5;
    if (!(m.x === m.x) || d.length === 0 || (!minis && !icons)) {
      if (this.hoverDep >= 0) ov.setTip("", "", "", 0, 0);
      this.hoverDep = -1;
      return;
    }
    const real = f.uniforms.uRealTime.value;
    const kmpp = Math.max(1e-6, f.view.kmPerPixel);
    if (m.v !== this.hoverMouseV || real - this.hoverAt > 0.1) {
      this.hoverMouseV = m.v;
      this.hoverAt = real;
      let best = -1;
      let bestD = Infinity;
      const vb = f.view.visibleBoundsXZ;
      for (let i = 0; i < d.length; i++) {
        if (icons && !minis && this.depFade[i] < 0.5) continue;
        let x = this.depXZ[i * 2];
        x += W * Math.round((f.view.centerX - x) / W);
        const z = this.depXZ[i * 2 + 1];
        if (x < vb.minX - 60 || x > vb.maxX + 60 || z < vb.minZ - 60 || z > vb.maxZ + 60) continue;
        const p = this.depScreen(f, i, 0);
        if (!p) continue;
        const kit = kitOfGood(d[i].good);
        const r = icons ? iconPx * 0.65 : Math.max(9, ((KIT_FOOTPRINT_KM[kit] * (0.8 + 0.2 * Math.min(2, d[i].richness))) / kmpp) * 0.6);
        const dx = p.x - m.x;
        const dy = p.y - m.y;
        const dd = dx * dx + dy * dy;
        if (dd < r * r && dd < bestD) {
          bestD = dd;
          best = i;
        }
      }
      this.hoverDep = best;
    }
    const i = this.hoverDep;
    if (i < 0 || i >= d.length) {
      ov.setTip("", "", "", 0, 0);
      return;
    }
    const dep = d[i];
    const kit = kitOfGood(dep.good);
    const lift = icons ? iconPx * 0.75 + 6 : Math.min(60, (KIT_FOOTPRINT_KM[kit] / kmpp) * 0.5) + 8;
    const p = this.depScreen(f, i, lift);
    if (!p) {
      ov.setTip("", "", "", 0, 0);
      return;
    }
    const name = goodName(dep.good);
    const title = name.charAt(0).toUpperCase() + name.slice(1);
    const state = dep.exhausted ? "Esgotado" : dep.exploited ? "Em exploração" : "Intocado";
    const rich = dep.richness >= 1.4 ? " · rico" : dep.richness <= 0.6 ? " · pobre" : "";
    const left = !dep.exhausted && dep.left < 0.999 ? ` · resta ${Math.round(dep.left * 100)}%` : "";
    ov.setTip(`d${dep.id}`, title, `${state}${rich}${left}`, p.x, p.y);
  }

  // ------------------------------------------------------------------ data

  private ingest(snap: SimSnapshot, f: FrameInfo): void {
    const e = (snap as SimSnapshot & { economy?: EconSnapshot | null }).economy ?? null;
    const sn = snap.settlementNames;
    if (sn) for (let i = 0; i < sn.length; i++) this.names.set(sn[i].id, sn[i].name);
    if (e && !this.forceFake) {
      this.source = "sim";
      this.econ = e;
      if (e.deposits) this.setDeposits(e.deposits);
      if (e.map) {
        this.scalars = {
          ids: e.map.ids.slice(),
          sol: e.map.sol.slice(),
          instrucao: e.map.instrucao.slice(),
          feira: e.map.feira.slice(),
          feiraColor: e.map.feiraColor.slice(),
        };
        this.washDirty = true;
      }
      this.feiras = e.feiras;
      if (e.teia) this.teiaView = e.teia;
      this.teiaLayer.setData(this.teiaView, e.crownRoutes ?? [], e.polityId, snap.known);
      if (e.cities) this.setBuildings(e.cities, snap);
      // the sim still prices one virtual Feira per realm (no Feira partition, no organic flows):
      // show exactly that, from live data, until econ-market fills `map.feira` / `flows`
      const realm = this.isDegenerate(e);
      const now = f.uniforms.uRealTime.value;
      if (!realm) {
        this.realmMode = false;
        this.flows = e.flows;
        this.setHubs(e.feiras.map((fe) => ({ lon: fe.lon, lat: fe.lat, color: fe.color, name: fe.name })));
        this.dataSerial++;
      } else if (!this.realmMode || e.month !== this.lastRealmMonth || now - this.lastRealmBuild > REALM_REBUILD_S) {
        const monthChanged = e.month !== this.lastRealmMonth || !this.realmMode;
        this.realmMode = true;
        this.lastRealmMonth = e.month;
        this.lastRealmBuild = now;
        this.realmHubs = realmHubs(snap.polities, this.names, snap.settlements);
        this.polityFeiraColor.clear();
        for (const h of this.realmHubs) this.polityFeiraColor.set(h.polityId, h.color);
        const fl = realmFlows(snap.settlements, this.realmHubs, e.polityId, e.produced, this.flowScratch);
        for (const t of e.flows) fl.push(t);
        this.flows = fl;
        this.setHubs(this.realmHubs);
        if (monthChanged) this.washDirty = true;
        this.dataSerial++;
      }
      return;
    }
    // fakes: rebuild at most every 8 s of real time (settlements drift slowly)
    const now = f.uniforms.uRealTime.value;
    if (this.source === "fake" && now - this.lastFakeBuild < 8) return;
    this.lastFakeBuild = now;
    this.source = "fake";
    const s = snap.settlements;
    this.setDeposits(fakeDeposits(s));
    const sc: FakeScalars = fakeScalars(s);
    this.scalars = sc;
    this.fakeHubs = sc.hubs.map((i, k) => ({ lon: s.lon[i], lat: s.lat[i], color: sc.feiraColor[k] }));
    this.flows = fakeFlows(s, sc.hubs);
    this.feiras = [];
    this.setHubs(this.fakeHubs.map((h, k) => ({ ...h, name: `Feira de ${this.names.get(s.id[sc.hubs[k]]) ?? "?"}` })));
    this.washDirty = true;
    this.dataSerial++;
  }

  private setDeposits(d: DepositView[]): void {
    // keep each icon's fade across the yearly resend (no flash of the decluttered ones)
    const prevFade = new Map<number, number>();
    this.deposits.forEach((x, i) => prevFade.set(x.id, this.depFade[i] ?? 1));
    this.deposits = d.map((x) => ({ ...x }));
    this.depSerial++;
    const prio = (x: DepositView) =>
      (ICON_RARITY[x.good] ?? 1) + (x.exploited ? 2 : 0) - (x.exhausted ? 3 : 0) + 0.5 * Math.min(2, x.richness);
    this.depOrder = d.map((_, i) => i).sort((a, b) => prio(d[b]) - prio(d[a]) || d[a].id - d[b].id);
    this.depFade = Float32Array.from(d, (x) => prevFade.get(x.id) ?? 0);
    this.depFadeTo = new Float32Array(d.length).fill(1);
    this.declutterKmpp = -1;
    this.depXZ = new Float32Array(d.length * 2);
    const p = { x: 0, z: 0 };
    for (let i = 0; i < d.length; i++) {
      project(d[i].lon, d[i].lat, p);
      this.depXZ[i * 2] = p.x;
      this.depXZ[i * 2 + 1] = p.z;
    }
    this.washDirty = true;
  }

  private setBuildings(cities: CityEconView[], snap: SimSnapshot): void {
    const s = snap.settlements;
    const idx = new Map<number, number>();
    for (let i = 0; i < s.count; i++) idx.set(s.id[i], i);
    let total = 0;
    for (const c of cities) total += c.lots.length;
    if (this.bldF.length < total * 6) this.bldF = new Float32Array(total * 6 + 48);
    this.bldRgb.length = 0;
    const p = { x: 0, z: 0 };
    let n = 0;
    for (const c of cities) {
      const i = idx.get(c.settlementId);
      if (i === undefined) continue;
      project(s.lon[i], s.lat[i], p);
      const ringKm = 13 + 2.5 * s.stage[i];
      for (let l = 0; l < c.lots.length; l++) {
        const lot = c.lots[l];
        if (lot.building < 0) continue;
        const def = BUILDINGS[lot.building];
        const kit = def ? MODEL_KIT[def.model] : undefined;
        if (kit === undefined) continue;
        const ang = 0.6 + (l / Math.max(4, c.lots.length)) * Math.PI * 2 + c.settlementId * 0.37;
        const o = n * 6;
        this.bldF[o] = p.x + Math.cos(ang) * ringKm;
        this.bldF[o + 1] = p.z + Math.sin(ang) * ringKm;
        this.bldF[o + 2] = kit;
        this.bldF[o + 3] = lot.progress < 1 ? 2 : lot.staff <= 0 ? 2 : 0;
        this.bldF[o + 4] = kit === KIT.kiln || def.model === "incense" ? 1 : 0;
        this.bldF[o + 5] = ang + Math.PI * 0.5;
        const col = def.color ?? 0xc8a070;
        this.bldRgb.push([(col >> 16) & 255, (col >> 8) & 255, col & 255]);
        n++;
      }
    }
    this.bldN = n;
  }

  /** True while the sim sends no Feira partition (≤ 1 Feira id in the map scalars). */
  private isDegenerate(e: EconSnapshot): boolean {
    if (e.feiras.length > 1) return false;
    const sc = this.scalars;
    if (!sc || sc.feira.length === 0) return true;
    const f0 = sc.feira[0];
    for (let i = 1; i < sc.feira.length; i++) if (sc.feira[i] !== f0) return false;
    return true;
  }

  private setHubs(hubs: { lon: number; lat: number; color: number; name: string }[]): void {
    this.hubN = hubs.length;
    if (this.hubXZ.length < hubs.length * 2) this.hubXZ = new Float32Array(hubs.length * 2 + 32);
    this.hubRgb.length = hubs.length;
    this.labelItems.length = 0;
    const p = { x: 0, z: 0 };
    for (let i = 0; i < hubs.length; i++) {
      const h = hubs[i];
      project(h.lon, h.lat, p);
      // the tent stands just beside the town (cities are ≤ 18 km), never on top of it
      this.hubXZ[i * 2] = p.x + 9.5;
      this.hubXZ[i * 2 + 1] = p.z + 6;
      this.hubRgb[i] = [(h.color >> 16) & 255, (h.color >> 8) & 255, h.color & 255];
      this.labelItems.push({ name: h.name, color: h.color, x: p.x, z: p.z });
    }
    // biggest-first so the atlas cap keeps the important ones
    this.labels.set(this.labelItems, W);
  }

  // ------------------------------------------------------------------ wash

  private buildWash(mode: EconMode, snap: SimSnapshot | null): void {
    this.builtMode = mode;
    this.washDirty = false;
    this.sinceWash = 0;
    this.washMat.uniforms.uMode.value = MODE_INDEX[mode];
    const N = SIM_W * SIM_H;
    const W8 = this.washData;
    const aw = this.accW, ar = this.accR, ag = this.accG, ab = this.accB;
    aw.fill(0);
    ar.fill(0);
    ag.fill(0);
    ab.fill(0);
    const rgb = this.tmpRgb;
    const feiras = mode === "feiras";
    const splat = (lon: number, lat: number, rKm: number, w0: number, r: number, g: number, b: number) => {
      const cy = ((90 - lat) / 180) * SIM_H;
      const cx = ((lon + 180) / 360) * SIM_W;
      const cellKm = 40075 / SIM_W;
      const ry = (rKm * 2) / cellKm;
      const rx = ry / Math.max(0.15, Math.cos((lat * Math.PI) / 180));
      const y0 = Math.max(0, Math.floor(cy - ry)), y1 = Math.min(SIM_H - 1, Math.ceil(cy + ry));
      const x0 = Math.floor(cx - rx), x1 = Math.ceil(cx + rx);
      const inv = 1 / (rKm * rKm * 0.5);
      for (let y = y0; y <= y1; y++) {
        const dzk = (y + 0.5 - cy) * cellKm;
        const kx = cellKm * Math.max(0.15, Math.cos(((90 - ((y + 0.5) / SIM_H) * 180) * Math.PI) / 180));
        for (let xx = x0; xx <= x1; xx++) {
          const dxk = (xx + 0.5 - cx) * kx;
          const d2 = dxk * dxk + dzk * dzk;
          const w = w0 * Math.exp(-d2 * inv);
          if (w < 0.01) continue;
          const i = y * SIM_W + (((xx % SIM_W) + SIM_W) % SIM_W);
          if (feiras) {
            if (w > aw[i]) {
              aw[i] = w;
              ar[i] = r;
              ag[i] = g;
              ab[i] = b;
            }
          } else {
            aw[i] += w;
            ar[i] += w * r;
            ag[i] += w * g;
            ab[i] += w * b;
          }
        }
      }
    };
    if (mode === "recursos") {
      for (const d of this.deposits) {
        const c = GOOD_RGB[d.good] ?? [200, 200, 200];
        const k = d.exhausted ? 0.35 : 1;
        splat(d.lon, d.lat, 55 + 25 * d.richness, 0.9 * k, c[0] * k + 120 * (1 - k), c[1] * k + 118 * (1 - k), c[2] * k + 116 * (1 - k));
      }
    } else if (snap && this.scalars) {
      const s = snap.settlements;
      const sc = this.scalars;
      // settlement id → block index (both ascending by id: merge walk)
      let j = 0;
      for (let k = 0; k < sc.ids.length; k++) {
        const id = sc.ids[k];
        while (j < s.count && s.id[j] < id) j++;
        if (j >= s.count) break;
        if (s.id[j] !== id) continue;
        const stage = s.stage[j];
        if (mode === "feiras" && this.realmMode) {
          const col = this.polityFeiraColor.get(s.polityId[j]);
          if (col === undefined) continue;
          splat(s.lon[j], s.lat[j], 110 + 45 * stage, 1, (col >> 16) & 255, (col >> 8) & 255, col & 255);
        } else if (mode === "feiras") {
          const fe = sc.feira[k];
          if (fe === 0xffff) continue;
          const col = fe < sc.feiraColor.length && sc.feiraColor[fe] ? sc.feiraColor[fe] : feiraFallbackColor(fe);
          splat(s.lon[j], s.lat[j], 110 + 45 * stage, 1, (col >> 16) & 255, (col >> 8) & 255, col & 255);
        } else if (mode === "prosperidade") {
          solColor(sc.sol[k], rgb);
          splat(s.lon[j], s.lat[j], 45 + 24 * stage, 1, rgb[0], rgb[1], rgb[2]);
        } else {
          instrColor(sc.instrucao[k], rgb);
          splat(s.lon[j], s.lat[j], 45 + 24 * stage, 0.35 + 0.65 * sc.instrucao[k], rgb[0], rgb[1], rgb[2]);
        }
      }
    }
    for (let i = 0; i < N; i++) {
      const w = aw[i];
      const o = i * 4;
      if (w < 0.01) {
        W8[o + 3] = 0;
        continue;
      }
      if (feiras) {
        W8[o] = ar[i];
        W8[o + 1] = ag[i];
        W8[o + 2] = ab[i];
        W8[o + 3] = Math.min(255, w * 255);
      } else {
        W8[o] = ar[i] / w;
        W8[o + 1] = ag[i] / w;
        W8[o + 2] = ab[i] / w;
        W8[o + 3] = Math.min(255, (1 - Math.exp(-w * 1.6)) * 255);
      }
    }
    this.washTex.needsUpdate = true;
  }

  // ------------------------------------------------------------------ ribbons and icons

  private buildRibbons(): void {
    this.ribSerial = this.dataSerial;
    const fl = this.flows;
    const need = fl.length * RIBBON_SEGS * 3;
    if (need > this.ribCap) this.growRibbons(Math.max(need, this.ribCap * 2));
    const P = this.ribGeo.getAttribute("iP") as THREE.InstancedBufferAttribute;
    const Q = this.ribGeo.getAttribute("iQ") as THREE.InstancedBufferAttribute;
    const R = this.ribGeo.getAttribute("iR") as THREE.InstancedBufferAttribute;
    const pa = P.array as Float32Array, qa = Q.array as Float32Array, ra = R.array as Float32Array;
    let maxQ = 1;
    for (const x of fl) maxQ = Math.max(maxQ, x.qty);
    let n = 0;
    const a = { x: 0, z: 0 }, b = { x: 0, z: 0 };
    for (const x of fl) {
      project(x.fromLon, x.fromLat, a);
      project(x.toLon, x.toLat, b);
      let dx = b.x - a.x;
      if (dx > HALF_W) dx -= W;
      if (dx < -HALF_W) dx += W;
      const kind = x.kind === "terra" ? 0 : x.kind === "rio" ? 1 : x.kind === "mar" ? 2 : 3;
      const wpx = 2 + 5 * Math.sqrt(x.qty / maxQ);
      for (const off of WRAPS) {
        for (let s = 0; s < RIBBON_SEGS; s++) {
          const o = n * 4;
          pa[o] = a.x + off;
          pa[o + 1] = a.z;
          pa[o + 2] = a.x + off + dx;
          pa[o + 3] = b.z;
          qa[o] = s;
          qa[o + 1] = RIBBON_SEGS;
          qa[o + 2] = wpx;
          qa[o + 3] = kind;
          ra[n * 2] = x.blocked ? 1 : 0;
          ra[n * 2 + 1] = 0;
          n++;
        }
      }
    }
    this.ribGeo.instanceCount = n;
    this.buildMovers(maxQ);
    P.needsUpdate = true;
    Q.needsUpdate = true;
    R.needsUpdate = true;
  }

  /** Caravans / barges / ships: endpoints, heading, kit and mover count per flow, cached once per data change. */
  private buildMovers(maxQ: number): void {
    const fl = this.flows;
    if (this.flowGood.length < fl.length) {
      this.flowF = new Float32Array(fl.length * 8 + 64);
      this.flowGood = new Uint8Array(fl.length + 8);
    }
    const F = this.flowF;
    const a = { x: 0, z: 0 }, b = { x: 0, z: 0 };
    let n = 0;
    for (const x of fl) {
      if (x.blocked) continue;
      project(x.fromLon, x.fromLat, a);
      project(x.toLon, x.toLat, b);
      let dx = b.x - a.x;
      if (dx > HALF_W) dx -= W;
      if (dx < -HALF_W) dx += W;
      const dz = b.z - a.z;
      const len = Math.hypot(dx, dz);
      if (len < 1) continue;
      const kit = x.kind === "rio" ? KIT.barge : x.kind === "mar" || (x.kind === "tratado" && len > 1500) ? KIT.ship : KIT.caravan;
      const o = n * 8;
      F[o] = a.x;
      F[o + 1] = a.z;
      F[o + 2] = dx;
      F[o + 3] = dz;
      F[o + 4] = len;
      F[o + 5] = kit;
      F[o + 6] = kit === KIT.ship ? 26 : kit === KIT.barge ? 14 : 10; // km per animation second
      // density by volume: 1 mover for a trickle, up to 6 on the big arteries (and more on long routes)
      F[o + 7] = Math.min(8, 1 + Math.floor(5 * Math.sqrt(x.qty / maxQ)) + Math.floor(len / 900));
      this.flowGood[n] = x.good;
      n++;
    }
    this.flowN = n;
  }

  private buildIcons(): void {
    this.iconSerial = this.depSerial;
    const d = this.deposits;
    const pos = new Float32Array(d.length * 3 * 3);
    const ii = new Float32Array(d.length * 4 * 3);
    let n = 0;
    for (const off of WRAPS) {
      for (let i = 0; i < d.length; i++) {
        pos[n * 3] = this.depXZ[i * 2] + off;
        pos[n * 3 + 2] = this.depXZ[i * 2 + 1];
        ii[n * 4] = d[i].good;
        ii[n * 4 + 1] = d[i].exhausted ? 1 : d[i].exploited ? 0 : 2;
        ii[n * 4 + 2] = this.depFade[i] ?? 1;
        ii[n * 4 + 3] = (d[i].id * 0.618) % 1; // bob phase
        n++;
      }
    }
    this.iconII = ii;
    this.iconAttr = new THREE.BufferAttribute(ii, 4);
    this.iconGeo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    this.iconGeo.setAttribute("iI", this.iconAttr);
    this.iconGeo.setDrawRange(0, n);
  }

  /**
   * Greedy screen-space declutter of the deposit icons: in priority order, an icon is kept when no
   * kept icon lies within 0.8 (regional) to 1.35 (world) icons of it (km per px at the view centre). Recomputed only when the
   * zoom changes by > 5 % or the deposits change; the fades ease, so icons dissolve, never pop.
   */
  private declutterIcons(f: FrameInfo, px: number): void {
    const d = this.deposits;
    const n = d.length;
    if (n === 0 || !this.iconAttr) return;
    const kmpp = f.view.kmPerPixel;
    if (this.declutterSerial !== this.depSerial || Math.abs(kmpp / this.declutterKmpp - 1) > 0.05) {
      this.declutterSerial = this.depSerial;
      this.declutterKmpp = kmpp;
      // wider spacing at the world view (calm), near-touching at regional zoom (everything shows)
      const w = f.view.widthKm;
      const t = Math.max(0, Math.min(1, (w - 4000) / 12000));
      const s = Math.max(1, px * (0.8 + 0.55 * t * t * (3 - 2 * t)) * kmpp);
      const cells = this.declutterCells;
      for (const v of cells.values()) v.length = 0;
      const key = (cx: number, cz: number) => (cx + 4096) * 8192 + (cz + 4096);
      for (const i of this.depOrder) {
        const x = this.depXZ[i * 2];
        const z = this.depXZ[i * 2 + 1];
        const cx = Math.floor(x / s);
        const cz = Math.floor(z / s);
        let free = true;
        for (let dx = -1; dx <= 1 && free; dx++) {
          for (let dz = -1; dz <= 1 && free; dz++) {
            const list = cells.get(key(cx + dx, cz + dz));
            if (!list) continue;
            for (const j of list) {
              const ex = this.depXZ[j * 2] - x;
              const ez = this.depXZ[j * 2 + 1] - z;
              if (ex * ex + ez * ez < s * s) {
                free = false;
                break;
              }
            }
          }
        }
        this.depFadeTo[i] = free ? 1 : 0;
        if (free) {
          const k = key(cx, cz);
          const list = cells.get(k);
          if (list) list.push(i);
          else cells.set(k, [i]);
        }
      }
    }
    // ease towards the targets; upload only while something moves
    const r = 1 - Math.exp(-f.dt * 5);
    let moved = false;
    for (let i = 0; i < n; i++) {
      const a = this.depFade[i];
      const b = this.depFadeTo[i];
      if (a === b) continue;
      const v = Math.abs(b - a) < 0.01 ? b : a + (b - a) * r;
      this.depFade[i] = v;
      moved = true;
      for (let w = 0; w < WRAPS.length; w++) this.iconII[(w * n + i) * 4 + 2] = v;
    }
    if (moved) this.iconAttr.needsUpdate = true;
  }

  // ------------------------------------------------------------------ per-frame miniatures

  private instance(f: FrameInfo): void {
    const vb = f.view.visibleBoundsXZ;
    const pad = 40;
    const wk = this.kWorld;
    const inView = (x: number, z: number) => x > vb.minX - pad && x < vb.maxX + pad && z > vb.minZ - pad && z < vb.maxZ + pad;
    // deposits
    const d = this.deposits;
    for (const off of f.view.wrapOffsets) {
      for (let i = 0; i < d.length; i++) {
        const x = this.depXZ[i * 2] + off, z = this.depXZ[i * 2 + 1];
        if (!inView(x, z)) continue;
        const dep = d[i];
        const kit = kitOfGood(dep.good);
        const km = KIT_FOOTPRINT_KM[kit] * (0.8 + 0.2 * Math.min(2, dep.richness));
        const yaw = ((dep.id * 2.399) % 6.283) - 3.14;
        const state = dep.exhausted ? 1 : dep.exploited ? 0 : 2;
        this.batches[kit].push(x, z, km, wk, yaw, dep.richness, state, dep.good === GOOD.incenso || kit === KIT.kiln ? 1 : 0, GOOD_RGB[dep.good]);
      }
    }
    // the player's buildings round its cities (forge / kiln glow and smoke, fields, herds, boats)
    const B = this.bldF;
    for (let i = 0; i < this.bldN; i++) {
      const o = i * 6;
      const kit = B[o + 2];
      const km = KIT_FOOTPRINT_KM[kit] * 0.55;
      for (const off of f.view.wrapOffsets) {
        const x = B[o] + off, z = B[o + 1];
        if (inView(x, z)) this.batches[kit].push(x, z, km, wk, B[o + 5], 1, B[o + 3], B[o + 4], this.bldRgb[i]);
      }
    }
    // Feira tents
    if (this.kTents > 0) {
      for (let i = 0; i < this.hubN; i++) {
        const tx = this.hubXZ[i * 2], tz = this.hubXZ[i * 2 + 1];
        for (const off of f.view.wrapOffsets) if (inView(tx + off, tz)) this.batches[KIT.tent].push(tx + off, tz, KIT_FOOTPRINT_KM[KIT.tent], this.kTents, 0.4, 1, 0, 0, this.hubRgb[i]);
      }
    }
    // caravans / barges / ships along the flows (gentle bow, there and back); they give way to the
    // web's own movers in the Teia mode
    const t = f.uniforms.uAnimTime.value;
    const flowK = 1 - this.teiaLayer.k;
    const F = this.flowF;
    for (let k = 0; k < this.flowN; k++) {
      const o = k * 8;
      const ax = F[o], az = F[o + 1], dx = F[o + 2], dz = F[o + 3], len = F[o + 4];
      const kit = F[o + 5], speed = F[o + 6], m = F[o + 7];
      // cheap reject: the whole route's box is off screen
      const minX = Math.min(ax, ax + dx) - len * 0.1, maxX = Math.max(ax, ax + dx) + len * 0.1;
      const minZ = Math.min(az, az + dz) - len * 0.1, maxZ = Math.max(az, az + dz) + len * 0.1;
      let any = false;
      for (const off of f.view.wrapOffsets) if (maxX + off > vb.minX - pad && minX + off < vb.maxX + pad && maxZ > vb.minZ - pad && minZ < vb.maxZ + pad) any = true;
      if (!any) continue;
      const nx = -dz, nz = dx;
      const rgb = GOOD_RGB[this.flowGood[k]] ?? GOOD_RGB[0];
      const batch = this.batches[kit];
      const km = KIT_FOOTPRINT_KM[kit];
      for (let j = 0; j < m; j++) {
        // even movers outbound, odd ones homebound
        let s = (t * speed) / len + j / m + k * 0.137;
        s -= Math.floor(s);
        const back = j % 2 === 1;
        const ss = back ? 1 - s : s;
        const bow = 0.08 * Math.sin(Math.PI * ss);
        const x = ax + dx * ss + nx * bow;
        const z = az + dz * ss + nz * bow;
        const dbow = 0.08 * Math.PI * Math.cos(Math.PI * ss);
        let hx = dx + nx * dbow, hz = dz + nz * dbow;
        if (back) {
          hx = -hx;
          hz = -hz;
        }
        const yaw = Math.atan2(hz, hx);
        const fade = Math.min(1, ss * 12, (1 - ss) * 12);
        for (const off of f.view.wrapOffsets) {
          if (!inView(x + off, z)) continue;
          batch.push(x + off, z, km, fade * wk * flowK, yaw, 1, 0, 0, rgb);
        }
      }
    }
    // M5 Teia: caravans, barges and ships along every edge of the web with volume (Teia mode only)
    const tk = this.teiaLayer.k;
    if (tk > 0.01) {
      const T = this.teiaLayer.movers;
      for (let k = 0; k < this.teiaLayer.moverN; k++) {
        const o = k * TEIA_MOVER_STRIDE;
        const ax = T[o], az = T[o + 1], dx = T[o + 2], dz = T[o + 3], len = T[o + 4];
        const kit = T[o + 5], speed = T[o + 6], m = T[o + 7];
        const minX = Math.min(ax, ax + dx) - len * 0.1, maxX = Math.max(ax, ax + dx) + len * 0.1;
        const minZ = Math.min(az, az + dz) - len * 0.1, maxZ = Math.max(az, az + dz) + len * 0.1;
        let any = false;
        for (const off of f.view.wrapOffsets) if (maxX + off > vb.minX - pad && minX + off < vb.maxX + pad && maxZ > vb.minZ - pad && minZ < vb.maxZ + pad) any = true;
        if (!any) continue;
        const nx = -dz, nz = dx;
        const rgb = this.teiaLayer.moverRgb[k];
        const batch = this.batches[kit];
        const km = KIT_FOOTPRINT_KM[kit];
        for (let j = 0; j < m; j++) {
          let s = (t * speed) / len + j / m + k * 0.211;
          s -= Math.floor(s);
          const back = j % 2 === 1;
          const ss = back ? 1 - s : s;
          const x = ax + dx * ss + nx * 0.08 * Math.sin(Math.PI * ss);
          const z = az + dz * ss + nz * 0.08 * Math.sin(Math.PI * ss);
          const dbow = 0.08 * Math.PI * Math.cos(Math.PI * ss);
          let hx = dx + nx * dbow, hz = dz + nz * dbow;
          if (back) {
            hx = -hx;
            hz = -hz;
          }
          const yaw = Math.atan2(hz, hx);
          const fade = Math.min(1, ss * 12, (1 - ss) * 12);
          for (const off of f.view.wrapOffsets) {
            if (!inView(x + off, z)) continue;
            batch.push(x + off, z, km, fade * wk * tk, yaw, 1, 0, 0, rgb);
          }
        }
      }
    }
    void HEIGHT_K;
  }

  dispose(): void {
    for (const b of this.batches) b.dispose();
    for (const m of this.kitMats) m.dispose();
    for (const g of this.kitsBase) g.dispose();
    this.washTex.dispose();
    this.washMat.dispose();
    this.wash.geometry.dispose();
    this.ribGeo.dispose();
    this.ribMat.dispose();
    this.iconGeo.dispose();
    this.iconMat.dispose();
    this.iconTex?.dispose();
    this.labels.dispose();
    this.teiaLayer.dispose();
    uTeiaFocus.value = 0;
    if (this.overlay) releaseMapOverlay(this.ctx.three.renderer.domElement);
    this.overlay = null;
    delete (window as unknown as { __topkingsEconRender?: unknown }).__topkingsEconRender;
  }
}

export function createEconomyLayer(ctx: LayerContext): RenderLayer | null {
  return new EconomyLayer(ctx);
}
