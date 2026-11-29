/**
 * Shared GLSL for the Lume layer (Nascente monuments, Veios, particles, Atlas medallions).
 * Prepend after WORLD_GLSL. Everything animates on uAnimTime only (freezes on pause, slowed by reduced motion).
 */
import { WORLD_GLSL } from "../core/contract";

export const LUME_COMMON = /* glsl */ `
// ---- Lume palette (linear) ----
const vec3 LUME_GOLD      = vec3(1.00, 0.50, 0.08);
const vec3 LUME_GOLD_HOT  = vec3(1.00, 0.82, 0.44);
const vec3 LUME_GOLD_DEEP = vec3(0.62, 0.24, 0.035);
const vec3 LUME_EMBER     = vec3(1.00, 0.30, 0.04);
const vec3 LUME_VIOLET    = vec3(0.56, 0.36, 1.00);
const vec3 LUME_SILVER    = vec3(0.86, 0.88, 1.00);
const vec3 LUME_AURORA    = vec3(0.20, 1.00, 0.52);

// Nearest wrap copy of a site x to the camera (point-like things only need one copy).
vec2 lumeNearest(vec2 xz) { xz.x += TK_W * floor((uCameraPos.x - xz.x) / TK_W + 0.5); return xz; }

// CSS viewport scale: keeps screen-space UI (Atlas medallions) in proportion on a short landscape phone.
float lumeViewScale() {
  float cssH = uResolution.y / max(uPixelRatio, 0.5);
  return clamp(cssH / 720.0, 0.62, 1.15);
}
// ---- Fixed world size (GDD §3/§9 rule 1) ----
// Monuments are authored in unit space; each type maps one model unit to a FIXED number of km:
// x = horizontal km per unit, y = real vertical km per unit (scene height = y · uExaggeration, like the relief).
// Never scaled by zoom: small far away, detailed up close.
vec2 lumeTypeKm(int type) {
  if (type == 0) return vec2(16.0, 3.6);   // Fornalha: ~38 km cone at the ground, ~2.6 km above it
  if (type == 1) return vec2(8.0, 2.2);    // Encontro: ~16 km lotus
  if (type == 2) return vec2(5.0, 1.8);    // Agulha: ~6 km pedestal, ~3.8 km spire
  if (type == 3) return vec2(13.0, 2.4);   // Fenda: ~24 km rift
  if (type == 4) return vec2(12.0, 2.2);   // Véu: ~15 km stone ring
  return vec2(12.0, 1.8);                  // Cicatriz: ~30 km crater
}
// Footprint diameter in km (for screen-size LOD and the medallion hand-over).
float lumeFootprintKm(int type) {
  return lumeTypeKm(type).x * (type == 0 ? 2.4 : type == 2 ? 1.3 : type == 3 ? 1.9 : type == 4 ? 1.4 : 2.0);
}
// Unit-space point → scene position, draped on the ground under the point itself (no floating flanks
// on real slopes), height in real km × exaggeration. 'rot' spins the model per site.
vec3 lumeFixedPos(vec2 siteXZ, vec3 p, int type) {
  vec2 k = lumeTypeKm(type);
  vec2 c = lumeNearest(siteXZ);
  vec2 xz = c + p.xz * k.x;
  return vec3(xz.x, max(groundY(xz), 0.0) + p.y * k.y * uExaggeration, xz.y);
}
// Monument size on screen (CSS px) at its base.
float lumeMonScreenPx(vec3 base, int type) { return fixedSizeScreenPx(lumeFootprintKm(type), base); }
// Atlas medallion (screen-space UI marker) hands over to the real fixed-size monument once it reads (~16 → 40 px).
float lumeMarkerFadePx(float monPx) { return 1.0 - smoothstep(16.0, 40.0, monPx); }
// Particles / beams / runes appear once the monument is big enough to carry them (~10 → 28 px).
float lumeFxFadePx(float monPx) { return smoothstep(10.0, 28.0, monPx); }
// Heartbeat by power (stronger sites beat faster and deeper).
float lumePulse(float power, float seed) {
  return 0.5 + 0.5 * sin(uAnimTime * (1.25 + 0.9 * power) + seed * 6.2831853);
}
// Night makes the Lume brighter (daylightAt already honours uDayLock: speeds 4–5 = daytime look).
float lumeNightBoost(vec2 ll) { return mix(1.9, 1.0, daylightAt(ll)); }
// Light for gold specular: the real sun by day, a high cool "moon" by night; the gyro / pointer tilts it.
vec3 lumeLightDir(vec2 ll) {
  vec3 s = sunDirAt(ll);
  float d = smoothstep(-0.08, 0.12, s.y);
  vec3 moon = normalize(vec3(-0.35, 0.8, 0.45));
  vec3 L = normalize(mix(moon, normalize(vec3(s.x, max(s.y, 0.12), s.z)), d));
  L.xz += uGyro * vec2(0.9, -0.9);
  return normalize(L);
}
// Gold leaf: shimmering highlights that slide when the device (or pointer) tilts.
vec3 lumeGoldLeaf(vec3 N, vec3 V, vec2 ll, float rough, float sparkleSeed) {
  vec3 L = lumeLightDir(ll);
  vec3 H = normalize(L + V);
  float nh = max(dot(N, H), 0.0);
  float spec = pow(nh, mix(70.0, 14.0, rough));
  float fres = pow(1.0 - max(dot(N, V), 0.0), 3.0);
  float day = daylightAt(ll);
  vec3 c = mix(LUME_GOLD_DEEP, LUME_GOLD, 0.35 + 0.65 * max(dot(N, L), 0.0));
  c += LUME_GOLD_HOT * spec * mix(1.4, 2.0, day);
  c += LUME_GOLD * fres * 0.4;
  return c;
}
float lumeHash(float n) { return fract(sin(n * 12.9898 + 4.1414) * 43758.5453); }
float lumeHash2(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
mat2 lumeRot(float a) { float c = cos(a), s = sin(a); return mat2(c, s, -s, c); }
// Site base on the ground (above the sea surface), nearest wrap copy.
vec3 lumeBase(vec2 siteXZ) {
  vec2 c = lumeNearest(siteXZ);
  vec3 b = groundPoint(c);
  b.y = max(b.y, 0.0);
  return b;
}
// Real northern winter strength for the Véu (day 0 = vernal equinox; solstice ≈ day 276).
float lumeWinter(float lat) {
  float d = uSeasonDay - (lat >= 0.0 ? 276.0 : 93.0);
  return 0.5 + 0.5 * cos(6.2831853 * d / 365.0);
}
`;

export const LUME_GLSL = WORLD_GLSL + LUME_COMMON;

/** CPU twin of GLSL lumeTypeKm(): [horizontal km per unit, vertical km per unit] by type index. Keep in sync. */
export const LUME_TYPE_KM: readonly [number, number][] = [
  [16.0, 3.6],
  [8.0, 2.2],
  [5.0, 1.8],
  [13.0, 2.4],
  [12.0, 2.2],
  [12.0, 1.8],
];
const FOOT_MUL = [2.4, 2.0, 1.3, 1.9, 1.4, 2.0];
/** CPU twin of GLSL lumeFootprintKm(): footprint diameter in km by type index. */
export function lumeFootprintKm(type: number): number {
  return LUME_TYPE_KM[type][0] * FOOT_MUL[type];
}

/** Shared fragment tail: linear colour → canvas. */
export const LUME_TAIL = /* glsl */ `
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
`;
