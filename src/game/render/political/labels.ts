/**
 * Curved civ labels (GDD §3 "rótulos curvos", M1-SPEC §6 look): letters of FIXED km height laid along the
 * polity's LabelSpec spine (Catmull-Rom), letter-spaced like an engraved map, lying on the terrain.
 * Serif small caps (Cinzel SDF atlas, ./glyphs.ts); dark ink with a paper halo, a gold-leaf outline for
 * kingdoms and empires; at night the ink turns moon-pale on a deep halo. Baselines tilt at most ±35°,
 * letters are capped in km and fitted to the spine, tracking is capped. When a realm's letters would grow
 * past ~40 px the name leaves its spine and is pinned, screen-sized, to the visible part of the realm
 * (down to ~300 km). Bands get a small italic "Bando de X" above their camp (screen-sized). Overlapping
 * names are resolved by priority (followed > selected > pinned > stage > area): the loser fades out.
 * A newborn's name is written letter by letter (ink blooms in), names that die fade, spines ease.
 */
import * as THREE from "three";
import type { FrameInfo, SharedUniforms } from "../core/contract";
import { RENDER_ORDER, kmPerPixelAt } from "../core/contract";
import { WORLD_GLSL } from "../core/glsl";
import { HALF_W, W, project } from "../core/projection";
import { POLITY_STAGE_LABEL, type LabelSpec, type PolityStage } from "../../sim/types";
import { COLS, GlyphAtlas, ROWS } from "./glyphs";
import type { PolityLite } from "./input";

const N = 9;
const MAX_LETTERS = 6000;

const VERT =
  WORLD_GLSL +
  /* glsl */ `
attribute vec4 iPos;    // x, z, angle, em (km)
attribute vec4 iGlyph;  // atlas col, row, style (0 chiefdom, 1 kingdom, 2 empire), alpha
attribute vec4 iTint;   // polity colour (linear), birth anim time
uniform float uOffsetX;
uniform float uCellEm;
uniform float uVis;
varying vec2 vUv;
varying float vA;
varying float vStyle;
varying vec3 vTint;
varying float vDay;
varying float vWet;
void main() {
  float t = uAnimTime - iTint.w;
  float appear = smoothstep(0.0, 0.5, t);
  vec2 c = iPos.xy + vec2(uOffsetX, 0.0);
  float sc = iPos.w * uCellEm * mix(1.2, 1.0, appear);
  // iGlyph.z = style (0 chiefdom, 1 kingdom, 2 empire, 3 band: italic) + 10 when screen-sized (pinned/band)
  float screenSized = step(9.5, iGlyph.z);
  float style = iGlyph.z - 10.0 * screenSized;
  vec2 lp = position.xy * sc;
  lp.x += lp.y * (style > 2.5 ? 0.24 : 0.0);           // italic for bands
  float ca = cos(iPos.z), sa = sin(iPos.z);
  vec2 xz = c + vec2(ca, sa) * lp.x + vec2(sa, -ca) * lp.y;
  vec3 wp = vec3(xz.x, max(groundY(c), 0.0) + 1.5 * uExaggeration, xz.y);
  vUv = (iGlyph.xy + vec2(position.x + 0.5, 0.5 - position.y)) / vec2(${COLS}.0, ${ROWS}.0);
  float px = iPos.w / max(kmPerPixelAt(wp), 1e-5);
  float sizeFade = smoothstep(4.5, 8.0, px) * (1.0 - smoothstep(150.0, 240.0, px) * (1.0 - screenSized));
  // world labels: Atlas/Campanha; screen-sized names stay (fainter) down to ~300 km
  float bandFade = mix(1.0 - smoothstep(1.55, 2.0, uBand), smoothstep(260.0, 420.0, uWidthKm) * mix(1.0, 0.8, smoothstep(1.4, 2.0, uBand)), screenSized);
  vec2 ll = xzToLonLat(c);
  vA = iGlyph.w * appear * sizeFade * bandFade * uVis * (1.0 - gessoAt(ll));
  vStyle = style;
  vTint = iTint.rgb;
  vDay = daylightAt(ll);
  vWet = 1.0 - smoothstep(0.2, 1.8, t);
  gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
}
`;

const FRAG =
  WORLD_GLSL +
  /* glsl */ `
uniform sampler2D tAtlas;
varying vec2 vUv;
varying float vA;
varying float vStyle;
varying vec3 vTint;
varying float vDay;
varying float vWet;
void main() {
  if (vA <= 0.003) discard;
  float d = texture(tAtlas, vUv).r;
  float w = max(fwidth(d), 1e-4) * 0.7;
  float fill = smoothstep(0.5 - w, 0.5 + w, d);
  bool gilded = vStyle >= 0.5 && vStyle < 2.5;
  float olW = vStyle >= 1.5 ? 0.14 : 0.105;
  float outline = gilded ? smoothstep(0.5 - olW - w, 0.5 - olW + w, d) : 0.0;
  float halo = smoothstep(0.5 - 0.36, 0.5 - 0.1, d);
  float day = smoothstep(0.12, 0.7, vDay);
  vec3 ink = mix(srgb2lin(vec3(0.12, 0.085, 0.065)), vTint * 0.3, 0.3);
  if (vStyle > 2.5) ink = mix(ink, vTint * 0.22, 0.45);    // bands: softer, tinted ink
  // night: moon-pale ink, bright enough to read on a dark realm, on a deep halo
  ink = mix(srgb2lin(vec3(1.0, 0.97, 0.9)) * 1.25, ink, day);
  vec3 paper = mix(srgb2lin(vec3(0.05, 0.055, 0.12)), srgb2lin(vec3(0.97, 0.92, 0.79)), day);
  float glint = 0.5 + 0.5 * sin(uRealTime * 1.6 + vUv.x * 90.0 + uGyro.x * 3.0 - uGyro.y * 2.0);
  vec3 gold = srgb2lin(vec3(0.98, 0.82, 0.47)) * (0.9 + 0.3 * glint * glint);
  vec3 col = paper;
  float a = halo * mix(0.62, gilded ? 0.32 : 0.42, day);
  col = mix(col, gold, outline);
  a = max(a, outline);
  // freshly written ink is glossy and a touch darker
  vec3 inkNow = mix(ink, ink * 0.55 + gold * 0.08, vWet);
  col = mix(col, inkNow, fill);
  a = max(a, fill);
  gl_FragColor = vec4(col, a * vA);
}
`;

/** Largest letter cap height a world-anchored label may use, km (huge realms stay legible, not shouting). */
const MAX_CAP_KM = 240;
/** Above this cap height in px a realm's name leaves its spine and is pinned to the view, screen-sized. */
const PIN_CAP_PX = 40;
/** Cap height of a pinned realm name / a band's name, px. */
const PIN_CAP_TARGET_PX = 17;
const BAND_CAP_PX = 9.5;
/** Steepest baseline allowed (rad): names read horizontal-ish. */
const MAX_TILT = (35 * Math.PI) / 180;

interface Label {
  id: number;
  text: string;
  style: number;
  band: boolean;
  tint: [number, number, number];
  born: number;
  alpha: number;
  alive: boolean;
  cur: Float32Array;
  tgt: Float32Array;
  size: number;
  sizeTgt: number;
  area: number;
  /** Collision visibility, eased toward showT. */
  show: number;
  showT: number;
  /** 0 world (on the spine), 1 pinned (screen-sized near the view) — the label fades through a switch. */
  mode: number;
  modeFade: number;
}

const srgbToLin = (c: number) => {
  const x = c / 255;
  return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
};

const XZ = { x: 0, z: 0 };

/** Rotate a resampled spine about its middle so its chord tilts at most MAX_TILT; shrink it if turned a lot. */
function clampTilt(out: Float32Array): void {
  const x0 = out[0];
  const z0 = out[1];
  const x1 = out[(N - 1) * 2];
  const z1 = out[(N - 1) * 2 + 1];
  const ang = Math.atan2(z1 - z0, x1 - x0);
  if (Math.abs(ang) <= MAX_TILT) return;
  const target = Math.sign(ang) * MAX_TILT;
  const rot = target - ang;
  const shrink = Math.max(0.5, Math.cos(Math.abs(ang)) / Math.cos(MAX_TILT));
  const cx = out[(N >> 1) * 2];
  const cz = out[(N >> 1) * 2 + 1];
  const c = Math.cos(rot);
  const s = Math.sin(rot);
  for (let k = 0; k < N; k++) {
    const dx = (out[k * 2] - cx) * shrink;
    const dz = (out[k * 2 + 1] - cz) * shrink;
    out[k * 2] = cx + dx * c - dz * s;
    out[k * 2 + 1] = cz + dx * s + dz * c;
  }
}

/** Resample a LabelSpec into N evenly spaced scene-xz points, reading left → right. */
function spineOf(spec: LabelSpec): Float32Array | null {
  const pts: [number, number][] = spec.points.map(([lon, lat]) => {
    project(lon, lat, XZ);
    return [XZ.x, XZ.z];
  });
  if (!pts.length) return null;
  if (pts.length === 1) {
    const half = spec.sizeKm * spec.text.length * 0.6;
    pts.splice(0, 1, [pts[0][0] - half, pts[0][1]], [pts[0][0] + half, pts[0][1]]);
  }
  const dense: [number, number][] = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[Math.min(pts.length - 1, i + 2)];
    for (let s = 0; s < 12; s++) {
      const t = s / 12;
      const t2 = t * t;
      const t3 = t2 * t;
      const f = (a: number, b: number, c: number, d: number) =>
        0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3);
      dense.push([f(p0[0], p1[0], p2[0], p3[0]), f(p0[1], p1[1], p2[1], p3[1])]);
    }
  }
  dense.push(pts[pts.length - 1]);
  if (dense[dense.length - 1][0] < dense[0][0]) dense.reverse();
  const cum = [0];
  for (let i = 1; i < dense.length; i++) cum.push(cum[i - 1] + Math.hypot(dense[i][0] - dense[i - 1][0], dense[i][1] - dense[i - 1][1]));
  const L = cum[cum.length - 1];
  const out = new Float32Array(N * 2);
  let j = 0;
  for (let k = 0; k < N; k++) {
    const s = (L * k) / (N - 1);
    while (j < dense.length - 2 && cum[j + 1] < s) j++;
    const seg = Math.max(1e-6, cum[j + 1] - cum[j]);
    const t = Math.min(1, Math.max(0, (s - cum[j]) / seg));
    out[k * 2] = dense[j][0] + (dense[j + 1][0] - dense[j][0]) * t;
    out[k * 2 + 1] = dense[j][1] + (dense[j + 1][1] - dense[j][1]) * t;
  }
  clampTilt(out);
  return out;
}

/** A band's "spine": a short horizontal stub at its camp (the text is laid screen-sized around it). */
function bandSpine(lon: number, lat: number): Float32Array {
  project(lon, lat, XZ);
  const out = new Float32Array(N * 2);
  for (let k = 0; k < N; k++) {
    out[k * 2] = XZ.x + (k - (N >> 1)) * 0.01;
    out[k * 2 + 1] = XZ.z;
  }
  return out;
}

function styleOf(stage: PolityStage): number {
  return stage === "band" ? 3 : stage === "empire" ? 2 : stage === "kingdom" ? 1 : 0;
}

/** Owner of the sim cell under a scene point (0 none). */
export type OwnerAt = (x: number, z: number) => number;

export interface LabelView {
  /** km per CSS px at the view centre. */
  kmpp: number;
  cx: number;
  cz: number;
  widthKm: number;
  heightKm: number;
  follow: number;
  selected: number;
}

interface Placed {
  l: Label;
  n0: number;
  n1: number;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  prio: number;
}

export class Labels {
  readonly object = new THREE.Group();
  private atlas: GlyphAtlas;
  private geo = new THREE.InstancedBufferGeometry();
  private aPos = new THREE.InstancedBufferAttribute(new Float32Array(MAX_LETTERS * 4), 4);
  private aGlyph = new THREE.InstancedBufferAttribute(new Float32Array(MAX_LETTERS * 4), 4);
  private aTint = new THREE.InstancedBufferAttribute(new Float32Array(MAX_LETTERS * 4), 4);
  private meshes: THREE.Mesh[] = [];
  private mats: THREE.ShaderMaterial[] = [];
  private labels = new Map<number, Label>();
  private dirty = true;
  private pending: PolityLite[] | null = null;
  private vis = { value: 1 };
  private ownerAt: OwnerAt = () => 0;
  private lastView: LabelView = { kmpp: 0, cx: 0, cz: 0, widthKm: 0, heightKm: 0, follow: 0, selected: 0 };
  // scratch letters for one label before collision
  private tmp = new Float32Array(256 * 8);

  constructor(u: SharedUniforms) {
    this.object.name = "political-labels";
    this.atlas = new GlyphAtlas(() => {
      this.dirty = true;
    });
    const quad = new THREE.PlaneGeometry(1, 1);
    this.geo.index = quad.index;
    this.geo.setAttribute("position", quad.getAttribute("position"));
    this.geo.setAttribute("iPos", this.aPos);
    this.geo.setAttribute("iGlyph", this.aGlyph);
    this.geo.setAttribute("iTint", this.aTint);
    this.aPos.setUsage(THREE.DynamicDrawUsage);
    this.aGlyph.setUsage(THREE.DynamicDrawUsage);
    this.aTint.setUsage(THREE.DynamicDrawUsage);
    this.geo.instanceCount = 0;
    const shared = u as unknown as Record<string, THREE.IUniform>;
    for (let i = 0; i < 3; i++) {
      const m = new THREE.ShaderMaterial({
        uniforms: {
          ...shared,
          tAtlas: { value: this.atlas.texture },
          uOffsetX: { value: 0 },
          uCellEm: { value: this.atlas.cellEm },
          uVis: this.vis,
        },
        vertexShader: VERT,
        fragmentShader: FRAG,
        transparent: true,
        depthTest: false,
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(this.geo, m);
      mesh.frustumCulled = false;
      mesh.renderOrder = RENDER_ORDER.labels;
      mesh.name = `political-labels-${i}`;
      this.mats.push(m);
      this.meshes.push(mesh);
      this.object.add(mesh);
    }
  }

  setOwnerLookup(fn: OwnerAt): void {
    this.ownerAt = fn;
  }

  setPolities(list: PolityLite[], animTime: number): void {
    this.pending = list;
    this.applyPending(animTime);
  }

  private applyPending(animTime: number): void {
    const list = this.pending;
    if (!list || !this.atlas.ready) return;
    this.pending = null;
    for (const l of this.labels.values()) l.alive = false;
    for (const p of list) {
      const band = p.stage === "band";
      let spine: Float32Array | null = null;
      let text = "";
      let size = 0;
      if (band) {
        if (p.capitalLon === undefined || p.capitalLat === undefined || !p.shortName) continue;
        spine = bandSpine(p.capitalLon, p.capitalLat);
        text = `${POLITY_STAGE_LABEL.band} de ${p.shortName}`.toLocaleUpperCase("pt-BR");
        size = 1;
      } else {
        if (!p.label || !p.label.text) continue;
        spine = spineOf(p.label);
        text = p.label.text.toLocaleUpperCase("pt-BR");
        size = Math.min(p.label.sizeKm, MAX_CAP_KM);
      }
      if (!spine) continue;
      const tint: [number, number, number] = [srgbToLin(p.color[0]), srgbToLin(p.color[1]), srgbToLin(p.color[2])];
      let l = this.labels.get(p.id);
      if (!l || l.band !== band) {
        l = {
          id: p.id,
          text,
          style: styleOf(p.stage),
          band,
          tint,
          born: animTime,
          alpha: 1,
          alive: true,
          cur: spine,
          tgt: spine.slice(),
          size,
          sizeTgt: size,
          area: p.area ?? 0,
          show: 1,
          showT: 1,
          mode: 0,
          modeFade: 1,
        };
        this.labels.set(p.id, l);
      } else {
        // keep the target on the same world copy as the current spine
        const mid = (N >> 1) * 2;
        const dx = spine[mid] - l.cur[mid];
        const shift = Math.abs(dx) > HALF_W ? -Math.sign(dx) * W : 0;
        if (shift) for (let k = 0; k < N; k++) spine[k * 2] += shift;
        l.tgt = spine;
        l.sizeTgt = size;
        if (l.text !== text) {
          l.text = text;
          l.born = animTime; // renamed: written anew
        }
        l.style = styleOf(p.stage);
        l.tint = tint;
        l.area = p.area ?? l.area;
        l.alive = true;
      }
    }
    this.dirty = true;
  }

  update(f: FrameInfo, visible: number, follow = 0, selected = 0): void {
    const u = f.uniforms;
    this.vis.value = visible;
    const animT = u.uAnimTime.value;
    if (this.pending) this.applyPending(animT);
    const show = visible > 0.002 && f.view.widthKm > 250;
    for (const m of this.meshes) m.visible = false;
    if (!show) return;
    // ease spines / sizes / alpha / collision fades (real time so a paused map still settles)
    const k = 1 - Math.exp(-f.dt * 1.6);
    const fade = f.dt * 2.5;
    for (const [id, l] of this.labels) {
      const target = l.alive ? 1 : 0;
      if (l.alpha !== target) {
        l.alpha += Math.sign(target - l.alpha) * Math.min(Math.abs(target - l.alpha), f.dt * 1.25);
        this.dirty = true;
      }
      if (!l.alive && l.alpha <= 0) {
        this.labels.delete(id);
        this.dirty = true;
        continue;
      }
      if (l.show !== l.showT) {
        l.show += Math.sign(l.showT - l.show) * Math.min(Math.abs(l.showT - l.show), fade);
        this.dirty = true;
      }
      if (l.modeFade < 1) {
        l.modeFade = Math.min(1, l.modeFade + fade);
        this.dirty = true;
      }
      for (let i = 0; i < N * 2; i++) {
        const d = l.tgt[i] - l.cur[i];
        if (Math.abs(d) > 0.05) {
          l.cur[i] += d * k;
          this.dirty = true;
        } else l.cur[i] = l.tgt[i];
      }
      if (Math.abs(l.sizeTgt - l.size) > 0.01) {
        l.size += (l.sizeTgt - l.size) * k;
        this.dirty = true;
      }
    }
    const v = f.view;
    const kmpp = kmPerPixelAt(f, v.centerX, 0, v.centerZ);
    const lv = this.lastView;
    if (
      Math.abs(kmpp / Math.max(lv.kmpp, 1e-9) - 1) > 0.03 ||
      Math.hypot(v.centerX - lv.cx, v.centerZ - lv.cz) > 0.025 * v.widthKm ||
      follow !== lv.follow ||
      selected !== lv.selected
    ) {
      this.dirty = true;
    }
    if (this.dirty) {
      this.lastView = { kmpp, cx: v.centerX, cz: v.centerZ, widthKm: v.widthKm, heightKm: v.heightKm, follow, selected };
      this.layout(this.lastView);
    }
    const offs = f.view.wrapOffsets;
    for (let i = 0; i < this.meshes.length; i++) {
      const on = i < offs.length && this.geo.instanceCount > 0;
      this.meshes[i].visible = on;
      if (on) this.mats[i].uniforms.uOffsetX.value = offs[i];
    }
  }

  /**
   * Lay one label's letters into this.tmp (x, z, angle, em, col, row, letter index, 0).
   * Returns the letter count and the label's placement mode.
   */
  private place(l: Label, view: LabelView): { n: number; screen: boolean } {
    const chars = Array.from(l.text);
    if (!chars.length) return { n: 0, screen: false };
    const cap = this.atlas.capRatio;
    const glyphs = chars.map((c) => this.atlas.get(c));
    let advSum = 0;
    for (const g of glyphs) advSum += g?.adv ?? 0.6;
    const s = l.cur;
    const cum = new Float32Array(N);
    for (let i = 1; i < N; i++) cum[i] = cum[i - 1] + Math.hypot(s[i * 2] - s[i * 2 - 2], s[i * 2 + 1] - s[i * 2 - 1]);
    const L = cum[N - 1];
    const gaps = Math.max(1, chars.length - 1);
    let em: number;
    let screen = l.band;
    if (!l.band) {
      em = l.size / cap;
      // fit the spine (never wider than ~92% of it with the tightest tracking)
      em = Math.min(em, (0.92 * L) / Math.max(0.5, advSum + 0.1 * (chars.length - 1)));
      const capPx = (em * cap) / Math.max(view.kmpp, 1e-6);
      const wantPin = capPx > PIN_CAP_PX * (l.mode === 1 ? 0.85 : 1);
      if (wantPin !== (l.mode === 1)) {
        l.mode = wantPin ? 1 : 0;
        l.modeFade = 0;
      }
      screen = wantPin;
      if (screen) em = (PIN_CAP_TARGET_PX * (l.style >= 1 ? 1.12 : 1) * view.kmpp) / cap;
    } else {
      em = (BAND_CAP_PX * view.kmpp) / cap;
    }
    const T = this.tmp;
    let n = 0;
    const maxN = T.length / 8;
    if (!screen) {
      const track = chars.length > 1 ? Math.min(0.6 * em, Math.max(0.1 * em, (L * 0.82 - advSum * em) / gaps)) : 0;
      const total = advSum * em + track * (chars.length - 1);
      let pos = (L - total) / 2;
      for (let ci = 0; ci < chars.length; ci++) {
        const g = glyphs[ci];
        const adv = (g?.adv ?? 0.6) * em;
        const mid = pos + adv / 2;
        pos += adv + track;
        if (!g || g.col < 0 || n >= maxN) continue;
        let j = 0;
        while (j < N - 2 && cum[j + 1] < mid) j++;
        const seg = Math.max(1e-6, cum[j + 1] - cum[j]);
        const t = (mid - cum[j]) / seg;
        const ax = s[j * 2];
        const az = s[j * 2 + 1];
        const bx = s[j * 2 + 2];
        const bz = s[j * 2 + 3];
        T[n * 8] = ax + (bx - ax) * t;
        T[n * 8 + 1] = az + (bz - az) * t;
        T[n * 8 + 2] = Math.atan2(bz - az, bx - ax);
        T[n * 8 + 3] = em;
        T[n * 8 + 4] = g.col;
        T[n * 8 + 5] = g.row;
        T[n * 8 + 6] = ci;
        n++;
      }
      return { n, screen };
    }
    // screen-sized: straight, along the spine's local direction at the anchor
    let ax: number;
    let az: number;
    let ang = 0;
    if (l.band) {
      ax = s[(N >> 1) * 2];
      az = s[(N >> 1) * 2 + 1] - em * cap * 2.4; // just north of the camp
    } else {
      // nearest spine point to the view centre (on the right world copy)
      let best = Infinity;
      let bi = 0;
      let shift = 0;
      const mx = s[(N >> 1) * 2];
      shift = Math.round((view.cx - mx) / W) * W;
      for (let i = 0; i < N; i++) {
        const d = Math.hypot(s[i * 2] + shift - view.cx, s[i * 2 + 1] - view.cz);
        if (d < best) {
          best = d;
          bi = i;
        }
      }
      ax = s[bi * 2] + shift;
      az = s[bi * 2 + 1];
      const i0 = Math.max(0, bi - 1);
      const i1 = Math.min(N - 1, bi + 1);
      ang = Math.atan2(s[i1 * 2 + 1] - s[i0 * 2 + 1], s[i1 * 2] - s[i0 * 2]);
      ang = Math.max(-MAX_TILT * 0.6, Math.min(MAX_TILT * 0.6, ang));
      // pinned to the visible area: pull the anchor into the view if the realm is there too
      const hx = view.widthKm * 0.36;
      const hz = view.heightKm * 0.34;
      const qx = Math.max(view.cx - hx, Math.min(view.cx + hx, ax));
      const qz = Math.max(view.cz - hz, Math.min(view.cz + hz, az));
      if ((qx !== ax || qz !== az) && this.ownerAt(qx, qz) === l.id) {
        ax = qx;
        az = qz;
      } else if (best > 0.5 * view.widthKm && this.ownerAt(view.cx, view.cz) === l.id) {
        ax = view.cx;
        az = view.cz - view.heightKm * 0.22;
      }
      ax -= shift;
    }
    const track = (l.band ? 0.06 : 0.16) * em;
    const total = advSum * em + track * (chars.length - 1);
    const ca = Math.cos(ang);
    const sa = Math.sin(ang);
    let pos = -total / 2;
    for (let ci = 0; ci < chars.length; ci++) {
      const g = glyphs[ci];
      const adv = (g?.adv ?? 0.6) * em;
      const mid = pos + adv / 2;
      pos += adv + track;
      if (!g || g.col < 0 || n >= maxN) continue;
      T[n * 8] = ax + ca * mid;
      T[n * 8 + 1] = az + sa * mid;
      T[n * 8 + 2] = ang;
      T[n * 8 + 3] = em;
      T[n * 8 + 4] = g.col;
      T[n * 8 + 5] = g.row;
      T[n * 8 + 6] = ci;
      n++;
    }
    return { n, screen };
  }

  private layout(view: LabelView): void {
    this.dirty = false;
    const P = this.aPos.array as Float32Array;
    const G = this.aGlyph.array as Float32Array;
    const T = this.aTint.array as Float32Array;
    const placed: Placed[] = [];
    const store: Float32Array[] = [];
    const screenOf: boolean[] = [];
    for (const l of this.labels.values()) {
      const { n, screen } = this.place(l, view);
      if (!n) continue;
      const tmp = this.tmp.slice(0, n * 8);
      let minX = Infinity;
      let maxX = -Infinity;
      let minZ = Infinity;
      let maxZ = -Infinity;
      for (let i = 0; i < n; i++) {
        const r = tmp[i * 8 + 3] * 0.55;
        minX = Math.min(minX, tmp[i * 8] - r);
        maxX = Math.max(maxX, tmp[i * 8] + r);
        minZ = Math.min(minZ, tmp[i * 8 + 1] - r);
        maxZ = Math.max(maxZ, tmp[i * 8 + 1] + r);
      }
      const prio =
        (l.id === view.follow ? 4e9 : 0) +
        (l.id === view.selected ? 2e9 : 0) +
        (screen && !l.band ? 1e9 : 0) +
        (l.band ? 0 : 1e8 * (l.style + 1)) +
        l.area;
      placed.push({ l, n0: store.length, n1: n, minX, maxX, minZ, maxZ, prio });
      store.push(tmp);
      screenOf.push(screen);
    }
    // collisions: higher priority wins, the loser fades out (a gap of ~0.15 em keeps names apart)
    const order = placed.map((_, i) => i).sort((a, b) => placed[b].prio - placed[a].prio);
    const kept: Placed[] = [];
    for (const i of order) {
      const p = placed[i];
      const pad = 0.15 * (store[p.n0][3] || 0);
      let hit = false;
      if (p.l.alive) {
        for (const q of kept) {
          if (p.minX - pad < q.maxX && p.maxX + pad > q.minX && p.minZ - pad < q.maxZ && p.maxZ + pad > q.minZ) {
            hit = true;
            break;
          }
        }
      }
      const showT = hit ? 0 : 1;
      if (p.l.showT !== showT) {
        p.l.showT = showT;
        this.dirty = true;
      }
      if (!hit && p.l.alive) kept.push(p);
    }
    let n = 0;
    for (let pi = 0; pi < placed.length; pi++) {
      const p = placed[pi];
      const l = p.l;
      const a = l.alpha * l.show * (l.modeFade * l.modeFade);
      if (a <= 0.002) continue;
      const tmp = store[p.n0];
      const styleCode = l.style + (screenOf[pi] ? 10 : 0);
      for (let i = 0; i < p.n1 && n < MAX_LETTERS; i++) {
        P[n * 4] = tmp[i * 8];
        P[n * 4 + 1] = tmp[i * 8 + 1];
        P[n * 4 + 2] = tmp[i * 8 + 2];
        P[n * 4 + 3] = tmp[i * 8 + 3];
        G[n * 4] = tmp[i * 8 + 4];
        G[n * 4 + 1] = tmp[i * 8 + 5];
        G[n * 4 + 2] = styleCode;
        G[n * 4 + 3] = a;
        T[n * 4] = l.tint[0];
        T[n * 4 + 1] = l.tint[1];
        T[n * 4 + 2] = l.tint[2];
        T[n * 4 + 3] = l.born + tmp[i * 8 + 6] * 0.07;
        n++;
      }
    }
    this.geo.instanceCount = n;
    this.aPos.needsUpdate = true;
    this.aGlyph.needsUpdate = true;
    this.aTint.needsUpdate = true;
  }

  /** First glyph of a name (for the stamp's embossed initial). */
  glyphFor(ch: string): { col: number; row: number } | null {
    const g = this.atlas.get(ch.toLocaleUpperCase("pt-BR"));
    return g && g.col >= 0 ? { col: g.col, row: g.row } : null;
  }

  get atlasTexture(): THREE.Texture {
    return this.atlas.texture;
  }

  dispose(): void {
    this.geo.dispose();
    for (const m of this.mats) m.dispose();
    this.atlas.dispose();
  }
}
