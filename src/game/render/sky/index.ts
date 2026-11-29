/**
 * render-world2 / sky (docs/M1-SPEC.md §6):
 *  - createSkyLayer: the Lacuna (SimSnapshot.clock.lacuna → uLacuna, so atmosphere's stars are eaten,
 *    plus its own void/rim/infalling-stars pass at RENDER_ORDER.lacuna, Atlas-only like the stars), the
 *    Year-0 sweep (SimFeed.silence 0→1 drives uSepia / uSepiaFront for the post chunk in ./glsl.ts:
 *    white line of light, gold leaf peeling up, colour draining to iron-gall/sepia), and tNascenteLive
 *    from SimSnapshot.nascentes.
 *  - createRascunhosLayer: the Rascunhos as half-painted sculptures with pencil lines, fixed in the
 *    Ermos (SimFeed.static.rascunhos), FIXED km size, breathing idle.
 * Dev: ?w2fake=1 shows fake Rascunhos; ?w2lacuna=0..1 and ?w2silence=0..1 force the clocks.
 */
import * as THREE from "three";
import type { FrameInfo, LayerContext, RenderLayer } from "../core/contract";
import { RENDER_ORDER, SKY_VEIL_ALT_FACTOR, W, project } from "../core/contract";
import type { RascunhoInfo, RascunhoKind } from "../../sim/types";
import { FAKE_RASCUNHOS, fakeMode, fakeParam } from "../cities/fake";
import { SKY_FULLSCREEN_VERT } from "./glsl";
import { LACUNA_FRAG } from "./lacuna";
import { RASCUNHO_BUILDERS, RASCUNHO_FRAG, RASCUNHO_HEIGHT_K, RASCUNHO_LOOK, RASCUNHO_VERT } from "./rascunhos";

/** Where the Lacuna opens in sky space: near the midnight meridian, northern sky. */
const LACUNA_SKY_X = W * 0.5 + 1800;
const LACUNA_SKY_Z = -2600;
/** Radius (km of sky space) at Year 0. */
const LACUNA_MAX_R = 5200;
/** Front sweep direction on screen (east → west reads as the last sunset): normal of the line. */
/** Year-0 sweep front normal (screen uv), plain numbers: no three.js objects at module top level. */
const FRONT_LEN = Math.hypot(1, 0.22);
const FRONT_N = { x: -1 / FRONT_LEN, y: -0.22 / FRONT_LEN } as const;

class SkyLayer implements RenderLayer {
  readonly name = "sky";
  readonly object = new THREE.Group();
  private ctx: LayerContext;
  private mat: THREE.ShaderMaterial;
  private geo: THREE.BufferGeometry;
  private vp = new THREE.Matrix4();
  private uInv = { value: new THREE.Matrix4() };
  private uVeilAlt = { value: 1000 };
  private lacuna = 0;
  private live: THREE.DataTexture | null = null;
  private liveData: Uint8Array | null = null;
  private lastSeq = -1;
  private originalLive: THREE.Texture;
  private forceLacuna = fakeParam("w2lacuna");
  private forceSilence = fakeParam("w2silence");

  constructor(ctx: LayerContext) {
    this.ctx = ctx;
    this.object.name = "sky";
    this.originalLive = ctx.uniforms.tNascenteLive.value;
    this.geo = new THREE.BufferGeometry();
    this.geo.setAttribute("position", new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
    this.mat = new THREE.ShaderMaterial({
      uniforms: { ...(ctx.uniforms as unknown as Record<string, THREE.IUniform>), uInvViewProj: this.uInv, uVeilAlt: this.uVeilAlt },
      vertexShader: SKY_FULLSCREEN_VERT,
      fragmentShader: LACUNA_FRAG,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      blending: THREE.CustomBlending,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneMinusSrcAlphaFactor,
      blendSrcAlpha: THREE.OneFactor,
      blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
    });
    const m = new THREE.Mesh(this.geo, this.mat);
    m.name = "lacuna";
    m.frustumCulled = false;
    m.renderOrder = RENDER_ORDER.lacuna;
    m.onBeforeRender = (_r, _s, cam) => {
      this.vp.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
      this.uInv.value.copy(this.vp).invert();
    };
    this.object.add(m);
  }

  update(f: FrameInfo): void {
    const u = f.uniforms;
    const sim = this.ctx.sim;
    const snap = sim.snapshot;
    // ---- Lacuna: eased so the growth never steps between snapshots ----
    const target = this.forceLacuna ?? snap?.clock.lacuna ?? 0;
    this.lacuna += (target - this.lacuna) * (1 - Math.exp(-f.dt * 0.8));
    if (Math.abs(target - this.lacuna) < 1e-4) this.lacuna = target;
    const l = this.lacuna;
    const strength = Math.min(1, l / 0.03);
    u.uLacuna.value.set(LACUNA_SKY_X, LACUNA_SKY_Z, 500 + LACUNA_MAX_R * Math.sqrt(l), l > 0 ? strength : 0);
    this.uVeilAlt.value = f.camera3.position.y * SKY_VEIL_ALT_FACTOR;
    this.object.visible = l > 0 && u.uSkyFade.value > 0.01;

    // ---- Year-0 sweep ----
    const s = this.forceSilence ?? sim.silence;
    if (s > 0) {
      u.uSepia.value = Math.min(1, s / 0.02);
      // front from beyond one edge to beyond the other (dot(uv, n) spans [min, max] over the screen)
      const n = FRONT_N;
      const lo = Math.min(0, n.x) + Math.min(0, n.y);
      const hi = Math.max(0, n.x) + Math.max(0, n.y);
      const e = s * s * (3 - 2 * s) * 0.3 + s * 0.7;
      // drained where dot(uv, n) < d; n points west, so the drain enters from the east (right)
      u.uSepiaFront.value.set(n.x, n.y, lo - 0.08 + (hi - lo + 0.16) * e, 0.05);
      u.uSilence.value = s;
    } else if (u.uSepia.value !== 0) {
      u.uSepia.value = 0;
      u.uSepiaFront.value.set(0, 0, 1, 0.05);
    }

    // ---- live Nascentes for the lume layer ----
    if (snap && snap.seq !== this.lastSeq) {
      this.lastSeq = snap.seq;
      const ns = snap.nascentes;
      if (ns.length) {
        if (!this.live || this.live.image.width !== ns.length) {
          this.live?.dispose();
          this.liveData = new Uint8Array(ns.length * 4);
          this.live = new THREE.DataTexture(this.liveData, ns.length, 1, THREE.RGBAFormat, THREE.UnsignedByteType);
          this.live.minFilter = THREE.NearestFilter;
          this.live.magFilter = THREE.NearestFilter;
        }
        const d = this.liveData!;
        for (let i = 0; i < ns.length; i++) {
          const n = ns[i];
          d[i * 4] = Math.round(Math.max(0, Math.min(1, n.live)) * 255);
          d[i * 4 + 1] = n.holder ? 255 : 0;
          d[i * 4 + 2] = n.state === "esgotando" ? 255 : 0;
          d[i * 4 + 3] = 255;
        }
        this.live.needsUpdate = true;
        u.tNascenteLive.value = this.live;
        u.uNascenteLiveCount.value = ns.length;
      }
    }
  }

  dispose(): void {
    const u = this.ctx.uniforms;
    u.uLacuna.value.set(0, 0, 0, 0);
    u.uSepia.value = 0;
    u.tNascenteLive.value = this.originalLive;
    u.uNascenteLiveCount.value = 0;
    this.live?.dispose();
    this.geo.dispose();
    this.mat.dispose();
  }
}

export function createSkyLayer(ctx: LayerContext): RenderLayer | null {
  return new SkyLayer(ctx);
}

// ---------------------------------------------------------------------------------------------

class RascunhosLayer implements RenderLayer {
  readonly name = "rascunhos";
  readonly object = new THREE.Group();
  private ctx: LayerContext;
  private built: RascunhoInfo[] | null = null;
  private geos: THREE.BufferGeometry[] = [];
  private mats: THREE.ShaderMaterial[] = [];

  constructor(ctx: LayerContext) {
    this.ctx = ctx;
    this.object.name = "rascunhos";
  }

  private build(list: RascunhoInfo[]): void {
    this.clear();
    this.built = list;
    const byKind = new Map<RascunhoKind, RascunhoInfo[]>();
    for (const r of list) {
      const a = byKind.get(r.kind) ?? [];
      a.push(r);
      byKind.set(r.kind, a);
    }
    const base = this.ctx.uniforms as unknown as Record<string, THREE.IUniform>;
    for (const [kind, items] of byKind) {
      const src = RASCUNHO_BUILDERS[kind]();
      const g = new THREE.InstancedBufferGeometry();
      for (const k of ["position", "normal", "aPart"]) g.setAttribute(k, src.getAttribute(k));
      const site = new Float32Array(items.length * 4);
      const seed = new Float32Array(items.length);
      items.forEach((r, i) => {
        const p = project(r.lon, r.lat);
        site.set([p.x, p.z, (r.headingDeg * Math.PI) / 180, r.sizeKm], i * 4);
        seed[i] = ((r.id * 0.6180339887) % 1 + 1) % 1;
      });
      g.setAttribute("iSite", new THREE.InstancedBufferAttribute(site, 4));
      g.setAttribute("iSeed", new THREE.InstancedBufferAttribute(seed, 1));
      g.instanceCount = items.length;
      const look = RASCUNHO_LOOK[kind];
      const mat = new THREE.ShaderMaterial({
        uniforms: {
          ...base,
          uHeightK: { value: RASCUNHO_HEIGHT_K },
          uColor: { value: new THREE.Vector3(...look.color.map((c) => c / 255)) },
          uAccent: { value: new THREE.Vector3(...look.accent.map((c) => c / 255)) },
          uPaint: { value: look.paint },
        },
        vertexShader: RASCUNHO_VERT,
        fragmentShader: RASCUNHO_FRAG,
        side: THREE.DoubleSide,
      });
      const mesh = new THREE.Mesh(g, mat);
      mesh.frustumCulled = false;
      mesh.renderOrder = RENDER_ORDER.rascunhos;
      mesh.name = `rascunho.${kind}`;
      this.object.add(mesh);
      this.geos.push(g, src);
      this.mats.push(mat);
    }
  }

  private clear(): void {
    for (const c of [...this.object.children]) this.object.remove(c);
    for (const g of this.geos) g.dispose();
    for (const m of this.mats) m.dispose();
    this.geos = [];
    this.mats = [];
  }

  update(f: FrameInfo): void {
    const st = this.ctx.sim.static;
    const list = st && st.rascunhos.length ? st.rascunhos : fakeMode() ? FAKE_RASCUNHOS : null;
    if (list && list !== this.built) this.build(list);
    // too small to read at the Atlas: hide (fixed size, never scaled up)
    this.object.visible = !!list && f.view.widthKm < 9000;
  }

  dispose(): void {
    this.clear();
  }
}

export function createRascunhosLayer(ctx: LayerContext): RenderLayer | null {
  return new RascunhosLayer(ctx);
}
