/**
 * Settlement footprints for the water and vegetation layers (water owner). Reads the lead's settlement
 * clearance mask (core/settleClear.ts: per ~19.5 km cell, the biggest nearby settlement's position and
 * clearing radius) and maps that radius back to the settlement's stage, then to the town CORE radius
 * (houses + walls): every river becomes a stone-quayed canal there (wide ones narrow to it, brooks are
 * dug out to it) and trees never grow.
 *
 * The core radius per stage comes from the cities owner's `cityClearRadiusKm(stage)` in
 * cities/layout.ts when it exists, else CITY_CORE_FALLBACK_KM (riverWidth.ts).
 */
import * as layout from "../cities/layout";
import { CLEAR_RADIUS_KM } from "../core/settleClear";
import { CITY_CORE_FALLBACK_KM, RIVER_CANAL_HALF_KM, RIVER_EASE_MAX_KM, RIVER_EASE_MIN_KM, RIVER_EASE_PER_KM, RIVER_QUAY_KM, RIVER_TOWN_MARGIN_KM } from "./riverWidth";

/** Town core radius (km) of a settlement stage 0..4. */
export function townCoreKm(stage: number): number {
  const s = Math.max(0, Math.min(4, Math.round(stage)));
  const fn = (layout as unknown as Record<string, unknown>).cityClearRadiusKm;
  if (typeof fn === "function") {
    const v = Number((fn as (st: number) => number)(s));
    if (Number.isFinite(v) && v > 0) return v;
  }
  return CITY_CORE_FALLBACK_KM[s];
}

/** Uniforms for TOWN_GLSL (static values; share the objects). */
export function townUniforms(): { uCityCore: { value: number[] }; uClearMid: { value: number[] } } {
  const mid: number[] = [];
  for (let i = 0; i < 4; i++) mid.push(0.5 * (CLEAR_RADIUS_KM[i] + CLEAR_RADIUS_KM[i + 1]));
  return {
    uCityCore: { value: [0, 1, 2, 3, 4].map(townCoreKm) },
    uClearMid: { value: mid },
  };
}

/** GLSL (after WORLD_GLSL). Vertex- and fragment-safe (texelFetch only). */
export const TOWN_GLSL = /* glsl */ `
const float TK_CANAL_HALF_KM = ${(RIVER_CANAL_HALF_KM + RIVER_QUAY_KM).toFixed(4)};   // canal water + quays (riverWidth.ts)
const float TK_CANAL_WATER = ${(RIVER_CANAL_HALF_KM / (RIVER_CANAL_HALF_KM + RIVER_QUAY_KM)).toFixed(4)};  // water share of it
const float TK_TOWN_MARGIN_KM = ${RIVER_TOWN_MARGIN_KM.toFixed(3)};
const float TK_RIVER_EASE_KM = ${RIVER_EASE_MIN_KM.toFixed(3)};
const float TK_RIVER_EASE_MAX_KM = ${RIVER_EASE_MAX_KM.toFixed(3)};
const float TK_RIVER_EASE_PER_KM = ${RIVER_EASE_PER_KM.toFixed(3)};
const float CLEAR_REACH_KM = ${(CLEAR_RADIUS_KM[4] + 21 + townCoreKm(4) + 0.5).toFixed(2)};  // farthest competitor that can cost a town its canal
uniform float uCityCore[5];  // town core radius per stage, km
uniform float uClearMid[4];  // clearing radius thresholds between stages (core/settleClear.ts)
// (distance km to the settlement owning this mask cell, its clearing radius km); y = 0 when none.
vec2 townAt(vec2 ll) {
  if (uSettleClear <= 0.0) return vec2(1e6, 0.0);
  vec2 g = vec2((ll.x + 180.0) / 360.0 * 2048.0, (90.0 - ll.y) / 180.0 * 1024.0);
  vec2 c = floor(g);
  vec4 t = texelFetch(tSettleClear, ivec2(int(mod(c.x, 2048.0)), int(clamp(c.y, 0.0, 1023.0))), 0);
  if (t.a < 0.5) return vec2(1e6, 0.0);
  vec2 off = t.rg * 5.0 - 2.0 - (g - c);
  float kmX = max(0.05, cos(radians(ll.y))) * 111.195 * (360.0 / 2048.0);
  return vec2(length(off * vec2(kmX, 111.195 * (180.0 / 1024.0))), t.b * 255.0 / 4.0);
}
float townCoreKmFor(float rClear) {
  return rClear < uClearMid[0] ? uCityCore[0] : rClear < uClearMid[1] ? uCityCore[1] : rClear < uClearMid[2] ? uCityCore[2] : rClear < uClearMid[3] ? uCityCore[3] : uCityCore[4];
}
float townStageFor(float rClear) {
  return rClear < uClearMid[0] ? 0.0 : rClear < uClearMid[1] ? 1.0 : rClear < uClearMid[2] ? 2.0 : rClear < uClearMid[3] ? 3.0 : 4.0;
}
// Does the cities layer plan this town for a canal (cities/index.ts computeCanals)? It does unless
// another settlement with an equal or larger clearing disc lies within (its disc + one mask cell +
// the largest core) km: there it keeps buildings off the river BED only, so a stream must not be
// widened into the canal. tp = the town's position in mask cells, rMine its clearing radius km.
bool townCanalOk(vec2 tp, float rMine, vec2 km) {
  vec2 c = floor(tp);
  float reachX = ceil((CLEAR_REACH_KM) / km.x);
  for (int j = -3; j <= 3; j++) {
    for (int i = -5; i <= 5; i++) {
      if (abs(float(i)) > reachX) continue;
      vec2 cc = c + vec2(float(i), float(j));
      if (cc.y < 0.0 || cc.y > 1023.0) continue;
      vec4 t = texelFetch(tSettleClear, ivec2(int(mod(cc.x, 2048.0)), int(cc.y)), 0);
      if (t.a < 0.5) continue;
      vec2 o = t.rg * 5.0 - 2.0;
      if (o.x < -0.02 || o.y < -0.02 || o.x > 1.02 || o.y > 1.02) continue;
      float rT = t.b * 255.0 / 4.0;
      if (rT < rMine - 0.01) continue;
      float d = length((cc + o - tp) * km);
      if (d < 0.05) continue;   // itself
      if (d < rT + 21.0 + uCityCore[4]) return false;
    }
  }
  return true;
}
// Drawn half-width (km) of a river whose CENTRE LINE passes through ll (evaluate it on the centre line,
// never per pixel, so both banks narrow together): the full half-width away from towns and, where the
// centre line is inside a town core, the quayed canal (TK_CANAL_HALF_KM) whatever the river's size:
// - a river WIDER than the canal narrows to it, easing back over a long smooth stretch outside the core
//   (riverTownHalfKm in riverWidth.ts is the JS twin; the ease is never steeper than the distance it
//   covers, so the near bank never enters the core);
// - a stream NARROWER than the canal (a brook, a hairline tributary) is dug out to the same quayed canal
//   inside the core of a village or larger (not a band camp), flaring from its own bed over the last
//   ~km before 0.9 × the core radius: exactly where the cities layer keeps every building
//   RIVER_CANAL_HALF_KM + RIVER_QUAY_KM off any river centre line (layout.ts inCore), and only for towns
//   that layer plans with a canal (townCanalOk).
// Looks at the 3×3 mask cells around ll and counts only settlements that hold their own mask cell (the
// cell they lie in): no jumps at mask cell borders. quay (out): 1 where the canal has quays, 0 outside.
float townRiverHalfKm(vec2 ll, float fullHalf, out float quay) {
  quay = 0.0;
  if (uSettleClear <= 0.0) return fullHalf;
  vec2 g = vec2((ll.x + 180.0) / 360.0 * 2048.0, (90.0 - ll.y) / 180.0 * 1024.0);
  vec2 c = floor(g);
  vec2 km = vec2(max(0.05, cos(radians(ll.y))) * 111.195 * (360.0 / 2048.0), 111.195 * (180.0 / 1024.0));
  bool narrow = fullHalf > TK_CANAL_HALF_KM;
  float spare = fullHalf - TK_CANAL_HALF_KM;
  float ease0 = max(spare * TK_RIVER_EASE_PER_KM, TK_RIVER_EASE_KM);
  float h = fullHalf;
  for (int j = -1; j <= 1; j++) {
    for (int i = -1; i <= 1; i++) {
      vec2 cc = c + vec2(float(i), float(j));
      if (cc.y < 0.0 || cc.y > 1023.0) continue;
      vec4 t = texelFetch(tSettleClear, ivec2(int(mod(cc.x, 2048.0)), int(cc.y)), 0);
      if (t.a < 0.5) continue;
      // only a settlement that holds its OWN cell (it lies inside it) counts: that cell is in the 3×3
      // of every centre-line point within ~19 km, so a river narrows (or not) consistently all along;
      // a town whose cell a bigger disc took is skipped everywhere instead of in patches (hard steps)
      vec2 o = t.rg * 5.0 - 2.0;
      if (o.x < -0.02 || o.y < -0.02 || o.x > 1.02 || o.y > 1.02) continue;
      float d = length((cc + o - g) * km);
      float rClear = t.b * 255.0 / 4.0;
      float rc = townCoreKmFor(rClear);
      if (narrow) {
        float x = d - rc - TK_TOWN_MARGIN_KM;
        // a long, gentle taper (never a pinch at the town edge), kept inside the scanned mask cells
        // (the 3×3 scan only sees a town up to one mask cell away: ~17 km at 27°, ~10 km at 60°)
        float ease = min(ease0, max(1.5, min(TK_RIVER_EASE_MAX_KM, 0.97 * min(km.x, km.y)) - rc - TK_TOWN_MARGIN_KM));
        h = min(h, TK_CANAL_HALF_KM + spare * smoothstep(0.0, ease, x));
        quay = max(quay, 1.0 - smoothstep(-0.3, 0.9, x));
      } else {
        float r9 = 0.9 * rc;
        if (d >= r9 || townStageFor(rClear) < 0.5) continue;
        float w = 1.0 - smoothstep(r9 - min(1.2, 0.35 * rc), r9 - 0.05, d);
        if (w <= quay) continue;   // a nearer town already gives at least as much
        if (!townCanalOk(cc + o, rClear, km)) continue;
        quay = w;
        h = mix(fullHalf, TK_CANAL_HALF_KM, w);
      }
    }
  }
  quay *= uSettleClear;
  return mix(fullHalf, h, uSettleClear);
}
// 1 inside a town core (soft rim), 0 outside.
float townCoreAt(vec2 ll) {
  vec2 t = townAt(ll);
  if (t.y <= 0.0) return 0.0;
  float rc = townCoreKmFor(t.y);
  return uSettleClear * (1.0 - smoothstep(rc * 0.92, rc * 1.08 + 0.15, t.x));
}
`;
