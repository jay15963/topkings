/**
 * Post pipeline (M0-SPEC "Atmosphere + post"): light and phone-friendly.
 *
 *   scene ─► sceneRT (display-encoded like the canvas, half-float; 4× MSAA on "high")
 *            ├─► bright-pass ↓ bloom mip0 (½ res; ¼ on "low") ─► ↓ mips … ─► ↑ tent, additive ─► mip0
 *            └─► tilt A (≈½ res, CSS-scaled) ─► tilt B (½ of A)          [mid/high, only below the Atlas]
 *   composite ─► canvas: FXAA (no MSAA) · tilt-shift · bloom · grade · vignette · pause look · sRGB · dither
 *
 * Bloom keys only over-bright, saturated light (Lume gold, lava, embers) so the map itself never
 * glows. Tilt-shift: none at the Atlas, grows through the Campanha, strongest at the Campo; a
 * focus band around the view centre keeps the map readable. Pause look rides the shared, eased
 * uPause. Nothing is allocated per frame.
 */
import * as THREE from "three";
import type { FrameInfo, LayerContext, PostFactory, PostPipeline, Quality, SharedUniforms } from "../core/contract";
import { COMPOSITE_FRAG, DOWN_FRAG, FULLSCREEN_VERT, UP_FRAG } from "./shaders";

/** Tilt-shift strength by visible width: 0 at ≥ 6500 km (Atlas) → 1 at ≤ 450 km (deep Campo), log-smooth. */
function tiltForWidth(widthKm: number): number {
  const a = Math.log(6500);
  const b = Math.log(450);
  const t = Math.min(1, Math.max(0, (a - Math.log(Math.max(1, widthKm))) / (a - b)));
  return t * t * (3 - 2 * t);
}

class Post implements PostPipeline {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly shared: SharedUniforms;
  private readonly quality: Quality;
  private readonly tri: THREE.Mesh;
  private readonly cam = new THREE.Camera();

  private readonly sceneRT: THREE.WebGLRenderTarget;
  private readonly bloomMips: THREE.WebGLRenderTarget[] = [];
  private readonly tiltA: THREE.WebGLRenderTarget | null;
  private readonly tiltB: THREE.WebGLRenderTarget | null;

  private readonly brightMat: THREE.ShaderMaterial;
  private readonly downMat: THREE.ShaderMaterial;
  private readonly upMat: THREE.ShaderMaterial;
  private readonly compMat: THREE.ShaderMaterial;

  private readonly bloomDiv: number;
  private tiltDiv = 2;
  private tilt = 0;
  private bloomGain = 0.7;

  constructor(ctx: LayerContext) {
    this.renderer = ctx.three.renderer;
    this.shared = ctx.uniforms;
    this.quality = ctx.quality;
    const r = this.renderer;
    const ext = r.extensions;
    const canFloat = ext.has("EXT_color_buffer_float") || ext.has("EXT_color_buffer_half_float");
    const type = canFloat ? THREE.HalfFloatType : THREE.UnsignedByteType;
    const msaa = this.quality === "high" && canFloat ? 4 : 0;

    const rtOpts = (depth: boolean, samples = 0): THREE.RenderTargetOptions => ({
      type,
      format: THREE.RGBAFormat,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      wrapS: THREE.ClampToEdgeWrapping,
      wrapT: THREE.ClampToEdgeWrapping,
      depthBuffer: depth,
      stencilBuffer: false,
      generateMipmaps: false,
      samples,
    });
    this.sceneRT = new THREE.WebGLRenderTarget(1, 1, rtOpts(true, msaa));
    // Make three treat this target like the canvas: layers' <colorspace_fragment> encodes to sRGB
    // and overlays (Veios threads, clouds, veils, foam) blend in display space exactly as they did
    // without post. Only WebGLPrograms / UniformsUtils / the clear colour read this flag; the
    // texture itself is half-float, so values above 1 (Lume light) survive for the bloom key.
    this.sceneRT.texture.colorSpace = THREE.SRGBColorSpace;
    if (!canFloat) this.sceneRT.texture.internalFormat = "RGBA8"; // never SRGB8_ALPHA8 (would encode twice)
    //
    // GUARD — the isXRRenderTarget trick (three r181). Setting it makes three treat sceneRT like the
    // canvas in exactly three places: WebGLPrograms (outputColorSpace = texture.colorSpace, and
    // toneMapping enabled), WebGLRenderer.getProgram's cache key (same) and UniformsUtils (clear
    // colour space). It must stay a plain target otherwise: no WebXR session is ever started, and
    // the canvas tone mapping MUST be NoToneMapping — with any other operator three would tone-map
    // the scene INTO sceneRT (crushing the >1 Lume values the bloom keys on) and the composite would
    // grade it a second time. assertNoToneMapping() checks this at construction and every frame.
    // Revisit on a three upgrade: grep three/src for isXRRenderTarget.
    (this.sceneRT as unknown as { isXRRenderTarget: boolean }).isXRRenderTarget = true;
    this.assertNoToneMapping();

    const mipCount = this.quality === "low" ? 3 : this.quality === "mid" ? 4 : 5;
    this.bloomDiv = this.quality === "low" ? 4 : 2;
    for (let i = 0; i < mipCount; i++) this.bloomMips.push(new THREE.WebGLRenderTarget(1, 1, rtOpts(false)));

    const tiltOn = this.quality !== "low";
    this.tiltA = tiltOn ? new THREE.WebGLRenderTarget(1, 1, rtOpts(false)) : null;
    this.tiltB = tiltOn ? new THREE.WebGLRenderTarget(1, 1, rtOpts(false)) : null;

    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
    this.tri = new THREE.Mesh(geo);
    this.tri.frustumCulled = false;

    const base = (frag: string, uniforms: Record<string, THREE.IUniform>, defines: Record<string, string> = {}, blending: THREE.Blending = THREE.NoBlending) =>
      new THREE.ShaderMaterial({
        vertexShader: FULLSCREEN_VERT,
        fragmentShader: frag,
        uniforms,
        defines,
        blending,
        depthTest: false,
        depthWrite: false,
        toneMapped: false,
      });

    // Without HDR targets nothing exceeds 1: key a little lower so the gold still glows.
    const threshold = canFloat ? 0.96 : 0.82;
    this.brightMat = base(
      DOWN_FRAG,
      { tSrc: { value: null }, uOffset: { value: new THREE.Vector2() }, uThreshold: { value: threshold }, uKnee: { value: 0.28 } },
      { BRIGHT: "" },
    );
    this.downMat = base(DOWN_FRAG, { tSrc: { value: null }, uOffset: { value: new THREE.Vector2() } });
    this.upMat = base(
      UP_FRAG,
      { tSrc: { value: null }, uOffset: { value: new THREE.Vector2() }, uWeight: { value: 1 } },
      {},
      THREE.AdditiveBlending,
    );
    const defines: Record<string, string> = { USE_BLOOM: "" };
    if (msaa === 0) defines.USE_FXAA = "";
    if (tiltOn) defines.USE_TILT = "";
    this.compMat = base(
      COMPOSITE_FRAG,
      {
        tScene: { value: this.sceneRT.texture },
        tBloom: { value: this.bloomMips[0].texture },
        tTiltA: { value: this.tiltA?.texture ?? null },
        tTiltB: { value: this.tiltB?.texture ?? null },
        uTexel: { value: new THREE.Vector2(1, 1) },
        uTiltTexelB: { value: new THREE.Vector2(1, 1) },
        uBloom: { value: this.bloomGain },
        uTilt: { value: 0 },
        uFocusY: { value: 0.5 },
        uVignette: { value: 0.2 },
        uGrade: { value: 1 },
        uPause: this.shared.uPause,
        uSepia: this.shared.uSepia,
        uSepiaFront: this.shared.uSepiaFront,
        uSilence: this.shared.uSilence,
      },
      defines,
    );
  }

  update(f: FrameInfo): void {
    const u = f.uniforms;
    this.tilt = this.tiltA ? tiltForWidth(u.uWidthKm.value) * 0.78 : 0;
    // Lume reads stronger against the night: bloom gain follows the view-centre night.
    // At the Atlas hundreds of tiny Nascentes glow at once: keep their halos a little tighter there.
    const near = Math.min(1, Math.max(0, (u.uZoom.value - 0.05) / 0.3));
    this.bloomGain = (0.62 + 0.38 * u.uNight.value) * (0.72 + 0.28 * near);
    const cu = this.compMat.uniforms;
    cu.uTilt.value = this.tilt;
    cu.uBloom.value = this.bloomGain;
    // A touch more vignette at the Atlas (frames the globe-map), lighter up close.
    cu.uVignette.value = 0.16 + 0.06 * Math.min(1, Math.max(0, 1 - u.uZoom.value * 1.6));
  }

  private toneWarned = false;
  /** See the GUARD note in the constructor: post owns the whole tone curve. */
  private assertNoToneMapping(): void {
    if (this.renderer.toneMapping === THREE.NoToneMapping) return;
    if (!this.toneWarned) {
      this.toneWarned = true;
      console.error("[post] renderer.toneMapping must be NoToneMapping (sceneRT is flagged isXRRenderTarget); forcing it.");
    }
    this.renderer.toneMapping = THREE.NoToneMapping;
  }

  private draw(mat: THREE.ShaderMaterial, target: THREE.WebGLRenderTarget | null): void {
    this.tri.material = mat;
    this.renderer.setRenderTarget(target);
    this.renderer.render(this.tri, this.cam);
  }

  render(scene: THREE.Scene, camera: THREE.PerspectiveCamera): void {
    const r = this.renderer;
    const prevTarget = r.getRenderTarget();
    const prevAutoClear = r.autoClear;

    this.assertNoToneMapping();
    // 1. scene → linear HDR target
    r.setRenderTarget(this.sceneRT);
    r.render(scene, camera);

    r.autoClear = false;
    const src = this.sceneRT.texture;
    const sw = this.sceneRT.width;
    const sh = this.sceneRT.height;

    // 2. bloom: bright-pass downsample, mip chain, tent upsample back (additive)
    const mips = this.bloomMips;
    const bu = this.brightMat.uniforms;
    bu.tSrc.value = src;
    // offset of ¼ destination texel per bloomDiv covers the whole footprint with 4 bilinear taps
    bu.uOffset.value.set((this.bloomDiv * 0.5) / sw, (this.bloomDiv * 0.5) / sh);
    this.draw(this.brightMat, mips[0]);
    const du = this.downMat.uniforms;
    for (let i = 1; i < mips.length; i++) {
      const s = mips[i - 1];
      du.tSrc.value = s.texture;
      du.uOffset.value.set(1 / s.width, 1 / s.height);
      this.draw(this.downMat, mips[i]);
    }
    const uu = this.upMat.uniforms;
    for (let i = mips.length - 1; i > 0; i--) {
      const s = mips[i];
      uu.tSrc.value = s.texture;
      uu.uOffset.value.set(1 / s.width, 1 / s.height);
      uu.uWeight.value = 1;
      this.draw(this.upMat, mips[i - 1]);
    }

    // 3. tilt-shift blur levels (only when the lens is active)
    if (this.tiltA && this.tiltB && this.tilt > 0.001) {
      du.tSrc.value = src;
      du.uOffset.value.set((this.tiltDiv * 0.5) / sw, (this.tiltDiv * 0.5) / sh);
      this.draw(this.downMat, this.tiltA);
      du.tSrc.value = this.tiltA.texture;
      du.uOffset.value.set(1 / this.tiltA.width, 1 / this.tiltA.height);
      this.draw(this.downMat, this.tiltB);
    }

    // 4. composite → canvas
    this.draw(this.compMat, prevTarget);

    r.autoClear = prevAutoClear;
  }

  resize(width: number, height: number, dpr: number): void {
    const w = Math.max(1, Math.floor(width));
    const h = Math.max(1, Math.floor(height));
    this.sceneRT.setSize(w, h);
    let mw = Math.max(1, Math.floor(w / this.bloomDiv));
    let mh = Math.max(1, Math.floor(h / this.bloomDiv));
    for (const m of this.bloomMips) {
      m.setSize(mw, mh);
      mw = Math.max(1, mw >> 1);
      mh = Math.max(1, mh >> 1);
    }
    // Tilt blur is sized in CSS px so the lens looks the same on a 1× monitor and a 3× phone.
    this.tiltDiv = Math.max(2, Math.round(2 * Math.max(1, dpr)));
    if (this.tiltA && this.tiltB) {
      const aw = Math.max(1, Math.floor(w / this.tiltDiv));
      const ah = Math.max(1, Math.floor(h / this.tiltDiv));
      this.tiltA.setSize(aw, ah);
      this.tiltB.setSize(Math.max(1, aw >> 1), Math.max(1, ah >> 1));
      this.compMat.uniforms.uTiltTexelB.value.set(1 / Math.max(1, aw >> 1), 1 / Math.max(1, ah >> 1));
    }
    this.compMat.uniforms.uTexel.value.set(1 / w, 1 / h);
  }

  dispose(): void {
    this.sceneRT.dispose();
    for (const m of this.bloomMips) m.dispose();
    this.tiltA?.dispose();
    this.tiltB?.dispose();
    this.tri.geometry.dispose();
    this.brightMat.dispose();
    this.downMat.dispose();
    this.upMat.dispose();
    this.compMat.dispose();
  }
}

export const createPost: PostFactory = (ctx) => {
  try {
    return new Post(ctx);
  } catch (err) {
    console.error("[post] unavailable; rendering directly", err);
    return null;
  }
};
