/**
 * Shared lake-shore GLSL (water owner): the terrain (beaches) and the water layer (lake surface, river
 * mouths) must agree on where a lake ends, so both build the shore line from these helpers.
 * Prepended AFTER WORLD_GLSL (needs tSurface, lonLatToUv, worldNoise).
 */
export const SHORE_GLSL = /* glsl */ `
// ---- TopKings lake shores ----
// Cubic B-spline (C2) of the surface channels through 4 bilinear taps, LOD 0, reference tap offsets
// (same as terrain's tkSurfaceSmooth): the bilinear SDF draws lake shores as straight texel chords with
// sharp corners (~6–10 km legs, glaring at the 50 km floor); the cubic field bends through them.
vec4 tkShoreSurface(vec2 ll) {
  vec2 size = vec2(4096.0, 2048.0);
  vec2 p = lonLatToUv(ll) * size - 0.5;
  vec2 i = floor(p); vec2 t = p - i;
  vec2 t2 = t * t, t3 = t2 * t;
  vec2 w0 = (1.0 - 3.0 * t + 3.0 * t2 - t3) / 6.0;
  vec2 w1 = (4.0 - 6.0 * t2 + 3.0 * t3) / 6.0;
  vec2 w2 = (1.0 + 3.0 * t + 3.0 * t2 - 3.0 * t3) / 6.0;
  vec2 w3 = t3 / 6.0;
  vec2 g0 = w0 + w1, g1 = w2 + w3;
  vec2 h0 = (i - 0.5 + w1 / g0) / size;
  vec2 h1 = (i + 1.5 + w3 / g1) / size;
  vec4 a = textureLod(tSurface, vec2(h0.x, h0.y), 0.0);
  vec4 b = textureLod(tSurface, vec2(h1.x, h0.y), 0.0);
  vec4 c = textureLod(tSurface, vec2(h0.x, h1.y), 0.0);
  vec4 d = textureLod(tSurface, vec2(h1.x, h1.y), 0.0);
  return g0.y * (g0.x * a + g1.x * b) + g1.y * (g0.x * c + g1.x * d);
}
// Organic lake shore up close: coves and points (~1–5 km) pushed into the lake (never out over the
// land, where trees and towns were placed against the data shore). Only where the nearest water is
// a lake (the ocean-coast SDF is much farther than the all-water one), so sea beaches stay put.
// shoreKm / coastKm: all-water and ocean-coast SDFs, km; xz: scene km; returns the lake shore SDF, km.
float tkLakeShoreKm(float shoreKm, float coastKm, vec2 xz, float widthKm) {
  float k = smoothstep(700.0, 220.0, widthKm) * smoothstep(0.5, 4.0, coastKm - shoreKm);
  if (k <= 0.0) return shoreKm;
  float n = 0.6 * worldNoise(xz, 4.0, 911) + 0.4 * worldNoise(xz, 16.0, 913);
  return shoreKm + (0.2 + 0.8 * n) * 1.5 * k;
}
`;
