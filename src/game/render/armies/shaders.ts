/**
 * render-armies shaders (docs/M2-SPEC.md §7.2). Seven programs, one draw call each:
 *   UNIT (near kit + far kit share it) · DECAL (draped ground marks) · ROUTE (ribbons) · FX (puffs)
 *   · DOME (battle bubble) · PIN (screen-space standards, strength plates, battle pins).
 * Fixed km size: every miniature vertex is placed in km around its anchor (×unitScale on the CPU);
 * only the screen-space map symbols (pins, plates, ribbon widths) are sized in CSS px.
 * Motion of the miniatures runs on uAnimTime (freezes on pause); the UI-ish marks a player uses while
 * paused (selection ring, ZOC disc, route preview, pins) run on uRealTime.
 */
import { LUME_GLSL, LUME_TAIL } from "../lume/glsl";
import { FLAG_GLSL } from "./flags";
import { FIG_RANK, PART } from "./geometry";

export const ARMY_GLSL = /* glsl */ `
vec2 armyCopy(vec2 xz) { xz.x += TK_W * floor((uCameraPos.x - xz.x) / TK_W + 0.5); return xz; }
vec3 armyC(float r, float g, float b) { return srgb2lin(vec3(r, g, b) / 255.0); }
const vec3 ARMY_FOG_SHADE = vec3(0.5, 0.48, 0.64);
float armyBit(float bits, float b) { return mod(floor(bits / b), 2.0); }
// Painted miniature lighting (the cities' studio key + the real sun).
vec3 armyLight(vec3 N, vec2 ll, out float day) {
  day = daylightAt(ll);
  vec3 sun = sunDirAt(ll);
  vec3 Ls = normalize(vec3(sun.x, max(sun.y, 0.08), sun.z));
  float lk = 0.5 + 0.5 * dot(N, normalize(uKeyLightDir));
  float hemi = 0.5 + 0.5 * N.y;
  float ls = max(dot(N, Ls), 0.0);
  float lam = 0.52 * lk + 0.3 * hemi + 0.42 * ls * day;
  lam = mix(lam, floor(lam * 4.0 + 0.5) / 4.0, 0.3);
  vec3 lightC = mix(armyC(82., 94., 168.), armyC(255., 242., 220.), day);
  vec3 amb = mix(armyC(40., 40., 84.), armyC(78., 84., 120.), day);
  return amb + lightC * lam;
}
vec3 armyPull(vec3 world, float px) {
  vec3 toCam = uCameraPos - world;
  float dist = length(toCam);
  return world + toCam / dist * min(dist * uPxAngle * px, dist * 0.2);
}
float armyHash(float n) { return fract(sin(n * 127.1) * 43758.5453); }
`;

const OFF = "gl_Position = vec4(0.0, 0.0, -2.0, 1.0); return;";

// ---------------------------------------------------------------------------------------------
// Miniatures
// ---------------------------------------------------------------------------------------------

export const UNIT_VERT = LUME_GLSL + ARMY_GLSL + /* glsl */ `
attribute float aPart;
attribute float aFig;
attribute vec3 aPivot;
attribute vec2 aUv;
attribute vec4 iA;   // x, z (scene km, unwrapped), heading (rad, 0 = north, clockwise), footprint km
attribute vec4 iB;   // polity colour (sRGB 0..1), bits (1 own, 2 selected, 4 colonists, 16 battle, 32 starving, 64 retreating, 128 embarked)
attribute vec4 iC;   // figures 3..7, style 0..5, seed, march 0..1
attribute vec4 iD;   // packed flag (flags.ts)
attribute vec4 iE;   // battle 0..1, rise 0..1 (appear / vanish), selectedAt (uRealTime s), clash side (−1/1, 0)
varying vec3 vN;
varying vec3 vLocal;
varying vec2 vUv;
varying vec2 vLL;
varying float vFold;
flat varying float vPart;
flat varying vec4 vInfo;    // style, seed (figure), bits, totemic
flat varying vec3 vCiv;
flat varying vec4 vFlag;
flat varying vec2 vSel;     // selectedAt, rise
const float FIG_RANK[7] = float[7](${FIG_RANK.map((r) => r.toFixed(1)).join(", ")});
void main() {
  float rise = iE.y;
  if (rise <= 0.002) { ${OFF} }
  float part = aPart;
  float fig = aFig;
  float bits = iB.w;
  bool colon = armyBit(bits, 4.0) > 0.5;
  float totem = iD.w;
  vec3 p = position;
  vec3 n = normal;
  float t = uAnimTime + iC.z * 17.0;
  if (fig > -0.5) {
    if (FIG_RANK[int(fig + 0.5)] >= iC.x - 0.5) { ${OFF} }
    if (colon && (part == ${PART.shield}.0 || part == ${PART.spear}.0 || part == ${PART.horn}.0)) {
      if (part != ${PART.shield}.0) { ${OFF} }
      // colonists carry a bundle on the back instead of a shield
      vec3 r = p - vec3(aPivot.x, 0.0, aPivot.y);
      p = vec3(aPivot.x + r.x * 0.9 + 0.058, 0.2 + (r.y - 0.175) * 0.8, aPivot.y + 0.055 + r.z * 0.4);
    }
  }
  // embarked (bit 128): the base is the boat (props.ts) — hide it, gather the figures on the deck
  bool boat = armyBit(bits, 128.0) > 0.5;
  if (boat && part < 1.5) { ${OFF} }
  float style = iC.y;
  if (part == ${PART.headgear}.0) {
    // culture headgear (SETTLEMENT_STYLES order: adobe, timber, stilts, stone, hide, reed)
    vec2 rel = p.xz - aPivot.xy;
    float hy = p.y - 0.335;
    float rs = 1.0, hs = 1.0, dy = 0.0;
    if (style < 0.5) { rs = 1.12; hs = 0.42; dy = -0.004; }          // headcloth
    else if (style < 1.5) { rs = 1.0; hs = 1.15; }                    // conical iron helmet
    else if (style < 2.5) { rs = 2.2; hs = 0.4; dy = 0.004; }         // wide straw hat
    else if (style < 3.5) { rs = 0.98; hs = 1.35; rel.x *= mix(1.0, 0.3, smoothstep(0.0, 0.05, hy)); } // crested helmet
    else if (style < 4.5) { rs = 1.28; hs = 0.8; dy = -0.016; }       // fur hood
    else { rs = 1.85; hs = 0.55; dy = 0.002; }                        // reed hat
    if (colon) { rs = max(rs, 1.6); hs = min(hs, 0.6); }
    p.xz = aPivot.xy + rel * rs;
    p.y = 0.335 + dy + hy * hs;
  }
  float march = iC.w;
  float battle = iE.x;
  float seed = aPivot.z;
  // routed / falling back: a hurried, ragged trot (faster gait, deeper bob, leaning into the run),
  // the figures straggle out of their ranks and the standard is carried dipped behind them
  float rout = armyBit(bits, 64.0);
  if (fig > -0.5) {
    float ph = t * mix(7.5, 13.0, rout) + seed * 40.0;
    float bob = abs(sin(ph)) * mix(0.022, 0.036, rout) * march;
    float sway = sin(ph) * mix(0.07, 0.11, rout) * march;
    float breathe = sin(t * 1.6 + seed * 20.0) * 0.012 * (1.0 - march) * (1.0 - battle);
    float lunge = battle * max(0.0, sin(t * 5.0 + seed * 31.0));
    vec3 r = p - vec3(aPivot.x, 0.0, aPivot.y);
    float cs = cos(sway), sn = sin(sway);
    r.xy = vec2(r.x * cs - r.y * sn, r.x * sn + r.y * cs);
    r.y *= 1.0 + breathe;
    // in battle: lean forward and thrust; routed: lean into the run
    r.z -= r.y * (0.25 * lunge + 0.2 * rout * march);
    if (part == ${PART.spear}.0) r.z -= lunge * 0.05 * smoothstep(0.1, 0.6, r.y);
    p = vec3(aPivot.x, 0.0, aPivot.y) + r;
    // straggling: each figure drifts out of rank (behind or to a side), swinging with the run
    p.xz += rout * vec2(sin(seed * 91.0) * 0.05, 0.02 + fract(seed * 13.7) * 0.1 + sin(ph * 0.5) * 0.012);
    p.y += bob;
    p.z -= battle * 0.06 * (0.5 + 0.5 * sin(t * 2.3 + seed * 11.0));
    n.xy = vec2(n.x * cs - n.y * sn, n.x * sn + n.y * cs);
  }
  if (boat) { p.x *= 0.62; p.z *= 0.8; p.y += 0.075 + sin(t * 1.1) * 0.015; }
  vFold = 0.0;
  if (part == ${PART.cloth}.0) {
    float u = aUv.x, v = aUv.y;
    if (totem > 0.5) {
      // totemic pennant: a long tapering streamer
      float top = 0.89;
      p.y = top - (1.0 - v) * 0.2 * (1.0 - u * 0.88);
      p.x = aPivot.x + 0.066 + u * 0.4;
    }
    float droop = colon ? 0.6 : 1.0;
    float w1 = sin(t * 6.2 - u * 7.0 + seed * 20.0);
    float w2 = sin(t * 3.7 - u * 4.0 + v * 2.0);
    float amp = u * (0.03 + 0.03 * uWind.z) * droop * (0.6 + 0.4 * march);
    p.z += (w1 * 0.75 + w2 * 0.35) * amp;
    p.y -= u * u * 0.03 * (1.0 - 0.5 * march);
    if (armyBit(bits, 64.0) > 0.5) p.y -= u * 0.12; // retreating: the standard dips
    vFold = cos(t * 6.2 - u * 7.0 + seed * 20.0) * u;
  }
  if (part == ${PART.finial}.0 && totem > 0.5) {
    // carved totem head
    vec3 r = p - vec3(aPivot.x + 0.058, 0.955, aPivot.y);
    p = vec3(aPivot.x + 0.058, 0.97, aPivot.y) + r * vec3(1.9, 1.5, 1.9);
  }
  if (rout > 0.5 && (part == ${PART.pole}.0 || part == ${PART.cloth}.0 || part == ${PART.finial}.0)) {
    // the standard dipped: the pole tips back ~60° from the bearer's hands and trails behind,
    // bouncing with the run
    float ph2 = t * 13.0 + seed * 40.0;
    vec3 hand = vec3(aPivot.x + 0.058 + sin(seed * 91.0) * 0.05, 0.17, aPivot.y + 0.02 + fract(seed * 13.7) * 0.1);
    float ang = 0.9 + 0.06 * sin(ph2) * march;
    float ca = cos(ang), sa = sin(ang);
    vec3 r = p - hand;
    p = hand + vec3(r.x, r.y * ca - r.z * sa, r.y * sa + r.z * ca);
    n = vec3(n.x, n.y * ca - n.z * sa, n.y * sa + n.z * ca);
  }
  // rise / vanish: the toy is set down on the board (squash and settle)
  float sq = rise;
  float h = iA.z;
  float ch = cos(h), sh = sin(h);
  vec2 wl = vec2(p.x * ch - p.z * sh, p.x * sh + p.z * ch);
  vec2 wn = vec2(n.x * ch - n.z * sh, n.x * sh + n.z * ch);
  float s = iA.w * (0.35 + 0.65 * sq);
  vec2 c = armyCopy(iA.xy);
  float gy = max(groundY(c), 0.0);
  float vmul = iA.w * clamp(uExaggeration / 9.0, 0.82, 1.3) * sq;
  vec3 world = vec3(c.x + wl.x * s, gy + p.y * vmul, c.y + wl.y * s);
  vec2 ll = xzToLonLat(c);
  if (gessoAt(ll) > 0.6) { ${OFF} }
  world = armyPull(world, 6.0);
  vN = normalize(vec3(wn.x, n.y, wn.y));
  vLocal = p;
  vUv = aUv;
  vLL = ll;
  vPart = part;
  vInfo = vec4(style, seed, bits, totem);
  vCiv = srgb2lin(iB.rgb);
  vFlag = iD;
  vSel = vec2(iE.z, rise);
  gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);
}
`;

export const UNIT_FRAG = LUME_GLSL + ARMY_GLSL + FLAG_GLSL + /* glsl */ `
varying vec3 vN;
varying vec3 vLocal;
varying vec2 vUv;
varying vec2 vLL;
varying float vFold;
flat varying float vPart;
flat varying vec4 vInfo;
flat varying vec3 vCiv;
flat varying vec4 vFlag;
flat varying vec2 vSel;
void main() {
  vec3 N = normalize(vN);
  if (!gl_FrontFacing) N = -N;
  float part = vPart;
  float style = vInfo.x;
  float seed = vInfo.y;
  float bits = vInfo.z;
  bool own = armyBit(bits, 1.0) > 0.5;
  bool sel = armyBit(bits, 2.0) > 0.5;
  vec3 gold = armyC(236., 186., 84.);
  vec3 ink = armyC(42., 32., 38.);
  vec3 col;
  float emit = 0.0;
  float metal = 0.0;
  // culture cloth (the robe's second colour) and skin
  vec3 cloth2 = style < 0.5 ? armyC(232., 222., 196.) : style < 1.5 ? armyC(120., 92., 64.) : style < 2.5 ? armyC(196., 170., 110.)
              : style < 3.5 ? armyC(176., 170., 160.) : style < 4.5 ? armyC(146., 104., 70.) : armyC(206., 186., 128.);
  vec3 skin = mix(armyC(236., 190., 150.), armyC(130., 84., 56.), fract(seed * 7.3 + style * 0.21));
  if (part < 0.5) {
    // base top: painted turf, a band in the realm's colour at the rim, a gold filet for the player
    float r = vUv.x;
    float ang = vUv.y;
    vec3 turf = mix(armyC(98., 128., 64.), armyC(132., 150., 78.), 0.5 + 0.5 * sin(ang * 40.0 + r * 9.0) * sin(ang * 23.0 - r * 5.0));
    col = turf;
    col = mix(col, vCiv, smoothstep(0.80, 0.84, r));
    if (own) col = mix(col, gold, smoothstep(0.76, 0.785, r) * (1.0 - smoothstep(0.80, 0.825, r)));
    col = mix(col, ink, smoothstep(0.965, 1.0, r) * 0.7);
  } else if (part < 1.5) {
    col = mix(armyC(70., 48., 36.), vCiv * 0.7, 0.45);
    if (own) col = mix(col, gold, smoothstep(0.02, 0.0, abs(vLocal.y - 0.01)) * 0.9);
    metal = own ? 0.3 : 0.0;
  } else if (part < 2.5) {
    // robe: the realm's colour or the culture's cloth, a dark hem, a belt
    float alt = step(0.5, fract(seed * 3.1));
    col = mix(vCiv, cloth2, alt * 0.75);
    col *= mix(0.72, 1.0, smoothstep(0.045, 0.09, vLocal.y));
    col = mix(col, armyC(70., 46., 30.), smoothstep(0.012, 0.0, abs(vLocal.y - 0.2)));
  } else if (part < 3.5) {
    col = skin;
  } else if (part < 4.5) {
    col = style < 0.5 ? armyC(240., 234., 220.) : style < 1.5 ? armyC(132., 136., 140.) : style < 2.5 ? armyC(214., 184., 110.)
        : style < 3.5 ? armyC(206., 154., 70.) : style < 4.5 ? armyC(120., 86., 58.) : armyC(220., 196., 120.);
    if (style > 2.5 && style < 3.5) col = mix(col, vCiv, smoothstep(0.38, 0.4, vLocal.y)); // crest in the realm's colour
    metal = (style > 0.5 && style < 1.5) || (style > 2.5 && style < 3.5) ? 0.7 : 0.0;
  } else if (part < 5.5) {
    // shield: realm colour, a boss in the flag's second tincture, a bronze rim
    vec2 q = vUv - 0.5;
    float r = length(q) * 2.0;
    float t1 = mod(floor(vFlag.y / 16.0), 16.0);
    col = vCiv;
    col = mix(col, tinct(t1), 1.0 - smoothstep(0.26, 0.32, r));
    col = mix(col, armyC(196., 140., 70.), smoothstep(0.8, 0.86, r));
    metal = smoothstep(0.8, 0.86, r) * 0.8;
    if (armyBit(bits, 4.0) > 0.5) col = armyC(186., 150., 104.); // colonists' bundle
  } else if (part < 6.5) {
    col = vLocal.y > 0.52 ? armyC(214., 170., 96.) : armyC(110., 76., 46.);
    metal = vLocal.y > 0.52 ? 0.9 : 0.0;
  } else if (part < 7.5) {
    col = vInfo.w > 0.5 ? armyC(126., 86., 52.) : armyC(84., 58., 40.);
    if (vInfo.w > 0.5) col = mix(col, vCiv, step(0.5, fract(vLocal.y * 12.0)) * 0.6);
  } else if (part < 8.5) {
    float m;
    float aa = max(fwidth(vUv.x), 0.004) * 1.5;
    col = flagPaint(vUv, vFlag, aa, m);
    metal = m * 0.6;
    // hem in ink, folds shading
    float e = min(min(vUv.x, 1.0 - vUv.x), min(vUv.y, 1.0 - vUv.y));
    col = mix(ink, col, smoothstep(0.0, 0.07, e) * 0.6 + 0.4);
    col *= 0.86 + 0.2 * vFold;
  } else if (part < 9.5) {
    col = vInfo.w > 0.5 ? mix(armyC(150., 104., 62.), vCiv, 0.35) : gold;
    metal = vInfo.w > 0.5 ? 0.0 : 1.0;
  } else {
    col = armyC(232., 214., 170.);
    metal = 0.4;
  }
  // routed: road dust powders the figures and the dipped standard
  if (armyBit(bits, 64.0) > 0.5 && part > 1.5) col = mix(col, armyC(176., 158., 128.), 0.22);
  // M3 supply: a starving host's standard and robes go grey and threadbare (hunger reads at a glance)
  if (armyBit(bits, 32.0) > 0.5 && part > 1.5) {
    float gl = dot(col, vec3(0.299, 0.587, 0.114));
    float k = (part > 7.5 && part < 8.5) ? 0.72 : 0.38;
    col = mix(col, vec3(gl) * vec3(0.92, 0.9, 0.88), k) * (0.82 + 0.06 * sin(uAnimTime * 1.3 + seed * 9.0));
  }
  float day;
  vec3 L = armyLight(N, vLL, day);
  // painted sheen on metal (gold leaf glints with the device tilt like the HUD)
  float spec = pow(max(0.0, dot(reflect(-normalize(uKeyLightDir), N), normalize(vec3(uGyro.x * 0.3, 1.0, -0.4 + uGyro.y * 0.3)))), 12.0);
  vec3 c = col * L + col * metal * spec * 0.9 * (0.4 + 0.6 * day);
  // night: the standard's finial is a lantern, the camp glows warm
  float night = 1.0 - day;
  if (part > 8.5 && part < 9.5 && vInfo.w < 0.5) c += armyC(255., 176., 90.) * night * 3.2;
  // selected: a gold rim light that breathes (and flashes on select)
  if (sel) {
    float fres = pow(1.0 - abs(N.y), 2.0);
    float flash = exp(-max(0.0, uRealTime - vSel.x) * 3.0);
    // (kept subtle: a steady wash turned the painted figures into a gold blob under bloom)
    c += gold * fres * (0.07 + 0.04 * sin(uRealTime * 3.0) + 0.9 * flash);
  }
  c *= mix(vec3(1.0), ARMY_FOG_SHADE, gessoAt(vLL));
  gl_FragColor = vec4(c, 1.0);
  ${LUME_TAIL}
}
`;

// ---------------------------------------------------------------------------------------------
// Draped ground marks: contact shadows, selection ring, ZOC disc, footprint trails, battle ground,
// destination mark
// ---------------------------------------------------------------------------------------------

export const DECAL = { shadow: 0, ring: 1, zoc: 2, trail: 3, battle: 4, dest: 5, siege: 6, tremor: 7 } as const;

export const DECAL_VERT = LUME_GLSL + ARMY_GLSL + /* glsl */ `
attribute vec4 iA;   // x, z, radius km (trail: half-length), rotation (rad)
attribute vec4 iB;   // type, t0 (s), p1, minimum radius px
attribute vec4 iC;   // colour (sRGB 0..1), alpha
varying vec2 vQ;
varying vec2 vLL;
varying float vKmpp;
flat varying vec4 vB;
flat varying vec4 vC;
flat varying float vR;
void main() {
  if (iC.w <= 0.001) { ${OFF} }
  vec2 c = armyCopy(iA.xy);
  float gy0 = max(groundY(c), 0.0);
  float kmpp = kmPerPixelAt(vec3(c.x, gy0, c.y));
  float r = max(iA.z, iB.w * kmpp);
  vec2 q = position.xz;
  vec2 l = q * r;
  if (iB.x > 2.5 && iB.x < 3.5) l = vec2(q.x * r * iB.z, q.y * r);
  float cr = cos(iA.w), sr = sin(iA.w);
  vec2 xz = c + vec2(l.x * cr - l.y * sr, l.x * sr + l.y * cr);
  vec2 ll = xzToLonLat(xz);
  vec3 world = vec3(xz.x, max(groundY(xz), 0.0) + 0.01 * uExaggeration, xz.y);
  world = armyPull(world, iB.x < 0.5 || iB.x == 2.0 || iB.x == 4.0 || iB.x > 5.5 ? 3.0 : 7.0);
  vQ = q;
  vLL = ll;
  vKmpp = kmpp;
  vB = iB;
  vC = iC;
  vR = r;
  gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);
}
`;

export const DECAL_FRAG = LUME_GLSL + ARMY_GLSL + /* glsl */ `
varying vec2 vQ;
varying vec2 vLL;
varying float vKmpp;
flat varying vec4 vB;
flat varying vec4 vC;
flat varying float vR;
void main() {
  float type = vB.x;
  float r = length(vQ);
  float aa = max(fwidth(r), 1e-4) * 1.3;
  vec3 civ = srgb2lin(vC.rgb);
  vec3 gold = armyC(255., 206., 110.);
  vec3 ink = armyC(40., 30., 40.);
  float day = daylightAt(vLL);
  float lightK = mix(0.45, 1.0, day);
  vec3 rgb = vec3(0.0);
  float a = 0.0;
  vec3 add = vec3(0.0);
  float ang = atan(vQ.y, vQ.x);
  if (type < 0.5) {
    // soft contact shadow, offset away from the key light
    a = 0.42 * (1.0 - smoothstep(0.25, 1.0, r));
    rgb = vec3(0.03, 0.025, 0.05);
  } else if (type < 1.5) {
    // selection: a gold ring with four ticks turning slowly, a pulse on select
    float since = uRealTime - vB.y;
    float ring = 1.0 - smoothstep(0.0, 0.06 + aa, abs(r - 0.86));
    float ticks = (1.0 - smoothstep(0.0, 0.05 + aa, abs(r - 0.97))) * step(0.82, abs(sin(ang * 2.0 + uRealTime * 0.6)));
    float pr = 0.6 + since * 1.4;
    float pulse = (1.0 - smoothstep(0.0, 0.08 + aa, abs(r - pr))) * exp(-since * 2.2) * step(r, 1.0);
    float inner = (1.0 - smoothstep(0.2, 0.86, r)) * 0.05 * step(r, 0.86);
    float m = max(max(ring, ticks), pulse);
    a = m * 0.95 + inner;
    rgb = mix(gold * 0.6, gold, ring) * (0.85 + 0.15 * sin(uRealTime * 3.0));
    add = gold * (ring * 0.25 + pulse * 1.2) * lightK;
  } else if (type < 2.5) {
    // zone of control: a translucent wash in the realm's colour, an inked dashed rim, faint hatching
    float since = uRealTime - vB.y;
    float grow = 1.0 - exp(-since * 5.0);
    float rr = r / max(0.05, grow);
    if (rr > 1.0) discard;
    float dash = step(0.45, fract(ang * 18.0 / 6.2832 + uRealTime * 0.04));
    float rim = (1.0 - smoothstep(0.0, 0.018 + aa, abs(rr - 0.985))) * (0.55 + 0.45 * dash);
    float hatch = step(0.86, fract((vQ.x + vQ.y) * vR / max(vKmpp * 10.0, 1e-3))) * smoothstep(0.6, 0.95, rr);
    float band = smoothstep(0.78, 0.97, rr);
    // a faint shade inside (reads as "held ground" without repainting the map), the realm's colour
    // gathering toward the inked rim
    float shade = 0.09;
    a = max(rim * 0.8, shade + band * 0.14 + hatch * 0.12);
    rgb = mix(mix(ink * 0.6, civ * 0.55, band), ink * 0.8, rim);
    rgb = mix(rgb, civ * 0.7, hatch);
    add = civ * rim * 0.08;
  } else if (type < 3.5) {
    // footprints behind a marching host: rows of little prints, fading toward the back
    vec2 q = vQ;                         // x across (−1..1), y from the unit (−1) to the tail (1)
    float along = (q.y + 1.0) * 0.5;
    float rows = 22.0;
    float k = floor(along * rows);
    float fy = fract(along * rows) - 0.5;
    float lane = floor((q.x + 1.0) * 2.5);
    float fx = fract((q.x + 1.0) * 2.5) - 0.5;
    float stagger = mod(k + lane, 2.0);
    float print = 1.0 - smoothstep(0.18, 0.3, length(vec2(fx * 1.6, fy * 1.1 - stagger * 0.15)));
    float fade = (1.0 - along) * smoothstep(1.0, 0.6, abs(q.x)) * smoothstep(0.0, 0.08, along);
    a = print * fade * 0.42 * vC.w;
    rgb = armyC(62., 44., 30.);
    gl_FragColor = vec4(rgb * a * lightK, a);
    if (gl_FragColor.a < 0.003) discard;
    return;
  } else if (type < 4.5) {
    // trampled battle ground: dark churned earth, a ring of scorch, glowing embers at night
    float n = 0.5 + 0.5 * sin(vQ.x * 13.0 + sin(vQ.y * 9.0)) * sin(vQ.y * 11.0 + vB.z);
    float body = (1.0 - smoothstep(0.55, 1.0, r)) * (0.55 + 0.45 * n);
    float since = uAnimTime - vB.z;
    float wave = (1.0 - smoothstep(0.0, 0.1, abs(r - clamp(since * 0.9, 0.0, 1.2)))) * exp(-since * 1.5);
    a = body * 0.5;
    rgb = mix(armyC(70., 50., 32.), armyC(36., 26., 22.), n);
    // embers: sparse flickering coals across the field (night only)
    float coal = pow(max(0.0, sin(vQ.x * 31.0 + 1.7) * sin(vQ.y * 27.0 + 0.4)), 18.0) * (0.6 + 0.4 * sin(uAnimTime * 7.0 + vQ.x * 40.0));
    add = armyC(255., 150., 70.) * (wave * 1.0 + coal * (1.0 - smoothstep(0.3, 0.8, r)) * (1.0 - day) * 2.0);
  } else if (type > 5.5 && type < 6.5) {
    // siege camp (ring at r = 0.8): trampled earth, a dug trench inside it, campfires between the tents
    // that blaze at night (bloom); p1 = tents, p3 (minimum px) unused
    float n = 0.5 + 0.5 * sin(vQ.x * 17.0 + sin(vQ.y * 11.0)) * sin(vQ.y * 15.0 + 1.3);
    float band = (1.0 - smoothstep(0.1, 0.2, abs(r - 0.8))) * (0.55 + 0.45 * n);
    float trench = 1.0 - smoothstep(0.0, 0.012 + aa, abs(r - 0.64));
    float stakes = trench * step(0.5, fract(ang * 60.0 / 6.2832));
    a = max(band * 0.42, trench * 0.6);
    rgb = mix(armyC(96., 72., 46.), armyC(58., 42., 30.), n);
    rgb = mix(rgb, armyC(34., 24., 20.), trench);
    rgb = mix(rgb, armyC(120., 86., 52.), stakes);
    float N = max(vB.z, 1.0);
    float sec = ang / 6.2832 * N;
    float fi = floor(sec);
    float fa = (fi + 0.5) / N * 6.2832;
    vec2 fc = vec2(cos(fa), sin(fa)) * (0.8 + 0.06 * sin(fi * 3.7));
    float d = length(vQ - fc) * vR / max(vKmpp, 1e-5); // px from the fire
    float dk = length(vQ - fc) * vR;                  // km from the fire
    float fl = 0.75 + 0.25 * sin(uAnimTime * 11.0 + fi * 7.1) * sin(uAnimTime * 7.3 + fi * 2.3);
    float coal = 1.0 - smoothstep(0.0, max(0.12, vKmpp * 1.5), dk);
    float halo = exp(-dk * dk / 0.25) + exp(-d * d / 30.0) * 0.6;
    float night = 1.0 - day;
    rgb = mix(rgb, armyC(40., 30., 26.), coal * 0.8);
    a = max(a, coal * 0.8);
    add = armyC(255., 150., 60.) * (coal * (0.5 + 2.2 * night) + halo * night * 0.8) * fl;
  } else if (type > 6.5) {
    // Tremor: cracks racing out from the centre, ripples of dust rolling over the ground, the cracks
    // glowing hot while fresh; p1 = start (uAnimTime)
    float since = uAnimTime - vB.y;
    float reach = clamp(since * 0.55, 0.0, 1.0);
    float life = 1.0 - smoothstep(4.0, 9.0, since);
    float K = 9.0;
    float w = ang / 6.2832 * K + 0.12 * sin(r * 23.0 + floor(ang / 6.2832 * K) * 3.0) + 0.06 * sin(r * 57.0);
    float fw = abs(fract(w) - 0.5) * 2.0;
    float crackW = (0.05 + aa * 4.0) * (1.0 - r * 0.7);
    float crack = (1.0 - smoothstep(0.0, crackW, 1.0 - fw)) * step(r, reach) * step(0.05, r);
    // a branch on every other crack
    float wb = ang / 6.2832 * K * 2.0 + 0.3 * sin(r * 31.0);
    float branch = (1.0 - smoothstep(0.0, crackW * 0.7, 1.0 - abs(fract(wb) - 0.5) * 2.0)) * step(0.35, r) * step(r, reach * 0.8);
    float c2 = max(crack, branch * 0.8);
    float ripple = 0.0;
    for (int i = 0; i < 3; i++) {
      float rr = fract(since * 0.45 - float(i) / 3.0);
      ripple += (1.0 - smoothstep(0.0, 0.06 + aa, abs(r - rr))) * (1.0 - rr);
    }
    ripple *= step(since, 7.0);
    float body = 1.0 - smoothstep(0.7, 1.0, r);
    a = (max(c2 * 0.95, ripple * 0.35) + body * 0.08) * life;
    rgb = mix(armyC(178., 150., 112.), armyC(30., 20., 18.), c2);
    float hot = exp(-max(0.0, since - r * 1.8) * 0.6);
    add = armyC(255., 120., 40.) * c2 * hot * (1.2 + 1.8 * (1.0 - day)) * life + armyC(220., 190., 140.) * ripple * 0.12 * life;
  } else {
    // destination of the route preview: a gold compass mark that rotates
    float since = uRealTime - vB.y;
    float circ = 1.0 - smoothstep(0.0, 0.07 + aa, abs(r - 0.7));
    float cross = (1.0 - smoothstep(0.0, 0.05 + aa, min(abs(vQ.x), abs(vQ.y)))) * step(r, 0.55) * step(0.18, r);
    float dash = (1.0 - smoothstep(0.0, 0.05 + aa, abs(r - 0.95))) * step(0.5, fract(ang * 8.0 / 6.2832 - uRealTime * 0.3));
    float drop = 1.0 - smoothstep(0.0, 0.25, since);
    a = max(max(circ, cross), dash * 0.8) * (1.0 - drop * 0.6);
    rgb = mix(ink, gold, max(circ, dash));
    add = gold * max(circ, dash) * 0.7;
  }
  a *= vC.w;
  a *= 1.0 - gessoAt(vLL);
  gl_FragColor = vec4((rgb * lightK) * a + add * vC.w * (1.0 - gessoAt(vLL)), a);
  if (gl_FragColor.a < 0.002 && max(add.r, add.g) < 0.002) discard;
  ${LUME_TAIL}
}
`;

// ---------------------------------------------------------------------------------------------
// Routes: committed dashed ink ribbons with gold arrowheads; the preview's quill stroke with
// coloured segments, day ticks and a nib that draws it
// ---------------------------------------------------------------------------------------------

export const MAX_ROUTES = 24;
export const ROUTE_KIND = { march: 0, attrition: 1, embark: 2, sea: 3, ford: 4, enemyZoc: 5 } as const;

export const ROUTE_VERT = LUME_GLSL + ARMY_GLSL + /* glsl */ `
attribute float aSide;
attribute float aAlong;
attribute vec2 aDir;
attribute float aKind;
attribute float aRoute;
attribute float aRef;
uniform vec4 uRouteInfo[${MAX_ROUTES}];   // type (0 own, 1 own selected, 2 preview, 3 rout/retreat), startAt (uRealTime; type 3: selected), totalKm, etaDays (types 0/1/3: alpha)
uniform vec4 uRouteHead[${MAX_ROUTES}];   // head km (traveled part hidden), colour rgb (sRGB 0..1)
varying float vAlong;
varying float vSide;
varying float vKmpp;
varying vec2 vLL;
flat varying float vKind;
flat varying float vRoute;
flat varying float vHalfPx;
void main() {
  int ri = int(aRoute + 0.5);
  vec4 info = uRouteInfo[ri];
  float shift = TK_W * floor((uCameraPos.x - aRef) / TK_W + 0.5);
  vec2 c = position.xz + vec2(shift, 0.0);
  float gy = max(groundY(c), 0.0);
  float kmpp = kmPerPixelAt(vec3(c.x, gy, c.y));
  float px = info.x < 0.5 ? 4.0 : info.x < 1.5 ? 6.0 : info.x < 2.5 ? 8.0 : (info.y > 0.5 ? 8.0 : 7.0);
  // preview: the short special legs (embark, sea, ford) run a little wider so they read at a glance
  if (info.x > 1.5 && info.x < 2.5 && aKind > 1.5 && aKind < 4.5) px *= 1.3;
  float halfKm = max(px * 0.5 * kmpp, 0.25);
  vec2 nrm = vec2(-aDir.y, aDir.x);
  vec2 xz = c + nrm * aSide * halfKm;
  vec3 world = vec3(xz.x, max(groundY(xz), 0.0) + 0.015 * uExaggeration, xz.y);
  // pulled toward the eye (a pure depth bias): up close the forest canopy may cover the ink a little,
  // from the regional zoom out the trail draws over the canopy so it never vanishes in a forest
  world = armyPull(world, mix(10.0, 30.0, smoothstep(0.04, 0.12, kmpp)));
  vAlong = aAlong;
  vSide = aSide;
  vKmpp = kmpp;
  vLL = xzToLonLat(xz);
  vKind = aKind;
  vRoute = aRoute;
  vHalfPx = halfKm / kmpp;
  gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);
}
`;

export const ROUTE_FRAG = LUME_GLSL + ARMY_GLSL + /* glsl */ `
uniform vec4 uRouteInfo[${MAX_ROUTES}];
uniform vec4 uRouteHead[${MAX_ROUTES}];
varying float vAlong;
varying float vSide;
varying float vKmpp;
varying vec2 vLL;
flat varying float vKind;
flat varying float vRoute;
flat varying float vHalfPx;
void main() {
  int ri = int(vRoute + 0.5);
  vec4 info = uRouteInfo[ri];
  vec4 head = uRouteHead[ri];
  float type = info.x;
  float total = max(info.z, 1e-3);
  float alongPx = vAlong / max(vKmpp, 1e-5);
  float acrossPx = vSide * vHalfPx;
  float edge = 1.0 - smoothstep(vHalfPx - 1.2, vHalfPx, abs(acrossPx));
  vec3 civ = srgb2lin(head.yzw);
  vec3 gold = armyC(255., 204., 102.);
  vec3 ink = armyC(36., 26., 34.);
  float day = daylightAt(vLL);
  float lightK = mix(0.6, 1.0, day);
  vec3 rgb;
  float a;
  vec3 add = vec3(0.0);
  if (type > 2.5) {
    // rout / retreat home: a broken trail of ash dots in the realm's colour, pale chevrons hurrying
    // toward the refuge (they flow fast: the host is running), a small inked ring at the refuge
    float ahead = smoothstep(head.x - 0.5 * vKmpp * 8.0, head.x + vKmpp * 8.0, vAlong);
    float pitch = 12.0;
    float du = (fract(alongPx / pitch - uRealTime * 1.1) - 0.5) * pitch;
    float dotD = length(vec2(du, acrossPx)) - vHalfPx * 0.8;
    float dotM = 1.0 - smoothstep(-0.7, 0.7, dotD);
    vec3 ash = armyC(226., 216., 200.);
    vec3 dim = mix(civ, ash, 0.3);
    // each dot: the realm's colour (dusted) inside an ink ring, so it reads on snow, sand and forest
    rgb = mix(ink, dim, smoothstep(-0.2, -1.6, dotD));
    a = dotM;
    // an ink thread ties the dots together
    float thread = 1.0 - smoothstep(0.6, 1.4, abs(acrossPx));
    a = max(a, thread * 0.55);
    // chevrons every ~54 px, pale ash with an ink edge
    float u = fract(alongPx / 54.0 - uRealTime * 0.6) * 54.0 - 27.0;
    float awid = vHalfPx + 3.0;
    float chev = abs(u + abs(acrossPx) * 0.95);
    float arrowMask = (1.0 - smoothstep(0.9, 2.0, chev)) * step(abs(acrossPx), awid);
    float arrowEdge = (1.0 - smoothstep(2.0, 3.0, chev)) * step(abs(acrossPx), awid + 0.8);
    rgb = mix(rgb, ink, arrowEdge * (1.0 - arrowMask));
    rgb = mix(rgb, ash, arrowMask);
    a = max(a, max(arrowMask, arrowEdge * 0.85));
    add = ash * arrowMask * 0.25;
    // the refuge: a pale stud with an ink rim closes the trail
    float toEnd = (total - vAlong) / max(vKmpp, 1e-5);
    float studD = length(vec2(toEnd - vHalfPx, acrossPx)) - vHalfPx * 0.92;
    float studM = 1.0 - smoothstep(-0.6, 0.6, studD);
    rgb = mix(rgb, mix(ink, ash, smoothstep(0.0, -1.4, studD)), studM);
    a = max(a * smoothstep(vHalfPx * 2.0, vHalfPx * 3.0, toEnd), studM);
    a *= ahead * info.w * (info.y > 0.5 ? 1.0 : 0.92);
  } else if (type < 1.5) {
    // committed: from the unit onward (the traveled part fades away behind it)
    float ahead = smoothstep(head.x - 0.5 * vKmpp * 8.0, head.x + vKmpp * 8.0, vAlong);
    float dash = step(fract(alongPx / 17.0 - uRealTime * 0.35), 0.64);
    float core = 1.0 - smoothstep(vHalfPx * 0.5 - 0.6, vHalfPx * 0.5 + 0.6, abs(acrossPx));
    rgb = mix(ink, mix(civ, civ * 1.25, 0.3), core);
    a = edge * mix(0.35, 1.0, dash) * (type > 0.5 ? 0.95 : 0.7);
    // gold arrowheads every ~90 px, pointing to the destination (a chevron: tip forward)
    float u = fract(alongPx / 90.0) * 90.0 - 45.0;
    float awid = vHalfPx + 3.5;
    float arrowMask = (1.0 - smoothstep(1.0, 2.2, abs(u + abs(acrossPx) * 0.9))) * step(abs(acrossPx), awid);
    rgb = mix(rgb, gold, arrowMask);
    a = max(a, arrowMask);
    add = gold * arrowMask * 0.5;
    // the end: a small inked ring at the destination
    float toEnd = (total - vAlong) / max(vKmpp, 1e-5);
    a *= smoothstep(0.0, 2.0, toEnd);
    a *= ahead * info.w;
  } else {
    // preview: a quill stroke that draws itself in ~0.45 s, then shimmers toward the target
    float since = uRealTime - info.y;
    float reveal = clamp(since / 0.45, 0.0, 1.0);
    reveal = 1.0 - pow(1.0 - reveal, 3.0);
    float headKm = reveal * total;
    if (vAlong > headKm + vKmpp) discard;
    float k = vKind;
    vec3 segC = k < 0.5 ? gold : k < 1.5 ? armyC(214., 58., 40.) : k < 3.5 ? armyC(56., 104., 210.) : k < 4.5 ? armyC(240., 160., 46.) : armyC(214., 58., 40.);
    float core = 1.0 - smoothstep(vHalfPx * 0.55 - 0.7, vHalfPx * 0.55 + 0.7, abs(acrossPx));
    rgb = mix(ink, segC, core);
    // sea legs: a dotted lapis wave; enemy ZOC: vermilion hatch
    if (k > 2.5 && k < 3.5) rgb = mix(rgb, armyC(220., 236., 255.), core * step(0.75, fract(alongPx / 9.0)) * 0.6);
    if (k > 4.5) rgb = mix(rgb, ink, core * step(0.55, fract((alongPx + acrossPx * 1.2) / 7.0)));
    a = edge;
    // day ticks (ETA): every day, or every 5 / 10 when they would crowd
    float eta = max(info.w, 1e-3);
    float dayPx = (total / eta) / max(vKmpp, 1e-5);
    float every = dayPx >= 12.0 ? 1.0 : dayPx * 5.0 >= 12.0 ? 5.0 : 10.0;
    float dayAt = vAlong / total * eta;
    float tp = (fract(dayAt / every + 0.5) - 0.5) * every * dayPx;
    float big = 1.0 - step(0.5, mod(floor(dayAt / every + 0.5), 5.0));
    float tick = (1.0 - smoothstep(0.6, 1.4, abs(tp))) * step(abs(acrossPx), vHalfPx + 2.0 + big * 2.0) * step(1.0, dayAt);
    rgb = mix(rgb, ink, tick);
    a = max(a, tick);
    // shimmer flowing toward the destination
    float flow = pow(max(0.0, sin(alongPx / 22.0 - uRealTime * 5.0)), 16.0) * core;
    add = segC * (flow * 0.9 + core * 0.15);
    // the nib: a bright gold point at the drawing head
    float nib = exp(-pow((vAlong - headKm) / max(vKmpp * 6.0, 1e-4), 2.0)) * (1.0 - reveal * 0.85);
    add += gold * nib * 2.5;
    float toEnd = (total - vAlong) / max(vKmpp, 1e-5);
    a *= smoothstep(-1.0, 1.5, toEnd) * smoothstep(-1.0, 1.5, alongPx);
  }
  float fog = 1.0 - gessoAt(vLL);
  a *= fog;
  gl_FragColor = vec4(rgb * lightK * a + add * a, a);
  if (gl_FragColor.a < 0.003) discard;
  ${LUME_TAIL}
}
`;

// ---------------------------------------------------------------------------------------------
// FX puffs: march dust, battle dust and sparks, smoke when a side breaks, a gold ring when a host
// is raised
// ---------------------------------------------------------------------------------------------

export const FX = { dust: 0, spark: 1, smoke: 2, ring: 3, battleDust: 4, routDust: 5, foam: 6, stormCloud: 7, rain: 8, lightning: 9 } as const;

export const FX_VERT = LUME_GLSL + ARMY_GLSL + /* glsl */ `
attribute vec4 iA;   // x, z, lift (km), birth (uAnimTime s)
attribute vec4 iB;   // vx, vz, vy (km/s), life (s)
attribute vec4 iC;   // size0 km, size1 km, type, seed
varying vec2 vQ;
varying vec2 vLL;
flat varying float vType;
varying float vAlpha;
varying float vLife;
flat varying float vSeed;
void main() {
  float age = uAnimTime - iA.w;
  float life = age / max(iB.w, 1e-3);
  if (age < 0.0 || life >= 1.0) { ${OFF} }
  float type = iC.z;
  vec2 xz = armyCopy(iA.xy) + iB.xy * age;
  vec2 ll = xzToLonLat(xz);
  float g = gessoAt(ll);
  if (g > 0.6) { ${OFF} }
  float drag = type > 0.5 && type < 1.5 ? age - 0.6 * age * age : age;
  float y = max(groundY(xz), 0.0) + (iA.z + iB.z * drag) * uExaggeration;
  float size = mix(iC.x, iC.y, sqrt(life));
  float a;
  // routed: a thick, pale plume of road dust that reads from the regional zoom (floored in px on the CPU)
  if (type > 5.5) {
    // storm / sea: foam on the water, storm cloud puffs, rain streaks, lightning bolts
    if (type < 6.5) a = smoothstep(0.0, 0.15, life) * (1.0 - life) * 0.55;
    else if (type < 7.5) a = smoothstep(0.0, 0.2, life) * (1.0 - smoothstep(0.7, 1.0, life)) * 0.85;
    else if (type < 8.5) a = (1.0 - life) * 0.5;
    else a = step(0.5, fract(sin(floor(age * 30.0) * 12.9 + iC.w * 7.0) * 437.5)) * (1.0 - life) + (1.0 - life) * 0.3;
  }
  else if (type < 0.5 || type > 3.5) a = smoothstep(0.0, 0.12, life) * pow(1.0 - life, 1.3) * (type > 4.5 ? 0.72 : type > 3.5 ? 0.38 : 0.6);
  else if (type < 1.5) a = (1.0 - life) * (0.7 + 0.3 * sin(uAnimTime * 40.0 + iC.w * 50.0));
  else if (type < 2.5) a = smoothstep(0.0, 0.1, life) * (1.0 - life) * 0.6;
  else a = (1.0 - life);
  a *= 1.0 - g;
  vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
  vec3 up = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
  bool flatQ = (type > 2.5 && type < 3.5) || (type > 5.5 && type < 6.5);
  if (flatQ) { right = vec3(1.0, 0.0, 0.0); up = vec3(0.0, 0.0, 1.0); y += 0.02 * uExaggeration; }
  else if (type < 7.5 || type > 8.5) y += size * 0.7;
  vec2 sq = position.xy;
  if (type > 7.5 && type < 8.5) { sq.x *= 0.05; sq.y *= 1.0; up = vec3(0.0, 1.0, 0.0); }      // rain: a thin vertical streak
  if (type > 8.5) { sq.x *= 0.35; sq.y = (sq.y + 1.0) * 0.5 * 2.0; up = vec3(0.0, 1.0, 0.0); y = max(groundY(xz), 0.0); } // bolt: ground to cloud
  vec3 world = vec3(xz.x, y, xz.y) + (right * sq.x + up * sq.y) * size;
  world = armyPull(world, 6.0);
  vQ = position.xy;
  vLL = ll;
  vType = type;
  vAlpha = a;
  vLife = life;
  vSeed = iC.w;
  gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);
}
`;

export const FX_FRAG = LUME_GLSL + ARMY_GLSL + /* glsl */ `
varying vec2 vQ;
varying vec2 vLL;
flat varying float vType;
varying float vAlpha;
varying float vLife;
flat varying float vSeed;
void main() {
  float r = length(vQ);
  if (r > 1.0) discard;
  float day = daylightAt(vLL);
  float lightK = mix(0.35, 1.0, day);
  vec4 o;
  if (vType > 5.5) {
    float day2 = daylightAt(vLL);
    if (vType < 6.5) {
      float m = pow(1.0 - smoothstep(0.0, 1.0, r), 1.4);
      float a = m * vAlpha;
      o = vec4(armyC(236., 244., 250.) * mix(0.4, 1.0, day2) * a, a);
    } else if (vType < 7.5) {
      // a dark painted storm cloud: slate body, a cold pale rim lit from above, flicker from within
      float m = pow(1.0 - smoothstep(0.0, 1.0, r), 1.2);
      float top = clamp(vQ.y * 0.5 + 0.5, 0.0, 1.0);
      vec3 c = mix(armyC(30., 32., 44.), armyC(92., 94., 112.), top * top);
      float flick = pow(max(0.0, sin(uAnimTime * 2.3 + vSeed * 40.0)), 40.0);
      c += armyC(190., 200., 255.) * flick * 1.5;
      float a = m * vAlpha;
      o = vec4(c * mix(0.55, 1.0, day2) * a, a);
    } else if (vType < 8.5) {
      float m = 1.0 - smoothstep(0.6, 1.0, abs(vQ.y));
      float a = m * vAlpha;
      o = vec4(armyC(180., 196., 220.) * a, a * 0.8);
    } else {
      // the bolt: a jagged line from the cloud to the ground
      float y = vQ.y;
      float zig = 0.35 * sin(y * 9.0 + vSeed * 20.0) + 0.2 * sin(y * 23.0 + vSeed * 50.0) + 0.1 * sin(y * 61.0);
      float d = abs(vQ.x - zig * (0.6 + 0.4 * y));
      float core = exp(-d * d * 900.0);
      float halo = exp(-d * d * 30.0) * 0.35;
      vec3 c = armyC(235., 230., 255.) * (core * 6.0 + halo * 1.5);
      o = vec4(c * vAlpha, 0.0);
    }
  } else if (vType < 0.5 || vType > 1.5 && vType < 2.5 || vType > 3.5) {
    // a soft round puff, denser in the middle, lit from the key light side
    float m = pow(1.0 - smoothstep(0.0, 1.0, r), 1.6);
    float lit = 0.8 + 0.25 * dot(normalize(vec2(-0.6, 0.6)), vQ);
    vec3 c = vType < 0.5 ? armyC(150., 116., 82.) : vType > 4.5 ? armyC(178., 148., 112.) : vType > 3.5 ? armyC(138., 112., 88.) : armyC(70., 64., 68.);
    if (vType > 3.5 && vType < 4.5) c = mix(c, armyC(220., 170., 110.), 0.15 * (1.0 - vLife)); // battle dust is lit by the fight
    float a = m * vAlpha;
    o = vec4(c * lit * lightK * a, a);
  } else if (vType < 1.5) {
    float m = exp(-r * r * 6.0);
    vec3 c = mix(armyC(255., 236., 180.), armyC(255., 150., 60.), vLife);
    o = vec4(c * m * vAlpha * 3.0, 0.0);
  } else {
    float ring = 1.0 - smoothstep(0.0, 0.12, abs(r - 0.85));
    vec3 c = armyC(255., 210., 120.);
    o = vec4(c * ring * vAlpha * 1.6, ring * vAlpha * 0.3);
  }
  gl_FragColor = o;
  if (gl_FragColor.a < 0.002 && max(o.r, o.g) < 0.002) discard;
  ${LUME_TAIL}
}
`;

// ---------------------------------------------------------------------------------------------
// Battle bubble: a dome of dust and gold light, each half tinted by its side, a light wave rising on
// each daily resolution, fading out after the outcome
// ---------------------------------------------------------------------------------------------

export const DOME_VERT = LUME_GLSL + ARMY_GLSL + /* glsl */ `
attribute vec2 aUv;
attribute vec4 iA;   // x, z, radius km, start (uAnimTime)
attribute vec4 iB;   // pulseAt, endAt (uAnimTime; 1e9 = fighting), axis angle (rad), intensity
attribute vec4 iC;   // attacker colour (sRGB), seed
attribute vec4 iD;   // defender colour (sRGB), 0
varying vec3 vN;
varying vec3 vW;
varying vec2 vUv;
varying vec2 vLL;
varying float vSide;
flat varying vec4 vB;
flat varying vec3 vCa;
flat varying vec3 vCd;
flat varying float vSeed;
flat varying float vStart;
void main() {
  vec2 c = armyCopy(iA.xy);
  vec2 ll = xzToLonLat(c);
  float grow = smoothstep(0.0, 1.2, uAnimTime - iA.w);
  float fade = 1.0 - smoothstep(iB.y, iB.y + 2.5, uAnimTime);
  if (grow * fade <= 0.001 || gessoAt(ll) > 0.6) { ${OFF} }
  float r = iA.z * 0.62 * (0.6 + 0.4 * grow) * (1.0 + 0.03 * sin(uAnimTime * 1.3));
  float pulse = exp(-max(0.0, uAnimTime - iB.x) * 2.0);
  r *= 1.0 + 0.05 * pulse;
  float gy = max(groundY(c), 0.0);
  vec3 p = position;
  float hgt = r * 0.42;
  vec3 world = vec3(c.x + p.x * r, gy + p.y * hgt, c.y + p.z * r);
  vN = normalize(vec3(p.x / r, p.y / hgt, p.z / r));
  vW = world;
  vUv = aUv;
  vLL = ll;
  vec2 axis = vec2(sin(iB.z), -cos(iB.z));
  vSide = dot(p.xz, axis);
  vB = vec4(iB.x, iB.y, grow * fade, iB.w);
  vCa = srgb2lin(iC.rgb);
  vCd = srgb2lin(iD.rgb);
  vSeed = iC.w;
  vStart = iA.w;
  gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);
}
`;

export const DOME_FRAG = LUME_GLSL + ARMY_GLSL + /* glsl */ `
varying vec3 vN;
varying vec3 vW;
varying vec2 vUv;
varying vec2 vLL;
varying float vSide;
flat varying vec4 vB;
flat varying vec3 vCa;
flat varying vec3 vCd;
flat varying float vSeed;
flat varying float vStart;
float dn(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  float a = armyHash(i.x + i.y * 57.0 + vSeed), b = armyHash(i.x + 1.0 + i.y * 57.0 + vSeed);
  float c = armyHash(i.x + (i.y + 1.0) * 57.0 + vSeed), d = armyHash(i.x + 1.0 + (i.y + 1.0) * 57.0 + vSeed);
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y); }
void main() {
  vec3 V = normalize(uCameraPos - vW);
  vec3 N = normalize(vN);
  float fres = pow(1.0 - abs(dot(N, V)), 2.2);
  float t = uAnimTime;
  // churning dust bands
  vec2 q = vec2(vUv.x * 14.0 + t * 0.18, vUv.y * 4.0 - t * 0.45);
  float n = dn(q) * 0.6 + dn(q * 2.3 + 7.0) * 0.4;
  float low = 1.0 - vUv.y;
  float dust = smoothstep(0.35, 0.9, n) * (0.35 + 0.65 * low);
  // a light wave climbs the dome on each battle day
  float since = t - vB.x;
  float wave = (1.0 - smoothstep(0.0, 0.12, abs(vUv.y - clamp(since * 0.7, 0.0, 1.2)))) * exp(-since * 1.2);
  vec3 side = mix(vCd, vCa, smoothstep(-0.3, 0.3, vSide));
  vec3 dustC = mix(armyC(196., 160., 112.), side, 0.3);
  vec3 gold = armyC(255., 200., 110.);
  float day = daylightAt(vLL);
  // a dust skirt thick near the ground, a faint gold rim on the silhouette: the hosts read through it
  float rim = smoothstep(0.6, 1.0, fres);
  float skirt = low * low;
  float a = (dust * 0.22 * skirt + rim * 0.07 + wave * 0.12) * vB.z;
  vec3 c = dustC * dust * 0.22 * skirt * mix(0.45, 0.95, day)
         + gold * (rim * 0.05 * (0.6 + 0.4 * n) + wave * 0.16) * mix(0.8, 1.3, 1.0 - day);
  c *= vB.z;
  a *= 1.0 - gessoAt(vLL);
  c *= 1.0 - gessoAt(vLL);
  gl_FragColor = vec4(c, a);
  if (a < 0.002) discard;
  ${LUME_TAIL}
}
`;

// ---------------------------------------------------------------------------------------------
// Screen-space map symbols: standard pins (Atlas / Campanha), strength plates, battle pins
// ---------------------------------------------------------------------------------------------

export const PIN = { standard: 0, plate: 1, battle: 2, mark: 3 } as const;

export const PIN_VERT = LUME_GLSL + ARMY_GLSL + /* glsl */ `
attribute vec4 iA;   // x, z, lift (CSS px above the ground point), type
attribute vec4 iB;   // colour (sRGB), alpha
attribute vec4 iC;   // packed flag (mark: x = ROUTE_KIND code)
attribute vec4 iD;   // half width px, half height px, offset x px, offset y px
attribute vec4 iE;   // chars (4 × 4 bits), char count, bits (1 own, 2 selected, 4 battle, 8 starving, 16 routed), pulseAt (uRealTime)
varying vec2 vQ;
flat varying vec4 vA;
flat varying vec4 vB;
flat varying vec4 vC;
flat varying vec4 vD;
flat varying vec4 vE;
flat varying float vNight;
void main() {
  if (iB.w <= 0.003) { ${OFF} }
  vec2 c = armyCopy(iA.xy);
  vec2 ll = xzToLonLat(c);
  float a = iB.w * (1.0 - gessoAt(ll));
  if (a <= 0.003) { ${OFF} }
  vec3 wp = vec3(c.x, max(groundY(c), 0.0), c.y);
  float kmpp = kmPerPixelAt(wp);
  vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
  vec3 up = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
  vec2 q = position.xy;
  // a little pop when selected
  float pop = 1.0 + 0.35 * exp(-max(0.0, uRealTime - iE.w) * 5.0) * step(0.5, armyBit(iE.z, 2.0));
  // a routed standard leans over: grow the quad (not the drawing) so the dipped pennant fits
  vec2 grow = iA.w < 0.5 && armyBit(iE.z, 16.0) > 0.5 ? vec2(2.3, 1.2) : vec2(1.0);
  vec2 px = vec2(q.x * iD.x, q.y * iD.y) * pop * grow + iD.zw + vec2(0.0, iA.z);
  vec3 world = wp + (right * px.x + up * px.y) * kmpp;
  vQ = q * iD.xy * pop * grow;
  vA = vec4(iA.w, a, iD.x * pop, iD.y * pop);
  vB = iB;
  vC = iC;
  vD = iD;
  vE = iE;
  vNight = 1.0 - daylightAt(ll);
  gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);
}
`;

export const PIN_FRAG = LUME_GLSL + ARMY_GLSL + FLAG_GLSL + /* glsl */ `
uniform sampler2D tGlyphs;   // 16 cells × 1 row: "0123456789,kd" (white on transparent)
varying vec2 vQ;
flat varying vec4 vA;
flat varying vec4 vB;
flat varying vec4 vC;
flat varying vec4 vD;
flat varying vec4 vE;
flat varying float vNight;
float sdRound(vec2 p, vec2 b, float r) { vec2 d = abs(p) - b + r; return length(max(d, 0.0)) + min(max(d.x, d.y), 0.0) - r; }
void main() {
  float type = vA.x;
  vec2 p = vQ;           // CSS px from the quad centre
  vec2 hs = vA.zw;
  vec3 gold = armyC(250., 200., 96.);
  vec3 ink = armyC(40., 30., 38.);
  vec3 cream = armyC(246., 234., 204.);
  vec3 civ = srgb2lin(vB.rgb);
  bool own = armyBit(vE.z, 1.0) > 0.5;
  bool sel = armyBit(vE.z, 2.0) > 0.5;
  vec3 rgb = vec3(0.0);
  float a = 0.0;
  vec3 add = vec3(0.0);
  if (type < 0.5) {
    // standard pin: a pole planted on the ground, a swallow-tailed pennant showing the flag
    vec2 o = p + vec2(hs.x * 0.62, hs.y);            // origin at the foot of the pole (left, bottom)
    bool rout = armyBit(vE.z, 16.0) > 0.5;
    if (rout) {
      // routed: the standard is dipped ~40° and bobs with the run
      float an = 0.7 + 0.05 * sin(uRealTime * 9.0);
      float ca = cos(an), sa = sin(an);
      o = vec2(o.x * ca - o.y * sa, o.x * sa + o.y * ca);
    }
    float poleW = 1.1;
    float pole = sdRound(o - vec2(0.0, hs.y), vec2(poleW, hs.y), poleW);
    float fw = hs.x * 1.42, fh = hs.y * 0.82;
    vec2 f = o - vec2(poleW, hs.y * 2.0 - fh - 1.5);  // flag frame: x 0..fw, y 0..fh
    float wave = sin(f.x * 0.35 - uRealTime * (rout ? 2.2 : 4.0)) * (rout ? 1.4 : 0.9) * (f.x / fw);
    f.y -= wave;
    float notch = (fh * 0.5) - abs(f.y - fh * 0.5);  // the swallow tail
    float flag = max(max(-f.x, f.x - fw + notch * 0.55), max(-f.y, f.y - fh));
    float foot = length(o - vec2(0.0, 0.0)) - 2.4;
    float aa = 0.8;
    float body = min(min(pole, flag), foot);
    float m = 1.0 - smoothstep(-aa, aa, body);
    float outline = 1.0 - smoothstep(-aa, aa, body - 1.1);
    float metal;
    vec3 fc = flagPaint(clamp(vec2(f.x / fw, f.y / fh), 0.0, 1.0), vC, 0.04, metal);
    fc *= 0.9 + 0.2 * (1.0 - f.y / fh);
    if (rout) fc = mix(fc, armyC(176., 160., 134.), 0.3);
    if (armyBit(vE.z, 8.0) > 0.5) {
      // M3 supply: starving → the pennant fades to a grey rag, a slow sickly flicker
      float gl = dot(fc, vec3(0.299, 0.587, 0.114));
      fc = mix(fc, vec3(gl) * vec3(0.9, 0.88, 0.86), 0.7) * (0.8 + 0.08 * sin(uRealTime * 1.7));
    }
    vec3 c = flag < min(pole, foot) ? fc : (own ? gold : armyC(150., 140., 130.));
    rgb = mix(ink, c, m);
    a = outline;
    if (sel) {
      float glow = exp(-max(body, 0.0) * 0.35) * (0.5 + 0.3 * sin(uRealTime * 4.0));
      add = gold * glow * 0.8;
      a = max(a, glow * 0.4);
    }
    rgb *= mix(1.0, 0.7, vNight);
  } else if (type < 1.5) {
    // strength plate: parchment, a tab in the realm's colour, ink numerals; gold edge for the player
    float body = sdRound(p, hs, 3.0);
    float aa = 0.8;
    float m = 1.0 - smoothstep(-aa, aa, body);
    float border = 1.0 - smoothstep(-aa, aa, body + 1.1);
    vec3 c = mix(own ? gold : ink, cream, border);
    // routed: an ash-vermilion edge that flickers, the parchment smudged with road dust
    if (armyBit(vE.z, 16.0) > 0.5) {
      vec3 ash = armyC(196., 58., 40.) * (0.85 + 0.15 * sin(uRealTime * 7.0));
      c = mix(mix(own ? gold : ink, ash, 0.8), mix(cream, armyC(226., 206., 172.), 0.6), border);
    }
    float tab = step(p.x, -hs.x + 4.0) * border;
    c = mix(c, civ, tab);
    // numerals (digits 0.6 em, the comma 0.32 em), centred
    float n = vE.y;
    float em = hs.y * 2.0;
    float widthEm = 0.0;
    for (int i = 0; i < 4; i++) {
      if (float(i) >= n) break;
      float code = mod(floor(vE.x / pow(16.0, float(i))), 16.0);
      widthEm += code > 9.5 && code < 10.5 ? 0.32 : 0.6;
    }
    float xEm = (p.x - 2.0) / em + widthEm * 0.5;
    float glyph = 0.0;
    float acc = 0.0;
    for (int i = 0; i < 4; i++) {
      if (float(i) >= n) break;
      float code = mod(floor(vE.x / pow(16.0, float(i))), 16.0);
      float w = code > 9.5 && code < 10.5 ? 0.32 : 0.6;
      if (xEm >= acc && xEm < acc + w) {
        float fx = 0.5 + (xEm - acc - w * 0.5) / 0.6 * 0.94;
        vec2 uv = vec2((code + fx) / 16.0, 0.5 + p.y / em);
        if (uv.y > 0.0 && uv.y < 1.0 && fx > 0.0 && fx < 1.0) glyph = texture2D(tGlyphs, uv).a;
      }
      acc += w;
    }
    vec3 txt = armyBit(vE.z, 8.0) > 0.5 ? armyC(190., 44., 30.) : ink;
    c = mix(c, txt, glyph);
    rgb = c;
    a = m;
    if (sel) add = gold * (1.0 - border) * m * 0.8;
    rgb *= mix(1.0, 0.82, vNight);
  } else if (type > 2.5) {
    // route mark on the preview: a round medallion with an ink rim, the leg's colour and a cream glyph
    // (ford: water ripples; embark: a sail boat; attrition: an empty bowl; enemy ZOC: crossed blades)
    float k = vC.x;
    float r = length(p);
    float R = hs.y * 0.86;
    float aa = 0.8;
    vec3 base = k < 1.5 ? armyC(204., 56., 38.) : k < 3.5 ? armyC(52., 98., 200.) : k < 4.5 ? armyC(236., 156., 40.) : armyC(176., 40., 32.);
    vec3 c = mix(base * 1.15, base * 0.8, smoothstep(R, -R, -p.y));
    float g = 1e3;
    if (k > 3.5 && k < 4.5) {
      // two ripple lines
      for (int i = 0; i < 2; i++) {
        float yy = (float(i) - 0.5) * R * 0.62;
        float w = p.y - yy - sin(p.x / R * 4.2) * R * 0.14;
        g = min(g, max(abs(w) - 0.9, abs(p.x) - R * 0.62));
      }
    } else if (k > 1.5 && k < 3.5) {
      // hull (a shallow bowl) + mast + a triangular sail
      vec2 h = p - vec2(0.0, -R * 0.32);
      float hull = max(max(length(h * vec2(0.62, 1.6)) - R * 0.5, h.y), -h.y - R * 0.3);
      float mast = max(abs(p.x + R * 0.04) - 0.6, abs(p.y - R * 0.08) - R * 0.42);
      vec2 sq = p - vec2(R * 0.04, -R * 0.2);
      float sail = max(max(-sq.x, sq.y - R * 0.66 + sq.x * 1.15), -sq.y + R * 0.12);
      g = min(min(hull, mast), sail);
    } else if (k < 1.5) {
      // an empty bowl: hunger, the host lives off nothing
      vec2 b = p - vec2(0.0, R * 0.05);
      float bowl = max(abs(length(b) - R * 0.5) - 0.9, b.y);
      float rim = max(abs(b.y) - 0.8, abs(b.x) - R * 0.62);
      g = min(bowl, rim);
    } else {
      vec2 q1 = mat2(0.7071, -0.7071, 0.7071, 0.7071) * p;
      vec2 q2 = mat2(0.7071, 0.7071, -0.7071, 0.7071) * p;
      g = min(sdRound(q1, vec2(0.9, R * 0.62), 0.7), sdRound(q2, vec2(0.9, R * 0.62), 0.7));
    }
    float disc = r - R;
    float m = 1.0 - smoothstep(-aa, aa, disc - 1.4);
    float rimInk = smoothstep(-aa, aa, disc + 0.2);
    c = mix(c, cream, 1.0 - smoothstep(-aa, aa, g));
    c = mix(c, ink, rimInk);
    // a gold hairline inside the rim
    c = mix(c, gold, (1.0 - smoothstep(0.0, 1.0, abs(r - R + 1.6) - 0.3)) * 0.8);
    rgb = c;
    a = m;
    rgb *= mix(1.0, 0.8, vNight);
  } else {
    // battle pin: crossed blades in a vermilion disc, a gold ring that beats with each battle day
    float r = length(p);
    float disc = r - hs.y * 0.82;
    float ring = abs(r - hs.y * 0.9) - 1.0;
    vec2 q1 = mat2(0.7071, -0.7071, 0.7071, 0.7071) * p;
    vec2 q2 = mat2(0.7071, 0.7071, -0.7071, 0.7071) * p;
    float blades = min(sdRound(q1, vec2(1.0, hs.y * 0.6), 0.8), sdRound(q2, vec2(1.0, hs.y * 0.6), 0.8));
    float guards = min(sdRound(q1 - vec2(0.0, -hs.y * 0.3), vec2(3.0, 0.8), 0.5), sdRound(q2 - vec2(0.0, -hs.y * 0.3), vec2(3.0, 0.8), 0.5));
    float aa = 0.8;
    float m = 1.0 - smoothstep(-aa, aa, min(disc, ring));
    vec3 c = mix(armyC(176., 40., 32.), armyC(214., 70., 46.), smoothstep(hs.y, -hs.y, p.y));
    c = mix(c, gold, 1.0 - smoothstep(-aa, aa, ring));
    float bl = 1.0 - smoothstep(-aa, aa, min(blades, guards));
    c = mix(c, cream, bl * step(disc, 0.0));
    float beat = exp(-max(0.0, uRealTime - vE.w) * 2.5);
    rgb = c;
    a = m;
    add = gold * (1.0 - smoothstep(0.0, 6.0, abs(r - hs.y * (0.9 + beat * 0.8)))) * beat * 1.4;
    a = max(a, beat * (1.0 - smoothstep(0.0, 6.0, abs(r - hs.y * (0.9 + beat * 0.8)))) * 0.5);
  }
  a *= vA.y;
  gl_FragColor = vec4(rgb * a + add * vA.y, a);
  if (gl_FragColor.a < 0.003 && max(add.r, add.g) < 0.003) discard;
  ${LUME_TAIL}
}
`;
