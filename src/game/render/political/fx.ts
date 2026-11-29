/**
 * Transfer effects above the ground (RENDER_ORDER.politicalFx):
 *  - stamp (tribal union): a wax seal in the new polity's colour drops onto the basin's centre, presses
 *    (squash + embossed initial + raised rim), an ink ring races out over the basin, then the seal sinks
 *    into the paint (~1.2 s + settle). The ink spreading itself is painted by the terrain chunk.
 *  - crack (secession): a web of glowing fissures bursts out of the newborn's centre and a dust ring runs
 *    outward while the crack races along the new border (terrain chunk), then cools to ink (~1.5 s).
 * Effects are not structures: they are sized for the screen (clamped to the basin), freeze on pause
 * (uAnimTime) and are hidden under the névoa de gesso.
 */
import * as THREE from "three";
import type { FrameInfo, SharedUniforms } from "../core/contract";
import { RENDER_ORDER, kmPerPixelAt } from "../core/contract";
import { WORLD_GLSL } from "../core/glsl";
import { W, project } from "../core/projection";
import { COLS, ROWS } from "./glyphs";

const MAX_FX = 8;
const LIFE = { stamp: 2.2, crack: 2.0 };

const VERT =
  WORLD_GLSL +
  /* glsl */ `
uniform vec2 uC;
uniform float uSize;
uniform float uStart;
uniform float uKind;
uniform float uKmpp;
varying vec2 vQ;
varying float vGesso;
varying float vDay;
void main() {
  vQ = position.xy * 2.0 * uSize;                 // local km, +y = north
  // impact shake: the stamp's slam and the crack's snap jolt the effect for a few frames
  float st = uAnimTime - uStart - (uKind < 0.5 ? 0.3 : 0.0);
  float jolt = st > 0.0 ? exp(-st * 9.0) * (uKind < 0.5 ? 2.2 : 3.0) * uKmpp : 0.0;
  vec2 shake = vec2(sin(st * 71.0), cos(st * 57.0 + 1.3)) * jolt;
  vec2 xz = uC + shake + vec2(vQ.x, -vQ.y);
  float gy = max(groundY(uC), 0.0) + 2.0 * uExaggeration;
  vec2 ll = xzToLonLat(uC);
  vGesso = gessoAt(ll);
  vDay = daylightAt(ll);
  gl_Position = projectionMatrix * viewMatrix * vec4(xz.x, gy, xz.y, 1.0);
}
`;

const FRAG =
  WORLD_GLSL +
  /* glsl */ `
uniform float uStart;
uniform float uKind;     // 0 stamp, 1 crack
uniform float uSeal;     // seal radius km
uniform float uRad;      // basin radius km
uniform float uKmpp;
uniform vec3 uCol;       // new polity (linear)
uniform vec4 uGlyph;     // atlas col, row, has glyph, 0
uniform sampler2D tAtlas;
varying vec2 vQ;
varying float vGesso;
varying float vDay;

float eOut(float t) { t = clamp(t, 0.0, 1.0); return 1.0 - (1.0 - t) * (1.0 - t) * (1.0 - t); }

// Seal relief in normalised coords (p = q / R): dome, raised lip, groove ring, embossed initial.
float sealHeight(vec2 p) {
  float r = length(p);
  float ang = atan(p.y, p.x);
  float edge = 1.0 + 0.045 * sin(ang * 7.0 + 1.3) + 0.03 * sin(ang * 13.0 + 4.1) + 0.008 * sin(ang * 23.0);
  float rr = r / edge;
  float dome = sqrt(max(1.0 - rr * rr, 0.0)) * 0.22;
  float lip = smoothstep(0.80, 0.90, rr) * (1.0 - smoothstep(0.93, 1.0, rr)) * 0.09;
  float groove = (smoothstep(0.64, 0.68, rr) - smoothstep(0.72, 0.76, rr)) * -0.04;
  float h = dome + lip + groove;
  if (uGlyph.z > 0.5) {
    vec2 g = p / 0.72;
    vec2 uv = (uGlyph.xy + vec2(g.x * 0.5 + 0.5, 0.5 - g.y * 0.5)) / vec2(${COLS}.0, ${ROWS}.0);
    float inG = step(abs(g.x), 1.0) * step(abs(g.y), 1.0);
    h += smoothstep(0.42, 0.6, texture(tAtlas, uv).r) * 0.06 * inG;
  }
  return h;
}
float sealMask(vec2 p) {
  float ang = atan(p.y, p.x);
  float edge = 1.0 + 0.045 * sin(ang * 7.0 + 1.3) + 0.03 * sin(ang * 13.0 + 4.1) + 0.008 * sin(ang * 23.0);
  return length(p) / edge;
}

// local cellular noise: distance to the cell edge (F2 - F1), for the crack web
float crackWeb(vec2 p) {
  vec2 i = floor(p); vec2 fr = p - i;
  float f1 = 9.0, f2 = 9.0;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    int cx = int(i.x) + x, cy = int(i.y) + y;
    vec2 o = vec2(tkHash2s(cx, cy, 71), tkHash2s(cx, cy, 72)) * 0.8 + 0.1;
    float d = length(vec2(float(x), float(y)) + o - fr);
    if (d < f1) { f2 = f1; f1 = d; } else if (d < f2) f2 = d;
  }
  return f2 - f1;
}

void main() {
  float t = uAnimTime - uStart;
  vec2 q = vQ;
  float r = length(q);
  vec3 col = vec3(0.0);
  float a = 0.0;
  float dayL = mix(0.35, 1.0, smoothstep(0.0, 0.8, vDay));
  if (uKind < 0.5) {
    // ---- stamp: wax seal ----
    float desc = clamp(t / 0.3, 0.0, 1.0);
    float s = mix(1.6, 1.0, desc * desc);
    float press = smoothstep(0.27, 0.31, t) * (1.0 - smoothstep(0.31, 0.6, t));
    float bt = max(t - 0.3, 0.0);
    s *= 1.0 - 0.1 * sin(bt * 22.0) * exp(-bt * 7.0) * step(0.3, t);   // slam, then a damped bounce
    float sink = smoothstep(1.35, 2.1, t);
    float R = uSeal * s * (1.0 - 0.12 * sink);
    // drop shadow (key light from the NW → shadow to the SE), shrinking as the seal lands
    vec2 sh = q - vec2(1.0, -1.0) * R * 0.35 * (1.0 - desc);
    float shadow = (1.0 - smoothstep(0.75, 1.25, length(sh) / R)) * mix(0.2, 0.5, desc) * (1.0 - sink);
    col = vec3(0.02, 0.015, 0.03);
    a = shadow;
    vec2 pn = q / R;
    float rr = sealMask(pn);
    float aaS = fwidth(rr) * 1.2 + 1e-4;
    float body = 1.0 - smoothstep(1.0 - aaS, 1.0 + aaS, rr);
    float e = 0.025;
    float hx = (sealHeight(pn + vec2(e, 0.0)) - sealHeight(pn - vec2(e, 0.0))) / (2.0 * e);
    float hy = (sealHeight(pn + vec2(0.0, e)) - sealHeight(pn - vec2(0.0, e))) / (2.0 * e);
    vec3 n = normalize(vec3(-hx, -hy, 1.0));
    vec3 L = normalize(vec3(-0.55, 0.55, 0.65));
    float diff = max(dot(n, L), 0.0);
    float spec = pow(max(reflect(-L, n).z, 0.0), 28.0);
    vec3 wax = max(mix(vec3(tkLuma(uCol)), uCol, 1.3), vec3(0.0));
    wax = wax / max(max(wax.r, max(wax.g, wax.b)), 0.05) * 0.62;           // rich, never muddy
    // gilt groove + rim
    float rrG = sealMask(pn);
    float gilt = (smoothstep(0.63, 0.67, rrG) - smoothstep(0.73, 0.77, rrG)) + smoothstep(0.9, 0.95, rrG) * 0.6;
    wax = mix(wax, vec3(0.95, 0.72, 0.3), clamp(gilt, 0.0, 1.0) * 0.8);
    vec3 waxLit = (wax * (0.3 + 0.9 * diff) + vec3(1.0, 0.95, 0.88) * spec * 0.45) * dayL;
    col = mix(col, waxLit, body);
    a = max(a, body * (1.0 - sink));
    // ink rings racing out over the basin after the slam (a wide wet wave + a thin echo)
    float ang2 = atan(q.y, q.x);
    float wob = 1.0 + 0.05 * sin(ang2 * 9.0 + 1.7) + 0.03 * sin(ang2 * 17.0);
    for (int k = 0; k < 2; k++) {
      float tr = (t - 0.3 - float(k) * 0.18) / (1.05 - float(k) * 0.15);
      if (tr <= 0.0 || tr >= 1.0) continue;
      float rr = mix(R, uRad * (1.0 - 0.15 * float(k)), eOut(tr)) * wob;
      float th = (k == 0 ? 6.0 : 2.0) * uKmpp * (1.0 - 0.5 * tr);
      float ring = (1.0 - smoothstep(0.0, th, abs(r - rr))) * (1.0 - tr);
      float trail = (1.0 - smoothstep(0.0, 18.0 * uKmpp, rr - r)) * step(r, rr) * (1.0 - tr) * 0.35 * float(1 - k);
      vec3 inkC = max(mix(vec3(tkLuma(uCol)), uCol, 1.3), vec3(0.0)) * 0.35 + vec3(0.015);
      float m = max(ring, trail) * (1.0 - body);
      col = mix(col, inkC, m);
      a = max(a, m * 0.85);
    }
    // ink droplets flung out by the slam
    if (t > 0.3) {
      float dt2 = t - 0.3;
      vec2 cell = floor(q / (9.0 * uKmpp));
      vec2 fr = q / (9.0 * uKmpp) - cell;
      float hh = tkHash2s(int(cell.x), int(cell.y), 91);
      float rd = length(q) / R;
      float dropOn = step(0.86, hh) * step(1.05, rd) * (1.0 - smoothstep(1.8, 2.6, rd)) * smoothstep(0.0, 0.08, dt2) * (1.0 - smoothstep(0.9, 1.6, dt2));
      float drop = 1.0 - smoothstep(0.12, 0.2 + 0.1 * hh, length(fr - 0.5));
      vec3 inkC = max(mix(vec3(tkLuma(uCol)), uCol, 1.3), vec3(0.0)) * 0.3 + vec3(0.01);
      col = mix(col, inkC, drop * dropOn * (1.0 - body));
      a = max(a, drop * dropOn * 0.9 * (1.0 - body));
    }
    // the press squeezes a little light out of the fresh wax
    col += vec3(1.0, 0.9, 0.7) * press * body * spec * 0.4;
    a *= smoothstep(0.0, 0.1, t);
  } else {
    // ---- crack: web of glowing fissures + dust ring ----
    float reach = uRad * 0.85 * eOut(t / 0.55);
    float ang = atan(q.y, q.x);
    float ragged = reach * (0.8 + 0.35 * sin(ang * 5.0 + 2.0) * sin(ang * 3.0 + 0.7));
    float inside = 1.0 - smoothstep(ragged * 0.85, ragged, r);
    float cs = max(uRad * 0.2, uKmpp * 14.0);
    float web = crackWeb(q / cs + 13.7);
    float w = 2.4 * uKmpp / cs;
    float line = (1.0 - smoothstep(w * 0.5, w * 1.5, web)) * inside;
    line *= 1.0 - smoothstep(0.0, uRad, r) * 0.6;
    float cool = smoothstep(0.5, 1.6, t);
    vec3 hot = vec3(1.7, 1.2, 0.65);
    vec3 inkC = vec3(0.03, 0.022, 0.02);
    col = mix(hot, inkC, cool);
    a = line * (1.0 - smoothstep(1.3, 2.0, t));
    // ink splatter around the tear
    {
      vec2 cell = floor(q / (8.0 * uKmpp));
      vec2 fr = q / (8.0 * uKmpp) - cell;
      float hh = tkHash2s(int(cell.x), int(cell.y), 93);
      float dropOn = step(0.9, hh) * (1.0 - smoothstep(ragged * 0.6, ragged * 1.1, r)) * smoothstep(0.05, 0.15, t) * (1.0 - smoothstep(1.2, 1.9, t));
      float drop = 1.0 - smoothstep(0.1, 0.18 + 0.12 * hh, length(fr - 0.5));
      col = mix(col, inkC * 1.2, drop * dropOn * (1.0 - line));
      a = max(a, drop * dropOn * 0.85);
    }
    float tr = t / 0.75;
    if (tr < 1.0) {
      float rr = uRad * eOut(tr);
      float ring = (1.0 - smoothstep(0.0, 3.0 * uKmpp, abs(r - rr))) * (1.0 - tr);
      vec3 dust = vec3(0.95, 0.88, 0.72) * dayL;
      col = mix(col, dust, ring * (1.0 - line));
      a = max(a, ring * 0.55);
    }
  }
  a *= 1.0 - vGesso;
  if (a <= 0.003) discard;
  gl_FragColor = vec4(col, a);
}
`;

interface Fx {
  mesh: THREE.Mesh;
  mat: THREE.ShaderMaterial;
  x: number;
  z: number;
  radiusKm: number;
  kind: "stamp" | "crack";
  start: number;
  active: boolean;
}

export interface FxSpawn {
  kind: "stamp" | "crack";
  lon: number;
  lat: number;
  radiusKm: number;
  color: [number, number, number];
  glyph: { col: number; row: number } | null;
}

const XZ = { x: 0, z: 0 };
const lin = (c: number) => {
  const x = c / 255;
  return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
};

export class TransferFxLayer {
  readonly object = new THREE.Group();
  private pool: Fx[] = [];
  private geo = new THREE.PlaneGeometry(1, 1);

  constructor(u: SharedUniforms, atlas: THREE.Texture) {
    this.object.name = "political-fx";
    const shared = u as unknown as Record<string, THREE.IUniform>;
    for (let i = 0; i < MAX_FX; i++) {
      const mat = new THREE.ShaderMaterial({
        uniforms: {
          ...shared,
          tAtlas: { value: atlas },
          uC: { value: new THREE.Vector2() },
          uSize: { value: 1 },
          uStart: { value: 0 },
          uKind: { value: 0 },
          uSeal: { value: 1 },
          uRad: { value: 1 },
          uKmpp: { value: 1 },
          uCol: { value: new THREE.Vector3(1, 1, 1) },
          uGlyph: { value: new THREE.Vector4() },
        },
        vertexShader: VERT,
        fragmentShader: FRAG,
        transparent: true,
        depthTest: false,
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(this.geo, mat);
      mesh.frustumCulled = false;
      mesh.renderOrder = RENDER_ORDER.politicalFx;
      mesh.visible = false;
      this.object.add(mesh);
      this.pool.push({ mesh, mat, x: 0, z: 0, radiusKm: 1, kind: "stamp", start: 0, active: false });
    }
  }

  spawn(s: FxSpawn, animTime: number): void {
    let fx = this.pool.find((p) => !p.active);
    if (!fx) fx = this.pool.reduce((a, b) => (a.start < b.start ? a : b));
    project(s.lon, s.lat, XZ);
    fx.x = XZ.x;
    fx.z = XZ.z;
    fx.radiusKm = Math.max(40, s.radiusKm);
    fx.kind = s.kind;
    fx.start = animTime;
    fx.active = true;
    const u = fx.mat.uniforms;
    u.uStart.value = animTime;
    u.uKind.value = s.kind === "stamp" ? 0 : 1;
    (u.uCol.value as THREE.Vector3).set(lin(s.color[0]), lin(s.color[1]), lin(s.color[2]));
    (u.uGlyph.value as THREE.Vector4).set(s.glyph?.col ?? 0, s.glyph?.row ?? 0, s.glyph ? 1 : 0, 0);
  }

  update(f: FrameInfo, visible: number): void {
    const t = f.uniforms.uAnimTime.value;
    const cx = f.view.centerX;
    for (const fx of this.pool) {
      if (!fx.active) continue;
      if (t - fx.start > LIFE[fx.kind]) {
        fx.active = false;
        fx.mesh.visible = false;
        continue;
      }
      // nearest world copy to the view centre
      let x = fx.x;
      x += Math.round((cx - x) / W) * W;
      const kmpp = kmPerPixelAt(f, x, 0, fx.z);
      const u = fx.mat.uniforms;
      (u.uC.value as THREE.Vector2).set(x, fx.z);
      const seal = Math.min(Math.max(fx.radiusKm * 0.3, 34 * kmpp), 62 * kmpp);
      u.uSeal.value = seal;
      u.uRad.value = Math.max(fx.radiusKm, seal * 1.6);
      u.uKmpp.value = kmpp;
      u.uSize.value = Math.max(u.uRad.value * 1.15, seal * 2.8);
      fx.mesh.visible = visible > 0.01;
    }
  }

  dispose(): void {
    this.geo.dispose();
    for (const p of this.pool) p.mat.dispose();
  }
}
