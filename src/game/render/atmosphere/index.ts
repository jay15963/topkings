/**
 * Atmosphere layer (M0-SPEC "Atmosphere + post"; GDD §3/§9 rules 2–4):
 *  - one painted cumulus deck at the Atlas, drifting with the wind bands, coverage from real
 *    climatology (seasonal ITCZ band, storm tracks, clear subtropical deserts, cloudier oceans);
 *    no vortices, spirals or cyclones;
 *  - its shadow baked into uCloudShadow for terrain/water/vegetation;
 *  - the sky veil: warm distance haze when tilted, the Iomar edges as living marbled ink, and the
 *    night veil with stars and gold Nume constellations.
 * Clouds and the night sky exist only at the Atlas (× uSkyFade, gone by 5000 km); clouds × uCloudAmount
 * (none at speeds 4–5); the night sky × (1 − uDayLock). Near the ground, night is lighting only.
 * Everything advances with uAnimTime (freezes on pause, slows under reduced motion).
 */
import * as THREE from "three";
import type { FrameInfo, LayerContext, LayerFactory, RenderLayer, SharedUniforms } from "../core/contract";
import { RENDER_ORDER } from "../core/contract";
import { createCloudNoise } from "./noiseTexture";
import { createConstellations } from "./constellations";
import { CLOUD_HI_FRAG, FULLSCREEN_VERT, SHADOW_FRAG, VEIL_FRAG } from "./shaders";

/** Altitude (scene km) of the Atlas cloud deck (lowered when the camera comes close to it). */
const HI_ALT = 1900;
/** Base cloud threshold: higher = fewer, smaller clouds. */
const CLOUD_TH = 0.45;

function fullscreenGeometry(): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
  return g;
}

class AtmosphereLayer implements RenderLayer {
  readonly name = "atmosphere";
  readonly object = new THREE.Group();

  private u: SharedUniforms;
  private geo = fullscreenGeometry();
  private noise = createCloudNoise(256);
  private constTex = createConstellations();
  private hiMat: THREE.ShaderMaterial;
  private veilMat: THREE.ShaderMaterial;
  private shadowMat: THREE.ShaderMaterial;
  private hiMesh: THREE.Mesh;
  private shadowScene = new THREE.Scene();
  private orthoCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private shadowRT: THREE.WebGLRenderTarget;
  private originalShadow: THREE.Texture;
  private shadowEvery: number;
  private frameNo = 0;
  private lastSig = "";

  // shared cloud uniforms (one set of objects referenced by every material)
  private cu = {
    tCloudNoise: { value: null as unknown as THREE.Texture },
    uNoiseMean: { value: new THREE.Vector4() },
    uTau: { value: 0 },
    uKeyXZ: { value: new THREE.Vector2(-0.8, -0.6) },
    uHiTh: { value: CLOUD_TH },
    uQualityHi: { value: 1 },
    uInvViewProj: { value: new THREE.Matrix4() },
  };
  private tau: number | null = null;
  private vp = new THREE.Matrix4();

  constructor(ctx: LayerContext) {
    this.u = ctx.uniforms;
    this.originalShadow = this.u.uCloudShadow.value;
    this.cu.tCloudNoise.value = this.noise.texture;
    this.cu.uNoiseMean.value.copy(this.noise.mean);
    const low = ctx.quality === "low";
    this.cu.uQualityHi.value = low ? 0 : 1;
    this.shadowEvery = low ? 4 : 2;

    const base = { ...ctx.uniforms, ...this.cu };
    const passMat = (frag: string, extra: Record<string, THREE.IUniform>) =>
      new THREE.ShaderMaterial({
        uniforms: { ...base, ...extra },
        vertexShader: FULLSCREEN_VERT,
        fragmentShader: frag,
        transparent: true,
        depthTest: false,
        depthWrite: false,
        blending: THREE.CustomBlending,
        blendSrc: THREE.OneFactor,
        blendDst: THREE.OneMinusSrcAlphaFactor,
        blendSrcAlpha: THREE.OneFactor,
        blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
      });

    this.hiMat = passMat(CLOUD_HI_FRAG, { uHiAlt: { value: HI_ALT }, uHiFade: { value: 1 } });
    this.veilMat = passMat(VEIL_FRAG, {
      tConst: { value: this.constTex },
      uCenterDist: { value: 1 },
      uVeilAlt: { value: 1000 },
      uHaze: { value: 0 },
    });
    const mk = (mat: THREE.ShaderMaterial, order: number, name: string) => {
      const m = new THREE.Mesh(this.geo, mat);
      m.frustumCulled = false;
      m.renderOrder = order;
      m.name = name;
      // camera matrices are final only at draw time
      m.onBeforeRender = (_r, _s, cam) => {
        this.vp.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
        this.cu.uInvViewProj.value.copy(this.vp).invert();
      };
      this.object.add(m);
      return m;
    };
    // clouds float above the night veil: moonlit shapes on the night side, and they hide the stars behind them
    this.hiMesh = mk(this.hiMat, RENDER_ORDER.nightVeil + 1, "clouds");
    mk(this.veilMat, RENDER_ORDER.nightVeil, "sky-veil");

    // shadow bake: whole world (clouds exist only at the Atlas, where the whole world is in view)
    const size = low ? [1024, 512] : [2048, 1024];
    this.shadowRT = new THREE.WebGLRenderTarget(size[0], size[1], {
      format: THREE.RedFormat,
      type: THREE.UnsignedByteType,
      depthBuffer: false,
      stencilBuffer: false,
      generateMipmaps: false,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      wrapS: THREE.RepeatWrapping,
      wrapT: THREE.ClampToEdgeWrapping,
    });
    this.shadowMat = new THREE.ShaderMaterial({
      uniforms: {
        ...base,
        uRTSize: { value: new THREE.Vector2(size[0], size[1]) },
        uHiShift: { value: new THREE.Vector2() },
        uHiFade: this.hiMat.uniforms.uHiFade,
      },
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: SHADOW_FRAG,
      depthTest: false,
      depthWrite: false,
    });
    const shadowMesh = new THREE.Mesh(this.geo, this.shadowMat);
    shadowMesh.frustumCulled = false;
    this.shadowScene.add(shadowMesh);
  }

  update(f: FrameInfo): void {
    const u = this.u;
    const cu = this.cu;
    const w = f.view.widthKm;
    // advected distance clock: faster when zoomed out so drift reads ~6 px/s at any zoom
    if (this.tau === null) this.tau = 5200 + u.uAnimTime.value * 120;
    this.tau += f.animDt * w * 0.0048;
    cu.uTau.value = this.tau;

    const key = u.uKeyLightDir.value;
    cu.uKeyXZ.value.set(key.x, key.z).normalize();
    const cam = f.camera3.position;
    const camY = cam.y;

    // ---- cloud deck: Atlas only (uSkyFade), none while time races (uCloudAmount) ----
    const fade = u.uSkyFade.value * u.uCloudAmount.value;
    const alt = Math.min(HI_ALT, camY * 0.45);
    this.hiMat.uniforms.uHiAlt.value = alt;
    this.hiMat.uniforms.uHiFade.value = fade;
    this.hiMesh.visible = fade > 0.001;

    // ---- sky veil (stars/constellations gate themselves on uSkyFade and uDayLock in the shader) ----
    const vm = this.veilMat.uniforms;
    vm.uCenterDist.value = Math.max(1, Math.hypot(cam.x - f.view.centerX, camY, cam.z - f.view.centerZ));
    vm.uVeilAlt.value = camY * 0.3;
    vm.uHaze.value = 0.42 * smoothstep(0.03, 0.7, f.view.tilt);

    // ---- cloud shadow bake ----
    const tanKey = Math.hypot(key.x, key.z) / Math.max(0.2, key.y);
    // a gentle drop shadow always peeks out from under the clouds (miniature feel), even at noon
    const shift = Math.min(Math.max(alt * tanKey * 0.22, w * 0.007), w * 0.05);
    this.shadowMat.uniforms.uHiShift.value.set(cu.uKeyXZ.value.x * shift, cu.uKeyXZ.value.y * shift);
    u.uCloudShadowStrength.value = 0.75 * fade;
    u.uCloudShadowOffset.value.set(0, 0);
    if (fade > 0.001) this.bakeShadow(f);
  }

  private bakeShadow(f: FrameInfo): void {
    this.frameNo++;
    const rt = this.shadowRT;
    const sig = `${this.cu.uTau.value.toFixed(1)}|${this.hiMat.uniforms.uHiFade.value.toFixed(2)}|${this.u.uSeasonDay.value.toFixed(1)}`;
    const changedTarget = this.u.uCloudShadow.value !== rt.texture;
    if (!changedTarget && sig === this.lastSig) return;
    if (!changedTarget && this.frameNo % this.shadowEvery !== 0) return;
    this.lastSig = sig;
    const r = f.renderer;
    const prevTarget = r.getRenderTarget();
    const prevAutoClear = r.autoClear;
    r.autoClear = false;
    r.setRenderTarget(rt);
    r.render(this.shadowScene, this.orthoCam);
    r.setRenderTarget(prevTarget);
    r.autoClear = prevAutoClear;
    this.u.uCloudShadow.value = rt.texture;
  }

  dispose(): void {
    this.u.uCloudShadow.value = this.originalShadow;
    this.u.uCloudShadowStrength.value = 0;
    this.geo.dispose();
    this.hiMat.dispose();
    this.veilMat.dispose();
    this.shadowMat.dispose();
    this.noise.texture.dispose();
    this.constTex.dispose();
    this.shadowRT.dispose();
  }
}

function smoothstep(a: number, b: number, v: number): number {
  const t = Math.min(1, Math.max(0, (v - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

export const createAtmosphereLayer: LayerFactory = (ctx) => new AtmosphereLayer(ctx);
