/**
 * render-world2's fog chunk for the ground (docs/M1-SPEC.md §6, GDD §9 "Desconhecido"). Compiled INTO
 * the terrain fragment shader and the tree VERTEX shader (after WORLD_GLSL, which declares
 * tGesso/uGesso and gessoAt(ll)).
 *
 * Since the 2026-11-29 decision the unexplored world is hidden by the cloud sea (fog/cloudsea.ts, a
 * pass drawn over every ground layer), so the ground itself no longer turns into plaster (white
 * gesso is reserved for the Silente, GDD §8). Under and just around the bank the ground only sinks
 * into a cool violet half-shade (the carpet's ambient shadow), so the thin, fraying margins of the
 * clouds never show bright painted land, and the revealed edge keeps its wet-pigment rim while
 * colour bleeds in.
 *
 * Contract (keep the signature):
 *   vec3 gessoAlbedo(vec3 col, vec2 ll, vec2 xz, float land)  → albedo before lighting.
 * NO derivatives and no fragment-only built-ins (it also runs in a vertex shader).
 * Returns `col` unchanged when uGesso = 0 (the default).
 *
 * tGesso (fog layer): R = revealed 0..1 (eased ~1.5 s toward the snapshot's explored mask, softened),
 * G = wetness 0..1 (recently revealed; fades over a few seconds).
 */
export const GESSO_GLSL = /* glsl */ `
vec3 gessoAlbedo(vec3 col, vec2 ll, vec2 xz, float land) {
  if (uGesso <= 0.0) return col;
  vec4 fogT = texture(tGesso, lonLatToUv(ll));
  float n = worldNoise(xz, 4.0, 223);
  float cover = clamp((1.0 - fogT.r) * 1.25 - 0.1 + (n - 0.5) * 0.3, 0.0, 1.0) * uGesso;
  // wet rim: pigment pools darker and richer where the colour has just arrived
  float rim = fogT.r * (1.0 - fogT.r) * 4.0 * fogT.g * land;
  vec3 c = mix(col, col * mix(vec3(0.74), vec3(0.62, 0.66, 0.78), 0.3), clamp(rim, 0.0, 1.0) * 0.6 * uGesso);
  // under the bank: cool violet half-shade, a little desaturated
  vec3 shade = mix(vec3(tkLuma(c)), c, 0.55) * vec3(0.62, 0.6, 0.78);
  return mix(c, shade, cover);
}
`;
