/**
 * City estandartes (render-world2, GDD §9 "no Atlas, cidades como estandartes"). Where a town's
 * fixed-size miniature is too small to read (Atlas, Campanha), a little standard stands over it at a
 * FIXED SCREEN size by stage — the miniature itself never scales (the rule is about structures; the
 * standard is a map symbol, like a label). It cross-fades into the miniature once the footprint
 * reaches ~26–44 px.
 *   stage 0 acampamento: a hide tent with the band's stripe
 *   stage 1 aldeia: a round wax seal
 *   stage 2–4 vila / cidade / grande cidade: a hanging gonfalon on a gold rod (taller per stage);
 *   capitals wear a small gold crown.
 * Realm colour fill, cream border, ink outline, soft drop shadow. At night each town glows like a
 * candle (warm halo, picked up by bloom; brighter for bigger towns). A town that gains a stage pops
 * its standard (scale 1.6 → 1 with a bounce) inside an expanding gold ring.
 * Hidden under the cloud sea (gessoAt).
 * A people on the move (GDD §4 "Povos que chegam", iB.w = 1) carries a bigger tent standard that walks
 * (a gentle bob and sway on uAnimTime) inside a slow gold halo, from the whole Atlas down to the close
 * Campanha: its stage-0 miniature is only ~1 km across and would be lost among the trees.
 */
import { LUME_GLSL, LUME_TAIL } from "../lume/glsl";
import { TEIA_FOCUS_GLSL } from "../core/teiaFocus";

const SLOT_GLSL = /* glsl */ `
uniform sampler2D tSlots;
vec4 markSlot(float slot, int k) {
  int s = int(slot + 0.5);
  return texelFetch(tSlots, ivec2((s % 256) * 2 + k, s / 256), 0);
}
vec2 markCopy(vec2 xz) { xz.x += TK_W * floor((uCameraPos.x - xz.x) / TK_W + 0.5); return xz; }
`;

/** Quad half-size in units of the standard's half-height (room for the ring, crown and glow). */
const QUAD = "2.6";

export const MARK_VERT = LUME_GLSL + SLOT_GLSL + /* glsl */ `
attribute vec4 iA;   // slot, stage, capital, growAt (uAnimTime s; -1e6 = no pop)
attribute vec4 iB;   // seed, shownAt, hiddenAt (uAnimTime s: declutter fades), 1 = migrating people
varying vec2 vQ;
flat varying vec4 vInfo;   // stage, capital, pop 0..1 (1 = settled), night
flat varying vec3 vCiv;
varying float vA;
varying float vBudget;
varying float vArr;
void main() {
  vec4 s0 = markSlot(iA.x, 0);
  vec4 s1 = markSlot(iA.x, 1);
  if (s0.z < 0.5) { gl_Position = vec4(0.0, 0.0, -2.0, 1.0); return; }
  vec2 c = markCopy(s0.xy);
  vec2 ll = xzToLonLat(c);
  float stage = iA.y;
  vec3 wp = vec3(c.x, max(groundY(c), 0.0), c.y);
  float kmpp = kmPerPixelAt(wp);
  float foot = stage < 0.5 ? 3.0 : stage < 1.5 ? 5.0 : stage < 2.5 ? 8.0 : stage < 3.5 ? 12.0 : 18.0;
  float footPx = foot / max(kmpp, 1e-5);
  float arr = iB.w;
  // a migrating camp keeps its standard much closer in (the camp is a speck among the trees)
  float a = (1.0 - smoothstep(mix(26.0, 90.0, arr), mix(44.0, 150.0, arr), footPx)) * (1.0 - gessoAt(ll));
  // the screen-space declutter fades standards in and out (no popping while zooming)
  a *= smoothstep(0.0, 0.45, uAnimTime - iB.y) * (1.0 - smoothstep(0.0, 0.45, uAnimTime - iB.z));
  if (a < 0.01) { gl_Position = vec4(0.0, 0.0, -2.0, 1.0); return; }
  // half-height in CSS px by stage; capitals a little taller
  // smaller toward the whole-world Atlas, where many realms share the screen
  float px = (4.2 + stage * 1.6 + iA.z * 2.0) * mix(1.0, 0.74, smoothstep(2.5, 12.0, kmpp)) * mix(1.0, 1.8, arr);
  // stage-up pop: 1.6 → 1 with a damped bounce
  float pop = clamp((uAnimTime - iA.w) / 2.4, 0.0, 1.0);
  float scale = 1.0 + 0.6 * exp(-pop * 5.0) * cos(pop * 14.0) * step(pop, 0.999);
  vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
  vec3 up = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
  vec2 q = position.xy * ${QUAD};
  float s = px * kmpp;
  // the walking people: a bob of the step and a slight sway (frozen on pause with uAnimTime)
  float walk = uAnimTime * 3.4 + iB.x * 6.2832;
  float bob = arr * 0.1 * abs(sin(walk));
  float sw = arr * 0.07 * sin(walk * 0.5);
  vec2 qr = vec2(q.x + sw * q.y, q.y);
  vec3 world = wp + (right * qr.x * scale + up * (qr.y * scale + 1.05 + bob)) * s;
  vQ = q;
  // night: the candle glow shares the region's light budget (near / wide, by zoom), so crowded
  // heartlands stay a field of warm points instead of one white-gold mass
  float budget = mix(s0.w, s1.w, smoothstep(1.5, 8.0, kmpp));
  vInfo = vec4(stage, iA.z, pop, (1.0 - daylightAt(ll)));
  vBudget = budget;
  vArr = arr;
  vCiv = srgb2lin(s1.rgb);
  vA = a;
  gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);
}
`;

export const MARK_FRAG = LUME_GLSL + SLOT_GLSL + TEIA_FOCUS_GLSL + /* glsl */ `
varying vec2 vQ;
flat varying vec4 vInfo;
flat varying vec3 vCiv;
varying float vA;
varying float vBudget;
varying float vArr;
vec3 mkC(float r, float g, float b) { return srgb2lin(vec3(r, g, b) / 255.0); }
float sdBox(vec2 p, vec2 b) { vec2 d = abs(p) - b; return length(max(d, 0.0)) + min(max(d.x, d.y), 0.0); }
// The standard's shape (negative inside) and which part: 0 fill, 1 rod/pole (gold), 2 crown.
float shape(vec2 p, float stage, float cap, out float part) {
  part = 0.0;
  float d;
  if (stage < 0.5) {
    // hide tent (triangle on the ground)
    vec2 t = p - vec2(0.0, -0.15);
    d = max(abs(t.x) * 0.92 + t.y * 0.55 - 0.48, -t.y - 0.75);
  } else if (stage < 1.5) {
    d = length(p - vec2(0.0, -0.05)) - 0.62;
  } else {
    // gonfalon: a hanging banner with a V-notched hem, on a gold rod
    float hem = -0.78 + 0.32 * (1.0 - abs(p.x) / 0.5);
    d = max(sdBox(p - vec2(0.0, 0.1), vec2(0.5, 0.82)), hem - p.y);
    float rod = sdBox(p - vec2(0.0, 0.95), vec2(0.66, 0.075));
    rod = min(rod, length(p - vec2(-0.68, 0.95)) - 0.11);
    rod = min(rod, length(p - vec2(0.68, 0.95)) - 0.11);
    if (rod < d) { d = rod; part = 1.0; }
  }
  if (cap > 0.5) {
    // crown: a band with three points
    vec2 c = p - vec2(0.0, stage < 1.5 ? 0.82 : 1.28);
    float band = sdBox(c, vec2(0.36, 0.07));
    float pts = min(length(c - vec2(-0.3, 0.2)) - 0.09, min(length(c - vec2(0.0, 0.26)) - 0.1, length(c - vec2(0.3, 0.2)) - 0.09));
    float spikes = max(abs(c.x) - 0.36, max(-c.y, c.y - 0.2 - 0.1 * cos(c.x * 21.0)));
    float cr = min(band, min(pts, spikes));
    if (cr < d) { d = cr; part = 2.0; }
  }
  return d;
}
void main() {
  float stage = vInfo.x;
  float cap = vInfo.y;
  float pop = vInfo.z;
  float night = vInfo.w;
  vec2 p = vQ;
  float aa = max(fwidth(p.x), 1e-3) * 1.2;
  float part;
  float d = shape(p, stage, cap, part);
  float ds_;
  float sd = shape(p - vec2(0.12, -0.14), stage, cap, ds_);
  // ---- body ----
  float body = 1.0 - smoothstep(-aa, aa, d);
  float ink = 1.0 - smoothstep(-aa, aa, d + 0.11);       // inside the ink outline
  float inner = 1.0 - smoothstep(-aa, aa, d + 0.2);      // inside the cream border
  vec3 gold = mkC(255., 206., 104.);
  vec3 cream = mkC(250., 240., 214.);
  vec3 inkC = mkC(46., 34., 40.);
  vec3 fill = vCiv * (0.9 + 0.25 * smoothstep(-0.6, 0.8, p.y - p.x * 0.4));
  if (stage < 0.5) fill = mix(mix(mkC(214., 186., 140.), vCiv, 0.45 * vArr), vCiv, step(abs(p.y + 0.15), 0.12 + 0.05 * vArr));
  if (stage > 3.5 && part < 0.5) {
    // a gold boss on the great city's banner
    fill = mix(fill, gold, 1.0 - smoothstep(0.17 - aa, 0.17 + aa, length(p - vec2(0.0, 0.15))));
  }
  vec3 col = part > 0.5 ? gold * (0.85 + 0.3 * smoothstep(-0.2, 0.3, p.y - 0.9)) : mix(cream, fill, inner);
  col = mix(inkC, col, ink);
  // lit from the studio key (upper left): a soft sheen
  col *= 0.92 + 0.16 * smoothstep(0.6, -0.6, p.x - p.y * 0.5);
  // night: the standard dims to a silhouette lit by its own candle
  col *= mix(1.0, 0.55, night);
  float shadow = (1.0 - smoothstep(-aa * 2.0, aa * 3.0, sd)) * 0.35 * (1.0 - body);
  // ---- stage-up ring ----
  float ringR = 0.5 + pop * 2.0;
  float ring = (1.0 - smoothstep(0.0, 0.1 + aa, abs(length(p - vec2(0.0, 0.1)) - ringR))) * (1.0 - pop) * step(pop, 0.999);
  // ---- candle glow at night (additive, at the town's foot) ----
  float r = length((p - vec2(0.0, -1.05)) * vec2(1.0, 1.6));
  float glow = night * exp(-r * r * 1.6) * (0.35 + 0.22 * stage + 0.3 * cap) * vBudget;
  float a = body + shadow;
  vec3 rgb = col * body + vec3(0.02, 0.015, 0.03) * shadow;
  vec3 add = mkC(255., 178., 96.) * glow * 1.6 + gold * ring * 2.0;
  if (vArr > 0.5) {
    // a slow gold halo breathing behind the people on the move (and a thin rim of light around the tent)
    float hr = length((p - vec2(0.0, -0.1)) * vec2(1.0, 1.25));
    float breathe = 0.65 + 0.35 * sin(uAnimTime * 1.8);
    float halo = exp(-hr * hr * 0.9) * (1.0 - body) * breathe;
    float rim = (1.0 - smoothstep(0.0, 0.1 + aa, abs(d + 0.02))) * 0.6;
    add += gold * (halo * 0.16 + rim * breathe * 0.3);
    a = max(a, halo * 0.18);
  }
  // map mode Teia: standards step back (dimmed, no candle) under the Feira medallions
  float tf = 1.0 - 0.6 * uTeiaFocus;
  gl_FragColor = vec4((rgb * tf + add * (1.0 - uTeiaFocus)) * vA, a * vA * tf);
  if (gl_FragColor.a < 0.002 && max(add.r, add.g) * vA < 0.002) discard;
  ${LUME_TAIL}
}
`;
