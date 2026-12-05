/**
 * GDD §6f territory overlay: one full-screen pass (ray → ground like the economy wash) that draws
 *  - the focused town's territory (city card "Ver área") or the territory a selected colonist would
 *    found (gold soft fill + gold ink outline), and the towns that would lose land (vermilion outline);
 *  - faint internal borders between the player's own towns (Reinos map, close zoom);
 *  - the union of 100 km "no-founding" discs around every town (red wash + dashed vermilion rim),
 *    exact circles from tRing (nearest town per cell, 3×3 lookup);
 *  - the gold dashed 100 km safety circle around the focus (town or colonist);
 *  - pulsing rings on the resource nodes of the focus (gold = serves it, red = would be lost);
 *  - the "Revolta" map mode: every city territory washed green (calm) → ochre → crimson (rising) by
 *    its revolt %, ink lines between towns, a pulsing ember glow over towns about to rise and red
 *    hatching over risen ones.
 *
 * tTerr  RGBA8 NEAREST 1024×512: R class (1 focus/new, 2 loser, 3 other own town), G+256B city key,
 *        A 255 = a town of the player's realm.
 * tRing  RGBA8 NEAREST 1024×512: nearest town to the cell centre (≤ 150 km) as offsets from it:
 *        R+256G = dlon code, B+256A = dlat code (0 = none), see ./index.ts encodeRing.
 * tRev   RGBA8 NEAREST 1024×512: R revolt % × 2, G+256B town key, A bits (1 town, 2 imminent, 4 risen,
 *        8 capital, 16 calm after a crushed rising).
 * tSuit  RGBA8 NEAREST 1024×512: R founding class for the selected colonist (0 none, 1 red no, 2 yellow
 *        poor land, 3 green good land), G land quality 0..255; painted under the red 100 km discs,
 *        which also count as red (Civ-style founding wash, user request 2026-12-05).
 */
import { WORLD_GLSL } from "../core/glsl";

export const TERR_VERT = /* glsl */ `
varying vec2 vNdc;
void main() {
  vNdc = position.xy;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

export const TERR_FRAG =
  WORLD_GLSL +
  /* glsl */ `
uniform mat4 uInvViewProj;
uniform sampler2D tTerr;
uniform sampler2D tRing;
uniform sampler2D tRev;
uniform sampler2D tSuit;
uniform float uSuitK;      // colonist founding wash (green good, yellow poor, red no) 0..1
uniform float uRevK;       // Revolta map mode 0..1
uniform float uTerrK;      // territory fill/outline (focus or preview) 0..1
uniform float uInternalK;  // internal borders between own towns 0..1
uniform float uRingsK;     // red no-founding discs 0..1
uniform vec4 uFocus;       // lon, lat, radius km, strength 0..1
uniform float uFocusTone;  // 0 gold (town / valid colonist), 1 vermilion (refused here)
uniform vec4 uNodes[16];   // lon, lat, tone (0 gold, 1 red), 1 = used
uniform float uRingLon;    // dlon range (± deg) of the tRing code
uniform float uRingLat;    // dlat range (± deg)
varying vec2 vNdc;

const vec3 T_GOLD = vec3(1.0, 0.80, 0.38);
const vec3 T_GOLD_INK = vec3(0.42, 0.27, 0.07);
const vec3 T_RED = vec3(0.86, 0.17, 0.09);
const vec3 T_RED_INK = vec3(0.38, 0.05, 0.02);

// revolt % (0..1) → colour; same stops as the legend (ui/hud/RevoltLegend.module.css)
vec3 revoltRamp(float t) {
  vec3 c = mix(vec3(0.122, 0.420, 0.188), vec3(0.369, 0.604, 0.243), smoothstep(0.0, 0.28, t));
  c = mix(c, vec3(0.725, 0.761, 0.353), smoothstep(0.28, 0.45, t));
  c = mix(c, vec3(0.890, 0.710, 0.180), smoothstep(0.45, 0.55, t));
  c = mix(c, vec3(0.878, 0.482, 0.149), smoothstep(0.55, 0.66, t));
  c = mix(c, vec3(0.812, 0.247, 0.110), smoothstep(0.66, 0.78, t));
  return mix(c, vec3(0.490, 0.059, 0.039), smoothstep(0.78, 1.0, t));
}

ivec2 tWrap(ivec2 c) { int x = c.x % 1024; if (x < 0) x += 1024; return ivec2(x, clamp(c.y, 0, 511)); }

// km between two lon/lat points (local equirectangular; exact enough within a few hundred km)
vec2 tKmDelta(vec2 a, vec2 b) {
  float dl = b.x - a.x;
  dl -= 360.0 * floor(dl / 360.0 + 0.5);
  float c = cos(radians(0.5 * (a.y + b.y)));
  return vec2(dl * 111.32 * c, (b.y - a.y) * 110.57);
}

// dashed rim: 1 on the dash, 0 in the gap; n dashes round the circle, crawling with time
float tDash(vec2 d, float rKm, float kmpp, float speed) {
  float per = 6.2831853 * rKm;
  float n = exp2(floor(log2(max(per / (18.0 * kmpp), 8.0))));
  float a = atan(d.y, d.x) / 6.2831853;
  float q = fract(a * n - uAnimTime * speed);
  float aa = clamp(n * kmpp / per * 2.0, 0.01, 0.3);
  return smoothstep(0.0, aa, q) * (1.0 - smoothstep(0.58 - aa, 0.58, q));
}

void main() {
  vec3 ro = uCameraPos;
  vec4 fp = uInvViewProj * vec4(vNdc, 1.0, 1.0);
  vec3 rd = normalize(fp.xyz / fp.w - ro);
  if (rd.y > -1e-4) discard;
  float t = (0.0 - ro.y) / rd.y;
  vec3 P = ro + rd * t;
  for (int i = 0; i < 3; i++) {
    float h = max(groundY(P.xz), 0.0);
    t = (h - ro.y) / rd.y;
    P = ro + rd * t;
  }
  vec2 xz = P.xz;
  vec2 ll = xzToLonLat(xz);
  if (abs(ll.y) > 89.5) discard;
  float kmpp = max(t * uPxAngle, 1e-4);
  float pxW = max(uPixelRatio, 1.0);
  float land = landMask(ll, max(kmpp * 1.5, 4.0));
  float fogK = 1.0 - smoothstep(0.2, 0.7, gessoAt(ll));
  if (fogK <= 0.002) discard;
  float grain = worldFbm(xz, 1.0, 557);
  float time = uAnimTime;

  vec3 rgb = vec3(0.0);
  float alpha = 0.0;
  // premultiplied "over" accumulation
  #define T_OVER(col, a) { float _a = clamp(a, 0.0, 1.0); rgb = rgb * (1.0 - _a) + (col) * _a; alpha = alpha + _a * (1.0 - alpha); }

  // ---- red no-founding discs (union of 100 km circles, exact from the nearest towns) ----
  float dMin = 1e9;
  vec2 dVec = vec2(1.0, 0.0);
  if (uRingsK > 0.002 || uSuitK > 0.002) {
    vec2 cp = lonLatToUv(ll) * vec2(1024.0, 512.0);
    ivec2 c0 = ivec2(floor(cp));
    for (int k = 0; k < 9; k++) {
      ivec2 c = tWrap(c0 + ivec2(k % 3 - 1, k / 3 - 1));
      vec4 r = texelFetch(tRing, c, 0);
      float codeLon = floor(r.r * 255.0 + 0.5) + 256.0 * floor(r.g * 255.0 + 0.5);
      if (codeLon < 0.5) continue;
      float codeLat = floor(r.b * 255.0 + 0.5) + 256.0 * floor(r.a * 255.0 + 0.5);
      vec2 centre = vec2(-180.0 + (float(c.x) + 0.5) * (360.0 / 1024.0), 90.0 - (float(c.y) + 0.5) * (180.0 / 512.0));
      vec2 town = centre + vec2((codeLon - 1.0) / 65534.0 * 2.0 * uRingLon - uRingLon, (codeLat - 1.0) / 65534.0 * 2.0 * uRingLat - uRingLat);
      vec2 d = tKmDelta(town, ll);
      float dk = length(d);
      if (dk < dMin) { dMin = dk; dVec = d; }
    }
  }

  // the same domain warp as the realm borders (territories, the Revolta wash, the founding wash)
  vec2 warp = vec2(0.0);
  if (uTerrK > 0.002 || uInternalK > 0.002 || uRevK > 0.002 || uSuitK > 0.002) {
    warp = (vec2(worldNoise(xz, 0.25, 401), worldNoise(xz, 0.25, 409)) - 0.5) * 1.15;
    warp += (vec2(worldNoise(xz, 2.0, 419), worldNoise(xz, 2.0, 421)) - 0.5) * 0.34 * smoothstep(24.0, 5.0, kmpp);
    warp += (vec2(worldNoise(xz, 16.0, 431), worldNoise(xz, 16.0, 433)) - 0.5) * 0.07 * smoothstep(2.5, 0.5, kmpp);
  }

  // ---- founding wash for the selected colonist: green good land, yellow poor, red no ----
  if (uSuitK > 0.002) {
    vec2 p = lonLatToUv(ll) * vec2(1024.0, 512.0) - 0.5 + warp;
    vec2 ip = floor(p);
    vec2 f = p - ip;
    ivec2 i0 = ivec2(ip);
    float wR = 0.0, wY = 0.0, wG = 0.0, qG = 0.0;
    for (int k = 0; k < 4; k++) {
      vec4 v = texelFetch(tSuit, tWrap(i0 + ivec2(k & 1, k >> 1)), 0);
      float w = ((k & 1) == 1 ? f.x : 1.0 - f.x) * ((k >> 1) == 1 ? f.y : 1.0 - f.y);
      float cls = floor(v.r * 255.0 + 0.5);
      wR += cls == 1.0 ? w : 0.0;
      wY += cls == 2.0 ? w : 0.0;
      wG += cls == 3.0 ? w : 0.0;
      qG += cls >= 2.0 ? w * v.g : 0.0;
    }
    // inside a town's 100 km disc nothing may be founded: that land counts as red
    float aaD = kmpp * 1.2;
    float disc = dMin < 1e8 ? 1.0 - smoothstep(100.0 - aaD, 100.0 + aaD, dMin) : 0.0;
    wR += (wY + wG) * disc;
    wY *= 1.0 - disc;
    wG *= 1.0 - disc;
    float cov = wR + wY + wG;
    // class edges (uniform control flow for fwidth): a fine ink line where good land meets the rest
    float eG = wG - 0.5;
    float fG = max(fwidth(eG), 1e-5);
    float eR = wR - 0.5;
    float fR = max(fwidth(eR), 1e-5);
    if (cov > 1e-4) {
      vec3 S_GRN = vec3(0.16, 0.86, 0.40);
      vec3 S_YEL = vec3(0.96, 0.78, 0.16);
      vec3 S_RED = vec3(0.86, 0.15, 0.10);
      float q = qG / max(wY + wG, 1e-4);
      // richer land, deeper green; the poorest yellow leans toward ochre
      vec3 grn = mix(S_GRN * 0.92, S_GRN * 1.12, smoothstep(0.5, 1.0, q));
      vec3 yel = mix(vec3(0.90, 0.58, 0.12), S_YEL, smoothstep(0.1, 0.5, q));
      vec3 col = (wR * S_RED + wY * yel + wG * grn) / cov;
      float a = (wR * 0.42 + wY * 0.40 + wG * 0.38) / cov;
      float breathe = 0.92 + 0.08 * sin(time * 1.4 + grain * 5.0);
      float on = smoothstep(0.15, 0.55, cov) * land;
      T_OVER(col * (0.86 + 0.28 * grain), a * breathe * on * uSuitK);
      // red: a faint diagonal hatch so "no" reads at a glance even over red-brown land
      float hatchPx = 10.0 * pxW;
      float hs = fract((gl_FragCoord.x - gl_FragCoord.y) / hatchPx);
      float hatch = (1.0 - smoothstep(0.16, 0.30, abs(hs - 0.5))) * smoothstep(0.4, 0.9, wR / cov);
      T_OVER(S_RED * 0.75, hatch * 0.16 * on * uSuitK);
      float lnG = 1.0 - smoothstep(0.6 * pxW, 1.5 * pxW, abs(eG) / fG);
      T_OVER(vec3(0.07, 0.30, 0.09), lnG * 0.55 * on * uSuitK);
      float lnR = 1.0 - smoothstep(0.6 * pxW, 1.5 * pxW, abs(eR) / fR);
      T_OVER(vec3(0.42, 0.05, 0.03), lnR * 0.45 * on * uSuitK);
    }
  }

  if (uRingsK > 0.002) {
    if (dMin < 1e8) {
      float aa = kmpp * 1.2;
      float inside = 1.0 - smoothstep(100.0 - aa, 100.0 + aa, dMin);
      // a soft red wash that pools toward the rim, with paper grain
      float pool = smoothstep(55.0, 100.0, dMin);
      float fillA = inside * (0.10 + 0.10 * pool) * (0.85 + 0.3 * grain) * mix(0.55, 1.0, land);
      T_OVER(T_RED * (0.9 + 0.2 * grain), fillA * uRingsK);
      // rim: dashed vermilion ink with a faint glow outside
      float rimPx = abs(dMin - 100.0) / kmpp;
      float rim = (1.0 - smoothstep(1.0, 2.2, rimPx)) * tDash(dVec, 100.0, kmpp, 0.05);
      float halo = (1.0 - smoothstep(0.0, 9.0, rimPx)) * 0.18 * (0.7 + 0.3 * sin(time * 1.6));
      T_OVER(T_RED * 1.1, halo * uRingsK);
      T_OVER(mix(T_RED, T_RED_INK, 0.35), rim * 0.85 * uRingsK);
    }
  }

  // ---- Revolta map mode: each city territory green → red by its revolt % ----
  if (uRevK > 0.002) {
    vec2 p = lonLatToUv(ll) * vec2(1024.0, 512.0) - 0.5 + warp;
    vec2 ip = floor(p);
    vec2 f = p - ip;
    ivec2 i0 = ivec2(ip);
    float cover = 0.0, imm = 0.0, risen = 0.0, calm = 0.0, rvSum = 0.0;
    vec3 col = vec3(0.0);
    float key[4]; float has[4]; float w[4];
    for (int k = 0; k < 4; k++) {
      vec4 v = texelFetch(tRev, tWrap(i0 + ivec2(k & 1, k >> 1)), 0);
      w[k] = ((k & 1) == 1 ? f.x : 1.0 - f.x) * ((k >> 1) == 1 ? f.y : 1.0 - f.y);
      float bits = floor(v.a * 255.0 + 0.5);
      has[k] = mod(bits, 2.0) > 0.5 ? 1.0 : 0.0;
      float rv = clamp(floor(v.r * 255.0 + 0.5) / 200.0, 0.0, 1.0);
      float wk = w[k] * has[k];
      cover += wk;
      rvSum += wk * rv;
      col += wk * revoltRamp(rv);
      imm += mod(floor(bits / 2.0), 2.0) > 0.5 ? wk : 0.0;
      risen += mod(floor(bits / 4.0), 2.0) > 0.5 ? wk : 0.0;
      calm += mod(floor(bits / 16.0), 2.0) > 0.5 ? wk : 0.0;
      key[k] = floor(v.g * 255.0 + 0.5) + 256.0 * floor(v.b * 255.0 + 0.5);
    }
    // edge terms computed in uniform control flow (fwidth)
    float eOut = cover - 0.5;
    float fOut = max(fwidth(eOut), 1e-5);
    float topK = -1.0, topW = 0.0;
    for (int k = 0; k < 4; k++) {
      if (has[k] < 0.5) continue;
      float W = 0.0;
      for (int j = 0; j < 4; j++) W += has[j] > 0.5 && key[j] == key[k] ? w[j] : 0.0;
      if (W > topW + 1e-5) { topW = W; topK = key[k]; }
    }
    float other = 0.0;
    for (int k = 0; k < 4; k++) other += has[k] > 0.5 && key[k] != topK ? w[k] : 0.0;
    float eIn = topW - other;
    float fIn = max(fwidth(eIn), 1e-5);
    if (cover > 1e-4) {
      col /= cover;
      float rvm = rvSum / cover;
      float inside = smoothstep(0.32, 0.68, cover);
      // calmer = deeper green, closer to rising = deeper red: the wash is strongest at both ends
      float ext = clamp(abs(rvm - 0.45) / 0.55, 0.0, 1.0);
      float a = inside * (0.44 + 0.26 * ext) * mix(0.6, 1.0, land);
      T_OVER(col * (0.86 + 0.28 * grain), a * uRevK);
      // ember glow over towns about to rise (slow breathing pulse)
      float pulse = 0.5 + 0.5 * sin(time * 2.6 + grain * 3.0);
      float immK = smoothstep(0.2, 0.8, imm / cover) * inside;
      T_OVER(vec3(1.0, 0.36, 0.14) * (0.9 + 0.3 * grain), immK * (0.10 + 0.20 * pulse) * uRevK);
      // risen towns: diagonal crimson hatching (constant on screen)
      float hatchPx = 9.0 * pxW;
      float hs = fract((gl_FragCoord.x + gl_FragCoord.y) / hatchPx + time * 0.15);
      float hatch = (1.0 - smoothstep(0.18, 0.32, abs(hs - 0.5))) * smoothstep(0.2, 0.8, risen / cover) * inside;
      T_OVER(vec3(0.42, 0.03, 0.02), hatch * 0.55 * uRevK);
      // calm after a crushed rising: a faint pale sheen
      T_OVER(vec3(0.85, 0.95, 0.80), smoothstep(0.2, 0.8, calm / cover) * inside * 0.06 * uRevK);
      // ink between towns, and a darker ink rim round the realm edge
      if (other > 1e-4 && topK >= 0.0) {
        float ln = 1.0 - smoothstep(0.55 * pxW, 1.35 * pxW, abs(eIn) / fIn);
        T_OVER(vec3(0.16, 0.10, 0.05), ln * 0.55 * uRevK * land);
      }
      float rim = 1.0 - smoothstep(0.7 * pxW, 1.7 * pxW, abs(eOut) / fOut);
      T_OVER(mix(col, vec3(0.10, 0.06, 0.03), 0.65), rim * 0.75 * uRevK);
    }
  }

  // ---- territories (bilinear membership over the same domain warp as the realm borders) ----
  if (uTerrK > 0.002 || uInternalK > 0.002) {
    vec2 p = lonLatToUv(ll) * vec2(1024.0, 512.0) - 0.5 + warp;
    vec2 ip = floor(p);
    vec2 f = p - ip;
    ivec2 i0 = ivec2(ip);
    float m1 = 0.0, m2 = 0.0;
    float key[4]; float own[4]; float w[4];
    for (int k = 0; k < 4; k++) {
      vec4 v = texelFetch(tTerr, tWrap(i0 + ivec2(k & 1, k >> 1)), 0);
      w[k] = ((k & 1) == 1 ? f.x : 1.0 - f.x) * ((k >> 1) == 1 ? f.y : 1.0 - f.y);
      float cls = floor(v.r * 255.0 + 0.5);
      m1 += cls == 1.0 ? w[k] : 0.0;
      m2 += cls == 2.0 ? w[k] : 0.0;
      key[k] = floor(v.g * 255.0 + 0.5) + 256.0 * floor(v.b * 255.0 + 0.5);
      own[k] = v.a > 0.5 ? 1.0 : 0.0;
    }
    float lineW = 1.25 * pxW;
    if (uTerrK > 0.002) {
      // loser towns: a faint vermilion wash and a vermilion ink outline
      float e2 = m2 - 0.5;
      float l2 = 1.0 - smoothstep(lineW * 0.6, lineW * 1.4, abs(e2) / max(fwidth(e2), 1e-5));
      T_OVER(T_RED * (0.9 + 0.2 * grain), smoothstep(0.35, 0.65, m2) * 0.13 * uTerrK);
      T_OVER(T_RED_INK * 1.6, l2 * 0.8 * uTerrK);
      // focus / new town: gold leaf wash that breathes, ink outline with a glow
      float e1 = m1 - 0.5;
      float px1 = abs(e1) / max(fwidth(e1), 1e-5);
      float l1 = 1.0 - smoothstep(lineW * 0.7, lineW * 1.6, px1);
      float glow1 = (1.0 - smoothstep(0.0, 10.0 * pxW, px1)) * 0.35;
      float breathe = 0.85 + 0.15 * sin(time * 1.3 + grain * 6.0);
      float in1 = smoothstep(0.35, 0.65, m1);
      T_OVER(T_GOLD * (0.85 + 0.3 * grain), in1 * 0.24 * breathe * uTerrK);
      T_OVER(T_GOLD * 1.15, glow1 * uTerrK);
      T_OVER(mix(T_GOLD_INK, T_GOLD, 0.25), l1 * 0.95 * uTerrK);
    }
    if (uInternalK > 0.002) {
      // the own key with most weight vs every other own key: a dotted sepia line where they meet
      float topK = -1.0, topW = 0.0;
      for (int k = 0; k < 4; k++) {
        if (own[k] < 0.5) continue;
        float W = 0.0;
        for (int j = 0; j < 4; j++) W += own[j] > 0.5 && key[j] == key[k] ? w[j] : 0.0;
        if (W > topW + 1e-5) { topW = W; topK = key[k]; }
      }
      float other = 0.0;
      for (int k = 0; k < 4; k++) other += own[k] > 0.5 && key[k] != topK ? w[k] : 0.0;
      // derivatives outside the branch (uniform control flow)
      float e = topW - other;
      float fe = max(fwidth(e), 1e-5);
      if (other > 1e-4 && topK >= 0.0) {
        float lp = abs(e) / fe;
        float ln = 1.0 - smoothstep(0.5 * pxW, 1.3 * pxW, lp);
        float dots = 0.55 + 0.45 * smoothstep(0.3, 0.7, worldNoise(xz, exp2(floor(log2(max(6.0 * kmpp, 1e-3)))), 461));
        T_OVER(vec3(0.20, 0.13, 0.06), ln * dots * 0.5 * uInternalK * land);
      }
    }
  }

  // ---- focus safety circle (gold; vermilion when the colonist may not found here) ----
  if (uFocus.w > 0.002) {
    vec2 d = tKmDelta(uFocus.xy, ll);
    float dk = length(d);
    vec3 tone = mix(T_GOLD, T_RED * 1.2, uFocusTone);
    float aa = kmpp * 1.2;
    float inside = 1.0 - smoothstep(uFocus.z - aa, uFocus.z + aa, dk);
    float shimmer = 0.75 + 0.25 * sin(dk * 0.09 - time * 2.2);
    T_OVER(tone * (0.9 + 0.2 * grain), inside * smoothstep(0.35, 1.0, dk / uFocus.z) * 0.12 * shimmer * uFocus.w);
    float rimPx = abs(dk - uFocus.z) / kmpp;
    float rim = (1.0 - smoothstep(1.3, 2.6, rimPx)) * tDash(d, uFocus.z, kmpp, -0.08);
    float halo = (1.0 - smoothstep(0.0, 12.0, rimPx)) * 0.28;
    T_OVER(tone * 1.2, halo * uFocus.w);
    T_OVER(mix(tone, vec3(1.0, 0.97, 0.86), 0.35), rim * uFocus.w);
    // the founding point: a small pulsing seal
    float cPx = dk / kmpp;
    float pulse = fract(time * 0.6);
    float seal = (1.0 - smoothstep(3.0, 4.6, cPx)) + (1.0 - smoothstep(0.8, 2.2, abs(cPx - 6.0 - 18.0 * pulse))) * (1.0 - pulse) * 0.8;
    T_OVER(tone * 1.25, clamp(seal, 0.0, 1.0) * uFocus.w);
  }

  // ---- node rings ----
  for (int i = 0; i < 16; i++) {
    vec4 nd = uNodes[i];
    if (nd.w < 0.5) break;
    vec2 d = tKmDelta(nd.xy, ll);
    float px = length(d) / kmpp;
    if (px > 30.0) continue;
    vec3 tone = nd.z > 0.5 ? T_RED * 1.2 : T_GOLD * 1.15;
    float r = 13.0 + 2.0 * sin(time * 2.4 + float(i));
    float ring = 1.0 - smoothstep(1.0, 2.4, abs(px - r));
    float wave = fract(time * 0.5 + float(i) * 0.13);
    float ripple = (1.0 - smoothstep(0.8, 2.0, abs(px - r - 14.0 * wave))) * (1.0 - wave) * 0.6;
    float glow = (1.0 - smoothstep(r - 2.0, r + 8.0, px)) * 0.16;
    T_OVER(tone, glow * uTerrK);
    T_OVER(tone, ripple * uTerrK);
    T_OVER(mix(tone, vec3(1.0, 0.96, 0.85), 0.3), ring * uTerrK);
  }

  float k = fogK;
  if (alpha < 0.002) discard;
  rgb *= mix(0.62, 1.0, daylightAt(ll));
  gl_FragColor = vec4(rgb * k, alpha * k);
}
`;
