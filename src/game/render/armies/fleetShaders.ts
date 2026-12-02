/**
 * render-navy shaders (M5 Passada B, see fleets.ts): ship miniatures (oars, sails, pennant, swell),
 * foam wakes and the committed sea-route dashes. Same painted lighting / gesso fog as the hosts.
 */
import { LUME_GLSL, LUME_TAIL } from "../lume/glsl";
import { ARMY_GLSL } from "./shaders";

/** Part codes (fragment colouring). */
export const PT = { hull: 0, deck: 1, wood: 2, sail: 3, oar: 4, cargo: 5, pennant: 6, gold: 7, lantern: 8, castle: 9 } as const;

// ---------------------------------------------------------------------------------------------
// Shaders
// ---------------------------------------------------------------------------------------------

const OFF = "gl_Position = vec4(0.0, 0.0, -2.0, 1.0); return;";

export const SHIP_VERT = LUME_GLSL + ARMY_GLSL + /* glsl */ `
attribute float aPart;
attribute vec2 aUv;
attribute vec4 aPiv;  // oar pivot xyz, side (±1, 0 = not an oar)
attribute vec4 iA;    // x, z (scene km), heading (rad, 0 = north, clockwise), size km (1 unit)
attribute vec4 iB;    // realm colour (sRGB 0..1), bits (1 own, 2 selected, 4 enemy of the player)
attribute vec4 iC;    // seed, rowing 0..1, sail 0..1, rise 0..1
attribute vec4 iD;    // hull 0..1, sinking 0..1, -, -
varying vec3 vN;
varying vec3 vLocal;
varying vec2 vUv;
varying vec2 vLL;
flat varying float vPart;
flat varying vec4 vInfo;  // seed, bits, hull, rise
flat varying vec3 vCiv;
void main() {
  float rise = iC.w;
  if (rise <= 0.002) { ${OFF} }
  vec3 p = position;
  vec3 n = normal;
  float seed = iC.x;
  float t = uAnimTime + seed * 23.0;
  float row = iC.y;
  float sailK = iC.z;
  float part = aPart;
  float bellyV = 0.0;
  if (part == ${PT.oar}.0) {
    // the stroke: sweep fore-aft around the rail pivot, lift on the return
    float ph = t * 4.2 + aPiv.z * 3.0;
    float sweep = (sin(ph) * 0.42 * row + 0.05) * aPiv.w;
    float lift = (0.5 + 0.5 * cos(ph)) * row;
    vec3 r = p - aPiv.xyz;
    float c = cos(sweep), s = sin(sweep);
    r = vec3(r.x * c - r.z * s, r.y, r.x * s + r.z * c);
    r.y += abs(r.x) * 0.32 * lift - abs(r.x) * 0.12 * (1.0 - row);
    p = aPiv.xyz + r;
  } else if (part == ${PT.sail}.0) {
    // billow forward with the wind, a ripple running down the cloth; furled when rowing / anchored
    float u = aUv.x, v = aUv.y;
    float belly = sin(3.14159 * u) * sin(3.14159 * (0.15 + 0.85 * v));
    p.z -= belly * (0.02 + 0.075 * sailK);
    p.z += sin(t * 3.1 + v * 5.0 + u * 2.0) * 0.006 * (0.4 + sailK);
    bellyV = belly;
  } else if (part == ${PT.pennant}.0) {
    float u = aUv.x;
    p.x += sin(t * 7.0 - u * 6.0) * 0.022 * u;
    p.y += sin(t * 5.3 - u * 4.0) * 0.006 * u;
  }
  // bob, roll and pitch on the swell (heavier when the hull is battered)
  float hullK = iD.x;
  float sink = iD.y;
  float roll = sin(t * 1.15) * 0.06 + sin(t * 2.3 + 1.7) * 0.02 + (1.0 - hullK) * 0.08 + sink * 0.5;
  float pitch = sin(t * 0.93 + 0.6) * 0.035 + sink * 0.25;
  float cr = cos(roll), sr = sin(roll);
  p = vec3(p.x * cr - p.y * sr, p.x * sr + p.y * cr, p.z);
  n = vec3(n.x * cr - n.y * sr, n.x * sr + n.y * cr, n.z);
  float cp = cos(pitch), spi = sin(pitch);
  p = vec3(p.x, p.y * cp - p.z * spi, p.y * spi + p.z * cp);
  n = vec3(n.x, n.y * cp - n.z * spi, n.y * spi + n.z * cp);
  p.y += sin(t * 1.7) * 0.012 - sink * 0.3 - (1.0 - hullK) * 0.015;
  float h = iA.z;
  float ch = cos(h), sh = sin(h);
  vec2 wl = vec2(p.x * ch - p.z * sh, p.x * sh + p.z * ch);
  vec2 wn = vec2(n.x * ch - n.z * sh, n.x * sh + n.z * ch);
  float sz = iA.w * (0.4 + 0.6 * rise);
  vec2 c2 = armyCopy(iA.xy);
  float vmul = sz * clamp(uExaggeration / 9.0, 0.82, 1.3);
  vec3 world = vec3(c2.x + wl.x * sz, 0.004 + p.y * vmul, c2.y + wl.y * sz);
  vec2 ll = xzToLonLat(c2);
  if (gessoAt(ll) > 0.6) { ${OFF} }
  world = armyPull(world, 4.0);
  vN = normalize(vec3(wn.x, n.y, wn.y));
  vLocal = part == ${PT.sail}.0 ? vec3(bellyV, position.y, position.z) : position;
  vUv = aUv;
  vLL = ll;
  vPart = part;
  vInfo = vec4(seed, iB.w, hullK, rise);
  vCiv = srgb2lin(iB.rgb);
  gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);
}
`;

export const SHIP_FRAG = LUME_GLSL + ARMY_GLSL + /* glsl */ `
varying vec3 vN;
varying vec3 vLocal;
varying vec2 vUv;
varying vec2 vLL;
flat varying float vPart;
flat varying vec4 vInfo;
flat varying vec3 vCiv;
void main() {
  vec3 N = normalize(vN);
  if (!gl_FrontFacing) N = -N;
  float part = vPart;
  float bits = vInfo.y;
  bool own = armyBit(bits, 1.0) > 0.5;
  bool sel = armyBit(bits, 2.0) > 0.5;
  bool foe = armyBit(bits, 4.0) > 0.5;
  vec3 gold = armyC(236., 186., 84.);
  vec3 col;
  float metal = 0.0;
  float emit = 0.0;
  if (part < 0.5) {
    // planked hull: strakes, a pitch-dark bottom, the realm's colour on the wale
    float side = abs(vUv.y - 0.5) * 2.0; // 0 keel … 1 rail
    float strake = fract(side * 6.0);
    vec3 wood = mix(armyC(112., 74., 44.), armyC(150., 102., 60.), smoothstep(0.1, 0.9, fract(vUv.x * 3.7 + vInfo.x)));
    col = wood * (0.84 + 0.16 * smoothstep(0.0, 0.12, strake));
    col = mix(col, armyC(58., 38., 30.), 1.0 - smoothstep(-0.01, 0.012, vLocal.y));
    float wale = smoothstep(0.7, 0.74, side) * (1.0 - smoothstep(0.88, 0.92, side));
    col = mix(col, vCiv * 0.85, wale * 0.9);
    if (own) col = mix(col, gold, smoothstep(0.94, 0.97, side) * 0.9);
    // battered hull: darker, scorched patches
    col *= mix(0.6, 1.0, vInfo.z);
  } else if (part < 1.5) {
    col = mix(armyC(188., 146., 94.), armyC(160., 118., 72.), step(0.5, fract(vUv.x * 7.0)));
  } else if (part < 2.5) {
    col = armyC(96., 64., 40.);
  } else if (part < 3.5) {
    // linen sail with the realm's stripes, shaded by its belly
    vec3 linen = armyC(240., 228., 200.);
    float stripe = step(0.5, fract(vUv.x * 2.5 + 0.25));
    col = mix(linen, vCiv, stripe * 0.85);
    if (foe) col = mix(col, armyC(170., 50., 40.), 0.08);
    col *= 0.8 + 0.28 * vLocal.x;
    float e = min(min(vUv.x, 1.0 - vUv.x), min(vUv.y, 1.0 - vUv.y));
    col = mix(col * 0.72, col, smoothstep(0.0, 0.05, e));
  } else if (part < 4.5) {
    col = mix(armyC(196., 160., 110.), armyC(130., 92., 58.), step(0.86, vUv.x));
  } else if (part < 5.5) {
    col = armyC(186., 150., 100.);
  } else if (part < 6.5) {
    col = vCiv;
    if (own) col = mix(col, gold, step(0.8, vUv.x));
  } else if (part < 7.5) {
    col = gold;
    metal = 0.9;
  } else if (part < 8.5) {
    col = armyC(80., 60., 40.);
    emit = 1.0;
  } else {
    col = mix(armyC(126., 88., 54.), vCiv, 0.25);
  }
  float day;
  vec3 L = armyLight(N, vLL, day);
  float spec = pow(max(0.0, dot(reflect(-normalize(uKeyLightDir), N), vec3(0.0, 1.0, 0.0))), 10.0);
  vec3 c = col * L + col * metal * spec * 0.8 * (0.4 + 0.6 * day);
  float night = 1.0 - day;
  c += armyC(255., 176., 90.) * emit * (0.3 + night * 3.4);
  if (sel) {
    float fres = pow(1.0 - abs(N.y), 2.0);
    c += gold * fres * (0.08 + 0.05 * sin(uRealTime * 3.0));
  }
  c *= mix(vec3(1.0), ARMY_FOG_SHADE, gessoAt(vLL));
  gl_FragColor = vec4(c, 1.0);
  ${LUME_TAIL}
}
`;

export const WAKE_VERT = LUME_GLSL + ARMY_GLSL + /* glsl */ `
attribute vec4 iA;  // x, z, heading, size km
attribute vec4 iC;  // seed, speed 0..1, ship length (units), rise
varying vec2 vQ;
varying vec2 vG;
varying vec2 vLL;
flat varying vec4 vC;
void main() {
  if (iC.w <= 0.002) { ${OFF} }
  float len = iC.z;
  float spd = iC.y;
  // the trail stretches with speed; idle ships keep a small ring of ripples around the hull
  float back = mix(1.1, 3.6, spd) * len;
  float wide = mix(0.75, 1.25, spd) * len;
  vec3 p = position;
  vec2 q = vec2(p.x * wide, p.z < 0.0 ? p.z * len * 1.3 : p.z * back);
  float h = iA.z;
  float ch = cos(h), sh = sin(h);
  vec2 wl = vec2(q.x * ch - q.y * sh, q.x * sh + q.y * ch);
  vec2 c2 = armyCopy(iA.xy);
  vec3 world = vec3(c2.x + wl.x * iA.w, 0.003, c2.y + wl.y * iA.w);
  vec2 ll = xzToLonLat(c2);
  if (gessoAt(ll) > 0.6) { ${OFF} }
  world = armyPull(world, 2.0);
  vQ = vec2(q.x / len, q.y / len);
  vG = vec2(position.x, (position.z + 0.5) / 1.5);
  vLL = ll;
  vC = iC;
  gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);
}
`;

export const WAKE_FRAG = LUME_GLSL + ARMY_GLSL + /* glsl */ `
varying vec2 vQ;
varying vec2 vG;
varying vec2 vLL;
flat varying vec4 vC;
void main() {
  float spd = vC.y;
  float t = uAnimTime + vC.x * 31.0;
  vec2 q = vQ;          // ship lengths: x across, y aft (bow at −0.5)
  float aft = max(q.y - 0.3, 0.0);
  // Kelvin arms (~19.5°) and the churned centre line, broken by moving noise
  float arm = abs(abs(q.x) - aft * 0.36);
  float armK = exp(-arm * arm * 90.0) * smoothstep(0.0, 0.25, aft);
  float centre = exp(-q.x * q.x * 26.0) * smoothstep(-0.1, 0.25, q.y);
  float n1 = sin(q.y * 23.0 - t * 4.0 + q.x * 9.0) * 0.5 + 0.5;
  float n2 = sin(q.y * 41.0 - t * 6.3 - q.x * 15.0) * 0.5 + 0.5;
  float fade = exp(-aft * mix(2.4, 0.75, spd));
  float foam = (armK * (0.55 + 0.45 * n1) + centre * (0.4 + 0.6 * n2) * 0.8) * fade * spd;
  // bow wave hugging the hull
  float hull = length(vec2(q.x * 2.6, q.y * 0.9));
  foam += exp(-(hull - 0.52) * (hull - 0.52) * 140.0) * (0.25 + 0.6 * spd) * (0.6 + 0.4 * n1);
  // anchored: slow rings
  float ring = fract(hull * 1.6 - t * 0.25);
  foam += (1.0 - spd) * exp(-(ring - 0.5) * (ring - 0.5) * 60.0) * exp(-hull * 1.6) * 0.35;
  float day = daylightAt(vLL);
  vec3 c = mix(armyC(150., 170., 210.), armyC(250., 252., 255.), day);
  float edge = (1.0 - smoothstep(0.7, 1.0, abs(vG.x))) * (1.0 - smoothstep(0.65, 1.0, vG.y));
  float a = clamp(foam, 0.0, 1.0) * 0.8 * vC.w * edge * (1.0 - gessoAt(vLL));
  if (a < 0.004) discard;
  gl_FragColor = vec4(c * a, a);
  ${LUME_TAIL}
}
`;

/** Committed sea routes of the player's fleets: marching dashes on the water + a pulsing anchor ring. */
export const DASH_VERT = LUME_GLSL + ARMY_GLSL + /* glsl */ `
attribute vec4 iA;  // x, z, heading, length km
attribute vec4 iB;  // colour (sRGB), alpha
attribute vec4 iC;  // kind (0 dash, 1 destination ring, 2 selection ring), width km, -, -
varying vec2 vQ;
varying vec2 vLL;
flat varying vec4 vB;
flat varying float vKind;
void main() {
  vec3 p = position;
  float kind = iC.x;
  vec2 q = kind < 0.5 ? vec2(p.x * iC.y, p.z * iA.w) : vec2(p.x, p.z) * iA.w;
  float h = iA.z;
  float ch = cos(h), sh = sin(h);
  vec2 wl = vec2(q.x * ch - q.y * sh, q.x * sh + q.y * ch);
  vec2 c2 = armyCopy(iA.xy);
  vec3 world = vec3(c2.x + wl.x, 0.006, c2.y + wl.y);
  world = armyPull(world, 3.0);
  vQ = p.xz * 2.0;
  vLL = xzToLonLat(c2);
  vB = iB;
  vKind = kind;
  gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);
}
`;

export const DASH_FRAG = LUME_GLSL + ARMY_GLSL + /* glsl */ `
varying vec2 vQ;
varying vec2 vLL;
flat varying vec4 vB;
flat varying float vKind;
void main() {
  float a;
  vec3 c = srgb2lin(vB.rgb);
  if (vKind < 0.5) {
    // a soft dash with a dark ink edge
    vec2 q = abs(vQ);
    a = (1.0 - smoothstep(0.7, 1.0, q.x)) * (1.0 - smoothstep(0.7, 1.0, q.y));
    c = mix(srgb2lin(vec3(0.1, 0.12, 0.2)), c, smoothstep(0.3, 0.55, 1.0 - q.x));
  } else {
    // destination: a ring that breathes, an inner dot
    float r = length(vQ);
    float dr = (r - (0.72 + 0.06 * sin(uRealTime * 3.0))) * 9.0;
    float ring = exp(-dr * dr);
    float dot2 = (1.0 - smoothstep(0.16, 0.22, r)) * step(vKind, 1.5); // kind 2 = selection ring (no dot)
    a = max(ring, dot2);
  }
  a *= vB.a;
  if (a < 0.004) discard;
  gl_FragColor = vec4(c * a, a);
  ${LUME_TAIL}
}
`;

