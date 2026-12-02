/**
 * Post-processing shaders (M0-SPEC "Atmosphere + post"). All passes are one full-screen triangle.
 * The scene target holds sRGB-ENCODED colour (layers encode in-shader, as they do for the canvas,
 * so overlay blending looks identical) and may exceed 1 (half-float). Bloom works in linear.
 */
import { YEAR0_POST_GLSL } from "../sky/glsl";

/** Full-screen triangle: position is already in clip space. */
export const FULLSCREEN_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = position.xy * 0.5 + 0.5;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

/**
 * Kawase-style 5-tap downsample (centre ×4 + four diagonal bilinear taps), optionally with the
 * Lume bright-pass. uOffset = tap offset in source UV. With BRIGHT defined each tap is keyed so
 * only over-bright, saturated light (gold leaf, lava, embers, aurora) passes: white snow,
 * sea glints and sunlit sand stay out. Karis weighting kills single-pixel fireflies.
 */
export const DOWN_FRAG = /* glsl */ `
uniform sampler2D tSrc;
uniform vec2 uOffset;
#ifdef BRIGHT
uniform float uThreshold;
uniform float uKnee;
#endif
varying vec2 vUv;

#ifdef BRIGHT
vec3 keyed(vec3 c) {
  float mx = max(c.r, max(c.g, c.b));
  float mn = min(c.r, min(c.g, c.b));
  float sat = (mx - mn) / max(mx, 1e-4);
  // soft-knee threshold on the brightest channel (anything the canvas would have clipped)
  float x = mx - uThreshold + uKnee;
  float soft = clamp(x, 0.0, 2.0 * uKnee);
  soft = soft * soft / (4.0 * uKnee + 1e-4);
  float w = max(soft, mx - uThreshold) / max(mx, 1e-4);
  w *= smoothstep(0.38, 0.68, sat);
  vec3 o = c * max(w, 0.0);
  return o / (1.0 + dot(o, vec3(0.2126, 0.7152, 0.0722)) * 0.5); // Karis-ish: tame fireflies
}
#endif

vec3 tap(vec2 uv) {
  vec3 c = texture2D(tSrc, uv).rgb;
  // half-float keeps NaN/Inf that the canvas silently clipped: drop them before they smear into a mip
  c = (c.r >= 0.0 && c.g >= 0.0 && c.b >= 0.0 && c.r + c.g + c.b < 1e4) ? c : vec3(0.0);
#ifdef BRIGHT
  c = keyed(c * c * (c * 0.305306011 + 0.682171111) + 0.012522878); // scene is sRGB-encoded → linear
#endif
  return c;
}

void main() {
  vec3 s = tap(vUv) * 4.0;
  s += tap(vUv + vec2(-uOffset.x, -uOffset.y));
  s += tap(vUv + vec2( uOffset.x, -uOffset.y));
  s += tap(vUv + vec2(-uOffset.x,  uOffset.y));
  s += tap(vUv + vec2( uOffset.x,  uOffset.y));
  gl_FragColor = vec4(s * 0.125, 1.0);
}
`;

/** 9-tap tent upsample, added onto the next larger mip (additive blending). */
export const UP_FRAG = /* glsl */ `
uniform sampler2D tSrc;
uniform vec2 uOffset;
uniform float uWeight;
varying vec2 vUv;
void main() {
  vec2 o = uOffset;
  vec3 s = texture2D(tSrc, vUv).rgb * 4.0;
  s += (texture2D(tSrc, vUv + vec2(-o.x, 0.0)).rgb + texture2D(tSrc, vUv + vec2(o.x, 0.0)).rgb
      + texture2D(tSrc, vUv + vec2(0.0, -o.y)).rgb + texture2D(tSrc, vUv + vec2(0.0, o.y)).rgb) * 2.0;
  s += texture2D(tSrc, vUv + vec2(-o.x, -o.y)).rgb + texture2D(tSrc, vUv + vec2(o.x, -o.y)).rgb
     + texture2D(tSrc, vUv + vec2(-o.x, o.y)).rgb + texture2D(tSrc, vUv + vec2(o.x, o.y)).rgb;
  gl_FragColor = vec4(s * (uWeight / 16.0), 1.0);
}
`;

/**
 * Final composite → canvas: FXAA on the scene, tilt-shift miniature blur, Lume bloom,
 * saturated grade (gentle S-curve, warm highlights / cool shadows), soft vignette, pause look,
 * sRGB encode and a 1/255 dither.
 */
export const COMPOSITE_FRAG = YEAR0_POST_GLSL + /* glsl */ `
uniform sampler2D tScene;
uniform sampler2D tBloom;
uniform sampler2D tTiltA;
uniform sampler2D tTiltB;
uniform vec2 uTexel;        // 1 / scene size
uniform vec2 uTiltTexelB;   // 1 / tiltB size
uniform float uBloom;       // bloom gain (0 = off)
uniform float uTilt;        // 0..1 tilt-shift strength for this zoom
uniform float uFocusY;      // focus band centre (screen uv y)
uniform float uVignette;
uniform float uGrade;       // 0..1 grade amount
uniform float uPause;       // 0 running → 1 paused (eased, shared)
uniform float uEclipse;     // M3 Elipse 0..1 (eased in the pipeline)
uniform float uAspect;      // canvas width / height
uniform float uRealTime;
varying vec2 vUv;

float lumaP(vec3 c) { return dot(clamp(c, 0.0, 1.0), vec3(0.299, 0.587, 0.114)); }

vec3 sceneColor(vec2 uv) {
#ifdef USE_FXAA
  vec2 px = uTexel;
  vec3 rgbM  = texture2D(tScene, uv).rgb;
  vec3 rgbNW = texture2D(tScene, uv + vec2(-1.0, -1.0) * px).rgb;
  vec3 rgbNE = texture2D(tScene, uv + vec2( 1.0, -1.0) * px).rgb;
  vec3 rgbSW = texture2D(tScene, uv + vec2(-1.0,  1.0) * px).rgb;
  vec3 rgbSE = texture2D(tScene, uv + vec2( 1.0,  1.0) * px).rgb;
  float lM = lumaP(rgbM), lNW = lumaP(rgbNW), lNE = lumaP(rgbNE), lSW = lumaP(rgbSW), lSE = lumaP(rgbSE);
  float lMin = min(lM, min(min(lNW, lNE), min(lSW, lSE)));
  float lMax = max(lM, max(max(lNW, lNE), max(lSW, lSE)));
  if (lMax - lMin < max(0.0312, lMax * 0.125)) return rgbM;
  vec2 dir = vec2(-((lNW + lNE) - (lSW + lSE)), (lNW + lSW) - (lNE + lSE));
  float reduce = max((lNW + lNE + lSW + lSE) * (0.25 / 8.0), 1.0 / 128.0);
  float rcpMin = 1.0 / (min(abs(dir.x), abs(dir.y)) + reduce);
  dir = clamp(dir * rcpMin, -8.0, 8.0) * px;
  vec3 a = 0.5 * (texture2D(tScene, uv + dir * (1.0 / 3.0 - 0.5)).rgb + texture2D(tScene, uv + dir * (2.0 / 3.0 - 0.5)).rgb);
  vec3 b = a * 0.5 + 0.25 * (texture2D(tScene, uv - dir * 0.5).rgb + texture2D(tScene, uv + dir * 0.5).rgb);
  float lB = lumaP(b);
  return (lB < lMin || lB > lMax) ? a : b;
#else
  return texture2D(tScene, uv).rgb;
#endif
}

vec3 toSrgb(vec3 c) {
  c = clamp(c, 0.0, 1.0);
  return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), c));
}
vec3 toLinear(vec3 c) {
  c = clamp(c, 0.0, 1.0);
  return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(vec3(0.04045), c));
}

void main() {
  vec2 uv = vUv;
  vec3 col = sceneColor(uv);

#ifdef USE_TILT
  // Miniature lens: a focus band around the view centre, blur growing toward the top (far)
  // and, a little less, the bottom (near). Sharp → half-res → quarter-res blend.
  if (uTilt > 0.001) {
    float dy = uv.y - uFocusY;
    float w = dy > 0.0 ? smoothstep(0.2, 0.56, dy) : 0.75 * smoothstep(0.25, 0.58, -dy);
    float t = uTilt * w;
    if (t > 0.002) {
      vec3 ha = texture2D(tTiltA, uv).rgb;
      vec2 o = uTiltTexelB * 0.75;
      vec3 hb = 0.25 * (texture2D(tTiltB, uv + vec2(-o.x, -o.y)).rgb + texture2D(tTiltB, uv + vec2(o.x, -o.y)).rgb
                      + texture2D(tTiltB, uv + vec2(-o.x, o.y)).rgb + texture2D(tTiltB, uv + vec2(o.x, o.y)).rgb);
      vec3 blur = t < 0.5 ? mix(col, ha, t * 2.0) : mix(ha, hb, t * 2.0 - 1.0);
      col = blur;
    }
  }
#endif

  // The scene target holds DISPLAY-encoded colour (exactly what the canvas showed without post,
  // including sRGB-space blending of the painted overlays). Bloom is light: add it in linear.
  vec3 c = col;
  c.r = c.r >= 0.0 ? min(c.r, 1.0) : 0.0;   // NaN-safe clamp (comparisons with NaN are false)
  c.g = c.g >= 0.0 ? min(c.g, 1.0) : 0.0;
  c.b = c.b >= 0.0 ? min(c.b, 1.0) : 0.0;
#ifdef USE_BLOOM
  vec3 bl = texture2D(tBloom, uv).rgb * uBloom;
  if (max(bl.r, max(bl.g, bl.b)) > 0.0005) c = toSrgb(toLinear(c) + bl);
#endif

  // ---- grade (display space) ----
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  vec3 sc = c * c * (3.0 - 2.0 * c);
  c = mix(c, sc, 0.14 * uGrade);                                    // gentle S-curve
  float mx = max(c.r, max(c.g, c.b));
  float mn = min(c.r, min(c.g, c.b));
  float l2 = dot(c, vec3(0.2126, 0.7152, 0.0722));
  c = mix(vec3(l2), c, 1.0 + uGrade * (0.05 + 0.10 * (1.0 - (mx - mn))));   // vibrance
  float hi = smoothstep(0.5, 1.0, l);
  float sh = 1.0 - smoothstep(0.0, 0.42, l);
  c += uGrade * (vec3(0.026, 0.011, -0.020) * hi + vec3(-0.010, 0.002, 0.024) * sh);   // warm highs, cool lows

  // ---- pause: −15% saturation, eased by the shared uPause ----
  float l3 = dot(c, vec3(0.2126, 0.7152, 0.0722));
  c = mix(vec3(l3), c, 1.0 - 0.15 * uPause);

  // ---- M1: Year-0 colour drain (render-world2/sky's chunk; no-op while uSepia = 0) ----
  c = year0Post(c, uv);

  // ---- M3 Elipse: the light dims to an eerie violet dusk, a corona burns around the moon's disc ----
  if (uEclipse > 0.001) {
    float e = uEclipse;
    float le = dot(c, vec3(0.2126, 0.7152, 0.0722));
    vec3 eerie = mix(vec3(le), c, 0.5) * vec3(0.74, 0.8, 1.0) + vec3(0.018, 0.0, 0.04);
    c = mix(c, eerie * 0.58, e * 0.88);
    vec2 sunC = vec2(0.82, 0.8);
    vec2 q = (uv - sunC) * vec2(uAspect, 1.0);
    float R = 0.05;
    float r = length(q);
    // the moon slides in from the east as e rises
    vec2 mq = q - vec2((1.0 - smoothstep(0.0, 0.85, e)) * R * 2.3, 0.0);
    float mr = length(mq);
    float total = smoothstep(0.55, 1.0, e);
    float ang = atan(q.y, q.x);
    float rays = 0.55 + 0.45 * sin(ang * 9.0 + uRealTime * 0.35) * sin(ang * 5.0 - uRealTime * 0.23);
    float rays2 = 0.5 + 0.5 * sin(ang * 23.0 - uRealTime * 0.6);
    float out_ = max(r - R, 0.0);
    float corona = exp(-out_ / (0.022 + 0.04 * rays)) * (0.75 + 0.25 * rays2) * step(R * 0.96, r);
    float ring = exp(-pow((r - R) / 0.0035, 2.0));
    float halo = exp(-out_ * 7.0);
    vec3 sunCol = vec3(1.0, 0.95, 0.84);
    float sunDisc = 1.0 - smoothstep(R * 0.97, R, r);
    c += sunCol * sunDisc * (1.0 - total) * e * 0.9;                       // the sun before totality
    c += (sunCol * (corona * 0.7 + ring * 1.1) * total + vec3(0.55, 0.5, 0.95) * halo * 0.3) * e;
    // diamond-ring glint on the rim as totality arrives
    float glint = exp(-length(q - vec2(-R * 0.75, R * 0.66)) * 90.0) * (1.0 - abs(total - 0.5) * 2.0);
    c += sunCol * glint * 1.6 * e;
    float moon = 1.0 - smoothstep(R * 0.99, R * 1.02, mr);
    c = mix(c, vec3(0.012, 0.01, 0.022), moon * e);
  }

  // ---- soft vignette (darker while paused) ----
  vec2 p = (uv - 0.5) * vec2(1.84, 2.0);
  float d = length(p) * 0.7071;
  float v = smoothstep(0.42, 1.08, d);
  c *= 1.0 - v * (uVignette + 0.16 * uPause + 0.22 * uEclipse);

  // ±0.5/255 ordered-ish dither against banding in the sea gradients
  float n = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  c += (n - 0.5) / 255.0;

  gl_FragColor = vec4(clamp(c, 0.0, 1.0), 1.0);
}
`;
