/**
 * GDD §6f territory overlay layer: city territories ("Ver área"), the selected colonist's founding
 * preview (gold 100 km safety circle, red 100 km no-founding discs round every town, the territory
 * split it would cause, the nodes that would change hands), faint internal borders between the
 * player's own towns in the Reinos map at close zoom, a cursor hint ("Pode fundar aqui" / the
 * refusal) while a colonist is selected, and the GDD §6f "Revolta" map mode (every city territory
 * painted green → red by its revolt %, from SimSnapshot.cityRevolt).
 *
 * Data: SimSnapshot.cityTerritory (town id per cell; null = unchanged, kept here), the settlement
 * block (copied: snapshot buffers are pooled), economy deposits, and the HUD view state in ./store.
 * Two NEAREST data textures are rebuilt only when their inputs change; the pass is one full-screen
 * triangle (./shaders.ts) that is hidden while nothing is shown. No per-frame allocations.
 */
import * as THREE from "three";
import type { FrameInfo, LayerContext, RenderLayer } from "../core/contract";
import { RENDER_ORDER } from "../core/contract";
import { unproject } from "../core/projection";
import { REVOLT_FLAG, type CityRevoltBlock } from "../../sim/society/revolt";
import { SETTLEMENT_FLAG, SIM_CELLS, SIM_H, SIM_W, simCellOf, simLatOf, simLonOf, type SimSnapshot } from "../../sim/types";
import type { ArmyInfo } from "../../sim/crownTypes";
import { CITY_MIN_KM, CITY_SAFE_KM, FOUND_REFUSAL_TEXT, NODE_CLEAR_KM, foundRefusalText } from "../../sim/society/territory";
import { getCityArea, getFoundOverlay, overlaySerial } from "./store";
import { FOOD_PEOPLE, STAGE_SQRT, TOWN_CAP_MULT, eraFactor } from "../../sim/society/tuning";
import { TERR_FRAG, TERR_VERT } from "./shaders";

/** Towns are stamped into tRing on cells whose centre is within this distance. */
const RING_STAMP_KM = 150;
/** tRing offset ranges (± degrees). */
const RING_LON = 8;
const RING_LAT = 4;
/** Internal borders between own towns show below this view width (km). */
const INTERNAL_MAX_WIDTH_KM = 3600;
const MAX_NODES = 16;
/** People a colony brings (a new aldeia): land that feeds fewer is "poor" (yellow). */
const COLONY_PEOPLE = 1000;

/** People an aldeia on a cell of landFood code `lf` (SimStatic.landFood, ≥ 1) can keep in `yearAS`. */
export function aldeiaCapOf(lf: number, yearAS: number): number {
  return ((lf - 1) / 28) * FOOD_PEOPLE * eraFactor(yearAS) * TOWN_CAP_MULT * STAGE_SQRT[1];
}

function kmBetween(lon1: number, lat1: number, lon2: number, lat2: number): number {
  let dl = lon2 - lon1;
  dl -= 360 * Math.round(dl / 360);
  const c = Math.cos(((lat1 + lat2) * Math.PI) / 360);
  const x = dl * 111.32 * c;
  const y = (lat2 - lat1) * 110.57;
  return Math.sqrt(x * x + y * y);
}

function isColonist(a: ArmyInfo): boolean {
  if ((a.kind as string) === "colonists") return true;
  const units = a.units;
  if (!units) return false;
  for (let i = 0; i < units.length; i++) if ((units[i].kind as string) === "colono") return true;
  return false;
}

export function createTerritoryLayer(ctx: LayerContext): RenderLayer {
  return new TerritoryLayer(ctx);
}

class TerritoryLayer implements RenderLayer {
  readonly name = "territory";
  readonly object = new THREE.Group();
  private ctx: LayerContext;
  private mat: THREE.ShaderMaterial;
  private mesh: THREE.Mesh;
  private vp = new THREE.Matrix4();
  private terrData = new Uint8Array(SIM_CELLS * 4);
  private terrTex: THREE.DataTexture;
  private ringData = new Uint8Array(SIM_CELLS * 4);
  private ringDist = new Float32Array(SIM_CELLS);
  private ringTex: THREE.DataTexture;
  // Revolta map mode
  private revData = new Uint8Array(SIM_CELLS * 4);
  private revTex: THREE.DataTexture;
  private revBlock: CityRevoltBlock | null = null;
  private revSerial = 0;
  private revKey = new Float64Array([-1, -1]);
  // colonist founding wash (Civ-style: green good, yellow poor, red no)
  private suitData = new Uint8Array(SIM_CELLS * 4);
  private suitTex: THREE.DataTexture;
  /** Inputs of the last tSuit build: plane serial, player, town serial, decade, static serial. */
  private suitKey = new Float64Array([-1, -1, -1, -1, -1]);
  private suitStatic: unknown = null;
  private suitStaticSerial = 0;
  private sinceSuit = 1e9;
  private kSuit = 0;
  private yearAS = 4000;
  private sinceRev = 1e9;
  private kRev = 0;
  // sim data kept across snapshots
  private lastVersion = -1;
  private plane: Int32Array | null = null;
  private planeSerial = 0;
  private names = new Map<number, string>();
  private depLon = new Float32Array(0);
  private depLat = new Float32Array(0);
  private depLive = new Uint8Array(0);
  // fixed towns (non-mobile settlements), copied from the pooled block
  private townN = 0;
  private townId = new Uint32Array(0);
  private townLon = new Float32Array(0);
  private townLat = new Float32Array(0);
  private townPol = new Uint16Array(0);
  private townSig = 0;
  private townSerial = 0;
  private polOfTown = new Map<number, number>();
  // build keys
  /** Inputs of the last tTerr build: plane serial, overlay serial, player, preview colonist, town serial. */
  private terrKey = new Float64Array([-1, -1, -1, -1, -1]);
  private sinceTerr = 1e9;
  private builtRingSerial = -1;
  // eased strengths
  private kTerr = 0;
  private kInternal = 0;
  private kRings = 0;
  private kFocus = 0;
  private focusLon = 0;
  private focusLat = 0;
  private focusSnap = false;
  private tone = 0;
  // colonist
  private colonist: ArmyInfo | null = null;
  // cursor hint
  private hint: HTMLDivElement | null = null;
  private hintText = "";
  private mouseX = -1;
  private mouseY = -1;
  private mouseIn = false;
  private mouseMoved = false;
  private sinceHint = 0;
  private ray = new THREE.Vector3();
  private ll = { lon: 0, lat: 0 };
  private onMove = (e: PointerEvent): void => {
    if (e.pointerType !== "mouse") return;
    this.mouseX = e.clientX;
    this.mouseY = e.clientY;
    this.mouseIn = true;
    this.mouseMoved = true;
  };
  private onLeave = (): void => {
    this.mouseIn = false;
    this.mouseMoved = true;
  };

  constructor(ctx: LayerContext) {
    this.ctx = ctx;
    this.object.name = "territory";
    const tex = (d: Uint8Array) => {
      const t = new THREE.DataTexture(d, SIM_W, SIM_H, THREE.RGBAFormat, THREE.UnsignedByteType);
      t.minFilter = THREE.NearestFilter;
      t.magFilter = THREE.NearestFilter;
      t.wrapS = THREE.RepeatWrapping;
      t.generateMipmaps = false;
      t.needsUpdate = true;
      return t;
    };
    this.terrTex = tex(this.terrData);
    this.ringTex = tex(this.ringData);
    this.revTex = tex(this.revData);
    this.suitTex = tex(this.suitData);
    const nodes: THREE.Vector4[] = [];
    for (let i = 0; i < MAX_NODES; i++) nodes.push(new THREE.Vector4());
    const u = ctx.uniforms as unknown as Record<string, THREE.IUniform>;
    this.mat = new THREE.ShaderMaterial({
      uniforms: {
        ...u,
        uInvViewProj: { value: new THREE.Matrix4() },
        tTerr: { value: this.terrTex },
        tRing: { value: this.ringTex },
        tRev: { value: this.revTex },
        tSuit: { value: this.suitTex },
        uSuitK: { value: 0 },
        uRevK: { value: 0 },
        uTerrK: { value: 0 },
        uInternalK: { value: 0 },
        uRingsK: { value: 0 },
        uFocus: { value: new THREE.Vector4() },
        uFocusTone: { value: 0 },
        uNodes: { value: nodes },
        uRingLon: { value: RING_LON },
        uRingLat: { value: RING_LAT },
      },
      vertexShader: TERR_VERT,
      fragmentShader: TERR_FRAG,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      blending: THREE.CustomBlending,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneMinusSrcAlphaFactor,
      blendSrcAlpha: THREE.OneFactor,
      blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
    });
    const tri = new THREE.BufferGeometry();
    tri.setAttribute("position", new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
    this.mesh = new THREE.Mesh(tri, this.mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = RENDER_ORDER.political + 2;
    this.mesh.visible = false;
    this.mesh.onBeforeRender = (_r, _s, cam) => {
      this.vp.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
      (this.mat.uniforms.uInvViewProj.value as THREE.Matrix4).copy(this.vp).invert();
    };
    this.object.add(this.mesh);
    const cv = ctx.three.renderer.domElement;
    cv.addEventListener("pointermove", this.onMove, { passive: true });
    cv.addEventListener("pointerleave", this.onLeave, { passive: true });
  }

  // ------------------------------------------------------------------ data

  private ingest(snap: SimSnapshot): void {
    this.yearAS = snap.yearAS;
    if (snap.cityTerritory && snap.cityTerritory !== this.plane && snap.cityTerritory.length === SIM_CELLS) {
      this.plane = snap.cityTerritory;
      this.planeSerial++;
    }
    if (snap.cityRevolt && snap.cityRevolt !== this.revBlock) {
      this.revBlock = snap.cityRevolt;
      this.revSerial++;
    }
    const sn = snap.settlementNames;
    if (sn) for (let i = 0; i < sn.length; i++) this.names.set(sn[i].id, sn[i].name);
    const deps = snap.economy?.deposits;
    if (deps) {
      const n = deps.length;
      if (this.depLon.length !== n) {
        this.depLon = new Float32Array(n);
        this.depLat = new Float32Array(n);
        this.depLive = new Uint8Array(n);
      }
      for (let i = 0; i < n; i++) {
        this.depLon[i] = deps[i].lon;
        this.depLat[i] = deps[i].lat;
        this.depLive[i] = deps[i].exhausted ? 0 : 1;
      }
    }
    // fixed towns (copy: the block goes back to the worker's pool)
    const b = snap.settlements;
    if (!b) return;
    let n = 0;
    let sig = 0;
    for (let i = 0; i < b.count; i++) {
      if (b.flags[i] & SETTLEMENT_FLAG.mobile) continue;
      n++;
      sig = (Math.imul(sig, 31) + b.id[i] * 7 + b.polityId[i] + Math.round(b.lon[i] * 100)) | 0;
    }
    sig = (sig ^ n) | 0;
    if (sig === this.townSig && n === this.townN) return;
    this.townSig = sig;
    if (this.townId.length < n) {
      const cap = Math.max(64, n * 2);
      this.townId = new Uint32Array(cap);
      this.townLon = new Float32Array(cap);
      this.townLat = new Float32Array(cap);
      this.townPol = new Uint16Array(cap);
    }
    this.polOfTown.clear();
    let k = 0;
    for (let i = 0; i < b.count; i++) {
      if (b.flags[i] & SETTLEMENT_FLAG.mobile) continue;
      this.townId[k] = b.id[i];
      this.townLon[k] = b.lon[i];
      this.townLat[k] = b.lat[i];
      this.townPol[k] = b.polityId[i];
      this.polOfTown.set(b.id[i], b.polityId[i]);
      k++;
    }
    this.townN = n;
    this.townSerial++;
  }

  /** tTerr: classes for the focus / preview, own-town keys for the internal borders. */
  private buildTerr(player: number, colonistId: number): void {
    const d = this.terrData;
    d.fill(0);
    const plane = this.plane;
    const area = getCityArea();
    const found = getFoundOverlay();
    const pol = this.polOfTown;
    if (plane && player) {
      for (let c = 0; c < SIM_CELLS; c++) {
        const id = plane[c];
        if (!id || pol.get(id) !== player) continue;
        const i = c * 4;
        d[i] = 3;
        d[i + 1] = id & 255;
        d[i + 2] = (id >> 8) & 255;
        d[i + 3] = 255;
      }
    }
    if (area) {
      if (plane && pol.has(area.id)) {
        for (let c = 0; c < SIM_CELLS; c++) if (plane[c] === area.id) d[c * 4] = 1;
      } else for (const c of area.cells) d[c * 4] = 1;
    } else if (found && colonistId && found.armyId === colonistId) {
      if (plane && found.losers.length) {
        for (let c = 0; c < SIM_CELLS; c++) {
          const id = plane[c];
          if (id && found.losers.includes(id)) d[c * 4] = 2;
        }
      }
      for (const c of found.cells) {
        const i = c * 4;
        d[i] = 1;
        d[i + 3] = 0;
      }
    }
    this.terrTex.needsUpdate = true;
  }

  /**
   * tSuit: where the selected colonist may found and how good the land is. R class (0 none,
   * 1 red: water's edge excluded — ice, Ermo, a Rascunho's guard or another realm's town land;
   * 2 yellow: the land keeps fewer than the colony's 1,000 people, or its aldeia would get Campos 0;
   * 3 green), G quality 0…255
   * (aldeia capacity / 2,000). The 100 km discs round towns come from tRing in the shader.
   */
  private buildSuit(player: number): void {
    const d = this.suitData;
    d.fill(0);
    const st = this.ctx.sim.static;
    const lfm = st?.landFood;
    const nf = st?.noFound;
    if (!lfm || lfm.length !== SIM_CELLS) {
      this.suitTex.needsUpdate = true;
      return;
    }
    const plane = this.plane;
    const pol = this.polOfTown;
    // Campos of the aldeia each cell would get (economy rule): green needs a Fazenda to be possible.
    const lcm = st?.landCampos && st.landCampos.length === SIM_CELLS ? st.landCampos : null;
    const perCode = aldeiaCapOf(29, this.yearAS); // capacity per food3 unit (code 29 = food3 1)
    for (let c = 0; c < SIM_CELLS; c++) {
      const lf = lfm[c];
      const i = c * 4;
      let cls: number;
      let q = 0;
      if (lf === 0 || (nf && nf[c])) cls = 1;
      else {
        const id = plane ? plane[c] : 0;
        const owner = id ? pol.get(id) : undefined;
        if (owner !== undefined && owner !== player) cls = 1;
        else {
          const cap = ((lf - 1) / 28) * perCode;
          cls = cap >= COLONY_PEOPLE && (!lcm || lcm[c] > 0) ? 3 : 2;
          q = Math.min(255, Math.round((cap / 2000) * 255));
        }
      }
      d[i] = cls;
      d[i + 1] = q;
    }
    this.suitTex.needsUpdate = true;
  }

  /** tRev: revolt % and flags of the town owning every cell (Revolta map mode). */
  private buildRev(): void {
    const d = this.revData;
    d.fill(0);
    const plane = this.plane;
    const b = this.revBlock;
    if (plane && b) {
      const idx = new Map<number, number>();
      for (let k = 0; k < b.ids.length; k++) idx.set(b.ids[k], k);
      let lastId = -1;
      let lastK = -1;
      for (let c = 0; c < SIM_CELLS; c++) {
        const id = plane[c];
        if (!id) continue;
        if (id !== lastId) {
          lastId = id;
          lastK = idx.get(id) ?? -1;
        }
        if (lastK < 0) continue;
        const fl = b.flags[lastK];
        const i = c * 4;
        d[i] = Math.min(200, b.revolt[lastK] * 2);
        d[i + 1] = id & 255;
        d[i + 2] = (id >> 8) & 255;
        d[i + 3] =
          1 |
          (fl & REVOLT_FLAG.imminent ? 2 : 0) |
          (fl & REVOLT_FLAG.risen ? 4 : 0) |
          (fl & REVOLT_FLAG.capital ? 8 : 0) |
          (fl & REVOLT_FLAG.calm ? 16 : 0);
      }
    }
    this.revTex.needsUpdate = true;
  }

  /** tRing: the nearest fixed town to every cell centre within RING_STAMP_KM. */
  private buildRing(): void {
    const d = this.ringData;
    const dist = this.ringDist;
    d.fill(0);
    dist.fill(1e9);
    const cellKmY = (Math.PI * 6371) / SIM_H;
    for (let t = 0; t < this.townN; t++) {
      const lon = this.townLon[t];
      const lat = this.townLat[t];
      const c0 = simCellOf(lon, lat);
      const x0 = c0 % SIM_W;
      const y0 = (c0 - x0) / SIM_W;
      const ry = Math.ceil(RING_STAMP_KM / cellKmY) + 1;
      for (let dy = -ry; dy <= ry; dy++) {
        const y = y0 + dy;
        if (y < 0 || y >= SIM_H) continue;
        const clat = simLatOf(y * SIM_W);
        const kx = Math.max(4, cellKmY * Math.cos((clat * Math.PI) / 180));
        const rx = Math.min((SIM_W >> 1) - 1, Math.ceil(RING_STAMP_KM / kx) + 1);
        for (let dx = -rx; dx <= rx; dx++) {
          const c = y * SIM_W + ((x0 + dx + SIM_W) % SIM_W);
          const clon = simLonOf(c);
          const km = kmBetween(clon, clat, lon, lat);
          if (km > RING_STAMP_KM || km >= dist[c]) continue;
          let dl = lon - clon;
          dl -= 360 * Math.round(dl / 360);
          const da = lat - clat;
          if (Math.abs(dl) > RING_LON || Math.abs(da) > RING_LAT) continue;
          dist[c] = km;
          const cl = 1 + Math.round(((dl + RING_LON) / (2 * RING_LON)) * 65534);
          const ca = 1 + Math.round(((da + RING_LAT) / (2 * RING_LAT)) * 65534);
          const i = c * 4;
          d[i] = cl & 255;
          d[i + 1] = cl >> 8;
          d[i + 2] = ca & 255;
          d[i + 3] = ca >> 8;
        }
      }
    }
    this.ringTex.needsUpdate = true;
  }

  // ------------------------------------------------------------------ frame

  update(f: FrameInfo): void {
    const sim = this.ctx.sim;
    const snap = sim.snapshot;
    if (snap && sim.version !== this.lastVersion) {
      this.lastVersion = sim.version;
      this.ingest(snap);
    }
    const player = sim.playerPolity;
    // the selected colonist of the player (live position from the snapshot)
    let col: ArmyInfo | null = null;
    const sel = sim.selectedArmy;
    if (sel && player && snap?.armies) {
      const arr = snap.armies;
      for (let i = 0; i < arr.length; i++) {
        const a = arr[i];
        if (a.id !== sel) continue;
        if (a.polityId === player && isColonist(a)) col = a;
        break;
      }
    }
    this.colonist = col;
    const area = getCityArea();
    const found = getFoundOverlay();
    const ease = (v: number, to: number, r: number) => {
      const nv = v + (to - v) * (1 - Math.exp(-f.dt * r));
      return Math.abs(nv - to) < 0.003 ? to : nv;
    };

    // ---- what is shown ----
    const previewOn = !area && !!col && !!found && found.armyId === col.id && kmBetween(found.lon, found.lat, col.lon, col.lat) < 25;
    const terrTarget = area || previewOn ? 1 : 0;
    const internalTarget = player && sim.mapMode === "reinos" && f.view.widthKm < INTERNAL_MAX_WIDTH_KM ? 1 - Math.max(0, (f.view.widthKm - INTERNAL_MAX_WIDTH_KM * 0.6) / (INTERNAL_MAX_WIDTH_KM * 0.4)) : 0;
    const ringsTarget = col && !area ? 1 : 0;
    const suitTarget = ringsTarget && this.ctx.sim.static?.landFood ? 1 : 0;
    this.kSuit = ease(this.kSuit, suitTarget, 4);
    const focusTarget = area || col ? 1 : 0;
    this.kTerr = ease(this.kTerr, terrTarget, 4);
    this.kInternal = ease(this.kInternal, internalTarget, 3);
    this.kRings = ease(this.kRings, ringsTarget, 4);
    this.kFocus = ease(this.kFocus, focusTarget, 5);
    const revTarget = sim.mapMode === "revolta" && this.plane && this.revBlock ? 1 : 0;
    this.kRev = ease(this.kRev, revTarget, 3.4);

    // ---- data textures (only when their inputs change) ----
    this.sinceTerr += f.dt;
    if (this.kTerr > 0 || this.kInternal > 0 || terrTarget || internalTarget) {
      const k = this.terrKey;
      const ov = overlaySerial();
      const cid = previewOn && col ? col.id : 0;
      const stale = k[0] !== this.planeSerial || k[1] !== ov || k[2] !== player || k[3] !== cid || k[4] !== this.townSerial;
      if (stale && (this.sinceTerr > 0.35 || k[1] !== ov || k[3] !== cid)) {
        k[0] = this.planeSerial;
        k[1] = ov;
        k[2] = player;
        k[3] = cid;
        k[4] = this.townSerial;
        this.sinceTerr = 0;
        this.buildTerr(player, previewOn && col ? col.id : 0);
      }
    }
    this.sinceRev += f.dt;
    if (revTarget || this.kRev > 0) {
      const k = this.revKey;
      if ((k[0] !== this.planeSerial || k[1] !== this.revSerial) && (this.sinceRev > 0.4 || k[0] < 0)) {
        k[0] = this.planeSerial;
        k[1] = this.revSerial;
        this.sinceRev = 0;
        this.buildRev();
      }
    }
    this.sinceSuit += f.dt;
    if (suitTarget || this.kSuit > 0) {
      const st = this.ctx.sim.static;
      if (st !== this.suitStatic) {
        this.suitStatic = st;
        this.suitStaticSerial++;
      }
      const k = this.suitKey;
      const decade = Math.floor(this.yearAS / 10);
      const stale = k[0] !== this.planeSerial || k[1] !== player || k[2] !== this.townSerial || k[3] !== decade || k[4] !== this.suitStaticSerial;
      if (stale && (this.sinceSuit > 0.5 || k[4] !== this.suitStaticSerial)) {
        k[0] = this.planeSerial;
        k[1] = player;
        k[2] = this.townSerial;
        k[3] = decade;
        k[4] = this.suitStaticSerial;
        this.sinceSuit = 0;
        this.buildSuit(player);
      }
    }
    if ((ringsTarget || this.kRings > 0) && this.builtRingSerial !== this.townSerial) {
      this.builtRingSerial = this.townSerial;
      this.buildRing();
    }

    // ---- focus circle ----
    const u = this.mat.uniforms;
    if (area) {
      this.focusLon = area.lon;
      this.focusLat = area.lat;
      this.focusSnap = true;
      this.tone = ease(this.tone, 0, 6);
    } else if (col) {
      if (!this.focusSnap || kmBetween(this.focusLon, this.focusLat, col.lon, col.lat) > 400) {
        this.focusLon = col.lon;
        this.focusLat = col.lat;
      } else {
        const k = 1 - Math.exp(-f.dt * 6);
        let dl = col.lon - this.focusLon;
        dl -= 360 * Math.round(dl / 360);
        this.focusLon += dl * k;
        this.focusLat += (col.lat - this.focusLat) * k;
      }
      this.focusSnap = true;
      this.tone = ease(this.tone, col.foundHere && !col.foundHere.ok ? 1 : 0, 6);
    } else if (this.kFocus <= 0) this.focusSnap = false;
    (u.uFocus.value as THREE.Vector4).set(this.focusLon, this.focusLat, area ? area.km : CITY_SAFE_KM, this.kFocus);
    u.uFocusTone.value = this.tone;

    // ---- node rings ----
    const nodes = u.uNodes.value as THREE.Vector4[];
    const list = area ? area.nodes : previewOn && found ? found.nodes : null;
    for (let i = 0; i < MAX_NODES; i++) {
      const nd = list && i < list.length ? list[i] : null;
      if (nd) nodes[i].set(nd.lon, nd.lat, nd.tone === "lost" ? 1 : 0, 1);
      else nodes[i].w = 0;
    }

    u.uTerrK.value = this.kTerr;
    u.uInternalK.value = this.kInternal;
    u.uRingsK.value = this.kRings;
    u.uRevK.value = this.kRev;
    u.uSuitK.value = this.kSuit;
    this.mesh.visible = this.kTerr > 0 || this.kInternal > 0 || this.kRings > 0 || this.kFocus > 0 || this.kRev > 0 || this.kSuit > 0;

    this.updateHint(f, col, player);
  }

  // ------------------------------------------------------------------ cursor hint

  /** May the player found where the cursor is? Mirrors the sim's rules (the sim decides). */
  private hintAt(lon: number, lat: number, player: number, f: FrameInfo): { ok: boolean; text: string; poor?: boolean } {
    const ground = this.ctx.assets.groundKmAt(lon, lat, f.view.widthKm, f.uniforms.uSeabedScale.value);
    if (!(ground > 0) || lat > 79 || lat < -57) return { ok: false, text: FOUND_REFUSAL_TEXT.land };
    const c = simCellOf(lon, lat);
    // Ermo / Rascunho guard: the sim's own no-found mask (SimStatic.noFound), same order as its check.
    const st = this.ctx.sim.static;
    const nf = st?.noFound ? st.noFound[c] : 0;
    if (nf === 1) return { ok: false, text: FOUND_REFUSAL_TEXT.ermo };
    if (nf === 2) {
      let nearName = "";
      let nearKm = Infinity;
      for (const r of st?.rascunhos ?? []) {
        const km = kmBetween(lon, lat, r.lon, r.lat);
        if (km < nearKm) {
          nearKm = km;
          nearName = r.name;
        }
      }
      return { ok: false, text: foundRefusalText({ ok: false, reason: "rascunho", nearId: 0, nearName, nearKm, nodeIndex: -1 }) };
    }
    const id = this.plane ? this.plane[c] : 0;
    const owner = id ? this.polOfTown.get(id) : undefined;
    if (owner !== undefined && owner !== player) return { ok: false, text: FOUND_REFUSAL_TEXT.foreign };
    let best = CITY_MIN_KM;
    let bestId = 0;
    for (let t = 0; t < this.townN; t++) {
      if (Math.abs(this.townLat[t] - lat) > 1.2) continue;
      const km = kmBetween(lon, lat, this.townLon[t], this.townLat[t]);
      if (km < best) {
        best = km;
        bestId = this.townId[t];
      }
    }
    if (bestId) {
      const nm = this.names.get(bestId);
      return { ok: false, text: nm ? `Perto demais de ${nm} (${Math.round(best)} km; o mínimo é ${CITY_MIN_KM} km).` : `Perto demais de outra cidade (${Math.round(best)} km; o mínimo é ${CITY_MIN_KM} km).` };
    }
    for (let i = 0; i < this.depLon.length; i++) {
      if (!this.depLive[i] || Math.abs(this.depLat[i] - lat) > 0.2) continue;
      if (kmBetween(lon, lat, this.depLon[i], this.depLat[i]) < NODE_CLEAR_KM) return { ok: false, text: FOUND_REFUSAL_TEXT.onNode };
    }
    const lf = st?.landFood ? st.landFood[c] : 0;
    if (lf > 0) {
      const cap = Math.round(aldeiaCapOf(lf, this.yearAS) / 50) * 50;
      // Campos of the aldeia that would stand here (the economy's own rule, SimStatic.landCampos):
      // the same % its city card will show, so the hint and the card never disagree.
      const lc = st?.landCampos && st.landCampos.length === SIM_CELLS ? st.landCampos[c] : -1;
      const campos = lc >= 0 ? ` Campos ${Math.round((lc / 255) * 100)}%.` : "";
      if (lc === 0) {
        const keeps =
          cap < COLONY_PEOPLE
            ? ` A terra em volta sustenta só ~${cap.toLocaleString("pt-BR")} pessoas; a aldeia de 1.000 encolhe até lá.`
            : ` A terra em volta sustenta ~${cap.toLocaleString("pt-BR")} pessoas.`;
        return { ok: true, poor: true, text: `Sem campos: a aldeia daqui não teria terra de lavoura (Campos 0%, nenhuma Fazenda).${keeps}` };
      }
      if (cap < COLONY_PEOPLE)
        return { ok: true, poor: true, text: `Terra pobre: dá para fundar, mas a terra em volta sustenta só ~${cap.toLocaleString("pt-BR")} pessoas; a aldeia de 1.000 encolhe até lá, a menos que as fazendas dela a alimentem.${campos}` };
      return { ok: true, text: `Boa terra: a terra em volta sustenta ~${cap.toLocaleString("pt-BR")} pessoas.${campos} Leve os colonos até aqui e aperte Colonizar.` };
    }
    return { ok: true, text: "Aqui se pode fundar uma cidade: leve os colonos até aqui e aperte Colonizar." };
  }

  private updateHint(f: FrameInfo, col: ArmyInfo | null, player: number): void {
    this.sinceHint += f.dt;
    const show = !!col && this.mouseIn && this.kRings > 0.5;
    if (!show) {
      if (this.hint && this.hint.style.opacity !== "0") this.hint.style.opacity = "0";
      return;
    }
    if (!this.mouseMoved && this.sinceHint < 0.5) return;
    if (this.sinceHint < 0.08) return;
    this.mouseMoved = false;
    this.sinceHint = 0;
    const cv = this.ctx.three.renderer.domElement;
    const rect = cv.getBoundingClientRect();
    const nx = ((this.mouseX - rect.left) / Math.max(1, rect.width)) * 2 - 1;
    const ny = -(((this.mouseY - rect.top) / Math.max(1, rect.height)) * 2 - 1);
    const cam = f.camera3;
    this.ray.set(nx, ny, 0.5).unproject(cam).sub(cam.position).normalize();
    if (this.ray.y > -1e-4) return;
    // ray → ground (a few fixed-point steps over the relief)
    let h = 0;
    let x = 0;
    let z = 0;
    for (let i = 0; i < 3; i++) {
      const tt = (h - cam.position.y) / this.ray.y;
      x = cam.position.x + this.ray.x * tt;
      z = cam.position.z + this.ray.z * tt;
      unproject(x, z, this.ll);
      h = Math.max(0, this.ctx.assets.groundKmAt(this.ll.lon, this.ll.lat, f.view.widthKm, f.uniforms.uSeabedScale.value)) * f.uniforms.uExaggeration.value;
    }
    const r = this.hintAt(this.ll.lon, this.ll.lat, player, f);
    const el = this.ensureHint(cv);
    if (!el) return;
    const text = (r.ok ? (r.poor ? "◇ " : "◈ ") : "✕ ") + r.text;
    if (text !== this.hintText) {
      this.hintText = text;
      el.textContent = text;
      // the founding wash's own colours: green good land, amber poor land, red no
      el.style.borderColor = !r.ok ? "rgba(214, 74, 46, 0.8)" : r.poor ? "rgba(236, 184, 52, 0.85)" : "rgba(98, 190, 92, 0.85)";
      el.style.color = !r.ok ? "#ffc9b8" : r.poor ? "#ffe7a6" : "#d9f5c8";
    }
    const pr = cv.parentElement?.getBoundingClientRect();
    el.style.transform = `translate(${Math.round(this.mouseX - (pr?.left ?? 0) + 18)}px, ${Math.round(this.mouseY - (pr?.top ?? 0) + 20)}px)`;
    el.style.opacity = "1";
  }

  private ensureHint(cv: HTMLCanvasElement): HTMLDivElement | null {
    if (this.hint) return this.hint;
    const parent = cv.parentElement;
    if (!parent || typeof document === "undefined") return null;
    const el = document.createElement("div");
    el.setAttribute("aria-hidden", "true");
    Object.assign(el.style, {
      position: "absolute",
      left: "0",
      top: "0",
      zIndex: "6",
      maxWidth: "300px",
      padding: "6px 11px",
      borderRadius: "10px",
      border: "1px solid rgba(244, 199, 122, 0.75)",
      background: "linear-gradient(180deg, rgba(46, 34, 20, 0.93), rgba(28, 21, 13, 0.93))",
      boxShadow: "0 6px 16px rgba(0, 0, 0, 0.45), 0 0 12px rgba(244, 199, 122, 0.16)",
      color: "#f6e2b4",
      font: "500 12.5px/1.35 var(--font-body, Georgia, serif)",
      pointerEvents: "none",
      opacity: "0",
      transition: "opacity 160ms ease-out",
      willChange: "transform",
    } as Partial<CSSStyleDeclaration>);
    parent.appendChild(el);
    this.hint = el;
    return el;
  }

  dispose(): void {
    const cv = this.ctx.three.renderer.domElement;
    cv.removeEventListener("pointermove", this.onMove);
    cv.removeEventListener("pointerleave", this.onLeave);
    this.hint?.remove();
    this.hint = null;
    this.terrTex.dispose();
    this.ringTex.dispose();
    this.revTex.dispose();
    this.mat.dispose();
    this.mesh.geometry.dispose();
  }
}
