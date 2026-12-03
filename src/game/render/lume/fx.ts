/**
 * Lume particles and sprites, fully stateless (position = f(uAnimTime, seed)), so they freeze on pause:
 * embers + smoke (Fornalha), rising motes (Encontro, Agulha, Véu, Cicatriz), the Agulha sky beam, halo and glints,
 * Fenda runes, Cicatriz shards and rift sparks. One instanced quad draw call (premultiplied blending:
 * additive light with alpha 0, smoke with real alpha).
 * Everything is in FIXED km around the monument (lumeTypeKm), never zoom-scaled; sub-pixel sprites keep a
 * minimum on-screen size with their energy spread. Particles appear once the monument reads (~10–28 px).
 * Also the Atlas medallions (one more draw call, no depth test): screen-space UI that fades out as the real
 * fixed-size monument grows on screen.
 */
import * as THREE from "three";
import type { Nascente } from "../../core/types";
import { RENDER_ORDER, project } from "../core/contract";
import { TEIA_FOCUS_GLSL, uTeiaFocus } from "../core/teiaFocus";
import { LUME_GLSL, LUME_TAIL } from "./glsl";
import { TYPE_INDEX, siteSeed } from "./monuments";

const K = { ember: 0, smoke: 1, mote: 2, beam: 3, rune: 4, shard: 5, halo: 7, glint: 8 } as const;

/** Particles per site per type: [kind, count]. */
const RECIPE: Record<number, [number, number][]> = {
  0: [
    [K.ember, 26],
    [K.smoke, 22],
  ],
  1: [[K.mote, 16]],
  2: [
    [K.halo, 1],
    [K.beam, 1],
    [K.mote, 14],
    [K.glint, 9],
  ],
  3: [
    [K.rune, 6],
    [K.ember, 10],
  ],
  4: [[K.mote, 14]],
  5: [
    [K.shard, 6],
    [K.mote, 10],
  ],
};

const FX_VERT = LUME_GLSL + /* glsl */ `
attribute vec4 iSite;   // x, z, power, siteSeed
attribute vec4 iFx;     // kind, seed, type, index
attribute float iNasc;  // index in nascentes.json (live state from the sim)
varying vec2 vQ;
varying vec4 vCol;      // premultiplied: rgb light, a coverage
flat varying float vKind;
flat varying float vSeed;
varying float vPh;
varying vec3 vAux;      // smoke: screen-space light dir (x, y), daylight

void main() {
  vec3 base = lumeBase(iSite.xy);
  int kind = int(iFx.x + 0.5);
  int type = int(iFx.z + 0.5);
  float kpp = kmPerPixelAt(base);
  // fixed world size: km per model unit for this monument type (never scaled by zoom)
  vec2 K = lumeTypeKm(type);
  float S = K.x;
  float fxFade = lumeFxFadePx(lumeMonScreenPx(base, type));
  // the Agulha is a slim spire: its light (halo, beam, glints, sparks) reads by a fixed ~48 km aura,
  // so the landmark is present from regional zoom on without the spire itself ever growing
  if (type == 2) fxFade = max(fxFade, smoothstep(14.0, 50.0, fixedSizeScreenPx(48.0, base)));
  if (fxFade <= 0.001) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  float t = uAnimTime;
  float sd = iFx.y;
  float power = iSite.z;
  float pulse = lumePulse(power, iSite.w);
  vec2 ll = xzToLonLat(base.xz);
  float night = lumeNightBoost(ll);
  float day = daylightAt(ll);
  float dayDim = mix(1.0, 0.35, day);            // additive Lume sparks: restrained by day, full at night
  vAux = vec3(0.0, 1.0, day);
  vec3 wind = vec3(uWind.x, 0.0, uWind.y) * (0.3 + uWind.z);
  float rot = iSite.w * 6.2831853;

  vec3 lp = vec3(0.0);      // model units (horizontal × K.x km, vertical × K.y km × exaggeration)
  float sizeKm = 0.3;
  vec4 col = vec4(0.0);
  float ph = 0.0;

  if (kind == 0) {
    // embers / rift sparks
    float L = 1.4 + 1.3 * fract(sd * 7.7);
    ph = fract(t / L + sd * 13.7);
    float a = sd * 91.0;
    vec3 o = type == 0 ? vec3(0.0, 0.6, 0.0) : vec3((fract(sd * 7.3) - 0.5) * 1.5, 0.03, 0.0);
    float r = (type == 0 ? 0.1 + 0.42 * fract(sd * 5.1) : 0.08);
    float up = type == 0 ? (1.1 * ph - 0.75 * ph * ph) * (0.7 + 0.6 * fract(sd * 3.3)) : 0.9 * ph;
    lp = o + vec3(cos(a) * r * ph, up, sin(a) * r * ph);
    lp.xz = lumeRot(rot) * lp.xz;
    lp += wind * ph * ph * 0.25;
    float fade = smoothstep(0.0, 0.06, ph) * (1.0 - smoothstep(0.6, 1.0, ph));
    sizeKm = mix(0.55, 0.22, ph) * (type == 0 ? 1.0 : 0.7);
    vec3 c = mix(LUME_GOLD_HOT * 3.0, LUME_EMBER * 1.6, smoothstep(0.1, 0.8, ph));
    col = vec4(c * fade * (0.7 + 0.5 * pulse) * night * dayDim, 0.0);
  } else if (kind == 1) {
    // painted ash-and-steam plume from the crater: lit by the lava from below, drifting downwind.
    // Smaller and lower by day (a quiet steaming summit), taller and glowing at night.
    float L = 8.0 + 3.0 * fract(sd * 3.7);
    ph = fract(t / L + sd * 5.3);
    float big = mix(1.0, 0.62, day);
    lp = vec3(0.0, 0.64, 0.0);
    lp.y += (1.15 * ph - 0.3 * ph * ph) * big;
    float sway = 0.07 + 0.05 * fract(sd * 2.9);
    lp.x += sin(t * 0.35 + sd * 20.0) * sway * ph + (fract(sd * 6.1) - 0.5) * 0.12 * ph;
    lp.z += cos(t * 0.27 + sd * 11.0) * sway * ph + (fract(sd * 4.3) - 0.5) * 0.12 * ph;
    lp += wind * (0.3 * ph + 1.25 * ph * ph) * mix(1.0, 0.8, day);
    sizeKm = (0.08 + 0.34 * sqrt(ph)) * S * big;
    float fade = smoothstep(0.0, 0.1, ph) * (1.0 - smoothstep(0.45, 1.0, ph));
    float a = mix(0.62, 0.8, day) * fade;
    // ember underlight strength (young puffs right above the lava) in r, age in g
    float glow = (1.0 - smoothstep(0.0, 0.4, ph)) * (0.7 + 0.5 * pulse) * mix(2.2, 0.12, day);
    col = vec4(glow, ph, 0.0, a);
    // light direction in screen space (sun by day, a cool high moon by night)
    vec3 Ld = lumeLightDir(ll);
    vec3 rgt = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
    vec3 upw = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
    vAux = vec3(dot(Ld, rgt), dot(Ld, upw), day);
  } else if (kind == 2) {
    float L, r, ang;
    if (type == 1) {        // Encontro: motes spiralling up out of the lotus
      L = 4.5; ph = fract(t / L + sd * 9.1);
      ang = sd * 6.2831853 + ph * 5.0;
      r = mix(0.95, 0.1, ph);
      lp = vec3(cos(ang) * r, 0.1 + 1.5 * ph, sin(ang) * r);
      col.rgb = mix(LUME_GOLD_HOT * 2.2, vec3(1.6, 1.5, 1.2), ph);
    } else if (type == 2) { // Agulha: sparks climbing the beam
      L = 3.0; ph = fract(t / L + sd * 9.1);
      ang = sd * 6.2831853 + ph * 4.0;
      r = 0.06 + 0.12 * fract(sd * 3.0);
      lp = vec3(cos(ang) * r, 0.4 + 4.8 * ph, sin(ang) * r);
      col.rgb = mix(LUME_GOLD_HOT * 2.4, vec3(1.3, 1.6, 2.0), ph);
    } else if (type == 4) { // Véu: green-gold sparkles drifting up under the curtains
      L = 6.0; ph = fract(t / L + sd * 9.1);
      lp = vec3((fract(sd * 7.7) - 0.5) * 2.6, 0.2 + 1.4 * ph, (fract(sd * 3.1) - 0.5) * 1.2);
      col.rgb = mix(LUME_AURORA * 2.0, LUME_GOLD_HOT * 1.6, fract(sd * 4.3)) * (0.4 + 0.8 * lumeWinter(ll.y));
    } else {                // Cicatriz: silver-violet motes orbiting the crater
      L = 5.0; ph = fract(t / L + sd * 9.1);
      ang = sd * 6.2831853 + t * 0.6;
      r = 0.5 + 0.4 * fract(sd * 5.0);
      lp = vec3(cos(ang) * r, 0.1 + 1.1 * ph, sin(ang) * r);
      col.rgb = mix(LUME_VIOLET * 2.4, LUME_SILVER * 2.2, fract(sd * 2.7));
    }
    lp.xz = lumeRot(rot) * lp.xz;
    float fade = smoothstep(0.0, 0.15, ph) * (1.0 - smoothstep(0.7, 1.0, ph));
    sizeKm = (0.05 + 0.04 * fract(sd * 6.1)) * S;
    col.rgb *= fade * (0.7 + 0.5 * pulse) * night * dayDim;
    col.a = 0.0;
  } else if (kind == 3) {
    // Agulha beam to the sky: a camera-facing column (handled below)
    lp = vec3(0.0, 2.1, 0.0);
    sizeKm = 2.2;   // fixed km half-width of the glow around a hair-thin core
    float flick = 0.85 + 0.15 * sin(t * 7.0 + sd * 30.0);
    col = vec4(LUME_GOLD_HOT * (0.9 + 0.6 * pulse) * flick * night, 0.0);
  } else if (kind == 4) {
    // Fenda runes floating above the rift, fading in and out
    float k = iFx.w;
    ph = fract(t / 9.0 + sd * 3.7);
    lp = vec3((k / 5.0 - 0.5) * 1.5, 0.42 + 0.1 * sin(t * 1.1 + sd * 9.0) + 0.12 * fract(sd * 7.0), 0.0);
    lp.xz = lumeRot(rot) * lp.xz;
    sizeKm = 0.11 * S;
    float fade = smoothstep(0.0, 0.18, ph) * (1.0 - smoothstep(0.7, 1.0, ph));
    col = vec4((LUME_GOLD * 1.5 + LUME_GOLD_HOT * 0.7) * fade * (0.7 + 0.5 * pulse) * night * dayDim, 0.0);
  } else if (kind == 7) {
    // Agulha halo: a soft fixed-size (≈ 26 km) aura of gold-cyan light around the upper spire
    lp = vec3(0.0, 1.55, 0.0);
    sizeKm = 13.0;
    // by day mostly a warm gold veil (alpha) so it reads over sunlit snow; by night mostly light
    col = vec4((LUME_GOLD * 1.1 + LUME_GOLD_HOT * 0.25 + vec3(0.05, 0.12, 0.25) * (1.0 - day)) * (0.75 + 0.35 * pulse) * mix(1.0, 0.4, day) * night, 0.0);
  } else if (kind == 8) {
    // Agulha glints: gold star twinkles catching the light on the spire and its satellite crystals
    float k = iFx.w;
    float ang = sd * 6.2831853;
    float r = k < 3.0 ? 0.04 : 0.12 + 0.32 * fract(sd * 5.3);
    float y = k < 3.0 ? 1.1 + 0.4 * k : 0.25 + 0.7 * fract(sd * 3.9);
    lp = vec3(cos(ang) * r, y, sin(ang) * r);
    lp.xz = lumeRot(rot) * lp.xz;
    float rate = 0.6 + 0.9 * fract(sd * 7.1);
    float tw = pow(max(sin(t * rate + sd * 40.0), 0.0), 5.0);
    ph = tw;
    sizeKm = 2.4 + 1.6 * fract(sd * 2.3);
    col = vec4(mix(LUME_GOLD_HOT, LUME_GOLD, 0.45) * (0.1 + 1.5 * tw) * mix(1.6, 0.9, day), 0.0);
  } else {
    // Cicatriz shards orbiting
    float ang = sd * 6.2831853 + t * 0.4;
    lp = vec3(cos(ang) * 1.0, 0.38 + 0.12 * sin(t * 1.1 + sd * 8.0), sin(ang) * 1.0);
    sizeKm = 0.12 * S;
    col = vec4(mix(LUME_VIOLET, LUME_SILVER, 0.4) * 1.6 * (0.7 + 0.5 * pulse) * night, 0.0);
    ph = fract(sd * 3.3 + t * 0.2);
  }
  // sub-pixel sprites keep a minimum on-screen size with their energy spread (never grow with zoom)
  float minKm = 1.3 * kpp;
  float drawKm = max(sizeKm, minKm);
  float spread = sizeKm / drawKm;
  if (kind == 1) col.a *= spread * spread;
  else if (kind != 3 && kind != 7) col *= spread * spread;
  if (kind == 1) col.a *= fxFade; else col *= fxFade;
  sizeKm = drawKm;

  vec3 center = base + vec3(lp.x * K.x, lp.y * K.y * uExaggeration, lp.z * K.x);
  vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
  vec3 upv = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
  vec3 w;
  if (kind == 3) {
    // cylindrical billboard around world up, from the spire tip into the sky
    vec3 toCam = normalize(uCameraPos - center);
    vec3 side = cross(vec3(0.0, 1.0, 0.0), toCam);
    side = length(side) < 1e-3 ? right : normalize(side);
    float h = 7.0 * K.y * uExaggeration;
    w = center + side * position.x * sizeKm + vec3(0.0, 1.0, 0.0) * (position.y * 0.5 + 0.5) * h;
    vQ = vec2(position.x, position.y * 0.5 + 0.5);
  } else {
    w = center + (right * position.x + upv * position.y) * sizeKm;
    vQ = position.xy;
  }
  // M1: sparks, motes and smoke thin out as the Nascente is drained, and stop when it is dark.
  col *= smoothstep(0.02, 0.6, nascenteLive(iNasc).x);
  vCol = col;
  vKind = float(kind);
  vSeed = sd;
  vPh = ph;
  gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0);
}
`;

const FX_FRAG = LUME_GLSL + TEIA_FOCUS_GLSL + /* glsl */ `
varying vec2 vQ;
varying vec4 vCol;
flat varying float vKind;
flat varying float vSeed;
varying float vPh;
varying vec3 vAux;

float segD(vec2 p, vec2 a, vec2 b) {
  vec2 pa = p - a, ba = b - a;
  float h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0);
  return length(pa - ba * h);
}
// Procedural rune: strokes on a 3x3 lattice picked by the seed bits, inside a ring.
float rune(vec2 p, float seed) {
  float d = 9.0;
  float bits = floor(seed * 4096.0);
  vec2 n[6];
  n[0] = vec2(-0.4, 0.55); n[1] = vec2(0.4, 0.55); n[2] = vec2(0.0, 0.0);
  n[3] = vec2(-0.4, -0.55); n[4] = vec2(0.4, -0.55); n[5] = vec2(0.0, 0.7);
  d = min(d, segD(p, vec2(0.0, -0.7), vec2(0.0, 0.7)));   // stem
  for (int i = 0; i < 6; i++) {
    float b = mod(floor(bits / exp2(float(i))), 2.0);
    if (b > 0.5) d = min(d, segD(p, n[i], n[(i + 2) % 6]));
  }
  return d;
}

void main() {
  int kind = int(vKind + 0.5);
  float r2 = dot(vQ, vQ);
  vec4 c = vCol;
  if (kind == 0 || kind == 2) {
    float m = exp(-r2 * 9.0) + 0.35 * exp(-r2 * 2.6);
    if (r2 > 1.0) discard;
    c *= m;
  } else if (kind == 1) {
    // painted puff: soft lobed silhouette, banded light from the sun side, lava glow from below
    float a = atan(vQ.y, vQ.x);
    float r = sqrt(r2);
    float d = r * (1.0 + 0.1 * sin(a * 5.0 + vSeed * 40.0) + 0.07 * sin(a * 8.0 - vSeed * 13.0));
    float m = 1.0 - smoothstep(0.35, 0.95, d);
    if (m <= 0.002) discard;
    float ph = vCol.g;
    float day = vAux.z;
    vec3 n = vec3(vQ, sqrt(max(1.0 - r2, 0.0)));
    vec3 Ld = normalize(vec3(vAux.xy, 0.75));
    float lam = clamp(dot(n, Ld) * 0.55 + 0.5, 0.0, 1.0);
    lam = mix(lam, floor(lam * 3.0 + 0.5) / 3.0, 0.35);           // soft painted bands
    vec3 lit = mix(hex2lin(104., 80., 70.), hex2lin(212., 188., 150.), day);   // cream by day, lava-warmed ash by night
    vec3 mid = mix(hex2lin(62., 45., 44.), hex2lin(166., 122., 86.), day);    // ochre
    vec3 shd = mix(hex2lin(28., 20., 24.), hex2lin(98., 68., 64.), day);      // warm umber shadow
    vec3 body = lam < 0.5 ? mix(shd, mid, lam * 2.0) : mix(mid, lit, lam * 2.0 - 1.0);
    // young puffs: darker, greyer ash; old puffs thin to pale steam
    body = mix(body * vec3(0.78, 0.72, 0.7), body, smoothstep(0.05, 0.45, ph));
    // lava underlight on the lower side of young puffs
    float under = smoothstep(0.35, -0.85, vQ.y) * (0.6 + 0.4 * (1.0 - r));
    vec3 emberC = mix(LUME_EMBER * 0.9, LUME_GOLD * 1.1, 0.35);
    float alpha = vCol.a * m;
    c = vec4(body * alpha + emberC * vCol.r * under * alpha * 1.3, alpha);
  } else if (kind == 3) {
    float x = vQ.x;
    float y = vQ.y;
    // hair-thin hot core inside a saturated gold glow (reads as gold even over bright snow)
    float core = exp(-x * x * 90.0) * 1.4;
    float glow = 0.4 * exp(-x * x * 9.0) + 0.14 * exp(-x * x * 2.5);
    float along = smoothstep(0.0, 0.04, y) * pow(1.0 - y, 1.6);
    float waves = 0.75 + 0.25 * sin(y * 26.0 - uAnimTime * 4.0 + vSeed * 9.0);
    float bI = c.g / 0.82;
    float dayB = vAux.z;
    c.rgb = (LUME_GOLD_HOT * core + LUME_GOLD * glow * mix(1.1, 0.3, dayB)) * bI * along * waves * 1.6;
    float a = clamp(glow * along * mix(0.2, 0.9, dayB), 0.0, 0.45);
    c.rgb += vec3(0.62, 0.3, 0.04) * a;
    c.a = a;
    c.rgb += vec3(0.8, 0.9, 1.0) * exp(-x * x * 60.0) * along * 0.8 * c.rgb.r;
  } else if (kind == 4) {
    float d = rune(vQ * 1.15, vSeed);
    float ring = abs(length(vQ) - 0.92);
    float m = (1.0 - smoothstep(0.05, 0.11, d)) + 0.5 * (1.0 - smoothstep(0.02, 0.06, ring));
    float glow = exp(-d * d * 30.0) * 0.4 + exp(-r2 * 1.5) * 0.15;
    c.rgb *= m + glow;
    if (r2 > 1.0) discard;
  } else if (kind == 7) {
    // halo: wide soft glow + brighter core + a faint four-point star (light, not a disc)
    float r = sqrt(r2);
    if (r > 1.0) discard;
    float glow = exp(-r2 * 5.0) * 0.55 + exp(-r2 * 30.0) * 0.35;
    vec2 q = abs(vQ);
    float star = exp(-q.x * 45.0) * exp(-q.y * 3.6) + exp(-q.y * 45.0) * exp(-q.x * 3.6);
    float m = (glow + star * 0.5) * (1.0 - smoothstep(0.7, 1.0, r));
    // part light, part gold veil (premultiplied alpha): reads as warm gold even over sunlit snow
    float dayV = vAux.z;
    c.rgb *= m * mix(0.45, 0.12, dayV);
    // gold veil (premultiplied alpha): warm amber over sunlit snow instead of a blown-out white bloom
    float a = clamp(m * mix(0.12, 0.62, dayV), 0.0, 0.5);
    c.rgb += vec3(0.78, 0.36, 0.03) * a;
    c.a = a;
  } else if (kind == 8) {
    // glint: sharp four-point twinkle
    vec2 q = abs(vQ);
    float tw = vPh;
    float arm = exp(-q.x * 26.0) * exp(-q.y * mix(7.0, 2.4, tw)) + exp(-q.y * 26.0) * exp(-q.x * mix(7.0, 2.4, tw));
    float core = exp(-r2 * 40.0);
    if (r2 > 1.0) discard;
    c.rgb *= arm * 0.9 + core * 0.8;
  } else {
    // shard: faceted diamond
    vec2 q = vQ;
    float dd = abs(q.x) * 1.8 + abs(q.y);
    float m = 1.0 - smoothstep(0.92, 1.0, dd);
    float facet = q.x < 0.0 ? 1.0 : 0.55;
    facet *= q.y > 0.0 ? 1.0 : 0.75;
    float glow = exp(-r2 * 3.0) * 0.5;
    c.rgb = c.rgb * (m * facet + glow) + LUME_SILVER * m * smoothstep(0.85, 0.0, abs(q.x) * 6.0) * 0.6 * step(0.0, q.y);
    if (r2 > 1.0 && m <= 0.0) discard;
  }
  gl_FragColor = c * (1.0 - 0.8 * uTeiaFocus);
  ${LUME_TAIL}
}
`;

const MARK_VERT = LUME_GLSL + /* glsl */ `
attribute vec4 iSite;   // x, z, power, seed
attribute float iType;
attribute float iIdx;   // index in nascentes.json (live state from the sim)
varying vec2 vQ;
flat varying float vType;
flat varying float vPower;
flat varying float vSeed;
flat varying vec3 vLive;
varying vec2 vLL;
varying float vFade;
void main() {
  vLive = nascenteLive(iIdx);
  vec3 base = lumeBase(iSite.xy);
  int type = int(iType + 0.5);
  // screen-space UI marker: constant px, fades out once the real fixed-size monument reads on screen
  float fade = lumeMarkerFadePx(lumeMonScreenPx(base, type));
  vFade = fade;
  if (fade <= 0.001) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  float kpp = kmPerPixelAt(base);
  float px = (15.0 + 9.0 * iSite.z) * mix(0.85, 1.0, lumeViewScale());
  float s = px * kpp * 0.5 * mix(0.6, 1.0, fade);
  vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
  vec3 upv = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
  float topY = lumeTypeKm(type).y * uExaggeration * (type == 2 ? 2.2 : 0.8);
  vec3 w = base + vec3(0.0, topY + kpp * 6.0, 0.0) + (right * position.x + upv * position.y) * s * 1.6;
  vQ = position.xy * 1.6;
  vType = iType;
  vPower = iSite.z;
  vSeed = iSite.w;
  vLL = xzToLonLat(base.xz);
  gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0);
}
`;

const MARK_FRAG = LUME_GLSL + TEIA_FOCUS_GLSL + /* glsl */ `
varying vec2 vQ;
flat varying float vType;
flat varying float vPower;
flat varying float vSeed;
flat varying vec3 vLive;
varying vec2 vLL;
varying float vFade;

float segD(vec2 p, vec2 a, vec2 b) {
  vec2 pa = p - a, ba = b - a;
  float h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0);
  return length(pa - ba * h);
}
// Glyph distance (glyph space ≈ radius 0.5) per Nascente type.
float glyph(vec2 p, int type) {
  if (type == 0) {        // Fornalha: volcano with a flame
    float d = min(segD(p, vec2(-0.42, -0.3), vec2(-0.1, 0.18)), segD(p, vec2(0.42, -0.3), vec2(0.1, 0.18)));
    d = min(d, segD(p, vec2(-0.1, 0.18), vec2(0.1, 0.18)));
    d = min(d, length(p - vec2(0.0, 0.38)) - 0.07);
    return d;
  } else if (type == 1) { // Encontro: three-petal lotus
    float d = 9.0;
    for (int i = 0; i < 3; i++) {
      float a = (float(i) - 1.0) * 0.75;
      vec2 q = lumeRot(a) * (p - vec2(0.0, -0.3));
      q.y -= 0.32;
      d = min(d, abs(length(q * vec2(2.6, 1.0)) - 0.3) / 2.0);
    }
    return d;
  } else if (type == 2) { // Agulha: spire
    float d = abs(abs(p.x) * 3.2 + abs(p.y) - 0.48) / 3.0;
    d = min(d, segD(p, vec2(-0.25, -0.05), vec2(0.25, -0.05)));
    return d;
  } else if (type == 3) { // Fenda: lightning rift
    float d = segD(p, vec2(-0.05, 0.45), vec2(0.12, 0.12));
    d = min(d, segD(p, vec2(0.12, 0.12), vec2(-0.12, -0.08)));
    d = min(d, segD(p, vec2(-0.12, -0.08), vec2(0.06, -0.45)));
    return d;
  } else if (type == 4) { // Véu: three waves
    float d = 9.0;
    for (int i = 0; i < 3; i++) {
      float y = (float(i) - 1.0) * 0.24;
      d = min(d, abs(p.y - y - 0.07 * sin(p.x * 11.0)) + max(abs(p.x) - 0.4, 0.0));
    }
    return d;
  }
  // Cicatriz: ring + star point
  return min(abs(length(p) - 0.3), length(p) - 0.08);
}

void main() {
  int type = int(vType + 0.5);
  float fade = vFade;
  float r = length(vQ);
  float pulse = lumePulse(vPower, vSeed);
  float night = lumeNightBoost(vLL);
  bool alien = type == 5;
  vec3 hue = alien ? mix(LUME_VIOLET, LUME_SILVER, 0.45) : LUME_GOLD;
  vec3 hot = alien ? LUME_SILVER : LUME_GOLD_HOT;
  // enamel disc + gold leaf ring (with a rolling highlight that follows the gyro / pointer)
  float disc = 1.0 - smoothstep(0.6, 0.64, r);
  float ring = smoothstep(0.58, 0.62, r) * (1.0 - smoothstep(0.76, 0.8, r));
  vec3 N = normalize(vec3(vQ * 1.3 * smoothstep(0.5, 0.8, r), 1.0));
  vec3 V = vec3(0.0, 1.0, 0.0);
  vec3 Ng = vec3(N.x, N.z, -N.y);
  vec3 leaf = lumeGoldLeaf(Ng, V, vLL, 0.25, vSeed);
  if (alien) leaf = vec3(tkLuma(leaf)) * mix(LUME_VIOLET, LUME_SILVER, 0.6) * 1.3;
  // M1 live Lume: a drained Nascente's medallion goes to tarnished leaf with a cold glyph; a dying one gutters.
  float lit = smoothstep(0.0, 0.85, vLive.x);
  float gutter = vLive.z > 0.5 ? 0.55 + 0.45 * sin(uAnimTime * 5.0 + vSeed * 30.0) : 1.0;
  float glow = mix(0.06, 1.0, lit) * gutter;
  leaf = mix(vec3(tkLuma(leaf)) * 0.55, leaf, smoothstep(0.0, 0.35, vLive.x));
  pulse *= glow;
  night *= glow;
  float g = glyph(vQ * 0.9, type);
  float gm = 1.0 - smoothstep(0.035, 0.075, g);
  float gg = exp(-g * g * 160.0) * 0.6;
  vec3 enamel = alien ? vec3(0.04, 0.02, 0.09) : vec3(0.015, 0.03, 0.1);
  float halo = exp(-r * r * 2.2) * (0.35 + 0.3 * pulse) * (1.0 - disc);
  vec3 rgb = enamel * disc * (1.0 - ring);
  rgb += leaf * ring * 1.2;
  rgb += hot * (gm * 2.0 + gg) * disc * (0.75 + 0.35 * pulse) * glow + vec3(0.09, 0.08, 0.07) * gm * disc * (1.0 - glow);
  rgb += hue * halo * night;
  float a = max(disc, ring) * 0.9;
  if (r > 1.6) discard;
  // map mode Teia: the Nascente medallions (disc + glowing glyph) give way to the Feira medallions
  gl_FragColor = vec4(rgb, a) * fade * (1.0 - uTeiaFocus);
  if (gl_FragColor.a < 0.002 && max(gl_FragColor.r, gl_FragColor.g) < 0.002) discard;
  ${LUME_TAIL}
}
`;

function premulMaterial(uniforms: Record<string, THREE.IUniform>, vs: string, fs: string, depthTest: boolean): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms,
    vertexShader: vs,
    fragmentShader: fs,
    transparent: true,
    depthWrite: false,
    depthTest,
    blending: THREE.CustomBlending,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneMinusSrcAlphaFactor,
    blendSrcAlpha: THREE.OneFactor,
    blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
    side: THREE.DoubleSide,
  });
}

function quad(): THREE.InstancedBufferGeometry {
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, -1, 1, 0, 1, 1, 0], 3));
  g.setIndex([0, 1, 2, 2, 1, 3]);
  return g;
}

export class LumeFx {
  readonly mesh = new THREE.Group();
  private geos: THREE.BufferGeometry[] = [];
  private mats: THREE.ShaderMaterial[] = [];
  readonly count: number;

  constructor(nascentes: Nascente[], uniforms: Record<string, THREE.IUniform>) {
    this.mesh.name = "lume.fx";
    // particles
    const site: number[] = [];
    const fx: number[] = [];
    const nasc: number[] = [];
    let n = 0;
    for (const [si, s] of nascentes.entries()) {
      const ti = TYPE_INDEX[s.type];
      const p = project(s.lon, s.lat);
      const ss = siteSeed(s.id);
      for (const [kind, count] of RECIPE[ti]) {
        for (let k = 0; k < count; k++) {
          const sd = (Math.sin((s.id * 31 + kind * 7 + k * 13.37) * 12.9898) * 43758.5453) % 1;
          site.push(p.x, p.z, s.power, ss);
          fx.push(kind, Math.abs(sd), ti, k);
          nasc.push(si);
          n++;
        }
      }
    }
    this.count = n;
    // Smoke (alpha) first, then light; ordering inside one draw follows instance order.
    const order = [...Array(n).keys()].sort((a, b) => (fx[b * 4] === K.smoke ? 1 : 0) - (fx[a * 4] === K.smoke ? 1 : 0));
    const siteA = new Float32Array(n * 4);
    const fxA = new Float32Array(n * 4);
    const nascA = new Float32Array(n);
    order.forEach((src, dst) => {
      siteA.set(site.slice(src * 4, src * 4 + 4), dst * 4);
      fxA.set(fx.slice(src * 4, src * 4 + 4), dst * 4);
      nascA[dst] = nasc[src];
    });
    const g = quad();
    g.setAttribute("iSite", new THREE.InstancedBufferAttribute(siteA, 4));
    g.setAttribute("iFx", new THREE.InstancedBufferAttribute(fxA, 4));
    g.setAttribute("iNasc", new THREE.InstancedBufferAttribute(nascA, 1));
    g.instanceCount = n;
    const mat = premulMaterial({ ...uniforms, uTeiaFocus }, FX_VERT, FX_FRAG, true);
    const m = new THREE.Mesh(g, mat);
    m.frustumCulled = false;
    m.renderOrder = RENDER_ORDER.monuments + 2;
    m.name = "lume.particles";
    this.mesh.add(m);
    this.geos.push(g);
    this.mats.push(mat);

    // Atlas medallions
    const mg = quad();
    const ms = new Float32Array(nascentes.length * 4);
    const mt = new Float32Array(nascentes.length);
    const mi = new Float32Array(nascentes.length);
    nascentes.forEach((s, i) => {
      const p = project(s.lon, s.lat);
      ms.set([p.x, p.z, s.power, siteSeed(s.id)], i * 4);
      mt[i] = TYPE_INDEX[s.type];
      mi[i] = i;
    });
    mg.setAttribute("iSite", new THREE.InstancedBufferAttribute(ms, 4));
    mg.setAttribute("iType", new THREE.InstancedBufferAttribute(mt, 1));
    mg.setAttribute("iIdx", new THREE.InstancedBufferAttribute(mi, 1));
    mg.instanceCount = nascentes.length;
    const mm = premulMaterial({ ...uniforms, uTeiaFocus }, MARK_VERT, MARK_FRAG, false);
    const mk = new THREE.Mesh(mg, mm);
    mk.frustumCulled = false;
    mk.renderOrder = RENDER_ORDER.monuments + 3;
    mk.name = "lume.medallions";
    this.mesh.add(mk);
    this.geos.push(mg);
    this.mats.push(mm);
  }

  dispose(): void {
    for (const g of this.geos) g.dispose();
    for (const m of this.mats) m.dispose();
  }
}
