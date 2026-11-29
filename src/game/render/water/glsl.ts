/**
 * Water GLSL helpers shared by the sea, lakes and rivers (water owner).
 * Prepended AFTER WORLD_GLSL. Everything animated runs on uAnimTime (freezes on pause).
 */

export const WATER_COMMON_GLSL = /* glsl */ `
// ---- TopKings water helpers ----
uniform sampler2D tLume;      // R8 equirect: Lume proximity 0..1 (nascentes + veios), built by the water layer
uniform float uWaterDetail;   // 0 low quality … 1 high quality

float wSat(float v) { return clamp(v, 0.0, 1.0); }
vec3 WC(float r, float g, float b) { return srgb2lin(vec3(r, g, b) / 255.0); }

// Cell count around the world for an octave level l (cell ≈ 22 km · 2^-l); integer so the wrap is exact
// at every scale (worldNoise/worldCells need power-of-two scales ≥ 1/4, these don't).
float wCellCount(float l) { return max(6.0, floor(1820.0 * exp2(l) + 0.5)); }
// Octave level so a cell is ~targetPx CSS px on screen at kmpp km/px.
// Returns (level floor, blend toward the finer octave, px per cell of the coarser octave).
vec3 wOctave(float kmpp, float targetPx) {
  float l = log2(22.0 / max(targetPx * kmpp, 1e-4));
  float l0 = floor(l);
  return vec3(l0, smoothstep(0.0, 1.0, l - l0), targetPx * exp2(l - l0));
}
vec2 wCellSpace(vec2 xz, float cells) {
  float xw = mod(xz.x + TK_HALF_W, TK_W);
  return vec2(xw, xz.y + TK_HALF_W) * (cells / TK_W);
}
float wNoise(vec2 xz, float cells, int seed) { return tkValueNoise(wCellSpace(xz, cells), int(cells), seed); }
// Worley over an integer cell count (dx, dy, F1, id) in cell units.
vec4 wCells(vec2 xz, float cells, int seed) {
  int period = int(cells);
  vec2 p = wCellSpace(xz, cells);
  vec2 i = floor(p); vec2 fr = p - i;
  vec4 best = vec4(0.0, 0.0, 9.0, 0.0);
  for (int y = -1; y <= 1; y++) {
    for (int x = -1; x <= 1; x++) {
      int cx = int(i.x) + x; cx = cx - (cx / period) * period; if (cx < 0) cx += period;
      int cy = int(i.y) + y;
      vec2 o = vec2(tkHash2s(cx, cy, seed), tkHash2s(cx, cy, seed + 1)) * 0.7 + 0.15;
      vec2 d = vec2(float(x), float(y)) + o - fr;
      float dd = dot(d, d);
      if (dd < best.z) best = vec4(d, dd, tkHash2s(cx, cy, seed + 2));
    }
  }
  best.z = sqrt(best.z);
  return best;
}
// Worley with borders: (F1, distance to the nearest cell border ≈ (F2−F1)/2, id, id2), cell units.
vec4 wCellsEdge(vec2 xz, float cells, int seed) {
  int period = int(cells);
  vec2 p = wCellSpace(xz, cells);
  vec2 i = floor(p); vec2 fr = p - i;
  float f1 = 9.0, f2 = 9.0; vec2 d1 = vec2(0.0); vec2 d2 = vec2(0.0); float id = 0.0, id2 = 0.0;
  for (int y = -1; y <= 1; y++) {
    for (int x = -1; x <= 1; x++) {
      int cx = int(i.x) + x; cx = cx - (cx / period) * period; if (cx < 0) cx += period;
      int cy = int(i.y) + y;
      vec2 o = vec2(tkHash2s(cx, cy, seed), tkHash2s(cx, cy, seed + 1)) * 0.8 + 0.1;
      vec2 d = vec2(float(x), float(y)) + o - fr;
      float dd = dot(d, d);
      if (dd < f1) { f2 = f1; d2 = d1; f1 = dd; d1 = d; id = tkHash2s(cx, cy, seed + 2); id2 = tkHash2s(cx, cy, seed + 3); }
      else if (dd < f2) { f2 = dd; d2 = d; }
    }
  }
  // exact distance to the bisector between the two nearest feature points (straight polygon edges)
  vec2 m = 0.5 * (d1 + d2);
  vec2 n = d2 - d1;
  float edge = dot(m, n) / max(length(n), 1e-4);
  return vec4(sqrt(f1), edge, id, id2);
}
// Seed of an ABSOLUTE octave level: the octave pair (l, l+1) is crossfaded and the pixel's level floor
// changes along constant-km/px arcs under a tilted camera, so everything an octave draws (seed, phase,
// speed) must depend on its absolute level only — never on whether it sits in the coarse or fine slot —
// or the pattern jumps along those arcs (seams).
int wLevelSeed(int seed, float level, int stride) { return seed + stride * (int(level) + 64); }
// Scale-adaptive value noise (features ~targetPx on screen), crossfaded between octaves.
float wAdaptiveNoise(vec2 xz, float kmpp, float targetPx, int seed) {
  vec3 o = wOctave(kmpp, targetPx);
  float a = wNoise(xz, wCellCount(o.x), wLevelSeed(seed, o.x, 5));
  float b = wNoise(xz, wCellCount(o.x + 1.0), wLevelSeed(seed, o.x + 1.0, 5));
  return mix(a, b, o.y);
}
// Adaptive value noise drifting at 'vel' cells per second (same on-screen speed at every zoom).
float wFlowNoise(vec2 xz, float kmpp, float targetPx, int seed, vec2 vel, float t) {
  vec3 o = wOctave(kmpp, targetPx);
  float c0 = wCellCount(o.x), c1 = wCellCount(o.x + 1.0);
  float a = tkValueNoise(wCellSpace(xz, c0) + vel * t, int(c0), wLevelSeed(seed, o.x, 5));
  float b = tkValueNoise(wCellSpace(xz, c1) + vel * t, int(c1), wLevelSeed(seed, o.x + 1.0, 5));
  return mix(a, b, o.y);
}
vec2 wRot(vec2 v, float a) { float c = cos(a), s = sin(a); return vec2(c * v.x - s * v.y, s * v.x + c * v.y); }

// Painted swell: broad, low-contrast bands (no dashes), drifting downwind in open water and rolling
// in parallel to the coast near shore. One octave of wavelength lambdaKm (pxPerLambda on screen).
// coastD = km out to sea, coastK 0..1 = how much the bands follow the coast. Returns (light, shade) 0..1.
// The open-water phase runs along the GLOBAL wind (uWind): a locally bent direction times absolute km
// (thousands) would shear the crests into rings; near the coast the bands follow coastD instead.
vec2 wSwellOct(vec2 xz, float lambdaKm, int seed, float coastD, float coastK, float t) {
  vec2 dir = normalize(uWind.xy + vec2(1e-4, 0.0));
  vec2 perp = vec2(-dir.y, dir.x);
  float u = dot(xz, dir) / lambdaKm, v = dot(xz, perp) / lambdaKm;
  // crest bending + breakup, stretched along the crests so they read as long painted strokes
  float bend = tkValueNoise(vec2(u * 0.3, v * 0.3), 1 << 20, seed) - 0.5;
  float brk = tkValueNoise(vec2(u * 0.7, v * 0.45) + vec2(t * 0.02, 0.0), 1 << 20, seed + 3);
  float amp = smoothstep(0.42, 0.85, brk);
  float sOpen = sin(6.2831853 * (u + bend * 1.3 - t * 0.045));
  float sCoast = sin(6.2831853 * (coastD / lambdaKm + bend * 0.6 + t * 0.07));
  float s = mix(sOpen, sCoast, coastK);
  float light = smoothstep(0.1, 1.0, s);
  light *= light;
  float shade = smoothstep(0.2, 1.0, -s);
  return vec2(light, shade) * amp;
}
vec2 wSwell(vec2 xz, float kmpp, vec2 dir, float coastD, float coastK, float t) {
  const float PX = 64.0;                                     // ~64 px between crests
  vec3 o = wOctave(kmpp, PX);
  float l0 = 22.0 * exp2(-o.x);
  vec2 acc = vec2(0.0);
  if (o.y < 0.99) acc += (1.0 - o.y) * wSwellOct(xz, l0, wLevelSeed(211, o.x, 7), coastD, coastK, t);
  if (o.y > 0.01) acc += o.y * wSwellOct(xz, l0 * 0.5, wLevelSeed(211, o.x + 1.0, 7), coastD, coastK, t);
  // only a close-up finish: gone above ~1500 km wide
  return acc * smoothstep(1700.0, 900.0, uWidthKm);
}

// Sun glitter: tiny warm streaks (a few px long, < 1 px wide) elongated along 'axis' (the sun azimuth),
// one per sparse cell, each flashing briefly. density 0..1 = share of cells that ever flash. Returns 0..1.
float wGlintOct(vec2 xz, float cells, int seed, float t, float pxPerCell, vec2 axis, float thresh) {
  vec4 c = wCells(xz, cells, seed);
  if (c.w < thresh) return 0.0;
  float rate = 1.1 + 1.7 * fract(c.w * 5.3);
  float tw = 0.5 + 0.5 * sin(t * rate + c.w * 61.0);
  tw = pow(tw, 16.0);
  if (tw < 0.01) return 0.0;
  vec2 q = -c.xy * pxPerCell;                               // px from the feature point
  float a = dot(q, axis), b = dot(q, vec2(-axis.y, axis.x));
  float len = 0.7 + 0.9 * tw;                               // half-length, px (a twinkle, not a dash)
  float e = length(vec2(a / len, b / 0.6));
  return smoothstep(1.0, 0.15, e) * tw;
}
float wGlints(vec2 xz, float kmpp, float t, int seed, vec2 axis, float density) {
  const float PX = 13.0;
  vec3 o = wOctave(kmpp, PX);
  float thresh = 1.0 - 0.42 * wSat(density);
  float s = 0.0;
  if (o.y < 0.99) s += (1.0 - o.y) * wGlintOct(xz, wCellCount(o.x), wLevelSeed(seed, o.x, 9), t, o.z, axis, thresh);
  if (o.y > 0.01 && uWaterDetail > 0.25) s += o.y * wGlintOct(xz, wCellCount(o.x + 1.0), wLevelSeed(seed, o.x + 1.0, 9), t, o.z * 0.5, axis, thresh);
  return s;
}
// 0..1: how much the zoom is "Atlas-like" (glints and hotspot calmed down far away).
float wAtlasK() { return smoothstep(4000.0, 24000.0, uWidthKm); }
// Glitter axis: toward the sun azimuth on the ground.
vec2 wGlintAxis(vec3 sunD) { vec2 a = sunD.xz; float l = length(a); return l > 1e-3 ? a / l : vec2(0.0, -1.0); }
// Where the sun's mirror image lies (rs = cos angle between reflected view ray and sun): 0..1 gate.
// Speeds 4–5 (uDayLock: one fixed sun everywhere) would light the whole sea, so the glitter almost stops.
float wGlitterGate(float rs, float day) {
  return day * smoothstep(0.45, 0.9, pow(rs, 14.0)) * mix(1.0, 0.08, uDayLock);
}

// Lume proximity 0..1
float wLumeAt(vec2 ll) { return texture(tLume, lonLatToUv(ll)).r; }

// Lighting of a water point: returns light colour; day, terminator and sun dir out.
vec3 wLight(vec2 ll, vec3 wp, out float day, out float term, out vec3 sunD) {
  sunD = sunDirAt(ll);
  day = daylightAt(ll);
  vec3 sunTint = mix(WC(255., 160., 100.), WC(255., 250., 240.), smoothstep(0.02, 0.4, sunD.y));
  term = smoothstep(-0.07, 0.0, sunD.y) * smoothstep(0.09, 0.0, sunD.y);
  vec3 dayL = mix(sunTint, vec3(1.0), 0.45) * 1.06;
  vec3 nightL = WC(78., 92., 168.) * 0.5;
  vec3 L = mix(nightL, dayL, day);
  L += WC(255., 128., 70.) * term * 0.12;
  float cs = texture(uCloudShadow, worldUv(wp.xz) + uCloudShadowOffset).r * uCloudShadowStrength;
  L *= 1.0 - cs * 0.5 * day;
  return L;
}

// Shared surface finishing: wavelets, sky sheen, sun glints, night Lume sparkles.
// col: linear base water colour (already lit). Returns the finished colour; 'foamOut' gets extra opacity.
vec3 wFinish(vec3 col, vec3 wp, vec2 ll, float kmpp, vec2 dir, float waveAmt, float coastD, float coastK, float day, vec3 sunD, vec3 light, inout float alphaBoost) {
  float t = uAnimTime;
  vec3 V = normalize(uCameraPos - wp);
  // painted swell bands (low contrast)
  vec2 wv = wSwell(wp.xz, kmpp, dir, coastD, coastK, t) * waveAmt;
  vec3 crestC = mix(WC(150., 200., 230.) * 0.55, WC(215., 245., 250.), day) * light / max(tkLuma(light), 0.2);
  col *= 1.0 - wv.y * 0.05;
  col = mix(col, crestC, wv.x * 0.07);
  // glossy sheen toward the sky at grazing angles (tilted views)
  float fres = pow(1.0 - wSat(V.y), 4.0);
  vec3 sky = mix(WC(40., 50., 110.), WC(170., 210., 240.), day);
  col = mix(col, sky, fres * 0.45);
  // sun glints: a soft mirror lobe of the FLAT sea (broad and capped far away; noisy normals here made
  // blotchy white blobs) with a gentle shimmer, + sparse warm glitter inside it
  float rs = max(dot(reflect(-V, vec3(0.0, 1.0, 0.0)), sunD), 0.0);
  float shimmer = wFlowNoise(wp.xz, kmpp, 60.0, 301, dir * 0.12, t);
  float farK = smoothstep(1500.0, 8000.0, uWidthKm);         // mid/far zoom: calm hotspot & sparse glitter
  vec3 glintC = mix(WC(255., 176., 96.), WC(255., 226., 178.), smoothstep(0.05, 0.4, sunD.y));
  float lockK = mix(1.0, 0.2, uDayLock);
  float specK = smoothstep(2000.0, 12000.0, uWidthKm);
  float spec = (pow(rs, 6.0) * 0.022 + mix(pow(rs, 48.0) * 0.26, pow(rs, 20.0) * 0.045, specK)) * mix(1.0, 0.1, farK);
  // far away the lobe is tinted toward a brighter sea (cyan-azure), never a neutral white: white added
  // to the deep lapis reads as a lilac haze
  // (no red at all: a few % of linear red over the dark sea already greys it)
  vec3 lobeC = mix(glintC, WC(0., 118., 236.) * 0.8, smoothstep(1500.0, 4500.0, uWidthKm));
  col += lobeC * spec * (0.8 + 0.4 * shimmer) * day * lockK;
  // glitter is a close-up finish only: none above ~4000 km (sparse fixed specks there read as stars)
  float gate = wGlitterGate(rs, day) * mix(1.0, 0.22, farK) * smoothstep(4000.0, 3000.0, uWidthKm);
  float sp = 0.0;
  if (gate > 0.02) sp = wGlints(wp.xz, kmpp, t, 331, wGlintAxis(sunD), mix(1.0, 0.25, farK));
  col += glintC * sp * gate * 1.6;
  // night: faint gold Lume sparkles and a warm glow on the water near Nascentes and Veios only
  float lume = wLumeAt(ll);
  float nightGold = (1.0 - day) * lume;
  float spN = 0.0;
  if (nightGold > 0.03) spN = wGlints(wp.xz, kmpp, t * 0.7, 347, vec2(0.7071, 0.7071), 0.55 * nightGold);
  vec3 gold = WC(255., 196., 92.);
  col += gold * nightGold * (0.02 + spN * 0.8);
  alphaBoost = max(alphaBoost, max(sp * gate, spN * nightGold) * 0.8);
  return col;
}
`;
