/**
 * render-armies: FlagSpec → four floats for the standard shaders (docs/M2-SPEC.md §7.2 "heraldic
 * standard from the polity's FlagSpec: division + tinctures in a shader; charge as a simplified
 * silhouette; totemic pole + pennant before ~1500 a.S."). Also the GLSL that paints a flag from them,
 * shared by the miniature's cloth and the Atlas pin's pennant.
 *
 * Packing (every value < 2^24, exact in float32):
 *   x = division (0..14) + 16·hasCanton + 32·cantonTincture + 512·hasBorder + 1024·borderTincture
 *   y = t0 + 16·t1 + 256·t2 + 4096·hasArms + 8192·armsField   (FLAG_TINCTURES indices; t2 = t1 when absent)
 *   z = chargeClass (0..15) + 16·chargeTincture + 256·position (0..4) + 2048·(count − 1)
 *       + 8192·ordinaryKind (0 none, 1..9) + 131072·ordinaryTincture
 *   w = totemic (0/1)
 * M5 specs carry a procedural symbol (`charge.sym`); the shader draws its legacy look-alike glyph.
 */
import type { FlagGlyph, FlagSpec } from "../../sim/types";
import { FLAG_DIVISIONS, FLAG_TINCTURES } from "../../sim/types";

/** Simplified silhouettes the shader knows (0 = no charge). */
const GLYPH_CLASS: Record<FlagGlyph, number> = {
  sol: 1,
  olho: 1,
  anel: 12,
  gota: 13,
  solRaiado: 2,
  estrelaOito: 2,
  crescente: 3,
  onda: 4,
  ondas: 4,
  montanha: 5,
  picos: 5,
  arvore: 6,
  pinheiro: 6,
  espiga: 6,
  folha: 6,
  flor: 6,
  lotus: 6,
  concha: 7,
  peixe: 7,
  serpente: 7,
  cervo: 7,
  touro: 7,
  cavalo: 7,
  lobo: 7,
  urso: 7,
  escaravelho: 7,
  falcao: 8,
  coruja: 8,
  garca: 8,
  torre: 9,
  portal: 9,
  coroa: 10,
  lanca: 11,
  arco: 11,
  machado: 11,
  roda: 12,
  chama: 13,
  nascente: 13,
  veio: 13,
  chave: 14,
};
const POSITIONS = ["center", "canton", "chief", "fly", "hoist"] as const;
const ORDINARY_CODE: Record<string, number> = { pale: 1, fess: 2, bend: 3, bendSinister: 4, chevron: 5, twoBars: 6, twoPales: 7, orle: 8, pile: 9 };

export type PackedFlag = [number, number, number, number];

/** Pack a FlagSpec (null → a plain flag in the given fallback tincture). */
export function packFlag(f: FlagSpec | null | undefined, out: PackedFlag = [0, 0, 0, 0]): PackedFlag {
  if (!f) {
    out[0] = 0;
    out[1] = 2 + 16 * 1 + 256 * 1;
    out[2] = 0;
    out[3] = 0;
    return out;
  }
  const div = Math.max(0, FLAG_DIVISIONS.indexOf(f.division));
  const t = f.tinctures;
  const n = FLAG_TINCTURES.length;
  const t0 = (t[0] ?? 2) % n;
  const t1 = (t[1] ?? (t0 === 0 ? 2 : 0)) % n;
  const t2 = (t[2] ?? t1) % n;
  // a quartered union reads through its first two parents' fields
  let qa = t0;
  let qb = t1;
  if (f.quarters && f.quarters.length >= 2) {
    qa = (f.quarters[0].tinctures[0] ?? t0) % n;
    qb = (f.quarters[1].tinctures[0] ?? t1) % n;
  }
  const canton = f.canton ? 1 : 0;
  const ct = f.canton ? (f.canton.tinctures[0] ?? 0) % n : 0;
  out[0] = div + 16 * canton + 32 * ct + (f.border ? 512 + 1024 * (f.border.tincture % n) : 0);
  out[1] = (f.quarters ? qa : t0) + 16 * (f.quarters ? qb : t1) + 256 * t2;
  if (f.charge) {
    const cls = GLYPH_CLASS[f.charge.glyph] ?? 1;
    const pos = Math.max(0, POSITIONS.indexOf(f.charge.position));
    out[2] = cls + 16 * (f.charge.tincture % n) + 256 * pos + 2048 * (Math.max(1, Math.min(3, f.charge.count)) - 1);
  } else out[2] = 0;
  if (f.ordinary) out[2] += 8192 * (ORDINARY_CODE[f.ordinary.kind] ?? 0) + 131072 * (f.ordinary.tincture % n);
  out[3] = f.totemic ? 1 : 0;
  if (f.arms) out[1] += 4096 + 8192 * (f.arms.field % n);
  return out;
}

const tinctureTable = FLAG_TINCTURES.map((t) => `vec3(${(t.rgb[0] / 255).toFixed(4)}, ${(t.rgb[1] / 255).toFixed(4)}, ${(t.rgb[2] / 255).toFixed(4)})`).join(",\n  ");

/**
 * GLSL: `vec3 flagPaint(vec2 uv, vec4 packed, float aa, out float metal)` → LINEAR colour of the flag
 * at uv (x 0 hoist → 1 fly, y 0 bottom → 1 top). `metal` = 1 on gold/silver (the caller adds sheen).
 * Needs srgb2lin (COMMON_GLSL).
 */
export const FLAG_GLSL = /* glsl */ `
const vec3 TK_TINCT[${FLAG_TINCTURES.length}] = vec3[${FLAG_TINCTURES.length}](
  ${tinctureTable}
);
vec3 tinct(float i) { return srgb2lin(TK_TINCT[int(clamp(i, 0.0, ${FLAG_TINCTURES.length - 1}.0))]); }
float tinctMetal(float i) { return i < 1.5 ? 1.0 : 0.0; }
float fgBox(vec2 p, vec2 b) { vec2 d = abs(p) - b; return length(max(d, 0.0)) + min(max(d.x, d.y), 0.0); }
float fgSeg(vec2 p, vec2 a, vec2 b, float r) { vec2 pa = p - a, ba = b - a; float h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0); return length(pa - ba * h) - r; }
float fgTri(vec2 p, float w, float h) { p.x = abs(p.x); return max(p.y - h + p.x * (2.0 * h / w), -p.y - h); }
// Simplified charge silhouettes in a unit frame (|p| ≲ 0.5), negative inside.
float chargeSdf(vec2 p, float cls) {
  int c = int(cls + 0.5);
  if (c == 1) return length(p) - 0.42;
  if (c == 2) { float a = atan(p.y, p.x); return length(p) - (0.3 + 0.14 * smoothstep(-0.2, 1.0, cos(a * 8.0))); }
  if (c == 3) return max(length(p) - 0.44, -(length(p - vec2(0.17, 0.08)) - 0.36));
  if (c == 4) { float w1 = abs(p.y - 0.13 - 0.1 * sin(p.x * 9.0)) - 0.07; float w2 = abs(p.y + 0.15 - 0.1 * sin(p.x * 9.0)) - 0.07; return max(min(w1, w2), abs(p.x) - 0.48); }
  if (c == 5) return min(fgTri(p - vec2(-0.12, -0.05), 0.62, 0.32), fgTri(p - vec2(0.2, -0.13), 0.46, 0.24));
  if (c == 6) return min(fgBox(p - vec2(0.0, -0.28), vec2(0.05, 0.16)), length((p - vec2(0.0, 0.08)) * vec2(1.0, 0.85)) - 0.3);
  if (c == 7) return min(min(length((p - vec2(-0.05, -0.02)) * vec2(0.75, 1.3)) - 0.24, length(p - vec2(0.27, 0.12)) - 0.12),
                         min(fgSeg(p, vec2(-0.2, -0.1), vec2(-0.22, -0.36), 0.045), fgSeg(p, vec2(0.12, -0.1), vec2(0.14, -0.36), 0.045)));
  if (c == 8) return min(fgSeg(p, vec2(-0.44, 0.2), vec2(0.0, -0.08), 0.07), min(fgSeg(p, vec2(0.44, 0.2), vec2(0.0, -0.08), 0.07), length(p - vec2(0.0, -0.06)) - 0.11));
  if (c == 9) { float b = fgBox(p - vec2(0.0, -0.05), vec2(0.2, 0.34)); float cr = fgBox(vec2(mod(p.x + 0.2, 0.13) - 0.065, p.y - 0.34), vec2(0.035, 0.07)); b = min(b, max(cr, abs(p.x) - 0.21)); return max(b, -fgBox(p - vec2(0.0, -0.27), vec2(0.07, 0.12))); }
  if (c == 10) { vec2 q = p - vec2(0.0, -0.1); float band = fgBox(q, vec2(0.36, 0.08)); float pts = min(fgTri(q - vec2(-0.26, 0.2), 0.18, 0.16), min(fgTri(q - vec2(0.0, 0.24), 0.2, 0.2), fgTri(q - vec2(0.26, 0.2), 0.18, 0.16))); return min(band, pts); }
  if (c == 11) return min(fgSeg(p, vec2(-0.3, -0.36), vec2(0.24, 0.3), 0.05), fgTri((mat2(0.7071, -0.7071, 0.7071, 0.7071) * (p - vec2(0.26, 0.3))), 0.26, 0.15));
  if (c == 12) { float r = abs(length(p) - 0.34) - 0.06; float a = atan(p.y, p.x); float sp = abs(sin(a * 3.0)) * length(p) - 0.035; return min(r, max(sp, length(p) - 0.34)); }
  if (c == 13) { vec2 q = p - vec2(0.0, -0.1); return min(length(q) - 0.26, fgTri(q - vec2(0.0, 0.26), 0.36, 0.26)); }
  if (c == 14) return min(abs(length(p - vec2(-0.22, 0.0)) - 0.14) - 0.06, min(fgBox(p - vec2(0.12, 0.0), vec2(0.26, 0.045)), fgBox(p - vec2(0.3, -0.08), vec2(0.04, 0.08))));
  return 1.0;
}
vec3 flagPaint(vec2 uv, vec4 pk, float aa, out float metal) {
  float div = mod(pk.x, 16.0);
  float hasCanton = mod(floor(pk.x / 16.0), 2.0);
  float cantonT = mod(floor(pk.x / 32.0), 16.0);
  float hasBorder = mod(floor(pk.x / 512.0), 2.0);
  float borderT = floor(pk.x / 1024.0);
  float zc = mod(pk.z, 8192.0);
  float ordK = mod(floor(pk.z / 8192.0), 16.0);
  float ordT = floor(pk.z / 131072.0);
  float hasArms = mod(floor(pk.y / 4096.0), 2.0);
  float armsT = floor(pk.y / 8192.0);
  float t0 = mod(pk.y, 16.0), t1 = mod(floor(pk.y / 16.0), 16.0), t2 = mod(floor(pk.y / 256.0), 16.0);
  float x = uv.x, y = uv.y;
  float s = 0.0; // 0 → t0, 1 → t1, 2 → t2
  int d = int(div + 0.5);
  if (d == 1) s = step(0.5, x);
  else if (d == 2) s = step(y, 0.5);
  else if (d == 3) s = step(y, x);
  else if (d == 4) s = step(1.0, x + y);
  else if (d == 5) s = step(y, 0.62 - abs(x - 0.5) * 1.1);
  else if (d == 6) s = step(abs(x - 0.5), abs(y - 0.5));
  else if (d == 7) s = abs(step(0.5, x) - step(0.5, y));
  else if (d == 8) s = x < 0.333 ? 0.0 : x < 0.667 ? 1.0 : 2.0;
  else if (d == 9) s = y > 0.667 ? 0.0 : y > 0.333 ? 1.0 : 2.0;
  else if (d == 10) s = step(0.7, y);
  else if (d == 11) s = step(y, 0.3);
  else if (d == 12) s = 1.0 - step(0.13, min(min(x, 1.0 - x), min(y, 1.0 - y)));
  else if (d == 13) { float a = atan(y - 0.5, x - 0.5); s = mod(floor(a / 0.7854 + 8.0), 2.0); }
  else if (d == 14) s = step(y, 0.5 + 0.08 * sin(x * 14.0));
  float ti = s < 0.5 ? t0 : s < 1.5 ? t1 : t2;
  if (ordK > 0.5) {
    int ok = int(ordK + 0.5);
    float om = 0.0;
    if (ok == 1) om = step(abs(x - 0.5), 0.117);
    else if (ok == 2) om = step(abs(y - 0.5), 0.15);
    else if (ok == 3) om = step(abs(y - (1.0 - x)) * 0.707, 0.11);
    else if (ok == 4) om = step(abs(y - x) * 0.707, 0.11);
    else if (ok == 5) om = step(abs(y - (0.72 - abs(x - 0.5) * 1.1)), 0.11);
    else if (ok == 6) om = max(step(abs(y - 0.3), 0.07), step(abs(y - 0.7), 0.07));
    else if (ok == 7) om = max(step(abs(x - 0.35), 0.05), step(abs(x - 0.65), 0.05));
    else if (ok == 8) { float e = min(min(x, 1.0 - x), min(y, 1.0 - y)); om = step(0.1, e) * step(e, 0.17); }
    else if (ok == 9) om = step(0.2, y) * step(abs(x - 0.5), (y - 0.2) * 0.4);
    if (om > 0.5) ti = ordT;
  }
  if (hasCanton > 0.5 && x < 0.4 && y > 0.55) ti = cantonT;
  if (hasBorder > 0.5 && min(min(x, 1.0 - x) * 1.5, min(y, 1.0 - y)) < 0.08) ti = borderT;
  vec3 col = tinct(ti);
  metal = tinctMetal(ti);
  // M5 escutcheon (coat of arms) in the centre: its own field, gold rim, the charge on it.
  if (hasArms > 0.5) {
    vec2 sp = vec2((x - 0.5) * 1.5, y - 0.5);
    float sd = sp.y >= -0.04 ? max(abs(sp.x) - 0.24, sp.y - 0.32) : length(sp - vec2(0.0, -0.04)) - 0.24;
    if (sd < 0.0) {
      bool rim = sd > -0.03;
      ti = rim ? (armsT < 0.5 ? 7.0 : 0.0) : armsT;
      col = tinct(ti);
      metal = tinctMetal(ti);
    }
  }
  float cc = mod(zc, 16.0);
  if (cc > 0.5) {
    float ct = mod(floor(zc / 16.0), 16.0);
    float pos = hasArms > 0.5 ? 0.0 : mod(floor(zc / 256.0), 8.0);
    float cnt = hasArms > 0.5 ? 1.0 : floor(zc / 2048.0) + 1.0;
    // frame of the charge: centre and size by position
    vec2 c = pos < 0.5 ? vec2(0.5, 0.5) : pos < 1.5 ? vec2(0.2, 0.77) : pos < 2.5 ? vec2(0.5, 0.82) : pos < 3.5 ? vec2(0.72, 0.5) : vec2(0.24, 0.5);
    float sz = hasArms > 0.5 ? 0.32 : pos < 0.5 ? 0.56 : pos < 2.5 ? 0.3 : 0.42;
    float dmin = 1.0;
    for (int k = 0; k < 3; k++) {
      if (float(k) >= cnt) break;
      float off = (float(k) - (cnt - 1.0) * 0.5);
      vec2 ck = c + (pos > 1.5 && pos < 2.5 ? vec2(off * 0.26, 0.0) : vec2(0.0, -off * 0.3));
      float sk = cnt > 1.5 ? sz * 0.6 : sz;
      vec2 q = (vec2(x, y) - ck) * vec2(1.6, 1.0) / sk;
      dmin = min(dmin, chargeSdf(q, cc) * sk);
    }
    float m = 1.0 - smoothstep(-aa, aa, dmin);
    // a charge on its own tincture would vanish: fall back to a metal/colour contrast
    float useT = abs(ct - ti) < 0.5 ? (tinctMetal(ti) > 0.5 ? 7.0 : 0.0) : ct;
    col = mix(col, tinct(useT), m);
    metal = mix(metal, tinctMetal(useT), m);
  }
  return col;
}
`;
