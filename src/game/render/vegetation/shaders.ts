/** Vegetation shaders: zoom-scaled faceted miniatures with wind, seasons, snow and drop shadows. */
import { WORLD_GLSL } from "../core/contract";
import { GESSO_GLSL } from "../fog/glsl";
import { TOWN_GLSL } from "../water/town";
import { UNIT_CLEAR_GLSL } from "../armies/clearing";

/**
 * Near a town the trees shrink to the houses' scale (orchards and copses beside the walls, not giant
 * crowns): within VEG_TOWN_BLEND_KM beyond the clearing edge a heightMul-1 tree is capped at
 * VEG_TOWN_TREE_KM (scene km; a house is ~0.5 km wide and ~0.25–0.35 km tall after the relief
 * exaggeration), easing back to the normal artistic size farther out. Only where houses are visible.
 */
const VEG_TOWN_GLSL = /* glsl */ `
#define VEG_TOWN_TREE_KM 0.28
#define VEG_TOWN_BLEND_KM 9.0
float vegTownCap(vec2 ll, float h) {
  vec2 t = townAt(ll);
  if (t.y <= 0.0) return h;
  float k = smoothstep(VEG_TOWN_BLEND_KM, 1.0, t.x - t.y) * smoothstep(700.0, 250.0, uWidthKm) * uSettleClear;
  return mix(h, min(h, VEG_TOWN_TREE_KM), k);
}
`;

/** Per-instance presence: level crossfade (sprouting), global Atlas fade and birth growth. */
const VEG_COMMON = TOWN_GLSL + VEG_TOWN_GLSL + UNIT_CLEAR_GLSL + /* glsl */ `
attribute vec4 iA;   // x, z, cellKm, birth (uRealTime s)
attribute vec4 iB;   // rnd, size multiplier, (tree) Tmean °C / (shadow) crown radius, (tree) Tamp / (shadow) crown height
attribute vec4 iC;   // lat, moisture, fx (>0 Ermo, <0 savanna), raw elevation km
uniform float uTreePx;    // full tree height, CSS px
uniform float uCellPx;    // nominal cell spacing, CSS px (level selection)
uniform float uZoomFade;  // 0 at the Atlas … 1 from Campanha in
uniform float uLevelOut;  // coarse-level fade-out position (octaves)
uniform float uTreeCapKm; // world-size cap of a heightMul-1 tree, km

// heightMul-1 tree height (km) at a point of the given km/px
float vegTreeKm(float kmpp) { return min(uTreePx * kmpp, uTreeCapKm); }
// ... and capped to the houses' scale near towns
float vegTreeKmAt(float kmpp, vec2 ll) { return vegTownCap(ll, vegTreeKm(kmpp)); }

float vegEaseBack(float s) {
  float c = 1.9;
  float t = s - 1.0;
  return 1.0 + (c + 1.0) * t * t * t + c * t * t;
}

// 0..1 presence of this instance (0 = not drawn)
float vegPresence(out float kmppApprox) {
  float rnd = iB.x;
  float h1 = fract(rnd * 13.731 + 0.11);
  float h2 = fract(rnd * 71.317 + 0.37);
  float h3 = fract(rnd * 5.113 + 0.71);
  vec3 approx = vec3(iA.x, max(iC.w, 0.0) * uExaggeration, iA.y);
  kmppApprox = kmPerPixelAt(approx);
  float lv = log2(iA.z / (uCellPx * kmppApprox));
  // finer levels sprout tree by tree over one octave (density stays even), coarse ones retire far out
  float fin = smoothstep(-1.0 + 0.82 * h1, -0.84 + 0.82 * h1, lv);
  float fout = 1.0 - smoothstep(uLevelOut + 0.5 * h1, uLevelOut + 0.18 + 0.5 * h1, lv);
  float g = smoothstep(h2 * 0.8, h2 * 0.8 + 0.2, uZoomFade);
  float born = clamp((uRealTime - iA.w) / mix(0.7, 1.4, uReducedMotion) - h3 * 0.6, 0.0, 1.0);
  // M1: towns and their fields are cleared (trees shrink away as a settlement grows)
  float clear = settlementClearAt(vec2(degrees(iA.x / TK_R), iC.x));
  // M2a: hosts and battle bubbles part the forest (render-armies fills uUnitClear)
  return fin * fout * g * born * (1.0 - clear) * (1.0 - unitClearAt(iA.xy));
}
`;

export const TREE_VERT = WORLD_GLSL + VEG_COMMON + GESSO_GLSL + /* glsl */ `
attribute vec3 aColor;
attribute float aPart;
uniform float uDecid;
uniform float uConifer;
uniform float uSavanna;
uniform float uTundra;
uniform float uFlowers;
uniform float uWindMul;

varying vec3 vRel;      // world − camera (precise derivatives)
varying vec3 vCol;      // linear albedo after seasons
varying float vSnow;
varying float vAO;
varying vec3 vSun;
varying float vDay;
varying float vLeaf;
varying vec2 vCs;       // cloud-shadow uv
varying float vFar;     // 1 when the tree is only a few px tall (Campanha): read it as a whole crown

vec3 C(float r, float g, float b) { return srgb2lin(vec3(r, g, b) / 255.0); }

void main() {
  float kmpp0;
  float s = vegPresence(kmpp0);
  if (s <= 0.002) { gl_Position = vec4(0.0, 0.0, -2.0, 1.0); return; }
  float rnd = iB.x;
  vec2 xz = iA.xy;
  vec2 ll = vec2(degrees(xz.x / TK_R), iC.x);
  vec3 base = vec3(xz.x, groundKmLL(xz, ll) * uExaggeration, xz.y);
  float kmpp = kmPerPixelAt(base);
  float H = vegTreeKmAt(kmpp, ll) * iB.y * vegEaseBack(s);

  // ---- local shape: random turn, wind sway ----
  vec3 p = position;
  float ang = rnd * 6.2831853;
  float ca = cos(ang), sa = sin(ang);
  p.xz = mat2(ca, -sa, sa, ca) * p.xz;
  vec2 wd = length(uWind.xy) > 1e-4 ? normalize(uWind.xy) : vec2(1.0, 0.0);
  float ws = uWind.z;
  float t = uAnimTime;
  float ph = dot(xz, wd) / (iA.z * 2.3);
  float gust = 0.55 + 0.45 * sin(ph * 1.3 - t * 1.25);
  float sway = (sin(t * 1.7 + rnd * 40.0 + ph) * 0.65 + sin(t * 3.9 + rnd * 17.0) * 0.25) * gust;
  float hy = max(p.y, 0.0);
  float bend = hy * hy * uWindMul * ((0.035 + 0.07 * ws) * sway + 0.05 * ws);
  p.xz += wd * bend;
  p.y -= bend * bend * 0.5;
  vec3 local = p * H;
  vec3 world = base + local - vec3(0.0, 0.05 * H, 0.0);
  vRel = vec3(xz.x - uCameraPos.x, base.y - uCameraPos.y, xz.y - uCameraPos.z) + local - vec3(0.0, 0.05 * H, 0.0);

  // ---- seasons from the instance's climate (same model as the terrain) ----
  float tMean = iB.z, tAmp = iB.w;
  float dCold = mix(118.0, 300.0, smoothstep(-4.0, 4.0, ll.y));
  float phs = 6.28318530718 * (uSeasonDay - dCold) / 365.0;
  float T = tMean - tAmp * cos(phs);
  float dT = (tMean - tAmp * cos(phs + 0.2066)) - T;     // +12 days; > 0 warming (spring)
  float h1 = fract(rnd * 29.17 + 0.3);
  float h2 = fract(rnd * 3.71 + 0.6);
  float isLeaf = aPart > 0.5 && aPart < 1.5 ? 1.0 : 0.0;
  vec3 col = srgb2lin(aColor);
  // per-tree hue/brightness variation, darker and richer in the Ermos
  float ermo = max(iC.z, 0.0);
  // three-way crown palette: deep blue-green, mid green, warm olive (no single lime tone)
  float h4 = fract(rnd * 47.13 + 0.21);
  vec3 vary = mix(vec3(0.72, 0.84, 0.82), vec3(0.94, 0.97, 0.88), smoothstep(0.0, 0.55, h2));
  vary = mix(vary, vec3(1.04, 0.98, 0.76), smoothstep(0.6, 1.0, h2) * (0.5 + 0.5 * h4));
  vary *= mix(0.9, 1.04, h4);
  col *= mix(vec3(1.0), vary, aPart > 0.5 ? 1.0 : 0.3);
  // calm the brightest yellow-greens of leaf tops (painted, not neon)
  float lq = tkLuma(col);
  col = mix(col, mix(vec3(lq), col, 0.86) * 0.92, isLeaf * smoothstep(0.08, 0.2, col.g - col.b));
  // compress bright leaf highlights and lift the darkest crowns: one calm canopy, not peas on felt
  col *= isLeaf > 0.5 ? mix(1.0, 0.86, smoothstep(0.1, 0.3, lq)) * mix(1.3, 1.0, smoothstep(0.015, 0.06, lq)) : 1.0;
  col = mix(col, col * vec3(0.6, 0.78, 0.7), ermo * 0.75 * step(0.5, aPart));
  // moisture: dry places are olive, wet ones deep green
  col = mix(col, col * vec3(1.12, 1.0, 0.72), (1.0 - smoothstep(0.25, 0.7, iC.y)) * isLeaf * 0.6);

  float decid = uDecid * isLeaf;
  float shift = (h1 - 0.5) * 4.0;                     // some trees turn earlier
  // Phenology window on the hemisphere's calendar (M0-SPEC: day 0 = northern vernal equinox, so
  // northern autumn = days 183–274; southern mirrored via dCold). Temperature only places the turn
  // inside it, so cold alpine summers (T 9–15 °C, just past the July peak) never go red; altitude
  // can move the turn ~3 weeks earlier, never into summer. dh = northern-equivalent day.
  float dh = mod(uSeasonDay - dCold + 300.0, 365.0);
  float autWin = smoothstep(158.0, 176.0, dh) * smoothstep(290.0, 270.0, dh);
  float autumn = decid * autWin * smoothstep(15.0 + shift, 9.0 + shift, T) * smoothstep(-2.0, 4.0, T) * smoothstep(0.0, -0.25, dT);
  float bare = decid * smoothstep(3.0 + shift * 0.5, -2.0, T);
  float spring = decid * smoothstep(3.0, 9.0, T) * smoothstep(18.0, 12.0, T) * smoothstep(0.0, 0.25, dT);
  vec3 aut = mix(C(232., 128., 36.), C(204., 52., 38.), smoothstep(0.35, 0.75, h1));
  aut = mix(aut, C(246., 196., 52.), smoothstep(0.8, 0.95, h1));
  float lum = tkLuma(srgb2lin(aColor)) / 0.12;
  col = mix(col, aut * mix(0.7, 1.15, clamp(lum, 0.0, 1.0)), autumn * 0.92);
  col = mix(col, C(116., 92., 86.) * mix(0.7, 1.1, clamp(lum, 0.0, 1.0)), bare * 0.85);
  // spring flush: some trees only, a fresh but soft green (not lime)
  float flush = spring * smoothstep(0.25, 0.75, h4);
  col = mix(col, C(132., 176., 84.) * mix(0.7, 1.0, clamp(lum, 0.0, 1.0)), flush * 0.3);
  // savanna dry season: golden when the local winter half is on (tropics: winter = dry)
  float savF = max(-iC.z, 0.0) * uSavanna * isLeaf;
  float dry = savF * smoothstep(-0.1, 0.6, cos(phs + 0.4));
  // olive-gold, tree by tree (some stay green, some straw, some olive)
  vec3 dryC = mix(C(104., 118., 44.), C(146., 134., 50.), h4);
  dry *= mix(0.25, 1.0, h1);
  col = mix(col, dryC * mix(0.72, 1.0, clamp(lum, 0.0, 1.0)), dry * 0.45);
  // dry savanna crowns sit in the haze of the grass: a touch darker, so sunlit tops stay olive, not pale tan
  col *= 1.0 - 0.3 * savF;
  // tundra autumn: russet
  float tundraAut = uTundra * isLeaf * smoothstep(145.0, 163.0, dh) * smoothstep(290.0, 270.0, dh) * smoothstep(9.0, 3.0, T) * smoothstep(-3.0, 1.0, T) * smoothstep(0.0, -0.2, dT);
  col = mix(col, C(188., 92., 52.) * mix(0.8, 1.1, h2), tundraAut * 0.7);
  // flowering crowns in the tropics (some trees), cactus flowers in spring
  float flowerT = uFlowers * step(1.5, aPart) * step(aPart, 2.5);
  if (flowerT > 0.0) {
    // rare (< 5 %) and soft: a dusty rose or muted ochre crown among the greens
    float bloom = step(0.962, h1);
    vec3 fl = mix(C(206., 132., 150.), C(214., 184., 96.), step(0.982, h1));
    col = mix(col, fl, bloom * 0.8);
  }
  vCol = gessoAlbedo(col, ll, xz, 1.0);

  // snow: on everything when it freezes; conifers hold it longest
  float snowN = fract(rnd * 91.7) - 0.5;
  vSnow = smoothstep(0.5 + snowN, -3.0 + snowN, T) * mix(0.75, 1.0, uConifer);
  // screen height of the tree in px: tiny trees take snow over the whole crown
  vFar = 1.0 - smoothstep(7.0, 22.0, H / max(kmpp, 1e-6));
  vLeaf = isLeaf + (aPart > 2.5 ? 1.0 : 0.0);
  vAO = mix(0.45, 1.0, smoothstep(0.0, 0.55, position.y)) * (aPart < 0.5 ? 0.85 : 1.0);
  vec3 sd = sunDirAt(ll);
  vSun = sd;
  vDay = smoothstep(-0.105, 0.07, sd.y);
  vCs = worldUv(xz) + uCloudShadowOffset;
  gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);
}
`;

export const TREE_FRAG = WORLD_GLSL + /* glsl */ `
varying vec3 vRel;
varying vec3 vCol;
varying float vSnow;
varying float vAO;
varying vec3 vSun;
varying float vDay;
varying float vLeaf;
varying vec2 vCs;
varying float vFar;

vec3 C(float r, float g, float b) { return srgb2lin(vec3(r, g, b) / 255.0); }
float sat01(float v) { return clamp(v, 0.0, 1.0); }

void main() {
  vec3 N = normalize(cross(dFdx(vRel), dFdy(vRel)));
  vec3 V = normalize(-vRel);
  if (dot(N, V) < 0.0) N = -N;
  vec3 col = vCol;

  // snow caps on upward faces
  float up = smoothstep(0.25, 0.7, N.y);
  // up close only upward faces hold snow; at Campanha zoom the whole little crown reads snowy
  float snow = vSnow * max(up, 0.82 * vFar);
  col = mix(col, mix(C(196., 214., 240.), C(250., 252., 255.), smoothstep(0.5, 0.95, N.y)), snow * 0.92);

  // studio key light from the NW (soft bands) × the real sun
  float key = dot(N, uKeyLightDir);
  float k = sat01(key * 0.5 + 0.5);
  float kb = k * 3.0;
  k = mix(k, (floor(kb) + smoothstep(0.35, 0.65, fract(kb))) / 3.0, 0.55);
  float sunL = max(dot(N, vSun), 0.0);
  float sunElev = vSun.y;
  vec3 sunTint = mix(C(255., 150., 90.), C(255., 248., 236.), smoothstep(0.02, 0.4, sunElev));
  vec3 shadowTint = C(110., 130., 196.);
  float lit = mix(0.42, 1.22, k) * mix(0.92, 1.08, sat01(sunL * 1.3));
  vec3 dayLight = mix(shadowTint * 0.8, sunTint * 1.08, sat01(lit - 0.4)) * lit * 1.12;
  vec3 nightLight = C(70., 84., 150.) * mix(0.5, 1.3, k * k);
  // moonlit snow keeps a soft glow at night so snowy woods stay pale, not dark holes
  // moonlit snow: pale silver-blue, flatter (less banding) so it reads as frosted woods
  vec3 moonSnow = C(150., 168., 220.) * mix(0.85, 1.15, k);
  vec3 light = mix(mix(nightLight, moonSnow, snow), dayLight, vDay);
  float term = smoothstep(-0.07, 0.0, sunElev) * smoothstep(0.09, 0.0, sunElev);
  light += C(255., 128., 70.) * term * 0.2;
  float cs = texture(uCloudShadow, vCs).r * uCloudShadowStrength;
  light *= 1.0 - cs * 0.6 * vDay;
  light *= vAO;

  vec3 outC = col * light;
  // toy sheen on lit faces (painted-miniature varnish)
  vec3 Lk = normalize(uKeyLightDir + vec3(0.0, 0.6, 0.0));
  float spec = pow(max(dot(reflect(-Lk, N), V), 0.0), 10.0);
  outC += spec * 0.1 * vLeaf * mix(C(90., 100., 160.), sunTint, vDay);
  // rim light (stronger when tilted) so silhouettes pop off the ground
  float rim = pow(1.0 - sat01(dot(N, V)), 2.5);
  outC += rim * mix(C(90., 110., 190.), C(255., 222., 170.), vDay) * (0.12 + 0.22 * smoothstep(0.1, 0.7, uTilt));

  gl_FragColor = vec4(outC, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

/** Ground drop shadow: a soft ellipse draped on the terrain, cast toward the SE (away from the key light). */
export const SHADOW_VERT = WORLD_GLSL + VEG_COMMON + /* glsl */ `
varying vec2 vUv;
varying float vDay;
varying float vS;
void main() {
  float kmpp0;
  float s = vegPresence(kmpp0);
  if (s <= 0.002) { gl_Position = vec4(0.0, 0.0, -2.0, 1.0); return; }
  float H = vegTreeKmAt(kmpp0, vec2(degrees(iA.x / TK_R), iC.x)) * iB.y * vegEaseBack(s);
  float R = H * iB.z;
  vec2 away = -normalize(uKeyLightDir.xz);
  vec2 perp = vec2(-away.y, away.x);
  // ellipse stretched along the shadow direction, centred downwind of the crown
  vec2 q = position.xz;
  vec2 off = away * (H * iB.w * 0.55 + R * 0.25);
  vec2 xz = iA.xy + off + away * q.x * R * 1.45 + perp * q.y * R * 1.05;
  vec2 ll = vec2(degrees(xz.x / TK_R), pattersonLat(-xz.y));
  float y = groundKmLL(xz, ll) * uExaggeration + 0.6 * kmpp0;
  vUv = q;
  vS = s;
  vDay = daylightAt(ll);
  gl_Position = projectionMatrix * viewMatrix * vec4(xz.x, y, xz.y, 1.0);
}
`;

export const SHADOW_FRAG = WORLD_GLSL + /* glsl */ `
varying vec2 vUv;
varying float vDay;
varying float vS;
uniform float uShadowStrength;
void main() {
  float r = length(vUv);
  float a = smoothstep(1.0, 0.35, r) * uShadowStrength * mix(0.22, 1.0, vDay) * clamp(vS * 1.5, 0.0, 1.0);
  // multiplicative, tinted toward blue-violet (MultiplyBlending: dst × src)
  vec3 tint = vec3(0.52, 0.56, 0.78);
  gl_FragColor = vec4(mix(vec3(1.0), tint, a), 1.0);
}
`;
