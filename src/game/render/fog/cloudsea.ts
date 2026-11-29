/**
 * render-world2 / fog: the "mar de nuvens da Iomar" (GDD §9 "Desconhecido", M1-SPEC §1.10).
 *
 * Everything the followed lineage has not explored — LAND AND SEA — lies under an opaque carpet of
 * painted cotton: cream tops toward the light, lavender mid-tones, violet-blue creases, a faint
 * ink-and-gold glint on the margins, and a soft violet shadow cast onto the revealed ground just
 * beyond the bank. The bank edges undulate slowly; where land was just revealed (tGesso.G = wet)
 * the margin frays into wisps, glows warmer and parts sideways as the eased mask (tGesso.R) retreats.
 *
 * One fullscreen pass that ray-casts a horizontal plane a little above the relief (like the weather
 * deck in atmosphere), so it needs no geometry, wraps east–west for free (every noise period
 * divides TK_W) and costs nothing where the world is explored (early discard before any noise).
 * It is a GAME layer: shown at every zoom and at speeds 4–5 (not gated by uSkyFade / uCloudAmount).
 * The cotton grain is zoom-adaptive (two power-of-two octave sets cross-faded on log2(km/px)), so
 * the carpet reads as sculpted cotton from the whole Atlas down to the closest Campo view.
 * No derivatives: the single discard can come early.
 */
import { WORLD_GLSL } from "../core/contract";

export const CLOUD_SEA_VERT = /* glsl */ `
varying vec2 vNdc;
void main() {
  vNdc = position.xy;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

export const CLOUD_SEA_FRAG = WORLD_GLSL + /* glsl */ `
uniform mat4 uInvViewProj;
uniform vec2 uKeyXZ;        // horizontal direction TOWARD the key light (normalised)
uniform float uSeaAltKm;    // real km of the carpet above sea level (scene y = km · uExaggeration)
uniform float uHiQ;         // 1 = full octaves, 0 = cheaper (quality low)
varying vec2 vNdc;

vec3 csLin(float r, float g, float b) { return srgb2lin(vec3(r, g, b) / 255.0); }

// Value noise with an explicit integer period of N cells around the world (N = power of two).
float csNoise(vec2 xz, float N, int seed) {
  float xw = mod(xz.x + TK_HALF_W, TK_W);
  vec2 p = vec2(xw, xz.y + TK_HALF_W) * (N / TK_W);
  return tkValueNoise(p, int(N + 0.5), seed);
}
// Two octaves at level lv (N = 2^lv cells around the world); the seed follows the level so that
// cross-fading level k → k+1 is continuous through the zoom.
float csLevel(vec2 xz, float lv, int seed) {
  float N = exp2(lv);
  int s = seed + int(lv) * 37;
  float a = csNoise(xz, N, s);
  if (uHiQ < 0.5) return a;
  return 0.64 * a + 0.36 * csNoise(xz, N * 2.0, s + 5);
}
// Zoom-blended grain: lv is fractional; the fractional part fades the finer level in.
float csGrain(vec2 xz, float lv, int seed) {
  float l0 = floor(lv);
  float fr = lv - l0;
  float a = csLevel(xz, l0, seed);
  float b = csLevel(xz, l0 + 1.0, seed);
  return mix(a, b, smoothstep(0.0, 1.0, fr));
}

// Unexplored amount 0..1 at a scene xz (gessoAt also carries uGesso).
float csCover(vec2 xz) { return gessoAt(xzToLonLat(xz)); }
// Wetness (recently revealed) 0..1.
float csWet(vec2 xz) { return texture(tGesso, lonLatToUv(xzToLonLat(xz))).g; }

// Bank density at a point: the unexplored mask pushed by edge billows (and frayed where wet).
float csDensity(vec2 xz, float cov, float lvE, float wet) {
  float e = csGrain(xz, lvE, 601);
  float fray = wet > 0.01 ? wet * (csGrain(xz, lvE + 1.0, 677) - 0.5) * 0.55 - wet * 0.08 : 0.0;
  return cov * 1.3 - 0.14 + (e - 0.5) * 0.55 + fray;
}

// Cotton puffs: one rounded dome per Worley cell (radius and lift jittered per cell), and the
// FRONTMOST dome wins (max height), so neighbouring puffs overlap along round arcs like a heap of
// cotton balls. Integer period N around the world. Returns (normal.x, normal.z, height, id) with the
// winning dome's analytic normal (no extra probes).
vec4 csPuffs(vec2 xz, float N, int seed) {
  int period = int(N + 0.5);
  float xw = mod(xz.x + TK_HALF_W, TK_W);
  vec2 p = vec2(xw, xz.y + TK_HALF_W) * (N / TK_W);
  vec2 i = floor(p);
  vec2 fr = p - i;
  vec4 best = vec4(0.0, 0.0, -1.0, 0.0);
  for (int y = -1; y <= 1; y++) {
    for (int x = -1; x <= 1; x++) {
      int cx = int(i.x) + x; cx = cx - (cx / period) * period; if (cx < 0) cx += period;
      int cy = int(i.y) + y;
      float id = tkHash2s(cx, cy, seed + 2);
      vec2 o = vec2(tkHash2s(cx, cy, seed), tkHash2s(cx, cy, seed + 1)) * 0.7 + 0.15;
      vec2 dv = vec2(float(x), float(y)) + o - fr;
      float R = 0.62 + 0.42 * id;
      float q = R * R - dot(dv, dv);
      if (q <= 0.0) continue;
      float hs = sqrt(q);
      float hh = hs + 0.35 * id;
      if (hh > best.z) best = vec4(-dv / max(hs, 0.1), hh, id);
    }
  }
  if (best.z < 0.0) return vec4(0.0, 0.0, 0.0, 0.0);
  return vec4(best.xy, best.z, best.w);
}

void main() {
  vec3 ro = uCameraPos;
  vec4 fp = uInvViewProj * vec4(vNdc, 1.0, 1.0);
  vec3 rd = normalize(fp.xyz / fp.w - ro);
  float alt = uSeaAltKm * uExaggeration;
  if (uGesso <= 0.0 || rd.y > -1e-4 || ro.y <= alt + 0.01) discard;
  float t = (alt - ro.y) / rd.y;
  vec3 P = ro + rd * t;
  vec2 xz = P.xz;
  float kmpp = max(t * uPxAngle, 1e-4);

  // edge billows ~22 px, cotton puffs ~56 px (zoom-adaptive, clamped to the useful range)
  float lvE = clamp(log2(TK_W / (22.0 * kmpp)), 4.0, 16.0);
  float lvC = clamp(log2(TK_W / (56.0 * kmpp)), 3.0, 15.0);
  float cellE = TK_W / exp2(lvE);
  // slow undulation of the bank: a drifting warp
  float tm = uAnimTime * 0.018;
  vec2 warp = vec2(csNoise(xz + vec2(tm * cellE * 4.0, 0.0), exp2(floor(lvE) - 1.0), 701),
                   csNoise(xz - vec2(0.0, tm * cellE * 4.0), exp2(floor(lvE) - 1.0), 709)) - 0.5;
  vec2 wxz = xz + warp * min(cellE * 2.2, 260.0);

  // probe toward the key light: shades the bank's rim and casts its shadow beyond the edge
  float off = clamp(kmpp * 7.0, 0.05, 260.0);
  vec2 pxz = wxz + uKeyXZ * off;
  float cov = csCover(wxz);
  float covL = csCover(pxz);
  // explored and far from any bank: nothing to draw (no noise evaluated)
  if (max(cov, covL) < 0.04) discard;

  float wet = csWet(wxz);
  float d = csDensity(wxz, cov, lvE, wet);
  float dl = csDensity(pxz, covL, lvE, wet);
  const float th = 0.5;
  // too far outside the bank for its puffs or its shadow to reach here
  if (d < th - 0.3 && dl < th - 0.3) discard;

  // ---- cotton: two puff scales cross-faded through the zoom (+ a finer one riding on them) ----
  float l0 = floor(lvC);
  float fz = smoothstep(0.0, 1.0, lvC - l0);
  vec4 pa = csPuffs(wxz, exp2(l0), 811 + int(l0) * 41);
  vec4 pb = csPuffs(wxz, exp2(l0 + 1.0), 811 + int(l0 + 1.0) * 41);
  vec4 pf = uHiQ > 0.5 ? csPuffs(wxz, exp2(l0 + 2.0), 811 + int(l0 + 2.0) * 41) : vec4(0.0, 0.0, 0.6, 0.5);
  vec4 pc = mix(pa, pb, fz);
  float fineW = 0.18 * (1.0 - fz) + 0.08;
  vec2 nxz = (pc.xy + pf.xy * fineW) * 0.6;
  float hgt = clamp(pc.z * 0.8, 0.0, 1.0);
  // the silhouette follows the puffs: the bank ends in rounded cotton bumps, not a cut line
  float pd = (hgt - 0.55) * 0.42;
  d += pd;
  dl += pd;
  // silhouette with a slightly feathered (painted, not cut) edge
  float a = smoothstep(th - 0.035, th + 0.035, d);
  // the bank's soft violet shadow on the revealed ground next to it
  float sh = (1.0 - a) * smoothstep(th - 0.06, th + 0.12, dl) * 0.42;
  if (a <= 0.002 && sh <= 0.002) discard;
  // the bank's margin rolls over a little (puffs lean outward toward the edge)
  float flank = 1.0 - smoothstep(th, th + 0.3, d);
  nxz *= 1.0 - 0.25 * flank;
  vec3 N = normalize(vec3(nxz.x, 1.0, nxz.y));
  vec3 Lk = normalize(vec3(uKeyLightDir.x, 0.9, uKeyLightDir.z));
  float lam = dot(N, Lk);
  // rim shading from the bank's own slope: denser toward the light = this side faces away
  float away = clamp((dl - d) * 3.0, 0.0, 1.0) * flank;
  // broad swells: whole fields of puffs rise into the light or sink into lavender hollows
  float swell = csNoise(wxz, exp2(max(l0 - 2.0, 2.0)), 911);
  float lit = clamp(0.56 + 0.5 * (lam - 0.6) / 0.4 + 0.1 * (hgt - 0.5) + 0.32 * (swell - 0.5) - 0.4 * away, 0.0, 1.0);
  // two painted tone steps
  float lq = (floor(lit * 3.0) + smoothstep(0.4, 0.6, fract(lit * 3.0))) / 3.0;
  lit = mix(lit, lq, 0.35);
  float crease = (1.0 - smoothstep(0.0, 0.45, hgt)) * (1.0 - flank * 0.5);

  vec2 ll = xzToLonLat(xz);
  vec3 sd = sunDirAt(ll);
  float day = daylightAt(ll);
  float gold = smoothstep(0.3, 0.02, sd.y) * smoothstep(-0.11, 0.06, sd.y);
  vec3 litC = mix(csLin(255., 250., 238.), csLin(255., 234., 200.), gold);
  vec3 midC = mix(csLin(236., 232., 244.), csLin(244., 222., 212.), gold);
  vec3 shC = mix(csLin(186., 178., 226.), csLin(178., 156., 212.), gold);
  vec3 c = mix(shC, midC, smoothstep(0.12, 0.5, lit));
  c = mix(c, litC, smoothstep(0.55, 0.85, lit));
  c = mix(c, shC * 0.9, crease * 0.4);
  // margins: violet underside on the shadow side + a thin gold glint on the lit rim (stronger where wet)
  float rimZ = a * (1.0 - smoothstep(th, th + 0.08, d));
  c = mix(c, shC * 0.7, rimZ * away * 0.7);
  vec3 goldC = csLin(255., 206., 120.);
  float rimG = rimZ * (1.0 - smoothstep(th + 0.02, th + 0.06, d)) * (1.0 - away);
  c = mix(c, c * goldC * 1.15, rimG * (0.35 + 0.45 * wet));
  // night: moonlit silver-indigo cotton with a faint gold margin
  vec3 cn = mix(csLin(30., 32., 62.), csLin(112., 120., 166.), smoothstep(0.15, 0.9, lit));
  cn = mix(cn, csLin(24., 24., 50.), crease * 0.5);
  cn += goldC * rimZ * (0.1 + 0.5 * wet) * 0.5;
  c = mix(cn, c, day);
  // fade out beyond the map's polar crops (the edges layer owns that paper)
  float crop = 1.0 - max(smoothstep(TK_LAT_NORTH - 1.0, TK_LAT_NORTH + 2.0, ll.y), smoothstep(TK_LAT_SOUTH + 1.0, TK_LAT_SOUTH - 2.0, ll.y));
  a *= crop;
  sh *= crop;
  vec3 shadowC = mix(csLin(70., 58., 128.), csLin(20., 22., 56.), 1.0 - day) * 0.55;
  // premultiplied: cloud over shadow over ground
  vec3 rgb = c * a + shadowC * sh;
  float alpha = a + sh;
  gl_FragColor = vec4(rgb, alpha);
}
`;
