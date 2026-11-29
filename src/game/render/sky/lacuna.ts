/**
 * The Lacuna (GDD §8): from 500 a.S. a void opens in the night sky and widens toward Year 0. Drawn in
 * the night veil's sky space (same mapping as atmosphere's VEIL_FRAG: stars ride with the night), just
 * above the veil. Atmosphere already removes its stars inside lacunaMask(sky); this pass adds the
 * velvet-black void, a thin wobbling violet-ink rim and stars near the edge being drawn inward and
 * swallowed. Atlas-only (uSkyFade), night-only, never under the day lock; frozen on pause (uAnimTime).
 */
import { WORLD_GLSL } from "../core/contract";

export const LACUNA_FRAG = WORLD_GLSL + /* glsl */ `
uniform mat4 uInvViewProj;
uniform float uVeilAlt;
varying vec2 vNdc;
float lHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
void main() {
  vec3 ro = uCameraPos;
  vec4 fp = uInvViewProj * vec4(vNdc, 1.0, 1.0);
  vec3 rd = normalize(fp.xyz / fp.w - ro);
  if (rd.y > -1e-4 || ro.y <= uVeilAlt || uLacuna.w <= 0.0) discard;
  vec3 G = ro + rd * (-ro.y / rd.y);
  float dayG = daylightAt(xzToLonLat(G.xz));
  float night = (1.0 - dayG) * uSkyFade * (1.0 - uDayLock);
  if (night < 0.01) discard;
  vec3 V = ro + rd * ((uVeilAlt - ro.y) / rd.y);
  float kmpp = max(kmPerPixelAt(V), 1e-4);
  vec2 sky = vec2(mod(V.x - uSubsolar.x * TK_R, TK_W), V.z);
  vec2 d = sky - uLacuna.xy;
  d.x = mod(d.x + TK_HALF_W, TK_W) - TK_HALF_W;
  float R = uLacuna.z;
  float dist = length(d);
  float ang = atan(d.y, d.x);
  float t = uAnimTime;
  // the edge breathes and frays slowly (ink soaking into paper)
  float wob = 0.035 * sin(ang * 5.0 + t * 0.07) + 0.02 * sin(ang * 13.0 - t * 0.11) + 0.012 * sin(ang * 29.0 + t * 0.05);
  float r = dist / R - wob;
  if (r > 1.9) discard;
  vec4 acc = vec4(0.0);
  // void: velvet black with the faintest violet depth
  float voidA = (1.0 - smoothstep(0.86, 1.0, r)) * mix(0.34, 0.5, smoothstep(0.9, 0.2, r));
  vec3 voidC = mix(vec3(0.004, 0.002, 0.012), vec3(0.02, 0.008, 0.04), smoothstep(0.0, 0.9, r));
  acc = vec4(voidC * voidA, voidA);
  // rim: thin violet ink line (≈ 2.5 px) with a soft outer bloom
  float rimPx = (r - 1.0) * R / kmpp;
  float rim = exp(-rimPx * rimPx / 2.0);
  float halo = exp(-max(rimPx, 0.0) / 28.0) * step(-2.0, rimPx) * 0.18;
  float shimmer = 0.75 + 0.25 * sin(ang * 21.0 + t * 0.6);
  acc.rgb += (vec3(0.5, 0.3, 1.0) * rim * 0.75 * shimmer + vec3(0.3, 0.16, 0.66) * halo * 0.5);
  // stars being drawn in: each sector holds one star sliding inward, spiralling, stretched, swallowed
  for (int layer = 0; layer < 2; layer++) {
    float N = layer == 0 ? 44.0 : 71.0;
    float speed = layer == 0 ? 0.012 : 0.02;
    // spiral: the angle drifts as the star falls
    for (int k = -1; k <= 1; k++) {
      float sec = floor(ang / 6.2831853 * N) + float(k);
      float h = lHash(vec2(sec, float(layer) * 7.0));
      float life = fract(h * 13.7 - t * speed * (0.6 + 0.8 * h));
      float rs = 1.0 + life * 0.75;
      float as = (sec + 0.5 + (h - 0.5) * 0.6) / N * 6.2831853 + (1.0 - life) * 0.35;
      vec2 sp = vec2(cos(as), sin(as)) * rs;
      vec2 q = vec2(cos(ang), sin(ang)) * (r + wob) - sp;
      // stretched along the tangent near the rim (tidal pull)
      vec2 tng = vec2(-sin(as), cos(as));
      float along = dot(q, tng);
      float across = dot(q, vec2(cos(as), sin(as)));
      float stretch = 1.0 + 6.0 * (1.0 - smoothstep(0.0, 0.5, life));
      float px = length(vec2(along / stretch, across)) * R / kmpp;
      float b = exp(-px * px / 2.2) * smoothstep(0.0, 0.08, life) * (0.5 + 0.7 * h);
      acc.rgb += mix(vec3(0.75, 0.68, 1.0), vec3(1.0, 0.95, 0.85), h) * b * 1.6;
    }
  }
  acc *= night * uLacuna.w;
  gl_FragColor = acc;
}
`;
