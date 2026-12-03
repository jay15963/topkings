/**
 * Veios: flowing gold ribbons draped on the terrain, with travelling light motes.
 * One static mesh (3 instances = wrap copies −W/0/+W, culled per Veio in the vertex shader), one draw call.
 * Width is FIXED in km (slim thread, never zoom-scaled) with a minimum px width so it reads at the Atlas;
 * height follows GLSL groundY every frame (detail relief). Pale by day, bright at night (uDayLock → day).
 * A Veio never draws over a monument: each vertex carries its distance to the nearest Nascente in units of
 * that monument's footprint radius (aMon), and the thread tapers out just outside the footprint.
 */
import * as THREE from "three";
import type { Nascente } from "../../core/types";
import type { Quality, Veio } from "../core/contract";
import { HALF_W, RENDER_ORDER, W, project } from "../core/contract";
import { LUME_GLSL, LUME_TAIL, lumeFootprintKm } from "./glsl";
import { TEIA_FOCUS_GLSL, uTeiaFocus } from "../core/teiaFocus";
import { TYPE_INDEX } from "./monuments";
import { TOWN_GLSL, townUniforms } from "../water/town";

// Vertex spacing along a Veio: fine enough that the ribbon follows the detail relief at the 50 km floor
// (coarser spacing let the terrain poke through the glow in rectangular blocks).
const SPACING_KM: Record<Quality, number> = { low: 5, mid: 3.5, high: 2.5 };

const VERT = LUME_GLSL + /* glsl */ `
attribute vec2 aDir;     // unit tangent (xz)
attribute float aSide;   // −1 / +1
attribute float aS;      // arc length from Nascente a, km
attribute vec4 aVeio;    // centre x, half extent x, strength, seed
attribute float iOff;    // wrap copy offset (instanced)
attribute float aMon;    // distance to the nearest monument / its footprint radius
varying float vAcross;
varying float vMon;
varying float vS;
varying float vPx;
varying float vKpp;
flat varying float vStrength;
flat varying float vSeed;
varying vec2 vLL;
varying vec2 vNrm;
varying vec3 vWorld;

// Core half-width: FIXED in km (a slim thread ~0.2–0.4 km wide: up close, beside the miniature towns, a broad
// glowing band read as a road of light), with a minimum on-screen width so it still reads at the Atlas.
float veioCoreKm(float s) { return mix(0.1, 0.2, s); }
float veioCorePx(float s, float kpp) { return max(veioCoreKm(s) / max(kpp, 1e-5), mix(0.45, 0.7, s)); }

void main() {
  float cx = aVeio.x + iOff;
  float viewHalf = uWidthKm * (0.75 + 1.6 * sin(uTilt)) + 800.0;
  if (abs(cx - uCameraPos.x) > aVeio.y + viewHalf) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }
  vec2 c = position.xz + vec2(iOff, 0.0);
  float kpp = distance(vec3(c.x, 0.0, c.y), uCameraPos) * uPxAngle;
  float core = veioCorePx(aVeio.z, kpp);
  float wpx = max(core, 1.4) * 2.8 + 2.0;
  vec2 nrm = vec2(-aDir.y, aDir.x);
  vec2 xz = c + nrm * aSide * wpx * kpp;
  vec2 ll = xzToLonLat(xz);
  float g = groundKmLL(xz, ll) * uExaggeration;
  float lift = kpp * 1.0;
  vec3 w = vec3(xz.x, max(g, 0.0) + lift, xz.y);
  // Depth pull toward the camera (no screen shift): keeps the ribbon above the coarser terrain LOD between samples.
  float pull = kpp * 14.0 + uExaggeration * (0.35 + 0.8 * roughnessKm(ll) * tkDetailFade());
  w += normalize(uCameraPos - w) * pull;
  vAcross = aSide;
  vS = aS;
  vPx = wpx;
  vKpp = kpp;
  vStrength = aVeio.z;
  vSeed = aVeio.w;
  vLL = ll;
  vNrm = nrm;
  vWorld = w;
  vMon = aMon;
  gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0);
}
`;

const FRAG = LUME_GLSL + TOWN_GLSL + TEIA_FOCUS_GLSL + /* glsl */ `
varying float vAcross;
varying float vS;
varying float vPx;
varying float vKpp;
flat varying float vStrength;
flat varying float vSeed;
varying vec2 vLL;
varying vec2 vNrm;
varying vec3 vWorld;
varying float vMon;

// Core half-width: FIXED in km (a slim thread ~0.2–0.4 km wide: up close, beside the miniature towns, a broad
// glowing band read as a road of light), with a minimum on-screen width so it still reads at the Atlas.
float veioCoreKm(float s) { return mix(0.1, 0.2, s); }
float veioCorePx(float s, float kpp) { return max(veioCoreKm(s) / max(kpp, 1e-5), mix(0.45, 0.7, s)); }

// Settlements: 0 inside a town's built core (+ a short margin), 1 clear of every town. The thread sinks
// into the ground at the town edge and resurfaces beyond it (never a glowing band over roofs and walls).
// Same 3x3 own-cell scan as the river canals (water/town.ts): no jumps at mask cell borders. Close zoom
// only (from the Campo out, towns are specks and the thread stays continuous).
float veioTownClear(vec2 ll) {
  if (uSettleClear <= 0.0 || uWidthKm > 420.0) return 1.0;
  vec2 g = vec2((ll.x + 180.0) / 360.0 * 2048.0, (90.0 - ll.y) / 180.0 * 1024.0);
  vec2 c = floor(g);
  vec2 km = vec2(max(0.05, cos(radians(ll.y))) * 111.195 * (360.0 / 2048.0), 111.195 * (180.0 / 1024.0));
  float k = 1.0;
  for (int j = -1; j <= 1; j++) {
    for (int i = -1; i <= 1; i++) {
      vec2 cc = c + vec2(float(i), float(j));
      if (cc.y < 0.0 || cc.y > 1023.0) continue;
      vec4 t = texelFetch(tSettleClear, ivec2(int(mod(cc.x, 2048.0)), int(cc.y)), 0);
      if (t.a < 0.5) continue;
      vec2 o = t.rg * 5.0 - 2.0;
      if (o.x < -0.02 || o.y < -0.02 || o.x > 1.02 || o.y > 1.02) continue;
      float d = length((cc + o - g) * km);
      float rc = townCoreKmFor(t.b * 255.0 / 4.0);
      k = min(k, smoothstep(rc + 0.4, rc + 2.2, d));
    }
  }
  return mix(1.0, k, uSettleClear * smoothstep(420.0, 260.0, uWidthKm));
}

// Travelling motes: one stream at a screen-stable spacing (two octaves cross-faded so zooming never swims).
// Each mote is a small bead centred in its cell: its size is capped to a fraction of the cell (in px) and it is
// windowed to zero well before the cell edges, so a mote can never fill its cell and draw as a hard-ended block
// (up close the thread is ~20 px wide and an uncapped bead used to cover the whole ribbon quad).
float motes(float s, float dpx, float spacingKm, float rate, float seed, float rPx) {
  float ph = s / spacingKm - uAnimTime * rate;
  float cell = floor(ph);
  float h = lumeHash(cell * 1.731 + seed * 91.7);
  float present = smoothstep(0.38, 0.46, h);
  float local = fract(ph) - (0.3 + 0.4 * lumeHash(cell * 3.17 + seed));   // |local| ≥ 0.3 at the cell edges
  float cellPx = spacingKm / max(vKpp, 1e-4);
  float dl = local * cellPx;
  float r = min(rPx * (0.75 + 0.5 * h), 0.09 * cellPx);   // across radius (px)
  float rl = min(r * 1.7, 0.11 * cellPx);                  // along radius: a short teardrop of light
  float win = 1.0 - smoothstep(0.16, 0.28, abs(local));
  return present * win * exp(-(dl * dl) / (rl * rl) - (dpx * dpx) / (r * r));
}

void main() {
  float dpx = abs(vAcross) * vPx;
  float core = veioCorePx(vStrength, vKpp);
  float aa = 0.7;
  float coreM = 1.0 - smoothstep(core - aa, core + aa, dpx);
  // thin coverage when the thread is narrower than a pixel: keep it continuous but faint
  float thin = clamp(core / 0.9, 0.35, 1.0);
  float hw = max(core * 0.8, 1.2);                // the glow keeps a readable width even when the thread is sub-pixel
  float halo = exp(-dpx * dpx / (hw * hw * 2.2)) * 0.28 + exp(-dpx / (hw * 1.3)) * 0.1;
  halo *= 1.0 - smoothstep(vPx * 0.7, vPx, dpx);
  // up close the glow is a soft breath around the thread, not a wide luminous band
  float closeK = smoothstep(45.0, 320.0, uWidthKm);
  halo *= mix(0.4, 1.0, closeK);

  float pulse = lumePulse(vStrength, vSeed);
  float day = daylightAt(vLL);              // honours uDayLock (speeds 4–5 = daytime look)
  float nightK = 1.0 - day;
  // flowing shimmer along the thread (octave-blended on screen spacing)
  float target = 90.0 * uKmPerPixel;
  float lo = exp2(floor(log2(target)));
  float fo = fract(log2(target));
  float flowA = 0.5 + 0.5 * sin(6.2831853 * (vS / lo - uAnimTime * 0.35) + vSeed * 10.0);
  float flowB = 0.5 + 0.5 * sin(6.2831853 * (vS / (2.0 * lo) - uAnimTime * 0.175) + vSeed * 10.0);
  float flow = mix(flowA, flowB, fo);

  // travelling motes, two octaves (screen-stable spacing), each a small bead riding the thread
  // (never closer than ~6 km: up close the thread is wide and motes need room to read as beads, not a dashed line)
  float mTarget = max(70.0 * uKmPerPixel, 6.0);
  float mlo = exp2(floor(log2(mTarget)));
  float mf = fract(log2(mTarget));
  float rPx = core * 1.5 + 1.0;
  float m = mix(motes(vS, dpx, mlo, 0.9, vSeed, rPx), motes(vS, dpx, 2.0 * mlo, 0.45, vSeed, rPx), mf);
  m += 0.6 * mix(motes(vS, dpx, mlo * 1.37, -0.5, vSeed + 3.0, rPx * 0.8), motes(vS, dpx, 2.74 * mlo, -0.25, vSeed + 3.0, rPx * 0.8), mf);
  m *= 1.0 - smoothstep(vPx * 0.6, vPx, dpx);   // never reach the ribbon's long edges

  // tubular gold leaf with a shading normal across the thread
  float across = clamp(vAcross * vPx / max(core, 0.5), -1.0, 1.0);
  vec3 N = normalize(vec3(vNrm.x * across * 0.8, 1.0, vNrm.y * across * 0.8));
  vec3 V = normalize(uCameraPos - vWorld);
  vec3 gold = lumeGoldLeaf(N, V, vLL, 0.35, vSeed);
  // by day: softer, less saturated old gold; by night: bright living Lume
  gold = mix(gold, vec3(tkLuma(gold)) * vec3(1.05, 0.92, 0.7), 0.35 * day) * 0.72;
  gold = mix(gold, LUME_GOLD * 1.15 + LUME_GOLD_HOT * 0.25, 0.7 * nightK);   // molten gold at night
  float str = 0.55 + 0.45 * vStrength;

  vec3 col = gold * coreM * (0.72 + 0.28 * flow) * str;
  col += LUME_GOLD * halo * (0.5 + 0.3 * flow + 0.25 * pulse) * str * mix(0.3, 1.1, nightK);
  col += LUME_GOLD_HOT * m * mix(0.5, 1.4, nightK);
  // embossed ink shadow just outside the gold (contrast on bright sand and snow), mostly by day
  float shadow = (1.0 - coreM) * (1.0 - smoothstep(core * 1.2, core * 2.4 + 0.8, dpx)) * 0.3 * mix(1.0, 0.4, nightK);
  float a = (coreM * 0.9 + shadow) * thin;
  // taper out just outside a monument's footprint (the Veio flows INTO the Nascente, never over it)
  float mon = smoothstep(1.02, 1.45, vMon);
  col += LUME_GOLD_HOT * coreM * (1.0 - smoothstep(1.45, 2.0, vMon)) * mon * 0.35 * thin; // brightening as it arrives
  // off the towns: fade out over the town rim, with a last warm flare where it sinks into the ground
  float town = veioTownClear(vLL);
  col += LUME_GOLD_HOT * coreM * (1.0 - smoothstep(0.25, 0.9, town)) * town * 0.5 * thin;
  mon *= town;
  if (mon <= 0.0) discard;
  // map mode Teia: the gold threads step back so the web of Feiras reads alone
  gl_FragColor = vec4(col * thin, a) * mon * (1.0 - 0.88 * uTeiaFocus);
  ${LUME_TAIL}
}
`;

type P2 = { x: number; z: number };

// Interior vertices closer than this to the previous kept vertex are merged: the traced data has
// near-duplicate pairs (a 2–6 km leg between 50 km legs) that would fold the curve into a hard elbow.
const MERGE_KM = 12;
// Corner relaxation: Jacobi passes pulling each interior vertex toward its neighbours' midpoint (harder
// the sharper it turns), each shift capped so the thread stays on the traced route.
const RELAX_PASSES = 3;
const RELAX_MAX_KM = 9;

/**
 * Smooth Veio centre line (scene km): merge near-duplicate vertices, relax sharp corners, then a
 * centripetal Catmull–Rom curve through the result sampled every `step` km. Endpoints never move
 * (the thread still flows into both Nascentes). Deterministic, no allocation-sensitive state.
 */
function smoothVeioPath(raw: readonly P2[], step: number): P2[] {
  if (raw.length < 2) return raw.slice();
  const last = raw[raw.length - 1];
  const k: P2[] = [raw[0]];
  for (let i = 1; i < raw.length - 1; i++) {
    const p = raw[i];
    const q = k[k.length - 1];
    if (Math.hypot(p.x - q.x, p.z - q.z) >= MERGE_KM && Math.hypot(p.x - last.x, p.z - last.z) >= MERGE_KM) k.push(p);
  }
  k.push(last);
  // corner relaxation (endpoints fixed)
  let cur = k.map((p) => ({ x: p.x, z: p.z }));
  for (let it = 0; it < RELAX_PASSES; it++) {
    const nxt = cur.map((p) => ({ x: p.x, z: p.z }));
    for (let i = 1; i < cur.length - 1; i++) {
      const a = cur[i - 1];
      const b = cur[i];
      const c = cur[i + 1];
      const ux = b.x - a.x;
      const uz = b.z - a.z;
      const vx = c.x - b.x;
      const vz = c.z - b.z;
      const l = Math.hypot(ux, uz) * Math.hypot(vx, vz);
      if (!(l > 0)) continue;
      const cos = (ux * vx + uz * vz) / l;
      const sharp = Math.min(1, Math.max(0, (0.97 - cos) / 1.2)); // 0 for ~14° turns … 1 past ~125°
      const w = 0.15 + 0.5 * sharp;
      let x = b.x + w * (0.5 * (a.x + c.x) - b.x);
      let z = b.z + w * (0.5 * (a.z + c.z) - b.z);
      const dx = x - k[i].x;
      const dz = z - k[i].z;
      const d = Math.hypot(dx, dz);
      if (d > RELAX_MAX_KM) {
        x = k[i].x + (dx * RELAX_MAX_KM) / d;
        z = k[i].z + (dz * RELAX_MAX_KM) / d;
      }
      nxt[i] = { x, z };
    }
    cur = nxt;
  }
  // centripetal Catmull–Rom, sampled every ~step km
  const n = cur.length;
  const out: P2[] = [cur[0]];
  for (let i = 0; i < n - 1; i++) {
    const p1 = cur[i];
    const p2 = cur[i + 1];
    const p0 = i > 0 ? cur[i - 1] : { x: 2 * p1.x - p2.x, z: 2 * p1.z - p2.z };
    const p3 = i + 2 < n ? cur[i + 2] : { x: 2 * p2.x - p1.x, z: 2 * p2.z - p1.z };
    const len = Math.hypot(p2.x - p1.x, p2.z - p1.z);
    const t0 = 0;
    const t1 = t0 + Math.max(1e-4, Math.sqrt(Math.hypot(p1.x - p0.x, p1.z - p0.z)));
    const t2 = t1 + Math.max(1e-4, Math.sqrt(len));
    const t3 = t2 + Math.max(1e-4, Math.sqrt(Math.hypot(p3.x - p2.x, p3.z - p2.z)));
    const lerp = (a: P2, b: P2, ta: number, tb: number, t: number): P2 => {
      const u = (t - ta) / (tb - ta);
      return { x: a.x + (b.x - a.x) * u, z: a.z + (b.z - a.z) * u };
    };
    const segs = Math.max(1, Math.ceil(len / step));
    for (let s = 1; s < segs; s++) {
      const t = t1 + ((t2 - t1) * s) / segs;
      const a1 = lerp(p0, p1, t0, t1, t);
      const a2 = lerp(p1, p2, t1, t2, t);
      const a3 = lerp(p2, p3, t2, t3, t);
      const b1 = lerp(a1, a2, t0, t2, t);
      const b2 = lerp(a2, a3, t1, t3, t);
      out.push(lerp(b1, b2, t1, t2, t));
    }
    out.push(p2);
  }
  return out;
}

export class VeiosMesh {
  readonly mesh: THREE.Mesh;
  private geo: THREE.InstancedBufferGeometry;
  private mat: THREE.ShaderMaterial;

  constructor(veios: Veio[], nascentes: Nascente[], uniforms: Record<string, THREE.IUniform>, quality: Quality) {
    const step = SPACING_KM[quality];
    // monument footprints (centre x, z, radius km) for the taper
    const mons = nascentes.map((n) => {
      const p = project(n.lon, n.lat);
      return { x: p.x, z: p.z, r: lumeFootprintKm(TYPE_INDEX[n.type]) * 0.5 };
    });
    const monDist = (x: number, z: number): number => {
      let q = 9;
      for (const m of mons) {
        const dx = Math.abs(x - m.x) % W;
        const d = Math.hypot(Math.min(dx, W - dx), z - m.z);
        if (d < m.r * 9) q = Math.min(q, d / m.r);
      }
      return q;
    };
    const mon: number[] = [];
    const pos: number[] = [];
    const dir: number[] = [];
    const side: number[] = [];
    const arc: number[] = [];
    const info: number[] = [];
    const idx: number[] = [];
    veios.forEach((v, vi) => {
      if (v.points.length < 2) return;
      // project (unwrapped lon → continuous x), round the corners and densify along a smooth curve
      const pts = smoothVeioPath(v.points.map(([lon, lat]) => project(lon, lat)), step);
      let minX = Infinity;
      let maxX = -Infinity;
      for (const p of pts) {
        minX = Math.min(minX, p.x);
        maxX = Math.max(maxX, p.x);
      }
      let cx = (minX + maxX) / 2;
      const shift = -W * Math.floor((cx + HALF_W) / W);
      cx += shift;
      const half = (maxX - minX) / 2;
      const seed = ((vi * 0.618034) % 1) + 0.01;
      const base = pos.length / 3;
      let s = 0;
      for (let i = 0; i < pts.length; i++) {
        const p = pts[i];
        if (i > 0) s += Math.hypot(p.x - pts[i - 1].x, p.z - pts[i - 1].z);
        const a = pts[Math.max(0, i - 1)];
        const b = pts[Math.min(pts.length - 1, i + 1)];
        let tx = b.x - a.x;
        let tz = b.z - a.z;
        const tl = Math.hypot(tx, tz) || 1;
        tx /= tl;
        tz /= tl;
        const q = monDist(p.x, p.z);
        for (const sd of [-1, 1]) {
          pos.push(p.x + shift, 0, p.z);
          mon.push(q);
          dir.push(tx, tz);
          side.push(sd);
          arc.push(s);
          info.push(cx, half, v.strength, seed);
        }
        if (i > 0) {
          const o = base + (i - 1) * 2;
          idx.push(o, o + 2, o + 1, o + 1, o + 2, o + 3);
        }
      }
    });
    const g = new THREE.InstancedBufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute("aDir", new THREE.Float32BufferAttribute(dir, 2));
    g.setAttribute("aSide", new THREE.Float32BufferAttribute(side, 1));
    g.setAttribute("aS", new THREE.Float32BufferAttribute(arc, 1));
    g.setAttribute("aVeio", new THREE.Float32BufferAttribute(info, 4));
    g.setAttribute("aMon", new THREE.Float32BufferAttribute(mon, 1));
    g.setAttribute("iOff", new THREE.InstancedBufferAttribute(new Float32Array([-W, 0, W]), 1));
    g.setIndex(pos.length / 3 > 65535 ? new THREE.Uint32BufferAttribute(idx, 1) : new THREE.Uint16BufferAttribute(idx, 1));
    g.instanceCount = 3;
    this.geo = g;
    this.mat = new THREE.ShaderMaterial({
      uniforms: { ...uniforms, ...townUniforms(), uTeiaFocus },
      vertexShader: VERT,
      fragmentShader: FRAG,
      transparent: true,
      depthWrite: false,
      depthTest: true,
      blending: THREE.CustomBlending,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneMinusSrcAlphaFactor,
      blendSrcAlpha: THREE.OneFactor,
      blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
      side: THREE.DoubleSide,
    });
    this.mesh = new THREE.Mesh(g, this.mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = RENDER_ORDER.veios;
    this.mesh.name = "lume.veios";
  }

  get vertexCount(): number {
    return this.geo.getAttribute("position").count;
  }

  dispose(): void {
    this.geo.dispose();
    this.mat.dispose();
  }
}
