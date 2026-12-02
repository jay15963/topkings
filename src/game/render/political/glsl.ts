/**
 * render-political's terrain chunk (docs/M1-SPEC.md §6, GDD §3 "Fronteiras de tinta viva"). Compiled INTO
 * the terrain fragment shader after WORLD_GLSL (which declares tSimField, tSimPalette, tPoliticalA/B,
 * uPolitical, uMapMode, uPoliticalParams and simCell/simOwnerAt/simPolityColor/gessoAt).
 *
 * Contract (signatures fixed by the architect):
 *   vec3 politicalAlbedo(vec3 col, vec2 ll, vec2 xz, float kmpp, float land)   — before lighting
 *   vec3 politicalLit(vec3 lit, vec2 ll, vec2 xz, float kmpp, float land, float day) — after lighting
 * Both return their input unchanged while uPolitical = 0 (the default).
 *
 * Data (written by ./passes.ts and ./index.ts):
 *   tSimField  RGBA8 NEAREST: owner R+256G, B = ctrl, A = FIELD_FLAG bits (1 contested, 64 unrest).
 *   tSimPalette RGBA8 NEAREST 256×256: polity sRGB (eased, map-mode aware); A = war index 1..254 of a
 *               belligerent (255 at peace, 0 dead). Rows 247..254 = war matrix + player id (./palette.ts).
 *   tPoliticalA RGBA8 LINEAR: R = border distance km / PL_DIST_KM (jump flood), G = wet-edge glow,
 *               B = transfer colour progress (0 old → 1 new), A = transfer line / front progress.
 *   tPoliticalB RGBA8 NEAREST: R+256G = owner before the latest transfer, B = slot (1..8 stamp,
 *               9..16 crack, 0 none), A = land fraction of the cell.
 *   uPoliticalParams: x = selected polity id (0 none), y = selection strength 0..1 (eased),
 *                     z = gold-heat amount of the Lume map mode 0..1, w = interior wash multiplier.
 *
 * Look: soft contours from bilinear owner weights over a low-frequency domain warp (world-anchored, so
 * borders wobble like a hand-inked line and never swim), watercolour wash that is pale and paper-like
 * inside and pools pigment in the 0–8 px band at the border (and at the coast), edge darkening, paper
 * granulation, an ink line 1.5–2.5 px, hatching on contested land, a 5 s wet glow on newly gained land,
 * an ember pulse where a basin is fermenting (prenúncio), the crack racing along a new border with a
 * glowing fissure, the stamp's ink front spreading over the merged basin.
 * M2a: the player's realm wears a thin gold-leaf inner border (a hair inside its ink line and its coast,
 * catching the light); shared borders of two realms at war become a vermilion front: a wider ink stroke
 * with embers drifting along it, a slow breathing glow and a scorched band on both banks. M2a-2: occupied
 * land wears bold diagonal stripes in the occupier's colour (tSimOccupation, ./occupation.ts) with a wet
 * shimmer when newly taken; ravaged land is desaturated and scorched. Emissive parts are computed in
 * politicalAlbedo and added in politicalLit (shared through file-scope globals).
 */
const PL_DIST_KM = "600.0";

export const POLITICAL_TERRAIN_GLSL = /* glsl */ `
// ---------------- render-political ----------------
#define PL_CELL_KM (TK_R * TK_PI / 512.0)
vec3 plEmit = vec3(0.0);
float plLine = 0.0;   // ink line coverage (politicalLit lifts it a little by moonlight)

ivec2 plWrapCell(ivec2 c) { int x = c.x % 1024; if (x < 0) x += 1024; return ivec2(x, clamp(c.y, 0, 511)); }
vec3 plColLin(float id) { return srgb2lin(simPolityColor(id).rgb); }
float plFlag(int bits, int m) { return (bits & m) != 0 ? 1.0 : 0.0; }

// ---- M2a war state (palette alpha + matrix rows, see ./palette.ts setWar) ----
#define PL_WAR_ROW 247
float plWarIdx(float id) {
  if (id <= 0.0 || id >= float(PL_WAR_ROW * 256)) return 0.0;
  float a = floor(simPolityColor(id).a * 255.0 + 0.5);
  return a > 0.5 && a < 254.5 ? a : 0.0;
}
bool plAtWar(float a, float b) {
  float ia = plWarIdx(a);
  float ib = plWarIdx(b);
  if (ia == 0.0 || ib == 0.0) return false;
  int t = int(ia) * 8 + (int(ib) >> 5);
  vec4 v = texelFetch(tSimPalette, ivec2(t & 255, PL_WAR_ROW + (t >> 8)), 0);
  int bit = int(ib) & 31;
  int ch = bit >> 3;
  float byteF = ch == 0 ? v.r : ch == 1 ? v.g : ch == 2 ? v.b : v.a;
  return ((int(byteF * 255.0 + 0.5) >> (bit & 7)) & 1) == 1;
}
float plPlayer() {
  vec4 v = texelFetch(tSimPalette, ivec2(0, PL_WAR_ROW), 0);
  return floor(v.r * 255.0 + 0.5) + 256.0 * floor(v.g * 255.0 + 0.5);
}

// OKLab (linear sRGB in/out).
vec3 plOklab(vec3 c) {
  c = max(c, vec3(0.0));
  float l = 0.4122214708 * c.r + 0.5363325363 * c.g + 0.0514459929 * c.b;
  float m = 0.2119034982 * c.r + 0.6806995451 * c.g + 0.1073969566 * c.b;
  float s = 0.0883024619 * c.r + 0.2817188376 * c.g + 0.6299787005 * c.b;
  l = pow(l, 1.0 / 3.0); m = pow(m, 1.0 / 3.0); s = pow(s, 1.0 / 3.0);
  return vec3(0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
              1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
              0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s);
}
vec3 plOklabToLin(vec3 o) {
  float l = o.x + 0.3963377774 * o.y + 0.2158037573 * o.z;
  float m = o.x - 0.1055613458 * o.y - 0.0638541728 * o.z;
  float s = o.x - 0.0894841775 * o.y - 1.2914855480 * o.z;
  l = l * l * l; m = m * m * m; s = s * s * s;
  return max(vec3(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
                 -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
                 -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s), vec3(0.0));
}
// Realm wash ("colour" blend in OKLab): the terrain keeps its luminance (relief, light, forests) while its
// chroma plane is pulled toward the realm hue at a fixed, moderate chroma (0.085 inside, ~0.12 where the
// pigment pools at the border). The pull is strong enough that a complementary terrain never ends grey.
// 0..1: how much a realm colour (linear) sits in the maquete's water hues (teal → blue, OKLCH ~183–273°)
float plWaterK(vec3 Clin) {
  vec3 o = plOklab(Clin);
  float h = degrees(atan(o.z, o.y));
  h += h < 0.0 ? 360.0 : 0.0;
  return (1.0 - smoothstep(25.0, 45.0, abs(h - 228.0))) * smoothstep(0.03, 0.06, length(o.yz));
}
// waterCut 0..1: a water-hued realm's pigment band is laid thinner (else, once the interior wash recedes at
// close zoom, a blue band along the border on sand reads as a lake shore)
vec3 plWash(vec3 col, vec3 C, float a, float pool, float rim, float wet, float waterCut) {
  vec3 t = plOklab(col);
  vec3 r = plOklab(C);
  float cr = length(r.yz);
  vec2 dir = cr > 1e-4 ? r.yz / cr : vec2(0.0);
  float target = mix(0.085, mix(0.12, 0.065, waterCut), pool) + 0.025 * wet;
  float k = clamp(a * 1.2, 0.0, 0.94);
  // camouflage guard: a realm whose hue matches the ground under it (an ochre realm on desert sand, a green
  // one on forest) would vanish — there the pigment is laid richer and a touch deeper, so it still reads
  // as a wash on the land
  float tc = length(t.yz);
  float same = cr > 1e-4 && tc > 1e-4 ? dot(t.yz / tc, dir) : 0.0;
  float camo = smoothstep(0.72, 0.95, same) * smoothstep(0.02, 0.05, tc);
  target *= 1.0 + 0.7 * camo;
  vec2 ab = mix(t.yz, dir * target, k);
  // chroma floor: a complementary terrain/realm pair would cancel to grey — keep the blend's chroma
  float cFloor = min(mix(length(t.yz), target, k), target) * 0.92;
  float cl = length(ab);
  vec2 abDir = normalize(ab + dir * 0.02 + vec2(1e-6));
  ab = abDir * max(cl, cFloor);
  float L = t.x;
  L = mix(L, clamp(r.x, L - 0.05, L + 0.04), 0.15 * k);       // a whisper of the pigment's value
  L -= (0.04 * pool + 0.03 * rim + 0.03 * wet) * k;           // pooled pigment / granulation edge
  L -= 0.045 * camo * k;                                      // camouflaged: a deeper glaze
  L = max(L, t.x - 0.05 - 0.02 * wet - 0.045 * camo);
  return plOklabToLin(vec3(L, ab));
}

// Paper grain ~3 CSS px, world-anchored, crossfaded between power-of-two octaves (never swims on zoom).
float plGrain(vec2 xz, float kmpp, int seed) {
  float l = log2(22.0 / max(3.0 * kmpp, 1e-3));
  float l0 = floor(l);
  float t = l - l0;
  float a = worldNoise(xz, exp2(clamp(l0, -4.0, 12.0)), seed);
  float b = worldNoise(xz, exp2(clamp(l0 + 1.0, -4.0, 12.0)), seed + 3);
  return mix(a, b, t);
}

// Diagonal hatching ~7 px apart (power-of-two spacing in km crossfaded): 0..1 line coverage.
float plHatch(vec2 xz, float kmpp) {
  float target = 6.0 * kmpp;
  float l = log2(max(target, 1e-3));
  float l0 = floor(l);
  float t = l - l0;
  float u = (xz.x - xz.y) * 0.7071;
  float acc = 0.0;
  for (int k = 0; k < 2; k++) {
    float s = exp2(l0 + float(k));
    float wf = clamp(1.1 * kmpp / s, 0.05, 0.45);
    float aa = clamp(0.8 * kmpp / s, 0.02, 0.3);
    float q = abs(fract(u / s) - 0.5) * 2.0;
    float line = 1.0 - smoothstep(wf - aa, wf + aa, 1.0 - q);
    acc += line * (k == 0 ? 1.0 - t : t);
  }
  return acc;
}

vec3 politicalAlbedo(vec3 col, vec2 ll, vec2 xz, float kmpp, float land) {
  plEmit = vec3(0.0);
  plLine = 0.0;
  float vis = uPolitical * (1.0 - gessoAt(ll));
  if (vis <= 0.002 || land <= 0.002) return col;

  // ---- soft contour: bilinear owner weights over a world-anchored domain warp (in cells) ----
  vec2 warp = (vec2(worldNoise(xz, 0.25, 401), worldNoise(xz, 0.25, 409)) - 0.5) * 1.15;
  warp += (vec2(worldNoise(xz, 2.0, 419), worldNoise(xz, 2.0, 421)) - 0.5) * 0.34 * smoothstep(24.0, 5.0, kmpp);
  warp += (vec2(worldNoise(xz, 16.0, 431), worldNoise(xz, 16.0, 433)) - 0.5) * 0.07 * smoothstep(2.5, 0.5, kmpp);
  vec2 p = lonLatToUv(ll) * vec2(1024.0, 512.0) - 0.5 + warp;
  vec2 ip = floor(p);
  vec2 f = p - ip;
  ivec2 i0 = ivec2(ip);

  float ow[4]; float bw[4]; float wt[4]; float ct[4]; int fl[4]; vec4 bb[4]; vec4 oc[4];
  for (int k = 0; k < 4; k++) {
    ivec2 c = plWrapCell(i0 + ivec2(k & 1, k >> 1));
    vec4 fv = texelFetch(tSimField, c, 0);
    oc[k] = uOccupation > 0.5 ? texelFetch(tSimOccupation, c, 0) : vec4(0.0);
    ow[k] = floor(fv.r * 255.0 + 0.5) + 256.0 * floor(fv.g * 255.0 + 0.5);
    ct[k] = fv.b;
    fl[k] = int(fv.a * 255.0 + 0.5);
    bb[k] = texelFetch(tPoliticalB, c, 0);
    bw[k] = ((k & 1) == 1 ? f.x : 1.0 - f.x) * ((k >> 1) == 1 ? f.y : 1.0 - f.y);
    bool sea = ow[k] == 0.0 && bb[k].a < 0.5;
    wt[k] = sea ? 0.0 : bw[k];
  }
  float sumW = wt[0] + wt[1] + wt[2] + wt[3];
  if (sumW < 1e-4) {
    // a land pixel whose 4 nearest cells are all sea (islands, capes, ragged coasts): borrow the owner of
    // the nearest land cell in the 4x4 ring so the coloured land follows the real coastline, never the
    // sim-cell staircase. Each of the 4 slots takes one candidate (no border is drawn: same owner).
    float bestD = 1e9; float bestO = 0.0; vec4 bestF = vec4(0.0); vec4 bestB = vec4(0.0);
    for (int j = 0; j < 16; j++) {
      ivec2 o = ivec2(j & 3, j >> 2) - ivec2(1);
      ivec2 c = plWrapCell(i0 + o);
      vec4 pb = texelFetch(tPoliticalB, c, 0);
      vec4 fv = texelFetch(tSimField, c, 0);
      float id = floor(fv.r * 255.0 + 0.5) + 256.0 * floor(fv.g * 255.0 + 0.5);
      if (id == 0.0 && pb.a < 0.5) continue;
      float d = length(vec2(o) - f);
      if (d < bestD) { bestD = d; bestO = id; bestF = fv; bestB = pb; }
    }
    if (bestD > 2.2) return col;
    for (int k = 0; k < 4; k++) {
      ow[k] = bestO; ct[k] = bestF.b; fl[k] = int(bestF.a * 255.0 + 0.5); bb[k] = bestB; oc[k] = vec4(0.0);
      wt[k] = 0.25; bw[k] = 0.25;
    }
    sumW = 1.0;
  }

  // top and second owner by summed weight
  float top = -1.0, topW = -1.0, sec = -1.0, secW = -1.0;
  for (int k = 0; k < 4; k++) {
    if (wt[k] <= 0.0) continue;
    float W = 0.0;
    for (int j = 0; j < 4; j++) W += ow[j] == ow[k] ? wt[j] : 0.0;
    if (W > topW + 1e-5 || (abs(W - topW) <= 1e-5 && ow[k] < top)) { top = ow[k]; topW = W; }
  }
  for (int k = 0; k < 4; k++) {
    if (wt[k] <= 0.0 || ow[k] == top) continue;
    float W = 0.0;
    for (int j = 0; j < 4; j++) W += ow[j] == ow[k] ? wt[j] : 0.0;
    if (W > secW) { sec = ow[k]; secW = W; }
  }

  // ---- distance to the border, scene km: analytic near it (bilinear margin field), jump flood beyond ----
  float kx = PL_CELL_KM;
  float ky = PL_CELL_KM * pattersonDY(radians(ll.y));
  float dLocal = 1e6;
  if (sec >= 0.0) {
    float v[4];
    for (int k = 0; k < 4; k++) v[k] = (ow[k] == top || wt[k] <= 0.0) ? 1.0 : ow[k] == sec ? -1.0 : 0.0;
    float m = bw[0] * v[0] + bw[1] * v[1] + bw[2] * v[2] + bw[3] * v[3];
    float gx = (1.0 - f.y) * (v[1] - v[0]) + f.y * (v[3] - v[2]);
    float gy = (1.0 - f.x) * (v[2] - v[0]) + f.x * (v[3] - v[1]);
    float g = length(vec2(gx / kx, gy / ky));
    dLocal = max(m, 0.0) / max(g, 1e-6);
  }
  vec2 uvA = (p + 0.5) / vec2(1024.0, 512.0);
  vec4 ia = texture(tPoliticalA, uvA);
  float dKm = min(dLocal, ia.r * ${PL_DIST_KM});
  float dPx = dKm / max(kmpp, 1e-4);

  // flags (bilinear over land cells)
  float contested = 0.0, unrest = 0.0, ctrlTop = 0.0;
  for (int k = 0; k < 4; k++) {
    contested += wt[k] * plFlag(fl[k], 1);
    unrest += wt[k] * plFlag(fl[k], 64);
    ctrlTop += ow[k] == top ? wt[k] * ct[k] : 0.0;
  }
  contested /= sumW;
  unrest /= sumW;
  ctrlTop /= max(topW, 1e-4);

  // Culturas map mode: the layer swaps in a culture-tagged field (A bits core|frontier = 6 both set, a pair
  // the sim never writes together; bit 128 is FIELD_FLAG.ravaged since M2a) whose B channel holds the
  // index (1..255) of a MINORITY culture on that cell (cell culture != the owner's culture; 0 = none);
  // ctrl is not carried there. The minority colour sits in palette row 255 (texel 65280 + index).
  float minW = 0.0; float minIdx = 0.0;
  bool cultTagged = (fl[0] & 6) == 6 || (fl[1] & 6) == 6 || (fl[2] & 6) == 6 || (fl[3] & 6) == 6;
  if (cultTagged) {
    ctrlTop = 1.0;
    float bestMw = 0.0;
    for (int k = 0; k < 4; k++) {
      float ix = floor(ct[k] * 255.0 + 0.5);
      if (ix <= 0.0 || ow[k] != top) continue;
      float W = 0.0;
      for (int j = 0; j < 4; j++) W += (ow[j] == top && floor(ct[j] * 255.0 + 0.5) == ix) ? wt[j] : 0.0;
      if (W > bestMw) { bestMw = W; minIdx = ix; }
    }
    minW = bestMw / max(topW, 1e-4);
  }

  // transfer in progress on the top owner's cells (old owner + slot)
  float slot = 0.0, oldId = 0.0, slotAny = 0.0, oldAny = 0.0;
  for (int k = 0; k < 4; k++) {
    float s = floor(bb[k].b * 255.0 + 0.5);
    float o = floor(bb[k].r * 255.0 + 0.5) + 256.0 * floor(bb[k].g * 255.0 + 0.5);
    if (slot == 0.0 && s > 0.0 && ow[k] == top) { slot = s; oldId = o; }
    if (slotAny == 0.0 && s > 0.0) { slotAny = s; oldAny = o; }
  }
  bool crack = slot > 8.0;
  bool crackAny = slotAny > 8.0;
  float colP = slot > 0.0 ? smoothstep(0.0, 1.0, ia.b) : 1.0;
  float lineP = slotAny > 0.0 ? ia.a : 1.0;
  float colAny = slotAny > 0.0 ? smoothstep(0.0, 1.0, ia.b) : 1.0;

  float zoomK = smoothstep(9000.0, 1200.0, uWidthKm);   // 0 Atlas … 1 Campo
  // GDD §2 (2026-11-29): at close zoom the realm colour recedes to the border — the interior wash fades
  // out from late Campanha into Campo so the ground shows its real terrain; only the ink line and a soft
  // pigment band just inside the border remain.
  float closeK = 1.0 - smoothstep(700.0, 2600.0, uWidthKm);   // 0 Atlas/Campanha … 1 Campo
  float interior = 1.0 - closeK;
  // political paint never lies on water: fade it on the shore (land mask + a pixel or so of beach)
  float shore = smoothstep(0.35, 1.0, land) * smoothstep(-0.2, 0.6, coastSdfKm(ll) / max(kmpp, 1e-4));
  vec3 ink = srgb2lin(vec3(0.17, 0.115, 0.09));
  float sel = uPoliticalParams.x > 0.0 && (top == uPoliticalParams.x || sec == uPoliticalParams.x) ? uPoliticalParams.y : 0.0;
  vec3 gold = srgb2lin(vec3(1.0, 0.80, 0.38));

  if (top > 0.0) {
    vec3 C = plColLin(top);
    C = max(mix(vec3(tkLuma(C)), C, 1.25), vec3(0.0));   // watercolour pigment reads a touch richer than the swatch
    // ---- minority culture patch (Culturas): a soft painted blob of its own colour, feathered by the
    // world-anchored wash noise, with pigment pooling just inside its edge like a second wash laid over ----
    float minPatch = 0.0;
    if (minIdx > 0.0) {
      float fe = worldFbm(xz, 1.5, 503) - 0.5;
      float fe2 = worldNoise(xz, 6.0, 509) - 0.5;
      float mv = minW + 0.34 * fe + 0.12 * fe2 * smoothstep(12.0, 3.0, kmpp);
      minPatch = smoothstep(0.30, 0.62, mv);
      vec3 Cm = plColLin(65280.0 + minIdx);
      Cm = max(mix(vec3(tkLuma(Cm)), Cm, 1.35), vec3(0.0));
      C = mix(C, Cm, minPatch * clamp(1.0 - abs(uMapMode - 1.0), 0.0, 1.0));
      minPatch *= clamp(1.0 - abs(uMapMode - 1.0), 0.0, 1.0);
    }
    float oldPaint = 1.0;
    if (slot > 0.0) {
      vec3 Cold = oldId > 0.0 ? plColLin(oldId) : C;
      oldPaint = oldId > 0.0 ? 1.0 : colP;   // land that was unowned fades in
      C = mix(Cold, C, colP);
    }
    // ---- watercolour wash (OKLab: keep the terrain's luminance/relief, turn its hue toward the realm's) ----
    float bandPx = mix(8.0, 13.0, closeK);
    float pool = 1.0 - clamp(dPx / bandPx, 0.0, 1.0);
    pool = pool * pool * (1.6 - 0.6 * pool);
    pool *= smoothstep(0.3, 0.7, ia.a);   // during a transfer, pigment pools only where the crack / ink front has arrived
    float rim = smoothstep(0.6, 1.6, dPx) * (1.0 - smoothstep(2.2, 4.5, dPx)) * smoothstep(0.3, 0.7, ia.a);
    float coastPx = max(coastSdfKm(ll), 0.0) / max(kmpp, 1e-4);
    float coastPool = (1.0 - smoothstep(0.0, 6.0, coastPx)) * 0.55 * interior * interior;
    float wash = worldFbm(xz, 0.5, 451);
    float grain = plGrain(xz, kmpp, 457);
    float aIn = mix(0.66, 0.4, zoomK) * (uPoliticalParams.w > 0.0 ? uPoliticalParams.w : 1.0);
    // soft inner band (~40 px) that survives the close-zoom fade, feathered by the wash noise
    float inner = 1.0 - smoothstep(bandPx * 0.6, bandPx * (3.2 + 1.6 * wash), dPx);
    aIn *= mix(1.0, 0.55 * inner, closeK);
    float a = aIn * (0.8 + 0.4 * wash) + 0.45 * max(pool, coastPool) + 0.15 * rim;
    // the minority blob is laid as a richer wash (it must read at Atlas zoom and survive the close-zoom
    // fade) with a darker tide-line where its pigment dried
    float minEdge = minPatch * (1.0 - minPatch) * 4.0;
    a = max(a, minPatch * (0.62 + 0.18 * wash)) + 0.22 * minEdge;
    a *= mix(0.65, 1.0, smoothstep(0.04, 0.4, ctrlTop));           // the ink thins at the frontier
    a *= 0.85 + 0.3 * grain;
    // the stamp's wet front: darker pigment riding the edge of the spreading ink
    float ring = slot > 0.0 && !crack ? lineP * (1.0 - colP) * 4.0 : 0.0;
    a += 0.35 * clamp(ring, 0.0, 1.0);
    a = clamp(a, 0.0, 0.95) * vis * oldPaint * shore;
    float wet = ia.g * ia.g;
    float waterCut = plWaterK(C) * (0.35 + 0.65 * closeK);
    col = plWash(col, C, a, max(pool, 0.7 * minEdge), rim * (0.6 + 0.8 * grain), wet, waterCut);

    // ---- M2a-2 ravaged land (FIELD_FLAG.ravaged = 128; dev fake: occupation A bit 1): desaturated and
    // scorched — grey ash glaze, burnt blotches feathered by world noise, a faint ember breath ----
    float rav = 0.0;
    for (int k = 0; k < 4; k++) {
      int oa = int(oc[k].a * 255.0 + 0.5);
      rav += ow[k] == top && (plFlag(fl[k], 128) > 0.0 || (oa & 2) != 0) ? wt[k] : 0.0;
    }
    rav = smoothstep(0.25, 0.75, rav / max(topW, 1e-4) + 0.25 * (worldFbm(xz, 1.0, 601) - 0.5));
    if (rav > 0.0) {
      float rk = rav * vis * shore;
      vec3 ash = vec3(tkLuma(col));
      float scorch = smoothstep(0.45, 0.75, worldFbm(xz, 3.0, 607) + 0.25 * worldNoise(xz, 6.0, 611));
      col = mix(col, ash * vec3(0.92, 0.86, 0.80), 0.7 * rk);
      col = mix(col, srgb2lin(vec3(0.16, 0.11, 0.08)), scorch * 0.55 * rk);
      float eb = 0.5 + 0.5 * sin(uAnimTime * 1.6 + worldNoise(xz, 2.0, 613) * 6.2832);
      plEmit += vec3(1.0, 0.33, 0.08) * scorch * smoothstep(0.6, 1.0, eb) * 0.06 * rk;
    }

    // ---- M2a-2 occupation: bold diagonal stripes in the occupier's colour over the owner's wash ----
    float occW = 0.0; float occId = 0.0; float occBest = 0.0; vec4 occTx = vec4(0.0);
    for (int k = 0; k < 4; k++) {
      float oid = floor(oc[k].r * 255.0 + 0.5) + 256.0 * floor(oc[k].g * 255.0 + 0.5);
      if (oid <= 0.0 || oid == ow[k] || ow[k] != top) continue;
      occW += wt[k];
      if (wt[k] > occBest) { occBest = wt[k]; occId = oid; occTx = oc[k]; }
    }
    occW /= max(topW, 1e-4);
    if (occId > 0.0) {
      float ok = smoothstep(0.38, 0.62, occW + 0.22 * (worldNoise(xz, 0.8, 617) - 0.5)) * vis * shore;
      vec3 Co = plColLin(occId);
      Co *= 0.82;   // laid as a denser ink of the occupier's own swatch (no chroma boost: ochre stays ochre)
      // world-anchored bold stripes (~14 px apart, ~40 % duty, power-of-two spacing crossfaded so they never
      // swim on zoom) on the other diagonal than the contested hatch, with a slight hand wobble
      vec2 hx = xz + (vec2(worldNoise(xz, 3.0, 619), worldNoise(xz, 3.0, 623)) - 0.5) * 2.0 * kmpp;
      float sl = log2(max(14.0 * kmpp, 1e-3));
      float sl0 = floor(sl);
      float su = (hx.x + hx.y) * 0.7071;
      float st = 0.0;
      for (int k = 0; k < 2; k++) {
        float sp = exp2(sl0 + float(k));
        float q = abs(fract(su / sp) - 0.5) * 2.0;                       // 0 stripe centre … 1 gap centre
        float aa = clamp(1.2 * kmpp / sp, 0.02, 0.3);
        st += (1.0 - smoothstep(0.4 - aa, 0.4 + aa, q)) * (k == 0 ? 1.0 - (sl - sl0) : sl - sl0);
      }
      st *= 0.8 + 0.2 * worldNoise(xz, 7.0, 629);                      // dry-brush density along the stroke
      // pigment laid as paint, not a hue shift: keeps the occupier's own colour (ochre stays ochre), with
      // the terrain's relief showing through
      float lum = tkLuma(col);
      vec3 striped = Co * mix(0.8, 1.1, clamp(lum / max(tkLuma(Co), 0.02), 0.0, 1.0));
      col = mix(col, striped, st * ok * 0.82);
      // between the stripes a faint glaze of the occupier, so the patch reads at Atlas zoom
      col = mix(col, Co * 0.9, 0.12 * ok * (1.0 - st));
      // a thin ink rim where the occupied patch ends
      float rimO = ok * (1.0 - ok) * 4.0;
      col = mix(col, ink, 0.25 * rimO);
      // newly occupied: a wet shimmer runs along the stripes for ~3 s
      int oa = int(occTx.a * 255.0 + 0.5);
      if ((oa & 1) != 0) {
        float age = mod(uAnimTime * 8.0 - floor(occTx.b * 255.0 + 0.5) + 512.0, 256.0) / 8.0;
        float fr = 1.0 - smoothstep(0.0, 3.0, age);
        float sweep = 0.5 + 0.5 * sin((xz.x - xz.y) / max(kmpp * 22.0, 1e-3) - uAnimTime * 5.0);
        plEmit += (Co * 0.9 + vec3(0.25, 0.2, 0.1)) * st * ok * fr * (0.35 + 0.65 * sweep) * 0.9;
      }
    }

    // ---- contested hatch ----
    float hatch = plHatch(xz + (vec2(worldNoise(xz, 4.0, 461), worldNoise(xz, 4.0, 463)) - 0.5) * 6.0 * kmpp, kmpp);
    float hc = smoothstep(0.2, 0.55, contested) * hatch * 0.85 * vis * shore * mix(1.0, 0.2 + 0.6 * inner, closeK);
    col = mix(col, mix(ink, C * 0.4, 0.45), hc);

    // ---- emissive bits (added after lighting) ----
    float edgeW = 1.0 - smoothstep(0.0, 12.0, dPx);
    plEmit += (C * 0.7 + vec3(0.10, 0.08, 0.05)) * wet * (0.2 * interior + 0.8 * edgeW) * 0.55 * vis * shore;
    float pulse = 0.5 + 0.5 * sin(uAnimTime * 2.1 + worldNoise(xz, 1.0, 491) * 6.2832);
    plEmit += vec3(1.0, 0.30, 0.09) * smoothstep(0.2, 0.7, unrest) * (0.025 + 0.09 * pulse) * (0.35 * mix(interior, inner, 0.5) + 0.65 * pool) * vis * shore;
    plEmit += C * clamp(ring, 0.0, 1.0) * 0.35 * vis;
    if (uPoliticalParams.z > 0.0) {
      // Lume mode: gold heat breathes on the land of Lume-rich polities (palette already gold-ramped)
      float heat = smoothstep(0.35, 0.9, tkLuma(C) * 1.6) * uPoliticalParams.z;
      plEmit += gold * heat * (0.05 + 0.05 * pulse) * (0.4 * mix(interior, inner, 0.5) + 0.6 * pool) * vis * shore;
    }
  }

  // ---- M2a: the player's realm, a thin gold-leaf inner border (a hair inside its ink line and coast) ----
  float player = plPlayer();
  if (player > 0.0 && top == player) {
    float gc = mix(3.1, 3.6, closeK);                                     // px inside the border line
    float gw = 0.6 + 0.25 * worldNoise(xz, 2.0, 541) + 0.25 * (1.0 - zoomK);   // half width px (beaten leaf)
    float gB = 1.0 - smoothstep(gw - 0.35, gw + 0.35, abs(dPx - gc));
    float coastPxG = max(coastSdfKm(ll), 0.0) / max(kmpp, 1e-4);
    float gC = (1.0 - smoothstep(gw - 0.35, gw + 0.35, abs(coastPxG - gc - 0.6))) * 0.8;
    float leaf = max(gB, gC) * (0.72 + 0.28 * worldNoise(xz, 6.0, 547));  // leaf laid in flakes
    leaf *= smoothstep(0.3, 0.7, ia.a) * vis * shore;
    vec3 leafCol = srgb2lin(vec3(1.0, 0.84, 0.42));
    col = mix(col, leafCol, leaf * 0.95);
    // the leaf catches the light: a glint sweeping with device tilt / pointer and a slow breath
    float glint = pow(0.5 + 0.5 * sin(dot(xz, vec2(0.0021, 0.0013)) * 6.0 + uGyro.x * 3.0 + uGyro.y * 2.0 + uRealTime * 0.35), 6.0);
    plEmit += gold * leaf * (0.20 + 0.6 * glint);
  }

  // ---- ink line 1.5–2.5 px (both sides of the border draw their half) ----
  if (top > 0.0 || sec > 0.0) {
    float halfW = mix(0.75, 1.25, worldNoise(xz, 1.0, 471)) + 0.9 * sel;
    float aa = 0.65;
    float line = 1.0 - smoothstep(halfW - aa * 0.5, halfW + aa * 0.5, dPx);
    line *= 0.78 + 0.22 * worldNoise(xz, 8.0, 479);                      // dry-brush density
    if (top <= 0.0) line *= sec >= 0.0 ? 1.0 : 0.0;                       // unowned side: only next to a polity
    vec3 lineCol = ink;
    if (top > 0.0) {
      vec3 Ci = plColLin(top);
      // water-hued realms keep a plain dark ink line (a blue line on sand reads as a shoreline)
      lineCol = mix(ink, Ci / max(max(Ci.r, max(Ci.g, Ci.b)), 0.05) * 0.16, mix(0.55, 0.15, plWaterK(Ci)));
    }
    // a new border during a crack exists only where the crack has reached
    float crackVis = 0.0;
    if (crackAny && (sec == oldAny || top == oldAny)) {
      crackVis = smoothstep(0.35, 0.65, lineP);
      line *= crackVis;
      // a jagged fracture of dark ink, torn wide while it races, with paper-tear light leaking from its core
      float tear = 1.0 - colAny;
      float jag = 0.55 + 1.1 * worldNoise(xz, 5.0 * kmpp, 487) + 0.5 * worldNoise(xz, 1.7 * kmpp, 489);
      float wHalf = halfW * (1.0 + 2.4 * tear) * jag;
      float fracture = (1.0 - smoothstep(wHalf - 0.45, wHalf + 0.45, dPx)) * crackVis;
      line = max(line, fracture);
      float core = 1.0 - smoothstep(0.0, max(wHalf * 0.42, 0.5), dPx);
      plEmit += vec3(1.6, 1.15, 0.62) * core * crackVis * tear * 2.2 * vis;
      // light bleeding out of the tear onto both banks
      plEmit += vec3(1.0, 0.62, 0.3) * (1.0 - smoothstep(wHalf, wHalf + 7.0, dPx)) * crackVis * tear * 0.18 * vis;
      lineCol = mix(lineCol, ink * 0.55, tear);
    } else if (slot > 0.0 && !crack) {
      line *= smoothstep(0.2, 0.9, lineP);                                 // old union borders dissolve under the ink
    }
    // ---- M2a war front: two realms at war share this border ----
    float front = top > 0.0 && sec > 0.0 && plAtWar(top, sec) ? 1.0 : 0.0;
    if (front > 0.0) {
      vec3 verm = srgb2lin(vec3(0.80, 0.16, 0.08));
      float fW = halfW * 1.55 + 0.55;
      // a war that just broke out: the vermilion ink runs along the border over ~2 s with a bright flare
      vec4 ig = texelFetch(tSimPalette, ivec2(1, PL_WAR_ROW), 0);
      float igA = floor(ig.b * 255.0 + 0.5);
      float igB = floor(ig.a * 255.0 + 0.5);
      float wa = plWarIdx(top);
      float wb = plWarIdx(sec);
      float age = 1e3;
      if (igA > 0.0 && igB > 0.0 && ((wa == igA && wb == igB) || (wa == igB && wb == igA))) {
        float t0 = (floor(ig.r * 255.0 + 0.5) + 256.0 * floor(ig.g * 255.0 + 0.5)) / 16.0;
        age = mod(uAnimTime - t0 + 8192.0, 4096.0);
      }
      float reveal = smoothstep(-0.15, 0.0, clamp(age / 2.2, 0.0, 1.2) - worldNoise(xz, 0.35, 577));
      float flare = exp(-age * 0.9) * reveal;
      front = reveal;
      float fLine = 1.0 - smoothstep(fW - 0.4, fW + 0.4, dPx);
      fLine *= (0.82 + 0.18 * worldNoise(xz, 6.0, 557)) * reveal;
      float core = 1.0 - smoothstep(0.0, max(fW * 0.45, 0.6), dPx);
      // embers drifting along the front (world-anchored dashes that slide with the animation clock)
      float along = worldNoise(xz, 1.2, 563) * 9.0 + (xz.x + xz.y) / max(kmpp * 14.0, 1e-3);
      float ember = smoothstep(0.55, 0.95, sin(along - uAnimTime * 1.7) * 0.5 + 0.5) * core;
      float breath = 0.55 + 0.45 * sin(uAnimTime * 1.25 + worldNoise(xz, 0.5, 569) * 3.0);
      // scorched band on both banks (sec is only known within a cell of the border: keep it near)
      float band = (1.0 - smoothstep(fW, fW + 6.0, dPx)) * (1.0 - smoothstep(0.0, 1.0, dKm / (PL_CELL_KM * 0.7)));
      band *= reveal;
      col = mix(col, col * vec3(0.78, 0.62, 0.55), band * 0.45 * vis * shore);
      line = max(line, fLine);
      lineCol = mix(lineCol, mix(mix(ink, verm, 0.85), verm * 1.15, core * 0.6), reveal);
      plEmit += verm * (fLine * (0.18 + 0.22 * breath + 2.2 * flare) + ember * 0.9 * reveal) * vis * shore;
      plEmit += vec3(1.0, 0.55, 0.2) * (1.0 - smoothstep(fW, fW + 10.0, dPx)) * flare * 0.5 * vis * shore;
      plEmit += vec3(0.9, 0.25, 0.08) * band * breath * 0.07 * vis * shore;
    }
    lineCol = mix(lineCol, gold, sel * (1.0 - 0.6 * front));
    float shimmer = 0.75 + 0.25 * sin(uRealTime * 2.4 + dot(xz, vec2(0.002, 0.003)) + uGyro.x * 2.0);
    plEmit += gold * line * sel * 0.55 * shimmer * vis;
    col = mix(col, lineCol, line * 0.9 * vis * shore);
    plLine = line * vis * shore;
  }
  return col;
}

vec3 politicalLit(vec3 lit, vec2 ll, vec2 xz, float kmpp, float land, float day) {
  if (uPolitical <= 0.002) return lit;
  // at night the ink line catches a little moonlight so borders stay legible on the dark maquete
  vec3 moonInk = srgb2lin(vec3(0.62, 0.66, 0.86)) * 0.16 * plLine * (1.0 - day);
  return lit + (plEmit * mix(1.5, 1.0, day) + moonInk) * land;
}
`;
