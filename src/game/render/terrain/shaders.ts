/** Terrain shaders: displaced relief mesh with continuous LOD + the hand-painted maquete palette. */
import { WORLD_GLSL } from "../core/glsl";
import { POLITICAL_TERRAIN_GLSL } from "../political/glsl";
import { GESSO_GLSL } from "../fog/glsl";
import { SHORE_GLSL } from "../water/shoreGlsl";

export const TERRAIN_VERT = WORLD_GLSL + /* glsl */ `
attribute vec4 iNode;      // x0, z0, size, level
uniform float uLodBase;
uniform float uGridN;
varying vec3 vWorld;
varying vec2 vLL;
varying float vHeightKm;   // raw (un-shaped) elevation km, bicubic

float tkMorph(float lam, float lvl) { return clamp((lam - lvl - 0.6) / 0.4, 0.0, 1.0); }

void main() {
  vec2 idx = position.xz * uGridN;                 // exact integer grid index
  vec2 p0 = iNode.xy + position.xz * iNode.z;
  float dist = distance(uCameraPos, vec3(p0.x, 0.0, p0.y));
  float lam = log2(max(dist, 1e-3) / uLodBase);
  vec2 s1 = floor(idx / 2.0) * 2.0;
  vec2 s2 = floor(idx / 4.0) * 4.0;
  vec2 s3 = floor(idx / 8.0) * 8.0;
  vec2 m = idx;
  m = mix(m, s1, tkMorph(lam, iNode.w));
  m = mix(m, s2, tkMorph(lam, iNode.w + 1.0));
  m = mix(m, s3, tkMorph(lam, iNode.w + 2.0));
  vec2 xz = iNode.xy + m * (iNode.z / uGridN);
  xz.y = clamp(xz.y, TK_Z_DRAW_NORTH, TK_Z_DRAW_SOUTH);
  vec2 ll = xzToLonLat(xz);
  float h = sampleHeightKm(ll);
  float gk = groundKmLL(xz, ll);
  float y = gk * uExaggeration;
  vWorld = vec3(xz.x, y, xz.y);
  vLL = ll;
  vHeightKm = h;
  gl_Position = projectionMatrix * viewMatrix * vec4(vWorld, 1.0);
}
`;

export const TERRAIN_FRAG = WORLD_GLSL + POLITICAL_TERRAIN_GLSL + GESSO_GLSL + SHORE_GLSL + /* glsl */ `
varying vec3 vWorld;
varying vec2 vLL;
varying float vHeightKm;
uniform float uShadeExag;
uniform vec3 uIomar;

// ---------- palette (sRGB authored) ----------
vec3 C(float r, float g, float b) { return srgb2lin(vec3(r, g, b) / 255.0); }

float sat01(float v) { return clamp(v, 0.0, 1.0); }

// Cubic B-spline (C2) through 4 bilinear taps, LOD 0, of a 4096×2048 data texture. Tap positions follow
// the reference form (texel-space offset i − 0.5 + w1/g0, i + 1.5 + w3/g1, no extra half texel): the
// shared core helpers (sampleHeightKm / surfaceAtSmooth in core/glsl.ts) add +0.5 texel to every tap,
// which shifts the field half a texel (~4–5 km) east/south AND breaks it at every texel border (hard
// step seams across beaches, a checker in the shading of flat deserts). Local copies until core is fixed.
void tkBSplineTaps(vec2 ll, out vec2 h0, out vec2 h1, out vec2 g0, out vec2 g1) {
  vec2 size = vec2(4096.0, 2048.0);
  vec2 p = lonLatToUv(ll) * size - 0.5;
  vec2 i = floor(p); vec2 t = p - i;
  vec2 t2 = t * t, t3 = t2 * t;
  vec2 w0 = (1.0 - 3.0 * t + 3.0 * t2 - t3) / 6.0;
  vec2 w1 = (4.0 - 6.0 * t2 + 3.0 * t3) / 6.0;
  vec2 w2 = (1.0 + 3.0 * t + 3.0 * t2 - 3.0 * t3) / 6.0;
  vec2 w3 = t3 / 6.0;
  g0 = w0 + w1; g1 = w2 + w3;
  h0 = (i - 0.5 + w1 / g0) / size;
  h1 = (i + 1.5 + w3 / g1) / size;
}
float tkHeightSmooth(vec2 ll) {
  vec2 h0, h1, g0, g1;
  tkBSplineTaps(ll, h0, h1, g0, g1);
  float a = textureLod(tElevation, vec2(h0.x, h0.y), 0.0).r;
  float b = textureLod(tElevation, vec2(h1.x, h0.y), 0.0).r;
  float c = textureLod(tElevation, vec2(h0.x, h1.y), 0.0).r;
  float d = textureLod(tElevation, vec2(h1.x, h1.y), 0.0).r;
  return g0.y * (g0.x * a + g1.x * b) + g1.y * (g0.x * c + g1.x * d);
}
vec4 tkSurfaceSmooth(vec2 ll) {
  vec2 h0, h1, g0, g1;
  tkBSplineTaps(ll, h0, h1, g0, g1);
  vec4 a = textureLod(tSurface, vec2(h0.x, h0.y), 0.0);
  vec4 b = textureLod(tSurface, vec2(h1.x, h0.y), 0.0);
  vec4 c = textureLod(tSurface, vec2(h0.x, h1.y), 0.0);
  vec4 d = textureLod(tSurface, vec2(h1.x, h1.y), 0.0);
  return g0.y * (g0.x * a + g1.x * b) + g1.y * (g0.x * c + g1.x * d);
}

// Scale-adaptive world noise: features ~targetPx CSS px on screen at any zoom, crossfaded between octaves (no popping).
float adaptiveNoise(vec2 xz, float targetPx, vec2 stretch, int seed) {
  float kmpp = kmPerPixelAt(vWorld);
  float l = log2(22.0 / max(targetPx * kmpp, 1e-3));
  float l0 = floor(l);
  float t = l - l0;
  float s0 = exp2(l0);
  vec2 q = vec2(vWorld.x, vWorld.z * stretch.y);
  float a = worldNoise(q, s0, seed);
  float b = worldNoise(q, s0 * 2.0, seed + 3);
  return mix(a, b, smoothstep(0.0, 1.0, t));
}

// One canopy octave at world-noise scale s: domain-warped value noise → soft clump body (x) and a
// key-light term (y, −1 shade … +1 lit) from the height difference toward the light.
vec2 canopyClump(vec2 xz, float s, vec2 key2, int seed) {
  float cellKm = 22.0 / s;
  vec2 w = vec2(worldNoise(xz, s * 0.5, seed), worldNoise(xz, s * 0.5, seed + 1)) - 0.5;
  vec2 q = xz + w * cellKm * 1.4;
  vec2 qo = q + key2 * cellKm * 0.22;
  float h = 0.64 * worldNoise(q, s, seed + 2) + 0.36 * worldNoise(q, s * 2.0, seed + 3);
  float ho = 0.64 * worldNoise(qo, s, seed + 2) + 0.36 * worldNoise(qo, s * 2.0, seed + 3);
  float body = smoothstep(0.3, 0.68, h);
  float light = clamp((h - ho) * 5.0, -1.0, 1.0) * mix(0.35, 1.0, body);
  return vec2(body, light);
}

void main() {
  vec2 ll = vLL;
  vec3 wp = vWorld;
  vec3 V = normalize(uCameraPos - wp);
  float kmpp = kmPerPixelAt(wp);

  // ---- data ----
  vec4 surf = surfaceAt(ll);               // R/G at LOD 0 (matches coastSdfKm in the water layers)
  float coastKm = decodeSdfKm(surf.r);
  vec4 surfS = tkSurfaceSmooth(ll);
  // bicubic: beaches never show texel steps; lake shores get the water layer's coves (shoreGlsl.ts)
  float shoreKm = tkLakeShoreKm(decodeSdfKm(surfS.g), coastKm, wp.xz, uWidthKm);
  float ice = surf.b;
  float hill = surfS.a / 0.70588;         // Imhof, 1 = flat (bicubic: no texel checker in flat deserts)
  vec3 clim = climateAtSmooth(ll);
  float T = monthTempC(clim, ll.y, uSeasonDay);
  float moist = clim.y;
  float hKm = vHeightKm;

  // ---- normals: data gradient (smooth) + geometric facets at close zoom ----
  vec2 texel = vec2(360.0 / 4096.0, 180.0 / 2048.0);
  // B-spline (C2) samples: central differences of the bilinear field are only C0 and, under the
  // strong shading exaggeration of the far zooms, painted every height texel as a square bump in
  // low-relief deserts (a regular checker); the cubic field is smooth across texel borders.
  float hE = tkHeightSmooth(ll + vec2(texel.x, 0.0));
  float hW = tkHeightSmooth(ll - vec2(texel.x, 0.0));
  float hN = tkHeightSmooth(ll + vec2(0.0, texel.y));
  float hS = tkHeightSmooth(ll - vec2(0.0, texel.y));
  float hC = sampleHeightKmLinear(ll);
  float dxKm = TK_R * radians(texel.x) * 2.0;
  float dzKm = TK_R * radians(texel.y) * 2.0 * pattersonDY(radians(ll.y));
  float landNow = smoothstep(-0.5, 0.5, coastKm);
  float ex = uShadeExag * mix(0.35, 1.0, landNow);
  vec3 nTex = normalize(vec3(-(max(hE, -0.3) - max(hW, -0.3)) * ex / dxKm, 1.0, (max(hN, -0.3) - max(hS, -0.3)) * ex / dzKm));
  vec3 nGeo = normalize(cross(dFdx(wp), dFdy(wp)));
  if (nGeo.y < 0.0) nGeo = -nGeo;
  float closeK = smoothstep(2600.0, 700.0, uWidthKm);
  // geometric (per-triangle) facets help the relief read at mid zoom; deep in the Campo a mesh cell is
  // 10–20 px and its flat facets would show, so they hand over to the smooth micro relief below
  float facetK = closeK * smoothstep(90.0, 260.0, uWidthKm);
  vec3 N = normalize(mix(nTex, normalize(nGeo + nTex), facetK * 0.18));
  float slope = 1.0 - N.y;
  float realSlope = 1.0 - normalize(vec3(-(hE - hW) * 9.0 / dxKm, 1.0, (hN - hS) * 9.0 / dzKm)).y;
  float curv = (hE + hW + hN + hS - 4.0 * tkHeightSmooth(ll));  // >0 valley, <0 ridge (km)

  // ---- climate classes: B-spline (4×4) Köppen indicator weights, domain-warped for painterly borders ----
  // (bilinear indicators + a steep ramp read as stair-stepped texel diamonds at campaign zoom)
  vec2 warp = (vec2(worldFbm(wp.xz, 1.0, 41), worldFbm(wp.xz, 1.0, 43)) - 0.5) * 3.0
            + (vec2(worldNoise(wp.xz, 2.0, 45), worldNoise(wp.xz, 2.0, 47)) - 0.5) * 1.0;
  vec2 kp = lonLatToUv(ll) * vec2(2048.0, 1024.0) - 0.5 + warp;
  vec2 ki = floor(kp); vec2 kt = kp - ki;
  vec2 kt2 = kt * kt, kt3 = kt2 * kt;
  vec2 kw0 = (1.0 - 3.0 * kt + 3.0 * kt2 - kt3) / 6.0;
  vec2 kw1 = (4.0 - 6.0 * kt2 + 3.0 * kt3) / 6.0;
  vec2 kw2 = (1.0 + 3.0 * kt + 3.0 * kt2 - 3.0 * kt3) / 6.0;
  vec2 kw3 = kt3 / 6.0;
  float wRain = 0.0, wTaiga = 0.0, wTundra = 0.0, wMed = 0.0, wSav = 0.0, wDesert = 0.0, wIceK = 0.0;
  for (int k = 0; k < 16; k++) {
    ivec2 o = ivec2(k & 3, k >> 2);
    ivec2 tc = ivec2(ki) + o - 1;
    tc.x = (tc.x % 2048 + 2048) % 2048; tc.y = clamp(tc.y, 0, 1023);
    int kc = int(texelFetch(tKoppen, tc, 0).r * 255.0 + 0.5);
    float wx = o.x == 0 ? kw0.x : o.x == 1 ? kw1.x : o.x == 2 ? kw2.x : kw3.x;
    float wy = o.y == 0 ? kw0.y : o.y == 1 ? kw1.y : o.y == 2 ? kw2.y : kw3.y;
    float w = wx * wy;
    wRain += (kc == 1 || kc == 2) ? w : 0.0;
    wSav += (kc == 3) ? w : 0.0;
    wDesert += (kc == 4 || kc == 5) ? w : 0.0;
    wMed += (kc >= 8 && kc <= 10) ? w : 0.0;
    wTaiga += (kc == 19 || kc == 20 || kc == 23 || kc == 24 || kc == 27 || kc == 28) ? w : 0.0;
    wTundra += (kc == 29) ? w : 0.0;
    wIceK += (kc == 30) ? w : 0.0;
  }
  wRain = smoothstep(0.0, 1.0, wRain); wSav = smoothstep(0.0, 1.0, wSav); wMed = smoothstep(0.0, 1.0, wMed);
  wTaiga = smoothstep(0.0, 1.0, wTaiga); wTundra = smoothstep(0.0, 1.0, wTundra);

  // ---- base palette: temperature × moisture ----
  float warm = smoothstep(4.0, 24.0, clim.x);
  vec3 desert = mix(C(196., 164., 124.), C(236., 186., 108.), warm);
  vec3 dune = mix(C(214., 186., 146.), C(246., 210., 140.), warm);
  vec3 steppe = mix(C(176., 170., 98.), C(222., 182., 78.), warm);
  vec3 grass = mix(C(120., 176., 84.), C(150., 192., 70.), warm);
  vec3 forest = mix(C(46., 120., 70.), C(58., 146., 58.), warm);
  vec3 rain = C(30., 128., 62.);
  vec3 taiga = C(38., 98., 78.);
  vec3 tundra = C(132., 170., 150.);
  vec3 med = C(150., 170., 84.);
  vec3 savanna = C(196., 184., 82.);

  float aridity = 1.0 - smoothstep(0.08, 0.5, moist);
  float lush = smoothstep(0.5, 0.92, moist);
  vec3 col = mix(grass, forest, lush);
  col = mix(col, steppe, smoothstep(0.52, 0.3, moist));
  float dunes = smoothstep(0.75, 1.0, adaptiveNoise(wp.xz, 9.0, vec2(1.0, 3.0), 61));
  col = mix(col, mix(desert, dune, dunes * 0.7), smoothstep(0.3, 0.1, moist));
  col = mix(col, savanna, wSav * 0.75 * (1.0 - lush * 0.6));
  col = mix(col, med, wMed * 0.6);
  col = mix(col, rain, wRain * 0.85);
  col = mix(col, taiga, wTaiga * 0.85 * (1.0 - aridity));
  col = mix(col, tundra, max(wTundra, smoothstep(-3.0, -9.0, clim.x) * (1.0 - wIceK)) * 0.9);

  // Ermos: the wildest places (Amazon, Congo, deep taiga) — darker, richer
  float ermo = max(wRain * smoothstep(0.82, 0.97, moist), wTaiga * smoothstep(0.7, 0.9, moist) * smoothstep(-2.0, -8.0, clim.x));
  col = mix(col, col * vec3(0.5, 0.7, 0.62), ermo * 0.85);

  // ---- seasons (temperate & cold vegetation only; mirrored south) ----
  float dT = monthTempC(clim, ll.y, uSeasonDay + 12.0) - T;   // rising (>0) = spring
  float decid = (1.0 - wRain) * (1.0 - wDesert) * smoothstep(6.0, 12.0, clim.z) * (1.0 - aridity * 0.7);
  float autumn = decid * smoothstep(14.0, 8.0, T) * smoothstep(-1.0, 5.0, T) * smoothstep(0.0, -0.6, dT);
  float spring = decid * smoothstep(4.0, 10.0, T) * smoothstep(17.0, 12.0, T) * smoothstep(0.0, 0.6, dT);
  float dormant = decid * smoothstep(3.0, -2.0, T);
  float blot = adaptiveNoise(wp.xz, 7.0, vec2(1.0), 71);
  vec3 autumnCol = mix(C(214., 120., 44.), C(186., 62., 40.), blot);
  autumnCol = mix(autumnCol, C(232., 178., 60.), smoothstep(0.6, 0.9, blot));
  col = mix(col, autumnCol, autumn * (0.35 + 0.5 * lush) * (1.0 - wTaiga * 0.7));
  col = mix(col, C(140., 206., 88.), spring * 0.45);
  col = mix(col, col * vec3(0.86, 0.8, 0.7) + vec3(0.03, 0.025, 0.015), dormant * 0.6);
  // dry season in savannas: golden when the hemisphere is in its winter half
  float dry = wSav * smoothstep(0.0, -0.4, dT + 0.15);
  col = mix(col, C(214., 178., 72.), dry * 0.45);

  // ---- painterly variation: warm lowlands, cooler uplands, broad hue washes ----
  float washN = worldFbm(wp.xz, 0.25, 141);
  col *= mix(vec3(1.07, 1.03, 0.86), vec3(0.86, 0.97, 1.04), smoothstep(0.3, 0.7, washN)) ;
  col = mix(col, col * vec3(0.84, 0.94, 0.92), smoothstep(0.25, 1.6, hKm) * (1.0 - aridity) * 0.6);
  // ---- altitude: alpine meadows, bare rock ----
  float alpine = smoothstep(2.4, 4.2, hKm) * (1.0 - aridity * 0.5);
  col = mix(col, mix(col, C(150., 150., 110.), 0.6), alpine);

  // ---- forest canopy (painted crowns where vegetation will stand; reads as forest at the Atlas) ----
  float forestD = sat01(lush * 1.25 + wRain + wTaiga * 0.9 - aridity * 1.2) * (1.0 - wTundra) * smoothstep(-9.0, -3.0, clim.x) * smoothstep(4.4, 3.0, hKm);
  // temperate patchwork: woods among meadows
  float patchN = adaptiveNoise(wp.xz, 22.0, vec2(1.0), 79);
  forestD *= mix(1.0, smoothstep(0.35, 0.6, patchN + lush * 0.3), (1.0 - wRain) * (1.0 - wTaiga * 0.6));
  // Painted canopy: soft, domain-warped clumps (no stamped discs), lit from the studio key so the
  // NW flank of each clump catches light and the SE hollow falls into a cool shade. Two scales
  // crossfade with zoom so clumps stay ~14 CSS px without popping.
  float crownMask = 0.0;
  if (forestD > 0.01) {
    float lvl = log2(22.0 / max(14.0 * kmpp, 1e-3));
    float l0 = floor(lvl);
    float tcf = smoothstep(0.0, 1.0, lvl - l0);
    vec2 key2 = normalize(uKeyLightDir.xz);
    vec2 clA = canopyClump(wp.xz, exp2(l0), key2, 131);
    vec2 clB = canopyClump(wp.xz, exp2(l0 + 1.0), key2, 151);
    vec2 cl = mix(clA, clB, tcf);           // x = clump body 0..1, y = light −1..1
    float body = cl.x;
    float light = cl.y;
    // slow hue drift between stands (yellow-green ↔ blue-green), fixed to the ground
    float hue = smoothstep(0.25, 0.75, worldNoise(wp.xz, exp2(l0 - 2.0), 171));
    crownMask = forestD * smoothstep(0.25, 0.75, body);
    vec3 canopyCol = col * mix(vec3(0.7, 0.88, 0.8), vec3(1.0, 1.06, 0.76), hue);
    canopyCol = mix(canopyCol, canopyCol * vec3(0.7, 0.85, 0.75), ermo * 0.6);
    // shade: hollows between clumps deep and cool, lit flanks warm; up close relax to a soft wash
    float crownAmp = mix(1.0, 0.35, smoothstep(2200.0, 500.0, uWidthKm));
    float shade = mix(0.58, 1.04, smoothstep(0.1, 0.75, body)) * (1.0 + 0.4 * light);
    vec3 painted = canopyCol * mix(vec3(0.86, 0.94, 1.02), vec3(1.05, 1.03, 0.92), sat01(0.5 + light)) * shade;
    col = mix(col, mix(canopyCol * 0.92, painted, crownAmp), forestD * 0.9);
  }

  // ---- rock with strata on steep slopes ----
  float rock = smoothstep(0.28, 0.55, realSlope + (worldNoise(wp.xz, 4.0, 97) - 0.5) * 0.2) * landNow;
  rock = max(rock, smoothstep(4.6, 5.8, hKm));
  float strataN = worldNoise(wp.xz, 1.0, 101);
  float bands = sin((hKm * 7.0 + strataN * 2.5) * 6.2831);
  vec3 rockCol = mix(C(150., 128., 112.), C(176., 138., 100.), smoothstep(-0.3, 0.3, bands));
  rockCol = mix(rockCol, C(116., 112., 122.), smoothstep(0.55, 0.95, bands) * 0.7);
  rockCol = mix(rockCol, C(204., 156., 104.), aridity * 0.45);
  col = mix(col, rockCol, rock * 0.85);

  // ---- snow by month (continuous temperature model + detail lapse) and ice sheets ----
  // Painted snow: a crisp edge (narrow ramp, anti-aliased) that follows the detail relief — the
  // lapse rate on the procedural ridges pulls the snow line up the spurs and down the gullies — with
  // steep faces shedding to rock and cool blue shade on the side away from the key light.
  // per fragment (not the mesh's linear interpolation: its iso-lines kink at every triangle and the
  // snow line became a staircase of mesh cells at close zoom)
  float detailLapse = max(groundDetailKm(wp.xz, ll), -max(hKm, 0.0) * 0.6) * 6.5;
  float snowN = (worldNoise(wp.xz, 8.0, 107) - 0.5) * 1.6 + (adaptiveNoise(wp.xz, 4.0, vec2(1.0), 109) - 0.5) * 0.8;
  float aspect = -N.z * 1.5 + clamp(curv * 6.0, -0.8, 0.8);   // north-facing slopes and hollows keep snow longer
  float snowArg = -(T + aridity * 3.0 - mix(0.3, 0.9, closeK) * detailLapse + snowN - aspect) - 1.0;   // °C below the line
  float snowW = mix(2.5, 0.7, closeK);
  float snowAA = fwidth(snowArg) * 0.75;
  float snow = smoothstep(-snowW - snowAA, snowW + snowAA, snowArg) * landNow;
  // (no mesh facets on ice caps: on their bright, smooth sheets the LOD node borders showed as long
  // straight seams)
  vec3 nSnow = normalize(mix(N, normalize(nGeo + N), 0.35 * facetK * (1.0 - smoothstep(0.15, 0.45, ice))));
  float snowSteep = mix(realSlope, max(realSlope, 1.0 - nSnow.y), 0.6 * closeK);
  float shed = smoothstep(0.42, 0.62, snowSteep + (worldNoise(wp.xz, 8.0, 115) - 0.5) * 0.18);
  snow *= 1.0 - shed * 0.8;
  snow *= mix(1.0, smoothstep(0.35, 0.75, adaptiveNoise(wp.xz, 14.0, vec2(1.0), 151) + smoothstep(-1.0, -9.0, T) * 0.6), aridity * 0.8);
  // winter forest: dark trees stand out of the snow as a soft continuous wash (no bubble pattern)
  snow *= 1.0 - forestD * mix(0.3, 0.55, crownMask / max(forestD, 1e-3)) * (1.0 - wTundra);
  // Ice caps and glaciers: the baked mask is ~10 km per texel, so up close its bilinear edge read as a
  // flat pale-blue blob. Give it a painted lobed margin (warped, anti-aliased), a dusky moraine rim,
  // and a lit, crevassed surface that follows the relief like the snow does.
  float iceWarp = (adaptiveNoise(wp.xz, 26.0, vec2(1.0), 181) - 0.5) * 0.34 + (worldNoise(wp.xz, 4.0, 183) - 0.5) * 0.22;
  float iceArg = ice + iceWarp * smoothstep(0.02, 0.2, ice) * smoothstep(0.98, 0.8, ice) + snowN * 0.03;
  float iceAA = max(fwidth(iceArg) * 0.8, 0.035);   // a soft snowy margin, not a cut shoreline
  float iceM = smoothstep(0.5 - iceAA, 0.5 + iceAA, iceArg) * landNow;
  float moraine = (smoothstep(0.42 - iceAA, 0.49, iceArg) - iceM) * landNow * closeK;
  col = mix(col, mix(col, C(150., 140., 128.), 0.5), moraine * (1.0 - snow) * 0.6);
  snow = max(snow, iceM);
  float kSnow = dot(nSnow, uKeyLightDir) / max(uKeyLightDir.y, 0.1);
  float snowLit = smoothstep(0.42, 0.7, kSnow + (worldNoise(wp.xz, 16.0, 119) - 0.5) * 0.08);
  vec3 snowCol = mix(C(168., 188., 236.), C(252., 252., 250.), snowLit);
  snowCol = mix(snowCol, C(255., 246., 232.), smoothstep(0.95, 1.2, kSnow) * 0.6);   // warm sunlit crest
  // glacier ice: an opaque, raised firn dome (not a glassy pool). The ice mask is read as a low dome
  // height, so the cap is lit from the key light like relief: bright crown, soft cool shade on the far
  // side, pale blue only in the crevasse strokes near the margin up close.
  // (gradient from the cubic mask: the bilinear one kinks at every texel column into straight seams)
  vec2 iceGrad = vec2(0.0);
  if (ice > 0.0) {
    float iE = tkSurfaceSmooth(ll + vec2(texel.x, 0.0)).b, iW = tkSurfaceSmooth(ll - vec2(texel.x, 0.0)).b;
    float iN = tkSurfaceSmooth(ll + vec2(0.0, texel.y)).b, iS = tkSurfaceSmooth(ll - vec2(0.0, texel.y)).b;
    iceGrad = vec2((iE - iW) / dxKm, -(iN - iS) / dzKm) * smoothstep(0.0, 0.06, ice);   // mask change per km, +x east, +z south
  }
  vec3 nDome = normalize(nSnow + vec3(-iceGrad.x, 0.0, -iceGrad.y) * 0.25 * uShadeExag);
  float kDome = dot(nDome, uKeyLightDir) / max(uKeyLightDir.y, 0.1);
  float domeLit = smoothstep(0.35, 1.05, kDome + (worldNoise(wp.xz, 16.0, 119) - 0.5) * 0.06);
  // crevasses: a ridged, isotropic crack network (stretched dashes read as ripples on a lake)
  float crev = smoothstep(0.92, 0.985, 1.0 - abs(2.0 * adaptiveNoise(wp.xz, 22.0, vec2(1.0), 187) - 1.0)) * closeK
             * smoothstep(0.5, 0.62, iceArg) * smoothstep(0.92, 0.7, iceArg);
  vec3 iceCol = mix(C(196., 210., 230.), C(250., 251., 252.), domeLit);
  iceCol = mix(iceCol, C(255., 250., 240.), smoothstep(0.95, 1.25, kDome) * 0.5);   // sunlit crown
  iceCol = mix(iceCol, C(140., 176., 216.), crev * 0.38);
  // ablation zone: the outer belt of the cap is old grey-blue ice streaked with dust, the crown firn
  // white; the belt follows the lobed margin, so the cap reads as a glacier, never as a frozen pool
  float abl = smoothstep(0.78, 0.52, iceArg) * (0.75 + 0.5 * worldNoise(wp.xz, 6.0, 191));
  iceCol = mix(iceCol, iceCol * C(214., 214., 212.) * vec3(0.96, 1.0, 1.04), clamp(abl, 0.0, 1.0) * 0.55);
  // firn texture: soft swells so the cap is never a flat sheet (isotropic: streaks read as ripples)
  iceCol *= 0.93 + 0.1 * adaptiveNoise(wp.xz, 30.0, vec2(1.0), 189) + 0.05 * (worldFbm(wp.xz, 3.0, 193) - 0.5);
  // Raised-sheet margin (so the cap never reads as a frozen pool): the cap is shaded as a pillow whose
  // flanks rise over a few km inside the margin — lit, near-white shoulders toward the key light, cool
  // blue-grey ones away from it — and it throws a soft contact shadow onto the land on its shade side.
  float pT = clamp((iceArg - 0.5) / 0.38, 0.0, 1.0);
  float pD = 6.0 * pT * (1.0 - pT) / 0.38;                                    // d pillow / d mask
  vec2 pSlope = iceGrad * pD * 1.6;                                           // km of rise per km
  vec3 nP = normalize(vec3(-pSlope.x, 1.0, -pSlope.y) + (nSnow - vec3(0.0, 1.0, 0.0)) * 0.5);
  float kP = dot(nP, uKeyLightDir) / max(uKeyLightDir.y, 0.1);
  iceCol *= mix(0.8, 1.06, smoothstep(0.35, 1.15, kP));
  iceCol = mix(iceCol, iceCol * C(196., 214., 240.), smoothstep(0.75, 0.3, kP) * 0.6);
  vec2 kXZ = normalize(uKeyLightDir.xz + vec2(1e-4, 0.0));
  float towardLight = smoothstep(0.0, 0.6, dot(normalize(iceGrad + vec2(1e-6, 0.0)), kXZ));
  float iceGn = length(iceGrad) + 1e-4;
  float edgeKm = (iceArg - 0.5) / iceGn;                                      // > 0 inside the cap
  float shW = max(kmpp * 6.0, 1.2);
  float contact = smoothstep(-shW, -shW * 0.05, edgeKm) * (1.0 - iceM) * towardLight * smoothstep(0.05, 0.25, ice) * landNow;
  col *= 1.0 - contact * 0.3;
  col = mix(col, mix(snowCol, iceCol, iceM), snow);

  // ---- beaches / wet line ----
  float aaKm = max(kmpp * 1.2, 0.2);
  float beachW = clamp(kmpp * 2.5, 3.0, 8.0);
  float beach = smoothstep(beachW, beachW * 0.3, shoreKm) * smoothstep(1.0, 0.0, kmpp / 9.0) * smoothstep(-aaKm, aaKm, shoreKm) * (1.0 - snow) * (1.0 - rock);
  col = mix(col, mix(C(232., 210., 150.), C(244., 222., 162.), warm), beach * 0.75);

  // ---- brush strokes anchored to the world ----
  // (large, soft and world-anchored: small stretched strokes read as fish scales at close zoom)
  float brush = adaptiveNoise(wp.xz, 16.0, vec2(1.0, 1.6), 113);
  float brush2 = adaptiveNoise(wp.xz, 48.0, vec2(1.0, 1.0), 127);
  float closeB = smoothstep(2500.0, 600.0, uWidthKm);
  float wash = worldFbm(wp.xz, 2.0, 139);   // ~11 km washes, fixed to the ground
  col *= 1.0 + mix(0.045 * (brush - 0.5) + 0.07 * (brush2 - 0.5), 0.02 * (brush - 0.5) + 0.07 * (wash - 0.5), closeB);

  // ---- M1 hooks: political watercolour + ink (render-political), then the névoa de gesso (render-world2) ----
  col = politicalAlbedo(col, ll, wp.xz, kmpp, landNow);
  col = gessoAlbedo(col, ll, wp.xz, landNow);

  // ---- micro relief up close (≤ ~500 km, down to the 50 km floor): a procedural bump from
  // scale-adaptive noise (features ~20 px, so it never shimmers or pops) tilts the shading normal,
  // so slopes keep a hand-sculpted texture instead of broad flat facets of the ~10 km height data.
  float closeM = smoothstep(520.0, 140.0, uWidthKm) * landNow * (1.0 - snow * 0.6);
  if (closeM > 0.0) {
    float epsKm = max(kmpp * 4.0, 0.02);
    float m0 = adaptiveNoise(wp.xz, 20.0, vec2(1.0), 191);
    float mx = adaptiveNoise(wp.xz + vec2(epsKm, 0.0), 20.0, vec2(1.0), 191);
    float mz = adaptiveNoise(wp.xz + vec2(0.0, epsKm), 20.0, vec2(1.0), 191);
    float rough = mix(0.35, 1.0, clamp(roughnessKm(ll) / 0.25, 0.0, 1.0)) * mix(1.0, 0.5, aridity * (1.0 - rock));
    vec2 gm = vec2(mx - m0, mz - m0) / epsKm * (20.0 * kmpp);   // per feature size: ~unitless slope
    N = normalize(N + vec3(-gm.x, 0.0, -gm.y) * 0.32 * rough * closeM);
  }

  // ---- lighting: studio key from NW (always), banded, × real sun ----
  vec3 sunD = sunDirAt(ll);
  float day = daylightAt(ll);
  float keyL = dot(N, uKeyLightDir);
  // Imhof hillshade dominates far away (crisp 2′ relief), geometric light up close
  float far = smoothstep(1500.0, 9000.0, uWidthKm);
  float keyShade = mix(keyL / max(uKeyLightDir.y, 0.1), hill, far * 0.8 * landNow);
  // soft bands (hand-painted)
  float b = keyShade * 3.0;
  float bq = (floor(b) + smoothstep(0.3, 0.7, fract(b))) / 3.0;
  keyShade = mix(keyShade, bq, mix(0.4, 0.18, closeK));
  // ice sheets are bright: their shaded flanks stay pale (a deep lilac shade on a smooth cap read as
  // the dark water of a lake); the crown keeps its full light
  keyShade = mix(keyShade, max(keyShade, 0.72 + 0.28 * keyShade), iceM * 0.75);
  float cav = sat01(1.0 - curv * 35.0 * landNow);
  float ridge = sat01(-curv * 30.0) * landNow;

  float sunL = max(dot(N, sunD), 0.0);
  float sunElev = sunD.y;
  // low sun = warm gold (never red), high sun = soft white
  vec3 sunTint = mix(C(255., 192., 118.), C(255., 248., 236.), smoothstep(0.02, 0.4, sunElev));
  vec3 shadowTint = C(120., 138., 196.);
  float lit = mix(0.55, 1.12, sat01(keyShade * 0.85)) * mix(0.9, 1.06, sat01(sunL * 1.3));
  vec3 dayLight = mix(shadowTint * 0.85, sunTint * 1.05, sat01(lit - 0.45)) * lit * 1.12;
  dayLight *= mix(0.86, 1.0, cav);
  dayLight += ridge * 0.12 * sunTint;

  // night: blue-violet moonlight, relief still readable
  vec3 nightLight = C(66., 78., 140.) * mix(0.32, 1.3, sat01(keyShade * keyShade));
  // twilight passes through a soft violet-gold mid tone instead of blue × orange (which read as a red strip)
  float dayS = smoothstep(0.0, 1.0, day);
  vec3 lightC = mix(nightLight, dayLight, dayS);
  // warm-gold terminator glow on the lit side of the line (fades to nothing under the day lock)
  float term = smoothstep(-0.03, 0.02, sunElev) * smoothstep(0.1, 0.02, sunElev) * (1.0 - uDayLock);
  lightC += C(255., 196., 112.) * term * 0.09;

  // cloud shadows (atmosphere fills uCloudShadow)
  float cs = texture(uCloudShadow, worldUv(wp.xz) + uCloudShadowOffset).r * uCloudShadowStrength;
  lightC *= 1.0 - cs * 0.6 * day;

  vec3 landCol = col * lightC;
  landCol = politicalLit(landCol, ll, wp.xz, kmpp, landNow, day);
  // rim light when tilted (miniature feel)
  float rim = pow(1.0 - sat01(dot(N, V)), 3.0) * smoothstep(0.1, 0.6, uTilt);
  landCol += rim * mix(C(80., 90., 150.), C(255., 214., 160.), day) * 0.22 * landNow;

  // ---- sea (temporary flat stylized sea until the water layer exists) / seabed ----
  float hSea = hC;
  vec3 seaCol;
  if (uWaterLayer < 0.5) {
    float depth = sat01(-hSea / 5.0);
    float shelf = smoothstep(-0.25, -0.02, hSea);
    seaCol = mix(C(32., 78., 160.), C(22., 50., 118.), smoothstep(0.2, 0.9, depth));
    seaCol = mix(seaCol, C(34., 150., 178.), smoothstep(0.6, 1.0, shelf) * 0.8);
    seaCol = mix(seaCol, C(70., 196., 196.), smoothstep(-0.06, -0.005, hSea) * 0.6);
    float coastGlow = smoothstep(-30.0, 0.0, coastKm);
    seaCol = mix(seaCol, C(64., 184., 200.), coastGlow * 0.35);
    // painterly wash
    seaCol *= 0.94 + 0.08 * brush2 + 0.05 * brush;
    // a quiet white rim at the coast (water owner replaces with animated foam)
    float rw = max(kmpp * 1.6, 1.5);
    float rimW = smoothstep(-rw, -rw * 0.4, coastKm) * (1.0 - smoothstep(-rw * 0.15, 0.0, coastKm));
    seaCol = mix(seaCol, C(236., 248., 246.), rimW * 0.5);
    float seaDay = mix(0.34, 1.0, day);
    seaCol *= mix(C(90., 100., 170.), mix(sunTint, vec3(1.0), 0.6), day) * seaDay * 1.08;
    seaCol += C(255., 196., 120.) * term * 0.03;
    seaCol *= 1.0 - cs * 0.45 * day;
  } else {
    // seabed for the water layer to show through in the shallows
    vec3 sand = C(214., 196., 150.);
    vec3 deep = C(54., 74., 96.);
    seaCol = mix(sand, deep, smoothstep(-0.02, -1.2, hSea));
    seaCol *= lightC;
    // Coarse coastal triangles (lower-resolution LOD on phones / dynamic resolution) can rise above the
    // sea plane (y = 0) where the SDF already says sea: the sea layer cannot cover them and the seabed
    // sand would show as stair-stepped blocks. Paint them as the sea layer's turquoise shallows + foam.
    // (the sea plane is now pulled ~1.5–3 px toward the camera and covers small protrusions itself,
    // seen through its translucent shallows: painting those turquoise showed as cyan mesh-cell blocks)
    float raised = smoothstep(kmpp * 2.0, kmpp * 4.0 + 0.004 * uExaggeration, wp.y);
    if (raised > 0.0) {
      vec3 oc = oceanAt(ll);
      vec3 turq = mix(C(64., 156., 178.), C(38., 212., 204.), smoothstep(2.0, 16.0, oc.x));
      vec3 seaL = mix(C(78., 92., 168.) * 0.5, mix(sunTint, vec3(1.0), 0.5), day);
      vec3 shallow = mix(seaCol, turq * seaL * 0.86, 0.88);
      float rwF = max(kmpp * 1.6, 1.0);
      shallow = mix(shallow, C(246., 255., 252.) * seaL, smoothstep(-rwF, -rwF * 0.2, coastKm) * 0.35);
      seaCol = mix(seaCol, shallow, raised);
    }
  }
  // lakes
  float lake = smoothstep(aaKm, -aaKm, shoreKm) * landNow;
  vec3 lakeCol = mix(C(52., 140., 190.), C(40., 100., 168.), sat01(-shoreKm / 12.0)) * mix(lightC, vec3(1.0), 0.25);

  float landA = smoothstep(-aaKm, aaKm, coastKm);
  vec3 outCol = mix(seaCol, landCol, landA);
  outCol = mix(outCol, uWaterLayer < 0.5 ? lakeCol : outCol, lake);

  // ---- dissolve into the Iomar beyond the crop ----
  float edge = max(smoothstep(TK_LAT_NORTH - 1.5, TK_LAT_NORTH + 3.5, ll.y), smoothstep(TK_LAT_SOUTH + 1.5, TK_LAT_SOUTH - 5.0, ll.y));
  outCol = mix(outCol, uIomar * (0.85 + 0.3 * brush2), edge);

  gl_FragColor = vec4(outCol, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;
