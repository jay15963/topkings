/**
 * M5 Teia de Comércio (docs/M5-TEIA-SPEC.md §11): the web of Feiras, drawn ONLY in its own map mode
 * "Teia" (never on the normal map), easing in and out like the trade ribbons.
 *  - Edges: drifting ribbons (the shared RIBBON shaders) coloured by mode — terra ochre, rio blue, mar
 *    white — fixed pixel width 4.5 + 7·√(volume / max), bright even when idle; closed edges as red dashes.
 *  - Rotas da Coroa: lapis-lazuli bands with a gold thread along their path through the web (kind 4);
 *    paused or stopped routes fade.
 *  - Feiras: one medallion per node (fixed px, 18–38): a coin of the owner's pigment with a cream
 *    balance (scales) glyph; world hub = struck gold ring + breathing glow, regional hub = silver ring,
 *    own Feira = parchment ring. Drawn above the edges, which run into it. Names on pennants
 *    (FeiraLabels): world hubs at any zoom, regional hubs and ours at regional zoom, the rest close in.
 *  - While the mode is on, the other glowing markers step back (core/teiaFocus.ts: Nascente
 *    medallions and Veios, auroras, Semideus/Relicário beacons, city standards).
 *  - Caravans / barges / ships run along every edge with volume: exposed as a mover table that the
 *    EconomyLayer instances with its kit batches.
 * Fog: only nodes of our own or known realms; an edge needs both ends visible. Gesso still hides
 * unexplored ground (shader). Everything is rebuilt only when the web, the routes or `known` change.
 */
import * as THREE from "three";
import { HALF_W, project, RENDER_ORDER, W, WORLD_GLSL } from "../core/contract";
import type { CrownRouteView, TeiaView } from "../../sim/economy/types";
import { RIBBON_FRAG, RIBBON_VERT } from "./shaders";
import { FeiraLabels, type LabelItem } from "./labels";
import { KIT } from "./style";

const SEGS = 16;
const WRAPS = [-W, 0, W] as const;
/** Floats per mover row (same layout as EconomyLayer.flowF): ax, az, dx, dz, len, kit, speed, count. */
export const TEIA_MOVER_STRIDE = 8;
const MODE_KIND: Record<string, number> = { terra: 0, rio: 1, mar: 2 };
const MODE_RGB: Record<string, [number, number, number]> = { terra: [206, 152, 82], rio: [96, 156, 226], mar: [236, 242, 250] };

/** Medallion sprite = disc diameter × MED_PAD (room for the drop shadow and the world hub's glow). */
const MED_PAD = 1.5;

const MED_VERT =
  WORLD_GLSL +
  /* glsl */ `
attribute vec4 iM; // hub tier (0..2), own (0/1), phase, medallion diameter px
attribute vec3 iC; // owner pigment
uniform float uK;
varying vec4 vM;
varying vec3 vC;
varying float vA;
varying float vPx;
void main() {
  vec2 xz = position.xz;
  vec2 ll = xzToLonLat(xz);
  // same lift as the ribbons (RIBBON_VERT): the edges end exactly under the medallion's centre
  vec3 w = vec3(xz.x, max(groundY(xz), 0.0), xz.y);
  float kmpp = kmPerPixelAt(w);
  w.y += 0.02 * uExaggeration + kmpp * 1.5;
  float fog = 1.0 - smoothstep(0.3, 0.6, gessoAt(ll));
  vA = uK * fog;
  vM = iM;
  vC = iC;
  // world hubs breathe; everything grows in with the mode (0.55 → 1) and is a bit smaller over the whole world
  float pulse = iM.x > 1.5 ? 1.0 + 0.06 * sin(uAnimTime * 2.4 + iM.z * 6.2832) : 1.0;
  float zoom = mix(1.0, 0.8, smoothstep(7.0, 24.0, kmpp));
  float grow = 0.55 + 0.45 * smoothstep(0.0, 1.0, uK);
  vPx = iM.w * zoom * grow * pulse;
  gl_PointSize = vA < 0.01 ? 0.0 : vPx * ${MED_PAD.toFixed(2)} * uPixelRatio;
  gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0);
}
`;

/*
 * Feira medallion (fragment): a coin of the owner's pigment with an ink rim, and the merchant's
 * balance (scales) in cream with an ink outline; the rim tells the rank: gold ring + breathing glow =
 * centro mundial, silver ring = centro regional, parchment ring = our own Feira (a hub of ours keeps
 * its metal ring and gets a parchment hairline outside it). A soft drop shadow seats it on the map
 * (the edges run into it like roads into a market square).
 */
const MED_FRAG =
  WORLD_GLSL +
  /* glsl */ `
varying vec4 vM;
varying vec3 vC;
varying float vA;
varying float vPx;
float segD(vec2 p, vec2 a, vec2 b) {
  vec2 pa = p - a, ba = b - a;
  float h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0);
  return length(pa - ba * h);
}
// Balance glyph (disc radius = 1): post, beam, knob, strings, two pans and a foot. Negative inside.
float scales(vec2 q) {
  float d = segD(q, vec2(0.0, -0.5), vec2(0.0, 0.4)) - 0.085;
  d = min(d, segD(q, vec2(-0.54, 0.3), vec2(0.54, 0.3)) - 0.075);
  d = min(d, length(q - vec2(0.0, 0.47)) - 0.11);
  for (int i = 0; i < 2; i++) {
    float sx = i == 0 ? -1.0 : 1.0;
    vec2 c = vec2(0.54 * sx, -0.12);
    d = min(d, segD(q, vec2(0.54 * sx, 0.3), vec2(0.54 * sx - 0.2, -0.1)) - 0.045);
    d = min(d, segD(q, vec2(0.54 * sx, 0.3), vec2(0.54 * sx + 0.2, -0.1)) - 0.045);
    d = min(d, max(length(q - c) - 0.25, q.y - c.y));
  }
  vec2 fb = abs(q - vec2(0.0, -0.58)) - vec2(0.3, 0.075);
  d = min(d, length(max(fb, 0.0)) + min(max(fb.x, fb.y), 0.0));
  return d;
}
void main() {
  if (vA < 0.01) discard;
  vec2 p = (gl_PointCoord - 0.5) * (2.0 * ${MED_PAD.toFixed(2)});
  p.y = -p.y;
  float r = length(p);
  if (r > ${MED_PAD.toFixed(2)}) discard;
  float tier = vM.x;
  float own = vM.y;
  float t = uAnimTime;
  float aa = 2.0 / max(vPx, 4.0);       // one CSS px in medallion units (radius 1 = vPx / 2)
  bool ringed = tier > 0.5 || own > 0.5;
  float discR = ringed ? 0.74 : 0.94;
  vec3 ink = vec3(0.13, 0.08, 0.04);
  vec3 cream = vec3(0.99, 0.94, 0.8);
  // soft drop shadow (down-right): seats the coin on the map
  float shadow = (1.0 - smoothstep(0.7, 1.2, length(p - vec2(0.07, -0.11)))) * 0.5;
  // pigment disc, lit from the upper left, with an ink rim
  float disc = 1.0 - smoothstep(discR - aa, discR + aa, r);
  vec3 col = vC * (0.74 + 0.42 * smoothstep(-0.9, 0.9, p.y - p.x * 0.45));
  col = mix(col, ink, smoothstep(discR - 0.13 - aa, discR - 0.13 + aa, r) * 0.8);
  // the balance
  vec2 q = p / (discR * 0.86);
  float g = scales(q);
  float ga = aa / (discR * 0.86);
  float outline = 1.0 - smoothstep(-ga, ga, g - 0.1);
  float glyph = 1.0 - smoothstep(-ga, ga, g);
  col = mix(col, ink, outline * 0.85);
  col = mix(col, cream * (0.9 + 0.12 * smoothstep(-0.6, 0.6, q.y)), glyph);
  float a = disc;
  // rank ring
  float ring = ringed ? smoothstep(discR - aa, discR + aa, r) * (1.0 - smoothstep(1.0 - aa, 1.0 + aa, r)) : 0.0;
  if (ringed) {
    float ang = atan(p.y, p.x);
    float sheen = 0.78 + 0.3 * sin(ang * 3.0 + t * (tier > 1.5 ? 1.4 : 0.7));
    vec3 metal = tier > 1.5 ? vec3(1.0, 0.78, 0.28) : tier > 0.5 ? vec3(0.84, 0.88, 0.95) : vec3(0.95, 0.88, 0.7);
    // engraved bevel: bright toward the light, ink hairlines inside and outside
    float bevel = 0.8 + 0.35 * smoothstep(-1.0, 1.0, p.y - p.x * 0.5);
    vec3 rc = metal * bevel * sheen;
    float hair = max(1.0 - smoothstep(0.0, aa * 1.5, abs(r - discR - aa)), 1.0 - smoothstep(0.0, aa * 1.5, abs(r - 1.0 + aa)));
    rc = mix(rc, ink, hair * 0.7);
    // notches on the gold ring (a struck coin)
    if (tier > 1.5) rc *= 0.86 + 0.14 * step(0.5, fract(ang * 9.549));
    col = mix(col, rc, ring);
    a = max(a, ring);
  }
  // our own hub: a parchment hairline outside its metal ring
  float own2 = (own > 0.5 && tier > 0.5) ? (1.0 - smoothstep(0.0, aa * 1.6, abs(r - 1.09))) : 0.0;
  col = mix(col, vec3(0.97, 0.91, 0.75), own2);
  a = max(a, own2);
  // world hub: a breathing golden glow round the ring (additive light, no alpha)
  vec3 add = vec3(0.0);
  if (tier > 1.5) {
    float breathe = 0.6 + 0.4 * sin(t * 2.4 + vM.z * 6.2832);
    float glow = exp(-pow(max(r - 1.0, 0.0) * 4.0, 2.0)) * smoothstep(0.96, 1.04, r);
    add = vec3(1.0, 0.75, 0.3) * glow * 0.9 * breathe;
  }
  // compose over the shadow (premultiplied)
  vec3 rgb = srgb2lin(col) * a;
  float outA = a + shadow * (1.0 - a);
  rgb += srgb2lin(add) * (1.0 - a);
  outA *= vA;
  rgb *= vA;
  if (outA < 0.004 && max(rgb.r, rgb.g) < 0.004) discard;
  gl_FragColor = vec4(rgb, outA);
}
`;

export class TeiaLayer {
  readonly object = new THREE.Group();
  /** Mode weight 0..1 (eased). */
  k = 0;
  /** Movers along the edges with volume (EconomyLayer instances them). */
  movers = new Float32Array(0);
  moverRgb: [number, number, number][] = [];
  moverN = 0;
  private ribGeo = new THREE.InstancedBufferGeometry();
  private ribMat: THREE.ShaderMaterial;
  private rib: THREE.Mesh;
  private ribCap = 0;
  private routeGeo = new THREE.InstancedBufferGeometry();
  private routeMat: THREE.ShaderMaterial;
  private route: THREE.Mesh;
  private routeCap = 0;
  private medGeo = new THREE.BufferGeometry();
  private medMat: THREE.ShaderMaterial;
  private med: THREE.Points;
  private labels: FeiraLabels;
  private teia: TeiaView | null = null;
  private routes: CrownRouteView[] = [];
  private player = 0;
  private known: Set<number> | null = null;
  private dataKey = "";
  private builtKey = "-";

  constructor(uniforms: Record<string, THREE.IUniform>) {
    const blend = {
      transparent: true,
      depthTest: false,
      depthWrite: false,
      // the ribbon quads face down after the xz mapping: without this every edge was culled
      side: THREE.DoubleSide,
      blending: THREE.CustomBlending,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneMinusSrcAlphaFactor,
      blendSrcAlpha: THREE.OneFactor,
      blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
    } as const;
    const quad = new Float32Array([0, -1, 0, 1, -1, 0, 1, 1, 0, 0, -1, 0, 1, 1, 0, 0, 1, 0]);
    this.ribGeo.setAttribute("position", new THREE.BufferAttribute(quad, 3));
    this.routeGeo.setAttribute("position", new THREE.BufferAttribute(quad.slice(), 3));
    this.ribCap = this.grow(this.ribGeo, 512);
    this.routeCap = this.grow(this.routeGeo, 128);
    this.ribMat = new THREE.ShaderMaterial({ uniforms: { ...uniforms, uK: { value: 0 }, uDashFloor: { value: 0.85 } }, vertexShader: RIBBON_VERT, fragmentShader: RIBBON_FRAG, ...blend });
    this.routeMat = new THREE.ShaderMaterial({ uniforms: { ...uniforms, uK: { value: 0 }, uDashFloor: { value: 0.85 } }, vertexShader: RIBBON_VERT, fragmentShader: RIBBON_FRAG, ...blend });
    this.rib = new THREE.Mesh(this.ribGeo, this.ribMat);
    this.route = new THREE.Mesh(this.routeGeo, this.routeMat);
    for (const m of [this.rib, this.route]) {
      m.frustumCulled = false;
      m.visible = false;
      this.object.add(m);
    }
    this.rib.renderOrder = RENDER_ORDER.routes;
    this.route.renderOrder = RENDER_ORDER.routes + 1;
    this.medGeo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(3), 3));
    this.medGeo.setAttribute("iM", new THREE.BufferAttribute(new Float32Array(4), 4));
    this.medGeo.setAttribute("iC", new THREE.BufferAttribute(new Float32Array(3), 3));
    this.medGeo.setDrawRange(0, 0);
    this.medMat = new THREE.ShaderMaterial({ uniforms: { ...uniforms, uK: { value: 0 } }, vertexShader: MED_VERT, fragmentShader: MED_FRAG, ...blend });
    this.med = new THREE.Points(this.medGeo, this.medMat);
    this.med.frustumCulled = false;
    this.med.visible = false;
    // above the city standards (politicalFx − 1, dimmed in this mode) and the edges, under the pennants
    this.med.renderOrder = RENDER_ORDER.labels - 2;
    this.object.add(this.med);
    this.labels = new FeiraLabels(uniforms, RENDER_ORDER.labels - 1, 38);
    this.object.add(this.labels.mesh);
  }

  private grow(geo: THREE.InstancedBufferGeometry, n: number): number {
    geo.setAttribute("iP", new THREE.InstancedBufferAttribute(new Float32Array(n * 4), 4));
    geo.setAttribute("iQ", new THREE.InstancedBufferAttribute(new Float32Array(n * 4), 4));
    geo.setAttribute("iR", new THREE.InstancedBufferAttribute(new Float32Array(n * 2), 2));
    // three.js caches the VAO and the instance cap (_maxInstanceCount) of the first buffers: without
    // this only the first 512 segments (~10 edges) were ever drawn
    geo.dispose();
    return n;
  }

  /** New data from the snapshot (the caller keeps the last non-null web). Cheap when nothing changed. */
  setData(teia: TeiaView | null, routes: CrownRouteView[], player: number, known: readonly number[] | undefined): void {
    // `known` only grows (discoveries): rebuild the set when its size changes
    if (known && (!this.known || known.length !== this.known.size)) this.known = new Set(known);
    this.teia = teia;
    this.routes = routes;
    this.player = player;
    let key = `${teia?.version ?? -1}|${teia?.nodes.length ?? 0}|${player}|${this.known?.size ?? -1}|`;
    for (const r of routes) key += `${r.id}:${r.status}:${r.paused ? 1 : 0}:${r.path.join(",")};`;
    this.dataKey = key;
  }

  private visible(id: number, byId: Map<number, TeiaView["nodes"][number]>, own: Set<number>): boolean {
    const n = byId.get(id);
    if (!n) return false;
    if (own.has(id) || n.polityId === this.player) return true;
    const k = this.known;
    if (!k) return true;
    if (k.has(n.polityId)) return true;
    for (const p of n.memberPolities) if (k.has(p)) return true;
    return false;
  }

  private rebuild(): void {
    this.builtKey = this.dataKey;
    const t = this.teia;
    const nodes = t?.nodes ?? [];
    const edges = t?.edges ?? [];
    const own = new Set(t?.ownIds ?? []);
    const byId = new Map<number, (typeof nodes)[number]>();
    for (const n of nodes) byId.set(n.id, n);
    const vis = new Map<number, boolean>();
    for (const n of nodes) vis.set(n.id, this.visible(n.id, byId, own));
    const xz = new Map<number, { x: number; z: number }>();
    for (const n of nodes) {
      const p = { x: 0, z: 0 };
      project(n.lon, n.lat, p);
      xz.set(n.id, p);
    }
    // ---- edges
    let maxV = 1;
    for (const e of edges) if (e.volume > maxV) maxV = e.volume;
    const shown = edges.filter((e) => vis.get(e.a) && vis.get(e.b));
    const need = shown.length * SEGS * WRAPS.length;
    if (need > this.ribCap) this.ribCap = this.grow(this.ribGeo, Math.max(need, this.ribCap * 2));
    let n = this.fillRibbons(
      this.ribGeo,
      shown.map((e) => ({ a: xz.get(e.a)!, b: xz.get(e.b)!, wpx: 4.5 + 7 * Math.sqrt(Math.max(0, e.volume) / maxV), kind: MODE_KIND[e.mode] ?? 0, blocked: !e.open, dim: 0 })),
    );
    this.ribGeo.instanceCount = n;
    // ---- movers along edges with volume
    if (this.movers.length < shown.length * TEIA_MOVER_STRIDE) this.movers = new Float32Array(shown.length * TEIA_MOVER_STRIDE + 64);
    this.moverRgb.length = 0;
    let m = 0;
    for (const e of shown) {
      if (!e.open || e.volume <= 0.5) continue;
      const a = xz.get(e.a)!, b = xz.get(e.b)!;
      let dx = b.x - a.x;
      if (dx > HALF_W) dx -= W;
      if (dx < -HALF_W) dx += W;
      const dz = b.z - a.z;
      const len = Math.hypot(dx, dz);
      if (len < 1) continue;
      const kit = e.mode === "rio" ? KIT.barge : e.mode === "mar" ? KIT.ship : KIT.caravan;
      const o = m * TEIA_MOVER_STRIDE;
      const F = this.movers;
      F[o] = a.x;
      F[o + 1] = a.z;
      F[o + 2] = dx;
      F[o + 3] = dz;
      F[o + 4] = len;
      F[o + 5] = kit;
      F[o + 6] = kit === KIT.ship ? 26 : kit === KIT.barge ? 14 : 10;
      F[o + 7] = Math.min(7, 1 + Math.floor(4 * Math.sqrt(e.volume / maxV)) + Math.floor(len / 900));
      this.moverRgb.push(MODE_RGB[e.mode] ?? MODE_RGB.terra);
      m++;
    }
    this.moverN = m;
    // ---- Rotas da Coroa (segments along their path; no path = straight, faded)
    const segs: { a: { x: number; z: number }; b: { x: number; z: number }; wpx: number; kind: number; blocked: boolean; dim: number }[] = [];
    for (const r of this.routes) {
      const dim = r.paused || r.status !== "ok" ? 1 : 0;
      const path = r.path.filter((id) => xz.has(id));
      if (path.length >= 2) {
        for (let i = 1; i < path.length; i++) segs.push({ a: xz.get(path[i - 1])!, b: xz.get(path[i])!, wpx: 4.5, kind: 4, blocked: false, dim });
      } else {
        const a = { x: 0, z: 0 }, b = { x: 0, z: 0 };
        project(r.fromLon, r.fromLat, a);
        project(r.toLon, r.toLat, b);
        segs.push({ a, b, wpx: 4, kind: 4, blocked: false, dim: 1 });
      }
    }
    const needR = segs.length * SEGS * WRAPS.length;
    if (needR > this.routeCap) this.routeCap = this.grow(this.routeGeo, Math.max(needR, this.routeCap * 2));
    n = this.fillRibbons(this.routeGeo, segs);
    this.routeGeo.instanceCount = n;
    // ---- medallions + labels
    const vn = nodes.filter((x) => vis.get(x.id));
    const pos = new Float32Array(vn.length * 3 * WRAPS.length);
    const im = new Float32Array(vn.length * 4 * WRAPS.length);
    const ic = new Float32Array(vn.length * 3 * WRAPS.length);
    let k = 0;
    const items: LabelItem[] = [];
    let maxNV = 1;
    for (const x of vn) if (x.volume > maxNV) maxNV = x.volume;
    for (const off of WRAPS) {
      for (const x of vn) {
        const p = xz.get(x.id)!;
        const mine = own.has(x.id) || x.polityId === this.player;
        pos[k * 3] = p.x + off;
        pos[k * 3 + 2] = p.z;
        im[k * 4] = x.hubTier;
        im[k * 4 + 1] = mine ? 1 : 0;
        im[k * 4 + 2] = (x.id * 0.618) % 1;
        // medallion diameter (CSS px): rank first, then a little more for a busy Feira
        im[k * 4 + 3] = (x.hubTier === 2 ? 34 : x.hubTier === 1 ? 28 : mine ? 25 : 18) + 4 * Math.sqrt(Math.max(0, x.volume) / maxNV);
        ic[k * 3] = ((x.color >> 16) & 255) / 255;
        ic[k * 3 + 1] = ((x.color >> 8) & 255) / 255;
        ic[k * 3 + 2] = (x.color & 255) / 255;
        k++;
      }
    }
    // labels: every visible Feira, ranked (the atlas keeps the first 256). Tier drives the zoom at
    // which a name shows: world hubs always, regional hubs and our own at regional zoom, the rest
    // only zoomed in (FeiraLabels), so the Atlas never fills with pennants.
    const isMine = (x: (typeof vn)[number]) => own.has(x.id) || x.polityId === this.player;
    const lt = (x: (typeof vn)[number]) => (x.hubTier === 2 ? 2 : x.hubTier === 1 || isMine(x) ? 1 : 0);
    // (no volume in the order: the pennant atlas is redrawn only when this list really changes)
    const ranked = vn.slice().sort((a, b) => lt(b) - lt(a) || b.hubTier - a.hubTier || a.id - b.id);
    for (const x of ranked) {
      const p = xz.get(x.id)!;
      items.push({ name: x.name, color: x.color, x: p.x, z: p.z, tier: lt(x) });
    }
    this.medGeo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    this.medGeo.setAttribute("iM", new THREE.BufferAttribute(im, 4));
    this.medGeo.setAttribute("iC", new THREE.BufferAttribute(ic, 3));
    this.medGeo.setDrawRange(0, k);
    this.labels.set(items, W);
  }

  private fillRibbons(
    geo: THREE.InstancedBufferGeometry,
    list: { a: { x: number; z: number }; b: { x: number; z: number }; wpx: number; kind: number; blocked: boolean; dim: number }[],
  ): number {
    const P = geo.getAttribute("iP") as THREE.InstancedBufferAttribute;
    const Q = geo.getAttribute("iQ") as THREE.InstancedBufferAttribute;
    const R = geo.getAttribute("iR") as THREE.InstancedBufferAttribute;
    const pa = P.array as Float32Array, qa = Q.array as Float32Array, ra = R.array as Float32Array;
    let n = 0;
    for (const s of list) {
      let dx = s.b.x - s.a.x;
      if (dx > HALF_W) dx -= W;
      if (dx < -HALF_W) dx += W;
      for (const off of WRAPS) {
        for (let i = 0; i < SEGS; i++) {
          const o = n * 4;
          pa[o] = s.a.x + off;
          pa[o + 1] = s.a.z;
          pa[o + 2] = s.a.x + off + dx;
          pa[o + 3] = s.b.z;
          qa[o] = i;
          qa[o + 1] = SEGS;
          qa[o + 2] = s.wpx;
          qa[o + 3] = s.kind;
          ra[n * 2] = s.blocked ? 1 : 0;
          ra[n * 2 + 1] = s.dim;
          n++;
        }
      }
    }
    P.needsUpdate = true;
    Q.needsUpdate = true;
    R.needsUpdate = true;
    return n;
  }

  /** Per frame: ease the mode weight, rebuild when the data changed, feed the uniforms. */
  update(dt: number, active: boolean, vw: number, vh: number): void {
    const to = active ? 1 : 0;
    const nk = this.k + (to - this.k) * (1 - Math.exp(-dt * 3));
    this.k = Math.abs(nk - to) < 0.003 ? to : nk;
    if (this.k > 0 && this.builtKey !== this.dataKey) this.rebuild();
    this.ribMat.uniforms.uK.value = this.k;
    this.routeMat.uniforms.uK.value = this.k;
    this.medMat.uniforms.uK.value = this.k;
    this.rib.visible = this.k > 0 && (this.ribGeo.instanceCount ?? 0) > 0;
    this.route.visible = this.k > 0 && (this.routeGeo.instanceCount ?? 0) > 0;
    this.med.visible = this.k > 0 && this.medGeo.drawRange.count > 0;
    this.labels.update(this.k, vw, vh);
  }

  dispose(): void {
    this.ribGeo.dispose();
    this.ribMat.dispose();
    this.routeGeo.dispose();
    this.routeMat.dispose();
    this.medGeo.dispose();
    this.medMat.dispose();
    this.labels.dispose();
  }
}
