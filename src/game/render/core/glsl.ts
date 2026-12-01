/**
 * Shared GLSL chunks (GLSL ES 3.00; three.js ShaderMaterial on WebGL2 compiles as `#version 300 es`).
 *
 * Usage in any layer material (vertex AND fragment shader, once, at the top, before your code):
 *
 *   import { WORLD_GLSL } from "../core/contract";
 *   const mat = new THREE.ShaderMaterial({
 *     uniforms: { ...ctx.uniforms, uMine: { value: 1 } },   // spread = same {value} objects, so they stay live
 *     vertexShader: WORLD_GLSL + myVertexBody,
 *     fragmentShader: WORLD_GLSL + myFragmentBody,
 *   });
 *
 * WORLD_GLSL = COMMON_GLSL (shared uniform declarations, constants, colour, hash/noise)
 *            + PATTERSON_GLSL (projection forward/inverse)
 *            + WORLD_DATA_GLSL (data-texture declarations, decoders, groundY, sun).
 * Never redeclare any uniform declared here. Unused uniforms/functions cost nothing.
 *
 * Colour convention: every material writes LINEAR colour (may exceed 1 for bloom), then ends with
 *   #include <tonemapping_fragment>
 *   #include <colorspace_fragment>
 * (three converts to sRGB only when drawing to the canvas; render targets stay linear).
 * Author palettes in sRGB hex and convert with srgb2lin().
 */
import { LOCK_SUN_DIR } from "./clock";
import { HALF_W, LAT_NORTH, LAT_SOUTH, R_KM, W, Y_NORTH, Y_SOUTH, Z_DRAW_NORTH, Z_DRAW_SOUTH } from "./projection";

const f = (v: number) => (Number.isInteger(v) ? `${v}.0` : `${v}`);

/** Lattice cells around the world for the wrapping value noise (cell ≈ W / NOISE_CELLS ≈ 22 km at scale 1). */
export const NOISE_CELLS = 1820;

export const COMMON_GLSL = /* glsl */ `
// ---- TopKings shared uniforms (render-core; mutated every frame) ----
uniform float uAnimTime;      // s; animation clock, eases to a stop while paused, slowed under reduced motion, fixed by ?freeze
uniform float uRealTime;      // s; wall clock since renderer start (never freezes)
uniform float uPause;         // 0 running → 1 paused (eased ~0.6 s)
uniform float uDayOfYear;     // 0..365 fractional (day 0 = northern vernal equinox)
uniform float uSeasonDay;     // like uDayOfYear but low-passed (~2 s) at speeds 4–5: use for snow/foliage so seasons never flicker
uniform float uYearFrac;      // uSeasonDay / 365
uniform float uMonth;         // 0..12 fractional game month from uSeasonDay (month m = days [m·365/12, (m+1)·365/12))
uniform float uUtcHours;      // cosmetic clock, hours at lon 0 (0..24); 1 day = 180 s of uAnimTime at speed 1 (÷2, ÷3 at speeds 2, 3)
uniform vec2  uSubsolar;      // (lon, lat) of the subsolar point, RADIANS
uniform vec3  uSunDir;        // local sun direction at the view centre (scene space, y up); y < 0 = night there
uniform vec3  uKeyLightDir;   // fixed studio key light from the NW, high (normalised, points TO the light)
uniform float uNight;         // 0 day … 1 night at the view centre (smooth through twilight; includes uDayLock)
uniform float uDayLock;       // 0 normal … 1 ALWAYS DAY (speeds 4–5, eased). sunDirAt/daylightAt already apply it
uniform float uCloudAmount;   // 1 normal … 0 no clouds (speeds 4–5, eased): multiply cloud opacity/shadows by it
uniform float uSkyFade;       // 1 at the Atlas (≥ 9000 km) → 0 at ≤ 5000 km: clouds, stars, Nume veil only at high zoom
uniform float uWidthKm;       // visible map width at the view centre, km (40000 … 150)
uniform float uZoom;          // 0 at 40000 km → 1 at 150 km (log scale)
uniform float uBand;          // continuous band: 0 atlas, 1 campanha, 2 campo (= index + bandBlend)
uniform float uBandBlend;     // 0..1 blend toward the next closer band (CameraState.bandBlend)
uniform float uExaggeration;  // vertical exaggeration of land (scene y = km × uExaggeration); grows when zooming in
uniform float uSeabedScale;   // extra factor for sea-floor depth (seabed y = depthKm × uExaggeration × uSeabedScale)
uniform vec3  uCameraPos;     // camera position, scene km (wrapped copy near x ∈ [−W/2, W/2))
uniform vec2  uViewCenter;    // ground point at the view centre (x, z), scene km
uniform float uTilt;          // camera tilt from straight-down, radians (0 atlas … ~0.79 at 150 km)
uniform vec3  uWind;          // (dirX, dirZ, strength 0..1): prevailing wind at the view centre, scene axes
uniform sampler2D uCloudShadow;      // atmosphere writes it: R = shadow 0..1; uv = worldUv(xz) (+ uCloudShadowOffset), wraps in u
uniform float uCloudShadowStrength;  // 0 = no clouds yet; atmosphere sets ~0.3–0.5
uniform vec2  uCloudShadowOffset;    // uv offset for cheap drift (atmosphere owns)
uniform vec2  uGyro;          // −1..1 device tilt (or pointer position on desktop), smoothed — drives gold specular
uniform float uReducedMotion; // 1 if prefers-reduced-motion (uAnimTime is already slowed ×0.5)
uniform vec2  uResolution;    // drawing-buffer size in device px
uniform float uPixelRatio;    // device px per CSS px actually used (dynamic resolution included)
uniform float uPxAngle;       // km per CSS px at 1 km distance (= 2·tan(fov/2) / viewport CSS height)
uniform float uKmPerPixel;    // km per CSS px at the view centre
uniform float uWaterLayer;    // 1 when a water layer is registered (terrain then paints the seabed instead of a flat sea)

#define TK_PI 3.14159265359
#define TK_R ${f(R_KM)}
#define TK_W ${f(W)}
#define TK_HALF_W ${f(HALF_W)}
#define TK_Y_NORTH ${f(Y_NORTH)}
#define TK_Y_SOUTH ${f(Y_SOUTH)}
#define TK_LAT_NORTH ${f(LAT_NORTH)}
#define TK_LAT_SOUTH ${f(LAT_SOUTH)}
#define TK_Z_DRAW_NORTH ${f(Z_DRAW_NORTH)}
#define TK_Z_DRAW_SOUTH ${f(Z_DRAW_SOUTH)}
#define TK_NOISE_CELLS ${NOISE_CELLS}

vec3 srgb2lin(vec3 c) { return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c)); }
vec3 hex2lin(float r, float g, float b) { return srgb2lin(vec3(r, g, b) / 255.0); }
float tkLuma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }

// PCG hash (bit-exact mirror in src/game/render/core/noise.ts)
uint tkPcg(uint v) {
  uint s = v * 747796405u + 2891336453u;
  uint w = ((s >> ((s >> 28u) + 4u)) ^ s) * 277803737u;
  return (w >> 22u) ^ w;
}
float tkHash2(int x, int y) { return float(tkPcg(uint(x) * 1597334677u ^ tkPcg(uint(y)))) * (1.0 / 4294967295.0); }
float tkHash2s(int x, int y, int seed) { return float(tkPcg((uint(x) * 1597334677u) ^ tkPcg(uint(y) + uint(seed) * 2654435761u))) * (1.0 / 4294967295.0); }

// Wrapping value noise over the world: p = cell coords where x is periodic with 'period' cells.
float tkValueNoise(vec2 p, int period, int seed) {
  vec2 i = floor(p);
  vec2 fr = p - i;
  vec2 u = fr * fr * (3.0 - 2.0 * fr);
  int x0 = int(i.x);
  x0 = x0 - (x0 / period) * period; if (x0 < 0) x0 += period;
  int x1 = x0 + 1; if (x1 >= period) x1 -= period;
  int y0 = int(i.y);
  float a = tkHash2s(x0, y0, seed), b = tkHash2s(x1, y0, seed);
  float c = tkHash2s(x0, y0 + 1, seed), d = tkHash2s(x1, y0 + 1, seed);
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}
// World-anchored noise at a given cell size multiple: scale 1 → cell ≈ 22 km, scale 4 → ≈ 5.5 km …
// 'scale' must be a power of two (keeps the east–west wrap seamless). Returns 0..1.
float worldNoise(vec2 xz, float scale, int seed) {
  float cells = float(TK_NOISE_CELLS) * scale;
  float xw = mod(xz.x + TK_HALF_W, TK_W);
  vec2 p = vec2(xw, xz.y + TK_HALF_W) * (cells / TK_W);
  return tkValueNoise(p, int(cells + 0.5), seed);
}
// Wrapping cellular (Worley) noise. Returns (dx, dy, F1, id): vector from the sample to the nearest
// feature point and its distance, in cell units (cell ≈ 22 km / scale), plus a 0..1 id of that cell.
// Great for tree crowns, pebbles, crowds of miniatures. 'scale' must be a power of two.
vec4 worldCells(vec2 xz, float scale, int seed) {
  float cells = float(TK_NOISE_CELLS) * scale;
  int period = int(cells + 0.5);
  float xw = mod(xz.x + TK_HALF_W, TK_W);
  vec2 p = vec2(xw, xz.y + TK_HALF_W) * (cells / TK_W);
  vec2 i = floor(p); vec2 fr = p - i;
  vec4 best = vec4(0.0, 0.0, 9.0, 0.0);
  for (int y = -1; y <= 1; y++) {
    for (int x = -1; x <= 1; x++) {
      int cx = int(i.x) + x; cx = cx - (cx / period) * period; if (cx < 0) cx += period;
      int cy = int(i.y) + y;
      vec2 o = vec2(tkHash2s(cx, cy, seed), tkHash2s(cx, cy, seed + 1)) * 0.76 + 0.12;
      vec2 d = vec2(float(x), float(y)) + o - fr;
      float dd = dot(d, d);
      if (dd < best.z) best = vec4(d, dd, tkHash2s(cx, cy, seed + 2));
    }
  }
  best.z = sqrt(best.z);
  return best;
}
// 3-octave fBm built on worldNoise, 0..1 (mean 0.5).
float worldFbm(vec2 xz, float scale, int seed) {
  return 0.5333 * worldNoise(xz, scale, seed) + 0.2667 * worldNoise(xz, scale * 2.0, seed + 7) + 0.2 * worldNoise(xz, scale * 4.0, seed + 13);
}
`;

export const PATTERSON_GLSL = /* glsl */ `
// ---- Patterson projection (km). Scene: x = east, z = south (−y), y up ----
float pattersonY(float phi) {
  float p2 = phi * phi; float p4 = p2 * p2;
  return phi * (1.0148 + p4 * (0.23185 + p2 * (-0.14499 + p2 * 0.02406)));
}
float pattersonDY(float phi) {
  float p2 = phi * phi; float p4 = p2 * p2;
  return 1.0148 + p4 * (1.15925 + p2 * (-1.01493 + p2 * 0.21654));
}
// lat (degrees) of a Patterson y in km (Newton ×4, < 1e-6° in the crop)
float pattersonLat(float yKm) {
  float t = yKm / TK_R;
  float phi = t / 1.0148;
  for (int i = 0; i < 4; i++) phi -= (pattersonY(phi) - t) / pattersonDY(phi);
  return degrees(phi);
}
// lon/lat degrees → scene xz (lon not wrapped)
vec2 lonLatToXZ(vec2 ll) { return vec2(TK_R * radians(ll.x), -TK_R * pattersonY(radians(ll.y))); }
// scene xz → lon/lat degrees. lon is CONTINUOUS (= degrees(x/R), not wrapped; beyond ±180 on wrap copies):
// data textures repeat in u, so sampling stays seamless and mip derivatives never jump. Wrap with tkWrapLon if needed.
vec2 xzToLonLat(vec2 xz) { return vec2(degrees(xz.x / TK_R), pattersonLat(-xz.y)); }
float tkWrapLon(float lon) { return mod(lon + 180.0, 360.0) - 180.0; }
// Equirectangular texture uv of a lon/lat (row 0 = north; textures use RepeatWrapping in u)
vec2 lonLatToUv(vec2 ll) { return vec2((ll.x + 180.0) / 360.0, (90.0 - ll.y) / 180.0); }
// World uv in scene space (u wraps every W, v = 0 at the north crop, 1 at the south crop): cloud-shadow mapping
vec2 worldUv(vec2 xz) { return vec2((xz.x + TK_HALF_W) / TK_W, (xz.y + TK_Y_NORTH) / (TK_Y_NORTH - TK_Y_SOUTH)); }
`;

export const WORLD_DATA_GLSL = /* glsl */ `
// ---- Baked world data (see public/data/manifest.json; packing done by src/game/world) ----
uniform sampler2D tElevation; // R16F 4096×2048 LINEAR: elevation km (sea floor negative)
uniform sampler2D tSurface;   // RGBA8 4096×2048 LINEAR+mips: R ocean-coast SDF, G all-water SDF (enc (v−128)·150/127 km), B ice/glacier, A Imhof hillshade
uniform sampler2D tAux;       // RGBA8 2048×1024 LINEAR+mips: R land coverage, G lake coverage, B open-ocean distance (·2000 km), A roughness code
uniform sampler2D tSnow;      // RGBA8 4096×2048 NEAREST: month bit masks (manifest snow.png)
uniform sampler2D tClimate;   // RGBA8 2048×1024 LINEAR: R Tmean, G moisture, B seasonal half-range (manifest climate.webp)
uniform sampler2D tKoppen;    // RGBA8 2048×1024 NEAREST: R Köppen class 0..30
uniform sampler2D tOcean;     // RGBA8 1024×512 LINEAR: R SST, G SST range, B max sea ice

// Bicubic B-spline height (4 bilinear taps). Smooth, C2: use this for anything sitting on the ground.
float sampleHeightKm(vec2 ll) {
  vec2 size = vec2(4096.0, 2048.0);
  vec2 p = lonLatToUv(ll) * size - 0.5;
  vec2 i = floor(p); vec2 t = p - i;
  vec2 t2 = t * t, t3 = t2 * t;
  vec2 w0 = (1.0 - 3.0 * t + 3.0 * t2 - t3) / 6.0;
  vec2 w1 = (4.0 - 6.0 * t2 + 3.0 * t3) / 6.0;
  vec2 w2 = (1.0 + 3.0 * t + 3.0 * t2 - 3.0 * t3) / 6.0;
  vec2 w3 = t3 / 6.0;
  vec2 g0 = w0 + w1, g1 = w2 + w3;
  vec2 h0 = (w1 / g0) - 0.5 + i, h1 = (w3 / g1) + 1.5 + i;
  vec2 inv = 1.0 / size;
  float a = textureLod(tElevation, (vec2(h0.x, h0.y) + 0.5) * inv, 0.0).r;
  float b = textureLod(tElevation, (vec2(h1.x, h0.y) + 0.5) * inv, 0.0).r;
  float c = textureLod(tElevation, (vec2(h0.x, h1.y) + 0.5) * inv, 0.0).r;
  float d = textureLod(tElevation, (vec2(h1.x, h1.y) + 0.5) * inv, 0.0).r;
  return g0.y * (g0.x * a + g1.x * b) + g1.y * (g0.x * c + g1.x * d);
}
// Plain bilinear height (cheaper; for fragment effects)
float sampleHeightKmLinear(vec2 ll) { return textureLod(tElevation, lonLatToUv(ll), 0.0).r; }

// R/G (distance fields) always at LOD 0: a mip of an SDF chosen per 2×2 quad (implicit LOD) shows as
// texel-sized blocks wherever the resolution drops (mobile, dynamic resolution). B/A keep their mips.
vec4 surfaceAt(vec2 ll) {
  vec2 uv = lonLatToUv(ll);
  return vec4(textureLod(tSurface, uv, 0.0).rg, texture(tSurface, uv).ba);
}
// Bicubic B-spline (4 bilinear taps, LOD 0) of the surface channels: C2-smooth distance fields, so
// narrow ramps on them (beaches, wet lines, foam) never show the 4096×2048 texel grid.
vec4 surfaceAtSmooth(vec2 ll) {
  vec2 size = vec2(4096.0, 2048.0);
  vec2 p = lonLatToUv(ll) * size - 0.5;
  vec2 i = floor(p); vec2 t = p - i;
  vec2 t2 = t * t, t3 = t2 * t;
  vec2 w0 = (1.0 - 3.0 * t + 3.0 * t2 - t3) / 6.0;
  vec2 w1 = (4.0 - 6.0 * t2 + 3.0 * t3) / 6.0;
  vec2 w2 = (1.0 + 3.0 * t + 3.0 * t2 - 3.0 * t3) / 6.0;
  vec2 w3 = t3 / 6.0;
  vec2 g0 = w0 + w1, g1 = w2 + w3;
  vec2 h0 = (w1 / g0) - 0.5 + i, h1 = (w3 / g1) + 1.5 + i;
  vec2 inv = 1.0 / size;
  vec4 a = textureLod(tSurface, (vec2(h0.x, h0.y) + 0.5) * inv, 0.0);
  vec4 b = textureLod(tSurface, (vec2(h1.x, h0.y) + 0.5) * inv, 0.0);
  vec4 c = textureLod(tSurface, (vec2(h0.x, h1.y) + 0.5) * inv, 0.0);
  vec4 d = textureLod(tSurface, (vec2(h1.x, h1.y) + 0.5) * inv, 0.0);
  return g0.y * (g0.x * a + g1.x * b) + g1.y * (g0.x * c + g1.x * d);
}
vec4 surfaceAtLod(vec2 ll, float lod) { return textureLod(tSurface, lonLatToUv(ll), lod); }
float decodeSdfKm(float v) { return (v * 255.0 - 128.0) * (150.0 / 127.0); }
// Signed distance to the OCEAN coastline, km (+ inland, − at sea; lakes count as land), clamped ±150
float coastSdfKm(vec2 ll) { return decodeSdfKm(textureLod(tSurface, lonLatToUv(ll), 0.0).r); }
// Signed distance to ANY water (ocean + lakes), km (+ on dry land)
float shoreSdfKm(vec2 ll) { return decodeSdfKm(textureLod(tSurface, lonLatToUv(ll), 0.0).g); }
// Anti-aliased land coverage from the SDF (1 land, 0 ocean). aaKm ≈ ground km per pixel (e.g. uKmPerPixel)
float landMask(vec2 ll, float aaKm) { return smoothstep(-aaKm, aaKm, coastSdfKm(ll)); }
float iceMask(vec2 ll) { return texture(tSurface, lonLatToUv(ll)).b; }
// Imhof hillshade relative to flat ground (≈1 plain, <1 shade, >1 lit; NW light)
float reliefShade(vec2 ll) { return texture(tSurface, lonLatToUv(ll)).a / 0.70588; }
vec4 auxAt(vec2 ll) { return texture(tAux, lonLatToUv(ll)); }
float lakeMask(vec2 ll) { return texture(tAux, lonLatToUv(ll)).g; }
float oceanDistKm(vec2 ll) { return texture(tAux, lonLatToUv(ll)).b * 2000.0; }
// Sub-pixel terrain roughness (std-dev), km
float roughnessKm(vec2 ll) {
  float b = textureLod(tAux, lonLatToUv(ll), 0.0).a * 255.0;
  float r = max(0.0, (b - 4.0) / 8.0 / 31.0);
  return 1.2 * r * r;
}
// (Tmean °C, moisture 0..1, seasonal half-range °C)
vec3 climateAt(vec2 ll) {
  vec3 c = texture(tClimate, lonLatToUv(ll)).rgb;
  return vec3(c.r * 85.0 - 50.0, c.g, c.b * 40.0);
}
// Same as climateAt but bicubic B-spline (4 bilinear taps): no texel diamonds where palettes threshold
// moisture/temperature steeply (biome borders at campaign zoom).
vec3 climateAtSmooth(vec2 ll) {
  vec2 size = vec2(2048.0, 1024.0);
  vec2 p = lonLatToUv(ll) * size - 0.5;
  vec2 i = floor(p); vec2 t = p - i;
  vec2 t2 = t * t, t3 = t2 * t;
  vec2 w0 = (1.0 - 3.0 * t + 3.0 * t2 - t3) / 6.0;
  vec2 w1 = (4.0 - 6.0 * t2 + 3.0 * t3) / 6.0;
  vec2 w2 = (1.0 + 3.0 * t + 3.0 * t2 - 3.0 * t3) / 6.0;
  vec2 w3 = t3 / 6.0;
  vec2 g0 = w0 + w1, g1 = w2 + w3;
  vec2 h0 = (w1 / g0) - 0.5 + i, h1 = (w3 / g1) + 1.5 + i;
  vec2 inv = 1.0 / size;
  vec3 a = textureLod(tClimate, (vec2(h0.x, h0.y) + 0.5) * inv, 0.0).rgb;
  vec3 b = textureLod(tClimate, (vec2(h1.x, h0.y) + 0.5) * inv, 0.0).rgb;
  vec3 c = textureLod(tClimate, (vec2(h0.x, h1.y) + 0.5) * inv, 0.0).rgb;
  vec3 d = textureLod(tClimate, (vec2(h1.x, h1.y) + 0.5) * inv, 0.0).rgb;
  vec3 r = g0.y * (g0.x * a + g1.x * b) + g1.y * (g0.x * c + g1.x * d);
  return vec3(r.r * 85.0 - 50.0, r.g, r.b * 40.0);
}
// Air temperature (°C) on a game day for a climate sample at a latitude (continuous through the year)
float monthTempC(vec3 clim, float lat, float day) {
  float dCold = mix(118.0, 300.0, smoothstep(-4.0, 4.0, lat));
  return clim.x - clim.z * cos(6.28318530718 * (day - dCold) / 365.0);
}
int koppenAt(vec2 ll) { return int(texture(tKoppen, lonLatToUv(ll)).r * 255.0 + 0.5); }
// (SST °C, SST half-range °C, max sea ice 0..1)
vec3 oceanAt(vec2 ll) { vec3 c = texture(tOcean, lonLatToUv(ll)).rgb; return vec3(c.r * 34.0 - 2.0, c.g * 16.0, c.b); }

// Month bits from snow.png at one texel
ivec2 tkSnowBits(ivec2 px) {
  vec4 c = texelFetch(tSnow, ivec2((px.x % 4096 + 4096) % 4096, clamp(px.y, 0, 2047)), 0);
  int r = int(c.r * 255.0 + 0.5), g = int(c.g * 255.0 + 0.5), b = int(c.b * 255.0 + 0.5);
  return ivec2(r | ((g & 15) << 8), b | ((g >> 4) << 8));
}
float tkBit(int bits, int m) { return float((bits >> (m % 12)) & 1); }
// Snow cover 0..1 from the baked month masks, bilinear over 4 texels and blended between months
// (month: fractional game month, e.g. uMonth). x = land snow, y = sea ice.
vec2 snowIceAt(vec2 ll, float month) {
  vec2 p = lonLatToUv(ll) * vec2(4096.0, 2048.0) - 0.5;
  ivec2 i = ivec2(floor(p)); vec2 t = p - floor(p);
  float mf = month - 0.5; int m0 = int(floor(mf)); float mt = mf - floor(mf);
  m0 = (m0 + 12) % 12; int m1 = (m0 + 1) % 12;
  vec2 acc = vec2(0.0);
  for (int k = 0; k < 4; k++) {
    ivec2 o = ivec2(k & 1, k >> 1);
    ivec2 bits = tkSnowBits(i + o);
    float w = (o.x == 1 ? t.x : 1.0 - t.x) * (o.y == 1 ? t.y : 1.0 - t.y);
    acc += w * vec2(mix(tkBit(bits.x, m0), tkBit(bits.x, m1), mt), mix(tkBit(bits.y, m0), tkBit(bits.y, m1), mt));
  }
  return acc;
}
float snowAt(vec2 ll, float month) { return snowIceAt(ll, month).x; }
float seaIceAt(vec2 ll, float month) { return snowIceAt(ll, month).y; }

// Procedural relief detail (km) at close zoom, modulated by the baked roughness. Fades in below ~3000 km.
float tkDetailFade() { return smoothstep(3200.0, 900.0, uWidthKm); }
float groundDetailKm(vec2 xz, vec2 ll) {
  float fade = tkDetailFade();
  if (fade <= 0.0) return 0.0;
  float n = worldFbm(xz, 1.0, 11) * 2.0 - 1.0;
  float r1 = 1.0 - abs(worldNoise(xz, 2.0, 23) * 2.0 - 1.0);
  float r2 = 1.0 - abs(worldNoise(xz, 4.0, 29) * 2.0 - 1.0);
  float r3 = 1.0 - abs(worldNoise(xz, 8.0, 31) * 2.0 - 1.0);
  float ridged = 0.5 * r1 * r1 + 0.32 * r2 * r2 * r1 + 0.18 * r3 * r3 * r2;
  return fade * roughnessKm(ll) * (0.5 * n + 1.0 * (ridged - 0.33));
}

// THE ground height used by the terrain mesh, in km before exaggeration (land lifted into a slab,
// sea floor shaped so the coast is a clean bevel). Mirror on the CPU: WorldAssets.groundKmAt.
float groundKmLL(vec2 xz, vec2 ll) {
  float h = sampleHeightKm(ll);
  float sdf = coastSdfKm(ll);
  float landF = smoothstep(-1.5, 3.0, sdf);
  float land = max(h, 0.0) + 0.03 + 0.02 * smoothstep(0.0, 60.0, sdf) + max(groundDetailKm(xz, ll), -max(h, 0.0) * 0.6);
  float sea = min(h, -0.02) * uSeabedScale - 0.06;
  return mix(sea, land, landF);
}
float groundKm(vec2 xz) { return groundKmLL(xz, xzToLonLat(xz)); }
// Scene y of the ground at a scene xz (any wrap copy). Use this to sit anything on the terrain.
float groundY(vec2 xz) { return groundKm(xz) * uExaggeration; }
vec3 groundPoint(vec2 xz) { return vec3(xz.x, groundY(xz), xz.y); }

// Real astronomical sun direction at a lon/lat (ignores uDayLock). Prefer sunDirAt.
vec3 sunDirRawAt(vec2 ll) {
  float lam = radians(ll.x), phi = radians(ll.y);
  float dl = uSubsolar.x - lam, d = uSubsolar.y;
  float cd = cos(d), sd = sin(d), cp = cos(phi), sp = sin(phi), cl = cos(dl);
  return vec3(cd * sin(dl), sd * sp + cd * cp * cl, -(sd * cp - cd * sp * cl));
}
// Fixed afternoon sun used while the day is locked (speeds 4–5); mirrors LOCK_SUN_DIR in contract.ts.
const vec3 TK_LOCK_SUN = vec3(${LOCK_SUN_DIR.map(f).join(", ")});
// Local sun direction at a lon/lat (scene axes: x east, y up, z south). y = sin(sun elevation).
// Blends to TK_LOCK_SUN by uDayLock, so at speeds 4–5 every layer is lit everywhere with no terminator.
vec3 sunDirAt(vec2 ll) {
  vec3 s = sunDirRawAt(ll);
  if (uDayLock <= 0.0) return s;
  vec3 m = mix(s, TK_LOCK_SUN, uDayLock);
  float l = length(m);
  return l > 1e-4 ? m / l : TK_LOCK_SUN;
}
// 0 night … 1 day, smooth across twilight (sun elevation −6° … +4°); lifted to 1 by uDayLock.
float daylightAt(vec2 ll) { return mix(smoothstep(-0.105, 0.07, sunDirRawAt(ll).y), 1.0, uDayLock); }
// km per CSS pixel at a world position (for zoom-scaled miniatures: size = px · kmPerPixelAt(p))
float kmPerPixelAt(vec3 worldPos) { return distance(worldPos, uCameraPos) * uPxAngle; }

// ---- Fixed world size (structures, Nascente monuments, buildings, cities: GDD §3/§9 rule 1) ----
// They keep the same km at EVERY zoom (never multiply by kmPerPixelAt — that is for vegetation only);
// only the height follows the terrain exaggeration. localKm = model vertex in real km relative to
// the base (y up, real km of height). Returns the scene position.
vec3 fixedSizeWorldPos(vec2 anchorXZ, vec3 localKm) {
  return vec3(anchorXZ.x + localKm.x, groundY(anchorXZ) + localKm.y * uExaggeration, anchorXZ.y + localKm.z);
}
// On-screen CSS px spanned by 'sizeKm' at a world position (LOD: is the object readable from here?)
float fixedSizeScreenPx(float sizeKm, vec3 worldPos) { return sizeKm / max(kmPerPixelAt(worldPos), 1e-6); }
// 0 → 1 as a feature of 'featureKm' grows from ~1.5 px to ~6 px on screen: fade fine detail in as the camera comes close.
float fixedSizeDetail(float featureKm, vec3 worldPos) { return smoothstep(1.5, 6.0, fixedSizeScreenPx(featureKm, worldPos)); }

// ---- M1 hooks (docs/M1-SPEC.md §6). Values come from SharedUniforms; defaults make all of this a no-op. ----
uniform sampler2D tSimField;     // RGBA8 1024×512 NEAREST: owner = R + 256·G, B = ctrl strength, A = FIELD_FLAG bits
uniform sampler2D tSimPalette;   // RGBA8 256×256 NEAREST: polity id → sRGB colour (A = 255 alive)
uniform sampler2D tPoliticalA;   // render-political's own slots
uniform sampler2D tPoliticalB;
uniform float uPolitical;        // 0 hidden … 1 shown
uniform float uMapMode;          // 0 reinos · 1 culturas · 2 lume
uniform vec4  uPoliticalParams;
uniform sampler2D tGesso;        // R = painted/revealed 0..1 (equirect), render-world2/fog
uniform float uGesso;            // 0 = no névoa (default)
uniform vec4  uLacuna;           // (skyX km, skyZ km, radius km, strength) in night-veil sky space
uniform float uSilence;          // 0 → 1 Silêncio sweep progress
uniform sampler2D tNascenteLive; // RGBA8 N×1: texel i = Nascente i of nascentes.json (R live, G held, B depleting)
uniform float uNascenteLiveCount;
uniform sampler2D tSettleClear;  // RGBA8 2048×1024: settlement clearing discs (core/settleClear.ts)
uniform float uSettleClear;      // 0 = no data
// ---- M2a hooks (docs/M2-SPEC.md §7) ----
uniform sampler2D tSimOccupation; // RG8 1024×512 NEAREST: occupier = R + 256·G (0 = free), render-political
uniform float uOccupation;        // 0 = no occupation data (default)

#define TK_SIM_W 1024.0
#define TK_SIM_H 512.0
// Sim-grid uv of a lon/lat (same equirect mapping as every data texture).
vec2 simUv(vec2 ll) { return lonLatToUv(ll); }
// Texel centre of the sim cell containing ll (for NEAREST texelFetch-like sampling of tSimField).
ivec2 simCell(vec2 ll) {
  vec2 uv = lonLatToUv(ll);
  return ivec2(int(mod(floor(uv.x * TK_SIM_W), TK_SIM_W)), int(clamp(floor(uv.y * TK_SIM_H), 0.0, TK_SIM_H - 1.0)));
}
// Owner polity id at a cell (0 = none).
float simOwnerAt(ivec2 c) { vec4 f = texelFetch(tSimField, c, 0); return floor(f.r * 255.0 + 0.5) + 256.0 * floor(f.g * 255.0 + 0.5); }
// M2a: occupier polity id at a cell (0 = not occupied). Cheap early-out while uOccupation = 0.
float simOccupierAt(ivec2 c) {
  if (uOccupation < 0.5) return 0.0;
  vec4 f = texelFetch(tSimOccupation, c, 0);
  return floor(f.r * 255.0 + 0.5) + 256.0 * floor(f.g * 255.0 + 0.5);
}
// Palette colour (sRGB 0..1) of a polity id.
vec4 simPolityColor(float id) { return texelFetch(tSimPalette, ivec2(int(mod(id, 256.0)), int(floor(id / 256.0))), 0); }
// Névoa de gesso: 0 painted … 1 bare white plaster. NO derivatives inside (usable in vertex shaders).
float gessoAt(vec2 ll) { return uGesso <= 0.0 ? 0.0 : uGesso * (1.0 - texture(tGesso, lonLatToUv(ll)).r); }
// Live state of Nascente #idx (array index in nascentes.json): x = live power 0..1, y = held, z = depleting.
// Without sim data (uNascenteLiveCount = 0) every Nascente is fully lit and free.
vec3 nascenteLive(float idx) {
  if (uNascenteLiveCount < 0.5) return vec3(1.0, 0.0, 0.0);
  return texelFetch(tNascenteLive, ivec2(int(clamp(idx, 0.0, uNascenteLiveCount - 1.0)), 0), 0).rgb;
}
// 1 inside a settlement's clearing disc (town + fields: no trees), 0 outside. Vertex-safe (one texelFetch).
float settlementClearAt(vec2 ll) {
  if (uSettleClear <= 0.0) return 0.0;
  vec2 g = vec2((ll.x + 180.0) / 360.0 * 2048.0, (90.0 - ll.y) / 180.0 * 1024.0);
  vec2 c = floor(g);
  vec4 t = texelFetch(tSettleClear, ivec2(int(mod(c.x, 2048.0)), int(clamp(c.y, 0.0, 1023.0))), 0);
  if (t.a < 0.5) return 0.0;
  vec2 off = t.rg * 5.0 - 2.0 - (g - c);              // settlement − point, in cells
  float kmX = max(0.05, cos(radians(ll.y))) * 111.195 * (360.0 / 2048.0);
  float d = length(off * vec2(kmX, 111.195 * (180.0 / 1024.0)));
  float r = t.b * 255.0 / 4.0;
  return uSettleClear * (1.0 - smoothstep(r * 0.8, r, d));
}
// The Lacuna eats stars: 0 = sky untouched … 1 = void. 'sky' = night-veil sky-space km (atmosphere VEIL_FRAG).
float lacunaMask(vec2 sky) {
  if (uLacuna.w <= 0.0 || uLacuna.z <= 0.0) return 0.0;
  vec2 d = sky - uLacuna.xy;
  d.x = mod(d.x + TK_HALF_W, TK_W) - TK_HALF_W;
  float r = length(d) / uLacuna.z;
  return uLacuna.w * (1.0 - smoothstep(0.55, 1.0, r));
}
`;

/** Everything at once, in the right order. Prepend to vertex and fragment shaders. */
export const WORLD_GLSL = COMMON_GLSL + PATTERSON_GLSL + WORLD_DATA_GLSL;
