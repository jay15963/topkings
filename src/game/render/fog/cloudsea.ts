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

// Cotton puffs: one rounded dome per Worley cell (radius and lift jittered per cell), merged with a
// SOFT union (log-sum-exp over the domes and the floor), so neighbouring puffs meet in rounded valleys
// instead of hard creases, and every dome falls to zero at its rim (no cliff where the winner
// switches). Integer period N around the world. Returns (normal.x, normal.z, height, id): the
// soft-weighted analytic slope, the blended height and the dominant dome's id.
vec4 csPuffs(vec2 xz, float N, int seed) {
  int period = int(N + 0.5);
  float xw = mod(xz.x + TK_HALF_W, TK_W);
  vec2 p = vec2(xw, xz.y + TK_HALF_W) * (N / TK_W);
  vec2 i = floor(p);
  vec2 fr = p - i;
  const float K = 7.0;
  float wsum = 1.0;           // the floor (height 0) takes part in the union
  vec2 gsum = vec2(0.0);
  float best = -1.0;
  float bid = 0.0;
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
      // the lift scales with the dome's own height: zero at the rim, continuous everywhere
      float lift = 1.0 + 0.35 * id / R;
      float hh = hs * lift;
      float w = exp(K * hh);
      wsum += w;
      gsum += w * (-dv / max(hs, 0.3)) * lift;
      if (hh > best) { best = hh; bid = id; }
    }
  }
  if (best < 0.0) return vec4(0.0);
  float H = log(wsum) / K;
  return vec4(gsum / wsum, H, bid);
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
  // puffs grow on screen toward the Atlas (a calm, broad carpet there; sculpted cotton up close)
  float puffPx = mix(56.0, 92.0, smoothstep(1.2, 5.0, kmpp));
  float lvC = clamp(log2(TK_W / (puffPx * kmpp)), 3.0, 15.0);
  float cellE = TK_W / exp2(lvE);
  // slow undulation of the bank: a drifting warp
  float tm = uAnimTime * 0.018;
  // two warp octaves cross-faded through the zoom (a single floor()ed level left a hard seam across
  // the screen where the tilted view's km/px crossed a power of two)
  float lw = lvE - 1.0;
  float w0 = floor(lw);
  float wf = smoothstep(0.0, 1.0, lw - w0);
  vec2 sA = xz + vec2(tm * cellE * 4.0, 0.0);
  vec2 sB = xz - vec2(0.0, tm * cellE * 4.0);
  int k0 = int(w0) * 37;
  int k1 = int(w0 + 1.0) * 37;
  vec2 warp = mix(vec2(csNoise(sA, exp2(w0), 701 + k0), csNoise(sB, exp2(w0), 709 + k0)),
                  vec2(csNoise(sA, exp2(w0 + 1.0), 701 + k1), csNoise(sB, exp2(w0 + 1.0), 709 + k1)), wf) - 0.5;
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
  // a level whose cross-fade weight is ~0 is not evaluated (each costs 9 Worley cells)
  vec4 pa = fz < 0.995 ? csPuffs(wxz, exp2(l0), 811 + int(l0) * 41) : vec4(0.0);
  vec4 pb = fz > 0.005 ? csPuffs(wxz, exp2(l0 + 1.0), 811 + int(l0 + 1.0) * 41) : vec4(0.0);
  vec4 pf = uHiQ > 0.5 ? csPuffs(wxz, exp2(l0 + 2.0), 811 + int(l0 + 2.0) * 41) : vec4(0.0, 0.0, 0.6, 0.5);
  vec4 pc = mix(pa, pb, fz);
  // the finest octave belongs to no level pair: it fades out at both ends of the cross-fade so the
  // level switch is seamless
  float fineW = 0.24 * sin(3.14159265 * fz) * (1.0 - 0.6 * smoothstep(1.2, 5.0, kmpp));
  // gentler relief toward the Atlas: a calm sea of cotton, not a field of deep violet pits
  vec2 nxz = (pc.xy + pf.xy * fineW) * mix(0.6, 0.36, smoothstep(1.2, 5.0, kmpp));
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
  // (cross-faded with the puff levels: a floor()ed level drew a straight seam across tilted views)
  float swA = csNoise(wxz, exp2(max(l0 - 2.0, 2.0)), 911 + int(max(l0 - 2.0, 2.0)) * 13);
  float swB = csNoise(wxz, exp2(max(l0 - 1.0, 2.0)), 911 + int(max(l0 - 1.0, 2.0)) * 13);
  float swell = mix(swA, swB, fz);
  // a slow drift of light over the carpet (world-fixed scale: no zoom seams)
  float drift = csNoise(xz + vec2(uAnimTime * 6.0, uAnimTime * 2.5), 128.0, 933) - 0.5;
  float lit = clamp(0.56 + 0.42 * (lam - 0.6) / 0.4 + 0.1 * (hgt - 0.5) + 0.3 * (swell - 0.5) + 0.16 * drift - 0.4 * away, 0.0, 1.0);
  // a hint of painted tone steps (soft: hard bands read as crumpled foil)
  float lq = (floor(lit * 3.0) + smoothstep(0.25, 0.75, fract(lit * 3.0))) / 3.0;
  lit = mix(lit, lq, 0.15);
  float crease = (1.0 - smoothstep(0.0, 0.5, hgt)) * (1.0 - flank * 0.5);

  vec2 ll = xzToLonLat(xz);
  vec3 sd = sunDirAt(ll);
  float day = daylightAt(ll);
  float gold = smoothstep(0.3, 0.02, sd.y) * smoothstep(-0.11, 0.06, sd.y);
  vec3 litC = mix(csLin(255., 250., 238.), csLin(255., 234., 200.), gold);
  vec3 midC = mix(csLin(236., 232., 244.), csLin(244., 222., 212.), gold);
  vec3 shC = mix(csLin(186., 178., 226.), csLin(178., 156., 212.), gold);
  vec3 c = mix(shC, midC, smoothstep(0.12, 0.5, lit));
  c = mix(c, litC, smoothstep(0.55, 0.85, lit));
  c = mix(c, shC * 0.94, crease * 0.22);
  // margins: violet underside on the shadow side + a thin gold glint on the lit rim (stronger where wet)
  float rimZ = a * (1.0 - smoothstep(th, th + 0.08, d));
  c = mix(c, shC * 0.7, rimZ * away * 0.7);
  vec3 goldC = csLin(255., 206., 120.);
  float rimG = rimZ * (1.0 - smoothstep(th + 0.02, th + 0.06, d)) * (1.0 - away);
  c = mix(c, c * goldC * 1.15, rimG * (0.35 + 0.45 * wet));
  // night: moonlit silver-indigo cotton with a faint gold margin
  vec3 cn = mix(csLin(30., 32., 62.), csLin(112., 120., 166.), smoothstep(0.15, 0.9, lit));
  cn = mix(cn, csLin(24., 24., 50.), crease * 0.3);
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
