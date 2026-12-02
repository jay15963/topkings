/**
 * GPU side of the political field (all 1024×512, one texel per sim cell, row 0 = north):
 *  - capture pass → tPoliticalB (NEAREST): R+256·G = owner before the latest transfer, B = transfer slot
 *    (0 none, 1..8 stamp, 9..16 crack), A = land fraction of the cell (from tAux mip 1).
 *  - seed + jump-flood passes: nearest border edge (between two different owners, sea excluded).
 *  - info pass → tPoliticalA (LINEAR): R = distance to the nearest border in scene km / PL_DIST_KM,
 *    G = wet-edge glow (1 → 0 over WET_SECONDS of animation time), B = transfer colour progress
 *    (0 old owner's colour → 1 new), A = transfer line / front progress.
 * Meaning of the channels is mirrored in ./glsl.ts.
 */
import * as THREE from "three";
import type { SharedUniforms } from "../core/contract";
import { WORLD_GLSL } from "../core/glsl";

export const PL_DIST_KM = 600;
export const WET_SECONDS = 5;
export const SLOTS = 8;
export const STAMP_SECONDS = 1.2;
export const CRACK_SECONDS = 1.5;
/** Extra time a slot stays alive after its animation (the ink settles). */
export const SLOT_TAIL = 0.8;

const FS_VERT = /* glsl */ `
void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }
`;

const COMMON = /* glsl */ `
#define PL_W 1024
#define PL_H 512
#define PL_CELL_KM (TK_R * TK_PI / 512.0)
ivec2 plWrap(ivec2 c) { int x = c.x % PL_W; if (x < 0) x += PL_W; return ivec2(x, clamp(c.y, 0, PL_H - 1)); }
float plOwn(sampler2D t, ivec2 c) { vec4 f = texelFetch(t, plWrap(c), 0); return floor(f.r * 255.0 + 0.5) + 256.0 * floor(f.g * 255.0 + 0.5); }
float plLatOfRow(float y) { return 90.0 - (y + 0.5) * 180.0 / 512.0; }
`;

const CAPTURE_FRAG =
  WORLD_GLSL +
  COMMON +
  /* glsl */ `
uniform sampler2D tFieldNew;
uniform sampler2D tFieldOld;
uniform sampler2D tPrevB;
uniform float uCapture;
uniform int uNewCount;
uniform vec4 uNew[${SLOTS}];        // (cell x, cell y, unused, stored slot value 1..16)
uniform float uAlive[${SLOTS + 1}]; // by slot index 1..8
void main() {
  ivec2 c = ivec2(gl_FragCoord.xy);
  vec2 uv = (vec2(c) + 0.5) / vec2(1024.0, 512.0);
  vec4 aux = textureLod(tAux, uv, 1.0);
  float landF = clamp(aux.r - aux.g * 0.85, 0.0, 1.0);
  vec4 o = vec4(0.0, 0.0, 0.0, landF);
  int bits = int(texelFetch(tFieldNew, c, 0).a * 255.0 + 0.5);
  if (uCapture > 0.5 && (bits & 16) != 0 && uNewCount > 0) {
    float best = 1e9; float slot = 0.0;
    for (int i = 0; i < ${SLOTS}; i++) {
      if (i >= uNewCount) break;
      vec2 d = vec2(c) - uNew[i].xy;
      d.x = mod(d.x + 512.0, 1024.0) - 512.0;
      float dd = dot(d, d);
      if (dd < best) { best = dd; slot = uNew[i].w; }
    }
    float old = plOwn(tFieldOld, c);
    o.r = mod(old, 256.0) / 255.0;
    o.g = floor(old / 256.0) / 255.0;
    o.b = slot / 255.0;
  } else {
    vec4 p = texelFetch(tPrevB, c, 0);
    int s = int(p.b * 255.0 + 0.5);
    int idx = s > ${SLOTS} ? s - ${SLOTS} : s;
    if (s > 0 && uAlive[idx] > 0.5) o.rgb = p.rgb;
  }
  gl_FragColor = o;
}
`;

const SEED_FRAG =
  WORLD_GLSL +
  COMMON +
  /* glsl */ `
uniform sampler2D tField;
uniform sampler2D tB;
bool plSea(ivec2 c, float own) { return own == 0.0 && texelFetch(tB, plWrap(c), 0).a < 0.5; }
void main() {
  ivec2 c = ivec2(gl_FragCoord.xy);
  float o = plOwn(tField, c);
  vec4 res = vec4(1.0);
  if (!plSea(c, o)) {
    for (int k = 0; k < 4; k++) {
      ivec2 d = k == 0 ? ivec2(1, 0) : k == 1 ? ivec2(-1, 0) : k == 2 ? ivec2(0, 1) : ivec2(0, -1);
      ivec2 n = c + d;
      if (n.y < 0 || n.y >= PL_H) continue;
      float on = plOwn(tField, n);
      if (on == o || plSea(n, on)) continue;
      ivec2 s2 = 2 * c + ivec2(1) + d;     // edge midpoint in half-cell units
      s2.x = (s2.x + 2048) % 2048;
      res = vec4(float(s2.x & 255), float(s2.x >> 8), float(s2.y & 255), float(s2.y >> 8)) / 255.0;
      break;
    }
  }
  gl_FragColor = res;
}
`;

const JFA_FRAG =
  WORLD_GLSL +
  COMMON +
  /* glsl */ `
uniform sampler2D tPrev;
uniform int uStep;
void main() {
  ivec2 c = ivec2(gl_FragCoord.xy);
  vec2 me = vec2(2 * c + ivec2(1));
  float ky = pattersonDY(radians(plLatOfRow(float(c.y))));
  float best = 1e12; vec4 bestV = vec4(1.0);
  for (int dy = -1; dy <= 1; dy++) {
    for (int dx = -1; dx <= 1; dx++) {
      ivec2 n = c + ivec2(dx, dy) * uStep;
      if (n.y < 0 || n.y >= PL_H) continue;
      vec4 v = texelFetch(tPrev, plWrap(n), 0);
      if (v.r == 1.0 && v.g == 1.0) continue;
      vec2 s = vec2(floor(v.r * 255.0 + 0.5) + 256.0 * floor(v.g * 255.0 + 0.5), floor(v.b * 255.0 + 0.5) + 256.0 * floor(v.a * 255.0 + 0.5));
      vec2 d = s - me;
      d.x = mod(d.x + 1024.0, 2048.0) - 1024.0;
      d.y *= ky;
      float dd = dot(d, d);
      if (dd < best) { best = dd; bestV = v; }
    }
  }
  gl_FragColor = bestV;
}
`;

const INFO_FRAG =
  WORLD_GLSL +
  COMMON +
  /* glsl */ `
uniform sampler2D tJfa;
uniform sampler2D tPrevInfo;
uniform sampler2D tField;
uniform sampler2D tB;
uniform float uDecay;
uniform float uMarkFlips;
uniform float uTime;
uniform vec4 uSlot[${SLOTS + 1}];     // by slot index: (cell x, cell y, radius km, start anim time)
uniform float uSlotKind[${SLOTS + 1}]; // -1 inactive, 0 stamp, 1 crack
uniform float uAnySlot;
float eOut(float t) { t = clamp(t, 0.0, 1.0); return 1.0 - (1.0 - t) * (1.0 - t) * (1.0 - t); }
float eInOut(float t) { t = clamp(t, 0.0, 1.0); return t * t * (3.0 - 2.0 * t); }
int slotIdx(ivec2 c) {
  int s = int(texelFetch(tB, plWrap(c), 0).b * 255.0 + 0.5);
  return s > ${SLOTS} ? s - ${SLOTS} : s;
}
void main() {
  ivec2 c = ivec2(gl_FragCoord.xy);
  float lat = plLatOfRow(float(c.y));
  float ky = pattersonDY(radians(lat));
  // distance to the nearest border edge, scene km
  vec4 v = texelFetch(tJfa, c, 0);
  float dist = ${PL_DIST_KM.toFixed(1)};
  if (!(v.r == 1.0 && v.g == 1.0)) {
    vec2 s = vec2(floor(v.r * 255.0 + 0.5) + 256.0 * floor(v.g * 255.0 + 0.5), floor(v.b * 255.0 + 0.5) + 256.0 * floor(v.a * 255.0 + 0.5));
    vec2 d = s - vec2(2 * c + ivec2(1));
    d.x = mod(d.x + 1024.0, 2048.0) - 1024.0;
    d.y *= ky;
    dist = min(dist, length(d) * 0.5 * PL_CELL_KM);
  }
  // wet edge
  float glow = max(texelFetch(tPrevInfo, c, 0).g - uDecay, 0.0);
  int bits = int(texelFetch(tField, c, 0).a * 255.0 + 0.5);
  if (uMarkFlips > 0.5 && (bits & 24) != 0) glow = 1.0;
  // transfer progress (own slot, else a neighbour's so bilinear filtering stays continuous)
  int si = uAnySlot > 0.5 ? slotIdx(c) : 0;
  const ivec2 NB[8] = ivec2[8](ivec2(-1, -1), ivec2(0, -1), ivec2(1, -1), ivec2(-1, 0), ivec2(1, 0), ivec2(-1, 1), ivec2(0, 1), ivec2(1, 1));
  for (int ring = 1; ring <= 3; ring++) {
    if (uAnySlot < 0.5) break;
    for (int k = 0; k < 8; k++) {
      if (si > 0) break;
      si = slotIdx(c + NB[k] * ring);
    }
  }
  float colP = 1.0, lineP = 1.0;
  if (si > 0) {
    vec4 sl = uSlot[si];
    float kind = uSlotKind[si];
    if (kind >= 0.0) {
      vec2 d = vec2(c) - sl.xy;
      d.x = mod(d.x + 512.0, 1024.0) - 512.0;
      float dk = length(vec2(d.x, d.y * ky)) * PL_CELL_KM;
      float R = sl.z * 1.2 + 60.0;
      float band = max(sl.z * 0.3, 50.0);
      float t = uTime - sl.w;
      if (kind > 0.5) {
        float dur = ${CRACK_SECONDS.toFixed(2)};
        float lf = R * eOut(t / (0.5 * dur));
        float cf = R * eInOut((t - 0.3 * dur) / (0.65 * dur));
        lineP = clamp((lf - dk) / (band * 0.4) , 0.0, 1.0);
        colP = clamp((cf - dk) / band, 0.0, 1.0);
      } else {
        float dur = ${STAMP_SECONDS.toFixed(2)};
        float f = R * eOut((t - 0.3) / (dur - 0.3));
        colP = clamp((f - dk) / band, 0.0, 1.0);
        lineP = clamp((f - dk) / (band * 0.3), 0.0, 1.0);
      }
    }
  }
  gl_FragColor = vec4(dist / ${PL_DIST_KM.toFixed(1)}, glow, colP, lineP);
}
`;

function rt(linear: boolean): THREE.WebGLRenderTarget {
  const filter = linear ? THREE.LinearFilter : THREE.NearestFilter;
  return new THREE.WebGLRenderTarget(1024, 512, {
    format: THREE.RGBAFormat,
    type: THREE.UnsignedByteType,
    depthBuffer: false,
    stencilBuffer: false,
    generateMipmaps: false,
    minFilter: filter,
    magFilter: filter,
    wrapS: THREE.RepeatWrapping,
    wrapT: THREE.ClampToEdgeWrapping,
  });
}

export interface SlotState {
  kind: -1 | 0 | 1;
  cellX: number;
  cellY: number;
  radiusKm: number;
  start: number;
}

/** Owns the render targets and runs the passes. */
export class PoliticalPasses {
  readonly bTargets = [rt(false), rt(false)];
  readonly infoTargets = [rt(true), rt(true)];
  private jfa = [rt(false), rt(false)];
  private bCur = 0;
  private infoCur = 0;
  private jfaCur = 0;
  private scene = new THREE.Scene();
  private cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private mesh: THREE.Mesh;
  private geo = new THREE.BufferGeometry();
  private capture: THREE.ShaderMaterial;
  private seed: THREE.ShaderMaterial;
  private jfaMat: THREE.ShaderMaterial;
  private info: THREE.ShaderMaterial;

  constructor(u: SharedUniforms) {
    this.geo.setAttribute("position", new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
    const base = { tAux: u.tAux, uExaggeration: u.uExaggeration } as unknown as Record<string, THREE.IUniform>;
    const mk = (frag: string, extra: Record<string, THREE.IUniform>) =>
      new THREE.ShaderMaterial({
        uniforms: { ...base, ...extra },
        vertexShader: FS_VERT,
        fragmentShader: frag,
        depthTest: false,
        depthWrite: false,
      });
    this.capture = mk(CAPTURE_FRAG, {
      tFieldNew: { value: null },
      tFieldOld: { value: null },
      tPrevB: { value: null },
      uCapture: { value: 0 },
      uNewCount: { value: 0 },
      uNew: { value: Array.from({ length: SLOTS }, () => new THREE.Vector4()) },
      uAlive: { value: new Array(SLOTS + 1).fill(0) },
    });
    this.seed = mk(SEED_FRAG, { tField: { value: null }, tB: { value: null } });
    this.jfaMat = mk(JFA_FRAG, { tPrev: { value: null }, uStep: { value: 1 } });
    this.info = mk(INFO_FRAG, {
      tJfa: { value: null },
      tPrevInfo: { value: null },
      tField: { value: null },
      tB: { value: null },
      uDecay: { value: 0 },
      uMarkFlips: { value: 0 },
      uTime: { value: 0 },
      uSlot: { value: Array.from({ length: SLOTS + 1 }, () => new THREE.Vector4()) },
      uSlotKind: { value: new Array(SLOTS + 1).fill(-1) },
      uAnySlot: { value: 0 },
    });
    this.mesh = new THREE.Mesh(this.geo, this.capture);
    this.mesh.frustumCulled = false;
    this.scene.add(this.mesh);
  }

  private warmed = false;

  /**
   * Compile the four off-screen programs (capture, seed, JFA, info) in the background (compileAsync uses
   * KHR_parallel_shader_compile where available) as soon as the layer exists, so the first sim snapshot
   * does not pay a 0.7-1.2 s synchronous compile on the main thread. Safe to call every frame.
   */
  warm(r: THREE.WebGLRenderer): void {
    if (this.warmed) return;
    this.warmed = true;
    const s = new THREE.Scene();
    for (const m of [this.capture, this.seed, this.jfaMat, this.info]) {
      const mesh = new THREE.Mesh(this.geo, m);
      mesh.frustumCulled = false;
      s.add(mesh);
    }
    // bound to a render target so the program key (output colour space, tone mapping) matches the real
    // off-screen draws; compileAsync does its getProgram() synchronously before awaiting the link
    const prev = r.getRenderTarget();
    r.setRenderTarget(this.jfa[0]);
    void r.compileAsync(s, this.cam).catch(() => null);
    r.setRenderTarget(prev);
  }

  get bTexture(): THREE.Texture {
    return this.bTargets[this.bCur].texture;
  }
  get infoTexture(): THREE.Texture {
    return this.infoTargets[this.infoCur].texture;
  }

  private draw(r: THREE.WebGLRenderer, mat: THREE.ShaderMaterial, target: THREE.WebGLRenderTarget): void {
    this.mesh.material = mat;
    r.setRenderTarget(target);
    r.render(this.scene, this.cam);
  }

  private withTarget(r: THREE.WebGLRenderer, fn: () => void): void {
    const prev = r.getRenderTarget();
    const ac = r.autoClear;
    r.autoClear = false;
    fn();
    r.setRenderTarget(prev);
    r.autoClear = ac;
  }

  /** Transfer capture + land fraction (tPoliticalB). */
  runCapture(
    r: THREE.WebGLRenderer,
    fieldNew: THREE.Texture,
    fieldOld: THREE.Texture,
    capture: boolean,
    news: { cellX: number; cellY: number; stored: number }[],
    slots: SlotState[],
  ): void {
    const u = this.capture.uniforms;
    u.tFieldNew.value = fieldNew;
    u.tFieldOld.value = fieldOld;
    u.tPrevB.value = this.bTargets[this.bCur].texture;
    u.uCapture.value = capture ? 1 : 0;
    u.uNewCount.value = Math.min(SLOTS, news.length);
    const arr = u.uNew.value as THREE.Vector4[];
    for (let i = 0; i < SLOTS; i++) {
      const n = news[i];
      if (n) arr[i].set(n.cellX, n.cellY, 0, n.stored);
    }
    const alive = u.uAlive.value as number[];
    for (let i = 1; i <= SLOTS; i++) alive[i] = slots[i] && slots[i].kind >= 0 ? 1 : 0;
    const next = 1 - this.bCur;
    this.withTarget(r, () => this.draw(r, this.capture, this.bTargets[next]));
    this.bCur = next;
  }

  /** Seeds + jump flood (call when the field changed, after runCapture so land fractions exist). */
  runJfa(r: THREE.WebGLRenderer, field: THREE.Texture): void {
    this.seed.uniforms.tField.value = field;
    this.seed.uniforms.tB.value = this.bTexture;
    this.withTarget(r, () => {
      this.draw(r, this.seed, this.jfa[0]);
      let cur = 0;
      for (const step of [16, 8, 4, 2, 1, 1]) {
        this.jfaMat.uniforms.tPrev.value = this.jfa[cur].texture;
        this.jfaMat.uniforms.uStep.value = step;
        this.draw(r, this.jfaMat, this.jfa[1 - cur]);
        cur = 1 - cur;
      }
      this.jfaCur = cur;
    });
  }

  /** Distance + wet glow + transfer progress (tPoliticalA). */
  runInfo(r: THREE.WebGLRenderer, field: THREE.Texture, decay: number, markFlips: boolean, time: number, slots: SlotState[]): void {
    const u = this.info.uniforms;
    u.tJfa.value = this.jfa[this.jfaCur].texture;
    u.tPrevInfo.value = this.infoTargets[this.infoCur].texture;
    u.tField.value = field;
    u.tB.value = this.bTexture;
    u.uDecay.value = decay;
    u.uMarkFlips.value = markFlips ? 1 : 0;
    u.uTime.value = time;
    let any = 0;
    const sv = u.uSlot.value as THREE.Vector4[];
    const sk = u.uSlotKind.value as number[];
    for (let i = 1; i <= SLOTS; i++) {
      const s = slots[i];
      if (s && s.kind >= 0) {
        sv[i].set(s.cellX, s.cellY, s.radiusKm, s.start);
        sk[i] = s.kind;
        any = 1;
      } else sk[i] = -1;
    }
    u.uAnySlot.value = any;
    const next = 1 - this.infoCur;
    this.withTarget(r, () => this.draw(r, this.info, this.infoTargets[next]));
    this.infoCur = next;
  }

  dispose(): void {
    for (const t of [...this.bTargets, ...this.infoTargets, ...this.jfa]) t.dispose();
    this.capture.dispose();
    this.seed.dispose();
    this.jfaMat.dispose();
    this.info.dispose();
    this.geo.dispose();
  }
}
