/**
 * Atmosphere shaders: painted cumulus deck (Atlas only), the cloud-shadow bake, and the sky veil
 * (warm distance haze, Iomar marbled-ink edges, night veil with stars and gold Nume constellations).
 *
 * All passes are fullscreen triangles that ray-cast horizontal planes from the camera, so they
 * need no geometry, wrap east–west for free (all noise is W-periodic) and cost one pass each.
 */
import { WORLD_GLSL } from "../core/contract";
import { CONST_CELL_H, CONST_CELL_W, CONST_COLS, CONST_ROWS, CONST_STARS } from "./constellations";

const f = (v: number) => (Number.isInteger(v) ? `${v}.0` : `${v}`);

export const FULLSCREEN_VERT = /* glsl */ `
varying vec2 vNdc;
void main() {
  vNdc = position.xy;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

/**
 * Shared cloud model: wind bands, real climatology by latitude/season/land, two-phase advected
 * density. No vortices or spirals (GDD §9: clouds are painted cumulus groups and frontal bands).
 *
 * Shape = a smooth MASS field (where cloud groups are; sheared and squashed into slanted frontal
 * bands in the storm tracks, a finer broken chain in the ITCZ) + soft hemispherical BODY domes and
 * LOBES that sculpt rounded cotton silhouettes on the group edges. A gate on the mass part removes
 * isolated specks, so the sky reads as a few coherent groups with clean gaps between them.
 * All sample periods divide TK_W, so the east–west wrap stays seamless.
 */
const CLOUD_GLSL = /* glsl */ `
uniform sampler2D tCloudNoise;
uniform vec4 uNoiseMean;
uniform float uTau;            // advected distance clock (km at unit wind)
uniform vec2 uKeyXZ;           // horizontal direction TO the key light (normalised)
uniform float uHiTh;
uniform float uQualityHi;      // 1 on mid/high (lobes)

#define T_MASS  (TK_W / 3.0)
#define T_TROP  (TK_W / 6.0)
#define T_BODY  (TK_W / 9.0)
#define T_LOBE  (TK_W / 9.0)
#define T_CURL  (TK_W / 28.0)
#define FRONT_SQ 1.7
// shear of the frontal sample: 3 whole noise periods per W, so the wrap stays seamless
#define FRONT_K (3.0 * T_MASS / (TK_W * FRONT_SQ))
#define HI_PERIOD 2600.0

// Zonal wind bands (unit ≈ 1): trade winds E→W, westerlies W→E, polar easterlies; z = south.
vec2 tkWind(float lat) {
  float a = abs(lat);
  float trade = 1.0 - smoothstep(17.0, 31.0, a);
  float west = smoothstep(29.0, 41.0, a) * (1.0 - smoothstep(57.0, 69.0, a));
  float polar = smoothstep(64.0, 75.0, a);
  float u = -0.8 * trade + 1.3 * west - 0.4 * polar;
  float s = lat >= 0.0 ? 1.0 : -1.0;
  float v = s * (0.25 * trade * smoothstep(3.0, 14.0, a) - 0.14 * west);
  return vec2(u, v);
}

// +1 in late July … −1 in late January (seasonal swing of the ITCZ and the storm tracks).
float tkSeasonSwing() { return cos(6.2831853 * (uSeasonDay - 200.0) / 365.0); }
float tkItczLat(float land) { float sp = tkSeasonSwing(); return 4.0 + 6.0 * sp + land * 6.0 * sp; }

// Storm-track weight (mid-latitude westerly belts): frontal bands.
float tkStorm(float lat) {
  float a = abs(lat);
  return smoothstep(33.0, 46.0, a) * (1.0 - smoothstep(66.0, 78.0, a));
}
// Tropical weight (ITCZ belt): broken chain of towering cumulus clusters.
float tkTrop(float lat) { return 1.0 - smoothstep(12.0, 22.0, abs(lat - tkItczLat(0.0))); }

// Climatological cover: ITCZ following the season (further over land: monsoons), clear subtropical
// highs (deserts clearest), storm tracks stronger in the winter hemisphere but light over land so
// the continents read, the Southern Ocean busy, oceans cloudier than land. Static: clouds drift through it.
float cloudCover(vec2 ll) {
  float lat = ll.y, a = abs(lat);
  float sp = tkSeasonSwing();
  vec2 uv = lonLatToUv(ll);
  float land = textureLod(tAux, uv, 3.0).r;
  float moist = textureLod(tClimate, uv, 2.0).g;
  float tz = (lat - tkItczLat(land)) / 7.0;
  float trop = exp(-tz * tz);
  float st = tkStorm(lat);
  float winter = lat >= 0.0 ? -sp : sp;
  float c = 0.14;
  c += 0.28 * trop;
  float sz = (a - 23.0) / 8.0;
  c -= 0.28 * exp(-sz * sz);
  c += st * (0.25 + 0.08 * winter);
  c += 0.06 * smoothstep(-40.0, -52.0, lat);
  c += (1.0 - land) * 0.09;
  // land stays mostly clear so the continents read (only the wet tropics keep their towers)
  // storm bands thin out near coasts (Newfoundland, Iceland, the British Isles stay legible)
  float nearLand = textureLod(tAux, uv, 5.0).r;
  c -= 0.1 * st * smoothstep(0.05, 0.4, nearLand) * (1.0 - land);
  c += land * ((moist - 0.45) * 0.45 - 0.15 - 0.2 * st - 0.06 * (1.0 - trop));
  return c;
}

// km per screen pixel at the sample (set by each pass before evaluating the field). Mip levels are
// chosen explicitly from it: the band/quality branches below are non-uniform control flow, where
// implicit-derivative texture() picks garbage mips (blocky squares and specks along band edges).
float gKmPx = 1.0;
float cn(vec2 q, float period, vec2 off, int ch) {
  vec4 t = textureLod(tCloudNoise, q / period + off, max(0.0, log2(gKmPx * 256.0 / period)));
  return ch == 0 ? t.r : ch == 1 ? t.g : t.b;
}

// x = full density, y = its mass part (for the speck gate).
vec2 hiRaw(vec2 q, float st, float tr, float hn) {
  float mass = cn(q, T_MASS, vec2(0.37, 0.11), 0) - uNoiseMean.r;
  if (st > 0.01) {
    // frontal bands: squashed across, sheared SW–NE (north) / NW–SE (south)
    vec2 fq = vec2(q.x, (q.y + hn * FRONT_K * q.x) * FRONT_SQ);
    // squashed across by FRONT_SQ: pick the mip of the compressed axis
    float front = textureLod(tCloudNoise, fq / T_MASS + vec2(0.21, 0.63), max(0.0, log2(gKmPx * 256.0 * FRONT_SQ / T_MASS))).r - uNoiseMean.r;
    mass = mix(mass, front, st * 0.85);
  }
  if (tr > 0.01) {
    float chain = cn(q, T_TROP, vec2(0.53, 0.29), 0) - uNoiseMean.r;
    mass = mix(mass, chain * 1.6, tr * 0.85);
  }
  mass *= 1.5;
  float body = cn(q, T_BODY, vec2(0.0), 1) - uNoiseMean.g;
  float lobe = cn(q, T_LOBE, vec2(0.71, 0.43), 2) - uNoiseMean.b;
  // fine cauliflower curls on the edges, only on mid/high quality
  float curl = uQualityHi > 0.5 ? cn(q, T_CURL, vec2(0.17, 0.89), 2) - uNoiseMean.b : 0.0;
  return vec2(mass + body * (0.55 + 0.2 * tr) + lobe * 0.1 + curl * 0.08, mass);
}

// Two-phase advection (flow-map style): shapes travel with the wind band of their latitude and
// slowly re-form, so shear between bands never tears them apart. Variance-preserving blend.
vec2 hiField(vec2 p, float lat) {
  vec2 w = tkWind(lat);
  float st = tkStorm(lat);
  float tr = tkTrop(lat);
  float hn = lat >= 0.0 ? 1.0 : -1.0;
  float ph = uTau / HI_PERIOD;
  float f1 = fract(ph), f2 = fract(ph + 0.5);
  float k1 = floor(ph), k2 = floor(ph + 0.5);
  vec2 o1 = vec2(fract(k1 * 0.6180339), fract(k1 * 0.4142135)) * 7919.0;
  vec2 o2 = vec2(fract(k2 * 0.6180339 + 0.5), fract(k2 * 0.4142135 + 0.25)) * 7919.0;
  float w1 = 1.0 - abs(2.0 * f1 - 1.0);
  float w2 = 1.0 - w1;
  vec2 r = hiRaw(p - w * ((f1 - 0.5) * HI_PERIOD) + o1, st, tr, hn) * w1 + hiRaw(p - w * ((f2 - 0.5) * HI_PERIOD) + o2, st, tr, hn) * w2;
  return r * inversesqrt(w1 * w1 + w2 * w2);
}

// Final density: cover + field, minus a gate that removes lone specks outside the cloud groups.
float hiDensity(float cov, vec2 fld, float th) {
  float g = smoothstep(-0.05, 0.07, cov + fld.y - th);
  return cov + fld.x - (1.0 - g) * 0.55;
}

float tkCropFade(float lat) {
  return 1.0 - max(smoothstep(TK_LAT_NORTH - 4.0, TK_LAT_NORTH + 1.0, lat), smoothstep(TK_LAT_SOUTH + 3.0, TK_LAT_SOUTH - 2.0, lat));
}
`;

/** Ray helpers for fullscreen passes. */
const RAY_GLSL = /* glsl */ `
uniform mat4 uInvViewProj;
varying vec2 vNdc;
vec3 tkRayDir() {
  vec4 fp = uInvViewProj * vec4(vNdc, 1.0, 1.0);
  return normalize(fp.xyz / fp.w - uCameraPos);
}
vec3 lin(float r, float g, float b) { return srgb2lin(vec3(r, g, b) / 255.0); }
`;

/**
 * Painted maquete cumulus, cotton sculpted with light: cream-white tops toward the sun, pale
 * lavender mid-tones, soft violet-blue undersides peeking out on the shaded edges, a silver rim on
 * the lit edge. Warm peach-cream (never orange) at low sun; moonlit silver-blue at night, drawn
 * above the night veil so the shapes stay readable but quiet. Two soft tone steps = painted look.
 */
const SHADE_GLSL = /* glsl */ `
// Rounded "cotton" height: steep at the silhouette (like the flank of a dome), soft-saturated
// inside so group interiors read as sunlit tops and only the domes and creases model the light.
float cottonH(float d, float th) { float x = max(d - th, 0.0); return 1.0 - exp(-x * 5.0) + 0.35 * x; }

vec4 shadeCloud(float d, float dl, float th, float fw, vec2 ll, float lk) {
  // feathered silhouette: the ramp is wide in density units (not only in pixels), so the edge
  // dissolves softly at every DPR instead of stepping along the 2x2 derivative quads
  float a = smoothstep(th - fw, th + 0.15 + fw * 2.0, d);
  a *= 0.4 + 0.6 * a;
  float h = cottonH(d, th);
  float hl = cottonH(dl, th);
  float thick = smoothstep(th, th + 0.32, d);
  // slope toward the light: positive = facing the sun
  float lit = clamp(0.64 + (h - hl) * lk + 0.1 * min(h, 1.0), 0.0, 1.0);
  float b = lit * 2.0;
  float bq = (floor(b) + smoothstep(0.3, 0.7, fract(b))) / 2.0;
  lit = mix(lit, bq, 0.15);
  vec3 sd = sunDirAt(ll);
  float day = smoothstep(-0.11, 0.06, sd.y);
  float gold = smoothstep(0.32, 0.02, sd.y) * day;
  vec3 litC = mix(lin(255., 251., 241.), lin(255., 232., 196.), gold);
  vec3 midC = mix(lin(229., 231., 248.), lin(240., 218., 208.), gold);
  vec3 shC  = mix(lin(150., 152., 218.), lin(138., 124., 198.), gold);
  vec3 c = mix(shC, midC, smoothstep(0.05, 0.5, lit));
  c = mix(c, litC, smoothstep(0.5, 0.95, lit));
  // soft undersides peek out at the thin edges on the shadow side
  float edge = 1.0 - smoothstep(th, th + 0.11, d);
  c = mix(c, shC, edge * smoothstep(0.7, 0.2, lit) * 0.75);
  // silver lining on the side facing the light
  float rim = edge * smoothstep(0.5, 0.9, lit);
  c += rim * 0.2 * litC;
  // night: moonlit silver-blue, brighter tops, deep indigo undersides
  vec3 cn = mix(lin(40., 50., 112.), lin(172., 188., 238.), smoothstep(0.15, 0.95, lit));
  cn = mix(cn, lin(72., 84., 150.), (1.0 - h) * 0.35);
  cn += rim * 0.22 * lin(220., 230., 255.);
  c = mix(cn, c, day);
  // light, airy deck: cores at ~3/4 opacity so the land always shows through a little
  float alpha = a * mix(0.6, 0.74, thick) * mix(0.7, 1.0, day);
  return vec4(c, alpha);
}
`;

export const CLOUD_HI_FRAG = WORLD_GLSL + RAY_GLSL + CLOUD_GLSL + SHADE_GLSL + /* glsl */ `
uniform float uHiAlt;
uniform float uHiFade;         // uSkyFade · uCloudAmount (CPU)
void main() {
  vec3 ro = uCameraPos;
  vec3 rd = tkRayDir();
  // No discard (and no branch) before the derivative below: derivatives in a partly discarded
  // 2x2 quad are undefined, which on phones broke the deck into quad-sized blocks and square specks.
  // Invalid rays are carried as a flag and dropped by the single discard at the end.
  bool valid = rd.y < -1e-4 && ro.y > uHiAlt + 1.0;
  float t = (uHiAlt - ro.y) / min(rd.y, -1e-4);
  vec3 P = ro + rd * max(t, 0.0);
  vec2 ll = xzToLonLat(P.xz);
  float cov = cloudCover(ll);
  // fading out (zoom / fast speeds): clouds shrink and dissolve rather than only going transparent
  float th = uHiTh + 0.22 * (1.0 - uHiFade);
  float kmpp = kmPerPixelAt(P);
  gKmPx = kmpp / max(uPixelRatio, 1.0);
  float d = hiDensity(cov, hiField(P.xz, ll.y), th);
  // screen-space width of the density, bounded so a stray derivative can never blow the edge up
  float fw = clamp(fwidth(d), 1e-4, 0.2);
  // light probe a few pixels toward the sun: fine enough to model the curls at every zoom
  float off = clamp(kmpp * 6.0, 50.0, 190.0);
  float dl = hiDensity(cov, hiField(P.xz + uKeyXZ * off, ll.y), th);
  vec4 c = shadeCloud(d, dl, th, fw, ll, 1.2 * sqrt(190.0 / off));
  c.a *= smoothstep(0.0, 0.5, uHiFade) * tkCropFade(ll.y);
  if (!valid || !(c.a >= 0.002)) discard;
  gl_FragColor = vec4(c.rgb * c.a, c.a);
}
`;

/** Bakes the cloud shadow (R) in world uv for the terrain/water/vegetation to sample. */
export const SHADOW_FRAG = WORLD_GLSL + /* glsl */ `
uniform vec2 uRTSize;
uniform vec2 uHiShift;
uniform float uHiFade;
` + CLOUD_GLSL + /* glsl */ `
void main() {
  vec2 uv = gl_FragCoord.xy / uRTSize;
  vec2 xz = vec2(uv.x * TK_W - TK_HALF_W, uv.y * (TK_Y_NORTH - TK_Y_SOUTH) - TK_Y_NORTH);
  vec2 p = xz + uHiShift;
  vec2 ll = xzToLonLat(p);
  float cov = cloudCover(ll);
  float th = uHiTh + 0.22 * (1.0 - uHiFade);
  float s = 0.0;
  if (cov > th - 1.0) {
    gKmPx = TK_W / uRTSize.x;
    float d = hiDensity(cov, hiField(p, ll.y), th);
    s = smoothstep(th - 0.02, th + 0.22, d) * 0.85 * tkCropFade(ll.y);
  }
  gl_FragColor = vec4(s, 0.0, 0.0, 1.0);
}
`;

/**
 * Sky veil: warm distance haze (tilted views), the Iomar beyond the crop as living marbled ink,
 * and on the night side a translucent veil with twinkling stars and gold Nume constellations.
 * Premultiplied output (blend ONE, ONE_MINUS_SRC_ALPHA).
 */
export const VEIL_FRAG = WORLD_GLSL + RAY_GLSL + /* glsl */ `
uniform sampler2D tCloudNoise;
uniform sampler2D tConst;
uniform float uCenterDist;
uniform float uVeilAlt;
uniform float uHaze;

#define CONST_COLS ${CONST_COLS}
#define CONST_ROWS ${CONST_ROWS}
#define CONST_STARS ${CONST_STARS}
#define CONST_CW ${f(CONST_CELL_W)}
#define CONST_CH ${f(CONST_CELL_H)}

void over(inout vec4 acc, vec3 c, float a) { acc.rgb = c * a + acc.rgb * (1.0 - a); acc.a = a + acc.a * (1.0 - a); }

float segDist(vec2 p, vec2 a, vec2 b, out float h) {
  vec2 pa = p - a, ba = b - a;
  h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-6), 0.0, 1.0);
  return length(pa - ba * h);
}

// One octave of the star field: cells of 'cell' km in sky space, x periodic with 'n' cells per W.
vec3 starOctave(vec2 sky, float n, float kmpp, int seed) {
  float cell = TK_W / n;
  vec2 g = sky / cell;
  vec2 i = floor(g);
  int ix = int(mod(i.x, n));
  int iy = int(i.y);
  float h0 = tkHash2s(ix, iy, seed);
  if (h0 > 0.62) return vec3(0.0);
  vec2 sp = (i + 0.18 + 0.64 * vec2(tkHash2s(ix, iy, seed + 1), tkHash2s(ix, iy, seed + 2))) * cell;
  float dpx = length(sky - sp) / kmpp;
  float mag = pow(tkHash2s(ix, iy, seed + 3), 3.0);
  float tw = 0.65 + 0.35 * sin(uAnimTime * (1.3 + 2.7 * tkHash2s(ix, iy, seed + 4)) + h0 * 40.0);
  float r = 0.55 + 1.1 * mag;
  float core = exp(-dpx * dpx / (r * r));
  vec2 dd = abs(sky - sp) / kmpp;
  float spark = mag > 0.55 ? (exp(-dd.x * 1.6) * exp(-dd.y * 0.35) + exp(-dd.y * 1.6) * exp(-dd.x * 0.35)) * (mag - 0.55) * 1.6 : 0.0;
  float temp = tkHash2s(ix, iy, seed + 5);
  vec3 col = temp < 0.2 ? lin(255., 214., 150.) : temp < 0.6 ? lin(236., 240., 255.) : lin(178., 200., 255.);
  return col * (core * (0.35 + 1.6 * mag) + spark) * tw;
}

// Soft, sparse stars for the Iomar margin (world-fixed). Cells about 46 CSS px across with at
// most one star each, two octaves crossfaded so the density on screen holds at every zoom.
// Round gaussian points never smaller than ~1 px (no single-pixel glitter), slow breathing,
// mostly pale blue-white with a rare warm gold one; only the brightest grow a faint glint.
vec3 iomarStar(vec2 p, float n, float kmpp, int seed) {
  float cell = TK_W / n;
  vec2 i = floor(p / cell);
  int ix = int(mod(i.x, n));
  int iy = int(i.y);
  float h0 = tkHash2s(ix, iy, seed);
  if (h0 > 0.42) return vec3(0.0);
  vec2 sp = (i + 0.2 + 0.6 * vec2(tkHash2s(ix, iy, seed + 1), tkHash2s(ix, iy, seed + 2))) * cell;
  vec2 dd = (p - sp) / kmpp;
  float mag = tkHash2s(ix, iy, seed + 3);
  mag = mag * mag * mag;
  float r = 1.1 + 1.3 * mag;
  float core = exp(-dot(dd, dd) / (r * r));
  float halo = exp(-length(dd) / (2.5 + 4.0 * mag)) * 0.12 * mag;
  vec2 ad = abs(dd);
  float glint = mag > 0.6 ? (exp(-ad.x * 1.1) * exp(-ad.y * 0.3) + exp(-ad.y * 1.1) * exp(-ad.x * 0.3)) * (mag - 0.6) * 0.9 : 0.0;
  float tw = 0.72 + 0.28 * sin(uAnimTime * (0.5 + 0.9 * tkHash2s(ix, iy, seed + 4)) + h0 * 40.0);
  float temp = tkHash2s(ix, iy, seed + 5);
  vec3 col = temp < 0.12 ? lin(255., 214., 150.) : temp < 0.6 ? lin(226., 232., 255.) : lin(176., 196., 255.);
  return col * (core * (0.3 + 1.1 * mag) + halo + glint) * tw;
}
vec3 iomarStars(vec2 p, float kmpp) {
  float m = log2(TK_W / (46.0 * kmpp * 16.0));
  float m0 = floor(m);
  float fm = m - m0;
  // the fading octave dims instead of popping
  return iomarStar(p, 16.0 * exp2(m0), kmpp, 211) * (1.0 - fm) + iomarStar(p, 16.0 * exp2(m0 + 1.0), kmpp, 307) * fm;
}

void main() {
  vec3 ro = uCameraPos;
  vec3 rd = tkRayDir();
  vec4 acc = vec4(0.0);

  // ---- ground hit (y = 0) ----
  bool hit = rd.y < -1e-4;
  float tg = hit ? -ro.y / rd.y : 1e7;
  vec3 G = ro + rd * tg;
  vec2 llg = hit ? xzToLonLat(G.xz) : vec2(0.0, 90.0);
  float dayG = daylightAt(llg);

  // ---- warm distance haze (tilted views) ----
  if (uHaze > 0.0) {
    float r = tg / max(uCenterDist, 1.0);
    float hz = smoothstep(0.95, 2.3, r) * uHaze;
    vec3 hcDay = mix(lin(246., 226., 196.), lin(200., 218., 246.), 0.3);
    vec3 hcNight = lin(40., 46., 98.);
    over(acc, mix(hcNight, hcDay, dayG), hz * mix(0.7, 1.0, dayG));
  }

  // ---- the Iomar beyond the crop: slow marbled ink under a soft, sparse field of stars ----
  // Evaluated without branches so the derivative below is always defined (a partly active 2x2
  // quad gives garbage derivatives on phones), and every sample is band-limited to the pixel
  // footprint: sub-pixel marbling fades into its average tint instead of aliasing into speckle.
  float lat = llg.y;
  float e = hit ? max(smoothstep(TK_LAT_NORTH - 3.5, TK_LAT_NORTH + 4.5, lat), smoothstep(TK_LAT_SOUTH + 3.0, TK_LAT_SOUTH - 6.5, lat)) : 1.0;
  {
    float kmG = hit ? max(kmPerPixelAt(G), 1e-3) : uKmPerPixel;
    float kmDev = kmG / max(uPixelRatio, 1.0);
    float tm = uAnimTime * 0.012;
    // W/12 keeps every sample period a whole divisor of W (seamless east-west wrap)
    float per = TK_W / 12.0;
    vec2 q = G.xz / per;
    float lodA = max(0.0, log2(kmDev * 256.0 / (per * 2.0)) + 0.5);
    float lodB = max(0.0, log2(kmDev * 256.0 / per) + 1.0);
    vec2 w1 = textureLod(tCloudNoise, q * 0.5 + vec2(tm, tm * 0.4), lodA).ra - 0.5;
    vec2 w2 = textureLod(tCloudNoise, q + w1 * 1.4 + vec2(-tm * 0.7, tm * 0.5), lodB).rg - 0.5;
    float m = textureLod(tCloudNoise, q * 0.75 + w2 * 1.2 + w1 * 0.6, lodB).r;
    float s = m * 9.0 + tm * 6.0;
    float fwS = clamp(fwidth(s), 1e-3, 4.0);
    // contour lines only where they span a few pixels; finer ones melt into a soft sheen
    float lineVis = 1.0 - smoothstep(0.06, 0.2, fwS);
    float fineVis = 1.0 - smoothstep(0.02, 0.06, fwS);
    float line = (1.0 - smoothstep(0.0, fwS * 1.5 + 0.05, abs(fract(s) - 0.5))) * lineVis;
    float fine = (1.0 - smoothstep(0.0, fwS * 3.0 + 0.03, abs(fract(s * 3.0 + 0.25) - 0.5))) * fineVis;
    // deep ink-blue, never black: the void reads as velvet, not as a hole
    vec3 col = mix(lin(26., 36., 82.), lin(46., 58., 122.), smoothstep(0.25, 0.8, m));
    col = mix(col, lin(70., 60., 134.), smoothstep(0.62, 0.9, m) * 0.5);
    col += lin(96., 112., 190.) * (line * 0.45 + 0.05 * (1.0 - lineVis)) + fine * lin(70., 80., 150.) * 0.14;
    // wet gold at the shore of the dried world (the Lume is the ink still wet)
    float shore = smoothstep(0.08, 0.4, e) * (1.0 - smoothstep(0.45, 0.9, e));
    // (only lines several pixels long turn gold; finer ones would break into warm specks)
    float goldVis = 1.0 - smoothstep(0.03, 0.1, fwS);
    col += (line * goldVis + 0.1 * (1.0 - goldVis)) * shore * lin(255., 196., 92.) * 0.85;
    // stars of the unwritten sky: Atlas only (uSkyFade), deep in the Iomar, away from the shore
    float sv = smoothstep(0.45, 0.95, e) * uSkyFade * (1.0 - 0.5 * uDayLock);
    if (sv > 0.001) col += iomarStars(G.xz, kmG) * sv;
    float a = clamp(e * 1.35 + (m - 0.5) * 1.1 * (1.0 - e) * step(0.02, e) - 0.05, 0.0, 1.0);
    a = smoothstep(0.0, 1.0, a);
    if (e > 0.0) over(acc, col, a);
  }

  // ---- night veil with stars and gold Nume constellations ----
  // Atlas only (uSkyFade) and never while time races (uDayLock); near the ground night is just lighting
  float night = (1.0 - dayG) * uSkyFade * (1.0 - uDayLock);
  if (night > 0.01 && ro.y > uVeilAlt) {
    float tv = (uVeilAlt - ro.y) / rd.y;
    vec3 V = ro + rd * tv;
    float kmpp = max(kmPerPixelAt(V), 1e-4);
    // sky space: stars ride with the night (fixed relative to the sun's meridian)
    float subX = uSubsolar.x * TK_R;
    vec2 sky = vec2(V.x - subX, V.z);
    sky.x = mod(sky.x, TK_W);
    float nv = night;
    // translucent blue-violet veil + a faint river of sky dust
    float bz = (sky.y + 1800.0 - 2400.0 * sin(sky.x * 6.2831853 / TK_W * 2.0 + 0.7)) / 1700.0;
    float band = exp(-bz * bz);
    float dust = texture(tCloudNoise, sky / (TK_W / 9.0)).r;
    over(acc, lin(26., 26., 78.), 0.14 * nv);
    acc.rgb += lin(110., 80., 190.) * band * smoothstep(0.35, 0.8, dust) * 0.10 * nv;
    acc.rgb += lin(70., 130., 170.) * band * smoothstep(0.55, 0.85, texture(tCloudNoise, sky / (TK_W / 29.0)).a) * 0.05 * nv;
    // stars: two octaves crossfaded so density on screen stays even at every zoom
    float m = log2(TK_W / (26.0 * kmpp * 16.0));
    float m0 = floor(m);
    float fm = m - m0;
    vec3 st = starOctave(sky, 16.0 * exp2(m0), kmpp, 71) * (1.0 - fm) + starOctave(sky, 16.0 * exp2(m0 + 1.0), kmpp, 113) * fm;
    st *= 1.0 + band * 0.8;
    float lac = 1.0 - lacunaMask(sky);   // M1: the Lacuna eats stars (no-op while uLacuna.w = 0)
    nv *= lac;
    acc.rgb += st * nv * 0.9;

    // constellations
    {
      vec2 cg = vec2(sky.x / CONST_CW, (sky.y - TK_Y_NORTH * -1.0) / CONST_CH);
      int col = int(floor(cg.x)) % CONST_COLS;
      int row = int(floor(cg.y));
      if (row >= 0 && row < CONST_ROWS) {
        int ci = row * CONST_COLS + col;
        vec2 local = vec2(sky.x - float(col) * CONST_CW, sky.y + TK_Y_NORTH - float(row) * CONST_CH);
        float lineA = 0.0, starA = 0.0, halo = 0.0;
        for (int k = 0; k < CONST_STARS; k++) {
          vec4 s = texelFetch(tConst, ivec2(k, ci), 0);
          if (s.z <= 0.0) break;
          float dpx = length(local - s.xy) / kmpp;
          float pulse = 0.75 + 0.25 * sin(uAnimTime * 0.9 + float(k) * 1.7 + float(ci));
          float r = 1.1 + 1.5 * s.z;
          starA += exp(-dpx * dpx / (r * r)) * (0.6 + 0.6 * s.z) * pulse;
          halo += exp(-dpx / (5.0 + 6.0 * s.z)) * s.z * 0.22;
          vec2 dd = abs(local - s.xy) / kmpp;
          starA += (exp(-dd.x * 1.3) * exp(-dd.y * 0.22) + exp(-dd.y * 1.3) * exp(-dd.x * 0.22)) * s.z * 0.35 * pulse;
          if (s.w >= 0.0) {
            vec4 pp = texelFetch(tConst, ivec2(int(s.w), ci), 0);
            float h;
            float dl = segDist(local, pp.xy, s.xy, h) / kmpp;
            float segPx = length(s.xy - pp.xy) / kmpp;
            // leave a gap around each star, gold thread with a light running along it
            float gap = smoothstep(r * 2.2, r * 3.4, h * segPx) * smoothstep(r * 2.2, r * 3.4, (1.0 - h) * segPx);
            float run = 0.55 + 0.45 * smoothstep(0.75, 1.0, sin(h * 6.2831853 - uAnimTime * 1.4 + float(k)));
            lineA = max(lineA, (1.0 - smoothstep(0.25, 1.05, dl)) * gap * run);
          }
        }
        float cv = nv;
        vec3 gold = lin(255., 196., 98.);
        acc.rgb += gold * (lineA * 0.55 + halo) * cv;
        acc.rgb += mix(gold, vec3(1.0, 0.95, 0.85), 0.35) * starA * 2.2 * cv;
      }
    }
  }

  gl_FragColor = acc;
}
`;
