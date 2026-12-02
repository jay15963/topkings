/**
 * render-world2's Year-0 post chunk (docs/M1-SPEC.md §6, GDD §8 "o Silêncio"). Compiled INTO post's
 * composite fragment shader, applied to the display-space colour after the grade and the pause look,
 * before the vignette. Uniforms uSepia, uSepiaFront, uSilence are declared here (the composite has no
 * WORLD_GLSL); post passes the SharedUniforms slots.
 *
 * Contract (keep the signature): vec3 year0Post(vec3 c, vec2 uv) — uv = screen 0..1 (y up).
 * Returns `c` unchanged when uSepia = 0 (the default).
 *
 * The sweep (driven by the sky layer from SimFeed.silence 0 → 1 over ~30 s):
 *  - a white line of light crosses the screen (uSepiaFront.z moving along the normal xy);
 *  - behind it the colour drains to iron-gall ink and sepia on paper (with a faint paper grain);
 *  - gold leaf peels off at the front and drifts upward, flipping, fading.
 */
export const YEAR0_POST_GLSL = /* glsl */ `
uniform float uSepia;
uniform vec4 uSepiaFront;
uniform float uSilence;
float y0Hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
vec3 year0Post(vec3 c, vec2 uv) {
  if (uSepia <= 0.0) return c;
  vec2 n = uSepiaFront.xy;
  float front = uSepiaFront.z;
  float soft = uSepiaFront.w;
  float s = dot(uv, n);
  float behind = 1.0 - smoothstep(front - soft, front + soft, s);
  // iron-gall ink in the darks, sepia in the mids, warm paper in the lights
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  vec3 ink = vec3(0.13, 0.11, 0.12);
  vec3 sep = vec3(0.56, 0.42, 0.27);
  vec3 paper = vec3(0.95, 0.9, 0.79);
  vec3 drained = mix(ink, sep, smoothstep(0.0, 0.45, l));
  drained = mix(drained, paper, smoothstep(0.45, 1.0, l));
  float grain = y0Hash(floor(gl_FragCoord.xy * 0.5)) - 0.5;
  drained *= 1.0 + grain * 0.05;
  // M2b "o ouro que resta": the Relicários' saturated painted gold (render/lume/crownMarks.ts) keeps its
  // colour through the drain — a narrow key (bright red, blue < 30 % of red) that sand, wheat and
  // ochre (blue ≈ 40 % of red) never reach.
  float keep = smoothstep(0.78, 0.9, c.r) * (1.0 - smoothstep(0.2, 0.3, c.b / max(c.r, 1e-3)))
             * smoothstep(0.38, 0.5, c.g / max(c.r, 1e-3));
  vec3 outC = mix(c, drained, uSepia * behind * (1.0 - keep));
  outC += vec3(0.08, 0.05, 0.0) * keep * uSepia * behind;
  // the line of light (only while it is crossing)
  float crossing = step(0.001, uSilence) * (1.0 - smoothstep(0.96, 1.0, uSilence));
  float dd = s - front;
  float line = exp(-dd * dd / (0.0035 * 0.0035)) * 1.4 + exp(-dd * dd / (0.03 * 0.03)) * 0.35;
  // a little ahead of the line the world still glows, as if lit from behind for the last time
  float ahead = smoothstep(0.0, 0.02, dd) * (1.0 - smoothstep(0.02, 0.16, dd)) * 0.12;
  outC += vec3(1.0, 0.98, 0.92) * line * crossing * uSepia + c * ahead * crossing;
  // gold leaf peeling upward behind the front
  if (crossing > 0.0) {
    vec2 grid = vec2(46.0, 26.0);
    vec2 cell0 = floor(uv * grid);
    float gold = 0.0;
    for (int j = 0; j < 4; j++) {
      vec2 cell = cell0 - vec2(0.0, float(j));
      float h1 = y0Hash(cell);
      if (h1 > 0.42) continue;
      float h2 = y0Hash(cell + 17.3);
      float h3 = y0Hash(cell + 41.9);
      vec2 p0 = (cell + vec2(h2, h3)) / grid;
      float age = (front - dot(p0, n)) / 0.22;
      if (age <= 0.0 || age >= 1.0) continue;
      vec2 p = p0 + vec2(sin(age * 7.0 + h1 * 40.0) * 0.012 + age * 0.03, age * age * 0.12 + age * 0.05);
      vec2 d = (uv - p) * vec2(grid.x / grid.y * 1.0, 1.0) * grid.y;
      float flip = abs(cos(age * 14.0 + h2 * 30.0));
      d.x /= max(flip, 0.15);
      float m = 1.0 - smoothstep(0.08, 0.16, max(abs(d.x), abs(d.y) * 1.3));
      gold += m * (1.0 - age) * (0.55 + 0.9 * flip);
    }
    outC = mix(outC, vec3(1.0, 0.78, 0.34) * 1.15, clamp(gold, 0.0, 1.0) * uSepia);
  }
  return outC;
}
`;

/** Full-screen pass vertex (NDC triangle, vNdc for the camera ray). */
export const SKY_FULLSCREEN_VERT = /* glsl */ `
varying vec2 vNdc;
void main() {
  vNdc = position.xy;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;
