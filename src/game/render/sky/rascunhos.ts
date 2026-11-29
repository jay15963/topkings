/**
 * Rascunhos (GDD §8): the drafts the world never finished — giant half-painted sculptures fixed in the
 * Ermos, with pencil construction lines where the paint stops. FIXED world size (RascunhoInfo.sizeKm =
 * footprint), heading fixed, a slow breathing idle. One instanced mesh per kind (5 draw calls max).
 * Models are built in code from simple primitives (unit footprint ≈ 1, base at y = 0).
 */
import * as THREE from "three";
import type { RascunhoKind } from "../../sim/types";
import { LUME_GLSL, LUME_TAIL } from "../lume/glsl";

type Geo = THREE.BufferGeometry;

/** Concatenate non-indexed position+normal geometries (each part tagged with aPart). */
function merge(parts: Geo[]): Geo {
  const pos: number[] = [];
  const nor: number[] = [];
  const tag: number[] = [];
  parts.forEach((g0, i) => {
    const g = g0.index ? g0.toNonIndexed() : g0;
    g.computeVertexNormals();
    const p = g.getAttribute("position");
    const n = g.getAttribute("normal");
    for (let k = 0; k < p.count; k++) {
      pos.push(p.getX(k), p.getY(k), p.getZ(k));
      nor.push(n.getX(k), n.getY(k), n.getZ(k));
      tag.push(i);
    }
    if (g !== g0) g.dispose();
    g0.dispose();
  });
  const out = new THREE.BufferGeometry();
  out.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  out.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3));
  out.setAttribute("aPart", new THREE.Float32BufferAttribute(tag, 1));
  return out;
}

const tf = (g: Geo, x: number, y: number, z: number, sx = 1, sy = 1, sz = 1, ry = 0, rz = 0, rx = 0): Geo => {
  g.scale(sx, sy, sz);
  if (rx) g.rotateX(rx);
  if (rz) g.rotateZ(rz);
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  return g;
};

function tube(points: [number, number, number][], radius: number, taper = 0.4, seg = 64): Geo {
  const curve = new THREE.CatmullRomCurve3(points.map((p) => new THREE.Vector3(...p)));
  const g = new THREE.TubeGeometry(curve, seg, radius, 8, false);
  // taper toward the tail end (t = 0)
  const p = g.getAttribute("position");
  const segs = seg + 1;
  for (let i = 0; i < p.count; i++) {
    const t = Math.floor(i / 9) / (segs - 1);
    const c = curve.getPoint(Math.min(1, t));
    const k = taper + (1 - taper) * Math.min(1, t * 1.6);
    p.setXYZ(i, c.x + (p.getX(i) - c.x) * k, c.y + (p.getY(i) - c.y) * k, c.z + (p.getZ(i) - c.z) * k);
  }
  return g;
}

function serpe(): Geo {
  // coils of a sea-serpent arching out of the ground, head raised
  const pts: [number, number, number][] = [];
  for (let i = 0; i <= 14; i++) {
    const x = -0.48 + i * 0.066;
    const arch = Math.sin(i * 0.95) * 0.13 - 0.03;
    pts.push([x, arch, Math.sin(i * 0.6) * 0.12]);
  }
  pts.push([0.5, 0.2, 0.02], [0.5, 0.34, -0.02]);
  return merge([
    tube(pts, 0.05, 0.3),
    tf(new THREE.ConeGeometry(0.06, 0.16, 7), 0.55, 0.36, -0.02, 1, 1, 0.8, 0, -1.4),
    tf(new THREE.ConeGeometry(0.018, 0.12, 5), 0.48, 0.42, 0.03, 1, 1, 1, 0, 0.5),
    tf(new THREE.ConeGeometry(0.018, 0.12, 5), 0.48, 0.42, -0.07, 1, 1, 1, 0, 0.5),
  ]);
}

function colosso(): Geo {
  // seated basalt giant, one arm on the knee, head bowed
  const rock = (r: number) => new THREE.DodecahedronGeometry(r, 0);
  return merge([
    tf(new THREE.BoxGeometry(0.34, 0.12, 0.42), 0, 0.06, 0), // seat block
    tf(rock(0.2), 0, 0.3, 0, 1.0, 1.25, 0.8), // torso
    tf(rock(0.09), 0.08, 0.53, 0, 1, 1.1, 1), // head (bowed forward)
    tf(new THREE.CylinderGeometry(0.05, 0.06, 0.3, 6), 0.08, 0.3, 0.22, 1, 1, 1, 0, 0.9), // arm
    tf(new THREE.CylinderGeometry(0.05, 0.06, 0.3, 6), 0.1, 0.26, -0.22, 1, 1, 1, 0, 1.2),
    tf(new THREE.BoxGeometry(0.34, 0.1, 0.12), 0.2, 0.15, 0.12), // thighs
    tf(new THREE.BoxGeometry(0.34, 0.1, 0.12), 0.2, 0.15, -0.12),
    tf(new THREE.BoxGeometry(0.1, 0.18, 0.12), 0.36, 0.08, 0.12), // shins
    tf(new THREE.BoxGeometry(0.1, 0.18, 0.12), 0.36, 0.08, -0.12),
  ]);
}

function vurme(): Geo {
  // a fire-worm arching out of the dunes in a single loop, segmented
  const parts: Geo[] = [];
  for (let i = 0; i <= 18; i++) {
    const a = (i / 18) * Math.PI;
    const x = -0.42 * Math.cos(a);
    const y = 0.38 * Math.sin(a) - 0.04;
    const r = 0.075 * (0.75 + 0.25 * Math.sin(a)) * (i === 18 ? 1.2 : 1);
    parts.push(tf(new THREE.SphereGeometry(r, 8, 6), x, y, 0.04 * Math.sin(i), 1, 1, 1));
  }
  parts.push(tf(new THREE.ConeGeometry(0.06, 0.12, 7), 0.44, 0.0, 0, 1, 1, 1, 0, -2.6));
  return merge(parts);
}

function lobos(): Geo {
  // a pack of three storm-wolves mid-stride
  const parts: Geo[] = [];
  const wolf = (ox: number, oz: number, ry: number, s: number) => {
    const g: Geo[] = [
      tf(new THREE.SphereGeometry(0.1, 10, 7), 0, 0.17, 0, 1.6, 0.75, 0.7),
      tf(new THREE.ConeGeometry(0.06, 0.16, 7), 0.2, 0.24, 0, 1, 1, 1, 0, -1.2),
      tf(new THREE.ConeGeometry(0.02, 0.05, 4), 0.16, 0.3, 0.03),
      tf(new THREE.ConeGeometry(0.02, 0.05, 4), 0.16, 0.3, -0.03),
      tf(new THREE.ConeGeometry(0.035, 0.2, 6), -0.22, 0.2, 0, 1, 1, 1, 0, 1.9),
    ];
    for (const [lx, lz, lean] of [
      [0.1, 0.04, -0.4],
      [0.1, -0.04, 0.2],
      [-0.1, 0.04, 0.4],
      [-0.1, -0.04, -0.2],
    ]) {
      g.push(tf(new THREE.CylinderGeometry(0.018, 0.012, 0.16, 5), lx, 0.08, lz, 1, 1, 1, 0, lean));
    }
    for (const x of g) {
      x.scale(s, s, s);
      x.rotateY(ry);
      x.translate(ox, 0, oz);
      parts.push(x);
    }
  };
  wolf(0.12, 0, 0, 1.3);
  wolf(-0.18, 0.22, 0.25, 1.05);
  wolf(-0.2, -0.24, -0.2, 1.1);
  return merge(parts);
}

function ilhamar(): Geo {
  // an island-turtle: domed shell with ridges, head and four flippers
  const shell = new THREE.SphereGeometry(0.4, 16, 10, 0, Math.PI * 2, 0, Math.PI / 2);
  return merge([
    tf(shell, 0, 0, 0, 1.0, 0.55, 0.85),
    tf(new THREE.DodecahedronGeometry(0.08, 0), -0.05, 0.22, 0.05, 1, 0.8, 1), // the rock on its back
    tf(new THREE.SphereGeometry(0.09, 10, 7), 0.46, 0.08, 0, 1.3, 0.8, 0.9), // head
    tf(new THREE.SphereGeometry(0.12, 8, 5), 0.25, 0.02, 0.36, 1.4, 0.25, 0.7, 0.5),
    tf(new THREE.SphereGeometry(0.12, 8, 5), 0.25, 0.02, -0.36, 1.4, 0.25, 0.7, -0.5),
    tf(new THREE.SphereGeometry(0.1, 8, 5), -0.3, 0.02, 0.3, 1.3, 0.25, 0.6, -0.5),
    tf(new THREE.SphereGeometry(0.1, 8, 5), -0.3, 0.02, -0.3, 1.3, 0.25, 0.6, 0.5),
  ]);
}

export const RASCUNHO_BUILDERS: Record<RascunhoKind, () => Geo> = { serpe, colosso, vurme, lobos, ilhamar };

/** Painted colour per kind (sRGB) and how far up the paint got (0..1 of the height). */
export const RASCUNHO_LOOK: Record<RascunhoKind, { color: [number, number, number]; accent: [number, number, number]; paint: number }> = {
  serpe: { color: [46, 120, 136], accent: [214, 196, 120], paint: 0.55 },
  colosso: { color: [70, 62, 78], accent: [226, 120, 60], paint: 0.4 },
  vurme: { color: [176, 70, 40], accent: [255, 170, 60], paint: 0.62 },
  lobos: { color: [86, 98, 140], accent: [190, 214, 255], paint: 0.45 },
  ilhamar: { color: [94, 130, 84], accent: [206, 186, 132], paint: 0.5 },
};

/** Real-km height per unit of model height, as a fraction of the footprint (× exaggeration in GLSL). */
export const RASCUNHO_HEIGHT_K = 0.11;

export const RASCUNHO_VERT = LUME_GLSL + /* glsl */ `
attribute vec4 iSite;   // x, z, headingRad, sizeKm
attribute float iSeed;
attribute float aPart;
uniform float uHeightK;
varying vec3 vWorld;
varying vec3 vN;
varying vec3 vLocal;
varying vec2 vLL;
flat varying float vSeed;
flat varying float vPart;
void main() {
  float t = uAnimTime;
  vec3 p = position;
  // slow breathing: a swell through the body, a little sway
  float br = sin(t * 0.45 + iSeed * 6.28);
  p.y *= 1.0 + 0.035 * br;
  p.xz *= 1.0 + 0.015 * br;
  p.x += 0.012 * sin(t * 0.3 + p.y * 4.0 + iSeed * 3.0) * p.y;
  float c = cos(iSite.z), s = sin(iSite.z);
  vec2 xz = vec2(p.x * c - p.z * s, p.x * s + p.z * c) * iSite.w;
  vec2 site = iSite.xy;
  site.x += TK_W * floor((uCameraPos.x - site.x) / TK_W + 0.5);
  float gy = max(groundY(site), 0.0);
  vec3 w = vec3(site.x + xz.x, gy + p.y * iSite.w * uHeightK * uExaggeration, site.y + xz.y);
  vec3 n = normal;
  n = vec3(n.x * c - n.z * s, n.y / max(uHeightK * uExaggeration, 0.05), n.x * s + n.z * c);
  vN = normalize(n);
  vWorld = w;
  vLocal = position;
  vLL = xzToLonLat(site);
  vSeed = iSeed;
  vPart = aPart;
  gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0);
}
`;

export const RASCUNHO_FRAG = LUME_GLSL + /* glsl */ `
uniform vec3 uColor;
uniform vec3 uAccent;
uniform float uPaint;
varying vec3 vWorld;
varying vec3 vN;
varying vec3 vLocal;
varying vec2 vLL;
flat varying float vSeed;
flat varying float vPart;
float rH(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
void main() {
  vec3 N = normalize(vN);
  vec3 V = normalize(uCameraPos - vWorld);
  if (dot(N, V) < 0.0) N = -N;
  float day = daylightAt(vLL);
  vec3 sun = sunDirAt(vLL);
  vec3 Ls = normalize(vec3(sun.x, max(sun.y, 0.08), sun.z));
  float lk = 0.5 + 0.5 * dot(N, normalize(uKeyLightDir));
  float lam = 0.55 * lk + 0.28 * (0.5 + 0.5 * N.y) + 0.4 * max(dot(N, Ls), 0.0) * day;
  float banded = floor(lam * 3.0 + 0.5) / 3.0;
  lam = mix(lam, banded, 0.45);
  vec3 lightC = mix(vec3(0.34, 0.38, 0.66), vec3(1.0, 0.95, 0.88), day);
  vec3 amb = mix(vec3(0.07, 0.07, 0.15), vec3(0.16, 0.17, 0.24), day);
  // where the paint stops: a ragged brushed edge climbing the body
  float edgeN = 0.08 * sin(vLocal.x * 23.0 + vSeed * 9.0) + 0.05 * sin(vLocal.z * 31.0) + 0.04 * sin((vLocal.x + vLocal.z) * 57.0);
  float hgt = vLocal.y * 1.6 + 0.25 * vLocal.x;
  float painted = 1.0 - smoothstep(uPaint - 0.02, uPaint + 0.02, hgt + edgeN);
  vec3 paintC = srgb2lin(uColor);
  paintC = mix(paintC, srgb2lin(uAccent), smoothstep(0.45, 0.9, sin(vLocal.x * 18.0 + vLocal.y * 9.0) * 0.5 + 0.5) * 0.35);
  // bare plaster / clay with graphite construction lines and hatching in the shade
  vec3 plaster = vec3(0.86, 0.83, 0.77);
  float detail = fixedSizeDetail(0.3, vWorld);
  float contour = 1.0 - smoothstep(0.0, 0.06, abs(fract(vLocal.y * 22.0) - 0.5) - 0.44);
  float grid = 1.0 - smoothstep(0.0, 0.05, abs(fract(vLocal.x * 9.0 + vLocal.z * 3.0) - 0.5) - 0.46);
  vec2 sp = gl_FragCoord.xy / max(uPixelRatio, 1.0);
  float hatch = step(0.62, fract((sp.x + sp.y) * 0.22)) * smoothstep(0.62, 0.35, lam);
  float hatch2 = step(0.66, fract((sp.x - sp.y) * 0.22)) * smoothstep(0.45, 0.2, lam);
  float graphite = clamp((contour * 0.5 + grid * 0.3) * detail + (hatch + hatch2) * 0.45, 0.0, 1.0);
  vec3 bare = mix(plaster, vec3(0.32, 0.32, 0.38), graphite * 0.7);
  // the paint stroke edge itself: a darker wet line
  float wetEdge = painted * (1.0 - painted) * 4.0;
  vec3 albedo = mix(bare, paintC, painted);
  albedo *= 1.0 - wetEdge * 0.35;
  vec3 col = albedo * (amb + lightC * lam);
  // pencil outline at the silhouette
  float rim = pow(1.0 - max(dot(N, V), 0.0), 2.5);
  col = mix(col, vec3(0.08, 0.08, 0.11), smoothstep(0.35, 0.8, rim) * 0.75);
  // the Vurme glows from its seams at night; the Lobos crackle faintly
  float night = 1.0 - day;
  col += srgb2lin(uAccent) * painted * smoothstep(0.7, 1.0, sin(vLocal.x * 40.0 + uAnimTime * 1.5) * 0.5 + 0.5) * 0.6 * night;
  gl_FragColor = vec4(col, 1.0);
  ${LUME_TAIL}
}
`;
