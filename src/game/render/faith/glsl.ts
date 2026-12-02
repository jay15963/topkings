/**
 * render-faith (M3 "Profundidade", GDD §0 M3): the Fé map mode, one fullscreen pass ray-cast onto the
 * relief (like fog/cloudsea.ts), drawn just above the terrain and water, below vegetation and towns.
 *  - tFaithCol: per sim cell, RGB = the dominant Nume's colour, A = its hold (0..1); bilinear + a
 *    noise-warped 5-tap blur gives luminous painted washes with soft, bleeding borders;
 *  - holy Nascentes (uHoly): a gentle breathing halo and a slow outgoing ring;
 *  - Numes Apagados (uAsh): ash-grey extinguished marks (ragged grey disc, cold cinder core);
 *  - Cisma (uCrackA/B): a jagged crack line that runs out from the centre in a white-gold flash and
 *    cools to a dark ember scar.
 * No derivatives; the early discards keep it free where the mode is off.
 */
import { WORLD_GLSL } from "../core/contract";

export const MAX_HOLY = 48;
export const MAX_ASH = 32;
export const MAX_CRACKS = 4;
export const CRACK_SECONDS = 4.5;

export const FAITH_VERT = /* glsl */ `
varying vec2 vNdc;
void main() {
  vNdc = position.xy;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

export const FAITH_FRAG =
  WORLD_GLSL +
  /* glsl */ `
uniform mat4 uInvViewProj;
uniform sampler2D tFaithCol;
uniform float uFe;
uniform float uSea;   // 0 = ground pass; 1 = the softened copy drawn over the cloud sea (unexplored land)
uniform vec4 uHoly[${MAX_HOLY}];   // x, z, radius km, strength
uniform int uHolyCount;
uniform vec4 uAsh[${MAX_ASH}];     // x, z, radius km, age 0..1 (fresh → settled)
uniform int uAshCount;
uniform vec4 uCrackA[${MAX_CRACKS}]; // x0, z0, x1, z1
uniform vec4 uCrackB[${MAX_CRACKS}]; // start (uAnimTime), seed, 0, 0  (start < 0 = empty)
varying vec2 vNdc;

vec2 fWrap(vec2 d) { d.x = mod(d.x + TK_HALF_W, TK_W) - TK_HALF_W; return d; }

float segDist(vec2 p, vec2 a, vec2 b, out float s) {
  vec2 ab = b - a;
  s = clamp(dot(p - a, ab) / max(dot(ab, ab), 1e-6), 0.0, 1.0);
  return length(p - a - ab * s);
}

void main() {
  if (uFe <= 0.001) discard;
  vec3 ro = uCameraPos;
  vec4 fp = uInvViewProj * vec4(vNdc, 1.0, 1.0);
  vec3 rd = normalize(fp.xyz / fp.w - ro);
  if (rd.y > -1e-4) discard;
  // ray → relief: plane y = 0, then a few fixed-point steps onto groundY
  float t = (0.0 - ro.y) / rd.y;
  vec3 P = ro + rd * t;
  for (int i = 0; i < 3; i++) {
    float h = max(groundY(P.xz), 0.0);
    t = (h - ro.y) / rd.y;
    P = ro + rd * t;
  }
  vec2 xz = P.xz;
  vec2 ll = xzToLonLat(xz);
  if (abs(ll.y) > 89.5) discard;
  float kmpp = max(t * uPxAngle, 1e-4);
  float land = landMask(ll, max(kmpp * 1.5, 4.0));
  float time = uAnimTime;
  // névoa: the ground pass is full strength where explored; the sea pass only paints under the bank
  float fogC = gessoAt(ll);
  if (uSea > 0.5 && fogC < 0.03) discard;

  // ---- painted wash ----
  vec2 uv = lonLatToUv(ll);
  vec2 tx = vec2(1.0 / 1024.0, 1.0 / 512.0);
  vec2 warp = vec2(worldNoise(xz, 0.5, 911), worldNoise(xz, 0.5, 977)) - 0.5;
  vec2 uvw = uv + warp * tx * 2.4;
  vec4 c0 = texture(tFaithCol, uvw);
  vec4 cs = c0 * 2.0;
  cs += texture(tFaithCol, uvw + vec2(tx.x * 1.3, 0.0));
  cs += texture(tFaithCol, uvw - vec2(tx.x * 1.3, 0.0));
  cs += texture(tFaithCol, uvw + vec2(0.0, tx.y * 1.3));
  cs += texture(tFaithCol, uvw - vec2(0.0, tx.y * 1.3));
  cs /= 6.0;
  vec3 col = cs.a > 1e-3 ? cs.rgb / max(cs.a, 1e-3) : vec3(0.0);
  col = srgb2lin(clamp(col, 0.0, 1.0));
  // a border is where neighbouring faiths disagree: the pigment pools there (luminous rim)
  float rim = clamp(length(c0.rgb - cs.rgb) * 3.2, 0.0, 1.0) * cs.a;
  float grain = worldFbm(xz, 1.0, 431);
  float a = cs.a * (0.66 + 0.22 * grain) + rim * 0.3;
  vec3 wash = col * (0.9 + 0.35 * grain) + col * rim * 0.9 + vec3(1.0, 0.92, 0.7) * rim * 0.08;
  // luminous: a slow shimmer through the wash
  float shimmer = worldNoise(xz + vec2(time * 6.0, -time * 3.0), 0.25, 523);
  wash *= 0.94 + 0.12 * shimmer;
  a *= land;
  vec3 rgb = wash * a;
  float alpha = a * 0.86;

  // ---- holy Nascentes: breathing halo + an outgoing ring ----
  for (int i = 0; i < ${MAX_HOLY}; i++) {
    if (i >= uHolyCount) break;
    vec4 h = uHoly[i];
    float r = max(h.z, kmpp * 14.0);
    float d = length(fWrap(xz - h.xy));
    if (d > r * 2.6) continue;
    float ph = time * 1.3 + float(i) * 1.7;
    float breath = 0.72 + 0.28 * sin(ph);
    float halo = exp(-d * d / (r * r * 0.55)) * breath * h.w;
    float ringR = fract(time * 0.22 + float(i) * 0.37) * r * 2.2;
    float ringW = r * 0.09 + kmpp * 1.5;
    float ring = exp(-pow((d - ringR) / ringW, 2.0)) * (1.0 - ringR / (r * 2.2)) * 0.8 * h.w;
    float core = exp(-d * d / (r * r * 0.035)) * h.w;
    vec3 gold = vec3(1.0, 0.82, 0.42);
    vec3 add = gold * (halo * 0.55 + ring * 0.7) + vec3(1.0, 0.97, 0.86) * core * 0.9;
    rgb += add;
    alpha = max(alpha, clamp(halo * 0.25 + ring * 0.3 + core * 0.6, 0.0, 1.0));
  }

  // ---- Numes Apagados: ash-grey extinguished marks ----
  for (int i = 0; i < ${MAX_ASH}; i++) {
    if (i >= uAshCount) break;
    vec4 m = uAsh[i];
    float r = max(m.z, kmpp * 10.0);
    vec2 dv = fWrap(xz - m.xy);
    float d = length(dv);
    if (d > r * 1.6) continue;
    float ragged = (worldNoise(xz, 2.0, 377 + i) - 0.5) * 0.55;
    float disc = smoothstep(1.0 + ragged * 0.4, 0.78 + ragged * 0.4, d / r);
    float ash = worldNoise(xz, 8.0, 611 + i);
    vec3 grey = mix(vec3(0.16, 0.16, 0.17), vec3(0.42, 0.41, 0.4), ash);
    // a dead ember ring and a cold, dark centre with a cross-crack
    float edge = exp(-pow((d / r - 0.86) / 0.08, 2.0));
    float centre = exp(-d * d / (r * r * 0.06));
    float crossK = min(abs(dv.x + dv.y), abs(dv.x - dv.y)) / r;
    float crack = smoothstep(0.05, 0.0, crossK) * smoothstep(0.62, 0.15, d / r);
    vec3 c = grey * (1.0 - 0.55 * centre) - vec3(0.06) * crack + vec3(0.33, 0.12, 0.05) * edge * (0.3 + 0.2 * sin(time * 0.7 + float(i)));
    float aa = disc * 0.86 * (0.55 + 0.45 * m.w);
    rgb = rgb * (1.0 - aa) + c * aa;
    alpha = alpha + (1.0 - alpha) * aa;
  }

  // ---- Cisma: a crack line flash ----
  for (int i = 0; i < ${MAX_CRACKS}; i++) {
    vec4 B = uCrackB[i];
    if (B.x < 0.0) continue;
    float age = time - B.x;
    if (age < 0.0 || age > ${CRACK_SECONDS.toFixed(1)}) continue;
    vec4 A = uCrackA[i];
    vec2 a0 = A.xy;
    vec2 a1 = a0 + fWrap(A.zw - A.xy);
    vec2 p = a0 + fWrap(xz - a0);
    float s;
    float len = length(a1 - a0);
    vec2 nrm = normalize(vec2(-(a1 - a0).y, (a1 - a0).x));
    // jagged: displace along the normal by two octaves of noise along the line
    float dd = segDist(p, a0, a1, s);
    float jag = (tkValueNoise(vec2(s * 14.0, B.y), 64, 59) - 0.5) * len * 0.09 + (tkValueNoise(vec2(s * 46.0, B.y), 64, 61) - 0.5) * len * 0.025;
    float off = dot(p - mix(a0, a1, s), nrm) - jag;
    float w = max(len * 0.006, kmpp * 1.6);
    // the crack runs out from the middle in ~0.6 s
    float run = smoothstep(0.0, 0.6, age);
    float reach = 1.0 - smoothstep(run * 0.5 - 0.02, run * 0.5 + 0.02, abs(s - 0.5));
    float line = exp(-off * off / (w * w)) * reach * step(dd, len * 0.2);
    float glow = exp(-off * off / (w * w * 36.0)) * reach * step(dd, len * 0.2);
    float flash = exp(-age * 1.6);
    float fade = 1.0 - smoothstep(${(CRACK_SECONDS - 1.5).toFixed(1)}, ${CRACK_SECONDS.toFixed(1)}, age);
    vec3 hot = mix(vec3(0.35, 0.06, 0.03), vec3(1.0, 0.95, 0.8), flash);
    rgb = rgb * (1.0 - line * 0.85 * fade) + hot * line * fade * (1.0 + 2.0 * flash) + vec3(1.0, 0.8, 0.5) * glow * flash * 0.6;
    alpha = max(alpha, clamp((line * 0.9 + glow * flash * 0.4) * fade, 0.0, 1.0));
  }

  float k = uFe * mix(0.8, 1.0, daylightAt(ll));
  float ak = uFe;
  if (uSea > 0.5) {
    // over the cloud sea: a softened, breathing veil of the same pigments (the mode never looks empty)
    float veil = smoothstep(0.03, 0.5, fogC) * (0.72 + 0.08 * sin(time * 0.6 + grain * 6.0));
    // deepen the pigment so it holds against the bright cream bank (a watercolour stain on the clouds)
    rgb = max(mix(vec3(tkLuma(rgb)), rgb, 1.35), 0.0) * 0.92;
    k *= veil;
    ak *= veil;
  }
  gl_FragColor = vec4(rgb * k, clamp(alpha, 0.0, 1.0) * ak);
}
`;
