/**
 * Véu aurora (GDD §8/§9): open, crossing curtains of sky light hung over each Véu stone ring.
 * Each curtain is a long folded ribbon (instanced quad segments), a few hundred km long at FIXED km
 * size (it is a monument: never scaled by zoom; height follows the relief's exaggeration like every
 * monument). Pure additive light (premultiplied, alpha 0, no depth write): it never occludes anything,
 * fades to zero at both ends and at its hem, and is shaped in the fragment shader by noise rays that
 * drift slowly sideways. Green-gold hem, green body, a hint of violet at the crown.
 * Night only (daylightAt honours uDayLock, so speeds 4–5 hide it), strongest in the real local winter.
 * Stateless on uAnimTime: freezes on pause, slows under reduced motion.
 */
import * as THREE from "three";
import type { Nascente } from "../../core/types";
import { RENDER_ORDER, project } from "../core/contract";
import { TEIA_FOCUS_GLSL, uTeiaFocus } from "../core/teiaFocus";
import { LUME_GLSL, LUME_TAIL } from "./glsl";
import { siteSeed } from "./monuments";

/** Curtains per Véu site and quad segments per curtain. */
const CURTAINS = 4;
const SEGS = 40;
/** Rough on-screen size (km) used to fade the whole display in only once it can read (never at the Atlas). */
const SPAN_KM = 320;

const VERT = LUME_GLSL + /* glsl */ `
const float SEGS = ${SEGS.toFixed(1)};
const float CURTAINS = ${CURTAINS.toFixed(1)};
attribute vec4 iSite;   // x, z, power, siteSeed
attribute vec2 iCur;    // curtain index, segment index
varying vec2 vUV;       // u along the curtain 0..1, v up the sheet 0..1
varying float vX;       // km along the curtain (ray coordinate, fixed km)
varying float vKpp;     // km per CSS px (fades sub-pixel rays)
varying float vI;       // intensity (night × winter × fade × power × edge-on fold brightening)
flat varying float vSeed;

float hashA(float n) { return fract(sin(n * 78.233 + 11.13) * 43758.5453); }

// Curtain centre line (km offset from the site), u in 0..1. Long, roughly east–west (like real
// auroral arcs), with slow folds whose phase drifts sideways over time.
vec2 curtainPath(float u, float ci, float cs, float rot, float t) {
  float L = 230.0 + 110.0 * hashA(cs * 17.0 + ci);
  // near east–west (seen face-on from the south-looking camera), fanned so the curtains cross
  float ang = (fract(rot * 0.159155) - 0.5) * 0.4 + (ci - 0.5 * (CURTAINS - 1.0)) * 0.24 + (hashA(cs * 5.0 + ci * 3.1) - 0.5) * 0.2;
  vec2 dir = vec2(cos(ang), sin(ang));
  vec2 nrm = vec2(-dir.y, dir.x);
  vec2 off = vec2(hashA(cs * 3.7 + ci * 1.9) - 0.5, hashA(cs * 9.1 + ci * 4.3) - 0.5) * vec2(70.0, 60.0);
  off += nrm * (ci - 0.5 * (CURTAINS - 1.0)) * 26.0;
  float s = (u - 0.5) * L;
  float drift = t * 0.045;
  float fold = 26.0 * sin(u * 6.2831853 * (1.1 + 0.4 * cs) + drift + ci * 2.3)
             + 11.0 * sin(u * 6.2831853 * (3.2 + 0.7 * cs) - drift * 1.7 + ci * 5.1)
             + 4.0 * sin(u * 6.2831853 * 7.3 + drift * 2.6 + cs * 9.0);
  return off + dir * s + nrm * fold;
}

void main() {
  float ci = iCur.x;
  float cs = fract(iSite.w * 7.31 + ci * 0.377);
  float rot = iSite.w * 6.2831853;
  vec3 base = lumeBase(iSite.xy);
  vec2 ll = xzToLonLat(base.xz);
  float day = daylightAt(ll);
  float winter = lumeWinter(ll.y);
  float spanFade = smoothstep(40.0, 140.0, fixedSizeScreenPx(${SPAN_KM.toFixed(1)}, base));
  float I = (1.0 - day) * mix(0.12, 1.0, winter * winter) * spanFade * (0.7 + 0.4 * iSite.z);
  if (I <= 0.002) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  float t = uAnimTime;
  float u = (iCur.y + (position.x * 0.5 + 0.5)) / SEGS;
  float v = position.y * 0.5 + 0.5;
  vec2 c = base.xz + curtainPath(u, ci, cs, rot, t);
  vec2 cN = base.xz + curtainPath(u + 0.004, ci, cs, rot, t);
  vec2 tng = normalize(cN - c + 1e-5);
  // hem: a fixed few km above the ground, and always clear of the (zoom-sized) tree tops
  vec3 g = vec3(c.x, max(groundY(c), 0.0), c.y);
  float kpp = kmPerPixelAt(g);
  float hemKm = 2.6 + 1.2 * hashA(cs * 2.1 + ci) + 0.5 * sin(u * 11.0 + t * 0.07 + ci);
  float hem = max(hemKm * uExaggeration, kpp * 34.0);
  float hgtKm = (8.5 + 4.0 * hashA(cs * 6.3 + ci * 2.0)) * (0.72 + 0.28 * sin(u * 8.0 + cs * 7.0 + t * 0.05));
  vec3 w = vec3(c.x, g.y + hem + v * hgtKm * uExaggeration, c.y);
  // edge-on folds glow brighter (more light along the line of sight), like a real curtain
  vec3 V = normalize(uCameraPos - w);
  vec3 sheetN = normalize(vec3(-tng.y, 0.0, tng.x));
  float fold = clamp(0.5 / max(abs(dot(sheetN, V)), 0.3), 0.8, 1.5);
  vUV = vec2(u, v);
  vX = u * 600.0 + ci * 137.0;
  vKpp = kpp;
  vI = I * fold;
  vSeed = cs;
  gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0);
}
`;

const FRAG = LUME_GLSL + TEIA_FOCUS_GLSL + /* glsl */ `
varying vec2 vUV;
varying float vX;
varying float vKpp;
varying float vI;
flat varying float vSeed;

float h1(float n) { return fract(sin(n * 12.9898 + 4.1414) * 43758.5453); }
float vnoise(float x) {
  float i = floor(x);
  float f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  return mix(h1(i), h1(i + 1.0), f);
}

void main() {
  float u = vUV.x;
  float v = vUV.y;
  float x = vX;
  float t = uAnimTime;
  float sd = vSeed * 61.0;
  // rays: noise across the sheet, stretched vertically, drifting slowly sideways (fixed km spacing);
  // the finest octave fades out once it would shimmer below a few pixels
  float nBig = vnoise(x / 26.0 + t * 0.05 + sd);
  float nMid = vnoise(x / 9.0 - t * 0.11 + sd * 1.7);
  float nFine = vnoise(x / 3.2 + t * 0.21 + sd * 2.3);
  float fineW = smoothstep(2.0, 5.0, 3.2 / max(vKpp, 1e-4));
  float midW = smoothstep(1.5, 4.0, 9.0 / max(vKpp, 1e-4));
  float rays = 0.25 + 0.75 * nBig;
  rays *= mix(1.0, 0.25 + 1.2 * nMid, midW);
  rays *= mix(1.0, 0.45 + 1.0 * nFine, fineW * 0.8);
  rays = pow(clamp(rays, 0.0, 1.8), 2.2);
  // ragged ray-tipped crown: each ray reaches its own height, and nothing reaches the sheet top
  float top = 0.45 + 0.5 * vnoise(x / 6.0 + sd * 3.0 + t * 0.06) * (0.5 + 0.5 * nMid);
  float crown = 1.0 - smoothstep(top * 0.5, top, v);
  // vertical profile: zero at the hem, bright lower edge, glow thinning upward to nothing
  float base = smoothstep(0.0, 0.08, v);
  float prof = base * (0.25 + 0.75 * exp(-max(v - 0.06, 0.0) * 5.0)) * crown;
  // ends fade to zero; patchy brightness along the arc
  float ends = smoothstep(0.0, 0.22, u) * (1.0 - smoothstep(0.78, 1.0, u));
  float patchy = 0.25 + 0.75 * vnoise(x / 70.0 + t * 0.03 + sd * 0.5);
  float flick = 0.88 + 0.12 * sin(t * 0.8 + x * 0.05 + sd);
  vec3 hemC = vec3(0.75, 1.0, 0.12);   // green-gold hem
  vec3 bodyC = vec3(0.10, 1.0, 0.26);  // aurora green
  vec3 crownC = vec3(0.50, 0.16, 1.0); // violet hint at the top
  vec3 col = mix(hemC, bodyC, smoothstep(0.04, 0.3, v));
  col = mix(col, crownC, smoothstep(0.45, 0.85, v) * 0.45);
  float k = prof * ends * patchy * rays * flick * vI * 0.5;
  if (k <= 0.0005) discard;
  gl_FragColor = vec4(col * k * (1.0 - 0.75 * uTeiaFocus), 0.0);
  ${LUME_TAIL}
}
`;

export class VeuAurora {
  readonly mesh: THREE.Mesh;
  private geo: THREE.InstancedBufferGeometry;
  private mat: THREE.ShaderMaterial;

  constructor(nascentes: Nascente[], uniforms: Record<string, THREE.IUniform>) {
    const sites = nascentes.filter((n) => n.type === "veu");
    const n = sites.length * CURTAINS * SEGS;
    const site = new Float32Array(n * 4);
    const cur = new Float32Array(n * 2);
    let i = 0;
    for (const s of sites) {
      const p = project(s.lon, s.lat);
      const ss = siteSeed(s.id);
      for (let c = 0; c < CURTAINS; c++) {
        for (let k = 0; k < SEGS; k++, i++) {
          site.set([p.x, p.z, s.power, ss], i * 4);
          cur.set([c, k], i * 2);
        }
      }
    }
    const g = new THREE.InstancedBufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, -1, 1, 0, 1, 1, 0], 3));
    g.setIndex([0, 1, 2, 2, 1, 3]);
    g.setAttribute("iSite", new THREE.InstancedBufferAttribute(site, 4));
    g.setAttribute("iCur", new THREE.InstancedBufferAttribute(cur, 2));
    g.instanceCount = n;
    this.geo = g;
    this.mat = new THREE.ShaderMaterial({
      uniforms: { ...uniforms, uTeiaFocus },
      vertexShader: VERT,
      fragmentShader: FRAG,
      transparent: true,
      depthWrite: false,
      depthTest: true,
      blending: THREE.CustomBlending,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneFactor,
      blendSrcAlpha: THREE.ZeroFactor,
      blendDstAlpha: THREE.OneFactor,
      side: THREE.DoubleSide,
    });
    this.mesh = new THREE.Mesh(g, this.mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = RENDER_ORDER.monuments + 1;
    this.mesh.name = "lume.veu.aurora";
    this.mesh.visible = n > 0;
  }

  dispose(): void {
    this.geo.dispose();
    this.mat.dispose();
  }
}
