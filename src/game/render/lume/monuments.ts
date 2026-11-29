/**
 * Nascente monuments: one instanced mesh per type (6 draw calls, one shared program).
 * FIXED WORLD SIZE (GDD §3/§9 rule 1): every type maps a model unit to fixed km (lumeTypeKm), draped
 * per vertex on GLSL groundY, height × the relief's exaggeration — never scaled by zoom. At the Atlas
 * they are specks under their screen-space medallion (fx.ts); up close they show their painted detail.
 * Faceted, stylized lighting + emissive Lume parts (>1 for bloom).
 */
import * as THREE from "three";
import type { NascenteType } from "../../core/types";
import { RENDER_ORDER, project } from "../core/contract";
import type { WorldAssets } from "../core/contract";
import { buildAgulha, buildCicatriz, buildEncontro, buildFenda, buildFornalha, buildVeu } from "./geometry";
import { LUME_GLSL, LUME_TAIL } from "./glsl";

export const TYPE_INDEX: Record<NascenteType, number> = {
  fornalha: 0,
  encontro: 1,
  agulha: 2,
  fenda: 3,
  veu: 4,
  cicatriz: 5,
};

const VERT = LUME_GLSL + /* glsl */ `
attribute vec4 iSite;   // x, z, power, seed
attribute float iIdx;   // index in nascentes.json (live state from the sim)
attribute float aPart;
attribute vec2 aUv;
uniform float uType;
varying vec3 vWorld;
varying vec3 vLocal;
varying vec2 vUv;
flat varying float vPart;
flat varying vec4 vSite;
flat varying vec3 vLive;
varying vec2 vLL;

void main() {
  vLive = nascenteLive(iIdx);
  int type = int(uType + 0.5);
  vec3 p = position;
  float t = uAnimTime;
  float seed = iSite.w;
  if (type == 1 && aPart != 3.0) {
    // Encontro: the lotus breathes and turns slowly
    float br = 1.0 + 0.05 * sin(t * 1.1 + seed * 6.28);
    p.xz *= br;
    p.y *= 1.0 + 0.08 * sin(t * 1.1 + seed * 6.28 + 0.6);
    p.xz = lumeRot(t * 0.12) * p.xz;
  }
  if (type == 5 && aPart == 6.0) {
    // Cicatriz: the Forasteiro shards hover and turn above the pool
    p.xz = lumeRot(t * 0.35) * p.xz;
    p.y += 0.14 + 0.06 * sin(t * 1.3 + seed * 9.0);
  }
  p.xz = lumeRot(seed * 6.2831853) * p.xz;
  // FIXED world size (km per unit by type), draped on the ground, height × the relief's exaggeration
  vec3 w = lumeFixedPos(iSite.xy, p, type);
  vWorld = w;
  vLocal = position;
  vUv = aUv;
  vPart = aPart;
  vSite = iSite;
  vLL = xzToLonLat(w.xz);
  gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0);
}
`;

const FRAG = LUME_GLSL + /* glsl */ `
uniform float uType;
varying vec3 vWorld;
varying vec3 vLocal;
varying vec2 vUv;
flat varying float vPart;
flat varying vec4 vSite;
flat varying vec3 vLive;
varying vec2 vLL;

vec3 C(float r, float g, float b) { return srgb2lin(vec3(r, g, b) / 255.0); }

// Fornalha ridge pattern around the cone (mirror of fornalhaRidge() in geometry.ts).
float fRidgePhase(float a) { return 9.0 * a + 0.8 * sin(3.0 * a + 1.3); }
float fHash(float n) { return fract(sin(n * 91.345 + 7.13) * 43758.5453); }

// Lava rivulets in the gullies between ridges: rim → part way down, pulses flowing downhill.
float fornalhaLava(float a, float y, float seed, float t, out float flow) {
  float ph = fRidgePhase(a) + 1.5707963;           // gullies (ridge = −1) at multiples of 2π
  float wig = 0.55 * sin(y * 23.0 + floor(ph / 6.2831853 + 0.5) * 2.1) + 0.25 * sin(y * 57.0 + seed * 9.0);
  float q = ph + wig;
  float k = floor(q / 6.2831853 + 0.5);
  float d = abs(q - k * 6.2831853);                 // phase distance from the gully centre
  float kk = mod(k, 9.0) + seed * 17.0;
  float on = step(0.3, fHash(kk));
  float yEnd = 0.02 + 0.34 * fHash(kk + 3.7);
  float w = mix(0.16, 0.42, smoothstep(0.62, yEnd, y)); // wider as it spreads downhill
  float m = on * (1.0 - smoothstep(w * 0.45, w, d)) * smoothstep(yEnd, yEnd + 0.06, y) * (1.0 - smoothstep(0.66, 0.7, y));
  flow = m * (0.5 + 0.5 * sin(y * 34.0 + t * 2.4 + kk * 1.7));
  return m;
}

// The whole painted Fornalha: rock strata, ridges, crater wall, lava lake, lava rivulets.
void fornalha(vec3 L, float seed, float t, float pulse, float lam, vec3 amb, vec3 lightC, float rim, bool parasite, bool pool,
              inout vec3 col, inout vec3 emit) {
  float a = atan(L.z, L.x);
  float r = length(L.xz);
  float y = L.y;
  float detail = fixedSizeDetail(0.5, vWorld);
  // painted strata: basalt plum / ash ochre bands, waving around the cone
  // (up close at the 50 km floor the cone fills the screen: the strata are broken up by smooth noise
  // so bands × ridges never read as a plaid grid, and the speckle is smooth, not blocky)
  vec2 sq = vec2(a * 9.5492966, y * 30.0);                  // a / (2π) * 60 around, y up the cone
  float nA = tkValueNoise(sq * vec2(0.5, 0.35), 1 << 20, 811);
  float nB = tkValueNoise(sq * 2.0, 1 << 20, 813);
  float band = sin(y * 46.0 + 0.9 * sin(a * 5.0 + seed * 6.0) + 0.4 * sin(a * 13.0) + (nA - 0.5) * 3.0);
  band *= smoothstep(0.2, 0.7, nA + 0.25);
  float ridge = sin(fRidgePhase(a));
  vec3 basalt = C(86., 58., 74.);
  vec3 ash = C(160., 112., 82.);
  vec3 rock = mix(basalt, ash, smoothstep(0.2, 0.8, band) * 0.45 * detail + 0.12);
  rock = mix(rock, C(196., 150., 112.), smoothstep(0.55, 0.95, ridge) * 0.28);  // sunlit ridge crests
  rock = mix(rock, C(54., 36., 54.), smoothstep(-0.6, -0.95, ridge) * 0.32);   // shadowed gullies
  rock = mix(rock, C(104., 116., 74.), 1.0 - smoothstep(0.0, 0.12, y));        // vegetated foot
  rock *= 0.92 + 0.16 * nB * detail;
  col = rock * (amb + lightC * lam) + rock * rim * 0.3;
  if (parasite) {
    float top = smoothstep(0.55, 0.75, vUv.y - 2.0);     // ring fraction up the spatter cone
    col = mix(col, C(40., 20., 24.), top * 0.6);
    emit += LUME_EMBER * top * 0.9 * (0.7 + 0.5 * pulse);
    return;
  }
  // inner crater wall lit by the lake below
  float inner = step(r, 0.205) * smoothstep(0.55, 0.62, y);
  float wallGlow = inner * (1.0 - smoothstep(0.575, 0.7, y));
  emit += mix(LUME_GOLD_HOT * 2.2, LUME_EMBER * 1.2, smoothstep(0.58, 0.69, y)) * wallGlow * (0.8 + 0.4 * pulse);
  // warm crater light on the outer upper slope
  col += LUME_EMBER * smoothstep(0.45, 0.7, y) * (1.0 - inner) * 0.12 * (0.7 + 0.6 * pulse);
  // lava rivulets
  float flow;
  float lava = fornalhaLava(a, y, seed, t, flow) * (1.0 - inner);
  float core = lava;
  col = mix(col, C(34., 14., 16.), lava * 0.9);
  emit += mix(LUME_EMBER * 0.9, LUME_GOLD * 1.5 + LUME_GOLD_HOT * 0.5, flow) * core * (0.7 + 0.4 * pulse);
  if (pool) {
    // lava lake: dark drifting crust with gold cracks
    vec2 q = L.xz * 34.0;
    float c1 = sin(q.x * 1.3 + t * 0.6 + sin(q.y * 0.9 - t * 0.4)) * sin(q.y * 1.1 - t * 0.5 + seed * 6.0);
    float c2 = sin((q.x + q.y) * 0.8 + t * 0.8) * 0.5;
    float crack = 1.0 - smoothstep(0.0, 0.3, abs(c1 + c2));
    float centre = 1.0 - smoothstep(0.0, 0.14, r);
    col = C(30., 14., 16.);
    emit = mix(LUME_EMBER * 1.4, LUME_GOLD_HOT * 3.6, max(crack, centre * 0.6)) * (0.85 + 0.45 * pulse);
  }
}

void main() {
  vec3 V = normalize(uCameraPos - vWorld);
  vec3 N = normalize(cross(dFdx(vWorld), dFdy(vWorld)));
  if (dot(N, V) < 0.0) N = -N;
  float power = vSite.z;
  float seed = vSite.w;
  float t = uAnimTime;
  float pulse = lumePulse(power, seed);
  float night = lumeNightBoost(vLL);
  float day = daylightAt(vLL);
  vec3 sun = sunDirAt(vLL);
  vec3 Ls = normalize(vec3(sun.x, max(sun.y, 0.08), sun.z));
  float lk = 0.5 + 0.5 * dot(N, normalize(uKeyLightDir));
  float hemi = 0.5 + 0.5 * N.y;
  float ls = max(dot(N, Ls), 0.0);
  float lam = 0.5 * lk + 0.3 * hemi + 0.45 * ls * day;
  lam = mix(lam, floor(lam * 4.0 + 0.5) / 4.0, 0.3);        // soft painted bands
  float ao = mix(0.5, 1.0, smoothstep(-0.35, 0.3, vLocal.y));
  vec3 lightC = mix(C(80., 92., 170.), C(255., 240., 214.), day);
  vec3 amb = mix(C(40., 38., 82.), C(70., 78., 118.), day);
  float rim = pow(1.0 - max(dot(N, V), 0.0), 3.0);
  int part = int(vPart + 0.5);
  int type = int(uType + 0.5);
  vec3 col = vec3(0.0);
  vec3 emit = vec3(0.0);

  if (type == 0) {
    bool parasite = vUv.y > 1.5;
    bool pool = !parasite && length(vLocal.xz) < 0.135 && vLocal.y > 0.55;
    if (parasite && part == 1) {
      emit += mix(LUME_EMBER * 1.6, LUME_GOLD_HOT * 3.0, 0.5 + 0.5 * sin(t * 2.0 + seed * 5.0)) * (0.8 + 0.4 * pulse);
    } else {
      fornalha(vLocal, seed, t, pulse, lam, amb, lightC, rim, parasite, pool, col, emit);
    }
  } else if (part == 0) {
    vec3 base = type == 2 ? C(150., 152., 182.) : type == 3 ? C(204., 108., 70.) : C(112., 94., 146.);
    // painted strata / speckle
    float n = tkValueNoise(vLocal.xz * 14.0 + vec2(vLocal.y * 9.0, 0.0), 1 << 20, 817);   // smooth, not blocky up close
    base *= 0.9 + 0.2 * n;
    col = base * (amb + lightC * lam) * ao + base * rim * 0.35;
    if (type == 3) {
      // gold seams on the faces looking into the rift
      float inner = smoothstep(0.2, 0.0, abs(vLocal.z)) ;
      float seam = smoothstep(0.85, 1.0, sin(vUv.y * 18.0 + vUv.x * 30.0) * 0.5 + 0.5) * vUv.y;
      emit += LUME_GOLD * (inner * 0.9 + seam * 0.5) * (0.6 + 0.6 * pulse);
    } else if (type == 2) {
      float vein = smoothstep(0.92, 1.0, sin(vUv.x * 40.0 + vUv.y * 12.0));
      emit += LUME_GOLD * vein * 0.6;
    } else if (type == 5) {
      col += LUME_VIOLET * smoothstep(0.6, 1.0, vUv.y) * 0.25 * night;
      col += LUME_SILVER * rim * 0.15;
    }
  } else if (part == 1) {
    // molten Lume: crater pool, lotus heart, rift floor, altar flame
    float churn = 0.5 + 0.5 * sin(vLocal.x * 23.0 + t * 2.3) * sin(vLocal.z * 19.0 - t * 1.9);
    vec3 hot = type == 0 ? mix(LUME_EMBER * 1.8, LUME_GOLD_HOT * 3.2, churn) : type == 4 ? mix(LUME_AURORA, LUME_GOLD_HOT, churn) * 2.2 : mix(LUME_GOLD * 2.0, LUME_GOLD_HOT * 3.4, churn);
    emit += hot * (0.8 + 0.45 * pulse);
  } else if (part == 2) {
    // pearly petals with gold-lit tips (light seems to come from within)
    vec3 pearl = mix(C(255., 236., 206.), C(255., 214., 140.), vUv.x * 0.0 + vUv.y);
    col = pearl * (amb + lightC * (0.55 + 0.45 * lam));
    float edge = smoothstep(0.75, 1.0, abs(vUv.x - 0.5) * 2.0);
    emit += LUME_GOLD_HOT * (smoothstep(0.35, 1.0, vUv.y) * 0.9 + edge * 0.5) * (0.6 + 0.6 * pulse);
    emit += LUME_GOLD * rim * 0.8;
  } else if (part == 3) {
    col = lumeGoldLeaf(N, V, vLL, 0.3, seed) * (0.45 + 0.75 * lam) ;
    emit += LUME_GOLD * 0.25 * (0.5 + 0.5 * pulse) * night;
  } else if (part == 4) {
    // Agulha crystal: pale gold-cyan glass, light climbing to the tip
    vec3 glass = mix(C(96., 180., 236.), C(255., 214., 120.), vUv.y * vUv.y);
    float fres = pow(1.0 - max(dot(N, V), 0.0), 2.0);
    col = glass * (amb * 0.6 + lightC * lam * 0.7);
    vec3 L = lumeLightDir(vLL);
    float spec = pow(max(dot(N, normalize(L + V)), 0.0), 60.0);
    float climb = 0.5 + 0.5 * sin(vUv.y * 9.0 - t * 2.4 + seed * 6.0);
    emit += mix(C(90., 190., 255.), LUME_GOLD, vUv.y) * (0.12 + 0.9 * vUv.y * vUv.y) * (0.5 + 0.7 * climb) * (0.7 + 0.5 * pulse);
    emit += vec3(1.0, 0.95, 0.85) * spec * 1.6 + C(120., 210., 255.) * fres * 0.5;
  } else if (part == 5) {
    // Forasteiro pool: silver-violet light swirling
    float r = length(vLocal.xz);
    float a = atan(vLocal.z, vLocal.x);
    float sw = 0.5 + 0.5 * sin(a * 3.0 + r * 14.0 - t * 1.6);
    emit += mix(LUME_VIOLET * 1.8, LUME_SILVER * 2.6, sw * (1.0 - r)) * (0.75 + 0.5 * pulse);
  } else if (part == 6) {
    vec3 glass = mix(C(150., 110., 255.), C(235., 235., 255.), vUv.y);
    float fres = pow(1.0 - max(dot(N, V), 0.0), 2.0);
    vec3 L = lumeLightDir(vLL);
    float spec = pow(max(dot(N, normalize(L + V)), 0.0), 50.0);
    col = glass * (amb + lightC * lam) * 0.6;
    emit += LUME_VIOLET * (0.6 + 0.8 * vUv.y) * (0.6 + 0.5 * pulse) + LUME_SILVER * (spec * 2.0 + fres * 0.8);
  } else {
    // Véu standing stones: mossy grey with a cold green rim (aurora light)
    vec3 base = mix(C(120., 128., 124.), C(92., 120., 96.), lumeHash2(floor(vLocal.xz * 9.0)));
    col = base * (amb + lightC * lam);
    col += LUME_AURORA * rim * 0.35 * night;
  }
  // M1: a Nascente drained by extraction dims (embers only when dark), and gutters while it is dying.
  float gutter = vLive.z > 0.5 ? 0.6 + 0.4 * sin(uAnimTime * 6.0 + vSite.w * 40.0) * sin(uAnimTime * 2.3 + vSite.w * 9.0) : 1.0;
  emit *= mix(0.05, 1.0, smoothstep(0.0, 0.85, vLive.x)) * gutter;
  vec3 outC = col + emit * (type == 0 ? night : mix(1.9, 0.8, day));
  gl_FragColor = vec4(outC, 1.0);
  ${LUME_TAIL}
}
`;

const BUILDERS: Record<NascenteType, () => THREE.BufferGeometry> = {
  fornalha: buildFornalha,
  encontro: buildEncontro,
  agulha: buildAgulha,
  fenda: buildFenda,
  veu: buildVeu,
  cicatriz: buildCicatriz,
};

/** Per-site instance data shared by monuments, sigils and particles. */
export function siteSeed(id: number): number {
  const s = Math.sin(id * 78.233 + 12.9898) * 43758.5453;
  return s - Math.floor(s);
}

export class Monuments {
  readonly mesh = new THREE.Group();
  private geos: THREE.BufferGeometry[] = [];
  private mats: THREE.ShaderMaterial[] = [];
  triangles = 0;

  constructor(world: WorldAssets, uniforms: Record<string, THREE.IUniform>) {
    this.mesh.name = "lume.monuments";
    (Object.keys(BUILDERS) as NascenteType[]).forEach((type) => {
      const sites = world.nascentes.filter((n) => n.type === type);
      if (!sites.length) return;
      const src = BUILDERS[type]();
      const g = new THREE.InstancedBufferGeometry();
      g.index = src.index;
      for (const k of ["position", "aPart", "aUv"]) g.setAttribute(k, src.getAttribute(k));
      const inst = new Float32Array(sites.length * 4);
      const idx = new Float32Array(sites.length);
      sites.forEach((s, i) => {
        const p = project(s.lon, s.lat);
        inst.set([p.x, p.z, s.power, siteSeed(s.id)], i * 4);
        idx[i] = world.nascentes.indexOf(s);
      });
      g.setAttribute("iSite", new THREE.InstancedBufferAttribute(inst, 4));
      g.setAttribute("iIdx", new THREE.InstancedBufferAttribute(idx, 1));
      g.instanceCount = sites.length;
      const mat = new THREE.ShaderMaterial({
        uniforms: { ...uniforms, uType: { value: TYPE_INDEX[type] } },
        vertexShader: VERT,
        fragmentShader: FRAG,
        side: THREE.DoubleSide,
      });
      const mesh = new THREE.Mesh(g, mat);
      mesh.frustumCulled = false;
      mesh.renderOrder = RENDER_ORDER.monuments;
      mesh.name = `lume.monument.${type}`;
      this.mesh.add(mesh);
      this.geos.push(g, src);
      this.mats.push(mat);
      this.triangles += ((src.index?.count ?? 0) / 3) * sites.length;
    });
  }

  dispose(): void {
    for (const g of this.geos) g.dispose();
    for (const m of this.mats) m.dispose();
  }
}
