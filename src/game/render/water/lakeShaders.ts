/** Lakes: flat water at each lake's shore level, clipped by the all-water SDF; freeze in winter. */
import { WORLD_GLSL } from "../core/contract";
import { WATER_COMMON_GLSL } from "./glsl";
import { SHORE_GLSL } from "./shoreGlsl";

export const LAKE_VERT = WORLD_GLSL + /* glsl */ `
attribute float aLakeKm;   // lake surface, km before exaggeration (same shaping as groundKm)
varying vec3 vWorld;
varying float vLakeKm;
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  wp.y = aLakeKm * uExaggeration;
  // nudge toward the camera along the view ray (screen position unchanged) so the terrain mesh's
  // linear facets never poke through the flat surface
  vec3 toCam = uCameraPos - wp.xyz;
  float dist = length(toCam);
  wp.xyz += toCam / dist * (dist * uPxAngle * 3.0);
  vWorld = wp.xyz;
  vLakeKm = aLakeKm;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

export const LAKE_FRAG = WORLD_GLSL + WATER_COMMON_GLSL + SHORE_GLSL + /* glsl */ `
varying vec3 vWorld;
varying float vLakeKm;

void main() {
  vec3 wp = vWorld;
  vec2 ll = xzToLonLat(wp.xz);
  float kmpp = kmPerPixelAt(wp);
  // cubic SDF + organic coves up close (the terrain's beaches use the same shore, shoreGlsl.ts)
  vec4 surf = tkShoreSurface(ll);
  float coastKm = decodeSdfKm(surf.r);
  float shoreKm = tkLakeShoreKm(decodeSdfKm(surf.g), coastKm, wp.xz, uWidthKm);
  float aa = max(kmpp * 1.2, 0.2);
  float lakeA = smoothstep(aa, -aa, shoreKm) * smoothstep(-aa, aa, coastKm);
  if (lakeA < 0.004) discard;
  float d = max(-shoreKm, 0.0);

  // depth: bathymetry where the data has it, otherwise distance from the shore
  float h = sampleHeightKmLinear(ll);
  float depth = max(vLakeKm - 0.05 - h, d * 0.006);
  depth = min(depth, 0.01 + d * 0.02);
  vec3 col = mix(WC(92., 214., 196.), WC(26., 152., 176.), smoothstep(0.004, 0.05, depth));
  col = mix(col, WC(28., 98., 178.), smoothstep(0.05, 0.4, depth));
  col = mix(col, WC(24., 64., 150.), smoothstep(0.4, 1.2, depth));
  col *= 0.94 + 0.12 * wAdaptiveNoise(wp.xz, kmpp, 70.0, 501);
  float alpha = mix(0.7, 0.98, smoothstep(0.0, 0.08, depth));

  float day, term; vec3 sunD;
  vec3 L = wLight(ll, wp, day, term, sunD);
  col *= L;
  vec2 wdir = normalize(uWind.xy + vec2(1e-4, 0.0));
  float extra = 0.0;
  col = wFinish(col, wp, ll, kmpp, wdir, 0.7, d, 0.0, day, sunD, L, extra);

  // pale shore rim, breathing
  float pulse = 0.5 + 0.5 * sin(uAnimTime * 0.9 + wFlowNoise(wp.xz, kmpp, 14.0, 511, wdir * 0.04, uAnimTime) * 5.0);
  float rimW = max(kmpp * (0.9 + 0.7 * pulse), 0.25);
  float rim = smoothstep(rimW * 1.3, rimW * 0.4, d) * 0.75;
  vec3 rimC = mix(WC(120., 140., 200.) * 0.5, WC(236., 252., 248.), day);
  col = mix(col, rimC, rim);

  // winter: frozen lakes (land snow months), white-blue with cracks
  float frozen = snowAt(ll, uMonth);
  if (frozen > 0.01) {
    vec3 io = wOctave(kmpp, 30.0);
    vec4 c = wCells(wp.xz, wCellCount(io.x), 521);
    float crack = smoothstep(0.66, 0.82, c.z);
    vec3 iceC = mix(WC(226., 240., 252.), WC(178., 212., 240.), 0.3 * c.w + crack * 0.6);
    // moonlit at night: ice stays a pale silver-blue sheet, well above the dark open water
    iceC *= mix(WC(124., 140., 210.) * 0.78, vec3(1.06), day);
    float fz = smoothstep(0.3, 0.7, frozen + (c.w - 0.5) * 0.3);
    col = mix(col, iceC, fz);
    alpha = max(alpha, fz);
  }

  alpha = max(alpha, max(rim, extra)) * lakeA;
  gl_FragColor = vec4(col, alpha);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;
