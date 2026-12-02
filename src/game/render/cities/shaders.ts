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
attribute vec4 iD;           // bornAt, diesAt (uAnimTime s), style, lift (real km above the ground)
varying vec3 vWorld;
varying vec3 vLocal;
varying vec2 vUv;
varying vec2 vLL;
flat varying vec4 vMat;      // mat, shape, style, seed
flat varying vec3 vCiv;
flat varying float vRole;
varying float vGrow;
flat varying vec4 vDim;      // w, d, h, roofH
flat varying float vLight;   // night-light budget of the town
flat varying float vSiege;    // M2a-2 siege damage of the town walls 0..1 (slot s0.z = 1 + damage)

const float RISE_S = 2.4;
// Depth pull toward the camera (in px of view distance): a little more than the river ribbons' own
// pull, so a ribbon passing beside a town never paints over its houses, bridges or walls.
const float CITY_PULL_PX = 11.0;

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
  int matI = int(iC.x + 0.5);
  if (uKit < 0.5) {
    if (matI == 8 && role > 2.5) {
      // banner pole: all six legs collapse onto one thin pole at the hoist, up to the cloth's top
      vec2 lo = vec2(p.x - floor(p.x * 2.5 + 0.5) / 2.5, p.z - floor(p.z * 2.5 + 0.5) / 2.5) / 0.05;
      L = vec3(-0.5 * w + lo.x * 0.007, (p.y + 1.0) * (stilt + h), lo.y * 0.007);
    } else if (role > 2.5) {
      L = vec3(p.x * w, (p.y + 1.0) * stilt, p.z * d);
    } else if (matI == 8) {
      // cloth: flutters in the wind, more toward the free end (a boat's sail only bellies)
      float y = role < 0.5 ? (p.y > 0.5 ? stilt + h : stilt) : stilt + h;
      float fx = p.x + 0.5;
      float sail = iC.y;
      float wave = sin(uAnimTime * 5.5 - fx * 7.0 + iC.w * 40.0) * (1.0 - sail) + sail * 0.6;
      L = vec3(p.x * w * (1.0 - 0.08 * (1.0 - sail) * fx * (0.5 + 0.5 * sin(uAnimTime * 3.1 + iC.w * 9.0))), y, p.z * d + wave * fx * w * 0.16 * (1.0 + uWind.z));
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
  // M2a-2 walls under siege: wall segments and towers break down one by one as the damage grows (each
  // part keeps a rubble stump), and on the fall the rest crumbles with a shudder
  float siege = clamp(s0.z - 1.0, 0.0, 1.0);
  vSiege = siege;
  if (siege > 0.0 && (matI == 2 || matI == 6)) {
    float hp = fract(sin(iC.w * 91.7 + 3.1) * 43758.5453);
    float brk = smoothstep(hp * 0.85, hp * 0.85 + 0.12, siege);
    float shud = siege > 0.97 ? sin(uAnimTime * 37.0 + iC.w * 50.0) * 0.004 * (1.0 - brk) : 0.0;
    L.y *= 1.0 - 0.78 * brk;
    L.x += shud;
  }
  // dying parts sink into the ground
  L.y *= 1.0 - die;
  float c = cos(iA.z), s = sin(iA.z);
  vec2 xz = vec2(L.x * c - L.z * s, L.x * s + L.z * c);
  vec2 centre = nearestCopy(s0.xy) + iA.xy;
  float gy = max(groundY(centre), 0.0);
  vec3 world = vec3(centre.x + xz.x, gy + (L.y + iD.w) * uExaggeration, centre.y + xz.y);
  vWorld = world;
  vec3 toCam = uCameraPos - world;
  float dist = length(toCam);
  world += toCam / dist * min(dist * uPxAngle * CITY_PULL_PX, dist * 0.2);
  vLocal = vec3(p.x, L.y, p.z);
  vUv = aUv;
  vLL = xzToLonLat(centre);
  vMat = vec4(iC.x, iC.y, iD.z, iC.w);
  vCiv = s1.rgb;
  vRole = role;
  vGrow = grow;
  vDim = iB;
  vLight = s0.w;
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
flat varying float vLight;
flat varying float vSiege;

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

vec3 styleRoofAlt(int st) {
  if (st == 0) return cityC(238., 226., 204.);   // lime-washed terraces
  if (st == 1) return cityC(204., 166., 96.);    // golden thatch
  if (st == 2) return cityC(150., 120., 72.);    // palm thatch
  if (st == 3) return cityC(84., 86., 104.);     // dark slate
  if (st == 4) return cityC(170., 140., 104.);   // smoked felt
  return cityC(186., 160., 92.);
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
    base = mat == 8 ? cityC(86., 60., 40.) : mat == 11 ? cityC(96., 70., 46.) : mat == 10 ? cityC(196., 186., 166.) : cityC(112., 80., 50.);
  } else if (mat == 8) {
    // banner: the civ colour with a gold hem at the hoist and the free end (sails: undyed canvas, civ band)
    float sail = vMat.y;
    if (sail > 0.5) {
      base = mix(cityC(238., 228., 204.), civ, step(0.38, v) * step(v, 0.62) * 0.85);
    } else {
      base = civ * 1.08;
      float hem = step(u, 0.07) + step(0.93, u);
      base = mix(base, LUME_GOLD * 0.55 + 0.25, clamp(hem, 0.0, 1.0) * 0.8);
      base = mix(base, base * 0.7, step(0.46, v) * step(v, 0.54) * 0.6);
    }
  } else if (mat == 9) {
    // market stall: striped awning over a timber counter
    if (roof) {
      float hue = h21(vec2(seed * 71.0, 5.0));
      vec3 c1 = hue < 0.25 ? cityC(206., 64., 52.) : hue < 0.5 ? cityC(52., 102., 186.) : hue < 0.75 ? cityC(226., 172., 40.) : cityC(64., 150., 92.);
      base = mix(cityC(246., 238., 222.), c1, step(0.5, fract(u * 5.0)));
    } else {
      base = cityC(140., 98., 60.);
    }
  } else if (mat == 10) {
    // plain dressed masonry (bridges, quays, chimneys, gatehouses)
    float course = step(0.9, fract(v * 3.0)) + step(0.94, fract(u * faceLen / 0.07 + floor(v * 3.0) * 0.5));
    base = mix(cityC(222., 210., 186.), cityC(176., 164., 146.), clamp(course, 0.0, 1.0) * detail * 0.6);
    if (roof) base = cityC(200., 190., 172.);
  } else if (mat == 11) {
    // pier deck: planks
    base = mix(cityC(150., 108., 66.), cityC(124., 88., 54.), step(0.5, fract(u * faceLen / 0.02)));
  } else if (mat == 12) {
    // boat hull: tarred wood, a civ stripe at the gunwale
    base = cityC(92., 62., 42.);
    if (wall) base = mix(base, civ, step(0.7, v) * 0.9);
    if (roof) base = cityC(150., 110., 70.);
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
      // gilded but matte-ish by day (a lit lamp only at night: no bloom halo at noon)
      base = lumeGoldLeaf(N, V, vLL, 0.55, seed) * mix(0.6, 1.0, night);
      emit += LUME_GOLD * 0.35 * night * night;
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
      // each house picks one of the style's roof materials, lightly dyed with the realm's colour
      float pick = h21(vec2(seed * 19.0, 2.0));
      vec3 rc = styleRoof(st);
      if (pick > 0.55) rc = styleRoofAlt(st);
      float tint = (st == 0 ? 0.1 : 0.18) + 0.2 * hr;
      base = mix(rc, civ, tint);
      base *= 0.86 + 0.26 * h21(vec2(seed * 29.0, 11.0));
      // tiles / thatch rows
      base *= 0.9 + 0.12 * step(0.5, fract(v * 7.0)) * detail;
      base *= 0.92 + 0.14 * h21(vec2(seed * 17.0, 3.0));
    }
  }
  if (scaffold) base = cityC(160., 112., 66.);
  vec3 col = base * light;
  // painted ink edges on the vertical corners of box walls (crisp miniature silhouettes)
  if (wall && uKit < 0.5 && !scaffold) {
    float ce = min(u, 1.0 - u) * faceLen;
    col *= 1.0 - 0.22 * (1.0 - smoothstep(0.004, 0.012, ce)) * detail;
  }
  // baked ambient occlusion: walls darken toward their foot, roofs toward the eaves
  if (wall && !scaffold) col *= 0.62 + 0.38 * smoothstep(0.0, 0.7, v);
  if (roof && mat != 3) col *= 0.82 + 0.18 * smoothstep(0.0, 0.6, clamp((vLocal.y - vDim.z) / max(vDim.w, 1e-4), 0.0, 1.0));
  if (mat == 3 && roof) col = min(base * (0.5 + 0.45 * light), vec3(mix(0.82, 4.0, night)));
  // ---- M2a-2 siege: jagged cracks spreading over the walls and towers, soot, embers glowing in them ----
  if (vSiege > 0.0 && (mat == 2 || mat == 6) && !scaffold) {
    float cu = u * max(faceLen / 0.05, 1.0);
    float jag = sin(v * 23.0 + seed * 40.0) * 0.18 + sin(v * 57.0 + seed * 13.0) * 0.07;
    float lane = abs(fract(cu * 0.5 + jag) - 0.5);
    float reach = smoothstep(0.0, 1.0, vSiege * 1.4 - h21(vec2(floor(cu * 0.5 + jag), seed * 7.0)) * 0.7);
    float crack = (1.0 - smoothstep(0.015, 0.04, lane)) * step(1.0 - reach, v + 0.15) * reach;
    col *= 1.0 - 0.75 * crack;
    col *= 1.0 - 0.35 * vSiege * (1.0 - smoothstep(0.2, 0.9, v)) * h21(vec2(floor(cu * 3.0), seed));   // soot
    col += vec3(1.0, 0.36, 0.08) * crack * smoothstep(0.4, 0.9, vSiege) * (0.25 + 0.75 * night) * 0.6;
  }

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
    // sub-pixel windows: a dim average glow instead of shimmering specks; the town's light budget
    // keeps dense regions from merging into one blown-out mass
    // only some houses are awake: a lit house shows one warm band of windows, the others stay dark
    float awake = mat == 4 || mat == 7 ? 1.0 : step(0.62, h21(vec2(seed * 41.0, 3.0)));
    float band = smoothstep(0.2, 0.3, v) * (1.0 - smoothstep(0.62, 0.72, v));
    float far = 0.38 * windows * awake * band;
    float glow = mix(far, win * lit, near) * night * flick * mix(vLight, 1.0, near * 0.6);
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
  if (crop == 2) c = mix(c, cityC(150., 146., 196.), 0.55 * smoothstep(0.24, 0.3, ph) * (1.0 - smoothstep(0.34, 0.4, ph))); // flax in bloom (a lilac haze over green)
  c = mix(c, ripe, smoothstep(0.3, 0.44, ph));
  c = mix(c, stubble, smoothstep(0.48, 0.54, ph));
  c = mix(c, earth * 0.92, smoothstep(0.62, 0.74, ph));
  return c;
}
vec3 roadCol(int crop, int st, float seed) {
  // packed earth by building style; cobbles / flagstones inside a cidade's walls
  vec3 earth = st == 0 ? cityC(224., 198., 152.) : st == 3 ? cityC(178., 166., 142.) : st == 2 ? cityC(150., 128., 92.) : cityC(172., 146., 106.);
  float across = vQ.x / max(vWD.x, 1e-3);   // −0.5 … 0.5
  float detail = fixedSizeDetail(0.04, vWorld);
  vec3 col = earth;
  if (crop == 5) {
    vec3 paved = st == 0 ? cityC(238., 222., 186.) : cityC(212., 202., 182.);
    vec2 cb = vec2(vQ.x, vQ.y) / 0.034;
    float cob = fract(sin(dot(floor(cb), vec2(127.1, 311.7))) * 43758.5453);
    vec2 cf = fract(cb);
    float joint = 1.0 - smoothstep(0.0, 0.12, min(min(cf.x, 1.0 - cf.x), min(cf.y, 1.0 - cf.y)));
    col = paved * (0.9 + 0.14 * cob * detail) * (1.0 - 0.14 * joint * detail);
    // kerb stones along both sides
    col = mix(col, paved * 0.78, smoothstep(0.4, 0.47, abs(across)) * 0.6);
  } else {
    // wheel ruts and a grassy crown, worn soft edges
    float ru = (abs(across) - 0.2) / 0.06;
    float rut = exp(-ru * ru);
    col *= 1.0 - 0.14 * rut * detail;
    col = mix(col, cityC(132., 148., 84.), (1.0 - smoothstep(0.0, 0.07, abs(across))) * 0.25 * detail);
    col = mix(col, col * 0.86, smoothstep(0.36, 0.5, abs(across)));
  }
  return col * (0.96 + 0.06 * fract(sin(seed * 91.7) * 4375.5));
}
void main() {
  int crop = int(vInfo.x + 0.5);
  float seed = vInfo.y;
  float lat = vLL.y;
  if (crop >= 4) {
    vec3 rc = roadCol(crop, int(vInfo.z + 0.5), seed);
    rc = mix(rc, cityC(240., 242., 248.), smoothstep(0.3, 0.7, snowAt(vLL, uMonth)) * 0.7);
    float dayR = daylightAt(vLL);
    float hillR = mix(1.0, reliefShade(vLL), 0.6);
    vec3 lightR = mix(cityC(84., 96., 168.) * 0.95, cityC(255., 244., 226.) * 1.02, dayR) * hillR;
    vec3 outR = rc * lightR;
    outR *= mix(vec3(1.0), CITY_FOG_SHADE, gessoAt(vLL));
    gl_FragColor = vec4(outR, 1.0);
    ${LUME_TAIL}
    return;
  }
  vec3 clim = climateAt(vLL);
  // local season phase 0..1 from the local vernal equinox
  float sd = uSeasonDay + (lat < 0.0 ? 182.5 : 0.0);
  // hot dry lands irrigate in winter (the flood plains sow after the flood): shift half a year
  float hotDry = smoothstep(16.0, 22.0, clim.x) * smoothstep(0.38, 0.2, clim.y);
  // paddies only in the WET tropics (a savanna or a dry plateau keeps ordinary dry-field crops)
  float tropic = (1.0 - smoothstep(16.0, 26.0, abs(lat))) * smoothstep(0.55, 0.75, clim.y) * step(float(crop), 2.5);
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
    // flooded paddies: muddy olive water (never a pale slate blue), then green, then gold
    vec3 flood = cityC(122., 138., 108.);
    vec3 paddy = mix(flood, cityC(110., 178., 74.), smoothstep(0.05, 0.25, pp));
    paddy = mix(paddy, cityC(214., 190., 84.), smoothstep(0.6, 0.8, pp));
    paddy = mix(paddy, flood, smoothstep(0.92, 1.0, pp));
    col = mix(col, paddy, tropic * (1.0 - hotDry));
  }
  float detail = fixedSizeDetail(0.05, vWorld);
  float edge = min(vWD.x * 0.5 - abs(vQ.x), vWD.y * 0.5 - abs(vQ.y));
  // herders' paddocks (hide style): grazed turf, straw-gold hay meadows, dun winter grazing, mown
  // swaths, pale rail fences and a flock grazing slowly across
  bool herd = int(vInfo.z + 0.5) == 4 && crop == 3;
  if (herd) {
    float kk = fract(seed * 5.31);
    float dry = smoothstep(0.42, 0.62, ph) * (1.0 - smoothstep(0.88, 0.98, ph));
    vec3 grazed = mix(cityC(176., 178., 96.), cityC(196., 176., 104.), dry);
    vec3 hay = mix(cityC(214., 192., 112.), cityC(222., 196., 124.), dry);
    vec3 dun = cityC(160., 132., 86.);
    col = kk < 0.42 ? grazed : kk < 0.78 ? hay : dun;
    float sw = 0.5 + 0.5 * sin(vQ.y / 0.07 * 6.2831853 + seed * 9.0);
    col *= 1.0 - 0.09 * sw * detail * step(0.42, kk) * step(kk, 0.78);
  }
  // snow in winter
  float snow = snowAt(vLL, uMonth);
  col = mix(col, cityC(240., 242., 248.), smoothstep(0.3, 0.7, snow) * 0.85);
  if (herd) {
    // the flock: small cream fleeces on a 50 m lattice, ambling
    vec2 g = vQ / 0.05;
    vec2 gi = floor(g);
    float hs = fract(sin(dot(gi + seed * 17.0, vec2(127.1, 311.7))) * 43758.5453);
    vec2 jo = vec2(fract(hs * 13.7), fract(hs * 29.3)) - 0.5;
    vec2 amble = 0.18 * vec2(sin(uAnimTime * 0.07 + hs * 40.0), cos(uAnimTime * 0.05 + hs * 23.0));
    float dd = length(fract(g) - 0.5 - jo * 0.5 - amble);
    float sheep = (1.0 - smoothstep(0.2, 0.3, dd)) * step(hs, 0.22) * detail;
    col = mix(col, mix(cityC(238., 232., 214.), cityC(74., 62., 54.), step(0.205, hs)), sheep);
    // pale timber rails
    col = mix(col, cityC(222., 206., 162.), (1.0 - smoothstep(0.008, 0.02, edge)) * 0.9 * max(detail, 0.6));
    col = mix(col, col * 0.82, (1.0 - smoothstep(0.02, 0.04, edge)) * (1.0 - smoothstep(0.008, 0.02, edge)) * 0.5);
  } else {
    // furrows and borders (hedges in the temperate north, earth bunds elsewhere)
    float fur = 0.5 + 0.5 * sin(vQ.x / 0.035 * 6.2831853);
    col *= 1.0 - 0.1 * fur * detail;
    col *= 1.0 - 0.16 * seam * detail;
    vec3 hedge = mix(cityC(86., 112., 56.), cityC(150., 120., 84.), hotDry + tropic * 0.5);
    col = mix(col, hedge, (1.0 - smoothstep(0.02, 0.045, edge)) * 0.85 * max(detail, 0.5));
  }
  col *= 0.94 + 0.1 * fract(sin(seed * 91.7) * 4375.5);
  // painted light: the relief's hillshade + day/night
  float day = daylightAt(vLL);
  float hill = mix(1.0, reliefShade(vLL), 0.6);
  vec3 lightC = mix(cityC(84., 96., 168.) * 0.95, cityC(255., 244., 226.) * 1.02, day) * hill;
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
attribute vec4 iA;   // dx, dz, slot, kind (0 smoke, 1 fire, 2 dust, 3 glow, 4 lantern)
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
  } else if (kind < 3.5) {
    // the town's warm night halo, within the region's light budget
    a = (1.0 - day) * 0.34 * s0.w;
  } else {
    // lanterns at the gates and around the plaza: night only, a slow candle flicker
    life = 0.0;
    a = smoothstep(0.35, 0.8, 1.0 - day) * (0.75 + 0.25 * sin(t * (4.0 + 3.0 * iB.w) + iB.w * 30.0)) * mix(0.5, 1.0, s0.w);
  }
  a *= 1.0 - gessoAt(ll);
  if (t < iD.x - 0.01 && kind > 2.5) a = 0.0;
  if (t > iD.y) a *= 1.0 - clamp((t - iD.y) / 1.5, 0.0, 1.0);
  if (a <= 0.001 || s0.z < 0.5) { gl_Position = vec4(0.0, 0.0, -2.0, 1.0); return; }
  vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
  vec3 up = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
  if (kind > 2.5 && kind < 3.5) { right = vec3(1.0, 0.0, 0.0); up = vec3(0.0, 0.0, 1.0); c.y += 0.02 * uExaggeration; }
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
  } else if (vKind < 3.5) {
    // warm night glow over the town (additive, faint)
    float m = exp(-r * r * 3.0) * (1.0 - r);
    o = vec4(cityC(255., 170., 96.) * m * vAlpha * 0.9, 0.0);
  } else {
    // lantern: a small hot point with a soft halo (additive)
    float m = exp(-r * r * 9.0) * 2.4 + exp(-r * r * 2.5) * 0.35;
    o = vec4(cityC(255., 184., 100.) * m * vAlpha, 0.0);
  }
  gl_FragColor = o;
  ${LUME_TAIL}
}
`;

// ---------------------------------------------------------------------------------------------
// Town ground: trampled earth with the two main streets and a paved plaza, a ragged soft edge into
// the countryside. Drawn under the river ribbons (a river crossing the town stays visible) and over
// the realm's colour (the town shows its own ground at close zoom).
// ---------------------------------------------------------------------------------------------

export const GROUND_VERT = LUME_GLSL + SLOTS_GLSL + /* glsl */ `
attribute vec4 iA;   // dx, dz, rot, slot
attribute vec4 iB;   // radius km, stage, style, seed
attribute vec4 iD;   // bornAt, diesAt, 0, 0
attribute vec4 iC;   // outline radius factors at local angles 0, 45, 90, 135°
attribute vec4 iE;   // … 180, 225, 270, 315°
varying vec2 vQ;            // local km (street frame)
varying vec2 vLL;
varying vec3 vWorld;
varying float vFade;
flat varying vec4 vInfo;    // radius, stage, style, seed
flat varying vec4 vShA;
flat varying vec4 vShB;
void main() {
  vShA = iC;
  vShB = iE;
  vec4 s0 = slotTexel(iA.w, 0);
  float t = uAnimTime;
  float grow = smoothstep(0.0, 1.0, clamp((t - iD.x) / 2.5, 0.0, 1.0));
  float die = clamp((t - iD.y) / 1.2, 0.0, 1.0);
  if (t < iD.x || die >= 1.0 || s0.z < 0.5) { gl_Position = vec4(0.0, 0.0, -2.0, 1.0); return; }
  vec2 q = position.xz * iB.x * 2.0 * max(max(max(iC.x, iC.y), max(iC.z, iC.w)), max(max(iE.x, iE.y), max(iE.z, iE.w)));
  float c = cos(iA.z), s = sin(iA.z);
  vec2 xz = nearestCopy(s0.xy) + iA.xy + vec2(q.x * c - q.y * s, q.x * s + q.y * c);
  vec3 world = vec3(xz.x, groundY(xz), xz.y);
  vWorld = world;
  vec3 toCam = uCameraPos - world;
  float dist = length(toCam);
  world += toCam / dist * min(dist * uPxAngle * 2.5, dist * 0.1);
  vQ = q;
  vLL = xzToLonLat(xz);
  vFade = grow * (1.0 - die);
  vInfo = iB;
  gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);
}
`;

export const GROUND_FRAG = LUME_GLSL + SLOTS_GLSL + /* glsl */ `
varying vec2 vQ;
varying vec2 vLL;
varying vec3 vWorld;
varying float vFade;
flat varying vec4 vInfo;
flat varying vec4 vShA;
flat varying vec4 vShB;
// the town outline at a local angle: periodic Catmull-Rom through the 8 samples
float outlineAt(float ang) {
  float u = mod(ang / 0.78539816, 8.0);
  int i = int(floor(u));
  float f = u - float(i);
  float s[8];
  s[0] = vShA.x; s[1] = vShA.y; s[2] = vShA.z; s[3] = vShA.w;
  s[4] = vShB.x; s[5] = vShB.y; s[6] = vShB.z; s[7] = vShB.w;
  float p0 = s[(i + 7) % 8], p1 = s[i % 8], p2 = s[(i + 1) % 8], p3 = s[(i + 2) % 8];
  float f2 = f * f, f3 = f2 * f;
  return 0.5 * (2.0 * p1 + (p2 - p0) * f + (2.0 * p0 - 5.0 * p1 + 4.0 * p2 - p3) * f2 + (3.0 * p1 - p0 - 3.0 * p2 + p3) * f3);
}
float gH(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float gN(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(gH(i), gH(i + vec2(1.0, 0.0)), f.x), mix(gH(i + vec2(0.0, 1.0)), gH(i + vec2(1.0, 1.0)), f.x), f.y);
}
vec3 earthOf(int st) {
  if (st == 0) return cityC(230., 204., 158.);   // adobe: sun-baked clay
  if (st == 1) return cityC(178., 152., 112.);   // timber: packed brown earth
  if (st == 2) return cityC(164., 146., 104.);   // stilts: damp earth, boardwalks
  if (st == 3) return cityC(192., 182., 160.);   // stone: grey gravel
  if (st == 4) return cityC(196., 176., 134.);   // hide
  return cityC(206., 186., 134.);                // reed
}
void main() {
  float R = vInfo.x;
  int stage = int(vInfo.y + 0.5);
  int st = int(vInfo.z + 0.5);
  float seed = vInfo.w;
  float r = length(vQ);
  float ang = atan(vQ.y, vQ.x);
  // ragged, painted edge
  float edge = R * outlineAt(ang) * (0.93 + 0.05 * sin(ang * 6.0 + seed * 40.0) + 0.03 * sin(ang * 13.0 + seed * 17.0) + 0.04 * (gN(vQ * 2.2 + seed * 9.0) - 0.5));
  float a = 1.0 - smoothstep(edge * 0.8, edge, r);
  // never over the sea or a lake shore
  a *= smoothstep(-0.2, 1.0, coastSdfKm(vLL));
  a *= vFade;
  if (a < 0.004) discard;
  vec3 earth = earthOf(st);
  float mott = gN(vQ / 0.22 + seed * 13.0) * 0.6 + gN(vQ / 0.07) * 0.4;
  vec3 col = earth * (0.9 + 0.18 * mott);
  // (the winding main streets are drawn as strips with the fields)
  float detail = fixedSizeDetail(0.05, vWorld);
  vec3 paved = st == 0 ? cityC(240., 222., 182.) : cityC(214., 204., 184.);
  // plaza: paved flagstones with a darker kerb
  float plazaR = stage >= 4 ? 1.6 : stage >= 3 ? 1.5 : stage >= 2 ? 1.0 : 0.6;
  float pl = 1.0 - smoothstep(plazaR - 0.05, plazaR + 0.02, r);
  vec2 fs = vQ / 0.09;
  vec2 ff = fract(fs);
  float joint = (1.0 - smoothstep(0.0, 0.08, min(min(ff.x, 1.0 - ff.x), min(ff.y, 1.0 - ff.y)))) * detail;
  vec3 flagC = paved * (0.94 + 0.1 * gH(floor(fs) + seed)) * (1.0 - 0.18 * joint);
  float kerb = (1.0 - smoothstep(0.0, 0.035, abs(r - plazaR))) * step(2.0, float(stage));
  col = mix(col, flagC, pl * step(1.5, float(stage)));
  col = mix(col, col * 0.72, kerb);
  // painted light: the relief's hillshade + day/night
  float day = daylightAt(vLL);
  float hill = mix(1.0, reliefShade(vLL), 0.6);
  vec3 lightC = mix(cityC(84., 96., 168.) * 0.95, cityC(255., 244., 226.) * 1.02, day) * hill;
  vec3 outC = col * lightC;
  outC *= mix(vec3(1.0), CITY_FOG_SHADE, gessoAt(vLL));
  a *= 0.94;
  gl_FragColor = vec4(outC, 1.0);
  ${LUME_TAIL}
  gl_FragColor = vec4(gl_FragColor.rgb * a, a);
}
`;

// ---------------------------------------------------------------------------------------------
// Contact shadows: a soft violet-grey patch under each building, cast away from the studio key light
// (multiplies the ground; hidden under the building itself by the depth test).
// ---------------------------------------------------------------------------------------------

export const SHADOW_VERT = LUME_GLSL + SLOTS_GLSL + /* glsl */ `
attribute vec4 iA;   // dx, dz, rot, slot
attribute vec4 iB;   // w, d, height (real km), geo (0 box, 1 round)
attribute vec4 iD;   // bornAt, diesAt, stilted, 0
varying vec2 vC;
flat varying float vRound;
varying float vK;
void main() {
  vec4 s0 = slotTexel(iA.w, 0);
  float t = uAnimTime;
  float grow = clamp((t - iD.x) / 2.4, 0.0, 1.0);
  float die = clamp((t - iD.y) / 1.6, 0.0, 1.0);
  if (t < iD.x || die >= 1.0 || s0.z < 0.5) { gl_Position = vec4(0.0, 0.0, -2.0, 1.0); return; }
  vec2 corner = position.xy;
  float c = cos(iA.z), s = sin(iA.z);
  vec2 halfWD = iB.xy * 0.5 * 1.18 + 0.02;
  vec2 lc = corner * halfWD;
  vec2 off = vec2(lc.x * c - lc.y * s, lc.x * s + lc.y * c);
  // cast away from the key light, longer for taller parts; corners on the shadow side stretch
  vec2 dir = -normalize(uKeyLightDir.xz + vec2(1e-4));
  float len = iB.z * uExaggeration * 0.55 * grow * (1.0 - die);
  float side = smoothstep(-0.3, 0.3, dot(normalize(off + 1e-5), dir));
  vec2 xz = nearestCopy(s0.xy) + iA.xy + off + dir * len * side;
  vec3 world = vec3(xz.x, groundY(xz) + 0.004 * uExaggeration, xz.y);
  vec3 toCam = uCameraPos - world;
  float dist = length(toCam);
  world += toCam / dist * min(dist * uPxAngle * 3.0, dist * 0.1);
  vC = corner;
  vRound = iB.w;
  vec2 ll = xzToLonLat(xz);
  float day = daylightAt(ll);
  vK = (iD.z > 0.5 ? 0.22 : 0.34) * mix(0.45, 1.0, day) * (1.0 - gessoAt(ll)) * grow * (1.0 - die);
  gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);
}
`;

export const SHADOW_FRAG = /* glsl */ `
varying vec2 vC;
flat varying float vRound;
varying float vK;
void main() {
  float d = vRound > 0.5 ? length(vC) : max(abs(vC.x), abs(vC.y));
  float m = 1.0 - smoothstep(0.55, 1.0, d);
  vec3 tint = vec3(0.5, 0.48, 0.66);
  gl_FragColor = vec4(mix(vec3(1.0), tint, m * vK), 1.0);
}
`;
