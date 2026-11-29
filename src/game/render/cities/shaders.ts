/**
 * City miniature shaders (render-world2). FIXED world size: every vertex is placed in km around the
 * settlement anchor; only heights follow the relief exaggeration (contract fixedSizeWorldPos).
 * Anchors and civ colours live in a small float texture (tSlots, eased on the CPU) so moving band
 * camps and colour changes never rebuild the instance buffers.
 */
import { LUME_GLSL, LUME_TAIL } from "../lume/glsl";

const SLOTS_GLSL = /* glsl */ `
uniform sampler2D tSlots;   // RGBA32F, 2 texels per slot, 256 slots per row
vec4 slotTexel(float slot, int k) {
  int s = int(slot + 0.5);
  return texelFetch(tSlots, ivec2((s % 256) * 2 + k, s / 256), 0);
}
// Nearest wrap copy of an anchor to the camera (cities are point-like: one copy is enough).
vec2 nearestCopy(vec2 xz) { xz.x += TK_W * floor((uCameraPos.x - xz.x) / TK_W + 0.5); return xz; }
vec3 cityC(float r, float g, float b) { return srgb2lin(vec3(r, g, b) / 255.0); }
// Unexplored land lies under the cloud sea (fog layer); near its margins towns sink into its violet half-shade.
const vec3 CITY_FOG_SHADE = vec3(0.5, 0.48, 0.64);
// Shared painted lighting for the miniatures (same studio key + real sun as the monuments).
vec3 cityLight(vec3 N, vec2 ll, out float day) {
  day = daylightAt(ll);
  vec3 sun = sunDirAt(ll);
  vec3 Ls = normalize(vec3(sun.x, max(sun.y, 0.08), sun.z));
  float lk = 0.5 + 0.5 * dot(N, normalize(uKeyLightDir));
  float hemi = 0.5 + 0.5 * N.y;
  float ls = max(dot(N, Ls), 0.0);
  float lam = 0.52 * lk + 0.3 * hemi + 0.42 * ls * day;
  lam = mix(lam, floor(lam * 4.0 + 0.5) / 4.0, 0.3);
  vec3 lightC = mix(cityC(82., 94., 168.), cityC(255., 242., 220.), day);
  vec3 amb = mix(cityC(40., 40., 84.), cityC(78., 84., 120.), day);
  return amb + lightC * lam;
}
`;

// ---------------------------------------------------------------------------------------------
// Buildings (box + round kits share these shaders; uKit selects the kit)
// ---------------------------------------------------------------------------------------------

export const BUILD_VERT = LUME_GLSL + SLOTS_GLSL + /* glsl */ `
uniform float uKit;          // 0 box, 1 round
attribute float aRole;
attribute vec2 aUv;
attribute vec4 iA;           // dx, dz (km from anchor), rot, slot
attribute vec4 iB;           // w, d, h, roofH (km; h/roofH real km)
attribute vec4 iC;           // mat, shape, stilt (real km), seed
attribute vec4 iD;           // bornAt, diesAt (uAnimTime s), style, 0
varying vec3 vWorld;
varying vec3 vLocal;
varying vec2 vUv;
varying vec2 vLL;
flat varying vec4 vMat;      // mat, shape, style, seed
flat varying vec3 vCiv;
flat varying float vRole;
varying float vGrow;
flat varying vec4 vDim;      // w, d, h, roofH

const float RISE_S = 2.4;

void main() {
  vec4 s0 = slotTexel(iA.w, 0);
  vec4 s1 = slotTexel(iA.w, 1);
  float t = uAnimTime;
  float grow = clamp((t - iD.x) / RISE_S, 0.0, 1.0);
  float die = clamp((t - iD.y) / 1.6, 0.0, 1.0);
  if (t < iD.x || die >= 1.0 || s0.z < 0.5) { gl_Position = vec4(0.0, 0.0, -2.0, 1.0); return; }
  float role = aRole;
  float w = iB.x, d = iB.y, h = iB.z, roofH = iB.w;
  float stilt = iC.z;
  // roof appears at the end of the rise
  float roofP = smoothstep(0.72, 1.0, grow);
  vec3 p = position;
  vec3 L;
  if (uKit < 0.5) {
    if (role > 2.5) {
      L = vec3(p.x * w, (p.y + 1.0) * stilt, p.z * d);
    } else {
      float y = role < 0.5 ? (p.y > 0.5 ? stilt + h : stilt - 0.03) : stilt + h + (role > 1.5 ? roofH * roofP : 0.0);
      L = vec3(p.x * w, y, p.z * d);
    }
  } else {
    if (role < 0.5) {
      L = vec3(p.x * w, p.y > 0.5 ? h : -0.03, p.z * d);
    } else {
      int shape = int(iC.y + 0.5);
      // ring radius / height fraction by role and shape: eave, ring1, ring2, apex
      float r, yf;
      int k = role < 1.5 ? 0 : role > 4.5 ? 2 : role > 3.5 ? 1 : 3;
      if (shape == 0) { r = k == 0 ? 0.58 : k == 1 ? 0.38 : k == 2 ? 0.18 : 0.0; yf = k == 0 ? 0.0 : k == 1 ? 0.35 : k == 2 ? 0.68 : 1.0; }
      else if (shape == 1) { r = k == 0 ? 0.54 : k == 1 ? 0.48 : k == 2 ? 0.3 : 0.0; yf = k == 0 ? 0.0 : k == 1 ? 0.48 : k == 2 ? 0.86 : 1.0; }
      else { r = k == 0 ? 0.56 : k == 1 ? 0.56 : k == 2 ? 0.44 : 0.0; yf = k == 0 ? 0.0 : k == 1 ? 0.55 : k == 2 ? 0.55 : 0.2; }
      L = vec3(p.x * r * w, h + yf * roofH * roofP, p.z * r * d);
    }
  }
  // dying parts sink into the ground
  L.y *= 1.0 - die;
  float c = cos(iA.z), s = sin(iA.z);
  vec2 xz = vec2(L.x * c - L.z * s, L.x * s + L.z * c);
  vec2 centre = nearestCopy(s0.xy) + iA.xy;
  float gy = max(groundY(centre), 0.0);
  vec3 world = vec3(centre.x + xz.x, gy + L.y * uExaggeration, centre.y + xz.y);
  vWorld = world;
  vLocal = vec3(p.x, L.y, p.z);
  vUv = aUv;
  vLL = xzToLonLat(centre);
  vMat = vec4(iC.x, iC.y, iD.z, iC.w);
  vCiv = s1.rgb;
  vRole = role;
  vGrow = grow;
  vDim = iB;
  gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);
}
`;

export const BUILD_FRAG = LUME_GLSL + SLOTS_GLSL + /* glsl */ `
uniform float uKit;
varying vec3 vWorld;
varying vec3 vLocal;
varying vec2 vUv;
varying vec2 vLL;
flat varying vec4 vMat;
flat varying vec3 vCiv;
flat varying float vRole;
varying float vGrow;
flat varying vec4 vDim;

float h21(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }

vec3 styleWall(int st) {
  if (st == 0) return cityC(224., 180., 126.);   // adobe
  if (st == 1) return cityC(240., 226., 198.);   // timber (lime-washed panels)
  if (st == 2) return cityC(182., 140., 88.);    // stilts (bamboo, woven)
  if (st == 3) return cityC(178., 172., 162.);   // stone
  if (st == 4) return cityC(222., 200., 160.);   // hide / felt
  return cityC(218., 190., 120.);                // reed
}
vec3 styleRoof(int st) {
  if (st == 0) return cityC(198., 152., 104.);
  if (st == 1) return cityC(176., 112., 68.);
  if (st == 2) return cityC(198., 166., 100.);
  if (st == 3) return cityC(108., 112., 130.);
  if (st == 4) return cityC(206., 176., 132.);
  return cityC(206., 176., 100.);
}

void main() {
  int mat = int(vMat.x + 0.5);
  int st = int(vMat.z + 0.5);
  float seed = vMat.w;
  bool wall = vRole < 0.5;
  bool leg = vRole > 2.5 && vRole < 3.5 && uKit < 0.5;
  bool roof = !wall && !leg;
  // ---- growth: walls rise inside a timber scaffold; roof comes last ----
  float built = vGrow * 1.18 - 0.08;
  bool scaffold = false;
  if (vGrow < 1.0) {
    if (roof && vGrow < 0.72) discard;
    float fy = wall ? vUv.y : 0.0;
    if (wall && fy > built) {
      float fu = fract(vUv.x * (uKit < 0.5 ? 5.0 : 9.0));
      float fv = fract(fy * 4.0);
      float diag = abs(fract(vUv.x * 5.0 + fy * 4.0) - 0.5);
      if (fu > 0.16 && fv > 0.14 && diag > 0.06) discard;
      scaffold = true;
    }
  }
  vec3 N = normalize(cross(dFdx(vWorld), dFdy(vWorld)));
  vec3 V = normalize(uCameraPos - vWorld);
  if (dot(N, V) < 0.0) N = -N;
  float day;
  vec3 light = cityLight(N, vLL, day);
  float night = 1.0 - day;
  float detail = fixedSizeDetail(0.06, vWorld);
  vec3 civ = srgb2lin(vCiv);
  float faceLen = abs(vLocal.z) > 0.49 ? vDim.x : vDim.y;   // box face length (km)
  float u = vUv.x;
  float v = vUv.y;
  vec3 base;
  vec3 emit = vec3(0.0);
  float windows = 0.0;   // 1 = this wall can carry windows
  if (leg) {
    base = cityC(112., 80., 50.);
  } else if (mat == 1) {
    // palisade: sharpened stakes
    float stakes = fract(u * faceLen / 0.05);
    if (wall && v > 0.78 && abs(stakes - 0.5) * 2.0 > (1.0 - v) / 0.22) discard;
    base = mix(cityC(118., 80., 48.), cityC(150., 106., 64.), step(0.5, stakes));
  } else if (mat == 2 || mat == 6) {
    // dressed stone: courses + crenellations on top
    float course = step(0.9, fract(v * 4.0)) + step(0.94, fract(u * faceLen / 0.08 + floor(v * 4.0) * 0.5));
    if (wall && mat == 2 && v > 0.84 && fract(u * faceLen / 0.09) < 0.45) discard;
    base = mix(cityC(204., 192., 170.), cityC(164., 152., 134.), clamp(course, 0.0, 1.0) * detail * 0.6);
    if (roof && mat == 6) base = int(vMat.y + 0.5) == 2 ? cityC(188., 176., 156.) : mix(styleRoof(st), civ, 0.6);
    windows = mat == 6 ? 0.5 : 0.0;
  } else if (mat == 3) {
    // the Nume's temple / spires: white marble drum, gold roof
    if (roof) {
      base = lumeGoldLeaf(N, V, vLL, 0.3, seed);
      emit += LUME_GOLD * 0.35 * night;
    } else {
      base = cityC(244., 236., 222.);
      float pil = step(0.7, fract(u * 12.0));
      base *= 1.0 - 0.12 * pil * detail;
      windows = 0.4;
    }
  } else if (mat == 5) {
    // hide tent: tan with a painted band in the civ colour and a sooty smoke hole
    base = styleWall(4);
    float yf = clamp((vLocal.y - vDim.z) / max(vDim.w, 1e-4), 0.0, 1.0);
    base = mix(base, mix(base, civ, 0.75), smoothstep(0.18, 0.2, yf) * (1.0 - smoothstep(0.32, 0.34, yf)));
    base = mix(base, cityC(70., 52., 40.), smoothstep(0.82, 0.9, yf));
    base *= 0.92 + 0.12 * h21(floor(vec2(u * 10.0, yf * 4.0)) + seed);
  } else if (mat == 4 || mat == 7) {
    // shrine / palace: white walls, civ roof, gold trim under the eaves
    base = wall ? cityC(242., 232., 212.) : mix(styleRoof(st), civ, 0.72);
    if (wall && v > 0.86) base = lumeGoldLeaf(N, V, vLL, 0.4, seed) * 0.9;
    windows = 1.0;
  } else {
    // houses by style
    if (wall) {
      base = styleWall(st);
      if (st == 1) {
        // half-timbering
        float beam = step(1.0 - 0.1, fract(u * faceLen / 0.12)) + step(0.45, v) * step(v, 0.53);
        base = mix(base, cityC(104., 68., 44.), clamp(beam, 0.0, 1.0) * detail);
      } else if (st == 3) {
        float course = step(0.88, fract(v * 3.0)) + step(0.93, fract(u * faceLen / 0.07 + floor(v * 3.0) * 0.5));
        base *= 1.0 - 0.18 * clamp(course, 0.0, 1.0) * detail;
      } else if (st == 2 || st == 5) {
        base *= 0.9 + 0.12 * step(0.5, fract(u * faceLen / 0.03 + v * 2.0));
      }
      base *= 0.94 + 0.1 * h21(vec2(seed * 31.0, floor(u * 3.0)));
      windows = st == 4 || st == 5 ? 0.35 : 1.0;
    } else {
      float hr = h21(vec2(seed * 53.0, 7.0));
      float tint = (st == 0 ? 0.22 : 0.4) + 0.3 * hr;
      base = mix(styleRoof(st), civ, tint);
      base *= 0.86 + 0.26 * h21(vec2(seed * 29.0, 11.0));
      // tiles / thatch rows
      base *= 0.9 + 0.12 * step(0.5, fract(v * 7.0)) * detail;
      base *= 0.92 + 0.14 * h21(vec2(seed * 17.0, 3.0));
    }
  }
  if (scaffold) base = cityC(160., 112., 66.);
  vec3 col = base * light;
  // baked ambient occlusion: walls darken toward their foot, roofs toward the eaves
  if (wall && !scaffold) col *= 0.62 + 0.38 * smoothstep(0.0, 0.7, v);
  if (roof && mat != 3) col *= 0.82 + 0.18 * smoothstep(0.0, 0.6, clamp((vLocal.y - vDim.z) / max(vDim.w, 1e-4), 0.0, 1.0));
  if (mat == 3 && roof) col = base * (0.55 + 0.6 * light);

  // ---- candle-lit windows at night ----
  if (wall && windows > 0.0 && !scaffold) {
    float rows = max(1.0, floor(vDim.z / 0.016 + 0.5));
    float cols = max(1.0, floor(faceLen / 0.14));
    vec2 g = vec2(u * cols, v * rows);
    vec2 cell = floor(g);
    vec2 fr = fract(g);
    float win = step(0.34, fr.x) * step(fr.x, 0.66) * step(0.28, fr.y) * step(fr.y, 0.72);
    float lit = step(1.0 - 0.55 * windows, h21(cell + seed * 13.7 + floor(vLocal.z * 2.0) * 7.0));
    float flick = 0.82 + 0.18 * sin(uAnimTime * (5.0 + 3.0 * h21(cell + seed)) + h21(cell) * 40.0);
    vec3 candle = cityC(255., 176., 92.) * 4.0;
    float near = detail;
    float far = 0.55 * windows;   // sub-pixel windows: average glow instead of shimmering specks
    float glow = mix(far, win * lit, near) * night * flick;
    col = mix(col, col * 0.4, win * near * (1.0 - night) * 0.6);   // dark panes by day
    emit += candle * glow;
  }
  vec3 outC = col + emit;
  // unexplored: under the cloud sea (no lights leak through its fraying margin)
  float g = gessoAt(vLL);
  outC = mix(outC, col * CITY_FOG_SHADE, g);
  gl_FragColor = vec4(outC, 1.0);
  ${LUME_TAIL}
}
`;

// ---------------------------------------------------------------------------------------------
// Fields: patchwork draped on the relief, colour by season (hemisphere aware), irrigated winter
// crops in hot dry lands, paddies in the wet tropics.
// ---------------------------------------------------------------------------------------------

export const FIELD_VERT = LUME_GLSL + SLOTS_GLSL + /* glsl */ `
attribute vec4 iA;   // dx, dz, rot, slot
attribute vec4 iB;   // w, d, crop, seed
attribute vec4 iD;   // bornAt, diesAt, style, 0
varying vec2 vLL;
varying vec2 vQ;           // local field coords (km), x across furrows
flat varying vec4 vInfo;   // crop, seed, style, w
flat varying vec2 vWD;
varying vec3 vWorld;
void main() {
  vec4 s0 = slotTexel(iA.w, 0);
  float t = uAnimTime;
  float grow = smoothstep(0.0, 1.0, clamp((t - iD.x) / 2.0, 0.0, 1.0));
  float die = clamp((t - iD.y) / 1.5, 0.0, 1.0);
  if (t < iD.x || die >= 1.0 || s0.z < 0.5) { gl_Position = vec4(0.0, 0.0, -2.0, 1.0); return; }
  float k = grow * (1.0 - die);
  vec2 q = position.xz * iB.xy * k;
  float c = cos(iA.z), s = sin(iA.z);
  vec2 xz = nearestCopy(s0.xy) + iA.xy + vec2(q.x * c - q.y * s, q.x * s + q.y * c);
  float gy = groundY(xz) + 0.006 * uExaggeration;
  vec3 world = vec3(xz.x, gy, xz.y);
  vWorld = world;
  vLL = xzToLonLat(xz);
  vQ = position.xz * iB.xy;
  vInfo = vec4(iB.z, iB.w, iD.z, iB.x);
  vWD = iB.xy;
  gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);
}
`;

export const FIELD_FRAG = LUME_GLSL + SLOTS_GLSL + /* glsl */ `
varying vec2 vLL;
varying vec2 vQ;
flat varying vec4 vInfo;
flat varying vec2 vWD;
varying vec3 vWorld;
// smooth piecewise ramp through key colours over a 0..1 phase
vec3 seasonCrop(float ph, int crop) {
  vec3 earth = cityC(132., 96., 66.);
  vec3 sprout = cityC(150., 186., 88.);
  vec3 green = cityC(104., 156., 64.);
  vec3 ripe = crop == 1 ? cityC(226., 204., 118.) : cityC(222., 178., 70.);
  vec3 stubble = cityC(206., 170., 104.);
  if (crop == 3) { // pasture / fallow: green, yellowing in late summer
    return mix(mix(cityC(120., 160., 76.), cityC(176., 170., 92.), smoothstep(0.35, 0.55, ph)), cityC(120., 150., 80.), smoothstep(0.7, 0.95, ph));
  }
  vec3 c = mix(earth, sprout, smoothstep(0.02, 0.14, ph));
  c = mix(c, green, smoothstep(0.14, 0.26, ph));
  if (crop == 2) c = mix(c, cityC(132., 140., 210.), smoothstep(0.24, 0.3, ph) * (1.0 - smoothstep(0.34, 0.4, ph))); // flax in bloom
  c = mix(c, ripe, smoothstep(0.3, 0.44, ph));
  c = mix(c, stubble, smoothstep(0.48, 0.54, ph));
  c = mix(c, earth * 0.92, smoothstep(0.62, 0.74, ph));
  return c;
}
void main() {
  int crop = int(vInfo.x + 0.5);
  float seed = vInfo.y;
  float lat = vLL.y;
  vec3 clim = climateAt(vLL);
  // local season phase 0..1 from the local vernal equinox
  float sd = uSeasonDay + (lat < 0.0 ? 182.5 : 0.0);
  // hot dry lands irrigate in winter (the flood plains sow after the flood): shift half a year
  float hotDry = smoothstep(16.0, 22.0, clim.x) * smoothstep(0.38, 0.2, clim.y);
  float tropic = 1.0 - smoothstep(16.0, 26.0, abs(lat));
  float ph = fract(sd / 365.0 + 0.5 * hotDry + (seed - 0.5) * 0.22);
  vec3 col = seasonCrop(ph, crop);
  // tilled strips: each field is 2–4 strips of slightly different crops / ripeness
  float nStrip = 2.0 + floor(fract(seed * 7.31) * 3.0);
  float sx = (vQ.x / max(vWD.x, 1e-3) + 0.5) * nStrip;
  float sh = fract(sin(floor(sx) * 12.9898 + seed * 78.233) * 43758.5453);
  vec3 alt = seasonCrop(fract(ph + (sh - 0.5) * 0.14), int(mod(float(crop) + floor(sh * 2.0), 4.0)));
  col = mix(col, alt, 0.5 * step(0.4, sh));
  float seam = 1.0 - smoothstep(0.0, 0.08, 0.5 - abs(fract(sx) - 0.5));
  // wet tropics: two paddy cycles a year (flooded, mirror-bright → green → gold)
  if (tropic > 0.0) {
    float pp = fract(sd / 182.5 + seed * 0.1);
    vec3 paddy = mix(cityC(120., 170., 190.), cityC(110., 178., 74.), smoothstep(0.05, 0.25, pp));
    paddy = mix(paddy, cityC(214., 190., 84.), smoothstep(0.6, 0.8, pp));
    paddy = mix(paddy, cityC(120., 170., 190.), smoothstep(0.92, 1.0, pp));
    col = mix(col, paddy, tropic * (1.0 - hotDry));
  }
  // snow in winter
  float snow = snowAt(vLL, uMonth);
  col = mix(col, cityC(240., 242., 248.), smoothstep(0.3, 0.7, snow) * 0.85);
  // furrows and borders (hedges in the temperate north, earth bunds elsewhere)
  float detail = fixedSizeDetail(0.05, vWorld);
  float fur = 0.5 + 0.5 * sin(vQ.x / 0.035 * 6.2831853);
  col *= 1.0 - 0.1 * fur * detail;
  col *= 1.0 - 0.16 * seam * detail;
  float edge = min(vWD.x * 0.5 - abs(vQ.x), vWD.y * 0.5 - abs(vQ.y));
  vec3 hedge = mix(cityC(86., 112., 56.), cityC(150., 120., 84.), hotDry + tropic * 0.5);
  col = mix(col, hedge, (1.0 - smoothstep(0.02, 0.045, edge)) * 0.85 * max(detail, 0.5));
  col *= 0.94 + 0.1 * fract(sin(seed * 91.7) * 4375.5);
  // painted light: the relief's hillshade + day/night
  float day = daylightAt(vLL);
  float hill = mix(1.0, reliefShade(vLL), 0.6);
  vec3 lightC = mix(cityC(70., 82., 150.) * 0.6, cityC(255., 244., 226.) * 1.02, day) * hill;
  vec3 outC = col * lightC;
  outC *= mix(vec3(1.0), CITY_FOG_SHADE, gessoAt(vLL));
  gl_FragColor = vec4(outC, 1.0);
  ${LUME_TAIL}
}
`;

// ---------------------------------------------------------------------------------------------
// Puffs: chimney smoke, camp fires, building dust, the warm night glow over towns
// ---------------------------------------------------------------------------------------------

export const PUFF_VERT = LUME_GLSL + SLOTS_GLSL + /* glsl */ `
attribute vec4 iA;   // dx, dz, slot, kind (0 smoke, 1 fire, 2 dust, 3 glow)
attribute vec4 iB;   // h (real km), size (km), phase, seed
attribute vec4 iD;   // bornAt, diesAt, 0, 0
varying vec2 vCorner;
flat varying float vKind;
varying float vAlpha;
varying float vLife;
varying vec2 vLL;
flat varying float vSeed;
void main() {
  vec4 s0 = slotTexel(iA.z, 0);
  float t = uAnimTime;
  float kind = iA.w;
  vec2 base = nearestCopy(s0.xy) + iA.xy;
  vec2 ll = xzToLonLat(base);
  float day = daylightAt(ll);
  float gy = max(groundY(base), 0.0) + iB.x * uExaggeration;
  float size = iB.y;
  vec3 c = vec3(base.x, gy, base.y);
  float a = 1.0;
  float life = 0.0;
  vec2 wind = uWind.xy * (0.4 + 0.6 * uWind.z);
  if (kind < 0.5) {
    life = fract(t * 0.11 + iB.z);
    c.y += life * 0.11 * uExaggeration;
    c.xz += wind * life * 0.9 + vec2(sin(t * 0.7 + iB.w * 9.0), cos(t * 0.6 + iB.w * 7.0)) * 0.05 * life;
    size *= 0.35 + 1.1 * life;
    a = smoothstep(0.0, 0.12, life) * pow(1.0 - life, 1.4) * 0.5;
  } else if (kind < 1.5) {
    life = fract(t * 0.9 + iB.z);
    c.y += (0.004 + life * 0.02) * uExaggeration;
    c.xz += wind * life * 0.08;
    size *= 1.0 - 0.6 * life;
    a = (1.0 - life) * (0.8 + 0.2 * sin(t * 13.0 + iB.w * 20.0));
  } else if (kind < 2.5) {
    life = clamp((t - iD.x) / 3.2, 0.0, 1.0);
    if (t < iD.x || life >= 1.0) { gl_Position = vec4(0.0, 0.0, -2.0, 1.0); return; }
    c.y += life * 0.03 * uExaggeration;
    c.xz += wind * life * 0.25;
    size *= 0.5 + 1.2 * life;
    a = smoothstep(0.0, 0.1, life) * (1.0 - life) * 0.55;
  } else {
    a = (1.0 - day) * 0.6;
  }
  a *= 1.0 - gessoAt(ll);
  if (t < iD.x - 0.01 && kind > 2.5) a = 0.0;
  if (t > iD.y) a *= 1.0 - clamp((t - iD.y) / 1.5, 0.0, 1.0);
  if (a <= 0.001 || s0.z < 0.5) { gl_Position = vec4(0.0, 0.0, -2.0, 1.0); return; }
  vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
  vec3 up = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
  if (kind > 2.5) { right = vec3(1.0, 0.0, 0.0); up = vec3(0.0, 0.0, 1.0); c.y += 0.02 * uExaggeration; }
  vec3 world = c + (right * position.x + up * position.y) * size;
  vCorner = position.xy;
  vKind = kind;
  vAlpha = a;
  vLife = life;
  vLL = ll;
  vSeed = iB.w;
  gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);
}
`;

export const PUFF_FRAG = LUME_GLSL + SLOTS_GLSL + /* glsl */ `
varying vec2 vCorner;
flat varying float vKind;
varying float vAlpha;
varying float vLife;
varying vec2 vLL;
flat varying float vSeed;
void main() {
  float r = length(vCorner);
  if (r > 1.0) discard;
  float day = daylightAt(vLL);
  vec4 o;
  if (vKind < 0.5 || (vKind > 1.5 && vKind < 2.5)) {
    // soft lumpy puff, lit from the key light side
    float lump = 0.82 + 0.18 * sin(vCorner.x * 5.0 + vSeed * 30.0) * sin(vCorner.y * 4.0 + vLife * 6.0);
    float m = smoothstep(1.0, 0.25, r * (1.0 / lump));
    float lit = 0.75 + 0.25 * dot(normalize(vec2(-0.6, 0.6)), vCorner);
    vec3 smoke = vKind < 0.5 ? mix(cityC(70., 76., 112.), cityC(236., 232., 226.), day) : mix(cityC(80., 70., 80.), cityC(214., 186., 140.), day);
    vec3 c = smoke * lit;
    float a = m * vAlpha;
    o = vec4(c * a, a);
  } else if (vKind < 1.5) {
    // flame: white-gold core, ember rim (additive)
    float m = smoothstep(1.0, 0.0, r);
    vec3 c = mix(cityC(255., 96., 24.), cityC(255., 226., 150.), m * m) * 4.0;
    o = vec4(c * m * vAlpha, 0.0);
  } else {
    // warm night glow over the town (additive, faint)
    float m = exp(-r * r * 3.0) * (1.0 - r);
    o = vec4(cityC(255., 170., 96.) * m * vAlpha * 0.9, 0.0);
  }
  gl_FragColor = o;
  ${LUME_TAIL}
}
`;
