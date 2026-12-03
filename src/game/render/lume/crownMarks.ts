/**
 * M2b "A Coroa: o Lume" marks on the map (docs/M2-SPEC.md §13, render-lume2):
 *  - Profecia: an animated ink-brush ring painted at the foretold place (SimSnapshot.lume.visions):
 *    the stroke is drawn in ~2 s with dry-brush bristles and taper, a wet gold glint runs along it,
 *    an inner "eye" arc + pulsing gold drop mark the centre; tinted by the vision's kind; it dissolves
 *    a while after the foretold day. A painted annotation: fixed 110 km radius, but never smaller than
 *    ~56 CSS px so it reads from the Atlas.
 *  - Semideus tomb: stepped ivory plinth, gold sarcophagus and a gold obelisk crowned by a Lume flame
 *    (FIXED km: 7 km footprint, 1.7 km high × relief exaggeration). SimSnapshot.lume.tombs.
 *  - Relicário: round shrine (6 gold pillars, gold dome) with a floating, turning Lume orb (FIXED km:
 *    6 km). Its gold is a saturated, bright key that the Year-0 sepia sweep keeps (sky/glsl.ts
 *    year0Post "o ouro que resta"); while the Silêncio sweeps it shines harder.
 *  - Both monuments get a screen-space gold beacon at Atlas zoom that hands over to the model (~14→34 px).
 *  - Rascunho hunt / tame fight fx (SimSnapshot.lumeEvents "hunt"): ~1.6 s clash (ink + gold sparks,
 *    white flashes) then the outcome burst: gold bloom + shock ring (slain/tamed) or violet scatter (failed).
 * Dev: ?lumefake=1 shows a vision, a tomb, a relicário and a looping hunt near the view centre at load.
 * All motion runs on uAnimTime (freezes on pause).
 */
import * as THREE from "three";
import type { FrameInfo, LayerContext } from "../core/contract";
import { RENDER_ORDER, W, WORLD_GLSL, fixedPlacement, project } from "../core/contract";
import type { HuntResult, ProphecyKind, ProphecyVision, ReliquaryInfo, TombInfo } from "../../sim/lume/types";
import { fakeParam } from "../cities/fake";
import { LUME_COMMON } from "./glsl";
import { TEIA_FOCUS_GLSL, uTeiaFocus } from "../core/teiaFocus";

const TOMB_KM = 7;
const TOMB_H_KM = 1.7;
const RELIQ_KM = 6;
const RELIQ_H_KM = 1.5;
const BRUSH_KM = 110;
const BRUSH_MIN_PX = 56;
const HUNT_KM = 34;
const HUNT_MIN_PX = 46;
const HUNT_SECONDS = 4.2;
const MAX_VISIONS = 8;
const MAX_HUNTS = 4;
const MAX_MONUMENTS = 64;

// ---------------------------------------------------------------------------------------------
// Monument geometry (unit footprint, unit height; aPart 0 stone, 1 gold, 2 Lume emissive)
// ---------------------------------------------------------------------------------------------

function part(g: THREE.BufferGeometry, id: number, m: THREE.Matrix4): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  n.applyMatrix4(m);
  n.computeVertexNormals();
  const cnt = n.getAttribute("position").count;
  n.setAttribute("aPart", new THREE.BufferAttribute(new Float32Array(cnt).fill(id), 1));
  return n;
}

function merge(list: THREE.BufferGeometry[]): THREE.BufferGeometry {
  let total = 0;
  for (const g of list) total += g.getAttribute("position").count;
  const pos = new Float32Array(total * 3);
  const nor = new Float32Array(total * 3);
  const prt = new Float32Array(total);
  let o = 0;
  for (const g of list) {
    const p = g.getAttribute("position").array as Float32Array;
    const nn = g.getAttribute("normal").array as Float32Array;
    const a = g.getAttribute("aPart").array as Float32Array;
    pos.set(p, o * 3);
    nor.set(nn, o * 3);
    prt.set(a, o);
    o += a.length;
    g.dispose();
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  out.setAttribute("normal", new THREE.BufferAttribute(nor, 3));
  out.setAttribute("aPart", new THREE.BufferAttribute(prt, 1));
  out.computeBoundingSphere();
  return out;
}

const M = (x: number, y: number, z: number, sx = 1, sy = 1, sz = 1, ry = 0) =>
  new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), ry), new THREE.Vector3(sx, sy, sz));

function buildTomb(): THREE.BufferGeometry {
  const box = () => new THREE.BoxGeometry(1, 1, 1);
  const L: THREE.BufferGeometry[] = [
    part(box(), 0, M(0, 0.05, 0, 1, 0.1, 1)),
    part(box(), 0, M(0, 0.15, 0, 0.8, 0.1, 0.8)),
    part(box(), 0, M(0, 0.24, 0, 0.62, 0.08, 0.62)),
    // gold sarcophagus with a lid ridge
    part(box(), 1, M(0, 0.33, 0.12, 0.44, 0.1, 0.2)),
    part(new THREE.CylinderGeometry(0.1, 0.1, 0.44, 4, 1), 1, M(0, 0.39, 0.12, 1, 0.35, 1).multiply(new THREE.Matrix4().makeRotationZ(Math.PI / 2)).multiply(new THREE.Matrix4().makeRotationY(Math.PI / 4))),
    // obelisk behind
    part(new THREE.CylinderGeometry(0.06, 0.1, 0.62, 4, 1), 1, M(0, 0.59, -0.16, 1, 1, 1, Math.PI / 4)),
    part(new THREE.ConeGeometry(0.075, 0.12, 4), 1, M(0, 0.96, -0.16, 1, 1, 1, Math.PI / 4)),
    // the Lume flame on top
    part(new THREE.OctahedronGeometry(0.06, 0), 2, M(0, 1.08, -0.16, 1, 1.6, 1)),
  ];
  // four gold corner braziers
  for (const [x, z] of [
    [-0.36, -0.36],
    [0.36, -0.36],
    [-0.36, 0.36],
    [0.36, 0.36],
  ]) {
    L.push(part(new THREE.CylinderGeometry(0.035, 0.045, 0.2, 6, 1), 1, M(x, 0.3, z)));
    L.push(part(new THREE.OctahedronGeometry(0.035, 0), 2, M(x, 0.43, z, 1, 1.5, 1)));
  }
  return merge(L);
}

function buildReliquary(): THREE.BufferGeometry {
  const L: THREE.BufferGeometry[] = [
    part(new THREE.CylinderGeometry(0.5, 0.52, 0.1, 24, 1), 0, M(0, 0.05, 0)),
    part(new THREE.CylinderGeometry(0.42, 0.44, 0.08, 24, 1), 0, M(0, 0.14, 0)),
    part(new THREE.CylinderGeometry(0.38, 0.38, 0.05, 24, 1), 1, M(0, 0.62, 0)),
    part(new THREE.SphereGeometry(0.36, 20, 8, 0, Math.PI * 2, 0, Math.PI / 2), 1, M(0, 0.64, 0, 1, 0.8, 1)),
    part(new THREE.ConeGeometry(0.05, 0.2, 8), 1, M(0, 1.02, 0)),
    part(new THREE.OctahedronGeometry(0.05, 0), 2, M(0, 1.16, 0, 1, 1.4, 1)),
    // the floating orb (aPart 3: bobs and turns in the vertex shader)
    part(new THREE.IcosahedronGeometry(0.11, 0), 3, M(0, 0.4, 0)),
  ];
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    L.push(part(new THREE.CylinderGeometry(0.035, 0.04, 0.44, 8, 1), 1, M(Math.cos(a) * 0.32, 0.4, Math.sin(a) * 0.32)));
  }
  return merge(L);
}

const MON_VERT = WORLD_GLSL + LUME_COMMON + /* glsl */ `
attribute float aPart;
uniform float uSeed;
varying vec3 vN;
varying vec3 vW;
varying float vPart;
void main() {
  vec3 p = position;
  vec3 n = normal;
  if (aPart > 2.5) {
    // the Relicário's orb: turns and bobs
    vec2 c = p.xz;
    float a = uAnimTime * 0.9 + uSeed * 6.0;
    mat2 r = mat2(cos(a), -sin(a), sin(a), cos(a));
    p.xz = r * c;
    n.xz = r * n.xz;
    p.y += 0.05 * sin(uAnimTime * 1.7 + uSeed * 9.0);
  }
  vec4 w = modelMatrix * vec4(p, 1.0);
  vW = w.xyz;
  vN = normalize(mat3(modelMatrix) * n);
  vPart = aPart;
  gl_Position = projectionMatrix * viewMatrix * w;
}
`;

const MON_FRAG = WORLD_GLSL + LUME_COMMON + /* glsl */ `
uniform float uSeed;
uniform float uGlow;
varying vec3 vN;
varying vec3 vW;
varying float vPart;
void main() {
  vec3 N = normalize(vN);
  vec3 L = normalize(uKeyLightDir);
  vec3 V = normalize(uCameraPos - vW);
  float lam = max(dot(N, L), 0.0);
  float day = daylightAt(xzToLonLat(vW.xz));
  float amb = mix(0.32, 0.55, day);
  vec3 col;
  if (vPart < 0.5) {
    vec3 stone = srgb2lin(vec3(236., 224., 198.) / 255.0);
    col = stone * (amb + lam * 0.75 * day);
    col = mix(col, stone * 0.55, (1.0 - smoothstep(-0.2, 0.4, N.y)) * 0.25);
  } else if (vPart < 1.5) {
    // polished painted gold: saturated, bright highlights (the Year-0 sweep keeps this key)
    vec3 gold = srgb2lin(vec3(255., 176., 36.) / 255.0);
    float spec = pow(max(dot(reflect(-L, N), V), 0.0), 18.0);
    float fres = pow(1.0 - max(dot(N, V), 0.0), 3.0);
    col = gold * (amb * 0.9 + lam * 0.9) + LUME_GOLD_HOT * (spec * 0.9 + fres * 0.35);
    col += LUME_GOLD * 0.25 * uGlow;
  } else {
    float beat = 0.75 + 0.25 * sin(uAnimTime * 3.1 + uSeed * 11.0);
    col = mix(LUME_GOLD, LUME_GOLD_HOT, 0.5 + 0.5 * N.y) * (1.6 + 0.9 * beat) * (1.0 + uGlow);
  }
  gl_FragColor = vec4(col, 1.0);
}
`;

// ---------------------------------------------------------------------------------------------
// Prophecy brush and hunt ring (draped planes)
// ---------------------------------------------------------------------------------------------

const DRAPE_VERT = WORLD_GLSL + /* glsl */ `
uniform vec3 uSite;     // x, z, radius km
varying vec2 vQ;
void main() {
  vQ = position.xy;
  vec2 xz = uSite.xy + position.xy * uSite.z;
  float y = max(groundY(xz), 0.0) + 0.5 * uExaggeration;
  gl_Position = projectionMatrix * viewMatrix * vec4(xz.x, y, xz.y, 1.0);
}
`;

const BRUSH_FRAG = WORLD_GLSL + LUME_COMMON + /* glsl */ `
uniform float uBorn;     // uAnimTime at which the stroke starts
uniform float uFade;     // 0..1 overall
uniform float uSeed;
uniform vec3 uAccent;    // kind tint (linear)
varying vec2 vQ;
float bn(vec2 p, int s) { return tkValueNoise(p, 1 << 20, s); }
// One brush stroke along a circle: along 0..1 drawn up to 'draw'; returns (ink, along).
vec2 stroke(float r, float u, float r0, float w0, float draw, int s) {
  float along = u;
  if (along > draw) return vec2(0.0, along);
  float rr = r0 + 0.035 * sin(u * 12.566 + uSeed * 7.0) + 0.02 * (bn(vec2(u * 9.0, 1.0), s) - 0.5);
  // taper at both ends, the press a little heavier at the start
  float press = pow(sin(3.14159 * clamp(along, 0.0, 1.0)), 0.45) * (1.05 - 0.25 * along);
  float w = w0 * press * (0.8 + 0.4 * bn(vec2(u * 22.0, 3.0), s + 1));
  float d = (r - rr) / max(w, 1e-4);
  float body = 1.0 - smoothstep(0.7, 1.0, abs(d));
  // dry-brush bristle streaks: lanes across the stroke, gaps grow toward the stroke's end
  float lanes = bn(vec2(u * 5.0, d * 7.0 + 20.0), s + 2);
  float dry = smoothstep(0.55, 1.0, along) * 0.75 + 0.12;
  body *= smoothstep(dry - 0.12, dry + 0.08, lanes + 0.35);
  // wet front: the stroke's head is darker and blooms a little
  float head = smoothstep(draw - 0.05, draw, along) * step(draw, 0.999);
  return vec2(body * (1.0 + 0.3 * head), along);
}
void main() {
  float r = length(vQ);
  if (r > 1.0) discard;
  float a = atan(vQ.y, vQ.x);
  float age = uAnimTime - uBorn;
  float draw = clamp(age / 2.2, 0.0, 1.0);
  draw = 1.0 - pow(1.0 - draw, 2.2);
  float u = fract(a / 6.2831853 + 0.5 + uSeed);
  // open ring: the brush leaves 6 % of the circle unpainted
  vec2 s1 = stroke(r, u / 0.94, 0.74, 0.056, draw, 41);
  if (u > 0.94) s1.x = 0.0;
  // the inner "eye": a shorter arc and a pupil
  float draw2 = clamp((age - 1.4) / 1.1, 0.0, 1.0);
  float u2 = fract(a / 6.2831853 + uSeed * 3.0);
  vec2 s2 = u2 < 0.55 ? stroke(r, u2 / 0.55, 0.36, 0.034, draw2, 53) : vec2(0.0);
  float pupilIn = smoothstep(2.2, 2.8, age);
  float beat = 0.6 + 0.4 * sin(uAnimTime * 2.4 + uSeed * 9.0);
  float pupil = ((1.0 - smoothstep(0.035, 0.05, r)) + exp(-pow((r - 0.1) / 0.012, 2.0)) * 0.8) * pupilIn;
  float ink = clamp(s1.x + s2.x, 0.0, 1.0);
  // splatters thrown off by the brush
  float sp = 0.0;
  for (int i = 0; i < 7; i++) {
    float h1 = fract(sin(float(i) * 12.9898 + uSeed * 78.233) * 43758.5453);
    float h2 = fract(sin(float(i) * 4.1414 + uSeed * 23.1) * 13758.5453);
    float aa = h1 * 6.2831853;
    vec2 c = vec2(cos(aa), sin(aa)) * (0.82 + 0.13 * h2);
    float rad = 0.012 + 0.02 * h2;
    sp += (1.0 - smoothstep(rad * 0.6, rad, length(vQ - c))) * step(h1 * 0.94 + 0.03, draw);
  }
  ink = clamp(ink + sp, 0.0, 1.0);
  vec3 inkC = mix(srgb2lin(vec3(22., 16., 40.) / 255.0), uAccent * 0.35, 0.35);
  // a wet gold glint runs along the ring
  float run = fract(uAnimTime * 0.12 + uSeed);
  float du = abs(u - run);
  du = min(du, 1.0 - du);
  float glint = exp(-du * du * 900.0) * s1.x;
  vec3 col = inkC + LUME_GOLD_HOT * glint * 2.2 + LUME_GOLD_HOT * pupil * (0.9 + 0.6 * beat);
  // a faint halo of the accent around the ring (the vision's colour)
  float halo = exp(-pow((r - 0.74) / 0.12, 2.0)) * 0.16 * smoothstep(0.0, 1.0, draw);
  float alpha = max(max(ink * 0.82, pupil * 0.9), halo);
  col = mix(uAccent * 1.4, col, clamp(max(ink, pupil) * 1.5, 0.0, 1.0));
  alpha *= uFade;
  if (alpha < 0.003) discard;
  gl_FragColor = vec4(col * alpha, alpha);
}
`;

const RING_FRAG = WORLD_GLSL + LUME_COMMON + /* glsl */ `
uniform float uBorn;
uniform float uOk;
varying vec2 vQ;
void main() {
  float r = length(vQ);
  if (r > 1.0) discard;
  float t = (uAnimTime - uBorn) / ${HUNT_SECONDS.toFixed(2)};
  if (t < 0.0 || t > 1.0) discard;
  // clash phase: a churning ink stain with scratches
  float clash = smoothstep(0.0, 0.08, t) * (1.0 - smoothstep(0.34, 0.42, t));
  float a = atan(vQ.y, vQ.x);
  float churn = tkValueNoise(vec2(a * 3.0 + uAnimTime * 3.0, r * 6.0 - uAnimTime * 2.0), 1 << 20, 71);
  float stain = (1.0 - smoothstep(0.18, 0.42 + 0.12 * churn, r)) * clash;
  float scratch = smoothstep(0.82, 0.95, tkValueNoise(vec2(a * 14.0, r * 2.0 + floor(uAnimTime * 10.0)), 1 << 20, 73)) * clash * step(r, 0.5);
  // outcome: a shock ring sweeping out
  float k = clamp((t - 0.38) / 0.62, 0.0, 1.0);
  float rr = 0.15 + 0.85 * (1.0 - pow(1.0 - k, 3.0));
  float ring = exp(-pow((r - rr) / (0.04 + 0.05 * k), 2.0)) * step(0.38, t) * (1.0 - k);
  vec3 okC = LUME_GOLD_HOT * 2.2;
  vec3 badC = mix(LUME_VIOLET, vec3(0.9, 0.1, 0.12), 0.35) * 1.6;
  vec3 outC = mix(badC, okC, uOk);
  vec3 inkC = srgb2lin(vec3(26., 18., 36.) / 255.0);
  float alpha = max(stain * 0.8, max(scratch, ring));
  vec3 col = mix(inkC, LUME_GOLD_HOT * 1.8, scratch);
  col = mix(col, outC, ring / max(alpha, 1e-3));
  if (alpha < 0.003) discard;
  gl_FragColor = vec4(col * alpha, alpha);
}
`;

// Hunt sparks (Points): clash sparks then the outcome burst. aSeed per particle.
const SPARK_VERT = WORLD_GLSL + /* glsl */ `
attribute float aSeed;
uniform vec3 uSite;
uniform float uBorn;
uniform float uOk;
varying float vA;
varying float vKind;
float h(float n) { return fract(sin(n * 91.345 + 7.13) * 43758.5453); }
void main() {
  float t = (uAnimTime - uBorn) / ${HUNT_SECONDS.toFixed(2)};
  float s = aSeed;
  bool burst = s > 0.5;
  float t0 = burst ? 0.38 : h(s * 7.0) * 0.3;
  float life = burst ? 0.55 : 0.12;
  float k = (t - t0) / life;
  vA = (k >= 0.0 && k <= 1.0) ? (1.0 - k) : 0.0;
  vKind = burst ? uOk : 2.0;
  float ang = h(s * 13.0) * 6.2831853;
  float sp = burst ? (0.35 + 0.65 * h(s * 17.0)) : (0.1 + 0.25 * h(s * 19.0));
  float kk = clamp(k, 0.0, 1.0);
  float dist = uSite.z * sp * (1.0 - pow(1.0 - kk, 2.0));
  vec2 xz = uSite.xy + vec2(cos(ang), sin(ang)) * dist;
  float up = uSite.z * (burst ? 0.35 : 0.2) * h(s * 23.0) * 4.0 * kk * (1.0 - kk);
  float y = max(groundY(uSite.xy), 0.0) + 0.6 * uExaggeration + up;
  vec4 mv = viewMatrix * vec4(xz.x, y, xz.y, 1.0);
  gl_Position = projectionMatrix * mv;
  gl_PointSize = (burst ? 7.0 : 4.5) * uPixelRatio * (0.6 + 0.8 * h(s * 29.0)) * (0.4 + 0.6 * vA);
}
`;
const SPARK_FRAG = WORLD_GLSL + LUME_COMMON + /* glsl */ `
varying float vA;
varying float vKind;
void main() {
  if (vA <= 0.0) discard;
  vec2 p = gl_PointCoord * 2.0 - 1.0;
  float d = dot(p, p);
  if (d > 1.0) discard;
  float core = exp(-d * 4.0);
  vec3 c = vKind > 1.5 ? mix(vec3(1.0), LUME_GOLD_HOT, 0.4) * 2.0 : vKind > 0.5 ? LUME_GOLD_HOT * 2.4 : LUME_VIOLET * 1.8;
  float a = core * vA;
  gl_FragColor = vec4(c * a, a);
}
`;

// Screen-space beacons for the monuments at Atlas zoom.
const BEACON_VERT = /* glsl */ `
attribute float aKind;
attribute float aAlpha;
uniform float uPx;
varying float vKind;
varying float vAlpha;
void main() {
  vKind = aKind;
  vAlpha = aAlpha;
  gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0);
  gl_PointSize = aAlpha > 0.0 ? uPx : 0.0;
}
`;
const BEACON_FRAG = WORLD_GLSL + LUME_COMMON + TEIA_FOCUS_GLSL + /* glsl */ `
varying float vKind;
varying float vAlpha;
void main() {
  if (vAlpha <= 0.0) discard;
  vec2 p = gl_PointCoord * 2.0 - 1.0;
  p.y = -p.y;
  float beat = 0.8 + 0.2 * sin(uAnimTime * 2.2);
  float halo = exp(-dot(p, p) * 3.5) * 0.55 * beat;
  float shape;
  if (vKind < 0.5) {
    // tomb: a gold obelisk glyph on a dark disc
    float ob = step(abs(p.x), 0.16 * (1.0 - (p.y + 0.6) * 0.45)) * step(-0.6, p.y) * step(p.y, 0.55);
    float tip = step(abs(p.x) * 1.6, 0.75 - p.y) * step(0.5, p.y);
    shape = max(ob, tip);
  } else {
    // relicário: dome + orb
    float dome = step(length(p - vec2(0.0, -0.05)), 0.42) * step(-0.05, p.y);
    float base = step(abs(p.x), 0.5) * step(abs(p.y + 0.22), 0.08);
    float pill = step(abs(abs(p.x) - 0.3), 0.06) * step(abs(p.y + 0.05), 0.16);
    shape = max(max(dome * step(0.1, p.y), base), pill);
  }
  float disc = 1.0 - smoothstep(0.66, 0.72, length(p));
  float rim = smoothstep(0.62, 0.66, length(p)) * disc;
  vec3 dark = srgb2lin(vec3(34., 24., 52.) / 255.0);
  vec3 col = mix(dark, LUME_GOLD_HOT * 1.4, max(shape * disc, rim));
  float a = max(disc, halo);
  col = mix(LUME_GOLD * 1.2, col, disc);
  a *= vAlpha * (1.0 - uTeiaFocus);
  if (a < 0.003) discard;
  gl_FragColor = vec4(col * a, a);
}
`;

const ACCENT: Record<ProphecyKind, [number, number, number]> = {
  war: [0.85, 0.12, 0.06],
  siege: [0.9, 0.3, 0.05],
  rulerDeath: [0.45, 0.25, 0.85],
  secession: [0.75, 0.2, 0.55],
  fade: [0.35, 0.55, 1.0],
  silence: [0.85, 0.82, 0.75],
};

interface Monument {
  key: string;
  kind: 0 | 1;
  lon: number;
  lat: number;
  mesh: THREE.Mesh;
  mat: THREE.ShaderMaterial;
}
interface Vision {
  id: number;
  v: Pick<ProphecyVision, "lon" | "lat" | "kind" | "eventDay">;
  mesh: THREE.Mesh;
  mat: THREE.ShaderMaterial;
  fade: number;
}
interface Hunt {
  born: number;
  lon: number;
  lat: number;
  ring: THREE.Mesh;
  ringMat: THREE.ShaderMaterial;
  sparks: THREE.Points;
  sparkMat: THREE.ShaderMaterial;
}

const PLACE = { x: 0, y: 0, z: 0, scaleXZ: 1, scaleY: 1, screenPx: 0 };
const XZ = { x: 0, z: 0 };

export class LumeCrownMarks {
  readonly mesh = new THREE.Group();
  private ctx: LayerContext;
  private shared: Record<string, THREE.IUniform>;
  private tombGeo = buildTomb();
  private reliqGeo = buildReliquary();
  private disc = new THREE.PlaneGeometry(2, 2, 28, 28);
  private sparkGeo: THREE.BufferGeometry;
  private mons = new Map<string, Monument>();
  private visions = new Map<number, Vision>();
  private hunts: Hunt[] = [];
  private lastVersion = -1;
  private beacons: THREE.Points;
  private beaconPos = new Float32Array(MAX_MONUMENTS * 3);
  private beaconKind = new Float32Array(MAX_MONUMENTS);
  private beaconAlpha = new Float32Array(MAX_MONUMENTS);
  private beaconMat: THREE.ShaderMaterial;
  private fake = fakeParam("lumefake") !== undefined;
  private fakeDone = false;
  private fakeNext = 0;

  constructor(ctx: LayerContext) {
    this.ctx = ctx;
    this.mesh.name = "lume-crown";
    this.shared = ctx.uniforms as unknown as Record<string, THREE.IUniform>;
    const spk = new Float32Array(96);
    for (let i = 0; i < spk.length; i++) spk[i] = i < 36 ? (i + 0.5) / 80 : 0.5 + (i - 35.5) / 130;
    this.sparkGeo = new THREE.BufferGeometry();
    this.sparkGeo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(spk.length * 3), 3));
    this.sparkGeo.setAttribute("aSeed", new THREE.BufferAttribute(spk, 1));
    this.sparkGeo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e9);

    const bg = new THREE.BufferGeometry();
    bg.setAttribute("position", new THREE.BufferAttribute(this.beaconPos, 3));
    bg.setAttribute("aKind", new THREE.BufferAttribute(this.beaconKind, 1));
    bg.setAttribute("aAlpha", new THREE.BufferAttribute(this.beaconAlpha, 1));
    bg.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e9);
    bg.setDrawRange(0, 0);
    this.beaconMat = new THREE.ShaderMaterial({
      uniforms: { ...this.shared, uPx: { value: 22 }, uTeiaFocus },
      vertexShader: BEACON_VERT,
      fragmentShader: BEACON_FRAG,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      blending: THREE.CustomBlending,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneMinusSrcAlphaFactor,
    });
    this.beacons = new THREE.Points(bg, this.beaconMat);
    this.beacons.frustumCulled = false;
    this.beacons.renderOrder = RENDER_ORDER.politicalFx;
    this.mesh.add(this.beacons);
  }

  private premul(vs: string, fs: string, extra: Record<string, THREE.IUniform>, depthTest: boolean): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
      uniforms: { ...this.shared, ...extra },
      vertexShader: vs,
      fragmentShader: fs,
      transparent: true,
      depthTest,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.CustomBlending,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneMinusSrcAlphaFactor,
    });
  }

  // ---- data ----

  private syncMonuments(tombs: readonly TombInfo[], reliqs: readonly ReliquaryInfo[]): void {
    const want = new Set<string>();
    const add = (key: string, kind: 0 | 1, lon: number, lat: number, seed: number) => {
      want.add(key);
      if (this.mons.has(key) || this.mons.size >= MAX_MONUMENTS) return;
      const mat = new THREE.ShaderMaterial({
        uniforms: { ...this.shared, uSeed: { value: seed }, uGlow: { value: 0 } },
        vertexShader: MON_VERT,
        fragmentShader: MON_FRAG,
      });
      const mesh = new THREE.Mesh(kind === 0 ? this.tombGeo : this.reliqGeo, mat);
      mesh.renderOrder = RENDER_ORDER.cities;
      mesh.frustumCulled = false;
      mesh.rotation.y = seed * Math.PI * 2;
      this.mesh.add(mesh);
      this.mons.set(key, { key, kind, lon, lat, mesh, mat });
    };
    for (const t of tombs) add(`t${t.heroId}`, 0, t.lon, t.lat, ((t.heroId * 0.618034) % 1 + 1) % 1);
    for (const r of reliqs) add(`r${r.id}`, 1, r.lon, r.lat, ((r.id * 0.414214) % 1 + 1) % 1);
    for (const [k, m] of this.mons) {
      if (want.has(k)) continue;
      this.mesh.remove(m.mesh);
      m.mat.dispose();
      this.mons.delete(k);
    }
  }

  private syncVisions(list: readonly Pick<ProphecyVision, "id" | "lon" | "lat" | "kind" | "eventDay">[], now: number): void {
    const want = new Set<number>();
    for (const v of list.slice(-MAX_VISIONS)) {
      want.add(v.id);
      const old = this.visions.get(v.id);
      if (old) {
        old.v = v;
        continue;
      }
      const a = ACCENT[v.kind] ?? ACCENT.war;
      const mat = this.premul(
        DRAPE_VERT,
        BRUSH_FRAG,
        {
          uSite: { value: new THREE.Vector3() },
          uBorn: { value: now },
          uFade: { value: 1 },
          uSeed: { value: ((v.id * 0.7548777) % 1 + 1) % 1 },
          uAccent: { value: new THREE.Vector3(a[0], a[1], a[2]) },
        },
        false,
      );
      const mesh = new THREE.Mesh(this.disc, mat);
      mesh.frustumCulled = false;
      mesh.renderOrder = RENDER_ORDER.politicalFx - 1;
      this.mesh.add(mesh);
      this.visions.set(v.id, { id: v.id, v, mesh, mat, fade: 1 });
    }
    for (const [id, v] of this.visions) {
      if (want.has(id)) continue;
      this.mesh.remove(v.mesh);
      v.mat.dispose();
      this.visions.delete(id);
    }
  }

  private startHunt(h: Pick<HuntResult, "lon" | "lat" | "success">, now: number): void {
    if (this.hunts.length >= MAX_HUNTS) this.endHunt(this.hunts.shift()!);
    const site = new THREE.Vector3();
    const ok = { value: h.success ? 1 : 0 };
    const born = { value: now };
    const ringMat = this.premul(DRAPE_VERT, RING_FRAG, { uSite: { value: site }, uBorn: born, uOk: ok }, false);
    const ring = new THREE.Mesh(this.disc, ringMat);
    ring.frustumCulled = false;
    ring.renderOrder = RENDER_ORDER.battleFx;
    const sparkMat = this.premul(SPARK_VERT, SPARK_FRAG, { uSite: { value: site }, uBorn: born, uOk: ok }, false);
    sparkMat.blendDst = THREE.OneFactor; // additive light
    const sparks = new THREE.Points(this.sparkGeo, sparkMat);
    sparks.frustumCulled = false;
    sparks.renderOrder = RENDER_ORDER.battleFx + 1;
    this.mesh.add(ring, sparks);
    this.hunts.push({ born: now, lon: h.lon, lat: h.lat, ring, ringMat, sparks, sparkMat });
  }

  private endHunt(h: Hunt): void {
    this.mesh.remove(h.ring, h.sparks);
    h.ringMat.dispose();
    h.sparkMat.dispose();
  }

  // ---- frame ----

  update(f: FrameInfo): void {
    const now = f.uniforms.uAnimTime.value;
    const sim = this.ctx.sim;
    if (sim.version !== this.lastVersion && sim.snapshot) {
      this.lastVersion = sim.version;
      const s = sim.snapshot;
      const lume = s.lume ?? null;
      if (!this.fake) {
        this.syncMonuments(lume?.tombs ?? [], lume?.reliquaries ?? []);
        this.syncVisions(lume?.visions ?? [], now);
      }
      for (const e of s.lumeEvents ?? []) if (e.type === "hunt") this.startHunt(e.result, now);
    }
    if (this.fake) this.runFake(f, now);

    const camX = f.camera3.position.x;
    const wrap = (x: number) => x + W * Math.round((camX - x) / W);
    const widthKm = f.uniforms.uWidthKm.value;
    const day = sim.clockDay;
    const silence = sim.silence;

    // monuments + beacons
    let nb = 0;
    const cssH = f.uniforms.uResolution.value.y / Math.max(0.5, f.uniforms.uPixelRatio.value);
    this.beaconMat.uniforms.uPx.value = 24 * Math.min(1.15, Math.max(0.7, cssH / 720)) * f.uniforms.uPixelRatio.value;
    for (const m of this.mons.values()) {
      const km = m.kind === 0 ? TOMB_KM : RELIQ_KM;
      fixedPlacement(f, this.ctx.assets, m.lon, m.lat, km, m.kind === 0 ? TOMB_H_KM : RELIQ_H_KM, PLACE);
      const x = wrap(PLACE.x);
      m.mesh.position.set(x, PLACE.y, PLACE.z);
      m.mesh.scale.set(PLACE.scaleXZ, PLACE.scaleY, PLACE.scaleXZ);
      m.mesh.visible = PLACE.screenPx > 2;
      m.mat.uniforms.uGlow.value = m.kind === 1 ? Math.min(1, silence * 3) * 1.5 : 0;
      const ba = 1 - smoothstep(14, 34, PLACE.screenPx);
      if (nb < MAX_MONUMENTS) {
        this.beaconPos[nb * 3] = x;
        this.beaconPos[nb * 3 + 1] = PLACE.y + PLACE.scaleY * 0.6;
        this.beaconPos[nb * 3 + 2] = PLACE.z;
        this.beaconKind[nb] = m.kind;
        this.beaconAlpha[nb] = ba;
        nb++;
      }
    }
    const bg = this.beacons.geometry;
    bg.setDrawRange(0, nb);
    if (nb > 0) {
      (bg.getAttribute("position") as THREE.BufferAttribute).needsUpdate = true;
      (bg.getAttribute("aKind") as THREE.BufferAttribute).needsUpdate = true;
      (bg.getAttribute("aAlpha") as THREE.BufferAttribute).needsUpdate = true;
    }

    // visions
    for (const v of this.visions.values()) {
      project(v.v.lon, v.v.lat, XZ);
      const x = wrap(XZ.x);
      const kmpp = kmPerPxAt(f, x, XZ.z);
      const r = Math.max(BRUSH_KM, kmpp * BRUSH_MIN_PX);
      (v.mat.uniforms.uSite.value as THREE.Vector3).set(x, XZ.z, r);
      // dissolves over 60 days once the foretold day has passed (+90 days of grace)
      const past = v.v.eventDay > 0 && day > 0 ? day - (v.v.eventDay + 90) : -1;
      const target = past > 0 ? Math.max(0, 1 - past / 60) : 1;
      v.fade += (target - v.fade) * Math.min(1, f.dt * 2);
      v.mat.uniforms.uFade.value = v.fade * (1 - 0.5 * silence);
      v.mesh.visible = v.fade > 0.003;
    }

    // hunts
    for (let i = this.hunts.length - 1; i >= 0; i--) {
      const h = this.hunts[i];
      if (now - h.born > HUNT_SECONDS + 0.1) {
        this.endHunt(h);
        this.hunts.splice(i, 1);
        continue;
      }
      project(h.lon, h.lat, XZ);
      const x = wrap(XZ.x);
      const r = Math.max(HUNT_KM, kmPerPxAt(f, x, XZ.z) * HUNT_MIN_PX);
      (h.ringMat.uniforms.uSite.value as THREE.Vector3).set(x, XZ.z, r);
    }
    void widthKm;
  }

  /** Dev (?lumefake=1): a vision, a tomb and a relicário near the view centre, a hunt every 6 s. */
  private runFake(f: FrameInfo, now: number): void {
    const s = this.ctx.sim.snapshot;
    if (!s) return;
    const ll = { lon: f.view.centerLon, lat: f.view.centerLat };
    if (!this.fakeDone) {
      this.fakeDone = true;
      const d = f.uniforms.uWidthKm.value / 111 / 8;
      this.syncMonuments(
        [{ heroId: 1, name: "Ithra", polityId: 1, lon: ll.lon - d, lat: ll.lat, day: 0 }],
        [{ id: 1, settlementId: 1, polityId: 1, name: "Relicário", lon: ll.lon + d, lat: ll.lat, builtDay: 0, lume: 60, survivesSilence: true }],
      );
      this.syncVisions([{ id: 1, lon: ll.lon, lat: ll.lat + d, kind: "war", eventDay: 0 }], now);
    }
    if (now >= this.fakeNext) {
      this.fakeNext = now + 6;
      const d = f.uniforms.uWidthKm.value / 111 / 8;
      this.startHunt({ lon: ll.lon, lat: ll.lat - d, success: Math.floor(now / 6) % 2 === 0 }, now);
    }
  }

  dispose(): void {
    for (const m of this.mons.values()) m.mat.dispose();
    for (const v of this.visions.values()) v.mat.dispose();
    for (const h of this.hunts) this.endHunt(h);
    this.mons.clear();
    this.visions.clear();
    this.hunts = [];
    this.tombGeo.dispose();
    this.reliqGeo.dispose();
    this.disc.dispose();
    this.sparkGeo.dispose();
    this.beacons.geometry.dispose();
    this.beaconMat.dispose();
  }
}

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

function kmPerPxAt(f: FrameInfo, x: number, z: number): number {
  const c = f.camera3.position;
  return Math.hypot(x - c.x, c.y, z - c.z) * f.uniforms.uPxAngle.value;
}
