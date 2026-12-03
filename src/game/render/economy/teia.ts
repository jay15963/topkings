/**
 * M5 Teia de Comércio (docs/M5-TEIA-SPEC.md §11): the web of Feiras, drawn ONLY in its own map mode
 * "Teia" (never on the normal map), easing in and out like the trade ribbons.
 *  - Edges: drifting ribbons (the shared RIBBON shaders) coloured by mode — terra ochre, rio blue, mar
 *    white — fixed pixel width 2.5 + 7·√(volume / max); closed edges as red dashes.
 *  - Rotas da Coroa: lapis-lazuli bands with a gold thread along their path through the web (kind 4);
 *    paused or stopped routes fade.
 *  - Feiras: one medallion per node (fixed px): world hub = pulsing gold ring with a glow, regional hub
 *    = silver ring, own Feira = parchment rim, others a discreet pigment dot. Names of hubs and of our
 *    own Feiras on pennants (FeiraLabels).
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

const MED_VERT =
  WORLD_GLSL +
  /* glsl */ `
attribute vec4 iM; // hub tier (0..2), own (0/1), phase, size px
attribute vec3 iC; // pigment
uniform float uK;
varying vec4 vM;
varying vec3 vC;
varying float vA;
void main() {
  vec2 xz = position.xz;
  vec2 ll = xzToLonLat(xz);
  vec3 w = vec3(xz.x, max(groundY(xz), 0.0), xz.y);
  float kmpp = kmPerPixelAt(w);
  w.y += kmpp * 4.0;
  float fog = 1.0 - smoothstep(0.3, 0.6, gessoAt(ll));
  vA = uK * fog;
  vM = iM;
  vC = iC;
  float pulse = iM.x > 1.5 ? 1.0 + 0.09 * sin(uAnimTime * 2.4 + iM.z * 6.2832) : 1.0;
  gl_PointSize = vA < 0.01 ? 0.0 : iM.w * uPixelRatio * pulse;
  gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0);
}
`;

const MED_FRAG =
  WORLD_GLSL +
  /* glsl */ `
varying vec4 vM;
varying vec3 vC;
varying float vA;
void main() {
  if (vA < 0.01) discard;
  vec2 q = gl_PointCoord - 0.5;
  float r = length(q) * 2.0;
  if (r > 1.0) discard;
  float tier = vM.x;
  float own = vM.y;
  float t = uAnimTime;
  // inner pigment disc with a lit top and an ink rim
  float inner = tier > 0.5 ? 0.5 : 0.62;
  float disc = 1.0 - smoothstep(inner - 0.06, inner, r);
  float rim = smoothstep(inner - 0.16, inner - 0.06, r) * disc;
  vec3 body = vC * (0.8 + 0.45 * (0.5 - q.y));
  vec3 col = mix(body, vec3(0.16, 0.1, 0.04), rim * 0.75);
  float a = disc;
  // own Feira: a parchment rim
  if (own > 0.5 && tier < 0.5) {
    float pr = smoothstep(0.62, 0.7, r) * (1.0 - smoothstep(0.86, 0.94, r));
    col = mix(col, vec3(0.96, 0.9, 0.74), pr);
    a = max(a, pr);
  }
  if (tier > 0.5) {
    // hub ring: silver (regional) or gold (world), with an engraved sheen that turns
    float ring = smoothstep(0.54, 0.6, r) * (1.0 - smoothstep(0.8, 0.86, r));
    float ang = atan(q.y, q.x);
    float sheen = 0.75 + 0.25 * sin(ang * 3.0 + t * (tier > 1.5 ? 1.6 : 0.8));
    vec3 metal = tier > 1.5 ? vec3(1.0, 0.8, 0.3) : vec3(0.86, 0.89, 0.94);
    col = mix(col, metal * sheen, ring);
    a = max(a, ring);
    if (tier > 1.5) {
      // world hub: a breathing golden glow round the ring
      float glow = (1.0 - smoothstep(0.84, 1.0, r)) * smoothstep(0.8, 0.86, r);
      float breathe = 0.55 + 0.45 * sin(t * 2.4 + vM.z * 6.2832);
      col = mix(col, vec3(1.0, 0.86, 0.45), glow);
      a = max(a, glow * 0.55 * breathe);
    }
  }
  a *= vA;
  if (a < 0.004) discard;
  gl_FragColor = vec4(srgb2lin(col) * a, a);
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
    this.ribMat = new THREE.ShaderMaterial({ uniforms: { ...uniforms, uK: { value: 0 } }, vertexShader: RIBBON_VERT, fragmentShader: RIBBON_FRAG, ...blend });
    this.routeMat = new THREE.ShaderMaterial({ uniforms: { ...uniforms, uK: { value: 0 } }, vertexShader: RIBBON_VERT, fragmentShader: RIBBON_FRAG, ...blend });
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
    this.med.renderOrder = RENDER_ORDER.politicalFx - 1;
    this.object.add(this.med);
    this.labels = new FeiraLabels(uniforms, RENDER_ORDER.labels - 1);
    this.object.add(this.labels.mesh);
  }

  private grow(geo: THREE.InstancedBufferGeometry, n: number): number {
    geo.setAttribute("iP", new THREE.InstancedBufferAttribute(new Float32Array(n * 4), 4));
    geo.setAttribute("iQ", new THREE.InstancedBufferAttribute(new Float32Array(n * 4), 4));
    geo.setAttribute("iR", new THREE.InstancedBufferAttribute(new Float32Array(n * 2), 2));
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
      shown.map((e) => ({ a: xz.get(e.a)!, b: xz.get(e.b)!, wpx: 2.5 + 7 * Math.sqrt(Math.max(0, e.volume) / maxV), kind: MODE_KIND[e.mode] ?? 0, blocked: !e.open, dim: 0 })),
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
    for (const off of WRAPS) {
      for (const x of vn) {
        const p = xz.get(x.id)!;
        const mine = own.has(x.id) || x.polityId === this.player;
        pos[k * 3] = p.x + off;
        pos[k * 3 + 2] = p.z;
        im[k * 4] = x.hubTier;
        im[k * 4 + 1] = mine ? 1 : 0;
        im[k * 4 + 2] = (x.id * 0.618) % 1;
        im[k * 4 + 3] = x.hubTier === 2 ? 24 : x.hubTier === 1 ? 18 : mine ? 13 : 9;
        ic[k * 3] = ((x.color >> 16) & 255) / 255;
        ic[k * 3 + 1] = ((x.color >> 8) & 255) / 255;
        ic[k * 3 + 2] = (x.color & 255) / 255;
        k++;
      }
    }
    // labels: world hubs first, then regional, then our own (the atlas keeps the first ones)
    const ranked = vn
      .filter((x) => x.hubTier > 0 || own.has(x.id) || x.polityId === this.player)
      .sort((a, b) => b.hubTier - a.hubTier || b.volume - a.volume || a.id - b.id);
    for (const x of ranked) {
      const p = xz.get(x.id)!;
      items.push({ name: x.name, color: x.color, x: p.x, z: p.z });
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
