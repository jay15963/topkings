/** Sea surface (y = 0) over the bathymetry: depth colour, wavelets, coastal foam, glints, sea ice. */
import { WORLD_GLSL } from "../core/contract";
import { WATER_COMMON_GLSL } from "./glsl";

export const SEA_VERT = WORLD_GLSL + /* glsl */ `
varying vec3 vWorld;
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  wp.y = 0.0;
  vWorld = wp.xyz;
  // Scale the plane toward the camera by a few px worth of depth (same screen position: a uniform
  // scaling about the eye maps the plane to a plane). Coarse terrain triangles that straddle the
  // coast (phones, dynamic resolution) poke a little above y = 0 where the SDF already says sea; the
  // sea now covers them, so the coastline is always the SDF's smooth line instead of a staircase of
  // mesh facets. Over land the sea fragment discards, so nothing on land is ever covered.
  float k = uPxAngle * mix(3.0, 1.5, smoothstep(700.0, 250.0, uWidthKm));
  wp.xyz = uCameraPos + (wp.xyz - uCameraPos) * (1.0 - k);
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

export const SEA_FRAG = WORLD_GLSL + WATER_COMMON_GLSL + /* glsl */ `
varying vec3 vWorld;

void main() {
  vec3 wp = vWorld;
  vec2 ll = xzToLonLat(wp.xz);
  // dissolve into the Iomar beyond the crop (same ramp as the terrain)
  float edge = max(smoothstep(TK_LAT_NORTH - 1.5, TK_LAT_NORTH + 3.5, ll.y), smoothstep(TK_LAT_SOUTH + 1.5, TK_LAT_SOUTH - 5.0, ll.y));
  if (edge > 0.995) discard;
  float kmpp = kmPerPixelAt(wp);

  // ---- coast (same anti-aliasing as the terrain so the shoreline matches exactly) ----
  vec4 surf = surfaceAt(ll);
  float coastKm = decodeSdfKm(surf.r);
  float aa = max(kmpp * 1.2, 0.2);
  float seaA = 1.0 - smoothstep(-aa, aa, coastKm);
  if (seaA < 0.004) discard;
  float d = max(-coastKm, 0.0);                       // km out to sea

  // ---- depth & bathymetric relief ----
  // smooth painted shallows: bicubic centre + a ring of taps (radius grows with km/px) so the shelf
  // reads as a soft gradient instead of blobby, stair-stepped texels at mid zoom
  float rB = degrees(clamp(kmpp * 5.0, 7.0, 45.0) / TK_R);
  vec2 rv = vec2(rB / max(cos(radians(ll.y)), 0.2), rB);
  float h = 0.36 * sampleHeightKm(ll)
          + 0.16 * (sampleHeightKmLinear(ll + vec2(rv.x, 0.0)) + sampleHeightKmLinear(ll - vec2(rv.x, 0.0))
                  + sampleHeightKmLinear(ll + vec2(0.0, rv.y)) + sampleHeightKmLinear(ll - vec2(0.0, rv.y)));
  float depth = max(-h, 0.0);
  // the data blurs the coast: make the first kilometres always shallow
  depth = min(depth, 0.015 + d * 0.03 + d * d * 0.002);
  vec2 off = vec2(max(2.5 * 360.0 / 4096.0, degrees(kmpp * 3.0 / TK_R)), 0.0);
  float hE = sampleHeightKmLinear(ll + off.xy), hW = sampleHeightKmLinear(ll - off.xy);
  float hN = sampleHeightKmLinear(ll + off.yx), hS = sampleHeightKmLinear(ll - off.yx);
  float dk = TK_R * radians(off.x) * 2.0;
  vec3 nb = normalize(vec3(-(min(hE, 0.0) - min(hW, 0.0)) * 9.0 / dk, 1.0, (min(hN, 0.0) - min(hS, 0.0)) * 9.0 / dk));
  float bathy = dot(nb, uKeyLightDir) / max(uKeyLightDir.y, 0.1);   // ≈1 flat; >1 slopes toward the light

  // ---- colour ramp: turquoise → teal → azure → lapis ----
  // cold seas get steel-teal shallows instead of tropical turquoise
  vec3 ocean = oceanAt(ll);
  float warmSea = smoothstep(2.0, 16.0, ocean.x);
  vec3 cTurq = mix(WC(64., 156., 178.), WC(38., 212., 204.), warmSea);
  vec3 cTeal = mix(WC(30., 112., 160.), WC(14., 160., 186.), warmSea);
  vec3 cAzure = WC(30., 112., 196.);
  vec3 cLapis = WC(26., 60., 160.);
  vec3 cAbyss = WC(20., 38., 118.);
  vec3 col = mix(cTurq, cTeal, smoothstep(0.0, 0.075, depth));
  col = mix(col, cAzure, smoothstep(0.04, 0.42, depth));
  col = mix(col, cLapis, smoothstep(0.4, 2.6, depth));
  col = mix(col, cAbyss, smoothstep(3.0, 6.0, depth));
  // warm & cold seas (SST): tropical water a touch greener-turquoise, polar water steel
  col *= mix(vec3(0.86, 0.95, 1.06), vec3(1.0, 1.04, 0.98), smoothstep(4.0, 24.0, ocean.x));
  // ridges, trenches & seamounts: hand-tinted relief of the sea floor (fades with depth only a little)
  col *= mix(1.0, clamp(0.78 + 0.26 * bathy, 0.65, 1.3), 0.85);
  // painterly wash
  float wash = wAdaptiveNoise(wp.xz, kmpp, 90.0, 401);
  col *= 0.93 + 0.14 * wash;
  // coastal halo: light turquoise water hugging every coast
  float halo = smoothstep(clamp(kmpp * 5.0, 4.0, 60.0), 0.0, d);
  col = mix(col, cTurq * 1.05, halo * 0.22 * (1.0 - smoothstep(0.1, 0.8, depth)));

  // opacity: the sandy seabed (terrain) shows through in the shallows
  // (fully opaque over the deep basins: even 3% of the painted seabed greys the dark abyssal blue)
  float alpha = mix(mix(0.7, 0.97, smoothstep(0.0, 0.3, depth)), 1.0, smoothstep(0.6, 2.0, depth));

  // ---- light ----
  float day, term; vec3 sunD;
  vec3 L = wLight(ll, wp, day, term, sunD);
  col *= L;

  // ---- wave direction: the wind offshore, rolling toward the beach near the coast ----
  vec2 wdir = normalize(uWind.xy + vec2(1e-4, 0.0));
  float coastK = smoothstep(clamp(kmpp * 40.0, 3.0, 300.0), clamp(kmpp * 10.0, 0.8, 80.0), d);
  if (d < 300.0) {
    vec2 o2 = vec2(degrees(max(kmpp * 2.0, 8.0) / TK_R), 0.0);
    float sE = coastSdfKm(ll + o2.xy), sW = coastSdfKm(ll - o2.xy), sN = coastSdfKm(ll + o2.yx), sS = coastSdfKm(ll - o2.yx);
    vec2 g = vec2(sE - sW, sS - sN);                 // gradient toward land in scene xz (z = south)
    float gl = length(g);
    if (gl > 1e-4) wdir = normalize(mix(wdir, g / gl, smoothstep(clamp(kmpp * 30.0, 20.0, 400.0), 0.0, d) * 0.85));
  }

  // ---- surface finish: wavelets, sheen, glints, night gold ----
  float extra = 0.0;
  float waveAmt = mix(0.55, 1.0, smoothstep(0.02, 0.5, depth)) * (1.0 - halo * 0.5) * mix(0.3, 1.0, smoothstep(9000.0, 1500.0, uWidthKm));
  col = wFinish(col, wp, ll, kmpp, wdir, waveAmt, d, coastK, day, sunD, L, extra);

  // ---- coastal foam: ONE elegant line that breathes up the beach, with a faint lacy wash as it recedes ----
  float t = uAnimTime;
  float brk = wFlowNoise(wp.xz, kmpp, 36.0, 421, wdir * 0.03, t);
  float pulse = 0.5 + 0.5 * sin(t * 0.85 - brk * 6.0);
  float lineW = max(kmpp * (0.8 + 0.9 * pulse), 0.12);
  float line = smoothstep(lineW * 1.25, lineW * 0.4, d) * (0.72 + 0.28 * smoothstep(0.25, 0.7, brk));
  float lace = smoothstep(0.45, 0.8, wFlowNoise(wp.xz, kmpp, 7.0, 433, wdir * 0.05, t));
  float wsh = smoothstep(lineW * 4.0, lineW * 1.2, d) * (1.0 - pulse) * (0.06 + 0.22 * lace);
  float foam = max(line * 0.88, wsh) * mix(1.0, 0.7, wAtlasK());
  vec3 foamC = mix(WC(130., 150., 210.) * 0.5, WC(246., 255., 252.) * 1.12, day) * mix(vec3(1.0), L / max(tkLuma(L), 0.3), 0.3);

  // ---- sea ice: only on cold polar water (month mask from snow.png, softened and physically gated) ----
  float iceA = 0.0;
  vec3 iceC = vec3(0.0);
  float alat = abs(ll.y);
  // never in the subtropics; grows poleward. SST of this month (same seasonal curve as air temperature)
  float sstM = monthTempC(vec3(ocean.x, 0.0, ocean.y), ll.y, uSeasonDay);
  float coldSea = smoothstep(2.5, -1.2, sstM);
  float coldAir = smoothstep(1.0, -6.0, monthTempC(climateAt(ll), ll.y, uSeasonDay));
  float iceGate = smoothstep(45.0, 58.0, alat) * max(coldSea, coldAir * smoothstep(60.0, 70.0, alat))
                * max(smoothstep(0.0, 0.15, ocean.z), smoothstep(70.0, 78.0, alat));
  if (iceGate > 0.01) {
    // soften the coarse mask: 5 taps over a radius that grows with km/px (no blocky cells far away)
    float rKm = clamp(kmpp * 5.0, 18.0, 240.0);
    float dLat = degrees(rKm / TK_R);
    float dLon = dLat / max(cos(radians(ll.y)), 0.15);
    float ice = 0.4 * seaIceAt(ll, uMonth)
              + 0.15 * (seaIceAt(ll + vec2(dLon, 0.0), uMonth) + seaIceAt(ll - vec2(dLon, 0.0), uMonth)
                      + seaIceAt(ll + vec2(0.0, dLat), uMonth) + seaIceAt(ll - vec2(0.0, dLat), uMonth));
    ice *= iceGate;
    if (ice > 0.01) {
      float n = wAdaptiveNoise(wp.xz, kmpp, 60.0, 461);
      float fld = ice + (n - 0.5) * 0.3;
      // painted floes: large irregular polygonal plates (warped Voronoi), open leads widening toward the
      // edge of the pack, where (and only where) the ice breaks into small pieces
      vec2 warp = vec2(wAdaptiveNoise(wp.xz, kmpp, 30.0, 463), wAdaptiveNoise(wp.xz, kmpp, 30.0, 467)) - 0.5;
      vec3 io = wOctave(kmpp, 70.0);
      float cellKm = 22.0 * exp2(-io.x);
      vec4 c = wCellsEdge(wp.xz + warp * cellKm * 0.55, wCellCount(io.x), 451);
      float edgeK = 1.0 - smoothstep(0.18, 0.5, fld);          // 1 at the ragged edge of the pack
      float gap = mix(0.006, 0.1, edgeK * edgeK);
      float fwE = clamp(fwidth(c.y) * 1.2, 0.01, 0.12) + mix(0.012, 0.05, edgeK);     // soft painted edge, rounded corners
      float floe = smoothstep(gap, gap + fwE, c.y) * step(c.z, smoothstep(0.08, 0.5, fld) * 1.05);
      // small breakup pieces only at the very edge
      if (edgeK > 0.01) {
        vec4 f = wCellsEdge(wp.xz + warp * cellKm * 0.3, wCellCount(io.x + 2.0), 457);
        float fwF = clamp(fwidth(f.y) * 1.2, 0.01, 0.15);
        float bits = smoothstep(0.1, 0.16 + fwF, f.y) * step(f.z, smoothstep(0.02, 0.45, fld));
        floe = mix(floe, bits, smoothstep(0.35, 0.85, edgeK));
        c.w = mix(c.w, f.w, step(0.6, edgeK));
      }
      float pack = smoothstep(0.78, 0.95, fld);                // closed pack: leads almost close
      floe = max(floe, pack * smoothstep(0.012, 0.03, c.y));
      // painted relief: each plate its own white-to-blue tint, a bright worn rim, faint ridges inside
      float rimLit = smoothstep(gap + 0.1, gap + 0.01, c.y);
      float ridge = smoothstep(0.55, 0.8, wAdaptiveNoise(wp.xz, kmpp, 9.0, 471)) * smoothstep(gap + 0.06, gap + 0.2, c.y);
      iceC = mix(WC(238., 247., 252.), WC(192., 220., 242.), 0.4 * c.w + 0.25 * edgeK);
      iceC = mix(iceC, WC(170., 202., 234.), ridge * 0.22);
      iceC = mix(iceC, WC(250., 253., 255.), rimLit * 0.45);
      // moonlit at night: ice stays a pale silver-blue sheet, well above the dark open water
      iceC *= mix(WC(124., 140., 210.) * 0.78, vec3(1.06), day);
      iceA = floe * mix(0.88, 1.0, pack) * smoothstep(0.02, 0.25, ice);
      // leads inside the pack skin over with young grey ice (nilas): darker than the plates but no longer
      // black water, so the pack reads as one sheet instead of a web of dark river-like lines
      float nilas = smoothstep(0.22, 0.6, fld) * (1.0 - floe) * 0.6;
      iceC = mix(iceC, iceC * vec3(0.62, 0.68, 0.8), nilas / max(iceA + nilas, 1e-3));
      iceA = max(iceA, nilas * smoothstep(0.02, 0.25, ice));
    }
  }

  col = mix(col, foamC, foam);
  col = mix(col, iceC, iceA);
  alpha = max(alpha, max(foam, max(extra, iceA)));
  alpha *= seaA * (1.0 - edge);
  gl_FragColor = vec4(col, alpha);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;
