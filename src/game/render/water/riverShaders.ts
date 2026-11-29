/** Rivers: blue ribbons draped on the terrain (ground height evaluated per vertex every frame). */
import { WORLD_GLSL } from "../core/contract";
import { WATER_COMMON_GLSL } from "./glsl";

/** Visible-width limit (km) above which rivers of a rank are hidden; mirrored in RIVER_RANK_LIMIT (JS). */
export const RIVER_RANK_GLSL = /* glsl */ `
float riverRankLimit(float r) { return 64000.0 * pow(0.62, r); }
`;

export const RIVER_VERT = WORLD_GLSL + RIVER_RANK_GLSL + /* glsl */ `
attribute vec4 aMiter;     // miter (x, z) scaled for joins, side ±1, along km from the source
attribute vec3 aInfo;      // stroke weight 0.15..2, rank 0..11, total length km
uniform float uSetFade;    // 0..1 (coarse/full set switch)
varying vec3 vWorld;
varying float vAlong;
varying float vSidePx;     // signed distance from the centre line, CSS px
varying float vHalfPx;     // half visible width, CSS px
varying float vAlpha;
varying float vKmpp;

void main() {
  vec3 c = (modelMatrix * vec4(position, 1.0)).xyz;
  float lim = riverRankLimit(aInfo.y);
  float a = smoothstep(lim, lim * 0.62, uWidthKm) * uSetFade;
  if (a < 0.003) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); vAlpha = 0.0; return; }
  vec3 g0 = vec3(c.x, groundY(c.xz), c.z);
  float kmpp = kmPerPixelAt(g0);
  // Width: a fixed width in km by rank (great rivers ≈ 6 km, brooks a few hundred m), never thinner than
  // a minimum stroke in px that stays subtle at the Atlas and reads as a clear blue ribbon at Campo.
  float wn = clamp(aInfo.x / 2.0, 0.0, 1.0);
  float rankKm = 6.0 * pow(0.78, aInfo.y) * mix(0.75, 1.25, wn);
  float campo = smoothstep(0.55, 0.9, uZoom);                // ~2500 km → ~400 km
  float minPx = mix(0.55 + 1.0 * wn, 2.8 + 3.0 * wn, campo) * mix(1.0, 0.9, smoothstep(5.0, 10.0, aInfo.y));
  float wKm = max(rankKm, minPx * kmpp);
  // taper at the source, swell toward the mouth
  float taper = mix(0.35, 1.0, smoothstep(0.0, max(kmpp * 40.0, 6.0), aMiter.w));
  taper *= mix(0.85, 1.12, smoothstep(0.0, max(aInfo.z, 1.0), aMiter.w));
  float widthPx = wKm / kmpp * taper;
  float halfGeo = 0.5 * max(widthPx, 1.4) + 1.0;          // +1 px for anti-aliasing
  vec2 xz = c.xz + aMiter.xy * aMiter.z * halfGeo * kmpp;
  vec3 p = vec3(xz.x, groundY(xz), xz.y);
  // pull toward the camera along the view ray: no z-fighting with the terrain facets, no screen shift
  vec3 toCam = uCameraPos - p;
  float dist = length(toCam);
  p += toCam / dist * (dist * uPxAngle * 9.0);
  vWorld = p;
  vAlong = aMiter.w;
  vSidePx = aMiter.z * halfGeo;
  vHalfPx = 0.5 * max(widthPx, 1.4);
  vAlpha = a * min(1.0, widthPx / 1.4);
  vKmpp = kmpp;
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
}
`;

export const RIVER_FRAG = WORLD_GLSL + WATER_COMMON_GLSL + /* glsl */ `
varying vec3 vWorld;
varying float vAlong;
varying float vSidePx;
varying float vHalfPx;
varying float vAlpha;
varying float vKmpp;

void main() {
  if (vAlpha < 0.003) discard;
  float s = abs(vSidePx);
  float cover = smoothstep(vHalfPx + 0.6, vHalfPx - 0.6, s);
  if (cover < 0.004) discard;
  vec3 wp = vWorld;
  vec2 ll = xzToLonLat(wp.xz);
  float kmpp = vKmpp;
  // fade where the river reaches the sea or a lake (the open water takes over)
  float shoreKm = decodeSdfKm(surfaceAt(ll).g);
  float mouth = smoothstep(-kmpp * 0.5, kmpp * 1.5 + 0.5, shoreKm);
  if (mouth < 0.004) discard;

  float xr = s / max(vHalfPx, 0.7);                       // 0 centre … 1 bank
  vec3 deep = WC(24., 120., 206.);
  vec3 shallow = WC(70., 196., 232.);
  vec3 col = mix(deep, shallow, smoothstep(0.2, 0.95, xr));
  // dark ink bank line when the ribbon is wide enough to carry one
  float bank = smoothstep(vHalfPx - 1.4, vHalfPx - 0.3, s) * smoothstep(3.0, 6.0, vHalfPx);
  col = mix(col, WC(30., 70., 110.), bank * 0.7);

  // flow: chevrons running downstream, scale-stable across zoom (two crossfaded octaves)
  float t = uAnimTime;
  float l = log2(max(kmpp * 26.0, 1e-4));
  float l0 = floor(l); float ft = smoothstep(0.0, 1.0, l - l0);
  float p0 = exp2(l0), p1 = exp2(l0 + 1.0);
  float chev = xr * 0.35;
  float f0 = fract(vAlong / p0 - t * 0.55 - chev);   // both octaves move at the same km/s
  float f1 = fract(vAlong / p1 - t * 0.55 * 0.5 - chev + 0.37);
  float st0 = smoothstep(0.0, 0.12, f0) * smoothstep(0.5, 0.18, f0);
  float st1 = smoothstep(0.0, 0.12, f1) * smoothstep(0.5, 0.18, f1);
  float streak = mix(st0, st1, ft) * smoothstep(1.0, 0.45, xr) * smoothstep(1.6, 3.0, vHalfPx);
  col = mix(col, WC(190., 238., 255.), streak * 0.55);

  float day, term; vec3 sunD;
  vec3 L = wLight(ll, wp, day, term, sunD);
  col *= L * 1.05;
  // warm sun glitter on the wider rivers, only where the sun mirrors in the water
  float sp = 0.0;
  if (vHalfPx > 2.5) {
    vec3 V = normalize(uCameraPos - wp);
    float rs = max(dot(reflect(-V, vec3(0.0, 1.0, 0.0)), sunD), 0.0);
    float gate = wGlitterGate(rs, day);
    if (gate > 0.02) sp = wGlints(wp.xz, kmpp, t, 541, wGlintAxis(sunD), 0.7) * gate;
  }
  col += WC(255., 236., 200.) * sp * 1.2 * smoothstep(1.0, 0.5, xr);

  float alpha = vAlpha * cover * mouth * mix(0.92, 1.0, streak);
  gl_FragColor = vec4(col, alpha);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;
