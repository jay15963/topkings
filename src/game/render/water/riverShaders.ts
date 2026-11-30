/** Rivers: blue ribbons draped on the terrain (ground height evaluated per vertex every frame). */
import { WORLD_GLSL } from "../core/contract";
import { WATER_COMMON_GLSL } from "./glsl";
import { TOWN_GLSL } from "./town";
import { SHORE_GLSL } from "./shoreGlsl";
import { RIVER_CANAL_HALF_KM, RIVER_QUAY_KM } from "./riverWidth";

/** Visible-width limit (km) above which rivers of a rank are hidden; mirrored in RIVER_RANK_LIMIT (JS). */
export const RIVER_RANK_GLSL = /* glsl */ `
float riverRankLimit(float r) { return 64000.0 * pow(0.62, r); }
`;

/** GLSL twin of riverWidth.ts (keep in sync). */
export const RIVER_WIDTH_GLSL = /* glsl */ `
float riverRankKm(float rank, float weight) {
  float wn = clamp(weight / 2.0, 0.0, 1.0);
  return 2.6 * pow(0.72, rank) * (0.7 + 0.6 * wn);
}
float riverMinPx(float rank, float weight, float viewWidthKm) {
  float wn = clamp(weight / 2.0, 0.0, 1.0);
  float campo = smoothstep(2500.0, 400.0, viewWidthKm);
  float far = 0.55 + 1.0 * wn + (2.25 + 2.0 * wn) * campo;
  float close = 1.1 + 0.9 * wn;
  return mix(far, close, smoothstep(600.0, 200.0, viewWidthKm)) * (1.0 - 0.1 * smoothstep(5.0, 10.0, rank));
}
`;

export const RIVER_VERT = WORLD_GLSL + RIVER_RANK_GLSL + RIVER_WIDTH_GLSL + /* glsl */ `
const float TK_CANAL_GEO_KM = ${(RIVER_CANAL_HALF_KM + RIVER_QUAY_KM).toFixed(4)};
attribute vec2 aMiter;     // miter (x, z) scaled for joins
attribute vec4 aInfo;      // side ±1, stroke weight 0.15..2, rank 0..11, total length km
attribute float aEnd;      // km left to the river's end (≤ 60)
varying vec2 vEnds;        // km from the head (large for a continuation piece), km to the end
uniform float uSetFade;    // 0..1 (coarse/full set switch)
varying vec3 vWorld;
varying float vAlong;
varying float vSidePx;     // signed distance from the centre line, CSS px
varying float vHalfPx;     // half visible width, CSS px
varying float vAlpha;
varying float vFade;       // vAlpha without the thin-stroke fade (a town canal is never faint)
varying float vKmpp;
varying vec2 vCentre;      // scene xz of the centre line (same on both sides of a cross-section)
varying vec2 vGroundXZ;    // scene xz on the ground, before the pull toward the camera

void main() {
  // position = (x, z, along km)
  vec3 c = (modelMatrix * vec4(position.x, 0.0, position.y, 1.0)).xyz;
  float side = aInfo.x;
  float weight = aInfo.y;
  float rank = aInfo.z;
  float total = abs(aInfo.w);
  bool cont = aInfo.w < 0.0;   // continues another river piece: no source taper, already swollen
  float alongKm = position.z;
  float lim = riverRankLimit(rank);
  float a = smoothstep(lim, lim * 0.62, uWidthKm) * uSetFade;
  if (a < 0.003) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); vAlpha = 0.0; return; }
  vec3 g0 = vec3(c.x, groundY(c.xz), c.z);
  float kmpp = kmPerPixelAt(g0);
  // Width: fixed km by rank up close (towns and rivers share one scale), a minimum stroke farther out.
  float bedKm = riverRankKm(rank, weight);
  float wKm = max(bedKm, riverMinPx(rank, weight, uWidthKm) * kmpp);
  // taper at the source, swell toward the mouth
  float taper = mix(0.35, 1.0, smoothstep(0.0, max(kmpp * 40.0, 6.0), alongKm));
  taper *= mix(0.85, 1.12, smoothstep(0.0, max(total, 1.0), alongKm));
  if (cont) taper = 1.12;
  float widthPx = wKm / kmpp * taper;
  // never thinner than 1.25 px (thinner strokes fade by alpha): a sub-pixel stroke aliases into dashes
  float halfGeo = 0.5 * max(widthPx, 1.25) + 1.0;         // +1 px for anti-aliasing
  // room for the quayed canal any river becomes inside a town core (the fragment shader decides where;
  // a long straight segment may cross a whole town between two vertices). Cheap: ≤ ~10 px at 50 km.
  if (uWidthKm < 1500.0) halfGeo = max(halfGeo, TK_CANAL_GEO_KM / kmpp + 1.0);
  vec2 xz = c.xz + aMiter * side * halfGeo * kmpp;
  vec3 p = vec3(xz.x, groundY(xz), xz.y);
  // pull toward the camera along the view ray: no z-fighting with the terrain facets, no screen shift.
  // Less up close (fine terrain mesh), so the ribbon never climbs over the miniatures beside it.
  vec3 toCam = uCameraPos - p;
  float dist = length(toCam);
  // (thin strokes between sparse vertices dip under the terrain mesh more: keep the stronger pull down to
  // the Campo, where towns are still specks; only deep in, among the miniatures, does it shrink)
  p += toCam / dist * (dist * uPxAngle * mix(9.0, 4.0, smoothstep(170.0, 80.0, uWidthKm)));
  vWorld = p;
  vAlong = alongKm;
  vSidePx = side * halfGeo;
  vHalfPx = 0.5 * max(widthPx, 1.25);
  vAlpha = a * min(1.0, widthPx / 1.25);
  vFade = a;
  vEnds = vec2(cont ? 1e3 : alongKm, aEnd);
  vKmpp = kmpp;
  vCentre = c.xz;
  vGroundXZ = xz;
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
}
`;

export const RIVER_FRAG = WORLD_GLSL + WATER_COMMON_GLSL + SHORE_GLSL + TOWN_GLSL + /* glsl */ `
varying vec3 vWorld;
varying float vAlong;
varying float vSidePx;
varying float vHalfPx;
varying float vAlpha;
varying float vFade;
varying float vKmpp;
varying vec2 vCentre;
varying vec2 vGroundXZ;
varying vec2 vEnds;

vec3 RC(float r, float g, float b) { return srgb2lin(vec3(r, g, b) / 255.0); }

void main() {
  // (derivatives first, in uniform control flow)
  float fw = clamp(abs(dFdx(vSidePx)) + abs(dFdy(vSidePx)), 0.35, 2.5);
  if (vAlpha < 0.003) discard;
  vec3 wp = vWorld;
  vec2 ll = xzToLonLat(wp.xz);
  float kmpp = vKmpp;
  float s = abs(vSidePx);
  // Towns: where the centre line runs through a settlement's core EVERY river is a quayed canal
  // (RIVER_CANAL_HALF_KM of water + RIVER_QUAY_KM of stone each side, riverWidth.ts) that the town
  // bridges (cities layer): a wide river narrows to it and eases back to its full bed over several km
  // outside; a brook or hairline tributary is dug out to it inside the core (never a thin blue line
  // wandering across streets and walls). Evaluated on the centre line (vCentre), so both banks change
  // together and the ribbon stays one continuous strip.
  float town = 0.0;
  float halfPx = vHalfPx;
  if (uWidthKm < 1500.0) {
    float bedKm = vHalfPx * kmpp;
    float hk = townRiverHalfKm(xzToLonLat(vCentre), bedKm, town);
    // a stream dug out to a canal tapers back to its own bed at a source or a mouth inside the town
    // (a tributary whose parent is not a canal there would otherwise end in a square, wide stub)
    if (hk > bedKm) {
      float ends = smoothstep(0.05, 0.75, min(vEnds.x, vEnds.y));
      hk = mix(bedKm, hk, ends);
      town *= ends;
    }
    halfPx = max(hk / kmpp, min(vHalfPx, 0.625));
  }
  // analytic box coverage of the pixel's real footprint across the stroke: a device pixel spans
  // |d/dx| + |d/dy| of the side distance (≈1.41 px on a diagonal, not 1), so thin diagonal strokes no
  // longer pulse pixel by pixel into a twisted-rope / dotted line
  float cover = clamp((min(s + 0.5 * fw, halfPx) - max(s - 0.5 * fw, -halfPx)) / fw, 0.0, 1.0);
  if (cover < 0.004) discard;
  // fade where the river reaches the sea or a lake (the open water takes over)
  // (sampled where the ribbon lies on the ground, not at its camera-pulled position: that one sits up to
  // a km toward the eye and let ribbons run on over the shallows; also clipped by the sea SDF itself)
  // (the lake surface's own shore: cubic SDF + coves, shoreGlsl.ts, so a river meets the lake edge)
  vec4 surfG = tkShoreSurface(xzToLonLat(vGroundXZ));
  float coastG = decodeSdfKm(surfG.r);
  float shoreKm = min(tkLakeShoreKm(decodeSdfKm(surfG.g), coastG, vGroundXZ, uWidthKm), coastG);
  float mouth = smoothstep(-kmpp * 0.5, kmpp * 1.5 + 0.5, shoreKm);
  if (mouth < 0.004) discard;

  // 0 centre … 1 bank; a stroke only a pixel or two wide takes one even colour (no alternating pixels)
  float xr = mix(0.55, s / max(halfPx, 0.7), smoothstep(2.2, 3.8, halfPx));
  vec3 deep = WC(30., 116., 196.);
  vec3 shallow = WC(78., 186., 222.);
  vec3 col = mix(deep, shallow, smoothstep(0.15, 0.98, xr));
  // soft darker bank line when the ribbon is wide enough to carry one
  float bank = smoothstep(halfPx - 1.6, halfPx - 0.3, s) * smoothstep(3.0, 7.0, halfPx);
  col = mix(col, WC(36., 84., 120.), bank * 0.5);

  // Calm painted flow: long, low-contrast glints drifting downstream (no stripes). Scale-stable:
  // two crossfaded octaves of cells ~40 px long; across, ~2 lanes per half width. Seeds and speeds
  // depend on the absolute octave only (no jumps when the pixel's octave floor changes).
  float t = uAnimTime;
  float l = log2(max(kmpp * 40.0, 1e-4));
  float l0 = floor(l);
  float ft = smoothstep(0.0, 1.0, l - l0);
  float p0 = exp2(l0), p1 = exp2(l0 + 1.0);
  float lane = vSidePx / max(halfPx, 0.7) * 1.6;
  float n0 = tkValueNoise(vec2(vAlong / p0 - t * 0.45, lane), 1 << 20, 600 + int(l0 + 64.0) * 7);
  float n1 = tkValueNoise(vec2(vAlong / p1 - t * 0.225, lane), 1 << 20, 600 + int(l0 + 65.0) * 7);
  float flow = mix(n0, n1, ft);
  float wide = smoothstep(1.2, 2.5, halfPx);
  float glint = smoothstep(0.58, 0.92, flow) * smoothstep(1.0, 0.35, xr) * wide;
  col *= 1.0 + 0.06 * (flow - 0.5) * wide;
  col = mix(col, WC(176., 226., 246.), glint * 0.32);

  // town: stone quays along the canal (only once it is a few px wide)
  float quayVis = town * smoothstep(1.5, 3.0, halfPx);
  if (quayVis > 0.0) {
    float waterPx = halfPx * TK_CANAL_WATER;
    float quay = smoothstep(waterPx - 0.5, waterPx + 0.5, s);
    vec3 stone = RC(196., 178., 150.) * mix(0.86, 1.04, tkValueNoise(vec2(vAlong / 0.08, 0.5), 1 << 20, 641));
    stone *= mix(0.78, 1.0, smoothstep(waterPx, waterPx + 1.5, s));   // wet, shaded lip at the water
    col = mix(col, stone, quay * quayVis);
  }

  float day, term; vec3 sunD;
  vec3 L = wLight(ll, wp, day, term, sunD);
  col *= L * 1.05;
  // warm sun glitter on the wider rivers, only where the sun mirrors in the water
  float sp = 0.0;
  if (halfPx > 2.5) {
    vec3 V = normalize(uCameraPos - wp);
    float rs = max(dot(reflect(-V, vec3(0.0, 1.0, 0.0)), sunD), 0.0);
    float gate = wGlitterGate(rs, day);
    if (gate > 0.02) sp = wGlints(wp.xz, kmpp, t, 541, wGlintAxis(sunD), 0.7) * gate * (1.0 - town);
  }
  col += WC(255., 236., 200.) * sp * 1.2 * smoothstep(1.0, 0.5, xr);

  float alpha = mix(vAlpha, vFade, clamp(town, 0.0, 1.0)) * cover * mouth;
  gl_FragColor = vec4(col, alpha);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;
