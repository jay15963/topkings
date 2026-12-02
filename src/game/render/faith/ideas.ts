/**
 * render-faith (M3 "Profundidade"): the Ideas fronts, drawn in the "Culturas" map mode.
 *
 * Data: SimSnapshot.ideas.fronts = flat [lon, lat, idea, ageYears, …] (settlements that took an Idea in
 * the last 3 years; null = unchanged since the last snapshot, so the last list is kept). Each front point
 * is an inked ripple on the ground: two hand-drawn rings run outward from the settlement (the Idea
 * travelling on), broken into brush dashes, with a crisp ink frontier ring and a small seed of the Idea's
 * own colour in the middle. Overlapping ripples of one wave read as a moving frontier band.
 * Colour by front: Escolas (luminous violet-azure), Engenho (forge bronze; rust-red where the realm's
 * lean is with the Mãos Nuas), Comuns (warm parchment gold). Fresh fronts are bright, three-year-old
 * ones fade. Dev: `window.__topkingsIdeas.state()`.
 */
import * as THREE from "three";
import type { FrameInfo, LayerContext } from "../core/contract";
import { RENDER_ORDER, WORLD_GLSL, project } from "../core/contract";
import { W } from "../core/projection";
import { IDEAS } from "../../sim/ideas/catalog";
import { SIM_H, SIM_W } from "../../sim/types";

const CAP = 1536;

/** Front colours (sRGB 0..1). */
const KIND_RGB = {
  escola: [0.62, 0.58, 1.0],
  engenho: [0.86, 0.58, 0.3],
  maos: [0.86, 0.3, 0.22],
  comum: [1.0, 0.84, 0.5],
} as const;

const VERT =
  WORLD_GLSL +
  /* glsl */ `
attribute vec4 iA;   // x, z, radius km, age 0..1 (fresh → 3 years)
attribute vec4 iB;   // front colour (sRGB), kind (0 comum, 1 escola, 2 engenho, 3 mãos nuas)
attribute vec4 iC;   // idea colour (sRGB), phase
varying vec2 vQ;
varying vec2 vXZ;
varying vec4 vA;
varying vec4 vB;
varying vec4 vC;
void main() {
  vec2 xz = iA.xy + position.xy * iA.z;
  float y = max(groundY(xz), 0.0) + 0.2;
  vQ = position.xy;
  vXZ = xz;
  vA = iA;
  vB = iB;
  vC = iC;
  gl_Position = projectionMatrix * viewMatrix * vec4(xz.x, y, xz.y, 1.0);
}
`;

const FRAG =
  WORLD_GLSL +
  /* glsl */ `
uniform float uIdeas;
varying vec2 vQ;
varying vec2 vXZ;
varying vec4 vA;
varying vec4 vB;
varying vec4 vC;
void main() {
  float d = length(vQ);
  if (d > 1.0 || uIdeas <= 0.001) discard;
  float fresh = 1.0 - vA.w;
  float t = uAnimTime * 0.3 + vC.w;
  float ang = atan(vQ.y, vQ.x);
  float n1 = worldNoise(vXZ, 9.0, 41);
  float n2 = worldNoise(vXZ, 3.0, 97);
  // two ripples running outward (the Idea travelling on), broken into brush dashes
  float ink = 0.0;
  for (int k = 0; k < 2; k++) {
    float ph = fract(t + float(k) * 0.5);
    float rr = 0.14 + ph * 0.78;
    float rag = (n1 - 0.5) * 0.09;
    float w = 0.03 + 0.03 * ph;
    float dash = smoothstep(0.3, 0.62, 0.5 + 0.5 * sin(ang * 6.0 + float(k) * 2.1 + vC.w * 9.0 + t * 1.7) + (n2 - 0.5) * 0.7);
    ink += exp(-pow((d - rr - rag) / w, 2.0)) * (1.0 - ph) * smoothstep(0.0, 0.12, ph) * mix(0.35, 1.0, dash);
  }
  // the crisp inked frontier ring (dark ink edge + coloured stroke)
  float rag2 = (n2 - 0.5) * 0.12;
  float fr = exp(-pow((d - 0.6 - rag2) / 0.028, 2.0));
  float frEdge = exp(-pow((d - 0.6 - rag2 - 0.045) / 0.02, 2.0));
  // the seed: the Idea's own colour, a soft glow around it
  float core = 1.0 - smoothstep(0.08, 0.13, d + (n1 - 0.5) * 0.04);
  float glow = exp(-d * d * 7.0);
  vec3 kc = srgb2lin(vB.rgb);
  vec3 ic = srgb2lin(vC.rgb);
  bool escola = vB.w > 0.5 && vB.w < 1.5;
  float lum = escola ? 1.5 + 0.35 * sin(uAnimTime * 2.0 + vC.w * 6.0) : 1.0;
  vec3 inkDark = vec3(0.025, 0.02, 0.03);
  vec3 rgb = kc * (ink * 0.95 * lum + fr * 1.05 * lum + glow * 0.22 * lum) + ic * core * 1.1;
  float a = clamp(ink * 0.75 + fr * 0.85 + frEdge * 0.45 + core * 0.95 + glow * 0.12, 0.0, 1.0);
  rgb = mix(rgb, inkDark * a, frEdge * 0.6 * (1.0 - fr));
  float k = uIdeas * (0.35 + 0.65 * fresh) * (1.0 - smoothstep(0.85, 1.0, d));
  vec2 ll = xzToLonLat(vXZ);
  k *= mix(0.78, 1.0, daylightAt(ll)) * (1.0 - 0.55 * gessoAt(ll));
  gl_FragColor = vec4(rgb * k, a * k);
}
`;

export class IdeaFronts {
  readonly object: THREE.Mesh;
  private ctx: LayerContext;
  private geo: THREE.InstancedBufferGeometry;
  private mat: THREE.ShaderMaterial;
  private iA: THREE.InstancedBufferAttribute;
  private iB: THREE.InstancedBufferAttribute;
  private iC: THREE.InstancedBufferAttribute;
  /** Cached front points: x, z, kindIndex, age01, ideaR, ideaG, ideaB, phase. */
  private pts = new Float32Array(CAP * 8);
  private count = 0;
  private lastVersion = -1;
  private leanOf = new Map<number, number>();
  private xz = { x: 0, z: 0 };
  private first: [number, number] | null = null;

  constructor(ctx: LayerContext) {
    this.ctx = ctx;
    const g = new THREE.InstancedBufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3));
    g.setIndex([0, 1, 2, 0, 2, 3]);
    this.iA = new THREE.InstancedBufferAttribute(new Float32Array(CAP * 4), 4);
    this.iB = new THREE.InstancedBufferAttribute(new Float32Array(CAP * 4), 4);
    this.iC = new THREE.InstancedBufferAttribute(new Float32Array(CAP * 4), 4);
    for (const a of [this.iA, this.iB, this.iC]) a.setUsage(THREE.DynamicDrawUsage);
    g.setAttribute("iA", this.iA);
    g.setAttribute("iB", this.iB);
    g.setAttribute("iC", this.iC);
    g.instanceCount = 0;
    this.geo = g;
    this.mat = new THREE.ShaderMaterial({
      uniforms: { ...(ctx.uniforms as unknown as Record<string, THREE.IUniform>), uIdeas: { value: 0 } },
      vertexShader: VERT,
      fragmentShader: FRAG,
      side: THREE.DoubleSide,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      blending: THREE.CustomBlending,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneMinusSrcAlphaFactor,
      blendSrcAlpha: THREE.OneFactor,
      blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
    });
    this.object = new THREE.Mesh(g, this.mat);
    this.object.name = "ideaFronts";
    this.object.frustumCulled = false;
    // just above the cloud sea (fog CLOUD_SEA_ORDER = politicalFx + 2) so fronts read in explored land and,
    // softened, under the bank too; below army pins and labels
    this.object.renderOrder = RENDER_ORDER.politicalFx + 4;
    this.object.visible = false;
    (window as unknown as { __topkingsIdeas?: unknown }).__topkingsIdeas = {
      state: () => ({ fronts: this.count, w: this.mat.uniforms.uIdeas.value, first: this.first }),
    };
  }

  update(f: FrameInfo): void {
    const sim = this.ctx.sim;
    const snap = sim.snapshot;
    const want = (sim.mapMode as string) === "culturas" ? 1 : 0;
    const u = this.mat.uniforms.uIdeas;
    u.value += (want - u.value) * (1 - Math.exp(-f.dt * 3.2));
    if (Math.abs(u.value - want) < 0.003) u.value = want;
    if (snap && sim.version !== this.lastVersion) {
      this.lastVersion = sim.version;
      const ideas = snap.ideas ?? null;
      if (ideas?.realms) {
        this.leanOf.clear();
        const r = ideas.realms;
        for (let i = 0; i + 2 < r.length; i += 3) this.leanOf.set(r[i], r[i + 2] / 100);
      }
      if (ideas?.fronts) this.ingest(ideas.fronts);
    }
    this.object.visible = u.value > 0 && this.count > 0;
    if (!this.object.visible) return;
    // place each front on the world copy nearest the view centre; radius stays readable at the Atlas
    const cx = f.uniforms.uViewCenter.value.x;
    const rKm = Math.max(130, Math.min(700, f.view.kmPerPixel * 16));
    const A = this.iA.array as Float32Array;
    const B = this.iB.array as Float32Array;
    const C = this.iC.array as Float32Array;
    const P = this.pts;
    for (let i = 0; i < this.count; i++) {
      const o = i * 8;
      const x = P[o] + W * Math.round((cx - P[o]) / W);
      const kind = P[o + 2];
      const kc = kind === 1 ? KIND_RGB.escola : kind === 2 ? KIND_RGB.engenho : kind === 3 ? KIND_RGB.maos : KIND_RGB.comum;
      A[i * 4] = x;
      A[i * 4 + 1] = P[o + 1];
      A[i * 4 + 2] = rKm * (kind === 1 ? 1.08 : 1);
      A[i * 4 + 3] = P[o + 3];
      B[i * 4] = kc[0];
      B[i * 4 + 1] = kc[1];
      B[i * 4 + 2] = kc[2];
      B[i * 4 + 3] = kind;
      C[i * 4] = P[o + 4];
      C[i * 4 + 1] = P[o + 5];
      C[i * 4 + 2] = P[o + 6];
      C[i * 4 + 3] = P[o + 7];
    }
    this.geo.instanceCount = this.count;
    this.iA.needsUpdate = true;
    this.iB.needsUpdate = true;
    this.iC.needsUpdate = true;
  }

  private ingest(fronts: number[]): void {
    let n = 0;
    const P = this.pts;
    for (let i = 0; i + 3 < fronts.length && n < CAP; i += 4) {
      const lon = fronts[i];
      const lat = fronts[i + 1];
      const idea = IDEAS[fronts[i + 2] | 0];
      if (!idea) continue;
      project(lon, lat, this.xz);
      if (n === 0) this.first = [lon, lat];
      // Engenho carried by the heretic Mãos Nuas: the front record has no realm, so read the land's owner
      // and its lean (SimSnapshot.ideas.realms)
      let kind = idea.kind === "escola" ? 1 : idea.kind === "engenho" ? 2 : 0;
      if (kind === 2 && this.maosNear(lon, lat)) kind = 3;
      const o = n * 8;
      P[o] = this.xz.x;
      P[o + 1] = this.xz.z;
      P[o + 2] = kind;
      P[o + 3] = Math.min(1, Math.max(0, fronts[i + 3] / 3));
      P[o + 4] = ((idea.color >> 16) & 255) / 255;
      P[o + 5] = ((idea.color >> 8) & 255) / 255;
      P[o + 6] = (idea.color & 255) / 255;
      // stable phase per point so neighbouring ripples do not pulse in lockstep
      const h = Math.sin(lon * 12.9898 + lat * 78.233) * 43758.5453;
      P[o + 7] = h - Math.floor(h);
      n++;
    }
    this.count = n;
  }

  /** True when the realm owning this land leans hard to the Engenho (where the Mãos Nuas preach). */
  private maosNear(lon: number, lat: number): boolean {
    const snap = this.ctx.sim.snapshot;
    if (!snap || !this.leanOf.size) return false;
    const field = snap.field;
    const SW = SIM_W;
    const SH = SIM_H;
    const x = Math.min(SW - 1, Math.max(0, Math.floor(((lon + 180) / 360) * SW)));
    const y = Math.min(SH - 1, Math.max(0, Math.floor(((90 - lat) / 180) * SH)));
    const o = (y * SW + x) * 4;
    if (o + 1 >= field.length) return false;
    const owner = field[o] + 256 * field[o + 1];
    const lean = owner ? this.leanOf.get(owner) : undefined;
    return lean !== undefined && lean < -0.45;
  }

  dispose(): void {
    this.geo.dispose();
    this.mat.dispose();
    const w = window as unknown as { __topkingsIdeas?: unknown };
    delete w.__topkingsIdeas;
  }
}
