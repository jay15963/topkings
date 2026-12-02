/**
 * Curved civ labels (GDD §3 "rótulos curvos", M1-SPEC §6 look): letters of FIXED km height laid along the
 * polity's LabelSpec spine (Catmull-Rom), letter-spaced like an engraved map, lying on the terrain.
 * Serif small caps (Cinzel SDF atlas, ./glyphs.ts); dark ink with a paper halo, a gold-leaf outline for
 * kingdoms and empires; at night the ink turns moon-pale on a deep halo. Baselines tilt at most ±35°,
 * letters are capped in km and fitted to the spine, tracking is capped. When a realm's letters would grow
 * past ~40 px the name leaves its spine and is pinned, screen-sized, to the visible part of the realm
 * (down to ~300 km). Bands get a small italic "Bando de X" above their camp (screen-sized) from Campanha
 * on (in the Atlas a band is only its camp icon, unless followed/selected). Overlapping names are culled in
 * SCREEN space with priority (followed > selected > pinned realm > stage > population, with hysteresis
 * for names already shown): a band that does not fit tries its bare name ("ZULETH"), else it fades out.
 * Names under the unexplored cloud sea never show (CPU cull + per-letter fade, drawn below the clouds).
 * A newborn's name is written letter by letter (ink blooms in), names that die fade, spines ease.
 */
import * as THREE from "three";
import type { FrameInfo, SharedUniforms } from "../core/contract";
import { RENDER_ORDER, kmPerPixelAt } from "../core/contract";
import { WORLD_GLSL } from "../core/glsl";
import { HALF_W, W, project } from "../core/projection";
import { POLITY_STAGE_LABEL, SETTLEMENT_FLAG, type LabelSpec, type PolityStage, type SettlementBlock } from "../../sim/types";
import { COLS, GlyphAtlas, ROWS } from "./glyphs";
import type { PolityLite } from "./input";

const N = 9;
const MAX_LETTERS = 6000;
/**
 * World-anchored (spine) names are fully shown down to WORLD_NAME_FULL_W of view width and gone by
 * WORLD_NAME_MIN_W (km): through the Campanha and the first steps of the Campo every realm keeps its name;
 * closer, the names that are big on screen are pinned (screen-sized) instead.
 */
const WORLD_NAME_FULL_W = 1150;
const WORLD_NAME_MIN_W = 700;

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
varying float vPx;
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
  // world names stay full through Campanha and hand over to the pinned names early in Campo (labels.ts
  // WORLD_NAME_MIN_W / WORLD_NAME_FULL_W: the CPU stops placing them below the same widths)
  float bandFade = mix(smoothstep(${WORLD_NAME_MIN_W.toFixed(1)}, ${WORLD_NAME_FULL_W.toFixed(1)}, uWidthKm), smoothstep(260.0, 420.0, uWidthKm) * mix(1.0, 0.8, smoothstep(1.4, 2.0, uBand)), screenSized);
  vec2 ll = xzToLonLat(c);
  // the cloud sea's bank billows past the explored mask: fade on the worst of 5 probes around the letter
  float em = iPos.w;
  float g = gessoAt(ll);
  g = max(g, gessoAt(xzToLonLat(c + vec2(em, 0.0))));
  g = max(g, gessoAt(xzToLonLat(c - vec2(em, 0.0))));
  g = max(g, gessoAt(xzToLonLat(c + vec2(0.0, em))));
  g = max(g, gessoAt(xzToLonLat(c - vec2(0.0, em))));
  vA = iGlyph.w * appear * sizeFade * bandFade * uVis * (1.0 - smoothstep(0.08, 0.3, g));
  vStyle = style;
  vTint = iTint.rgb;
  vDay = daylightAt(ll);
  vWet = 1.0 - smoothstep(0.2, 1.8, t);
  vPx = px;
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
varying float vPx;
void main() {
  if (vA <= 0.003) discard;
  float d = texture(tAtlas, vUv).r;
  float w = max(fwidth(d), 1e-4) * 0.7;
  // small names (the dense mosaic's little realms) drop the gold leaf and are inked a touch bolder:
  // crisp dark ink on a paper halo reads better than thin strokes at 8-12 px
  float gildK = smoothstep(15.0, 23.0, vPx);
  float bold = (vStyle > 2.5 ? 0.04 : 0.07) * (1.0 - smoothstep(12.0, 23.0, vPx));
  float fill = smoothstep(0.5 - bold - w, 0.5 - bold + w, d);
  bool gilded = vStyle >= 0.5 && vStyle < 2.5;
  float olW = vStyle >= 1.5 ? 0.14 : 0.105;
  float outline = gilded ? smoothstep(0.5 - olW - w, 0.5 - olW + w, d) * gildK : 0.0;
  float day = smoothstep(0.12, 0.7, vDay);
  bool bandStyle = vStyle > 2.5;
  // paper halo: wider and denser for the small band names (they sit on busy terrain) and at night
  // (city candles and Veio glow around them); spread runs out at d = 0 (7 atlas px outside the ink)
  // small names (dense mosaic) get the band's denser halo too: legible on any wash
  float smallK = bandStyle ? 1.0 : 1.0 - gildK;
  float haloIn = mix(0.03, mix(0.14, 0.07, smallK), day);
  float halo = smoothstep(haloIn, 0.5 - 0.1, d);
  vec3 ink = mix(srgb2lin(vec3(0.12, 0.085, 0.065)), vTint * 0.3, 0.3);
  if (bandStyle) ink = mix(ink, vTint * 0.22, 0.22);    // bands: a touch tinted, still dark enough to read
  else ink *= mix(1.0, 0.6, smallK);                    // small realm names: deeper ink
  // night: moon-pale ink, bright enough to read on a dark realm, on a deep halo
  ink = mix(srgb2lin(vec3(1.0, 0.97, 0.9)) * 1.25, ink, day);
  vec3 paper = mix(srgb2lin(vec3(0.05, 0.055, 0.12)), srgb2lin(vec3(0.97, 0.92, 0.79)), day);
  float glint = 0.5 + 0.5 * sin(uRealTime * 1.6 + vUv.x * 90.0 + uGyro.x * 3.0 - uGyro.y * 2.0);
  vec3 gold = srgb2lin(vec3(0.98, 0.82, 0.47)) * (0.9 + 0.3 * glint * glint);
  vec3 col = paper;
  float a = halo * mix(0.8, bandStyle ? 0.74 : mix(gilded ? 0.34 : 0.44, 0.62, smallK), day);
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
const BAND_CAP_PX = 11;
/** Band names show from this view width down (km); wider (Atlas) a band is only its camp icon. */
const BAND_NAME_MAX_W = 7000;
const BAND_NAME_FADE_W = 700;
/** Gap kept between two names on screen (px). */
const LABEL_GAP_PX = 9;
/** Perpendicular nudges tried (in line heights) when a name sits on a map mark or under the HUD. */
const NUDGES = [0, 1, -1, 2, -2];
/** Re-read the HUD's on-screen rects this often (s). */
const HUD_POLL_S = 0.5;
/** Minimum real seconds between label layouts caused only by data (not view) changes. */
const LAYOUT_DATA_S = 0.4;
/**
 * Smallest cap height a world-anchored name is written at, px. A small realm whose name would be smaller
 * is lettered at this size if the name still lies inside the realm (tight tracking), else it waits for a
 * closer zoom: no illegible ink scribbles in the dense Old World mosaic.
 */
const MIN_CAP_PX = 8;
/** The floor on a small (phone) viewport: high-DPR screens held close read a 7 px cap fine. */
const MIN_CAP_PX_SMALL = 7;
/** Steepest baseline allowed (rad): names read horizontal-ish. */
const MAX_TILT = (35 * Math.PI) / 180;
/** Campanha (view narrower than READ_GROW_MAX_W km): world names whose cap shows smaller than READ_CAP_PX
 *  on screen (after the tilt's foreshortening) are raised to it when the raised name still fits inside
 *  the realm; the step-down settings tried against collisions never go below it there either. */
const READ_CAP_PX = 11;
const READ_GROW_MAX_W = 3200;
/** Baselines the compact fallback name tries (rad), straight first. */
const FALLBACK_ANGLES = [0, 0.36, -0.36, MAX_TILT, -MAX_TILT];

const VOWEL = /[AEIOUYÁÂÃÀÉÊÍÓÔÕÚÜ]/;
/**
 * Short form of a realm name for a tight spot: its longest word cut after a consonant ("SIZH.", "MOMD."),
 * the word itself when already short. Null when nothing shorter than the name exists.
 */
function abbrevOf(text: string): string | null {
  const words = text.split(/\s+/).filter(Boolean);
  if (!words.length) return null;
  let w = words[0];
  for (const x of words) if (Array.from(x).length > Array.from(w).length) w = x;
  const ch = Array.from(w);
  let out = w;
  if (ch.length > 5) {
    let k = 3;
    while (k < ch.length - 2 && k < 5 && VOWEL.test(ch[k - 1])) k++;
    out = ch.slice(0, k).join("") + ".";
  }
  return out !== text ? out : words.length === 1 && ch.length <= 5 ? out : null;
}

/**
 * The abbreviations a name may take, shortest first: abbrevOf's cut, then the same word cut one letter
 * later each step, then the whole word ("NES." -> "NESS." -> "NESSA." -> "NESSARA").
 */
function abbrevCandidates(text: string): string[] {
  const base = abbrevOf(text);
  if (!base) return [];
  const out = [base];
  const words = text.split(/\s+/).filter(Boolean);
  let w = words[0];
  for (const x of words) if (Array.from(x).length > Array.from(w).length) w = x;
  const ch = Array.from(w);
  const k0 = base.endsWith(".") ? Array.from(base).length - 1 : ch.length;
  for (let k = k0 + 1; k < ch.length - 1; k++) out.push(ch.slice(0, k).join("") + ".");
  if (w !== text && w !== base) out.push(w);
  return out;
}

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
  pop: number;
  /** Bands: bare name ("ZULETH") used when the full "BANDO DE ZULETH" does not fit. */
  short: string;
  /** Index of the variant shown (bands: 1 = bare name; realms: 1+ = tighter / compact settings). */
  vi: number;
  /** Collision visibility, eased toward showT. */
  show: number;
  showT: number;
  /** 0 world (on the spine), 1 pinned (screen-sized near the view) — the label fades through a switch. */
  mode: number;
  modeFade: number;
  /** Perpendicular nudge (line heights) the name sits at, to clear map marks / the HUD. */
  nudge: number;
  /** Capital (scene xz), anchor of the compact straight fallback name; NaN when unknown. */
  capX: number;
  capZ: number;
}

/** A Nascente for label avoidance (its Atlas medallion / monument is a map mark names must not cover). */
export interface MarkSite {
  lon: number;
  lat: number;
  power: number;
}

/** A soft obstacle on screen (CSS px box + weight; Infinity weight = hard for normal names). */
interface Obstacle {
  b: Box;
  w: number;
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
/** True when the scene point is explored by the followed lineage (not under the cloud sea). */
export type ExploredAt = (x: number, z: number) => boolean;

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

type Box = [number, number, number, number];

/** One candidate layout of a label (letters in `tmp` order) and its screen box (CSS px). */
interface Variant {
  letters: Float32Array;
  n: number;
  screen: boolean;
  box: Box | null;
  /** Per-letter screen rects (CSS px, 4 per letter): collisions are tested letter by letter, so a
   *  diagonal name no longer blocks the whole bounding box of its slant. */
  rects: Float32Array | null;
  /** Fraction of the letters under the cloud sea. */
  fogged: number;
  /** Perpendicular nudge applied (line heights). */
  nudge: number;
  /** False when the layout is only kept for a fade-out (illegible / does not fit its realm). */
  ok: boolean;
}

interface Placed {
  l: Label;
  v: Variant[];
  prio: number;
}

const V3 = new THREE.Vector3();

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
  private exploredAt: ExploredAt = () => true;
  private fogOn = false;
  private bandK = 1;
  private cam: THREE.PerspectiveCamera | null = null;
  private vpW = 1;
  private vpH = 1;
  private lastView: LabelView = { kmpp: 0, cx: 0, cz: 0, widthKm: 0, heightKm: 0, follow: 0, selected: 0 };
  // scratch letters for one label before collision
  private tmp = new Float32Array(256 * 8);
  /** Nascentes (scene xz + power) whose medallions / monuments names keep clear of. */
  private sites: { x: number; z: number; power: number }[] = [];
  private getSettlements: () => SettlementBlock | null = () => null;
  /** Veio paths (scene xz, unwrapped x) names try not to sit across. */
  private veios: Float32Array[] = [];
  /** Veio polylines on screen this layout (CSS px, thinned to ~6 px steps) with their boxes. */
  private veioScreen: { b: Box; pts: number[] }[] = [];
  /** HUD element rects (CSS px, canvas space), polled from the DOM. */
  private hud: Box[] = [];
  private hudKey = "";
  private hudT = 1e9;
  private sinceLayout = 1e9;
  /** Obstacles of the current layout. */
  private obstacles: Obstacle[] = [];
  /** Debug: realm names hidden by the last layout, with the reason. */
  private hidden: string[] = [];
  /** Legibility floor of this viewport (px). */
  private minCap = MIN_CAP_PX;
  /** 1 while world names are fully shown, 0 once they hand over to the pinned names (view width). */
  private worldK = 1;
  /** cos of the camera tilt at the view centre: a name lying on the tilted ground shows its cap height
   *  foreshortened by it (the px sizes above are measured along the ground). */
  private tiltCos = 1;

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
      // drawn BELOW the unexplored cloud sea (fog layer, politicalFx + 2): no name ever shows through it
      mesh.renderOrder = RENDER_ORDER.politicalFx + 1;
      mesh.name = `political-labels-${i}`;
      this.mats.push(m);
      this.meshes.push(mesh);
      this.object.add(mesh);
    }
  }

  setOwnerLookup(fn: OwnerAt): void {
    this.ownerAt = fn;
  }

  setExploredLookup(fn: ExploredAt): void {
    this.exploredAt = fn;
  }

  /** Map marks names avoid: Nascentes (static) and the settlement block (latest snapshot). */
  setMarks(sites: MarkSite[], settlements: () => SettlementBlock | null, veios: { points: [number, number][] }[] = []): void {
    this.veios = veios.map((v) => {
      const out = new Float32Array(v.points.length * 2);
      v.points.forEach(([lon, lat], i) => {
        // longitudes are unwrapped (may pass ±180): keep the polyline continuous in scene x
        const k = Math.round(lon / 360);
        project(lon - k * 360, lat, XZ);
        out[i * 2] = XZ.x + k * W;
        out[i * 2 + 1] = XZ.z;
      });
      return out;
    });
    this.sites = sites.map((s) => {
      project(s.lon, s.lat, XZ);
      return { x: XZ.x, z: XZ.z, power: s.power };
    });
    this.getSettlements = settlements;
    this.dirty = true;
  }

  /** Re-tint names with the palette's display colours (neighbour-contrast turns). */
  retint(color: (id: number) => readonly number[] | null): void {
    for (const l of this.labels.values()) {
      const c = color(l.id);
      if (!c) continue;
      const t0 = srgbToLin(c[0]);
      const t1 = srgbToLin(c[1]);
      const t2 = srgbToLin(c[2]);
      if (t0 !== l.tint[0] || t1 !== l.tint[1] || t2 !== l.tint[2]) {
        l.tint = [t0, t1, t2];
        this.dirty = true;
      }
    }
  }

  /** Re-run the layout on the next frame (e.g. the explored mask changed). */
  invalidate(): void {
    this.dirty = true;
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
      let capX = NaN;
      let capZ = NaN;
      if (!band && p.capitalLon !== undefined && p.capitalLat !== undefined) {
        project(p.capitalLon, p.capitalLat, XZ);
        capX = XZ.x;
        capZ = XZ.z;
      }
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
          pop: p.pop ?? 0,
          short: band ? p.shortName.toLocaleUpperCase("pt-BR") : text,
          vi: 0,
          show: 0,
          showT: 1,
          mode: 0,
          modeFade: 1,
          nudge: 0,
          capX: NaN,
          capZ: NaN,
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
        l.pop = p.pop ?? l.pop;
        l.short = band ? p.shortName.toLocaleUpperCase("pt-BR") : text;
        l.alive = true;
      }
      if (!Number.isNaN(capX)) {
        // the capital on the spine's world copy
        capX += Math.round((l.cur[(N >> 1) * 2] - capX) / W) * W;
        l.capX = capX;
        l.capZ = capZ;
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
    const fogOn = u.uGesso.value > 0.3;
    if (fogOn !== this.fogOn) {
      this.fogOn = fogOn;
      this.dirty = true;
    }
    // band names: none in the Atlas (the camp icon is enough), fading in through early Campanha
    const bandK = 1 - Math.min(1, Math.max(0, (v.widthKm - (BAND_NAME_MAX_W - BAND_NAME_FADE_W)) / BAND_NAME_FADE_W));
    if (Math.abs(bandK - this.bandK) > 0.02 || (bandK !== this.bandK && (bandK === 0 || bandK === 1))) {
      this.bandK = bandK;
      this.dirty = true;
    }
    this.cam = f.camera3;
    this.vpW = v.viewportWidth;
    this.vpH = v.viewportHeight;
    this.hudT += f.dt;
    if (this.hudT >= HUD_POLL_S) {
      this.hudT = 0;
      this.pollHud(f.renderer.domElement);
    }
    const lv = this.lastView;
    let viewMoved = false;
    if (
      Math.abs(kmpp / Math.max(lv.kmpp, 1e-9) - 1) > 0.03 ||
      Math.hypot(v.centerX - lv.cx, v.centerZ - lv.cz) > 0.025 * v.widthKm ||
      follow !== lv.follow ||
      selected !== lv.selected
    ) {
      this.dirty = true;
      viewMoved = true;
    }
    // A layout costs 5-30 ms with a full world of realms. View changes lay out at once; data changes
    // (palette retints, polity lists, fog) arrive with every sim snapshot and coalesce to at most one
    // layout per LAYOUT_DATA_S of real time, so a running clock no longer pays it nearly every frame.
    this.sinceLayout += f.dt;
    if (this.dirty && (viewMoved || this.sinceLayout >= LAYOUT_DATA_S)) {
      this.sinceLayout = 0;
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
  private place(
    l: Label,
    view: LabelView,
    text: string = l.text,
    grow = false,
    scale = 1,
    floorPx = this.minCap,
  ): { n: number; screen: boolean; capPx: number } {
    const chars = Array.from(text);
    if (!chars.length) return { n: 0, screen: false, capPx: 0 };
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
    // km per px AT the name (a tilted view enlarges the near half of the map)
    const kmpp = this.kmppAt(s[(N >> 1) * 2], s[(N >> 1) * 2 + 1], view);
    if (!l.band) {
      em = l.size / cap;
      // fit the spine (never wider than ~92% of it with the tightest tracking)
      em = Math.min(em, (0.92 * L) / Math.max(0.5, advSum + 0.1 * (chars.length - 1)));
      em *= scale;
      const capPx = (em * cap) / kmpp;
      // as the world names leave (early Campo) the realms big on screen are pinned at a lower threshold
      const pinAt = PIN_CAP_PX * (0.42 + 0.58 * this.worldK);
      const wantPin = capPx > pinAt * (l.mode === 1 ? 0.85 : 1);
      if (wantPin !== (l.mode === 1)) {
        l.mode = wantPin ? 1 : 0;
        l.modeFade = 0;
      }
      screen = wantPin;
      if (screen) em = (PIN_CAP_TARGET_PX * (1 + 0.45 * this.worldK) * (l.style >= 1 ? 1.12 : 1) * view.kmpp) / cap;
      // a small realm's name raised to the legibility floor (it may run past the spine's ends: the caller
      // checks that every letter still lies inside the realm)
      else if (grow && capPx < floorPx) em = (floorPx * kmpp) / cap;
    } else {
      em = (BAND_CAP_PX * kmpp) / cap;
    }
    const capPxOut = (em * cap) / kmpp;
    const T = this.tmp;
    let n = 0;
    const maxN = T.length / 8;
    if (!screen) {
      const minTrack = grow ? 0.06 : 0.1;
      const track = chars.length > 1 ? Math.min(0.6 * em, Math.max(minTrack * em, (L * 0.82 * scale - advSum * em) / gaps)) : 0;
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
        T[n * 8 + 2] = Math.max(-MAX_TILT * 1.2, Math.min(MAX_TILT * 1.2, Math.atan2(bz - az, bx - ax)));
        T[n * 8 + 3] = em;
        T[n * 8 + 4] = g.col;
        T[n * 8 + 5] = g.row;
        T[n * 8 + 6] = ci;
        n++;
      }
      return { n, screen, capPx: capPxOut };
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
    return { n, screen, capPx: capPxOut };
  }

  /** km per CSS px at a scene point (perspective: proportional to its distance to the camera). */
  private kmppAt(x: number, z: number, view: LabelView): number {
    const cam = this.cam;
    const base = Math.max(view.kmpp, 1e-6);
    if (!cam) return base;
    const cp = cam.position;
    x += Math.round((view.cx - x) / W) * W;
    const dc = Math.hypot(view.cx - cp.x, cp.y, view.cz - cp.z);
    const d = Math.hypot(x - cp.x, cp.y, z - cp.z);
    return Math.max(1e-6, (base * d) / Math.max(dc, 1e-6));
  }

  /** Screen box (CSS px) of laid letters + the fraction under the cloud sea; box null when off screen. */
  private measure(tmp: Float32Array, n: number, view: LabelView): { box: Box | null; rects: Float32Array | null; fogged: number } {
    const cam = this.cam;
    let fog = 0;
    if (this.fogOn) {
      for (let i = 0; i < n; i++) if (!this.exploredAt(tmp[i * 8], tmp[i * 8 + 1])) fog++;
    }
    const fogged = n ? fog / n : 0;
    if (!cam || !n) return { box: null, rects: null, fogged };
    const rects = new Float32Array(n * 4);
    let nr = 0;
    const shift = Math.round((view.cx - tmp[0]) / W) * W;
    const cp = cam.position;
    // km per px per km of distance (kmpp at the view centre / its distance to the camera)
    const pxA = view.kmpp / Math.max(1e-6, Math.hypot(view.cx - cp.x, cp.y, view.cz - cp.z));
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (let i = 0; i < n; i++) {
      const x = tmp[i * 8] + shift;
      const z = tmp[i * 8 + 1];
      V3.set(x, 0, z).project(cam);
      if (V3.z > 1) continue; // behind the camera
      const sx = (V3.x * 0.5 + 0.5) * this.vpW;
      const sy = (0.5 - V3.y * 0.5) * this.vpH;
      // half extent of the letter in px at its own distance (tilted view: far letters are smaller)
      const kpp = Math.max(1e-6, Math.hypot(x - cp.x, cp.y, z - cp.z) * pxA);
      const r = (tmp[i * 8 + 3] * 0.55) / kpp;
      rects[nr * 4] = sx - r;
      rects[nr * 4 + 1] = sy - r * 0.85;
      rects[nr * 4 + 2] = sx + r;
      rects[nr * 4 + 3] = sy + r * 0.85;
      nr++;
      minX = Math.min(minX, sx - r);
      maxX = Math.max(maxX, sx + r);
      minY = Math.min(minY, sy - r);
      maxY = Math.max(maxY, sy + r);
    }
    if (!(minX < maxX)) return { box: null, rects: null, fogged };
    const m = 40;
    if (maxX < -m || minX > this.vpW + m || maxY < -m || minY > this.vpH + m) return { box: null, rects: null, fogged };
    return { box: [minX, minY, maxX, maxY], rects: rects.subarray(0, nr * 4), fogged };
  }

  /**
   * Screen rects of the HUD (top cartouche, corner buttons, notices...): the canvas' sibling overlays,
   * walked down to their visible, not-screen-sized pieces. Names never sit under them.
   */
  private pollHud(canvas: HTMLCanvasElement): void {
    const root = canvas.parentElement;
    if (!root) return;
    const cr = canvas.getBoundingClientRect();
    const vw = cr.width;
    const vh = cr.height;
    const out: Box[] = [];
    const walk = (el: Element, depth: number) => {
      for (const c of Array.from(el.children)) {
        if (c === canvas || out.length > 80) continue;
        const r = c.getBoundingClientRect();
        // dialogs / cards (the band chooser...) block names whole, whatever their size
        const small = (r.width < vw * 0.5 && r.height < vh * 0.55) || (c.getAttribute("role") === "dialog" && r.width < vw * 0.9);
        // closed menus / fans are kept in the DOM hidden from assistive tech: they cover nothing
        if (c.getAttribute("aria-hidden") === "true") continue;
        if (small) {
          if (r.width < 2 || r.height < 2) continue;
          const cs = getComputedStyle(c);
          if (cs.visibility === "hidden" || cs.display === "none" || parseFloat(cs.opacity) < 0.05) continue;
          // a bare click-through wrapper (e.g. the map-mode toggle around its closed fan, no paint of its
          // own): only its visible pieces count
          const painted =
            cs.backgroundImage !== "none" ||
            !/rgba\([^)]*,\s*0\)|transparent/.test(cs.backgroundColor) ||
            cs.boxShadow !== "none" ||
            parseFloat(cs.borderTopWidth) > 0;
          if (cs.pointerEvents === "none" && !painted && c.children.length && depth < 6) {
            walk(c, depth + 1);
            continue;
          }
          // off the canvas entirely
          if (r.right < cr.left || r.left > cr.right || r.bottom < cr.top || r.top > cr.bottom) continue;
          out.push([r.left - cr.left, r.top - cr.top, r.right - cr.left, r.bottom - cr.top]);
        } else if (depth < 4) walk(c, depth + 1);
      }
    };
    walk(root, 0);
    const key = out.map((b) => b.map((x) => Math.round(x / 4)).join(",")).join(";");
    if (key !== this.hudKey) {
      this.hudKey = key;
      this.hud = out;
      this.dirty = true;
    }
  }

  /** Screen point of a scene point (CSS px) on the world copy nearest the view; false when off screen. */
  private toScreen(x: number, z: number, view: LabelView, out: [number, number]): boolean {
    const cam = this.cam;
    if (!cam) return false;
    x += Math.round((view.cx - x) / W) * W;
    V3.set(x, 0, z).project(cam);
    if (V3.z > 1) return false;
    out[0] = (V3.x * 0.5 + 0.5) * this.vpW;
    out[1] = (0.5 - V3.y * 0.5) * this.vpH;
    return out[0] > -60 && out[0] < this.vpW + 60 && out[1] > -60 && out[1] < this.vpH + 60;
  }

  /** Map marks on screen this layout: the HUD, Nascente medallions / monuments, town and capital standards. */
  private buildObstacles(view: LabelView): void {
    const obs: Obstacle[] = [];
    // the HUD keeps a breathing margin (names never kiss a button or the date cartouche), and the four HUD
    // corners + the top centre stay reserved even before / between DOM polls (desktop and phone)
    const small = this.vpH < 520 || this.vpW < 900;
    const pad = small ? 8 : 12;
    for (const b of this.hud) obs.push({ b: [b[0] - pad, b[1] - pad, b[2] + pad, b[3] + pad], w: Infinity });
    {
      const W0 = this.vpW;
      const H0 = this.vpH;
      const topH = small ? 50 : 72;
      const cornerW = small ? Math.min(150, W0 * 0.18) : Math.min(260, W0 * 0.16);
      const botH = small ? 58 : 84;
      const midW = small ? Math.min(300, W0 * 0.36) : Math.min(460, W0 * 0.3);
      obs.push({ b: [(W0 - midW) / 2, -10, (W0 + midW) / 2, topH], w: Infinity });
      obs.push({ b: [W0 - cornerW, -10, W0 + 10, topH], w: Infinity });
      obs.push({ b: [-10, H0 - botH, cornerW, H0 + 10], w: Infinity });
      obs.push({ b: [W0 - cornerW, H0 - botH, W0 + 10, H0 + 10], w: Infinity });
    }
    const sp: [number, number] = [0, 0];
    const kmpp = Math.max(view.kmpp, 1e-6);
    // lume/fx.ts: medallion px = (15 + 9 power) * mix(0.85, 1, lumeViewScale()), quad half-size 0.8 of it
    const viewScale = Math.min(1.15, Math.max(0.62, this.vpH / 720));
    const medScale = 0.85 + 0.15 * viewScale;
    for (const s of this.sites) {
      if (this.fogOn && !this.exploredAt(s.x, s.z)) continue;
      if (!this.toScreen(s.x, s.z, view, sp)) continue;
      // the visible disc is ~3/4 of the quad, floating a few px above the site; up close the fixed-size
      // monument itself (~30 km across) is what must stay readable
      const med = (15 + 9 * s.power) * medScale * 0.8 * 0.75;
      const mon = 15 / kmpp;
      const r = Math.max(med, mon);
      const cy = sp[1] - (med >= mon ? 8 : 0);
      obs.push({ b: [sp[0] - r, cy - r, sp[0] + r, cy + r], w: 3 });
    }
    const st = this.getSettlements();
    if (st) {
      const foot = [3, 5, 8, 12, 18];
      for (let i = 0; i < st.count; i++) {
        const stage = st.stage[i];
        const cap = (st.flags[i] & SETTLEMENT_FLAG.capital) !== 0;
        if (stage < 2 && !cap) continue;
        // the standard only stands while the miniature is too small to read (cities/marks.ts)
        if (foot[Math.min(4, stage)] / kmpp >= 44) continue;
        project(st.lon[i], st.lat[i], XZ);
        if (this.fogOn && !this.exploredAt(XZ.x, XZ.z)) continue;
        if (!this.toScreen(XZ.x, XZ.z, view, sp)) continue;
        // gonfalon: centred 1.05 half-heights above the town (cities/marks.ts)
        const px = 4.2 + stage * 1.6 + (cap ? 2 : 0);
        const cy = sp[1] - 1.05 * px;
        obs.push({ b: [sp[0] - px * 0.85, cy - px * 1.35, sp[0] + px * 0.85, cy + px * 1.2], w: cap ? 2 : 1 + 0.25 * stage });
      }
    }
    this.obstacles = obs;
    // Veios: thin gold threads; a name across one is allowed but a clear spot is preferred
    const vs: { b: Box; pts: number[] }[] = [];
    const cam = this.cam;
    if (cam) {
      for (const v of this.veios) {
        const pts: number[] = [];
        let minX = Infinity;
        let minY = Infinity;
        let maxX = -Infinity;
        let maxY = -Infinity;
        const shift = Math.round((view.cx - v[0]) / W) * W;
        let lx = 1e9;
        let ly = 1e9;
        const flush = () => {
          if (pts.length >= 4) vs.push({ b: [minX, minY, maxX, maxY], pts: pts.slice() });
          pts.length = 0;
          minX = minY = Infinity;
          maxX = maxY = -Infinity;
          lx = ly = 1e9;
        };
        for (let i = 0; i < v.length; i += 2) {
          if (this.fogOn && !this.exploredAt(v[i], v[i + 1])) {
            flush();
            continue;
          }
          V3.set(v[i] + shift, 0, v[i + 1]).project(cam);
          if (V3.z > 1) {
            flush();
            continue;
          }
          const x = (V3.x * 0.5 + 0.5) * this.vpW;
          const y = (0.5 - V3.y * 0.5) * this.vpH;
          if (Math.abs(x - lx) + Math.abs(y - ly) < 6 && i + 2 < v.length) continue;
          pts.push(x, y);
          lx = x;
          ly = y;
          minX = Math.min(minX, x);
          minY = Math.min(minY, y);
          maxX = Math.max(maxX, x);
          maxY = Math.max(maxY, y);
        }
        flush();
      }
    }
    this.veioScreen = vs.filter((q) => q.b[2] > 0 && q.b[0] < this.vpW && q.b[3] > 0 && q.b[1] < this.vpH);
  }

  /** Does the polyline cross (or lie inside) the box? */
  private static polyHitsBox(pts: number[], b: Box): boolean {
    for (let i = 0; i + 3 < pts.length; i += 2) {
      const x0 = pts[i];
      const y0 = pts[i + 1];
      const x1 = pts[i + 2];
      const y1 = pts[i + 3];
      // Liang-Barsky clip of the segment against the box
      let t0 = 0;
      let t1 = 1;
      const dx = x1 - x0;
      const dy = y1 - y0;
      const p = [-dx, dx, -dy, dy];
      const q = [x0 - b[0], b[2] - x0, y0 - b[1], b[3] - y0];
      let hit = true;
      for (let k = 0; k < 4; k++) {
        if (p[k] === 0) {
          if (q[k] < 0) {
            hit = false;
            break;
          }
        } else {
          const r = q[k] / p[k];
          if (p[k] < 0) t0 = Math.max(t0, r);
          else t1 = Math.min(t1, r);
          if (t0 > t1) {
            hit = false;
            break;
          }
        }
      }
      if (hit) return true;
    }
    return false;
  }

  /** Cost of a name box over the map marks (overlap share x weight); Infinity under the HUD (VIPs: high). */
  private obstacleCost(b: Box, vip: boolean, screen: boolean): number {
    let c = 0;
    // a screen-sized name (band, pinned realm) is never cut by the viewport edge
    const cut = b[0] < 2 || b[1] < 2 || b[2] > this.vpW - 2 || b[3] > this.vpH - 2;
    if (screen && cut) {
      if (!vip) return Infinity;
      c += 40;
    } else if (cut) {
      // a world name may run off screen a little (one sliding in from the edge while panning), but a
      // whole one is much preferred, and a name more than a quarter cut is not written at all
      const w = Math.max(1, b[2] - b[0]);
      const h = Math.max(1, b[3] - b[1]);
      const outX = Math.max(0, 2 - b[0]) + Math.max(0, b[2] - this.vpW + 2);
      const outY = Math.max(0, 2 - b[1]) + Math.max(0, b[3] - this.vpH + 2);
      const frac = Math.max(outX / w, outY / h);
      if (frac > 0.25 && !vip) return Infinity;
      c += 1.5 + 14 * frac;
    }
    for (const o of this.obstacles) {
      const q = o.b;
      const ox = Math.min(b[2], q[2]) - Math.max(b[0], q[0]);
      const oy = Math.min(b[3], q[3]) - Math.max(b[1], q[1]);
      if (ox <= 0 || oy <= 0) continue;
      if (o.w === Infinity) {
        if (!vip) return Infinity;
        c += 40;
        continue;
      }
      c += o.w * (0.25 + Math.min(1, (ox * oy) / Math.max(1, (q[2] - q[0]) * (q[3] - q[1]))));
    }
    // the name box shrunk a little (its corners are mostly paper halo)
    const ib: Box = [b[0] + 2, b[1] + 2, b[2] - 2, b[3] - 2];
    for (const v of this.veioScreen) {
      const q = v.b;
      if (q[0] > ib[2] || q[2] < ib[0] || q[1] > ib[3] || q[3] < ib[1]) continue;
      if (Labels.polyHitsBox(v.pts, ib)) c += 0.9;
    }
    return c;
  }

  /** First, middle and last letters of a laid name all over its own realm. */
  private insideOwn(v: Variant, id: number): boolean {
    for (const i of [0, v.n >> 1, v.n - 1]) {
      if (this.ownerAt(v.letters[i * 8], v.letters[i * 8 + 1]) !== id) return false;
    }
    return true;
  }

  /** Share of a laid name's letters over its own realm. */
  private insideShare(letters: Float32Array, n: number, id: number): number {
    if (!n) return 0;
    let k = 0;
    for (let i = 0; i < n; i++) if (this.ownerAt(letters[i * 8], letters[i * 8 + 1]) === id) k++;
    return k / n;
  }

  /** Every letter of a laid name (centre and both ends of its baseline) over its own realm. */
  private allInside(letters: Float32Array, n: number, id: number): boolean {
    for (let i = 0; i < n; i++) {
      const x = letters[i * 8];
      const z = letters[i * 8 + 1];
      if (this.ownerAt(x, z) !== id) return false;
      if (i === 0 || i === n - 1) {
        // the outer edge of the end letters, half an em further along the baseline
        const a = letters[i * 8 + 2];
        const h = letters[i * 8 + 3] * 0.5 * (i === 0 ? -1 : 1);
        if (this.ownerAt(x + Math.cos(a) * h, z + Math.sin(a) * h) !== id) return false;
      }
    }
    return true;
  }

  /** An abbreviation's letters: none over another realm, the middle one and most over its own. */
  private looseInside(letters: Float32Array, n: number, id: number): boolean {
    let k = 0;
    for (let i = 0; i < n; i++) {
      const o = this.ownerAt(letters[i * 8], letters[i * 8 + 1]);
      if (o === id) k++;
      else if (o !== 0) return false;
    }
    return this.ownerAt(letters[(n >> 1) * 8], letters[(n >> 1) * 8 + 1]) === id && k >= Math.ceil(n * 0.6);
  }

  /** The variant moved `k` line heights across its baseline (down on screen for k > 0). */
  private nudged(base: Variant, k: number, view: LabelView): Variant {
    if (k === 0 || base.n === 0) return base;
    const src = base.letters;
    const letters = src.slice();
    const line = src[3] * this.atlas.capRatio * 1.45 * k;
    // one rigid shift across the name's chord (per-letter normals would fan a curved name apart)
    const last = (base.n - 1) * 8;
    const a = base.n > 1 ? Math.atan2(src[last + 1] - src[1], src[last] - src[0]) : src[2];
    const dx = -Math.sin(a) * line;
    const dz = Math.cos(a) * line;
    for (let i = 0; i < base.n; i++) {
      letters[i * 8] += dx;
      letters[i * 8 + 1] += dz;
    }
    const { box, rects, fogged } = this.measure(letters, base.n, view);
    return { letters, n: base.n, screen: base.screen, box, rects, fogged, nudge: k, ok: base.ok };
  }

  /**
   * Compact fallback for a name that does not fit along its spine (a small realm at the legibility floor,
   * or a sprawling realm whose spine runs over the sea / its neighbours): the name set straight and
   * horizontal with tight tracking around the capital (then the spine's middle), slid a little around
   * it, at the realm's own size and smaller down to the floor. Letters into this.tmp; 0 when none fits.
   */
  private fallback(l: Label, view: LabelView, text: string, floorOnly: boolean, capPx = 0, loose = false): number {
    const chars = Array.from(text);
    if (!chars.length) return 0;
    const cap = this.atlas.capRatio;
    const glyphs = chars.map((c) => this.atlas.get(c));
    let advSum = 0;
    for (const g of glyphs) advSum += g?.adv ?? 0.6;
    const mid = (N >> 1) * 2;
    const anchors: [number, number][] = [];
    if (!Number.isNaN(l.capX)) anchors.push([l.capX, l.capZ]);
    anchors.push([l.cur[mid], l.cur[mid + 1]]);
    const T = this.tmp;
    const maxN = T.length / 8;
    for (const [cx, cz] of anchors) {
      const kmpp = this.kmppAt(cx, cz, view);
      const emFloor = (this.minCap * kmpp) / cap;
      const ems: number[] = [];
      if (capPx > 0) ems.push((capPx * kmpp) / cap);
      else if (!floorOnly) {
        // never larger than a world name gets before it is pinned
        const emNat = Math.min(l.size / cap, (PIN_CAP_PX * 0.9 * kmpp) / cap);
        for (const k of [1, 0.72, 0.52]) if (emNat * k > emFloor * 1.02) ems.push(emNat * k);
      }
      if (capPx <= 0) ems.push(emFloor);
      for (const em of ems) {
        const track = 0.04 * em;
        const total = advSum * em + track * (chars.length - 1);
        const line = em * cap * 1.5;
        const offs: [number, number][] = [
          [0, 0],
          [0, -line],
          [0, line],
          [-total * 0.3, 0],
          [total * 0.3, 0],
          [-total * 0.3, -line],
          [total * 0.3, line],
        ];
        // straight first, then turned along a narrow realm's long axis (Italy, the Levant, the Nile)
        for (const ang of FALLBACK_ANGLES)
        for (const [ox0, oz0] of offs) {
          const ca = Math.cos(ang);
          const sa = Math.sin(ang);
          const ox = ox0 * ca - oz0 * sa;
          const oz = ox0 * sa + oz0 * ca;
          let n = 0;
          let pos = -total / 2;
          for (let ci = 0; ci < chars.length; ci++) {
            const g = glyphs[ci];
            const adv = (g?.adv ?? 0.6) * em;
            const m = pos + adv / 2;
            pos += adv + track;
            if (!g || g.col < 0 || n >= maxN) continue;
            T[n * 8] = cx + ox + ca * m;
            T[n * 8 + 1] = cz + oz + sa * m;
            T[n * 8 + 2] = ang;
            T[n * 8 + 3] = em;
            T[n * 8 + 4] = g.col;
            T[n * 8 + 5] = g.row;
            T[n * 8 + 6] = ci;
            n++;
          }
          if (n && (loose ? this.looseInside(T, n, l.id) : this.allInside(T, n, l.id))) return n;
        }
      }
    }
    return 0;
  }

  /** Is a scene point within `margin` px of the viewport? */
  private nearScreen(x: number, z: number, view: LabelView, margin: number): boolean {
    const cam = this.cam;
    if (!cam) return true;
    x += Math.round((view.cx - x) / W) * W;
    V3.set(x, 0, z).project(cam);
    if (V3.z > 1) return false;
    const sx = (V3.x * 0.5 + 0.5) * this.vpW;
    const sy = (0.5 - V3.y * 0.5) * this.vpH;
    return sx > -margin && sx < this.vpW + margin && sy > -margin && sy < this.vpH + margin;
  }

  /**
   * A world name cut by the viewport edge, slid inward (screen offset turned into scene km; re-measured).
   * Null when it is not cut, or the slid name would leave its realm.
   */
  private slid(v: Variant, id: number, view: LabelView): Variant | null {
    const b = v.box;
    if (!b || v.screen) return null;
    const m = 6;
    const dx = b[0] < m ? m - b[0] : b[2] > this.vpW - m ? this.vpW - m - b[2] : 0;
    const dy = b[1] < m ? m - b[1] : b[3] > this.vpH - m ? this.vpH - m - b[3] : 0;
    if (!dx && !dy) return null;
    if (b[2] - b[0] > this.vpW - 2 * m) return null;
    const mid = (v.n >> 1) * 8;
    const kmpp = this.kmppAt(v.letters[mid], v.letters[mid + 1], view);
    // the tilted camera squeezes the screen's vertical: a px up/down spans more ground
    const cp = this.cam ? this.cam.position : null;
    const tilt = cp ? Math.max(0.5, Math.cos(Math.atan2(Math.hypot(cp.x - view.cx, cp.z - view.cz), cp.y))) : 1;
    const sx = dx * kmpp * 1.08;
    const sz = (dy * kmpp * 1.08) / tilt;
    const letters = v.letters.slice();
    for (let i = 0; i < v.n; i++) {
      letters[i * 8] += sx;
      letters[i * 8 + 1] += sz;
    }
    const out: Variant = { letters, n: v.n, screen: false, box: null, rects: null, fogged: 0, nudge: v.nudge, ok: v.ok };
    if (!this.insideOwn(out, id)) return null;
    const r = this.measure(letters, v.n, view);
    out.box = r.box;
    out.rects = r.rects;
    out.fogged = r.fogged;
    return out;
  }

  /**
   * One abbreviation per realm near the screen, unique among them and among the full names there:
   * the more populous realm keeps the shortest cut, a clashing one is lengthened ("NES." / "NESS."),
   * and one with no distinct form left gets none (it is then hidden rather than doubled).
   */
  private uniqueAbbrevs(view: LabelView): Map<number, string> {
    const out = new Map<number, string>();
    const near: Label[] = [];
    for (const l of this.labels.values()) {
      if (l.band) continue;
      if (!this.nearScreen(l.cur[(N >> 1) * 2], l.cur[(N >> 1) * 2 + 1], view, 400)) continue;
      near.push(l);
    }
    const used = new Set<string>();
    for (const l of near) used.add(l.text);
    near.sort((a, b) => (b.pop > 0 ? b.pop : b.area * 200) - (a.pop > 0 ? a.pop : a.area * 200) || a.id - b.id);
    for (const l of near) {
      for (const c of abbrevCandidates(l.text)) {
        if (used.has(c) && c !== l.text) continue;
        used.add(c);
        out.set(l.id, c);
        break;
      }
    }
    return out;
  }

  private layout(view: LabelView): void {
    const t0 = performance.now();
    this.dbg.n++;
    this.dirty = false;
    this.minCap = this.vpH < 520 || this.vpW < 900 ? MIN_CAP_PX_SMALL : MIN_CAP_PX;
    {
      const t = Math.min(1, Math.max(0, (view.widthKm - WORLD_NAME_MIN_W) / (WORLD_NAME_FULL_W - WORLD_NAME_MIN_W)));
      this.worldK = t * t * (3 - 2 * t);
    }
    {
      const cp = this.cam ? this.cam.position : null;
      this.tiltCos = cp ? Math.max(0.45, Math.cos(Math.atan2(Math.hypot(cp.x - view.cx, cp.z - view.cz), cp.y))) : 1;
    }
    const P = this.aPos.array as Float32Array;
    const G = this.aGlyph.array as Float32Array;
    const T = this.aTint.array as Float32Array;
    const placed: Placed[] = [];
    this.growDbg.clear();
    this.abbrDbg.clear();
    const abbr = this.uniqueAbbrevs(view);
    for (const l of this.labels.values()) {
      const vars: Variant[] = [];
      const texts = l.band && l.short && l.short !== l.text ? [l.text, l.short] : [l.text];
      for (const text of texts) {
        const r = this.place(l, view, text);
        let n = r.n;
        if (!n) continue;
        let ok = true;
        let plain = false;
        if (!r.screen && !l.band && r.capPx < this.minCap * (l.showT === 1 ? 0.88 : 1)) {
          // too small to read: letter it at the floor if it still fits inside the realm (along its spine,
          // else straight and compact around its capital), else hide it
          const g = this.place(l, view, text, true);
          n = g.n;
          ok = n > 0 && this.allInside(this.tmp, n, l.id);
          if (!ok && this.nearScreen(l.cur[(N >> 1) * 2], l.cur[(N >> 1) * 2 + 1], view, 300)) {
            const f = this.fallback(l, view, text, true);
            if (f) {
              n = f;
              ok = true;
            } else n = this.place(l, view, text, true).n;
          }
          // the whole name fits nowhere (Italy, Greece, the Maghreb on a phone Atlas): its abbreviation,
          // straight and compact around the capital, may lean a letter over its own coast
          if (!ok) {
            const ab = abbr.get(l.id) ?? null;
            const f = ab ? this.fallback(l, view, ab, true, 0, true) : 0;
            if (f) {
              n = f;
              ok = true;
              this.abbrDbg.set(l.text, ab as string);
            }
          }
          // lettered at the floor: in the Campanha it may still be raised to the readable size below
          plain = ok;
        } else if (!r.screen && !l.band && this.insideShare(this.tmp, n, l.id) < 0.7) {
          // a sprawling realm whose spaced-out name runs over its neighbours / the sea: set it tighter
          // and smaller around the spine's middle, down to the legibility floor
          ok = false;
          for (const sc of [0.72, 0.52]) {
            const g = this.place(l, view, text, false, sc);
            if (!g.n || g.capPx < this.minCap) break;
            if (this.insideShare(this.tmp, g.n, l.id) >= 0.8) {
              n = g.n;
              ok = true;
              break;
            }
          }
          if (!ok) {
            // no tighter setting fits: straight and compact around the capital; failing that the full name
            // (a big realm never loses its name)
            const f = this.fallback(l, view, text, false);
            n = f || this.place(l, view, text).n;
            ok = true;
          }
        } else plain = true;
        if (!l.band && view.widthKm < READ_GROW_MAX_W && this.nearScreen(l.cur[(N >> 1) * 2], l.cur[(N >> 1) * 2 + 1], view, 0))
          this.growDbg.set(l.text, `${r.screen ? "pin" : plain ? "plain" : ok ? "sprawl" : "nofit"}:${r.capPx.toFixed(1)}`);
        // Campanha: a realm big on screen whose sim-sized name came out small is raised to a readable size
        // when the larger name still lies wholly inside it (Greece, Britain at 1500-2600 km)
        if (
          plain &&
          !r.screen &&
          !l.band &&
          view.widthKm < READ_GROW_MAX_W &&
          r.capPx * this.tiltCos < READ_CAP_PX &&
          this.nearScreen(l.cur[(N >> 1) * 2], l.cur[(N >> 1) * 2 + 1], view, 300)
        ) {
          const keepN = n;
          const keep = this.tmp.slice(0, n * 8);
          const g = this.place(l, view, text, true, 1, READ_CAP_PX / this.tiltCos);
          if (g.n && !g.screen && this.allInside(this.tmp, g.n, l.id)) {
            n = g.n;
            this.growDbg.set(l.text, `grown:${r.capPx.toFixed(1)}`);
          } else {
            // straight and compact around the capital at the readable size, else the name as it was
            const f = this.fallback(l, view, text, false, READ_CAP_PX / this.tiltCos);
            if (f) n = f;
            else {
              this.tmp.set(keep);
              n = keepN;
            }
            this.growDbg.set(l.text, `${f ? "compact" : "none"}:${r.capPx.toFixed(1)}`);
          }
        }
        // close in (early Campo) the world names hand over to the pinned ones
        if (!r.screen && !l.band && this.worldK < 0.3) ok = false;
        if (!n) continue;
        const letters = this.tmp.slice(0, n * 8);
        const { box, rects, fogged } = this.measure(letters, n, view);
        vars.push({ letters, n, screen: r.screen, box, rects, fogged, nudge: 0, ok });
      }
      // a realm name that collides with a bigger neighbour's name may step down: tighter and smaller along
      // its spine, then straight and compact around its capital (tried only after the full setting)
      if (!l.band && vars.length && vars[0].ok && !vars[0].screen && vars[0].box) {
        const extra = (n: number) => {
          const letters = this.tmp.slice(0, n * 8);
          const m = this.measure(letters, n, view);
          vars.push({ letters, n, screen: false, box: m.box, rects: m.rects, fogged: m.fogged, nudge: 0, ok: true });
        };
        const campanha = view.widthKm < READ_GROW_MAX_W;
        const floorPx = campanha ? Math.max(this.minCap, READ_CAP_PX / this.tiltCos) : this.minCap;
        for (const sc of [0.72, 0.52]) {
          const g = this.place(l, view, l.text, false, sc);
          if (!g.n || g.capPx < floorPx) break;
          if (this.allInside(this.tmp, g.n, l.id)) extra(g.n);
        }
        const f = this.fallback(l, view, l.text, false, campanha ? floorPx : 0);
        if (f) extra(f);
      }
      if (!vars.length) continue;
      const tier = l.band ? 0 : 1e8 * (l.style + 1);
      // population first (area for data without it); names already shown keep their place (hysteresis)
      const weight = (l.pop > 0 ? l.pop : l.area * 200) * (l.showT === 1 ? 1.35 : 1);
      const prio =
        (l.id === view.follow ? 4e9 : 0) +
        (l.id === view.selected ? 2e9 : 0) +
        (vars[0].screen && !l.band ? 1e9 : 0) +
        tier +
        Math.min(weight, 9e7);
      placed.push({ l, v: vars, prio });
    }
    // collisions in screen space: higher priority wins; a band tries its bare name; losers fade out
    placed.sort((a, b) => b.prio - a.prio);
    const kept: { b: Box; r: Float32Array | null }[] = [];
    const g = LABEL_GAP_PX;
    const over = (a: ArrayLike<number>, ai: number, b: ArrayLike<number>, bi: number) =>
      a[ai] - g < b[bi + 2] && a[ai + 2] + g > b[bi] && a[ai + 1] - g < b[bi + 3] && a[ai + 3] + g > b[bi + 1];
    const hits = (b: Box, r: Float32Array | null = null) => {
      for (const q of kept) {
        if (!over(b, 0, q.b, 0)) continue;
        if (!r || !q.r) return true;
        // letter by letter
        for (let i = 0; i < r.length; i += 4) {
          if (!over(r, i, q.b, 0)) continue;
          for (let j = 0; j < q.r.length; j += 4) if (over(r, i, q.r, j)) return true;
        }
      }
      return false;
    };
    const chosen = new Map<Label, Variant>();
    this.hidden = [];
    this.buildObstacles(view);
    for (const p of placed) {
      const l = p.l;
      const vip = l.id === view.follow || l.id === view.selected;
      let want = l.alive;
      // bands are only their camp icon in the Atlas (the followed / selected one keeps its name)
      if (l.band && !vip && this.bandK <= 0.01) want = false;
      let pick: Variant | null = null;
      let pickVi = 0;
      if (want) {
        // names keep clear of each other (hard), of the HUD (hard) and of map marks - Nascente medallions,
        // town standards - (soft): nudged a line or two across the baseline; the nudge it sits at goes first
        const order = l.nudge === 0 ? NUDGES : [l.nudge, ...NUDGES.filter((k) => k !== l.nudge)];
        let bestScore = Infinity;
        search: for (let vi = 0; vi < p.v.length; vi++) {
          const base = p.v[vi];
          if (!base.ok) continue;
          // nothing is written over the unexplored cloud sea
          if (base.fogged > 0.12) continue;
          for (const k of order) {
            const vn = this.nudged(base, k, view);
            if (vn.fogged > 0.12) continue;
            // a name written on the land stays inside its own realm when nudged
            if (k !== 0 && !vn.screen && !this.insideOwn(vn, l.id)) continue;
            // a world name cut by the viewport edge is tried slid inward first
            const sl = this.slid(vn, l.id, view);
            for (const vr of sl ? [sl, vn] : [vn]) {
              if (vr.fogged > 0.12) continue;
              if (!vr.box) {
                pick = vr;
                pickVi = vi;
                break search;
              }
              if (hits(vr.box, vr.rects)) continue;
              const c = this.obstacleCost(vr.box, vip, vr.screen);
              // a clear spot ends the search, but a smaller setting only wins on score against the full one
              if (c === 0 && (vi === 0 || bestScore === Infinity)) {
                pick = vr;
                pickVi = vi;
                break search;
              }
              const score = c + vi * 0.8 + Math.abs(k) * 0.2 + (k === l.nudge ? 0 : 0.15);
              if (score < bestScore) {
                bestScore = score;
                pick = vr;
                pickVi = vi;
              }
            }
          }
        }
      }
      if (pick) {
        if (pick.box) kept.push({ b: pick.box, r: pick.rects });
        if (pickVi !== l.vi || pick.nudge !== l.nudge) {
          // switching between the full and the bare name, or moving off a mark: written in anew (no pop)
          l.vi = pickVi;
          l.nudge = pick.nudge;
          this.dbg.sw++;
          l.show = 0;
          this.dirty = true;
        }
        chosen.set(l, pick);
      } else {
        // fading out: keep drawing the variant it showed last
        chosen.set(l, this.nudged(p.v[l.vi] ?? p.v[0], l.nudge, view));
      }
      const showT = pick ? 1 : 0;
      if (!pick && l.alive && !l.band && p.v[0].box) {
        const v0 = p.v[0];
        this.hidden.push(`${l.text}:${!v0.ok ? "fit" : v0.fogged > 0.12 ? "fog" : !v0.box ? "off" : hits(v0.box, v0.rects) ? "name" : "mark"}`);
      }
      if (l.showT !== showT) {
        l.showT = showT;
        this.dirty = true;
      }
    }
    let n = 0;
    for (const p of placed) {
      const l = p.l;
      const vr = chosen.get(l);
      if (!vr) continue;
      const bandA = l.band && l.id !== view.follow && l.id !== view.selected ? this.bandK : 1;
      const a = l.alpha * l.show * (l.modeFade * l.modeFade) * bandA;
      if (a <= 0.002) continue;
      const tmp = vr.letters;
      const styleCode = l.style + (vr.screen ? 10 : 0);
      for (let i = 0; i < vr.n && n < MAX_LETTERS; i++) {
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
    this.dbg.ms = this.dbg.ms * 0.9 + (performance.now() - t0) * 0.1;
    this.aPos.needsUpdate = true;
    this.aGlyph.needsUpdate = true;
    this.aTint.needsUpdate = true;
  }

  /** Debug: HUD rects and map-mark obstacle count of the last layout. */
  /** Debug counters: layouts run, variant / nudge switches, eased layout time (ms). */
  private dbg = { n: 0, sw: 0, ms: 0 };
  private growDbg = new Map<string, string>();
  private abbrDbg = new Map<string, string>();

  debugInfo(): Record<string, unknown> {
    const shown: string[] = [];
    for (const l of this.labels.values()) if (l.showT === 1 && l.alive && !l.band) shown.push(`${l.text}:${l.show.toFixed(2)}:${l.mode}`);
    return { hud: this.hud.map((b) => b.map(Math.round)), obstacles: this.obstacles.length, hidden: this.hidden, shown, layouts: this.dbg.n, switches: this.dbg.sw, layoutMs: +this.dbg.ms.toFixed(2), grow: [...this.growDbg].map(([k, v]) => `${k}:${v}`).slice(-40), abbr: [...this.abbrDbg].map(([k, v]) => `${k}=${v}`) };
  }

  /** Debug: one label's state (null when it has none). */
  debugLabel(id: number): Record<string, unknown> | null {
    const l = this.labels.get(id);
    if (!l) return null;
    return { text: l.text, size: l.size, show: l.show, showT: l.showT, mode: l.mode, alive: l.alive, alpha: l.alpha, nudge: l.nudge, hidden: this.hidden.find((h) => h.startsWith(l.text + ":")) ?? null };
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
