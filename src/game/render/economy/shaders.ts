/**
 * render-econ shaders: instanced miniature kits (deposits, Feira tents, caravans/boats), the map-mode
 * wash (Feiras / Prosperidade / Instrução / Recursos), trade ribbons and the Atlas good icons.
 */
import { WORLD_GLSL } from "../core/contract";

/** Height factor: model y units × footprint km × HEIGHT_K = real km (then × exaggeration). */
export const HEIGHT_K = 0.1;

export const KIT_VERT =
  WORLD_GLSL +
  /* glsl */ `
attribute float aPart;
attribute vec2 aAnim;
attribute vec4 iA;  // x, z (scene km, wrap copy applied), footprint km, fade 0..1
attribute vec4 iB;  // yaw, richness, state (0 working, 1 exhausted, 2 idle), smoke on
attribute vec3 iC;  // accent colour (sRGB 0..1)
uniform vec3 uSmokeC;
uniform float uMinPx;
varying vec3 vN;
varying vec3 vBase;
varying vec2 vLL;
varying float vGlow;
varying float vState;
varying float vSmoke;
varying float vFade;
float h11(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
void main() {
  vec2 anchor = iA.xy;
  float S = iA.z;
  vec2 ll = xzToLonLat(anchor);
  vLL = ll;
  float seedI = h11(floor(anchor * 0.37));
  float t = uAnimTime;
  float kind = aAnim.x;
  float sd = aAnim.y;
  vec3 p = position;
  vec3 n = normal;
  vGlow = 0.0;
  vSmoke = 0.0;
  if (kind > 0.5 && kind < 1.5) {
    float ph = t * 0.22 + sd * 1.7 + seedI * 6.28;
    p.x += sin(ph) * 0.035;
    p.z += cos(ph * 0.83) * 0.025;
    p.y += max(0.0, sin(t * 2.6 + sd * 2.1)) * 0.005;
  } else if (kind > 1.5 && kind < 2.5) {
    float life = fract(t * 0.16 + sd * 0.25 + seedI);
    float on = iB.w * (1.0 - step(0.5, iB.z));
    vec3 l = p - uSmokeC;
    float sc = on * (0.55 + life * 1.9) * (1.0 - smoothstep(0.7, 1.0, life)) * smoothstep(0.0, 0.08, life);
    p = uSmokeC + l * sc + vec3(life * 0.12 + sin(t + sd) * 0.02, life * 0.55, -life * 0.04);
    vSmoke = 1.0 - life;
  } else if (kind > 2.5 && kind < 3.5) {
    float f = max(p.x, 0.0);
    p.z += sin(t * 6.5 - f * 28.0 + seedI * 6.0) * f * 0.45;
  } else if (kind > 3.5 && kind < 4.5) {
    vGlow = 0.6 + 0.4 * sin(t * 2.2 + sd * 1.3 + seedI * 6.0);
  } else if (kind > 4.5) {
    float b = sin(t * 1.7 + sd * 2.0 + seedI * 6.28);
    p.y += b * 0.008 + 0.004;
    p.y += p.z * sin(t * 1.3 + seedI * 4.0) * 0.06;
  }
  float c = cos(iB.x), s = sin(iB.x);
  vec3 r = vec3(p.x * c - p.z * s, p.y, p.x * s + p.z * c);
  vN = normalize(vec3(n.x * c - n.z * s, n.y, n.x * s + n.z * c));
  float gy = max(groundY(anchor), 0.0);
  vec3 world = vec3(anchor.x + r.x * S, gy + r.y * S * ${HEIGHT_K.toFixed(3)} * uExaggeration, anchor.y + r.z * S);
  float px = fixedSizeScreenPx(S, world);
  float fade = iA.w * smoothstep(uMinPx, uMinPx * 2.5, px) * (1.0 - smoothstep(0.35, 0.7, gessoAt(ll)));
  vFade = fade;
  vState = iB.z;
  // grow out of the ground as it fades in
  world.y = gy + (world.y - gy) * fade;
  int part = int(aPart + 0.5);
  vec3 base = vec3(0.47, 0.36, 0.24);
  if (part == 1) base = vec3(0.44, 0.29, 0.16);
  else if (part == 2) base = iC;
  else if (part == 3) base = vec3(0.64, 0.61, 0.57);
  else if (part == 4) base = vec3(0.96, 0.94, 0.88);
  else if (part == 5) base = vec3(0.32, 0.5, 0.22);
  else if (part == 6) base = vec3(0.86, 0.84, 0.8);
  else if (part == 7) base = vec3(0.16, 0.15, 0.17);
  vBase = base;
  if (part == 6) vGlow = -1.0;
  gl_Position = fade < 0.01 ? vec4(2.0, 2.0, 2.0, 1.0) : projectionMatrix * viewMatrix * vec4(world, 1.0);
}
`;

export const KIT_FRAG =
  WORLD_GLSL +
  /* glsl */ `
varying vec3 vN;
varying vec3 vBase;
varying vec2 vLL;
varying float vGlow;
varying float vState;
varying float vSmoke;
varying float vFade;
void main() {
  vec3 base = srgb2lin(clamp(vBase, 0.0, 1.0));
  vec3 n = normalize(vN);
  vec3 sun = sunDirAt(vLL);
  float day = daylightAt(vLL);
  float diff = max(dot(n, sun), 0.0);
  float sky = 0.5 + 0.5 * n.y;
  vec3 col = base * (vec3(0.30, 0.32, 0.38) * sky + vec3(1.05, 0.97, 0.86) * diff * day * 1.1 + 0.08);
  col *= mix(0.45, 1.0, day);
  if (vGlow > 0.0) col += base * vGlow * mix(0.25, 1.2, 1.0 - day) + base * 0.15;
  if (vGlow < -0.5) col = mix(col, vec3(0.75, 0.74, 0.72) * mix(0.4, 1.0, day), 0.6);
  if (vState > 0.5 && vState < 1.5) {
    float l = tkLuma(col);
    col = mix(col, vec3(l * 0.75, l * 0.74, l * 0.76), 0.85);
  } else if (vState > 1.5) {
    col *= 0.82;
  }
  gl_FragColor = vec4(col, 1.0);
}
`;

export const WASH_VERT = /* glsl */ `
varying vec2 vNdc;
void main() {
  vNdc = position.xy;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

/**
 * Painted wash: tEcon RGB = colour, A = coverage per sim cell (built on the CPU from the settlement
 * scalars). uMode: 0 recursos, 1 feiras (ink borders where colours change), 2 prosperidade, 3 instrução
 * (both: glowing halos). uK = mode opacity (eased).
 */
export const WASH_FRAG =
  WORLD_GLSL +
  /* glsl */ `
uniform mat4 uInvViewProj;
uniform sampler2D tEcon;
uniform float uK;
uniform float uMode;
varying vec2 vNdc;
void main() {
  if (uK <= 0.001) discard;
  vec3 ro = uCameraPos;
  vec4 fp = uInvViewProj * vec4(vNdc, 1.0, 1.0);
  vec3 rd = normalize(fp.xyz / fp.w - ro);
  if (rd.y > -1e-4) discard;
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
  if (land < 0.01) discard;
  float time = uAnimTime;
  if (uMode > 3.5) {
    // Teia: a dusky sepia veil over the land (realm colours fade back, the web reads above them)
    float g = worldFbm(xz, 1.0, 557);
    vec3 veil = vec3(0.075, 0.058, 0.042) * (0.85 + 0.3 * g);
    float va = 0.68 * uK * land * (1.0 - smoothstep(0.2, 0.7, gessoAt(ll)));
    gl_FragColor = vec4(veil * va, va);
    return;
  }
  vec2 uv = lonLatToUv(ll);
  vec2 tx = vec2(1.0 / 1024.0, 1.0 / 512.0);
  vec2 warp = vec2(worldNoise(xz, 0.5, 313), worldNoise(xz, 0.5, 347)) - 0.5;
  vec2 uvw = uv + warp * tx * 2.0;
  vec4 c0 = texture(tEcon, uvw);
  vec4 cs = c0 * 2.0;
  cs += texture(tEcon, uvw + vec2(tx.x * 1.4, 0.0));
  cs += texture(tEcon, uvw - vec2(tx.x * 1.4, 0.0));
  cs += texture(tEcon, uvw + vec2(0.0, tx.y * 1.4));
  cs += texture(tEcon, uvw - vec2(0.0, tx.y * 1.4));
  cs /= 6.0;
  if (cs.a < 0.004) discard;
  vec3 col = srgb2lin(clamp(cs.rgb / max(cs.a, 1e-3), 0.0, 1.0));
  float grain = worldFbm(xz, 1.0, 557);
  float a = cs.a;
  vec3 rgb;
  float alpha;
  if (uMode > 0.5 && uMode < 1.5) {
    // Feiras: flat pigment fields, a dark ink line where two Feiras meet, a pale rim inside it
    vec3 cn = texture(tEcon, uvw + vec2(tx.x * 1.6, 0.0)).rgb + texture(tEcon, uvw - vec2(tx.x * 1.6, 0.0)).rgb
            + texture(tEcon, uvw + vec2(0.0, tx.y * 1.6)).rgb + texture(tEcon, uvw - vec2(0.0, tx.y * 1.6)).rgb;
    float edge = clamp(length(c0.rgb - cn * 0.25) * 5.0, 0.0, 1.0) * step(0.2, c0.a);
    float outer = smoothstep(0.1, 0.16, a) * (1.0 - smoothstep(0.16, 0.24, a));
    rgb = col * (0.92 + 0.22 * grain);
    alpha = smoothstep(0.03, 0.35, a) * (0.5 + 0.12 * grain);
    vec3 ink = col * 0.25;
    rgb = mix(rgb, ink, max(edge * 0.85, outer * 0.45));
    alpha = max(alpha, max(edge * 0.75, outer * 0.4));
  } else if (uMode > 1.5) {
    // halos that breathe a little; the value lives in the colour
    float breath = 0.9 + 0.1 * sin(time * 0.9 + grain * 8.0);
    float core = smoothstep(0.55, 1.0, a);
    rgb = col * (0.9 + 0.3 * grain) * breath + col * core * 0.35;
    alpha = smoothstep(0.02, 0.6, a) * (0.62 + 0.12 * grain);
  } else {
    // Recursos: faint pigment stains around the deposits
    rgb = col * (0.9 + 0.25 * grain);
    alpha = smoothstep(0.02, 0.8, a) * 0.42;
  }
  float fogC = gessoAt(ll);
  float k = uK * land * (1.0 - smoothstep(0.2, 0.7, fogC));
  rgb *= mix(0.55, 1.0, daylightAt(ll));
  gl_FragColor = vec4(rgb * alpha * k, alpha * k);
}
`;

/** Trade ribbons: one instanced quad per segment (N per flow); arcs gently, drapes on the relief. */
export const RIBBON_VERT =
  WORLD_GLSL +
  /* glsl */ `
attribute vec4 iP;  // ax, az, bx, bz (scene km, b on the shortest wrap)
attribute vec4 iQ;  // segment index, segment count, width px, kind (0 terra, 1 rio, 2 mar, 3 tratado, 4 Rota da Coroa)
attribute vec2 iR;  // blocked, dim (0 = full, 1 = faded: a paused Rota da Coroa)
varying float vDim;
varying float vU;
varying float vV;
varying float vLen;
varying float vKind;
varying float vBlocked;
varying vec2 vLL;
vec2 pathAt(float s, vec2 a, vec2 b) {
  vec2 d = b - a;
  vec2 nrm = vec2(-d.y, d.x);
  return a + d * s + nrm * 0.08 * sin(3.14159 * s);
}
void main() {
  vec2 a = iP.xy;
  vec2 b = iP.zw;
  float N = iQ.y;
  float s = (iQ.x + position.x) / N;
  vec2 p = pathAt(s, a, b);
  vec2 tng = normalize(pathAt(min(1.0, s + 0.01), a, b) - pathAt(max(0.0, s - 0.01), a, b));
  vec2 side = vec2(-tng.y, tng.x);
  float gy = max(groundY(p), 0.0);
  vec3 w = vec3(p.x, gy, p.y);
  float kmpp = kmPerPixelAt(w);
  w.xz += side * position.y * iQ.z * 0.5 * kmpp;
  w.y = max(groundY(w.xz), 0.0) + 0.02 * uExaggeration + kmpp * 1.5;
  vU = s * length(b - a);
  vV = position.y;
  vLen = length(b - a);
  vKind = iQ.w;
  vBlocked = iR.x;
  vDim = iR.y;
  vLL = xzToLonLat(p);
  gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0);
}
`;

export const RIBBON_FRAG =
  WORLD_GLSL +
  /* glsl */ `
uniform float uK;
uniform float uDashFloor; // resting brightness between the drifting pulses (Teia raises it)
varying float vDim;
varying float vU;
varying float vV;
varying float vLen;
varying float vKind;
varying float vBlocked;
varying vec2 vLL;
void main() {
  float t = uAnimTime;
  float kmpp = max(uKmPerPixel, 1e-3);
  float edge = 1.0 - smoothstep(0.55, 1.0, abs(vV));
  float core = 1.0 - smoothstep(0.0, 0.45, abs(vV));
  vec3 c;
  float dash;
  if (vBlocked > 0.5) {
    c = vec3(0.85, 0.12, 0.08);
    dash = step(0.45, fract(vU / (kmpp * 14.0)));
  } else if (vKind > 3.5) {
    // M5 Rota da Coroa: royal lapis-lazuli band with a drifting gold thread at its heart
    float thread = 1.0 - smoothstep(0.1, 0.24, abs(vV));
    float f = fract(vU / (kmpp * 18.0) - t * 0.6);
    float spark = smoothstep(0.55, 0.95, f);
    c = mix(vec3(0.1, 0.2, 0.62), vec3(1.0, 0.82, 0.34), thread * (0.55 + 0.45 * spark));
    dash = 1.0;
  } else if (vKind > 2.5) {
    c = vec3(1.0, 0.78, 0.3);
    float f = fract(vU / (kmpp * 10.0) - t * 0.5);
    dash = 1.0 - smoothstep(0.18, 0.32, abs(f - 0.5));
  } else {
    c = vKind < 0.5 ? vec3(0.82, 0.6, 0.32) : vKind < 1.5 ? vec3(0.36, 0.62, 0.92) : vec3(0.88, 0.94, 1.0);
    float f = fract(vU / (kmpp * 22.0) - t * 0.7);
    dash = uDashFloor + (1.0 - uDashFloor) * smoothstep(0.6, 0.95, f);
  }
  float fog = 1.0 - smoothstep(0.3, 0.7, gessoAt(vLL));
  float a = edge * dash * uK * fog * 0.9 * (1.0 - 0.68 * vDim);
  vec3 rgb = srgb2lin(c) * (0.7 + 0.6 * core);
  if (a < 0.004) discard;
  gl_FragColor = vec4(rgb * a, a);
}
`;

/**
 * Atlas icons: screen-space point sprites over the deposits (UI, not structures). The sprite is
 * ICON_HALO × the icon so a soft ink shadow and a thin parchment ring frame the enamel disc: it
 * reads on pale desert and on dark forest alike. Size comes from uPx (zoom-driven, CPU side).
 */
const ICON_HALO = "1.34";
export const ICON_VERT =
  WORLD_GLSL +
  /* glsl */ `
attribute vec4 iI; // good id, state, fade, bob phase
uniform float uK;
uniform float uPx;
varying float vGood;
varying float vState;
varying float vA;
void main() {
  vec2 xz = position.xz;
  vec2 ll = xzToLonLat(xz);
  vec3 w = vec3(xz.x, max(groundY(xz), 0.0), xz.y);
  float kmpp = kmPerPixelAt(w);
  w.y += kmpp * (uPx * 0.62 + 4.0);
  vGood = iI.x;
  vState = iI.y;
  float fog = 1.0 - smoothstep(0.3, 0.6, gessoAt(ll));
  vA = uK * iI.z * fog;
  float bob = sin(uAnimTime * 1.4 + iI.w * 6.2832) * 0.06;
  gl_PointSize = vA < 0.01 ? 0.0 : uPx * ${ICON_HALO} * uPixelRatio * (0.82 + 0.18 * iI.z) * (1.0 + bob * 0.2);
  w.y += bob * kmpp * 8.0;
  gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0);
}
`;

export const ICON_FRAG = /* glsl */ `
uniform sampler2D tIcons;
varying float vGood;
varying float vState;
varying float vA;
void main() {
  if (vA < 0.01) discard;
  vec2 q = (gl_PointCoord - 0.5) * ${ICON_HALO};
  float r = length(q);
  vec2 pc = q + 0.5;
  vec4 c = vec4(0.0);
  if (pc.x > 0.0 && pc.x < 1.0 && pc.y > 0.0 && pc.y < 1.0) {
    float id = floor(vGood + 0.5);
    vec2 cell = vec2(mod(id, 8.0), floor(id / 8.0));
    vec2 uv = (cell + pc) / vec2(8.0, 4.0);
    uv.y = 1.0 - uv.y;
    c = texture2D(tIcons, uv);
    if (vState > 0.5 && vState < 1.5) { float l = dot(c.rgb, vec3(0.3, 0.59, 0.11)); c.rgb = vec3(l * 0.8); }
    c.rgb = pow(c.rgb, vec3(2.2));
  }
  // halo under the icon: soft ink shadow (lifts it off pale sand) + thin parchment ring (dark forest)
  float shadowA = (1.0 - smoothstep(0.36, 0.66, r)) * 0.5;
  float ringA = smoothstep(0.405, 0.43, r) * (1.0 - smoothstep(0.445, 0.48, r)) * 0.75;
  vec3 ink = vec3(0.035, 0.025, 0.018);
  vec3 parchment = vec3(1.0, 0.9, 0.68);
  vec4 under = vec4(ink * shadowA, shadowA);
  under = vec4(parchment * ringA, ringA) + (1.0 - ringA) * under;
  vec4 o = vec4(c.rgb * c.a, c.a) + (1.0 - c.a) * under;
  o *= vA;
  if (o.a < 0.01) discard;
  gl_FragColor = o;
}
`;
