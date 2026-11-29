/**
 * render-world2 / fog (docs/M1-SPEC.md §6, GDD §9 "névoa de gesso"). Uploads SimSnapshot.fog (explored
 * mask of the followed lineage) into a texture and eases it on the GPU into the shared tGesso:
 *   R = revealed 0..1 — moves toward the (softened) mask at ~1/1.5 s, so newly explored land bleeds in
 *       like wet paint (GESSO_GLSL thresholds it against noise for an irregular front);
 *   G = wetness — set where R rises, fading over ~4 s (the pooled-pigment rim).
 * uGesso eases to 1 while a band is followed and fog data exists; "Revelar o mundo" swaps the target
 * for a fully explored mask (the colour floods in everywhere), then uGesso eases to 0.
 * The GPU ease only runs while something is still moving (idle = zero cost).
 */
import * as THREE from "three";
import type { FrameInfo, LayerContext, RenderLayer } from "../core/contract";
import { SIM_H, SIM_W } from "../../sim/types";
import { fakeFog, fakeMode } from "../cities/fake";
import { RENDER_ORDER } from "../core/contract";
import { CLOUD_SEA_FRAG, CLOUD_SEA_VERT } from "./cloudsea";

/** The cloud sea draws above every ground layer (monuments, Veios, cities, stamps), below labels and weather clouds. */
const CLOUD_SEA_ORDER = RENDER_ORDER.politicalFx + 2;

const VERT = /* glsl */ `
varying vec2 vUv;
void main() { vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }
`;

const EASE_FRAG = /* glsl */ `
uniform sampler2D tPrev;
uniform sampler2D tTarget;
uniform vec2 uTexel;
uniform float uRate;
uniform float uWetDecay;
varying vec2 vUv;
void main() {
  // softened target (≈ 1.5 cells): no blocky sim cells at the front
  float t = 0.0;
  t += texture2D(tTarget, vUv).r * 4.0;
  t += texture2D(tTarget, vUv + vec2(uTexel.x, 0.0)).r * 2.0;
  t += texture2D(tTarget, vUv - vec2(uTexel.x, 0.0)).r * 2.0;
  t += texture2D(tTarget, vUv + vec2(0.0, uTexel.y)).r * 2.0;
  t += texture2D(tTarget, vUv - vec2(0.0, uTexel.y)).r * 2.0;
  t += texture2D(tTarget, vUv + uTexel).r;
  t += texture2D(tTarget, vUv - uTexel).r;
  t += texture2D(tTarget, vUv + vec2(uTexel.x, -uTexel.y)).r;
  t += texture2D(tTarget, vUv + vec2(-uTexel.x, uTexel.y)).r;
  t /= 16.0;
  vec4 p = texture2D(tPrev, vUv);
  float d = clamp(t - p.r, -uRate, uRate);
  float r = p.r + d;
  float wet = max(p.g * uWetDecay, d > 0.0 ? 1.0 : 0.0);
  gl_FragColor = vec4(r, wet, 0.0, 1.0);
}
`;

class FogLayer implements RenderLayer {
  readonly name = "fog";
  readonly object = new THREE.Group();
  private ctx: LayerContext;
  private target: THREE.DataTexture;
  private targetData = new Uint8Array(SIM_W * SIM_H);
  private rts: THREE.WebGLRenderTarget[];
  private cur = 0;
  private mat: THREE.ShaderMaterial;
  private scene = new THREE.Scene();
  private cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private hasFog = false;
  private revealShown = false;
  private activeFor = 0;
  private primed = false;
  private lastSeq = -1;
  private fake = fakeMode();
  private fakeT = 0;
  private fakeTick = 0;
  private originalTex: THREE.Texture;
  private seaMat: THREE.ShaderMaterial;
  private seaMesh: THREE.Mesh;
  private vp = new THREE.Matrix4();

  constructor(ctx: LayerContext) {
    this.ctx = ctx;
    this.object.name = "fog";
    this.originalTex = ctx.uniforms.tGesso.value;
    this.target = new THREE.DataTexture(this.targetData, SIM_W, SIM_H, THREE.RedFormat, THREE.UnsignedByteType);
    this.target.minFilter = THREE.LinearFilter;
    this.target.magFilter = THREE.LinearFilter;
    this.target.wrapS = THREE.RepeatWrapping;
    this.target.generateMipmaps = false;
    this.target.needsUpdate = true;
    const mk = () =>
      new THREE.WebGLRenderTarget(SIM_W, SIM_H, {
        format: THREE.RGBAFormat,
        type: THREE.UnsignedByteType,
        depthBuffer: false,
        stencilBuffer: false,
        generateMipmaps: false,
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        wrapS: THREE.RepeatWrapping,
        wrapT: THREE.ClampToEdgeWrapping,
      });
    this.rts = [mk(), mk()];
    this.mat = new THREE.ShaderMaterial({
      uniforms: {
        tPrev: { value: this.rts[0].texture },
        tTarget: { value: this.target },
        uTexel: { value: new THREE.Vector2(1 / SIM_W, 1 / SIM_H) },
        uRate: { value: 0.02 },
        uWetDecay: { value: 0.98 },
      },
      vertexShader: VERT,
      fragmentShader: EASE_FRAG,
      depthTest: false,
      depthWrite: false,
    });
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
    const m = new THREE.Mesh(g, this.mat);
    m.frustumCulled = false;
    this.scene.add(m);

    // ---- the cloud sea (fullscreen ray-cast pass in the main scene) ----
    const key = ctx.uniforms.uKeyLightDir.value as THREE.Vector3;
    const kl = Math.hypot(key.x, key.z) || 1;
    this.seaMat = new THREE.ShaderMaterial({
      uniforms: {
        ...(ctx.uniforms as unknown as Record<string, THREE.IUniform>),
        uInvViewProj: { value: new THREE.Matrix4() },
        uKeyXZ: { value: new THREE.Vector2(key.x / kl, key.z / kl) },
        uSeaAltKm: { value: 1.2 },
        uHiQ: { value: ctx.quality === "low" ? 0 : 1 },
      },
      vertexShader: CLOUD_SEA_VERT,
      fragmentShader: CLOUD_SEA_FRAG,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      blending: THREE.CustomBlending,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneMinusSrcAlphaFactor,
      blendSrcAlpha: THREE.OneFactor,
      blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
    });
    this.seaMesh = new THREE.Mesh(g, this.seaMat);
    this.seaMesh.frustumCulled = false;
    this.seaMesh.renderOrder = CLOUD_SEA_ORDER;
    this.seaMesh.name = "fog.cloudSea";
    this.seaMesh.visible = false;
    // camera matrices are final only at draw time
    this.seaMesh.onBeforeRender = (_r, _s, cam) => {
      this.vp.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
      (this.seaMat.uniforms.uInvViewProj.value as THREE.Matrix4).copy(this.vp).invert();
    };
    this.object.add(this.seaMesh);
  }

  private upload(src: Uint8Array): void {
    this.targetData.set(src.subarray(0, this.targetData.length));
    this.target.needsUpdate = true;
    this.activeFor = 3.5;
  }

  private fillAll(v: number): void {
    this.targetData.fill(v);
    this.target.needsUpdate = true;
    this.activeFor = 3.5;
  }

  update(f: FrameInfo): void {
    const sim = this.ctx.sim;
    const snap = sim.snapshot;
    let following = sim.followPolity !== 0 || sim.followLineage !== 0;
    // ---- data in ----
    if (snap && snap.seq !== this.lastSeq) {
      this.lastSeq = snap.seq;
      if (snap.fog && !this.fake) {
        this.hasFog = true;
        if (!sim.reveal) this.upload(snap.fog);
        else this.pending = snap.fog.slice();
      }
    }
    if (this.fake && !this.hasFog) {
      following = true;
      this.fakeT += f.dt;
      this.fakeTick -= f.dt;
      if (this.fakeTick <= 0) {
        this.fakeTick = 0.5;
        if (!sim.reveal) {
          fakeFog(this.fakeT, this.targetData, SIM_W, SIM_H);
          this.target.needsUpdate = true;
          this.activeFor = 3.5;
        }
        this.fakeHas = true;
      }
    }
    const hasData = this.hasFog || this.fakeHas;
    // "Revelar o mundo": paint floods in everywhere; turning it off lets the plaster creep back
    if (sim.reveal !== this.revealShown) {
      this.revealShown = sim.reveal;
      if (sim.reveal) this.fillAll(255);
      else if (this.pending) {
        this.upload(this.pending);
        this.pending = null;
      } else if (this.fake) this.fakeTick = 0;
    }
    const u = f.uniforms;
    const goal = hasData && following ? 1 : 0;
    // the reveal plays as a flood (R → 1), then the plaster pass switches off
    const goalG = sim.reveal && this.activeFor <= 0 ? 0 : goal;
    const k = 1 - Math.exp(-f.dt * 1.6);
    let g = u.uGesso.value + (goalG - u.uGesso.value) * k;
    if (Math.abs(g - goalG) < 0.002) g = goalG;
    u.uGesso.value = g;
    this.seaMesh.visible = g > 0;
    if (g <= 0 && !hasData) {
      if (u.tGesso.value !== this.originalTex) u.tGesso.value = this.originalTex;
      return;
    }
    // ---- GPU ease (only while moving) ----
    if (!this.primed) {
      // first data: start fully at the target (no bleed on load)
      this.mat.uniforms.uRate.value = 1;
      this.mat.uniforms.uWetDecay.value = 0;
      this.step(f);
      this.step(f);
      this.primed = true;
      this.activeFor = 0.5;
    }
    if (this.activeFor > 0) {
      this.activeFor -= f.dt;
      this.mat.uniforms.uRate.value = Math.max(f.dt / 1.5, 1.6 / 255);
      this.mat.uniforms.uWetDecay.value = Math.exp(-f.dt / 1.6);
      this.step(f);
    }
    u.tGesso.value = this.rts[this.cur].texture;
  }

  private pending: Uint8Array | null = null;
  private fakeHas = false;

  private step(f: FrameInfo): void {
    const r = f.renderer;
    const prev = this.rts[this.cur];
    const next = this.rts[1 - this.cur];
    this.mat.uniforms.tPrev.value = prev.texture;
    const old = r.getRenderTarget();
    r.setRenderTarget(next);
    r.render(this.scene, this.cam);
    r.setRenderTarget(old);
    this.cur = 1 - this.cur;
  }

  dispose(): void {
    this.ctx.uniforms.tGesso.value = this.originalTex;
    this.ctx.uniforms.uGesso.value = 0;
    this.target.dispose();
    for (const rt of this.rts) rt.dispose();
    this.mat.dispose();
    this.seaMat.dispose();
  }
}

export function createFogLayer(ctx: LayerContext): RenderLayer | null {
  return new FogLayer(ctx);
}
